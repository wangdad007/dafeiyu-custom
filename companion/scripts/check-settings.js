import { chromium } from '@playwright/test'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { daemonFixture } from '../tests/daemon-fixture.js'
import { createMessage } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/core/protocol.js'
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const folder = join(root, '.impeccable/review')
mkdirSync(folder, { recursive: true, mode: 0o700 })
const runtime = JSON.parse(readFileSync('/Users/hacker/.dafeiyu/daemon.json', 'utf8'))
const origin = `http://127.0.0.1:${runtime.port}`
async function realStatus() {
  const response = await fetch(`${origin}/companion/status`, { headers: { 'x-dafeiyu-token': runtime.token } })
  assert.equal(response.status, 200)
  return response.json()
}
const before = await realStatus()
assert.equal(before.running, false)
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  args: ['--disable-background-networking', '--disable-component-update', '--no-first-run'],
})
const report = { viewports: [], mockControls: {}, productionObservation: null }
async function isolatedContext(url, options) {
  const context = await browser.newContext(options)
  await context.route('**/*', (route) => {
    const target = route.request().url()
    if (target === `${url}/favicon.ico`) return route.fulfill({ status: 204, body: '' })
    return target.startsWith(`${url}/`) ? route.continue() : route.abort()
  })
  return context
}
try {
  for (const [name, width, height, colorScheme] of [['desktop', 1280, 1000, 'light'], ['mobile', 390, 844, 'dark']]) {
    const context = await isolatedContext(origin, { viewport: { width, height }, colorScheme })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(`${origin}/settings?section=companion#${runtime.token}`)
    await page.waitForFunction(() => document.getElementById('companion-state').textContent === '观察已停止')
    assert.match(await page.locator('#companion-model').textContent(), /gpt-6-luna.*low/u)
    assert.equal(await page.locator('#companion-stop').isVisible(), false)
    await page.locator('#companion-address').fill('未保存的测试草稿')
    await page.evaluate(() => refresh())
    assert.equal(await page.locator('#companion-address').inputValue(), '未保存的测试草稿')
    assert.equal(await page.locator('#companion-start').isDisabled(), true)
    // The app intentionally drops its auth fragment from history. Reopening
    // from a fresh document (as the pet settings command does) restores it.
    await page.goto('about:blank')
    await page.goto(`${origin}/settings?section=companion#${runtime.token}`)
    await page.waitForFunction(() => document.getElementById('companion-address').value.length > 0)
    await page.keyboard.press('Tab')
    await page.locator('#companion-start').focus()
    const measurements = await page.evaluate(() => {
      const rgb = (color) => {
        const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1
        const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 1, 1)
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
      }
      const luminance = (color) => rgb(color).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((x, y) => y - x); return Math.round((x + 0.05) / (y + 0.05) * 100) / 100 }
      const body = getComputedStyle(document.body)
      const hint = getComputedStyle(document.querySelector('#panel-companion .companion-status .hint'))
      const card = getComputedStyle(document.querySelector('#panel-companion .companion-status'))
      const start = getComputedStyle(document.getElementById('companion-start'))
      return {
        viewport: innerWidth, pageWidth: document.documentElement.scrollWidth,
        panelWidth: document.getElementById('panel-companion').getBoundingClientRect().width,
        keyboardFocusOutline: start.outlineStyle, keyboardFocusWidth: start.outlineWidth,
        contrast: { body: contrast(body.color, body.backgroundColor), secondary: contrast(hint.color, card.backgroundColor), primary: contrast(start.color, start.backgroundColor) },
        status: document.getElementById('companion-state').textContent,
      }
    })
    assert.equal(measurements.keyboardFocusOutline, 'solid')
    assert.equal(measurements.keyboardFocusWidth, '2px')
    for (const ratio of Object.values(measurements.contrast)) assert.ok(ratio >= 4.5, `Text contrast below 4.5:1: ${ratio}`)
    await page.locator('#companion-start').evaluate((node) => node.blur())
    assert.ok(measurements.pageWidth <= width, `Horizontal overflow at ${width}px`)
    if (!process.argv.includes('--no-screenshots')) await page.screenshot({ path: join(folder, `${name}.png`), fullPage: true })
    assert.deepEqual(errors, [])
    report.viewports.push({ name, ...measurements, consoleErrors: errors.length, draftPreservedAcrossPolling: true })
    await context.close()
  }
  // All activation/control interactions below use a separate real daemon with
  // fake capture/model adapters. They cannot touch the actual desktop or API.
  const fixture = await daemonFixture()
  try {
    fixture.daemon.hub.setAvailable(['claude', 'codex'])
    for (const id of ['claude', 'codex']) await fixture.request(`/providers/${id}/messages`, { messages: [createMessage('state', { state: 'IDLE' })] })
    const context = await isolatedContext(fixture.url, { viewport: { width: 1000, height: 900 } })
    const page = await context.newPage()
    await page.goto(`${fixture.url}/settings?section=companion#${fixture.token}`)
    await page.waitForFunction(() => !document.getElementById('companion-start').disabled)
    await page.locator('#companion-preview').click()
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('示例气泡'))
    assert.equal(fixture.extension.trace.captures, 0); assert.equal(fixture.extension.trace.models, 0)
    assert.ok(fixture.messages.some((m) => m.kind === 'say' && m.message.includes('大肥鱼在这里')))
    await page.locator('#companion-address').fill('测试称呼')
    await page.locator('#companion-save').click()
    await page.waitForFunction(() => document.getElementById('companion-dirty').textContent.includes('已保存'))
    assert.equal(fixture.extension.controller.status().running, false)
    await page.locator('#companion-start').click()
    await page.waitForFunction(() => !document.getElementById('companion-stop').hidden)
    fixture.extension.advance(300001)
    await fixture.extension.controller.check()
    assert.equal(fixture.extension.trace.captures, 1); assert.equal(fixture.extension.trace.models, 1)
    await page.locator('#companion-stop').click()
    await page.waitForFunction(() => document.getElementById('companion-state').textContent === '观察已停止')
    assert.equal(fixture.extension.controller.status().running, false)
    await fixture.request('/providers/codex/messages', { messages: [createMessage('state', { state: 'WORKING' })] })
    await page.locator('#companion-preview').click()
    await page.waitForFunction(() => !document.getElementById('companion-error').hidden)
    assert.match(await page.locator('#companion-error').textContent(), /忙碌/u)
    // Verify stale status is explicitly marked unverified, never reassuring.
    await page.route(`${fixture.url}/companion/status`, (route) => route.abort())
    await page.evaluate(() => refreshCompanion())
    await page.waitForFunction(() => document.getElementById('companion-state').textContent.includes('无法确认'))
    assert.equal(await page.locator('#companion-start').isDisabled(), true)
    assert.equal(await page.locator('#companion-stop').isVisible(), true)
    assert.equal(await page.locator('#companion-retry').isVisible(), true)
    await page.unroute(`${fixture.url}/companion/status`)
    await page.locator('#companion-retry').click()
    await page.waitForFunction(() => document.getElementById('companion-state').textContent === '观察已停止')
    await context.close()
    // A newly opened page can fail its very first status read while observation
    // is already active; it must still warn and let Pause reach the daemon.
    await fixture.request('/companion/start', { confirm: true })
    const freshContext = await isolatedContext(fixture.url, { viewport: { width: 1000, height: 900 } })
    const freshPage = await freshContext.newPage()
    await freshPage.route(`${fixture.url}/companion/status`, (route) => route.abort())
    await freshPage.goto(`${fixture.url}/settings?section=companion#${fixture.token}`)
    await freshPage.waitForFunction(() => document.getElementById('companion-state').textContent.includes('无法确认'))
    assert.match(await freshPage.locator('#companion-reason').textContent(), /观察可能仍在进行/u)
    assert.equal(await freshPage.locator('#companion-stop').isVisible(), true)
    assert.equal(await freshPage.locator('#companion-stop').isEnabled(), true)
    await freshPage.locator('#companion-stop').click()
    await freshPage.waitForFunction(() => document.getElementById('companion-state').textContent === '观察已停止')
    assert.equal(fixture.extension.controller.status().running, false)
    await freshContext.close()
    report.mockControls = { previewWithoutCapture: true, savePaused: true, start: true, pause: true, busyError: true, lostStatusExplicit: true, statusRecovery: true, initialFailureCanPause: true }
  } finally { await fixture.close() }
  const after = await realStatus()
  assert.equal(after.running, false)
  assert.deepEqual(after.counters, before.counters)
  assert.equal(after.counters.captures, 0); assert.equal(after.counters.requests, 0)
  report.productionObservation = { running: false, captures: 0, requests: 0 }
  writeFileSync(join(folder, 'browser-check.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  console.log(JSON.stringify(report, null, 2))
} finally { await browser.close() }
