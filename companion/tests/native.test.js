import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { REQUIRED_EXCLUSIONS } from '../src/companion-config.js'

test('actual Swift exclusion function protects all required sensitive app bundles', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-native-policy-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  // Compile only the pure exclusion prefix, not the capture/application entrypoint.
  const source = readFileSync(new URL('../native/main.swift', import.meta.url), 'utf8').split('struct Target {')[0]
  const examples = ['com.apple.Passwords', 'com.apple.keychainaccess', 'com.1password.1password', 'com.agilebits.onepassword7', 'com.bitwarden.desktop', 'org.keepassxc.KeePassXC', 'com.apple.systempreferences', 'local.dafeiyu.screen-awareness']
  for (const rule of REQUIRED_EXCLUSIONS) examples.push(rule.endsWith('.*') ? `${rule.slice(0, -1)}test-app` : rule)
  const checks = examples.map((id) => `precondition(excluded(${JSON.stringify(id)}), "sensitive app exclusion")`).join('\n')
  writeFileSync(join(directory, 'main.swift'), `${source}\n${checks}\nprecondition(!excluded("com.example.normal-editor"))\nprint("Native exclusion checks passed")\n`)
  execFileSync('/usr/bin/xcrun', ['swiftc', '-swift-version', '5', join(directory, 'main.swift'), '-framework', 'AppKit', '-framework', 'ApplicationServices', '-framework', 'ScreenCaptureKit', '-o', join(directory, 'policy-tests')], { stdio: 'pipe', timeout: 60000 })
  assert.match(execFileSync(join(directory, 'policy-tests'), [], { encoding: 'utf8' }), /checks passed/u)
})
