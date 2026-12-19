# Decorator and schema examples

Each section pairs the current class and decorator API with the `schema()` builder. Each pair is independent. The decorator examples use `experimentalDecorators: true` and `useDefineForClassFields: false`. The builder examples use the public API from `mosx`.

| Purpose | Schema builder |
| --- | --- |
| Define a schema | `schema(name, s => ({ ...fields }))` |
| Inherit a complete schema | `schema(name, Base, s => ({ ...fields }))` or `schema(name, s => ({ ...s.copy(Base), ...fields }))` |
| Create a tracked record | `createState(Definition, initialValues)` |
| Observe a field locally | `s.number().default(0).noSync()` |
| Add calculated fields | `s.number().computed(selector)` inside `schema.for<Model>()`. Use `.public()` or `.private()` to replicate the result. |

## Scalars, untyped values, required fields, and defaults

A player needs an ID, starts at 100 HP, and can have an optional title. `payload` keeps its application-level type while using the untyped Mosx field definition.

**Decorators**

```ts
import { mx } from "mosx"

@mx.Object
class Player {
  @mx.string id: string
  @mx.string name = "Guest"
  @mx.number hp = 100
  @mx.boolean online = false
  @mx.string title: string | undefined = undefined
  @mx payload: unknown = null

  constructor(id: string) {
    this.id = id
  }
}

const player = new Player("p1")
```

**Builder**

```ts
import { createState, schema } from "mosx"
import type { InferState } from "mosx"

const Player = schema("Player", s => ({
  id: s.string(),
  name: s.string().default("Guest"),
  hp: s.number().default(100),
  online: s.boolean().default(false),
  title: s.string().optional(),
  payload: s.any().default(null),
}))

type PlayerState = InferState<typeof Player>
const player: PlayerState = createState(Player, { id: "p1" })
```

The decorator form gets required input from the constructor signature. The builder gets required input and the initialized output type from the descriptor. An untyped field still needs a value the selected serializer supports.

## Nested state, arrays, Maps, Sets, and dynamic keys

Use named models for structured children and a declared open field for attributes with runtime keys. Every world gets its own collections and spawn point.

**Decorators**

```ts
import { mx } from "mosx"

@mx.Object
class Point {
  @mx.number x = 0
  @mx.number y = 0
}

@mx.Object
class World {
  @mx.object(Point) spawn = new Point()
  @mx.array(Point) checkpoints: Point[] = []
  @mx.map(Point) markers = new Map<string, Point>()
  @mx.set("string") zones = new Set<string>()
  @mx attributes: Record<string, string> = {}
}

const world = new World()
const marker = new Point()
marker.x = 5
world.markers.set("gate", marker)
world.checkpoints.push(new Point())
world.zones.add("market")
world.attributes.weather = "rain"
```

**Builder**

```ts
import { createState, schema } from "mosx"

const Point = schema("Point", s => ({
  x: s.number().default(0),
  y: s.number().default(0),
}))

const World = schema("World", s => ({
  spawn: s.object(Point).default(() => createState(Point)),
  checkpoints: s.array(Point),
  markers: s.map(Point),
  zones: s.set(s.string()),
  attributes: s.record(s.string()),
}))

const world = createState(World)
world.markers.set("gate", createState(Point, { x: 5 }))
world.checkpoints.push(createState(Point))
world.zones.add("market")
world.attributes.weather = "rain"
```

Scalar and model descriptors can serve as collection item types. Use the plain descriptor of the item and put visibility and defaults on the collection itself. Use one tracked instance per ownership location. Use entity IDs for shared references between locations. Dynamic keys live inside `attributes` or `markers`, with the enclosing model layout fixed for the session.

## Calculated fields and field-level privacy

Health ratio is public. Inventory and its calculated quantity belong to the owning player's view. The input sequence stays on the server.

**Decorators**

```ts
import { Mosx, mx } from "mosx"

@mx.Object
class Player {
  @mx.number hp = 60
  @mx.number maxHp = 100
  @mx.private.map("number") inventory = new Map<string, number>()
  @mx.observable lastInputSequence = 0

  @mx.computed.number
  get healthRatio() {
    return this.maxHp > 0 ? this.hp / this.maxHp : 0
  }

  @mx.computed.private.number
  get totalQuantity() {
    return Array.from(this.inventory.values()).reduce((sum, n) => sum + n, 0)
  }
}

const player = new Player()
const ownerTag = "player:p1"
Mosx.addTag(player, ownerTag)
player.inventory.set("potion", 3)
```

