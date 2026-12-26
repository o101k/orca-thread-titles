import {
  launcher,
  diagnostic,
  workspaceKey,
  installedProviders,
  providerModels,
  providerAccountEnv,
  environment,
} from './orca.mjs'
import { desktopSmoke } from './desktop-smoke.mjs'
import { claude, resolveProvider } from './providers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { listHistory, recordRename, restoreTitle } from './history.mjs'
import activate, { settings } from './index.mjs'
import { parseTitle, parseTitleResponse, generate } from './codex.mjs'
import {
  limitTitleMessage,
  formatThreadTitleContext,
  buildThreadTitlePrompt,
  EARLIER_CONTENT_TRUNCATION_MARKER,
} from './prompt.mjs'

test('rejects malformed and hostile output and unwraps fenced JSON', () => {
  for (const title of [
    '',
    'title',
    'Title',
    '<script>',
    'Line\nbreak',
    '\u202eabc',
    'x'.repeat(73),
    'Title: bad',
    'https://example.org',
  ])
    assert.throws(() => parseTitle(JSON.stringify({ title })))
  assert.equal(parseTitle('{"title":"修复登录"}'), '修复登录')
  assert.equal(
    parseTitle('```json\n{"title":"Fix retry delay"}\n```'),
    'Fix retry delay',
  )
  assert.deepEqual(
    parseTitleResponse('{"title":"","needsRefinement":false,"declined":true}'),
    { declined: true, title: '' },
  )
})

test('formatThreadTitleContext preserves first user message, splits user budget, and avoids lone surrogates', () => {
  // Head+tail truncation preserves start and end and never splits surrogate pairs
  const emojiText = 'A'.repeat(10) + '🚀'.repeat(20) + 'Z'.repeat(10)
  const limited = limitTitleMessage(emojiText, 40)
  assert.match(limited, /^A+\n\[Content truncated\]\n.*Z+$/)
  assert.equal(limited.isWellFormed(), true)

  // Long conversation (>12 messages) always retains the opening user message and later user turns
  const longMessages = [
    { role: 'user', text: 'Overhaul QR sharing across desktop and mobile' },
    { role: 'assistant', text: 'Here is a plan for QR sharing.' },
  ]
  for (let i = 1; i <= 15; i++) {
    longMessages.push({
      role: 'user',
      text: `Follow-up step ${i}: check CI status and lint`,
    })
    longMessages.push({
      role: 'assistant',
      text: `Completed step ${i}: ` + 'x'.repeat(600),
    })
  }
  const formatted = formatThreadTitleContext(longMessages)
  assert.ok(formatted.startsWith(EARLIER_CONTENT_TRUNCATION_MARKER))
  assert.match(formatted, /USER:\nOverhaul QR sharing across desktop and mobile/)
  assert.match(formatted, /USER:\nFollow-up step 15: check CI status and lint/)
  assert.ok(formatted.length <= 8000)

  // Propagates truncatedEarlier marker from Orca read.limited
  const shortTruncated = formatThreadTitleContext(
    [{ role: 'user', text: 'Check logs' }],
    { truncatedEarlier: true },
  )
  assert.equal(
    shortTruncated,
    `${EARLIER_CONTENT_TRUNCATION_MARKER}USER:\nCheck logs`,
  )

  // buildThreadTitlePrompt uses T3 Code regenerate prompt with previousTitle
  const built = buildThreadTitlePrompt({
    messages: [
      { role: 'user', text: 'Review subagent monitoring risks' },
      { role: 'assistant', text: 'Found a Codex roster bug.' },
    ],
    previousTitle: 'Old title',
  })
  assert.match(built.instructions, /The previous title was "Old title"\./)
  assert.match(built.instructions, /Read all USER messages first, from first to last/)
  assert.doesNotMatch(built.instructions, /Prefer recent goals|naming the latest task/i)
  assert.match(built.input, /^Thread contents:\nUSER:\nReview subagent monitoring risks/)
  assert.deepEqual(built.outputSchema.required, [
    'title',
    'needsRefinement',
    'declined',
  ])

  // Initial prompt when no previousTitle and initial=true
  const initialBuilt = buildThreadTitlePrompt({
    messages: [{ role: 'user', text: 'Fix login redirect loop' }],
    initial: true,
  })
  assert.match(initialBuilt.instructions, /silently reduce the request to:/)
  assert.match(initialBuilt.input, /^User message:\nFix login redirect loop$/)
  assert.deepEqual(initialBuilt.outputSchema.required, [
    'title',
    'needsRefinement',
  ])
})

