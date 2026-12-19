# Game replication benchmarks

The full comparison runs the production Mosx 1.0 runtime and PatchPack 1.1 against Colyseus Schema and two projected-document diff adapters. All five backends replay the same client state. See the [performance report](../../.docs/performance.md) for scenario definitions, results, and measurement boundaries. See [message sizes per tick](../../.docs/performance.md#message-sizes-per-tick) for a side-by-side payload comparison.

The default competitor locations use the sibling PatchPack checkout and its benchmark dependencies. To install the benchmark dependencies separately, use an external directory and pass absolute paths. These tools are benchmark dependencies and do not enter the Mosx package.

```sh
bench_deps="$(mktemp -d)"
npm install --prefix "$bench_deps" \
  @colyseus/schema@5.0.52 fast-json-patch@3.1.2 microdiff@1.6.0 @msgpack/msgpack@3.1.3
export COLYSEUS_SCHEMA="$bench_deps/node_modules/@colyseus/schema"
export FAST_JSON_PATCH="$bench_deps/node_modules/fast-json-patch"
export MICRODIFF="$bench_deps/node_modules/microdiff"
export MSGPACK="$bench_deps/node_modules/@msgpack/msgpack"
bash benchmarks/rpg/final.sh /tmp/mosx-final-replication
```

The suite verifies every tick for 96 ticks, runs a same-build racing control, and records raw results from five interleaved timing rounds of 48 warm-up ticks and 120 measured ticks each. Use `run.mjs` directly for one scenario or pass repeated `--variant` flags to select backends. `mosx-projection` uses ordinary replay and `mosx-tags` exercises visibility tags. Both are available for targeted comparisons alongside the five default variants.

Set `BOARDGAME_IO` to a separate boardgame.io 0.50.2 installation to include the [turn-based state suite](../boardgame/README.md) in `final.sh`.
