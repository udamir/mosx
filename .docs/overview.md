# Getting started

Install Mosx on Node.js 22 or later. For TypeScript projects use TypeScript 5.7 or later with Node.js types.

```sh
npm install mosx
```

## Define a model

Choose the style that fits your project. Both examples define the same public position and private inventory. Use either one with the tracker below.

::: code-group

```ts [Schema]
import { createState, Mosx, schema } from "mosx"

const Player = schema("Player", s => ({
  x: s.number().default(0),
  inventory: s.map(s.number()).private(),
}))
const player = createState(Player)
```

```ts [Decorators]
import { Mosx, mx } from "mosx"

@mx.Object
class Player {
  @mx x = 0
  @mx.private inventory = new Map<string, number>()
}
const player = new Player()
```

:::

For decorators, set `experimentalDecorators: true` and `useDefineForClassFields: false` in your TypeScript compiler options. The [schema builder](schema-api.md) also works in plain JavaScript. [Compare both styles](state-definition-examples.md) for inheritance, collections and computed fields.

## Give each subscriber a view

```ts
Mosx.addTag(player, "owner")
const tracker = Mosx.createTracker(player)
const stop = tracker.onPatch(patch => console.log(patch.path))

player.x = 5
player.inventory.set("potion", 2)

console.log(Mosx.getSnapshot(player))          // { x: 5 }
console.log(Mosx.getSnapshot(player, "owner")) // { x: 5, inventory: { potion: 2 } }
stop()
```

The public listener sees only `/x`. To observe the inventory too, pass `{ tags: "owner" }` as the second argument of `onPatch`. Choose tags on the server from the authenticated user's permissions. The live object and root passed to callbacks are server state. Send only the projected patch or encoded frame to a client.

A snapshot is a separate projection. Take another snapshot to see later changes. Maps become records and Sets become arrays. Use unique string or finite numeric map keys that remain distinct when converted to strings. Give each tracked child one place in the tree. Use IDs for references between branches.

## Decide what to send

- [Raw patches](tracker-api.md) expose the operation, JSON Pointer and value for each change. Enable `reversible` to include previous values where available.
- [Ordered binary delivery](batch-delivery.md) preserves intermediate operations. Use a matching subscription and snapshot for each stream.
- [Tick replication](production-tick.md) accepts explicit entity changes and visibility decisions from your simulation. Repeated writes to a field collapse into the final value at publication.

[Run both replication examples](examples.md) or [upgrade an existing Mosx app](native-runtime.md).

## Computed fields and private inputs

Use `.noSync()` or `@mx.observable` for local inputs. A computed field can read these inputs and publish a derived value. Its own visibility controls who sees the result. Review sensitive calculations before making them public. Use `Mosx.batch(fn)` to group synchronous changes to the inputs.

## Ownership and access tags

A decorated model can have a virtual owner independently of where it appears in the tracked tree. For example, assign a player's private item to that player with `Mosx.setParent(item, player)` so the item inherits access tags. Schema records use their own tags for private fields. See the [Mosx API](mosx-api.md) and [ownership examples](state-definition-examples.md).
