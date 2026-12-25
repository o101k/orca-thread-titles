import {
  launcher,
  diagnostic,
  workspaceKey,
  installedProviders,
  providerModels,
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
import activate, { settings } from './index.mjs'
import { parseTitle, generate } from './codex.mjs'

test('rejects malformed and hostile output and unwraps fenced JSON', () => {
  for (const title of [
    '',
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
    automatic: true,
  })
})

test('worker entry, Orca discovery, panel picker, and providers', async (t) => {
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
  claude:[{id:'claude-haiku-4-5',label:'Claude Haiku 4.5',isDefault:false},{id:'claude-sonnet-4-6',label:'Claude Sonnet 4.6',isDefault:true}],
  codex:[{id:'gpt-5.4-mini',label:'GPT-5.4 Mini',isDefault:false},{id:'gpt-6-luna',label:'GPT-6 Luna',isDefault:true}],
  grok:[{id:'composer-2.5',label:'Composer 2.5',isDefault:true}]
 }[agent]||[]
 console.log(JSON.stringify({result:{agent,models}}))
 process.exit(0)
}
const row=read('row')
if(a[1]==='read')fs.writeFileSync(__dirname+'/did-read','1')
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

  // Discovery from Orca CLI
  const discovered = await installedProviders()
  assert.equal(discovered.detected, true)
  assert.deepEqual(
    discovered.providers.map((p) => p.id),
    ['claude', 'codex'],
  )
  const claudeModels = await providerModels('claude')
  assert.equal(claudeModels.models[0].id, 'claude-haiku-4-5')

  const commands = {},
    events = {},
    notes = [],
    config = { provider: 'codex', automatic: true, model: 'test-model' }
  const manifest = JSON.parse(
    readFileSync(new URL('./orca-plugin.json', import.meta.url)),
  )
  const shortcut = manifest.contributes.keybindings.find(
    (k) => k.key === 'Cmd+Ctrl+Shift+R',
  )
  assert.equal(shortcut.command, 'regenerate')
  assert.deepEqual(
    manifest.contributes.settings.map((s) => s.key),
    ['provider', 'model', 'automatic'],
  )

  let focused = true
  const handlers = {}
  activate({
    panels: {
      handle: (name, f) => (handlers[name] = f),
      post: () => {},
    },
    commands: { register: (id, f) => (commands[id] = f) },
    events: { on: (id, f) => (events[id] = f) },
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
  })

  // Panel config.get / config.set / models.list
  const initialPanel = await handlers['config.get']()
  assert.equal(initialPanel.settings.provider, 'codex')
  assert.equal(initialPanel.settings.model, 'test-model')
  assert.equal(initialPanel.activeProvider, 'codex')
  const switched = await handlers['config.set']({ provider: 'claude' })
  assert.equal(switched.settings.provider, 'claude')
  assert.equal(switched.settings.model, '')
  const listed = await handlers['models.list']({ provider: 'claude' })
  assert.equal(listed.models.length, 2)
  await handlers['config.set']({ provider: 'codex', model: 'test-model' })

  const auto = () =>
    events['agent.status.changed']({
      workspaceId: 'demo::/Project with spaces/main',
      workspaceListId: 'identity:k',
      paneKey,
      state: 'done',
    })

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

  // Auto skips chats that already have a name source
  update({ conversationNameSource: 'user' })
  await auto()
  assert.equal(existsSync(join(root, '4')), false)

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
  const prompt = read('5').params.input[0].text
  assert.match(prompt, /Fix retry delay/)
  assert.match(prompt, /Discuss timeout/)
  assert.doesNotMatch(prompt, /PRIVATE TOOL/)

  // Undo restores previous title
  save('row', { ...row, title: 'Fix retry delay' })
  update({
    conversationName: 'Fix retry delay',
    conversationNameSource: 'user',
  })
  await commands.undo()
  assert.equal(read('rename')[5], 'Old')
  update({})
  save('row', row)

  // Empty conversation fails cleanly
  save('entries', [])
  await commands.regenerate()
  assert.match(notes.pop(), /No recent/)

  // Auto-naming works on initial turn
  save('entries', [{ kind: 'message', role: 'user', text: 'Fix retry delay' }])
  await auto()
  assert.equal(read('rename')[5], 'Fix retry delay')

  // Default lightweight Codex model selection
  await generate([], { model: '' }, process.env)
  assert.equal(read('4').params.model, 'gpt-6-luna')
  assert.equal(read('5').params.effort, 'low')

  // Cross-provider: Claude names any chat (e.g. antigravity) with selected model, no IT policy needed
  const originalHome = process.env.HOME
  process.env.HOME = root
  t.after(() => {
    process.env.HOME = originalHome
  })
  write(
    'claude',
    `#!/usr/bin/env node
const fs=require('fs'),args=process.argv.slice(2)
fs.writeFileSync(process.env.HOME+'/claude-run',JSON.stringify({args,input:fs.readFileSync(0,'utf8')}))
console.log(JSON.stringify({is_error:false,subtype:'success',result:JSON.stringify({title:'Claude retry task'})}))`,
  )
  update({ provider: 'antigravity' })
  save('row', { ...row, agent: 'antigravity' })
  await handlers['config.set']({
    provider: 'claude',
    model: 'claude-sonnet-4-6',
  })
  const panelRes = await handlers['action.regenerate']()
  assert.equal(panelRes.ok, true)
  assert.equal(read('rename')[5], 'Claude retry task')
  const { args, input } = read('claude-run')
  assert.match(input, /Fix retry delay/)
  assert.equal(args[args.indexOf('--model') + 1], 'claude-sonnet-4-6')
  assert.equal(args[args.indexOf('--tools') + 1], '')
  for (const flag of [
    '--no-session-persistence',
    '--disable-slash-commands',
    '--permission-mode',
  ])
    assert.ok(args.includes(flag))

  // Default Claude model falls back to haiku
  assert.equal(
    await claude('synthetic', { model: '' }, root),
    'Claude retry task',
  )
  assert.equal(
    read('claude-run').args[read('claude-run').args.indexOf('--model') + 1],
    'haiku',
  )

  // Grok uses the native grok CLI (no @cursor/sdk required) and selected model
  write(
    'grok',
    `#!/usr/bin/env node
const fs=require('fs'),args=process.argv.slice(2)
const promptFile=args[args.indexOf('--prompt-file')+1]
fs.writeFileSync(process.env.HOME+'/grok-run',JSON.stringify({args,prompt:fs.readFileSync(promptFile,'utf8'),storage:process.env.GROK_STORAGE_MODE}))
console.log(JSON.stringify({title:'Grok retry task'}))`,
  )
  await handlers['config.set']({ provider: 'grok', model: 'grok-4-fast' })
  await commands[shortcut.command]()
  assert.equal(read('rename')[5], 'Grok retry task', notes.at(-1))
  const { args: grokArgs, prompt: grokPrompt, storage } = read('grok-run')
  assert.match(grokPrompt, /Fix retry delay/)
  assert.equal(grokArgs[grokArgs.indexOf('--model') + 1], 'grok-4-fast')
  assert.equal(grokArgs[grokArgs.indexOf('--output-format') + 1], 'plain')
  assert.equal(storage, 'local')

  // Verify manifest model setting has a dropdown enum matching PROVIDER_MODELS
  const modelSetting = manifest.contributes.settings.find(
    (s) => s.key === 'model',
  )
  assert.ok(Array.isArray(modelSetting.enum) && modelSetting.enum.length > 5)
  assert.equal(modelSetting.enum.length, modelSetting.enumLabels.length)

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
