import { assertWritable, Atom, batch } from "./reactivity/computation"
import type { MosxTracker } from "./tracker/ordered"

/** @deprecated Retained for deep-import compatibility. */
export interface ISyncObjectTag {
  id: string
  tag: string
}

const noTags: ReadonlySet<string> = new Set()

export class MosxAdmin {
  public parent: MosxAdmin | null = null
  public implicit = false
  public readonly children = new Set<MosxAdmin>()
  public tracker: MosxTracker<any> | null = null
  private readonly tagsAtom = new Atom()
  private readonly parentAtom = new Atom()
  private readonly local = new Set<string>()
  private effective: ReadonlySet<string> = noTags

  constructor(public readonly target: object, parent?: MosxAdmin) {
    if (parent) { this.setParent(parent) }
  }

  public get tags(): ReadonlySet<string> {
    this.tagsAtom.read()
    return this.effective
  }

  /** @internal Schema visibility gates use the tags assigned to that record. */
  public get ownTags(): ReadonlySet<string> { return this.local }

  public get owner(): MosxAdmin | null {
    this.parentAtom.read()
    return this.parent
  }

  public addTag(tags: string | string[]) {
    assertWritable()
    const list = typeof tags === "string" ? [tags] : tags
    if (list.every(tag => this.local.has(tag))) { return }
    this.change(() => { for (const tag of list) { this.local.add(tag) } })
  }

  public deleteTag(tag: string) {
    assertWritable()
    if (this.local.has(tag)) { this.change(() => { this.local.delete(tag) }) }
  }

  public setParent(parent: MosxAdmin | null, implicit = false, notify = true) {
    assertWritable()
    if (parent === this.parent) { this.implicit = implicit; return }
    for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor === this) { throw Error("Virtual owners cannot form a cycle") }
    }
    const change = () => {
      this.parent?.children.delete(this)
      parent?.children.add(this)
      this.parent = parent
      this.implicit = implicit
      this.parentAtom.change()
    }
    if (notify) { this.change(change) }
    else { batch(() => { change(); this.propagate() }) }
  }

  private change(write: () => void) {
    const trackers = new Set<MosxTracker>()
    const descendants: MosxAdmin[] = [this]
    while (descendants.length) {
      const node = descendants.pop()!
      if (node.tracker) { trackers.add(node.tracker) }
      for (const child of node.children) { descendants.push(child) }
    }
    const update = () => batch(() => { write(); this.propagate() })
    let execute = update
    for (const tracker of trackers) {
      const next = execute
      execute = () => tracker.visibilityChange(next)
    }
    execute()
  }

  private propagate() {
    const dirty: MosxAdmin[] = [this]
    while (dirty.length) {
      const node = dirty.pop()!
      const inherited = node.parent?.effective ?? noTags
      const next = node.local.size ? new Set([...node.local, ...inherited]) : inherited
      if (next === node.effective ||
          next.size === node.effective.size && [...next].every(tag => node.effective.has(tag))) { continue }
      node.effective = next
      node.tagsAtom.change()
      for (const child of node.children) { dirty.push(child) }
    }
  }
}
