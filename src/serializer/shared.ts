const empty = new Uint8Array(0)
const headerBytes = 4

/** Frame two independent PatchPack sessions for one recipient. */
export function packPatchStreams(publicBytes: Uint8Array, privateBytes: Uint8Array = empty): Buffer {
  const frame = Buffer.allocUnsafeSlow(headerBytes + publicBytes.byteLength + privateBytes.byteLength)
  frame.writeUInt32LE(publicBytes.byteLength, 0)
  frame.set(publicBytes, headerBytes)
  frame.set(privateBytes, headerBytes + publicBytes.byteLength)
  return frame
}

/** Consume frame-local views synchronously. An empty section carries no update. */
export function visitPatchStreams(
  frame: Buffer, publicStream: (bytes: Uint8Array) => void, privateStream: (bytes: Uint8Array) => void,
): void {
  if (frame.byteLength < headerBytes) { throw new RangeError("Incomplete patch stream header") }
  const split = headerBytes + frame.readUInt32LE(0)
  if (split > frame.byteLength) { throw new RangeError("Invalid public patch stream length") }
  if (split > headerBytes) { publicStream(frame.subarray(headerBytes, split)) }
  if (split < frame.byteLength) { privateStream(frame.subarray(split)) }
}
