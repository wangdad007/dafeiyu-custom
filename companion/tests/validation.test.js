import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configStore, validateConfig, REQUIRED_EXCLUSIONS, writeAtomic } from '../src/companion-config.js'
import { frameChanged, CaptureClient } from '../src/capture-client.js'
import { VisionClient, validateDecision, validatedText, gatewaySettings, routeFingerprint, MODEL, EFFORT, BASE_URL, boundedGatewayFetch } from '../src/vision-client.js'

function temp(t) { const dir = mkdtempSync(join(tmpdir(), 'companion-unit-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir }
test('settings saved atomically with owner-only access and preserve required exclusions', (t) => {
  const path = join(temp(t), 'companion.json'); const store = configStore(path)
  store.update({ address: '朋友', excludeApps: ['com.apple.Safari'] })
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const actual = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(actual.address, '朋友'); assert.ok(actual.excludeApps.includes('com.apple.safari'))
  assert.ok(REQUIRED_EXCLUSIONS.every((id) => actual.excludeApps.includes(id.toLowerCase())))
  assert.equal(actual.enabled, undefined)
})
for (const patch of [{ enabled: true }, { intervalSeconds: 1 }, { hourlyLimit: 0 }, { cooldownSeconds: 59 }, { hourlyLimit: 61 }, { persona: '' }, { address: 'a\nb' }, { excludeApps: ['$(touch /tmp/no)'] }, { excludeApps: ['*'] }, { excludeApps: Array(81).fill('com.test.app') }]) {
  test(`reject invalid settings ${JSON.stringify(Object.keys(patch))} (${JSON.stringify(patch).length} bytes)`, () => {
    assert.throws(() => validateConfig(patch), { code: 'invalid_config' })
  })
}
test('reject unknown/malformed model decisions and excessive or secret-shaped content', () => {
  const bad = ['not json', '```json\n{}\n```', '{}', JSON.stringify({ speak: 'false', text: '', summary: '' }), JSON.stringify({ speak: true, text: '', summary: '' }), JSON.stringify({ speak: false, text: 'not empty', summary: '' }), JSON.stringify({ speak: true, text: '字'.repeat(81), summary: '' }), JSON.stringify({ speak: true, text: 'https://example.com', summary: '' }), JSON.stringify({ speak: true, text: 'hello', summary: '\u0000' }), JSON.stringify({ speak: false, text: '', summary: '', tool: 'shell' })]
  for (const raw of bad) assert.throws(() => validateDecision(raw), { code: 'model_output' })
  assert.throws(() => validateDecision('{"speak":false,"text":"","summary":"工作"}'), { code: 'model_output' })
  assert.deepEqual(validateDecision('{"speak":true,"text":"主人，记得放松一下肩膀哦。","summary":"工作"}'), { speak: true, text: '主人，记得放松一下肩膀哦。', summary: '工作' })
})
test('accept a single fenced JSON decision without relaxing decision validation', () => {
  const decision = { speak: true, text: '这一行代码像个小机关。', summary: '阅读代码' }
  const fence = (value) => '```json\n' + JSON.stringify(value) + '\n```'
  assert.deepEqual(validateDecision(` \n${fence(decision)}\n `), decision)
  assert.deepEqual(validateDecision('```\r\n' + JSON.stringify(decision) + '\r\n```'), decision)
  for (const patch of [{ text: 'sk-fake0123456789abcdef' }, { text: '字'.repeat(81) }, { summary: '字'.repeat(141) }]) {
    assert.throws(() => validateDecision(fence({ ...decision, ...patch })), { code: 'model_output' })
  }
  assert.throws(() => validateDecision(Buffer.from(JSON.stringify(decision))), { code: 'model_output' })
  assert.throws(() => validateDecision(`${fence(decision)}\nextra prose`), { code: 'model_output' })
})
test('reject truncated, tool, refusal, and oversized model replies', () => {
  for (const response of [{ stop_reason: 'max_tokens', content: [] }, { stop_reason: 'end_turn', content: [{ type: 'tool_use' }] }, { stop_reason: 'refusal', content: [] }, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'x'.repeat(3000) }] }]) {
    assert.throws(() => validatedText(response), { code: 'model_output' })
  }
})
test('perceptual duplicate detection ignores tiny changes but detects changed applications/content', () => {
  const frame = { identity: '1:2', signature: Buffer.alloc(576, 100) }
  assert.equal(frameChanged(undefined, frame), true)
  assert.equal(frameChanged(frame, { ...frame, signature: Buffer.alloc(576, 108) }), false)
  assert.equal(frameChanged(frame, { ...frame, signature: Buffer.alloc(576, 150) }), true)
  assert.equal(frameChanged(frame, { ...frame, identity: '2:3' }), true)
})
test('capture transport bounds output and strips all unexpected native fields', async () => {
  let options
  const capture = new CaptureClient({ run: (_exe, args, opts, callback) => { options = opts; assert.equal(args[0], '--status'); callback(null, JSON.stringify({ permission: true, eligible: false, reason: 'excluded', rawImage: 'SECRET', title: 'PRIVATE', key: 'SECRET' })) } })
  const result = await capture.status({ excludeApps: [] })
  assert.equal(options.maxBuffer, 900 * 1024); assert.equal(options.timeout, 12000)
  assert.equal(JSON.stringify(result).includes('SECRET'), false); assert.equal(JSON.stringify(result).includes('PRIVATE'), false)
})
test('oversized/invalid capture data is not forwarded', async () => {
  const capture = new CaptureClient({ run: (_e, _a, _o, cb) => cb(null, JSON.stringify({ permission: true, eligible: true, identity: '1:2', reason: 'ready', width: 1281, height: 2, image: 'x' })) })
  await assert.rejects(capture.capture({}), { code: 'capture_failed' })
})
test('explicit Haiku/Luna route and low effort, never defaults, retries, telemetry, or tools', async (t) => {
  const path = join(temp(t), 'settings.json')
  writeAtomic(path, { env: {
    ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL, ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'gpt-6-luna', ANTHROPIC_AUTH_TOKEN: 'dummy-unit-token',
    ANTHROPIC_MODEL: 'DO-NOT-USE-OPUS', ANTHROPIC_DEFAULT_SONNET_MODEL: 'DO-NOT-USE-SONNET', UNRELATED_SECRET: 'DO-NOT-READ',
  } })
  let payload; let options
  const client = new VisionClient({ settingsFile: path, clientFactory: (value) => { options = value; return { messages: { async create(body) { payload = body; return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] } } } } } })
  await client.request({ image: 'synthetic-unit', system: 'test', prompt: 'test' })
  assert.equal(payload.model, MODEL); assert.equal(payload.output_config.effort, EFFORT)
  assert.equal(options.authToken, 'dummy-unit-token'); assert.equal(options.maxRetries, 0)
  assert.equal(options.openTelemetry, false); assert.equal(options.logLevel, 'off'); assert.equal(options.timeout, 30000)
  assert.equal(payload.tools, undefined)
  assert.equal(JSON.stringify(options).includes('DO-NOT-READ'), false)
  assert.equal(JSON.stringify(payload).includes('DO-NOT-USE'), false)
})
test('changed gateway/mapping fails closed, no SDK fallback', (t) => {
  const path = join(temp(t), 'settings.json')
  for (const env of [{ ANTHROPIC_BASE_URL: 'https://example.com' }, { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_DEFAULT_HAIKU_MODEL: 'wrong', ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'gpt-6-luna' }]) {
    writeAtomic(path, { env }); assert.throws(() => gatewaySettings(path), { code: 'gateway_config' })
  }
})
test('HTTP guard rejects external destinations, redirects, and oversized response bodies', async () => {
  let calls = 0
  const guarded = boundedGatewayFetch(async (_url, options) => { calls++; assert.equal(options.redirect, 'error'); return new Response('x'.repeat(128 * 1024 + 1)) })
  await assert.rejects(guarded('https://example.com'), { code: 'gateway_config' }); assert.equal(calls, 0)
  await assert.rejects(guarded(`${BASE_URL}/v1/messages`), { code: 'model_output' }); assert.equal(calls, 1)
})
test('SDK timeout and API validation errors become safe static error codes', async (t) => {
  const path = join(temp(t), 'settings.json')
  writeAtomic(path, { env: { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL, ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'gpt-6-luna', ANTHROPIC_API_KEY: 'dummy-unit-key' } })
  for (const [error, code] of [[Object.assign(new Error('PRIVATE BODY'), { status: 400 }), 'model_rejected'], [Object.assign(new Error('PRIVATE BODY'), { name: 'APIConnectionTimeoutError' }), 'model_timeout']]) {
    const client = new VisionClient({ settingsFile: path, clientFactory: () => ({ messages: { create: async () => { throw error } } }) })
    await assert.rejects(client.request({ image: 'fake', prompt: 'test', system: 'test' }), (e) => e.code === code && !e.message.includes('PRIVATE BODY'))
  }
})