**Builder**

```ts
import { createState, schema, Mosx } from "mosx"

interface PlayerState {
  hp: number
  maxHp: number
  inventory: Map<string, number>
  lastInputSequence: number
  readonly healthRatio: number
  readonly totalQuantity: number
}

const Player = schema.for<PlayerState>()("Player", s => ({
  hp: s.number().default(60),
  maxHp: s.number().default(100),
  inventory: s.map(s.number()).private(),
  lastInputSequence: s.number().default(0).noSync(),
  healthRatio: s.number().public().computed(player =>
    player.maxHp > 0 ? player.hp / player.maxHp : 0,
  ),
  totalQuantity: s.number().private().computed(player =>
    Array.from(player.inventory.values()).reduce((sum, n) => sum + n, 0),
  ),
}))

const player = createState(Player)
const ownerTag = "player:p1"
Mosx.addTag(player, ownerTag)
player.inventory.set("potion", 3)
```

In either form, the server assigns subscription tags and uses matching options for the snapshot and live patches. The server may revoke access with `Mosx.deleteTag(player, ownerTag)`. An owner replay must then remove the private state.

| View | Snapshot fields for this example |
| --- | --- |
| `tracker.snapshot()` | `hp`, `maxHp`, `healthRatio` |
| `tracker.snapshot({ tags: [ownerTag] })` | Public fields, `inventory`, `totalQuantity` |
| `tracker.snapshot({ spy: true })` | Public and tag-gated fields |

A computed builder field is local when the chain omits `.public()` and `.private()`. To mirror that behavior with decorators, use a plain getter for an uncached read or keep the calculation outside the replicated model. `@mx.computed` registers the result for replication. Both forms require an explicit design decision before exposing a public result derived from private inputs. Typed and untyped decorators also have private variants, such as `@mx.private`, `@mx.private.number`, and `@mx.computed.private`; the builder applies visibility to the corresponding field or result type.

## Mixed replication with server-only calculation inputs

The game needs exact HP and shield values on the server. Clients need position, a ten-segment health bar, and a critical-health flag derived from the bar. Both HP and shield are observable on the server, so either can update the bar and, through it, the flag.

**Decorators**

```ts
import { Mosx, mx } from "mosx"

@mx.Object
class Player {
  @mx.number x = 0
  @mx.number y = 0
  @mx.observable hp = 60
  @mx.observable shield = 20

  @mx.computed.number
  get healthBar() {
    return Math.max(0, Math.min(10, Math.ceil((this.hp + this.shield) / 10)))
  }

  @mx.computed.boolean
  get isCritical() { return this.healthBar <= 2 }
}

const player = new Player()
```

**Builder**

```ts
import { createState, schema, Mosx } from "mosx"

interface PlayerState {
  x: number
  y: number
  hp: number
  shield: number
  readonly healthBar: number
  readonly isCritical: boolean
}

const Player = schema.for<PlayerState>()("Player", s => ({
  x: s.number().default(0),
  y: s.number().default(0),
  hp: s.number().default(60).noSync(),
  shield: s.number().default(20).noSync(),
  healthBar: s.number().public().computed(({ hp, shield }) =>
    Math.max(0, Math.min(10, Math.ceil((hp + shield) / 10))),
  ),
  isCritical: s.boolean().public().computed(p => p.healthBar <= 2),
}))

const player = createState(Player)
```

The same server code drives either definition. This example uses the ordered tracker with raw patches.

```ts
const tracker = Mosx.createTracker(player)
console.log(tracker.snapshot()) // { x: 0, y: 0, healthBar: 8, isCritical: false }
tracker.onPatch(({ path, value }) => console.log(path, value))

player.x = 5       // /x 5
player.shield = 10 // /healthBar 7
player.hp = 59     // No patch because both computed values are unchanged.
player.hp = 10     // /healthBar 2 and /isCritical true
```

The client applies the replicated `healthBar` and `isCritical` values to its state. The runtime tracks the dependency between the two selectors regardless of their declaration order and rejects dependency cycles. `hp` and `shield` are excluded from snapshots and patches, including `spy` views. With `TickJournal`, the publisher explicitly projects `{ x, y, healthBar, isCritical }` and publishes the final changed values for that tick.

