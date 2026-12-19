// Exercise the archive as a consumer with no access to the project's node_modules.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

const root = fileURLToPath(new URL("../", import.meta.url))
const require = createRequire(import.meta.url)
const manifest = require("../package.json")
const cwd = mkdtempSync(join(tmpdir(), "mosx-package-"))
const run = (bin, args) => execFileSync(bin, args, { cwd, stdio: "inherit" })
const archive = resolve(process.argv[2] ?? join(root, "temp", "release", `mosx-${manifest.version}.tgz`))

writeFileSync(join(cwd, "package.json"), '{"private":true}')
run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", archive])
run("npm", ["ls", "--all"])
const installed = join(cwd, "node_modules", "mosx")
const pkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"))
assert.equal(pkg.version, manifest.version)
assert.deepEqual(pkg.dependencies, manifest.dependencies)
run(process.execPath, ["-e", `
  const assert = require("node:assert/strict")
  const { schema, createState } = require("mosx")
  const Point = schema("Point", s => ({ x: s.number().default(42) }))
  assert.equal(createState(Point).x, 42)
`])

// Run the exact TypeScript snippets consumers see in the package and guide.
const examples = []
for (const path of [join(installed, "readme.md"), join(root, ".docs/examples.md")]) {
  const snippets = readFileSync(path, "utf8").matchAll(/```ts\n([\s\S]*?)```/g)
  for (const [, code] of snippets) {
    const file = `example-${examples.length}.mts`
    writeFileSync(join(cwd, file), code)
    examples.push(file)
  }
}
assert.ok(examples.length >= 3, "Missing release examples")
const ts = require.resolve("typescript/package.json")
run(process.execPath, [resolve(ts, "..", require(ts).bin.tsc), "--ignoreConfig", "--strict",
  "--module", "nodenext", "--target", "es2022", "--types", "node",
  "--typeRoots", join(root, "node_modules/@types"), ...examples])
for (const file of examples) run(process.execPath, [file.replace(/\.mts$/, ".mjs")])
console.log("Verified", archive, "in", cwd)
