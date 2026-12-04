#!/bin/sh
# Builds the Secure Enclave helper as cli/dist/Keys.app, next to the CLI
# bundle. Mac only. The bundle exists so the Touch ID prompt shows the Keys
# icon: Info.plist names it, Resources/Keys.icns is cli/enclave/Keys.icns (synced
# from the assets repo by scripts/sync-icon.sh).
# CI runs it alone (cli.yml), so keys.mjs may not be there yet.
# Homebrew LLVM variables break swiftc, so they're cleared for this one command.
set -eu
cd "$(dirname "$0")"
APP=../dist/Keys.app
mkdir -p ../dist
# The helper used to be a plain binary at dist/Keys.
rm -rf "$APP" ../dist/Keys
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
env -u CC -u CXX -u CPPFLAGS -u LDFLAGS -u LIBRARY_PATH \
  xcrun swiftc -O keys-enclave.swift -o "$APP/Contents/MacOS/Keys"
chmod 755 "$APP/Contents/MacOS/Keys"
cp Info.plist "$APP/Contents/Info.plist"
cp Keys.icns "$APP/Contents/Resources/Keys.icns"

codesign --force --deep -s - "$APP"
if [ -f ../dist/keys.mjs ]; then chmod 755 ../dist/keys.mjs; fi
