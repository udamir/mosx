import { Atom, batch, isCollecting } from "./computation"
import { mutate } from "./mutation"

type Container = {
  kind: "array" | "object" | "map" | "set",
  raw: any,
}
type Convert = (value: any, key?: PropertyKey) => any
const typedContainers = new WeakMap<object, Convert>()
const containers = new WeakMap<object, Container>()
export const containerOf = (value: unknown): Container | undefined =>
  value !== null && typeof value === "object" ? containers.get(value) : undefined
export const isBranch = (value: unknown): value is object => value !== null && typeof value === "object"
export const isPlain = (value: object) => {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
const own = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key)
const MAX_ARRAY_LENGTH = 2 ** 32 - 1
const arrayIndex = (key: PropertyKey) => {
  if (typeof key !== "string" || key === "") { return -1 }
  const n = Number(key)
  return Number.isInteger(n) && n >= 0 && n < MAX_ARRAY_LENGTH && String(n) === key ? n : -1
}
function asIndex(value: any, length: number) {
  const n = Math.trunc(Number(value)) || 0
  return n < 0 ? Math.max(length + n, 0) : Math.min(n, length)
}

const arrayMethods = new Set<PropertyKey>(["splice", "push", "unshift", "pop", "shift",
  "replace", "clear", "remove", "sort", "reverse", "fill", "copyWithin"])

function reactiveArray(input: any[], convert: Convert, memo: WeakMap<object, any>) {
  const raw: any[] = new Array(input.length)
  const atom = new Atom()
  let methods: Map<PropertyKey, any> | undefined
  const wrapped = new Proxy(raw, {
    get(target, key, receiver) {
      atom.read()
      if (arrayMethods.has(key)) { return (methods ??= createMethods()).get(key) }
      return Reflect.get(target, key, receiver)
    },
    set(target, key, value) {
      const index = arrayIndex(key)
      if (key === "length") {
        const length = Number(value)
        if (!Number.isInteger(length) || length < 0 || length > MAX_ARRAY_LENGTH) { throw new RangeError("Invalid array length") }
        if (length < raw.length) { splice(length, raw.length - length, []) }
        else if (length > raw.length) { splice(raw.length, 0, Array(length - raw.length).fill(undefined)) }
        return true
      }
      if (index < 0) { return Reflect.set(target, key, value) }
      if (index >= raw.length) {
        const added = Array(index - raw.length).fill(undefined)
        added.push(value)
        splice(raw.length, 0, added)
      } else {
        const oldValue = raw[index]
        if (Object.is(oldValue, value)) { return true }
        const newValue = convert(value)
        mutate({ type: "update", object: wrapped, index, oldValue, newValue },
          () => { raw[index] = newValue }, [atom], isBranch(oldValue) || isBranch(newValue))
      }
      return true
    },
    deleteProperty(_target, key) {
      const index = arrayIndex(key)
      if (index >= 0 && index < raw.length) { wrapped[index] = undefined; return true }
      return Reflect.deleteProperty(raw, key)
    },
    defineProperty(_target, key, descriptor) {
      if (key === "length" || arrayIndex(key) >= 0) {
        throw Error("Use array assignment or splice to change reactive indices")
      }
      return Reflect.defineProperty(raw, key, descriptor)
    },
  })
  function splice(index: number, count: number, values: any[]): any[] {
    if (!count && !values.length) { return [] }
    const added = values.map(value => convert(value))
    const removed = raw.slice(index, index + count)
    mutate({ type: "splice", object: wrapped, index, added, removed, addedCount: added.length, removedCount: count },
      () => {
        if (added.length < 10000) { raw.splice(index, count, ...added); return }
        const tail = raw.slice(index + count)
        raw.length = index
        for (const value of added) { raw.push(value) }
        for (const value of tail) { raw.push(value) }
      }, [atom], true)
    return removed
  }
  function createMethods() {
    const methods = new Map<PropertyKey, any>()
    methods.set("splice", (...args: any[]) => {
      if (!args.length) { return [] }
      const index = asIndex(args[0], raw.length)
      const count = args.length === 1 ? raw.length - index
        : Math.min(Math.max(Math.trunc(Number(args[1])) || 0, 0), raw.length - index)
      return splice(index, count, args.slice(2))
    })
    methods.set("push", (...items: any[]) => { splice(raw.length, 0, items); return raw.length })
    methods.set("unshift", (...items: any[]) => { splice(0, 0, items); return raw.length })
    methods.set("pop", () => raw.length ? splice(raw.length - 1, 1, [])[0] : undefined)
    methods.set("shift", () => raw.length ? splice(0, 1, [])[0] : undefined)
    methods.set("replace", (items: any[]) => splice(0, raw.length, Array.from(items)))
    methods.set("clear", () => splice(0, raw.length, []))
    methods.set("remove", (value: any) => {
      const index = raw.indexOf(value)
      return index >= 0 && (splice(index, 1, []), true)
    })
    methods.set("sort", (compare?: (a: any, b: any) => number) => raw.slice().sort(compare))
    methods.set("reverse", () => raw.slice().reverse())
    methods.set("fill", (...args: Parameters<any[]["fill"]>) => { splice(0, raw.length, raw.slice().fill(...args)); return wrapped })
    methods.set("copyWithin", (...args: Parameters<any[]["copyWithin"]>) => {
      splice(0, raw.length, raw.slice().copyWithin(...args)); return wrapped
    })
    return methods
  }
  memo.set(input, wrapped)
  containers.set(wrapped, { kind: "array", raw })
  for (let i = 0; i < input.length; i++) { raw[i] = convert(input[i]) }
  return wrapped
}

