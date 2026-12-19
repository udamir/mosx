# Mosx scalar delivery optimization

The [Buffer ownership follow-up](encoded-scalar-delivery-results.md) covers the next optimization and PatchPack proposals.

The scalar regression came primarily from fan-out and dispatch. In the 16-listener raw CPU profile, `deliver`, `emit`, and `publish` took 56% of leaf samples. GC took another 12%. The encoded profile spent about a third of its samples in Buffer creation and copying.

The tracker now queues one scalar patch for an equivalent view with multiple listeners. A copy-on-write subscriber list preserves the publication-time audience. Delivery checks whether a recipient is still subscribed, then creates that callback's own patch object and encoded byte buffer. Raw model writes with no watched dependency also skip constructing a general change record. Structural changes, multiple views, and stateless custom serializers retain the general delivery path.

Scalar fan-out tests cover reentrant writes, removal of a queued subscriber, subscription during a callback, mutable patch fields, reversible values, and encoded replay. The encoded test writes across one recipient's entire backing array and verifies that other recipients still decode correctly. All 151 tests passed.

## Fresh-process producer comparison

Each case times 100,000 scalar writes against built JavaScript. The Codex `ts-v8-performance` comparison runner alternates variants in fresh processes and reverses the order each round. Results use three rounds of 14 samples, dropping the first six samples per process. Node 26.13.1 on Apple M5 Pro arm64. The raw 16-client A/A medians were 43.9 and 43.4 ms per 100,000 writes, a 1.1% difference.

Producer medians in microseconds per write:

| Case | Mosx 0.9 before | Mosx 0.9 optimized | Change vs before | Mosx 0.8.11 | Colyseus Schema 5.0.52 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Raw, 1 client | 0.183 | 0.116 | −37% | 0.146 | — |
| Raw, 16 clients | 0.560 | 0.306 | −45% | 0.784 | — |
| Encoded, 1 client | 0.328 | 0.284 | −13% | 0.383 | 0.105 |
| Encoded, 16 clients | 1.150 | 0.993 | −14% | 3.110 | 0.542 |

Minima for the before/after comparison were 0.137 → 0.083 µs and 0.437 → 0.246 µs in the raw cases, and 0.263 → 0.216 µs and 1.110 → 0.977 µs in the encoded cases. Colyseus encodes once per write; its timed recipient work is creating byte copies. Unlike Mosx, it does not dispatch JSON Patch callback objects in this producer fixture. The broader replay benchmark below includes client-side application for both.

An initial isolated-buffer implementation used `ArrayBuffer.slice` and regressed the encoded 16-client producer by about 3.3×. The final implementation uses an unpooled Buffer and copies the encoded bytes into it, keeping backing stores independent without that cost.

