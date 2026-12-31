#!/usr/bin/env bash
set -euo pipefail

# Single authoritative VPS deployment and benchmark-coordination entrypoint for InfraMind.
# Uses a kernel-held flock so concurrent deployments and benchmarks cannot overlap,
# verifies expected live image before mutating Compose, records source revision + dirty
# state + image digest in append-only history.jsonl, and enforces inference isolation.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="${INFRAMIND_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
DEPLOY_DIR="${INFRAMIND_DEPLOY_DIR:-$APP_ROOT/deploy}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-$DEPLOY_DIR/.deploy.lock}"
LOCK_INFO="${LOCK_FILE}.info"
HISTORY_FILE="${DEPLOY_HISTORY_FILE:-$DEPLOY_DIR/history.jsonl}"
OVERRIDE_FILE="${COMPOSE_OVERRIDE:-$DEPLOY_DIR/compose.oracle-4b-optimized.yaml}"
BASE_COMPOSE="${COMPOSE_BASE:-$APP_ROOT/compose.yaml}"
ENV_FILE="${COMPOSE_ENV_FILE:-$DEPLOY_DIR/.env}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-inframind}"
DOCKER_BIN="${DOCKER_BIN:-docker}"
ISOLATION_SCRIPT="${ISOLATION_SCRIPT:-$SCRIPT_DIR/check-inference-isolation.sh}"
HEALTHZ_URL="${HEALTHZ_URL:-http://127.0.0.1:3001/api/healthz}"
READYZ_URL="${READYZ_URL:-http://127.0.0.1:3001/api/readyz}"
CURL_BIN="${CURL_BIN:-curl}"
DF_BIN="${DF_BIN:-df}"
DEPLOY_MIN_FREE_MIB="${DEPLOY_MIN_FREE_MIB:-3072}"
LOCK_WAIT_SECONDS=0
LOCK_HELD=0

cleanup_lock_info() {
  if [ "$LOCK_HELD" -eq 1 ]; then
    rm -f "$LOCK_INFO" 2>/dev/null || true
  fi
}
trap cleanup_lock_info EXIT

acquire_lock() {
  local mode="$1"
  local detail="$2"
  command -v flock >/dev/null 2>&1 || { echo "ABORT: flock is required for exclusive deployment locking." >&2; exit 2; }
  mkdir -p "$(dirname "$LOCK_FILE")"
  exec 9>"$LOCK_FILE"
  if [ "$LOCK_WAIT_SECONDS" -gt 0 ]; then
    if ! flock -w "$LOCK_WAIT_SECONDS" 9; then
      echo "ABORT: Timed out after ${LOCK_WAIT_SECONDS}s waiting for deployment lock ($LOCK_FILE)." >&2
      [ -f "$LOCK_INFO" ] && echo "Active lock owner: $(cat "$LOCK_INFO")" >&2
      exit 75
    fi
  else
    if ! flock -n 9; then
      echo "ABORT: Deployment/benchmark lock is already held ($LOCK_FILE)." >&2
      [ -f "$LOCK_INFO" ] && echo "Active lock owner: $(cat "$LOCK_INFO")" >&2
      exit 75
    fi
  fi
  LOCK_HELD=1
  umask 077
  printf '{"mode":"%s","pid":%d,"user":"%s","startedAt":"%s","detail":"%s"}\n' \
    "$mode" "$$" "${USER:-unknown}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${detail//\"/\'}" > "$LOCK_INFO"
}

