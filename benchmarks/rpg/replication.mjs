import { applyDecodedPatches, PatchDecoder } from "patchpack"
import { actorFields, itemFields } from "./world.mjs"
import { writeActor } from "../tick/fixture.mjs"

const update = (container, id, fields) => Object.assign(container.get(id), fields)

function applyInventory(bag, key, value, makeItem) {
  if (!value) { bag.delete(key); return }
  if (bag.has(key)) { update(bag, key, value); return }
  bag.set(key, makeItem(value))
}

function mosxTypes(api, nativeVisibility, { realm, actorExtras, sharedWorld }) {
  class Actor { constructor(value) { Object.assign(this, value) } }
  class Item { constructor(value) { Object.assign(this, value) } }
  class Bag { constructor(items) { this.items = new Map(items) } }
  class World {
    constructor(actors, inventories) {
      this.realm = realm
      this.world = new Map(actors)
      this.inventories = new Map(inventories)
    }
  }
  for (const key of [...actorFields, ...Object.keys(actorExtras)]) { api.mx(Actor.prototype, key) }
  for (const key of itemFields) { api.mx(Item.prototype, key) }
  api.mx(Bag.prototype, "items")
  for (const key of ["realm", "world", "inventories"]) { api.mx(World.prototype, key) }

  const model = nativeVisibility ? api.mx.Object.private : api.mx.Object
  return {
    Actor: sharedWorld ? api.mx.Object(Actor) : model(Actor), Item: api.mx.Object(Item), Bag: model(Bag), World: api.mx.Object(World),
  }
}

function mosxPeer(tracker, params, receive, bound, verify) {
  const stop = tracker.onPatchBatch(receive, params)
  let decoder, replica, audit
  return {
    stop,
    bootstrap() {
      const bytes = tracker.snapshotBatch(params)
      decoder = new PatchDecoder()
      replica = bound ? decoder.bindState(bytes) : decoder.decodeState(bytes)
      if (bound && verify) {
        audit = new PatchDecoder()
        audit.decodeState(bytes)
      }
      return bytes.length
    },
    decode(bytes, inspect) {
      if (bound && !inspect) { decoder.applyBound(bytes); return }
      const patches = (bound ? audit : decoder).decode(bytes)
      if (inspect) {
        for (const { op, path } of patches) {
          if (op !== "remove") {
            const [, section, id] = path.split("/")
            inspect(section, id)
          }
        }
      }
      if (bound) { decoder.applyBound(bytes) }
      else { applyDecodedPatches(replica, patches) }
    },
    state: () => replica,
  }
}

export function mosx(api, trace, send, nativeVisibility, { substeps = 1, bound = false, verify = false } = {}) {
  const { initial, players, sharedWorld } = trace
  const { Actor, Item, Bag, World } = mosxTypes(api, nativeVisibility, trace)
  const makeItem = value => new Item(value)
  const makeBag = player => new Bag([...initial.bags.get(player)].map(([key, value]) => [key, makeItem(value)]))
  if (nativeVisibility) {
    const entities = new Map([...initial.actors].map(([id, value]) => [id, new Actor(value)]))
    const bags = players.map(player => {
      const bag = makeBag(player)
      api.Mosx.addTag(bag, player)
      return [player, bag]
    })
    if (!sharedWorld) {
      for (const [index, player] of players.entries()) {
        for (const id of initial.visible[index]) { api.Mosx.addTag(entities.get(id), player) }
      }
    }
    const root = new World(entities, bags)
    const tracker = api.Mosx.createTracker(root, { serializer: api.SchemaSerializer })
    const peers = players.map((player, index) => mosxPeer(tracker, { tags: player }, bytes => send(index, bytes), bound, verify))
    return {
      peers,
      publish(step) {
        tracker.batch(() => {
          // Revoke first so a client leaving the radius cannot observe the
          // actor's updated out-of-range position or a new combat value.
          if (!sharedWorld) {
            step.views.forEach((view, index) => {
              for (const id of view.leave) { api.Mosx.deleteTag(root.world.get(id), players[index]) }
            })
          }
          for (const [id, change] of step.changes) { writeActor(root.world.get(id), change, substeps) }
          for (const id of step.removed) { root.world.delete(id) }
          for (const [id, value] of step.added) { root.world.set(id, new Actor(value)) }
          if (!sharedWorld) {
            const grants = new Map()
            step.views.forEach((view, index) => {
              for (const [id] of view.enter) {
                let tags = grants.get(id)
                if (!tags) { grants.set(id, tags = []) }
                tags.push(players[index])
              }
            })
            for (const [id, tags] of grants) { api.Mosx.addTag(root.world.get(id), tags) }
          }
          for (const [, player, key, value] of step.inventory) {
            applyInventory(root.inventories.get(player).items, key, value, makeItem)
          }
        })
      },
      close: () => tracker.dispose(),
    }
  }

  const roots = players.map((player, index) => new World(
    [...initial.visible[index]].map(id => [id, new Actor(initial.actors.get(id))]),
    [[player, makeBag(player)]],
  ))
  const trackers = roots.map(root => api.Mosx.createTracker(root, { serializer: api.SchemaSerializer }))
  const peers = trackers.map((tracker, index) => mosxPeer(tracker, {}, bytes => send(index, bytes), bound, verify))
  return {
    peers,
    publish(step) {
      const changes = new Map(step.changes)
      const inventory = players.map(() => [])
      for (const [index, , key, value] of step.inventory) { inventory[index].push([key, value]) }
      for (const [i, tracker] of trackers.entries()) {
        const { world, inventories } = roots[i]
        const { enter, leave } = step.views[i]
        tracker.batch(() => {
          for (const id of leave) { world.delete(id) }
          for (const [id, actor] of world) {
            const change = changes.get(id)
            if (change) { writeActor(actor, change, substeps) }
          }
          for (const [id, value] of enter) { world.set(id, new Actor(value)) }
          const bag = inventories.get(players[i]).items
          for (const [key, value] of inventory[i]) { applyInventory(bag, key, value, makeItem) }
        })
      }
    },
    close: () => trackers.forEach(tracker => tracker.dispose()),
  }
}

