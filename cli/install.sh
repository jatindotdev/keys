#!/bin/sh
# Installs or updates the Keys CLI from the rolling GitHub release cli-latest
# (built by .github/workflows/cli.yml). No build tools needed: gh, node and
# shasum. Every file is checked against SHA256SUMS before anything is touched.
#
#   gh release download cli-latest -R jatindotdev/keys -p install.sh -O - | sh
#
# Installs keys.mjs, Keys (the helper) and version.json into ~/.local/share/keys-cli
# (KEYS_CLI_DIR) and a `keys` launcher into ~/.local/bin (KEYS_BIN_DIR). It
# never edits shell config. `keys update` runs this same script.
set -eu

REPO=jatindotdev/keys
TAG=cli-latest
DIR=${KEYS_CLI_DIR:-$HOME/.local/share/keys-cli}
BIN=${KEYS_BIN_DIR:-$HOME/.local/bin}
FILES="keys.mjs Keys version.json"
# Marks a launcher this script wrote, so it never replaces someone else's `keys`.
MARK="# Keys CLI launcher (install.sh)"

fail() {
  echo "$1" >&2
  exit 1
}

for tool in gh node shasum; do
  command -v "$tool" >/dev/null 2>&1 || fail "Needs $tool. Install it, then run this again."
done

commit_of() {
  [ -f "$1" ] || return 0
  node -e 'try { process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit.slice(0, 7)) } catch {}' "$1"
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

gh release download "$TAG" -R "$REPO" -D "$tmp" -p SHA256SUMS $(for f in $FILES; do printf ' -p %s' "$f"; done) ||
  fail "Can't download the release. Check gh auth status, then try again."

# Every file must be listed and match. A file missing from SHA256SUMS fails too.
for f in $FILES; do
  grep -q " [ *]\{0,1\}$f\$" "$tmp/SHA256SUMS" || fail "SHA256SUMS doesn't list $f. Nothing was installed."
done
(cd "$tmp" && grep -E " [ *]?($(echo "$FILES" | tr ' ' '|'))\$" SHA256SUMS | shasum -a 256 -c - >/dev/null 2>&1) ||
  fail "Checksums don't match. Nothing was installed."

launcher="$BIN/keys"
if [ -e "$launcher" ] && ! grep -qF "$MARK" "$launcher" 2>/dev/null; then
  fail "$launcher exists and isn't the Keys launcher. Move it, then run this again."
fi

old=$(commit_of "$DIR/version.json")
new=$(commit_of "$tmp/version.json")

mkdir -p "$DIR" "$BIN"
chmod 755 "$tmp/keys.mjs" "$tmp/Keys"
chmod 644 "$tmp/version.json"
# Copied in beside the old files, then renamed over them, so a running copy
# never sees half a file.
for f in $FILES; do
  cp "$tmp/$f" "$DIR/.$f.new"
  mv -f "$DIR/.$f.new" "$DIR/$f"
done
# The helper used to be called keys-enclave.
rm -f "$DIR/keys-enclave"

# gh doesn't quarantine downloads, but a copy that went through a browser would be.
if command -v xattr >/dev/null 2>&1; then
  for f in $FILES; do
    if xattr -p com.apple.quarantine "$DIR/$f" >/dev/null 2>&1; then
      xattr -d com.apple.quarantine "$DIR/$f"
    fi
  done
fi

cat >"$BIN/.keys.new" <<EOF
#!/bin/sh
$MARK
exec node "$DIR/keys.mjs" "\$@"
EOF
chmod 755 "$BIN/.keys.new"
mv -f "$BIN/.keys.new" "$launcher"

if [ -z "$old" ]; then
  echo "Installed keys $new in $DIR."
elif [ "$old" = "$new" ]; then
  echo "keys $new is already the newest."
else
  echo "Updated keys $old → $new."
  # An unlock agent still running is the old build: lock it (as keys lock does).
  node "$DIR/keys.mjs" __after-update || true
fi

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "$BIN isn't on your PATH. Add it to run keys." >&2 ;;
esac
