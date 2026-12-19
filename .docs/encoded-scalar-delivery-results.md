# Encoded scalar delivery and Buffer ownership

Mosx encodes each update once per equivalent stateful view. The tracker keeps the codec's output private and copies it into an independent Buffer for each callback. Common encoded replacements use a dedicated dispatch loop with a fixed patch shape. Non-reversible, reversible, array, object, spy, and multiple-view streams retain the same patch semantics. The direct scalar path still invokes custom serializer lifecycle hooks through the general path when they are overridden.

## Isolation and replay

PatchPack 0.5 currently returns byte views into its chunk writer. The previous grouped scalar path copied each packet, but a single subscriber or subscribers to different views could receive a view directly into that shared chunk, or a copy on Node's pooled backing store. The new regression test writes across an entire listener-visible backing store and replays the second view's retained packets. It failed before the change and passed afterward. Stateful callback buffers now have independent backing stores in both the grouped and general delivery paths. The stateless built-in serializers also allocate independent output. Direct schema encoding still returns a Buffer, while the tracker can use the internal byte-view method without the intermediate Buffer wrapper.

All 153 tests passed, including custom serializer hook and override checks. The production comparison passed replay in all 30 cases before timing. Each case replayed the stream into its clients and compared their state with the producer after each change. [Replay tests](https://github.com/udamir/mosx/blob/master/tests/replay.test.ts)

## Buffer experiments

Each cell used the `ts-v8-performance` interleaved runner, with two fresh processes per build, 12 blocks of 100,000 writes per process, and five warm-up blocks discarded. There were 16 listeners. Both A/A columns ran the same frozen build. The prototypes ran in temporary compiled copies. All retained distinct backing stores. Units are µs per write.

| Copy kernel | Minimum | Median |
| --- | ---: | ---: |
| `allocUnsafeSlow` + `set`, A/A first arm | 0.927 | 0.962 |
| `allocUnsafeSlow` + `set`, A/A second arm | 0.917 | 0.957 |
| `alloc` + `set` | 0.942 | 0.982 |
| `allocUnsafeSlow` + byte loop | 0.914 | 0.950 |
| `alloc` + byte loop | 0.931 | 0.960 |
| `alloc` + unrolled three/four-byte copies | 0.912 | 0.961 |

Changing the copy kernel did little. The shipped code keeps `allocUnsafeSlow` and `set`. It reduces work around that copy through direct scalar publication, a fixed patch shape for common encoded updates, and elimination of the intermediate Buffer wrapper. Copies remain at the callback boundary because the API exposes mutable Buffers and their backing arrays.

## Benchmark rerun

The main comparison used Node 26.13.1 on Apple M5 Pro, Colyseus Schema 5.0.52, and three interleaved rounds per variant. Each process ran 14 blocks of 100,000 writes and discarded the first six. Medians are µs per scalar write for 16 recipients.

| Producer workload | Mosx before this change | Mosx after this change | Mosx 0.8.11 | Colyseus Schema |
| --- | ---: | ---: | ---: | ---: |
| Standard fixture | 0.984 | 0.867 | 3.110 | 0.550 |
| Retained Buffers and matched callback shape | 0.971 | 0.819 | 2.960 | 0.556 |

The standard fixture measures Colyseus with its original pooled Buffer copies and no patch-object callbacks. The second fixture keeps the last 1,024 deliveries alive for all runtimes and gives Colyseus independent Buffer backing stores and a synthetic patch shell and callback. Its shell is populated from the known scalar input, so it models JS fan-out overhead separately from Colyseus decoding. The Mosx optimization reduced the standard median by 12% and the retained-payload median by 16%. Colyseus remained about 1.5× faster in the ownership- and callback-matched producer fixture.

The skill allocation runner reported 5,898 → 4,178 V8 bytes per write in the standard 16-client fixture, a 29% reduction. These counts exclude separate native backing-store allocations. Small copy kernels remained within the A/A noise floor. Buffer construction and one mutable patch object per recipient remain part of Mosx delivery.

[Fresh-process scalar fixture](https://github.com/udamir/mosx/blob/master/benchmarks/production/scalar.mjs) · [Benchmark commands](https://github.com/udamir/mosx/blob/master/benchmarks/production/README.md)

## PatchPack proposals

1. **Add an explicit owned-output API.** Offer `encodeOwned(patch)` or an encode option whose returned bytes occupy a dedicated backing store. Preserve the existing view API for callers that manage lifetimes. Add an exact-buffer output path at writer finish so a Node adapter can wrap the owned output without copying again. Keep the writer from reusing or retaining that backing store. This can simplify single-recipient delivery, but multiple callers receiving mutable packet bytes still need independent storage. Test retention across encoder instances, reentrancy, Buffer transfer, and mutation.
2. **Support caller-owned output without exposing the codec's writer.** Consider `encodeInto(patch, destination, offset)` for transport integrations that already allocate owned frames. Specify capacity, used length, and failure semantics. An insufficient destination must leave the session unchanged or explicitly poison it and require a snapshot. A sink must not receive the writer chunk as an unrestricted Buffer. Copies from scratch may still be necessary, but an owned transport destination can avoid a temporary callback Buffer followed by a transport copy.
3. **Batch ordered writes where the transport supports it.** PatchPack already accepts an array of operations. Encoding one message for a run of scalar updates amortizes copy allocation per listener and can reuse the parent field in headers. Treat batching as an opt-in transport contract. It changes message boundaries and latency and must preserve client decode order. It does not replace synchronous per-patch Mosx callbacks.
4. **Defer a typed root-field path cache.** A scratch PatchPack prototype cached the last resolved top-level typed property for `replace`. It checked the root type and slot presence again on a hit. It passed emitted-byte equality and replay checks for primitive and nested values, reversibility, escaped keys, and missing-field rejection. In an interleaved 16-listener Mosx comparison the median moved from 0.881 to 0.860 µs; the minimums were 0.828 and 0.827 µs. That is insufficient evidence to adopt a cache for this workload.

This change uses the local codec as supplied. The scratch prototype and proposed codec APIs are separate from the production Mosx changes.


## Production replay comparison

Producer timings include mutation, encoding when applicable, and listener delivery. Decode/apply timings include producer work and replay into all client copies. The table uses the standard Colyseus comparator. Each case checks every client's replay against the producer before measuring.

| Workload | Runtime | Clients | Producer µs | Producer range µs | With decode/apply µs | Bytes/op | Snapshot bytes |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| scalar | Mosx 0.8.11 raw | 1 | 0.14 | 0.12–0.24 | 0.27 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 0.35 | 0.29–0.47 | 1.28 | 5.0 | 408 |
| scalar | Mosx native raw | 1 | 0.13 | 0.09–0.19 | 0.67 | — | — |
| scalar | Mosx native PatchPack 0.5 | 1 | 0.36 | 0.23–0.53 | 0.59 | 3.0 | 533 |
| scalar | Colyseus Schema | 1 | 0.21 | 0.16–0.24 | 0.32 | 2.0 | 1030 |
| scalar | Mosx 0.8.11 raw | 16 | 0.66 | 0.65–0.79 | 2.76 | — | — |
| scalar | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 3.26 | 3.22–5.51 | 10.33 | 5.0 | 408 |
| scalar | Mosx native raw | 16 | 0.37 | 0.29–0.63 | 2.70 | — | — |
| scalar | Mosx native PatchPack 0.5 | 16 | 1.01 | 0.94–1.45 | 6.95 | 3.0 | 533 |
| scalar | Colyseus Schema | 16 | 0.62 | 0.58–0.75 | 2.70 | 2.0 | 1030 |
| replace256 | Mosx 0.8.11 raw | 1 | 21.07 | 20.43–23.12 | 20.70 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 36.96 | 36.48–37.38 | 42.34 | 404.0 | 408 |
| replace256 | Mosx native raw | 1 | 8.02 | 7.00–8.36 | 9.57 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 1 | 9.17 | 8.59–9.75 | 12.48 | 528.0 | 533 |
| replace256 | Colyseus Schema | 1 | 16.01 | 15.79–16.21 | 27.44 | 1039.0 | 1030 |
| replace256 | Mosx 0.8.11 raw | 16 | 59.15 | 57.92–60.33 | 77.53 | — | — |
| replace256 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 331.25 | 321.82–341.46 | 406.95 | 404.0 | 408 |
| replace256 | Mosx native raw | 16 | 10.11 | 9.36–10.83 | 29.65 | — | — |
| replace256 | Mosx native PatchPack 0.5 | 16 | 14.17 | 13.13–15.21 | 44.53 | 528.0 | 533 |
| replace256 | Colyseus Schema | 16 | 17.20 | 16.57–17.97 | 195.31 | 1039.0 | 1030 |
| front4096 | Mosx 0.8.11 raw | 1 | 635.35 | 627.86–647.19 | 634.63 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 1 | 635.17 | 625.71–646.29 | 630.66 | 9.0 | 11928 |
| front4096 | Mosx native raw | 1 | 1.80 | 1.63–1.90 | 3.05 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 1 | 1.77 | 1.73–1.80 | 4.12 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 1 | 5.46 | 4.94–5.69 | 30.74 | 9.0 | 27910 |
| front4096 | Mosx 0.8.11 raw | 16 | 635.73 | 633.97–644.45 | 667.19 | — | — |
| front4096 | Mosx 0.8.11 PatchPack 0.4.2 | 16 | 642.30 | 640.54–713.24 | 678.19 | 9.0 | 11928 |
| front4096 | Mosx native raw | 16 | 2.66 | 2.30–3.24 | 24.93 | — | — |
| front4096 | Mosx native PatchPack 0.5 | 16 | 4.22 | 3.51–5.17 | 30.48 | 5.0 | 12053 |
| front4096 | Colyseus Schema | 16 | 6.45 | 5.97–6.84 | 298.84 | 9.0 | 27910 |