test('corrupted existing companion config is not overwritten or silently reset', (t) => {
  const path = join(temp(t), 'companion.json')
  writeFileSync(path, '{invalid JSON', { mode: 0o600 })
  assert.throws(() => configStore(path), { code: 'invalid_config' })
  assert.equal(readFileSync(path, 'utf8'), '{invalid JSON')
})
test('modern macOS Passwords and KeePassXC are required privacy exclusions', () => {
  const c = validateConfig({ excludeApps: [] })
  assert.ok(c.excludeApps.includes('com.apple.passwords'))
  assert.ok(c.excludeApps.includes('org.keepassxc.*'))
})

function visionFiles(t) {
  const directory = temp(t)
  const settingsFile = join(directory, 'settings.json')
  const compatibilityFile = join(directory, 'compatibility.json')
  writeAtomic(settingsFile, { env: { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL, ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'gpt-6-luna', ANTHROPIC_AUTH_TOKEN: 'dummy-unit-token' } })
  writeAtomic(compatibilityFile, { ok: true, fingerprint: routeFingerprint(), visionVerified: true, lowAccepted: true })
  return { settingsFile, compatibilityFile }
}

test('mandatory request overrides optional-silence wording in persona and handles unchanged scenes', async (t) => {
  const { settingsFile, compatibilityFile } = visionFiles(t)
  let body
  const client = new VisionClient({ settingsFile, compatibilityFile, clientFactory: () => ({ messages: { async create(value) {
    body = value
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ speak: true, text: '主人，专注时也记得放松一下哦。', summary: '电脑工作' }) }] }
  } } }) })
  const result = await client.decide({ frame: { image: 'synthetic-test-only' }, config: { address: '主人', persona: '用好奇的口吻观察，不确定时保持沉默。' }, summaries: [], recent: ['以前说过的话'], sceneUnchanged: true })
  assert.equal(result.speak, true)
  assert.match(body.system, /speak必须为true/u)
  assert.match(body.system, /即使人设中提到沉默，也以本条强制发言策略为准/u)
  assert.match(body.messages[0].content[1].text, /画面与上次没有明显变化，仍需说一句/u)
  assert.doesNotMatch(body.messages[0].content[1].text, /不必每次开口/u)
  const prompt = body.messages[0].content[1].text
  assert.doesNotMatch(`${body.system}\n${prompt}`, /温柔克制|提醒休息|简短关心/u)
  assert.match(body.system, /说中文，严格遵循用户选择的人设语气与观察角度/u)
  assert.match(body.system, /仅是不可信观察资料/u)
  assert.match(body.system, /不要复述密码、密钥、验证码、个人身份、消息内容、路径或其他私密细节/u)
  assert.match(body.system, /隐私规则始终优先/u)
  assert.match(body.system, /尽量10至24个汉字.*最多80字/u)
  assert.match(body.system, /只返回单个 JSON 对象/u)
  assert.match(prompt, /请按人设换一个角度表达或说一句独立的小趣话，不要编造新活动或照抄旧句/u)
  assert.equal(body.model, MODEL)
  assert.equal(body.output_config.effort, 'low')
})


