#!/bin/bash
# Developer ID signing and Apple notarization of the macOS app bundle.
#
#   scripts/sign-macos.sh sign <App.app>        signs every nested binary, then the bundles, inside out
#   scripts/sign-macos.sh notarize <App.app>    submits to Apple, waits, staples the ticket onto the app
#   scripts/sign-macos.sh verify <App.app>      codesign --verify --deep --strict (+ spctl for a notarized app)
#
# Environment:
#   MACOS_SIGN_IDENTITY   signing identity: a name or the SHA-1 of a "Developer ID Application" certificate (required)
#   MACOS_KEYCHAIN        keychain holding the identity (optional; default search list)
#   MACOS_SIGN_TIMESTAMP  codesign timestamp option (default --timestamp; "--timestamp=none" only for offline tests)
#   MACOS_ENTITLEMENTS    entitlements plist (default build/macos-entitlements.plist)
#   APPLE_API_KEY_PATH, APPLE_API_KEY_ID, APPLE_API_ISSUER_ID   App Store Connect API key for notarytool
#   MACOS_NOTARIZED=1     verify: also require the Gatekeeper assessment (spctl) to accept the app
set -euo pipefail

cd "$(dirname "$0")/.."
MODE="${1:-}"
APP="${2:-}"
[[ -d "$APP" && "$APP" == *.app ]] || { echo "Usage: $0 sign|notarize|verify <App.app>" >&2; exit 2; }
ENTITLEMENTS="${MACOS_ENTITLEMENTS:-build/macos-entitlements.plist}"
TIMESTAMP="${MACOS_SIGN_TIMESTAMP:---timestamp}"

sign_one() { # path [entitlements]
  local args=(--force --sign "$MACOS_SIGN_IDENTITY" --options runtime "$TIMESTAMP")
  [[ -z "${MACOS_KEYCHAIN:-}" ]] || args+=(--keychain "$MACOS_KEYCHAIN")
  [[ -z "${2:-}" ]] || args+=(--entitlements "$2")
  codesign "${args[@]}" "$1"
}

# Deepest paths first, so that a container is always signed after everything inside it.
by_depth() { awk -F/ '{ print NF "\t" $0 }' | sort -rn | cut -f2-; }

case "$MODE" in
  sign)
    [[ -n "${MACOS_SIGN_IDENTITY:-}" ]] || { echo "MACOS_SIGN_IDENTITY is not set" >&2; exit 1; }
    [[ -f "$ENTITLEMENTS" ]] || { echo "Missing $ENTITLEMENTS" >&2; exit 1; }
    # 1. Loose Mach-O files: tpws, browser-proxy, dylibs and the executables inside frameworks and helpers.
    while IFS= read -r -d '' file; do
      file -b "$file" | grep -q 'Mach-O' || continue
      printf '%s\n' "$file"
    done < <(find "$APP/Contents" -type f -print0) | by_depth | while IFS= read -r file; do
      # Executables of bundles (the app, helper apps) are signed with their bundle in step 2.
      case "$file" in *.app/Contents/MacOS/*) continue ;; esac
      # The VPN engine is signed by package-macos.sh before its SHA-256 is embedded in the app; signing it again would
      # change the file and the app would refuse to start it.
      case "$file" in */Contents/Resources/vpn/sing-box/sing-box) continue ;; esac
      echo "sign: ${file#"$APP"/}"
      sign_one "$file"
    done
    # 2. Frameworks and helper apps, deepest first. Only helper apps get the JIT entitlements; frameworks inherit nothing.
    while IFS= read -r bundle; do
      echo "sign: ${bundle#"$APP"/}"
      case "$bundle" in
        *.app) sign_one "$bundle" "$ENTITLEMENTS" ;;
        *) sign_one "$bundle" ;;
      esac
    done < <(find "$APP/Contents" -type d \( -name '*.framework' -o -name '*.app' \) | by_depth)
    # 3. The application itself.
    echo "sign: ${APP##*/}"
    sign_one "$APP" "$ENTITLEMENTS"
    ;;

  notarize)
    for name in APPLE_API_KEY_PATH APPLE_API_KEY_ID APPLE_API_ISSUER_ID; do
      [[ -n "${!name:-}" ]] || { echo "$name is not set" >&2; exit 1; }
    done
    [[ -f "$APPLE_API_KEY_PATH" ]] || { echo "API key file not found" >&2; exit 1; }
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    ditto -c -k --keepParent "$APP" "$work/submit.zip"
    notary=(xcrun notarytool)
    auth=(--key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER_ID")
    echo "notarytool: submitting, this normally takes a few minutes"
    status=0
    "${notary[@]}" submit "$work/submit.zip" "${auth[@]}" --wait --timeout 30m --output-format json > "$work/result.json" || status=$?
    id="$(plutil -extract id raw -o - "$work/result.json" 2>/dev/null || true)"
    result="$(plutil -extract status raw -o - "$work/result.json" 2>/dev/null || echo unknown)"
    echo "notarytool: submission ${id:-?} finished with status: $result"
    if [[ "$status" -ne 0 || "$result" != "Accepted" ]]; then
      [[ -z "$id" ]] || "${notary[@]}" log "$id" "${auth[@]}" >&2 || true
      echo "Notarization failed" >&2
      exit 1
    fi
    xcrun stapler staple "$APP"
    xcrun stapler validate "$APP"
    ;;

  verify)
    codesign --verify --deep --strict --verbose=2 "$APP"
    # The hardened runtime is required for notarization.
    if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
      details="$(codesign -d --verbose=2 "$APP" 2>&1)"
      grep -Eq 'flags=0x[0-9a-f]+\(.*runtime' <<<"$details" || { echo "The app is not signed with the hardened runtime" >&2; exit 1; }
    fi
    if [[ "${MACOS_NOTARIZED:-}" == 1 ]]; then
      spctl -a -vvv -t exec "$APP"
    fi
    ;;

  *)
    echo "Usage: $0 sign|notarize|verify <App.app>" >&2
    exit 2
    ;;
esac
