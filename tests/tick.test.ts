import { expect, test, vi } from "vite-plus/test"
import { PatchDecoder } from "patchpack"
import type { JsonPatch } from "patchpack"
import { Mosx, SchemaSerializer, TickJournal, TickReplica, mx } from "../src/index"

const types = { Root: ["world", "private"], Actor: ["x", "y"] }

test("coalesces repeated entity writes alongside existing ordered decorator callbacks", () => {
  class Model extends Mosx {
    @mx x = 1
    @mx y = 2
  }
  const model = new Model()
  const tracker = Mosx.createTracker(model, { serializer: SchemaSerializer })
  const ordered: unknown[] = []
  tracker.onPatch(patch => { if (patch.path === "/x") { ordered.push(patch.value) } })
  let batches = 0
  tracker.onPatchBatch(() => { batches++ })

  const journal = new TickJournal({ encoder: { types } })
  const first = journal.openView({ entities: [["player", { x: 1, y: 2 }]] })
  const peer = new TickReplica()
  const legacy = new PatchDecoder()
  peer.reset(first.snapshot())
  legacy.decodeState(first.snapshot())
  const changes: JsonPatch[] = []
  first.subscribe(frame => {
    changes.push(...legacy.decode(frame))
    peer.apply(frame)
  })
  tracker.batch(() => {
    model.x = 5; model.y = 5
    model.x = 10; model.y = 0
    model.x = 15; model.y = -5
  })
  journal.publish({ changes: [["player", { x: 5, y: 5 }], ["player", { x: 10, y: 0 }], ["player", { x: 15, y: -5 }]] })
  expect(ordered).toEqual([5, 10, 15])
  expect(batches).toBe(1)
  expect(changes).toEqual([
    { op: "replace", path: "/world/player/x", value: 15 },
    { op: "replace", path: "/world/player/y", value: -5 },
  ])
  journal.publish({ changes: [["player", { x: 20 }], ["player", { x: 15 }]] })
  expect(changes).toHaveLength(2)
  expect(peer.state).toEqual({ world: { player: { x: 15, y: -5 } } })
})

test("revokes before writes, admits final canonical values, and invalidates handles on structural edits", () => {
  const journal = new TickJournal({ encoder: { types } })
  const a = journal.openView({ entities: [["a/b", { x: 1, y: 2 }]] })
  const b = journal.openView()
  const replicaA = new TickReplica()
  const replicaB = new TickReplica()
  replicaA.reset(a.snapshot())
  replicaB.reset(b.snapshot())
  const decoder = new PatchDecoder()
  decoder.decodeState(a.snapshot())
  const seen: JsonPatch[][] = []
  a.subscribe(frame => { seen.push(decoder.decode(frame)); replicaA.apply(frame) })
  b.subscribe(frame => replicaB.apply(frame))

  journal.publish({ changes: [["a/b", { x: 3 }]] })
  journal.publish({
    changes: [["a/b", { x: 4 }]],
    views: [{ view: a, leave: ["a/b"] }, { view: b, enter: [["a/b", { x: 4, y: 2 }]] }],
  })
  expect(seen[1]).toEqual([{ op: "remove", path: "/world/a~1b" }])
  expect(replicaA.state).toEqual({ world: {} })
  const nested = { list: [12] }
  journal.publish({ changes: [["a/b", { x: nested, y: undefined, extra: true }]] })
  nested.list.push(99)
  journal.publish({ changes: [["a/b", { x: 13 }]] })
  journal.publish({ changes: [["a/b", { x: 14 }]] })
  expect(replicaB.state).toEqual({ world: { "a/b": { x: 14, extra: true } } })
  const late = new TickReplica()
  late.reset(b.snapshot())
  expect(late.state).toEqual(replicaB.state)
})

test("shares public frames, preserves registration order and recipient ownership, and supports resnapshots", () => {
  const journal = new TickJournal({ encoder: { types }, public: { entities: [["car", { x: 1, y: 2 }]] } })
  let privateA = "alpha"
  let privateB = "beta"
  const a = journal.openView({ snapshot: () => ({ private: privateA }) })
  const b = journal.openView({ snapshot: () => ({ private: privateB }) })
  const peerA = new TickReplica(true)
  const peerB = new TickReplica(true)
  peerA.reset(a.snapshot())
  peerB.reset(b.snapshot())
  const order: string[] = []
  let firstBacking: ArrayBufferLike
  a.subscribe(frame => {
    order.push("first A")
    peerA.apply(frame)
    firstBacking = frame.buffer
    new Uint8Array(frame.buffer).fill(0)
    expect(() => journal.publish({})).toThrow(/another tick/)
  })
  b.subscribe(frame => {
    order.push("B")
    expect(frame.buffer).not.toBe(firstBacking)
    peerB.apply(frame)
  })
  const stop = a.subscribe(() => { order.push("second A"); throw Error("listener failure") })

  privateB = "bravo"
  expect(() => journal.publish({
    changes: [["car", { x: 8 }]],
    views: [{ view: b, patches: [{ op: "replace", path: "/private", value: privateB }] }],
  })).toThrow("listener failure")
  expect(order).toEqual(["first A", "B", "second A"])
  expect(peerA.state).toEqual({ private: "alpha", world: { car: { x: 8, y: 2 } } })
  expect(peerB.state).toEqual({ private: "bravo", world: { car: { x: 8, y: 2 } } })

  stop()
  const late = new TickReplica(true)
  late.reset(a.snapshot())
  a.subscribe(frame => late.apply(frame))
  privateA = "a2"
  journal.publish({ views: [{ view: a, patches: [{ op: "replace", path: "/private", value: privateA }] }] })
  expect(late.state).toEqual(peerA.state)
  expect(peerB.state.private).toBe("bravo")
  journal.publish({ public: { leave: ["car"] } })
  expect(peerA.state.world).toEqual({})
})

