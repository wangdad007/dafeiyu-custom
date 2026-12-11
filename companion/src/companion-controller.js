import { frameChanged } from './capture-client.js'
import { CompanionError, REASONS, safeCode } from './errors.js'

const HOUR = 3600000
const TRANSIENT_MODEL_ERRORS = new Set(['model_timeout', 'model_failed', 'model_output'])
export class CompanionController {
  constructor({ configStore, capture, vision, say, gate = () => null, now = Date.now, timers = { setTimeout, clearTimeout }, usage = { get: () => [], save() {} }, maxConsecutiveErrors = 3 }) {
    Object.assign(this, { configStore, capture, vision, say, gate, now, timers, usage, maxConsecutiveErrors })
    this.enabled = false
    this.reason = 'stopped'
    this.generation = 0
    this.lastSaid = -Infinity
    this.protectedUntil = 0
    this.dragging = false
    this.emittingSelf = false
    this.consecutiveErrors = 0
    this.calls = usage.get().filter((t) => Number.isFinite(t) && t > now() - HOUR)
    this.counters = { checks: 0, captures: 0, requests: 0, bubbles: 0 }
    this.recent = []
    this.summaries = []
    this.lastFrame = undefined
    this.timer = undefined
    this.pending = false
    this.abort = undefined
  }
  status() {
    const reason = this.enabled && !this.pending ? this.localGate() ?? this.reason : this.reason
    return {
      running: this.enabled, inFlight: this.pending, reason,
      message: REASONS[reason] ?? REASONS.internal,
      callsLastHour: this.calls.filter((t) => t > this.now() - HOUR).length,
      counters: { ...this.counters },
    }
  }
  invalidate({ clear = false } = {}) {
    this.generation++
    this.abort?.abort()
    if (clear) { this.summaries = []; this.recent = []; this.lastFrame = undefined }
  }
  stop(reason = 'stopped') {
    this.consecutiveErrors = 0
    this.enabled = false
    this.reason = reason
    this.timers.clearTimeout(this.timer)
    this.timer = undefined
    this.invalidate({ clear: true })
    return this.status()
  }
  async start() {
    if (this.enabled) return this.status()
    this.consecutiveErrors = 0
    this.invalidate({ clear: true })
    const generation = this.generation
    const abort = new AbortController()
    this.abort = abort
    try {
      this.vision.assertReady()
      const state = await this.capture.status(this.configStore.get(), abort.signal)
      if (generation !== this.generation) return this.status()
      if (!state.permission) throw new CompanionError('permission')
      this.enabled = true
      this.reason = state.eligible ? 'ready' : state.reason
      this.schedule(500)
      return this.status()
    } catch (error) {
      if (generation !== this.generation) return this.status()
      this.stop(safeCode(error))
      throw error instanceof CompanionError ? error : new CompanionError('internal')
    }
  }
  configure(patch) {
    const config = this.configStore.update(patch)
    this.stop()
    return config
  }
  schedule(delay = this.configStore.get().intervalSeconds * 1000) {
    this.timers.clearTimeout(this.timer)
    this.timer = undefined
    if (!this.enabled) return
    this.timer = this.timers.setTimeout(() => { this.timer = undefined; void this.check() }, delay)
    this.timer?.unref?.()
  }
  localGate({ cooldown = true } = {}) {
    const reason = this.gate()
    if (reason) return reason
    if (this.dragging || this.now() < this.protectedUntil) return 'pet_busy'
    if (cooldown && this.now() - this.lastSaid < this.configStore.get().cooldownSeconds * 1000) return 'cooldown'
    return null
  }
  stateChanged() {
    const reason = this.localGate()
    if (reason) {
      this.reason = this.enabled ? reason : this.reason
      this.invalidate()
    }
  }
  interaction(report) {
    if (report?.type === 'drag-start') this.dragging = true
    if (report?.type === 'drag-end') this.dragging = false
    if (['drag-start', 'drag-end', 'click', 'double-click', 'action'].includes(report?.type)) {
      this.protectedUntil = this.now() + 8000
      this.stateChanged()
    }
  }
  observeMessage(message) {
    if (this.emittingSelf && message.kind === 'say') return
    if (message.kind === 'pulse' || (message.kind === 'say' && message.urgent === true)) {
      this.protectedUntil = Math.max(this.protectedUntil, this.now() + Math.max(1500, Math.min(15000, Number(message.ttlMs) || 8000)) + 1000)
      this.stateChanged()
    }
    if (message.kind === 'state' || message.kind === 'config') this.stateChanged()
    if (message.kind === 'say') {
      this.lastSaid = this.now()
      if (typeof message.message === 'string') this.recent = [...this.recent, message.message.slice(0, 80)].slice(-6)
      this.stateChanged()
    }
  }
  admitPreset(message) {
    // Preserve original chatter when this optional feature is stopped. Urgent
    // quota alerts always retain their existing priority and wording.
    return message.urgent === true || !this.enabled || this.localGate() === null
  }
  preview() {
    if (this.localGate({ cooldown: false })) throw new CompanionError('preview_busy')
    const text = `${this.configStore.get().address}，大肥鱼在这里陪着你。忙完这一小段，记得放松一下肩膀哦。`
    this.protectedUntil = this.now() + 8000
    this.invalidate()
    this.say(Array.from(text).slice(0, 80).join(''))
    return { ok: true, preview: true }
  }
  async check() {
    if (!this.enabled || this.pending) return
    this.pending = true
    const generation = this.generation
    const config = this.configStore.get()
    const abort = new AbortController()
    this.abort = abort
    let frame
    const current = () => this.enabled && !abort.signal.aborted && generation === this.generation && !this.localGate()
    try {
      const reason = this.localGate()
      if (reason) { this.reason = reason; return }
      this.calls = this.calls.filter((t) => t > this.now() - HOUR)
      if (this.calls.length >= config.hourlyLimit) { this.reason = 'hour_cap'; return }
      this.vision.assertReady()
      this.reason = 'checking'
      this.counters.checks++
      const before = await this.capture.status(config, abort.signal)
      if (!current()) return
      if (!before.eligible) { this.reason = before.reason; return }
      frame = await this.capture.capture(config, abort.signal)
      if (!current()) return
      if (!frame.eligible || !frame.image) { this.reason = frame.reason; return }
      this.counters.captures++
      if (frame.identity !== before.identity) { this.reason = 'stale'; return }
      const sceneUnchanged = !frameChanged(this.lastFrame, frame)
      // A metadata-only recheck immediately before upload protects a window
      // switched during capture. No full-screen fallback or extra screenshot.
      const beforeUpload = await this.capture.status(config, abort.signal)
      if (!current()) return
      if (!beforeUpload.eligible || beforeUpload.identity !== frame.identity) { this.reason = beforeUpload.eligible ? 'stale' : beforeUpload.reason; return }
      const at = this.now()
      this.calls.push(at)
      this.usage.save(this.calls)
      this.lastFrame = { identity: frame.identity, signature: Buffer.from(frame.signature) }
      this.reason = 'thinking'
      this.counters.requests++
      const decision = await this.vision.decide({ frame, config, summaries: [...this.summaries], recent: [...this.recent], sceneUnchanged, signal: abort.signal })
      delete frame.image
      if (!current()) return
      if (this.now() - at > 45000) { this.reason = 'stale'; return }
      const after = await this.capture.status(config, abort.signal)
      if (!current()) return
      if (!after.eligible || after.identity !== frame.identity) { this.reason = after.eligible ? 'stale' : after.reason; return }
      // Mandatory mode never silently drops a valid reply, including a
      // repeated line. The prompt asks for variety; privacy and timing gates
      // above still take priority over displaying stale or unsafe results.
      if (decision.speak !== true || typeof decision.text !== 'string' || !decision.text.trim()) throw new CompanionError('model_output')
      this.consecutiveErrors = 0
      if (decision.summary) this.summaries = [...this.summaries, decision.summary].slice(-4)
      this.lastSaid = this.now()
      this.recent = [...this.recent, decision.text].slice(-6)
      this.counters.bubbles++
      this.reason = 'spoke'
      this.emittingSelf = true
      try { this.say(decision.text) } finally { this.emittingSelf = false }
    } catch (error) {
      if (!this.enabled || abort.signal.aborted || generation !== this.generation) return
      const code = safeCode(error)
      if (code === 'capture_failed') this.reason = code
      else if (TRANSIENT_MODEL_ERRORS.has(code)) {
        this.consecutiveErrors += 1
        if (this.consecutiveErrors >= this.maxConsecutiveErrors) this.stop(code)
        else this.reason = code
      } else this.stop(code)
    } finally {
      if (frame) delete frame.image
      this.pending = false
      if (this.abort === abort) this.abort = undefined
      // Re-arm from completion, never from elapsed intervals; no catch-up work.
      this.schedule()
    }
  }
}
