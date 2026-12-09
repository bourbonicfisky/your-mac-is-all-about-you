#!/bin/bash
# Builds a release of the app that other people can open:
# signed with a Developer ID, notarized by Apple, and packed into a disk image.
# The app is universal: one file that runs on Apple silicon and Intel Macs.
#
#   scripts/release.sh                 signed + notarized .dmg in dist/
#   scripts/release.sh --no-notarize   signed only (nothing is sent to Apple)
#   scripts/release.sh --native        this Mac's processor only (quicker to build)
#
# Credentials come from the environment or from .env in the project root:
#   APPLE_SIGNING_IDENTITY   "Developer ID Application: Name (TEAMID)"
#   APPLE_ID                 Apple account email            (notarization)
#   APPLE_PASSWORD           app-specific password          (notarization)
#   APPLE_TEAM_ID            ten-character team id          (notarization)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The app's name is set in one place: productName in src-tauri/tauri.conf.json.
NAME="$(plutil -extract productName raw "$ROOT/src-tauri/tauri.conf.json")"
NOTARIZE=1
UNIVERSAL=1
for arg in "$@"; do
  case "$arg" in
    --no-notarize) NOTARIZE=0 ;;
    --universal) UNIVERSAL=1 ;;
    --native) UNIVERSAL=0 ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Reads KEY=value lines from .env without executing the file. A value already
# set in the environment wins, so CI can supply its own.
load_env() {
  local file="$ROOT/.env" line key value
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$ ]] || continue
    key="${BASH_REMATCH[2]}"
    value="${BASH_REMATCH[3]}"
    value="${value%"${value##*[![:space:]]}"}"
    case "$value" in
      \"*\") value="${value#\"}"; value="${value%\"}" ;;
      \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac
    case "$key" in
      APPLE_SIGNING_IDENTITY|APPLE_ID|APPLE_PASSWORD|APPLE_TEAM_ID)
        [ -n "${!key:-}" ] || printf -v "$key" '%s' "$value" ;;
    esac
  done < "$file"
}
load_env

[ -n "${APPLE_SIGNING_IDENTITY:-}" ] || fail "APPLE_SIGNING_IDENTITY is not set (see the top of this script)."
case "$APPLE_SIGNING_IDENTITY" in *\"*|*\\*) fail "APPLE_SIGNING_IDENTITY contains a quote or backslash." ;; esac
IDENTITIES="$(security find-identity -v -p codesigning)"
grep -qF "$APPLE_SIGNING_IDENTITY" <<<"$IDENTITIES" \
  || fail "The signing identity in APPLE_SIGNING_IDENTITY is not in your keychain."

notary() { xcrun notarytool "$@" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD"; }

if [ "$NOTARIZE" = 1 ]; then
  for name in APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
    [ -n "${!name:-}" ] || fail "$name is not set. Set it, or pass --no-notarize."
  done
  step "Checking the notarization credentials"
  notary history >/dev/null || fail "Apple rejected the notarization credentials."
  echo "ok"
fi

# Sends one file to Apple's notary service and waits for the verdict.
notarize() {
  local file="$1" out id
  out="$(notary submit "$file" --wait 2>&1 | tee /dev/stderr)" || true
  if ! grep -q 'status: Accepted' <<<"$out"; then
    id="$(awk '/^ *id:/ { print $2; exit }' <<<"$out")"
    [ -z "$id" ] || notary log "$id" >&2 || true
    fail "Apple did not accept $(basename "$file")."
  fi
}

cd "$ROOT/src-tauri"

step "Running the tests"
cargo test --quiet

TARGET_ARGS=()
OUT="target/release"
ARCH="$(uname -m)"
if [ "$UNIVERSAL" = 1 ]; then
  rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null
  TARGET_ARGS=(--target universal-apple-darwin)
  OUT="target/universal-apple-darwin/release"
  ARCH="universal"
fi

step "Building and signing the app"
# Keep this machine's folder names out of the shipped binary.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home --remap-path-prefix=$ROOT=/src"
cargo tauri build --bundles app ${TARGET_ARGS[@]+"${TARGET_ARGS[@]}"} \
  --config "{\"bundle\":{\"macOS\":{\"signingIdentity\":\"$APPLE_SIGNING_IDENTITY\"}}}"

APP="$OUT/bundle/macos/$NAME.app"
[ -d "$APP" ] || fail "The build did not produce $APP."
codesign --verify --deep --strict "$APP"
SIGNATURE="$(codesign -d --verbose=2 "$APP" 2>&1)"
grep -q 'flags=.*runtime' <<<"$SIGNATURE" \
  || fail "The app is not signed with the hardened runtime, which notarization requires."
if [ "$UNIVERSAL" = 1 ]; then
  ARCHS="$(lipo -archs "$APP/Contents/MacOS/"*)"
  case "$ARCHS" in *x86_64*arm64*|*arm64*x86_64*) ;; *) fail "Expected a universal app, found: $ARCHS" ;; esac
fi
[ -f "$APP/Contents/Resources/Assets.car" ] || fail "The app is missing Assets.car, its icon for macOS 26 and later. Run scripts/icons.sh."

VERSION="$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ "$NOTARIZE" = 1 ]; then
  step "Notarizing the app"
  ditto -c -k --keepParent "$APP" "$WORK/app.zip"
  notarize "$WORK/app.zip"
  xcrun stapler staple "$APP"
fi

step "Packing the disk image"
mkdir -p "$ROOT/dist" "$WORK/dmg"
DMG="$ROOT/dist/${NAME// /-}-$VERSION-$ARCH.dmg"
ditto "$APP" "$WORK/dmg/$NAME.app"
ln -s /Applications "$WORK/dmg/Applications"
hdiutil create -quiet -volname "$NAME" -srcfolder "$WORK/dmg" -fs HFS+ -format UDZO -ov "$DMG"
codesign --sign "$APPLE_SIGNING_IDENTITY" --timestamp "$DMG"

if [ "$NOTARIZE" = 1 ]; then
  step "Notarizing the disk image"
  notarize "$DMG"
  xcrun stapler staple "$DMG"

  step "Asking Gatekeeper"
  spctl --assess --type execute --verbose=2 "$APP"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"
fi

(cd "$ROOT/dist" && shasum -a 256 "$(basename "$DMG")" > "$(basename "$DMG").sha256")

step "Done"
echo "$DMG"
cat "$DMG.sha256"
[ "$NOTARIZE" = 1 ] || echo "Signed but not notarized: other Macs will refuse to open it."
