import { Mosx } from "../mosx"
import { isPlain } from "../reactivity/containers"
import { setValue } from "../tree/keys"

/** A computed publication owns a frozen value and observes every leaf it copies. */
export function captureComputed(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
      throw Error("Unsupported replicated computed value")
    }
    return value
  }
  if (seen.has(value)) { throw Error("Cyclic replicated computed value") }
  if (Mosx.admin(value) || !(Array.isArray(value) || value instanceof Map || value instanceof Set || isPlain(value))) {
    throw Error("Replicated computed fields require scalars or plain value collections")
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) { return Object.freeze(Array.from(value, item => captureComputed(item, seen))) }
    const result = value instanceof Map ? new Map<string, unknown>() : value instanceof Set ? new Set<unknown>() : {}
    if (result instanceof Map && value instanceof Map) {
      for (const [key, item] of value) {
        if (typeof key !== "string") { throw Error("Computed Maps require string keys") }
        result.set(key, captureComputed(item, seen))
      }
    } else if (result instanceof Set && value instanceof Set) {
      for (const item of value) { result.add(captureComputed(item, seen)) }
    } else {
      for (const key of Object.keys(value)) {
        setValue(result as Record<string, unknown>, key, captureComputed((value as Record<string, unknown>)[key], seen))
      }
    }
    return result instanceof Map || result instanceof Set ? readonlyCollection(result) : Object.freeze(result)
  } finally { seen.delete(value) }
}

function readonlyCollection(value: Map<string, unknown> | Set<unknown>): object {
  const immutable = () => { throw Error("Computed collections are read-only") }
  const wrapped = new Proxy(Object.freeze(value), {
    get(target, key, receiver) {
      if (key === "set" || key === "add" || key === "delete" || key === "clear") { return immutable }
      if (key === "forEach") {
        return (callback: (item: unknown, key: unknown, collection: object) => void, thisArg?: unknown) => {
          target.forEach((item, index) => callback.call(thisArg, item, index, wrapped))
        }
      }
      const property: unknown = Reflect.get(target, key, key === "size" ? target : receiver)
      return typeof property === "function" && key !== "valueOf" && key !== "constructor" ? property.bind(target) : property
    },
  })
  return wrapped
}

export function equalComputed(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) { return true }
  if (!left || !right || typeof left !== "object" || typeof right !== "object") { return false }
  if (left instanceof Map && right instanceof Map) {
    if (left.size !== right.size) { return false }
    const entries = [...right]
    return [...left].every(([key, value], index) => {
      const entry = entries[index]!
      return key === entry[0] && equalComputed(value, entry[1])
    })
  }
  if (left instanceof Set && right instanceof Set) {
    if (left.size !== right.size) { return false }
    const values = [...right]
    return [...left].every((item, index) => equalComputed(item, values[index]))
  }
  if (Array.isArray(left) !== Array.isArray(right) || (!Array.isArray(left) && (!isPlain(left) || !isPlain(right)))) { return false }
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  const otherKeys = Object.keys(b)
  return keys.length === otherKeys.length && keys.every((key, index) => key === otherKeys[index] && equalComputed(a[key], b[key]))
}
