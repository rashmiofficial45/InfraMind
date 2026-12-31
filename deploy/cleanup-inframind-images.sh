#!/usr/bin/env bash
set -Eeuo pipefail
# Retention for InfraMind release images. Prints a plan by default and removes nothing.
# To delete, pass --execute with the plan id printed by the reviewed dry run; any change in the
# images, containers or rollback files since then changes the id and stops the run.
# Only tags of inframind-app and inframind-rc*-test are ever considered. Volumes, build cache,
# base images and other applications are out of scope, and removal is never forced.
DOCKER_BIN="${DOCKER_BIN:-docker}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="${INFRAMIND_DEPLOY_DIR:-$SCRIPT_DIR}"
KEEP=3; PLAN_ID=""; PROTECT=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) shift ;;
    --execute) PLAN_ID="${2:?--execute needs the plan id from a dry run}"; shift 2 ;;
    --keep-previous) KEEP="$2"; shift 2 ;;
    --protect) PROTECT+=("$2"); shift 2 ;;
    -h|--help) echo "Usage: cleanup-inframind-images.sh [--keep-previous N] [--protect <tag>]... [--execute <plan-id>]"; exit 0 ;;
    *) echo "ERROR: Unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ "$KEEP" =~ ^[0-9]+$ ]] && [ "$KEEP" -ge 3 ] || { echo "ABORT: Keep at least 3 previous releases." >&2; exit 2; }
OVERRIDE="$DEPLOY_DIR/compose.oracle-4b-optimized.yaml"
[ -f "$OVERRIDE" ] || { echo "ABORT: $OVERRIDE is missing, so live and rollback images cannot be protected." >&2; exit 2; }

plan="$(python3 -I - "$DOCKER_BIN" "$DEPLOY_DIR" "$KEEP" ${PROTECT[@]+"${PROTECT[@]}"} <<'PY'
import hashlib, json, pathlib, re, subprocess, sys
docker, deploy, keep, extra = sys.argv[1], pathlib.Path(sys.argv[2]), int(sys.argv[3]), sys.argv[4:]
run = lambda *a: subprocess.run([docker, *a], check=True, capture_output=True, text=True).stdout
ours = re.compile(r"^(inframind-app|inframind-rc[\w.-]*-test):")
ids = sorted(set(run("images", "-q", "--no-trunc").split()))
images = json.loads(run("image", "inspect", *ids)) if ids else []
by_id = {i["Id"]: i for i in images}
tag_id = {t: i["Id"] for i in images for t in i.get("RepoTags") or []}
reasons = {}
def protect(ref, why):
    iid = ref if ref in by_id else tag_id.get(ref)
    if iid: reasons.setdefault(iid, set()).add(why)
    return bool(iid)
cids = run("ps", "-aq", "--no-trunc").split()
for c in (json.loads(run("inspect", *cids)) if cids else []):
    protect(c["Image"], "used by container " + c["Name"].lstrip("/"))
history = []
hist = deploy / "history.jsonl"
if hist.is_file():
    for line in hist.read_text().splitlines():
        if line.strip():
            r = json.loads(line)
            if r.get("status") in ("deployed", "rolled_back"): history += [r.get("previousImage"), r.get("image")]
# Newest first, distinct images that really ran in production.
seen = []
for ref in reversed([h for h in history if h]):
    iid = tag_id.get(ref)
    if iid and iid not in seen: seen.append(iid)
live = {i for i, w in reasons.items() if any("inframind-app-1" in x for x in w)}
for iid in [i for i in seen if i not in live][:keep]: reasons.setdefault(iid, set()).add("recent production release")
pat = re.compile(r"^\s+image:\s*[\"']?([^\"'\s]+)", re.M)
base = deploy / "compose.oracle-4b-optimized.yaml"
for ref in pat.findall(base.read_text()): protect(ref, "current configuration")
backups = sorted(deploy.glob(base.name + ".bak-pre-*"), key=lambda p: re.search(r"(\d{8}T\d{6}Z)", p.name)[1] if re.search(r"(\d{8}T\d{6}Z)", p.name) else "", reverse=True)
for p in backups[:keep]:
    for ref in pat.findall(p.read_text()): protect(ref, "rollback file " + p.name)
missing = [e for e in extra if not protect(e, "protected by operator")]
if missing: sys.exit(f"ABORT: Protected image not found: {missing}")
kept = {t: sorted(reasons[i["Id"]]) for i in images for t in i.get("RepoTags") or [] if ours.match(t) and i["Id"] in reasons}
if len({tag_id[t] for t in kept}) < 2: sys.exit("ABORT: Fewer than two InfraMind images would remain. Protect a rollback image with --protect.")
remove = sorted(t for i in images for t in i.get("RepoTags") or [] if ours.match(t) and i["Id"] not in reasons)
gone = {tag_id[t] for t in remove}
# An image tagged for another repository stays on disk, so its layers are not reclaimed.
gone = {i for i in gone if all(t in remove for t in by_id[i].get("RepoTags") or [])}
stay = {l for i in images if i["Id"] not in gone for l in i["RootFS"].get("Layers") or []}
sizes = {}
for iid in gone:
    layers = by_id[iid]["RootFS"].get("Layers") or []
    rows = [l.split("|") for l in run("history", "--no-trunc", "--human=false", "--format", "{{.Size}}|{{.CreatedBy}}", iid).splitlines()]
    real = [int(r[0]) for r in reversed(rows) if r[0].isdigit() and int(r[0]) > 0]
    # Empty layers make the two lists differ; fall back to counting only when they line up.
    if len(real) == len(layers): sizes.update(zip(layers, real))
    else:
        unique = [l for l in layers if l not in stay]
        for l, s in zip(reversed(layers), reversed(real)):
            if l in unique: sizes.setdefault(l, s)
freed = sum(s for l, s in sizes.items() if l not in stay)
out = {"keep": kept, "remove": remove, "removeImages": len(gone), "estimatedReclaimableBytes": freed}
out["planId"] = hashlib.sha256(json.dumps({"k": sorted(kept), "r": [(t, tag_id[t]) for t in remove]}).encode()).hexdigest()[:16]
print(json.dumps(out, indent=2))
PY
)"
echo "$plan"
current="$(python3 -c 'import json,sys;print(json.load(sys.stdin)["planId"])' <<< "$plan")"
if [ -z "$PLAN_ID" ]; then echo "DRY_RUN: nothing was removed. planId=$current"; exit 0; fi
[ "$PLAN_ID" = "$current" ] || { echo "ABORT: The plan changed since it was reviewed (now $current)." >&2; exit 4; }
exec 9>"${DEPLOY_LOCK_FILE:-$DEPLOY_DIR/.deploy.lock}"
flock -n 9 || { echo "ABORT: A deployment or benchmark is running." >&2; exit 75; }
failed=0
while IFS= read -r tag; do
  [ -n "$tag" ] || continue
  "$DOCKER_BIN" rmi --no-prune=false "$tag" >/dev/null || { echo "WARN: Kept $tag (Docker refused)." >&2; failed=$((failed + 1)); }
done < <(python3 -c 'import json,sys;print("\n".join(json.load(sys.stdin)["remove"]))' <<< "$plan")
echo "CLEANUP_DONE failed=$failed"
[ "$failed" -eq 0 ]
