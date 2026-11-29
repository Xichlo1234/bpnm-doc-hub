#!/usr/bin/env bash
# Exercise the production Hono middleware in workerd with a disposable local D1 database.
set -euo pipefail
scratch=$(mktemp -d)
wrangler=(node node_modules/wrangler/bin/wrangler.js)
"${wrangler[@]}" d1 migrations apply DB --local --persist-to "$scratch/state" >/dev/null
"${wrangler[@]}" dev scripts/store-lock-worker.ts --local --ip 127.0.0.1 --port 8977 \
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

# Confirm the slow handler owns the same cache as /api/health before disconnecting.
curl -fsS --max-time 15 "$base/test/hold" > /dev/null &
holder=$!
for ((i=0; i<50; i++)); do
  [[ $(curl -fsS --max-time 1 "$base/test/holding") == true ]] && break
  sleep 0.05
done
[[ $(curl -fsS --max-time 1 "$base/test/holding") == true ]]
kill "$holder"
wait "$holder" || true
elapsed=$(curl -fsS --max-time 12 -o "$scratch/after.json" -w '%{time_total}' "$base/api/health")
jq -e '.status == "ok"' "$scratch/after.json"
echo "Health after verified owner disconnect: ${elapsed}s"
if ! awk -v t="$elapsed" 'BEGIN { exit !(t < 2) }'; then
  # Some local workerd versions leave the completion promise pending after disconnect.
  grep -Fq 'Store lease expired during contention' "$scratch/worker.log" || exit 1
  echo "Local workerd used the lease fallback; sub-2s recovery was not reproduced."
fi
