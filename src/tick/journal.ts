import { isDeepStrictEqual } from "node:util"
import { PatchEncoder } from "patchpack"
import type { EncoderOptions, PatchBatch, PatchLocation } from "patchpack"
import { bufferFrom } from "../serializer"
import { packPatchStreams } from "../serializer/shared"
import { escapePath, setValue } from "../tree/keys"
import type { TickCommit, TickDelta, TickDocument, TickEntry, TickJournalOptions, TickListener, TickProjection, TickView } from "./types"

interface Membership {
  channel: Channel
  actor: Actor
  location?: PatchLocation | undefined
  prepareAt: number
}

interface Actor {
  value: TickDocument
  id: string
  path?: string
  observers: Map<Channel, Membership>
  pending?: TickDocument | undefined
  merged?: boolean
}

interface Channel {
  encoder: PatchEncoder
  members: Map<string, Membership>
  batch?: PatchBatch
  world?: PatchLocation
  metadata?: (() => TickDocument) | undefined
}

interface Subscription { channel: Channel; listener: TickListener }

const empty = new Uint8Array(0)
function copyValue(value: unknown): unknown {
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw new TypeError("Tick fields must be serializable PatchPack values")
  }
  return value !== null && typeof value === "object" ? structuredClone(value) : value
}
const scalar = (value: unknown): value is string | number | boolean | null =>
  value === null || typeof value === "number" || typeof value === "string" || typeof value === "boolean"
const owns = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key)

/** Explicit interest-management journal. It consumes canonical projected values, not live model references. */
export class TickJournal {
  private readonly actors = new Map<string, Actor>()
  private readonly channels = new Map<TickView, Channel>()
  private readonly subscriptions = new Set<Subscription>()
  private readonly collection: string
  private readonly prefix: string
  private readonly prepareDelay: number
  private readonly encoderOptions?: EncoderOptions | undefined
  private readonly publicChannel?: Channel
  private publicSnapshot?: Uint8Array | undefined
  private publishing = false
  private encoding = false
  private failed = false
  private time = 0

  constructor(options: TickJournalOptions = {}) {
    this.collection = options.collection ?? "world"
    this.prefix = "/" + escapePath(this.collection)
    this.prepareDelay = options.prepareDelay ?? 0
    if (!Number.isSafeInteger(this.prepareDelay) || this.prepareDelay < 0) { throw new RangeError("Invalid prepareDelay") }
    this.encoderOptions = options.encoder
    if (options.public) {
      this.publicChannel = this.createChannel(options.public)
      this.publicSnapshot = this.bind(this.publicChannel, true)
    }
  }

  public openView(projection: TickProjection = {}): TickView {
    this.assertReady()
    this.assertIdleEncoder()
    if (this.publishing) { throw Error("Cannot open a view during tick publication") }
    if (this.publicChannel && projection.entities) { throw Error("Shared views carry entities in the public stream") }
    let channel: Channel
    this.encoding = true
    try {
      channel = this.createChannel(projection)
      try { this.bind(channel, !this.publicChannel) }
      catch (error) {
        this.detach(channel)
        throw error
      }
    } finally { this.encoding = false }
    const view: TickView = {
      snapshot: () => this.viewSnapshot(view),
      subscribe: listener => this.subscribe(view, listener),
      close: () => {
        this.assertIdleEncoder()
        if (!this.channels.delete(view)) { return }
        this.detach(channel)
        for (const subscription of this.subscriptions) {
          if (subscription.channel === channel) { this.subscriptions.delete(subscription) }
        }
      },
    }
    this.channels.set(view, channel)
    return view
  }

  public publish(commit: TickCommit): void {
    this.assertReady()
    this.assertIdleEncoder()
    if (this.publishing) { throw Error("Cannot publish a tick while delivering another tick") }
    this.publishing = true
    try {
      const { publicBytes, frames } = this.encodeCommit(commit)
      const audience = [...this.subscriptions]
      let error: { value: unknown } | undefined
      for (const subscription of audience) {
        if (!this.subscriptions.has(subscription)) { continue }
        const privateBytes = frames.get(subscription.channel) ?? empty
        if (!publicBytes.length && !privateBytes.length) { continue }
        try {
          subscription.listener(this.publicChannel ? packPatchStreams(publicBytes, privateBytes) : bufferFrom(privateBytes))
        } catch (cause) {
          error ??= { value: cause }
        }
      }
      if (error) { throw error.value }
    } finally { this.publishing = false }
  }

