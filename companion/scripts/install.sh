#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
node "$ROOT/scripts/patch.js" --stage
npm --prefix "$ROOT" test
node "$ROOT/scripts/patch.js" --install
"$HOME/.local/bin/dafeiyu" stop
"$HOME/.local/bin/dafeiyu" start
