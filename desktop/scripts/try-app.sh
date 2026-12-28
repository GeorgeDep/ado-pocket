#!/bin/bash
# Builds "ADO Pocket Try.app" on a Mac, for the made-up data that `bun run try` serves: scripts/try-app.sh URL.
# It stands beside the released app: its settings, its Keychain entries and its icon are its own, it opens no
# ado-pocket:// links, and it never updates.
set -euo pipefail
url=${1:?"Usage: $0 URL"}
url=${url%/}
[[ $url =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "An address looks like https://machine.example:9470" >&2; exit 2; }
cd "$(dirname "$0")/.."
app="$PWD/out/ADO Pocket Try.app"
rm -rf "$app"
TINT='#c2410c' EXTRA_INFO="
  <key>PocketServer</key><string>$url</string>
  <key>PocketCookie</key><string>ado_pocket_try</string>" \
  scripts/bundle.sh "$app" 0.0.0 io.github.suppa-duppa-labs.ado-pocket.try
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
echo "$app"
