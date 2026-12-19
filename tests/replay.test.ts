import { expect, test } from "vite-plus/test"
import { applyDecodedPatches, PatchDecoder } from "patchpack"
import { Mosx, mx, SchemaSerializer, LightSerializer, MPackSerializer, Serializer } from "../src/index"
import type { IEncodedJsonPatch, IMosxPatchParams, IMosxTracker } from "../src/index"

@mx.Object
class Entry {
  @mx n = 0
  @mx.private token = "secret"
  @mx.computed get square() { return this.n * this.n }
}

@mx.Object.private
class HiddenEntry extends Entry {}

@mx.Object
class State {
  @mx rows = new Array<Entry>()
  @mx entries = new Map<string | number, Entry>()
  @mx bag = new Set<Entry>()
  @mx dictionary: Record<string, number | undefined> = {}
  @mx value?: number
  @mx.observable local = { inputs: [0] }
  @mx.computed get localValue() { return this.local.inputs[0] }
}

function connected(tracker: IMosxTracker<State>, params: IMosxPatchParams = {}) {
  const decoder = new PatchDecoder()
  const records: IEncodedJsonPatch[] = []
  let state: any
  const stop = tracker.onPatch(patch => {
    expect(Buffer.isBuffer(patch.encoded)).toBe(true)
    const changes = decoder.decode(patch.encoded!)
    applyDecodedPatches(state, changes)
    expect(changes).toEqual([{ ...patch, encoded: undefined }])
    records.push(patch)
  }, params)
  state = decoder.decodeState(tracker.snapshot(params) as Buffer)
  return {state, stop, records}
}

test("encoded views replay model, object, Map, Set, array and tag transitions", () => {
  const state = new State()
  const owner = new Entry()
  Mosx.addTag(owner, "a")
  state.rows.push(owner)
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer, reversible: true})
  const publicView = connected(tracker)
  const privateView = connected(tracker, {tags: "a"})
  const spy = connected(tracker, {spy: true})
  const routes = [publicView, privateView, spy]
  const compare = () => {
    for (const [index, view] of routes.entries()) {
      const options = [{}, {tags: "a"}, {spy: true}][index]
      const fresh = new PatchDecoder().decodeState(tracker.snapshot(options) as Buffer)
      expect(view.state).toEqual(fresh)
    }
  }

  const hidden = new HiddenEntry()
  const operations = [
    () => { state.value = 1 },
    () => { state.value = undefined },
    () => { state.local.inputs[0] = 2 },
    () => { state.rows.splice(0, 0, hidden, new Entry()) },
    () => Mosx.setParent(hidden, owner),
    () => { hidden.n = 3 },
    () => { state.rows.splice(1, 2, owner) },
    () => { owner.n = 4 },
    () => Mosx.setParent(hidden, null),
    () => { state.entries.set("a/b~c", new Entry()) },
    () => { state.entries.get("a/b~c")!.n = 8 },
    () => { state.entries.set("", new Entry()) },
    () => { state.entries.set(0, new Entry()) },
    () => { state.entries.get(0)!.n = 6 },
    () => { state.entries.delete("a/b~c") },
    () => { state.bag.add(new Entry()); state.bag.add(new Entry()) },
    () => { [...state.bag][0].n = 7 },
    () => { state.bag.delete([...state.bag][0]); [...state.bag][0].n = 2 },
    () => { state.dictionary["__proto__"] = 5; state.dictionary["~"] = 9 },
    () => { delete state.dictionary["~"] },
    () => { state.entries.clear(); state.bag.clear() },
    () => { state.rows.length = 0 },
  ]
  for (const operation of operations) { operation(); compare() }
  expect(publicView.records.filter(patch => patch.path.includes("local")).map(patch => patch.path))
    .toEqual(["/localValue"])
  expect(privateView.records.map(patch => patch.path)).toContain("/entries/a~1b~0c/n")
  tracker.dispose()
})

