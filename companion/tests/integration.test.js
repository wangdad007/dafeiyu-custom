import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, runInContext, runInNewContext } from 'node:vm'
import { createMessage } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/core/protocol.js'
import { daemonFixture } from './daemon-fixture.js'
import { petGate } from '../src/index.js'

test('all enabled providers participate in the companion busy gate', () => {
  const hub = { displayed: 'claude', available: ['claude', 'codex'], channels: new Map([['claude', { snapshot: new Map([['state', { state: 'IDLE' }]]) }], ['codex', { snapshot: new Map([['state', { state: 'WORKING' }]]) }]]) }
  assert.equal(petGate({ hub, bubbleMode: 'auto' }), 'agent_busy')
  hub.channels.get('codex').snapshot.get('state').state = 'IDLE'
  assert.equal(petGate({ hub, bubbleMode: 'auto' }), null)
  assert.equal(petGate({ hub, bubbleMode: 'hidden' }), 'hidden')
  assert.equal(petGate({ hub, docked: true }), 'docked')
  assert.equal(petGate({ hub, hidden: true, docked: true }), 'hidden')
  assert.equal(petGate({ hub, hidden: true, docked: true, closed: true }), 'stopped')
  assert.equal(petGate({ hub: null, bubbleMode: 'auto' }), 'no_provider')
})
test('real daemon/socket/auth and toPet chain with fake images/models only', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  assert.ok(f.extension)
  for (let i = 0; i < 3; i++) {
    const response = await f.request('/companion/status'); assert.equal(response.status, 200)
    const data = await response.json(); assert.equal(data.running, false); assert.equal(data.speechPolicy, 'required')
    assert.equal(JSON.stringify(data).includes('PRIVATE_FIXTURE_IMAGE'), false)
  }
  assert.deepEqual(f.extension.trace, { captures: 0, models: 0, permissions: 0 })
  assert.equal((await fetch(`${f.url}/companion/status`)).status, 401)
  assert.equal((await f.request('/companion/status', undefined, { origin: 'https://example.com' })).status, 403)
  assert.equal((await f.request('/companion/start', {})).status, 400)
  assert.equal((await f.request('/companion/permission', {})).status, 400)
  assert.equal((await f.request('/companion/config', { patch: { enabled: true } })).status, 400)
  assert.deepEqual(f.extension.trace, { captures: 0, models: 0, permissions: 0 })
  f.daemon.hub.setAvailable(['claude', 'codex'])
  for (const provider of ['claude', 'codex']) {
    await f.request(`/providers/${provider}/messages`, { messages: [createMessage('state', { state: 'IDLE' })] })
  }
  assert.equal((await f.request('/companion/start', { confirm: true })).status, 200)
  assert.equal(f.extension.trace.captures, 0)
  await f.extension.controller.check()
  const says = f.messages.filter((message) => message.kind === 'say')
  assert.equal(says.length, 1); assert.equal(says[0].urgent, false)
  assert.match(says[0].message, /主人/u); assert.equal(says[0].clip, 'say_screen')
  assert.deepEqual(f.extension.controller.recent, [says[0].message])
  assert.ok(f.messages.some((message) => message.kind === 'play'))
  assert.deepEqual(f.extension.trace, { captures: 1, models: 1, permissions: 0 })
  // Existing preset wording is suppressed only by the shared enabled cooldown.
  f.helperOptions().onSettingsChange({ request: 'whisper' })
  assert.equal(f.messages.filter((message) => message.kind === 'say').length, 1)
  await f.request('/companion/stop', {})
  assert.deepEqual(f.daemon.whisper.lines.generic, ['这一句是原有的自定义文案'])
  // Existing seasonal categories are randomized; restrict the test pool, not
  // production behavior, so this assertion specifically checks custom wording.
  f.daemon.whisper.lines = { generic: [...f.daemon.whisper.lines.generic] }
  f.helperOptions().onSettingsChange({ request: 'whisper' })
  assert.equal(f.messages.filter((message) => message.kind === 'say').at(-1).message, '这一句是原有的自定义文案')
  const config = JSON.parse(readFileSync(`${f.home}/config.json`, 'utf8'))
  assert.deepEqual(config.bubbleText.chatter, ['这一句是原有的自定义文案'])
  assert.equal(f.warnings.length, 0)
})
test('missing optional extension leaves original daemon available', async (t) => {
  const f = await daemonFixture({ missing: true }); t.after(() => f.close())
  assert.equal((await f.request('/status')).status, 200)
  assert.equal((await f.request('/companion/status')).status, 404)
  assert.equal(f.warnings.length, 1)
  assert.match(f.warnings[0], /original pet remains active/u)
})
test('same companion home restarts stopped and retains hourly attempt counts', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  f.daemon.hub.setAvailable(['claude'])
  await f.request('/providers/claude/messages', { messages: [createMessage('state', { state: 'IDLE' })] })
  await f.request('/companion/start', { confirm: true }); await f.extension.controller.check()
  const { createCompanionExtension } = await import('../src/index.js')
  const fresh = createCompanionExtension({ home: f.home, say: () => assert.fail('restart cannot speak'), gate: () => null, capture: { status: async () => ({ permission: true }) }, vision: { assertReady() {} } })
  assert.equal(fresh.controller.status().running, false)
  assert.equal(fresh.controller.status().callsLastHour, 1)
})

