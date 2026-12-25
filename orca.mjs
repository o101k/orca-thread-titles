import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

export function environment() {
  return Object.fromEntries(
    [
      'HOME',
      'PATH',
      'TMPDIR',
      'LANG',
      'XDG_CONFIG_HOME',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  )
}
const dataDir = () =>
  process.env.ORCA_USER_DATA_PATH ||
  join(
    homedir(),
    process.platform === 'darwin' ? 'Library/Application Support' : '.config',
    'orca',
  )
export async function cli(...args) {
  try {
    const { stdout } = await promisify(execFile)('orca', [...args, '--json'], {
      cwd: tmpdir(),
      env: { ...environment(), ORCA_USER_DATA_PATH: dataDir() },
      timeout: 7000,
      maxBuffer: 4000000,
    })
    const { result } = JSON.parse(stdout)
    if (result) return result
  } catch {}
  throw Error(
    'Orca ' +
      args.slice(0, 2).join(' ') +
      ' failed. Check CLI, local session and app version.',
  )
}
function query(path, fn) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('BEGIN')
    return fn(db)
  } finally {
    db.close()
  }
}
// SDK exposes only the workspace. Use persisted group focus, never recency.
export function selected(workspace) {
  let provider
  try {
    const root = dataDir()
    const profile = JSON.parse(
      readFileSync(join(root, 'orca-profile-index.json'), 'utf8'),
    ).activeProfileId
    if (!/^[\w-]+$/.test(profile) || !profile) throw Error()
    const tab = query(
      join(root, 'profiles', profile, 'profile-state.db'),
      (db) => {
        const stmt = db.prepare(
          "SELECT payload FROM profile_state_document_parts WHERE domain='workspaceSession' AND part_key=?",
        )
        const read = (key) =>
          JSON.parse(stmt.get(JSON.stringify([key, workspace])).payload)
        const group = read('activeGroupIdByWorktree')
        const id = read('tabGroups').find((g) => g.id === group).activeTabId
        return read('unifiedTabs').find(
          (t) => t.id === id && t.groupId === group,
        )
      },
    )
    if (
      tab.contentType !== 'agent-session' ||
      tab.worktreeId !== workspace ||
      (tab.executionHostId ?? 'local') !== 'local' ||
      !/^\w[\w-]{0,127}$/.test(tab.entityId) ||
      !tab.entityId
    )
      throw Error()
    const id = tab.entityId
    const record = query(join(root, 'agent-session-domain.db'), (db) =>
      db
        .prepare(
          `
 SELECT json_extract(record_json,'$.conversationNameSource') source,
 json_extract(record_json,'$.conversationName') name,
 json_extract(record_json,'$.accountHome.path') home,
 json_extract(record_json,'$.launchedAccount.accountHome.path') launched,
 json_extract(record_json,'$.launchedAccount.route') route,
 json_extract(record_json,'$.location.workspaceId') workspace,
 json_extract(record_json,'$.location.executionHostId') host,
 json_extract(record_json,'$.accountHome.variable') variable,
 json_extract(record_json,'$.launchedAccount.accountId') accountId,
 json_array_length(record_json,'$.pastConversations') history,
 json_extract(record_json,'$.provider') provider
 FROM agent_session_records WHERE session_id=?`,
        )
        .get(id),
    )
    provider = record?.provider
    if (
      record.host !== 'local' ||
      record.workspace !== workspace ||
      !['claude', 'codex', 'grok'].includes(provider) ||
      record.home !== join(homedir(), '.' + provider) ||
      record.history > 0 ||
      (provider === 'claude' &&
        (record.variable !== 'CLAUDE_CONFIG_DIR' ||
          record.launched !== record.home ||
          record.route !== 'system')) ||
      (provider === 'grok' &&
        (record.variable !== 'GROK_HOME' || record.accountId != null)) ||
      (record.launched && record.launched !== record.home) ||
      (record.route && record.route !== 'system')
    )
      throw Error()
    return {
      workspace,
      provider,
      profile,
      id,
      tab: tab.id,
      focusedAt: tab.lastFocusedAt,
      alias: tab.customLabel,
      source: record.source,
      name: record.name,
    }
  } catch {
    // Refuse before agent read. Never reroute an unsupported chat to Codex.
    if (provider === 'claude')
      throw Error(
        'Select a local Claude chat with a verified system login. No messages sent.',
      )
    if (provider === 'antigravity')
      throw Error(
        'Antigravity cannot confirm tool isolation. No messages sent.',
      )
    if (['grok', 'cursor', 'grok-build'].includes(provider))
      throw Error(
        'Select a local Grok Build chat with a verified system login. No messages sent.',
      )
    throw Error(
      'Select a local system-account chat and wait for Orca to save focus.',
    )
  }
}
export async function snapshot(orca, withMessages = true, expected) {
  const context = await orca.host.call('workspace.readContext')
  if (!context?.workspaceId || process.platform === 'win32')
    throw Error('Select a local macOS or Linux workspace.')
  let workspace = context.workspaceId
  if (workspace.startsWith('identity:')) {
    const { worktree } = await cli('worktree', 'show', '--worktree', workspace)
    if (
      !worktree?.id ||
      'identity:' + worktree.identity?.key !== workspace ||
      (worktree.hostId ?? 'local') !== 'local'
    )
      throw Error('Cannot confirm local workspace.')
    workspace = worktree.id
  }
  const target = selected(workspace)
  if (expected && target.provider !== expected)
    throw Error('Chat provider changed. Retry.')
  const address = 'orca_session_id:' + target.id
  const show = await cli('agent', 'show', '--id', address)
  const row = show.places?.[0]
  const matches = (r) =>
    r?.orcaSessionId === target.id &&
    r.kind === 'chat' &&
    r.agent === target.provider
  if (
    show.kind !== 'chat' ||
    show.orcaSessionId !== target.id ||
    show.places.length !== 1 ||
    !matches(row) ||
    row.worktreeId !== target.workspace ||
    (row.hostId ?? 'local') !== 'local'
  )
    throw Error('Ambiguous or foreign chat.')
  const state = {
    ...target,
    address,
    contextId: context.workspaceId,
    paneKey: row.paneKey,
    title: row.title,
  }
  if (!withMessages) return state
  const read = await cli('agent', 'read', '--id', address, '--limit', '40')
  if (!matches(read) || read.source !== 'chat' || !Array.isArray(read.entries))
    throw Error('Unexpected conversation.')
  const entries = read.entries.filter(
    (e) =>
      e.kind === 'message' &&
      ['user', 'assistant'].includes(e.role) &&
      typeof e.text === 'string' &&
      e.text.trim(),
  )
  const messages = entries
    .slice(-12)
    .map(({ role, text }) => ({ role, text: text.trim().slice(-900) }))
  if (!messages.length) throw Error('No recent conversation text.')
  return {
    ...state,
    messages,
    initial:
      !read.limited && entries.filter((e) => e.role === 'user').length === 1,
  }
}
