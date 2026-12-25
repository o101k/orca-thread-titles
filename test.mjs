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
    worktreeId: 'w',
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
      JSON.stringify([key, 'w']),
      JSON.stringify(val),
    )
  db.close()
  const journal = new DatabaseSync(join(root, 'agent-session-domain.db'))
  journal.exec(
    'create table agent_session_records(session_id primary key,record_json)',
  )
  const record = {
    accountHome: { path: join(homedir(), '.codex') },
    location: { workspaceId: 'w', executionHostId: 'local' },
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
    worktreeId: 'w',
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
const row=read('row')
if(a[1]==='read')fs.writeFileSync(__dirname+'/did-read','1')
if(a[0]!=='worktree'&&a[3]!=='orca_session_id:abc')process.exit(1)
const result={show:a[0]==='worktree'?{worktree:{id:'w',identity:{key:'k'}}}:{...row,places:[row]},read:{...row,source:'chat',entries:read('entries')},rename:{applied:true,name:a[5]}}[a[1]]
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
  let focused = true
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
        assert.equal(answer({ id: prompt.id, accept: decide() }), true)
        assert.equal(answer({ id: prompt.id, accept: true }), false)
      },
    },
    commands: { register: (id, f) => (commands[id] = f) },
    events: { on: (id, f) => (events[id] = f) },
    host: {
      call: async (m, p) => {
        if (m === 'notifications.show') return notes.push(p.body)
        if (m === 'workspace.readContext')
          return focused ? { workspaceId: 'identity:k' } : null
        if (m === 'settings.get') return { settings: config }
        throw Error(m)
      },
    },
  })
  const auto = () =>
    events['agent.status.changed']({
      workspaceId: 'w',
      workspaceListId: 'identity:k',
      paneKey,
      state: 'done',
    })
  write('mode', 'ok')
  for (const provider of ['claude', 'antigravity', 'grok', 'cursor']) {
    update({ provider })
    await commands.regenerate()
    assert.match(notes.pop(), /No messages sent/)
    await auto()
    assert.equal(existsSync(join(root, '4')), false)
  }
  update({ conversationNameSource: 'user' })
  await auto()
  assert.equal(existsSync(join(root, '5')), false)
  update({ location: { workspaceId: 'w', executionHostId: 'remote' } })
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
  assert.ok(notes.some((x) => x.includes('already running')))
  assert.deepEqual(read('rename'), [
    'chat',
    'rename',
    '--session',
    'orca_session_id:abc',
    '--name',
    'Fix retry delay',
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
  write('mode', 'hang')
  await assert.rejects(generate([], {}, process.env, 100), /timed out/)
  await assert.rejects(generate([], {}, { PATH: profile }), /unavailable/)
})
