import {
  SUPPORTED_PROVIDERS,
  snapshot,
  cli,
  selected,
  installedProviders,
  providerModels,
} from './orca.mjs'
import { nameChat, resolveProvider } from './providers.mjs'
import { isDeepStrictEqual as equal } from 'node:util'

const VALID_PROVIDERS = ['auto', ...SUPPORTED_PROVIDERS, 'off']

export async function settings(orca) {
  const { settings: s } = await orca.host.call('settings.get')
  const rawProvider = s.provider === 'same-agent' ? 'auto' : (s.provider ?? 'auto')
  const model = typeof s.model === 'string' ? s.model.trim() : ''
  if (
    !VALID_PROVIDERS.includes(rawProvider) ||
    model.length > 120 ||
    /\p{C}/u.test(model)
  )
    throw Error('Check provider and model in Thread Titles.')
  return {
    provider: rawProvider,
    model,
    automatic: s.automatic === true,
  }
}

let disposed = false
export function deactivate() {
  disposed = true
}

export default function activate(orca) {
  disposed = false
  let lastError,
    lastErrorAt = 0
  let busy = false,
    last
  const notify = (body) =>
    orca.host.call('notifications.show', { title: 'Thread Titles', body })

  async function panelState() {
    const [config, { providers, detected }] = await Promise.all([
      settings(orca),
      installedProviders(),
    ])
    const activeProvider =
      config.provider === 'off'
        ? null
        : config.provider === 'auto'
          ? (providers.find((p) => p.default)?.id ?? providers[0]?.id ?? null)
          : config.provider
    return {
      settings: config,
      providers,
      detected,
      activeProvider,
      canUndo: Boolean(last),
    }
  }

  orca.panels.handle('config.get', () => panelState())

  orca.panels.handle('config.set', async (patch) => {
    const current = await settings(orca)
    const nextProvider =
      patch?.provider !== undefined ? patch.provider : current.provider
    if (!VALID_PROVIDERS.includes(nextProvider))
      throw Error('Unsupported provider.')
    let nextModel =
      patch?.model !== undefined
        ? String(patch.model).trim()
        : nextProvider !== current.provider
          ? ''
          : current.model
    if (nextModel.length > 120 || /\p{C}/u.test(nextModel))
      throw Error('Invalid model ID.')
    if (nextProvider === 'off') nextModel = ''
    const nextAutomatic =
      patch?.automatic !== undefined
        ? patch.automatic === true
        : current.automatic

    if (nextProvider !== current.provider)
      await orca.host.call('settings.set', {
        key: 'provider',
        value: nextProvider,
      })
    if (nextModel !== current.model)
      await orca.host.call('settings.set', { key: 'model', value: nextModel })
    if (nextAutomatic !== current.automatic)
      await orca.host.call('settings.set', {
        key: 'automatic',
        value: nextAutomatic,
      })
    return panelState()
  })

  orca.panels.handle('models.list', async (input) => {
    const provider = input?.provider
    if (!SUPPORTED_PROVIDERS.includes(provider)) return { models: [] }
    return providerModels(provider)
  })

  async function run(action, event) {
    const auto = action === 'auto',
      undo = action === 'undo'
    if (busy) return { ok: false, message: 'Already updating title.' }
    busy = true
    try {
      const config = await settings(orca)
      if (auto && (!config.automatic || config.provider === 'off'))
        return { ok: false }
      if (!undo && config.provider === 'off')
        throw Error('Thread Titles is off. Choose a provider in Thread Titles.')
      if (auto) {
        const ctx = await orca.host.call('workspace.readContext')
        if (
          !ctx?.workspaceId ||
          ctx.workspaceId !== (event.workspaceListId ?? event.workspaceId)
        )
          return { ok: false }
        let focus
        try {
          focus = selected(event.workspaceId)
        } catch {
          return { ok: false }
        }
        if (
          !event.paneKey?.startsWith(
            'structured-agent-session-' + focus.id + ':',
          ) ||
          focus.alias ||
          focus.source
        )
          return { ok: false }
      }
      const before = await snapshot(orca, !undo)
      if (
        auto &&
        (!before.initial ||
          before.paneKey !== event.paneKey ||
          before.workspace !== event.workspaceId ||
          before.alias ||
          before.source)
      )
        return { ok: false }
      if (
        undo &&
        (!last ||
          last.provider !== before.provider ||
          last.id !== before.id ||
          last.profile !== before.profile ||
          last.workspace !== before.workspace ||
          before.title !== last.title ||
          before.name !== last.title ||
          before.alias !== last.alias)
      )
        throw Error('No unchanged title to undo in this chat.')
      const current = async () => {
        const now = await snapshot(orca, !undo)
        if (
          (await orca.host.call('workspace.readContext'))?.workspaceId !==
            before.contextId ||
          disposed ||
          !equal(before, now) ||
          !equal(config, await settings(orca)) ||
          !equal(selected(before.workspace), pickTarget(before))
        )
          throw Error('Chat, focus or settings changed. Retry.')
      }
      let title
      if (undo) title = last.previous
      else {
        const { providers } =
          config.provider === 'auto'
            ? await installedProviders()
            : { providers: [] }
        const namingProvider = resolveProvider(
          before.provider,
          config.provider,
          providers,
        )
        await current()
        title = await nameChat(before, config, namingProvider)
      }
      await current()
      if (title === before.title) {
        const message = 'Title already matches.'
        await notify(message)
        return { ok: true, message }
      }
      const result = await cli(
        'chat',
        'rename',
        '--session',
        before.address,
        '--name',
        title,
      )
      if (!result.applied || result.name !== title)
        throw Error('Check the title in Orca. Rename was not confirmed.')
      last =
        !undo && before.title && !before.title.startsWith('-')
          ? {
              provider: before.provider,
              id: before.id,
              profile: before.profile,
              workspace: before.workspace,
              alias: before.alias,
              previous: before.title,
              title,
            }
          : undefined
      const message = undo
        ? 'Previous title restored.'
        : 'Chat renamed to “' +
          title +
          '”.' +
          (last ? ' Run Undo thread title to restore.' : '')
      await notify(message)
      orca.panels.post('state.changed', { canUndo: Boolean(last) })
      return { ok: true, message, title }
    } catch (e) {
      // Shortcut repeats can arrive just after a fast failure.
      if (lastError !== e.message || Date.now() - lastErrorAt > 3000) {
        lastError = e.message
        lastErrorAt = Date.now()
        await notify(e.message)
      }
      return { ok: false, message: e.message }
    } finally {
      busy = false
    }
  }

  orca.panels.handle('action.regenerate', () => run('regenerate'))
  orca.panels.handle('action.undo', () => run('undo'))

  for (const id of ['regenerate', 'undo'])
    orca.commands.register(id, async () => {
      // Orca limits worker invocations to 30 s. Long jobs finish by notification.
      let timer
      try {
        await Promise.race([
          run(id),
          new Promise((resolve) => {
            timer = setTimeout(resolve, 22000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    })
  orca.events.on('agent.status.changed', (event) => {
    if (event.state === 'done' && event.workspaceId) return run('auto', event)
  })
}

function pickTarget({
  address,
  contextId,
  paneKey,
  title,
  messages,
  initial,
  ...target
}) {
  return target
}
