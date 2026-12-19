# Performance

Mosx has two production delivery paths. The ordered tracker emits each mutation and can batch operations into one message. `TickJournal` accepts final entity changes for a tick and routes them to subscribed views. Choose the path that matches the consumer’s replay requirements.

## Mosx 1.0 with PatchPack 1.1

The four game scenarios measure server publication, including projection in the publisher, encoding and packet delivery. Times exclude initial snapshots, network transit and client replay. Wire bytes are the total per tick across all recipients.

| Scenario | Mosx p50 / p95 (µs) | Colyseus p50 / p95 (µs) | Mosx bytes/tick | Colyseus bytes/tick |
| --- | ---: | ---: | ---: | ---: |
| RPG | 198.54 / 887.75 | 414.13 / 1647.25 | 12,622 | 17,434 |
| FPS | 353.62 / 426.71 | 372.29 / 437.42 | 29,473 | 38,228 |
| Arcade | 74.96 / 114.79 | 141.83 / 245.71 | 77,864 | 83,742 |
| Racing | 53.96 / 75.08 | 57.08 / 79.54 | 5,413 | 5,566 |

The journal took less median time in all four workloads. The ordered tracker had a different result. In the upstream 1,000-player map, moving 100 players took 25.11 µs with cached tree locations and 27.27 µs before caching. Colyseus took 11.24 µs. Moving 10 players took 2.59 µs with caching, 2.56 µs before and 1.06 µs with Colyseus.

