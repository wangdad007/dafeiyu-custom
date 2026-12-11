#!/usr/bin/env node
// Hook entry for every hooks-based product. It must never slow down or break
// the tool that runs it: it forwards a slimmed payload to the pet daemon, starts the daemon when needed,
// prints nothing and always exits 0.
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

const SOURCES = {
  claude: () => import('../src/providers/claude/index.js'),
  codex: () => import('../src/providers/codex/index.js'),
  cursor: () => import('../src/providers/cursor/index.js'),
  other: () => import('../src/providers/other/index.js'),
}

function hookArgument(argv, flag) {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}

// The hot path needs neither daemon startup code nor its settings modules.
async function postHook(path, body) {
  const home = process.env.DAFEIYU_HOME || join(homedir(), '.dafeiyu')
  const runtime = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8'))
  if (!Number.isInteger(runtime?.port) || typeof runtime.token !== 'string') throw new Error('daemon is not running')
  const payload = Buffer.from(JSON.stringify(body))
  await new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: runtime.port, path, method: 'POST', timeout: 1500,
      headers: {
        'x-dafeiyu-token': runtime.token,
        'content-type': 'application/json',
        'content-length': payload.length,
      },
    }, (res) => {
      if ((res.statusCode ?? 500) >= 400) {
        reject(Object.assign(new Error('daemon rejected hook'), { code: 'HTTP' }))
      }
      res.on('error', reject)
      res.on('end', resolve)
      res.resume()
    })
    req.on('timeout', () => req.destroy(new Error('daemon request timed out')))
    req.on('error', reject)
    req.end(payload)
  })
}

const MAX_STDIN_BYTES = 4 * 1024 * 1024

async function readStdin() {
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > MAX_STDIN_BYTES) break
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// `--event` lets a tool that cannot pass JSON on stdin report an event; stdin
// is then not read at all, so a terminal never waits for input.
async function rawPayload(argv) {
  const event = hookArgument(argv, '--event')
  if (event) return { hook_event_name: event, cwd: process.cwd(), session_id: hookArgument(argv, '--session') }
  return JSON.parse(await readStdin())
}

async function main() {
  const argv = process.argv.slice(2)
  const sourceId = hookArgument(argv, '--source')
  if (!Object.hasOwn(SOURCES, sourceId)) return
  const route = `/hooks/${sourceId}`
  let payload
  try {
    const raw = await rawPayload(argv)
    const { default: source } = await SOURCES[sourceId]()
    payload = source.slim(raw, { name: hookArgument(argv, '--name') })
  } catch {
    return
  }
  if (!payload?.hook_event_name) return
  try {
    await postHook(route, payload)
  } catch (error) {
    if (error?.code === 'HTTP') return
    // Ending a session should not resurrect a pet nobody is watching.
    if (payload.hook_event_name === 'SessionEnd') return
    try {
      const { ensureDaemon } = await import('../src/daemon/client.js')
      await ensureDaemon()
      await postHook(route, payload)
    } catch {}
  }
}

main().catch(() => {}).finally(() => process.exit(0))
