import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { writeAtomic } from '../src/companion-config.js'
import { instances } from './fixture-extension.js'
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = '/Users/hacker/.local/lib/node_modules/agent-dafeiyu'
export async function daemonFixture({ missing = false, settings = {}, usageTimings,
  queryUsage = async () => ({ status: 'disabled', session: {}, weekly: {} }),
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'companion-daemon-'))
  const paths = Object.fromEntries([['home', home], ...['config', 'runtime', 'lock', 'log'].map((k) => [k, join(home, `${k}.json`)])])
  writeAtomic(paths.config, { character: 'whale', whisperLevel: 'off', bubbleText: { chatter: ['这一句是原有的自定义文案'] }, ...settings })
  const petsRoot = join(home, 'pets')
  const pet = join(petsRoot, 'fixture')
  mkdirSync(pet, { recursive: true })
  writeAtomic(join(pet, 'pet.json'), { displayName: 'Fixture' })
  writeFileSync(join(pet, 'spritesheet.webp'), 'not rendered by the fake helper')
  let source = readFileSync(join(root, 'build/integration/daemon.js'), 'utf8')
  source = source.replace(/from '(\.\.?\/[^']+)'/gu, (_whole, relative) => `from '${pathToFileURL(resolve(pkg, 'src/daemon', relative)).href}'`)
  source = source.replace(pathToFileURL(join(root, 'src/index.js')).href, new URL(missing ? './missing-extension.js' : './fixture-extension.js', import.meta.url).href)
  const { startDaemon } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`)
  const messages = []
  const warnings = []
  let helperOptions
  const count = instances.length
  const daemon = await startDaemon({
    paths, queryUsage, usageTimings, petsRoot,
    logger: { info() {}, warn: (line) => warnings.push(line), error: () => warnings.push('internal daemon error') },
    sourcePaths: { claude: join(home, 'unused-claude-settings.json'), codex: join(home, 'unused-codex-hooks.json'), cursor: join(home, 'unused-cursor-hooks.json') },
    createHelper: (options) => {
      helperOptions = options
      return { start() {}, send: (message) => messages.push(message), stop() {}, whenExited: () => Promise.resolve() }
    },
  })
  const token = JSON.parse(readFileSync(paths.runtime, 'utf8')).token
  const url = `http://127.0.0.1:${daemon.port}`
  return {
    daemon, home, messages, warnings, token, url,
    extension: instances.length > count ? instances.at(-1) : null,
    helperOptions: () => helperOptions,
    async request(path, body, headers = {}) {
      return fetch(`${url}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dafeiyu-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    },
    async close() { await daemon.close(); rmSync(home, { recursive: true, force: true }) },
  }
}