test("late clients join an existing encoded session and retain independent payloads", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const first = connected(tracker)
  state.rows.push(new Entry(), new Entry())
  state.rows.shift()
  state.entries.set("new", new Entry())
  const late = connected(tracker)
  const mutatePayload = tracker.onPatch(patch => {
    if (patch.encoded) { patch.encoded.fill(0) }
    if (patch.value && typeof patch.value === "object" && "n" in patch.value) { patch.value.n = 9999 }
  })
  const afterMutator = connected(tracker)
  state.rows[0].n = 8
  state.entries.set("next", new Entry())
  const expected = new PatchDecoder().decodeState(tracker.snapshot() as Buffer)
  expect(first.state).toEqual(expected)
  expect(late.state).toEqual(expected)
  expect(afterMutator.state).toEqual(expected)
  expect(late.records[0].encoded).toEqual(afterMutator.records[0].encoded)
  expect(late.records[0].encoded).not.toBe(afterMutator.records[0].encoded)
  mutatePayload()
  tracker.dispose()
})

test("duplicate edges, Map collisions and virtual cycles fail without partial commits", () => {
  const state = new State()
  const entry = new Entry()
  state.rows.push(entry)
  const tracker = Mosx.createTracker(state)
  const events: IEncodedJsonPatch[] = []
  tracker.onPatch(patch => events.push(patch))
  expect(() => state.rows.push(entry)).toThrow(/twice/)
  expect(state.rows).toHaveLength(1)
  expect(() => state.entries.set("x", entry)).toThrow(/twice/)
  expect(state.entries.has("x")).toBe(false)
  const cycle: any = {}
  cycle.child = cycle
  expect(() => { state.dictionary = cycle }).toThrow(/twice/)
  expect(state.dictionary).toEqual({})
  state.entries.set(1, new Entry())
  expect(() => state.entries.set("1", new Entry())).toThrow(/collide/)
  expect(state.entries.size).toBe(1)
  expect(() => Mosx.setParent(state, entry)).toThrow(/cycle/)
  expect(events).toHaveLength(1)
  const removed = state.rows.pop()!
  state.rows.push(removed)
  removed.n = 2
  expect(events.map(patch => patch.path)).toContain("/rows/0/square")
  tracker.dispose()
  const next = Mosx.createTracker(state)
  expect(next).not.toBe(tracker)
  next.dispose()
})

test("reentrant listeners deliver in registration order and retain a consistent stream on errors", () => {
  const state = new State()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const order: string[] = []
  const first = tracker.onPatch(patch => {
    order.push("first:" + patch.value)
    if (patch.value === 1) { state.value = 2; throw Error("listener failed") }
  })
  const second = connected(tracker)
  tracker.onPatch(patch => order.push("third:" + patch.value))
  expect(() => { state.value = 1 }).toThrow("listener failed")
  expect(order).toEqual(["first:1", "third:1", "first:2", "third:2"])
  expect(second.state.value).toBe(2)
  first()
  state.value = 3
  expect(second.state.value).toBe(3)
  tracker.dispose()
})

test("standalone serializers round-trip snapshots and escaped keys", () => {
  for (const implementation of [MPackSerializer, LightSerializer]) {
    const state = new State()
    const tracker = Mosx.createTracker(state, { serializer: implementation })
    const serializer = tracker.serializer as Serializer
    expect(serializer.decodeSnapshot(tracker.snapshot() as Buffer)).toEqual(Mosx.getSnapshot(state))
    const events: IEncodedJsonPatch[] = []
    tracker.onPatch(patch => events.push(patch))
    state.dictionary["/foo~"] = 1
    expect(serializer.decodePatch(events[0].encoded!)).toEqual({op: "add", path: "/dictionary/~1foo~0", value: 1})
    tracker.dispose()
  }
})

test("tag changes during a batch publish tag-derived values once", () => {
  @mx.Object
  class Tagged extends State {
    @mx.computed get tagCount() { return Mosx.getTags(this)?.size }
    @mx.computed get tagList() { return this.tagCount ? [] : [1, 2, 3] }
  }
  const state = new Tagged()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const client = connected(tracker)
  Mosx.batch(() => {
    Mosx.addTag(state, "x")
    Mosx.addTag(state, ["x", "y"])
    state.value = 42
  })
  expect(client.records.filter(patch => patch.path === "/tagCount").map(patch => patch.value)).toEqual([1, 2])
  expect(client.state).toEqual(new PatchDecoder().decodeState(tracker.snapshot() as Buffer))
  tracker.dispose()
})

test("private roots can grant and revoke an already connected view", () => {
  @mx.Object.private
  class PrivateState extends State {}
  const state = new PrivateState()
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const client = connected(tracker, {tags: "a"})
  expect(client.state).toEqual({})
  Mosx.addTag(state, "a")
  state.value = 42
  expect(client.state.value).toBe(42)
  Mosx.deleteTag(state, "a")
  expect(client.state).toEqual({})
  tracker.dispose()
})

