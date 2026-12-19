import type { Node } from "./node"
import { containerOf, isPlain } from "../reactivity/containers"
import { Mosx } from "../mosx"
import { setValue } from "./keys"
import { bufferFrom } from "../serializer/buffer"

export type ISnapshot = Record<string, unknown>

export interface ISnapshotParams {
  tags?: string | string[] | ReadonlySet<string> | undefined
  /** @deprecated Pass visibility tags via tags. */
  objTags?: ReadonlySet<string>
  spy?: boolean | undefined
}

const empty: ReadonlySet<string> = new Set()
export function tagSet(tags: ISnapshotParams["tags"]): ReadonlySet<string> {
  if (tags === undefined) { return empty }
  if (typeof tags === "string") { return new Set([tags]) }
  return Array.isArray(tags) ? new Set(tags) : tags
}

export function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  const [small, large] = a.size > b.size ? [b, a] : [a, b]
  for (const key of small) { if (large.has(key)) { return true } }
  return false
}

export function snapshot(target: any, params: ISnapshotParams, root?: Node, sources?: WeakMap<object, Node>): any {
  if (target === null || typeof target !== "object") { return target }
  const tags = tagSet(params.tags)
  const spy = params.spy === true
  const active = new Set()
  function project(value: any, node?: Node, rootTags?: ReadonlySet<string>): any {
    if (value === null || typeof value !== "object") { return value }
    const admin = Mosx.admin(value)
    const container = containerOf(value)
    const raw = container?.raw ?? value
    const map = container?.kind === "map" || !container && raw instanceof Map
    const array = Array.isArray(raw)
    const set = container?.kind === "set" || !container && raw instanceof Set
    if (!admin && !map && !array && !set && !isPlain(raw)) {
      if (raw instanceof Date) { return new Date(raw.getTime()) }
      if (raw instanceof ArrayBuffer) { return raw.slice(0) }
      if (ArrayBuffer.isView(raw)) {
        const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        return Buffer.isBuffer(raw) ? bufferFrom(bytes) : bytes.slice()
      }
    }
    if (active.has(value)) { throw Error("Cannot snapshot cyclic Mosx state") }
    active.add(value)
    try {
      if (admin) {
        const meta = Mosx.meta(value)
        const authorized = spy || intersects(tags, rootTags ?? (meta.schema ? admin.ownTags : admin.tags))
        if (meta.hidden && !authorized) { return undefined }
        const result: ISnapshot = {}
        for (const prop of meta.props ?? []) {
          if (authorized || !prop.hidden) {
            const projected = project(value[prop.key], node?.children?.get(prop.key))
            if (projected !== undefined || !meta.schema) { setValue(result, prop.key, projected) }
          }
        }
        if (node) { sources!.set(result, node) }
        return result
      }
      if (array) {
        const result = raw.slice()
        for (let index = 0; index < result.length; index++) {
          const item = result[index]
          if (item !== null && typeof item === "object") { result[index] = project(item, node?.children?.get(String(index))) }
        }
        if (node) { sources!.set(result, node) }
        return result
      }
      if (set) {
        const result = Array.from(raw, (item, index) => project(item, node?.children?.get(String(index))))
        if (node) { sources!.set(result, node) }
        return result
      }
      const result: ISnapshot = {}
      if (map) {
        for (const [key, item] of raw) {
          const projected = project(item, node?.children?.get(String(key)))
          if (projected !== undefined) { setValue(result, String(key), projected) }
        }
      } else {
        for (const key of Object.keys(raw)) { setValue(result, key, project(raw[key], node?.children?.get(key))) }
      }
      if (node) { sources!.set(result, node) }
      return result
    } finally { active.delete(value) }
  }
  return project(target, root, params.objTags)
}
