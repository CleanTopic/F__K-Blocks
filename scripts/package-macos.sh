#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo "macOS is required" >&2; exit 1; }
VERSION="$(node -p "require('./package.json').version")"
ARCH="$(node -p 'process.arch')"
NAME="F__K Blocks-$VERSION-macos-$ARCH"
ELECTRON="node_modules/electron/dist/Electron.app"
ENGINE="resources/macos"

[[ -x "$ENGINE/tpws" ]] || { echo 'Missing executable resources/macos/tpws' >&2; exit 1; }
[[ "$(shasum -a 256 "$ENGINE/tpws" | cut -d ' ' -f1)" == "$(node -p "require('./$ENGINE/provenance.json').binary_sha256")" ]] || { echo "tpws checksum mismatch" >&2; exit 1; }
CPU="${ARCH/x64/x86_64}"
lipo "$ELECTRON/Contents/MacOS/Electron" -verify_arch "$CPU"
lipo "$ENGINE/tpws" -verify_arch "$CPU"

# VPN engine (sing-box, official release, pinned archive SHA-256). It is signed before its hash is embedded in the build:
# the app refuses to start a TUN engine whose file differs from that hash, and nothing may re-sign it afterwards
# (scripts/sign-macos.sh skips it).
VPN="resources/vpn/sing-box"
FKB_MAC_ARCH="$ARCH" node scripts/fetch-engines.cjs --force
[[ -x "$VPN/sing-box" ]] || { echo 'Missing executable resources/vpn/sing-box/sing-box' >&2; exit 1; }
lipo "$VPN/sing-box" -verify_arch "$CPU"
if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
  vpn_args=(--force --sign "$MACOS_SIGN_IDENTITY" --options runtime "${MACOS_SIGN_TIMESTAMP:---timestamp}")
  [[ -z "${MACOS_KEYCHAIN:-}" ]] || vpn_args+=(--keychain "$MACOS_KEYCHAIN")
  codesign "${vpn_args[@]}" "$VPN/sing-box"
fi
node scripts/gen-integrity.cjs --pin-vpn
npm run build
node scripts/build-mac-helper.cjs
node scripts/build-mac-icon.cjs
lipo out/macos/browser-proxy -verify_arch "$CPU"
mkdir -p release
STAGE="$(mktemp -d "$PWD/release/.mac-build.XXXXXX")"
APP="$STAGE/$NAME.app"
ditto "$ELECTRON" "$APP"
RES="$APP/Contents/Resources"
mkdir -p "$RES/app" "$RES/macos" "$RES/vpn/sing-box"
mkdir -p "$RES/app/out"
cp -R out/main out/preload out/renderer "$RES/app/out/"
cp out/macos/browser-proxy "$RES/macos/browser-proxy"
# Ad-hoc for now; with MACOS_SIGN_IDENTITY set, scripts/sign-macos.sh re-signs it with Developer ID below.
codesign --force --sign - "$RES/macos/browser-proxy"
cp out/macos/icon.icns "$RES/icon.icns"
rm "$RES/electron.icns"
cp LICENSE THIRD_PARTY_NOTICES.md "$RES/"
cp "$ENGINE/tpws" "$ENGINE/LICENSE.txt" "$ENGINE/provenance.json" "$RES/macos/"
cp "$VPN/sing-box" "$VPN/LICENSE.txt" "$VPN/provenance.json" "$RES/vpn/sing-box/"
cat > "$RES/app/package.json" <<JSON
{"name":"f-k-blocks","productName":"F__K Blocks","version":"$VERSION","type":"module","main":"out/main/index.js"}
JSON

# Electron detects a development launch by the executable name.
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/F__K Blocks"
PLIST="$APP/Contents/Info.plist"
plutil -replace CFBundleExecutable -string "F__K Blocks" "$PLIST"
plutil -remove ElectronAsarIntegrity "$PLIST"
mv "$RES/default_app.asar" "$STAGE/default_app.asar"
plutil -replace CFBundleIconFile -string icon.icns "$PLIST"
plutil -replace CFBundleName -string "F__K Blocks" "$PLIST"
plutil -replace CFBundleDisplayName -string "F__K Blocks" "$PLIST"
plutil -replace CFBundleIdentifier -string "com.cleantopic.fkblocks" "$PLIST"
plutil -replace CFBundleVersion -string "$VERSION" "$PLIST"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"
if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
  # Developer ID signature with the hardened runtime, and notarization when the App Store Connect API key is given.
  echo "Apple signing: Developer ID Application"
  bash scripts/sign-macos.sh sign "$APP"
  if [[ -n "${APPLE_API_KEY_PATH:-}" ]]; then
    bash scripts/sign-macos.sh notarize "$APP"
    MACOS_NOTARIZED=1 bash scripts/sign-macos.sh verify "$APP"
  else
    echo "Apple notarization is not configured: the app is signed but not notarized" >&2
    bash scripts/sign-macos.sh verify "$APP"
  fi
else
  echo "Подпись Apple не настроена: сборка подписана ad-hoc, macOS заблокирует первый запуск (README: «Установка на macOS»)."
  codesign --force --deep --sign - "$APP"
  codesign --verify --deep --strict "$APP"
fi
ditto -c -k --keepParent "$APP" "$STAGE/$NAME.zip"
# Replace only the previous generated bundle after all checks have succeeded.
if [[ -e "release/$NAME.app" ]]; then
  [[ -f "release/$NAME.app/Contents/Resources/macos/provenance.json" && ! -L "release/$NAME.app" ]] || exit 1
  mv "release/$NAME.app" "$STAGE/previous.app"
fi
mv "$APP" "$STAGE/$NAME.zip" release/
(cd release && shasum -a 256 "$NAME.zip" > "$NAME.zip.sha256")
if [[ -d "$STAGE/previous.app" ]]; then rm -rf "$STAGE/previous.app"; fi
unlink "$STAGE/default_app.asar"
rmdir "$STAGE"
echo "Local macOS build: release/$NAME.app"
