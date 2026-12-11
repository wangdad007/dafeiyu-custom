import { join } from 'node:path'
import { configStore, readJson, writeAtomic, REQUIRED_EXCLUSIONS } from './companion-config.js'
import { CaptureClient } from './capture-client.js'
import { VisionClient, MODEL, MAPPED_MODEL, EFFORT, BASE_URL } from './vision-client.js'
import { CompanionController } from './companion-controller.js'
import { CompanionError, safeCode } from './errors.js'

export function petGate({ hub, bubbleMode, closed = false, providerResumes, docked = false, hidden = false }) {
  if (closed) return 'stopped'
  if (bubbleMode === 'hidden' || hidden) return 'hidden'
  if (docked) return 'docked'
  if (!hub?.displayed) return 'no_provider'
  for (const id of hub.available) {
    const snapshot = hub.channels.get(id)?.snapshot.get('state')
    const resumed = providerResumes?.get(id)
    // Completion pulses tell the native pet to resume IDLE, but ProviderHub
    // retains the preceding STATE snapshot. Override only that exact snapshot;
    // a new turn, dismissed error, or reset automatically supersedes it.
    const state = resumed && resumed.snapshot === snapshot ? resumed.state : snapshot?.state
    if (state !== undefined && state !== 'IDLE') return 'agent_busy'
  }
  return null
}
export function createCompanionExtension({ home, say, gate, capture = new CaptureClient(), vision = new VisionClient(), now, timers }) {
  const store = configStore(join(home, 'companion.json'))
  const usagePath = join(home, 'companion-usage.json')
  const controller = new CompanionController({
    configStore: store, capture, vision, say, gate, ...(now ? { now } : {}), ...(timers ? { timers } : {}),
    usage: {
      get: () => {
        const values = readJson(usagePath)
        return Array.isArray(values) ? values.slice(-60) : []
      },
      save: (calls) => writeAtomic(usagePath, calls.slice(-60)),
    },
  })
  const providerResumes = new Map()
  const states = new Set(['IDLE', 'THINKING', 'WORKING', 'WAITING', 'SUCCESS', 'ERROR', 'DISCONNECTED'])
  const observeProvider = (provider, message, snapshot) => {
    if (message.kind === 'state') providerResumes.delete(provider)
    if (message.kind === 'pulse' && states.has(message.resumeState)) {
      providerResumes.set(provider, { snapshot, state: message.resumeState })
    }
    controller.stateChanged()
  }
  let metadataPending
  async function view() {
    // Permission/foreground metadata only. This route cannot capture or infer.
    metadataPending ??= capture.status(store.get()).catch(() => ({ permission: null })).finally(() => { metadataPending = undefined })
    const metadata = await metadataPending
    let compatible = true
    let compatibilityReason = 'ready'
    try { vision.assertReady() } catch (error) { compatible = false; compatibilityReason = safeCode(error) }
    return {
      ...controller.status(), config: store.get(), speechPolicy: 'required',
      permission: metadata.permission,
      compatibility: { ok: compatible, reason: compatibilityReason },
      model: { entry: MODEL, mapped: MAPPED_MODEL, effort: EFFORT, gateway: BASE_URL },
      requiredExclusions: REQUIRED_EXCLUSIONS.map((s) => s.toLowerCase()),
    }
  }
  const safe = (fn) => async (body) => {
    try { return await fn(body) } catch (error) {
      // The daemon logs 500 exceptions, so never pass SDK/process/raw errors to it.
      throw error instanceof CompanionError ? error : new CompanionError('internal')
    }
  }
  const consent = (body) => { if (body?.confirm !== true) throw new CompanionError('invalid_config', 400) }
  return {
    controller, providerResumes, observeProvider,
    routes: {
      'GET /companion/status': safe(view),
      'POST /companion/start': safe(async (body) => { consent(body); await controller.start(); return view() }),
      'POST /companion/stop': safe(async () => { controller.stop(); return view() }),
      'POST /companion/config': safe(async (body) => { controller.configure(body?.patch); return view() }),
      'POST /companion/permission': safe(async (body) => { consent(body); await capture.authorize(store.get()); return view() }),
      'POST /companion/preview': safe(() => controller.preview()),
    },
  }
}
