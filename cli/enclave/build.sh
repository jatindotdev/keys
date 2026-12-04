#!/bin/sh
# Builds the Secure Enclave helper into cli/dist/, next to the CLI bundle. Mac
# only. CI runs it alone (cli.yml), so the bundle may not be there yet.
# Homebrew LLVM variables break swiftc, so they're cleared for this one command.
set -eu
cd "$(dirname "$0")"
mkdir -p ../dist
env -u CC -u CXX -u CPPFLAGS -u LDFLAGS -u LIBRARY_PATH \
  xcrun swiftc -O keys-enclave.swift -o ../dist/keys-enclave
chmod 755 ../dist/keys-enclave
if [ -f ../dist/keys.mjs ]; then chmod 755 ../dist/keys.mjs; fi
