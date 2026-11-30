#!/bin/bash
# Builds Chalk.app and installs it to ~/Applications (or INSTALL_DIR).
#   BUNDLE_ID     override CFBundleIdentifier
#   SIGN_IDENTITY codesign identity (default: first Apple Development certificate, else ad-hoc "-")
#   INSTALL_DIR   install destination (default: ~/Applications); SKIP_INSTALL=1 only builds build/Chalk.app
set -euo pipefail
cd "$(dirname "$0")"

swift build -c release

# Stage and sign outside iCloud-synced folders so FileProvider extended attributes never break codesign.
STAGE=$(mktemp -d /tmp/chalk-build.XXXXXX)
trap 'rm -rf "$STAGE"' EXIT
APP="$STAGE/Chalk.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp Resources/Chalk.icns "$APP/Contents/Resources/Chalk.icns"
cp Resources/Presets/*.png "$APP/Contents/Resources/"
cp .build/release/Chalk "$APP/Contents/MacOS/Chalk"
cp Info.plist "$APP/Contents/Info.plist"

if [[ -n "${BUNDLE_ID:-}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$APP/Contents/Info.plist"
fi

xattr -cr "$APP"

# A stable signing identity keeps macOS permissions across rebuilds.
if [[ -z "${SIGN_IDENTITY:-}" ]]; then
  SIGN_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null | awk -F'"' '/Apple Development/{print $2; exit}' || true)
fi
codesign --force --sign "${SIGN_IDENTITY:--}" "$APP"

if [[ "${SKIP_INSTALL:-0}" == "1" ]]; then
  # Only release builds keep a copy in the repo; replacing it repeatedly inside an iCloud-synced
  # folder leaves "Chalk 2.app"-style duplicates that macOS then lists in Privacy settings.
  mkdir -p build
  rm -rf build/Chalk.app
  ditto "$APP" build/Chalk.app
  echo "Built build/Chalk.app (signed: ${SIGN_IDENTITY:-ad-hoc})"
  exit 0
fi

DEST="${INSTALL_DIR:-$HOME/Applications}"
mkdir -p "$DEST"
pkill -x Chalk 2>/dev/null || true
rm -rf "$DEST/Chalk.app"
ditto "$APP" "$DEST/Chalk.app"
echo "Installed $DEST/Chalk.app (signed: ${SIGN_IDENTITY:-ad-hoc})"
