import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { join, isAbsolute, resolve } from 'node:path'
import { homedir, tmpdir, userInfo } from 'node:os'

function augmentedPath(rawPath = process.env.PATH || '') {
  const home = homedir()
  const extra = [
    join(home, '.local', 'bin'),
    join(home, '.grok', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.cargo', 'bin'),
    '/usr/bin',
    '/bin',
  ]
  const seen = new Set()
  const parts = []
  for (const dir of [...rawPath.split(':'), ...extra]) {
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    parts.push(dir)
  }
  return parts.join(':')
}

export function resolveBinary(name, env = environment()) {
  if (!name || name.includes('/')) return name
  for (const dir of (env.PATH || '').split(':')) {
    if (!dir) continue
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {}
  }
  return name
}

const STRIP_CHILD_ENV = [
  'ELECTRON_RUN_AS_NODE',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_CHAT_SCRATCH_DIR',
  'ORCA_CHAT_VISUALS_DIR',
  'ORCA_ENVIRONMENT',
  'ORCA_PAIRING_CODE',
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_HOST_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_DESKTOP_APP_VERSION',
  'CLAUDE_EFFORT',
  'CLAUDE_PID',
  'CLAUDE_AGENT_SDK_VERSION',
]

export function environment() {
  const env = { ...process.env }
  for (const key of STRIP_CHILD_ENV) delete env[key]
  env.PATH = augmentedPath(env.PATH)
  if (!env.USER) {
    try {
      env.USER = userInfo().username
    } catch {}
  }
  if (!env.LOGNAME && env.USER) env.LOGNAME = env.USER
  return env
}
export const dataDir = () =>
  process.env.ORCA_USER_DATA_PATH ||
  join(
    homedir(),
    process.platform === 'darwin' ? 'Library/Application Support' : '.config',
    'orca',
  )
// The packaged launcher selects Bun, Orca Agents or Electron's Node mode.
// Finder often gives workers a PATH without the terminal's orca symlink.
export function launcher(runtime = process) {
  if (runtime.platform !== 'darwin') return 'orca'
  for (const path of [
    runtime.resourcesPath,
    runtime.env.ORCA_APP_RESOURCES_PATH,
    runtime.execPath,
  ]) {
    if (typeof path !== 'string' || !isAbsolute(path)) continue
    const app = path.match(/^(.+?\.app\/Contents)\//)
    if (app) return join(app[1], 'Resources', 'bin', 'orca')
  }
  return 'orca'
}

export function diagnostic(operation, failure) {
  const prefix = 'Orca ' + operation + ': '
  if (
    failure.code === 'ENOENT' ||
    failure.code === 'EACCES' ||
    failure.code === 127
  )
    return (
      prefix +
      'CLI unavailable. Update or reinstall Orca and restart the desktop app.'
    )
  if (failure.killed || failure.code === 'ETIMEDOUT')
    return prefix + 'timed out. Wait for Orca to finish loading and retry.'
  let code
  try {
    code = JSON.parse(failure.stdout).error.code
  } catch {}
  if (
    [
      'runtime_unavailable',
      'runtime_restarting',
      'runtime_not_running',
      'runtime_disconnected',
    ].includes(code)
  )
    return (
      prefix +
      'local runtime unavailable. Restart Orca with the same profile and retry.'
    )
  if (
    ['agent_unknown', 'agent_unavailable', 'agent_no_transcript'].includes(code)
  )
    return prefix + 'chat unavailable. Reopen the local chat and retry.'
  if (code === 'invalid_argument')
    return (
      prefix +
      'invalid request arguments. Update the Thread Titles plugin and retry.'
    )
  if (
    [
      'unknown_command',
      'method_not_found',
      'not_supported',
      'incompatible_runtime',
    ].includes(code)
  )
    return (
      prefix + 'command unsupported. Update Orca Desktop and its CLI together.'
    )
  return (
    prefix +
    'no confirmed response. Check the chat and run orca --version in Orca’s terminal.'
  )
}

export const SUPPORTED_PROVIDERS = ['codex', 'claude', 'grok']
const PROVIDER_LABELS = { codex: 'Codex', claude: 'Claude', grok: 'Grok' }

async function runCli(timeout, ...args) {
  const env = environment()
  // Never inherit a paired-host selector, shell session or Electron/Bun mode.
  env.ORCA_USER_DATA_PATH = dataDir()
  if (process.platform === 'darwin')
    env.PATH = [env.PATH, '/usr/bin', '/bin'].filter(Boolean).join(':')
  try {
    const { stdout } = await promisify(execFile)(
      launcher(),
      [...args, '--environment', 'local', '--json'],
      { cwd: tmpdir(), env, timeout, maxBuffer: 8000000 },
    )
    const reply = JSON.parse(stdout)
    if (reply.ok === false || !reply.result)
      throw Object.assign(new Error(), { stdout })
    return reply.result
  } catch (error) {
    throw Error(diagnostic(args.slice(0, 2).join(' '), error))
  }
}

export function cli(...args) {
  return runCli(7000, ...args)
}

export async function installedProviders() {
  try {
    const res = await runCli(7000, 'agent', 'installed')
    const list = Array.isArray(res?.agents) ? res.agents : []
    const providers = list
      .filter((a) => SUPPORTED_PROVIDERS.includes(a?.id))
      .map((a) => ({
        id: a.id,
        name: a.name || PROVIDER_LABELS[a.id] || a.id,
        default: a.default === true,
      }))
    return { providers, detected: true }
  } catch {
    return {
      providers: SUPPORTED_PROVIDERS.map((id) => ({
        id,
        name: PROVIDER_LABELS[id],
        default: false,
      })),
      detected: false,
    }
  }
}

const ACCOUNT_ENV_VARS = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  grok: 'GROK_HOME',
}

export async function providerModels(agent) {
  if (!SUPPORTED_PROVIDERS.includes(agent)) return { models: [] }
  try {
    const res = await runCli(20000, 'agent', 'models', '--agent', agent)
    const raw = Array.isArray(res?.models) ? res.models : []
    const models = raw
      .filter((m) => typeof m?.id === 'string' && m.id.trim())
      .map((m) => ({
        id: m.id.trim(),
        label:
          typeof m.label === 'string' && m.label.trim()
            ? m.label.trim()
            : m.id.trim(),
        isDefault: m.isDefault === true,
      }))
    return { models }
  } catch (error) {
    return { models: [], error: error.message }
  }
}

export function providerAccountEnv(provider, preferred) {
  const expectedVar = ACCOUNT_ENV_VARS[provider]
  if (!expectedVar) return {}
  // Setting CLAUDE_CONFIG_DIR even to ~/.claude changes Claude Code's macOS
  // Keychain service hash and hides the default terminal login. Only set it
  // for non-default Orca-managed account directories.
  const defaultHome = resolve(join(homedir(), '.' + provider))
  const pick = (variable, path) => {
    if (
      variable !== expectedVar ||
      typeof path !== 'string' ||
      !isAbsolute(path) ||
      !existsSync(path)
    )
      return null
    if (resolve(path) === defaultHome) return {}
    return { [expectedVar]: path }
  }
  const preferredPick = pick(preferred?.variable, preferred?.path)
  if (preferredPick) return preferredPick
  try {
    const root = dataDir()
    const rows = query(join(root, 'agent-session-domain.db'), (db) =>
      db
        .prepare(
          `
 SELECT json_extract(record_json,'$.launchedAccount.accountHome.variable') launchedVar,
 json_extract(record_json,'$.launchedAccount.accountHome.path') launchedPath,
 json_extract(record_json,'$.accountHome.variable') homeVar,
 json_extract(record_json,'$.accountHome.path') homePath
 FROM agent_session_records
 WHERE json_extract(record_json,'$.provider')=?
   AND json_extract(record_json,'$.location.executionHostId')='local'
 ORDER BY rowid DESC LIMIT 20`,
        )
        .all(provider),
    )
    for (const row of rows) {
      for (const [variable, path] of [
        [row.launchedVar, row.launchedPath],
        [row.homeVar, row.homePath],
      ]) {
        const chosen = pick(variable, path)
        if (chosen) return chosen
      }
    }
  } catch {}
  return {}
}

// Plugin workspace IDs may be opaque identity keys. Persisted tabs use
// repoId::path, including existing checkouts and non-Git folder projects.
export async function workspaceKey(orca, id) {
  if (!id.startsWith('identity:')) return id
  let listing
  try {
    listing = await orca.host.call('workspace.list')
  } catch {
    throw Error(
      'Workspace listing unavailable. Update Orca and check workspace access.',
    )
  }
  const rows = listing?.workspaces?.filter((row) => row.id === id)
  if (rows?.length !== 1)
    throw Error(
      'Focused workspace missing or ambiguous. Reselect it after Orca finishes loading.',
    )
  const [row] = rows
  if (
    (row.hostId ?? 'local') !== 'local' ||
    !['worktree', 'folder'].includes(row.kind) ||
    typeof row.projectId !== 'string' ||
    !row.projectId ||
    typeof row.path !== 'string' ||
    !isAbsolute(row.path)
  )
    throw Error(
      'Cannot verify this workspace on the local host. Select a local chat.',
    )
  return row.projectId + '::' + row.path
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
export function activeProfile() {
  const { activeProfileId: profile } = JSON.parse(
    readFileSync(join(dataDir(), 'orca-profile-index.json'), 'utf8'),
  )
  if (typeof profile !== 'string' || !/^[\w-]+$/.test(profile)) throw Error()
  return profile
}

// SDK exposes only the workspace. Use persisted group focus, never recency.
export function selected(workspace) {
  let provider
  try {
    const root = dataDir()
    const profile = activeProfile()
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
 json_extract(record_json,'$.location.workspaceId') workspace,
 json_extract(record_json,'$.location.executionHostId') host,
 json_extract(record_json,'$.launchedAccount.accountHome.variable') launchedVar,
 json_extract(record_json,'$.launchedAccount.accountHome.path') launchedPath,
 json_extract(record_json,'$.accountHome.variable') homeVar,
 json_extract(record_json,'$.accountHome.path') homePath,
 json_extract(record_json,'$.provider') provider
 FROM agent_session_records WHERE session_id=?`,
        )
        .get(id),
    )
    provider = record?.provider
    if (
      record?.host !== 'local' ||
      record.workspace !== workspace ||
      typeof provider !== 'string' ||
      !provider
    )
      throw Error()
    const accountHome =
      record.launchedVar && record.launchedPath
        ? { variable: record.launchedVar, path: record.launchedPath }
        : record.homeVar && record.homePath
          ? { variable: record.homeVar, path: record.homePath }
          : null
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
      accountHome,
    }
  } catch {
    throw Error(
      'Select a local chat tab and wait a moment for Orca to save focus.',
    )
  }
}
export async function focusedChat(orca) {
  const context = await orca.host.call('workspace.readContext')
  if (!context?.workspaceId || process.platform === 'win32')
    throw Error('Select a local macOS or Linux workspace.')
  const workspace = await workspaceKey(orca, context.workspaceId)
  return { ...selected(workspace), contextId: context.workspaceId }
}

export async function snapshot(orca, withMessages = true, expected) {
  const target = await focusedChat(orca)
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
    paneKey: row.paneKey,
    title: row.title,
  }
  if (!withMessages) return state
  // Orca CLI enforces AGENT_READ_MAX_LIMIT = 100 for `agent read --limit`.
  const read = await cli('agent', 'read', '--id', address, '--limit', '100')
  if (!matches(read) || read.source !== 'chat' || !Array.isArray(read.entries))
    throw Error('Unexpected conversation.')
  const entries = read.entries.filter(
    (e) =>
      e.kind === 'message' &&
      ['user', 'assistant'].includes(e.role) &&
      typeof e.text === 'string' &&
      e.text.trim(),
  )
  const messages = entries.map(({ role, text }) => ({
    role,
    text: text.trim(),
  }))
  if (!messages.length) throw Error('No recent conversation text.')
  return {
    ...state,
    messages,
    truncatedEarlier: Boolean(read.limited),
    initial:
      !read.limited && entries.filter((e) => e.role === 'user').length === 1,
  }
}
