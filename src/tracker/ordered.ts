import type { TreeWriter } from "../serializer/tree-writer"
import { escapePath } from "../tree/keys"
import { Mosx } from "../mosx"
import type { IMeta, IMetaProperty } from "../mosx"
import { schemaCatalog } from "../schema/catalog"
import { schemaMetadata } from "../schema/metadata"
import type { SchemaMeta } from "../schema/metadata"
import { eachChild, edgeName, kind } from "../tree/node"
import type { Node } from "../tree/node"
import { snapshot, tagSet, intersects } from "../tree/snapshot"
import { flush, untracked } from "../reactivity/computation"
import { computedFor } from "../reactivity/fields"
import { containerOf } from "../reactivity/containers"
import { isAttached, observe } from "../reactivity/mutation"
import { bufferFrom, Serializer } from "../serializer"
import type {
  IChange, IDisposer, IEncodedJsonPatch, IListener, IMosxPatchParams, IMosxSnapshotParams,
  IMosxBatchTracker, IMosxTrackerParams, JsonPatchOp, MosxPatchBatchListener, MosxPatchListener,
} from "./types"

const own = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key)

interface View<T> {
  key: string
  tags: ReadonlySet<string>
  spy: boolean
  reversible: boolean
  listeners: readonly IListener<T>[]
  writer?: TreeWriter | undefined
  batch?: BatchView<T> | undefined
  id: number
}

interface BatchListener<T> {
  handler: MosxPatchBatchListener<T>
}

interface BatchView<T> {
  key: string
  listeners: readonly BatchListener<T>[]
  writer?: TreeWriter | undefined
  pending: boolean
  patches: IEncodedJsonPatch[]
}

interface BatchDelivery<T> {
  listeners: readonly BatchListener<T>[]
  bytes: Uint8Array
}

interface Delivery<T> {
  recipient: IListener<T> | readonly IListener<T>[]
  object: object
  patch: IEncodedJsonPatch
  bytes?: Uint8Array | undefined
}

const positiveIndex = (key: string): number => Number(key)
const noGates: ReadonlySet<string>[] = []
const propertyLayouts = new WeakMap<IMeta, Map<string, IMetaProperty>>()

function isScalarPatch(patch: IEncodedJsonPatch) {
  return (patch.value === null || typeof patch.value !== "object")
    && (patch.oldValue === null || typeof patch.oldValue !== "object")
}

function normalizePatch(patch: IEncodedJsonPatch, previous: unknown, positional: boolean): boolean {
  // The pending delivery is owned by this tracker. Normalize it in place
  // before either the ordered or batch subscribers can observe it.
  const draft: { op: JsonPatchOp; value?: unknown; oldValue?: unknown } = patch
  if (!positional) {
    const before = previous !== undefined
    const after = draft.op !== "remove" && draft.value !== undefined
    if (!before && !after) { return false }
    draft.op = !after ? "remove" : before ? "replace" : "add"
    if (draft.op === "add") { delete draft.oldValue }
    if (draft.op === "remove") { delete draft.value }
  }
  if (draft.oldValue === undefined) { delete draft.oldValue }
  return true
}

export class MosxTracker<T = any> implements IMosxBatchTracker<T> {
  public readonly nodes = new WeakMap<object, Node>()
  public readonly listeners = new Set<IListener<T>>()
  public readonly schemaScope: ReadonlyMap<string, IMeta> | undefined
  private readonly schemaNames = new Map<string, SchemaMeta>()
  public readonly serializer?: Serializer | undefined
  public readonly reversible: boolean
  public readonly privateMapValuePatch: boolean

  private readonly views = new Map<string, View<T>>()
  private readonly tagViews = new Map<string, Set<View<T>>>()
  private readonly spyViews = new Set<View<T>>()
  private readonly queue: Delivery<T>[] = []
  private readonly batchListeners = new Set<BatchListener<T>>()
  private readonly pendingBatches = new Set<BatchView<T>>()
  private readonly batchQueue: BatchDelivery<T>[] = []
  private batchDepth = 0
  private lastId = 0
  private nextView = 0
  private depth = 0
  private delivering = false
  private error: { value: unknown } | undefined
  private disposed = false
  private readonly directScalar: boolean
  private visibilityDepth = 0

