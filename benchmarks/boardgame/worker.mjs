import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const require = createRequire(import.meta.url)
const packagePath = process.env.BOARDGAME_IO ? resolve(process.env.BOARDGAME_IO) : "boardgame.io"
const internal = packagePath === "boardgame.io" ? `${packagePath}/internal` : resolve(packagePath, "internal")
const { CreateGameReducer, InitializeGame, getFilterPlayerView } = require(internal)
const packageInfo = require(packagePath === "boardgame.io" ? `${packagePath}/package.json` : resolve(packagePath, "package.json"))
assert.equal(packageInfo.version, "0.50.2", "This adapter targets boardgame.io 0.50.2")

const [mode, sizeText, verifyFlag] = process.argv.slice(2)
const size = Number(sizeText)
const verify = verifyFlag === "verify"
assert.ok(["full", "delta", "tick"].includes(mode) && Number.isInteger(size) && size >= 64)
const seats = ["0", "1", "2", "3"]
const audience = [...seats, null]
const warmup = verify ? 0 : 80
const moves = verify ? 96 : 160
const match = "bench-match"

function board() {
  return Object.fromEntries(Array.from({ length: size }, (_, i) => [`c${i}`, { owner: -1, power: 0 }]))
}
function hands() {
  return Object.fromEntries(seats.map(id => [id, Array.from({ length: 8 }, (_, i) => Number(id) * 100 + i)]))
}
function move(G, id, cell) {
  const hand = G.hands[id]
  const card = hand.shift()
  hand.push(1000 + G.turn)
  const tile = G.tiles[cell]
  tile.owner = Number(id)
  tile.power += (card % 9) + 1
  G.turn++
}
const game = {
  seed: "mosx-bench",
  disableUndo: true,
  deltaState: mode === "delta",
  setup: () => ({ tiles: board(), hands: hands(), turn: 0 }),
  playerView: ({ G, playerID }) => ({ tiles: G.tiles, turn: G.turn, ...(playerID === null ? {} : { hand: G.hands[playerID] }) }),
  turn: { minMoves: 1, maxMoves: 1 },
  moves: { play: ({ G, playerID }, cell) => move(G, playerID, cell) },
}
const reduce = CreateGameReducer({ game })
let state = InitializeGame({ game, numPlayers: seats.length })
const oracle = verify ? { tiles: board(), hands: hands(), turn: 0 } : undefined
const cellAt = iteration => `c${((iteration * 167 + 23) % size)}`
const pick = (G, currentPlayer, id) => ({
  tiles: G.tiles, turn: G.turn, currentPlayer, ...(id === null ? {} : { hand: G.hands[id] }),
})
const expected = id => pick(oracle, seats[oracle.turn % seats.length], id)

function boardgame() {
  const filter = getFilterPlayerView(game)
  const replay = CreateGameReducer({ game, isClient: true })
  const clients = audience.map(id => JSON.parse(JSON.stringify(filter(id, { type: "update", args: [match, state] }))).args[1])
  let packets = []
  return {
    encode(previous, next) {
      const payload = !game.deltaState ? { type: "update", args: [match, next] }
        : { type: "patch", args: [match, previous._stateID, previous, next] }
      packets = audience.map(id => {
        const { type, args } = filter(id, payload)
        return JSON.stringify([type, ...args])
      })
      return packets.reduce((bytes, packet) => bytes + Buffer.byteLength(packet), 0)
    },
    replay() {
      assert.equal(packets.length, audience.length)
      for (const [i, packet] of packets.entries()) {
        const [type, ...args] = JSON.parse(packet)
        if (type === "update") { clients[i] = replay(clients[i], { type: "UPDATE", state: args[1] }) }
        else {
          if (clients[i]._stateID !== args[1]) { throw Error("boardgame.io client is out of sync") }
          clients[i] = replay(clients[i], { type: "PATCH", patch: args[3] })
          if (clients[i]._stateID !== args[2]) { throw Error("boardgame.io patch did not replay") }
        }
      }
    },
    project(index) {
      const { G, ctx } = clients[index]
      return { tiles: G.tiles, turn: G.turn, currentPlayer: ctx.currentPlayer, ...(Object.hasOwn(G, "hand") ? { hand: G.hand } : {}) }
    },
  }
}

function mosx() {
  const { TickJournal, TickReplica } = require("../../dist/index.js")
  const journal = new TickJournal({
    collection: "tiles",
    public: {
      entities: Object.entries(state.G.tiles),
      snapshot: () => ({ turn: state.G.turn, currentPlayer: state.ctx.currentPlayer }),
    },
    encoder: { types: { Tile: ["owner", "power"] } },
  })
  const views = audience.map(id => journal.openView(id === null ? {} : { snapshot: () => ({ hand: state.G.hands[id] }) }))
  const replicas = views.map(view => {
    const replica = new TickReplica(true)
    replica.reset(view.snapshot())
    return replica
  })
  const packets = []
  let bytes = 0
  views.forEach((view, index) => view.subscribe(packet => { bytes += packet.length; packets.push([index, packet]) }))
  return {
    encode(previous, next, cell) {
      bytes = 0
      const player = previous.ctx.currentPlayer
      journal.publish({
        changes: [[cell, next.G.tiles[cell]]],
        public: { patches: [
          { op: "replace", path: "/turn", value: next.G.turn },
          { op: "replace", path: "/currentPlayer", value: next.ctx.currentPlayer },
        ] },
        views: [{ view: views[Number(player)], patches: [{ op: "replace", path: "/hand", value: next.G.hands[player] }] }],
      })
      return bytes
    },
    replay() {
      assert.equal(packets.length, audience.length)
      for (const [index, packet] of packets) { replicas[index].apply(packet) }
      packets.length = 0
    },
    project: index => replicas[index].state,
  }
}

const runtime = mode === "tick" ? mosx() : boardgame()
const check = () => audience.forEach((id, i) => assert.deepEqual(runtime.project(i), expected(id)))
if (verify) { check() }
const samples = { reducer: [], publish: [], replay: [], replication: [], endToEnd: [] }
let bytes = 0
for (let i = 0; i < warmup + moves; i++) {
  const cell = cellAt(i)
  const previous = state
  const playerID = previous.ctx.currentPlayer
  const t0 = performance.now()
  state = reduce(previous, { type: "MAKE_MOVE", payload: { type: "play", args: [cell], playerID } })
  if (state._stateID !== previous._stateID + 1) { throw Error("The benchmark move was rejected") }
  const t1 = performance.now()
  const packetBytes = runtime.encode(previous, state, cell)
  const t2 = performance.now()
  runtime.replay()
  const t3 = performance.now()
  if (i >= warmup) {
    bytes += packetBytes
    samples.reducer.push(t1 - t0)
    samples.publish.push(t2 - t1)
    samples.replay.push(t3 - t2)
    samples.replication.push(t3 - t1)
    samples.endToEnd.push(t3 - t0)
  }
  if (oracle) { move(oracle, seats[i % seats.length], cell); check() }
}

const digest = createHash("sha256")
for (const index of audience.keys()) {
  const { tiles, turn, currentPlayer, hand } = runtime.project(index)
  digest.update(JSON.stringify([Object.values(tiles).map(({ owner, power }) => [owner, power]), turn, currentPlayer, hand]))
}
const percentile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1]
console.log(JSON.stringify({ mode, size, moves, verify, boardgame: packageInfo.version, bytesPerMove: bytes / moves,
  digest: digest.digest("hex"),
  timings: Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, { p50: percentile(values, .5), p95: percentile(values, .95) }])),
}))
