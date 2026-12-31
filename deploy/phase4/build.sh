#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$PWD/.local/phase4"
tag=inframind-app:3.1.3-rc4-e286d6cf04e7
test "$(shasum -a256 "$d/source.tar" | cut -d' ' -f1)" = e286d6cf04e72a0be68a790381890769ab6459572baa76b3e1f317c142d39bfc
test "$(shasum -a256 "$d/manifest.sha256" | cut -d' ' -f1)" = e32b2304ae1f0925041bede38060a53b45df4fd387745155ba517f80610d3b5a
tmp=$(mktemp -d)
tar -xf "$d/source.tar" -C "$tmp"
cd "$tmp"
shasum -a256 -c "$d/manifest.sha256" >/dev/null
sed 's|node:22-bookworm-slim|node:22-bookworm-slim@sha256:7711aab0bb9feb387d3485569ee37afd3be7f3570d4d861566dded8a5a75b574|g' Dockerfile > Dockerfile.arm64
shasum -a256 Dockerfile.arm64
docker_rc() { docker --context colima-inframind-rc "$@"; }
docker_rc build --platform linux/arm64 --target runtime -f Dockerfile.arm64 -t "$tag" .
test "$(docker_rc image inspect --format '{{.Os}}/{{.Architecture}} {{.Config.User}}' "$tag")" = 'linux/arm64 node'
docker_rc image inspect --format '{{.Id}} {{.Size}}' "$tag"
docker_rc run --rm --network none --read-only --tmpfs /tmp:size=48m --cap-drop ALL "$tag" node -e '
const fs=require("fs"); if(process.getuid()===0||process.arch!=="arm64"||process.versions.node.split(".")[0]!=="22")process.exit(1);
fs.accessSync("dist/index.html");fs.accessSync("dist-server/server/index.js");fs.writeFileSync("/tmp/ok","ok");
if(!fs.readdirSync("dist/assets").some(s=>s.endsWith(".js")))process.exit(1);
Promise.all(["mongoose","unpdf","express"].map(s=>import(s))).then(()=>console.log(process.version,process.arch,process.getuid()))'
docker_rc save -o "$d/rc4-image.tar" "$tag"
shasum -a256 "$d/rc4-image.tar"
