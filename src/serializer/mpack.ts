import { decodeValue, encodeValue } from "patchpack"
import type { IReversibleJsonPatch, ITreeNode } from "../tracker/types"
import { bufferFrom, Serializer } from "."
import { appendPatchValues, isPointer, patchOpcode, readPatchOpcode, readPatchValues } from "./patch-envelope"

export class MPackSerializer<T = unknown> extends Serializer<T> {
  public override encodeSnapshot(value: unknown): Buffer {
    return bufferFrom(encodeValue(value))
  }

  public override decodeSnapshot(buffer: Buffer): unknown {
    return decodeValue(buffer)
  }

  public override encodePatch(patch: IReversibleJsonPatch, _entry?: ITreeNode): Buffer {
    const parts: unknown[] = [patchOpcode(patch.op), patch.path]
    appendPatchValues(parts, patch)
    return bufferFrom(encodeValue(parts))
  }

  public override decodePatch(buffer: Buffer): IReversibleJsonPatch {
    const parts = decodeValue(buffer)
    if (!Array.isArray(parts) || !isPointer(parts[1])) { throw Error("Invalid patch envelope") }
    return readPatchValues(readPatchOpcode(parts[0]), parts[1], parts, 2)
  }
}
