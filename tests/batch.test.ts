import { expect, test, vi } from "vite-plus/test"
import { applyDecodedPatches, PatchDecoder, PatchEncoder } from "patchpack"
import { Mosx, mx, SchemaSerializer } from "../src/index"
import type { IMosxBatchTracker, IMosxSnapshotParams, IReversibleJsonPatch } from "../src/index"

@mx.Object
class State {
  @mx n = 0
  @mx rows = new Array<{ n: number }>()
  @mx map = new Map<string, number>()
  @mx.private secret = 10
  @mx.computed get doubled() { return this.n * 2 }
}

function subscriber(tracker: IMosxBatchTracker<State>, params: IMosxSnapshotParams = {}) {
  const decoder = new PatchDecoder()
  const batches: IReversibleJsonPatch[][] = []
  const frames: Buffer[] = []
  const stop = tracker.onPatchBatch(bytes => {
    frames.push(bytes)
    const changes = decoder.decode(bytes)
    batches.push(changes)
    applyDecodedPatches(view, changes)
  }, params)
  const view = decoder.decodeState(tracker.snapshotBatch(params) as Buffer)
  return { view, batches, frames, stop }
}

test("encoded batches replay ordered structural changes alongside synchronous per-patch callbacks", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer, reversible: true})
  const normalDecoder = new PatchDecoder()
  const normal: IReversibleJsonPatch[] = []
  tracker.onPatch(patch => {
    const changes = normalDecoder.decode(patch.encoded!)
    applyDecodedPatches(normalView, changes)
    normal.push(...changes)
    if (patch.value && typeof patch.value === "object" && "n" in patch.value) { patch.value.n = 99 }
    new Uint8Array(patch.encoded!.buffer).fill(0)
  })
  const normalView = normalDecoder.decodeState(tracker.snapshot() as Buffer)
  const batch = subscriber(tracker)
  tracker.batch(() => {
    state.rows.push({n: 1}, {n: 2})
    tracker.batch(() => {
      state.rows.shift()
      state.rows[0].n = 3
      state.map.set("a/b", 4)
      state.n = 5
    })
    expect(normal.length).toBeGreaterThan(1)
    expect(batch.batches).toHaveLength(0)
    state.map.delete("a/b")
  })
  expect(batch.batches).toEqual([normal])
  expect(batch.view).toEqual(normalView)
  expect(batch.view).toEqual(Mosx.getSnapshot(state))
  expect(batch.batches[0].some(patch => "oldValue" in patch)).toBe(true)
  state.n = 8
  expect(batch.batches).toHaveLength(2)
  expect(batch.view).toEqual(Mosx.getSnapshot(state))
})

test("isolates frames, visibility, and reentrant writes between subscribers", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const destroyed: Buffer[] = []
  tracker.onPatchBatch(bytes => {
    destroyed.push(bytes)
    new Uint8Array(bytes.buffer).fill(0)
    if (state.n === 1) { state.n = 2 }
  })
  const a = subscriber(tracker)
  const b = subscriber(tracker)
  const privateView = subscriber(tracker, {tags: "owner"})
  tracker.batch(() => {
    Mosx.addTag(state, "owner")
    state.n = 1
    state.secret = 11
  })
  expect(a.view).toEqual({n: 2, rows: [], map: {}, doubled: 4})
  expect(b.view).toEqual(a.view)
  expect(privateView.view).toEqual({...a.view as object, secret: 11})
  expect(a.batches).toEqual(b.batches)
  expect(a.batches).toHaveLength(2)
  expect(a.frames[0].buffer).not.toBe(destroyed[0].buffer)
  expect(a.frames[0].buffer).not.toBe(b.frames[0].buffer)
  expect(a.frames[0].buffer).not.toBe(a.frames[1].buffer)
})

test("a late snapshot seals prior frames and new subscribers start at their snapshot", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const first = subscriber(tracker)
  const later = tracker.batch(() => {
    state.map.set("first", 1)
    const late = subscriber(tracker)
    expect(late.view).toEqual({n: 0, rows: [], map: {first: 1}, doubled: 0})
    expect(first.frames).toHaveLength(0)
    state.map.set("second", 2)
    return late
  })
  expect(first.frames).toHaveLength(2)
  expect(later.frames).toHaveLength(1)
  expect(first.view).toEqual(later.view)
  expect(later.view).toEqual(Mosx.getSnapshot(state))
})

