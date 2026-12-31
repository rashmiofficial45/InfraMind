#!/usr/bin/env bash
set -uo pipefail
# InfraMind operational check. Run by inframind-health.timer; problems go to the journal and the
# unit shows as failed. Exit 0 healthy, 1 warning, 2 critical. Read-only.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_BIN="${DOCKER_BIN:-docker}"; CURL_BIN="${CURL_BIN:-curl}"
PROJECT="${COMPOSE_PROJECT_NAME:-inframind}"
APP_URL="${APP_URL:-http://127.0.0.1:3001}"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-$SCRIPT_DIR/backup-inframind.sh}"
STATE_DIR="${INFRAMIND_HEALTH_DIR:-/var/lib/inframind-health}"
DISK_WARN_PCT="${DISK_WARN_PCT:-80}"; DISK_CRIT_PCT="${DISK_CRIT_PCT:-90}"
QUEUE_WARN_DEPTH="${QUEUE_WARN_DEPTH:-20}"; PENDING_WARN_SEC="${PENDING_WARN_SEC:-900}"
RESTART_WARN="${RESTART_WARN:-3}"; MAX_AOF_MIB="${MAX_AOF_MIB:-40}"
STATUS=0
ok() { echo "OK: $*"; }
warn() { echo "WARN: $*"; if [ "$STATUS" -lt 1 ]; then STATUS=1; fi; }
crit() { echo "CRIT: $*"; STATUS=2; }
report() { # turns "LEVEL: text" lines from a helper into this script's status
  local line
  while IFS= read -r line; do
    case "$line" in OK:*) ok "${line#OK: }" ;; WARN:*) warn "${line#WARN: }" ;; CRIT:*) crit "${line#CRIT: }" ;; esac
  done
}

pct="$(df -P / | awk 'NR==2{gsub(/%/,"",$5); print $5}')"; free="$(df -Pm / | awk 'NR==2{print $4}')"
if [ "$pct" -ge "$DISK_CRIT_PCT" ]; then crit "disk ${pct}% used, ${free} MiB free"
elif [ "$pct" -ge "$DISK_WARN_PCT" ]; then warn "disk ${pct}% used, ${free} MiB free"
else ok "disk ${pct}% used, ${free} MiB free"; fi

if out="$("$BACKUP_SCRIPT" status 2>/dev/null)"; then ok "backup is fresh and stored off the server"
elif grep -q '"offServer": false' <<< "$out" && ! grep -q '"state": "failed"' <<< "$out"; then warn "latest backup is only on this server"
else crit "backup is missing, stale or failing"; fi

"$CURL_BIN" -fsS --max-time 5 "$APP_URL/api/healthz" >/dev/null 2>&1 && ok "app and MongoDB" || crit "app or MongoDB is down"
"$CURL_BIN" -fsS --max-time 8 "$APP_URL/api/readyz" >/dev/null 2>&1 && ok "inference is available" || crit "inference is unavailable"

probe() { "$DOCKER_BIN" exec "${PROJECT}-$1-1" node -e "fetch('http://127.0.0.1:$2').then(async r=>console.log(await r.text())).catch(()=>console.log('{}'))" 2>/dev/null || echo '{}'; }
report < <(python3 -I - "$(probe gateway 11435/readyz)" "$(probe worker 3002/metrics)" "$QUEUE_WARN_DEPTH" "$MAX_AOF_MIB" <<'PY'
import json, sys
def load(s):
    try: return json.loads(s)
    except ValueError: return {}
gw, wk = load(sys.argv[1]), load(sys.argv[2])
if not gw: print("CRIT: gateway is unreachable")
elif gw.get("circuit") == "OPEN": print("CRIT: gateway circuit breaker is open")
elif gw.get("upstreamQuarantined"): print("CRIT: gateway has quarantined the inference server")
elif not gw.get("ready"): print("WARN: gateway is not ready (cooldown or restart)")
else: print("OK: gateway")
if not (wk.get("worker") or {}).get("running"): print("CRIT: worker is stopped or unreachable")
else: print("OK: worker")
q, r = wk.get("queue") or {}, wk.get("redisQueue") or {}
depth = sum(q.get(k) or 0 for k in ("waiting", "active", "delayed"))
print(f"{'WARN' if depth >= int(sys.argv[3]) else 'OK'}: queue depth {depth}")
if wk and not r.get("ready"): print("CRIT: queue Redis is unavailable")
if r.get("aofLastWriteStatus") not in (None, "ok"): print("CRIT: queue Redis cannot write its log to disk")
aof = (r.get("aofCurrentSizeBytes") or 0) / 1048576
if aof >= float(sys.argv[4]): print(f"WARN: queue Redis log is {aof:.0f} MiB")
PY
)

age="$("$DOCKER_BIN" exec "${PROJECT}-mongo-1" mongosh --quiet --norc --nodb --eval '
const e=process.env,m=new Mongo("mongodb://"+encodeURIComponent(e.MONGO_INITDB_ROOT_USERNAME)+":"+encodeURIComponent(e.MONGO_INITDB_ROOT_PASSWORD)+"@127.0.0.1:27017/?authSource=admin"),d=m.getDB("inframind");
let oldest=0;
for(const n of ["documents","spacefiles"])for(const x of d.getCollection(n).find({status:{$in:["uploaded","queued","extracting","chunking","embedding","indexing","retrying"]}},{queuedAt:1,createdAt:1}).toArray())oldest=Math.max(oldest,(Date.now()-(x.queuedAt||x.createdAt))/1000);
print(Math.round(oldest))' 2>/dev/null)"
if ! [[ "$age" =~ ^[0-9]+$ ]]; then crit "MongoDB cannot be queried"
elif [ "$age" -ge "$PENDING_WARN_SEC" ]; then warn "oldest unfinished document has waited ${age}s"
else ok "oldest unfinished document ${age}s"; fi

# Docker's counter never falls, so compare with the last check instead of alarming forever.
mkdir -p "$STATE_DIR" 2>/dev/null
now=""
for s in app worker gateway redis redis-queue mongo ollama; do
  c="${PROJECT}-$s-1"
  info="$("$DOCKER_BIN" inspect -f '{{.State.Status}} {{.RestartCount}} {{.State.OOMKilled}} {{.Id}}' "$c" 2>/dev/null)" || { crit "$c is missing"; continue; }
  read -r st n oom id <<< "$info"
  [ "$st" = running ] || crit "$c is $st"
  [ "$oom" = false ] || crit "$c ran out of memory"
  prev="$(awk -v i="$id" '$1==i{print $2}' "$STATE_DIR/restarts" 2>/dev/null)"
  delta=$((n - ${prev:-0}))
  if [ "$delta" -ge "$RESTART_WARN" ]; then crit "$c restarted $delta times since the last check"
  elif [ "$delta" -gt 0 ]; then warn "$c restarted $delta times since the last check"; fi
  now+="$id $n"$'\n'
done
printf '%s' "$now" > "$STATE_DIR/restarts" 2>/dev/null || true
names=(healthy warning critical)
echo "RESULT: ${names[$STATUS]}"
exit "$STATUS"