test('real Claude Stop pulse resumes observation despite stale hub THINKING snapshot', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  for (const hook_event_name of ['UserPromptSubmit', 'Stop']) {
    await f.request('/hooks/claude', { hook_event_name, session_id: 'completed-lifecycle-test' })
  }
  const pulse = f.messages.filter((m) => m.kind === 'pulse').at(-1)
  assert.equal(pulse.resumeState, 'IDLE')
  assert.equal(f.daemon.hub.channels.get('claude').snapshot.get('state').state, 'THINKING')
  f.extension.advance(10000)
  await f.request('/companion/start', { confirm: true })
  await f.extension.controller.check()
  assert.equal(f.extension.trace.models, 1)
  assert.equal(f.extension.trace.captures, 1)
  assert.ok(f.messages.some((m) => m.kind === 'say'))
})
test('next active Claude turn supersedes the previous completion resume', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  for (const hook_event_name of ['UserPromptSubmit', 'Stop', 'UserPromptSubmit']) {
    await f.request('/hooks/claude', { hook_event_name, session_id: 'new-turn-lifecycle-test' })
  }
  f.extension.advance(10000)
  await f.request('/companion/start', { confirm: true })
  await f.extension.controller.check()
  assert.equal(f.extension.trace.models, 0)
  assert.equal(f.extension.controller.status().reason, 'agent_busy')
})
test('completion of one Claude session does not hide another active session', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  for (const session_id of ['parallel-one', 'parallel-two']) {
    await f.request('/hooks/claude', { hook_event_name: 'UserPromptSubmit', session_id })
  }
  await f.request('/hooks/claude', { hook_event_name: 'Stop', session_id: 'parallel-one' })
  f.extension.advance(10000)
  await f.request('/companion/start', { confirm: true })
  await f.extension.controller.check()
  assert.equal(f.extension.trace.models, 0)
  await f.request('/hooks/claude', { hook_event_name: 'Stop', session_id: 'parallel-two' })
  f.extension.advance(10000)
  await f.extension.controller.check()
  assert.equal(f.extension.trace.models, 1)
})
test('provider reset or replaced snapshot invalidates a completion override', () => {
  const original = { state: 'WORKING' }
  const channel = { snapshot: new Map([['state', original]]) }
  const hub = { displayed: 'claude', available: ['claude'], channels: new Map([['claude', channel]]) }
  const providerResumes = new Map([['claude', { snapshot: original, state: 'IDLE' }]])
  const gate = () => petGate({ hub, bubbleMode: 'auto', providerResumes })
  assert.equal(gate(), null)
  channel.snapshot.set('state', { state: 'WAITING' })
  assert.equal(gate(), 'agent_busy')
  channel.snapshot.set('state', { state: 'ERROR' })
  assert.equal(gate(), 'agent_busy')
  channel.snapshot.set('state', { state: 'IDLE' })
  assert.equal(gate(), null)
})


