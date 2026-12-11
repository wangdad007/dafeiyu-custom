#!/bin/bash
set -euo pipefail
W="$(cd "$(dirname "$0")" && pwd)"
P=/Users/hacker/.local/lib/node_modules/agent-dafeiyu
mkdir -p "$W/build/assertions"
cat "$P/native/macos/Sources/PetController.swift" "$W/tests/assertions.swift" > "$W/build/assertions/PetController.swift"
awk '/^private func currentTimestamp\(\)/ {exit} {print}' "$P/native/macos/Sources/main.swift" > "$W/build/assertions/main.swift"
cat "$W/tests/main.swift" >> "$W/build/assertions/main.swift"
SOURCES=()
for f in "$P"/native/macos/Sources/*.swift; do
  case "$f" in */main.swift|*/PetController.swift) ;; *) SOURCES+=("$f");; esac
done
swiftc -O -swift-version 5 -target arm64-apple-macosx12.0 "${SOURCES[@]}" "$W/build/assertions/PetController.swift" "$W/build/assertions/main.swift" -framework AppKit -framework UserNotifications -framework ApplicationServices -framework QuartzCore -o "$W/build/assertions/test-bubbles"
DAFEIYU_SOUND_ENABLED=0 "$W/build/assertions/test-bubbles" "$W/build/assertions/layout.json" > "$W/build/assertions/result.log" 2>&1
tail -4 "$W/build/assertions/result.log"
