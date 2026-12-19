import { execFileSync } from "node:child_process"
import { rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
const require = createRequire(import.meta.url)
const manifest = require.resolve("typescript/package.json")
const compiler = resolve(dirname(manifest), require(manifest).bin.tsc)
rmSync(new URL("dist", root), { recursive: true, force: true })
execFileSync(process.execPath, [compiler, "-p", "tsconfig.build.json"], {
  cwd: fileURLToPath(root), stdio: "inherit",
})
