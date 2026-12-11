import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CompanionError, REASONS } from './errors.js'

export const CAPTURE_BINARY = join(homedir(), 'Applications/Dafeiyu Screen Awareness.app/Contents/MacOS/screen-awareness')
const MAX_JPEG = 500 * 1024
const SAFE_REASON = (v) => Object.hasOwn(REASONS, v) ? v : 'capture_failed'
export class CaptureClient {
  constructor({ executable = CAPTURE_BINARY, run = execFile } = {}) {
    this.executable = executable
    this.run = run
  }
  async command(mode, config = {}, signal, extra = []) {
    const args = [`--${mode}`, '--exclude', JSON.stringify(config.excludeApps ?? []), ...extra]
    return new Promise((resolve, reject) => {
      // execFile's stderr and exception objects can contain captured bytes: never log them.
      this.run(this.executable, args, {
        encoding: 'utf8', timeout: 12000, maxBuffer: 900 * 1024, signal,
        env: { PATH: '/usr/bin:/bin', HOME: homedir(), TMPDIR: process.env.TMPDIR ?? '/tmp' },
      }, (error, stdout) => {
        if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
        if (error) { reject(new CompanionError(error.code === 'ENOENT' ? 'helper_unavailable' : 'capture_failed')); return }
        try {
          const value = JSON.parse(stdout)
          if (!value || typeof value !== 'object' || typeof value.permission !== 'boolean' || typeof value.eligible !== 'boolean') throw new Error()
          const safe = {
            permission: value.permission, eligible: value.eligible,
            reason: SAFE_REASON(value.reason),
            identity: typeof value.identity === 'string' && /^\d+:\d+$/u.test(value.identity) ? value.identity : null,
          }
          if (mode === 'capture' && safe.eligible) {
            if (!safe.identity || !Number.isInteger(value.width) || value.width < 1 || value.width > 1280 || !Number.isInteger(value.height) || value.height < 1 || value.height > 1280 || typeof value.image !== 'string' || value.image.length > Math.ceil(MAX_JPEG * 4 / 3) + 4 || !/^[a-zA-Z0-9+/]+={0,2}$/u.test(value.image)) throw new Error()
            const bytes = Buffer.from(value.image, 'base64')
            if (bytes.length < 20 || bytes.length > MAX_JPEG || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new Error()
            const signature = Buffer.from(value.signature ?? '', 'base64')
            if (signature.length !== 576) throw new Error()
            Object.assign(safe, { image: value.image, signature, width: value.width, height: value.height })
          }
          resolve(safe)
        } catch { reject(new CompanionError('capture_failed')) }
      })
    })
  }
  status(config, signal) { return this.command('status', config, signal) }
  authorize(config) { return this.command('authorize', config) }
  capture(config, signal) { return this.command('capture', config, signal) }
}
export function frameChanged(previous, frame) {
  if (!previous || previous.identity !== frame.identity) return true
  if (!Buffer.isBuffer(frame.signature) || frame.signature.length !== 576) return false
  let changed = 0
  for (let i = 0; i < 576; i += 3) {
    if (Math.max(...[0, 1, 2].map((j) => Math.abs(previous.signature[i + j] - frame.signature[i + j]))) > 18) changed++
  }
  return changed / 192 >= 0.06
}
