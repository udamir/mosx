# Profiling standard `@mx` on the Colyseus upstream workloads

Mosx 0.9.0 used local PatchPack 0.5.0 and the usual `@mx` fields. The benchmark loaded Colyseus Schema 5.0.52's original `room-tick` and `steady-tick` scenarios. The Mosx room adapter retained the same patch decoding, application, and callback dispatch as the earlier comparison. [Original benchmark results](performance.md) · [Upstream scenarios](https://github.com/colyseus/schema/tree/5.0.52/bench/scenarios)

[Follow-up benchmark with bound replay and ordered room callbacks](bound-replay-benchmarks.md). Set `MOSX_ROOM_REPLAY=ordinary` to reproduce this report’s original replay path.

## CPU profile

V8 sampled every 100 µs. The table shows self samples after dropping the first 300 ms of each profiling run. Timed comparisons ran separately with profiling off.

| Workload | Baseline hot work | Optimized hot work |
| --- | --- | --- |
| Room tick | Generic patch application 38.6%, pointer unescaping 17.2%, and patch path resolution, typed-field lookup, and map-slot lookup 13.5% combined | Generic patch application 51.5%, per-client handler 13.5%, pointer unescaping 4.5%, and prepared replacement writing 3.5% |
| Steady encode, 100 mutations | Tracker path assembly and escaping 20.3%, and PatchPack path resolution, typed-field lookup, and map-slot lookup 30.6% combined | Decorated field access and mutation routing dominate. Scalar batch publication accounts for 9.9%, and prepared replacement writing accounts for 5.8%. |

The steady encoder originally walked the model's ancestry to build a JSON Pointer for every field write, then walked the codec's schema to resolve the same pointer in every batch. The room clients also traversed the decoded paths and defined object properties for every patch. GC accounted for about 1% of the baseline samples.

## Production changes

- For ordinary public scalar replacements inside a batch with batch-only subscribers, Mosx caches the path per tracked field and appends the replacement directly. Array shifts invalidate cached paths. Private fields, visibility boundaries, and ordered per-patch callbacks keep their existing routing.
- `SchemaSerializer` prepares and caches up to 8,192 typed scalar slots per PatchPack view. A frame that may change the document structure uses the ordinary ordered encoder and clears the handle cache. The existing generic operation handles mixed frames and reversible patches. Prepared scalar replacements use the same wire operations and still preserve intermediate writes.
- PatchPack's ordinary replay helper iterates pointer segments without allocating a split array, bypasses escape processing for plain keys, and reuses a descriptor within the replay call. Object writes keep their property descriptor and prototype-key semantics.
- The tracker still gives each batch subscriber a separate `Buffer` backing store.

## Upstream rerun

Measured with Node 26.13.1 on Apple M5 Pro. Each of the three variants ran 20 interleaved process samples per workload. Time is the median across process-level timings. Wire size is the average payload across the timed ticks.

| Scenario | Mosx before ms/tick | Mosx after ms/tick | Colyseus ms/tick | Mosx reduction | Mosx bytes/tick before and after | Colyseus bytes/tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Room tick, 10 clients | 0.16847 | 0.08539 | 0.03187 | 49.3% | 1,130 | 1,349 |
| Steady encode, 10 mutations | 0.00731 | 0.00273 | 0.00112 | 62.7% | 101 | 100 |
| Steady encode, 100 mutations | 0.07508 | 0.02849 | 0.01169 | 62.1% | 958 | 1,073 |

In the table's row order, interquartile ranges for Mosx before, Mosx after, and Colyseus were **0.00183 / 0.00132 / 0.00065 ms**, **0.00012 / 0.00007 / 0.00002 ms**, **0.00133 / 0.00110 / 0.00026 ms**. Same-build control medians differed by 0.2%, 4.5%, and 1.5%.

The room benchmark includes 10 client decodes and callbacks. The steady benchmark measures mutations and encoding. The upstream Colyseus harness consumes temporary encoder views immediately. Mosx's timing includes delivering owned buffers. [Benchmark commands](https://github.com/udamir/mosx/blob/master/benchmarks/colyseus/README.md)

## Replay and isolation

All three upstream workloads matched decoded Colyseus state for 96 ticks each. The room also matched per-client visibility and callback counts. Both Mosx paths passed the 96-tick replay checks in FPS, RPG, arcade, and racing. The test suites passed with 168 Mosx tests and 596 PatchPack tests. A targeted regression shifts an array element after caching its path, checks the intermediate writes in order, and lets one subscriber overwrite its frame before the other replays its own copy. [Regression test](https://github.com/udamir/mosx/blob/master/tests/batch.test.ts)
