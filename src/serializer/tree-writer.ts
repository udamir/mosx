import type { PatchBatch, PatchEncoder } from "patchpack"
import type { IReversibleJsonPatch } from "../tracker/types"
import type { Node } from "../tree/node"

/** One encoder per projection and delivery mode. Only projected containers
 * participate, so a computed copy cannot replace its source object's address. */
export class TreeWriter {
  readonly batch: PatchBatch
  failed = false
  private readonly token = {}
  private visibilityPending = false

  constructor(readonly encoder: PatchEncoder, state: unknown, sources: WeakMap<object, Node>) {
    encoder.bindState(state, (value, location) => {
      const node = sources.get(value)
      if (!node) { return }
      // Most nodes belong to just one stream. Allocate a weak table only
      // when another stream also needs its own independent address.
      if (!node.locationOwner || node.locationOwner === this.token) {
        node.locationOwner = this.token
        node.location = location
      } else {
        (node.locations ??= new WeakMap()).set(this.token, location)
      }
    })
    this.batch = encoder.beginBatch()
  }

  private location(node: Node) {
    if (this.visibilityPending) { return undefined }
    return node.locationOwner === this.token ? node.location : node.locations?.get(this.token)
  }

  /** A false result asks the tracker for a pointer to a not-yet-encoded object. */
  scalar(node: Node, name: string, value: unknown, previous: unknown): boolean {
    const location = this.location(node)
    if (!location) { return false }
    this.batch.replaceAt(location, location.fields?.[name] ?? name, value, previous)
    return true
  }

  queue(node: Node, name: string | undefined, patch: IReversibleJsonPatch) {
    // Visibility diffs are relative to the projected root. A hide and re-grant
    // can replace a still-attached node before this batch is flushed.
    if (name === undefined) { this.visibilityPending = true }
    const location = this.location(node)
    if (!location || name === undefined) {
      this.batch.patch(patch)
      return
    }
    const key = node.kind === "array" || node.kind === "set" ? Number(name) : location.fields?.[name] ?? name
    switch (patch.op) {
      case "add": this.batch.addAt(location, key, patch.value); break
      case "replace": this.batch.replaceAt(location, key, patch.value, patch.oldValue); break
      case "remove": this.batch.removeAt(location, key, patch.oldValue); break
    }
  }

  finish(): Uint8Array {
    if (this.failed) { this.batch.clear(); throw Error("Encoded view is out of sync. Re-subscribe clients and send a fresh snapshot.") }
    try { return this.batch.finish() }
    catch (error) { this.failed = true; throw error }
    finally { this.visibilityPending = false }
  }
}
