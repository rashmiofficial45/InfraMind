#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Encrypted InfraMind backup. MongoDB is the only authoritative store (documents, original file
# bytes, passages, conversations and the ingestion outbox), so it is the only database dumped.
# BullMQ state is rebuilt from the outbox after a restore, which avoids claiming that two
# independent snapshots are consistent. App and worker are paused for the dump because they are
# the only writers and a standalone mongod has no oplog for a point-in-time dump.
#
# The host holds only the public certificate and a write-only upload URL. It cannot decrypt,
# list, read or delete an uploaded backup.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="${INFRAMIND_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
DEPLOY_DIR="${INFRAMIND_DEPLOY_DIR:-$APP_ROOT/deploy}"
CONF_DIR="${BACKUP_CONF_DIR:-/etc/inframind-backup}"
BACKUP_ROOT="${INFRAMIND_BACKUP_DIR:-/var/backups/inframind}"
RECIPIENT_CERT="${BACKUP_RECIPIENT_CERT:-$CONF_DIR/recipient.pem}"
# File holding one line: the write-only pre-authenticated request URL, ending in /o/
UPLOAD_URL_FILE="${BACKUP_UPLOAD_URL_FILE:-$CONF_DIR/upload-url}"
DOCKER_BIN="${DOCKER_BIN:-docker}"
OPENSSL_BIN="${OPENSSL_BIN:-openssl}"
CURL_BIN="${CURL_BIN:-curl}"
PROJECT="${COMPOSE_PROJECT_NAME:-inframind}"
KEEP_DAILY="${BACKUP_KEEP_DAILY:-7}"
KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-4}"
MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-26}"
MIN_FREE_MIB="${BACKUP_MIN_FREE_MIB:-2048}"
# Hard limit on how long the app may stay paused. Must stay below INGESTION_LOCK_MS (60 s).
PAUSE_LIMIT_SEC="${BACKUP_PAUSE_LIMIT_SEC:-40}"
RETRIES="${BACKUP_RETRIES:-2}"
RETRY_WAIT_SEC="${BACKUP_RETRY_WAIT_SEC:-30}"
VERIFY_RESTORE="${BACKUP_VERIFY_RESTORE:-weekly}" # weekly | always | never
ARCHIVES="$BACKUP_ROOT/archives"
STATUS_FILE="$BACKUP_ROOT/status.json"
LAST_OK_FILE="$BACKUP_ROOT/last-success.json"
LOCK_FILE="$BACKUP_ROOT/.backup.lock"
PAUSED_FILE="$BACKUP_ROOT/.paused"
MONGO="${PROJECT}-mongo-1"
WRITERS=("${PROJECT}-app-1" "${PROJECT}-worker-1")

usage() {
  cat <<'USAGE'
Usage: backup-inframind.sh [command]
  run [--local-only]   Take, encrypt, upload and verify a backup (default)
  status               Print backup age as JSON; exit 1 if stale or not stored off the server
  prune                Apply local retention only
  resume               Unpause app and worker if an interrupted run left them paused
USAGE
}

MODE="${1:-run}"; [ $# -gt 0 ] && shift
LOCAL_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --local-only) LOCAL_ONLY=1; shift ;;
    *) echo "ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

resume_writers() {
  [ -f "$PAUSED_FILE" ] || return 0
  local c left=0
  for c in "${WRITERS[@]}"; do
    if [ "$("$DOCKER_BIN" inspect -f '{{.State.Paused}}' "$c" 2>/dev/null || echo false)" = "true" ]; then
      "$DOCKER_BIN" unpause "$c" >/dev/null || left=1
    fi
  done
  [ "$left" -eq 0 ] && rm -f "$PAUSED_FILE"
}

