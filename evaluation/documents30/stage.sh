# Run in an isolated, disposable Oracle staging directory only.
set -eu
d(){ sudo -n docker "$@"; }
app=$(d inspect -f '{{.Image}}' inframind-app-1)
mongo=$(d inspect -f '{{.Image}}' inframind-mongo-1)
test "$(awk '/MemAvailable/{print $2}' /proc/meminfo)" -gt 3000000
d run -d --rm --pull=never --name im30-eval --read-only --cap-drop ALL --security-opt no-new-privileges --memory 640m --cpus .5 --network inframind_app_net -e OLLAMA_URL=http://inframind-ollama-1:11434 -v "$PWD/dist-server:/app/dist-server:ro" -v "$PWD/evaluation/documents30:/app/lab:ro" -v "$PWD/pdf:/pdf:ro" -w /app "$app" node -e 'setTimeout(()=>{},14400000)' >/dev/null
d run -d --rm --pull=never --name im30-db --network container:im30-eval --memory 768m --cpus .4 --tmpfs /data/db:rw,size=450m --tmpfs /data/configdb:rw,size=8m "$mongo" mongod --bind_ip 127.0.0.1 --port 27930 --wiredTigerCacheSizeGB .25 >/dev/null
