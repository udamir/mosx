# Opt-in encoded patch batches

Subscribe with `tracker.onPatchBatch()` when the transport can send one PatchPack message containing several ordered patches. Use `SchemaSerializer` and the same view options for the subscription and its initial snapshot.

```ts
import { Mosx, SchemaSerializer } from "mosx"
import { applyDecodedPatches, PatchDecoder } from "patchpack"

const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
const options = { tags: ["player-1"], reversible: true }
const decoder = new PatchDecoder()
let replica: unknown
const unsubscribe = tracker.onPatchBatch(bytes => {
  applyDecodedPatches(replica, decoder.decode(bytes))
}, options)
replica = decoder.decodeState(tracker.snapshotBatch(options))

tracker.batch(() => {
  state.players.get("player-1")!.x += 1
  state.players.get("player-1")!.y += 1
})
```

- `tracker.batch(fn)` collects encoded batch messages for its synchronous body. Nested scopes flush at the outer boundary. Writes outside an explicit batch flush at the mutation's delivery boundary. A single mutation that produces several patches can therefore still send one frame. Empty batches send nothing.
- `onPatch` handlers still receive individual patches synchronously. An encoded per-patch subscriber keeps its own PatchPack session. It can coexist with batch subscribers to the same visibility view. `tracker.batch(() => Mosx.batch(fn))` also applies the existing computed batching semantics when those are wanted.
- Each frame contains every operation in order, including repeated writes to the same path. Apply `PatchDecoder.decode(frame)` in order after the batch snapshot. `SchemaSerializer.decodePatch()` is the single-patch API.
- Subscribers with matching view options share batch encoding. Each receives a Buffer with a separate backing store. Writes triggered by batch callbacks are delivered in later frames once the current frame reaches its recipients.
- Joining a batch stream or taking a batch snapshot can seal its pending writes. A new subscriber starts from the snapshot it requested and receives subsequent frames. Register the listener and install its snapshot synchronously before running further mutations.
- A batch has no rollback. If its body throws, committed changes are still flushed. If encoding fails, replace the affected stream's subscriptions and send a fresh snapshot after correcting the state. Stateful streams require every operation, so operation filters are incompatible with batch subscriptions.

[Benchmark results](batch-delivery-results.md) · [Benchmark harness](https://github.com/udamir/mosx/blob/master/benchmarks/production/batch.mjs)
