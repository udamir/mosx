import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { cpus } from "node:os"
import { getHeapStatistics } from "node:v8"
import { parseArgs } from "node:util"
import { diffReplication } from "./diff.mjs"
import { colyseus, mosx } from "./replication.mjs"
import { productionJournal } from "../tick/production.mjs"
import { applyWorld, makeTrace, oracle, scenarios as rpg } from "./world.mjs"
import { genres, genreTraces } from "./genres.mjs"

const scenarios = { ...rpg, rpg: { ...rpg.capital, hz: 20, substeps: 1, inventorySlots: 96, patrolPeriod: 32, travelPeriod: 32 }, ...genres }

const require = createRequire(import.meta.url)
const variants = ["mosx-tags", "mosx-projection", "mosx-projection-bound", "mosx-tick", "colyseus", "json-patch", "microdiff-msgpack"]
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    variant: { type: "string", multiple: true },
    warmup: { type: "string", default: "30" },
    ticks: { type: "string", default: "120" },
    rounds: { type: "string", default: "3" },
    substeps: { type: "string" },
    seed: { type: "string", default: "1937" },
    verify: { type: "boolean" },
    alloc: { type: "boolean" },
    "prepare-delay": { type: "string", default: "0" },
    child: { type: "boolean" },
  },
})
assert.ok(positionals.length <= 1, "Specify at most one scenario")
const name = positionals[0] ?? "party"
const config = scenarios[name]
assert.ok(Object.hasOwn(scenarios, name), "Unknown scenario. Choose " + Object.keys(scenarios).join(", "))
const warmup = Number(values.warmup)
const ticks = Number(values.ticks)
const rounds = Number(values.rounds)
const seed = Number(values.seed)
assert.ok(Number.isInteger(warmup) && warmup >= 0)
assert.ok(Number.isInteger(ticks) && ticks > 0)
assert.ok(Number.isInteger(rounds) && rounds > 0)
assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff)
const substeps = Number(values.substeps ?? config.substeps ?? 1)
assert.ok(Number.isInteger(substeps) && substeps >= 1 && substeps <= 64)
const prepareDelay = Number(values["prepare-delay"])
assert.ok(Number.isInteger(prepareDelay) && prepareDelay >= 0)
const selected = values.variant ?? ["mosx-projection-bound", "mosx-tick", "colyseus", "json-patch", "microdiff-msgpack"]
assert.ok(selected.every(variant => variants.includes(variant)), "Unknown --variant")
const percentile = (numbers, fraction) => {
  const sorted = [...numbers].sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * fraction) - 1]
}
const median = xs => percentile(xs, 0.5)

