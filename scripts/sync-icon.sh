#!/bin/sh
# Copies Keys' icons from the Nidus Labs assets repo, where they're generated
# (`npm run build` there; see its README, "App icons"): the web icons into
# public/, and the Mac icon into cli/enclave/Keys.icns, leaving out its 32 px
# sizes: the Touch ID prompt draws an icon's 32 px image inside a thick light
# plate, and scales down a larger one with no plate. The helper is only seen in
# that prompt. Never edit these files by hand. Mac only (iconutil).
# Usage: scripts/sync-icon.sh [path to the assets repo]
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ASSETS=${1:-"$ROOT/../niduslabs/assets"}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
cp -R "$ASSETS/apps/keys/Keys.iconset" "$WORK/Keys.iconset"
rm -f "$WORK/Keys.iconset/icon_32x32.png" "$WORK/Keys.iconset/icon_32x32@2x.png"
iconutil -c icns "$WORK/Keys.iconset" -o "$ROOT/cli/enclave/Keys.icns"
for f in favicon.svg icon.svg icon-maskable.svg apple-touch-icon.png icon-192.png icon-512.png icon-maskable-512.png; do
  cp "$ASSETS/apps/keys/web/$f" "$ROOT/public/$f"
done
echo "Copied the web icons into public/ from $ASSETS/apps/keys/web"
echo "Built cli/enclave/Keys.icns from $ASSETS/apps/keys/Keys.iconset, without the 32 px sizes"