test('resolveProvider picks explicit provider or enabled Orca provider', () => {
  const installed = [
    { id: 'claude', name: 'Claude Code', default: false },
    { id: 'codex', name: 'Codex', default: true },
  ]
  assert.equal(resolveProvider('antigravity', 'claude', installed), 'claude')
  assert.equal(resolveProvider('claude', 'codex', installed), 'codex')
  assert.equal(resolveProvider('claude', 'auto', installed), 'claude')
  assert.equal(resolveProvider('antigravity', 'auto', installed), 'codex')
  assert.equal(
    resolveProvider('antigravity', 'auto', [
      { id: 'grok', name: 'Grok', default: false },
    ]),
    'grok',
  )
  assert.throws(() => resolveProvider('codex', 'off', installed), /is off/)
  assert.throws(() => resolveProvider('antigravity', 'auto', []), /No supported/)
})

test('settings migrates legacy same-agent and ignores removed keys', async () => {
  const s = await settings({
    host: {
      call: async () => ({
        settings: {
          provider: 'same-agent',
          model: ' claude-haiku-4-5 ',
          automatic: true,
          claudeEmail: 'old@example.com',
          claudeOrg: 'old-org',
          grokUser: '1',
          grokTeam: '2',
          guidance: 'legacy',
        },
      }),
    },
  })
  assert.deepEqual(s, {
    provider: 'auto',
    model: 'claude-haiku-4-5',
  })
})

test('history migrates old rows and pages through all changes by chat and profile', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-history-'))
  const old = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = root
  t.after(() => {
    if (old === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = old
    rmSync(root, { force: true, recursive: true })
  })
  const activateProfile = (activeProfileId) => {
    mkdirSync(join(root, 'profiles', activeProfileId), { recursive: true })
    writeFileSync(
      join(root, 'orca-profile-index.json'),
      JSON.stringify({ activeProfileId }),
    )
  }
  const chat = {
    profile: 'one',
    workspace: 'w',
    provider: 'codex',
    id: 'abc',
    title: 'Old',
  }
  activateProfile(chat.profile)
  const db = new DatabaseSync(
    join(root, 'profiles', chat.profile, 'thread-titles-history.db'),
  )
  db.exec(`CREATE TABLE renames (
    id INTEGER PRIMARY KEY, changedAt INTEGER, action TEXT, previous TEXT, title TEXT
  );
  INSERT INTO renames VALUES (1, 123, 'regenerate', 'Old', 'First')`)
  db.close()
  assert.deepEqual(listHistory(chat).entries, [])
  const {
    key,
    entries: [legacy],
  } = listHistory(chat, { all: true })
  assert.equal(legacy.legacy, true)
  const reuse = { key, id: legacy.id, field: 'title' }
  assert.deepEqual(restoreTitle(chat, reuse), { confirmTitle: 'Old' })
  assert.throws(
    () => restoreTitle(chat, { ...reuse, confirmTitle: 'Changed' }),
    /changed/,
  )
  assert.deepEqual(restoreTitle(chat, { ...reuse, confirmTitle: 'Old' }), {
    title: 'First',
  })

  for (let i = 0; i < 51; i++) recordRename(chat, 'regenerate', String(i))
  const first = listHistory(chat)
  assert.equal(first.entries.length, 50)
  assert.equal(first.entries[0].title, '50')
  assert.equal(first.entries.at(-1).title, '1')
  recordRename(chat, 'regenerate', 'Newer')
  const older = listHistory(chat, { cursor: first.cursor })
  assert.equal(older.cursor, null)
  assert.deepEqual(
    older.entries.map((e) => e.title),
    ['0'],
  )
  const input = { key, id: older.entries[0].id, field: 'title' }
  assert.equal(restoreTitle(chat, input).title, '0')
  for (const field of ['id', 'workspace', 'provider', 'profile']) {
    const other = { ...chat, [field]: 'other' }
    activateProfile(other.profile)
    const page = listHistory(other)
    assert.deepEqual(page.entries, [])
    assert.throws(() => restoreTitle(other, input), /Chat changed/)
    assert.throws(
      () => restoreTitle(other, { ...input, key: page.key }),
      /No matching/,
    )
  }
  activateProfile(chat.profile)
  const other = { ...chat, id: 'elsewhere', title: '--help' }
  recordRename(other, 'regenerate', 'Other')
  assert.deepEqual(listHistory(other).entries[0].restorable, ['title'])
  const all = listHistory(chat, { all: true })
  assert.deepEqual(all.entries[0].restorable, [])
  assert.throws(
    () =>
      restoreTitle(other, {
        key: listHistory(other).key,
        id: all.entries[0].id,
        field: 'previous',
      }),
    /cannot be restored/,
  )
  assert.equal(
    listHistory(null, { all: true }).entries.every((e) => !e.restorable.length),
    true,
  )
})

