import test from 'node:test'
import assert from 'node:assert/strict'
import { toolBubbleScene, commandBubbleScene, validCommandScene } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/core/bubble-scenes.js'
import { slimClaudeHookPayload, translateClaudeHook } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/providers/claude/adapter.js'
import { CompanionReducer } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/core/companion-reducer.js'
import { BUBBLE_GROUPS, bubbleGroupOf, applyBubbleText, sanitizeBubbleText, bubbleTextView } from '/Users/hacker/.local/lib/node_modules/agent-dafeiyu/src/core/bubble-text.js'
import { readFileSync } from 'node:fs'

const custom = Object.fromEntries(Object.keys(BUBBLE_GROUPS).map(key => [key, [`${key}: {tool} / {task}`]]))
const state = (value, rest = {}) => ({ kind: 'state', state: value, message: 'original', ...rest })

for (const [name, scene] of Object.entries({ Read: 'reading', Grep: 'searching', Glob: 'searching', WebSearch: 'webSearch', WebFetch: 'browsing', Write: 'editing', Edit: 'editing', NotebookEdit: 'editing', Bash: 'commanding', Agent: 'agent', Task: 'agent', mcp__github__get_file_contents: 'reading', mcp__test_server__read_file: 'reading' })) {
  test(`tool ${name} -> ${scene}`, () => assert.equal(toolBubbleScene(name), scene))
}
for (const name of ['ToolSearch', 'TaskCreate', 'TaskList', 'mcp__peekaboo__click', 'latest', 'code_review']) {
  test(`unknown tool does not invent an activity: ${name}`, () => assert.equal(toolBubbleScene(name), undefined))
}
for (const command of ['npm test', 'npm run test:unit', 'npm --prefix /example/project test', 'npm --prefix "/path with spaces" run test', 'pnpm test', 'bun test', 'yarn run test', 'pytest -q', 'python3 -I -m unittest discover', 'python -m pytest', 'node --test test/a.test.mjs', 'npx --yes vitest run', 'cargo test', 'go test ./...', 'cd /example && npm test', 'env FOO=bar pytest', 'FOO=bar pytest', 'pytest && npm test']) {
  test(`literal test command classified: ${command}`, () => assert.equal(commandBubbleScene(command), 'testing'))
}
for (const command of ['npm run build', 'pnpm run build:prod', 'cargo build']) {
  test(`build command classified: ${command}`, () => assert.equal(commandBubbleScene(command), 'building'))
}
for (const command of ['npm run lint', 'npm run typecheck', 'npm run check', 'ruff check src', 'tsc --noEmit', 'eslint src']) {
  test(`check command classified: ${command}`, () => assert.equal(commandBubbleScene(command), 'checking'))
}
for (const command of ['echo "npm test"', 'printf pytest', 'cat test.py', 'python -c "import pytest"', 'node script.mjs --test', 'node -e "console.log(1)" --test', 'pytest --version', 'npm test --help', 'ruff format src', 'tsc src.ts', 'npm run latest', 'echo test && npm test', 'npm test && npm run build', 'npm test | tee output', 'npm test >out', 'sh -c "npm test"', 'npm test\necho done', '$(echo pytest)', 'cd /project', 'pytest &', 'pytest &&', 'pytest ||', 'pytest; echo nope']) {
  test(`ambiguous/non-test command stays generic: ${JSON.stringify(command)}`, () => assert.equal(commandBubbleScene(command), undefined))
}

test('only shell tools can receive a classified command scene', () => {
  assert.equal(validCommandScene('Bash', 'testing'), 'testing')
  assert.equal(validCommandScene('Read', 'testing'), undefined)
  assert.equal(validCommandScene('Bash', 'image'), undefined)
})

