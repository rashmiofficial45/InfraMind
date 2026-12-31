#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# Prove that a decrypted backup restores. Everything runs in throwaway containers on a private
# network with no published ports, resource limits and no volumes. Nothing here can name or reach
# the production database, queue, cache or inference server.
#
# The input is a decrypted payload directory: the nightly job passes one before encrypting, and
# decrypt-backup.sh produces one on the machine that holds the recovery key.

DOCKER_BIN="${DOCKER_BIN:-docker}"
PROJECT="${COMPOSE_PROJECT_NAME:-inframind}"
PAYLOAD=""; APP_IMAGE=""; JSON_OUT=""; MONGO_IMAGE="${DRILL_MONGO_IMAGE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --payload) PAYLOAD="$2"; shift 2 ;;
    --app-image) APP_IMAGE="$2"; shift 2 ;;
    --mongo-image) MONGO_IMAGE="$2"; shift 2 ;;
    --json-out) JSON_OUT="$2"; shift 2 ;;
    -h|--help) echo "Usage: restore-drill.sh --payload <dir> [--app-image <tag>] [--mongo-image <ref>] [--json-out <file>]"; exit 0 ;;
    *) echo "ERROR: Unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -s "$PAYLOAD/manifest.json" ] && [ -s "$PAYLOAD/mongo.archive.gz" ] || { echo "ABORT: $PAYLOAD is not a decrypted backup." >&2; exit 2; }
# Use the image the live database runs, so the drill tests the same server version.
[ -n "$MONGO_IMAGE" ] || MONGO_IMAGE="$("$DOCKER_BIN" inspect -f '{{.Image}}' "${PROJECT}-mongo-1")"