export function colyseus(api, { initial, players, realm, actorExtras, sharedWorld }, send, { substeps = 1 } = {}) {
  const { schema, t, Encoder, Reflection, StateView } = api
  const number = () => t.number()
  const Actor = schema({
    kind: t.string(), name: t.string(), x: number("x"), y: number("y"), hp: number("hp"),
    level: number("level"), mode: t.string(),
    ...Object.fromEntries(Object.entries(actorExtras).map(([field, kind]) => [field, kind === "number" ? number(field) : t[kind]()])),
  }, "Actor")
  const Item = schema({ name: t.string(), count: number("count", "Item"), quality: number("quality", "Item") }, "Item")
  const Bag = schema({ items: t.map(Item) }, "Bag")
  const actors = t.map(Actor)
  const World = schema({ realm: t.string(), world: sharedWorld ? actors : actors.view(), inventories: t.map(Bag).view() }, "World")
  const root = new World({ realm })
  const makeItem = value => new Item(value)
  for (const [id, value] of initial.actors) { root.world.set(id, new Actor(value)) }
  for (const [player, entries] of initial.bags) {
    const bag = new Bag()
    for (const [key, value] of entries) { bag.items.set(key, makeItem(value)) }
    root.inventories.set(player, bag)
  }
  const encoder = new Encoder(root)
  const handshake = Uint8Array.from(Reflection.encode(encoder))
  const views = players.map((player, index) => {
    const view = new StateView()
    view.add(root.inventories.get(player))
    if (!sharedWorld) {
      for (const id of initial.visible[index]) { view.add(root.world.get(id)) }
    }
    return view
  })
  const peers = views.map(view => {
    let decoder
    return {
      bootstrap() {
        decoder = Reflection.decode(handshake)
        const iter = { offset: 0 }
        encoder.encodeAll(iter)
        const bytes = encoder.encodeAllView(view, iter.offset, iter)
        decoder.decode(bytes)
        return handshake.length + bytes.length
      },
      decode(bytes, inspect) {
        if (!inspect) { decoder.decode(bytes); return }
        const { world, inventories } = decoder.state
        const ids = new Map([...world].map(([id, actor]) => [actor, id]))
        decoder.triggerChanges = changes => {
          const visibleWrites = []
          for (const { ref, dynamicIndex, value } of changes) {
            if (value === undefined) { continue }
            if (ref === world) {
              ids.set(value, dynamicIndex)
              visibleWrites.push(["world", dynamicIndex])
            } else if (ref === inventories) {
              visibleWrites.push(["inventories", dynamicIndex])
            } else if (ids.has(ref)) {
              visibleWrites.push(["world", ids.get(ref)])
            }
          }
          for (const [section, id] of visibleWrites) { inspect(section, id) }
        }
        try { decoder.decode(bytes) } finally { decoder.triggerChanges = undefined }
      },
      state: () => decoder.state.toJSON(),
    }
  })
  return {
    peers,
    publish(step) {
      if (!sharedWorld) {
        step.views.forEach((change, i) => {
          for (const id of change.leave) { views[i].remove(root.world.get(id)) }
        })
      }
      for (const [id, change] of step.changes) { writeActor(root.world.get(id), change, substeps) }
      for (const id of step.removed) { root.world.delete(id) }
      for (const [id, value] of step.added) { root.world.set(id, new Actor(value)) }
      if (!sharedWorld) {
        step.views.forEach((change, i) => {
          for (const [id] of change.enter) { views[i].add(root.world.get(id)) }
        })
      }
      for (const [, player, key, value] of step.inventory) {
        applyInventory(root.inventories.get(player).items, key, value, makeItem)
      }
      const iter = { offset: 0 }
      encoder.encode(iter)
      const shared = iter.offset
      for (const [i, view] of views.entries()) {
        iter.offset = shared
        const bytes = encoder.encodeView(view, shared, iter)
        if (!bytes.length) { continue }
        const owned = Buffer.allocUnsafeSlow(bytes.length)
        owned.set(bytes)
        send(i, owned)
      }
      encoder.discardChanges()
    },
    close: () => views.forEach(view => view.dispose()),
  }
}
