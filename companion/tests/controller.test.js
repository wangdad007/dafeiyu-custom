import test from 'node:test'
import assert from 'node:assert/strict'
import { CompanionController } from '../src/companion-controller.js'
import { validateConfig } from '../src/companion-config.js'
import { CompanionError } from '../src/errors.js'

const ready = { eligible: true, permission: true, identity: '123:456', reason: 'ready' }
const frame = () => ({ ...ready, image: 'memory-only-jpeg', signature: Buffer.alloc(576, 100) })
const decision = { speak: true, text: '主人，专注了一会儿，也记得放松肩膀哦。', summary: '正在进行电脑工作' }
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }
function fixture(patch = {}) {
  let time = 100000000
  let config = validateConfig(patch)
  let gate = null
  let id = 0
  const scheduled = new Map()
  const emitted = []
  const counts = { status: 0, capture: 0, model: 0 }
  const saved = []
  const capture = {
    async status() { counts.status++; return { ...ready } },
    async capture() { counts.capture++; return frame() },
  }
  const vision = {
    assertReady() {},
    async decide() { counts.model++; return { ...decision } },
  }
  const controller = new CompanionController({
    configStore: { get: () => structuredClone(config), update: (p) => { config = validateConfig({ ...config, ...p }); return config } },
    capture, vision, say: (text) => emitted.push(text), gate: () => gate,
    now: () => time,
    timers: { setTimeout(fn, delay) { const key = ++id; scheduled.set(key, { fn, delay }); return key }, clearTimeout(key) { scheduled.delete(key) } },
    usage: { get: () => [], save: (value) => saved.push([...value]) },
  })
  return { controller, capture, vision, emitted, counts, saved, scheduled, advance: (ms) => { time += ms }, busy: (value = 'agent_busy') => { gate = value; controller.stateChanged() } }
}