function reactiveObject(input: object, convert: Convert, memo: WeakMap<object, any>) {
  const raw = Object.create(Object.getPrototypeOf(input))
  const keys = new Map<PropertyKey, Atom>()
  const shape = new Atom()
  const atom = (key: PropertyKey) => {
    if (!isCollecting()) { return }
    let source = keys.get(key)
    if (!source) { keys.set(key, source = new Atom(() => { keys.delete(key) })) }
    source.read()
  }
  const wrapped: Record<PropertyKey, any> = new Proxy(raw, {
    get(target, key, receiver) { atom(key); return Reflect.get(target, key, receiver) },
    has(target, key) { atom(key); return Reflect.has(target, key) },
    ownKeys(target) { shape.read(); return Reflect.ownKeys(target) },
    set(_target, key, value) {
      const exists = own(raw, key)
      const oldValue = exists ? raw[key] : undefined
      if (exists && Object.is(oldValue, value)) { return true }
      const newValue = convert(value, key)
      mutate({ type: exists ? "update" : "add", object: wrapped, name: key, oldValue, newValue },
        () => { Object.defineProperty(raw, key, { value: newValue, configurable: true, enumerable: true, writable: true }) },
        [keys.get(key), exists ? undefined : shape], !exists || isBranch(oldValue) || isBranch(newValue))
      return true
    },
    deleteProperty(_target, key) {
      if (!own(raw, key)) { return true }
      mutate({ type: "remove", object: wrapped, name: key, oldValue: raw[key] },
        () => { Reflect.deleteProperty(raw, key) }, [keys.get(key), shape], true)
      return true
    },
    defineProperty(_target, key, descriptor) {
      if (!("value" in descriptor) || descriptor.configurable !== true ||
          descriptor.enumerable !== true || descriptor.writable !== true) {
        throw Error("Reactive objects require writable, enumerable data properties")
      }
      return Reflect.set(wrapped, key, descriptor.value)
    },
    preventExtensions() { return false },
    setPrototypeOf() { return false },
  })
  memo.set(input, wrapped)
  containers.set(wrapped, { kind: "object", raw })
  for (const key of Reflect.ownKeys(input)) {
    if (!Object.prototype.propertyIsEnumerable.call(input, key)) { continue }
    Object.defineProperty(raw, key, {
      value: convert((input as any)[key], key), enumerable: true, configurable: true, writable: true,
    })
  }
  return wrapped
}

function reactiveMap(input: Map<any, any>, convert: Convert, memo: WeakMap<object, any>) {
  const raw = new Map()
  const keys = new Map<any, Atom>()
  const presence = new Map<any, Atom>()
  const shape = new Atom()
  const values = new Atom()
  const track = (table: Map<any, Atom>, key: any) => {
    if (!isCollecting()) { return }
    let atom = table.get(key)
    if (!atom) { table.set(key, atom = new Atom(() => { table.delete(key) })) }
    atom.read()
  }
  const methods = new Map<PropertyKey, any>()
  const wrapped = new Proxy(raw, {
    get(target, key) {
      if (key === "size") { shape.read(); return raw.size }
      return methods.get(key) ?? Reflect.get(target, key, target)
    },
  })
  methods.set("get", (key: any) => { track(keys, key); return raw.get(key) })
  methods.set("has", (key: any) => { track(presence, key); return raw.has(key) })
  methods.set("set", (key: any, value: any) => {
    const exists = raw.has(key)
    const oldValue = raw.get(key)
    if (exists && Object.is(oldValue, value)) { return wrapped }
    const newValue = convert(value, key)
    mutate({ type: exists ? "update" : "add", name: key, object: wrapped, oldValue, newValue },
      () => { raw.set(key, newValue) },
      [keys.get(key), values, exists ? undefined : presence.get(key), exists ? undefined : shape],
      !exists || isBranch(oldValue) || isBranch(newValue))
    return wrapped
  })
  const remove = (key: any) => {
    if (!raw.has(key)) { return false }
    mutate({ type: "delete", name: key, object: wrapped, oldValue: raw.get(key) },
      () => { raw.delete(key) }, [keys.get(key), presence.get(key), shape, values], true)
    return true
  }
  methods.set("delete", remove)
  methods.set("clear", () => batch(() => { for (const key of [...raw.keys()]) { remove(key) } }))
  methods.set("keys", () => { shape.read(); return raw.keys() })
  methods.set("values", () => { values.read(); return raw.values() })
  methods.set("entries", () => { values.read(); return raw.entries() })
  methods.set(Symbol.iterator, methods.get("entries"))
  methods.set("forEach", (fn: Function, receiver?: any) => {
    values.read()
    raw.forEach((value, key) => fn.call(receiver, value, key, wrapped))
  })
  memo.set(input, wrapped)
  containers.set(wrapped, { kind: "map", raw })
  for (const [key, value] of input) { raw.set(key, convert(value, key)) }
  return wrapped
}

