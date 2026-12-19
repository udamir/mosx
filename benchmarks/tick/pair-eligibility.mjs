// Audit actual channel operations after visibility, coalescing and no-op suppression.
import assert from "node:assert/strict"
// Run standalone. Instrumentation is confined to this process and is never timed.
import { createRequire } from "node:module"
import { productionJournal } from "./production.mjs"
import { makeTrace, scenarios } from "../rpg/world.mjs"
import { genres, genreTraces } from "../rpg/genres.mjs"

const require = createRequire(import.meta.url)
const api = require("../../dist/index.js")
const codec = require("patchpack")
const proto = codec.PatchEncoder.prototype
const { beginBatch } = proto
const byte = v => Number.isInteger(v) && v >= 0 && v <= 255
let row
proto.beginBatch = function() {
  const b = beginBatch.call(this)
  const { replaceAt, finish } = b
  let last, offset, previous, adjacent = 0, pairs = 0
  b.replaceAt = (location, key, value, old) => {
    if (location.fields && key === location.fields.y && last === location && offset === b.length) {
      adjacent++
      if (byte(previous) && byte(value)) pairs++
    }
    last = location.fields && key === location.fields.x ? location : undefined
    previous = value
    offset = b.length + 1
    replaceAt(location, key, value, old)
  }
  b.finish = () => {
    row.frames++
    row.ops += b.length
    row.xy += adjacent
    row.bytePairs += pairs
    if (pairs * 2 === b.length) row.wholeByteFrames++
    if (adjacent * 2 === b.length) row.wholeNumericShape++
    adjacent = pairs = 0
    last = undefined
    return finish()
  }
  return b
}
const configs = { rpg: { ...scenarios.capital, hz: 20, substeps: 1, inventorySlots: 96, patrolPeriod: 32, travelPeriod: 32 }, ...genres }
const results = {}
try {
  for (const [name, config] of Object.entries(configs)) {
    const trace = (genreTraces[name] ?? makeTrace)(config, 150, 1937)
    const journal = productionJournal(api, codec, trace, () => {}, { substeps: config.substeps, prepareDelay: 0 })
    const counters = () => ({ frames: 0, ops: 0, xy: 0, bytePairs: 0, wholeByteFrames: 0, wholeNumericShape: 0 })
    row = counters()
    for (const [i, step] of trace.steps.entries()) {
      if (i === 30) row = counters()
      journal.publish(step)
    }
    journal.close()
    results[name] = { ...row, byteOpPct: (200 * row.bytePairs / row.ops).toFixed(2), xyOpPct: (200 * row.xy / row.ops).toFixed(2) }
  }
  console.table(results)
} finally {
  proto.beginBatch = beginBatch
}

// Positive control. Compare the existing journal against an independent registry
// across a visibility change and replay the candidate bytes on a stock replica.
const encoder = { types: { World: ["world"], Actor: ["x", "y", "hp"] } }
const journal = new api.TickJournal({ encoder })
const a = { x: 1, y: 2, hp: 3 }, b = { x: 5, y: 6, hp: 7 }
const view = journal.openView({ entities: [["a", a]] })
const replica = new api.TickReplica()
const candidate = new codec.PatchEncoder(encoder)
candidate.reset({ world: { a } })
const snapshot = view.snapshot()
assert.deepEqual(snapshot, Buffer.from(candidate.snapshot({ world: { a } })))
replica.reset(snapshot)
const plan = candidate.createBytePairs({ fields: ["x", "y"] })
plan.register(0, "/world/a")
let packet
view.subscribe(bytes => { packet = bytes })
function verify(bytes) {
  const frame = Buffer.from(bytes)
  assert.deepEqual(packet, frame)
  replica.apply(frame)
  packet = undefined
}
journal.publish({ changes: [["a", { x: 8, y: 9 }]] })
verify(plan.encode(Uint32Array.of(8 << 16 | 9 << 24)))
journal.publish({ views: [{ view, enter: [["b", b]] }] })
verify(candidate.encode({ op: "add", path: "/world/b", value: b }))
plan.register(1, "/world/b")
journal.publish({ changes: [["a", { x: 30, y: 31 }], ["b", { x: 200, y: 254 }]] })
verify(plan.encode(Uint32Array.of(30 << 16 | 31 << 24, 1 | 200 << 16 | 254 << 24)))
journal.publish({ views: [{ view, leave: ["a"] }] })
verify(candidate.encode({ op: "remove", path: "/world/a" }))
journal.publish({ changes: [["b", { x: 20, y: 25 }]] })
verify(plan.encode(Uint32Array.of(1 | 20 << 16 | 25 << 24)))
assert.deepEqual(replica.state, { world: { b: { x: 20, y: 25, hp: 7 } } })
plan.dispose()
view.close()
console.log("Movement, enter, leave and TickReplica replay passed")
