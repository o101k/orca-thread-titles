import { randomUUID } from 'node:crypto'
import { snapshot, cli, selected } from './orca.mjs'
import { nameChat, route } from './providers.mjs'
import { isDeepStrictEqual as equal } from 'node:util'

export async function settings(orca) {
  const { settings: s } = await orca.host.call('settings.get')
  const {
    provider = 'same-agent',
    model = '',
    guidance = 'Use 3–7 words.',
    automatic = false,
  } = s
  if (
    !['same-agent', 'codex', 'claude', 'grok', 'off'].includes(provider) ||
    typeof model !== 'string' ||
    !/^([a-zA-Z0-9][\w.-]{0,79})?$/.test(model) ||
    typeof guidance !== 'string' ||
    guidance.length > 160 ||
    /\p{C}/u.test(guidance)
  )
    throw Error('Check provider, model and title guidance.')
  const pins = {}
  for (const key of ['claudeEmail', 'claudeOrg', 'grokUser', 'grokTeam']) {
    const v = s[key] ?? ''
    if (typeof v !== 'string' || v.length > 150 || /\p{C}/u.test(v))
      throw Error('Check account settings.')
    pins[key] = v.trim()
  }
  return { provider, model, guidance, automatic: automatic === true, ...pins }
}

let disposed = false,
  cancelPending
export function deactivate() {
  disposed = true
  cancelPending?.()
}
export default function activate(orca) {
  disposed = false
  let lastError,
    lastErrorAt = 0
  let busy = false,
    last
  const notify = (body) =>
    orca.host.call('notifications.show', { title: 'Thread Titles', body })
  let pending
  orca.panels.handle('confirmation.get', () => {
    if (!pending) return null
    pending.seen = true
    return pending.prompt
  })
  orca.panels.handle('confirmation.answer', (answer) => {
    if (!pending || !pending.seen || answer?.id !== pending.prompt.id)
      return false
    pending.finish(
      answer.accept === true &&
        (!pending.prompt.verifyAccount || answer.sameAccount === true),
    )
    return true
  })
  function confirmTitle(target, account) {
    return new Promise((resolve) => {
      const expires = Date.now() + 45000
      const prompt = {
        id: randomUUID(),
        account,
        verifyAccount: target.provider !== 'codex',
        title: target.title || 'Untitled chat',
        expires,
      }
      const timer = setTimeout(() => finish(false), 45000)
      const hint = setTimeout(() => {
        if (!pending?.seen)
          void notify(
            'Open Thread Titles in the right sidebar to confirm within 45 seconds.',
          ).catch(() => finish(false))
      }, 500)
      function finish(accept) {
        if (pending?.prompt !== prompt) return
        pending = undefined
        cancelPending = undefined
        clearTimeout(timer)
        clearTimeout(hint)
        resolve(accept && Date.now() < expires && !disposed)
        orca.panels.post('confirmation.changed', {})
      }
      pending = { prompt, finish, seen: false }
      cancelPending = () => finish(false)
      orca.panels.post('confirmation.changed', {})
    })
  }
  async function run(action, event) {
    const auto = action === 'auto',
      undo = action === 'undo'
    if (busy) return
    busy = true
    try {
      const config = await settings(orca)
      if (auto && (!config.automatic || config.provider === 'off')) return
      if (!undo && config.provider === 'off')
        throw Error('Enable a naming provider in Settings.')
      if (auto) {
        const ctx = await orca.host.call('workspace.readContext')
        if (
          !ctx?.workspaceId ||
          ctx.workspaceId !== (event.workspaceListId ?? event.workspaceId)
        )
          return
        let focus
        try {
          focus = selected(event.workspaceId)
        } catch {
          return
        }
        if (
          !event.paneKey?.startsWith(
            'structured-agent-session-' + focus.id + ':',
          ) ||
          focus.provider !== 'codex' ||
          !['same-agent', 'codex'].includes(config.provider) ||
          focus.alias ||
          focus.source
        )
          return
      }
      let approved
      if (action === 'regenerate') {
        const target = await snapshot(orca, false)
        if (!(await confirmTitle(target, route(target, config)))) return
        if (
          !equal(target, await snapshot(orca, false)) ||
          !equal(config, await settings(orca)) ||
          disposed
        )
          throw Error('Chat, focus or settings changed. Retry.')
        approved = target
      }
      const before = await snapshot(
        orca,
        !undo,
        auto ? 'codex' : approved?.provider,
      )
      if (approved) {
        const { messages, initial, ...actual } = before
        if (!equal(approved, actual)) throw Error('Chat changed. Retry.')
      }
      if (
        auto &&
        (before.provider !== 'codex' ||
          !before.initial ||
          before.paneKey !== event.paneKey ||
          before.workspace !== event.workspaceId ||
          before.alias ||
          before.source)
      )
        return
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
        const now = await snapshot(
          orca,
          !undo,
          auto ? 'codex' : approved?.provider,
        )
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
        await current()
        title = await nameChat(before, config)
      }
      await current()
      if (title === before.title) return notify('Title already matches.')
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
      await notify(
        undo
          ? 'Previous title restored.'
          : 'Chat renamed.' +
              (last ? ' Run Undo thread title to restore.' : ''),
      )
    } catch (e) {
      // Shortcut repeats can arrive just after a fast failure.
      if (lastError !== e.message || Date.now() - lastErrorAt > 3000) {
        lastError = e.message
        lastErrorAt = Date.now()
        await notify(e.message)
      }
    } finally {
      busy = false
    }
  }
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
