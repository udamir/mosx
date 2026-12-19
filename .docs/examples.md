# Replicate a moving player

These examples run in one process so you can inspect both sides. In a networked game, send the snapshot first and forward subsequent frames over an ordered connection. Run each example independently.

## Keep every move

Install `mosx` and `patchpack` when you import the decoder directly. This example uses a schema on the server and a plain object on the client.

```ts
import { createState, Mosx, schema, SchemaSerializer } from "mosx"
import { PatchDecoder } from "patchpack"

const Position = schema("Position", s => ({
  x: s.number().default(0),
}))
const Player = schema("Player", s => ({
  position: s.object(Position),
}))
const player = createState(Player, { position: createState(Position) })
const tracker = Mosx.createTracker(player, { serializer: SchemaSerializer })

const decoder = new PatchDecoder()
const stop = tracker.onPatchBatch(frame => {
  decoder.applyBound(frame, (_object, key) => console.log(key))
})
const replica = decoder.bindState(tracker.snapshotBatch())

tracker.batch(() => {
  player.position.x = 5
  player.position.x = 10
  player.position.x = 15
})
console.log(replica) // { position: { x: 15 } }
stop()
```

One frame contains three writes. The decoder calls the listener three times. Mosx caches the location of the position object for this stream. No application code needs to store or transmit an index. See [ordered batches](batch-delivery.md) and [location handling](serializer.md#schemaserializer).

## Send the final position

Here the simulation supplies a list of changes. The journal merges repeated fields before sending the frame.

```ts
import { TickJournal, TickReplica } from "mosx"

const journal = new TickJournal()
const view = journal.openView({ entities: [["p1", { x: 0 }]] })
const client = new TickReplica()
const stop = view.subscribe(frame => client.apply(frame))
client.reset(view.snapshot())

journal.publish({
  changes: [["p1", { x: 5 }], ["p1", { x: 10 }], ["p1", { x: 15 }]],
})
console.log(client.state) // { world: { p1: { x: 15 } } }
stop()
view.close()
```

The client receives one replacement. If the last value had been zero, the journal would have skipped it. Use [tick replication](production-tick.md) for view entry, departure and private updates.

## Next steps

- [Compare classes and schemas side by side](state-definition-examples.md)
- [Keep inputs on the server and replicate a computed field](schema-api.md)
- [Choose tags and snapshot options](tracker-api.md)
