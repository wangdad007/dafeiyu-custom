import { readFileSync, writeFileSync, renameSync, statSync, mkdirSync, existsSync, cpSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { writeAtomic, readJson } from '../src/companion-config.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = join(homedir(), '.local/lib/node_modules/agent-dafeiyu')
const targets = ['daemon.js', 'settings.html', 'settings.js']
const hash = (data) => createHash('sha256').update(data).digest('hex')
const dest = (name) => join(pkg, 'src/daemon', name)
const stage = join(root, 'build/integration')
const baseline = readJson(join(root, 'backups/baseline.json'))
const installedPath = join(root, 'installed-integration.json')
const prior = readJson(installedPath)
const action = process.argv[2]
if (!['--stage', '--install', '--restore'].includes(action)) throw new Error('Use --stage, --install, or --restore')
if (JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version !== '0.3.1') throw new Error('Target version changed; refusing to overwrite it')
function replace(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Expected source anchor is missing or ambiguous')
  return source.replace(before, () => after)
}
const original = Object.fromEntries(targets.map((name) => {
  const text = readFileSync(join(root, 'backups', name), 'utf8')
  if (hash(text) !== baseline?.[dest(name)]) throw new Error('Original backup checksum mismatch')
  return [name, text]
}))
let daemon = original['daemon.js']
daemon = replace(daemon, "import { loadWhisperLines, WhisperScheduler } from '../core/whisper.js'", "import { loadWhisperLines, sayMessage, WhisperScheduler } from '../core/whisper.js'")
daemon = replace(daemon, '  let whisper\n', '  let whisper\n  let companion // Optional, independently installed screen-awareness extension.\n  let petHidden = false\n')
daemon = replace(daemon, '  function onSettingsChange(report) {', `  function onSettingsChange(report) {
      if (typeof report.hidden === 'boolean') {
        petHidden = report.hidden
        companion?.controller.stateChanged()
      }`)
daemon = replace(daemon, '    onInput: (report) => director.input(report),', `    onInput: (report) => {
      companion?.controller.interaction(report)
      director.input(report)
      companion?.controller.stateChanged()
    },`)
daemon = replace(daemon, '  const director = createPetDirector({ manifest: helper.manifest(), send: (message) => helper.send(message) })', `  const director = createPetDirector({
    manifest: helper.manifest(),
    send: (message) => {
      if (message.kind === CompanionMessageKind.DOCK) companion?.controller.stateChanged()
      helper.send(message)
    },
  })`)
daemon = replace(daemon, '    persist({ character: id })', '    companion?.controller.stop()\n    petHidden = false\n    persist({ character: id })')
daemon = replace(daemon, '  const toPet = (message) => {\n    director.observe(message)', '  const toPet = (message) => {\n    companion?.controller.observeMessage(message)\n    director.observe(message)')
daemon = replace(daemon, '    say: toPet,', `    say: (message) => {
      if (!message.urgent && (petHidden || director.docked)) return
      if (companion?.controller.admitPreset(message) !== false) toPet(message)
    },`)
daemon = replace(daemon, "    enabled: () => !closed && hub.state.available.includes('claude'),", "    enabled: () => !closed && settings.claudeUsageEnabled !== false && hub.state.available.includes('claude'),")
daemon = replace(daemon, '    onUsage(usage) {', `    onUsage(usage) {
      // A query that was already running must not restore a disabled footer.
      if (settings.claudeUsageEnabled === false) return`)
daemon = replace(daemon, '    if (patch.whisperLevel) whisper.setLevel(patch.whisperLevel)\n    hub.refreshConfig()', `    if (patch.whisperLevel) whisper.setLevel(patch.whisperLevel)
    if (patch.claudeUsageEnabled === true) usagePoller.start()
    if (patch.claudeUsageEnabled === false) {
      claudeUsage = undefined
      // Update the cached balance even if Claude is not currently displayed.
      hub.receive('claude', createMessage(CompanionMessageKind.BALANCE, { status: 'disabled', balances: [], summary: '' }))
    }
    hub.refreshConfig()`)
daemon = replace(daemon, '    for (const message of messages) hub.receive(sourceId, message)', `    for (const message of messages) {
      hub.receive(sourceId, message)
      companion?.observeProvider(sourceId, message, hub.channels.get(sourceId)?.snapshot.get(CompanionMessageKind.STATE))
    }
    companion?.controller.stateChanged()` )
daemon = replace(daemon, '    for (const message of messages) hub.receive(provider, message)', `    for (const message of messages) {
      hub.receive(provider, message)
      companion?.observeProvider(provider, message, hub.channels.get(provider)?.snapshot.get(CompanionMessageKind.STATE))
    }
    companion?.controller.stateChanged()` )
const entry = pathToFileURL(join(root, 'src/index.js')).href
daemon = replace(daemon, '  const routes = {', `  // Extension failures must never prevent the original desktop pet from starting.
  try {
    const extension = await import(${JSON.stringify(entry)})
    companion = extension.createCompanionExtension({
      home: paths.home,
      say: (text) => toPet(sayMessage(text, { clip: 'say_screen' })),
      gate: () => extension.petGate({ hub, bubbleMode: settings.bubbleMode, closed, providerResumes: companion?.providerResumes, docked: Boolean(director.docked), hidden: petHidden }),
    })
  } catch {
    logger.warn?.('dafeiyu screen companion unavailable; original pet remains active')
  }

  const routes = {`)
daemon = replace(daemon, "    'GET /status': () => status(),", "    'GET /status': () => status(),\n    ...(companion?.routes ?? {}),")
daemon = replace(daemon, '    whisper.stop()\n', '    companion?.controller.stop()\n    whisper.stop()\n')
let html = original['settings.html']
html = replace(html, '</style>', `${readFileSync(join(root, 'ui/companion.css'), 'utf8')}\n</style>`)
html = replace(html, '        <div class="nav-group-label">其他</div>', `        <div class="nav-group-label">其他</div>
        <button type="button" class="nav-item" data-section="companion" aria-controls="panel-companion">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>屏幕陪伴
        </button>`)
html = replace(html, '      <section class="panel" id="panel-about"', `${readFileSync(join(root, 'ui/companion.html'), 'utf8')}\n      <section class="panel" id="panel-about"`)
let script = original['settings.js']
script = replace(script, "const SECTIONS = ['sources', 'character', 'texts', 'display', 'about']", "const SECTIONS = ['sources', 'character', 'texts', 'display', 'companion', 'about']")
script = replace(script, 'async function api(path, body) {', 'async function api(path, body, signal) {')
script = replace(script, "    method: body === undefined ? 'GET' : 'POST',", "    method: body === undefined ? 'GET' : 'POST',\n    signal,")
script = replace(script, 'async function refresh() {\n', 'async function refresh() {\n  if (section === \'companion\' || !companionLoaded) void refreshCompanion()\n')
script = replace(script, '  for (const panel of document.querySelectorAll(\'[data-panel]\')) panel.hidden = panel.dataset.panel !== section\n', `  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== section
  if (token && section === 'companion') void refreshCompanion()
`)
script = replace(script, "      ['气泡与提示', [", `      ['气泡与提示', [
        { key: 'claudeUsageEnabled', label: '自动查询 Claude 订阅额度', hint: '定时调用 claude -p /usage 获取会话和本周额度；使用第三方中转网关时建议关闭。', type: 'switch' },`)
script = replace(script, '  refreshTimer = setInterval(refresh, 5000)', '  refreshTimer = setInterval(() => { if (!document.hidden) void refresh() }, 5000)')
script = replace(script, "if (!token) document.body.classList.add('offline')", `document.addEventListener?.('visibilitychange', () => { if (!document.hidden && token) void refresh() })

if (!token) document.body.classList.add('offline')`)
// Run the initial selection after the companion state and controls are initialized.
script = replace(script, '\nselectSection(section)\n', '\n')
script = replace(script, '// Closing, reloading or freezing the page into the back/forward cache all end', `${readFileSync(join(root, 'ui/companion.js'), 'utf8')}\nselectSection(section)\n\n// Closing, reloading or freezing the page into the back/forward cache all end`)
const patched = { 'daemon.js': daemon, 'settings.html': html, 'settings.js': script }
const nextHashes = Object.fromEntries(targets.map((name) => [name, hash(patched[name])]))
if (action === '--stage') {
  mkdirSync(stage, { recursive: true, mode: 0o700 })
  for (const name of targets) writeFileSync(join(stage, name), patched[name], { mode: 0o600 })
  for (const name of ['daemon.js', 'settings.js']) execFileSync(process.execPath, ['--check', join(stage, name)], { stdio: 'pipe' })
  console.log('Staged three integration files; syntax checks passed.')
  process.exit(0)
}
// Read every destination before replacing anything. A third-party edit, package
// upgrade, or unrecognized previous patch is never overwritten.
const before = Object.fromEntries(targets.map((name) => {
  const bytes = readFileSync(dest(name))
  const checksum = hash(bytes)
  if (![hash(original[name]), nextHashes[name], prior?.hashes?.[name]].includes(checksum)) throw new Error(`Unrecognized changes in ${name}; refusing overwrite`)
  return [name, bytes]
}))
if (action === '--install') {
  for (const name of targets) {
    if (hash(readFileSync(join(stage, name))) !== nextHashes[name]) throw new Error('Staging is stale; run --stage first')
  }
  const source = join(root, 'build/Dafeiyu Screen Awareness.app')
  const application = join(homedir(), 'Applications/Dafeiyu Screen Awareness.app')
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', source], { stdio: 'pipe' })
  if (!existsSync(application)) cpSync(source, application, { recursive: true, force: false, errorOnExist: true })
  else if (hash(readFileSync(join(application, 'Contents/MacOS/screen-awareness'))) !== hash(readFileSync(join(source, 'Contents/MacOS/screen-awareness')))) throw new Error('Existing capture app differs; inspect before replacing')
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', application], { stdio: 'pipe' })
}
const changed = []
try {
  for (const name of targets) {
    const value = action === '--restore' ? original[name] : patched[name]
    if (before[name].equals(Buffer.from(value))) continue
    const temp = `${dest(name)}.companion-${process.pid}.tmp`
    writeFileSync(temp, value, { mode: statSync(dest(name)).mode & 0o777 })
    renameSync(temp, dest(name))
    changed.push(name)
  }
} catch (error) {
  for (const name of changed) writeFileSync(dest(name), before[name])
  throw error
}
if (action === '--install') writeAtomic(installedPath, { version: '0.3.1', hashes: nextHashes, installedAt: new Date().toISOString() })
console.log(action === '--install' ? 'Installed optional companion integration; original renderer untouched.' : 'Restored the three original integration files; renderer and notification apps untouched.')
