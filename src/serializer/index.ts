import type { TreeWriter } from "./tree-writer"
import type { Node } from "../tree/node"
import type { ITreeNode, IReversibleJsonPatch, IListener, IChange } from "../tracker/types"
import type { MosxTracker } from "../tracker/ordered"

export { bufferFrom } from "./buffer"

export abstract class Serializer<T = unknown> {
  public nodes: WeakMap<object, ITreeNode>
  public readonly listeners: Set<IListener<T>>
  /** @deprecated Use listeners. */
  public listeneres: Set<IListener<T>>
  public readonly schemaScope: MosxTracker<T>["schemaScope"]
  public root: T

  constructor (tracker: MosxTracker<T>) {
    this.nodes = tracker.nodes
    this.listeners = tracker.listeners
    this.listeneres = this.listeners
    this.root = tracker.root
    this.schemaScope = tracker.schemaScope

    this.onCreate()
  }

  /** @internal Projection identities are optional for custom serializers. */
  public readonly projectedNodes?: WeakMap<object, Node>
  /** @internal */
  public treeWriter(_key: string): TreeWriter | undefined { return undefined }

  public get stateful() { return false }
  public openView(_key: string, _state: unknown) { /** */ }
  public closeView(_key: string) { /** */ }
  public snapshotView(_key: string, state: unknown): Buffer { return this.encodeSnapshot(state) }
  public encodeView(_key: string, patch: IReversibleJsonPatch): Buffer { return this.encodePatch(patch, undefined) }
  /** @internal Bytes used as the input to tracker-owned delivery buffers. */
  public encodeViewBytes(key: string, patch: IReversibleJsonPatch): Uint8Array { return this.encodeView(key, patch) }

  /** @internal Stateful serializers can explicitly opt into ordered transport batches. */
  public get supportsBatch() { return false }
  /** @internal */
  public encodeViewBatch(_key: string, _patches: readonly IReversibleJsonPatch[]): Uint8Array {
    throw Error("Serializer does not support encoded patch batches")
  }

  public onCreate(): void { /** */ }
  public beforeChange(_change: IChange, _parent: ITreeNode) { /** */ }
  public afterChange(_change: IChange, _parent: ITreeNode) { /** */ }
  public onCreateNode(_entry: ITreeNode, _target: object) { /** */ }
  public onDeleteNode(_entry: ITreeNode) { /** */ }

  public abstract encodeSnapshot(value: unknown): Buffer
  public abstract decodeSnapshot(value: Buffer): unknown

  public abstract encodePatch(patch: IReversibleJsonPatch, target?: ITreeNode): Buffer
  public abstract decodePatch(buffer: Buffer): IReversibleJsonPatch
}
