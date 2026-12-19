# Turn-based state benchmark

Compare boardgame.io 0.50.2 full-state updates and JSON Patch deltas against Mosx `TickJournal`. The benchmark uses boardgame.io's shipped reducer on the server for every variant. The boardgame.io variants use its shipped player-view filter and client reducer. Mosx receives the changed tile ID from the game command and publishes the resulting public state and owner-only hand changes.

From the Mosx repository root, install the competitor in a separate directory and run the turn-based suite.

```sh
bench_deps="$(mktemp -d)"
npm install --prefix "$bench_deps" --ignore-scripts boardgame.io@0.50.2
export BOARDGAME_IO="$bench_deps/node_modules/boardgame.io"
npm run build
node benchmarks/boardgame/compare.mjs > /tmp/mosx-boardgame.json
```

The comparator runs 96 verified moves for each implementation on each board. Five fresh processes per variant measure 160 moves after 80 warm-up moves. `BENCH_ROUNDS` changes the number of timing rounds. `BOARDGAME_IO` also enables this suite in `benchmarks/rpg/final.sh` and writes `boardgame.json` alongside the realtime runs.

[Method and benchmark results](../../.docs/boardgame-benchmark.md)
