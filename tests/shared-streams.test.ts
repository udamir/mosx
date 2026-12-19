import { expect, test, vi } from "vite-plus/test"
import { PatchDecoder, PatchEncoder, applyDecodedPatches } from "patchpack"
import { packPatchStreams, visitPatchStreams } from "../src/index"

test("shares encoded public updates with independently owned private deliveries", () => {
  const common = new PatchEncoder()
  const a = new PatchEncoder()
  const b = new PatchEncoder()
  const join = (privateState: PatchEncoder, own: string) => {
    const publicDecoder = new PatchDecoder()
    const privateDecoder = new PatchDecoder()
    let publicState: unknown, ownerState: unknown
    visitPatchStreams(packPatchStreams(common.snapshot({ x: 0 }), privateState.reset({ own })),
      bytes => { publicState = publicDecoder.decodeState(bytes) },
      bytes => { ownerState = privateDecoder.decodeState(bytes) })
    return {
      replay: (frame: Buffer) => visitPatchStreams(frame,
        bytes => applyDecodedPatches(publicState, publicDecoder.decode(bytes)),
        bytes => applyDecodedPatches(ownerState, privateDecoder.decode(bytes))),
      state: () => [publicState, ownerState],
    }
  }

  common.reset({ x: 0 })
  const first = join(a, "first")
  const second = join(b, "second")
  const shared = common.encode({ op: "replace", path: "/x", value: 7 })
  const one = packPatchStreams(shared, a.encode({ op: "replace", path: "/own", value: "new-first" }))
  const two = packPatchStreams(shared, b.encode({ op: "replace", path: "/own", value: "new-second" }))
  expect(one.buffer).not.toBe(two.buffer)
  expect(one.buffer).not.toBe(shared.buffer)
  first.replay(one)
  new Uint8Array(one.buffer).fill(0)
  second.replay(two)
  expect(first.state()).toEqual([{ x: 7 }, { own: "new-first" }])
  expect(second.state()).toEqual([{ x: 7 }, { own: "new-second" }])

  const publicOnly = common.encode({ op: "replace", path: "/x", value: 8 })
  first.replay(packPatchStreams(publicOnly))
  second.replay(packPatchStreams(publicOnly))
  second.replay(packPatchStreams(new Uint8Array(), b.encode({ op: "replace", path: "/own", value: "only-second" })))
  expect(first.state()).toEqual([{ x: 8 }, { own: "new-first" }])
  expect(second.state()).toEqual([{ x: 8 }, { own: "only-second" }])
})

test("validates the shared frame header before invoking either receiver", () => {
  const receiver = vi.fn()
  expect(() => visitPatchStreams(Buffer.alloc(3), receiver, receiver)).toThrow(RangeError)
  expect(() => visitPatchStreams(Buffer.from([4, 0, 0, 0, 0]), receiver, receiver)).toThrow(RangeError)
  visitPatchStreams(packPatchStreams(new Uint8Array()), receiver, receiver)
  expect(receiver).not.toHaveBeenCalled()
})
