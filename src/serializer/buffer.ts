/** Copy bytes into a Buffer with a backing store owned by its recipient. */
export function bufferFrom(bytes: Uint8Array): Buffer {
  const owned = Buffer.allocUnsafeSlow(bytes.length)
  owned.set(bytes)
  return owned
}