append_history() {
  umask 077
  python3 - "$HISTORY_FILE" "$@" <<'PY'
import json, sys, datetime
hist = sys.argv[1]
kvs = sys.argv[2:]
rec = {"ts": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
for kv in kvs:
    k, v = kv.split("=", 1)
    if v in ("true", "false"):
        rec[k] = (v == "true")
    elif k == "dirtyFiles":
        rec[k] = int(v)
    elif k == "services":
        rec[k] = [s for s in v.split() if s]
    else:
        rec[k] = v
with open(hist, "a", encoding="utf-8") as fh:
    fh.write(json.dumps(rec, sort_keys=True) + "\n")
PY
  chmod 600 "$HISTORY_FILE" 2>/dev/null || true
}

usage() {
  cat <<'USAGE'
Usage:
  deploy-vps.sh status
  deploy-vps.sh check-inference [options...]
  deploy-vps.sh bench-lock [--wait <sec>] [--reason <text>] -- <cmd...>
  deploy-vps.sh deploy --image <tag> --expected-current <tag|id> --expected-image-id <sha256:...> \
    --source-rev <rev> --dirty <0|1> [--dirty-files <n>] [--allow-dirty] \
    [--services "app worker"] [--notes <text>] [--skip-idle] [--wait <sec>]
  deploy-vps.sh rollback --backup <override-file> --expected-current <tag|id> \
    [--services "app worker"] [--notes <text>] [--wait <sec>]
USAGE
}

check_idle() {
  local max_tries=18
  local i q c p
  for i in $(seq 1 "$max_tries"); do
    q=$("$DOCKER_BIN" exec inframind-worker-1 node -e 'fetch("http://127.0.0.1:3002/metrics").then(async r=>{const j=await r.json();console.log(j.worker.activeJobs+j.queue.waiting+j.queue.active+j.queue.delayed)},()=>console.log("err"))' 2>/dev/null || echo "err")
    c=$("$DOCKER_BIN" stats --no-stream --format '{{.CPUPerc}}' inframind-ollama-1 2>/dev/null | tr -d '%' || echo "100")
    p=$("$DOCKER_BIN" logs --since 30s inframind-app-1 2>&1 | grep http_request | grep -vc '"method":"GET"' || true)
    echo "idle_check[$i/$max_tries]: queue_jobs=$q ollama_cpu=${c}% recent_writes_30s=$p"
    if [ "$q" = "0" ] && awk "BEGIN{exit !($c<5)}" && [ "$p" = "0" ]; then
      return 0
    fi
    sleep 5
  done
  echo "ABORT: Live site is busy (queue_jobs=$q ollama_cpu=${c}% recent_writes_30s=$p)." >&2
  return 1
}

preview_and_apply_override() {
  local target_override="$1"
  local new_image="$2"
  local services_str="$3"
  local tmp_preview
  tmp_preview=$(mktemp "${target_override}.preview.XXXXXX")
  python3 - "$target_override" "$new_image" "$services_str" > "$tmp_preview" <<'PY'
import re, sys
path, new_img, svcs_raw = sys.argv[1:4]
svcs = set(svcs_raw.split())
out = []
svc = None
changed = 0
for line in open(path, encoding="utf-8").read().split("\n"):
    m = re.match(r"^  ([\w-]+):\s*$", line)
    if m:
        svc = m.group(1)
    if svc in svcs and re.match(r"^    image:\s*", line):
        line = re.sub(r"(image:\s*).*", lambda mm: mm.group(1) + '"' + new_img + '"', line)
        changed += 1
    out.append(line)
expected = len(svcs)
if changed != expected:
    sys.stderr.write(f"ERROR: Expected to update {expected} image lines for {sorted(svcs)}, matched {changed}.\n")
    sys.exit(1)
sys.stdout.write("\n".join(out))
PY
  local n_changed n_non_image
  n_changed=$(diff "$target_override" "$tmp_preview" | grep -c '^>' || true)
  n_non_image=$(diff "$target_override" "$tmp_preview" | grep '^>' | grep -vc 'image:' || true)
  local expected_count
  expected_count=$(wc -w <<< "$services_str" | tr -d ' ')
  if [ "$n_changed" -ne "$expected_count" ] || [ "$n_non_image" -ne 0 ]; then
    rm -f "$tmp_preview"
    echo "ABORT: Override preview changed $n_changed lines ($n_non_image non-image); expected exactly $expected_count image lines." >&2
    return 1
  fi
  chmod 600 "$tmp_preview"
  mv "$tmp_preview" "$target_override"
}

# Stop before changing anything when disk is short. Cleanup stays a separate, reviewed step, so
# low disk never deletes a rollback image.
check_disk() {
  local free pct
  free=$("$DF_BIN" -Pm "$DEPLOY_DIR" | awk 'NR==2{print $4}')
  pct=$("$DF_BIN" -Pm "$DEPLOY_DIR" | awk 'NR==2{gsub(/%/,"",$5); print $5}')
  if [ "$free" -lt "$DEPLOY_MIN_FREE_MIB" ]; then
    echo "ABORT: Only ${free} MiB free (${pct}% used); deployment needs $DEPLOY_MIN_FREE_MIB MiB." >&2
    return 1
  fi
  [ "$pct" -lt 80 ] || echo "WARN: Disk is ${pct}% used (${free} MiB free). Review deploy/cleanup-inframind-images.sh." >&2
}

verify_runtime() {
  local expected_tag="$1"
  local services_str="$2"
  local svc live_tag restarts oom
  for svc in $services_str; do
    local cname="${PROJECT_NAME}-${svc}-1"
    live_tag=$("$DOCKER_BIN" inspect -f '{{.Config.Image}}' "$cname")
    restarts=$("$DOCKER_BIN" inspect -f '{{.RestartCount}}' "$cname")
    oom=$("$DOCKER_BIN" inspect -f '{{.State.OOMKilled}}' "$cname")
    if [ "$live_tag" != "$expected_tag" ]; then
      echo "ABORT: Post-deploy $cname image mismatch: got '$live_tag', expected '$expected_tag'." >&2
      return 1
    fi
    if [ "$restarts" != "0" ] || [ "$oom" != "false" ]; then
      echo "ABORT: Post-deploy $cname unhealthy: restarts=$restarts oom=$oom." >&2
      return 1
    fi
  done
  "$CURL_BIN" -fsS --max-time 5 "$HEALTHZ_URL" >/dev/null || return 1
  "$CURL_BIN" -fsS --max-time 5 "$READYZ_URL" >/dev/null
}

CMD="${1:-}"
[ -z "$CMD" ] && { usage >&2; exit 2; }
shift

case "$CMD" in
  status)
    echo "=== Lock ($LOCK_FILE) ==="
    if [ -f "$LOCK_FILE" ] && ! flock -n "$LOCK_FILE" true 2>/dev/null; then
      echo "LOCKED: $(cat "$LOCK_INFO" 2>/dev/null || echo unknown)"
    else
      echo "UNLOCKED"
    fi
    echo "=== Live Containers ==="
    "$DOCKER_BIN" ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}' | grep -E "NAMES|${PROJECT_NAME}-" || true
    echo "=== Inference Isolation ==="
    "$ISOLATION_SCRIPT" --docker "$DOCKER_BIN" || true
    echo "=== Recent History ($HISTORY_FILE) ==="
    [ -f "$HISTORY_FILE" ] && tail -n 10 "$HISTORY_FILE" || echo "(none yet)"
    ;;

  check-inference)
    "$ISOLATION_SCRIPT" --docker "$DOCKER_BIN" "$@"
    ;;

  bench-lock)
    REASON="benchmark"
    while [ $# -gt 0 ]; do
      case "$1" in
        --wait) LOCK_WAIT_SECONDS="$2"; shift 2 ;;
        --reason) REASON="$2"; shift 2 ;;
        --) shift; break ;;
        *) echo "ERROR: Unknown bench-lock option: $1 (use -- before command)" >&2; exit 2 ;;
      esac
    done
    [ $# -gt 0 ] || { echo "ERROR: bench-lock requires a command after --" >&2; exit 2; }
    acquire_lock "bench" "$REASON"
    echo "Acquired exclusive lock for bench: $REASON"
    "$@"
    ;;

  deploy)
    IMAGE=""
    EXPECTED_CURRENT=""
    EXPECTED_IMAGE_ID=""
    SOURCE_REV=""
    DIRTY=""
    DIRTY_FILES=0
    ALLOW_DIRTY=0
    SERVICES="app worker"
    NOTES=""
    SKIP_IDLE=0
    while [ $# -gt 0 ]; do
      case "$1" in
        --image) IMAGE="$2"; shift 2 ;;
        --expected-current) EXPECTED_CURRENT="$2"; shift 2 ;;
        --expected-image-id) EXPECTED_IMAGE_ID="$2"; shift 2 ;;
        --source-rev) SOURCE_REV="$2"; shift 2 ;;
        --dirty) DIRTY="$2"; shift 2 ;;
        --dirty-files) DIRTY_FILES="$2"; shift 2 ;;
        --allow-dirty) ALLOW_DIRTY=1; shift ;;
        --services) SERVICES="$2"; shift 2 ;;
        --notes) NOTES="$2"; shift 2 ;;
        --skip-idle) SKIP_IDLE=1; shift ;;
        --wait) LOCK_WAIT_SECONDS="$2"; shift 2 ;;
        *) echo "ERROR: Unknown deploy option: $1" >&2; exit 2 ;;
      esac
    done
    for req in IMAGE EXPECTED_CURRENT EXPECTED_IMAGE_ID SOURCE_REV DIRTY; do
      [ -n "${!req}" ] || { echo "ERROR: --${req,,} is required." >&2; exit 2; }
    done
    if [ "$DIRTY" != "0" ] && [ "$DIRTY" != "1" ]; then
      echo "ERROR: --dirty must be 0 or 1." >&2; exit 2
    fi
    DIRTY_BOOL=$([ "$DIRTY" = "1" ] && echo true || echo false)
    if [ "$DIRTY" = "1" ] && [ "$ALLOW_DIRTY" -ne 1 ]; then
      echo "ABORT: Dirty working-tree build detected ($DIRTY_FILES changed/untracked files). Pass --allow-dirty only after explicit review." >&2
      exit 3
    fi

    acquire_lock "deploy" "target=$IMAGE rev=$SOURCE_REV"
    check_disk || exit 8

    # 1. Inference isolation preflight before any mutation.
    "$ISOLATION_SCRIPT" --docker "$DOCKER_BIN"

    # 2. Verify live production matches expected version (guards against concurrent release drift).
    FIRST_SVC=$(awk '{print $1}' <<< "$SERVICES")
    PREV_IMAGE=$("$DOCKER_BIN" inspect -f '{{.Config.Image}}' "${PROJECT_NAME}-${FIRST_SVC}-1")
    PREV_IMAGE_ID=$("$DOCKER_BIN" inspect -f '{{.Image}}' "${PROJECT_NAME}-${FIRST_SVC}-1")
    if [ "$PREV_IMAGE" != "$EXPECTED_CURRENT" ] && [ "$PREV_IMAGE_ID" != "$EXPECTED_CURRENT" ]; then
      echo "ABORT: Live ${PROJECT_NAME}-${FIRST_SVC}-1 is '$PREV_IMAGE' ($PREV_IMAGE_ID), not expected '$EXPECTED_CURRENT'." >&2
      append_history "action=deploy" "status=aborted_version_mismatch" "operator=${USER:-unknown}" \
        "sourceRev=$SOURCE_REV" "dirty=$DIRTY_BOOL" "dirtyFiles=$DIRTY_FILES" \
        "previousImage=$PREV_IMAGE" "previousImageId=$PREV_IMAGE_ID" \
        "image=$IMAGE" "imageId=$EXPECTED_IMAGE_ID" "services=$SERVICES" "notes=$NOTES"
      exit 4
    fi

    # 3. Verify target image digest and architecture.
    ACTUAL_ID=$("$DOCKER_BIN" image inspect -f '{{.Id}}' "$IMAGE")
    ACTUAL_ARCH=$("$DOCKER_BIN" image inspect -f '{{.Architecture}}' "$IMAGE")
    if [ "$ACTUAL_ID" != "$EXPECTED_IMAGE_ID" ]; then
      echo "ABORT: Image '$IMAGE' ID '$ACTUAL_ID' != expected '$EXPECTED_IMAGE_ID'." >&2
      exit 5
    fi
    if [ "$ACTUAL_ARCH" != "arm64" ]; then
      echo "ABORT: Image '$IMAGE' architecture '$ACTUAL_ARCH' != arm64." >&2
      exit 5
    fi

    # 4. Check live idleness unless explicitly bypassed.
    if [ "$SKIP_IDLE" -ne 1 ]; then
      check_idle
    fi

    # 5. Backup current override and atomically update only target image lines.
    BACKUP_FILE="${OVERRIDE_FILE}.bak-pre-$(date -u +%Y%m%dT%H%M%SZ)"
    # Two releases in the same second must not overwrite each other's rollback copy.
    if [[ -e "$BACKUP_FILE" ]]; then BACKUP_FILE="${BACKUP_FILE}-$$"; fi
    cp -p "$OVERRIDE_FILE" "$BACKUP_FILE"
    chmod 600 "$BACKUP_FILE"
    preview_and_apply_override "$OVERRIDE_FILE" "$IMAGE" "$SERVICES"

    # 6. Validate rendered Compose config quietly (never print expanded secrets).
    if ! "$DOCKER_BIN" compose --project-name "$PROJECT_NAME" --env-file "$ENV_FILE" \
      -f "$BASE_COMPOSE" -f "$OVERRIDE_FILE" config -q; then
      cp -p "$BACKUP_FILE" "$OVERRIDE_FILE"
      echo "ABORT: Compose config validation failed; restored $BACKUP_FILE." >&2
      append_history "action=deploy" "status=failed_config" "operator=${USER:-unknown}" \
        "sourceRev=$SOURCE_REV" "dirty=$DIRTY_BOOL" "dirtyFiles=$DIRTY_FILES" \
        "previousImage=$PREV_IMAGE" "previousImageId=$PREV_IMAGE_ID" \
        "image=$IMAGE" "imageId=$ACTUAL_ID" "backupFile=$BACKUP_FILE" "services=$SERVICES" "notes=$NOTES"
      exit 6
    fi

    # 7. Recreate only requested services; never touch mongo/ollama/redis/gateway unless specified.
    # shellcheck disable=SC2086
    if ! "$DOCKER_BIN" compose --project-name "$PROJECT_NAME" --env-file "$ENV_FILE" \
      -f "$BASE_COMPOSE" -f "$OVERRIDE_FILE" \
      up -d --no-deps --no-build --pull never --wait --wait-timeout 90 $SERVICES; then
      append_history "action=deploy" "status=failed_up" "operator=${USER:-unknown}" \
        "sourceRev=$SOURCE_REV" "dirty=$DIRTY_BOOL" "dirtyFiles=$DIRTY_FILES" \
        "previousImage=$PREV_IMAGE" "previousImageId=$PREV_IMAGE_ID" \
        "image=$IMAGE" "imageId=$ACTUAL_ID" "backupFile=$BACKUP_FILE" "services=$SERVICES" "notes=$NOTES"
      echo "ABORT: docker compose up failed. Backup preserved at $BACKUP_FILE" >&2
      exit 7
    fi

    # 8. Post-deploy health and isolation checks.
    if ! (set -e; verify_runtime "$IMAGE" "$SERVICES") || ! "$ISOLATION_SCRIPT" --docker "$DOCKER_BIN"; then
      append_history "action=deploy" "status=failed_verify" "operator=${USER:-unknown}" \
        "sourceRev=$SOURCE_REV" "dirty=$DIRTY_BOOL" "dirtyFiles=$DIRTY_FILES" \
        "previousImage=$PREV_IMAGE" "previousImageId=$PREV_IMAGE_ID" \
        "image=$IMAGE" "imageId=$ACTUAL_ID" "backupFile=$BACKUP_FILE" "services=$SERVICES" "notes=$NOTES"
      echo "ABORT: The new release failed its checks. Roll back with: deploy-vps.sh rollback --backup $BACKUP_FILE --expected-current $IMAGE" >&2
      exit 9
    fi

    append_history "action=deploy" "status=deployed" "operator=${USER:-unknown}" \
      "sourceRev=$SOURCE_REV" "dirty=$DIRTY_BOOL" "dirtyFiles=$DIRTY_FILES" \
      "previousImage=$PREV_IMAGE" "previousImageId=$PREV_IMAGE_ID" \
      "image=$IMAGE" "imageId=$ACTUAL_ID" "backupFile=$BACKUP_FILE" "services=$SERVICES" "notes=$NOTES"
    echo "DEPLOYED: $IMAGE ($ACTUAL_ID) | backup=$BACKUP_FILE | history=$HISTORY_FILE"
    ;;

  rollback)
    BACKUP_FILE=""
    EXPECTED_CURRENT=""
    SERVICES="app worker"
    NOTES=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --backup) BACKUP_FILE="$2"; shift 2 ;;
        --expected-current) EXPECTED_CURRENT="$2"; shift 2 ;;
        --services) SERVICES="$2"; shift 2 ;;
        --notes) NOTES="$2"; shift 2 ;;
        --wait) LOCK_WAIT_SECONDS="$2"; shift 2 ;;
        *) echo "ERROR: Unknown rollback option: $1" >&2; exit 2 ;;
      esac
    done
    [ -f "$BACKUP_FILE" ] || { echo "ERROR: Backup file not found: $BACKUP_FILE" >&2; exit 2; }
    [ -n "$EXPECTED_CURRENT" ] || { echo "ERROR: --expected-current is required." >&2; exit 2; }

    acquire_lock "rollback" "backup=$BACKUP_FILE"
    "$ISOLATION_SCRIPT" --docker "$DOCKER_BIN"

    FIRST_SVC=$(awk '{print $1}' <<< "$SERVICES")
    PREV_IMAGE=$("$DOCKER_BIN" inspect -f '{{.Config.Image}}' "${PROJECT_NAME}-${FIRST_SVC}-1")
    PREV_IMAGE_ID=$("$DOCKER_BIN" inspect -f '{{.Image}}' "${PROJECT_NAME}-${FIRST_SVC}-1")
    if [ "$PREV_IMAGE" != "$EXPECTED_CURRENT" ] && [ "$PREV_IMAGE_ID" != "$EXPECTED_CURRENT" ]; then
      echo "ABORT: Live ${PROJECT_NAME}-${FIRST_SVC}-1 is '$PREV_IMAGE' ($PREV_IMAGE_ID), not expected '$EXPECTED_CURRENT'." >&2
      exit 4
    fi

    SAVED_CURRENT="${OVERRIDE_FILE}.bak-pre-rollback-$(date -u +%Y%m%dT%H%M%SZ)"
    if [[ -e "$SAVED_CURRENT" ]]; then SAVED_CURRENT="${SAVED_CURRENT}-$$"; fi
    cp -p "$OVERRIDE_FILE" "$SAVED_CURRENT"
    chmod 600 "$SAVED_CURRENT"
    cp -p "$BACKUP_FILE" "$OVERRIDE_FILE"
    "$DOCKER_BIN" compose --project-name "$PROJECT_NAME" --env-file "$ENV_FILE" \
      -f "$BASE_COMPOSE" -f "$OVERRIDE_FILE" config -q
    # shellcheck disable=SC2086
    "$DOCKER_BIN" compose --project-name "$PROJECT_NAME" --env-file "$ENV_FILE" \
      -f "$BASE_COMPOSE" -f "$OVERRIDE_FILE" \
      up -d --no-deps --no-build --pull never --wait --wait-timeout 90 $SERVICES

    TARGET_IMAGE=$("$DOCKER_BIN" inspect -f '{{.Config.Image}}' "${PROJECT_NAME}-${FIRST_SVC}-1")
    TARGET_IMAGE_ID=$("$DOCKER_BIN" inspect -f '{{.Image}}' "${PROJECT_NAME}-${FIRST_SVC}-1")
    verify_runtime "$TARGET_IMAGE" "$SERVICES"
    "$ISOLATION_SCRIPT" --docker "$DOCKER_BIN"
    append_history "action=rollback" "status=rolled_back" "operator=${USER:-unknown}" \
      "previousImage=$PREV_IMAGE" "previousImageId=$PREV_IMAGE_ID" \
      "image=$TARGET_IMAGE" "imageId=$TARGET_IMAGE_ID" "backupFile=$BACKUP_FILE" \
      "savedCurrent=$SAVED_CURRENT" "services=$SERVICES" "notes=$NOTES"
    echo "ROLLED_BACK: $TARGET_IMAGE ($TARGET_IMAGE_ID) | pre_rollback_backup=$SAVED_CURRENT"
    ;;

  -h|--help|help)
    usage
    ;;

  *)
    echo "ERROR: Unknown command: $CMD" >&2
    usage >&2
    exit 2
    ;;
esac
