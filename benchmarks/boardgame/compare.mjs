import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpus } from "node:os"
import { fileURLToPath } from "node:url"

const worker = fileURLToPath(new URL("worker.mjs", import.meta.url))
const rounds = Number(process.env.BENCH_ROUNDS ?? 5)
assert.ok(Number.isInteger(rounds) && rounds > 0)
const variants = [["boardgame-full", "full"], ["boardgame-delta", "delta"], ["boardgame-delta-aa", "delta"], ["mosx-tick", "tick"]]
function run(mode, size, verify = false) {
  return JSON.parse(execFileSync(process.execPath, [worker, mode, String(size), verify ? "verify" : "time"], { encoding: "utf8" }))
}
function parity(samples) { assert.equal(new Set(samples.map(sample => sample.digest)).size, 1, "Final client states diverged") }
function stats(values) {
  const sorted = values.toSorted((a, b) => a - b)
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) }
}
const boards = []
for (const size of [64, 4096]) {
  const verified = ["full", "delta", "tick"].map(mode => run(mode, size, true))
  parity(verified)
  const timing = Object.fromEntries(variants.map(([name]) => [name, []]))
  for (let round = 0; round < rounds; round++) {
    for (const [name, mode] of round % 2 ? variants.toReversed() : variants) { timing[name].push(run(mode, size)) }
  }
  parity(Object.values(timing).flat())
  boards.push({ size, verifiedMoves: verified[0].moves, verifiedDigest: verified[0].digest,
    timedMoves: timing[variants[0][0]][0].moves, boardgame: verified[0].boardgame,
    results: Object.fromEntries(Object.entries(timing).map(([name, runs]) => [name, {
      bytesPerMove: stats(runs.map(run => run.bytesPerMove)),
      timings: Object.fromEntries(Object.keys(runs[0].timings).map(phase => [phase, {
        p50: stats(runs.map(run => run.timings[phase].p50)), p95: stats(runs.map(run => run.timings[phase].p95)),
      }])),
    }])),
  })
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, cpu: cpus()[0]?.model, rounds, boards }, null, 2))
