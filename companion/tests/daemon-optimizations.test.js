import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { HelperProcess } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/pet/helper-process.js'
import { rotateLogFile } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/pet/helper-log.js'
import { createUsagePoller } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/daemon/usage-poller.js'
import { isUsageDisabled, claudeCommands, queryClaudeUsage } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/providers/claude/usage.js'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dafeiyu-optimizations-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const fakeHelper = `
  const { createInterface } = require('node:readline')
  const reply = (kind) => console.log(JSON.stringify({ protocolVersion: 1, kind }))
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { kind } = JSON.parse(line)
    if (kind === 'ping' && process.argv[1] === 'responsive') reply('pong')
  })
  reply('ready')
`
async function heartbeatFixture(t, mode) {
  let wallTime = 100000
  const heartbeatMs = 5000
  const warnings = []
  const logFile = join(temp(t), 'helper.log')
  t.mock.method(Date, 'now', () => wallTime)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const helper = new HelperProcess({
    command: process.execPath, args: ['-e', fakeHelper, '--', mode], logFile,
    heartbeatMs, heartbeatTimeoutMs: 15000,
  }, { warn: (message) => warnings.push(message) })
  const send = t.mock.method(helper, 'send')
  const child = helper.start()
  t.after(async () => { helper.stop(); await helper.whenExited() })
  const replies = createInterface({ input: child.stdout })
  await once(replies, 'line')
  assert.equal(helper.spawned, true)
  return {
    helper, child, replies, warnings, logFile, send,
    tick(wallElapsed = heartbeatMs) { wallTime += wallElapsed; t.mock.timers.tick(heartbeatMs) },
  }
}

test('first heartbeat after a sleep/wake jump sends PING without killing a healthy helper', { timeout: 5000 }, async (t) => {
  const f = await heartbeatFixture(t, 'responsive')
  const pong = once(f.replies, 'line')
  f.tick(60000) // Only the wall clock jumped; one interval callback ran.
  assert.equal(f.child.killed, false)
  assert.equal(f.send.mock.callCount(), 1)
  assert.equal(f.send.mock.calls[0].arguments[0].kind, 'ping')
  assert.equal(JSON.parse((await pong)[0]).kind, 'pong')
  assert.equal(f.helper.lastPongAt, Date.now())
  assert.equal(f.helper.missedPings, 0)
  assert.deepEqual(f.warnings, [])
  assert.match(readFileSync(f.logFile, 'utf8'), /INFO heartbeat timer jumped .*sleep\/wake/u)
})

test('unresponsive helper is killed only after enough missed PINGs and an expired timeout', { timeout: 5000 }, async (t) => {
  const f = await heartbeatFixture(t, 'silent')
  f.tick(11000) // A late tick, but below the sleep threshold.
  f.tick() // Already past 15s, but fewer than three PINGs have been missed.
  assert.equal(f.child.killed, false)
  f.tick()
  assert.equal(f.child.killed, false)
  assert.equal(f.send.mock.callCount(), 3)
  assert.ok(f.send.mock.calls.every(({ arguments: [message] }) => message.kind === 'ping'))
  assert.equal(f.helper.missedPings, 3)
  const exited = once(f.child, 'exit')
  f.tick()
  assert.equal(f.child.killed, true)
  assert.equal((await exited)[1], 'SIGTERM')
  assert.ok(f.warnings.includes('dafeiyu helper heartbeat timed out'))
  assert.equal(f.helper.lastHeartbeatTickAt, 0)
  assert.equal(f.helper.missedPings, 0)
})

const HOUR = 60 * 60 * 1000
function pollerFixture(t, query, pollMs = 5 * 60 * 1000) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warnings = []
  const results = []
  let calls = 0
  const poller = createUsagePoller({
    query: () => { calls++; return query(calls) }, enabled: () => true,
    onUsage: (usage) => results.push(usage), logger: { warn: (message) => warnings.push(message) },
    timings: { pollMs, afterTurnMs: 20000 },
  })
  t.after(() => poller.stop())
  poller.start()
  return {
    poller, warnings, results, get calls() { return calls },
    async tick(ms) { t.mock.timers.tick(ms); await new Promise(setImmediate) },
  }
}

for (const value of ['/usr/bin/false', ' OfF ']) {
  test(`disabled Claude usage (${JSON.stringify(value)}) never spawns, warns, or polls again`, async (t) => {
    const environment = { DAFEIYU_CLAUDE: value }
    assert.equal(isUsageDisabled(environment), true)
    const commands = claudeCommands(environment)
    assert.deepEqual(commands, [])
    const run = t.mock.fn()
    const query = () => queryClaudeUsage({ commands, run })
    assert.equal(await query(), null)
    const f = pollerFixture(t, query)
    await f.tick(0)
    f.poller.afterTurn()
    f.poller.start()
    await f.tick(HOUR * 2)
    assert.equal(f.calls, 1)
    assert.equal(run.mock.callCount(), 0)
    assert.deepEqual(f.results, [])
    assert.deepEqual(f.warnings, [])
  })
}

test('Claude usage recognizes all disable sentinels and preserves real command overrides', () => {
  for (const value of ['off', 'none', 'false', '0', '/usr/bin/false', '/bin/false']) {
    assert.equal(isUsageDisabled({ DAFEIYU_CLAUDE: ` ${value.toUpperCase()} ` }), true)
  }
  const environment = { DAFEIYU_CLAUDE: '/some/real/claude' }
  assert.equal(isUsageDisabled(environment), false)
  assert.deepEqual(claudeCommands(environment), ['/some/real/claude'])
  assert.deepEqual(claudeCommands({}, '/test-home'), ['claude', '/test-home/.local/bin/claude'])
})

test('usage failures back off to one hour, throttle warnings, and reset after success', async (t) => {
  const pollMs = 5 * 60 * 1000
  const result = { session: { percent: 42 } }
  const f = pollerFixture(t, async (calls) => {
    if (calls === 13 || calls === 15) return result
    throw new Error(calls === 1 ? 'temporary usage error' : 'another usage error')
  }, pollMs)
  await f.tick(0)
  assert.equal(f.calls, 1)
  assert.equal(f.warnings.length, 1)
  const delays = [pollMs, pollMs * 2, pollMs * 4, pollMs * 8, ...Array(8).fill(HOUR)]
  for (const [i, delay] of delays.entries()) {
    await f.tick(delay - 1)
    assert.equal(f.calls, i + 1)
    await f.tick(1)
    assert.equal(f.calls, i + 2)
    assert.equal(f.warnings.length, i < 10 ? 2 : 3)
  }
  assert.deepEqual(f.results, [result])
  assert.match(f.warnings[1], /another usage error/u)
  assert.equal(f.warnings[1], f.warnings[2])
  for (const calls of [14, 15]) {
    await f.tick(pollMs - 1)
    assert.equal(f.calls, calls - 1)
    await f.tick(1)
    assert.equal(f.calls, calls)
  }
  assert.deepEqual(f.results, [result, result])
  assert.equal(f.warnings.length, 4, 'the first failure after recovery is logged again')
})

test('an after-turn notification during a failed usage query takes priority over backoff', async (t) => {
  let fail
  const f = pollerFixture(t, () => new Promise((_, reject) => { fail = reject }))
  await f.tick(0)
  f.poller.afterTurn()
  fail(new Error('usage unavailable'))
  await new Promise(setImmediate)
  await f.tick(19999)
  assert.equal(f.calls, 1)
  await f.tick(1)
  assert.equal(f.calls, 2)
  fail(new Error('usage unavailable'))
  await new Promise(setImmediate)
})

test('daemon.log rotation skips small files, replaces .1 for an oversized log, and is best effort', (t) => {
  const path = join(temp(t), 'daemon.log')
  assert.doesNotThrow(() => rotateLogFile(path))
  writeFileSync(path, 'small log')
  rotateLogFile(path)
  assert.equal(existsSync(`${path}.1`), false)
  const oversized = Buffer.alloc(1024 * 1024 + 1, 'x')
  writeFileSync(path, oversized)
  writeFileSync(`${path}.1`, 'old backup')
  rotateLogFile(path)
  assert.equal(existsSync(path), false)
  assert.deepEqual(readFileSync(`${path}.1`), oversized)
})
