# Mosx 0.9 production replay and performance

Mosx 0.9 removes the MobX dependency, keeps the `@mx` decorator API, and uses the local PatchPack 0.5.0 codec. The production implementation replaces the MobX-backed runtime.

## Results

All 36 measured workload/backend/client cells passed ordered replay before timing. Each replay check started with a snapshot and compared each client with the producer after every operation. Front edits were checked after both the insertion and the removal. The Mosx suite passed 149 tests, including the legacy raw patch suite, schema assertions updated for PatchPack 0.5 presence semantics, and new replay fixtures. A clean offline install of the locally packed tarball replayed both derived and multi-item array patches with the bundled codec and without MobX.

At 16 identical clients, encoded array replacement fell from **445.87 to 23.41 µs** on the producer. Colyseus Schema took **27.77 µs** in the same fixture, with overlapping producer trial ranges. The combined producer and client replay medians were **62.26 µs for Mosx 0.9** and **266.93 µs for Colyseus Schema** for this workload.

The 4,096-element primitive front insert/remove pair fell from **807.70 to 5.37 µs** for raw producer delivery to 16 clients. The native tracker skips child reindexing entirely when the shifted array contains no tracked nodes. Encoded producer medians were **7.70 µs for Mosx 0.9** and **7.97 µs for Colyseus Schema**, within overlapping trial ranges.

Small scalar writes show a different trade-off. At 16 clients, raw producer delivery was **0.99 µs for Mosx 0.9** vs **0.77 µs for 0.8.11**. Encoded delivery improved from **4.66 to 2.23 µs**, while Colyseus Schema took **0.97 µs**. Queueing preserves callback order and isolates mutable payloads. The replacement does not improve every workload.

The PatchPack 0.5 payload was smaller than 0.4.2 for the scalar and front-edit fixtures. For the 256-item replacement it used **528 bytes** vs **404 bytes** under 0.4.2 and **1,039 bytes** for Colyseus Schema. These measurements reflect the operation strategy and data types in these fixtures. Fast-json-patch compares old and new documents and may emit many indexed replacements where Mosx sends an array replacement or insertion. Its JSON byte counts and timings describe that actual emitted stream.

## Method and scope

- Node 26.13.1 on Apple M5 Pro arm64. The baseline uses Mosx 0.8.11 (`3f65d0e`), MobX 5.15.7 and PatchPack 0.4.2. The new implementation uses local PatchPack 0.5.0 (`e50637c` plus working-tree changes), Colyseus Schema 5.0.52 and fast-json-patch 3.1.2.
- The scalar fixture changes one number. The array replacement fixture assigns 256 freshly allocated integers. The front edit inserts a distinct negative integer and then removes it from a 4,096-item array, with a separate encoded commit for each mutation. All measured listeners have the same view. The unit tests cover differing tags, spy and reversible behavior outside these timing fixtures.
- The producer measurement includes writes, change discovery, codec work where used, and callback delivery. Mosx and Colyseus deliver independently owned bytes to clients. The combined measurement adds in-process client decoding and application. It excludes transport and fixture initialization.
- Each cell uses a warm-up and seven trials, discards the first trial, and reports the median and range of six trial-average timings. The fast-json-patch front fixture uses 50 operations per trial because of its larger output. These are local microbenchmarks. They provide no network, application-level p99, or production workload estimate.

