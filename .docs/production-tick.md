# Production tick replication

Mosx exports `TickJournal` for final-state publishing and `TickReplica` for client replay. PatchPack exports `PatchDecoder.bindState()` and `applyBound()` on the normal package entry points. The existing `@mx` decorators, `Mosx.createTracker()`, `onPatch()`, and `onPatchBatch()` retain their ordered mutation semantics.

## Use a tick journal with a decorated model

```ts
import { Mosx, SchemaSerializer, TickJournal, TickReplica, mx } from "mosx"

class Player extends Mosx {
  @mx x = 0
  @mx y = 0
}

const player = new Player()
const ordered = Mosx.createTracker(player, { serializer: SchemaSerializer })
ordered.onPatch(patch => console.log(patch.path, patch.value))

const projectPlayer = (model: Player) => ({ x: model.x, y: model.y })
const journal = new TickJournal({
  encoder: { types: { Position: ["x", "y"] } },
})
const view = journal.openView({ entities: [["player", projectPlayer(player)]] })
const replica = new TickReplica()
replica.reset(view.snapshot())
view.subscribe(frame => replica.apply(frame))

ordered.batch(() => {
  player.x = 5; player.y = 5
  player.x = 10; player.y = 0
  player.x = 15; player.y = -5
})
journal.publish({
  changes: [["player", projectPlayer(player)]],
})
```

The ordered listener receives the intermediate writes. The tick replica receives the final `x = 15` and `y = -5`. The journal accepts partial fields too. Repeating an entity in `changes` merges field values in input order before producing a delta. A field that returns to the previous value emits no replacement. An explicit `undefined` removes a field. Adding a field or changing a structured value replaces that entity's projected record and binds the replacement to a new address in each affected view.

For a real transport, subscribe and take the snapshot at the same tick boundary, deliver the snapshot before that stream's subsequent frames, and keep the transport ordered. If a frame is lost or replay fails, reinstall a fresh snapshot before consuming more frames.

## Interest and private data

- Each `openView()` creates a stateful stream. An entity key identifies one canonical projected record across all streams where it is visible. Use separate private metadata for resources or fields that differ by viewer.
- Submit one `views` delta per updated view. `leave` revokes interest before changes are published. `enter` sends the entity's full final projection after changes. A previously unseen entity must supply its complete final value with `enter`. The journal keeps a reverse membership index and routes changed fields to existing viewers directly.
- A view's optional `snapshot` callback returns metadata outside the entity collection. Provide matching ordered `patches` for metadata updates and keep the callback's document current for resnapshots. Use a collection name other than `world` via the constructor option.
- When every recipient sees the same world, initialize `new TickJournal({ public: { entities, snapshot } })`. Send public membership or metadata deltas under `commit.public`. The public encoder runs once per tick and each recipient frame combines that delta with a private delta. Clients create `new TickReplica(true)`. Keep public and private metadata keys distinct.
- On the first changed scalar, the journal uses `encoder.location(path)` to resolve the entity in each observing stream. It caches the result on that membership. Unchanged entities need no location lookup. An actor can have different locations for different recipients. Replacing or removing it expires its old address. A joining snapshot preserves existing addresses.
- The journal queues changes by location in one ordered batch per stream. Typed entities share field indices. Dynamic entities use raw property names. The optional `prepareDelay` keeps using raw names for newly visible entities until the requested tick. Metadata patches remain ordinary JSON Pointers. All emit the existing PatchPack format.

## Replay and callback contract

Every subscriber gets a Buffer with its own backing store. Callbacks run in registration order. If a callback throws, other subscribed listeners still receive their frames and the first error is rethrown. The journal rejects nested publication while delivering a tick. Subscriptions added during delivery start at the next tick. Taking a snapshot during delivery reads the already encoded state.

A failed compound encode emits no frames and puts the journal out of sync. Rebuild the journal from current projections and provide fresh snapshots to all affected receivers. A bound decoder applies operations in place and has no transactional rollback after a partially applied frame. Discard its replica on replay failure and install a valid snapshot. Callers must treat the live replica as read-only. Use an ordinary PatchPack decoder in a separate session when the JSON Patch list or intermediate operations are required.

[Production journal and replica](https://github.com/udamir/mosx/tree/master/src/tick) · [PatchPack bound decoder](https://github.com/udamir/patchpack/blob/master/src/decoder.ts) · [RPG benchmark runner](https://github.com/udamir/mosx/blob/master/benchmarks/rpg/run.mjs)

## Performance

See the [PatchPack location comparison](https://github.com/udamir/mosx/blob/master/benchmarks/tick/locations.md) for codec and publication timings. See [performance](performance.md) for the four game benchmarks and the upstream Colyseus comparison.