write_json() { # file key=value...
  python3 - "$@" <<'PY'
import datetime, json, os, sys, tempfile
path, pairs = sys.argv[1], sys.argv[2:]
rec = {"ts": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
for pair in pairs:
    k, v = pair.split("=", 1)
    rec[k] = v == "true" if v in ("true", "false") else int(v) if v.isdigit() else v
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
with os.fdopen(fd, "w") as fh:
    json.dump(rec, fh, indent=2, sort_keys=True)
os.replace(tmp, path)
PY
}

prune() {
  python3 - "$ARCHIVES" "$KEEP_DAILY" "$KEEP_WEEKLY" "$LAST_OK_FILE" <<'PY'
import datetime, json, pathlib, re, sys
root, days, weeks, last = pathlib.Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), pathlib.Path(sys.argv[4])
rows = []
for p in root.glob("inframind-*.tar.cms"):
    m = re.fullmatch(r"inframind-(\d{8}T\d{6}Z)\.tar\.cms", p.name)
    if m:
        rows.append((datetime.datetime.strptime(m[1], "%Y%m%dT%H%M%SZ"), p))
rows.sort(reverse=True)
keep, seen_days, seen_weeks = set(), set(), set()
# Retention counts backups that exist, not calendar days, so a long outage never empties the store.
for ts, p in rows:
    if ts.date() not in seen_days and len(seen_days) < days:
        seen_days.add(ts.date()); keep.add(p)
for ts, p in rows:
    week = ts.isocalendar()[:2]
    if week not in seen_weeks and len(seen_weeks) < weeks:
        seen_weeks.add(week); keep.add(p)
if rows:
    keep.add(rows[0][1])
if last.is_file():
    keep.add(root / (json.loads(last.read_text())["backupId"] + ".tar.cms"))
gone = [p for _, p in rows if p not in keep]
for p in gone:
    for q in (p, p.with_name(p.name + ".sha256"), p.with_name(p.name.replace(".tar.cms", ".manifest.json"))):
        q.unlink(missing_ok=True)
print(f"PRUNE kept={len(rows) - len(gone)} removed={len(gone)}")
PY
}

case "$MODE" in
  -h|--help|help) usage; exit 0 ;;
  resume) resume_writers; exit 0 ;;
  status)
    python3 - "$LAST_OK_FILE" "$STATUS_FILE" "$ARCHIVES" "$MAX_AGE_HOURS" <<'PY'
import datetime, json, pathlib, sys
last, status, root, limit = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), float(sys.argv[4])
out = {"ok": False, "maxAgeHours": limit, "localArchives": len(list(root.glob("*.tar.cms"))) if root.is_dir() else 0}
if last.is_file():
    rec = json.loads(last.read_text())
    ts = datetime.datetime.strptime(rec["ts"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
    age = (datetime.datetime.now(datetime.timezone.utc) - ts).total_seconds() / 3600
    out.update(lastSuccess=rec, ageHours=round(age, 2), ok=age <= limit and rec.get("offServer") is True)
if status.is_file():
    out["lastRun"] = json.loads(status.read_text())
    out["ok"] = out["ok"] and out["lastRun"].get("state") != "failed"
print(json.dumps(out, indent=2, sort_keys=True))
sys.exit(0 if out["ok"] else 1)
PY
    exit $? ;;
  prune|run) ;;
  *) usage >&2; exit 2 ;;
esac

for tool in flock python3 sha256sum "$OPENSSL_BIN" "$DOCKER_BIN"; do
  command -v "$tool" >/dev/null || { echo "ABORT: $tool is required." >&2; exit 2; }
done
mkdir -p "$ARCHIVES" "$BACKUP_ROOT/tmp"
chmod 700 "$BACKUP_ROOT" "$ARCHIVES" "$BACKUP_ROOT/tmp"
exec 8>"$LOCK_FILE"
flock -n 8 || { echo "ABORT: Another backup is running." >&2; exit 75; }
if [ "$MODE" = prune ]; then prune; exit 0; fi

