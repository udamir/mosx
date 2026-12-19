// Fixed logical ticks for the ts-v8-performance fresh-process runner.
import assert from "node:assert/strict"
import { applyDecodedPatches, PatchDecoder } from "patchpack"

const ticks = 2048
const clients = 16
const keep = 1024
const fieldNames = width => Array.from({length: width}, (_, i) => "n" + i)

function receiver() {
  const ring = Array(keep)
  let frames = 0
  let bytes = 0
  return {
    add(packet) {
      ring[frames++ & (keep - 1)] = packet
      bytes += packet.length
    },
    count: () => frames,
    bytes: () => bytes,
  }
}

function mosxCase(api, width, mixed) {
  const keys = fieldNames(width)
  class State {
    constructor() { for (const key of keys) this[key] = 0 }
  }
  for (const key of keys) {
    const descriptor = api.mx(State.prototype, key)
    if (descriptor) Object.defineProperty(State.prototype, key, descriptor)
  }
  const Root = api.mx.Object(State)
  const root = new Root()
  const tracker = api.Mosx.createTracker(root, { serializer: api.SchemaSerializer })
  const output = receiver()
  const batched = !!tracker.onPatchBatch && process.env.MOSX_BENCH_UNBATCHED !== "1"
  let value = 0
  let perPatch = 0
  if (mixed) tracker.onPatch(() => { perPatch++ })
  const decode = new PatchDecoder()
  let client
  let verify = true
  const send = packet => output.add(packet)
  const replayFirst = packet => {
    send(packet)
    if (verify) applyDecodedPatches(client, decode.decode(packet))
  }
  if (batched) {
    tracker.onPatchBatch(replayFirst)
    for (let i = 1; i < clients; i++) tracker.onPatchBatch(send)
    client = decode.decodeState(tracker.snapshotBatch())
  } else {
    tracker.onPatch(patch => replayFirst(patch.encoded))
    for (let i = 1; i < clients; i++) tracker.onPatch(patch => send(patch.encoded))
    client = decode.decodeState(tracker.snapshot())
  }

  const write = () => {
    value = 1 + (value & 2047)
    for (const key of keys) root[key] = value
  }
  const tick = batched ? () => tracker.batch(write) : write
  tick()
  tick()
  assert.deepEqual(client, Object.fromEntries(keys.map(key => [key, value])))
  verify = false
  return () => {
    const first = output.count()
    const bytes = output.bytes()
    const firstPatch = perPatch
    for (let i = 0; i < ticks; i++) tick()
    assert.equal(output.count() - first, ticks * clients * (batched ? 1 : width))
    if (mixed) assert.equal(perPatch - firstPatch, ticks * width)
    return output.bytes() - bytes
  }
}

function colyseusCase(api, width) {
  const keys = fieldNames(width)
  const State = api.schema(Object.fromEntries(keys.map(key => [key, api.t.number()])))
  const root = new State()
  for (const key of keys) root[key] = 0
  const encoder = new api.Encoder(root)
  const decoder = new api.Decoder(new State())
  decoder.decode(encoder.encodeAll())
  encoder.discardChanges()
  let verify = true
  let value = 0
  const output = receiver()
  const tick = () => {
    value = 1 + (value & 2047)
    for (const key of keys) root[key] = value
    const bytes = encoder.encode()
    encoder.discardChanges()
    if (verify) decoder.decode(bytes)
    for (let i = 0; i < clients; i++) {
      const owned = Buffer.allocUnsafeSlow(bytes.length)
      owned.set(bytes)
      output.add(owned)
    }
  }
  tick()
  tick()
  for (const key of keys) assert.equal(decoder.state[key], root[key])
  verify = false
  return () => {
    const first = output.count()
    const bytes = output.bytes()
    for (let i = 0; i < ticks; i++) tick()
    assert.equal(output.count() - first, ticks * clients)
    return output.bytes() - bytes
  }
}

export default function batch(module) {
  const api = module.default ?? module
  if (!api.Mosx) {
    return {
      "16 writes per tick": colyseusCase(api, 16),
      "32 writes per tick": colyseusCase(api, 32),
    }
  }
  return {
    "16 writes per tick": mosxCase(api, 16, false),
    "32 writes per tick": mosxCase(api, 32, false),
    "mixed 16 writes": mosxCase(api, 16, true),
  }
}