test('worker entry, real Orca models, managed account env, and providers', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-test-'))
  const old = process.env.PATH
  process.env.PATH = root + ':' + old
  process.env.ORCA_USER_DATA_PATH = root
  t.after(() => {
    process.env.PATH = old
    delete process.env.ORCA_USER_DATA_PATH
    rmSync(root, { force: true, recursive: true })
  })
  function write(name, content) {
    writeFileSync(join(root, name), content, { mode: 0o700 })
  }
  function save(name, value) {
    write(name, JSON.stringify(value))
  }
  function read(name) {
    return JSON.parse(readFileSync(join(root, name)))
  }
  const profile = join(root, 'profiles', 'local-default')
  mkdirSync(profile, { recursive: true })
  save('orca-profile-index.json', { activeProfileId: 'local-default' })
  const db = new DatabaseSync(join(profile, 'profile-state.db'))
  db.exec('create table profile_state_document_parts(domain,part_key,payload)')
  const tab = {
    id: 'structured-agent-session-abc',
    entityId: 'abc',
    groupId: 'g',
    worktreeId: 'demo::/Project with spaces/main',
    contentType: 'agent-session',
    customLabel: null,
  }
  for (const [key, val] of Object.entries({
    activeGroupIdByWorktree: 'g',
    tabGroups: [{ id: 'g', activeTabId: tab.id }],
    unifiedTabs: [tab],
  }))
    db.prepare('insert into profile_state_document_parts values(?,?,?)').run(
      'workspaceSession',
      JSON.stringify([key, 'demo::/Project with spaces/main']),
      JSON.stringify(val),
    )
  db.close()
  const journal = new DatabaseSync(join(root, 'agent-session-domain.db'))
  journal.exec(
    'create table agent_session_records(session_id primary key,record_json)',
  )
  const managedClaudeDir = join(root, 'orca-managed-claude')
  mkdirSync(managedClaudeDir, { recursive: true })
  journal
    .prepare('insert or replace into agent_session_records values(?,?)')
    .run(
      'prev-claude',
      JSON.stringify({
        location: {
          workspaceId: 'demo::/Project with spaces/main',
          executionHostId: 'local',
        },
        provider: 'claude',
        launchedAccount: {
          accountHome: {
            variable: 'CLAUDE_CONFIG_DIR',
            path: managedClaudeDir,
          },
        },
      }),
    )
  const record = {
    location: {
      workspaceId: 'demo::/Project with spaces/main',
      executionHostId: 'local',
    },
    provider: 'codex',
  }
  function update(fields) {
    journal
      .prepare('insert or replace into agent_session_records values(?,?)')
      .run('abc', JSON.stringify({ ...record, ...fields }))
  }
  update({})
  t.after(() => journal.close())
  const paneKey = tab.id + ':leaf'
  const row = {
    kind: 'chat',
    agent: 'codex',
    orcaSessionId: 'abc',
    worktreeId: 'demo::/Project with spaces/main',
    paneKey,
    title: 'Old',
  }
  save('row', row)
  save('entries', [
    { kind: 'message', role: 'user', text: 'Color theme' },
    { kind: 'tool', text: 'PRIVATE TOOL' },
    { kind: 'message', role: 'assistant', text: 'Discuss timeout' },
    { kind: 'message', role: 'user', text: 'Fix retry delay $(touch BAD)' },
  ])
  write(
    'orca',
    `#!/usr/bin/env node
const fs=require('fs'),read=n=>JSON.parse(fs.readFileSync(__dirname+'/'+n)),a=process.argv.slice(2)
if(fs.existsSync(__dirname+'/unavailable')){
 console.log(JSON.stringify({ok:false,error:{code:'runtime_unavailable',message:'private fixture path'}}));process.exit(1)
}
if(a[0]==='agent'&&a[1]==='installed'){
 console.log(JSON.stringify({result:{agents:[
  {id:'claude',name:'Claude Code',default:true},
  {id:'codex',name:'Codex',default:false},
  {id:'antigravity',name:'Antigravity',default:false}
 ]}}))
 process.exit(0)
}
if(a[0]==='agent'&&a[1]==='models'){
 const agent=a[3]
 const models={
  claude:[{id:'claude-real-model-1',label:'Claude Real 1',isDefault:true}],
  codex:[{id:'gpt-5.4-mini',label:'GPT-5.4 Mini',isDefault:false}],
  grok:[{id:'grok-live-model',label:'Grok Live',isDefault:true}]
 }[agent]||[]
 console.log(JSON.stringify({result:{agent,models}}))
 process.exit(0)
}
const row=read('row')
if(a[1]==='show'&&fs.existsSync(__dirname+'/change-title'))
 fs.writeFileSync(__dirname+'/row',JSON.stringify({...row,title:'Edited meanwhile'}))
if(a[1]==='read'){
 const li=a.indexOf('--limit')
 if(li!==-1){
  const n=Number(a[li+1])
  if(!Number.isInteger(n)||n<1||n>100){
   console.log(JSON.stringify({ok:false,error:{code:'invalid_argument',message:'--limit can be at most 100.'}}));process.exit(1)
  }
 }
 fs.writeFileSync(__dirname+'/did-read','1')
}
if(a[0]==='worktree'||a.at(-3)!=='--environment'||a.at(-2)!=='local'||a[3]!=='orca_session_id:abc')process.exit(1)
const result={show:{...row,places:[row]},read:{...row,source:'chat',entries:read('entries')},rename:{applied:true,name:a[5]}}[a[1]]
if(a[1]==='rename')fs.writeFileSync(__dirname+'/rename',JSON.stringify(a))
console.log(JSON.stringify({result}))`,
  )
  write(
    'codex',
    `#!/usr/bin/env node
const fs=require('fs'),mode=()=>fs.readFileSync(__dirname+'/mode','utf8'),send=x=>console.log(JSON.stringify(x))
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {method,id,params}=JSON.parse(line)
 if(!id||mode()==='hang')return
 const result={initialize:{},'account/read':{account:mode()==='signedout'?null:{type:'apiKey'}},'model/list':{data:[{model:'gpt-6-luna',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]},'thread/start':{model:params.model,isolatedDynamicTools:true,thread:{id:'t'}},'turn/start':{turn:{id:'v'}}}[method]
 if(id>=3)fs.writeFileSync(__dirname+'/'+id,line)
 send({id,result})
 if(id===5){
 if(mode()==='race')fs.writeFileSync(__dirname+'/row',JSON.stringify({...JSON.parse(fs.readFileSync(__dirname+'/row')),title:'Manual'}))
 send({method:'item/completed',params:{threadId:'t',turnId:'v',item:{type:'agentMessage',text:'{"title":"Fix retry delay"}'}}})
 send({method:'turn/completed',params:{threadId:'t',turn:{id:'v',status:'completed'}}})
 }
})`,
  )

  // Discovery from Orca CLI returns exact unfiltered provider models
  const discovered = await installedProviders()
  assert.equal(discovered.detected, true)
  assert.deepEqual(
    discovered.providers.map((p) => p.id),
    ['claude', 'codex'],
  )
  const claudeModels = await providerModels('claude')
  assert.deepEqual(claudeModels.models, [
    { id: 'claude-real-model-1', label: 'Claude Real 1', isDefault: true },
  ])
  const grokModels = await providerModels('grok')
  assert.deepEqual(grokModels.models, [
    { id: 'grok-live-model', label: 'Grok Live', isDefault: true },
  ])

  // Resolves Orca's managed Claude account dir, but never sets CLAUDE_CONFIG_DIR for default ~/.claude
  assert.deepEqual(providerAccountEnv('claude'), {
    CLAUDE_CONFIG_DIR: managedClaudeDir,
  })
  const defaultClaudeDir = join(root, '.claude')
  mkdirSync(defaultClaudeDir, { recursive: true })
  const savedHome = process.env.HOME
  process.env.HOME = root
  process.env.ELECTRON_RUN_AS_NODE = '1'
  try {
    assert.deepEqual(
      providerAccountEnv('claude', {
        variable: 'CLAUDE_CONFIG_DIR',
        path: defaultClaudeDir,
      }),
      {},
    )
    const childEnv = environment()
    assert.ok(childEnv.USER)
    assert.equal(childEnv.ELECTRON_RUN_AS_NODE, undefined)
  } finally {
    process.env.HOME = savedHome
    delete process.env.ELECTRON_RUN_AS_NODE
  }

  const commands = {},
    notes = [],
    config = { provider: 'codex', model: 'test-model' }
  const manifest = JSON.parse(
    readFileSync(new URL('./orca-plugin.json', import.meta.url)),
  )
  const shortcut = manifest.contributes.keybindings.find(
    (k) => k.key === 'Cmd+Ctrl+Shift+R',
  )
  assert.equal(shortcut.command, 'regenerate')
  assert.deepEqual(
    manifest.contributes.settings.map((s) => s.key),
    ['provider', 'model'],
  )
  assert.equal(
    manifest.contributes.settings.find((s) => s.key === 'model').enum,
    undefined,
  )
  assert.equal(manifest.contributes.events, undefined)

  let focused = true
  const handlers = {}
  const host = {
    panels: {
      handle: (name, f) => (handlers[name] = f),
      post: () => {},
    },
    commands: { register: (id, f) => (commands[id] = f) },
    host: {
      call: async (m, p) => {
        if (m === 'notifications.show') return notes.push(p.body)
        if (m === 'workspace.list')
          return {
            workspaces: [
              {
                id: 'identity:k',
                kind: 'worktree',
                projectId: 'demo',
                path: '/Project with spaces/main',
                hostId: 'local',
              },
            ],
          }
        if (m === 'workspace.readContext')
          return focused ? { workspaceId: 'identity:k' } : null
        if (m === 'settings.get') return { settings: config }
        if (m === 'settings.set') {
          config[p.key] = p.value
          return { ok: true }
        }
        throw Error(m)
      },
    },
  }
  activate(host)

  // Panel config.get / config.set / models.list
  const initialPanel = await handlers['config.get']()
  assert.equal(initialPanel.settings.provider, 'codex')
  assert.equal(initialPanel.settings.model, 'test-model')
  assert.equal(initialPanel.activeProvider, 'codex')
  const switched = await handlers['config.set']({ provider: 'claude' })
  assert.equal(switched.settings.provider, 'claude')
  assert.equal(switched.settings.model, '')
  const listed = await handlers['models.list']({ provider: 'claude' })
  assert.equal(listed.models[0].id, 'claude-real-model-1')
  await handlers['config.set']({ provider: 'codex', model: 'test-model' })

  if (process.env.ORCA_TEST_CLI) {
    await desktopSmoke(root, row, () => commands[shortcut.command]())
  }

  write('mode', 'ok')
  write('unavailable', '1')
  const noteCount = notes.length
  await commands[shortcut.command]()
  await commands[shortcut.command]()
  assert.equal(notes.length, noteCount + 1)
  assert.match(notes.at(-1), /local runtime unavailable/)
  assert.doesNotMatch(notes.at(-1), /private fixture/)
  assert.equal(existsSync(join(root, 'did-read')), false)
  rmSync(join(root, 'unavailable'))

  // Rejects remote workspace chats
  update({
    location: {
      workspaceId: 'demo::/Project with spaces/main',
      executionHostId: 'remote',
    },
  })
  await commands.regenerate()
  assert.match(notes.pop(), /local/)
  update({})

  // Rejects unfocused workspace
  focused = false
  await commands[shortcut.command]()
  assert.match(notes.pop(), /workspace/)
  focused = true

  // Signed-out Codex fails cleanly
  write('mode', 'signedout')
  await commands.regenerate()
  assert.match(notes.pop(), /Sign in/)
  assert.equal(existsSync(join(root, '5')), false)

  // Race protection prevents stale rename
  write('mode', 'race')
  await commands.regenerate()
  assert.match(notes.pop(), /changed/)
  assert.equal(existsSync(join(root, 'rename')), false)
  save('row', row)

  assert.deepEqual((await handlers['history.list']()).entries, [])

  // Successful Codex rename (overlapping call ignored cleanly)
  write('mode', 'ok')
  await Promise.all([commands.regenerate(), commands.regenerate()])
  assert.deepEqual(read('rename'), [
    'chat',
    'rename',
    '--session',
    'orca_session_id:abc',
    '--name',
    'Fix retry delay',
    '--environment',
    'local',
    '--json',
  ])
  const start = read('4').params
  assert.equal(start.isolatedDynamicTools, true)
  assert.deepEqual(start.dynamicTools, [])
  assert.deepEqual(start.environments, [])
  assert.equal(start.sandbox, 'read-only')
  assert.equal(start.model, 'test-model')
  assert.match(start.baseInstructions, /The previous title was "Old"\./)
  assert.match(
    start.baseInstructions,
    /Read all USER messages first, from first to last/,
  )
  const prompt = read('5').params.input[0].text
  assert.match(prompt, /^Thread contents:\nUSER:\nColor theme/)
  assert.match(prompt, /USER:\nFix retry delay/)
  assert.match(prompt, /ASSISTANT:\nDiscuss timeout/)
  assert.doesNotMatch(prompt, /PRIVATE TOOL/)

  // Undo restores previous title
  save('row', { ...row, title: 'Fix retry delay' })
  update({
    conversationName: 'Fix retry delay',
    conversationNameSource: 'user',
  })
  await commands.regenerate() // Same title, no change
  await commands.undo()
  assert.equal(read('rename')[5], 'Old')
  const history = await handlers['history.list']()
  assert.deepEqual(
    history.entries.map(
      ({ changedAt, action, previous, title, restorable }) => {
        assert.ok(Number.isInteger(changedAt))
        assert.deepEqual(restorable, ['previous', 'title'])
        return { action, previous, title }
      },
    ),
    [
      { action: 'undo', previous: 'Fix retry delay', title: 'Old' },
      { action: 'regenerate', previous: 'Old', title: 'Fix retry delay' },
    ],
  )
  // Re-activate with no Undo state, no provider and no conversation reads.
  activate(host)
  config.provider = 'off'
  rmSync(join(root, 'did-read'))
  rmSync(join(root, 'rename'))
  update({ conversationName: 'Manual' })
  save('row', { ...row, title: 'Manual' })
  const restore = handlers['action.restore']
  const selection = {
    key: history.key,
    id: history.entries[1].id,
    field: 'previous',
  }
  for (const bad of [
    { key: 'stale' },
    { id: 999 },
    { field: 'action' },
    { id: '1' },
  ])
    assert.equal((await restore({ ...selection, ...bad })).ok, false)
  assert.equal(existsSync(join(root, 'rename')), false)
  assert.deepEqual(await handlers['history.list'](), history)

  write('change-title', '1')
  assert.match((await restore(selection)).message, /changed/)
  assert.equal(existsSync(join(root, 'rename')), false)
  assert.deepEqual(await handlers['history.list'](), history)
  rmSync(join(root, 'change-title'))
  save('row', { ...row, title: 'Manual' })

  const restored = await restore({ ...selection, title: 'Ignored' })
  assert.equal(restored.ok, true, restored.message)
  assert.equal(read('rename')[5], 'Old')
  const after = await handlers['history.list']()
  assert.equal(after.entries[0].action, 'restore')
  assert.equal(after.entries[0].previous, 'Manual')
  assert.equal(after.entries[0].title, 'Old')
  assert.deepEqual(after.entries.slice(1), history.entries)

  save('row', row)
  update({ conversationName: 'Old' })
  rmSync(join(root, 'rename'))
  assert.match((await restore(selection)).message, /already matches/)
  assert.equal(existsSync(join(root, 'rename')), false)
  assert.deepEqual(await handlers['history.list'](), after)
  await commands.undo()
  assert.equal(read('rename')[5], 'Manual')
  save('row', { ...row, title: 'Manual' })
  update({ conversationName: 'Manual' })
  assert.equal((await restore({ ...selection, field: 'title' })).ok, true)
  assert.equal(read('rename')[5], 'Fix retry delay')
  assert.equal(existsSync(join(root, 'did-read')), false)
  config.provider = 'codex'
  update({})
  save('row', row)

  // Empty conversation fails cleanly
  save('entries', [])
  await commands.regenerate()
  assert.match(notes.pop(), /No recent/)
  save('entries', [{ kind: 'message', role: 'user', text: 'Fix retry delay' }])

  // Default lightweight Codex model selection
  await generate([], { model: '' }, process.env)
  assert.equal(read('4').params.model, 'gpt-6-luna')
  assert.equal(read('5').params.effort, 'low')

  // Cross-provider: Claude receives Orca's managed CLAUDE_CONFIG_DIR and real selected model
  const originalHome = process.env.HOME
  process.env.HOME = root
  t.after(() => {
    process.env.HOME = originalHome
  })
  write(
    'claude',
    `#!/usr/bin/env node
const fs=require('fs'),args=process.argv.slice(2)
fs.writeFileSync(process.env.HOME+'/claude-run',JSON.stringify({args,input:fs.readFileSync(0,'utf8'),configDir:process.env.CLAUDE_CONFIG_DIR}))
console.log(JSON.stringify({is_error:false,subtype:'success',result:JSON.stringify({title:'Claude retry task'})}))`,
  )
  update({ provider: 'antigravity' })
  save('row', { ...row, agent: 'antigravity' })
  await handlers['config.set']({
    provider: 'claude',
    model: 'claude-real-model-1',
  })
  const panelRes = await handlers['action.regenerate']()
  assert.equal(panelRes.ok, true)
  assert.equal(read('rename')[5], 'Claude retry task')
  const { args, input, configDir } = read('claude-run')
  assert.match(input, /Fix retry delay/)
  assert.equal(args[args.indexOf('--model') + 1], 'claude-real-model-1')
  assert.equal(configDir, managedClaudeDir)

  // Grok uses the native grok CLI and selected model
  write(
    'grok',
    `#!/usr/bin/env node
const fs=require('fs'),args=process.argv.slice(2)
const promptFile=args[args.indexOf('--prompt-file')+1]
fs.writeFileSync(process.env.HOME+'/grok-run',JSON.stringify({args,prompt:fs.readFileSync(promptFile,'utf8'),storage:process.env.GROK_STORAGE_MODE}))
console.log(JSON.stringify({title:'Grok retry task'}))`,
  )
  await handlers['config.set']({ provider: 'grok', model: 'grok-live-model' })
  await commands[shortcut.command]()
  assert.equal(read('rename')[5], 'Grok retry task', notes.at(-1))
  const { args: grokArgs, prompt: grokPrompt, storage } = read('grok-run')
  assert.match(grokPrompt, /Fix retry delay/)
  assert.equal(grokArgs[grokArgs.indexOf('--model') + 1], 'grok-live-model')
  assert.equal(grokArgs[grokArgs.indexOf('--output-format') + 1], 'plain')
  assert.equal(storage, 'local')

  // History storage failures must not turn a confirmed rename into a failure.
  const historyPath = join(profile, 'thread-titles-history.db')
  rmSync(historyPath)
  mkdirSync(historyPath)
  const withoutHistory = await handlers['action.regenerate']()
  assert.equal(withoutHistory.ok, true)
  assert.match(withoutHistory.message, /Could not save rename history/)

  // Surface actual CLI stderr reason instead of generic error
  write(
    'claude',
    `#!/usr/bin/env node
console.error('Not logged in to Claude')
process.exit(1)`,
  )
  await assert.rejects(
    claude('synthetic', { model: 'haiku' }, root),
    /Claude failed: Not logged in to Claude/,
  )

  write('mode', 'hang')
  await assert.rejects(generate([], {}, process.env, 100), /timed out/)
  await assert.rejects(generate([], {}, { PATH: profile }), /unavailable/)
})

