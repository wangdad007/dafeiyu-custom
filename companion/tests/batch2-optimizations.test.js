import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { sayMessage, sayTtlMs } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/core/whisper.js'
import { DEFAULT_SETTINGS, sanitizeSettings } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/daemon/store.js'
import { createJsonHooksIntegration } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/providers/json-hooks.js'
import { daemonFixture } from './daemon-fixture.js'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'companion-batch2-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('SAY TTL scales by trimmed Unicode code points, with separate caps and an explicit override', () => {
  assert.equal(sayTtlMs(), 6000)
  assert.equal(sayTtlMs(`  ${'𠮷'.repeat(18)}  `), 6000)
  assert.equal(sayTtlMs('𠮷'.repeat(19)), 6150)
  assert.equal(sayTtlMs('字'.repeat(80)), 14000)
  assert.equal(sayTtlMs('短句', { urgent: true }), 8000)
  assert.equal(sayTtlMs('𠮷'.repeat(19), { urgent: true }), 8150)
  assert.equal(sayTtlMs('字'.repeat(80), { urgent: true }), 15000)
  assert.equal(sayMessage('字'.repeat(80)).ttlMs, 14000)
  assert.equal(sayMessage('字'.repeat(80), { urgent: true }).ttlMs, 15000)
  assert.equal(sayMessage('短句', { urgent: true, ttlMs: 3456, clip: 'say_screen' }).ttlMs, 3456)
})

test('Claude usage defaults on; only literal false opts out', () => {
  assert.equal(DEFAULT_SETTINGS.claudeUsageEnabled, true)
  for (const value of [undefined, null, 0, 'false', true]) {
    assert.equal(sanitizeSettings({ claudeUsageEnabled: value }).claudeUsageEnabled, true)
  }
  assert.equal(sanitizeSettings({ claudeUsageEnabled: false }).claudeUsageEnabled, false)
})

test('real settings route persists Claude usage opt-out, clears the footer and pauses/resumes polls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const usage = { session: { percent: 20 }, weekly: { percent: 10 } }
  let calls = 0
  let finishPending
  const f = await daemonFixture({
    settings: { claudeUsageEnabled: false },
    usageTimings: { pollMs: 100, afterTurnMs: 10 },
    queryUsage: () => {
      if (++calls === 2) return new Promise((resolve) => { finishPending = resolve })
      return Promise.resolve(usage)
    },
  })
  t.after(() => f.close())
  const tick = async (ms) => { t.mock.timers.tick(ms); await new Promise(setImmediate) }
  const config = async () => (await f.request('/config')).json()
  const toggle = async (value) => {
    const response = await f.request('/config', { patch: { claudeUsageEnabled: value } })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.settings.claudeUsageEnabled, value)
    assert.equal(JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8')).claudeUsageEnabled, value)
    return data
  }
  const claude = (config) => config.sources.find(({ id }) => id === 'claude')
  const balance = () => f.messages.filter(({ kind }) => kind === 'balance').at(-1)
  const stop = () => f.request('/hooks/claude', { hook_event_name: 'Stop', session_id: 'usage-fixture' })
  await stop()
  assert.equal((await config()).settings.claudeUsageEnabled, false)
  await tick(100)
  assert.equal(calls, 0)
  await toggle(true)
  await tick(1)
  assert.equal(calls, 1)
  assert.deepEqual(claude(await config()).usage, usage)
  assert.equal(balance().status, 'ready')
  await tick(100)
  assert.equal(calls, 2)
  assert.equal(claude(await toggle(false)).usage, null)
  assert.equal(balance().status, 'disabled')
  assert.equal(balance().summary, '')
  finishPending({ session: { percent: 99 }, weekly: { percent: 99 } })
  await new Promise(setImmediate)
  assert.equal(claude(await config()).usage, null)
  assert.equal(balance().status, 'disabled', 'late poll must not restore the footer')
  assert.ok(f.messages.every(({ urgent }) => urgent !== true))
  await stop()
  await tick(100)
  assert.equal(calls, 2)
  await toggle(true)
  await tick(1)
  assert.equal(calls, 3)
  assert.equal(balance().status, 'ready')
})

