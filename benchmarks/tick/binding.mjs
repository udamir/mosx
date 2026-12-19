// Fresh-process, codec-only timing. Application and parity checks are outside the clocks.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { cpus } from "node:os"
import { join } from "node:path"
import { colyseus } from "../rpg/replication.mjs"
import { makeTrace, scenarios, applyWorld, oracle } from "../rpg/world.mjs"
import { genres, genreTraces } from "../rpg/genres.mjs"
import { productionJournal } from "./production.mjs"

const require = createRequire(import.meta.url)
const previous = process.env.BASELINE_ROOT
const games = {
  rpg: { ...scenarios.capital, hz: 20, substeps: 1, inventorySlots: 96, patrolPeriod: 32, travelPeriod: 32 },
  ...genres,
}
const warmup = 48
const ticks = 192
const seed = 1937
const schema = process.env.COLYSEUS_SCHEMA ?? "../../../patchpack/bench/node_modules/@colyseus/schema"
const percentile = (a, p) => [...a].sort((a, b) => a - b)[Math.ceil(a.length * p) - 1]

function worker(game, version, verify) {
  const config = games[game]
  const trace = (genreTraces[game] ?? makeTrace)(config, warmup + ticks, seed)
  const { initial, players, steps } = trace
  const options = { substeps: config.substeps, verify, prepareDelay: 0 }
  let elapsed = 0,
    traffic = 0,
    frames = 0
  const output = [],
    messages = []
  const send = (i, packet) => {
    traffic += packet.length
    frames++
    output.push([i, packet])
  }
  let runtime
  if (version === "colyseus") {
    const lib = require(schema)
    class Clocked extends lib.Encoder {
      encode(it, view, ...args) {
        if (view) return super.encode(it, view, ...args) // Nested inside encodeView.
        const start = performance.now()
        const bytes = super.encode(it, view, ...args)
        elapsed += performance.now() - start
        return bytes
      }
      encodeView(view, offset, it, ...args) {
        const start = performance.now()
        const bytes = super.encodeView(view, offset, it, ...args)
        elapsed += performance.now() - start
        return bytes
      }
    }
    runtime = colyseus({ ...lib, Encoder: Clocked }, trace, send, options)
  } else {
    const api = version === "previous" ? require(join(previous, "mosx/dist")) : require("../../dist")
    const lib = version === "previous" ? require(join(previous, "patchpack")) : require("patchpack")
    const proto = lib.PatchEncoder.prototype
    const peers = new WeakMap()
    for (const method of ["reset", "bindState"]) {
      const init = proto[method]
      if (!init) continue
      proto[method] = function (...args) {
        const snapshot = init.apply(this, args)
        const d = new lib.PatchDecoder()
        d.decodeState(snapshot)
        peers.set(this, d)
        return snapshot
      }
    }
    function timed(ctx, fn, decoder) {
      return function (...args) {
        const t = performance.now()
        const bytes = fn.apply(ctx, args)
        elapsed += performance.now() - t
        messages.push([decoder, bytes])
        return bytes
      }
    }
    if (version === "previous" && !proto.beginBatch) {
      const encode = proto.encodePrepared
      proto.encodePrepared = function (ops) {
        return timed(this, encode, peers.get(this))(ops)
      }
    } else {
      const begin = proto.beginBatch
      proto.beginBatch = function () {
        const batch = begin.call(this)
        batch.finish = timed(batch, batch.finish, peers.get(this))
        return batch
      }
    }
    runtime = productionJournal(api, lib, trace, send, options)
  }
  const expected = []
  const prior =
    verify && previous && version === "bound"
      ? productionJournal(
          require(join(previous, "mosx/dist")),
          require(join(previous, "patchpack")),
          trace,
          (i, packet) => expected.push([i, packet]),
          { ...options, verify: false },
        )
      : undefined
  const peers = runtime.peers
  for (const p of peers) p.bootstrap()
  const actual = {
    actors: new Map(initial.actors),
    bags: new Map([...initial.bags].map(([id, b]) => [id, new Map(b)])),
  }
  function check() {
    for (const [i, p] of peers.entries()) assert.deepEqual(p.state(), oracle(actual, players[i], config))
  }
  check()
  const publish = [],
    encode = [],
    decode = []
  let total = 0,
    delivered = 0,
    ops = 0
  for (const [index, step] of steps.entries()) {
    if (verify && index === steps.length / 2) {
      peers[0].bootstrap()
      check()
    }
    elapsed = traffic = frames = 0
    const startPublish = performance.now()
    runtime.publish(step)
    const publishTime = performance.now() - startPublish
    if (prior) {
      prior.publish(step)
      assert.deepEqual(output, expected)
      expected.length = 0
    }
    let read = 0
    for (const [decoder, bytes] of messages) {
      const start = performance.now()
      const patches = decoder.decode(bytes)
      read += performance.now() - start
      ops += patches.length
    }
    messages.length = 0
    if (verify) {
      assert.equal(new Set(output.map(([, b]) => b.buffer)).size, output.length)
      for (const [, bytes] of output) assert.equal(bytes.byteLength, bytes.buffer.byteLength)
    }
    for (const [i, packet] of output) {
      peers[i].decode(
        packet,
        verify
          ? (section, id) => {
              if (section === "world") assert.ok(step.views[i].visible.has(id))
              if (section === "inventories") assert.equal(id, players[i])
            }
          : undefined,
      )
    }
    output.length = 0
    applyWorld(actual, step)
    if (verify || index === steps.length - 1) check()
    if (index >= warmup) {
      publish.push(publishTime * 1000)
      encode.push(elapsed * 1000)
      decode.push(read * 1000)
      total += traffic
      delivered += frames
    }
  }
  prior?.close()
  runtime.close()
  assert.ok(encode.some((x) => x > 0))
  assert.ok(version === "colyseus" || ops > 0)
  return {
    publish: percentile(publish, 0.5),
    publishP95: percentile(publish, 0.95),
    encode: percentile(encode, 0.5),
    p95: percentile(encode, 0.95),
    decode: ops ? percentile(decode, 0.5) : null,
    bytes: total / ticks,
    frames: delivered / ticks,
  }
}

if (process.argv[2] === "worker") {
  console.log(JSON.stringify(worker(process.argv[3], process.argv[4], process.argv[5] === "verify")))
} else {
  const rounds = Number(process.env.ROUNDS ?? 5)
  const results = {}
  const variants = previous ? ["previous", "bound", "control", "colyseus"] : ["bound", "control", "colyseus"]
  for (const game of Object.keys(games)) {
    const rows = (results[game] = Object.fromEntries(variants.map((k) => [k, []])))
    for (let i = -1; i < rounds; i++) {
      for (const v of i % 2 ? [...variants].reverse() : variants) {
        if (i < 0 && (v === "control" || v === "previous")) continue
        const data = JSON.parse(
          execFileSync(process.execPath, [import.meta.filename, "worker", game, v, i < 0 ? "verify" : "time"], {
            encoding: "utf8",
          }),
        )
        if (i >= 0) rows[v].push(data)
      }
      console.error(game, i < 0 ? "verified" : i + 1)
    }
    for (const v of variants)
      if (v !== "colyseus")
        for (const r of rows[v]) {
          assert.equal(r.bytes, rows.bound[0].bytes)
          assert.equal(r.frames, rows.bound[0].frames)
        }
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        patchpack: require("patchpack/package.json").version,
        cpu: cpus()[0].model,
        colyseus: require(schema + "/package.json").version,
        seed,
        warmup,
        ticks,
        rounds,
        results,
      },
      null,
      2,
    ),
  )
}
