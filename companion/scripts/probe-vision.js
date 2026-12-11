import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomInt } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { VisionClient, COMPATIBILITY_FILE, MODEL, MAPPED_MODEL, EFFORT, routeFingerprint } from '../src/vision-client.js'
import { writeAtomic } from '../src/companion-config.js'
import { safeCode, REASONS } from '../src/errors.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const executable = join(root, 'build/Dafeiyu Screen Awareness.app/Contents/MacOS/screen-awareness')
const record = {
  ok: false, fingerprint: routeFingerprint(), visionVerified: false, lowAccepted: false,
  modelEntry: MODEL, configuredMapping: MAPPED_MODEL, effort: EFFORT,
  checkedAt: new Date().toISOString(), reason: 'unverified',
}
try {
  const number = String(randomInt(1000, 10000))
  const { stdout } = await promisify(execFile)(executable, ['--synthetic', '--number', number], { encoding: 'utf8', timeout: 12000, maxBuffer: 900 * 1024 })
  const frame = JSON.parse(stdout)
  if (frame.identity !== '0:0' || !frame.eligible || typeof frame.image !== 'string' || frame.image.length > 700000) throw new Error('synthetic image unavailable')
  const client = new VisionClient()
  const raw = await client.request({
    image: frame.image,
    system: 'This is a vision compatibility test using a generated non-private image. Return only one JSON object, no Markdown or explanation.',
    prompt: 'Read the four-digit number shown in the image, and identify the shape and color of the left object and right object. Return JSON with exactly these keys: number, left_shape, left_color, right_shape, right_color. Use English lowercase color and shape names. The number must be a string.',
    signal: AbortSignal.timeout(35000),
  })
  delete frame.image
  record.lowAccepted = true
  let answer
  try { answer = JSON.parse(raw) } catch {}
  if (answer?.number === number && answer.left_shape === 'square' && answer.left_color === 'red' && answer.right_shape === 'circle' && answer.right_color === 'blue') {
    Object.assign(record, { ok: true, visionVerified: true, reason: 'ready' })
  }
} catch (error) {
  record.reason = safeCode(error)
}
writeAtomic(COMPATIBILITY_FILE, record)
console.log(JSON.stringify(record, null, 2))
if (!record.ok) {
  console.error(REASONS[record.reason] ?? REASONS.unverified)
  process.exitCode = 1
}