test("the observable decorator and direct helper remain usable for local reactive inputs", () => {
  @mx.Object
  class LocalState {
    @mx.observable private _value = 1
    @mx.observable.ref public settings = {factor: 2}
    private readonly external = mx.observable({offset: 0})
    @mx.computed get total() { return this._value * this.settings.factor + this.external.offset }
    public setOffset(offset: number) { this.external.offset = offset }
  }
  const state = new LocalState()
  const tracker = Mosx.createTracker(state)
  const values: unknown[] = []
  tracker.onPatch(patch => values.push(patch.value))
  state.setOffset(2)
  state.settings.factor = 3
  state.settings = {factor: 5}
  expect(values).toEqual([4, 7])
  expect(tracker.snapshot()).toEqual({total: 7})
  tracker.dispose()
})

test.each([false, true])("scalar fan-out preserves subscription and payload isolation (encoded: %s)", encoded => {
  const state = new State()
  state.value = 0
  const tracker = Mosx.createTracker(state, {serializer: encoded ? SchemaSerializer : undefined, reversible: true})
  const observed: Array<[unknown, unknown]> = []
  const retainedBytes: Buffer[] = []
  const late: unknown[] = []
  const first: IEncodedJsonPatch[] = []
  let stop = () => {}
  tracker.onPatch(patch => {
    first.push(patch)
    if (patch.value !== 1) { return }
    stop()
    tracker.onPatch(next => late.push(next.value))
    state.value = 2
    patch.oldValue = 99
    patch.value = 99
    if (encoded) { new Uint8Array(patch.encoded!.buffer).fill(0) }
  })
  stop = tracker.onPatch(() => { throw Error("Removed listener must not receive the queued patch") })
  const decoder = encoded ? new PatchDecoder() : undefined
  const view = encoded ? decoder!.decodeState(tracker.snapshot() as Buffer) : undefined
  tracker.onPatch(patch => {
    if (encoded) {
      retainedBytes.push(patch.encoded!)
      applyDecodedPatches(view, decoder!.decode(patch.encoded!))
    }
    observed.push([patch.oldValue, patch.value])
  })
  state.value = 1
  expect(observed).toEqual([[0, 1], [1, 2]])
  expect(late).toEqual([2])
  expect(first[0].value).toBe(99)
  if (encoded) {
    expect(view).toMatchObject({value: 2})
    expect(retainedBytes[0].buffer).not.toBe(first[0].encoded!.buffer)
    expect(retainedBytes[0].buffer).not.toBe(retainedBytes[1].buffer)
  }
  tracker.dispose()
})

test("encoded backing stores stay isolated across views and single-listener changes", () => {
  const state = new State()
  state.value = 0
  const tracker = Mosx.createTracker(state, {serializer: SchemaSerializer})
  const firstView = {tags: "first"}
  const secondView = {tags: "second"}
  const decoder = new PatchDecoder()
  const buffers: Buffer[] = []
  tracker.onPatch(({encoded}) => {
    new Uint8Array(encoded!.buffer).fill(0)
  }, firstView)
  tracker.onPatch(({encoded}) => buffers.push(encoded!), secondView)
  const view = decoder.decodeState(tracker.snapshot(secondView) as Buffer)
  state.value = 1
  state.value = 2
  expect(buffers).toHaveLength(2)
  expect(buffers[0].buffer).not.toBe(buffers[1].buffer)
  for (const packet of buffers) applyDecodedPatches(view, decoder.decode(packet))
  expect(view).toMatchObject({value: 2})
  tracker.dispose()
})

test("scalar delivery preserves custom SchemaSerializer hooks and encoder overrides", () => {
  const calls: string[] = []
  class CustomSchemaSerializer extends SchemaSerializer {
    public beforeChange() { calls.push("before") }
    public afterChange() { calls.push("after") }
    public encodeView(...args: Parameters<SchemaSerializer["encodeView"]>): Buffer {
      calls.push("encode")
      return super.encodeView(...args)
    }
  }
  const state = new State()
  state.value = 0
  const tracker = Mosx.createTracker(state, {serializer: CustomSchemaSerializer})
  const client = connected(tracker)
  state.value = 17
  expect(client.state.value).toBe(17)
  expect(calls).toEqual(["before", "encode", "after"])
  tracker.dispose()
})
