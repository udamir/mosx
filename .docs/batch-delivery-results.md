# Mosx batch replay and performance

Mosx encodes each batch once per equivalent view with PatchPack 0.5, then allocates an independently owned Buffer for each recipient. The per-patch API remains synchronous and has a separate codec session when both delivery modes are used. [Batch API and lifecycle](batch-delivery.md)

## Fresh-process producer comparison

The `ts-v8-performance` runner interleaved separate processes on Node 26.13.1 (V8 14.6) on Apple M5 Pro arm64. Each reported result uses three rounds of twelve blocks, discarding the first five blocks in each process. Each block contains 2,048 ticks and 16 transport listeners. The fixture writes 16 or 32 distinct scalar fields per tick, so Colyseus can send all changes without coalescing repeated writes to the same field. Both codecs send independently owned buffers, and the fixture retains the most recent 1,024 deliveries. The replay gate decodes and checks fixture state before timing.

| Workload | Previous Mosx, per patch | Mosx with batch subscription | Colyseus Schema 5.0.52 | Mosx improvement |
| --- | ---: | ---: | ---: | ---: |
| 16 writes/tick | 31.10 ms | 8.56 ms | 3.25 ms | 72% less time |
| 32 writes/tick | 65.40 ms | 14.80 ms | 8.93 ms | 77% less time |
| 16 writes/tick with one individual patch observer as well | 32.20 ms | 13.40 ms | — | 58% less time |

The per-patch baseline was a frozen build taken before this change. Its draft A/A comparison produced medians of 31.1 and 30.8 ms. The final minimums were 30.3 → 8.34 ms and 63.6 → 14.4 ms for the 16- and 32-write cases, respectively. Colyseus remained faster at both tick sizes. It emits its native state delta, while Mosx produces ordered JSON Patch operations before encoding them. The mixed row measures the cost of retaining one encoded `onPatch` observer in addition to the 16 transport subscribers.

At 16 writes per tick, the allocation runner reported **5,170 → 725 V8 heap bytes per write** for Mosx. Colyseus reported 287 B/write. These figures exclude separate native backing-store costs. Mosx sends 16 frames per recipient per tick without batching and one with it.

The batched 16-write CPU profile still attributed about 25% of leaf samples to Buffer allocation and construction. Path resolution accounted for about 5%. The profile describes the batched producer with all 16 independent output buffers.

The isolated unbatched regression fixture with 16 listeners measured **0.828 → 0.813 µs/write** for Mosx and 0.537 µs/write for Colyseus with its existing comparator. The before/after median difference is near the A/A noise floor. That scalar comparator has a different delivery model from the owned-buffer tick fixture.

[Batch benchmark](https://github.com/udamir/mosx/blob/master/benchmarks/production/batch.mjs) · [Benchmark commands](https://github.com/udamir/mosx/blob/master/benchmarks/production/README.md)

## Replay and compatibility checks

All 160 tests passed. Batch tests cover nested scopes, ordered replay of adds, removals and structural edits, mutation of callback payloads and entire Buffer backing stores, reentrant writes from both callback types, late joins, exceptions, and recovery of a failed view. The existing production comparison also passed replay in all 30 cases before timing. Its unbatched figures are below. Units are microseconds per operation. The decode/apply column includes producer and all local client work.

| Workload | Runtime | Clients | Producer µs | Producer range µs | With decode/apply µs | Bytes/op | Snapshot bytes |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| scalar | Mosx 0.8.11 raw | 1 | 0.13 | 0.12–0.28 | 0.25 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 0.36 | 0.28–0.46 | 1.19 | 5.0 | 408 |
| scalar | Mosx native raw | 1 | 0.12 | 0.11–0.23 | 0.63 | — | — |
| scalar | Mosx native PatchPack 0.5 | 1 | 0.33 | 0.23–0.52 | 0.91 | 3.0 | 533 |
| scalar | Colyseus Schema | 1 | 0.25 | 0.17–0.29 | 0.39 | 2.0 | 1030 |
| scalar | Mosx 0.8.11 raw | 16 | 0.61 | 0.60–0.76 | 2.50 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 3.12 | 2.92–3.39 | 8.85 | 5.0 | 408 |
| scalar | Mosx native raw | 16 | 0.34 | 0.30–0.82 | 2.92 | — | — |
| scalar | Mosx native PatchPack 0.5 | 16 | 1.05 | 0.92–1.39 | 6.67 | 3.0 | 533 |
| scalar | Colyseus Schema | 16 | 0.58 | 0.55–0.67 | 2.70 | 2.0 | 1030 |
| replace256 | Mosx 0.8.11 raw | 1 | 19.60 | 18.79–20.54 | 19.15 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 35.12 | 34.39–35.28 | 40.21 | 404.0 | 408 |
| replace256 | Mosx native raw | 1 | 7.74 | 6.44–8.29 | 8.90 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 1 | 8.93 | 8.51–9.41 | 12.12 | 528.0 | 533 |
| replace256 | Colyseus Schema | 1 | 15.32 | 15.16–15.69 | 26.25 | 1039.0 | 1030 |
| replace256 | Mosx 0.8.11 raw | 16 | 54.62 | 53.41–55.41 | 71.89 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 307.62 | 306.30–312.49 | 380.48 | 404.0 | 408 |
| replace256 | Mosx native raw | 16 | 9.23 | 8.51–10.28 | 27.60 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 16 | 12.85 | 12.37–13.89 | 43.93 | 528.0 | 533 |
| replace256 | Colyseus Schema | 16 | 16.41 | 15.96–16.87 | 184.74 | 1039.0 | 1030 |
| front4096 | Mosx 0.8.11 raw | 1 | 594.55 | 591.27–595.61 | 594.68 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 596.29 | 591.30–598.13 | 600.55 | 9.0 | 11928 |
| front4096 | Mosx native raw | 1 | 1.87 | 1.54–2.11 | 2.77 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 1 | 1.98 | 1.83–2.08 | 3.95 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 1 | 5.36 | 4.71–5.51 | 29.41 | 9.0 | 27910 |
| front4096 | Mosx 0.8.11 raw | 16 | 598.57 | 597.14–599.30 | 620.75 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 613.38 | 611.88–618.79 | 651.21 | 9.0 | 11928 |
| front4096 | Mosx native raw | 16 | 2.70 | 2.55–3.20 | 22.74 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 16 | 3.78 | 3.47–4.75 | 28.82 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 16 | 6.37 | 6.03–6.58 | 286.05 | 9.0 | 27910 |
