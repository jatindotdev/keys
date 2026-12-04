#!/bin/sh
# Copies Keys' Mac icon from the Nidus Labs assets repo, where it's generated
# (`npm run build` there; see its README, "App icons"). Never edit
# cli/enclave/Keys.icns by hand. Usage: scripts/sync-icon.sh [path to the assets repo]
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ASSETS=${1:-"$ROOT/../niduslabs/assets"}
cp "$ASSETS/apps/keys/Keys.icns" "$ROOT/cli/enclave/Keys.icns"
echo "Copied $ASSETS/apps/keys/Keys.icns to cli/enclave/Keys.icns"