  constructor(public readonly root: T, params: IMosxTrackerParams = {}) {
    const admin = Mosx.admin(root)
    if (!admin || admin.parent || admin.tracker) { throw Error("Can track only an unattached root Mosx object") }
    this.reversible = params.reversible ?? false
    this.privateMapValuePatch = params.privateMapValuePatch ?? false
    this.validateTree(root, new Set(), new Set())
    const catalog = schemaCatalog(root)
    this.schemaScope = catalog.includesBuilder ? catalog.publicSchemas : undefined
    for (const [name, meta] of catalog.schemas) { this.schemaNames.set(name, meta) }
    this.serializer = params.serializer && new params.serializer(this)
    this.directScalar = !this.serializer || this.serializer.stateful
      && this.serializer.beforeChange === Serializer.prototype.beforeChange
      && this.serializer.afterChange === Serializer.prototype.afterChange
    try { this.attach(root, undefined, "") } catch (error) {
      const node = this.nodes.get(root as object)
      if (node) { this.detach(node, []) }
      throw error
    }
  }

  private isStateful() { return this.serializer?.stateful === true }

  private viewKey(params: IMosxSnapshotParams): string {
    return JSON.stringify([params.spy === true, params.reversible ?? this.reversible, [...tagSet(params.tags)].sort()])
  }

  public onPatch(handler: MosxPatchListener<T>, params: IMosxPatchParams = {}): IDisposer {
    if (this.disposed) { throw Error("Mosx tracker is disposed") }
    const filter = new Set(typeof params.filter === "string" ? [params.filter] : params.filter)
    if (filter.size && this.isStateful()) {
      throw Error("SchemaSerializer requires an unfiltered patch stream")
    }
    const key = this.viewKey(params)
    const view = this.getView(key, params, false)
    const { tags, spy, reversible } = view
    const listener = { handler, filter, tags: [...tags], spy, reversible }
    view.listeners = [...view.listeners, listener]
    this.listeners.add(listener)
    this.orders.set(listener, this.lastListener++)
    return () => {
      if (!this.listeners.delete(listener)) { return }
      view.listeners = view.listeners.filter(member => member !== listener)
      if (!view.listeners.length) {
        this.serializer?.closeView(key)
        view.writer = undefined
        this.removeViewIfEmpty(view)
      }
    }
  }

  public onPatchBatch(handler: MosxPatchBatchListener<T>, params: IMosxPatchParams = {}): IDisposer {
    if (this.disposed) { throw Error("Mosx tracker is disposed") }
    const serializer = this.requireBatchSerializer(params)
    const key = this.viewKey(params)
    const view = this.getView(key, params, true)
    let batch = view.batch
    if (batch) {
      // Seal past writes with the old audience before the new listener joins.
      this.sealBatch(batch)
    } else {
      batch = { key: "batch:" + key, listeners: [], pending: false, patches: [] }
      try { serializer.openView(batch.key, this.project(this.root, view, this.nodes.get(this.root as object)) ?? {}) } catch (error) {
        this.removeViewIfEmpty(view)
        throw error
      }
      batch.writer = serializer.treeWriter(batch.key)
      view.batch = batch
    }
    const listener = { handler }
    const subscribed = batch
    subscribed.listeners = [...subscribed.listeners, listener]
    this.batchListeners.add(listener)
    return () => {
      if (!this.batchListeners.delete(listener)) { return }
      subscribed.listeners = subscribed.listeners.filter(member => member !== listener)
      if (subscribed.listeners.length) { return }
      this.pendingBatches.delete(subscribed)
      subscribed.patches.length = 0
      view.batch = undefined
      serializer.closeView(subscribed.key)
      this.removeViewIfEmpty(view)
    }
  }

  public snapshotBatch(params: IMosxSnapshotParams = {}): Buffer {
    const serializer = this.requireBatchSerializer(params)
    const key = this.viewKey(params)
    const batch = this.views.get(key)?.batch
    if (batch) { this.sealBatch(batch) }
    const value = untracked(() => snapshot(this.root, { tags: params.tags, spy: params.spy })) ?? {}
    return serializer.snapshotView("batch:" + key, value)
  }

