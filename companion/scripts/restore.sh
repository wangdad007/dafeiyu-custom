#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DAFEIYU="$HOME/.local/bin/dafeiyu"
"$DAFEIYU" stop
node "$ROOT/scripts/patch.js" --restore
"$DAFEIYU" start
