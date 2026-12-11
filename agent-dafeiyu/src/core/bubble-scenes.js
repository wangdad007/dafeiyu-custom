const COMMAND_SCENES = new Set(['testing', 'building', 'checking'])

function wordsOf(name) {
  return String(name || '').replace(/([a-z0-9])([A-Z])/gu, '$1_$2').toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean)
}

export function toolBubbleScene(name) {
  const words = wordsOf(name)
  const joined = words.join('_')
  const last = words.at(-1)
  if (/(?:^|_)tool_search$/u.test(joined)) return undefined
  if (/(?:^|_)web_search$/u.test(joined)) return 'webSearch'
  if (/(?:^|_)(?:web_fetch|fetch|browse|browser)$/u.test(joined)) return 'browsing'
  if (/(?:^|_)(?:read|read_file|read_files|get_file_contents)$/u.test(joined)) return 'reading'
  if (/(?:^|_)(?:grep|glob|search|find|find_files|list_files)$/u.test(joined)) return 'searching'
  if (/(?:^|_)(?:write|edit|multi_edit|notebook_edit|apply_patch|replace|write_file|edit_file)$/u.test(joined)) return 'editing'
  if (/(?:^|_)(?:bash|shell|exec|command|terminal|powershell)$/u.test(joined)) return 'commanding'
  if (['test', 'tests', 'pytest', 'unittest'].includes(last)) return 'testing'
  if (last === 'build') return 'building'
  if (['check', 'lint', 'verify', 'typecheck'].includes(last)) return 'checking'
  if (['agent', 'task', 'delegate', 'spawn_agent'].includes(joined)) return 'agent'
  return undefined
}

// This deliberately accepts only literal argument lists, not shell expansions,
// pipelines, redirections, or scripts. Unknown syntax must stay generic.
function commandLists(command) {
  if (typeof command !== 'string' || command.length > 32768) return undefined
  const lists = []
  let args = []
  let word = ''
  let started = false
  let quote
  let requiresNext = false
  const flush = () => { if (started) args.push(word); word = ''; started = false }
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (quote) {
      if (char === quote) { quote = undefined; continue }
      if (quote === '"' && /[$`\\]/u.test(char)) return undefined
      word += char
      continue
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue }
    if (/[$`\\<>#(){}]/u.test(char)) return undefined
    if (/\s/u.test(char)) { flush(); continue }
    if (char === ';' || char === '&' || char === '|') {
      if (char !== ';' && command[i + 1] !== char) return undefined
      if (char !== ';') i++
      flush()
      if (!args.length) return undefined
      lists.push(args); args = []
      requiresNext = char !== ';'
      continue
    }
    word += char
    started = true
  }
  if (quote) return undefined
  flush()
  if (args.length) lists.push(args)
  else if (requiresNext) return undefined
  return lists
}

function scriptScene(script) {
  if (/^(?:test|tests|coverage)(?::[a-z0-9_-]+)?$/iu.test(script)) return 'testing'
  if (/^build(?::[a-z0-9_-]+)?$/iu.test(script)) return 'building'
  if (/^(?:check|lint|typecheck|type-check|verify)(?::[a-z0-9_-]+)?$/iu.test(script)) return 'checking'
  return undefined
}

function invocationScene(argv) {
  const args = [...argv]
  while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(args[0] || '')) args.shift()
  if (args[0] === 'env') {
    args.shift()
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(args[0] || '')) args.shift()
  }
  const executable = (args.shift() || '').split('/').at(-1)
  if (args.some(arg => ['--help', '-h', '--version', '-V'].includes(arg))) return undefined
  if (['pytest', 'py.test', 'jest', 'mocha', 'ctest'].includes(executable)) return 'testing'
  if (executable === 'vitest') return args[0] === 'bench' ? undefined : 'testing'
  if (/^python(?:\d+(?:\.\d+)*)?$/u.test(executable)) {
    while (['-I', '-B', '-u'].includes(args[0])) args.shift()
    return args[0] === '-m' && ['pytest', 'unittest'].includes(args[1]) ? 'testing' : undefined
  }
  if (executable === 'node') {
    for (const arg of args) {
      if (arg === '--test') return 'testing'
      if (!arg.startsWith('-') || ['-e', '--eval', '-p', '--print'].includes(arg)) break
    }
    return undefined
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(executable)) {
    while (args[0]?.startsWith('-')) {
      const option = args.shift()
      if (['--prefix', '--dir', '-C', '--cwd', '--workspace', '-w', '--filter'].includes(option)) args.shift()
      else if (!['--silent', '-s', '--offline'].includes(option)) return undefined
    }
    if (['run', 'run-script'].includes(args[0])) args.shift()
    return scriptScene(args[0] || '')
  }
  if (executable === 'npx') {
    while (['--yes', '-y', '--no-install'].includes(args[0])) args.shift()
    return ['vitest', 'jest', 'mocha', 'pytest'].includes(args[0]) ? 'testing' : args[0] === 'eslint' ? 'checking' : undefined
  }
  if (['cargo', 'go', 'dotnet', 'make'].includes(executable)) return scriptScene(args[0] || '')
  if (['eslint', 'mypy'].includes(executable)) return 'checking'
  if (executable === 'ruff' && args[0] === 'check') return 'checking'
  if (executable === 'tsc' && args.includes('--noEmit')) return 'checking'
  return undefined
}

export function commandBubbleScene(command) {
  // Newlines can separate shell commands; do not interpret them as arguments.
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return undefined
  const lists = commandLists(command)
  if (!lists?.length) return undefined
  const scenes = []
  for (const argv of lists) {
    if (argv[0] === 'cd' && argv.length === 2) continue
    const scene = invocationScene(argv)
    if (!scene) return undefined
    scenes.push(scene)
  }
  return scenes.length && scenes.every(scene => scene === scenes[0]) ? scenes[0] : undefined
}

export function validCommandScene(toolName, scene) {
  return toolBubbleScene(toolName) === 'commanding' && COMMAND_SCENES.has(scene) ? scene : undefined
}