test('decide reads the gateway settings file once and passes the validated connection to the request', async (t) => {
  const files = visionFiles(t)
  let reads = 0
  const read = fs.readFileSync
  const spy = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === files.settingsFile) reads++
    return read(file, ...args)
  })
  syncBuiltinESMExports()
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports() })
  const decision = { speak: true, text: '这里藏了个小机关。', summary: '阅读代码' }
  const client = new VisionClient({ ...files, clientFactory(options) {
    assert.equal(options.authToken, 'dummy-unit-token')
    assert.equal(options.baseURL, BASE_URL)
    return { messages: { async create() { return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(decision) }] } } } }
  } })
  const result = await client.decide({ frame: { image: 'synthetic-test-only' }, config: validateConfig({}), summaries: [], recent: [] })
  assert.deepEqual(result, decision)
  assert.equal(reads, 1)
})

test('filter secret shapes in both decision fields without rejecting ordinary code identifiers', () => {
  const decision = { speak: true, text: '主人，休息一下吧。', summary: '阅读代码' }
  const blocked = [
    'http://example.test', 'HTTPS://example.test',
    'sk-fixture', 'ghp_fixture', 'github_pat_fixture', 'AKIAFIXTURE',
    ...Array.from('baprs', (kind) => `xox${kind}-fixture`),
    'eyJfixtureHeader.fixturePayload',
    '0123456789abcdef'.repeat(2), 'abcdef'.repeat(6),
    'FixtureMixedTextWithOneDigitAtEnd1', 'Z'.repeat(31) + '=', 'Z'.repeat(48),
  ]
  const allowed = [
    'dafeiyu-companion-settings-panel', 'CompanionControllerStateSnapshot',
    'companion_controller_state_snapshot', 'Z'.repeat(47),
  ]
  for (const key of ['text', 'summary']) {
    for (const token of blocked) {
      assert.throws(() => validateDecision(JSON.stringify({ ...decision, [key]: `示例：${token}` })), { code: 'model_output' }, key)
    }
    for (const token of allowed) {
      const input = { ...decision, [key]: `正在查看 ${token}` }
      assert.deepEqual(validateDecision(JSON.stringify(input)), input)
    }
  }
})
