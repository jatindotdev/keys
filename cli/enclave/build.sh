#!/bin/sh
# Builds the Secure Enclave helper next to the CLI bundle. Mac only.
# Homebrew LLVM variables break swiftc, so they're cleared for this one command.
set -eu
cd "$(dirname "$0")"
env -u CC -u CXX -u CPPFLAGS -u LDFLAGS -u LIBRARY_PATH \
  xcrun swiftc -O keys-enclave.swift -o ../dist/keys-enclave
chmod 755 ../dist/keys-enclave ../dist/keys.mjs