test('staged settings refreshes companion only on entry, while visible, or when an action needs it', async () => {
  const source = readFileSync(new URL('../build/integration/settings.js', import.meta.url), 'utf8')
  const status = { running: false, model: {}, compatibility: { ok: true }, config: { excludeApps: [] }, counters: {}, requiredExclusions: [] }
  const nodes = new Map()
  const requests = []
  const page = {
    AbortSignal,
    location: { hash: '#fixture-token', search: '', pathname: '/settings' },
    history: { replaceState() {} },
    document: {
      body: { classList: { add() {}, remove() {} } },
      querySelectorAll: () => [],
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, { addEventListener() {} })
        return nodes.get(id)
      },
    },
    window: { addEventListener() {} },
    setInterval() {},
    async fetch(path) {
      if (path === '/companion/status') requests.push(path)
      return { ok: path === '/companion/status', json: async () => status }
    },
  }
  runInNewContext(source, page)
  await new Promise(setImmediate)
  assert.equal(requests.length, 1, 'load once on the initial non-companion tab')
  await page.refresh()
  assert.equal(requests.length, 1, 'skip background polling after the first status')
  page.selectSection('companion')
  assert.equal(requests.length, 2, 'refresh immediately on tab entry')
  await new Promise(setImmediate)
  await page.refresh()
  assert.equal(requests.length, 3, 'poll while the companion tab is visible')
  await new Promise(setImmediate)
  await page.companionDo(async () => ({ ...status, running: true }))
  assert.equal(nodes.get('companion-state').textContent, '陪伴已开启')
  assert.equal(requests.length, 3, 'render the complete action response without another GET')
  await page.companionDo(async () => ({ preview: true }))
  assert.equal(requests.length, 4, 'refresh when the action has no full status')
  await new Promise(setImmediate)
  await page.companionDo(async () => { throw new Error('fixture action failed') })
  assert.equal(nodes.get('companion-error').textContent, 'fixture action failed')
  assert.equal(requests.length, 5, 'refresh on action failure')
  await new Promise(setImmediate)
  page.location.search = '?section=companion'
  runInNewContext(source, { ...page, document: page.document })
  await new Promise(setImmediate)
  assert.equal(requests.length, 6, 'a direct authenticated companion tab load refreshes once')
})

test('native hide and dock reports block captures and presets, but not urgent quota alerts', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  f.daemon.hub.setAvailable(['claude'])
  await f.request('/providers/claude/messages', { messages: [createMessage('state', { state: 'IDLE' })] })
  const { controller, trace, advance } = f.extension
  const helper = f.helperOptions()
  const says = () => f.messages.filter((message) => message.kind === 'say')
  f.daemon.whisper.lines = { generic: ['这一句是原有的自定义文案'] }
  await f.request('/companion/start', { confirm: true })
  helper.onSettingsChange({ hidden: true, request: 'whisper' })
  await controller.check()
  assert.equal(controller.status().reason, 'hidden')
  assert.equal(trace.captures, 0)
  assert.equal(says().length, 0)
  f.daemon.whisper.alertQuota({}, { session: { percent: 80 } })
  assert.equal(says().at(-1).urgent, true)

  helper.onSettingsChange({ hidden: false })
  helper.onInput({ type: 'drag-end', edge: 'left' })
  advance(600000)
  await controller.check()
  assert.equal(controller.status().reason, 'docked')
  assert.equal(trace.captures, 0)
  assert.ok(f.messages.some((message) => message.kind === 'dock' && message.edge === 'left'))
  // Presets stay suppressed even with screen observation stopped.
  await f.request('/companion/stop', {})
  helper.onSettingsChange({ request: 'whisper' })
  assert.equal(says().length, 1)
  f.daemon.whisper.alertQuota({}, { weekly: { percent: 95 } })
  assert.equal(says().length, 2)
  assert.equal(says().at(-1).urgent, true)
  helper.onInput({ type: 'drag-start' })
  helper.onInput({ type: 'drag-end' })
  assert.ok(f.messages.some((message) => message.kind === 'dock' && message.edge === null))
  helper.onSettingsChange({ request: 'whisper' })
  assert.equal(says().length, 3)
  assert.equal(says().at(-1).urgent, false)

  helper.onSettingsChange({ hidden: true })
  assert.equal((await f.request('/character', { id: 'codex:fixture' })).status, 200)
  assert.notEqual(f.helperOptions(), helper)
  assert.equal(controller.status().running, false)
  f.helperOptions().onSettingsChange({ request: 'whisper' })
  assert.equal(says().length, 4, 'the restarted character is visible again')
  advance(600000)
  await f.request('/companion/start', { confirm: true })
  await controller.check()
  assert.equal(trace.captures, 1)
  assert.equal(trace.models, 1)
})

