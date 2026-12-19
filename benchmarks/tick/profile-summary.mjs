import { readFileSync } from "node:fs"
import { basename } from "node:path"

const watched = new Set([
  "writeField", "prepareField", "prepareObject", "prepareObjectField", "resolvePath",
  "encodePrepared", "replacePrepared", "applyBound", "op", "readValue", "writeBound", "define",
])
const inputs = process.argv.slice(2)
if (!inputs.length) {
  console.error("Usage: node benchmarks/tick/profile-summary.mjs <profile.cpuprofile> ...")
  process.exitCode = 1
}
for (const filename of inputs) {
  const profile = JSON.parse(readFileSync(filename, "utf8"))
  const nodes = new Map(profile.nodes.map(node => [node.id, node]))
  const parents = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(id => [id, node.id])))
  const phases = new Map(["producer", "client"].map(name => [name, {
    samples: 0, self: new Map(), inclusive: new Map(),
  }]))
  for (const leaf of profile.samples) {
    let phase
    const included = new Set()
    for (let id = leaf; id !== undefined; id = parents.get(id)) {
      const { functionName, url } = nodes.get(id).callFrame
      if (watched.has(functionName)) { included.add(functionName) }
      if (!phase && url.endsWith("/optimized.mjs")) {
        if (functionName === "publish") { phase = phases.get("producer") }
        if (functionName === "decode") { phase = phases.get("client") }
      }
    }
    if (!phase) { continue }
    phase.samples++
    const name = nodes.get(leaf).callFrame.functionName || "(anonymous)"
    phase.self.set(name, (phase.self.get(name) ?? 0) + 1)
    for (const marker of included) { phase.inclusive.set(marker, (phase.inclusive.get(marker) ?? 0) + 1) }
  }
  console.log(basename(filename))
  for (const [phase, { samples, self, inclusive }] of phases) {
    if (!samples) { continue }
    const ranked = (counts, count) => [...counts].sort((a, b) => b[1] - a[1]).slice(0, count)
      .map(([name, occurrences]) => `${name} ${(100 * occurrences / samples).toFixed(1)}%`).join(", ")
    console.log(`  ${phase} (${samples} samples)`)
    console.log(`    Self: ${ranked(self, 8)}`)
    console.log(`    Inclusive: ${ranked(inclusive, 12)}`)
  }
}