test("committed writes flush on error, and empty or disposed views send nothing", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const client = subscriber(tracker)
  tracker.batch(() => {})
  expect(client.frames).toHaveLength(0)
  expect(() => tracker.batch(() => { state.n = 1; throw Error("body failed") })).toThrow("body failed")
  expect(client.frames).toHaveLength(1)
  tracker.batch(() => { state.n = 2; client.stop() })
  expect(client.frames).toHaveLength(1)
  const fresh = subscriber(tracker)
  state.n = 3
  expect(fresh.view).toEqual(Mosx.getSnapshot(state))
  tracker.batch(() => { state.n = 4; tracker.dispose() })
  expect(fresh.frames).toHaveLength(1)
})

test("a failed batch poisons its stream while other views continue replaying", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  Mosx.addTag(state, "owner")
  const owner = subscriber(tracker, {tags: "owner"})
  const publicView = subscriber(tracker)
  expect(() => tracker.batch(() => {
    state.n = 1
    state.secret = 1n as unknown as number
  })).toThrow(/bigint/)
  expect(owner.frames).toHaveLength(0)
  expect(publicView.view).toMatchObject({n: 1, doubled: 2})
  expect(() => tracker.snapshotBatch({tags: "owner"})).toThrow(/out of sync/)
  owner.stop()
  state.secret = 11
  const recovered = subscriber(tracker, {tags: "owner"})
  state.n = 2
  expect(recovered.view).toMatchObject({n: 2, doubled: 4, secret: 11})
})

test("batch subscriptions require a batch codec and an unfiltered stream", () => {
  const tracker = Mosx.createTracker(new State())
  expect(() => tracker.onPatchBatch(() => {})).toThrow(/batch support/)
  tracker.dispose()
  const encoded = Mosx.createTracker(new State(), {serializer: SchemaSerializer})
  expect(() => encoded.onPatchBatch(() => {}, {filter: "add"})).toThrow(/unfiltered/)
})

test("writes from per-patch callbacks join the active transport batch in order", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const client = subscriber(tracker)
  tracker.onPatch(patch => {
    if (patch.path === "/n" && patch.value === 1) { state.n = 2 }
  })
  tracker.batch(() => {
    state.n = 1
    expect(state.n).toBe(2)
    expect(client.frames).toHaveLength(0)
    state.n = 3
  })
  expect(client.batches[0].filter(patch => patch.path === "/n").map(patch => patch.value)).toEqual([1, 2, 3])
  expect(client.frames).toHaveLength(1)
  expect(client.view).toEqual(Mosx.getSnapshot(state))
})

@mx.Object
class BatchedPosition {
  @mx x = 0
  @mx y = 0
}

@mx.Object
class BatchedWorld {
  @mx positions = [new BatchedPosition(), new BatchedPosition()]
}

test("cached scalar batches keep operation order and rebuild paths after array shifts", () => {
  const state = new BatchedWorld()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const decoder = new PatchDecoder()
  const frames: IReversibleJsonPatch[][] = []
  tracker.onPatchBatch(bytes => { new Uint8Array(bytes.buffer).fill(0) })
  tracker.onPatchBatch(bytes => {
    const patches = decoder.decode(bytes)
    frames.push(patches)
    applyDecodedPatches(replica, patches)
  })
  const replica = decoder.decodeState(tracker.snapshotBatch())
  const moved = state.positions[1]
  tracker.batch(() => { moved.x = 1; moved.x = 2; moved.y = 3 })
  tracker.batch(() => { state.positions.shift(); moved.x = 4 })
  tracker.batch(() => { moved.y = 5; moved.x = 6 })
  expect(frames.map(patches => patches.map(({path, value}) => [path, value]))).toEqual([
    [["/positions/1/x", 1], ["/positions/1/x", 2], ["/positions/1/y", 3]],
    [["/positions/0", undefined], ["/positions/0/x", 4]],
    [["/positions/0/y", 5], ["/positions/0/x", 6]],
  ])
  expect(replica).toEqual(Mosx.getSnapshot(state))
})