test('macOS launcher follows the running app and keeps private errors out of notifications', () => {
  const base = '/Applications/Orca Beta.app/Contents'
  for (const runtime of [
    { execPath: base + '/MacOS/Orca' },
    { resourcesPath: base + '/Resources' },
    { env: { ORCA_APP_RESOURCES_PATH: base + '/Resources' } },
    { execPath: base + '/Helpers/Orca Agents.app/Contents/MacOS/Orca Agents' },
  ]) {
    assert.equal(
      launcher({ platform: 'darwin', env: {}, ...runtime }),
      base + '/Resources/bin/orca',
    )
  }
  assert.equal(
    launcher({ platform: 'darwin', env: {}, execPath: '/usr/bin/node' }),
    'orca',
  )
  for (const [err, expected] of [
    [{ code: 'ENOENT' }, /CLI unavailable/],
    [{ killed: true }, /timed out/],
    [
      {
        stdout: JSON.stringify({
          error: { code: 'runtime_unavailable', message: 'private' },
        }),
      },
      /local runtime/,
    ],
    [
      {
        stdout: JSON.stringify({
          error: { code: 'invalid_argument', message: 'private' },
        }),
      },
      /invalid request arguments/,
    ],
    [
      {
        stdout: JSON.stringify({
          error: { code: 'incompatible_runtime', message: 'private' },
        }),
      },
      /command unsupported/,
    ],
  ]) {
    const message = diagnostic('agent show', {
      ...err,
      stderr: 'private',
      message: 'private',
    })
    assert.match(message, expected)
    assert.doesNotMatch(message, /private/)
  }
})

test('workspace lookup requires one exact local identity and preserves paths', async () => {
  const row = {
    id: 'identity:k',
    projectId: 'demo',
    kind: 'folder',
    hostId: null,
    path: '/existing project/no git',
  }
  const lookup = (workspaces, id = row.id) =>
    workspaceKey({ host: { call: async () => ({ workspaces }) } }, id)
  assert.equal(await lookup([row]), 'demo::/existing project/no git')
  assert.equal(await lookup([], 'folder:other'), 'folder:other')
  assert.equal(
    await lookup([], 'demo::/existing project'),
    'demo::/existing project',
  )
  for (const bad of [
    [],
    [row, row],
    [{ ...row, hostId: 'remote' }],
    [{ ...row, id: 'identity:other' }],
    [{ ...row, projectId: null }],
  ]) {
    await assert.rejects(lookup(bad))
  }
})
