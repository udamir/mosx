import { applyWorld } from "./world.mjs"
import { writeActor } from "../tick/fixture.mjs"

const escape = key => String(key).replaceAll("~", "~0").replaceAll("/", "~1")
const pointer = path => "/" + path.map(escape).join("/")

// Adapter for engines that discover changes by comparing two projected documents.
// Public and owner documents are diffed separately so a common world is diffed once.
export function diffReplication(jsonPatch, microdiff, msgpack, trace, send, substeps) {
  const { initial, players, realm, sharedWorld } = trace
  const authority = { actors: new Map(initial.actors), bags: new Map(initial.bags) }
  // The trace owns its initial inventory maps. Each backend gets a private copy.
  for (const [id, items] of authority.bags) { authority.bags.set(id, new Map(items)) }
  const apply = jsonPatch.applyPatch
  const encoder = msgpack && new msgpack.Encoder()
  function encode(value) {
    if (encoder) {
      const bytes = encoder.encodeSharedRef(value)
      const owned = Buffer.allocUnsafeSlow(bytes.length)
      owned.set(bytes)
      return owned
    }
    const text = JSON.stringify(value)
    const owned = Buffer.allocUnsafeSlow(Buffer.byteLength(text))
    owned.write(text)
    return owned
  }
  const diff = microdiff ? (before, after) => microdiff(before, after, { cyclesFix: false }).map(change => {
    const path = pointer(change.path)
    if (change.type === "REMOVE") { return { op: "remove", path } }
    return { op: change.type === "CREATE" ? "add" : "replace", path, value: change.value }
  }) : jsonPatch.compare

  function worldOf(visible) {
    const world = {}
    for (const id of visible) { world[id] = authority.actors.get(id) }
    return world
  }
  const inventoryOf = player => ({ inventories: { [player]: { items: Object.fromEntries(authority.bags.get(player)) } } })
  let publicState = sharedWorld ? { world: Object.fromEntries(authority.actors) } : undefined
  const clients = players.map((player, index) => {
    const decoder = msgpack && new msgpack.Decoder()
    const decode = decoder ? bytes => decoder.decode(bytes) : bytes => JSON.parse(bytes.toString())
    let state = { ...inventoryOf(player), ...(sharedWorld ? {} : { world: worldOf(initial.visible[index]) }) }
    let replica
    return {
      peer: {
        bootstrap() {
          const snapshot = encode({ realm, ...state, ...publicState })
          replica = decode(snapshot)
          return snapshot.length
        },
        decode(bytes, inspect) {
          const patches = decode(bytes)
          if (inspect) {
            for (const { path, op } of patches) {
              if (op === "remove") { continue }
              const [, section, id] = path.split("/")
              inspect(section, id.replace(/~1/g, "/").replace(/~0/g, "~"))
            }
          }
          apply(replica, patches)
        },
        state: () => replica,
      },
      update(visible) {
        const next = { ...inventoryOf(player), ...(sharedWorld ? {} : { world: worldOf(visible) }) }
        const patches = diff(state, next)
        state = next
        return patches
      },
    }
  })
  return {
    peers: clients.map(client => client.peer),
    publish(step) {
      if (substeps > 1) {
        const scratch = {}
        for (const [, change] of step.changes) { writeActor(scratch, change, substeps) }
      }
      applyWorld(authority, step)
      let sharedPatches
      if (sharedWorld) {
        const next = { world: Object.fromEntries(authority.actors) }
        sharedPatches = diff(publicState, next)
        publicState = next
      }
      for (const [i, client] of clients.entries()) {
        const privatePatches = client.update(step.views[i].visible)
        const patches = sharedPatches?.length ? sharedPatches.concat(privatePatches) : privatePatches
        if (!patches.length) { continue }
        send(i, encode(patches))
      }
    },
    close() {},
  }
}