[Runnable comparison](https://github.com/udamir/mosx/blob/master/benchmarks/production/README.md) · [Replay tests](https://github.com/udamir/mosx/blob/master/tests/replay.test.ts) · [Codec and deployment migration](native-runtime.md)

## Full timings

Timings are microseconds per operation. Bytes are per recipient, before transport framing. A front edit operation includes both the insertion and removal.
| Workload | Runtime | Clients | Producer µs | Producer range µs | With decode/apply µs | Bytes/op | Snapshot bytes |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| scalar | Mosx 0.8.11 raw | 1 | 0.28 | 0.15–0.46 | 0.43 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 0.55 | 0.35–0.69 | 1.52 | 5.0 | 408 |
| scalar | Mosx native raw | 1 | 0.45 | 0.25–0.77 | 0.98 | — | — |
| scalar | Mosx native PatchPack 0.5 | 1 | 0.74 | 0.48–1.47 | 0.97 | 3.0 | 533 |
| scalar | Colyseus Schema | 1 | 0.37 | 0.23–0.43 | 0.60 | 2.0 | 1030 |
| scalar | fast-json-patch + JSON | 1 | 6.43 | 4.76–6.70 | 7.29 | 40.3 | 930 |
| scalar | Mosx 0.8.11 raw | 16 | 0.77 | 0.69–0.82 | 3.46 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 4.66 | 4.02–6.81 | 14.42 | 5.0 | 408 |
| scalar | Mosx native raw | 16 | 0.99 | 0.83–1.23 | 4.16 | — | — |
| scalar | Mosx native PatchPack 0.5 | 16 | 2.23 | 1.34–3.05 | 11.47 | 3.0 | 533 |
| scalar | Colyseus Schema | 16 | 0.97 | 0.62–1.22 | 4.49 | 2.0 | 1030 |
| scalar | fast-json-patch + JSON | 16 | 5.73 | 4.54–6.07 | 9.56 | 40.3 | 930 |
| replace256 | Mosx 0.8.11 raw | 1 | 29.93 | 23.90–37.12 | 34.90 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 62.36 | 51.15–69.01 | 62.10 | 404.0 | 408 |
| replace256 | Mosx native raw | 1 | 12.99 | 9.09–15.39 | 16.45 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 1 | 14.27 | 10.40–16.23 | 20.27 | 528.0 | 533 |
| replace256 | Colyseus Schema | 1 | 26.36 | 20.13–29.18 | 46.25 | 1039.0 | 1030 |
| replace256 | fast-json-patch + JSON | 1 | 68.25 | 59.06–77.59 | 164.55 | 11074.3 | 930 |
| replace256 | Mosx 0.8.11 raw | 16 | 87.09 | 66.36–93.84 | 101.45 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 445.87 | 423.04–462.29 | 549.26 | 404.0 | 408 |
| replace256 | Mosx native raw | 16 | 13.53 | 10.31–15.23 | 39.91 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 16 | 23.41 | 16.66–26.40 | 62.26 | 528.0 | 533 |
| replace256 | Colyseus Schema | 16 | 27.77 | 17.93–31.82 | 266.93 | 1039.0 | 1030 |
| replace256 | fast-json-patch + JSON | 16 | 61.41 | 53.23–74.03 | 1233.79 | 11074.3 | 930 |
| front4096 | Mosx 0.8.11 raw | 1 | 963.86 | 878.65–1066.62 | 740.77 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 897.23 | 650.53–1048.29 | 902.65 | 9.0 | 11928 |
| front4096 | Mosx native raw | 1 | 2.04 | 1.84–2.11 | 3.79 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 1 | 2.17 | 2.04–2.39 | 5.75 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 1 | 7.10 | 5.94–9.48 | 49.48 | 9.0 | 27910 |
| front4096 | fast-json-patch + JSON | 1 | 1887.01 | 1589.84–2043.43 | 4370.47 | 405242.3 | 19386 |
| front4096 | Mosx 0.8.11 raw | 16 | 807.70 | 766.19–848.16 | 849.85 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 844.35 | 809.67–939.19 | 909.79 | 9.0 | 11928 |
| front4096 | Mosx native raw | 16 | 5.37 | 4.40–8.65 | 50.66 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 16 | 7.70 | 5.18–9.48 | 57.41 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 16 | 7.97 | 6.45–9.96 | 404.54 | 9.0 | 27910 |
| front4096 | fast-json-patch + JSON | 16 | 2110.20 | 1698.89–2403.49 | 35151.94 | 405242.3 | 19386 |