  public batch<R>(fn: () => R): R {
    this.batchDepth++
    let result: R
    try { result = fn() } catch (error) {
      try { this.endBatch() } catch { /* The mutation error takes precedence. */ }
      throw error
    }
    this.endBatch()
    return result
  }

  private endBatch() {
    if (!--this.batchDepth && !this.depth && (this.pendingBatches.size || this.batchQueue.length)) {
      this.deliver()
    }
  }

  private requireBatchSerializer(params: IMosxPatchParams): Serializer {
    if (!this.serializer?.stateful || !this.serializer.supportsBatch) {
      throw Error("Encoded patch batches require a stateful serializer with batch support")
    }
    if (typeof params.filter === "string" || params.filter?.length) {
      throw Error("Encoded patch batches require an unfiltered patch stream")
    }
    return this.serializer
  }

  private getView(key: string, params: IMosxSnapshotParams, batchOnly: boolean): View<T> {
    let view = this.views.get(key)
    const fresh = !view
    view ??= {
      key, tags: tagSet(params.tags), spy: params.spy === true,
      reversible: params.reversible ?? this.reversible, listeners: [], id: this.nextView++,
    }
    if (!batchOnly && !view.listeners.length && this.isStateful()) {
      this.serializer!.openView(key, this.project(this.root, view, this.nodes.get(this.root as object)) ?? {})
      view.writer = this.serializer!.treeWriter(key)
    }
    if (fresh) {
      this.views.set(key, view)
      if (view.spy) { this.spyViews.add(view) }
      for (const tag of view.tags) {
        let group = this.tagViews.get(tag)
        if (!group) { this.tagViews.set(tag, group = new Set()) }
        group.add(view)
      }
    }
    return view
  }

  private removeViewIfEmpty(view: View<T>) {
    if (view.listeners.length || view.batch || this.views.get(view.key) !== view) { return }
    this.views.delete(view.key)
    this.spyViews.delete(view)
    for (const tag of view.tags) {
      const group = this.tagViews.get(tag)!
      group.delete(view)
      if (!group.size) { this.tagViews.delete(tag) }
    }
  }

  private sealBatch(batch: BatchView<T>) {
    if (!batch.pending) { return }
    batch.pending = false
    this.pendingBatches.delete(batch)
    let bytes: Uint8Array
    if (batch.writer) { bytes = batch.writer.finish() }
    else {
      const patches = batch.patches
      batch.patches = []
      bytes = this.serializer!.encodeViewBatch(batch.key, patches)
    }
    this.batchQueue.push({ listeners: batch.listeners, bytes })
  }

  public snapshot(params: IMosxSnapshotParams = {}): Record<string, unknown> | Buffer {
    const value = untracked(() => snapshot(this.root, { tags: params.tags, spy: params.spy })) ?? {}
    if (this.isStateful()) { return this.serializer!.snapshotView(this.viewKey(params), value) }
    return this.serializer ? this.serializer.encodeSnapshot(value) : value
  }

  public dispose() {
    if (this.disposed) { return }
    this.disposed = true
    const node = this.nodes.get(this.root as object)
    const cleanup: IDisposer[] = []
    try { if (node) { this.detach(node, cleanup) } } finally {
      for (const release of cleanup) { release() }
      for (const view of this.views.values()) {
        if (view.listeners.length) { this.serializer?.closeView(view.key) }
        if (view.batch) { this.serializer?.closeView(view.batch.key) }
      }
      this.views.clear()
      this.tagViews.clear()
      this.spyViews.clear()
      this.listeners.clear()
      this.batchListeners.clear()
      this.pendingBatches.clear()
      this.queue.length = 0
      this.batchQueue.length = 0
    }
  }

  private atomic(run: () => void) {
    this.depth++
    try { run() } catch (error) {
      this.error ??= { value: error }
    } finally {
      this.depth--
      if (!this.depth) { this.deliver() }
    }
  }