test('hook computes a bounded category without forwarding code, file names, or command text', () => {
  const slim = slimClaudeHookPayload({ hook_event_name: 'PreToolUse', session_id: 'test', tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'npm --prefix /secret/project test', secret: 'never-forward' }, prompt: 'private prompt' })
  assert.equal(slim.bubble_scene, 'testing')
  assert.equal(slim.tool_input, undefined)
  assert.doesNotMatch(JSON.stringify(slim), /secret|npm|private/)
  assert.equal(slimClaudeHookPayload({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo "npm test"' }, bubble_scene: 'testing' }).bubble_scene, undefined)
})

for (const [value, extra, group] of [
  ['THINKING', { phase: 'turn-start' }, 'preparing'],
  ['THINKING', { phase: 'thinking' }, 'thinking'],
  ['THINKING', { phase: 'tool-result' }, 'results'],
  ['WORKING', { toolName: 'read' }, 'reading'],
  ['WORKING', { toolName: 'grep' }, 'searching'],
  ['WORKING', { toolName: 'web_search' }, 'webSearch'],
  ['WORKING', { toolName: 'web_fetch' }, 'browsing'],
  ['WORKING', { toolName: 'edit' }, 'editing'],
  ['WORKING', { toolName: 'bash' }, 'commanding'],
  ['WORKING', { toolName: 'bash', bubbleScene: 'testing' }, 'testing'],
  ['WORKING', { toolName: 'bash', bubbleScene: 'building' }, 'building'],
  ['WORKING', { toolName: 'bash', bubbleScene: 'checking' }, 'checking'],
  ['WORKING', { toolName: 'agent' }, 'agent'],
  ['WORKING', { toolName: 'unrecognized' }, 'working'],
  ['WAITING', { phase: 'user-question' }, 'question'],
  ['WAITING', { phase: 'approval' }, 'approval'],
  ['WAITING', { phase: 'turn-end' }, 'waiting'],
  ['ERROR', {}, 'error'],
  ['IDLE', { stage: '已停止' }, 'stopped'],
  ['IDLE', {}, 'idle'],
]) {
  test(`state scene routing: ${group}`, () => {
    const message = state(value, extra)
    assert.equal(bubbleGroupOf(message), group)
    assert.ok(applyBubbleText(message, custom).message.startsWith(group + ':'))
  })
}

test('legacy six-class config still supplies fallback; missing custom preserves original', () => {
  assert.equal(applyBubbleText(state('WORKING', { toolName: 'read' }), { working: ['legacy'] }).message, 'legacy')
  assert.equal(applyBubbleText(state('WORKING', { toolName: 'read' }), {}).message, 'original')
  assert.equal(applyBubbleText(state('WAITING', { phase: 'approval' }), { waiting: ['legacy wait'] }).message, 'legacy wait')
})

test('API error diagnosis is never hidden by generic character lines', () => {
  for (const errorType of ['rate_limit', 'overloaded', 'authentication_failed', 'billing_error', 'model_not_found', 'max_output_tokens']) {
    assert.equal(applyBubbleText(state('ERROR', { errorType, message: 'precise diagnosis' }), custom).message, 'precise diagnosis')
  }
  assert.equal(applyBubbleText(state('ERROR', { reasonKind: 'max-tokens' }), custom).message, 'original')
})

test('settings sanitizer exposes and retains all 23 categories', () => {
  assert.equal(Object.keys(BUBBLE_GROUPS).length, 23)
  assert.deepEqual(sanitizeBubbleText(custom), custom)
  assert.equal(bubbleTextView(custom).length, 23)
  assert.equal(sanitizeBubbleText({ reading: ['a'.repeat(100), '', 1] }).reading[0].length, 60)
  assert.doesNotThrow(() => applyBubbleText(state('WORKING', { toolName: 'read', timestamp: Infinity }), custom))
})

function pipeline() {
  const reducer = new CompanionReducer({ hostLabel: 'Claude' })
  let seq = 0
  return payload => {
    const slim = slimClaudeHookPayload({ session_id: 'synthetic-test', ...payload })
    return translateClaudeHook(slim, ++seq).flatMap(item => item.type === 'dispose' ? reducer.disposeSession(item.session) : reducer.handle(item.session, item.event)).map(message => applyBubbleText(message, custom))
  }
}

test('full hook -> reducer -> bubble pipeline: start, read, results, test, error, stop, dispose', () => {
  const send = pipeline()
  assert.ok(send({ hook_event_name: 'UserPromptSubmit' }).some(m => m.message?.startsWith('preparing:')))
  assert.ok(send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r' }).some(m => m.message?.startsWith('reading:')))
  assert.ok(send({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'r' }).some(m => m.message?.startsWith('results:')))
  const testing = send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b', tool_input: { command: 'npm test' } })
  assert.ok(testing.some(m => m.message?.startsWith('testing:') && m.activity === 'testing'))
  const failed = send({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'b' })
  assert.ok(failed.some(m => m.kind === 'pulse' && m.message?.startsWith('toolError:') && m.resumeMessage?.startsWith('results:')))
  assert.ok(send({ hook_event_name: 'Stop' }).some(m => m.kind === 'pulse' && m.message?.startsWith('done:') && m.resumeMessage?.startsWith('idle:')))
  send({ hook_event_name: 'SessionEnd' })
})

test('concurrent tools retain their own scene when another tool finishes', () => {
  const send = pipeline()
  send({ hook_event_name: 'UserPromptSubmit' })
  send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'pytest' } })
  send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r' })
  assert.ok(send({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'r' }).some(m => m.state === 'WORKING' && m.message?.startsWith('testing:')))
  assert.ok(send({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't' }).some(m => m.message?.startsWith('results:')))
})

