import type { IChange } from "../tracker/types"
import { assertWritable, Atom, Computation, isCollecting } from "./computation"
import { enhance, isBranch, isPlain } from "./containers"
import { mutate, observers } from "./mutation"

const slotsKey = Symbol("mosx.slots")
type Slot = { value: any, atom?: Atom }
function slotOf(target: any, key: symbol, field?: [PropertyKey, PropertyDescriptor]): Slot {
  if (!Object.prototype.hasOwnProperty.call(target, slotsKey)) {
    Object.defineProperty(target, slotsKey, { value: Object.create(null) })
  }
  const slots = target[slotsKey]
  if (!slots[key]) {
    slots[key] = { value: undefined }
    if (field && !Object.prototype.hasOwnProperty.call(target, field[0])) {
      Object.defineProperty(target, field[0], field[1])
    }
  }
  return slots[key]
}

export type FieldMode = "deep" | "ref" | "shallow" | "struct"
function sameStructure(a: any, b: any): boolean {
  if (Object.is(a, b)) { return true }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") { return false }
  if (Array.isArray(a) !== Array.isArray(b) || (!Array.isArray(a) && (!isPlain(a) || !isPlain(b)))) { return false }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) && sameStructure(a[key], b[key]))
}

export function decorateField(target: object, name: string | symbol, tracked: boolean, mode: FieldMode = "deep",
  schema?: { prepare(value: unknown): unknown }) {
  const key = Symbol()
  const nameString = String(name)
  const descriptor: PropertyDescriptor = {
    configurable: true, enumerable: true,
    get(this: object) {
      const slot = slotOf(this, key, field)
      if (isCollecting()) { (slot.atom ??= new Atom()).read() }
      return slot.value
    },
    set(this: object, value: any) {
      assertWritable()
      const slot = slotOf(this, key, field)
      const oldValue = slot.value
      if (Object.is(oldValue, value) || mode === "struct" && sameStructure(oldValue, value)) {
        if (schema && value === undefined) { schema.prepare(value) }
        return
      }
      const newValue = schema ? schema.prepare(value) : mode === "ref" || mode === "struct" || !isBranch(value) ? value : enhance(value, mode === "deep")
      const observer = tracked ? observers.get(this) : undefined
      if (!observer) {
        slot.value = newValue
        slot.atom?.change()
        return
      }
      const structural = isBranch(oldValue) || isBranch(newValue)
      if (!structural && !slot.atom?.users?.size && observer.scalar) {
        slot.value = newValue
        if (slot.atom) { slot.atom.version++ }
        observer.scalar(nameString, oldValue, newValue)
        return
      }
      const change: IChange = { type: "update", object: this, name: nameString, oldValue, newValue }
      if (!structural && !slot.atom?.users?.size) {
        slot.value = newValue
        if (slot.atom) { slot.atom.version++ }
        observer.atomic(() => observer.commit(change))
      } else {
        mutate(change, () => { slot.value = newValue }, [slot.atom], structural)
      }
    },
  }
  const field: [PropertyKey, PropertyDescriptor] = [name, schema ? { ...descriptor, configurable: false } : descriptor]
  Object.defineProperty(target, name, descriptor)
}

const computations = new WeakMap<Function, (target: object) => Computation>()

export function decorateComputed(descriptor: PropertyDescriptor): PropertyDescriptor {
  const getter = descriptor.get
  if (!getter) { throw Error("@mx.computed requires a getter") }
  const key = Symbol()
  const resolve = (target: object): Computation => {
    const slot = slotOf(target, key)
    return slot.value ??= new Computation(() => getter.call(target))
  }
  function access(this: object) { return resolve(this).get() }
  computations.set(access, resolve)
  return { ...descriptor, get: access }
}

export function computedFor(target: any, name: string) {
  for (let prototype = target; prototype; prototype = Object.getPrototypeOf(prototype)) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
    if (!descriptor) { continue }
    const resolve = descriptor.get && computations.get(descriptor.get)
    if (resolve) { return resolve(target) }
    break
  }
  return new Computation(() => target[name])
}
