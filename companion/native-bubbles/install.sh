#!/bin/bash
set -euo pipefail
W="$(cd "$(dirname "$0")" && pwd)"
P=/Users/hacker/.local/lib/node_modules/agent-dafeiyu
NODE=/Users/hacker/.local/lib/node-v24.16.0-darwin-arm64/bin/node
LIVE="$P/runtime/bin/darwin/dafeiyu-helper.app"
"$NODE" "$W/tests/verify.mjs"
codesign --verify --deep --strict "$W/build/dafeiyu-helper.app"
lipo "$W/build/dafeiyu-helper.app/Contents/MacOS/dafeiyu-helper" -verify_arch arm64
plutil -lint "$W/build/dafeiyu-helper.app/Contents/Info.plist"
T="$(mktemp -d "$P/runtime/bin/darwin/bubble-install.XXXXXX")"
ditto "$W/build/dafeiyu-helper.app" "$T/new.app"
codesign --verify --deep --strict "$T/new.app"
"$NODE" "$P/bin/dafeiyu.mjs" stop
mv "$LIVE" "$T/previous.app"
if ! mv "$T/new.app" "$LIVE"; then
  mv "$T/previous.app" "$LIVE"
  "$NODE" "$P/bin/dafeiyu.mjs" start
  exit 1
fi
"$NODE" "$W/tests/verify.mjs" --installed
"$NODE" "$P/bin/dafeiyu.mjs" start
printf 'Installed verified multiline helper; pre-install app retained at %s\n' "$T/previous.app"