function run(variant) {
  const trace = Object.hasOwn(genreTraces, name)
    ? genreTraces[name](config, warmup + ticks, seed)
    : makeTrace(config, warmup + ticks, seed)
  const { players, initial, steps, aoiMs } = trace
  const retained = new Array(512)
  const pending = []
  let frames = 0
  let bytes = 0
  function send(index, packet) {
    if (!packet.length) { return }
    retained[frames++ % retained.length] = packet
    bytes += packet.length
    pending.push([index, packet])
  }

  const setupStart = performance.now()
  let runtime
  if (variant === "json-patch" || variant === "microdiff-msgpack") {
    const jsonPatch = require(process.env.FAST_JSON_PATCH ?? "../../../patchpack/node_modules/fast-json-patch")
    const compact = variant === "microdiff-msgpack"
    const microdiff = compact ? require(process.env.MICRODIFF ?? "../../../patchpack/bench/node_modules/microdiff").default : undefined
    const msgpack = compact ? require(process.env.MSGPACK ?? "../../../patchpack/bench/node_modules/@msgpack/msgpack") : undefined
    runtime = diffReplication(jsonPatch, microdiff, msgpack, trace, send, substeps)
  } else if (variant === "colyseus") {
    const colyseusPath = process.env.COLYSEUS_SCHEMA ?? "../../../patchpack/bench/node_modules/@colyseus/schema"
    runtime = colyseus(require(colyseusPath), trace, send, { substeps })
  } else if (variant === "mosx-tick") {
    runtime = productionJournal(require("../../dist/index.js"), require("patchpack"), trace, send, {
      verify: values.verify, substeps, prepareDelay,
    })
  } else {
    runtime = mosx(require("../../dist/index.js"), trace, send, variant === "mosx-tags",
      { substeps, bound: variant === "mosx-projection-bound", verify: values.verify })
  }
  const { peers } = runtime
  const joinBytes = peers.map(peer => peer.bootstrap())
  const setupMs = performance.now() - setupStart
  const actual = {
    actors: new Map(initial.actors),
    bags: new Map([...initial.bags].map(([id, bag]) => [id, new Map(bag)])),
  }
  function check(tick) {
    for (const [i, peer] of peers.entries()) {
      const expected = oracle(actual, players[i], config)
      assert.deepEqual(peer.state(), expected, `${variant}, tick ${tick}, player ${players[i]}`)
    }
  }

  check(0)
  const producer = [], client = [], roundTrip = []
  const allocation = values.alloc ? [] : undefined
  let countFrames = 0, countBytes = 0, visible = 0, entries = 0, exits = 0, spawns = 0, despawns = 0, updates = 0, inventoryUpdates = 0
  const checkFrameOwnership = packets => {
    const buffers = new Set(packets.map(([, packet]) => packet.buffer))
    assert.equal(buffers.size, packets.length, "each recipient owns the backing store")
    assert.ok(packets.every(([, packet]) => packet.byteLength === packet.buffer.byteLength))
  }

  for (const [index, step] of steps.entries()) {
    // Rejoin a moving player from its current view during the parity pass.
    if (values.verify && index === Math.floor(steps.length / 2)) {
      peers[0].bootstrap()
      check(index)
    }
    const beforeFrames = frames, beforeBytes = bytes
    const beforeAlloc = allocation ? getHeapStatistics().total_allocated_bytes : 0
    const start = performance.now()
    runtime.publish(step)
    const published = performance.now()
    for (const [i, packet] of pending) {
      peers[i].decode(packet, values.verify ? (section, id) => {
        if (section === "world") {
          assert.ok(step.views[i].visible.has(id), `out-of-range update for ${id}`)
        }
        if (section === "inventories") { assert.equal(id, players[i], "inventory leaked to another player") }
      } : undefined)
    }
    const end = performance.now()
    if (allocation && index >= warmup) { allocation.push(getHeapStatistics().total_allocated_bytes - beforeAlloc) }
    if (values.verify) { checkFrameOwnership(pending) }
    pending.length = 0
    applyWorld(actual, step)
    if (values.verify || index === steps.length - 1) { check(index + 1) }
    if (index < warmup) { continue }

    producer.push(published - start)
    client.push(end - published)
    roundTrip.push(end - start)
    countFrames += frames - beforeFrames
    countBytes += bytes - beforeBytes
    for (const view of step.views) {
      visible += view.visible.size
      entries += view.enter.length
      exits += view.leave.length
    }
    updates += step.changes.length
    inventoryUpdates += step.inventory.length
    spawns += step.added.length
    despawns += step.removed.length
  }

  runtime.close()
  return {
    variant, setupMs, peakRssMiB: process.resourceUsage().maxRSS / 1024,
    aoiMedian: median(aoiMs.slice(warmup)), aoiP95: percentile(aoiMs.slice(warmup), 0.95),
    snapshotBytesPerPlayer: joinBytes.reduce((a, b) => a + b, 0) / peers.length,
    producerMedian: median(producer), producerP95: percentile(producer, 0.95),
    clientsMedian: median(client),
    tickMedian: median(roundTrip), tickP95: percentile(roundTrip, 0.95),
    framesPerTick: countFrames / ticks, bytesPerTick: countBytes / ticks,
    visiblePerPlayer: visible / (ticks * players.length), entriesPerTick: entries / ticks, exitsPerTick: exits / ticks,
    allocatedBytesPerTick: allocation ? median(allocation) : undefined,
    spawns, despawns, worldUpdatesPerTick: updates / ticks, inventoryUpdatesPerTick: inventoryUpdates / ticks,
  }
}

if (values.child) {
  assert.equal(selected.length, 1)
  console.log(JSON.stringify(run(selected[0])))
} else {
  const results = selected.map(variant => ({ variant, runs: [] }))
  for (let round = 0; round < (values.verify ? 1 : rounds); round++) {
    // Alternate order without running variants concurrently or sharing V8 feedback.
    const order = round % 2 ? [...results].reverse() : results
    for (const result of order) {
      const childArgs = [fileURLToPath(import.meta.url), name, "--child", "--variant", result.variant,
        "--warmup", String(warmup), "--ticks", String(ticks), "--seed", String(seed), "--substeps", String(substeps)]
      if (values.verify) { childArgs.push("--verify") }
      if (values.alloc) { childArgs.push("--alloc") }
      if (prepareDelay) { childArgs.push("--prepare-delay", String(prepareDelay)) }
      const child = spawnSync(process.execPath, childArgs, { encoding: "utf8" })
      if (child.error) { throw child.error }
      if (child.stderr) { process.stderr.write(child.stderr) }
      if (child.status !== 0) { throw Error(`${result.variant} failed (${child.status ?? child.signal})`) }
      result.runs.push(JSON.parse(child.stdout))
    }
  }
  console.log(JSON.stringify({
    scenario: name, config, seed, substeps, prepareDelay, warmup, ticks, verifiedEveryTick: !!values.verify,
    environment: { node: process.version, v8: process.versions.v8, cpu: cpus()[0]?.model, arch: process.arch },
    results,
  }, null, 2))
}
