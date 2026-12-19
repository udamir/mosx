# Production Mosx replay and timing comparison

Install dependencies with `npm ci` and build Mosx, then run this from the Mosx repository root. The optional baselines come from their existing installs. Build the Mosx 0.8.11 checkout with its original lockfile and set the path to its compiled entry. The adjacent PatchPack checkout's benchmark dependencies include Colyseus Schema. The PatchPack checkout itself includes fast-json-patch.

```sh
npm run build
env -u DEBUG \
  MOSX_BASELINE=/absolute/path/to/legacy/mosx/dist/index.js \
  COLYSEUS_SCHEMA="$(pwd)/../patchpack/bench/node_modules/@colyseus/schema" \
  FAST_JSON_PATCH="$(pwd)/../patchpack/node_modules/fast-json-patch" \
  node --expose-gc benchmarks/production/compare.mjs
```

Run `MOSX_PROD_FILTER='scalar.* 16$'` to select cases by workload, backend and client count. Each selected cell replays the first 12 operations and compares every client with the producer after each operation. The producer benchmark includes mutation, observation or diff, per-session encoding, callback delivery and owned byte copies. The round-trip benchmark adds each client's decode and application. It excludes sockets, initial snapshot construction, and framework scheduling. The front-edit workload publishes insertion and removal separately, so a net-zero tick still sends both operations.

[Recorded results](../../.docs/native-runtime-results.md)

## Isolated scalar producer timing

The [scalar fixture](scalar.mjs) runs fixed blocks of 100,000 writes and checks the Mosx delivery count. It works with the Codex `ts-v8-performance` skill's fresh-process comparison and allocation tools.

```sh
skill_dir="${CODEX_HOME:-$HOME/.codex}/skills/ts-v8-performance"
node "$skill_dir/scripts/compare.mjs" \
  --bench "$PWD/benchmarks/production/scalar.mjs" \
  --rounds 3 --iterations 14 --warmup 6 --case 'encoded 16 clients' \
  /absolute/path/to/before/dist/index.js "$PWD/dist/index.js" \
  /absolute/path/to/mosx-0.8.11/dist/index.js \
  /absolute/path/to/@colyseus/schema/build/index.cjs

node "$skill_dir/scripts/alloc.mjs" "$PWD/dist/index.js" \
  "$PWD/benchmarks/production/scalar.mjs" --units 100000 --case 'encoded 16'
```

Colyseus supports the encoded cases in this fixture. Use Mosx builds alone for the raw cases. Run the broader comparison above for producer and client replay together. [Scalar optimization results](../../.docs/scalar-delivery-results.md)

For an ownership-matched Colyseus fixture, set `SCALAR_COLYSEUS_ISOLATED=1` to give each recipient a separate backing store. Set `SCALAR_RETAIN_BUFFERS=1` to keep the last 1,024 deliveries alive in both implementations. Optionally set `SCALAR_COLYSEUS_PATCH_CALLBACK=1` to include a synthetic patch shell and callback on the Colyseus side. That shell measures JS delivery overhead only. Its values are known from the scalar benchmark rather than derived by decoding Colyseus messages.

## Tick-oriented batch comparison

Build Mosx and save the prior build with its PatchPack dependency available. The [tick fixture](batch.mjs) compares the prior per-patch producer, opt-in Mosx batching, and Colyseus tick encoding. Both batch implementations send independently owned buffers to 16 recipients and retain recent deliveries. Set `MOSX_BENCH_UNBATCHED=1` to exercise the per-patch mode against a build that supports batching.

```sh
skill_dir="${CODEX_HOME:-$HOME/.codex}/skills/ts-v8-performance"
colyseus=$(node -p 'require.resolve("../patchpack/bench/node_modules/@colyseus/schema")')
node "$skill_dir/scripts/compare.mjs" \
  --bench "$PWD/benchmarks/production/batch.mjs" \
  --rounds 3 --iterations 12 --warmup 5 --case '16 writes per tick' \
  /absolute/path/to/before/dist/index.js "$PWD/dist/index.js" "$colyseus"
```

Other cases are `32 writes per tick` and `mixed 16 writes`. The latter runs one individual Mosx patch observer alongside its transport subscribers, with a Mosx-only baseline. [Results and replay checks](../../.docs/batch-delivery-results.md)
