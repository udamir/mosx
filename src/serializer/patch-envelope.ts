import type { IReversibleJsonPatch, JsonPatchOp } from "../tracker/types"

const operations = ["add", "replace", "remove"] as const

export function patchOpcode(op: JsonPatchOp): number {
  return operations.indexOf(op)
}

export function readPatchOpcode(opcode: unknown): JsonPatchOp {
  if (opcode === 0 || opcode === 1 || opcode === 2) { return operations[opcode] }
  throw Error("Invalid patch opcode")
}

export function isPointer(value: unknown): value is string {
  return typeof value === "string" && (value === "" || value.startsWith("/")) && !/~(?![01])/.test(value)
}

export function appendPatchValues(parts: unknown[], patch: IReversibleJsonPatch): void {
  if (patch.op !== "remove") { parts.push(patch.value) }
  if (patch.op !== "add" && "oldValue" in patch) { parts.push(patch.oldValue) }
}

export function readPatchValues(op: JsonPatchOp, path: string, parts: readonly unknown[], start: number): IReversibleJsonPatch {
  const count = parts.length - start
  if (op === "add" && count === 1) { return { op, path, value: parts[start] } }
  if (op === "replace" && (count === 1 || count === 2)) {
    const patch: IReversibleJsonPatch = { op, path, value: parts[start] }
    if (count === 2) { patch.oldValue = parts[start + 1] }
    return patch
  }
  if (op === "remove") {
    if (count === 0) { return { op, path } }
    if (count === 1) { return { op, path, oldValue: parts[start] } }
  }
  throw Error("Invalid patch values")
}