[Scalar producer fixture](https://github.com/udamir/mosx/blob/master/benchmarks/production/scalar.mjs) · [Benchmark commands](https://github.com/udamir/mosx/blob/master/benchmarks/production/README.md)

## Allocation

The skill's allocation runner measured total V8 allocation around warmed 100,000-write blocks. It reports the smallest of five allocation samples per build. The following counts are JavaScript heap bytes per write, including the 16 recipients.

| Case | Before | Optimized | Change |
| --- | ---: | ---: | ---: |
| Raw, 16 clients | 5,643 B | 1,761 B | −69% |
| Encoded, 16 clients | 7,881 B | 5,897 B | −25% |

The samples do not measure separate off-heap Buffer backing-store usage. Encoded byte copies remain a part of the workload.

The follow-up CPU profiles put `publish` at 5.3% of raw samples and 2.0% of encoded samples. In the encoded run, Buffer construction and `copyScalarPatch` accounted for 47% of sampled leaf time. The remaining copies enforce listener isolation.

## Production replay rerun

All 30 cells passed replay before timing. The harness tests scalar writes, whole-array replacement, and an insertion/removal pair at the front of a 4,096-element array. Front operations are replayed individually. Producer timings include mutation and delivery. The right-hand timing column also runs all local client decoders and applies their patches. There is no network I/O in these measurements.

The 16-client scalar run measured **0.51 µs raw** for optimized Mosx vs **0.68 µs** for Mosx 0.8.11. With client decode and apply, the encoded path took **7.33 µs** vs **10.05 µs** for Mosx 0.8.11 and **2.70 µs** for Colyseus Schema. This harness reports larger producer times than the isolated scalar blocks because it uses a different fixture and the in-process sampling setup. Compare rows within each table.
| Workload | Runtime | Clients | Producer µs | Producer range µs | With decode/apply µs | Bytes/op | Snapshot bytes |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| scalar | Mosx 0.8.11 raw | 1 | 0.16 | 0.12–0.25 | 0.29 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 0.35 | 0.29–0.47 | 1.30 | 5.0 | 408 |
| scalar | Mosx native raw | 1 | 0.11 | 0.09–0.19 | 0.67 | — | — |
| scalar | Mosx native PatchPack 0.5 | 1 | 0.44 | 0.24–0.61 | 0.88 | 3.0 | 533 |
| scalar | Colyseus Schema | 1 | 0.20 | 0.17–0.27 | 0.35 | 2.0 | 1030 |
| scalar | Mosx 0.8.11 raw | 16 | 0.68 | 0.63–0.78 | 2.73 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 3.24 | 3.01–3.28 | 10.05 | 5.0 | 408 |
| scalar | Mosx native raw | 16 | 0.51 | 0.31–0.63 | 2.52 | — | — |
| scalar | Mosx native PatchPack 0.5 | 16 | 1.34 | 1.13–1.52 | 7.33 | 3.0 | 533 |
| scalar | Colyseus Schema | 16 | 0.64 | 0.58–0.86 | 2.70 | 2.0 | 1030 |
| replace256 | Mosx 0.8.11 raw | 1 | 20.84 | 20.10–22.90 | 21.25 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 37.53 | 36.44–38.75 | 43.10 | 404.0 | 408 |
| replace256 | Mosx native raw | 1 | 8.48 | 6.92–8.78 | 9.49 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 1 | 8.87 | 8.62–9.57 | 12.56 | 528.0 | 533 |
| replace256 | Colyseus Schema | 1 | 16.00 | 15.85–16.50 | 27.46 | 1039.0 | 1030 |
| replace256 | Mosx 0.8.11 raw | 16 | 59.22 | 57.58–60.56 | 77.04 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 340.90 | 330.93–369.61 | 399.01 | 404.0 | 408 |
| replace256 | Mosx native raw | 16 | 10.04 | 9.32–10.56 | 29.57 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 16 | 12.59 | 11.83–14.44 | 48.20 | 528.0 | 533 |
| replace256 | Colyseus Schema | 16 | 17.46 | 17.04–17.93 | 195.28 | 1039.0 | 1030 |
| front4096 | Mosx 0.8.11 raw | 1 | 631.74 | 630.14–634.08 | 633.63 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 971.80 | 808.77–1057.64 | 766.86 | 9.0 | 11928 |
| front4096 | Mosx native raw | 1 | 2.03 | 1.88–2.07 | 3.42 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 1 | 2.31 | 2.03–2.48 | 4.01 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 1 | 5.94 | 5.35–6.15 | 32.74 | 9.0 | 27910 |
| front4096 | Mosx 0.8.11 raw | 16 | 700.36 | 664.72–712.65 | 687.24 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 678.37 | 660.50–687.87 | 708.01 | 9.0 | 11928 |
| front4096 | Mosx native raw | 16 | 2.54 | 2.46–3.22 | 33.01 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 16 | 4.48 | 4.16–5.40 | 30.82 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 16 | 6.49 | 6.26–6.93 | 300.47 | 9.0 | 27910 |
