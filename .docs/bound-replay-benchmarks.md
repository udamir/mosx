# Bound replay with standard `@mx`

PatchPack 0.5.0 can replay standard Mosx frames directly into a bound replica and notify a client after the frame. The room benchmark still constructs models with ordinary `@mx` fields and publishes through `SchemaSerializer` and `onPatchBatch`. Its clients register position callbacks against replica objects and use `PatchDecoder.applyBound(frame, onChange)` to dispatch them. The wire encoding stays the same.

## Replay and callbacks

- The decoder applies the whole frame, then calls `onChange(target, key)` for each operation in wire order. Callbacks see the state after the frame. Repeated writes still produce repeated notifications.
- A malformed frame emits no notifications. A partially applied frame requires a fresh snapshot through `bindState()`.
- Callback failures are rethrown after remaining notifications. The same decoder can consume the next frame after the callback error, and Mosx continues delivery to other subscribers. Replicas and frame backing stores are independent per client.
- The room verification compares the ordered registration and notification log with the ordinary Mosx adapter, and compares final decoded state and callback counts with upstream Colyseus.

## Upstream rerun

Node 26.13.1 on Apple M5 Pro. The original Colyseus 5.0.52 scenario ran unchanged. The table shows median milliseconds per tick across 20 interleaved process samples per variant. Same-build timing variation across the three workloads was 0.0–1.3%.

| Scenario | Mosx before | Mosx now | Colyseus | Mosx bytes/tick | Colyseus bytes/tick |
| --- | ---: | ---: | ---: | ---: | ---: |
| Room tick, 10 clients | 0.08400 | 0.02444 | 0.03153 | 1,130 | 1,349 |
| Steady encode, 10 mutations | 0.00274 | 0.00271 | 0.00112 | 101 | 100 |
| Steady encode, 100 mutations | 0.02864 | 0.02865 | 0.01169 | 958 | 1,073 |

The bound room path cut median time by 70.9% relative to ordinary replay and by 22.5% relative to Colyseus in this fixture. Mosx's room payload was 16.2% smaller than Colyseus's and remained 1,130 bytes per tick across all clients.

The 10-client room comparison includes decoding and callbacks on both sides. The steady workloads measure server writes and encoding, so changing client replay has no direct effect on them. I tested reusing the encoder's temporary records. The five-sample trial showed a roughly 5% gain at 100 mutations and less than 1% at 10 mutations or in the room. I left that optimization out given the small gains and the additional retained per-view state.

[Original profile and standard encoding measurements](standard-encoding-profile.md) · [Upstream tagged scenarios](https://github.com/colyseus/schema/tree/5.0.52/bench/scenarios) · [Reproduction commands](https://github.com/udamir/mosx/blob/master/benchmarks/colyseus/README.md)

## Game benchmarks

`mosx-projection-bound` uses the same standard `@mx` projected model and ordered batches as `mosx-projection`. It installs snapshots with `bindState` and applies frames with `applyBound`. The production tick journal also uses bound replay and publishes final changes per tick. The game verifier checks live replicas against an independent world oracle and audits encoded patches for visibility and private inventory access.

Five alternating rounds ran with 48 warm-up ticks and 120 measured ticks. Times are median / p95 milliseconds per tick. Bytes are total wire payload across clients. Timing excludes initial snapshots, spatial queries, and network I/O.

| Scenario | Standard projection, ordinary replay | Standard projection, bound replay | Tick journal | Colyseus | Bytes/tick projection / journal / Colyseus |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPS | 2.442 / 3.335 | 1.621 / 2.639 | 0.448 / 0.589 | 0.718 / 0.820 | 24,964 / 18,493 / 23,105 |
| RPG | 6.681 / 9.912 | 5.223 / 7.358 | 1.589 / 2.566 | 4.194 / 6.430 | 50,535 / 38,278 / 53,077 |
| Arcade | 1.914 / 3.785 | 1.101 / 2.928 | 0.135 / 0.252 | 0.308 / 0.624 | 12,831 / 12,841 / 14,435 |
| Racing | 1.352 / 1.687 | 0.811 / 1.028 | 0.159 / 0.212 | 0.242 / 0.319 | 15,595 / 8,695 / 9,483 |

All game variants passed 96-tick replay and frame-ownership verification in each scenario, including mid-run snapshots. Both projection modes produce the same number of bytes. The Mosx and PatchPack suites passed with 169 and 597 tests respectively.

```sh
for scenario in fps rpg arcade racing; do
  delay=0
  if [ "$scenario" = rpg ]; then delay=6; fi
  node benchmarks/rpg/run.mjs "$scenario" --warmup 48 --ticks 120 --rounds 5 \
    --prepare-delay "$delay" --variant mosx-projection --variant mosx-projection-bound \
    --variant mosx-tick --variant colyseus
done
```
