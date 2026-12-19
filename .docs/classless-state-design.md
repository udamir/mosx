# Class-free state definitions for Mosx

## Recommendation

Add a **schema-first factory** as the primary class-free API. Give it a field-builder style familiar to Colyseus users, and materialize ordinary tracked objects. Pair it with a smaller **object-first entry point** for dynamic state. Keep **explicit tick publication** for simulations that already know what changed and who should see it.

The schema-first API is implemented. `trackState()` is an object-first proposal. The tick-journal example uses the existing runtime API. [Schema builder reference](schema-api.md)

## A. Schema-first factory

Colyseus describes fields through `schema({...})` and `t.*` builders. Its function returns a constructor. The Mosx builder returns a reusable descriptor, and a separate factory creates tracked records from it. `schema(name, s => ({ ... }))` passes the field builder to the callback. The callback returns the fields in declaration order. [Colyseus schema builder](https://docs.colyseus.io/state/schema)

```ts
import { createState, schema, Mosx } from "mosx"
import type { InferState } from "mosx"

const Actor = schema("game.Actor", s => ({
  x: s.number().default(0),
  y: s.number().default(0),
  hp: s.number().default(100),
  attributes: s.record(s.json()),
}))

const World = schema("game.World", s => ({
  actors: s.map(Actor),
}))

type ActorState = InferState<typeof Actor>

const world = createState(World)
const tracker = Mosx.createTracker(world)
tracker.onPatch(patch => recordChange(patch))

world.actors.set("guard", createState(Actor, { x: 5, y: 5 }))
world.actors.get("guard")!.attributes.faction = "blue"
```

A defined model has a fixed set of declared fields. Use an open record or Map inside it for runtime keys. In this example, `attributes` can evolve independently of the actor layout. Collections have fresh empty defaults, and mutable explicit defaults use factories. Scalar defaults, optional fields, and required fields are distinct. The inferred input type lets callers omit defaulted fields, while the output type exposes their initialized values. Published layouts stay stable within a session.

Start with explicit factories for child models. Later, a descriptor-backed collection could adopt compatible plain values by materializing owned tracked records. An already-tracked object with a different parent fails the normal ownership check. For adopted objects, callers should mutate the records read back from Mosx collections.

### Calculated fields and extension

Use `schema(name, buildFields, options?)` for a standalone definition and `schema(name, base, buildFields, options?)` for an inherited definition. Pass the base descriptor directly as the second argument or spread `...s.copy(Base)` inside the field callback. Both forms inherit the same metadata and accept one base. Options follow the field callback. List calculated fields inline with `s.number().computed(selector)`. Supply the record type as `schema.for<Model>()` so TypeScript can type selector reads, including reads of other calculated fields. A schema with only writable fields may continue to infer its shape from the callback.

```ts
interface LivingActorState extends ActorState {
  readonly isAlive: boolean
}

const LivingActor = schema.for<LivingActorState>()("game.LivingActor", Actor, s => ({
  isAlive: s.boolean().computed(actor => actor.hp > 0),
}))

interface PlayerState extends LivingActorState {
  maxHp: number
  readonly healthRatio: number
}

const Player = schema.for<PlayerState>()("game.Player", LivingActor, s => ({
  maxHp: s.number().default(100),
  healthRatio: s.number().public().computed(player =>
    player.maxHp > 0 ? player.hp / player.maxHp : 0,
  ),
}))

const player = createState(Player, { hp: 80 })
player.hp = 60
console.log(player.healthRatio, player.isAlive) // 0.6, true
```

- **Calculated values.** Expose each calculation as a read-only property. Its inputs are ordinary tracked reads, including other calculated fields on the same record regardless of declaration order. Reuse Mosx's computation engine for dependency tracking, equality checks, and batching. Require pure selectors and use the existing mutation and cycle guards. Initial values can supply writable fields only.
- **Replication.** A calculated field is local by default. `.public()` publishes its result in snapshots and ordered patches when the result changes. Use `.public()` or `.private()` to declare the audience when enabling replication, including for results derived from private data. The receiver gets the produced value. With `TickJournal`, the publisher explicitly includes the result in its entity projection or dirty fields.
- **Inheritance.** Extend one base descriptor by copying its field definitions, defaults, computed definitions, and visibility rules into a new flattened layout. Preserve base field order and append the new fields. Give the result its own name. An inherited calculation runs against the derived record, so it tracks that record's values. Require explicit overrides for inherited names. Keep overridden fields in their existing slots, validate inherited selector types, and reject accidental collisions.
- **Plain-object reuse.** Reuse independent field groups with an explicit spread, such as `schema("game.Vehicle", s => ({ ...positionFields(s), speed: s.number() }))`. For initial data, apply explicit own-property values over schema defaults, for example `createState(Player, { ...spawnDefaults, hp: 80 })`. Treat inherited prototype properties as outside the declared model. Use descriptor extension when base defaults, visibility, or computed behavior should travel with the fields.

[Existing computed runtime](https://github.com/udamir/mosx/blob/master/src/reactivity/computation.ts)

### Private fields

Use `.private()` for fields shared with tagged viewers and `.noSync()` for state that never enters a replication view. Both kinds remain available to server code and calculated fields on the live record.

```ts
interface OwnerStateRecord extends PlayerState {
  inventory: Map<string, number>
  lastInputSequence: number
  readonly totalQuantity: number
}

const OwnerState = schema.for<OwnerStateRecord>()("game.OwnerState", Player, s => ({
  inventory: s.map(s.number()).private(),
  lastInputSequence: s.number().default(0).noSync(),
  totalQuantity: s.number().private().computed(player =>
    [...player.inventory.values()].reduce((total, quantity) => total + quantity, 0),
  ),
}))

const owner = createState(OwnerState)
const ownerTag = "player:42"
Mosx.addTag(owner, ownerTag)

const tracker = Mosx.createTracker(owner)
const ownerView = { tags: [ownerTag] }
const ownerSnapshot = tracker.snapshot(ownerView)
const publicSnapshot = tracker.snapshot()
```

| Field | Server record | Owner view | Public view |
| --- | --- | --- | --- |
| `hp`, `healthRatio` | Yes | Yes | Yes |
| `inventory`, `totalQuantity` | Yes | Yes | Omitted |
| `lastInputSequence`, `isAlive` | Yes | Omitted | Omitted |

- **Authorization.** The server assigns both record tags and subscriber tags. Use the same view options for the snapshot and live patches. Private fields use the ordered tracker's tag rules, including removal from replayed state when access is revoked. A tracker `spy` view can include tag-gated fields. Server-only fields and local calculations are excluded from replication even for `spy`.
- **Inheritance and types.** Extending a definition preserves every field's visibility, including inherited calculations. Changing inherited visibility requires an explicit override. The authoritative TypeScript shape includes server fields. A generic client projection treats tag-gated fields as optional and excludes server-only fields and local calculations. This is replication visibility. JavaScript code holding the live server object can read its properties.
- **Tick publication.** Build the shared entity projection from public fields. Put inventory and its calculated quantity in owner-only metadata. When ownership changes, remove private metadata from the old view and send a current projection to the new view.

[Ordered tracker views](tracker-api.md) · [Tick journal views](production-tick.md)

### Decorator parity

The builder and decorator APIs share tracking and replay. The builder uses explicit defaults, initialization types, and record-local privacy gates. Review migration cases against the paired examples. [Side-by-side state definition examples](state-definition-examples.md)

| Current definition | Proposed builder equivalent |
| --- | --- |
| `@mx.Object` | `schema(name, buildFields)` |
| `@mx.Object.private` | `schema(name, buildFields, { visibility: "private" })`, with tags on the instantiated record |
| `@mx` and typed scalar decorators | `s.any()`, `s.string()`, `s.number()`, `s.boolean()` |
| `@mx.object`, `@mx.array`, `@mx.map`, `@mx.set` | `s.object(Model)`, `s.array(item)`, `s.map(value)`, `s.set(item)` |
| `@mx.private` and its typed variants | `.private()` on the corresponding field builder |
| `@mx.computed` and `@mx.computed.private` | `s.number().public().computed(selector)` or `.private()` |
| `@mx.observable` and its `ref`, `shallow`, `deep`, and `struct` variants | `.noSync()` with the matching observation mode, for example `.noSync({ observe: "shallow" })` |
| Class-level field inheritance and overrides | A positional base or `...s.copy(Base)` with explicit replacement of inherited field or computed declarations, and explicit model visibility changes when needed |

Private model visibility gates the whole record, including fields that are public within it. A decorated computed getter already participates in replication. Choose `.public()` or `.private()` to preserve its visibility when migrating it. For safe migration, an override keeps the inherited layout slot and must be checked against the selected wire layout and the types expected by inherited calculations. Move constructor-specific default logic into field default factories or a `createState()` wrapper. Application methods and class identity remain concerns of application code.

**Pros**

- Discoverable TypeScript and JavaScript API with a readable runtime contract.
- A reusable place to define defaults, known field types, and optionality. Language-specific clients can consume an independently versioned contract.
- Stable named layouts can seed PatchPack type declarations and prepared scalar paths. Open regions still use dynamic keys.

**Cons**

- Repeats information projects may already have in types or validators.
- Requires decisions about invalid input, validation timing, and deployed schema evolution.
- Descriptor work or validation on every mutation can add cost. Advanced composition and computed fields require clear TypeScript inference and lifecycle rules.

## B. Object-first tracking

`trackState(initial)` takes an existing data shape and infers what it can from the initial value. It returns an owned tracked root and its tracker. Define application types separately when inference from the initial values is too narrow.

```ts
import { trackState } from "mosx"

type PointOfInterest = {
  x: number
  y: number
  attributes: Record<string, string | number>
}

const { state, tracker } = trackState({
  locations: new Map<string, PointOfInterest>(),
})
tracker.onPatch(patch => recordChange(patch))

state.locations.set("camp", { x: 4, y: 6, attributes: { tier: 1 } })
const camp = state.locations.get("camp")!
camp.attributes.biome = "marsh"
```

The proposed function adopts initial data and inserted records as observable state. Updates through a previously retained raw input object lie outside observation, so users should mutate the returned model. An empty Map or dictionary may need an explicit type. Inputs from a network or storage require application validation or a supplied validator before tracking begins. Sensitive fields belong in separately projected data or an explicit view policy.

**Pros**

- Lowest adoption effort for existing DTOs, tooling, content editing, and dynamic documents.
- Retains normal object, array, and Map operations with optional application-level typing.
- Dynamic keys work naturally. Application schemas can evolve independently of the reactive runtime.

**Cons**

- TypeScript's inferred shape is erased at runtime. Runtime validation and cross-language contracts need separate definitions.
- Stable PatchPack type layouts need explicit configuration. Dynamic shape encoding may use more bytes than a seeded layout.
- Proxies and identity boundaries need clear rules. Mutating a retained input reference can produce a stale replica.
- Defaults, required fields, and privacy rules have to live elsewhere.

## C. Explicit tick publication

Use plain typed simulation data and publish entity changes and interest deltas through the existing journal. A typed helper can be considered later if projects repeatedly write the same adapter.

```ts
import { TickJournal } from "mosx"

const journal = new TickJournal({
  encoder: { types: { Position: ["x", "y"] } },
})

const playerView = journal.openView({
  entities: [
    ["guard", { x: 5, y: 5 }],
    ["scout", { x: 8, y: 2 }],
  ],
  snapshot: () => ({ inventory: { potions: 2 } }),
})

journal.publish({
  changes: [
    ["guard", { x: 10, y: 0 }],
    ["guard", { x: 15, y: -5 }],
  ],
  views: [{
    view: playerView,
    leave: ["scout"],
    enter: [["chest", { x: 9, y: 2 }]],
  }],
})
```

The client receives the guard's final position, the scout's removal, and the chest's full current projection. The view snapshot contains only that player's inventory metadata. Inventory changes use ordered metadata patches, and the snapshot source must stay current for late joins or recovery. Coalescing entity field changes and dropping scalar net-zero updates are journal behavior. The journal's canonical entity projection is shared across viewers of that ID.

**Pros**

- Uses the current production journal. A simulation already emitting dirty IDs can publish without adding an observation path.
- The application decides which changes have meaning at a tick boundary and which entities enter or leave a view.
- Offers the clearest cost model for large worlds. Work follows dirty entities and affected memberships.

**Cons**

- The application owns dirty-field completeness, full entry data, spatial queries, and publication order.
- Coalescing omits intermediate entity mutations. Use a distinct ordered feed or event stream for actions that consumers must observe individually.
- A TypeScript entity type still needs a runtime contract when consuming external data.
- Per-view metadata with an independently changing shape needs an explicit projection and matching patches.

[Journal examples and replay contract](production-tick.md)

## Comparison

| Dimension | Schema-first | Object-first | Explicit tick |
| --- | --- | --- | --- |
| First working model | Define fields and create a record | Pass an existing object | Publish a projection and a delta |
| Type source | Runtime descriptor with inferred types | Initial value and optional TS type | Domain types and optional wire layout |
| Runtime validation | Descriptor checks at defined boundaries | Application validator | Simulation or projection boundary |
| Dynamic fields | Explicit open regions | Natural throughout the document | Canonical record fields and ordered metadata |
| Ordered operations | Through the existing tracker | Through the existing tracker | Separate ordered feed when required |
| Visibility | Descriptor gates or explicit projection | Explicit projection or view policy | Explicit membership and private metadata |
| Main implementation risk | Metadata, defaults, and type inference | Ownership and raw-input mutation | Incorrect or incomplete change publication |
| Best fit | Reusable state contracts | Existing objects and extensible documents | High-frequency simulations with deltas |

## Common runtime design

```text
Descriptor + initial values             Plain input object
        │                                     │
        ▼                                     ▼
Resolve defaults and field policies     Adopt a tracked root
        └──────────────────┬──────────────────┘
                           ▼
                    Mosx observation
                           ▼
                  Ordered tracker and views
                           ▼
                 Raw patches or PatchPack

Explicit entity changes + membership
        → TickJournal → PatchPack → TickReplica
```

- **Registration and observation.** Store the definition on model administration metadata or in a WeakMap keyed by the tracked record. Resolve it through a common entry point used by tree traversal, snapshot projection, and tracking. The existing lookup reads constructor metadata. The factory needs per-model metadata and must avoid mutating the global `Object` constructor. `Mosx.inject({})` creates administration. The factory must also register the fields and install observation. Reuse field observers and reactive containers. Compile field lookup once per descriptor and benchmark any write-time validation.
- **Application contract and wire layout.** Seed PatchPack from explicit descriptor names and ordered property lists. Validate name collisions inside the session's descriptor set. A decoded record remains plain data. If application logic distinguishes structurally identical variants, include an explicit discriminator in the state. Application validation and numeric wire representation are separate. A field declared as `number` keeps standard PatchPack number encoding. Incompatible state contracts require a new version and negotiated snapshot. Runtime data inside declared open fields can evolve within the current session.
- **Privacy and ownership.** Reuse the ordered tracker's tag gates and revocation semantics. Exclude server-only fields and local calculations from replication layouts and projections before encoding. Use string keys for new replicated entity dictionaries and links by ID for shared relationships. Keep one physical parent per observed record. Use owned projections and buffers for callbacks and transports. Leave private inventory policy and spatial interest decisions with the server.
- **Performance boundary.** State definition describes data. Ordered tracking and tick publication remain separate choices. The journal should route dirty data through its membership index. A schema builder should add no periodic world scan or per-client full-document diff.

[Current model metadata](https://github.com/udamir/mosx/blob/master/src/mosx.ts) · [Snapshot projection](https://github.com/udamir/mosx/blob/master/src/tree/snapshot.ts) · [Field observation](https://github.com/udamir/mosx/blob/master/src/reactivity/fields.ts) · [Schema serializer](https://github.com/udamir/mosx/blob/master/src/serializer/schema.ts)

## Implementation order and acceptance

1. **Start with the schema-first factory.** Cover the decorator parity table, optional fields and defaults, open JSON records, and explicit layout names. Reuse normal tracker and serializer entry points. Add object-first tracking when it can share the same root and ownership contract.
2. **Verify types and replay together.** Cover required input, default inference, parent collisions, dynamic nested edits, key escaping, late joins, reversible patches, view grants and revocations, and Buffer ownership. Verify local observation modes, public and private computed publication, whole-record visibility, and inherited overrides for both definition forms. For the same codec layout and input operations, check emission bytes as well as reconstructed state.
3. **Benchmark definition independently from delivery.** Compare decorated and factory-created models using the same ordered scenario, then run the same journal with each source of dirty fields. Report startup, producer and replay time, tick bytes, allocations, and privacy parity in FPS, RPG, arcade, and racing. The class-free factory should reuse existing hot paths.
