# Colyseus upstream workloads on Mosx

The runner loads the original Colyseus scenarios and fixture factories from the `5.0.52` tag. The Mosx adapters use the normal package build, standard `mx` and `mx.private`, `SchemaSerializer`, and PatchPack 1.1.

```sh
git clone --depth 1 --branch 5.0.52 https://github.com/colyseus/schema.git /tmp/colyseus-schema-5.0.52
export COLYSEUS_SOURCE=/tmp/colyseus-schema-5.0.52
npm ci
npm run build
node benchmarks/colyseus/run.mjs --verify
node benchmarks/colyseus/run.mjs 20 > /tmp/colyseus-upstream-comparison.json
```

The runner defaults to the Colyseus build installed in `../patchpack/bench/node_modules/@colyseus/schema/build`. Set `COLYSEUS_BUILD` to override it with the `build` directory of another installation of 5.0.52.

| Upstream scenario | Timed work |
| --- | --- |
| `e2e/room-tick` | Mutate 10 of 50 players, encode public and private updates for 10 views, decode all frames, and dispatch position callbacks. Inventory and nested attribute visibility match the upstream fixture. |
| `encoder/steady-tick` | Mutate the positions of 10 or 100 players in a 1,000-player map, encode a patch, and discard changes. The Mosx subscriber receives an owned `Buffer`. |

Timing uses the upstream process harness and per-scenario defaults, with 20 interleaved samples per side. Tick times are medians of the process-level medians. Bytes per tick average the timed ticks and include all recipient payloads in the room case. Snapshots and handshakes run during setup. In the timed room workload, Colyseus consumes encoded views immediately and Mosx delivers owned buffers. `--verify` checks initial state, complete decoded state after each of 96 ticks per variant, and the room callback counts against the original scenario.

For an interleaved before/after comparison, save the baseline Mosx `dist` and matching PatchPack installation in an isolated directory and set `MOSX_BASELINE_BUILD` to its absolute `dist/index.js` path. The runner resolves each Mosx build's own PatchPack dependency. Set `MOSX_BASELINE_BUILD` to the current entry point to measure same-build timing variation.

[Standard encoding CPU profile and rerun](../../.docs/standard-encoding-profile.md)

The room adapter defaults to bound replay with ordered notifications. Set `MOSX_ROOM_REPLAY=ordinary` to run the same adapter with ordinary JSON Patch replay. A baseline build defaults to ordinary replay. Set `MOSX_BASELINE_ROOM_REPLAY=bound` to measure a bound baseline or a same-build control. The steady encoder workloads use the same path in either mode.

[Bound replay results for upstream and game workloads](../../.docs/bound-replay-benchmarks.md)
