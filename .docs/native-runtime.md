# Mosx 1.0 native runtime

Mosx owns observation, dependency tracking, tag propagation, and patch routing. Existing legacy TypeScript decorator forms remain available. Compile model declarations with `experimentalDecorators: true` and `useDefineForClassFields: false`, as in the repository configuration.

```ts
@mx.Object
class Room {
  @mx items = new Map<string, number>()
  @mx.private limit = 10
  @mx.observable localOffset = 0

  @mx.computed
  get remaining() { return this.limit - this.items.size + this.localOffset }
}
```

`@mx.observable` supports local decorator modes `deep`, `ref`, `shallow`, and `struct`, and local helpers `object`, `array`, `map`, `set`, and `box`. These are Mosx APIs. A derived output updates when its observed reads change and its result changes. A getter returning an existing collection reference should read the properties it wants to represent or return an explicit projection. Use `Mosx.batch(fn)` to coalesce derived values across synchronous writes. Tag grants and revocations are visibility boundaries and flush relevant published output as part of the transition.

Arrays, Maps, Sets, and plain objects assigned to tracked model fields are enhanced. Mutate the value obtained from the model field. Use array index assignments, supported mutators, or `replace` for full replacement. As in 0.8, observable-array `sort` and `reverse` return copies. Sets are projected as arrays in iteration order. Tracked Maps accept strings or finite numeric keys with unique projected strings. The physical tree rejects duplicate reactive object identities and cycles before commit. Virtual owners may form an independent acyclic tree.

## API changes for existing callers

- `@mx.observable` now observes Mosx state. External MobX reactions and observers need their own integration with Mosx updates.
- `Mosx.getTags()` returns a copy. Use `Mosx.addTag()` and `Mosx.deleteTag()` to change access.
- `Mosx.createTracker()` returns `IMosxBatchTracker`, an extension of `IMosxTracker`. Existing `onPatch()` callbacks keep their signature.

## Transport migration

`SchemaSerializer` now uses PatchPack 1.1. PatchPack 1.1 preserves the 1.0 wire format. Clients on PatchPack 0.4 need a coordinated upgrade or a separate legacy stream. Start the new session with a fresh snapshot. Mosx returns Node Buffers for the existing serializer and transport interfaces.

```ts
import { Mosx, SchemaSerializer } from "mosx"
import { applyDecodedPatches, PatchDecoder } from "patchpack"

const tracker = Mosx.createTracker(new Room(), { serializer: SchemaSerializer })
const options = { tags: ["player-1"], reversible: true }
const decoder = new PatchDecoder()
let view: unknown
const unsubscribe = tracker.onPatch(({ encoded }) => {
  applyDecodedPatches(view, decoder.decode(encoded!))
}, options)
view = decoder.decodeState(tracker.snapshot(options) as Buffer)
```

Install the snapshot before applying its subsequent ordered messages. A later client with the same view options receives a snapshot of the live codec session and can apply the same following messages. Sessions are grouped by normalized tags, spy and reversible policy. Raw callback payloads and encoded buffers are isolated between recipients. Mutable custom-class fields are projected recursively through their own enumerable string-keyed properties into plain records. Keep state needed by replicas in those data fields. Date and binary values are copied. Stateful subscriptions require the full sequence of operations. Use a raw or stateless serializer with an operation filter.

PatchPack treats undefined object values as absent. The adapter emits add and remove across object/Map presence changes, including visibility transitions. Arrays retain positional undefined placeholders. When encoding fails, close every subscription for the affected view and re-subscribe with a fresh snapshot. Other views keep their own codec state. An unauthorized private tracker root is represented by an empty document so grants and revocations can update its properties.

Use [opt-in encoded batches](batch-delivery.md) to send multiple ordered operations per message while keeping synchronous per-patch callbacks.

## Verification

[Production replay tests](https://github.com/udamir/mosx/blob/master/tests/replay.test.ts) exercise multi-view updates, hidden branches, tag changes, escaped paths, collisions, late joins, reversible events, disposal, and callback isolation. [Measured comparisons](native-runtime-results.md) compare specific producer and replay workloads with Mosx 0.8.11, Colyseus Schema, and fast-json-patch.