test('docking aborts a pending capture and hiding aborts a pending model decision', async (t) => {
  const f = await daemonFixture(); t.after(() => f.close())
  f.daemon.hub.setAvailable(['claude'])
  await f.request('/providers/claude/messages', { messages: [createMessage('state', { state: 'IDLE' })] })
  const { controller, trace, advance } = f.extension
  const helper = f.helperOptions()
  await f.request('/companion/start', { confirm: true })
  const capture = controller.capture.capture
  let finishCapture
  let captureSignal
  controller.capture.capture = (_config, signal) => {
    captureSignal = signal
    return new Promise((resolve) => { finishCapture = resolve })
  }
  const checkingCapture = controller.check()
  await new Promise(setImmediate)
  assert.ok(captureSignal)
  helper.onInput({ type: 'drag-end', edge: 'right' })
  assert.equal(captureSignal.aborted, true)
  assert.equal(controller.status().reason, 'docked')
  finishCapture(await capture())
  await checkingCapture
  assert.equal(trace.models, 0)
  controller.capture.capture = capture
  helper.onInput({ type: 'drag-start' })
  helper.onInput({ type: 'drag-end' })
  advance(10000)
  let finishModel
  let modelSignal
  controller.vision.decide = ({ signal }) => {
    modelSignal = signal
    return new Promise((resolve) => { finishModel = resolve })
  }
  const checkingModel = controller.check()
  await new Promise(setImmediate)
  assert.ok(modelSignal)
  helper.onSettingsChange({ hidden: true })
  assert.equal(modelSignal.aborted, true)
  finishModel({ speak: true, text: 'An obsolete fixture reply', summary: 'fixture' })
  await checkingModel
  assert.equal(controller.status().reason, 'hidden')
  assert.ok(f.messages.every((message) => message.kind !== 'say'))
})

test('staged settings skips hidden browser polls and immediately refreshes on visibility', async () => {
  const source = readFileSync(new URL('../build/integration/settings.js', import.meta.url), 'utf8')
  const requests = []
  const listeners = new Map()
  const element = { addEventListener() {} }
  let tick
  const document = {
    hidden: false,
    body: { classList: { add() {}, remove() {} } },
    querySelectorAll: () => [], getElementById: () => element,
    addEventListener: (event, listener) => listeners.set(event, listener),
  }
  const page = {
    document, AbortSignal, window: { addEventListener() {} },
    location: { hash: '#fixture-token', search: '', pathname: '/settings' },
    history: { replaceState() {} },
    setInterval(callback, delay) { assert.equal(delay, 5000); tick = callback },
    async fetch(path) { requests.push(path); return { ok: false } },
  }
  const polls = () => requests.filter((path) => path === '/config').length
  const visibility = () => listeners.get('visibilitychange')()
  const context = createContext(page)
  runInContext(source, context)
  assert.equal(polls(), 1)
  document.hidden = true
  tick(); tick(); visibility()
  assert.equal(polls(), 1)
  await page.refresh()
  assert.equal(polls(), 2, 'explicit refreshes are not gated')
  document.hidden = false
  visibility()
  assert.equal(polls(), 3)
  tick()
  assert.equal(polls(), 4)
  assert.equal(runInContext("PET_TABS[0].groups[1][1].find(({ key }) => key === 'claudeUsageEnabled').type", context), 'switch')
})
