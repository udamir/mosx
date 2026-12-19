import assert from "node:assert/strict"
import { cpus } from "node:os"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { applyDecodedPatches } from "patchpack"

const localRequire = createRequire(import.meta.url)
const current = localRequire(resolve("dist/index.js"))
const baseline = process.env.MOSX_BASELINE
const colyseus = process.env.COLYSEUS_SCHEMA
const target = createRequire(resolve("package.json"))
const newCodec = target("patchpack")
const legacy = baseline ? localRequire(resolve(baseline)) : undefined
const legacyCodec = baseline ? createRequire(resolve(baseline))("patchpack") : undefined
const col = colyseus ? localRequire(resolve(colyseus)) : undefined
if (col) col.Encoder.BUFFER_SIZE = 256 * 1024
const jsonPatch = process.env.FAST_JSON_PATCH
  ? localRequire(resolve(process.env.FAST_JSON_PATCH)) : undefined
let checksum = 0

const workload = {
  scalar: { iterations: 8000, write: (state, n) => { state.n = n + 1 } },
  replace256: { iterations: 800, write: (state, n, array) => {
    state.rows = array(Array.from({ length: 256 }, (_, j) => n + j))
  } },
  front4096: { iterations: 800, write: (state, n, _array, afterCommit) => {
    state.rows.unshift(-n - 1)
    afterCommit?.()
    state.rows.shift()
    afterCommit?.()
  } },
}
const plain = data => JSON.parse(JSON.stringify(data))
const bytes = value => value?.byteLength ?? 0

const models = new Map()
function mosxModel(api) {
  const cached = models.get(api)
  if (cached) return cached
  class Root {
    constructor(length) {
      this.n = 0
      this.rows = Array.from({ length }, (_, i) => i)
    }
  }
  for (const key of ["n", "rows"]) {
    const descriptor = api.mx(Root.prototype, key)
    if (descriptor) Object.defineProperty(Root.prototype, key, descriptor)
  }
  const Model = api.mx.Object(Root)
  models.set(api, Model)
  return Model
}

function mosxFixture(api, codec, schema, listeners, name, apply = false) {
  const Model = mosxModel(api)
  const root = new Model(name === "front4096" ? 4096 : 256)
  const tracker = api.Mosx.createTracker(root, schema ? { serializer: api.SchemaSerializer } : {})
  const clients = []
  let produced = 0
  let snapshotBytes = 0
  try {
    for (let i = 0; i < listeners; i++) {
      let state
      const decoder = apply && schema ? new codec.PatchPack() : undefined
      tracker.onPatch(patch => {
        if (i === 0) produced += bytes(patch.encoded)
        checksum += patch.path.length + bytes(patch.encoded) + (patch.value?.length ?? 0)
        if (!apply) return
        const decoded = decoder ? decoder.decodePatch(patch.encoded) : patch
        if (codec.applyDecodedPatches && decoder) codec.applyDecodedPatches(state, [decoded])
        else applyDecodedPatches(state, [decoded])
      })
      const initial = tracker.snapshot()
      snapshotBytes = bytes(initial)
      if (apply) {
        state = decoder ? decoder.decodeState(initial) : initial
        clients.push(state)
      }
    }
  } catch (error) {
    tracker.dispose()
    throw error
  }
  return {
    step(n, afterCommit) {
      workload[name].write(root, n, items => items, afterCommit)
      if (name !== "front4096") afterCommit?.()
    },
    expected: () => plain(api.Mosx.getSnapshot(root)),
    clients: () => clients.map(plain),
    close: () => tracker.dispose(),
    wire: () => ({ produced, snapshotBytes }),
  }
}

function colyseusFixture(listeners, name, apply = false) {
  const State = col.schema({ n: col.t.number(), rows: col.t.array("number") })
  const root = new State()
  root.n = 0
  root.rows = new col.ArraySchema(...Array.from({ length: name === "front4096" ? 4096 : 256 }, (_, i) => i))
  const encoder = new col.Encoder(root)
  const initial = encoder.encodeAll()
  encoder.discardChanges()
  const decoders = apply ? Array.from({ length: listeners }, () => {
    const decoder = new col.Decoder(new State())
    decoder.decode(initial)
    return decoder
  }) : []
  let produced = 0
  return {
    step(n, afterCommit) {
      // The front case has two ordered commits. Encode each separately like the
      // Mosx fixture, so cancellation in a single tick does not hide work.
      const encode = () => {
        const payload = encoder.encode()
        encoder.discardChanges()
        produced += payload.length
        for (let i = 0; i < listeners; i++) {
          const owned = Buffer.from(payload)
          checksum += owned.length
          if (apply) decoders[i].decode(owned)
        }
        afterCommit?.()
      }
      if (name === "front4096") { root.rows.unshift(-n - 1); encode(); root.rows.shift(); encode() }
      else { workload[name].write(root, n, items => new col.ArraySchema(...items)); encode() }
    },
    expected: () => plain(root),
    clients: () => decoders.map(decoder => plain(decoder.state)),
    close: () => {},
    wire: () => ({ produced, snapshotBytes: initial.length }),
  }
}

