#!/bin/bash
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$ROOT/build/Dafeiyu Screen Awareness.app"
if [ -e "$STAGE" ]; then echo 'Staged capture application already exists; inspect it before rebuilding.' >&2; exit 1; fi
mkdir -p "$STAGE/Contents/MacOS" "$STAGE/Contents/Resources"
cat > "$STAGE/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.dafeiyu.screen-awareness</string>
<key>CFBundleName</key><string>大肥鱼屏幕陪伴</string>
<key>CFBundleDisplayName</key><string>大肥鱼屏幕陪伴</string>
<key>CFBundleExecutable</key><string>screen-awareness</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSScreenCaptureUsageDescription</key><string>仅在你手动开始后观察前台窗口，并发送给已配置的模型生成陪伴气泡。</string>
</dict></plist>
PLIST
xcrun swiftc -O -swift-version 5 -target arm64-apple-macosx14.0 \
  "$ROOT/native/main.swift" -framework AppKit -framework ApplicationServices -framework ScreenCaptureKit \
  -o "$STAGE/Contents/MacOS/screen-awareness"
codesign --force --sign - --identifier local.dafeiyu.screen-awareness "$STAGE"
codesign --verify --deep --strict "$STAGE"
echo 'Capture application built and signature verified in staging.'
