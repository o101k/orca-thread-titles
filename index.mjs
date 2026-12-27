import {
  SUPPORTED_PROVIDERS,
  snapshot,
  focusedChat,
  cli,
  selected,
  installedProviders,
  providerModels,
} from './orca.mjs'
import {
  canRestore,
  listHistory,
  recordRename,
  restoreTitle,
} from './history.mjs'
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

  orca.panels.handle('history.list', async (input) => {
    const chat = await focusedChat(orca).catch(() => null)
    return listHistory(chat, input)
  })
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

    if (nextProvider !== current.provider)
      await orca.host.call('settings.set', {
        key: 'provider',
        value: nextProvider,
      })
    if (nextModel !== current.model)
      await orca.host.call('settings.set', { key: 'model', value: nextModel })
    return panelState()
  })

  orca.panels.handle('models.list', async (input) => {
    const provider = input?.provider
    if (!SUPPORTED_PROVIDERS.includes(provider)) return { models: [] }
    return providerModels(provider)
  })

  async function run(action, input) {
    const generate = action === 'regenerate'
    const undo = action === 'undo'
    if (busy) return { ok: false, message: 'Already updating title.' }
    busy = true
    try {
      const config = await settings(orca)
      if (generate && config.provider === 'off')
        throw Error('Thread Titles is off. Choose a provider in Thread Titles.')
      const before = await snapshot(orca, generate)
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
        const now = await snapshot(orca, generate)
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
      else if (action === 'restore') {
        const selection = restoreTitle(before, input)
        if ('confirmTitle' in selection) return selection
        title = selection.title
      } else {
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
        const generated = await nameChat(before, config, namingProvider)
        if (generated.declined)
          throw Error('The model declined to write a title for this thread.')
        title = generated.title
      }
      await current()
      if (title === before.title || (generate && title === 'New thread')) {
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
        !undo && canRestore(before.title)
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
      let warning = ''
      try {
        recordRename(before, action, title)
      } catch {
        warning = ' Could not save rename history.'
      }
      const message = undo
        ? 'Previous title restored.'
        : (generate ? 'Chat renamed to “' : 'Restored “') +
          title +
          '”.' +
          (last ? ' Run Undo thread title to restore.' : '')
      await notify(message + warning)
      orca.panels.post('state.changed', { canUndo: Boolean(last) })
      return { ok: true, message: message + warning, title }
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
  orca.panels.handle('action.restore', (input) => run('restore', input))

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
}

function pickTarget({
  address,
  contextId,
  paneKey,
  title,
  messages,
  truncatedEarlier,
  initial,
  ...target
}) {
  return target
}