function reactiveSet(input: Set<any>, convert: Convert, memo: WeakMap<object, any>) {
  const raw = new Set()
  const atom = new Atom()
  const converted = new WeakMap<object, any>()
  const canonical = (value: any) => isBranch(value) ? converted.get(value) ?? value : value
  const methods = new Map<PropertyKey, any>()
  const wrapped = new Proxy(raw, {
    get(target, key) {
      atom.read()
      if (key === "size") { return raw.size }
      return methods.get(key) ?? Reflect.get(target, key, target)
    },
  })
  methods.set("add", (value: any) => {
    if (raw.has(canonical(value))) { return wrapped }
    const newValue = convert(value)
    mutate({ type: "splice", object: wrapped, index: raw.size, added: [newValue], removed: [],
      addedCount: 1, removedCount: 0 }, () => {
      if (isBranch(value)) { converted.set(value, newValue) }
      raw.add(newValue)
    }, [atom], true)
    return wrapped
  })
  methods.set("has", (value: any) => raw.has(canonical(value)))
  methods.set("delete", (value: any) => {
    const oldValue = canonical(value)
    if (!raw.has(oldValue)) { return false }
    const index = [...raw].indexOf(oldValue)
    mutate({ type: "splice", object: wrapped, index: index < 0 ? [...raw].findIndex(item => Object.is(item, oldValue)) : index,
      added: [], removed: [oldValue], addedCount: 0, removedCount: 1 }, () => { raw.delete(oldValue) }, [atom], true)
    return true
  })
  methods.set("clear", () => batch(() => { for (const value of [...raw]) { methods.get("delete")(value) } }))
  for (const key of ["keys", "values", "entries"] as const) { methods.set(key, raw[key].bind(raw)) }
  methods.set(Symbol.iterator, methods.get("values"))
  methods.set("forEach", (fn: Function, receiver?: any) => {
    raw.forEach(value => fn.call(receiver, value, value, wrapped))
  })
  memo.set(input, wrapped)
  containers.set(wrapped, { kind: "set", raw })
  for (const value of input) {
    const newValue = convert(value)
    if (isBranch(value)) { converted.set(value, newValue) }
    raw.add(newValue)
  }
  return wrapped
}

export function enhance(value: any, deep = true, memo = new WeakMap<object, any>()): any {
  if (!isBranch(value) || containers.has(value)) { return value }
  const existing = memo.get(value)
  if (existing) { return existing }
  const convert = deep ? (child: any) => isBranch(child) ? enhance(child, true, memo) : child : (child: any) => child
  if (Array.isArray(value)) { return reactiveArray(value, convert, memo) }
  if (value instanceof Map) { return reactiveMap(value, convert, memo) }
  if (value instanceof Set) { return reactiveSet(value, convert, memo) }
  if (isPlain(value)) { return reactiveObject(value, convert, memo) }
  return value
}

/** @internal Use the normal reactive containers with a schema-aware insertion converter. */
export function enhanceTyped(value: object, convert: Convert): object {
  if (typedContainers.get(value) === convert) { return value }
  const memo = new WeakMap<object, any>()
  const wrapped = Array.isArray(value) ? reactiveArray(value, convert, memo)
    : value instanceof Map ? reactiveMap(value, convert, memo)
    : value instanceof Set ? reactiveSet(value, convert, memo)
    : reactiveObject(value, convert, memo)
  typedContainers.set(wrapped, convert)
  return wrapped
}
