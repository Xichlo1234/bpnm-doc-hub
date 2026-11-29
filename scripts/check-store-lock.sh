#!/usr/bin/env bash
# Exercise the production Hono middleware in workerd with a disposable local D1 database.
set -euo pipefail
scratch=$(mktemp -d)
wrangler=(node node_modules/wrangler/bin/wrangler.js)
"${wrangler[@]}" d1 migrations apply DB --local --persist-to "$scratch/state" >/dev/null
"${wrangler[@]}" dev --local --ip 127.0.0.1 --port 8977 \
  --persist-to "$scratch/state" >"$scratch/worker.log" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" || true
  cat "$scratch/worker.log"
}
trap cleanup EXIT
base=http://127.0.0.1:8977
curl -fsS --retry 20 --retry-delay 1 --retry-connrefused --max-time 15 "$base/api/health" | jq -e '.status == "ok"'
curl -fsS --max-time 15 "$base/api/health" > "$scratch/first.json" &
first=$!
curl -fsS --max-time 15 "$base/api/health" | jq -e '.status == "ok"'
wait "$first"
jq -e '.status == "ok"' "$scratch/first.json"
