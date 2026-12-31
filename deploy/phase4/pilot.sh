#!/bin/bash
# Operator runs on the VPS only after separate approval. No network or volume creation.
set -euo pipefail
cd /run/inframind-rc4
stage(){ sudo -n docker compose --env-file stage.env -p inframind-rc4 -f stage.yaml "$@"; }
test "$(stage config --services)" = rc4-app
test -z "$(sudo -n docker ps -aq --filter label=com.docker.compose.project=inframind-rc4)"
test -S sockets/mongo.sock
test -S sockets/inference.sock
test ! -e web/app.sock
test -f approved-rc-id
baseline=sha256:6000ca371ca788110f0481565210dd773838c3aec2fdc9248a12005a8c2f5fe6
test "$(sudo -n docker inspect -f '{{.Image}}' inframind-app-1)" = "$baseline"
case "$1" in
  baseline) expected=$baseline ;;
  candidate) expected=$(cat approved-rc-id) ;;
  *) exit 2 ;;
esac
test "$(sudo -n docker image inspect -f '{{.Id}}' "$(stage config --images)")" = "$expected"
test "$(curl --max-time 2 -fsS --unix-socket sockets/inference.sock http://localhost/gate-ready)" = ready
cleanup(){ stage down --timeout 10; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
stage up -d --no-build --pull never --wait --wait-timeout 45 rc4-app
for ((n=0;n<210;n++)); do
  test "$(curl --max-time 2 -fsS --unix-socket sockets/inference.sock http://localhost/gate-ready)" = ready
  test "$(sudo -n docker inspect -f '{{.State.Health.Status}}' "$(stage ps -q rc4-app)")" = healthy
  sleep 2
done