test('hook status re-stats, but does not re-read or parse unchanged settings', (t) => {
  const path = join(temp(t), 'hooks.json')
  const integration = createJsonHooksIntegration({ source: 'fixture', events: ['Stop'], settingsPath: () => path })
  const read = fs.readFileSync
  const stat = fs.statSync
  let reads = 0
  let stats = 0
  t.mock.method(fs, 'readFileSync', (file, ...args) => { if (file === path) reads++; return read(file, ...args) })
  t.mock.method(fs, 'statSync', (file, ...args) => { if (file === path) stats++; return stat(file, ...args) })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  assert.equal(integration.status().installed, false)
  assert.equal(integration.status().readable, true)
  assert.equal(reads, 0)
  assert.equal(stats, 2)
  const hooked = JSON.stringify({ hooks: { Stop: [{ command: 'dafeiyu-hook' }] } })
  const unhooked = hooked.replace('dafeiyu', 'another')
  writeFileSync(path, hooked)
  const date = new Date('2020-01-01T00:00:00Z')
  utimesSync(path, date, date)
  const status = integration.status()
  assert.equal(status.installed, true)
  status.installed = false
  assert.equal(integration.status().installed, true)
  assert.equal(reads, 1)
  writeFileSync(path, unhooked)
  utimesSync(path, date, date)
  assert.equal(integration.status().installed, false, 'same size and mtime, different ctime')
  assert.equal(reads, 2)
  writeFileSync(path, '{invalid JSON')
  assert.equal(integration.status().readable, false)
  assert.equal(integration.status().readable, false)
  assert.equal(reads, 3)
  rmSync(path)
  assert.equal(integration.status().readable, true)
  assert.equal(integration.status().installed, false)
  assert.equal(reads, 3)
  integration.install()
  assert.equal(integration.status().installed, true)
  assert.equal(integration.uninstall(), true)
  assert.equal(integration.status().installed, false)
})

test('companion and injected vision factory never load the SDK; the default loads it once on demand', () => {
  const code = `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    let sdkImports = 0
    const client = 'export default class { messages = { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "mocked" }] }) } }'
    registerHooks({ resolve(specifier, context, next) {
      if (specifier !== '@anthropic-ai/sdk') return next(specifier, context)
      sdkImports++
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(client) }
    } })
    await import(${JSON.stringify(new URL('../src/index.js', import.meta.url).href)})
    const { VisionClient } = await import(${JSON.stringify(new URL('../src/vision-client.js', import.meta.url).href)})
    const request = { image: 'fixture', system: '', prompt: '', connection: {} }
    const defaultClient = new VisionClient()
    assert.equal(sdkImports, 0)
    const injected = new VisionClient({ clientFactory: () => ({ messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'injected' }] }) } }) })
    assert.equal(await injected.request(request), 'injected')
    assert.equal(sdkImports, 0)
    assert.deepEqual(await Promise.all([defaultClient.request(request), new VisionClient().request(request)]), ['mocked', 'mocked'])
    assert.equal(sdkImports, 1)
  `
  execFileSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 5000 })
})