test("bound delivery preserves notification order and isolates replay from other subscribers", () => {
  const state = new BatchedPosition()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const a = new PatchDecoder()
  const b = new PatchDecoder()
  const order: (string | number)[] = []
  tracker.onPatchBatch(bytes => {
    try {
      a.applyBound(bytes, (_target, key) => {
        order.push(key)
        if (order.length === 1) { throw Error("listener failed") }
      })
    } finally { new Uint8Array(bytes.buffer).fill(0) }
  })
  tracker.onPatchBatch(bytes => { b.applyBound(bytes) })
  const snapshot = tracker.snapshotBatch()
  const first = a.bindState(snapshot)
  const second = b.bindState(snapshot)
  expect(() => tracker.batch(() => { state.x = 1; state.y = 2; state.x = 3 })).toThrow("listener failed")
  expect(order).toEqual(["x", "y", "x"])
  expect(first).toEqual({x: 3, y: 2})
  expect(second).toEqual(first)
  expect(second).not.toBe(first)
  state.x = 4
  expect(second).toEqual({x: 4, y: 2})
})

test("ordered batches preserve escaped map keys, numeric keys and old values across edits", () => {
  const state = new State()
  state.map.set("a/~1", 1)
  state.map.set("0", 2)
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer, reversible: true })
  const client = subscriber(tracker, { reversible: true })
  tracker.batch(() => {
    state.map.set("a/~1", 3)
    state.map.set("0", 4)
    state.map.delete("a/~1")
    state.map.set("a/~1", 5)
    state.map.set("a/~1", 6)
  })
  expect(client.batches[0].map(p => [p.op, p.path, p.value, p.oldValue])).toEqual([
    ["replace", "/map/a~1~01", 3, 1],
    ["replace", "/map/0", 4, 2],
    ["remove", "/map/a~1~01", undefined, 3],
    ["add", "/map/a~1~01", 5, undefined],
    ["replace", "/map/a~1~01", 6, 5],
  ])
  expect(client.view).toEqual(Mosx.getSnapshot(state))
  tracker.dispose()
})

test("locations follow shifted objects and bind newly inserted objects after flush", () => {
  const state = new BatchedWorld()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const decoder = new PatchDecoder()
  const begin = vi.spyOn(PatchEncoder.prototype, "beginBatch")
  try {
    tracker.onPatchBatch(bytes => { decoder.applyBound(bytes) })
    const replica = decoder.bindState(tracker.snapshotBatch())
    const batch = begin.mock.results[0].value
    const replace = vi.spyOn(batch, "replaceAt")
    const pointer = vi.spyOn(batch, "patch")
    const moved = state.positions[1]
    tracker.batch(() => { moved.x = 1; state.positions.shift(); moved.y = 2 })
    expect(replace).toHaveBeenCalledTimes(2)
    expect(replace.mock.calls[0][0]).toBe(replace.mock.calls[1][0])
    expect(pointer).not.toHaveBeenCalled()
    const added = new BatchedPosition()
    tracker.batch(() => { state.positions.push(added); added.x = 3 })
    expect(pointer).toHaveBeenCalledTimes(1)
    added.y = 4
    expect(replace).toHaveBeenCalledTimes(3)
    expect(pointer).toHaveBeenCalledTimes(1)
    expect(replica).toEqual(Mosx.getSnapshot(state))
  } finally { vi.restoreAllMocks() }
})

@mx.Object
class PrivateWorld {
  @mx.private position = new BatchedPosition()
  @mx shared = new BatchedPosition()
}

test("re-granting a nested object in one batch refreshes only its view's location", () => {
  const state = new PrivateWorld()
  Mosx.addTag(state, "owner")
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const owner = new PatchDecoder()
  const guest = new PatchDecoder()
  tracker.onPatchBatch(bytes => { owner.applyBound(bytes) }, {tags: "owner"})
  tracker.onPatchBatch(bytes => { guest.applyBound(bytes) })
  const a = owner.bindState(tracker.snapshotBatch({tags: "owner"}))
  const b = guest.bindState(tracker.snapshotBatch())
  tracker.batch(() => {
    Mosx.deleteTag(state, "owner")
    state.position.x = 1
    Mosx.addTag(state, "owner")
    state.position.x = 2
    state.shared.x = 3
  })
  state.position.y = 4
  state.shared.y = 5
  expect(a).toEqual({position: {x: 2, y: 4}, shared: {x: 3, y: 5}})
  expect(b).toEqual({shared: {x: 3, y: 5}})
})