test("a failed compound encode publishes no frames and requires rebuilding the journal", () => {
  const journal = new TickJournal()
  const a = journal.openView({ snapshot: () => ({ count: 0 }) })
  const b = journal.openView()
  const listener = vi.fn()
  a.subscribe(listener)
  b.subscribe(listener)
  expect(() => journal.publish({ views: [
    { view: a, patches: [{ op: "replace", path: "/count", value: 1 }] },
    { view: b, patches: [{ op: "replace", path: "/missing", value: 1 }] },
  ] })).toThrow()
  expect(listener).not.toHaveBeenCalled()
  expect(() => a.snapshot()).toThrow(/out of sync/)
  expect(() => journal.publish({})).toThrow(/out of sync/)
})

test("snapshot metadata cannot publish a nested tick", () => {
  const journal = new TickJournal()
  let reenter = false
  const view = journal.openView({ snapshot: () => {
    if (reenter) { journal.publish({}) }
    return { count: 0 }
  } })
  reenter = true
  expect(() => view.snapshot()).toThrow(/while encoding/)
  reenter = false
  const replica = new TickReplica()
  expect(replica.reset(view.snapshot())).toEqual({ count: 0, world: {} })
})

test("binds actor locations independently across projections, replacement and re-entry", () => {
  const journal = new TickJournal({ collection: "zone/~", prepareDelay: 2, encoder: {
    sessionCheck: true, types: { World: ["zone/~"], Actor: ["x", "y"] },
  } })
  const a = { x: 1, y: 2 }
  const b = { x: 3, y: 4 }
  const left = journal.openView({ entities: [["a", a], ["b", b]] })
  const right = journal.openView({ entities: [["b", b], ["a", a]] })
  const replicas = [left, right].map(view => {
    const replica = new TickReplica()
    replica.reset(view.snapshot())
    view.subscribe(bytes => replica.apply(bytes))
    return replica
  })
  journal.publish({ changes: [["a", { x: -18.5 }], ["b", { y: 2000 }]] })
  journal.publish({ changes: [["a", { inventory: { "a/b": [1] } }]] })
  journal.publish({
    changes: [["a", { y: 400 }], ["b", { x: 7 }]],
    views: [{ view: left, leave: ["a"], enter: [["a", { x: -18.5, y: 400, inventory: { "a/b": [1] } }]] }],
  })
  journal.publish({ changes: [["a", { x: 0.125 }], ["a", { x: 3.75 }]] })
  for (const peer of replicas) {
    expect(peer.state).toEqual({ "zone/~": {
      a: { x: 3.75, y: 400, inventory: { "a/b": [1] } }, b: { x: 7, y: 2000 },
    } })
  }
  left.close()
  right.close()
})

test("resolves escaped actor IDs lazily after join, replacement and re-entry", () => {
  const id = "u/~1"
  const journal = new TickJournal({ collection: "a/b~" })
  const view = journal.openView()
  const peer = new TickReplica()
  peer.reset(view.snapshot())
  view.subscribe(frame => peer.apply(frame))
  journal.publish({ views: [{ view, enter: [[id, { x: 0, "a/b": 1 }]] }] })
  journal.publish({ changes: [[id, { x: 0, "a/b": 2 }]] })
  journal.publish({ changes: [[id, { nested: { n: 1 } }]] })
  journal.publish({ changes: [[id, { x: 3, "a/b": 4 }]] })
  expect(peer.state).toEqual({ "a/b~": { [id]: { x: 3, "a/b": 4, nested: { n: 1 } } } })
  journal.publish({ views: [{ view, leave: [id], enter: [[id, { x: 5 }]] }] })
  journal.publish({ changes: [[id, { x: 6 }]] })
  expect(peer.state).toEqual({ "a/b~": { [id]: { x: 6 } } })
  expect(new TickReplica().reset(view.snapshot())).toEqual(peer.state)
  view.close()
})