ID="im-drill-$(date -u +%Y%m%d%H%M%S)-$$"
NET="$ID-net"; DB="$ID-mongo"; APP="$ID-app"
cleanup() {
  local code=$?
  trap - EXIT; set +e
  "$DOCKER_BIN" rm -fv "$APP" "$DB" >/dev/null 2>&1
  "$DOCKER_BIN" network rm "$NET" >/dev/null 2>&1
  exit "$code"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
now() { date +%s%3N; }
t0="$(now)"

python3 -I - "$PAYLOAD" <<'PY'
import hashlib, json, pathlib, sys
root = pathlib.Path(sys.argv[1]); files = json.loads((root / "manifest.json").read_text())["files"]
bad = [n for n, m in files.items() if not (root / n).is_file() or hashlib.sha256((root / n).read_bytes()).hexdigest() != m["sha256"]]
if bad: sys.exit(f"FAIL: Damaged or missing files: {bad}")
PY

"$DOCKER_BIN" network create --internal "$NET" >/dev/null
# TTL deletion is off, or expired sessions would vanish and look like lost data.
"$DOCKER_BIN" run -d --pull never --name "$DB" --network "$NET" --network-alias mongo --memory 640m --cpus 0.5 \
  --security-opt no-new-privileges:true "$MONGO_IMAGE" \
  mongod --bind_ip_all --wiredTigerCacheSizeGB 0.25 --setParameter ttlMonitorEnabled=false >/dev/null
up=0
for _ in $(seq 1 40); do
  if "$DOCKER_BIN" exec "$DB" mongosh --quiet --norc --eval 'quit(db.runCommand({ping:1}).ok?0:1)' >/dev/null 2>&1; then up=1; break; fi
  sleep 1
done
[ "$up" = 1 ] || { echo "FAIL: Throwaway MongoDB did not start." >&2; exit 1; }
t1="$(now)"
"$DOCKER_BIN" exec -i "$DB" mongorestore --quiet --archive --gzip --stopOnError < "$PAYLOAD/mongo.archive.gz"
t2="$(now)"

state="$("$DOCKER_BIN" exec "$DB" mongosh --quiet --norc inframind --eval '
const { createHash } = require("crypto");
const counts = {}, indexes = {}, problems = [], unfinished = {};
for (const n of db.getCollectionNames().sort()) { counts[n] = db.getCollection(n).countDocuments(); indexes[n] = db.getCollection(n).getIndexes().length; }
let ready = 0, originals = 0;
for (const [files, chunks] of [["documents", "chunks"], ["spacefiles", "spacechunks"]]) {
  const known = new Set();
  for (const d of db.getCollection(files).find().toArray()) {
    const id = String(d._id); known.add(id);
    if (d.sourceBytes) {
      originals++;
      if (d.sourceDigest && createHash("sha256").update(d.sourceKind).update("\0").update(d.sourceBytes.buffer).digest("hex") !== d.sourceDigest) problems.push(files + ":" + id + ":original bytes do not match their digest");
    }
    if (files === "spacefiles") {
      // Clerk accounts own data through an id derived from their identity and have no users record.
      const s = db.spaces.findOne({ _id: d.spaceId });
      if (!s || !s.ownerId) problems.push("spacefiles:" + id + ":no owner");
    }
    if (d.status === "ready") {
      ready++;
      const q = d.activeRevision ? { documentId: d._id, revision: d.activeRevision } : { documentId: d._id };
      const rows = db.getCollection(chunks).find(q, { part: 1, "embedding": 1 }).toArray();
      if (rows.length !== d.parts || new Set(rows.map(r => r.part)).size !== d.parts) problems.push(files + ":" + id + ":" + rows.length + " of " + d.parts + " passages");
      if (rows.some(r => !r.embedding || !r.embedding.length)) problems.push(files + ":" + id + ":missing embedding");
    } else unfinished[d.status] = (unfinished[d.status] || 0) + 1;
  }
  for (const id of db.getCollection(chunks).distinct("documentId")) if (!known.has(String(id))) problems.push(chunks + ":orphan passages of " + id);
}
for (const c of db.conversations.find({}, { ownerId: 1 }).toArray()) if (!c.ownerId) problems.push("conversations:" + c._id + ":no owner");
const h = db.runCommand({ dbHash: 1 });
print(JSON.stringify({ counts, indexes, hashes: h.collections, ready, originals, unfinished, problems }));
')"
t3="$(now)"

app=skipped
if [ -n "$APP_IMAGE" ]; then
  "$DOCKER_BIN" run -d --pull never --name "$APP" --network "$NET" --memory 384m --cpus 0.5 --read-only --tmpfs /tmp:size=16m,noexec,nosuid \
    --cap-drop ALL --security-opt no-new-privileges:true -e NODE_ENV=production -e HOST=0.0.0.0 -e PORT=3001 \
    -e MONGODB_URI=mongodb://mongo:27017/inframind -e OLLAMA_URL=http://127.0.0.1:9 -e REDIS_ENABLED=0 -e QUEUE_ENABLED=0 "$APP_IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    if "$DOCKER_BIN" exec "$APP" node -e "fetch('http://127.0.0.1:3001/api/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then app=ok; break; fi
    sleep 0.5
  done
  [ "$app" = ok ] || { echo "FAIL: The app did not become healthy on the restored database." >&2; exit 1; }
fi
t4="$(now)"

python3 -I - "$PAYLOAD/manifest.json" "$state" "$JSON_OUT" "$app" "$t0" "$t1" "$t2" "$t3" "$t4" <<'PY'
import datetime, json, os, sys
manifest, actual = json.load(open(sys.argv[1])), json.loads(sys.argv[2])
t = [int(x) for x in sys.argv[5:]]
want = manifest["mongo"]
# The TTL monitor may expire these between the dump and the fingerprint, so they are reported only.
volatile = {"sessions", "operations"}
problems = list(actual["problems"])
for name in sorted(set(want["hashes"]) | set(actual["hashes"])):
    if name not in volatile and want["hashes"].get(name) != actual["hashes"].get(name):
        problems.append(f"{name}: content differs (expected {want['counts'].get(name)} records, got {actual['counts'].get(name)})")
out = {"ok": not problems, "checkedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
       "backupId": manifest["backupId"], "collectionsMatched": len(set(want["hashes"]) - volatile), "counts": actual["counts"],
       "indexes": actual["indexes"], "readyDocuments": actual["ready"], "originalsVerified": actual["originals"],
       "unfinishedJobs": actual["unfinished"], "app": sys.argv[4], "problems": problems,
       "ms": {"startDatabase": t[1]-t[0], "restore": t[2]-t[1], "verify": t[3]-t[2], "startApp": t[4]-t[3], "total": t[4]-t[0]}}
text = json.dumps(out, indent=2, sort_keys=True)
print(text)
if sys.argv[3]:
    with open(os.open(sys.argv[3], os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as fh: fh.write(text + "\n")
print("RESTORE_DRILL_OK" if out["ok"] else "RESTORE_DRILL_FAILED")
sys.exit(0 if out["ok"] else 1)
PY