  private hook(run: () => void): boolean {
    try { run(); return true } catch (error) {
      this.error ??= { value: error }
      return false
    }
  }

  private deliver() {
    if (this.delivering || (this.batchDepth > 0 && !this.queue.length && !this.error)) { return }
    this.delivering = true
    try { untracked(this.drain) } finally { this.queue.length = 0; this.delivering = false }
    const error = this.error
    this.error = undefined
    if (error) { throw error.value }
  }

  private readonly drain = () => {
    let patchIndex = 0
    let batchIndex = 0
    for (;;) {
      patchIndex = this.drainPatches(patchIndex)
      if (this.batchDepth) { return }
      if (batchIndex >= this.batchQueue.length) {
        for (const batch of this.pendingBatches) { this.hook(() => this.sealBatch(batch)) }
        if (batchIndex >= this.batchQueue.length) {
          this.batchQueue.length = 0
          return
        }
      }
      const { listeners, bytes } = this.batchQueue[batchIndex++]!
      for (const listener of listeners) {
        if (this.batchListeners.has(listener)) {
          this.hook(() => listener.handler(bufferFrom(bytes), this.root))
        }
      }
    }
  }

  private drainPatches(index: number) {
    for (; index < this.queue.length; index++) {
      const { recipient, object, patch, bytes } = this.queue[index]!
      if ("handler" in recipient) {
        if (this.listeners.has(recipient)) { this.notify(recipient, object, patch) }
        continue
      }
      if (bytes && patch.op === "replace" && !("oldValue" in patch)) {
        const { path, value } = patch
        // Stateful views are unfiltered. Keep the common patch shape and its
        // copy loop separate from raw filters and reversible payloads.
        for (const listener of recipient) {
          if (!this.listeners.has(listener)) { continue }
          this.notify(listener, object, { op: "replace", path, value, encoded: bufferFrom(bytes) })
        }
        continue
      }
      for (const listener of recipient) {
        if (!this.listeners.has(listener) || listener.filter.size && !listener.filter.has(patch.op)) { continue }
        const payload = { ...patch }
        if (bytes) { payload.encoded = bufferFrom(bytes) }
        this.notify(listener, object, payload)
      }
    }
    return index
  }

  private notify(listener: IListener<T>, object: object, patch: IEncodedJsonPatch) {
    try { listener.handler(patch, object, this.root) } catch (error) {
      this.error ??= { value: error }
    }
  }

  private project(value: any, view: View<T>, node?: Node) {
    if (value === null || typeof value !== "object") { return value }
    const sources = this.serializer?.projectedNodes
    return untracked(() => snapshot(value, { tags: view.tags, spy: view.spy }, sources && node, sources))
  }

  private emit(view: View<T>, patch: IEncodedJsonPatch, previous: any, positional: boolean, node: Node, object: object, name?: string) {
    const stateful = this.isStateful()
    let bytes: Uint8Array | undefined
    if (stateful || node.meta.schema) {
      if (!normalizePatch(patch, previous, positional)) { return }
    }
    if (stateful) {
      const batch = view.batch
      const original = patch
      if (batch) {
        if (!batch.pending) { batch.pending = true; this.pendingBatches.add(batch) }
        if (batch.writer) { batch.writer.queue(node, name, patch) }
        else { batch.patches.push(patch) }
        if (!view.listeners.length) { return }
        // Per-patch callbacks receive independent payloads while the batch is pending.
        patch = isScalarPatch(patch) ? { ...patch } : this.project(patch, view)
      }
      try {
        if (view.writer) {
          view.writer.queue(node, name, original)
          bytes = view.writer.finish()
        } else { bytes = this.serializer!.encodeViewBytes(view.key, patch) }
      } catch (error) {
        this.error ??= { value: error }
        return
      }
    }
    const listeners = view.listeners
    if (listeners.length > 1 && this.views.size === 1 && (!this.serializer || stateful)
        && isScalarPatch(patch)) {
      // Subscriptions are copy-on-write. This event keeps the membership at publication.
      this.queue.push({ recipient: listeners, object, patch, bytes })
      return
    }
    for (const listener of listeners) {
      if (listener.filter.size && !listener.filter.has(patch.op)) { continue }
      const payload = listeners.length === 1 ? patch : { ...patch }
      if (payload !== patch) {
        if (payload.op !== "remove") { payload.value = this.project(patch.value, view) }
        if (payload.op !== "add" && "oldValue" in patch) { payload.oldValue = this.project(patch.oldValue, view) }
      }
      if (bytes) { payload.encoded = bufferFrom(bytes) }
      if (this.serializer && !stateful
        && !this.hook(() => { payload.encoded = this.serializer!.encodePatch(payload, node) })) { continue }
      this.queue.push({ recipient: listener, object, patch: payload })
    }
  }

