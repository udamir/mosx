# Mosx and Colyseus Schema

For the latest [PatchPack 1.1 measurements](performance.md), see the performance guide. This earlier comparison uses the local Mosx 1.0.0 and PatchPack 1.0.0 builds and Colyseus Schema 5.0.52. Runtime probes used the standalone JavaScript packages on Node 26.13.1. Colyseus Rooms and client SDKs are separate integration layers. The timed game results are from the verified 1.0.0 builds. [Colyseus Schema 5.0.52](https://github.com/colyseus/schema/tree/5.0.52)

[Migrate a Colyseus model and client stream to Mosx](migrate-from-colyseus.md)

## What each library makes simple

Mosx is simpler when the server already uses JavaScript objects and needs reactive domain logic, extensible payloads, or an ordered feed. Colyseus is simpler when a game uses Rooms, the replicated model has a known schema, and consumers chiefly need the latest state of each entity. Mosx's explicit tick journal helps when an existing server already computes dirty fields and interest changes. It adds a projection contract for applications that currently rely on automatic change tracking.

| Dimension | Mosx ordered tracker | Mosx TickJournal | Colyseus Schema 5.0.52 |
| --- | --- | --- | --- |
| What the app writes | Decorated fields and tracked objects or collections | Canonical entity records, changed fields, view membership deltas and private metadata patches | Declared fields and typed collections |
| What the client receives | Plain projected data and JSON Pointer operations. Optional old values on replace/remove. | Final entity state changes per tick. Metadata patches retain their supplied order. | Typed or reflected instances with field and collection changes identified by reference ID |
| Repeat writes between sends | Accepted operations preserved. Transport batching groups their delivery. | Last submitted entity value wins per field. Unchanged scalars send no entity delta. | Dirty fields encode their current value. Collection changes follow schema operation and reference semantics. |
| Derived state | Computed getters can track dependencies and publish changes. Local observables can feed them. | The publisher computes field values and decides which deltas to submit. | An application can compute a getter locally or explicitly assign its result to a replicated field. |
| Client views | Private fields or child models gated by string tags, with ownership inheritance | Explicit per-view entity membership and private metadata. Optional shared public stream. | Declared view fields or collections with per-instance membership and optional numeric tag masks |
| Dynamic data | Heterogeneous tracked objects and Maps under declared fields | Arbitrary document fields in a projected entity, with extra cost on structural updates | Dynamic keys in typed Maps and declared model variants |
| Identity | One path per tracked object in an acyclic tree | Stable application entity IDs | Reference graph can preserve shared schema instance identity |
| Type and numeric control | Standard `@mx` uses adaptive PatchPack numbers and plain decoded values | Same PatchPack wire semantics. Optional layouts enable prepared scalar addresses. | Declared numeric types, fixed widths, and supported quantization strategies |
| Integration | Serializer, transport and recovery are application choices | Application owns interest queries, delta construction and transport | Standalone users own transport. Rooms and SDKs integrate snapshots, patch scheduling and callbacks. |

[Native Mosx runtime](native-runtime.md) · [Ordered tracker API](tracker-api.md) · [Mosx tick API](production-tick.md) · [Colyseus state synchronization](https://docs.colyseus.io/state) · [Colyseus schema definitions](https://docs.colyseus.io/state/schema)

### First-day API versus production integration

- **Mosx ordered.** Define a class with `@mx`, create a tracker, and subscribe. This is a short path from an existing TypeScript model to a useful local observer. Set up legacy TypeScript decorators when using decorator syntax. An encoded integration also chooses its codec, bootstraps the stream, and applies patches on the client. The callback provides the changed object and root on the server and an isolated patch payload. Its decoded value is `unknown` until the application narrows it. [Mosx setup and example](native-runtime.md) · [Tracker API](tracker-api.md)
- **Mosx journal.** Start with a function that projects an entity into a plain record. Open each view, install a snapshot and submit `publish({ changes, views })` at a tick boundary. A simulation already producing dirty entity IDs can feed this directly. A mutation-oriented codebase needs an adapter to collect changes and a separate membership calculation. Wiring `onPatchBatch` by itself still sends intermediate operations. [Production tick API](production-tick.md) · [Batch delivery](batch-delivery.md)
- **Colyseus.** `schema()` with `t.*` builders works without decorator compiler configuration. Define one room state with typed fields and collections, assign to it, and listen on the client. With Rooms, scheduling and join handshakes are integrated. Outside Rooms the app coordinates full snapshots, deltas, per-view encoding and change disposal. Client callbacks operate on the decoded schema or collection instance, which is convenient for UI bound to stable identities. [Schema builder](https://docs.colyseus.io/state/schema) · [Standalone encoder](https://github.com/colyseus/schema/tree/5.0.52#encoder) · [State callbacks](https://docs.colyseus.io/state/callbacks)

### The same two position updates

The ordered Mosx observer subscribes to a model change. Below, it records both writes even though a batch surrounds them.

```ts
import { Mosx, mx } from "mosx"

class Position extends Mosx {
  @mx x = 5
}

const server = new Position()
const tracker = Mosx.createTracker(server)
tracker.onPatch(patch => console.log(patch.path, patch.value))

tracker.batch(() => {
  server.x = 10
  server.x = 15
})
```

With a Mosx journal, submit `changes: [["player", { x: 10 }], ["player", { x: 15 }]]` in one publish call to a view that can already see `player`. The client receives the final `15`. [Complete journal example](production-tick.md)

A standalone Colyseus encoder tracks the writes and the client receives `15` at the encode boundary. A Room instance integrates that boundary and the snapshot handshake.

```ts
import { Encoder, Reflection, schema, t } from "@colyseus/schema"

const Position = schema({ x: t.number() }, "Position")
const server = new Position({ x: 5 })
const encoder = new Encoder(server)
const client = Reflection.decode(Reflection.encode(encoder))
client.decode(encoder.encodeAll())
encoder.discardChanges()

server.x = 10
server.x = 15
client.decode(encoder.encode())
encoder.discardChanges()
```

## Replication trace

### Ordered Mosx

```text
Decorated assignment or collection mutation
  → native observation, tree validation and computed invalidation
  → resolve the changed path and eligible tag views
  → project old/new values and append an add, replace or remove
  → optional PatchPack encoding per compatible subscription stream
  → server delivers isolated payloads
  → client decodes and applies operations to its snapshot
```

`Mosx.batch()` groups computed publication. `tracker.batch()` can group wire delivery while ordered subscribers still see accepted operations. Per-patch and batch subscriptions use separate codec sessions. Committed writes can still flush when a batch function throws. Persist ordered patches only with the initial state, stream/application versions and independent copies of any retained object values. Old values help downstream consumers reconstruct previous state. There is no durable log or transaction rollback in the tracker. [Batch delivery](batch-delivery.md) · [Apply contract](https://github.com/udamir/patchpack)

### Mosx tick journal

```text
Simulation computes entity changes and enter/leave decisions
  → remove departing viewers
  → merge submitted fields for each entity ID
  → update canonical values and route changes through the reverse membership index
  → add arriving viewers with full final entity values
  → apply ordered private metadata patches and encode per stream
  → bound decoder updates the client's live document
```

Repeated entity-field changes are folded at the tick boundary. An explicit `undefined` removes a field. Net-zero suppression uses scalar equality. A changed structured value or a shape edit can cause a whole-entity replacement and invalidate cached field addresses. Private metadata patches pass through in order. Entities outside all views can leave the journal's cache, so the application must supply a complete current record on entry. `TickReplica` mutates its bound document and should be read as a replica. A failed replay requires a fresh snapshot. [Production tick API](production-tick.md)

### Colyseus Schema

```text
Schema setter or typed collection mutation
  → ChangeTree marks a field slot or collection operation on a reference
  → encoder emits the shared delta and appends the relevant view delta
  → decoder resolves reference IDs and updates state in place
  → interested field and collection callbacks receive decoded changes
```

A standalone peer installs `encodeAll()` and `encodeAllView()` as appropriate, with matching models or a decoder made from `Reflection`. For a multi-view tick the application encodes the public portion, builds each distinct view's packet, then discards the shared pending changes. Encode a shared view once per compatible packet and reuse the result for its recipients. Copy views of the encoder buffer before holding them across encoder calls. [Standalone encoder and decoder](https://github.com/colyseus/schema/tree/5.0.52#encoder) · [StateView](https://docs.colyseus.io/state/view)

A scalar sequence `5 → 10 → 15` produces both changes in an ordered Mosx batch and a final `15` in the journal and Colyseus. In a separate probe, `15 → 20 → 15` made Mosx's journal send no frame. Colyseus still emitted two bytes and the subscribed decoder reported zero changes. This is why latest-value coalescing and suppressing every net-zero update are separate performance properties. Use an application event when a hit, purchase, or action must be observed even if state returns to its starting value.

## Dynamic schema change

“Schema change” can mean changing data, changing a model contract, or changing the codec session. These have different failure modes.

### Runtime data shape

Mosx can add and delete keys inside a tracked plain object or Map, change a value from a scalar to an object, and then patch the new object's descendants. In the probe, the receiver joined with an empty dictionary and replayed the following changes in its original session. The property was named `x/y~z`, so its pointer escaped both special characters. [Mosx tree and collection rules](native-runtime.md) · [Mosx tracker](https://github.com/udamir/mosx/blob/master/src/tracker.ts)

```text
initial     /data = {}
add         /data/x~1y~0z        1
replace     /data/x~1y~0z        { nested: true }
replace     /data/x~1y~0z/nested false
final       /data = { "x/y~z": { nested: false } }
```

Colyseus can add and remove string keys in `MapSchema`, resize an `ArraySchema`, and populate previously absent declared fields. Collection items follow the declared child type, including known subclasses of a declared schema base. A data-defined key therefore belongs inside a declared Map when the value has a common type. For user-defined attributes with mixed value shapes, model them with declared variants or a typed envelope and application-level validation. An arbitrary property assigned to a `Schema` instance stayed local in the probe. [Dynamic map keys, field definitions and inheritance](https://docs.colyseus.io/state/schema)

### New classes and fields after clients connect

**Mosx model placement.** The probe declared a new Mosx class after public and owner subscriptions were active, placed instances under an existing field and within tracked collections, and then mutated their fields. The owner replayed the instances and a late joiner got a matching snapshot. Mosx projects model instances to plain objects. PatchPack can encode a compatible declared shape or use a dynamic map representation when the existing type table has no fit. The receiver gets the object's data without its server class or methods. [Mosx snapshot implementation](https://github.com/udamir/mosx/blob/master/src/tree/snapshot.ts) · [Mosx serializer session setup](https://github.com/udamir/mosx/blob/master/src/serializer/schema.ts) · [PatchPack type selection](https://github.com/udamir/patchpack)

**Mosx live declaration edits.** Applying `mx` to an extra field on the already tracked root and then assigning it produced `BAD_PATH` for `/hot`, and the active encoded view subsequently reported it was out of sync. The tracker caches model layouts and the serializer builds the encoder's type table when the view opens. Keep runtime extensions under an already declared object or Map; version the application model when adding or retyping declared fields. [Tracker attachment](https://github.com/udamir/mosx/blob/master/src/tracker/ordered.ts) · [SchemaSerializer session lifecycle](https://github.com/udamir/mosx/blob/master/src/serializer/schema.ts)

**Colyseus model placement.** A subtype defined before construction of the root Encoder arrived, including its subtype field, through a reflected decoder. A subtype defined afterward was absent both from the existing Encoder's type context and from an Encoder using the same cached root class. A newly declared root class built a fresh context and a fresh handshake successfully carried the subtype. Establish the full model family before creating production Encoders. [Type reflection and inheritance](https://github.com/colyseus/schema) · [Colyseus inheritance](https://docs.colyseus.io/state/schema#inheritance-support)

### Deployment and late joins

| Scenario | Mosx | Colyseus Schema |
| --- | --- | --- |
| A new client joins the same version | Send a snapshot for the same view and delivery mode. It uses the current session layout so later frames can be shared with existing clients. | Send a compatible handshake where needed and a full state for that client's view, then switch to tick deltas. |
| A client sees a new optional data key | The receiver can decode the key generically. Application code still needs to tolerate additive data. | Use a dynamic Map key or a field already in the agreed schema. |
| Add a declared field across releases | Start a new model/encoder session for the new contract when required. An updated self-describing snapshot supplies wire layout, while the app owns contract compatibility. | Append fields and reserve retired slots with deprecation. Test actual schema pairs and SDKs used in deployment. |
| Rename, reorder or retype | A path/name change is an application contract change. Adapt consumers or roll over the versioned stream. Dynamic data can be migrated with explicit operations where appropriate. | Field declaration order is wire-significant. A same-type reorder silently swapped numeric fields in the test. Treat retyping or reindexing as a protocol change. |
| Missed frame or switching streams | Reinitialize from a snapshot of the correct view and mode. Use transport sequence/version identifiers if there is any gap or mix-up risk. | Use a fresh full state or reconcile a compatible decoded tree with `decodeResync()`. Incremental deltas need the matching reference graph in delivery order. |

In the simple Colyseus append-field probe, the older decoder kept the common fields and warned about the unknown trailing slot. The newer decoder read the older data with the new field absent. This checks one JavaScript pair and one full snapshot. Nested references, subsequent collection patches, and native client SDKs require their own rolling-upgrade checks. Reflection creates a fresh decoder from an encoder's current type context. It provides the join-time wire layout and does not migrate a running client's decoder in place. [Colyseus versioning](https://docs.colyseus.io/state/schema#versioning-and-backwardsforwards-compatibility) · [Colyseus Reflection](https://github.com/colyseus/schema)

Mosx's `snapshot()` and `snapshotBatch()` verify and serialize an existing healthy session for a late join. They are distinct from PatchPack `reset()`, which rebuilds the session layout. A poisoned encoded view needs a fresh session and fresh snapshots for the affected subscribers. The transport must queue deltas during snapshot installation, route by view and mode, and handle resynchronization explicitly. [Mosx batch session lifecycle](batch-delivery.md) · [SchemaSerializer implementation](https://github.com/udamir/mosx/blob/master/src/serializer/schema.ts)

## Different client views

### Fog of war and private inventory

The server owns one world keyed by stable entity IDs. For each player, the area-of-interest query selects which entities the player can see. The player's inventory is a separate private branch. Neither library calculates spatial visibility.

```text
Player A moves. Guard G leaves the radius and Chest C enters.
  A loses G before any new out-of-range value can be sent.
  A receives C with the final fields from that tick.
  A receives only the inventory updates for A.
  B retains its own view and receives changes only for its visible IDs.
```

| Implementation | What the application owns | What the replication library owns |
| --- | --- | --- |
| Mosx ordered tags | Assign a tag to each private inventory, grant or revoke actor tags, and subscribe each player with their tag. | Gate fields, compute visibility diffs, and replay projected operations. Frequent tag changes can project roots before and after the change for active views. |
| Mosx journal | Query the spatial index, calculate `leave` and `enter`, pass dirty entity IDs, and submit private inventory operations. | Route changes to existing viewers, bootstrap new memberships from final records, and encode each channel. |
| Colyseus StateView | Declare view-controlled actor and inventory maps, attach instances to state before granting access, and update each player's view. | Track mutations on the authoritative schema, share public encoding, and deliver collection changes and per-instance field grants. |

For a shared arena, Mosx can use one public entity stream with per-client metadata streams. This optimized mode shares all entities with subscribers. Choose the independent view mode for per-client entity membership. An entity's projected record is canonical for every viewer who sees that ID. A team-specific health redaction or a lower-detail representation of the same entity calls for separate projections or a private overlay. Colyseus can grant different declared field groups on the same instance and can bound the backlog of additions for its experimental streamed collections. It still needs a distinct representation for recipient-specific derived values. [Mosx interest and public/private streams](production-tick.md) · [Colyseus StateView](https://docs.colyseus.io/state/view) · [Colyseus streaming](https://docs.colyseus.io/state/streaming)

### Mosx tag projection

1. Mark a model field `@mx.private` or a model class `@mx.Object.private`. Subscribe with a set of client-side audience tags, for example `{tags: ["team:blue", "user:42"]}`, supplied by trusted server code.
2. Each Mosx model gets effective tags from its local tag set plus its virtual owner's tags. `Mosx.setParent()` changes virtual ownership. Collection and property placement still determine JSON Pointer paths.
3. For each private field or private ancestor on the physical tree path, the subscriber's tag set must intersect that gate's effective tag set. A tag match on one gate does not open a different private gate. A plain object or Map inside an already visible field supplies dynamic data but has no decorated per-key privacy policy of its own.
4. Adding/removing model tags or changing virtual ownership triggers a comparison of the view before and after the change. The tracker sends the operations needed for existing receivers to converge. Changing the audience tags associated with a connection generally means switching subscription and installing a fresh snapshot of the new view.
5. The tracker shares work for equivalent normalized tag sets with matching `spy` and `reversible` options. Different audiences each have their own projected document and stateful encoding session. Per-patch and batch modes have separate encoder state.

```text
public receiver   tags = []
owner receiver    tags = ["owner"]

grant "owner" on the virtual owner
  → owner: add private map entry, replace hidden array slot with value
  → public: no private data operations

revoke "owner"
  → owner: remove the map entry, replace the array slot with undefined
  → public: no private data operations
```

The public array already has the hidden element's position. Reserving positions gives views stable source indexes at the cost of disclosing array shape. Use a Map for identities whose existence should be absent from the projected data. The example uses the default `privateMapValuePatch` policy. A filtered snapshot and its delta stream must use the same options. Operation filters are available for raw/stateless use, while stateful streams require every operation in sequence. [Tag propagation](https://github.com/udamir/mosx/blob/master/src/admin.ts) · [Visibility gates and diff](https://github.com/udamir/mosx/blob/master/src/tracker/ordered.ts) · [Snapshot projections](https://github.com/udamir/mosx/blob/master/src/tree/snapshot.ts)

### Colyseus StateView membership

1. Mark a field or collection with `.view()` or `@view()`. Fields outside a view-controlled subtree are normally shared.
2. Attach a `StateView` to a client. Call `view.add(instance)` or `view.add(instance, tag)` after the instance is attached to the server state. Instance grants can reveal a field group or make an entry reachable through a filtered collection. Numeric tags are per-instance field groups in 5.0.52. Positive power-of-two tags can be combined as masks.
3. Call `view.remove(instance, tag)` to revoke the corresponding tagged fields while keeping an otherwise public instance. Remove whole visible entries through a view-controlled collection. Nested grants can introduce the ancestor links required to reach the instance.
4. For a collection whose present and future members should all be visible to a client, use `view.subscribe(collection)`. Individual `add()` calls support selective interest. Streamed collections can queue and prioritize additions per view. For changing spatial or business rules, the application computes membership and applies the transitions.
5. Use one `StateView` for clients with equivalent membership and update policy. Full snapshots and deltas combine the shared portion and the filtered portion. Decoder callbacks expose changes as field updates and collection entries.

```text
public map    players["a"], players["b"]
tagged field  player.secret with numeric tag 1

view A        add(a, 1)
  → values:   a.secret present, b.secret absent
view B        add(b, 1)
  → values:   a.secret absent, b.secret present

view A        remove(a, 1), add(b, 1)
  → delta:    a.secret cleared, b.secret added
  → view B:   existing visibility preserved
```

In the probe, a filtered array containing server items `[x, y]` gave a client granted only `y` the array `[y]`. A second client saw an empty array. Use a stable item ID for cross-client references because client array positions can differ. The tagged Map probe preserved the selected key and emitted its removal on revoke. [Colyseus StateView membership, sharing and callbacks](https://docs.colyseus.io/state/view) · [Colyseus encoder source](https://github.com/colyseus/schema/tree/5.0.52/src/encoder)

### Privacy and topology consequences

- Revocation removes data from future replicas. Clients can keep data that they previously received. For an owner transfer, explicitly test both old and new audiences, their reconnect snapshots, and any queues or logs that retain frames.
- In both tested default bootstraps, a private field's **name was present in the bytes while its value was absent**. Mosx includes the registered PatchPack type table in snapshots. Colyseus Reflection includes schema field names before state is decoded. Use a separate public contract if schema names are sensitive. [Mosx SchemaSerializer](https://github.com/udamir/mosx/blob/master/src/serializer/schema.ts) · [Colyseus Reflection source](https://github.com/colyseus/schema/blob/5.0.52/src/Reflection.ts)
- Mosx reversible patches can carry previously visible values on replacement or revocation. They can extend the lifetime of sensitive data in logs and transport queues. `spy` bypasses view gates. In-process callbacks receive live state references in addition to isolated payloads, and a public computed getter can deliberately expose information derived from private data. [Mosx callback and view options](https://github.com/udamir/mosx/blob/master/src/tracker/types.ts) · [Mosx patch construction](https://github.com/udamir/mosx/blob/master/src/tracker/ordered.ts)
- Mosx's single-parent tree makes an object's physical path unambiguous. Store shared entities once and link using IDs. Colyseus reference identity supports shared instances. Treat a shared schema instance as one object when designing grants. If one path should expose less information than another, separate public summaries from private details and test every reachable path. [Mosx runtime constraints](native-runtime.md) · [Colyseus reference tracking](https://github.com/colyseus/schema)
- Both allow application-specific views. Mosx applies the same private-field rule across an instance using effective tags, so independently chosen field groups typically call for splitting private data into child models with separate tags. Colyseus can declare multiple tagged field groups on one object, then maintain membership per viewer and instance. Use a separate projection when the client needs a transformed value, a different field meaning, or a wholly different response shape.

## Where flexibility costs more

### Data and identity

- Mosx tracked models have one physical parent. A player referenced by faction, party and world is typically stored once and linked by ID. Colyseus preserves an instance shared across multiple schema references. The JavaScript probe verified that both client paths referred to the same object and observed the same mutation. Shared identities simplify navigation but require attention to grants through alternate paths.
- Keep high-churn or heterogeneous extension data under Mosx records or Maps. A Mosx Map projects keys to strings, so keys such as numeric `1` and string `"1"` cannot coexist in the same tracked map. Sets project as arrays. An undecorated mutable class projects its own enumerable string-keyed fields, so client records do not carry the original class behavior. [Mosx native runtime](native-runtime.md)
- Colyseus Maps have dynamic keys and one declared element type. Known subclasses let a collection carry variants within an agreed family. Each Schema structure allows up to 63 serialized fields, including inherited fields. Larger records need to be modeled across child structures. This favors a deliberately modeled network contract and adds work for arbitrary document input. [Colyseus metadata limit](https://github.com/colyseus/schema/blob/5.0.52/src/Metadata.ts) · [Schema collections and inheritance](https://docs.colyseus.io/state/schema)

### Wire contracts and clients

- **Mosx and PatchPack.** The standard decorator uses adaptive JavaScript numbers. A compatible decoder reads the number tag directly from the wire. This makes generic decoding straightforward for the values JavaScript can represent, while `number` cannot represent every native 64-bit integer exactly. Use a portable application representation such as a decimal string for opaque IDs outside the safe integer range. The PatchPack wire specification describes values, snapshots and patches. A production C++, C# or Java consumer still needs a compatible decoder, including any Mosx envelope it uses, and conformance tests against its actual bindings. Standard `@mx` therefore uses a self-describing numeric representation. Native decoder integration remains separate. [PatchPack wire specification](https://github.com/udamir/patchpack/blob/master/SPEC.md)
- **Colyseus.** Explicit widths and quantized numeric fields can encode a stronger network contract. In JavaScript, the `int64` fields represented by a `number` still have JavaScript precision limits. Use an appropriate BigInt field where the target SDK supports it. Generated schema classes and maintained SDKs can reduce integration work. Check which runtime and feature versions each actual target supports. The upstream 5.0.52 README lists C++ code generation and marks its listed C++ decoder as out of date. [Numeric types and quantization](https://docs.colyseus.io/state/schema) · [5.0.52 generator and decoder targets](https://github.com/colyseus/schema/tree/5.0.52#generating-client-side-schema-files-for-strictly-typed-languages)

### Delivery and recovery

Mosx's PatchPack routes use ordered stateful streams. The application controls framing, sequence checks, resnapshot and separate transient messages. A broken bound replica must be reset from a valid snapshot. Callbacks that receive live objects can retain addresses into the old tree. After reset they need to rebind to the new replica. [Mosx tick replay contract](production-tick.md)

Colyseus offers snapshot-only and patch-only field delivery. Its experimental unreliable modifier depends on a compatible Room transport. A normal WebSocket room cannot use it to deliver ongoing unreliable field updates. Treat patch-only fields as part of a state update interval. An explicit event channel is still needed for delivery of every semantically significant action. On a compatible full-state reconnect, the standalone `decodeResync()` API can remove missing entries and keep surviving instance identity. The local probe verified both actions. Reserve it for full snapshots. [Colyseus delivery modifiers](https://docs.colyseus.io/state/schema#delivery-modifiers) · [5.0.52 decoder](https://github.com/colyseus/schema/blob/5.0.52/src/decoder/Decoder.ts)

## Performance in the verified game runs

| Scenario | Mosx ordered ms/tick | Mosx journal ms/tick | Colyseus ms/tick | Journal / Colyseus bytes per tick |
| --- | ---: | ---: | ---: | ---: |
| FPS | 2.369 | 0.641 | 0.965 | 29,290 / 38,017 |
| RPG | 0.990 | 0.319 | 0.711 | 12,829 / 17,711 |
| Arcade | 4.674 | 0.507 | 1.503 | 77,901 / 83,728 |
| Racing | 0.299 | 0.079 | 0.113 | 5,413 / 5,567 |

These are medians across five fresh-process runs of 120 measured ticks, with 48 warm-up ticks per run. Times include producer replication, owned-buffer delivery, and all client decodes. The measurement boundary excludes spatial queries, snapshot setup, sockets, and rendering. Bytes are total across recipients. The RPG fixture has 100,000 world objects and 24 players. Every recipient's replay and view privacy were verified over a separate 96-tick run. The game comparison used standard numbers on both sides. [Game workloads and measurement model](performance.md) · [Game benchmark runner](https://github.com/udamir/mosx/tree/master/benchmarks/rpg)

The journal was faster than Colyseus in these traces and delivered fewer bytes. It starts with explicit entity and interest deltas. Colyseus tracks the source mutations before it encodes. The ordered Mosx adapter emitted intermediate operations and ran slower in all four comparisons. It exercised projection per client and bound replay, so the timings should not be read as a benchmark of every Mosx tag configuration. Colyseus encodes public state once per tick and can share compatible views as well. The engine choice depends on whether the app can supply deltas and on how many recipients need distinct data.

Test different visibility fractions and churn, unique views, joins per second, structured-field edits, client callbacks, and transport buffer retention before extrapolating. The earlier upstream-style run had different results for a small room and an encode-only hot loop. [Colyseus optimization guide](https://docs.colyseus.io/state/optimization) · [Upstream-style benchmark](bound-replay-benchmarks.md)

## Choice by application

| Requirement | Prefer | Reason |
| --- | --- | --- |
| Existing Colyseus app, typed game state, little extra replication code | Colyseus with Rooms | Mutations feed the built-in replication path. Room and SDK own session mechanics. |
| A simulation with dirty entity IDs, custom spatial interest queries and an existing transport | Mosx TickJournal | The game can reuse changes it already computes and choose exactly what to publish at each tick. |
| User-defined forms, feature configuration or heterogeneous records | Mosx ordered tracker | Data can evolve inside tracked dictionaries without hardcoding every key into a wire schema. |
| Computed server state or individually meaningful operations | Mosx ordered tracker | Computations and operations can be observed independently of the final replicated state. |
| Field-level grants and shared references on strongly typed objects | Colyseus StateView | Visibility attaches to instances and declared field groups. Reference identity is part of the replication model. |
| Clients in several languages with minimal integration work | Check Colyseus SDKs first | Generated types and existing client decoders can reduce work. Confirm the exact target and feature versions. |

For an RPG with continuous movement and private inventories, the simplest choice depends on who already owns the multiplayer loop. With Rooms, keep the world and inventory on the declared schema and use StateView membership. With a custom authoritative simulation that already emits dirty IDs and spatial enter/leave decisions, use the Mosx journal for the world and explicit inventory patches. Add an ordered observer or application event stream only where an intermediate action matters to a real consumer.

## Runtime verification and limits

The current JavaScript probes checked last-write and scalar net-zero behavior, an escaped dynamic key changing from scalar to object in an open Mosx stream, an explicit field deletion in the journal, Colyseus shared reference identity, Mosx rejection of duplicate physical parents, and Colyseus reconciliation from a full snapshot. The game replay checks covered distinct views, private inventory and changing membership. The schema evolution and filtered-array observations above use the earlier JavaScript probes and the versioned implementation. Native SDK behavior and network delivery under loss or reordering were outside the benchmark.
