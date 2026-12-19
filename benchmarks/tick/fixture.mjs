// Model intermediate movement writes in a simulation tick. Each implementation
// consumes the same input including the intermediary writes.
export function writeActor(actor, change, count) {
  if (change.x !== undefined) {
    for (let i = 1; i < count; i++) {
      actor.x = change.x + i
      actor.y = change.y - i
    }
  }
  Object.assign(actor, change)
}

export function codecPeer(codec, fused) {
  let decoder, replica
  return {
    install(bytes) {
      decoder = new codec.PatchDecoder()
      replica = fused ? decoder.bindState(bytes) : decoder.decodeState(bytes)
    },
    apply(bytes, inspect) {
      if (fused && !inspect) { decoder.applyBound(bytes); return }
      // A regular decoder runs in parallel in verification mode below.
      const patches = decoder.decode(bytes)
      if (inspect) {
        for (const { op, path } of patches) {
          if (op === "remove") { continue }
          const [, section, id] = path.split("/")
          inspect(section, id)
        }
      }
      codec.applyDecodedPatches(replica, patches)
    },
    state: () => replica,
  }
}
