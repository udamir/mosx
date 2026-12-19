# Migrate from Colyseus to Mosx

This guide migrates a Colyseus Schema 5 room model to Mosx 1.0 and PatchPack 1.1. Mosx replaces the state definition, projection, and patch stream. You can keep Colyseus Rooms, matchmaking, authentication, and game messages during the migration. Use `TickJournal` to publish final state at the existing room send interval. Send its frames as application messages and replay them with `TickReplica`. Colyseus and Mosx frames require their respective decoders. [Colyseus Rooms](https://docs.colyseus.io/room) · [Mosx serializers](serializer.md)

Add `mosx` to the server and the JavaScript client. The optional ordered-stream client imports its decoder from `patchpack`. Keep any Colyseus packages your room and SDK still use.

## Default replication path

| If the Colyseus feature you use is… | Use in Mosx |
| --- | --- |
| State declarations and automatic tracking of mutations | `schema()`, `createState()`, and `Mosx.createTracker()` |
| Batching network delivery while retaining every operation | `tracker.batch()`, `onPatchBatch()`, and `snapshotBatch()` |
| Sending final state at the room's `patchRate` | `TickJournal.publish()` at your existing send boundary, with changed fields and view membership supplied by your simulation |
| `StateView` for owner-only fields | Private metadata on a `TickJournal` view, selected by server-side authorization |
| `StateView` for which entities exist in a client's view | `TickJournal` view membership with `enter` and `leave`, or a separate tracked projection per audience |
| Client `listen`, `onChange`, `onAdd`, and `onRemove` | Update the app after `TickReplica.apply()` and compare entity IDs or watched values |

Colyseus queues the latest writes for its patch interval. The default migration below uses `TickJournal` to publish those final values. Use the ordered tracker for cases that need intermediate writes or individual operation callbacks. Its transport batch groups operations into a frame. [Colyseus synchronization](https://docs.colyseus.io/state) · [Mosx ordered batching](batch-delivery.md) · [Mosx tick publication](production-tick.md)

## 1. Port the model

This room has a public player map and position, an owner-only inventory, and server-only hit points.

**Colyseus Schema 5**

```ts
import { schema, StateView, t } from "@colyseus/schema"

const Player = schema({
  x: t.number().default(0),
  y: t.number().default(0),
  inventory: t.map("number").view(),
  hp: t.number().default(100).noSync(),
}, "Player")

const RoomState = schema({ players: t.map(Player) }, "RoomState")
const roomState = new RoomState()
const player = new Player()
roomState.players.set("p1", player)
const ownerView = new StateView()
ownerView.add(player) // Assign this view to the owning Colyseus client.
```

[Colyseus schema definitions](https://docs.colyseus.io/state/schema) · [Colyseus State View](https://docs.colyseus.io/state/view)

**Mosx**

```ts
import { createState, schema } from "mosx"

const Player = schema("game.Player", s => ({
  x: s.number().default(0),
  y: s.number().default(0),
  inventory: s.map(s.number()).private(),
  hp: s.number().default(100).noSync(),
}))

const RoomState = schema("game.RoomState", s => ({ players: s.map(Player) }))
const roomState = createState(RoomState)
const player = createState(Player)
roomState.players.set("p1", player)
```

Movement code can continue to assign `player.x` and `player.y`. Server collections use Maps, Sets, and arrays. After decoding, Maps are keyed records and Sets are arrays. For example, `roomState.players.get("p1")` becomes `replica.players["p1"]` on the client. If a migrated model needs getters or helper methods, call application functions on the tracked record. For derived state, `schema.for<Model>()` lets an inline `.computed()` selector read `.noSync()` inputs and publish its result using `.public()` or `.private()`. Decorator users can also port fields to `@mx`. [Schema builder](schema-api.md) · [Decorator and builder examples](state-definition-examples.md)

## 2. Open a tick view for each connection

Create one journal per room and call `publish()` at its existing state-send interval. The example uses a shared public roster, so the journal encodes it once per tick. An authorized owner receives inventory through separate view metadata. The journal only sends the fields and membership you explicitly project. The schema's `.private()` and `.noSync()` modifiers govern the ordered tracker if you also use it.

Append this server code to the Mosx model above. Supply the `ownerId` from the authenticated connection. Pass `undefined` for spectators. The `send` function enqueues messages on a reliable ordered connection.

```ts
import { TickJournal } from "mosx"

const journal = new TickJournal({
  collection: "players",
  public: { entities: Array.from(roomState.players, ([id, p]) => [id, { x: p.x, y: p.y }]) },
})

type StateMessage = "mosx:tick-snapshot" | "mosx:tick"
type Send = (type: StateMessage, data: Uint8Array) => void

function openStateStream(ownerId: string | undefined, send: Send) {
  const owner = ownerId === undefined ? undefined : roomState.players.get(ownerId)
  const view = owner ? journal.openView({
    snapshot: () => ({ inventory: Object.fromEntries(owner.inventory) }),
  }) : journal.openView()

  try {
    send("mosx:tick-snapshot", view.snapshot())
    view.subscribe(frame => send("mosx:tick", frame))
    return view
  } catch (error) {
    view.close()
    throw error
  }
}
```

Open the view at a tick boundary. The snapshot send and subscription should run synchronously, with `send` enqueueing the snapshot before any later frame. If you keep Colyseus Rooms, pass `(type, bytes) => client.sendBytes(type, bytes)` and register client handlers for both message names. Call `view.close()` on disconnect or before changing a connection's permissions, then open a fresh view and send a fresh snapshot. During rollout, keep the Mosx model in a separate room property so the old Colyseus stream can continue serving older clients. [Colyseus binary messages](https://docs.colyseus.io/room#send-message-in-bytes) · [Tick view lifecycle](production-tick.md)

## 3. Publish final fields at the send interval

Keep commands and simulation updates in the same game loop. Collect dirty entity IDs, then publish the final fields once at the room's existing `patchRate`. This example handles one owner and one spectator. The full public projection includes positions, and the private update is directed only to the owner's view.

```ts
// In the game loop, after openStateStream() has returned the owner's view.
player.x = 5
player.x = 10
player.inventory.set("potion", 3)

// At the state-send boundary.
journal.publish({
  changes: [["p1", { x: player.x }]],
  views: [{ view: ownerView, patches: [
    { op: "replace", path: "/inventory", value: Object.fromEntries(player.inventory) },
  ] }],
})
```

Both clients receive `players.p1.x = 10`. Only the owner receives `inventory`. The inventory snapshot callback must read the same current data used in its patches, including when a client reconnects. For global roster changes, publish `public.enter` and `public.leave`. For proximity or team-specific membership, create the journal without `public` and supply `enter` and `leave` on each view. [Tick publication and per-view membership](production-tick.md)

## 4. Replay ticks and update the client

Use `new TickReplica(true)` with the shared public stream above. Use `new TickReplica()` for a journal without shared encoding. Start with a snapshot, apply frames in order, and update the UI after each applied frame. In a browser build, provide a compatible `Buffer` implementation for the current tick API. The example converts incoming byte arrays using the `buffer` module.

```ts
import { Buffer } from "buffer"
import { TickReplica } from "mosx"
import type { TickDocument } from "mosx"

function createReceiver(
  render: (snapshot: Readonly<TickDocument>) => void,
  requestSnapshot: () => void,
) {
  const replica = new TickReplica(true)
  let ready = false

  return (type: StateMessage, bytes: Uint8Array) => {
    try {
      const frame = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      if (type === "mosx:tick-snapshot") {
        replica.reset(frame)
        ready = true
      } else if (ready) {
        replica.apply(frame)
      } else {
        return
      }
    } catch (error) {
      ready = false
      requestSnapshot()
      throw error
    }

    render(replica.state)
  }
}
```

Share `StateMessage` with the client using `import type`. Treat replica data as read-only. For collection callbacks, initialize from the snapshot, then compare previous and current entity IDs after each tick. For field callbacks, retain the previous field values separately because replay mutates the replica in place. Bind UI identity to application IDs so a fresh snapshot can replace its objects. [Colyseus state callbacks](https://docs.colyseus.io/state/callbacks)

After reconnect, a detected sequence gap, or decode failure, discard the stale replica and obtain a fresh snapshot. If the journal reports an encoding failure, rebuild it from current projections and reopen affected views. [Mosx replay and recovery](production-tick.md#replay-and-callback-contract)

### When to use ordered patches

Use `Mosx.createTracker(roomState, { serializer: SchemaSerializer })` for individual operations. Match the `tags` and `reversible` options on its subscription and snapshot. Grant private fields through server-assigned tags and use `PatchDecoder.bindState()` and `applyBound()` for replay. `applyBound()` can also notify the client of the changed object and key. Use separate message names for this protocol and the tick protocol. [Ordered tracker API](tracker-api.md) · [Ordered batching](batch-delivery.md) · [PatchPack replay](https://github.com/udamir/patchpack/blob/master/src/decoder.ts)

## 5. Review the differences before cutting over

- **Identity and ownership.** A tracked Mosx tree owns each child at one path. Migrate shared Colyseus references or back-references to IDs. Avoid putting the same live model into two locations. Use keyed collections when per-view membership must disappear.
- **Privacy.** Test an owner, a different player, and a public observer. Confirm visibility in both the first snapshot and updates. Mosx builder gates use tags assigned directly to each guarded record. When both parent and child are private, the view must pass both gates.
- **Types and bandwidth.** Map local-only Colyseus fields to `.noSync()` and intentional `null` values to `.nullable()`. Clearing a Mosx builder optional field to `undefined` removes it from the projection. Standard Mosx `s.number()` uses PatchPack numeric encoding. Recheck rounding, input bounds, and packet sizes when migrating fixed-width or quantized Colyseus fields.
- **Delivery modifiers.** Review any Colyseus `patchOnly`, `fullStateOnly`, or unreliable field delivery individually. Keep immutable bootstrap data in a separate join payload and transient unreliable updates in a dedicated message channel when your transport supports it. Keep stateful PatchPack frames on an ordered stream.
- **Client rollout.** Migrate decoder and server stream together. Regenerate or replace client-side models that relied on Colyseus schema codegen. For non-TypeScript clients, verify that a decoder for the chosen PatchPack version and delivery mode is available and test real fixtures from the Mosx server.

During rollout, feed both implementations the same commands and compare each client's projected state at the same tick boundary. Cover joining, leaving, reconnecting, ownership transfer, optional field removal, and repeated writes within one tick. Measure bytes per tick and peak payload size under your real view mix before retiring the old stream. [Mosx and Colyseus comparison](mosx-vs-colyseus-schema.md) · [Performance benchmarks](performance.md)
