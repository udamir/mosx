import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const mosxEntry = process.env.MOSX_BUILD ? resolve(process.env.MOSX_BUILD)
  : fileURLToPath(new URL("../../dist/index.js", import.meta.url))
const { Mosx, SchemaSerializer, mx } = require(mosxEntry)
const { applyDecodedPatches, PatchDecoder } = createRequire(mosxEntry)("patchpack")
const upstream = process.env.COLYSEUS_SOURCE
assert(upstream, "Set COLYSEUS_SOURCE to the Colyseus Schema 5.0.52 checkout")
const { makeBloatPlayer, makeDeepPlayer } = await import(pathToFileURL(resolve(upstream, "bench/lib/fixtures.mjs")))

function model(Class, fields, privateFields = []) {
  for (const key of fields) { mx(Class.prototype, key) }
  for (const key of privateFields) { mx.private(Class.prototype, key) }
  return mx.Object(Class)
}

const Position = model(class Position {}, ["x", "y"])
const BloatPlayer = model(class Player {
  constructor() {
    this.position = new Position()
    this.scores = []
  }
}, ["name", "position", "scores"])
const Attribute = model(class Attribute {}, ["name", "value"], ["secret"])
const Item = model(class Item {
  constructor() { this.attributes = [] }
}, ["price", "attributes"], ["cooldown", "ownerSecret"])
const DeepPlayer = model(class Player {
  constructor() {
    this.position = new Position()
    this.items = new Map()
  }
}, ["name", "position", "items"], ["privateGold", "secretInventory"])
const State = model(class State {
  constructor() { this.players = new Map() }
}, ["players", "currentTurn"], ["adminSecret"])

function roomClient(tracker, tags, counters, countBytes, bound, record) {
  const options = { tags }
  const decoder = new PatchDecoder()
  const listeners = new Map()
  const positions = new WeakMap()
  const onPosition = record ? (id, key) => { counters.listen++; record.push([tags, id, key]) }
    : () => { counters.listen++ }
  const dispatch = (target, key) => {
    const id = positions.get(target)
    if (id !== undefined && (key === "x" || key === "y")) { onPosition(id, key) }
  }
  let state
  tracker.onPatchBatch(bytes => {
    countBytes(bytes.length)
    if (bound) {
      decoder.applyBound(bytes, dispatch)
      return
    }
    const patches = decoder.decode(bytes)
    applyDecodedPatches(state, patches)
    for (const { path } of patches) { listeners.get(path)?.() }
  }, options)
  const snapshot = tracker.snapshotBatch(options)
  state = bound ? decoder.bindState(snapshot) : decoder.decodeState(snapshot)
  for (const [id, player] of Object.entries(state.players)) {
    counters.onAdd++
    if (bound) { positions.set(player.position, id) }
    else {
      listeners.set(`/players/${id}/position/x`, record ? () => onPosition(id, "x") : onPosition)
      listeners.set(`/players/${id}/position/y`, record ? () => onPosition(id, "y") : onPosition)
    }
    // The upstream client's onAdd installs immediate listeners for both fields.
    onPosition(id, "x")
    onPosition(id, "y")
  }
  return state
}

export const roomTick = {
  name: "mosx/room-tick",
  unit: "ms/tick",
  iterations: 300,
  reps: 7,
  setup(_lib, _variant, plan) {
    const state = new State()
    const players = []
    for (let j = 0; j < 50; j++) {
      const player = makeDeepPlayer({ Player: DeepPlayer, Item, Attribute }, j)
      player.name = `p${j}`
      const tag = `view-${j % 10}`
      Mosx.addTag(player, tag)
      for (const item of player.items.values()) {
        Mosx.addTag(item, tag)
        for (const attribute of item.attributes) { Mosx.addTag(attribute, tag) }
      }
      state.players.set(player.name, player)
      players.push(player)
    }
    const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
    const counters = { onAdd: 0, listen: 0 }
    const callbackLog = plan?.verify ? [] : undefined
    const bound = plan?.bound ?? process.env.MOSX_ROOM_REPLAY !== "ordinary"
    const ctx = { state, tracker, players, counters, bytes: 0, clients: [], callbackLog }
    for (let i = 0; i < 10; i++) {
      ctx.clients.push(roomClient(tracker, `view-${i}`, counters, count => { ctx.bytes += count }, bound, callbackLog))
    }
    return ctx
  },
  run(ctx, i) {
    ctx.bytes = 0
    ctx.tracker.batch(() => {
      for (let j = 0; j < 10; j++) {
        const player = ctx.players[(i + j) % ctx.players.length]
        player.position.x++
        player.position.y++
        player.privateGold = i
      }
      ctx.state.currentTurn = `t${i}`
    })
    return ctx.bytes
  },
  teardown(ctx) {
    assert.equal(ctx.counters.onAdd, 500)
    assert.ok(ctx.counters.listen > 1000)
    ctx.tracker.dispose()
  },
}

export const steadyTick = {
  name: "mosx/steady-tick",
  unit: "ms/tick",
  variants: [
    { name: "mut10", mutations: 10, iterations: 5000 },
    { name: "mut100", mutations: 100, iterations: 1500 },
  ],
  reps: 7,
  setup(_lib, { mutations }) {
    const state = new State()
    for (let i = 0; i < 1000; i++) { state.players.set(`p${i}`, makeBloatPlayer(BloatPlayer, i)) }
    const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
    const ctx = { state, tracker, mutations, frame: undefined, snapshot: undefined }
    tracker.onPatchBatch(frame => { ctx.frame = frame })
    ctx.snapshot = tracker.snapshotBatch()
    return ctx
  },
  run(ctx) {
    ctx.frame = undefined
    ctx.tracker.batch(() => {
      for (let j = 0; j < ctx.mutations; j++) {
        const player = ctx.state.players.get(`p${j}`)
        player.position.x++
        player.position.y++
      }
    })
    assert(ctx.frame)
    return ctx.frame.length
  },
  teardown(ctx) { ctx.tracker.dispose() },
}
