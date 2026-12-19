import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { performance } from "node:perf_hooks"
import { resolve } from "node:path"

const require = createRequire(import.meta.url)
const variant = process.argv[2] ?? "builder"
const path = process.argv[3] || resolve("dist/index.js")
const { createState, Mosx, mx, schema, SchemaSerializer } = require(path)
const { applyDecodedPatches, PatchDecoder } = require("patchpack")
const mode = process.argv[4] ?? "public"
const mixed = mode === "views"
const entityCount = 384
const ticks = 150
const clients = mixed ? 4 : 1

const health = player => Math.min(10, Math.ceil((player.hp + player.shield) / 10))
let makePlayer
let makeWorld
if (variant === "builder") {
  const Player = schema("BenchPlayer", s => ({
    x: s.number().default(0), y: s.number().default(0),
    ...(mixed ? {
      hp: s.number().default(60).noSync(), shield: s.number().default(20).noSync(),
      inventory: s.map(s.number()).private(), healthBar: s.number().public().computed(health),
    } : {}),
  }))
  const World = schema("BenchWorld", s => ({ actors: s.map(Player) }))
  makePlayer = () => createState(Player)
  makeWorld = () => createState(World)
} else {
  class BenchPlayer {
    constructor() {
      this.x = 0
      this.y = 0
      if (mixed) {
        this.hp = 60
        this.shield = 20
        this.inventory = new Map()
      }
    }
    get healthBar() { return health(this) }
  }
  mx.number(BenchPlayer.prototype, "x")
  mx.number(BenchPlayer.prototype, "y")
  if (mixed) {
    mx.observable(BenchPlayer.prototype, "hp")
    mx.observable(BenchPlayer.prototype, "shield")
    mx.private.map("number")(BenchPlayer.prototype, "inventory")
    const getter = Object.getOwnPropertyDescriptor(BenchPlayer.prototype, "healthBar")
    Object.defineProperty(BenchPlayer.prototype, "healthBar", mx.computed.number(BenchPlayer.prototype, "healthBar", getter))
  }
  const Player = mx.Object(BenchPlayer)
  class BenchWorld { constructor() { this.actors = new Map() } }
  mx.map(Player)(BenchWorld.prototype, "actors")
  const World = mx.Object(BenchWorld)
  makePlayer = () => new Player()
  makeWorld = () => new World()
}

const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.floor(q * (values.length - 1))]
const run = (checkOrder = false) => {
  const started = performance.now()
  const world = makeWorld()
  const active = []
  const keys = []
  function insert(i) {
    const player = makePlayer()
    if (mixed) {
      Mosx.addTag(player, `viewer:${i % clients}`)
      player.inventory.set("potion", i % 9)
    }
    const key = `p${i}`
    world.actors.set(key, player)
    active.push(player)
    keys.push(key)
  }
  for (let i = 0; i < entityCount; i++) { insert(i) }
  const createMs = performance.now() - started
  const setup = performance.now()
  const tracker = Mosx.createTracker(world, { serializer: SchemaSerializer })
  const snapshots = []
  const receivers = []
  const hash = createHash("sha256")
  const orderedHash = checkOrder ? createHash("sha256") : undefined
  for (let i = 0; i < clients; i++) {
    const opts = mixed ? { tags: [`viewer:${i}`] } : {}
    const queue = []
    tracker.onPatch(({ encoded }) => queue.push(encoded), opts)
    const snapshot = tracker.snapshot(opts)
    snapshots.push(snapshot.byteLength)
    const decoder = new PatchDecoder()
    receivers.push({ opts, queue, decoder, state: checkOrder ? decoder.decodeState(snapshot) : decoder.bindState(snapshot) })
  }
  const setupMs = performance.now() - setup
  const producer = []
  const consumer = []
  const wall = []
  let frames = 0
  let bytes = 0
  for (let tick = 0; tick < ticks; tick++) {
    const start = performance.now()
    if (mixed && tick % 5 === 0) {
      active.shift()
      world.actors.delete(keys.shift())
      insert(entityCount + tick)
    }
    const updates = mixed ? 42 : 120
    for (let i = 0; i < updates; i++) {
      const p = active[(tick * 17 + i * 7) % active.length]
      p.x += 3
      p.y -= 2
      if (mixed && i % 4 === 0) {
        p.hp = (tick * 11 + i) % 70
        p.inventory.set("potion", tick % 17)
      }
    }
    const produced = performance.now()
    for (const [view, { queue, decoder, state }] of receivers.entries()) {
      for (const frame of queue) {
        bytes += frame.byteLength
        frames++
        if (orderedHash) {
          const operations = decoder.decode(frame)
          orderedHash.update(JSON.stringify([view, operations]))
          applyDecodedPatches(state, operations)
        } else { decoder.applyBound(frame) }
      }
      queue.length = 0
    }
    const end = performance.now()
    producer.push(produced - start)
    consumer.push(end - produced)
    wall.push(end - start)
  }
  for (const { opts, state } of receivers) {
    assert.deepEqual(state, new PatchDecoder().decodeState(tracker.snapshot(opts)))
    hash.update(JSON.stringify(state))
  }
  tracker.dispose()
  return { createMs, setupMs, producerP50: quantile(producer, .5), replayP50: quantile(consumer, .5),
    tickP50: quantile(wall, .5), tickP95: quantile(wall, .95), bytesPerTick: bytes / ticks,
    frames, snapshotBytes: snapshots.reduce((a, b) => a + b, 0), digest: hash.digest("hex"),
    orderedDigest: orderedHash?.digest("hex") }
}
const preflight = run(true)
run()
run()
console.log(JSON.stringify({ ...run(), orderedDigest: preflight.orderedDigest }))
