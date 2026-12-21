#!/usr/bin/env bash
# A code-signing identity of your own for local macOS builds of the desktop app: a self-signed certificate named
# "NuoCAD Local Signing" in the login keychain, trusted for code signing on this Mac only. `bun run package:desktop
# --mac` signs with it when it is there (and the Apple secrets are not), so every local build keeps one identity. An
# app signed ad hoc gets a new identity with each build, and macOS asks for the login password before each one reads
# the app's "NuoCAD Safe Storage" key (the HF token); with this identity one "Always Allow" lasts. Releases never use
# it: they are signed with the Developer ID, or ad hoc where the Apple secrets are missing.
#
#   scripts/macos-local-signing.sh            makes the identity (once: it says so when it is there already)
#   scripts/macos-local-signing.sh --check    says whether it is there, changes nothing
#   scripts/macos-local-signing.sh --remove   deletes the identity and its trust setting
#
# Making it asks once for your login password, to trust the certificate for code signing (macOS's own dialog). The
# first build signed with it asks to let codesign use its key: Always Allow. Needs macOS and openssl.
# Exit 0 ok · 1 --check found none, or a step failed · 2 usage · 3 environment.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

USAGE="usage: scripts/macos-local-signing.sh [--check | --remove]"
NAME="NuoCAD Local Signing"

case "${1:-}" in -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
MODE=make
case "${1:-}" in
  "") ;;
  --check) MODE=check ;;
  --remove) MODE=remove ;;
  *) usage_fail "$USAGE" "unknown argument: $1" ;;
esac
[ $# -le 1 ] || usage_fail "$USAGE"
[ "$(uname -s)" = Darwin ] || { echo "macOS only: other systems sign no local builds" >&2; exit 3; }
need_tool security "it comes with macOS"
need_tool openssl "brew install openssl"

KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
# Listed only once it is trusted for code signing, as electron-builder looks for it.
present() { security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -q "\"$NAME\""; }

case $MODE in
  check)
    if present; then echo "$NAME: there; local macOS builds are signed with it"; exit 0; fi
    echo "$NAME: not there; local macOS builds are signed ad hoc (scripts/macos-local-signing.sh makes it)"
    exit 1
    ;;
  remove)
    WORK=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-signing.XXXXXX")
    trap 'rm -rf "$WORK"' EXIT
    if security find-certificate -c "$NAME" -p "$KEYCHAIN" >"$WORK/cert.pem" 2>/dev/null; then
      security remove-trusted-cert "$WORK/cert.pem" 2>/dev/null || true
    fi
    removed=0
    while security delete-identity -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; do removed=$((removed + 1)); done
    echo "$NAME: removed ($removed identit$([ $removed = 1 ] && echo y || echo ies)); local macOS builds are signed ad hoc again"
    exit 0
    ;;
esac

if present; then
  echo "$NAME: there already; local macOS builds are signed with it"
  exit 0
fi

WORK=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-signing.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
# A leaf certificate for code signing only, valid ten years, its key made here and never written outside $WORK.
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 -subj "/CN=$NAME" \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" 2>/dev/null
# macOS's security import reads only the older PKCS#12 algorithms.
PASS=$(openssl rand -hex 16)
openssl pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -name "$NAME" -out "$WORK/identity.p12" \
  -passout "pass:$PASS" -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
# codesign may use the key; the key cannot be exported again.
security import "$WORK/identity.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign -x >/dev/null
echo "$NAME: imported into the login keychain; macOS now asks for your login password to trust it for code signing"
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$WORK/cert.pem"
if ! present; then
  echo "$NAME: imported but not trusted for code signing (the password dialog was cancelled?): run this again, or --remove" >&2
  exit 1
fi
echo "$NAME: ready; local macOS builds are signed with it (bun run package:desktop --mac)"
