import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startDaemon } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/daemon/daemon.js'
import { daemonPaths } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/daemon/store.js'
import { callDaemon } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/daemon/client.js'

const pack = JSON.parse(readFileSync(new URL('./bubble-text.json', import.meta.url), 'utf8'))

test('real daemon API applies scene copy before delivery to the desktop renderer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fine-scene-api-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paths = daemonPaths(dir)
  const captured = []
  const daemon = await startDaemon({
    paths,
    petsRoot: join(dir, 'pets'),
    sourcePaths: { claude: join(dir, 'claude-settings.json'), codex: join(dir, 'codex-settings.json'), cursor: join(dir, 'cursor-settings.json') },
    createHelper: () => ({ start() {}, send(message) { captured.push(message) }, stop() {} }),
    queryUsage: async () => ({}),
    logger: { info() {}, warn() {}, error() {} },
  })
  t.after(() => daemon.close())
  const response = await callDaemon('/bubble-text', { groups: pack }, { paths })
  assert.equal(response.length, 23)
  assert.deepEqual(Object.fromEntries(response.map(group => [group.key, group.lines])), pack)
  const send = async payload => {
    captured.length = 0
    await callDaemon('/hooks/claude', { session_id: 'daemon-api-test', ...payload }, { paths })
    return [...captured]
  }
  const containsGroup = (messages, key) => messages.some(message => pack[key].some(line => {
    const expected = line.replaceAll('{task}', '当前任务').replaceAll('{tool}', message.toolName ?? '当前工具')
    return message.message === expected
  }))
  assert.ok(containsGroup(await send({ hook_event_name: 'UserPromptSubmit' }), 'preparing'))
  assert.ok(containsGroup(await send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r' }), 'reading'))
  assert.ok(containsGroup(await send({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'r' }), 'results'))
  assert.ok(containsGroup(await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't', bubble_scene: 'testing' }), 'testing'))
  assert.ok(containsGroup(await send({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't' }), 'toolError'))
  assert.ok(containsGroup(await send({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' }), 'approval'))
  assert.ok(containsGroup(await send({ hook_event_name: 'Stop' }), 'done'))
  await send({ hook_event_name: 'SessionEnd' })
  assert.equal((await callDaemon('/bubble-text', undefined, { paths })).length, 23)
})
