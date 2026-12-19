import type { IChange, IDisposer } from "../tracker/types"
import { assertWritable, batch } from "./computation"
import type { Atom } from "./computation"

interface Observer {
  scalar?: ((name: string, oldValue: unknown, newValue: unknown) => void) | undefined
  validate(change: IChange): void
  commit(change: IChange): void
  atomic(run: () => void): void
}
export const observers = new WeakMap<object, Observer>()
export function observe(object: object, observer: Observer): IDisposer {
  if (observers.has(object)) { throw Error("Reactive object is already attached to a tracker") }
  observers.set(object, observer)
  return () => { if (observers.get(object) === observer) { observers.delete(object) } }
}
export const isAttached = (object: object) => observers.has(object)

export function mutate(change: IChange, write: () => void, atoms: Array<Atom | undefined>, structural = false) {
  assertWritable()
  const observer = observers.get(change.object)
  const run = () => {
    observer?.validate(change)
    if (structural) {
      batch(() => {
        write()
        for (const atom of atoms) { atom?.change() }
        observer?.commit(change)
      })
    } else {
      write()
      let failed = false
      let error: unknown
      try { batch(() => { for (const atom of atoms) { atom?.change() } }) }
      catch (reason) { failed = true; error = reason }
      observer?.commit(change)
      if (failed) { throw error }
    }
  }
  if (observer) { observer.atomic(run) } else { run() }
}
