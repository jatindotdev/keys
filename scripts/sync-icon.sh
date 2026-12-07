#!/bin/sh
# Copies Keys' icons from the Nidus Labs assets repo, where they're generated
# and listed (its icons.consumers.json; README "Where the icons go"): the web
# icons into public/, and the Touch ID helper's cli/enclave/Keys.icns, which the
# assets build makes without the 32 px sizes. Runs that repo's
# `npm run icons:sync -- keys`. Usage: scripts/sync-icon.sh [path to the assets repo]
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ASSETS=${1:-"$ROOT/../niduslabs/assets"}
ICONS_ROOT_KEYS="$ROOT" npm --prefix "$ASSETS" run --silent icons:sync -- keys