  private publishBatchScalar(node: Node, name: string, oldValue: any, value: any) {
    let path: string | undefined
    for (const view of this.views.values()) {
      const batch = view.batch
      if (!batch) { continue }
      const writer = batch.writer
      if (!batch.pending) { batch.pending = true; this.pendingBatches.add(batch) }
      if (writer?.scalar(node, name, value, view.reversible ? oldValue : undefined)) { continue }
      path ??= this.path(node) + "/" + escapePath(name)
      const patch: IEncodedJsonPatch = view.reversible ? { op: "replace", path, value, oldValue } : { op: "replace", path, value }
      if (writer) { writer.batch.patch(patch) }
      else { batch.patches.push(patch) }
    }
  }

  private path(node: Node) {
    if (!node.parent) { return "" }
    const segments = []
    for (let current: Node | undefined = node; current?.parent; current = current.parent) {
      segments.push(escapePath(current.path))
    }
    return segments.length ? "/" + segments.reverse().join("/") : ""
  }

  private gates(node: Node, key?: string): ReadonlySet<string>[] {
    const privateField = key !== undefined && node.properties?.get(key)?.hidden
    if (!node.gated && !privateField) { return noGates }
    const gates: ReadonlySet<string>[] = []
    if (privateField) { gates.push(this.gateTags(node)) }
    for (let current: Node | undefined = node; current; current = current.parent) {
      if (current.hidden) { gates.push(this.gateTags(current)) }
      const parent: Node | undefined = current.parent
      if (parent?.properties?.get(current.path)?.hidden) { gates.push(this.gateTags(parent)) }
    }
    return gates
  }

  private gateTags(node: Node) {
    const admin = Mosx.admin(node.value)!
    return node.meta.schema ? admin.ownTags : admin.tags
  }

  private candidates(gates: ReadonlySet<string>[]): Iterable<View<T>> {
    if (!gates.length || this.views.size < 16) { return this.views.values() }
    let narrow = gates[0]!
    let best = Infinity
    for (const gate of gates) {
      let count = 0
      for (const tag of gate) { count += this.tagViews.get(tag)?.size ?? 0 }
      if (count < best) { narrow = gate; best = count }
    }
    if (best + this.spyViews.size >= this.views.size / 2) { return this.views.values() }
    const candidates = new Set(this.spyViews)
    for (const tag of narrow) {
      const group = this.tagViews.get(tag)
      if (group) { for (const view of group) { candidates.add(view) } }
    }
    return [...candidates].sort((a, b) => a.id - b.id)
  }

  private publish(node: Node, key: string, operation: JsonPatchOp, oldValue: any, newValue: any, object: object) {
    if (!this.views.size) { return }
    const gates = this.gates(node, key)
    const positional = node.kind === "array" || node.kind === "set"
    const path = this.path(node) + "/" + escapePath(key)
    const queuedAt = this.queue.length
    const stateful = this.isStateful()
    for (const view of this.candidates(gates)) {
      if (!view.spy && gates.some(gate => !intersects(gate, view.tags))) { continue }
      const previous = operation !== "add" && (view.reversible || stateful || node.meta.schema || node.kind === "map")
        ? this.project(oldValue, view) : undefined
      const value = operation === "remove" ? undefined : this.project(newValue, view, node.children?.get(key))
      let op = operation
      if (node.kind === "map" && !this.privateMapValuePatch) {
        if (previous === undefined && value === undefined) { continue }
        if (op === "replace") {
          if (previous === undefined) { op = "add" }
          else if (value === undefined) { op = "remove" }
        }
      }
      const patch: IEncodedJsonPatch = op === "remove" ? { op, path } : { op, path, value }
      if (view.reversible && patch.op !== "add") { patch.oldValue = previous }
      this.emit(view, patch, previous, positional, node, object, key)
    }
    // Preserve listener registration order, including interleaved views.
    if (this.views.size > 1 && this.queue.length > queuedAt + 1) {
      const pending = this.queue.splice(queuedAt)
      pending.sort((a, b) => this.listenerOrder(a.recipient) - this.listenerOrder(b.recipient))
      this.queue.push(...pending)
    }
  }

