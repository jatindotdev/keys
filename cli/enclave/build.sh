#!/bin/sh
# Builds the Secure Enclave helper as cli/dist/Keys.app, next to the CLI
# bundle. Mac only. The bundle exists so the Touch ID prompt shows the Keys
# icon: Info.plist names it, Resources/Keys.icns comes from public/icon-512.png.
# CI runs it alone (cli.yml), so keys.mjs may not be there yet.
# Homebrew LLVM variables break swiftc, so they're cleared for this one command.
set -eu
cd "$(dirname "$0")"
ICON=../../public/icon-512.png
APP=../dist/Keys.app
mkdir -p ../dist
# The helper used to be a plain binary at dist/Keys.
rm -rf "$APP" ../dist/Keys
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
env -u CC -u CXX -u CPPFLAGS -u LDFLAGS -u LIBRARY_PATH \
  xcrun swiftc -O keys-enclave.swift -o "$APP/Contents/MacOS/Keys"
chmod 755 "$APP/Contents/MacOS/Keys"
cp Info.plist "$APP/Contents/Info.plist"

iconset=$(mktemp -d)/Keys.iconset
mkdir -p "$iconset"
# Every size iconutil takes up to the 512 px source (no 512@2x).
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$ICON" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  if [ "$double" -le 512 ]; then
    sips -z "$double" "$double" "$ICON" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
  fi
done
iconutil -c icns "$iconset" -o "$APP/Contents/Resources/Keys.icns"
rm -rf "$(dirname "$iconset")"

codesign --force --deep -s - "$APP"
if [ -f ../dist/keys.mjs ]; then chmod 755 ../dist/keys.mjs; fi