## Whole-object privacy

The world is public. Each stash record requires a matching tag, including for fields declared public within the stash.

**Decorators**

```ts
import { Mosx, mx } from "mosx"

@mx.Object.private
class Stash {
  @mx.number gold = 10
}

@mx.Object
class World {
  @mx.map(Stash) stashes = new Map<string, Stash>()
}

const world = new World()
const stash = new Stash()
Mosx.addTag(stash, "player:p1")
world.stashes.set("p1", stash)
```

**Builder**

```ts
import { createState, schema, Mosx } from "mosx"

const Stash = schema("Stash", s => ({
  gold: s.number().default(10),
}), { visibility: "private" })

const World = schema("World", s => ({
  stashes: s.map(Stash),
}))

const world = createState(World)
const stash = createState(Stash)
Mosx.addTag(stash, "player:p1")
world.stashes.set("p1", stash)
```

The public snapshot contains an empty `stashes` map projection. The owner snapshot contains the `p1` entry. Private roots use the same tag rule.

## Server-only observation modes

Local observable fields can drive reactive calculations. A replicated getter publishes its result according to its declared visibility.

**Decorators**

```ts
import { mx } from "mosx"

@mx.Object
class Player {
  @mx.observable inputSequence = 0
  @mx.observable.ref config = { multiplier: 2 }
  @mx.observable.shallow queue: Array<{ value: number }> = []
  @mx.observable.deep counters = { input: { count: 0 } }
  @mx.observable.struct selection = { targetId: "p2" }

  @mx.computed.number
  get score() {
    return this.inputSequence * (this.config.multiplier ?? 1)
  }
}
```

**Builder**

```ts
import { schema } from "mosx"

interface PlayerState {
  inputSequence: number
  config: Record<string, number>
  queue: Array<Record<string, number>>
  counters: Record<string, Record<string, number>>
  selection: Record<string, string>
  readonly score: number
}

const Player = schema.for<PlayerState>()("Player", s => ({
  inputSequence: s.number().default(0).noSync(),
  config: s.record(s.number()).default(() => ({ multiplier: 2 }))
    .noSync({ observe: "ref" }),
  queue: s.array(s.record(s.number())).noSync({ observe: "shallow" }),
  counters: s.record(s.record(s.number())).default(() => ({ input: { count: 0 } }))
    .noSync({ observe: "deep" }),
  selection: s.record(s.string()).default(() => ({ targetId: "p2" }))
    .noSync({ observe: "struct" }),
  score: s.number().public().computed(player =>
    player.inputSequence * (player.config.multiplier ?? 1),
  ),
}))
```

| Mode | Observed changes |
| --- | --- |
| Default or `deep` | Field replacement and supported nested mutations |
| `ref` | Field replacement |
| `shallow` | Field replacement and top-level container edits |
| `struct` | Field replacement when the new value differs structurally |

The `mx.observable` standalone helpers can continue to serve external local inputs when using either definition form.

## Inherited fields, defaults, and calculated overrides

A boss inherits a private token and the base state contract. It overrides the default HP and calculation and adds armor. The builder accepts `Actor` as a positional base or through `s.copy(Actor)`. Both forms use `.override()` on replacement fields.

**Decorators**

```ts
import { mx } from "mosx"

@mx.Object
class Actor {
  @mx.number hp = 100
  @mx.private.string token = ""

  @mx.computed.number
  get threat() { return this.hp }
}

@mx.Object
class Boss extends Actor {
  @mx.number override hp = 250
  @mx.number armor = 20

  @mx.computed.number
  override get threat() { return this.hp + this.armor }
}

const boss = new Boss()
```

**Builder**

```ts
import { createState, schema } from "mosx"

interface ActorState {
  hp: number
  token: string
  readonly threat: number
}

const Actor = schema.for<ActorState>()("Actor", s => ({
  hp: s.number().default(100),
  token: s.string().default("").private(),
  threat: s.number().public().computed(actor => actor.hp),
}))

interface BossState extends ActorState {
  armor: number
}

const Boss = schema.for<BossState>()("Boss", Actor, s => ({
  hp: s.number().default(250).override(),
  armor: s.number().default(20),
  threat: s.number().public().override().computed(boss => boss.hp + boss.armor),
}))

const boss = createState(Boss)
```

