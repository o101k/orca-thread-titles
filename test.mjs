import { launcher, diagnostic, workspaceKey } from './orca.mjs'
import { desktopSmoke } from './desktop-smoke.mjs'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { claude, checkPolicy } from './providers.mjs'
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
import { tmpdir, homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import activate from './index.mjs'
import { parseTitle, generate } from './codex.mjs'

test('rejects malformed and hostile output', () => {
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
})

test('worker entry, SQLite selection and CLI protocols', async (t) => {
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
    accountHome: { path: join(homedir(), '.codex') },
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
 const result={initialize:{},'account/read':{account:{type:mode()==='auth'?'apiKey':'chatgpt'}},'config/read':{config:{chatgpt_base_url:'https://chatgpt.com/backend-api/'}},'model/list':{data:[{model:'gpt-6-luna',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]},'thread/start':{model:params.model,isolatedDynamicTools:mode()!=='unsafe',modelProvider:'openai',thread:{id:'t'}},'turn/start':{turn:{id:'v'}}}[method]
 if(id>=4)fs.writeFileSync(__dirname+'/'+id,line)
 send({id,result})
 if(id===6){
 if(mode()==='race')fs.writeFileSync(__dirname+'/row',JSON.stringify({...JSON.parse(fs.readFileSync(__dirname+'/row')),title:'Manual'}))
 send({method:'item/completed',params:{threadId:'t',turnId:'v',item:{type:'agentMessage',text:'{"title":"Fix retry delay"}'}}})
 send({method:'turn/completed',params:{threadId:'t',turn:{id:'v',status:'completed'}}})
 }
})`,
  )
  const commands = {},
    events = {},
    notes = [],
    config = { automatic: true, model: 'test-model' }
  const manifest = JSON.parse(
    readFileSync(new URL('./orca-plugin.json', import.meta.url)),
  )
  const shortcut = manifest.contributes.keybindings.find(
    (k) => k.key === 'Cmd+Ctrl+Shift+R',
  )
  assert.equal(shortcut.command, 'regenerate')
  let sameAccount = true,
    focused = true
  const handlers = {}
  let decide = () => true,
    prompts = 0
  activate({
    panels: {
      handle: (name, f) => (handlers[name] = f),
      post: () => {
        const prompt = handlers['confirmation.get']()
        if (!prompt) return
        prompts++
        const answer = handlers['confirmation.answer']
        assert.equal(answer({ id: 'obsolete', accept: true }), false)
        assert.equal(
          answer({ id: prompt.id, accept: decide(), sameAccount }),
          true,
        )
        assert.equal(answer({ id: prompt.id, accept: true }), false)
      },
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
        throw Error(m)
      },
    },
  })
  const auto = () =>
    events['agent.status.changed']({
      workspaceId: 'demo::/Project with spaces/main',
      workspaceListId: 'identity:k',
      paneKey,
      state: 'done',
    })
  if (process.env.ORCA_TEST_CLI) {
    decide = () => false
    await desktopSmoke(root, row, () => commands[shortcut.command]())
    assert.equal(prompts, 1)
    prompts = 0
    decide = () => true
  }
  write('mode', 'ok')
  for (const provider of ['claude', 'antigravity', 'grok', 'cursor']) {
    update({ provider })
    await commands.regenerate()
    assert.match(notes.at(-1), /No messages sent/)
    await auto()
    assert.equal(existsSync(join(root, '4')), false)
  }
  update({})
  write('unavailable', '1')
  const noteCount = notes.length
  await commands[shortcut.command]()
  await commands[shortcut.command]()
  assert.equal(notes.length, noteCount + 1)
  assert.match(notes.at(-1), /local runtime unavailable/)
  assert.doesNotMatch(notes.at(-1), /private fixture/)
  assert.equal(existsSync(join(root, 'did-read')), false)
  rmSync(join(root, 'unavailable'))
  update({ conversationNameSource: 'user' })
  await auto()
  assert.equal(existsSync(join(root, '5')), false)
  update({
    location: {
      workspaceId: 'demo::/Project with spaces/main',
      executionHostId: 'remote',
    },
  })
  await commands.regenerate()
  assert.match(notes.pop(), /local/)
  update({})
  decide = () => {
    focused = false
    return true
  }
  await commands[shortcut.command]()
  assert.match(notes.pop(), /workspace/)
  assert.equal(existsSync(join(root, 'did-read')), false)
  focused = true
  prompts = 0
  decide = () => false
  await Promise.all([commands.regenerate(), commands.regenerate()])
  assert.equal(prompts, 1)
  assert.equal(existsSync(join(root, 'did-read')), false)
  assert.equal(existsSync(join(root, '4')), false)
  decide = () => {
    save('row', { ...row, title: 'Changed' })
    return true
  }
  await commands.regenerate()
  assert.match(notes.pop(), /changed/)
  assert.equal(existsSync(join(root, 'did-read')), false)
  save('row', row)
  decide = () => true
  for (const mode of ['auth', 'unsafe']) {
    write('mode', mode)
    await commands.regenerate()
    assert.match(notes.pop(), /Sign in|isolation/)
    assert.equal(existsSync(join(root, '6')), false)
  }
  write('mode', 'race')
  await commands.regenerate()
  assert.match(notes.pop(), /changed/)
  assert.equal(existsSync(join(root, 'rename')), false)
  save('row', row)
  write('mode', 'ok')
  await Promise.all([commands.regenerate(), commands.regenerate()])
  assert.ok(!notes.some((x) => x.includes('already running')))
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
  const start = read('5').params
  assert.equal(start.isolatedDynamicTools, true)
  assert.deepEqual(start.dynamicTools, [])
  assert.deepEqual(start.environments, [])
  assert.equal(start.sandbox, 'read-only')
  assert.equal(start.model, 'test-model')
  const prompt = read('6').params.input[0].text
  assert.match(prompt, /Fix retry delay/)
  assert.match(prompt, /Discuss timeout/)
  assert.doesNotMatch(prompt, /PRIVATE TOOL/)
  save('row', { ...row, title: 'Fix retry delay' })
  update({
    conversationName: 'Fix retry delay',
    conversationNameSource: 'user',
  })
  await commands.undo()
  assert.equal(read('rename')[5], 'Old')
  update({})
  save('row', row)
  save('entries', [])
  await commands.regenerate()
  assert.match(notes.pop(), /No recent/)
  save('entries', [{ kind: 'message', role: 'user', text: 'Fix retry delay' }])
  const priorPrompts = prompts
  await auto()
  assert.equal(prompts, priorPrompts)
  assert.equal(read('rename')[5], 'Fix retry delay')
  await generate([], { model: '' }, process.env)
  assert.equal(read('5').params.model, 'gpt-6-luna')
  assert.equal(read('6').params.effort, 'low')
  // Synthetic provider homes only. Do not load the tester's SDK or credentials.
  const originalHome = process.env.HOME
  process.env.HOME = root
  t.after(() => {
    process.env.HOME = originalHome
  })
  const sdk = join(
    root,
    '.local/share/orca-thread-titles/node_modules/@cursor/sdk',
  )
  mkdirSync(sdk, { recursive: true })
  writeFileSync(
    join(sdk, 'package.json'),
    JSON.stringify({ name: '@cursor/sdk', version: '1.7.0' }),
  )
  writeFileSync(
    join(sdk, 'sqlite.js'),
    'exports.SqliteLocalAgentStore={open:async()=>({dispose(){}})}',
  )
  writeFileSync(
    join(sdk, 'index.js'),
    `
    const fs=require('fs')
    exports.Cursor={auth:{status:async()=>({status:'logged-in',backendUrl:'https://api2.cursor.sh'})},me:async({teamId})=>({userId:teamId===7?42:0})}
    exports.Agent={create:async options=>{
      fs.appendFileSync(process.env.HOME+'/creates','1')
      if(fs.readFileSync(process.env.HOME+'/mode','utf8')==='unsupported')throw Error('sandbox unavailable')
      return {send:async prompt=>{
        fs.writeFileSync(process.env.HOME+'/grok-run',JSON.stringify({prompt,options}))
        return {wait:async()=>({status:'finished',result:JSON.stringify({title:'Grok retry task'})})}
      },close(){}}
    }}
  `,
  )
  const grokHome = { variable: 'GROK_HOME', path: join(root, '.grok') }
  update({ provider: 'grok', accountHome: grokHome })
  save('row', { ...row, agent: 'grok' })
  config.grokUser = '42'
  config.grokTeam = '7'
  config.provider = 'claude'
  await commands.regenerate()
  assert.match(notes.pop(), /does not match/)
  config.provider = 'same-agent'
  const count = prompts
  await auto()
  assert.equal(prompts, count)
  sameAccount = false
  await commands.regenerate()
  assert.ok(!existsSync(join(root, 'creates')))
  sameAccount = true
  config.grokUser = '43'
  await commands.regenerate()
  assert.match(notes.pop(), /Grok failed/)
  assert.ok(!existsSync(join(root, 'creates')))
  config.grokUser = '42'
  write('mode', 'unsupported')
  await commands.regenerate()
  assert.equal(read('creates'), 1)
  assert.ok(!existsSync(join(root, 'grok-run')))
  write('mode', 'ok')
  await commands[shortcut.command]()
  assert.equal(read('rename')[5], 'Grok retry task', notes.at(-1))
  const { options, prompt: grokPrompt } = read('grok-run')
  assert.match(grokPrompt, /Fix retry delay/)
  assert.deepEqual(options.tools, [])
  assert.deepEqual(options.mcpServers, {})
  assert.deepEqual(options.local.settingSources, [])
  assert.equal(options.local.sandboxOptions.enabled, true)
  assert.equal(options.teamId, 7)
  assert.equal(existsSync(options.local.cwd), false)
  const accountHome = {
    variable: 'CLAUDE_CONFIG_DIR',
    path: join(root, '.claude'),
  }
  update({
    provider: 'claude',
    accountHome,
    launchedAccount: { accountHome, route: 'system' },
  })
  save('row', { ...row, agent: 'claude' })
  config.claudeEmail = 'tester@example.invalid'
  config.claudeOrg = 'test-team'
  write(
    'claude',
    `#!/usr/bin/env node
const fs=require('fs'),args=process.argv.slice(2)
if(args.includes('--version'))console.log('2.1.358 (Claude Code)')
else if(args.includes('auth'))console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',subscriptionType:'team',orgId:'test-team',email:'tester@example.invalid',configDirectory:process.env.HOME+'/.claude'}))
else{
 fs.writeFileSync(process.env.HOME+'/claude-run',JSON.stringify({args,input:fs.readFileSync(0,'utf8')}))
 console.log(JSON.stringify({is_error:false,subtype:'success',result:JSON.stringify({title:'Claude retry task'})}))
}`,
  )
  const verify = async () => '2.1.358'
  await assert.rejects(
    claude('synthetic', { ...config, claudeOrg: 'other' }, root, verify),
    /Team account/,
  )
  assert.ok(!existsSync(join(root, 'claude-run')))
  assert.equal(
    await claude('synthetic', config, root, verify),
    'Claude retry task',
  )
  const { args, input } = read('claude-run')
  assert.equal(input, 'synthetic')
  for (const flag of [
    '--safe-mode',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--disable-slash-commands',
  ])
    assert.ok(args.includes(flag))
  assert.equal(args[args.indexOf('--tools') + 1], '')
  // Exercise the full command against an emulated IT-owned policy file.
  const diskStat = fsPromises.lstat,
    diskRead = fsPromises.readFile
  const dir = '/etc/orca-thread-titles'
  let allow = false
  const stat = t.mock.method(fsPromises, 'lstat', (file, ...args) => {
    if (file !== dir && file !== dir + '/claude.json')
      return diskStat(file, ...args)
    return {
      isDirectory: () => file === dir,
      isFile: () => file !== dir,
      uid: 0,
      mode: 0o644,
      size: 200,
    }
  })
  const readPolicy = t.mock.method(fsPromises, 'readFile', (file, ...args) =>
    file === dir + '/claude.json'
      ? JSON.stringify({
          orgId: 'test-team',
          noManagedExecution: allow,
          version: '2.1.358',
          expires: new Date(Date.now() + 3600000),
        })
      : diskRead(file, ...args),
  )
  syncBuiltinESMExports()
  try {
    await commands[shortcut.command]()
    assert.match(notes.pop(), /administrator/)
    assert.equal(read('rename')[5], 'Grok retry task')
    allow = true
    await commands[shortcut.command]()
    assert.equal(read('rename')[5], 'Claude retry task', notes.at(-1))
    assert.match(read('claude-run').input, /Fix retry delay/)
  } finally {
    stat.mock.restore()
    readPolicy.mock.restore()
    syncBuiltinESMExports()
  }
  await assert.rejects(checkPolicy(config, root), /administrator/)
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
