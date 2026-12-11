import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync, unlinkSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fail } from './errors.js'

export const REQUIRED_EXCLUSIONS = Object.freeze([
  'com.agilebits.*', 'com.1password.*', 'com.bitwarden.*',
  'com.dashlane.*', 'com.lastpass.*', 'org.keepassxc.*', 'org.keepassx.*',
  'com.apple.keychainaccess', 'com.apple.Passwords',
  'com.apple.systempreferences', 'com.apple.loginwindow', 'com.apple.SecurityAgent',
  'io.github.seawhilt.agent-dafeiyu.helper', 'local.dafeiyu.screen-awareness',
])
export const DEFAULT_CONFIG = Object.freeze({
  intervalSeconds: 120,
  cooldownSeconds: 300,
  hourlyLimit: 12,
  address: '主人',
  persona: '你是大肥鱼，一位温柔、体贴、有分寸的女仆伙伴。结合实际看到的活动，偶尔简短关心、鼓励或提醒休息；自然一点，不要每句都套模板。不确定时保持沉默，不编造用户的操作或感受。',
  excludeApps: REQUIRED_EXCLUSIONS,
})
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v)
const cleanString = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v)
export function validateConfig(value) {
  if (!isObject(value) || Object.keys(value).some((k) => !Object.hasOwn(DEFAULT_CONFIG, k))) fail('invalid_config', 400)
  const c = { ...DEFAULT_CONFIG, ...value }
  for (const [key, low, high] of [['intervalSeconds', 60, 3600], ['cooldownSeconds', 60, 7200], ['hourlyLimit', 1, 60]]) {
    if (!Number.isInteger(c[key]) || c[key] < low || c[key] > high) fail('invalid_config', 400)
  }
  if (!cleanString(c.address, 32) || /[\r\n]/u.test(c.address) || !cleanString(c.persona, 2000)) fail('invalid_config', 400)
  if (!Array.isArray(c.excludeApps) || c.excludeApps.length > 80 || !c.excludeApps.every((id) => typeof id === 'string' && id.length <= 160 && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\.\*)?$/iu.test(id))) fail('invalid_config', 400)
  return { ...c, address: c.address.trim(), persona: c.persona.trim(), excludeApps: [...new Set([...REQUIRED_EXCLUSIONS, ...c.excludeApps].map((s) => s.toLowerCase()))] }
}
export function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}
export function writeAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(temp, path)
    chmodSync(path, 0o600)
  } catch {
    try { unlinkSync(temp) } catch {}
    fail('config_io')
  }
}
export function configStore(path) {
  const raw = readJson(path)
  if (raw === undefined && existsSync(path)) fail('invalid_config')
  let current = validateConfig(raw ?? {})
  if (raw === undefined) writeAtomic(path, current)
  return {
    get: () => structuredClone(current),
    update(patch) {
      if (!isObject(patch)) fail('invalid_config', 400)
      const next = validateConfig({ ...current, ...patch })
      writeAtomic(path, next)
      current = next
      return this.get()
    },
  }
}
