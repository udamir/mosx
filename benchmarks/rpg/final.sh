#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
output="${1:-$(mktemp -d)}"
mkdir -p "$output"
output="$(cd "$output" && pwd)"
npm run build
for scenario in fps rpg arcade racing; do
  delay=0
  if [[ "$scenario" == rpg ]]; then delay=6; fi
  node benchmarks/rpg/run.mjs "$scenario" --verify --warmup 0 --ticks 96 --prepare-delay "$delay" \
    >"$output/$scenario-verify.json"
done
node benchmarks/rpg/run.mjs racing --warmup 48 --ticks 120 --rounds 5 \
  --variant mosx-tick --variant mosx-tick >"$output/aa.json"
for scenario in fps rpg arcade racing; do
  delay=0
  if [[ "$scenario" == rpg ]]; then delay=6; fi
  node benchmarks/rpg/run.mjs "$scenario" --warmup 48 --ticks 120 --rounds 5 --alloc --prepare-delay "$delay" \
    >"$output/$scenario.json"
done
if [[ -n "${BOARDGAME_IO:-}" ]]; then
  node benchmarks/boardgame/compare.mjs >"$output/boardgame.json"
fi
printf '%s\n' "$output"
