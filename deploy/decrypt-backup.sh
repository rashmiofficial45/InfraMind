#!/usr/bin/env bash
set -euo pipefail
umask 077
# Verify and decrypt a backup on a trusted machine that holds the recovery key (not the VPS).
# Works on macOS and Linux with OpenSSL 3 or later. macOS's built-in LibreSSL is not enough.
[ $# -eq 3 ] || { echo "Usage: decrypt-backup.sh <archive.tar.cms> <recovery-key.pem> <new-output-dir>" >&2; exit 2; }
ARCHIVE="$1"; KEY="$2"; OUT="$3"; HERE="$(cd "$(dirname "$ARCHIVE")" && pwd)"
SSL="${OPENSSL_BIN:-}"
[ -n "$SSL" ] || for c in /opt/homebrew/opt/openssl/bin/openssl /usr/local/opt/openssl/bin/openssl openssl; do
  if command -v "$c" >/dev/null && "$c" version | grep -qE '^OpenSSL ([3-9]|[1-9][0-9])'; then SSL="$c"; break; fi
done
[ -n "$SSL" ] || { echo "ABORT: OpenSSL 3 or later is required." >&2; exit 2; }
[ ! -e "$OUT" ] || { echo "ABORT: $OUT already exists." >&2; exit 2; }
[ -s "$ARCHIVE.sha256" ] || { echo "FAIL: No checksum file. The upload was interrupted; use another backup." >&2; exit 1; }
sum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
(cd "$HERE" && sum -c "$(basename "$ARCHIVE").sha256" >/dev/null 2>&1) || { echo "FAIL: Archive checksum mismatch." >&2; exit 1; }
mkdir -p "$OUT"; ok=0
trap '[ "$ok" = 1 ] || rm -rf "$OUT"' EXIT
"$SSL" cms -decrypt -binary -inform DER -in "$ARCHIVE" -inkey "$KEY" -out "$OUT/plain.tar" ||
  { echo "FAIL: Decryption or authentication failed." >&2; exit 1; }
mkdir "$OUT/payload"; tar -C "$OUT/payload" -xf "$OUT/plain.tar"; rm -f "$OUT/plain.tar"
python3 -I - "$OUT/payload" <<'PY'
import hashlib, json, pathlib, sys
root = pathlib.Path(sys.argv[1]); manifest = json.loads((root / "manifest.json").read_text())
bad = [n for n, m in manifest["files"].items() if not (root / n).is_file() or hashlib.sha256((root / n).read_bytes()).hexdigest() != m["sha256"]]
if bad: sys.exit(f"FAIL: Damaged or missing files: {bad}")
print(f"DECRYPT_OK id={manifest['backupId']} files={len(manifest['files'])} documents={manifest['mongo']['counts'].get('spacefiles', 0) + manifest['mongo']['counts'].get('documents', 0)}")
PY
ok=1
