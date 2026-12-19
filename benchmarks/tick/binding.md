# Direct object encoding vs Colyseus Schema

Mosx 1.0.0 with local PatchPack 1.0.0 and Colyseus Schema 5.0.52, Node 26.13.1 on Apple M5 Pro. The previous column uses the local prepared-handle build saved immediately before the direct-location change. Both Mosx builds have the same version string.

## Encoding

Elapsed microseconds per tick, summed across encoders. Each entry is p50 / p95. Lower is better.

| Game | Players | Previous Mosx | Direct Mosx | Colyseus | Colyseus p50 / direct p50 |
|---|---:|---:|---:|---:|---:|
| RPG | 24 | 110.29 / 668.50 | 88.54 / 522.13 | 138.83 / 647.92 | 1.57× |
| FPS | 32 | 220.54 / 272.58 | 147.96 / 186.58 | 213.04 / 246.87 | 1.44× |
| Arcade | 32 | 14.63 / 50.71 | 10.96 / 41.92 | 52.67 / 72.34 | 4.81× |
| Racing | 24 | 21.92 / 31.04 | 16.50 / 23.42 | 29.08 / 42.42 | 1.76× |

Direct encoding reduced median encode time by 19.7%, 32.9%, 25.1% and 24.7% respectively against the previous Mosx build. The second run of the same direct build differed by at most 1.1% in median encoding time. Arcade encodes one shared public stream and combines it with private updates. The other scenarios use individual projections. The RPG world contains 100,000 objects with radius-based visibility and private inventory updates.

## Traffic and independent decoding

Mean bytes delivered per tick across all recipients, including Mosx stream envelopes. The two Mosx builds produced identical buffers in the verification run. The decode columns measure p50 µs per tick across distinct PatchPack streams. Colyseus Schema's decoder applies updates internally, so no standalone decode time is reported for it.

| Game | Mosx bytes | Colyseus bytes | Reduction | Previous decode | Direct decode |
|---|---:|---:|---:|---:|---:|
| RPG | 12,622 | 17,434 | 27.6% | 59.13 | 57.58 |
| FPS | 29,473 | 38,228 | 22.9% | 145.21 | 139.21 |
| Arcade | 77,864 | 83,742 | 7.0% | 14.38 | 14.67 |
| Racing | 5,413 | 5,566 | 2.8% | 22.75 | 22.38 |

The receiver protocol and decode path were unchanged by this integration. Small differences in decode time should be treated as measurement variation.

## Scope and reproducibility

- The [runner](binding.mjs) measures PatchPack batch finish or the previous encodePrepared call. It measures Colyseus shared encode and encodeView, counting nested encode calls once. Each framework receives its own prepared changes. PatchPack's staged queues and Colyseus dirty tracking and view membership updates are outside the clocks.
- Neither timer includes patch application, simulation, view selection, journal coalescing, snapshot creation, listener copying, network transfer or envelope packing. These numbers measure codec costs only. Decoding the shared stream once differs from summing replay time on every client.
- Each game ran in five interleaved rounds per variant, including a same-build control. Fresh Node processes used seed 1937, 48 warm-up ticks and 192 measured ticks. The table takes the median of each process percentile.
- A separate 240-tick verification pass checked every replica against the game oracle after every tick, including a mid-session rejoin. It also checked visibility, inventory ownership, independent recipient backing stores and exact prior/current frame parity. Timed runs check the final states.
- [Raw measurements](binding-results.json) include per-process timings, mean bytes and frames. The previous build is optional. To add it, set BASELINE_ROOT to an absolute directory with mosx/dist and patchpack/dist from the earlier builds, their package metadata and the earlier Mosx dependency resolved to that PatchPack.

Build the sibling PatchPack first, install its benchmark dependencies and link it as the Mosx dependency. From the Mosx root run the following.

```sh
npm run build
node benchmarks/tick/binding.mjs
```