  private readonly orders = new WeakMap<IListener<T>, number>()
  private lastListener = 0
  private listenerOrder(recipient: Delivery<T>["recipient"]) {
    return this.orders.get("handler" in recipient ? recipient : recipient[0]!) ?? 0
  }

  public visibilityChange(update: () => void) {
    this.atomic(() => {
      // Tag changes define a view transition boundary, even inside a user batch.
      flush(true)
      const previous = new Map<View<T>, any>()
      for (const view of this.views.values()) { previous.set(view, this.project(this.root, view) ?? {}) }
      this.visibilityDepth++
      try { update(); flush(true) } finally { this.visibilityDepth-- }
      const root = this.nodes.get(this.root as object)
      if (!root) { return }
      for (const [view, before] of previous) {
        const after = this.project(this.root, view, root) ?? {}
        this.diffVisibility(view, before, after, "", root, false)
      }
    })
  }

  private diffVisibility(view: View<T>, before: any, after: any, path: string, node: Node, positional: boolean) {
    if (Object.is(before, after)) { return }
    const composite = (value: any) => value !== null && typeof value === "object"
      && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
    if (Array.isArray(before) && Array.isArray(after) && before.length !== after.length) {
      this.visibilityPatch(view, "replace", before, after, path, node, positional)
      return
    }
    if (composite(before) && composite(after) && Array.isArray(before) === Array.isArray(after)) {
      const beforeKeys = Object.keys(before)
      const afterKeys = Object.keys(after)
      const array = Array.isArray(before)
      for (const key of beforeKeys) {
        if (!own(after, key)) {
          this.visibilityPatch(view, "remove", before[key], undefined, path + "/" + escapePath(key), node, array)
        }
      }
      for (const key of afterKeys) {
        if (!own(before, key)) {
          this.visibilityPatch(view, "add", undefined, after[key], path + "/" + escapePath(key), node, array)
        }
      }
      for (const key of afterKeys) {
        if (own(before, key)) {
          this.diffVisibility(view, before[key], after[key], path + "/" + escapePath(key), node, array)
        }
      }
    } else if (path && !(before instanceof Date && after instanceof Date && Object.is(before.getTime(), after.getTime())) &&
      !(ArrayBuffer.isView(before) && ArrayBuffer.isView(after) &&
        Buffer.from(before.buffer, before.byteOffset, before.byteLength)
          .equals(Buffer.from(after.buffer, after.byteOffset, after.byteLength)))) {
      this.visibilityPatch(view, "replace", before, after, path, node, positional)
    }
  }

  private visibilityPatch(view: View<T>, op: JsonPatchOp, before: any, value: any, path: string, node: Node, positional: boolean) {
    const patch: IEncodedJsonPatch = op === "remove" ? { op, path } : { op, path, value }
    if (patch.op !== "add" && view.reversible) { patch.oldValue = before }
    this.emit(view, patch, before, positional, node, node.value)
  }