test('question and approval events remain distinct in the actual reducer', () => {
  const send = pipeline()
  send({ hook_event_name: 'UserPromptSubmit' })
  assert.ok(send({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'q' }).some(m => m.message?.startsWith('question:')))
  send({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'q' })
  assert.ok(send({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' }).some(m => m.message?.startsWith('approval:')))
})

test('specific API error survives full pipeline', () => {
  const send = pipeline()
  send({ hook_event_name: 'UserPromptSubmit' })
  const output = send({ hook_event_name: 'StopFailure', error: 'authentication_failed' })
  assert.ok(output.some(m => m.state === 'ERROR' && /凭证|登录/.test(m.message)))
  assert.ok(!output.some(m => m.message?.startsWith('error:')))
})

test('multiple session task lists use the same scene routing as the main bubble', () => {
  const reducer = new CompanionReducer({ hostLabel: 'Claude' })
  let seq = 0
  const send = (sessionId, type, data = {}) => reducer.handle({ header: { id: sessionId } }, { type, seq: ++seq, data }).map(message => applyBubbleText(message, custom))
  send('one', 'turn/start')
  send('one', 'tool/call', { name: 'read', callId: 'r' })
  send('two', 'turn/start')
  const messages = send('two', 'approval/asked', { id: 'p', toolName: 'bash' })
  const tasks = messages.find(message => message.kind === 'tasks').tasks
  assert.ok(tasks.find(task => task.sessionId === 'one').message.startsWith('reading:'))
  assert.ok(tasks.find(task => task.sessionId === 'two').message.startsWith('approval:'))
})

test('multi-session scene changes are not suppressed when tool and activity are unchanged', () => {
  const reducer = new CompanionReducer({ hostLabel: 'Claude' })
  let seq = 0
  const send = (id, type, data = {}) => reducer.handle({ header: { id } }, { type, seq: ++seq, data }).map(message => applyBubbleText(message, custom))
  send('one', 'turn/start')
  send('one', 'tool/call', { name: 'bash', callId: 'b', bubbleScene: 'building' })
  send('two', 'turn/start')
  const output = send('one', 'tool/call', { name: 'bash', callId: 'c', bubbleScene: 'checking' })
  assert.ok(output.find(message => message.kind === 'tasks')?.tasks.find(task => task.sessionId === 'one').message.startsWith('checking:'))
})

if (process.env.SCENE_PACK) {
  test('installed phrase pack fits schema with no unresolved placeholders', () => {
    const pack = JSON.parse(readFileSync(process.env.SCENE_PACK, 'utf8'))
    assert.deepEqual(sanitizeBubbleText(pack), pack)
    assert.equal(Object.keys(pack).length, 23)
    for (const [key, lines] of Object.entries(pack)) {
      assert.ok(lines.length >= 3 && lines.length <= 50, key)
      for (const line of lines) assert.doesNotMatch(line.replaceAll('{task}', '').replaceAll('{tool}', ''), /[{}]/)
    }
  })
}
