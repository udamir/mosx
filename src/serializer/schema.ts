import { PatchDecoder, PatchEncoder, PatchpackError } from "patchpack"
import type { JsonPatch, TypeDefs } from "patchpack"
import { TreeWriter } from "./tree-writer"
import type { Node } from "../tree/node"
import { mx } from "../decorators"
import type { IReversibleJsonPatch } from "../tracker/types"
import { bufferFrom, Serializer } from "."

export class SchemaSerializer<T = unknown> extends Serializer<T> {
  public override readonly projectedNodes = new WeakMap<object, Node>()
  private readonly sessions = new Map<string, TreeWriter>()
  private readonly decoder = new PatchDecoder()
  private readonly direct = new PatchEncoder({ types: this.types() })

  public override get stateful() { return true }
  public override get supportsBatch() {
    return this.encodeView === SchemaSerializer.prototype.encodeView
      && this.encodeViewBytes === SchemaSerializer.prototype.encodeViewBytes
  }

  private types(): TypeDefs {
    if (this.schemaScope) {
      return Object.fromEntries([...this.schemaScope].map(([name, meta]) =>
        [name, (meta.props ?? []).filter(prop => !prop.hidden).map(prop => prop.key)]))
    }
    return Object.fromEntries([...mx.$context.types].map(type =>
      [type.name, (type.$mx?.props ?? []).map(({ key }: { key: string }) => key)]))
  }

  public override openView(key: string, state: unknown) {
    const encoder = new PatchEncoder({ types: this.types() })
    this.sessions.set(key, new TreeWriter(encoder, state, this.projectedNodes))
  }

  /** @internal Keep serializer overrides on their public hooks. */
  public override treeWriter(key: string) {
    if (this.encodeView !== SchemaSerializer.prototype.encodeView ||
        this.encodeViewBytes !== SchemaSerializer.prototype.encodeViewBytes ||
        this.encodeViewBatch !== SchemaSerializer.prototype.encodeViewBatch) { return undefined }
    return this.sessions.get(key)
  }

  public override closeView(key: string) { this.sessions.delete(key) }

  public override snapshotView(key: string, state: unknown): Buffer {
    const session = this.sessions.get(key)
    if (!session) {
      // A caller can request a snapshot without registering a subscription.
      return bufferFrom(new PatchEncoder({ types: this.types() }).reset(state))
    }
    if (session.failed) { throw Error("Encoded view is out of sync. Re-subscribe clients and send a fresh snapshot.") }
    try { return bufferFrom(session.encoder.snapshot(state)) }
    catch (error) {
      if (!(error instanceof PatchpackError) || error.code !== "POISONED" && error.code !== "OUT_OF_SYNC") { throw error }
      throw Error("Encoded view is out of sync. Re-subscribe all clients in this view and send a fresh snapshot.", {
        cause: error,
      })
    }
  }

  public override encodeView(key: string, patch: IReversibleJsonPatch): Buffer {
    return bufferFrom(this.encodeSession(key, patch))
  }

  /** @internal The tracker copies this view before invoking subscribers. */
  public override encodeViewBytes(key: string, patch: IReversibleJsonPatch): Uint8Array {
    if (this.encodeView !== SchemaSerializer.prototype.encodeView) { return this.encodeView(key, patch) }
    return this.encodeSession(key, patch)
  }

  /** @internal The tracker copies this view before invoking subscribers. */
  public override encodeViewBatch(key: string, patches: readonly IReversibleJsonPatch[]): Uint8Array {
    return this.encodeSession(key, patches)
  }

  private encodeSession(key: string, patch: JsonPatch | readonly JsonPatch[]): Uint8Array {
    const session = this.sessions.get(key)
    if (!session) { throw Error("Encoded view has no active session") }
    if (session.failed) { throw Error("Encoded view is out of sync. Re-subscribe clients and send a fresh snapshot.") }
    try { return session.encoder.encode(patch) }
    catch (error) { session.failed = true; throw error }
  }

  public override encodeSnapshot(value: unknown): Buffer { return bufferFrom(this.direct.snapshot(value)) }
  public override decodeSnapshot(buffer: Buffer): unknown { return this.decoder.decodeState(buffer) }
  public override encodePatch(patch: IReversibleJsonPatch): Buffer { return bufferFrom(this.direct.encode(patch)) }
  public override decodePatch(buffer: Buffer): IReversibleJsonPatch {
    const patches = this.decoder.decode(buffer)
    const [patch] = patches
    if (!patch || patches.length !== 1) { throw Error("Expected one patch") }
    return patch
  }
}
