#!/bin/sh
# Installs or updates the Keys CLI from the rolling GitHub release cli-latest
# (built by .github/workflows/cli.yml). No build tools needed: curl, node and
# shasum (and ditto, or unzip off a Mac). Every file is checked against
# SHA256SUMS before anything is touched.
#
#   curl -fsSL https://github.com/jatindotdev/keys/releases/download/cli-latest/install.sh | sh
#
# Installs keys.mjs, Keys.app (the helper, unpacked from Keys.app.zip) and
# version.json into ~/.local/share/keys-cli
# (KEYS_CLI_DIR) and a `keys` launcher into ~/.local/bin (KEYS_BIN_DIR). It
# never edits shell config. `keys update` runs this same script.
#
# In a terminal, progress is one line on stderr that rewrites itself and ends
# as the result line. Otherwise only the result is printed. NO_COLOR is honoured.
set -eu

# The GitHub repo the CLI ships from. Keep it equal to REPO in cli/release.ts.
REPO=jatindotdev/keys
TAG=cli-latest
# Where the release's files are. KEYS_RELEASE_URL points elsewhere (tests).
BASE=${KEYS_RELEASE_URL:-https://github.com/$REPO/releases/download/$TAG}
DIR=${KEYS_CLI_DIR:-$HOME/.local/share/keys-cli}
BIN=${KEYS_BIN_DIR:-$HOME/.local/bin}
FILES="keys.mjs Keys.app.zip version.json"
APP=Keys.app
# Marks a launcher this script wrote, so it never replaces someone else's `keys`.
MARK="# Keys CLI launcher (install.sh)"

# Seconds curl may take to connect. It gives each of a host's addresses half of
# what's left, so a dead one is skipped after about 3 s.
CONNECT_TIMEOUT=6
# A download that stays under one byte a second for this long is given up.
STALL_SECONDS=20
# Seconds between redraws of the progress line.
FRAME=0.1

tmp=
curl_pid=
spin=0
tty=
if [ -t 2 ] && [ "${TERM:-}" != dumb ]; then tty=1; fi
esc=$(printf '\033')
green=
dim=
plain=
if [ -n "$tty" ] && [ -z "${NO_COLOR:-}" ]; then
  green="$esc[32m"
  dim="$esc[2m"
  plain="$esc[0m"
fi

# Redraws the line: spinner, step, file, files so far, size. Fixed widths.
line() {
  [ -n "$tty" ] || return 0
  spin=$(((spin + 1) % 10))
  case $spin in
    0) frame=⠋ ;; 1) frame=⠙ ;; 2) frame=⠹ ;; 3) frame=⠸ ;; 4) frame=⠼ ;;
    5) frame=⠴ ;; 6) frame=⠦ ;; 7) frame=⠧ ;; 8) frame=⠇ ;; *) frame=⠏ ;;
  esac
  printf '\r%s %-11s %s%-12s %3s %8s%s%s' "$frame" "$1" "$dim" "${2:-}" "${3:-}" "${4:-}" "$plain" "$esc[K" >&2
}
clear_line() {
  [ -z "$tty" ] || printf '\r%s' "$esc[K" >&2
}
# The last line: a tick in a terminal, then the result.
done_line() {
  clear_line
  if [ -n "$tty" ]; then
    printf '%s✓%s %s\n' "$green" "$plain" "$1"
  else
    printf '%s.\n' "$1"
  fi
}

fail() {
  clear_line
  echo "$1" >&2
  exit 1
}

cleanup() {
  if [ -n "$curl_pid" ]; then
    kill "$curl_pid" 2>/dev/null || true
    wait "$curl_pid" 2>/dev/null || true
  fi
  [ -z "$tmp" ] || rm -rf "$tmp"
  # Show the cursor again.
  [ -z "$tty" ] || printf '%s' "$esc[?25h" >&2
}
# Ctrl+C (130) or a kill (143) stops the whole install; EXIT cleans up.
trap cleanup EXIT
trap 'clear_line; exit 130' INT
trap 'clear_line; exit 143' TERM

for tool in curl node shasum; do
  command -v "$tool" >/dev/null 2>&1 || fail "Needs $tool. Install it, then run this again."
done

commit_of() {
  [ -f "$1" ] || return 0
  node -e 'try { process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit.slice(0, 7)) } catch {}' "$1"
}

tmp=$(mktemp -d)
[ -z "$tty" ] || printf '%s' "$esc[?25l" >&2

human() {
  if [ "$1" -ge 1048576 ]; then
    tenths=$(($1 * 10 / 1048576))
    echo "$((tenths / 10)).$((tenths % 10)) MB"
  else
    echo "$(($1 / 1024)) KB"
  fi
}

# Which file is arriving, how many have started, and the bytes so far.
download_line() {
  [ -n "$tty" ] || return 0
  count=0
  total=0
  current=
  for f in SHA256SUMS $FILES; do
    total=$((total + 1))
    if [ -f "$tmp/$f" ]; then
      count=$((count + 1))
      current=$f
    fi
  done
  bytes=$(cat "$tmp"/* 2>/dev/null | wc -c | tr -d ' ')
  line Downloading "$current" "$count/$total" "$(human "$bytes")"
}

# One curl for every file, so they share a connection. It runs beside the
# progress line; the traps stop it.
set --
for f in SHA256SUMS $FILES; do set -- "$@" -o "$tmp/$f" "$BASE/$f"; done
curl -fsSL --fail-early --retry 2 --connect-timeout "$CONNECT_TIMEOUT" \
  --speed-limit 1 --speed-time "$STALL_SECONDS" "$@" 2>/dev/null &
curl_pid=$!
while kill -0 "$curl_pid" 2>/dev/null; do
  download_line
  sleep "$FRAME"
done
status=0
wait "$curl_pid" || status=$?
curl_pid=
# Some macOS versions' curl (8.14.1 on 27.3) exits 0 after a failed download
# when --retry is set, so the files count, not only its status.
for f in SHA256SUMS $FILES; do [ -s "$tmp/$f" ] || status=1; done
[ "$status" = 0 ] || fail "Can't download the release. Check your connection, then try again."

line Checking
# Every file must be listed and match. A file missing from SHA256SUMS fails too.
for f in $FILES; do
  grep -q " [ *]\{0,1\}$f\$" "$tmp/SHA256SUMS" || fail "SHA256SUMS doesn't list $f. Nothing was installed."
done
(cd "$tmp" && grep -E " [ *]?($(echo "$FILES" | tr ' ' '|'))\$" SHA256SUMS | shasum -a 256 -c - >/dev/null 2>&1) ||
  fail "Checksums don't match. Nothing was installed."

line Installing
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

# Nothing interrupts the swap, so an install is never left half replaced.
trap '' INT TERM
mkdir -p "$DIR" "$BIN"
chmod 755 "$tmp/keys.mjs" "$tmp/unpacked/$APP/Contents/MacOS/Keys"
chmod 644 "$tmp/version.json"
# curl doesn't quarantine downloads, but a copy that went through a browser would be.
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
  done_line "Installed keys $new in $DIR"
elif [ "$old" = "$new" ]; then
  done_line "keys $new is already the newest"
else
  done_line "Updated keys $old → $new"
  # An unlock agent still running is the old build: lock it (as keys lock does).
  node "$DIR/keys.mjs" __after-update || true
fi

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "$BIN isn't on your PATH. Add it to run keys." >&2 ;;
esac
