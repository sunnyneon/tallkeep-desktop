#!/usr/bin/env bash
# Signs one kind of Mac's Tallkeep.app as Narland LLC, makes the .dmg, has Apple notarize it and
# staples the ticket. Used by "Sign the Mac app" (sign-mac.yml), in two steps so Apple checks every
# kind of Mac at the same time:
#   bash .github/sign-mac.sh <arch> send    sign, make the .dmg, send it to Apple (out/notary-<arch>.id)
#   bash .github/sign-mac.sh <arch> check   wait for Apple, staple, check what a Mac says, start it
# Needs KEYCHAIN and IDENTITY (the workflow puts the certificate in a keychain first), and
# APPLE_API_KEY_FILE, APPLE_API_KEY_ID, APPLE_API_ISSUER for notarization.
set -euo pipefail
ARCH="$1"
STEP="${2:-send}"
DIR="build/$ARCH"
APP="$DIR/Tallkeep.app"
ENT="$DIR/entitlements.mac.plist"
V="$(tr -d '\r\n ' < "$DIR/version.txt")"
DMG="out/Tallkeep-$V-mac-$ARCH.dmg"
mkdir -p out

auth=(--key "$APPLE_API_KEY_FILE" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
sign() {
  codesign --force --timestamp --options runtime --entitlements "$ENT" \
    --sign "$IDENTITY" --keychain "$KEYCHAIN" "$@"
}
deepest_first() { awk -F/ '{ print NF "\t" $0 }' | sort -rn | cut -f2-; }

if [ "$STEP" = send ]; then
echo "== Tallkeep $V ($ARCH): signing every program inside"
# Programs and libraries (Electron's, PostgreSQL's, PostgREST), the deepest first.
mach=()
while IFS= read -r f; do mach+=("$f"); done < <(
  find "$APP" -type f -print0 | while IFS= read -r -d '' f; do
    if file -b "$f" | grep -q "Mach-O"; then printf '%s\n' "$f"; fi
  done | deepest_first
)
echo "${#mach[@]} programs and libraries"
for f in "${mach[@]}"; do sign "$f" > /dev/null; done
# Then the bundles around them (frameworks, helper apps), the deepest first, then the app.
while IFS= read -r b; do sign "$b"; done < <(
  find "$APP/Contents" -type d \( -name "*.framework" -o -name "*.app" \) | deepest_first
)
sign "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -dv --verbose=2 "$APP" 2>&1 | grep -E "Authority|TeamIdentifier|Timestamp|flags"
# Nothing left unsigned or signed by someone else.
bad=0
for f in "${mach[@]}"; do
  if ! codesign -dv "$f" 2>&1 | grep -q "TeamIdentifier=${APPLE_TEAM_ID}"; then echo "Not ours: $f"; bad=1; fi
done
[ "$bad" = 0 ] || { echo "::error::Some programs inside aren't signed as Narland LLC."; exit 1; }

echo "== The .dmg"
STAGE="$(mktemp -d)"
ditto "$APP" "$STAGE/Tallkeep.app"
ln -s /Applications "$STAGE/Applications"
for i in 1 2 3 4 5; do
  rm -f "$DMG"
  hdiutil create -volname "Tallkeep" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" && break
  echo "hdiutil failed, trying again ($i)…"; sleep 10
done
[ -f "$DMG" ] || { echo "::error::Couldn't make the .dmg."; exit 1; }
rm -rf "$STAGE"
codesign --force --timestamp --sign "$IDENTITY" --keychain "$KEYCHAIN" "$DMG"
ls -la "$DMG"

echo "== Sending it to Apple (notarization)"
xcrun notarytool submit "$DMG" "${auth[@]}" --output-format json > "out/notary-$ARCH.json"
cat "out/notary-$ARCH.json"; echo
jq -r '.id' "out/notary-$ARCH.json" > "out/notary-$ARCH.id"
exit 0
fi

echo "== Apple's check (notarization) of Tallkeep $V ($ARCH)"
id="$(cat "out/notary-$ARCH.id")"
set +e
xcrun notarytool wait "$id" "${auth[@]}" --timeout 4h --output-format json > "out/notary-$ARCH.json"
code=$?
set -e
cat "out/notary-$ARCH.json"; echo
status="$(jq -r '.status // empty' "out/notary-$ARCH.json")"
xcrun notarytool log "$id" "${auth[@]}" "out/notary-log-$ARCH.json" || true
if [ "$status" != "Accepted" ]; then
  [ -f "out/notary-log-$ARCH.json" ] && cat "out/notary-log-$ARCH.json"
  echo "::error::Apple didn't accept Tallkeep for Mac ($ARCH): ${status:-no answer} (exit $code, submission $id)."
  exit 1
fi
# Warnings Apple found even though it accepted it.
jq -r '.issues // [] | .[] | "\(.severity): \(.path): \(.message)"' "out/notary-log-$ARCH.json" 2>/dev/null || true
rm -f "out/notary-$ARCH.json" "out/notary-log-$ARCH.json" "out/notary-$ARCH.id"
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"

echo "== What a Mac will say"
MNT="$(mktemp -d)"
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$DMG" > /dev/null
spctl -a -vv -t open --context context:primary-signature "$DMG"
spctl -a -vv -t exec "$MNT/Tallkeep.app"
codesign --verify --deep --strict "$MNT/Tallkeep.app"
# Start it, when this Mac has the same kind of chip.
want=x86_64; [ "$ARCH" = arm64 ] && want=arm64
if [ "$(uname -m)" = "$want" ]; then
  R="$MNT/Tallkeep.app/Contents/Resources"
  DATA="$(mktemp -d)"
  ELECTRON_RUN_AS_NODE=1 TALLKEEP_DATA="$DATA" TALLKEEP_BIN="$R/bin" TALLKEEP_APP="$R/server/app" \
    TALLKEEP_VERSION=test "$MNT/Tallkeep.app/Contents/MacOS/Tallkeep" "$R/server/server.bundle.mjs" \
    > "$RUNNER_TEMP/tk-$ARCH.log" 2>&1 &
  pid=$!
  ok=""
  for i in $(seq 1 60); do
    if curl -fsS http://127.0.0.1:4600/tallkeep/health > /dev/null 2>&1; then ok=1; break; fi
    sleep 3
  done
  tail -30 "$RUNNER_TEMP/tk-$ARCH.log"
  [ -n "$ok" ] || { echo "::error::The signed Tallkeep ($ARCH) didn't start."; exit 1; }
  page="$(curl -sL -o /dev/null -w '%{http_code}' http://127.0.0.1:4600/)"
  echo "First page: $page"
  [ "$page" = 200 ] || { echo "::error::The first page didn't open ($page)."; exit 1; }
  kill "$pid" 2>/dev/null || true
  sleep 5
  pkill -f "$MNT" 2>/dev/null || true
  sleep 3
else
  echo "(Not started here: this Mac has another kind of chip. mac.yml started it on an Apple-chip Mac.)"
fi
hdiutil detach "$MNT" -force > /dev/null || true
echo "Tallkeep $V for Mac ($ARCH) is signed, notarized and stapled."
