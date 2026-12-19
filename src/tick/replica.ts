import { PatchDecoder } from "patchpack"
import { visitPatchStreams } from "../serializer/shared"
import type { TickDocument } from "./types"

function documentRoot(value: unknown): TickDocument {
  if (value !== null && typeof value === "object") {
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype === Object.prototype || prototype === null) { return value as TickDocument }
  }
  throw Error("Tick snapshot must contain document roots")
}

/** Client-side replica for a TickJournal stream. Treat the returned live tree as read-only. */
export class TickReplica {
  private local = new PatchDecoder()
  private common = new PatchDecoder()
  private localState: TickDocument = {}
  private commonState: TickDocument = {}
  private healthy = false

  constructor(private readonly shared = false) {}

  public reset(snapshot: Buffer): Readonly<TickDocument> {
    this.healthy = false
    this.local = new PatchDecoder()
    this.common = new PatchDecoder()
    if (this.shared) {
      let parts = 0
      visitPatchStreams(snapshot, bytes => { this.commonState = documentRoot(this.common.bindState(bytes)); parts++ },
        bytes => { this.localState = documentRoot(this.local.bindState(bytes)); parts++ })
      if (parts !== 2) { throw Error("A shared tick snapshot requires both streams") }
    } else {
      this.localState = documentRoot(this.local.bindState(snapshot))
    }
    this.healthy = true
    return this.state
  }

  public apply(frame: Buffer): void {
    if (!this.healthy) { throw Error("Install a tick snapshot before applying deltas") }
    this.healthy = false
    if (this.shared) {
      visitPatchStreams(frame, bytes => this.common.applyBound(bytes), bytes => this.local.applyBound(bytes))
    } else {
      this.local.applyBound(frame)
    }
    this.healthy = true
  }

  public get state(): Readonly<TickDocument> {
    if (!this.healthy) { throw Error("Tick replica requires a snapshot") }
    return this.shared ? { ...this.commonState, ...this.localState } : this.localState
  }
}