function jsonFixture(listeners, name, apply = false) {
  const root = { n: 0, rows: Array.from({ length: name === "front4096" ? 4096 : 256 }, (_, i) => i) }
  const observation = jsonPatch.observe(root)
  const initial = JSON.stringify(root)
  const clients = apply ? Array.from({ length: listeners }, () => JSON.parse(initial)) : []
  let produced = 0
  return {
    step(n, afterCommit) {
      const encode = () => {
        const payload = JSON.stringify(jsonPatch.generate(observation))
        produced += Buffer.byteLength(payload)
        for (let i = 0; i < listeners; i++) {
          checksum += payload.length
          if (apply) jsonPatch.applyPatch(clients[i], JSON.parse(payload))
        }
        afterCommit?.()
      }
      if (name === "front4096") { root.rows.unshift(-n - 1); encode(); root.rows.shift(); encode() }
      else { workload[name].write(root, n, items => items); encode() }
    },
    expected: () => plain(root),
    clients: () => clients.map(plain),
    close: () => jsonPatch.unobserve(root, observation),
    wire: () => ({ produced, snapshotBytes: Buffer.byteLength(initial) }),
  }
}

function median(values) { return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] }

function measure(setup, iterations, decode) {
  const values = []
  for (let round = 0; round < 7; round++) {
    global.gc?.()
    const fixture = setup(decode)
    try {
      const warmup = Math.min(iterations, Math.max(25, Math.floor(iterations / 4)))
      for (let i = 0; i < warmup; i++) fixture.step(i)
      const before = performance.now()
      for (let i = 0; i < iterations; i++) fixture.step(i + warmup)
      if (round) values.push((performance.now() - before) * 1000 / iterations)
    } finally { fixture.close() }
  }
  const value = median(values)
  return [value, values[0], values.at(-1)]
}

console.log(process.version, process.arch, cpus()[0].model)
console.log("| Workload | Runtime | Clients | Producer µs | Producer range µs | With decode/apply µs | Bytes/op | Snapshot bytes |")
console.log("| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |")
const only = process.env.MOSX_PROD_FILTER && new RegExp(process.env.MOSX_PROD_FILTER)
for (const [name, { iterations }] of Object.entries(workload)) {
  for (const count of [1, 16]) {
    const variants = [
      ["Mosx native raw", apply => mosxFixture(current, newCodec, false, count, name, apply)],
      [`Mosx native PatchPack ${target("patchpack/package.json").version}`, apply => mosxFixture(current, newCodec, true, count, name, apply)],
    ]
    if (legacy) {
      variants.unshift(["Mosx 0.8.11 raw", apply => mosxFixture(legacy, legacyCodec, false, count, name, apply)])
      variants.splice(1, 0,
        ["Mosx 0.8.11 PatchPack 0.4.2", apply => mosxFixture(legacy, legacyCodec, true, count, name, apply)])
    }
    if (col) variants.push(["Colyseus Schema", apply => colyseusFixture(count, name, apply)])
    if (jsonPatch) variants.push(["fast-json-patch + JSON", apply => jsonFixture(count, name, apply)])
    for (const [variant, setup] of variants) {
      if (only && !only.test([name, variant, count].join(" "))) continue
      let verify
      try {
        verify = setup(true)
        for (let i = 0; i < 12; i++) {
          verify.step(i, () => {
            assert.deepEqual(verify.clients(), Array.from({ length: count }, verify.expected))
          })
        }
        const wire = verify.wire()
        const samples = name === "front4096" && variant.startsWith("fast-json-patch") ? 50 : iterations
        const [produce, min, max] = measure(setup, samples, false)
        const [roundTrip] = measure(setup, Math.min(samples, 1000), true)
        const binary = wire.snapshotBytes > 0
        console.log("|", [name, variant, count, produce.toFixed(2), min.toFixed(2) + "–" + max.toFixed(2),
          roundTrip.toFixed(2), binary ? (wire.produced / 12).toFixed(1) : "—",
          binary ? wire.snapshotBytes : "—"].join(" | "), "|")
      } catch (error) {
        console.log("|", [name, variant, count, "Replay failed", "—", "—", "—", "—"].join(" | "), "|")
        console.error(name, variant, count, error.message)
        process.exitCode = 1
      } finally { verify?.close() }
    }
  }
}
console.log("Checksum", checksum)
