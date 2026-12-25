import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveBinary } from './orca.mjs'
import { buildThreadTitlePrompt, UNTRUSTED_DATA_GUARD } from './prompt.mjs'

// Reference: T3 Code's text generation prompts and Codex adapter (T3-LICENSE).
export function parseTitleResponse(text) {
  let parsed
  if (typeof text === 'string') {
    const cleaned = text
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim()
    try {
      parsed = JSON.parse(cleaned)
    } catch {}
  }
  if (parsed && typeof parsed === 'object' && parsed.declined === true) {
    return { declined: true, title: '' }
  }
  const title = parsed?.title
  if (
    typeof title !== 'string' ||
    title.length > 72 ||
    !/^\p{L}|^\p{N}/u.test(title) ||
    /[\p{C}\p{Zl}\p{Zp}`<>{}"\\]|https?:\/\/|^title:/iu.test(title) ||
    title.trim().toLowerCase() === 'title'
  )
    throw Error('Invalid title response. Try again.')
  return { declined: false, title: title.trim() }
}

export function parseTitle(text) {
  const { declined, title } = parseTitleResponse(text)
  if (declined) throw Error('The model declined to write a title for this thread.')
  return title
}

export async function generate(
  input,
  { model = '' } = {},
  env,
  timeout = 45000,
) {
  const built = buildThreadTitlePrompt(
    Array.isArray(input) ? { messages: input } : input,
  )
  const cwd = await mkdtemp(join(tmpdir(), 'thread-titles-'))
  try {
    return await new Promise((resolve, reject) => {
      const args = ['app-server', '--listen', 'stdio://']
      for (const flag of [
        'analytics.enabled',
        'feedback.enabled',
        'features.plugins',
        'features.apps',
        'features.hooks',
        'features.shell_snapshot',
        'check_for_update_on_startup',
      ])
        args.push('-c', flag + '=false')
      const proc = spawn(resolveBinary('codex', env), args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
        detached: true,
      })
      let buffer = '',
        total = 0,
        step = 0,
        effort,
        thread,
        turn,
        answer,
        finished = false
      const timer = setTimeout(() => finish('Codex timed out.'), timeout)
      function finish(error, value) {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (proc.pid)
          try {
            process.kill(-proc.pid, 'SIGKILL')
          } catch {}
        if (error) reject(Error(error))
        else resolve(value)
      }
      const failed = () =>
        finish('Codex unavailable. Check that Codex CLI is installed and signed in.')
      proc.on('error', failed).on('close', failed)
      proc.stdin.on('error', failed)
      function send(method, params, notify = false) {
        proc.stdin.write(
          JSON.stringify({
            method,
            params,
            ...(notify ? {} : { id: ++step }),
          }) + '\n',
        )
      }
      function receive({ method, id, result, error, params }) {
        if (error || (method && id != null)) return failed()
        if (method) {
          if (method === 'error') return failed()
          if (!turn || params?.threadId !== thread) return
          if (method === 'item/completed' && params.turnId === turn) {
            const item = params.item
            if (item.type === 'agentMessage' && item.phase !== 'commentary')
              answer = item.text
            else if (
              !['userMessage', 'reasoning', 'agentMessage'].includes(item.type)
            )
              return failed()
          }
          if (method === 'turn/completed' && params.turn.id === turn) {
            if (params.turn.status !== 'completed') return failed()
            try {
              finish(null, parseTitleResponse(answer))
            } catch (e) {
              finish(e.message)
            }
          }
          return
        }
        if (id !== step || !result) return failed()
        switch (step) {
          case 1:
            send('initialized', {}, true)
            send('account/read', { refreshToken: false })
            break
          case 2:
            if (!result.account)
              return finish('Sign in to Codex first.')
            send('model/list', {
              includeHidden: false,
              limit: 100,
            })
            break
          case 3: {
            // T3 Code's helper model, then smaller models advertised by this account.
            const available = (result.data ?? []).filter((m) => !m.hidden)
            if (!model)
              model = ['gpt-6-luna', 'gpt-5.4-mini', 'gpt-5.1-codex-mini'].find(
                (id) => available.some((m) => m.model === id),
              )
            const chosen = available.find((m) =>
              model ? m.model === model : m.isDefault,
            )
            if (
              chosen?.supportedReasoningEfforts?.some(
                (e) => e.reasoningEffort === 'low',
              )
            )
              effort = 'low'
            send('thread/start', {
              cwd,
              model: model || null,
              allowProviderModelFallback: !model,
              ephemeral: true,
              isolatedDynamicTools: true,
              dynamicTools: [],
              environments: [],
              sandbox: 'read-only',
              approvalPolicy: 'never',
              baseInstructions: built.instructions,
              developerInstructions: UNTRUSTED_DATA_GUARD,
            })
            break
          }
          case 4:
            if (!result.thread?.id)
              return finish('Codex failed to start a temporary thread.')
            thread = result.thread.id
            send('turn/start', {
              effort,
              threadId: thread,
              input: [
                {
                  type: 'text',
                  text: built.input,
                  text_elements: [],
                },
              ],
              outputSchema: built.outputSchema,
            })
            break
          case 5:
            turn = result.turn.id
            break
        }
      }
      proc.stdout.setEncoding('utf8').on('data', (chunk) => {
        if ((total += chunk.length) > 2000000) return failed()
        buffer += chunk
        let end
        while (!finished && (end = buffer.indexOf('\n')) >= 0) {
          try {
            receive(JSON.parse(buffer.slice(0, end)))
          } catch {
            failed()
          }
          buffer = buffer.slice(end + 1)
        }
      })
      send('initialize', {
        clientInfo: { name: 'orca_thread_titles', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      })
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
