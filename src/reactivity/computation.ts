import type { IDisposer } from "../tracker/types"

interface Source {
  version: number
  users?: Set<Computation>
}

let collecting: Set<Source> | undefined
let batches = 0
let flushing = false
const pending = new Set<Computation>()

export function untracked<T>(fn: () => T): T {
  if (!collecting) { return fn() }
  const previous = collecting
  collecting = undefined
  try { return fn() } finally { collecting = previous }
}

export function isCollecting(): boolean {
  return collecting !== undefined
}

export function assertWritable(): void {
  if (collecting) { throw Error("Cannot write during a Mosx computed evaluation") }
}

function read(source: Source) {
  collecting?.add(source)
}

function invalidate(source: Source) {
  source.version++
  if (!source.users?.size) { return }
  const dirty = [...source.users]
  while (dirty.length) {
    const node = dirty.pop()!
    if (node.dirty) { continue }
    node.dirty = true
    if (node.watchers.size) { pending.add(node) }
    if (node.users) { for (const user of node.users) { dirty.push(user) } }
  }
}

export function flush(force = false) {
  if (!force && batches || flushing) { return }
  flushing = true
  let firstError: unknown
  let failed = false
  try {
    let count = 0
    while (pending.size) {
      if (++count > 10000) {
        pending.clear()
        throw Error("Mosx computed feedback limit exceeded")
      }
      const node = pending.values().next().value!
      pending.delete(node)
      try { untracked(() => node.publish()) } catch (error) {
        if (!failed) { firstError = error; failed = true }
      }
    }
  } finally { flushing = false }
  if (failed) { throw firstError }
}

export function batch<T>(fn: () => T): T {
  batches++
  let result: T
  try { result = fn() }
  catch (error) {
    batches--
    try { flush() } catch { /* The mutation error takes precedence. */ }
    throw error
  }
  batches--
  flush()
  return result
}

export class Atom implements Source {
  constructor(public readonly unused?: () => void) {}
  public version = 0
  public users?: Set<Computation>
  public read() { read(this) }
  public change() { invalidate(this); flush() }
}

export class Computation implements Source {
  public version = 0
  public users?: Set<Computation>
  public dirty = true
  public watchers = new Set<(value: any, previous: any) => void>()
  private dependencies = new Map<Source, number>()
  private evaluating = false
  private valid = false
  private failed = false
  private error: unknown
  private value: any
  private published: any

  constructor(private getter: () => any) {}

  public get(): any {
    const observed = collecting !== undefined
    read(this)
    try { return this.evaluate() } finally { if (!observed) { this.release() } }
  }

  public watch(listener: (value: any, previous: any) => void): IDisposer {
    if (!this.watchers.size) { this.published = this.evaluate() }
    this.watchers.add(listener)
    return () => {
      this.watchers.delete(listener)
      if (!this.watchers.size) { pending.delete(this); this.published = undefined }
      this.release()
    }
  }

  public publish() {
    if (!this.watchers.size) { return }
    const value = this.evaluate()
    if (Object.is(value, this.published)) { return }
    const previous = this.published
    this.published = value
    for (const watcher of [...this.watchers]) { watcher(value, previous) }
  }

  private evaluate(): any {
    if (!this.dirty) {
      if (this.failed) { throw this.error }
      return this.value
    }
    if (this.evaluating) { throw Error("Mosx computed dependency cycle") }
    const previous = collecting
    this.evaluating = true
    try {
      if (this.valid) {
        let changed = false
        for (const [source, version] of this.dependencies) {
          if (source instanceof Computation) { source.evaluate() }
          if (source.version !== version) { changed = true }
        }
        if (!changed) { this.dirty = false; return this.value }
      }
      const sources = new Set<Source>()
      collecting = sources
      let value: unknown
      try {
        value = this.getter()
      } catch (error) {
        this.reconcile(new Set([...this.dependencies.keys(), ...sources]))
        throw error
      }
      this.reconcile(sources)
      if (!this.valid || !Object.is(value, this.value)) { this.version++ }
      this.value = value
      this.dirty = false
      this.valid = true
      this.failed = false
      this.error = undefined
      return value
    } catch (error) {
      // A failure in a dependency must leave this node able to be invalidated again.
      this.valid = false
      this.failed = true
      this.error = error
      this.dirty = false
      throw error
    } finally { collecting = previous; this.evaluating = false }
  }

  private reconcile(sources: Set<Source>) {
    sources.delete(this)
    for (const source of this.dependencies.keys()) {
      if (sources.has(source)) { continue }
      source.users?.delete(this)
      if (source instanceof Computation) { source.release() }
      else if (source instanceof Atom && !source.users?.size) { source.unused?.() }
    }
    this.dependencies.clear()
    for (const source of sources) {
      (source.users ??= new Set()).add(this)
      this.dependencies.set(source, source.version)
    }
  }

  private release() {
    if (this.users?.size || this.watchers.size || this.evaluating) { return }
    this.reconcile(new Set())
    this.valid = false
    this.dirty = true
    this.value = undefined
    this.error = undefined
    this.failed = false
  }
}
