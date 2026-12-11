#!/bin/bash
set -euo pipefail
W="$(cd "$(dirname "$0")" && pwd)"
P=/Users/hacker/.local/lib/node_modules/agent-dafeiyu
NODE=/Users/hacker/.local/lib/node-v24.16.0-darwin-arm64/bin/node
"$NODE" --input-type=module - "$W" <<'JS'
import{readFileSync}from'node:fs';import{createHash}from'node:crypto';import assert from'node:assert/strict';
const w=process.argv[2],b=JSON.parse(readFileSync(w+'/baseline.json')),i=JSON.parse(readFileSync(w+'/installed.json'));
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
assert.equal(hash(b.paths.source),i.sourceHash,'source changed since this patch; refusing overwrite');
assert.equal(hash(b.paths.helper),i.binaryHash,'helper changed since this patch; refusing overwrite');
assert.equal(hash(w+'/backup/PetController.swift'),b.hashes.source);
assert.equal(hash(w+'/backup/dafeiyu-helper.app/Contents/MacOS/dafeiyu-helper'),b.hashes.helper);
JS
"$NODE" "$P/bin/dafeiyu.mjs" stop
T="$(mktemp -d "$P/runtime/bin/darwin/bubble-restore.XXXXXX")"
ditto "$W/backup/dafeiyu-helper.app" "$T/restored.app"
codesign --verify --deep --strict "$T/restored.app"
mv "$P/runtime/bin/darwin/dafeiyu-helper.app" "$T/replaced.app"
if ! mv "$T/restored.app" "$P/runtime/bin/darwin/dafeiyu-helper.app"; then
  mv "$T/replaced.app" "$P/runtime/bin/darwin/dafeiyu-helper.app"
  exit 1
fi
cp "$W/backup/PetController.swift" "$P/native/macos/Sources/PetController.swift"
"$NODE" "$P/bin/dafeiyu.mjs" start
printf 'Restored pre-multiline source/helper. Companion remains stopped.\n'
