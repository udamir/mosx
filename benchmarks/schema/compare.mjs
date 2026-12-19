import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { cpus } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const worker = fileURLToPath(new URL("worker.mjs", import.meta.url))
const current = resolve("dist/index.js")
const baseline = process.argv[2] ? resolve(process.argv[2]) : current
const rounds = Number(process.env.BENCH_ROUNDS ?? 5)
const variants = [["baseline", "decorator", baseline], ["baseline AA", "decorator", baseline],
  ["current decorator", "decorator", current], ["builder", "builder", current]]
const metric = (samples, name) => {
  const values = samples.map(sample => sample[name]).sort((a, b) => a - b)
  return { min: values[0], med: values[Math.floor(values.length / 2)], max: values.at(-1) }
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, cpu: cpus()[0]?.model, rounds }))
for (const mode of ["public", "views"]) {
  const result = Object.fromEntries(variants.map(([label]) => [label, []]))
  let fingerprint
  let orderedFingerprint
  let count
  for (let round = 0; round < rounds; round++) {
    for (const [label, variant, path] of round % 2 ? variants.toReversed() : variants) {
      const sample = JSON.parse(execFileSync(process.execPath, [worker, variant, path, mode], {
        encoding: "utf8", env: { ...process.env, NODE_PATH: resolve("node_modules") },
      }))
      fingerprint ??= sample.digest
      orderedFingerprint ??= sample.orderedDigest
      count ??= sample.frames
      assert.equal(sample.digest, fingerprint, `${label} ${mode} projection diverged`)
      assert.equal(sample.orderedDigest, orderedFingerprint, `${label} ${mode} ordered patches diverged`)
      assert.equal(sample.frames, count, `${label} ${mode} callback count diverged`)
      result[label].push(sample)
    }
  }
  const keys = ["createMs", "setupMs", "producerP50", "replayP50", "tickP50", "tickP95", "bytesPerTick", "snapshotBytes"]
  console.log(JSON.stringify({ mode, frames: count, digest: fingerprint, orderedDigest: orderedFingerprint,
    metrics: Object.fromEntries(Object.entries(result).map(([label, samples]) => [label,
      Object.fromEntries(keys.map(key => [key, metric(samples, key)])),
    ])) }))
}
