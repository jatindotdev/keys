#!/bin/sh
# Installs or updates the Keys CLI from the rolling GitHub release cli-latest
# (built by .github/workflows/cli.yml). No build tools needed: curl (or gh),
# node and shasum (and ditto, or unzip off a Mac). Every file is checked
# against SHA256SUMS before anything is touched.
#
#   curl -fsSL https://github.com/jatindotdev/keys/releases/download/cli-latest/install.sh | sh
#
# It downloads with plain curl from the public release. When that fails (a
# private repo answers 404) it tries gh, signed in to an account that can
# read the repo:
#
#   gh release download cli-latest -R jatindotdev/keys -p install.sh -O - | sh
#
# When gh is installed and signed in, keys.mjs and Keys.app.zip must also
# carry a GitHub build attestation from the release workflow (gh attestation
# verify). Without gh, or while the repo is private (no attestations there),
# that check is skipped with a note.
#
# Installs keys.mjs, Keys.app (the helper, unpacked from Keys.app.zip) and
# version.json into ~/.local/share/keys-cli
# (KEYS_CLI_DIR) and a `keys` launcher into ~/.local/bin (KEYS_BIN_DIR). It
# never edits shell config. `keys update` runs this same script.
set -eu

# The GitHub repo the CLI ships from. Keep it equal to REPO in cli/release.ts.
REPO=jatindotdev/keys
# What an attestation must show: made by the release workflow in this repo, from
# main, on a GitHub-hosted runner. Keep it equal to ATTESTATION_FLAGS in cli/release.ts.
ATTEST_FLAGS="--repo $REPO --signer-workflow $REPO/.github/workflows/cli.yml --source-ref refs/heads/main --deny-self-hosted-runners"
TAG=cli-latest
# Where the release's files are. KEYS_RELEASE_URL points elsewhere (tests).
BASE=${KEYS_RELEASE_URL:-https://github.com/$REPO/releases/download/$TAG}
DIR=${KEYS_CLI_DIR:-$HOME/.local/share/keys-cli}
BIN=${KEYS_BIN_DIR:-$HOME/.local/bin}
FILES="keys.mjs Keys.app.zip version.json"
APP=Keys.app
# Marks a launcher this script wrote, so it never replaces someone else's `keys`.
MARK="# Keys CLI launcher (install.sh)"

fail() {
  echo "$1" >&2
  exit 1
}

for tool in node shasum; do
  command -v "$tool" >/dev/null 2>&1 || fail "Needs $tool. Install it, then run this again."
done
has() { command -v "$1" >/dev/null 2>&1; }
has curl || has gh || fail "Needs curl or gh. Install one, then run this again."

commit_of() {
  [ -f "$1" ] || return 0
  node -e 'try { process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit.slice(0, 7)) } catch {}' "$1"
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

# Plain curl from the public release first; gh for a private repo.
with_curl() {
  has curl || return 1
  for f in SHA256SUMS $FILES; do
    curl -fsSL --retry 2 -o "$tmp/$f" "$BASE/$f" 2>/dev/null || return 1
  done
}
with_gh() {
  has gh || return 1
  gh release download "$TAG" -R "$REPO" -D "$tmp" --clobber -p SHA256SUMS $(for f in $FILES; do printf ' -p %s' "$f"; done)
}
with_curl || with_gh ||
  fail "Can't download the release. Check your connection, then try again."

# Every file must be listed and match. A file missing from SHA256SUMS fails too.
for f in $FILES; do
  grep -q " [ *]\{0,1\}$f\$" "$tmp/SHA256SUMS" || fail "SHA256SUMS doesn't list $f. Nothing was installed."
done
(cd "$tmp" && grep -E " [ *]?($(echo "$FILES" | tr ' ' '|'))\$" SHA256SUMS | shasum -a 256 -c - >/dev/null 2>&1) ||
  fail "Checksums don't match. Nothing was installed."

# Build provenance: GitHub's attestation for each file, made by the release
# workflow while the repo is public. Checked when gh is installed and signed in.
verify_provenance() {
  if ! has gh || ! gh auth status >/dev/null 2>&1; then
    echo "Skipped the build attestation check: it needs gh, signed in." >&2
    return 0
  fi
  if [ "$(gh api "repos/$REPO" --jq .private 2>/dev/null)" = true ]; then
    echo "Skipped the build attestation check: $REPO is private." >&2
    return 0
  fi
  for f in keys.mjs Keys.app.zip; do
    # shellcheck disable=SC2086 # ATTEST_FLAGS is a list of words
    gh attestation verify "$tmp/$f" $ATTEST_FLAGS >/dev/null 2>&1 ||
      fail "$f has no valid build attestation from $REPO. Nothing was installed."
  done
}
verify_provenance

# ditto keeps the bundle's signature and modes; unzip is for running the
# tests off a Mac.
mkdir "$tmp/unpacked"
if command -v ditto >/dev/null 2>&1; then
  ditto -x -k "$tmp/Keys.app.zip" "$tmp/unpacked"
else
  unzip -q "$tmp/Keys.app.zip" -d "$tmp/unpacked"
fi || fail "Can't unpack Keys.app.zip. Nothing was installed."
[ -f "$tmp/unpacked/$APP/Contents/MacOS/Keys" ] ||
  fail "Keys.app.zip has no Keys.app inside. Nothing was installed."

launcher="$BIN/keys"
if [ -e "$launcher" ] && ! grep -qF "$MARK" "$launcher" 2>/dev/null; then
  fail "$launcher exists and isn't the Keys launcher. Move it, then run this again."
fi

old=$(commit_of "$DIR/version.json")
new=$(commit_of "$tmp/version.json")

mkdir -p "$DIR" "$BIN"
chmod 755 "$tmp/keys.mjs" "$tmp/unpacked/$APP/Contents/MacOS/Keys"
chmod 644 "$tmp/version.json"
# curl and gh don't quarantine downloads, but a copy that went through a browser would be.
if command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine "$tmp/keys.mjs" "$tmp/unpacked/$APP" 2>/dev/null || true
fi
# Copied in beside the old files, then renamed over them, so a running copy
# never sees half a file. A folder can't be renamed over a folder, so the old
# Keys.app is renamed aside first and removed after.
for f in keys.mjs version.json; do
  cp "$tmp/$f" "$DIR/.$f.new"
  mv -f "$DIR/.$f.new" "$DIR/$f"
done
rm -rf "$DIR/.$APP.new" "$DIR/.$APP.old"
cp -R "$tmp/unpacked/$APP" "$DIR/.$APP.new"
if [ -e "$DIR/$APP" ]; then mv "$DIR/$APP" "$DIR/.$APP.old"; fi
mv "$DIR/.$APP.new" "$DIR/$APP"
rm -rf "$DIR/.$APP.old"
# The helper used to be a plain binary, Keys and before that keys-enclave.
rm -f "$DIR/Keys" "$DIR/keys-enclave"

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