**Builder with `s.copy()`**

Use the same `Actor` and `BossState` definitions from the preceding example.

```ts
const Boss = schema.for<BossState>()("Boss", s => ({
  ...s.copy(Actor),
  hp: s.number().default(250).override(),
  armor: s.number().default(20),
  threat: s.number().public().override().computed(boss => boss.hp + boss.armor),
}))

const boss = createState(Boss)
```

A schema can have one base. Choose the positional argument or one `s.copy(Base)` in the callback. Both forms carry defaults, field order, computed selectors, field privacy, and whole-schema visibility. The builder validates overrides against the base definition and uses its field order, even when a spread supplies the fields. Class constructors and methods can be represented by application factories and functions around the tracked record. Class identity and `super` remain JavaScript class features.

Both bosses start with `hp = 250` and `threat = 270`. The inherited `token` stays private. A subclass that leaves `threat` intact inherits the selector and evaluates it against its own HP. Builder overrides retain the inherited slot, and extra fields append to the layout. To change whole-model visibility for a derived definition, use `@mx.Object.private` or the `{ visibility: "private" }` extension option.

## Reusing plain objects and per-instance initialization

Here, a data preset and caller-supplied values feed each instance. Spreading copies the preset's own enumerable properties. Field-definition spreads in the builder also make reusable groups available to unrelated models.

**Decorators**

```ts
import { mx } from "mosx"

const spawnDefaults = { x: 0, y: 0 }

@mx.Object
class Spawn {
  @mx.number x: number
  @mx.number y: number
  @mx.string zone: string

  constructor(zone: string, initial: Partial<typeof spawnDefaults> = {}) {
    const { x, y } = { ...spawnDefaults, ...initial }
    this.x = x
    this.y = y
    this.zone = zone
  }
}

const spawn = new Spawn("market", { x: 5 })
```

**Builder**

```ts
import { createState, schema } from "mosx"
import type { StateFieldBuilder } from "mosx"

const spawnDefaults = { x: 0, y: 0 }
const positionFields = (s: StateFieldBuilder) => ({
  x: s.number().default(spawnDefaults.x),
  y: s.number().default(spawnDefaults.y),
})

const Spawn = schema("Spawn", s => ({
  ...positionFields(s),
  zone: s.string(),
}))

function createSpawn(zone: string, initial: Partial<typeof spawnDefaults> = {}) {
  return createState(Spawn, { ...spawnDefaults, ...initial, zone })
}

const spawn = createSpawn("market", { x: 5 })
```

The same `positionFields` can be reused in another descriptor. For full inheritance of a schema, use its positional base or `...s.copy(Base)`. In the class form, extract a decorated base class when the fields and their Mosx metadata should be inherited. Use a factory for mutable defaults so each model instance owns its children and containers.

## Replication and replay

Both definitions should work with `Mosx.createTracker`, projected snapshots, ordered patch replay, and existing listener isolation. Migrating an encoded stream also requires checking the serializer's layout identity and property order. Arrange the snapshot and live subscription together using the same view options. `TickJournal` continues to use the publisher's explicit projections. Include public fields in the shared projection and private fields in the authorized view's metadata. [Tracker API](tracker-api.md) · [Tick replication](production-tick.md) · [Builder design](classless-state-design.md)


## Review acceptance checks

| Area | Expected result for the builder |
| --- | --- |
| Type inference | Required fields must be supplied, defaulted fields may be omitted, and calculated fields are read-only. |
| Local state | `.noSync()` values retain the selected observation mode and can invalidate calculations. All replication views omit the raw inputs. |
| Calculations | Selectors may read other calculated fields in the same list. Replicated results emit when the calculated value changes. Local calculations stay out of snapshots and patches. |
| Inheritance | Positional inheritance and `s.copy()` produce the same layout, visibility, and calculated fields. Reject multiple bases and accidental overrides. |
| Ownership and replay | Fresh defaults are independent per instance. The ordered tracker reconstructs the projected state from a snapshot and subsequent patches. |
| Views and delivery | Check public, owner, and `spy` views; grant and revocation; callback order; and independent listener payloads. Validate encoded output with equivalent layout names and field order. |

[Schema builder reference](schema-api.md) · [Schema API audit](schema-api-audit.md)
