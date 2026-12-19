import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { cpus } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
assert(process.env.COLYSEUS_SOURCE, "Set COLYSEUS_SOURCE to the Colyseus Schema 5.0.52 checkout")
const source = resolve(process.env.COLYSEUS_SOURCE)
const build = resolve(process.env.COLYSEUS_BUILD ?? resolve(here, "../../../patchpack/bench/node_modules/@colyseus/schema/build"))
const { version } = JSON.parse(readFileSync(resolve(source, "package.json"), "utf8"))
assert.equal(version, "5.0.52")
assert.equal(JSON.parse(readFileSync(resolve(build, "../package.json"), "utf8")).version, version)

const scenarios = [
  { upstream: "e2e/room-tick", mosx: "room-tick", variant: "default" },
  { upstream: "encoder/steady-tick", mosx: "steady-tick", variant: "mut10" },
  { upstream: "encoder/steady-tick", mosx: "steady-tick", variant: "mut100" },
].map(({ upstream, mosx, variant }) => ({
  name: `${upstream}/${variant}`, variant,
  colyseus: resolve(source, `bench/scenarios/${upstream}.mjs`),
  mosx: resolve(here, `${mosx}.mjs`),
}))

const importFile = file => import(pathToFileURL(file))
const verify = process.argv[2] === "--verify"
if (verify) {
  const lib = await importFile(resolve(build, "index.mjs"))
  const { createRequire } = await import("node:module")
  const { applyDecodedPatches, PatchDecoder } = createRequire(import.meta.url)("patchpack")
  for (const scenario of scenarios) {
    const { default: expected } = await importFile(scenario.colyseus)
    const { default: actual } = await importFile(scenario.mosx)
    const variant = actual.variants?.find(entry => entry.name === scenario.variant)
    const reference = expected.setup(lib, variant)
    const candidate = actual.setup(lib, variant, { verify: true })
    const ordinary = variant ? undefined : actual.setup(lib, variant, { verify: true, bound: false })
    let decodeNext
    if (variant) {
      const decoder = lib.Reflection.decode(lib.Reflection.encode(reference.encoder))
      decoder.decode(reference.encoder.encodeAll())
      const patchDecoder = new PatchDecoder()
      const state = patchDecoder.decodeState(candidate.snapshot)
      assert.deepEqual(state, decoder.state.toJSON())
      const encode = reference.encoder.encode.bind(reference.encoder)
      reference.encoder.encode = (...args) => {
        const bytes = encode(...args)
        decoder.decode(bytes)
        return bytes
      }
      decodeNext = () => {
        applyDecodedPatches(state, patchDecoder.decode(candidate.frame))
        assert.deepEqual(state, decoder.state.toJSON())
      }
    } else {
      decodeNext = () => {
        assert.deepEqual(candidate.clients, reference.clients.map(client => client.decoder.state.toJSON()))
        assert.deepEqual(candidate.counters, reference.counters)
        assert.deepEqual(candidate.callbackLog, ordinary.callbackLog)
        candidate.callbackLog.length = ordinary.callbackLog.length = 0
      }
      decodeNext()
    }
    for (let tick = 0; tick < 96; tick++) {
      expected.run(reference, tick)
      const bytes = actual.run(candidate, tick)
      if (ordinary) { assert.equal(bytes, actual.run(ordinary, tick)) }
      decodeNext()
    }
    expected.teardown?.(reference)
    actual.teardown(candidate)
    if (ordinary) { actual.teardown(ordinary) }
    console.log(`${scenario.name} verified for 96 ticks`)
  }
} else {
  const samples = Number(process.argv[2] ?? 20)
  assert(Number.isInteger(samples) && samples > 0)
  const child = resolve(source, "bench/lib/child.mjs")
  const { median, iqr } = await importFile(resolve(source, "bench/lib/stats.mjs"))
  function sample(scenario, side) {
    const env = { ...process.env, COLYSEUS_SOURCE: source }
    if (side === "baseline") {
      env.MOSX_BUILD = process.env.MOSX_BASELINE_BUILD
      env.MOSX_ROOM_REPLAY = process.env.MOSX_BASELINE_ROOM_REPLAY ?? "ordinary"
    }
    const scenarioFile = side === "colyseus" ? scenario.colyseus : scenario.mosx
    const result = spawnSync(process.execPath, ["--expose-gc", child, scenarioFile, scenario.variant, build], {
      encoding: "utf8", env,
    })
    if (result.error) { throw result.error }
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const sides = ["colyseus", "mosx"]
  if (process.env.MOSX_BASELINE_BUILD) { sides.splice(1, 0, "baseline") }
  const output = []
  for (const scenario of scenarios) {
    if (process.env.ENCODER_ONLY === "1" && !scenario.name.startsWith("encoder/")) continue
    const results = Object.fromEntries(sides.map(side => [side, []]))
    for (const side of sides) { sample(scenario, side) }
    for (let i = 0; i < samples; i++) {
      const offset = i % sides.length
      const order = [...sides.slice(offset), ...sides.slice(0, offset)]
      if (Math.floor(i / sides.length) % 2) { order.reverse() }
      for (const side of order) { results[side].push(sample(scenario, side)) }
    }
    output.push({ scenario: scenario.name, ...Object.fromEntries(Object.entries(results).map(([side, runs]) => {
      const times = runs.map(run => run.value)
      const bytes = new Set(runs.map(run => run.bytesPerOp))
      assert.equal(bytes.size, 1, `${side} wire sizes vary between samples`)
      return [side, { medianMs: median(times), iqrMs: iqr(times), bytesPerTick: runs[0].bytesPerOp, runs }]
    })) })
  }
  console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, colyseusVersion: version, samples, output }, null, 2))
}