test('construction, status, and stopped checks never capture or infer', async () => {
  const f = fixture()
  f.controller.status()
  await f.controller.check()
  assert.deepEqual(f.counts, { status: 0, capture: 0, model: 0 })
  assert.equal(f.controller.status().running, false)
  assert.equal(f.scheduled.size, 0)
})
test('Start checks metadata only; first scheduled work is explicit-user opt-in', async () => {
  const f = fixture()
  await f.controller.start()
  assert.deepEqual(f.counts, { status: 1, capture: 0, model: 0 })
  assert.equal([...f.scheduled.values()][0].delay, 500)
  f.controller.stop()
})
test('one pass captures one image, calls once, emits a short ordinary line', async () => {
  const f = fixture()
  await f.controller.start(); await f.controller.check()
  assert.equal(f.counts.capture, 1); assert.equal(f.counts.model, 1)
  assert.deepEqual(f.emitted, [decision.text])
  assert.equal(f.controller.lastFrame.image, undefined)
  assert.equal([...f.scheduled.values()][0].delay, 120000)
})
test('mandatory speech respects cooldown but does not skip unchanged images or repeated valid text', async () => {
  const f = fixture()
  const scenes = []
  f.vision.decide = async (options) => { f.counts.model++; scenes.push(options.sceneUnchanged); return { ...decision } }
  await f.controller.start(); await f.controller.check(); await f.controller.check()
  assert.equal(f.counts.capture, 1)
  f.advance(300001); await f.controller.check()
  assert.equal(f.counts.capture, 2); assert.equal(f.counts.model, 2)
  assert.equal(f.emitted.length, 2)
  assert.deepEqual(scenes, [false, true])
  assert.equal(f.controller.status().reason, 'cooldown')
})
test('single-flight does not enqueue model/capture work', async () => {
  const f = fixture(); const wait = deferred()
  f.vision.decide = async () => { f.counts.model++; return wait.promise }
  await f.controller.start()
  const pending = f.controller.check(); await new Promise(setImmediate)
  await f.controller.check(); await f.controller.check()
  assert.equal(f.counts.capture, 1); assert.equal(f.counts.model, 1)
  wait.resolve(decision); await pending
})
test('hourly limit is charged before each attempted model call and expires', async () => {
  const f = fixture({ hourlyLimit: 1, cooldownSeconds: 60 })
  f.vision.decide = async () => { f.counts.model++; return { ...decision } }
  await f.controller.start(); await f.controller.check(); f.advance(120000); await f.controller.check()
  assert.equal(f.counts.capture, 1); assert.equal(f.controller.status().reason, 'hour_cap')
  assert.equal(f.saved.length, 1)
  f.advance(3600001)
  f.capture.capture = async () => { f.counts.capture++; return { ...frame(), identity: '123:789' } }
  f.capture.status = async () => ({ ...ready, identity: '123:789' })
  await f.controller.check()
  assert.equal(f.counts.model, 2)
})
for (const reason of ['permission', 'session', 'away', 'excluded', 'no_window']) {
  test(`privacy gate ${reason} blocks capture without queued replay`, async () => {
    const f = fixture(); await f.controller.start()
    f.capture.status = async () => ({ eligible: false, permission: true, reason })
    await f.controller.check()
    assert.equal(f.counts.capture, 0); assert.equal(f.counts.model, 0)
    assert.equal(f.controller.status().reason, reason)
  })
}
for (const stage of ['preflight', 'capture', 'before-upload', 'model', 'after-model']) {
  test(`Stop while ${stage} is pending discards all late work`, async () => {
    const f = fixture(); const wait = deferred()
    await f.controller.start()
    let statusCount = 0
    f.capture.status = async () => {
      statusCount++
      return ((stage === 'preflight' && statusCount === 1) || (stage === 'before-upload' && statusCount === 2) || (stage === 'after-model' && statusCount === 3)) ? wait.promise : { ...ready }
    }
    if (stage === 'capture') f.capture.capture = async () => { f.counts.capture++; return wait.promise }
    if (stage === 'model') f.vision.decide = async () => { f.counts.model++; return wait.promise }
    const pending = f.controller.check(); await new Promise(setImmediate)
    f.controller.stop()
    wait.resolve(stage === 'capture' ? frame() : stage === 'model' ? decision : { ...ready })
    await pending
    assert.equal(f.emitted.length, 0)
    assert.equal(f.scheduled.size, 0)
    assert.equal(f.controller.status().running, false)
    if (['preflight', 'capture', 'before-upload'].includes(stage)) assert.equal(f.counts.model, 0)
  })
}
test('Stop wins even when Start metadata is unresolved', async () => {
  const f = fixture(); const wait = deferred()
  f.capture.status = () => wait.promise
  const pending = f.controller.start(); f.controller.stop(); wait.resolve({ ...ready }); await pending
  assert.equal(f.controller.status().running, false); assert.equal(f.scheduled.size, 0)
})
test('a busy transition invalidates a request even if it becomes idle again', async () => {
  const f = fixture(); const wait = deferred()
  f.vision.decide = () => wait.promise
  await f.controller.start(); const pending = f.controller.check(); await new Promise(setImmediate)
  f.busy(); f.busy(null); wait.resolve(decision); await pending
  assert.equal(f.emitted.length, 0)
})
test('all-provider busy gate blocks preflight, but urgent quota alerts remain admitted', async () => {
  const f = fixture(); await f.controller.start(); f.busy(); await f.controller.check()
  assert.equal(f.counts.capture, 0)
  assert.equal(f.controller.admitPreset({ urgent: false }), false)
  assert.equal(f.controller.admitPreset({ urgent: true }), true)
})
test('ordinary preset chatter shares cooldown while enabled, unchanged when stopped', async () => {
  const f = fixture(); await f.controller.start()
  const message = { kind: 'say', message: '原来的自定义文案', urgent: false }
  assert.equal(f.controller.admitPreset(message), true)
  f.controller.observeMessage(message)
  assert.equal(f.controller.admitPreset(message), false)
  await f.controller.check(); assert.equal(f.counts.capture, 0)
  f.controller.stop(); assert.equal(f.controller.admitPreset(message), true)
})
test('completion overlay and dragging protect pet speech and cancel old results', async () => {
  const f = fixture(); await f.controller.start()
  f.controller.observeMessage({ kind: 'pulse', state: 'SUCCESS', ttlMs: 6000 })
  await f.controller.check(); assert.equal(f.counts.capture, 0)
  f.advance(8000); f.controller.interaction({ type: 'drag-start' }); f.advance(20000)
  await f.controller.check(); assert.equal(f.counts.capture, 0)
  f.controller.interaction({ type: 'drag-end' }); f.advance(8001)
  await f.controller.check(); assert.equal(f.counts.capture, 1)
})
test('window identity changes before upload prevent a model call', async () => {
  const f = fixture(); await f.controller.start(); let count = 0
  f.capture.status = async () => ({ ...ready, identity: ++count === 1 ? ready.identity : '123:999' })
  await f.controller.check(); assert.equal(f.counts.model, 0); assert.equal(f.emitted.length, 0)
})
test('window changes or lock after inference discard the reply', async () => {
  const f = fixture(); await f.controller.start(); let count = 0
  f.capture.status = async () => ++count === 3 ? { ...ready, eligible: false, reason: 'session' } : { ...ready }
  await f.controller.check(); assert.equal(f.counts.model, 1); assert.equal(f.emitted.length, 0)
})
test('model_rejected stops immediately without retries or fallback', async () => {
  const f = fixture(); f.vision.decide = async () => { f.counts.model++; throw new CompanionError('model_rejected') }
  await f.controller.start(); await f.controller.check(); await f.controller.check()
  assert.equal(f.counts.model, 1)
  assert.equal(f.controller.status().running, false)
  assert.equal(f.controller.status().reason, 'model_rejected')
  assert.equal(f.scheduled.size, 0)
})
test('gateway_config failure stops on the first check before capture', async () => {
  const f = fixture(); await f.controller.start()
  f.vision.assertReady = () => { throw new CompanionError('gateway_config') }
  await f.controller.check(); await f.controller.check()
  assert.deepEqual(f.counts, { status: 1, capture: 0, model: 0 })
  assert.equal(f.controller.status().running, false)
  assert.equal(f.controller.status().reason, 'gateway_config')
  assert.equal(f.scheduled.size, 0)
})
for (const failure of ['model_timeout', 'model_failed', 'model_output', 'silent decision']) {
  test(`${failure} waits for the next interval and stops after three consecutive failures`, async () => {
    const f = fixture()
    const code = failure === 'silent decision' ? 'model_output' : failure
    let succeeds = false
    f.vision.decide = async () => {
      f.counts.model++
      if (succeeds) return { ...decision }
      if (failure === 'silent decision') return { speak: false, text: '', summary: '工作' }
      throw new CompanionError(code)
    }
    const nextScheduledCheck = async (delay) => {
      assert.equal(f.scheduled.size, 1)
      const [key, timer] = f.scheduled.entries().next().value
      assert.equal(timer.delay, delay)
      f.scheduled.delete(key)
      f.advance(delay)
      timer.fn()
      await new Promise(setImmediate)
    }
    const waitAfterFailure = (attempt, streak) => {
      assert.equal(f.counts.model, attempt)
      assert.equal(f.controller.status().callsLastHour, attempt)
      assert.equal(f.controller.consecutiveErrors, streak)
      assert.equal(f.controller.status().running, true)
      assert.equal(f.controller.status().reason, code)
      assert.equal(f.scheduled.size, 1)
      assert.equal([...f.scheduled.values()][0].delay, 120000)
    }
    await f.controller.start()
    await nextScheduledCheck(500); waitAfterFailure(1, 1)
    await nextScheduledCheck(120000); waitAfterFailure(2, 2)
    assert.deepEqual(f.emitted, [])
    succeeds = true
    await nextScheduledCheck(120000)
    assert.deepEqual(f.emitted, [decision.text])
    assert.equal(f.controller.consecutiveErrors, 0)
    succeeds = false
    f.advance(300001) // Resume after the successful line's cooldown.
    await nextScheduledCheck(120000); waitAfterFailure(4, 1)
    await nextScheduledCheck(120000); waitAfterFailure(5, 2)
    await nextScheduledCheck(120000)
    assert.equal(f.controller.status().running, false)
    assert.equal(f.controller.status().reason, code)
    assert.equal(f.controller.status().callsLastHour, 6)
    assert.equal(f.controller.consecutiveErrors, 0)
    assert.equal(f.scheduled.size, 0)
    await f.controller.check()
    assert.equal(f.counts.model, 6)
    assert.deepEqual(f.emitted, [decision.text])
  })
}
test('configuration changes stop observation and clear memory; preview never captures', async () => {
  const f = fixture(); await f.controller.start()
  f.controller.configure({ address: '朋友' })
  assert.equal(f.controller.status().running, false)
  const before = { ...f.counts }; f.controller.preview()
  assert.deepEqual(f.counts, before); assert.match(f.emitted[0], /^朋友/u)
  assert.equal(f.controller.summaries.length, 0)
})
test('unverified model and missing permissions cannot start', async () => {
  const f = fixture(); f.vision.assertReady = () => { throw new CompanionError('unverified') }
  await assert.rejects(f.controller.start(), { code: 'unverified' })
  assert.equal(f.counts.status, 0)
  f.vision.assertReady = () => {}; f.capture.status = async () => ({ permission: false, eligible: false, reason: 'permission' })
  await assert.rejects(f.controller.start(), { code: 'permission' })
  assert.equal(f.controller.status().running, false)
})
test('bounded summaries/utterances retain recent context in mandatory mode', async () => {
  const f = fixture(); await f.controller.start()
  for (let i = 0; i < 9; i++) {
    f.capture.status = async () => ({ ...ready, identity: `123:${500 + i}` })
    f.capture.capture = async () => ({ ...frame(), identity: `123:${500 + i}` })
    f.vision.decide = async () => ({ speak: true, text: `关心${i}`, summary: `高层活动${i}` })
    await f.controller.check(); f.advance(300001)
  }
  assert.equal(f.controller.recent.length, 6); assert.equal(f.controller.summaries.length, 4)
  f.controller.stop(); assert.equal(f.controller.recent.length, 0); assert.equal(f.controller.lastFrame, undefined)
})

test('a synchronous SAY echo is not recorded twice or allowed to invalidate its own decision', async () => {
  const f = fixture(); await f.controller.start()
  const generation = f.controller.generation
  let during
  f.controller.say = (text) => {
    f.emitted.push(text)
    f.controller.observeMessage({ kind: 'say', message: text })
    during = f.controller.status()
  }
  await f.controller.check()
  assert.deepEqual(f.controller.recent, [decision.text])
  assert.deepEqual(f.emitted, [decision.text])
  assert.equal(f.controller.generation, generation)
  assert.equal(during.reason, 'spoke')
  assert.equal(during.counters.bubbles, 1)
  assert.equal(f.controller.reason, 'spoke')
  assert.equal(f.controller.status().running, true)
  assert.equal(f.controller.status().inFlight, false)
  assert.equal(f.controller.status().reason, 'cooldown')
  f.advance(300001)
  assert.equal(f.controller.status().reason, 'spoke')
  f.controller.observeMessage({ kind: 'say', message: '外部气泡' })
  assert.deepEqual(f.controller.recent, [decision.text, '外部气泡'])
  assert.equal(f.controller.generation, generation + 1)
  assert.equal(f.controller.status().reason, 'cooldown')
})
