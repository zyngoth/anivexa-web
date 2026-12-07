#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_PORT="${ANIVEXA_API_PORT:-4000}"
PROXY_PORT="${PORT:-4001}"

export PORT="$PROXY_PORT"
export ANIVEXA_ORIGIN="${ANIVEXA_ORIGIN:-http://127.0.0.1:${API_PORT}}"

echo "Starting Anivexa API on port ${API_PORT} (cache disabled)..."
(
  cd "$ROOT/server/anivexa"
  exec env PORT="$API_PORT" CACHE_ENABLED=false node server.js
) &
API_PID=$!

echo "Starting Anivexa Web proxy on port ${PROXY_PORT}..."
node "$ROOT/server/proxy.js" &
PROXY_PID=$!

cleanup() {
  trap - SIGINT SIGTERM EXIT
  kill "$PROXY_PID" 2>/dev/null || true
  kill "$API_PID" 2>/dev/null || true
  wait "$PROXY_PID" 2>/dev/null || true
  wait "$API_PID" 2>/dev/null || true
}

trap cleanup SIGINT SIGTERM EXIT

wait -n "$API_PID" "$PROXY_PID" || true
cleanup
