import type { Serializer } from "../serializer"
import type { IMeta } from "../mosx"
import type { MosxTracker } from "./ordered"

export type JsonPatchOp = "replace" | "add" | "remove"

type AddPatch = { op: "add"; path: string; value: unknown; oldValue?: never }
type ReplacePatch = { op: "replace"; path: string; value: unknown }
type RemovePatch = { op: "remove"; path: string; value?: never }

export type IJsonPatch = AddPatch | ReplacePatch | RemovePatch
export type IReversibleJsonPatch = AddPatch | ((ReplacePatch | RemovePatch) & { oldValue?: unknown })
export type IEncodedJsonPatch = IReversibleJsonPatch & { encoded?: Buffer }

export type MosxPatchListener<T> = (patch: IEncodedJsonPatch, obj: object, root: T) => void

export type MosxPatchBatchListener<T> = (encoded: Buffer, root: T) => void

export interface IMosxSnapshotParams {
  tags?: string | string[]
  spy?: boolean
  reversible?: boolean
}

export interface IMosxPatchParams extends IMosxSnapshotParams {
  filter?: JsonPatchOp | JsonPatchOp[]
}

export interface IMosxTrackerParams {
  /** A custom serializer may specialize its root type. The tracker exposes the initialized codec as Serializer. */
  serializer?: (new (tracker: MosxTracker) => Serializer<any>) | undefined
  reversible?: boolean
  privateMapValuePatch?: boolean
}

export interface IMosxTracker<T> {
  onPatch: (listener: MosxPatchListener<T>, params?: IMosxPatchParams) => IDisposer
  snapshot(params?: IMosxSnapshotParams): Record<string, unknown> | Buffer
  serializer?: Serializer | undefined
  dispose(): void
}

export interface IMosxBatchTracker<T> extends IMosxTracker<T> {
  onPatchBatch(listener: MosxPatchBatchListener<T>, params?: IMosxPatchParams): IDisposer
  snapshotBatch(params?: IMosxSnapshotParams): Buffer
  batch<R>(fn: () => R): R
}

/** @deprecated Retained for deep-import compatibility. */
export interface ITagsChange {
  type: string
  newValue: Set<string>
  oldValue?: Set<string>
}

export type IDisposer = () => void

export type IChange =
  | { type: "add"; object: object; name: PropertyKey; newValue: unknown; oldValue?: unknown }
  | { type: "update"; object: object; name?: PropertyKey; index?: number; newValue: unknown; oldValue: unknown }
  | { type: "delete" | "remove"; object: object; name: PropertyKey; oldValue: unknown }
  | IArraySplice

export interface IArraySplice {
  type: "splice"
  object: object
  index: number
  added: unknown[]
  removed: unknown[]
  addedCount: number
  removedCount: number
}

export interface ITreeNode {
  id: number
  path: string
  parent: ITreeNode | undefined
  meta: IMeta
  hidden: boolean
  /** @deprecated Ownership tags are maintained by MosxAdmin. */
  tags: Set<string> | null
  dispose: IDisposer
}

export interface IListener<T> {
  handler: MosxPatchListener<T>
  filter: Set<JsonPatchOp>
  tags: string[]
  reversible: boolean
  spy?: boolean
}