  private validateTree(value: any, seen: Set<object>, allowed: Set<object>,
    positional = false, names = new Map<string, SchemaMeta>()) {
    const type = kind(value)
    if (!type) { return }
    if (seen.has(value) || isAttached(value) && !allowed.has(value)) {
      throw Error("The same reactive object cannot appear twice in a Mosx tree")
    }
    seen.add(value)
    const meta = type === "model" && schemaMetadata(value)
    if (meta) {
      if (positional && meta.hidden) { throw Error("Private schema models require a Map or record instead of positional membership") }
      const sameName = names.get(meta.type) ?? this.schemaNames.get(meta.type)
      if (sameName && sameName !== meta) { throw Error(`Duplicate Mosx schema name ${meta.type}`) }
      names.set(meta.type, meta)
    }
    const mapKeys = type === "map" ? new Set<string>() : undefined
    eachChild(value, type, (child, key) => {
      if (mapKeys) {
        const name = edgeName(type, key)
        if (mapKeys.has(name)) { throw Error("Tracked Map keys collide in the projected document") }
        mapKeys.add(name)
      }
      this.validateTree(child, seen, allowed, type === "array" || type === "set", names)
    })
  }

  private collect(node: Node | undefined, values: Set<object>) {
    if (!node) { return }
    values.add(node.value)
    for (const child of node.children?.values() ?? []) { this.collect(child, values) }
  }

  private validate(node: Node, change: IChange) {
    if (change.type === "splice") {
      const allowed = new Set<object>()
      for (let i = change.index; i < change.index + change.removedCount; i++) {
        this.collect(node.children?.get(String(i)), allowed)
      }
      const seen = new Set<object>()
      const names = new Map<string, SchemaMeta>()
      for (const child of change.added) { this.validateTree(child, seen, allowed, true, names) }
      return
    }
    const key = this.changeKey(node, change)
    if (key === undefined || !("newValue" in change)) { return }
    if (node.kind === "map" && change.type === "add") {
      const raw = containerOf(node.value)!.raw as Map<any, any>
      const original = change.name
      const alternate = typeof original === "number" ? key : Number(key)
      if (String(alternate) === key && raw.has(alternate)) {
        throw Error("Tracked Map keys collide in the projected document")
      }
    }
    if (!kind(change.newValue)) { return }
    const allowed = new Set<object>()
    this.collect(node.children?.get(key), allowed)
    this.validateTree(change.newValue, new Set(), allowed, node.kind === "array" || node.kind === "set")
  }

  private changeKey(node: Node, change: Exclude<IChange, { type: "splice" }>): string | undefined {
    const key = change.type === "update" && change.index !== undefined ? change.index : change.name
    if (key === undefined || typeof key === "symbol" && node.kind !== "map") { return }
    return edgeName(node.kind, key)
  }

  private commit(node: Node, change: IChange) {
    const cleanup: IDisposer[] = []
    if (this.serializer) { this.hook(() => this.serializer!.beforeChange(change, node)) }
    try {
      if (change.type === "splice") {
        const { index, removed, added } = change
        for (let offset = 0; offset < removed.length; offset++) {
          const child = node.children?.get(String(index + offset))
          if (child) { this.detach(child, cleanup) }
        }
        const shift = added.length - removed.length
        if (shift && node.children?.size) {
          const boundary = index + removed.length
          const moved: Node[] = []
          const raw = containerOf(node.value)!.raw
          const suffix = node.kind === "array" ? raw.length - index - added.length : Infinity
          if (suffix <= node.children.size * 2) {
            for (let newIndex = index + added.length; newIndex < raw.length; newIndex++) {
              const child = this.nodes.get(raw[newIndex])
              if (child) { moved.push(child) }
            }
          } else {
            for (const child of node.children.values()) {
              if (positiveIndex(child.path) >= boundary) { moved.push(child) }
            }
          }
          for (const child of moved) { node.children.delete(child.path) }
          for (const child of moved) {
            child.path = String(positiveIndex(child.path) + shift)
            node.children.set(child.path, child)
          }
        }
        added.forEach((value, offset) => this.attach(value, node, String(index + offset)))
        for (const value of removed) { this.publish(node, String(index), "remove", value, undefined, change.object) }
        added.forEach((value, offset) => this.publish(node, String(index + offset), "add", undefined, value, change.object))
      } else {
        const key = this.changeKey(node, change)
        if (key === undefined) { return }
        const old = node.children?.get(key)
        if (old) { this.detach(old, cleanup) }
        if ("newValue" in change) { this.attach(change.newValue, node, key) }
        const op = change.type === "add" ? "add" : change.type === "update" ? "replace" : "remove"
        this.publish(node, key, op, "oldValue" in change ? change.oldValue : undefined,
          "newValue" in change ? change.newValue : undefined, change.object)
      }
    } finally {
      if (this.serializer) { this.hook(() => this.serializer!.afterChange(change, node)) }
      for (const release of cleanup) { release() }
    }
  }

