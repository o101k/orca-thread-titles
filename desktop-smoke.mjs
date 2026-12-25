// Optional Linux CI fixture: real packaged macOS launcher and Orca CLI JS,
// synthetic profile/socket, Node standing in for the Electron executable.
import { createServer } from 'node:net'
import { once } from 'node:events'
import {
  mkdirSync,
  writeFileSync,
  copyFileSync,
  chmodSync,
  symlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { launcher, cli } from './orca.mjs'

export async function desktopSmoke(root, row, invoke) {
  const app = join(root, 'Apps with spaces', 'Orca.app', 'Contents')
  const bin = launcher({
    platform: 'darwin',
    env: { ORCA_APP_RESOURCES_PATH: join(app, 'Resources') },
  })
  const script = join(app, 'Resources/app.asar.unpacked/out/cli/index.js')
  const executable = join(app, 'MacOS/Orca')
  for (const file of [bin, script, executable])
    mkdirSync(dirname(file), { recursive: true })
  copyFileSync(process.env.ORCA_TEST_LAUNCHER, bin)
  chmodSync(bin, 0o700)
  symlinkSync(process.env.ORCA_TEST_CLI, script)
  writeFileSync(
    executable,
    '#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 90\nexec node "$@"\n',
    { mode: 0o700 },
  )
  const endpoint = join(root, 'local.sock')
  const calls = []
  const server = createServer((s) => {
    let line = ''
    s.setEncoding('utf8').on('data', (part) => {
      line += part
      if (!line.includes('\n')) return
      const { id, method, params } = JSON.parse(line)
      calls.push([method, params])
      const payload =
        method === 'agent.show'
          ? { ok: true, result: { ...row, places: [row] } }
          : {
              ok: false,
              error: {
                code: 'invalid_argument',
                message: 'Synthetic selector failure',
              },
            }
      s.end(
        JSON.stringify({ id, ...payload, _meta: { runtimeId: 'fixture' } }) +
          '\n',
      )
    })
  })
  server.listen(endpoint)
  await once(server, 'listening')
  writeFileSync(
    join(root, 'orca-runtime.json'),
    JSON.stringify({
      runtimeId: 'fixture',
      pid: process.pid,
      startedAt: Date.now(),
      authToken: 'synthetic',
      transports: [{ kind: 'unix', endpoint }],
    }),
    { mode: 0o600 },
  )
  const path = process.env.PATH
  try {
    process.env.PATH =
      dirname(bin) + ':' + dirname(process.execPath) + ':/usr/bin:/bin'
    await assert.rejects(
      cli('worktree', 'show', '--worktree', 'identity:k'),
      /command unsupported/,
    )
    await invoke()
    assert.deepEqual(
      calls.slice(0, 2).map(([m]) => m),
      ['worktree.show', 'agent.show'],
    )
    assert.equal(calls[1][1].id, 'orca_session_id:abc')
  } finally {
    process.env.PATH = path
    server.close()
  }
}
