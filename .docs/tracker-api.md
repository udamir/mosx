# Tracker API

Create a tracker on a root Mosx model. `Mosx.getTracker(child)` finds the tracker for a node in that model’s ownership tree.

```ts
import { Mosx, SchemaSerializer, mx } from "mosx"

@mx.Object
class State {
  @mx n = 0
}

const state = new State()
const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
const view = { tags: ["player-1"], reversible: true }
const stop = tracker.onPatch((patch, object, root) => {
  // The receiving client applies patch.encoded after installing its snapshot.
}, view)
const snapshot = tracker.snapshot(view)
state.n = 1
stop()
```

Without a serializer, `snapshot()` returns the projected state and `onPatch()` emits raw JSON patches. With `SchemaSerializer`, `snapshot()` returns a `Buffer`, and each `onPatch()` callback receives an encoded patch with its own backing store. The callback also receives the live changed object and root model. Patch values have type `unknown` and can be narrowed by inspecting each value. Treat live model references as state when working inside a callback.

## View options

| Option | Effect |
| --- | --- |
| `tags` | Grants access to matching private fields and objects. |
| `spy` | Includes private state regardless of tags. |
| `reversible` | Includes `oldValue` where available. Defaults to the tracker’s setting. |
| `filter` | Selects operations for raw or stateless subscriptions. Stateful encoded subscribers require the full ordered stream. |

Use matching view options across a subscription and its snapshot. Install that snapshot before replaying the view’s subsequent frames in order. `onPatch()` returns a disposer for that subscription. `tracker.dispose()` closes all subscriptions and detaches the tracker.

## Batches

`onPatchBatch()` and `snapshotBatch()` use a separate encoded stream. `tracker.batch(fn)` groups its ordered operations until the outermost batch completes. Existing `onPatch()` callbacks still receive individual operations. Use `Mosx.batch(fn)` when computed values need to be coalesced across synchronous writes. [Encoded batch example](batch-delivery.md)
