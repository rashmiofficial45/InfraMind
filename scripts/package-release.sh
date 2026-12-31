#!/usr/bin/env bash
set -euo pipefail

# Deterministic release packager for InfraMind.
# - Does NOT discard or modify uncommitted working-tree changes.
# - Records Git HEAD, dirty status, dirty file count, and SHA-256 manifest.
# - Emits source tarball, manifest.sha256, and release-meta.json into <out-dir>.

OUT_DIR="${1:-}"
RELEASE_LABEL="${2:-rc}"
[ -n "$OUT_DIR" ] || { echo "Usage: $0 <out-dir> [release-label]" >&2; exit 2; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$OUT_DIR"

python3 - "$REPO_ROOT" "$OUT_DIR" "$RELEASE_LABEL" <<'PY'
import datetime, hashlib, json, os, pathlib, subprocess, sys, tarfile

repo = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2]).resolve()
label = sys.argv[3]

include_files = [
    ".dockerignore",
    "Dockerfile",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "tsconfig.server.json",
    "vite.config.js",
    "compose.yaml",
    "deploy/compose.oracle-4b.yaml",
    "deploy/deploy-vps.sh",
    "deploy/check-inference-isolation.sh",
    "deploy/backup-inframind.sh",
    "deploy/decrypt-backup.sh",
    "deploy/restore-drill.sh",
    "deploy/check-health.sh",
    "deploy/drills/failure-drill.py",
    "deploy/cleanup-inframind-images.sh",
    "deploy/inframind-backup.service",
    "deploy/inframind-backup.timer",
    "deploy/inframind-health.service",
    "deploy/inframind-health.timer",
    "deploy/init-mongo.js",
]
include_dirs = ["client", "server", "shared", "gateway", "worker"]

paths = []
for rel in include_files:
    p = repo / rel
    if not p.is_file():
        raise SystemExit(f"ERROR: Required release file missing: {rel}")
    paths.append(rel)

for d in include_dirs:
    base = repo / d
    if not base.is_dir():
        raise SystemExit(f"ERROR: Required release directory missing: {d}")
    for p in base.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(repo).as_posix()
        if "/node_modules/" in f"/{rel}/" or "/dist/" in f"/{rel}/" or p.name == ".DS_Store":
            continue
        paths.append(rel)

paths = sorted(set(paths))
manifest_lines = []
for rel in paths:
    digest = hashlib.sha256((repo / rel).read_bytes()).hexdigest()
    manifest_lines.append(f"{digest}  {rel}")
manifest_text = "\n".join(manifest_lines) + "\n"
manifest_path = out / "manifest.sha256"
manifest_path.write_text(manifest_text, encoding="utf-8")
manifest_sha = hashlib.sha256(manifest_text.encode("utf-8")).hexdigest()
short_sha = manifest_sha[:12]

tar_path = out / f"source-{label}-{short_sha}.tar"
with tarfile.open(tar_path, "w") as tf:
    for rel in paths:
        data = (repo / rel).read_bytes()
        info = tarfile.TarInfo(name=rel)
        info.size = len(data)
        info.mtime = 0
        info.uid = 0
        info.gid = 0
        info.uname = ""
        info.gname = ""
        info.mode = 0o755 if rel.endswith(".sh") else 0o644
        import io
        tf.addfile(info, io.BytesIO(data))

git_rev = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
git_status = subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"], text=True)
dirty_files = [l for l in git_status.splitlines() if l.strip()]
dirty = len(dirty_files) > 0

tag = f"inframind-app:3.1.3-{label}-{short_sha}"
meta = {
    "tag": tag,
    "label": label,
    "gitHead": git_rev,
    "dirty": dirty,
    "dirtyFiles": len(dirty_files),
    "manifestSha256": manifest_sha,
    "shortSha": short_sha,
    "tarPath": str(tar_path),
    "tarSha256": hashlib.sha256(tar_path.read_bytes()).hexdigest(),
    "fileCount": len(paths),
    "packagedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}
(out / "release-meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
print(json.dumps(meta, indent=2))
PY
