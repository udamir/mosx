import { expect, test } from "vite-plus/test"
import { encodeValue, PatchEncoder, PatchPack } from "patchpack"
import { LightSerializer, Mosx, MPackSerializer, mx, packPatchStreams, TickReplica } from "../src/index"

class Document extends Mosx {
  @mx hp = 100
}

test("LightSerializer uses the wire snapshot's indices for replay", () => {
  const local = new Document()
  const tracker = Mosx.createTracker(local, { serializer: LightSerializer })
  const consumer = tracker.serializer!
  const schema = { Remote: { index: 0, parent: "", props: ["remote/~"], schema: { "remote/~": "number" } } }
  const wireSnapshot = Buffer.from(PatchPack.encode([schema, { "remote/~": 100 }]))
  const wirePatch = Buffer.concat([Buffer.of(1, 2, 0, 0), Buffer.from(PatchPack.encode([50, 100]))])
  expect(consumer.decodeSnapshot(wireSnapshot)).toEqual({ "remote/~": 100 })
  expect(consumer.decodePatch(wirePatch)).toEqual({ op: "replace", path: "/remote~1~0", value: 50, oldValue: 100 })
  const emptySchema = Buffer.from(encodeValue([{}, {}]))
  consumer.decodeSnapshot(emptySchema)
  expect(() => consumer.decodePatch(wirePatch)).toThrow(/property index/)
})

test("LightSerializer sends literal segments for types introduced after its snapshot", () => {
  class Root extends Mosx {
    @mx data: unknown = {}
  }
  const state = new Root()
  const tracker = Mosx.createTracker(state, { serializer: LightSerializer })
  const serializer = tracker.serializer!
  const snapshot = tracker.snapshot() as Buffer
  class LateEntry extends Mosx {
    @mx x = 1
  }
  const late = new LateEntry()
  state.data = late
  serializer.decodeSnapshot(snapshot)
  const paths: string[] = []
  tracker.onPatch(({ encoded }) => paths.push(serializer.decodePatch(encoded!).path))
  late.x = 2
  expect(paths).toEqual(["/data/x"])
})

test("stateless wire envelopes preserve valid bytes and reject malformed paths and operations", () => {
  const mpack = Mosx.createTracker(new Document(), { serializer: MPackSerializer }).serializer!
  const light = Mosx.createTracker(new Document(), { serializer: LightSerializer }).serializer!
  const patch = { op: "replace" as const, path: "/a~1b", value: undefined, oldValue: 0 }
  const mpackBytes = Buffer.from(PatchPack.encode([1, "/a~1b", undefined, 0]))
  const lightBytes = Buffer.concat([Buffer.of(1, 1, 255), Buffer.from(PatchPack.encode(["a~1b", undefined, 0]))])
  expect(mpack.encodePatch(patch, undefined)).toEqual(mpackBytes)
  expect(light.encodePatch(patch, undefined)).toEqual(lightBytes)
  expect(mpack.decodePatch(mpackBytes)).toEqual(patch)
  expect(light.decodePatch(lightBytes)).toEqual(patch)

  for (const bad of [[9, "/hp", 123], [0, "/hp"], [2, "hp"], [2, "/bad~2"], [1, "/hp", 1, 0, 2]]) {
    expect(() => mpack.decodePatch(Buffer.from(encodeValue(bad)))).toThrow()
  }
  for (const bad of [Buffer.of(9, 0, 0), Buffer.of(1, 4, 0), Buffer.of(1, 1, 0, 0),
    Buffer.concat([Buffer.of(1, 1, 255), Buffer.from(encodeValue([42, 1]))])]) {
    expect(() => light.decodePatch(bad)).toThrow()
  }
})

test("raw callbacks and snapshots own the projected fields of custom-class values", () => {
  class MutableValue {
    constructor(public nested: { n: number }) {}
  }
  class Room extends Mosx {
    @mx value = new MutableValue({ n: 1 })
  }
  const room = new Room()
  const tracker = Mosx.createTracker(room, { reversible: true })
  const original = room.value
  const snapshot = tracker.snapshot() as { value: MutableValue }
  snapshot.value.nested.n = 100
  expect(original.nested.n).toBe(1)

  const seen: unknown[] = []
  tracker.onPatch(patch => {
    const next = patch.value as MutableValue
    const previous = patch.oldValue as MutableValue
    next.nested.n = 99
    previous.nested.n = 98
  })
  tracker.onPatch(patch => seen.push(patch.value, patch.oldValue))
  room.value = new MutableValue({ n: 2 })
  expect(seen).toEqual([{ nested: { n: 2 } }, { nested: { n: 1 } }])
  expect(room.value.nested.n).toBe(2)
  expect(original.nested.n).toBe(1)
})

test("raw Buffer values have independent backing stores", () => {
  class Room extends Mosx {
    @mx data = Buffer.of(1)
  }
  const state = new Room()
  const tracker = Mosx.createTracker(state)
  const data = Buffer.of(2, 3)
  const seen: Buffer[] = []
  tracker.onPatch(({ value }) => {
    if (!Buffer.isBuffer(value)) { throw Error("Expected a Buffer") }
    expect(value.buffer).not.toBe(data.buffer)
    new Uint8Array(value.buffer).fill(0)
  })
  tracker.onPatch(({ value }) => {
    if (!Buffer.isBuffer(value)) { throw Error("Expected a Buffer") }
    seen.push(value)
  })
  state.data = data
  expect(state.data).toEqual(Buffer.of(2, 3))
  expect(seen).toEqual([Buffer.of(2, 3)])
})

test("tick replicas reject non-record document roots in either stream", () => {
  const boot = (value: unknown) => Buffer.from(new PatchEncoder().reset(value))
  for (const bad of [[], new Date(123), Uint8Array.of(42), 1, null]) {
    const replica = new TickReplica()
    expect(() => replica.reset(boot(bad))).toThrow(/document roots/)
    expect(() => replica.state).toThrow(/snapshot/)
    expect(replica.reset(boot({ world: {} }))).toEqual({ world: {} })
    const shared = new TickReplica(true)
    expect(() => shared.reset(Buffer.from(packPatchStreams(boot(bad), boot({}))!))).toThrow(/document roots/)
    expect(() => shared.reset(Buffer.from(packPatchStreams(boot({}), boot(bad))!))).toThrow(/document roots/)
  }
})