WORK=""
on_exit() {
  local code=$?
  trap - EXIT
  set +e
  resume_writers
  [ -n "$WORK" ] && rm -rf "$WORK"
  if [ "$code" -ne 0 ]; then write_json "$STATUS_FILE" state=failed "exitCode=$code"; fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# The lock proves no other run owns these, so anything here is left over from a killed run.
resume_writers
find "$BACKUP_ROOT/tmp" -mindepth 1 -maxdepth 1 -exec rm -rf {} +

[ -r "$RECIPIENT_CERT" ] || { echo "ABORT: Missing recipient certificate $RECIPIENT_CERT." >&2; exit 2; }
if grep -q 'PRIVATE KEY' "$RECIPIENT_CERT"; then
  echo "ABORT: $RECIPIENT_CERT contains a private key. Keep it off this server." >&2; exit 2
fi
if [ "$LOCAL_ONLY" -eq 0 ] && [ ! -s "$UPLOAD_URL_FILE" ]; then
  echo "ABORT: No upload URL in $UPLOAD_URL_FILE. Use --local-only to skip the off-server copy." >&2; exit 2
fi
free_mib="$(df -Pm "$BACKUP_ROOT" | awk 'NR==2{print $4}')"
[ "$free_mib" -ge "$MIN_FREE_MIB" ] || { echo "ABORT: Only ${free_mib} MiB free (need $MIN_FREE_MIB)." >&2; exit 1; }

# Credentials come from the MongoDB container's own environment and never appear in arguments,
# because container processes are visible in this host's process list.
MONGO_LOGIN='const e=process.env,m=new Mongo("mongodb://"+encodeURIComponent(e.MONGO_INITDB_ROOT_USERNAME)+":"+encodeURIComponent(e.MONGO_INITDB_ROOT_PASSWORD)+"@127.0.0.1:27017/?authSource=admin"),d=m.getDB("inframind");'
mongo_eval() { "$DOCKER_BIN" exec "$MONGO" mongosh --quiet --norc --nodb --eval "$MONGO_LOGIN$1"; }

snapshot() { # directory
  local dir="$1" c start end rc=0 paused=()
  printf '%s\n' "${WRITERS[@]}" > "$PAUSED_FILE"
  start="$(date +%s%3N)"
  # Unpauses even if this script is killed outright while the dump is running.
  setsid bash -c 'sleep "$1"; shift; d="$1"; shift; f="$1"; shift; [ -f "$f" ] && "$d" unpause "$@"' \
    _ "$PAUSE_LIMIT_SEC" "$DOCKER_BIN" "$PAUSED_FILE" "${WRITERS[@]}" >/dev/null 2>&1 8>&- &
  local guard=$!
  for c in "${WRITERS[@]}"; do
    if "$DOCKER_BIN" pause "$c" >/dev/null; then paused+=("$c"); else rc=1; fi
  done
  if [ "$rc" -eq 0 ]; then
    timeout "$PAUSE_LIMIT_SEC" "$DOCKER_BIN" exec "$MONGO" sh -c 'printf "password: \047%s\047\n" "$(printf %s "$MONGO_INITDB_ROOT_PASSWORD" | sed "s/\x27/\x27\x27/g")" | mongodump --quiet --config /dev/stdin -u "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin --db inframind --archive --gzip' > "$dir/mongo.archive.gz" || rc=1
  fi
  # dbHash fingerprints every document, so a restore can be compared exactly.
  [ "$rc" -eq 0 ] && { mongo_eval 'const c={};for(const n of d.getCollectionNames().sort())c[n]=d.getCollection(n).countDocuments();const h=d.runCommand({dbHash:1});if(!h.ok)quit(1);print(JSON.stringify({counts:c,hashes:h.collections}))' > "$dir/mongo-state.json" || rc=1; }
  # A writer that is no longer paused means the time limit fired and the dump may be torn.
  for c in "${paused[@]}"; do
    [ "$("$DOCKER_BIN" inspect -f '{{.State.Paused}}' "$c")" = "true" ] || rc=1
  done
  resume_writers
  end="$(date +%s%3N)"
  kill -- "-$guard" 2>/dev/null || kill "$guard" 2>/dev/null || true
  PAUSE_MS=$((end - start))
  return "$rc"
}

upload() { # file object-name
  local md5 code headers
  md5="$("$OPENSSL_BIN" dgst -md5 -binary "$1" | base64)"
  headers="$WORK/headers"
  # The URL is a credential: pass it on stdin, not in the arguments. Oracle rejects a body that does
  # not match Content-MD5, so a cut-off or altered upload is never stored as a complete object.
  code="$(printf 'url = "%s%s"\n' "$(head -n1 "$UPLOAD_URL_FILE")" "$2" | "$CURL_BIN" -sS --config - \
    --upload-file "$1" -H "Content-MD5: $md5" -H 'If-None-Match: *' -H 'Content-Type: application/octet-stream' \
    --connect-timeout 15 --max-time 300 --limit-rate 20M -D "$headers" -o /dev/null -w '%{http_code}')" || return 1
  # 412: an earlier try stored this unique name but its answer was lost.
  [ "$code" = 412 ] && return 0
  [ "$code" = 200 ] || { echo "WARN: Upload of $2 returned HTTP $code." >&2; return 1; }
  [ "$(tr -d '\r' < "$headers" | awk 'tolower($1)=="opc-content-md5:"{print $2}')" = "$md5" ] ||
    { echo "WARN: Stored checksum of $2 does not match." >&2; return 1; }
}

attempt() {
  local id started payload archive tier verified=false off=false rev bytes sha f
  id="inframind-$(date -u +%Y%m%dT%H%M%SZ)"
  started="$(date +%s%3N)"
  WORK="$(mktemp -d "$BACKUP_ROOT/tmp/$id.XXXXXX")"
  payload="$WORK/payload"; mkdir -p "$payload/config"
  snapshot "$payload" || return 1

  # Everything needed to rebuild the service. deploy/.env holds secrets, so it only ever leaves
  # this directory encrypted.
  for f in "$APP_ROOT/compose.yaml" "$DEPLOY_DIR/compose.oracle-4b-optimized.yaml" "$DEPLOY_DIR/.env" \
           "$DEPLOY_DIR/init-mongo.js" "$DEPLOY_DIR/history.jsonl" "$DEPLOY_DIR"/*.sh; do
    if [ -f "$f" ]; then cp "$f" "$payload/config/" || return 1; fi
  done
  [ -s "$payload/config/.env" ] || { echo "WARN: deploy/.env is missing." >&2; return 1; }
  "$DOCKER_BIN" ps -a --filter "name=^${PROJECT}-" --format '{{.Names}}' | sort | \
    xargs "$DOCKER_BIN" inspect -f '{{.Name}}|{{.Config.Image}}|{{.Image}}' > "$payload/config/images.txt" || return 1
  "$DOCKER_BIN" exec "${PROJECT}-ollama-1" ollama list > "$payload/config/models.txt" || return 1
  rev="$(tail -n1 "$DEPLOY_DIR/history.jsonl" 2>/dev/null | python3 -c 'import json,sys;print(json.loads(sys.stdin.read() or "{}").get("sourceRev","unknown"))')" || rev=unknown

  python3 - "$payload" "$id" "$rev" "$PAUSE_MS" <<'PY' || return 1
import hashlib, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
state = json.loads((root / "mongo-state.json").read_text())
images = [dict(zip(("container", "image", "imageId"), l.lstrip("/").split("|"))) for l in (root / "config/images.txt").read_text().splitlines()]
files = {p.relative_to(root).as_posix(): {"bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
         for p in sorted(root.rglob("*")) if p.is_file()}
json.dump({"schemaVersion": 2, "backupId": sys.argv[2], "sourceRev": sys.argv[3], "writersPausedMs": int(sys.argv[4]),
           "consistency": "app and worker paused; MongoDB only; queue rebuilt from outbox",
           "mongo": state, "images": images, "files": files}, open(root / "manifest.json", "w"), indent=2, sort_keys=True)
PY

  if [ "$VERIFY_RESTORE" = always ] || { [ "$VERIFY_RESTORE" = weekly ] && [ "$(date -u +%u)" = 7 ]; }; then
    "$SCRIPT_DIR/restore-drill.sh" --payload "$payload" --json-out "$BACKUP_ROOT/last-drill.json" || return 1
    verified=true
  fi

  archive="$ARCHIVES/$id.tar.cms"
  tar -C "$payload" -cf "$WORK/plain.tar" . || return 1
  # CMS AuthEnvelopedData: a random AES-256-GCM key per backup, wrapped with the off-server RSA key.
  "$OPENSSL_BIN" cms -encrypt -binary -aes-256-gcm -outform DER -in "$WORK/plain.tar" -out "$WORK/enc" \
    -recip "$RECIPIENT_CERT" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 || return 1
  rm -f "$WORK/plain.tar"
  sha="$(sha256sum "$WORK/enc" | awk '{print $1}')"; bytes="$(stat -c %s "$WORK/enc")"
  printf '%s  %s\n' "$sha" "$id.tar.cms" > "$WORK/sha"

  if [ "$LOCAL_ONLY" -eq 0 ]; then
    tier=daily; [ "$(date -u +%u)" = 7 ] && tier=weekly
    # Checksum last: an archive without one was interrupted and must not be trusted.
    upload "$WORK/enc" "$tier/$id.tar.cms" && upload "$WORK/sha" "$tier/$id.tar.cms.sha256" || return 1
    off=true
  fi
  cp "$payload/manifest.json" "$ARCHIVES/$id.manifest.json"
  mv "$WORK/sha" "$archive.sha256" && mv "$WORK/enc" "$archive" || return 1
  rm -rf "$WORK"; WORK=""
  local ms=$(( $(date +%s%3N) - started ))
  write_json "$LAST_OK_FILE" "backupId=$id" "sha256=$sha" "bytes=$bytes" "durationMs=$ms" "pausedMs=$PAUSE_MS" \
    "offServer=$off" "restoreVerified=$verified" "sourceRev=$rev"
  write_json "$STATUS_FILE" state=ok "backupId=$id"
  prune
  echo "BACKUP_OK id=$id bytes=$bytes durationMs=$ms pausedMs=$PAUSE_MS offServer=$off restoreVerified=$verified"
}

PAUSE_MS=0
for try in $(seq 1 "$((RETRIES + 1))"); do
  if attempt; then exit 0; fi
  resume_writers
  [ -n "$WORK" ] && rm -rf "$WORK"; WORK=""
  if [ "$try" -le "$RETRIES" ]; then echo "WARN: Attempt $try failed; retrying." >&2; sleep "$RETRY_WAIT_SEC"; fi
done
echo "ERROR: Backup failed after $((RETRIES + 1)) attempts. Earlier backups were kept." >&2
exit 1