Node 26.13.1 on Apple M5 Pro, Colyseus Schema 5.0.52. The games used five rounds of 192 measured ticks after 48 warm-up ticks. The ordered test used six processes per variant. [Codec timings, raw results and reproduction instructions](https://github.com/udamir/mosx/blob/master/benchmarks/tick/locations.md)

## Historical comparison with Mosx 0.9

The following measurements include earlier builds and different timing boundaries. Use them to compare delivery strategies within each table.

### Game workloads

| Scenario | Primary replication cost |
| --- | --- |
| FPS arena, 32 clients | Short-lived projectiles spawn and expire continuously. Moving players have overlapping radius-limited views, with private ammunition updates. |
| RPG world, 24 clients | A 100,000-object map with sparse patrol updates and staggered zone jumps. Each player owns a 96-slot inventory with updates, insertions, and removals. |
| Arcade survival, 32 clients | A shared arena with dense integer updates and waves that enter and expire in bursts. All viewers receive the public world, while energy stays private. |
| Racing, 24 clients | Four fixed race heats with stable membership and no entity churn. Continuous transforms and six simulation substeps per tick exercise repeated scalar updates. |

| Workload | Visible actors per client | Actor updates per tick | View enters / exits per tick | Spawn / despawn per tick | Private inventory commands per tick |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPS | 49.4 | 112.0 | 172.4 / 172.3 | 13.3 / 13.3 | 16.0 |
| RPG | 152.4 | 339.0 | 214.4 / 214.5 | 0.2 / 0.2 | 80.0 |
| Arcade | 288.0 | 277.0 | 128.0 / 128.0 | 4.0 / 4.0 | 1.0 |
| Racing | 42.0 | 24.0 | 0.0 / 0.0 | 0.0 / 0.0 | 4.8 |

### Compared implementations

- **Mosx 0.9.0 with PatchPack 0.5.0** uses either the final-state tick journal with a bound replica or standard decorated models projected per client with ordered batches and bound replay.
- **Colyseus Schema 5.0.52** uses schema tracking and `StateView`. Its public state is encoded once per tick and combined with each view. [Colyseus Schema](https://github.com/colyseus/schema)
- **fast-json-patch 3.1.2** compares successive projected documents, serializes RFC 6902 operations as UTF-8 JSON, and applies them on each client. [JSON Patch implementation](https://github.com/Starcounter-Jack/JSON-Patch)
- **Microdiff 1.6.0 with MessagePack 3.1.3** compares the same documents, converts the changes to RFC 6902, encodes the operations as MessagePack, and applies them with fast-json-patch. Both diff adapters reuse a shared public diff where possible and encode each client’s combined frame. [Microdiff](https://github.com/AsyncBanana/microdiff) · [MessagePack for JavaScript](https://github.com/msgpack/msgpack-javascript)

### Earlier end-to-end benchmark

Node 26.13.1 on Apple M5 Pro. Each implementation ran in five interleaved fresh processes with 48 warm-up ticks and 120 measured ticks. Times include producer work, owned-buffer delivery, and all client decodes. They exclude trace generation and interest queries, snapshot setup, sockets, and rendering. Wire bytes are summed across clients. V8 allocation figures exclude native backing stores.

The implementations receive the same simulation trace. The ordered projection delivers intermediate writes. The tick journal and document diffs publish final changes. Colyseus uses its native change tracking and view encoder. The journal and document diff adapters receive the interest decisions as inputs. The document comparators include projection and diffing on the producer. This is a replication comparison across these delivery contracts.

| Workload | Backend | Tick median / p95 (ms) | Producer / clients (ms) | Wire bytes/tick | V8 KiB/tick |
| --- | --- | ---: | ---: | ---: | ---: |
| FPS | Mosx ordered | 2.315 / 3.300 | 2.100 / 0.200 | 39,860 | 3,285 |
| FPS | Mosx tick journal | 0.643 / 0.813 | 0.496 / 0.144 | 29,290 | 1,244 |
| FPS | Colyseus | 0.955 / 1.081 | 0.383 / 0.567 | 38,017 | 1,193 |
| FPS | JSON Patch + JSON | 1.998 / 2.221 | 1.051 / 0.936 | 254,118 | 3,391 |
| FPS | Microdiff + MessagePack | 3.085 / 3.383 | 1.817 / 1.236 | 177,256 | 6,383 |
| RPG | Mosx ordered | 0.975 / 5.904 | 0.897 / 0.079 | 12,829 | 1,870 |
| RPG | Mosx tick journal | 0.313 / 1.543 | 0.244 / 0.069 | 12,829 | 633 |
| RPG | Colyseus | 0.703 / 3.354 | 0.422 / 0.277 | 17,711 | 870 |
| RPG | JSON Patch + JSON | 1.226 / 2.383 | 1.016 / 0.202 | 65,162 | 2,144 |
| RPG | Microdiff + MessagePack | 2.264 / 3.598 | 1.987 / 0.274 | 48,921 | 2,620 |
| Arcade | Mosx ordered | 4.424 / 12.556 | 3.932 / 0.481 | 77,774 | 4,364 |
| Arcade | Mosx tick journal | 0.465 / 0.892 | 0.079 / 0.380 | 77,901 | 391 |
| Arcade | Colyseus | 1.486 / 2.848 | 0.134 / 1.345 | 83,728 | 380 |
| Arcade | JSON Patch + JSON | 7.070 / 7.888 | 1.672 / 5.390 | 1,263,549 | 10,158 |
| Arcade | Microdiff + MessagePack | 11.256 / 12.350 | 3.593 / 7.700 | 969,381 | 20,714 |
| Racing | Mosx ordered | 0.279 / 0.366 | 0.227 / 0.052 | 14,063 | 827 |
| Racing | Mosx tick journal | 0.077 / 0.113 | 0.058 / 0.019 | 5,413 | 493 |
| Racing | Colyseus | 0.109 / 0.137 | 0.056 / 0.052 | 5,567 | 341 |
| Racing | JSON Patch + JSON | 0.482 / 0.568 | 0.240 / 0.241 | 60,806 | 1,014 |
| Racing | Microdiff + MessagePack | 1.017 / 1.107 | 0.725 / 0.293 | 42,486 | 1,740 |

The racing same-build control yielded median ticks of 0.077 and 0.076 ms. Median and p95 in the main table are medians of the respective per-process statistics.

### Message sizes per tick

Each value is the average payload bytes per measured tick across all recipients, summarized as the median of five runs. This includes every message sent in a tick. Initial snapshots, transport headers, and network compression are outside this measurement.

| Workload | Mosx ordered | Mosx tick journal | Colyseus | JSON Patch + JSON | Microdiff + MessagePack |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPS | 39,860 | 29,290 | 38,017 | 254,118 | 177,256 |
| RPG | 12,829 | 12,829 | 17,711 | 65,162 | 48,921 |
| Arcade | 77,774 | 77,901 | 83,728 | 1,263,549 | 969,381 |
| Racing | 14,063 | 5,413 | 5,567 | 60,806 | 42,486 |

### Startup and memory

Setup includes adapter initialization and client bootstrap. Colyseus snapshot bytes include the reflection handshake. Peak RSS includes the process’s trace and setup work.

| Workload | Backend | Setup (ms) | Snapshot bytes/client | Peak RSS (MiB) |
| --- | --- | ---: | ---: | ---: |
| FPS | Mosx ordered | 20.4 | 1,337 | 202.2 |
| FPS | Mosx tick journal | 13.2 | 1,388 | 174.3 |
| FPS | Colyseus | 14.0 | 1,972 | 150.1 |
| FPS | JSON Patch + JSON | 2.2 | 3,921 | 178.2 |
| FPS | Microdiff + MessagePack | 6.9 | 2,425 | 185.3 |
| RPG | Mosx ordered | 40.7 | 9,306 | 333.4 |
| RPG | Mosx tick journal | 21.7 | 9,356 | 236.1 |
| RPG | Colyseus | 378.9 | 13,046 | 427.1 |
| RPG | JSON Patch + JSON | 9.1 | 20,457 | 233.3 |
| RPG | Microdiff + MessagePack | 15.9 | 14,768 | 231.3 |
| Arcade | Mosx ordered | 58.3 | 9,353 | 467.7 |
| Arcade | Mosx tick journal | 13.7 | 9,133 | 115.6 |
| Arcade | Colyseus | 24.1 | 12,670 | 128.0 |
| Arcade | JSON Patch + JSON | 4.4 | 27,913 | 236.7 |
| Arcade | Microdiff + MessagePack | 14.3 | 18,845 | 194.5 |
| Racing | Mosx ordered | 24.2 | 2,556 | 88.7 |
| Racing | Mosx tick journal | 13.6 | 2,607 | 79.6 |
| Racing | Colyseus | 13.8 | 3,635 | 78.5 |
| Racing | JSON Patch + JSON | 2.0 | 8,957 | 77.2 |
| Racing | Microdiff + MessagePack | 7.4 | 6,014 | 77.3 |

Each backend passed 10,752 client-tick checks against the independent scene oracle across the 96-tick verification runs. Checks covered viewer membership, current actor fields, private inventories, an initial snapshot and a mid-run resnapshot, and independent frame backing stores. The game benchmark uses no typed numeric extension.

[Reproduction commands](https://github.com/udamir/mosx/tree/master/benchmarks/rpg)

## Earlier upstream room and steady encoding

In the separate upstream Colyseus room fixture with 10 clients, Mosx bound replay took 0.0240 ms per tick versus 0.0311 ms for Colyseus with matching decoded state and callback counts. In the 100-mutation steady encoding fixture, Mosx took 0.0276 ms versus 0.0114 ms for Colyseus. Colyseus consumes temporary encoder views immediately in its original fixture. Mosx provides owned buffers. [Upstream benchmark commands](https://github.com/udamir/mosx/tree/master/benchmarks/colyseus) · [Bound replay results](bound-replay-benchmarks.md)

## Turn-based state replication

The boardgame.io suite uses the same authoritative turn reducer across full-state updates, JSON Patch deltas, and Mosx `TickJournal`. It checks a shared board, owner-only hands, a spectator, and bytes per move. The realtime fixtures above cover a separate workload. [Boardgame.io benchmark](boardgame-benchmark.md)