  private assertReady() {
    if (this.failed) { throw Error("Tick journal is out of sync. Create fresh views from current snapshots.") }
  }

  private requireView(view: TickView): Channel {
    const channel = this.channels.get(view)
    if (!channel) { throw Error("Tick view is closed or belongs to a different journal") }
    return channel
  }

  private assertIdleEncoder() {
    if (this.encoding) { throw Error("Cannot change tick subscriptions or snapshot while encoding") }
  }

  private viewSnapshot(view: TickView): Buffer {
    this.assertReady()
    this.assertIdleEncoder()
    const channel = this.requireView(view)
    this.encoding = true
    try {
      const snapshot = channel.encoder.snapshot(this.document(channel, !this.publicChannel))
      if (!this.publicChannel) { return bufferFrom(snapshot) }
      const publicSnapshot = this.publicSnapshot ??= this.publicChannel.encoder.snapshot(this.document(this.publicChannel, true))
      return packPatchStreams(publicSnapshot, snapshot)
    } finally { this.encoding = false }
  }

  private subscribe(view: TickView, listener: TickListener): () => void {
    this.assertReady()
    this.assertIdleEncoder()
    const channel = this.requireView(view)
    const subscription = { channel, listener }
    this.subscriptions.add(subscription)
    return () => {
      this.assertIdleEncoder()
      this.subscriptions.delete(subscription)
    }
  }

  private createChannel(projection: TickProjection): Channel {
    const channel: Channel = {
      encoder: new PatchEncoder(this.encoderOptions),
      members: new Map(), metadata: projection.snapshot,
    }
    try {
      if (projection.entities) {
        for (const [id, value] of projection.entities) { this.attach(channel, id, value) }
      }
      return channel
    } catch (error) {
      this.detach(channel)
      throw error
    }
  }

  private bind(channel: Channel, withEntities: boolean) {
    const snapshot = channel.encoder.reset(this.document(channel, withEntities))
    if (withEntities) { channel.world = channel.encoder.location(this.prefix) }
    return snapshot
  }

  private batch(channel: Channel) {
    return channel.batch ??= channel.encoder.beginBatch()
  }

  private document(channel: Channel, withEntities: boolean): TickDocument {
    const metadata = channel.metadata?.() ?? {}
    if (owns(metadata, this.collection)) { throw Error("Tick metadata overlaps the entity collection") }
    if (!withEntities) { return { ...metadata } }
    return {
      ...metadata,
      [this.collection]: Object.fromEntries([...channel.members].map(([id, member]) => [id, member.actor.value])),
    }
  }

  private attach(channel: Channel, id: string, value: TickDocument): Actor {
    if (channel.members.has(id)) { throw Error("Entity already belongs to tick view: " + id) }
    let actor = this.actors.get(id)
    if (!actor) {
      const owned: TickDocument = {}
      for (const key of Object.keys(value)) {
        const field = value[key]
        if (field !== undefined) { setValue(owned, key, copyValue(field)) }
      }
      actor = { value: owned, id, observers: new Map() }
      this.actors.set(id, actor)
    } else {
      let count = 0
      for (const key of Object.keys(value)) {
        if (value[key] === undefined) { continue }
        count++
        if (!owns(actor.value, key) || !Object.is(value[key], actor.value[key]) && !isDeepStrictEqual(copyValue(value[key]), actor.value[key])) {
          throw Error("Conflicting canonical value for tick entity: " + id)
        }
      }
      if (count !== Object.keys(actor.value).length) { throw Error("Conflicting canonical value for tick entity: " + id) }
    }
    const member: Membership = { channel, actor, location: undefined, prepareAt: this.time + this.prepareDelay }
    actor.observers.set(channel, member)
    channel.members.set(id, member)
    return actor
  }

  private unlink(channel: Channel, id: string, actor: Actor) {
    channel.members.delete(id)
    actor.observers.delete(channel)
    if (!actor.observers.size) { this.actors.delete(id) }
  }

  private detach(channel: Channel) {
    for (const [id, member] of channel.members) { this.unlink(channel, id, member.actor) }
  }

  private leave(channel: Channel, id: string) {
    const member = channel.members.get(id)
    if (!member) { throw Error("Entity does not belong to tick view: " + id) }
    this.batch(channel).removeAt(channel.world!, id)
    this.unlink(channel, id, member.actor)
  }