test('hook CLI sends slim payloads, loads only its provider and uses startup only on cold hooks', { timeout: 10000 }, async (t) => {
  const home = temp(t)
  const runtimePath = join(home, 'daemon.json')
  const tracePath = join(home, 'imports.txt')
  const requests = []
  let statusCode = 200
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ method: req.method, path: req.url, token: req.headers['x-dafeiyu-token'], payload: JSON.parse(Buffer.concat(chunks)) })
    res.writeHead(statusCode).end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const runtime = JSON.stringify({ port: server.address().port, token: 'loopback-fixture-only' })
  writeFileSync(runtimePath, runtime)
  const stub = `import { writeFileSync } from 'node:fs'; export const ensureDaemon = () => writeFileSync(${JSON.stringify(runtimePath)}, ${JSON.stringify(runtime)})`
  const loader = `
    import { appendFileSync } from 'node:fs'
    import { registerHooks } from 'node:module'
    registerHooks({ resolve(specifier, context, next) {
      if (/^\\.\\.\\/src\\/(?:providers\\/(?:\\w+\\/index|registry)\\.js|daemon\\/client\\.js)$/.test(specifier)) {
        appendFileSync(${JSON.stringify(tracePath)}, specifier + '\\n')
      }
      if (specifier === '../src/daemon/client.js') return { shortCircuit: true, url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(stub))} }
      return next(specifier, context)
    } })
  `
  const hook = '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/bin/dafeiyu-hook.mjs'
  async function run(args, input = '') {
    writeFileSync(tracePath, '')
    await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(loader), hook, ...args], {
        env: { ...process.env, DAFEIYU_HOME: home }, cwd: home, timeout: 3000,
      }, (error, stdout, stderr) => {
        if (error) { reject(error); return }
        try { assert.equal(stdout, ''); assert.equal(stderr, ''); resolve() } catch (err) { reject(err) }
      })
      child.stdin.on('error', (error) => { if (!['EPIPE', 'ECONNRESET'].includes(error.code)) reject(error) })
      child.stdin.end(input)
    })
    return readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean)
  }
  const claude = '../src/providers/claude/index.js'
  const daemon = '../src/daemon/client.js'
  const event = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'fixture-session', tool_name: 'Read', tool_input: { private: 'do-not-forward' } })
  assert.deepEqual(await run(['--source', 'claude'], event), [claude])
  assert.equal(requests[0].path, '/hooks/claude')
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].token, 'loopback-fixture-only')
  assert.equal(requests[0].payload.session_id, 'fixture-session')
  assert.equal(requests[0].payload.tool_name, 'Read')
  assert.equal(requests[0].payload.tool_input, undefined)
  assert.deepEqual(await run(['--source', 'other', '--event', 'start', '--session', 'manual-session', '--name', 'gemini'], 'not JSON'), ['../src/providers/other/index.js'])
  assert.equal(requests.at(-1).path, '/hooks/other')
  assert.equal(requests.at(-1).payload.hook_event_name, 'UserPromptSubmit')
  assert.equal(requests.at(-1).payload.session_id, 'manual-session')
  assert.equal(requests.at(-1).payload.agent, 'gemini')
  for (const [source, event] of [['cursor', 'postToolUse'], ['codex', 'PreToolUse']]) {
    assert.deepEqual(await run(['--source', source, '--event', event]), [`../src/providers/${source}/index.js`])
    assert.equal(requests.at(-1).path, `/hooks/${source}`)
  }
  statusCode = 401
  assert.deepEqual(await run(['--source', 'claude'], event), [claude])
  assert.equal(requests.length, 5, 'HTTP failure does not spawn/retry')
  assert.deepEqual(await run(['--source', '__proto__'], event), [])
  assert.deepEqual(await run(['--source', 'claude'], '{malformed'), [])
  const oversized = JSON.stringify({ hook_event_name: 'PreToolUse', pad: 'x'.repeat(4 * 1024 * 1024) })
  assert.deepEqual(await run(['--source', 'claude'], oversized), [])
  assert.equal(requests.length, 5)
  statusCode = 200
  rmSync(runtimePath)
  assert.deepEqual(await run(['--source', 'claude', '--event', 'SessionEnd']), [claude])
  assert.equal(requests.length, 5)
  assert.deepEqual(await run(['--source', 'claude'], event), [claude, daemon])
  assert.equal(requests.length, 6, 'a cold non-ending hook ensures the daemon and retries')
})
