// Adapted from T3 Code packages/provider-cursor/src/server/textGeneration.ts
// f35022f4300a7f2c57d0e38b624279c9142f3397 (MIT, see T3-LICENSE).
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

export async function runGrok(
  { Agent, Cursor, SqliteLocalAgentStore },
  { prompt, userId, teamId },
  cwd,
) {
  const login = await Cursor.auth.status()
  if (
    login.status !== 'logged-in' ||
    !/^https:\/\/(api2\.cursor\.sh|api\.cursor\.com)\/?$/.test(login.backendUrl)
  )
    throw Error('Expected official SDK login')
  const user = await Cursor.me({ teamId })
  if (
    !Number.isSafeInteger(userId) ||
    userId <= 0 ||
    user.userId !== userId ||
    !Number.isSafeInteger(teamId) ||
    teamId <= 0
  )
    throw Error('Account mismatch')
  const store = await SqliteLocalAgentStore.open({
    workspaceRef: cwd,
    stateRoot: join(cwd, 'session'),
  })
  try {
    const agent = await Agent.create({
      teamId,
      mode: 'agent',
      tools: [],
      agents: {},
      mcpServers: {},
      model: { id: 'composer-2.5' },
      local: {
        cwd,
        store: Object.assign(store, { persistRunEvents: false }),
        autoReview: false,
        sandboxOptions: { enabled: true },
        settingSources: [],
        enableAgentRetries: false,
      },
    })
    try {
      const run = await agent.send(prompt)
      const result = await run.wait()
      if (result.status !== 'finished' || typeof result.result !== 'string')
        throw Error('Failed generation')
      return result.result
    } finally {
      await agent.close()
    }
  } finally {
    await store.dispose()
  }
}
async function main() {
  const base = join(homedir(), '.local', 'share', 'orca-thread-titles')
  const require = createRequire(join(base, 'entry.cjs'))
  const pkg = JSON.parse(
    readFileSync(join(base, 'node_modules/@cursor/sdk/package.json'), 'utf8'),
  )
  if (pkg.name !== '@cursor/sdk' || pkg.version !== '1.7.0')
    throw Error('SDK version')
  const sdk = require('@cursor/sdk')
  const sqlite = require('@cursor/sdk/sqlite')
  const input = JSON.parse(readFileSync(0, 'utf8'))
  process.stdout.write(
    await runGrok({ ...sdk, ...sqlite }, input, process.cwd()),
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.exitCode = 1
  })
