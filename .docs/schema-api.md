# Schema builder API

Use `schema()` to declare a state model and `createState()` to create a tracked record. The builder works without decorators or TypeScript decorator settings. Schema records use the same `Mosx` tracker, access tags, and serializers as decorated records.

## Define and create state

```ts
import { createState, Mosx, schema, SchemaSerializer } from "mosx"

const Player = schema("game.Player", s => ({
  id: s.string(),
  x: s.number().default(0),
  y: s.number().default(0),
  title: s.string().optional(),
  inventory: s.map(s.number()).private(),
}))

const player = createState(Player, { id: "p1" })
Mosx.addTag(player, "player:p1")
const tracker = Mosx.createTracker(player, { serializer: SchemaSerializer })
const ownerView = { tags: ["player:p1"] }

const unsubscribe = tracker.onPatch(({ encoded }) => {
  // Forward this frame to the connection owning player:p1.
}, ownerView)
const initialFrame = tracker.snapshot(ownerView)

player.x = 5
player.inventory.set("potion", 3)
unsubscribe()
```

A schema name labels a declaration within a tracker. Give published models stable names and avoid duplicates in the same model tree. Include an explicit state field for subtype information clients need. Send each view its snapshot before its subsequent frames. [Tracker API](tracker-api.md)

| Field builder | Server value | Replicated value |
| --- | --- | --- |
| `s.string()`, `s.number()`, `s.boolean()` | Scalar | Scalar |
| `s.any()` | Application-defined value | Value supported by the selected serializer |
| `s.json()` | JSON value with reactive nested edits | JSON value |
| `s.object(Child)` | Tracked child created with `createState(Child)` | Projected record |
| `s.lazy(() => Child)` | Same child contract, resolved lazily | Projected record |
| `s.array(item)`, `s.set(item)` | Array or Set | Array |
| `s.map(item)`, `s.record(item)` | String-keyed Map or record | Keyed record |

Writable fields are required unless they have `.default()`, `.optional()`, or a collection's implicit empty default. Supply mutable defaults with `default(() => value)`. Each instance then receives fresh state. Omit an optional field or assign `undefined` to clear it. Builder snapshots omit cleared fields and raw patches use `add` and `remove` for presence changes. A supplied `undefined` only clears an optional field. Add `.nullable()` to allow `null` as a present value. Add an explicit validation layer where your application needs semantic constraints beyond the field type.

Use a single tracked child at each ownership location. Use entity IDs for shared relationships. Place runtime keys in a declared record or Map. A fixed schema record accepts assignment through its declared writable fields. Use container methods or record-key edits for dynamic entries.

## Inline computed fields

Use `schema.for<Model>()` when a selector reads other fields. This form checks the selector against the supplied model and still infers which initialization fields are required, defaulted, or computed. The shorter `schema<Model>(name, callback)` form types selectors and checks required input at runtime. Use `schema.for<Model>()` when callers need precise initialization and projection types.

```ts
import { createState, schema } from "mosx"
import type { InferInput, InferProjection, InferState } from "mosx"

interface PlayerModel {
  id: string
  hp: number
  shield: number
  readonly healthBar: number
  readonly isCritical: boolean
}

const Player = schema.for<PlayerModel>()("game.Health", s => ({
  id: s.string(),
  hp: s.number().default(60).noSync(),
  shield: s.number().default(20).noSync(),
  healthBar: s.number().public().computed(p =>
    Math.max(0, Math.min(10, Math.ceil((p.hp + p.shield) / 10))),
  ),
  isCritical: s.boolean().public().computed(p => p.healthBar <= 2),
}))

type PlayerInput = InferInput<typeof Player>
type PlayerState = InferState<typeof Player>
type PlayerProjection = InferProjection<typeof Player>

const player: PlayerState = createState(Player, { id: "p1" } satisfies PlayerInput)
player.shield = 10
```

`InferInput` describes creation arguments. `InferState` describes the authoritative record. `InferProjection` describes decoded fields and uses optional keys for tag-gated fields. Maps become records and Sets become arrays in projections.

Computed properties are read-only and local by default. Add `.public()` or `.private()` to replicate their value. Selectors can read other computed properties, even if those properties appear later in the definition. Selectors must be synchronous and free of mutations. A detected cycle or a throwing selector surfaces an error. The client keeps its last valid result until a later input change produces a valid result. A snapshot taken while the selector is failing can also throw.

Replicated computed collections are read as tracked inputs and published as owned, read-only values. Use plain values and collections for these results. Reference tracked entities by ID when building a computed projection that crosses model ownership or privacy boundaries.

## Inheritance and reuse

```ts
const Actor = schema("game.Actor", s => ({ hp: s.number().default(100) }))

const Boss = schema("game.Boss", Actor, s => ({
  hp: s.number().default(250).override(),
  armor: s.number().default(20),
}))

const Guard = schema("game.Guard", s => ({
  ...s.copy(Actor),
  zone: s.string(),
}))
```

Both inheritance forms retain base fields, defaults, calculations, visibility, and layout order. A definition accepts one base. Use `.override()` on a compatible replacement field. The `override` option also accepts a list of replacement field names. An inherited field keeps its layout position. Append new fields in the callback. Use a reusable field-group function for sharing individual field declarations across unrelated schemas.

## Visibility and replication

| Declaration | Delivery |
| --- | --- |
| Writable field with no visibility modifier | Public field |
| `.private()` | View with a matching server-assigned tag, or a server `spy` view |
| `.noSync()` | Server-only reactive field. Excluded even from `spy` views. |
| `.computed()` without a visibility modifier | Server-only calculated value |
| `{ visibility: "private" }` on `schema()` | Gate the entire record by tag |

Choose an observation mode with a modifier such as `.noSync({ observe: "ref" })`. The default is deep. `ref` observes replacement, `shallow` observes top-level container edits, and `struct` suppresses equivalent replacements of plain structures.

Schema gates use tags assigned directly to the guarded record. When both a parent field and a child record are private, the view must pass both gates. Decorated records keep their existing inherited-tag behavior. Use Maps or records for membership that has to disappear from a view. A private schema record cannot occupy an array or Set position in a tracked tree. Builder-aware codec sessions advertise public declarations and use ordinary paths or record layouts for private and newly introduced models. Legacy decorator-only sessions keep their existing declaration behavior. A server callback also receives live model references. Forward the projected patch or encoded frame to clients.

`Mosx.batch()` groups synchronous reactive changes. Ordered `tracker.batch()` preserves individual callbacks and replay order while batching encoded transport. `TickJournal` continues to use the publisher's explicit view projections and final changed fields. [Ordered batching](batch-delivery.md) · [Tick publication](production-tick.md)

## Examples and verification

[Decorator and builder examples](state-definition-examples.md) · [Audit and implementation status](schema-api-audit.md) · [Schema benchmark](schema-api-benchmarks.md)
