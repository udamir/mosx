// Fresh-process scalar producer fixture for the ts-v8-performance skill's runner.
import assert from "node:assert/strict"

export const operations = 100_000

// Keep payloads alive across writes in the transport-like comparison.
function retainBytes() {
  const ring = Array(1024)
  let next = 0
  return bytes => {
    ring[next++ & 1023] = bytes
    return bytes[0] + bytes.length
  }
}

function mosxCase(api, encoded, count) {
  class State { constructor() { this.n = 0 } }
  const descriptor = api.mx(State.prototype, "n")
  if (descriptor) Object.defineProperty(State.prototype, "n", descriptor)
  const Root = api.mx.Object(State)
  const root = new Root()
  const tracker = api.Mosx.createTracker(root, encoded ? { serializer: api.SchemaSerializer } : undefined)
  let delivered = 0
  let sum = 0
  const retain = process.env.SCALAR_RETAIN_BUFFERS === "1" ? retainBytes() : undefined
  const observe = patch => {
    delivered++
    const bytes = patch.encoded
    sum += patch.value + (bytes ? retain ? retain(bytes) : bytes.length : 0)
  }
  for (let index = 0; index < count; index++) tracker.onPatch(observe)
  tracker.snapshot()
  return () => {
    delivered = 0
    sum = 0
    for (let index = 0; index < operations; index++) root.n = 1 + (index & 2047)
    assert.equal(delivered, count * operations)
    return sum
  }
}

function colyseusCase(api, count) {
  const State = api.schema({ n: api.t.number() })
  const root = new State()
  root.n = 0
  const encoder = new api.Encoder(root)
  encoder.encodeAll()
  encoder.discardChanges()
  const isolated = process.env.SCALAR_COLYSEUS_ISOLATED === "1"
  const retain = process.env.SCALAR_RETAIN_BUFFERS === "1" ? retainBytes() : undefined
  const patchCallback = process.env.SCALAR_COLYSEUS_PATCH_CALLBACK === "1"
  let sum = 0
  const receive = patch => {
    sum += patch.value + (retain ? retain(patch.encoded) : patch.encoded.length)
  }
  return () => {
    sum = 0
    for (let index = 0; index < operations; index++) {
      root.n = 1 + (index & 2047)
      const bytes = encoder.encode()
      encoder.discardChanges()
      for (let receiver = 0; receiver < count; receiver++) {
        let payload
        if (isolated) {
          payload = Buffer.allocUnsafeSlow(bytes.length)
          payload.set(bytes)
        } else {
          payload = Buffer.from(bytes)
        }
        if (patchCallback) receive({ op: "replace", path: "/n", value: root.n, encoded: payload })
        else sum += retain ? retain(payload) : payload.length
      }
    }
    assert.ok(sum >= count * operations)
    return sum
  }
}

export default function scalar(module) {
  const api = module.default ?? module
  if (api.Mosx) {
    return {
      "raw 1 client": mosxCase(api, false, 1),
      "raw 16 clients": mosxCase(api, false, 16),
      "encoded 1 client": mosxCase(api, true, 1),
      "encoded 16 clients": mosxCase(api, true, 16),
    }
  }
  return {
    "encoded 1 client": colyseusCase(api, 1),
    "encoded 16 clients": colyseusCase(api, 16),
  }
}