  private stage(changes: readonly TickEntry[] | undefined) {
    const dirty: Actor[] = []
    if (!changes) { return dirty }
    for (const [id, value] of changes) {
      const actor = this.actors.get(id)
      if (!actor) { continue }
      if (!actor.pending) {
        actor.pending = value
        dirty.push(actor)
      } else if (!actor.merged) {
        actor.pending = { ...actor.pending, ...value }
        actor.merged = true
      } else {
        for (const key of Object.keys(value)) { setValue(actor.pending, key, value[key]) }
      }
    }
    return dirty
  }

  private write(actor: Actor) {
    const change = actor.pending!
    actor.pending = undefined
    actor.merged = false
    const keys = Object.keys(change)
    // Each actor owns its canonical data. Commit it once and compact the
    // changed keys in place, preserving their order for every projection.
    let structural = false
    let count = 0
    for (const key of keys) {
      const value = change[key]
      const previous = owns(actor.value, key) ? actor.value[key] : undefined
      if (Object.is(previous, value)) { continue }
      if (!scalar(previous) || !scalar(value)) { structural = true }
      if (value === undefined) { delete actor.value[key] }
      else { setValue(actor.value, key, copyValue(value)) }
      keys[count++] = key
    }
    if (!count) { return }
    for (const member of actor.observers.values()) {
      const channel = member.channel
      if (structural) {
        member.location = undefined
        this.batch(channel).replaceAt(channel.world!, actor.id, actor.value)
        continue
      }
      // Share the escaped pointer, never the encoder-specific location, across views.
      const location = member.location ??= channel.encoder.location(actor.path ??= this.prefix + "/" + escapePath(actor.id))
      const fields = this.time >= member.prepareAt ? location.fields : undefined
      const batch = this.batch(channel)
      for (let i = 0; i < count; i++) {
        const key = keys[i]!
        batch.replaceAt(location, fields?.[key] ?? key, actor.value[key])
      }
    }
  }

  private enterAndPatch(channel: Channel, delta: TickDelta, allowEntities: boolean) {
    if (!allowEntities && (delta.enter?.length || delta.leave?.length)) { throw Error("Shared views cannot change public interest") }
    for (const [id, value] of delta.enter ?? []) {
      const actor = this.attach(channel, id, value)
      this.batch(channel).addAt(channel.world!, id, actor.value)
    }
    for (const patch of delta.patches ?? []) {
      if (patch.path === this.prefix || patch.path.startsWith(this.prefix + "/")) {
        throw Error("Use entity operations for the tick entity collection")
      }
      this.batch(channel).patch(patch)
    }
  }

  private encodeChannel(channel: Channel) {
    return channel.batch?.length ? channel.batch.finish() : empty
  }

  private encodeCommit(commit: TickCommit) {
    this.encoding = true
    try {
      this.time++
      this.publicSnapshot = undefined
      const publicChannel = this.publicChannel
      if (commit.public && !publicChannel) { throw Error("No public tick stream is configured") }
      const deltas = (commit.views ?? []).map(delta => ({ delta, channel: this.requireView(delta.view) }))
      const seen = new Set<Channel>()
      for (const { delta, channel } of deltas) {
        if (seen.has(channel)) { throw Error("A tick accepts one delta per view") }
        seen.add(channel)
        if (publicChannel && delta.leave?.length) { throw Error("Shared views cannot change public interest") }
        for (const id of delta.leave ?? []) { this.leave(channel, id) }
      }
      if (publicChannel && commit.public) {
        for (const id of commit.public.leave ?? []) { this.leave(publicChannel, id) }
      }

      for (const actor of this.stage(commit.changes)) { this.write(actor) }
      for (const { delta, channel } of deltas) { this.enterAndPatch(channel, delta, !publicChannel) }
      if (publicChannel && commit.public) { this.enterAndPatch(publicChannel, commit.public, true) }

      const publicBytes = publicChannel ? this.encodeChannel(publicChannel) : empty
      const frames = new Map<Channel, Uint8Array>()
      for (const channel of this.channels.values()) {
        const bytes = this.encodeChannel(channel)
        if (bytes.length) { frames.set(channel, bytes) }
      }
      return { publicBytes, frames }
    } catch (error) {
      this.failed = true
      throw error
    } finally { this.encoding = false }
  }
}
