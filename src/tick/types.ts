import type { EncoderOptions, JsonPatch } from "patchpack"

export type TickDocument = Record<string, unknown>
export type TickEntry = readonly [id: string, value: TickDocument]
export type TickListener = (frame: Buffer) => void

export interface TickView {
  snapshot(): Buffer
  subscribe(listener: TickListener): () => void
  close(): void
}

export interface TickProjection {
  /** Return private or stream metadata matching the stream's committed patches. */
  snapshot?: () => TickDocument
  /** Entity values are canonical and identical in every view that sees the entity. */
  entities?: Iterable<TickEntry>
}

export interface TickDelta {
  leave?: readonly string[]
  enter?: readonly TickEntry[]
  /** Ordered patches outside the journal's entity collection. */
  patches?: readonly JsonPatch[]
}

export interface TickCommit {
  /** Partial entity field values. Repeated fields are merged before publication. */
  changes?: readonly TickEntry[]
  views?: readonly (TickDelta & { view: TickView })[]
  public?: TickDelta
}

export interface TickJournalOptions {
  collection?: string
  encoder?: EncoderOptions
  prepareDelay?: number
  /** When present, one shared stream carries entities and public metadata. */
  public?: TickProjection
}