  private attach(value: any, parent: Node | undefined, path: string): Node | undefined {
    const type = kind(value)
    if (!type) { return }
    const admin = Mosx.admin(value)
    const meta: IMeta = type === "model" ? Mosx.meta(value) : { type }
    if (meta.schema) {
      const definition = meta as SchemaMeta
      this.schemaNames.set(definition.type, definition)
    }
    let properties = propertyLayouts.get(meta)
    if (!properties && meta.props) {
      properties = new Map(meta.props.map(prop => [prop.key, prop]))
      propertyLayouts.set(meta, properties)
    }
    const node: Node = {
      id: this.lastId++, parent, path, value, kind: type,
      meta: type === "model" ? { ...meta, type: meta.type ?? value.constructor.name } : meta,
      properties, gated: !!(meta.hidden || parent?.gated || parent?.properties?.get(path)?.hidden),
      hidden: !!meta.hidden, tags: null, dispose: () => {},
    }
    this.nodes.set(value, node)
    if (parent) { (parent.children ??= new Map()).set(path, node) }
    const stop = observe(value, {
      scalar: this.directScalar && type === "model" ? (name, oldValue, newValue) => {
        if (!this.views.size) { return }
        if (this.batchDepth && !this.listeners.size && !node.gated && !node.properties?.get(name)?.hidden
            && oldValue !== undefined && newValue !== undefined) {
          this.publishBatchScalar(node, name, oldValue, newValue)
          return
        }
        // Direct scalar publication can call a stateful encoder. A reentrant
        // write queues behind the current publication before callbacks drain.
        this.depth++
        try { this.publish(node, name, "replace", oldValue, newValue, value) } catch (error) {
          this.error ??= { value: error }
        } finally {
          if (!--this.depth) { this.deliver() }
        }
      } : undefined,
      validate: change => this.validate(node, change),
      commit: change => {
        if (!this.serializer && node.kind === "model" && change.type === "update" && change.name !== undefined
            && !kind(change.oldValue) && !kind(change.newValue)) {
          this.publish(node, String(change.name), "replace", change.oldValue, change.newValue, change.object)
        } else { this.commit(node, change) }
      },
      atomic: run => this.atomic(run),
    })
    const watchers: IDisposer[] = [stop]
    node.dispose = () => { for (const dispose of watchers) { dispose() } }
    if (admin) {
      admin.tracker = this
      if (parent && !admin.parent) { admin.setParent(Mosx.admin(this.root)!, true, false) }
    }
    if (this.serializer) {
      if (this.depth) { this.hook(() => this.serializer!.onCreateNode(node, value)) }
      else { this.serializer.onCreateNode(node, value) }
    }
    eachChild(value, type, (child, key) => this.attach(child, node, edgeName(type, key)))
    for (const prop of meta.props ?? []) {
      if (!prop.getter) { continue }
      const computed = computedFor(value, prop.key)
      watchers.push(computed.watch((next, old) => {
        if (!this.visibilityDepth) { this.atomic(() => this.publish(node, prop.key, "replace", old, next, value)) }
      }))
    }
    return node
  }

  private detach(node: Node, cleanup: IDisposer[]) {
    node.dispose()
    this.nodes.delete(node.value)
    node.parent?.children?.delete(node.path)
    const admin = Mosx.admin(node.value)
    if (admin) {
      admin.tracker = null
      if (admin.implicit) {
        cleanup.push(() => { if (!admin.tracker && admin.implicit) { admin.setParent(null, false, false) } })
      }
    }
    if (this.serializer) { this.hook(() => this.serializer!.onDeleteNode(node)) }
    for (const child of node.children?.values() ?? []) { this.detach(child, cleanup) }
  }
}
