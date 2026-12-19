# Mosx

<img alt="npm" src="https://img.shields.io/npm/v/mosx"> <img alt="npm" src="https://img.shields.io/npm/dm/mosx?label=npm"> <img alt="CircleCI" src="https://img.shields.io/circleci/build/github/udamir/mosx/master"> <img alt="npm type definitions" src="https://img.shields.io/npm/types/mosx"> <img alt="GitHub" src="https://img.shields.io/github/license/udamir/mosx">

[Documentation](https://udamir.github.io/mosx/) · [Examples](https://udamir.github.io/mosx/examples.html) · [Benchmarks](https://udamir.github.io/mosx/performance.html)

Mosx tracks changes in JavaScript and TypeScript state trees. Give each subscriber a different view, keep private inputs on the server, and send ordered changes or the final values for each game tick.

## Feature summary

- **Reactive state trees** track changes to nested objects, arrays, Maps and Sets.
- **Two ways to define state** let you use TypeScript decorators or the `schema()` builder with inferred types.
- **Computed fields** can publish a result while keeping its inputs on the server with `.noSync()` or `@mx.observable`.
- **Per-client views** use access tags to show or hide private fields and objects as permissions change.
- **Snapshots and JSON Patch** reflect each subscriber’s view. Enable reversible patches to include previous values.
- **Ordered batches** preserve every write in one binary frame while individual patch callbacks still run in order.
- **Tick replication** merges repeated writes into the final value, shares public updates across clients and keeps private updates separate.
- **Binary serialization** uses [PatchPack](https://github.com/udamir/patchpack) with cached object locations and independent listener buffers. You can also supply a custom serializer.

## Install

```sh
npm install mosx
```

Use Node.js 22 or later. TypeScript users need TypeScript 5.7 or later and Node.js types. Mosx includes its own reactive runtime and uses [PatchPack](https://www.npmjs.com/package/patchpack) for binary replication.

## Track a player

```ts
import { createState, Mosx, schema } from "mosx"

const Player = schema("Player", s => ({
  x: s.number().default(0),
  inventory: s.map(s.number()).private(),
}))

const player = createState(Player)
Mosx.addTag(player, "owner")
const tracker = Mosx.createTracker(player)
const stop = tracker.onPatch(({ path, value }) => console.log(path, value))

player.x = 10                        // prints /x 10
player.inventory.set("potion", 2)   // hidden from the public listener
console.log(Mosx.getSnapshot(player, "owner"))
// { x: 10, inventory: { potion: 2 } }
stop()
```

The [schema builder](https://udamir.github.io/mosx/schema-api.html) works without decorators. For [decorated classes](https://udamir.github.io/mosx/state-definition-examples.html), enable `experimentalDecorators` and set `useDefineForClassFields` to `false`.

## Choose a delivery mode

| When you need | Use | Three writes to x produce |
| --- | --- | --- |
| Local change notifications | [Tracker](https://udamir.github.io/mosx/tracker-api.html) with `onPatch` | Three callbacks |
| Every operation in one message | [SchemaSerializer](https://udamir.github.io/mosx/batch-delivery.html) with `tracker.batch` and `onPatchBatch` | One frame with three operations |
| The final value per simulation tick | [TickJournal](https://udamir.github.io/mosx/production-tick.html) with `TickReplica` | At most one field update when you publish |

The tracker observes writes automatically. With a journal, your simulation supplies changes and view membership. For binary replication, install the matching snapshot and deliver every subsequent frame in order. Each listener receives its own buffer.

## Development

Use Node.js 22.18–22.x, 24.11–24.x, or 26 and later for Vite+. Run `npm ci`, then `npm run verify`. Start the documentation preview with `npm run docs:dev`. See the [release checklist](https://github.com/udamir/mosx/blob/master/RELEASING.md).

## License

MIT
