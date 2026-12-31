#!/usr/bin/env bash
set -euo pipefail

# Preflight verification for InfraMind's inference network isolation.
# NOTE: Docker network inspection verifies current topology only; it is NOT
# a kernel-enforced global scheduler against privileged Docker operators.
# Always pair with deploy/deploy-vps.sh (shared flock) and the single
# authoritative inframind-gateway-1 process (GATEWAY_MAX_CONCURRENCY=1).

DOCKER_BIN="${DOCKER_BIN:-docker}"
NETWORK_NAME="${INFERENCE_NET:-inframind_inference_net}"
OLLAMA_NAME="${OLLAMA_CONTAINER:-inframind-ollama-1}"
GATEWAY_NAME="${GATEWAY_CONTAINER:-inframind-gateway-1}"
APP_NAME="${APP_CONTAINER:-inframind-app-1}"
WORKER_NAME="${WORKER_CONTAINER:-inframind-worker-1}"
EXPECTED_OLLAMA_URL="${EXPECTED_OLLAMA_URL:-http://gateway:11435}"
EXCLUSIVE_WINDOW=0
ALLOW_CLIENTS=()
JSON_OUT=0

usage() {
  cat <<'USAGE'
Usage: check-inference-isolation.sh [options]

Options:
  --network <name>         Inference bridge name (default: inframind_inference_net)
  --ollama <name>          Ollama container name (default: inframind-ollama-1)
  --gateway <name>         Authoritative gateway name (default: inframind-gateway-1)
  --app <name>             App container name (default: inframind-app-1)
  --worker <name>          Worker container name (default: inframind-worker-1)
  --allow-client <name>    Permit an extra client (REQUIRES --exclusive-window)
  --exclusive-window       Acknowledge coordinated exclusive inference window
  --docker <bin>           Docker command override (for tests)
  --json                   Emit JSON summary on stdout
  -h, --help               Show this help
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --network) NETWORK_NAME="$2"; shift 2 ;;
    --ollama) OLLAMA_NAME="$2"; shift 2 ;;
    --gateway) GATEWAY_NAME="$2"; shift 2 ;;
    --app) APP_NAME="$2"; shift 2 ;;
    --worker) WORKER_NAME="$2"; shift 2 ;;
    --allow-client) ALLOW_CLIENTS+=("$2"); shift 2 ;;
    --exclusive-window) EXCLUSIVE_WINDOW=1; shift ;;
    --docker) DOCKER_BIN="$2"; shift 2 ;;
    --json) JSON_OUT=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "${#ALLOW_CLIENTS[@]}" -gt 0 ] && [ "$EXCLUSIVE_WINDOW" -ne 1 ]; then
  echo "ERROR: --allow-client requires --exclusive-window for coordinated inference access." >&2
  exit 2
fi

ALLOWED=("$OLLAMA_NAME" "$GATEWAY_NAME")
if [ "${#ALLOW_CLIENTS[@]}" -gt 0 ]; then
  ALLOWED+=("${ALLOW_CLIENTS[@]}")
fi

is_allowed() {
  local needle="$1"
  local item
  for item in "${ALLOWED[@]}"; do
    [ "$item" = "$needle" ] && return 0
  done
  return 1
}

ERRORS=()
MEMBERS=()

if ! NET_RAW=$("$DOCKER_BIN" network inspect "$NETWORK_NAME" --format '{{range .Containers}}{{.Name}}{{"\n"}}{{end}}' 2>/dev/null); then
  echo "ERROR: Could not inspect network '$NETWORK_NAME'." >&2
  exit 1
fi

while IFS= read -r line; do
  [ -z "$line" ] && continue
  MEMBERS+=("$line")
  if ! is_allowed "$line"; then
    ERRORS+=("unexpected_inference_client:$line")
  fi
done <<< "$NET_RAW"

has_member() {
  local needle="$1"
  local item
  for item in "${MEMBERS[@]}"; do
    [ "$item" = "$needle" ] && return 0
  done
  return 1
}

if ! has_member "$OLLAMA_NAME"; then
  ERRORS+=("missing_ollama:$OLLAMA_NAME")
fi
if ! has_member "$GATEWAY_NAME"; then
  ERRORS+=("missing_gateway:$GATEWAY_NAME")
fi

# Verify Ollama publishes zero host ports.
OLLAMA_PORTS=$("$DOCKER_BIN" inspect "$OLLAMA_NAME" --format '{{range $p, $bindings := .NetworkSettings.Ports}}{{if $bindings}}{{$p}}={{json $bindings}} {{end}}{{end}}' 2>/dev/null || echo "INSPECT_ERROR")
if [ "$OLLAMA_PORTS" = "INSPECT_ERROR" ]; then
  ERRORS+=("ollama_inspect_failed:$OLLAMA_NAME")
elif [ -n "${OLLAMA_PORTS// /}" ]; then
  ERRORS+=("ollama_published_ports:$OLLAMA_PORTS")
fi

# Verify app & worker are not on inference_net and point exclusively to the gateway URL.
for svc in "$APP_NAME" "$WORKER_NAME"; do
  if has_member "$svc"; then
    ERRORS+=("bypass_network_attached:$svc")
  fi
  SVC_URL=$("$DOCKER_BIN" inspect "$svc" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^OLLAMA_URL=//p' | head -n 1 || echo "INSPECT_ERROR")
  if [ "$SVC_URL" = "INSPECT_ERROR" ]; then
    ERRORS+=("service_inspect_failed:$svc")
  elif [ -n "$SVC_URL" ] && [ "$SVC_URL" != "$EXPECTED_OLLAMA_URL" ]; then
    ERRORS+=("unexpected_ollama_url:$svc=$SVC_URL")
  fi
done

if [ "$JSON_OUT" -eq 1 ]; then
  python3 - "$NETWORK_NAME" "$EXCLUSIVE_WINDOW" "${MEMBERS[*]-}" "${ERRORS[*]-}" <<'PY'
import json, sys
net, excl, members, errors = sys.argv[1:5]
print(json.dumps({
    "ok": not errors,
    "network": net,
    "exclusiveWindow": excl == "1",
    "members": [m for m in members.split(" ") if m],
    "errors": [e for e in errors.split(" ") if e],
}))
PY
else
  echo "inference_net=$NETWORK_NAME members=[${MEMBERS[*]-}] exclusive_window=$EXCLUSIVE_WINDOW"
  if [ "${#ERRORS[@]}" -gt 0 ]; then
    printf 'FAIL: %s\n' "${ERRORS[@]}" >&2
  else
    echo "PASS: inference isolation verified (only approved endpoints attached; no published Ollama ports; app/worker routed through gateway)"
  fi
fi

[ "${#ERRORS[@]}" -eq 0 ]
