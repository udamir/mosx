import type { PatchLocation } from "patchpack"
import { Mosx } from "../mosx"
import type { IMetaProperty } from "../mosx"
import { containerOf } from "../reactivity/containers"
import type { ITreeNode } from "../tracker/types"

export type Kind = "model" | "object" | "array" | "map" | "set"

export interface Node extends ITreeNode {
  value: object
  parent: Node | undefined
  kind: Kind
  gated: boolean
  properties?: Map<string, IMetaProperty> | undefined
  children?: Map<PropertyKey, Node>
  /** The token has no reference back to its encoder or view. */
  locationOwner?: object
  location?: PatchLocation
  locations?: WeakMap<object, PatchLocation>
}

export function kind(value: any): Kind | undefined {
  if (!value || typeof value !== "object") { return }
  return Mosx.admin(value) ? "model" : containerOf(value)?.kind
}

export function edgeName(kind: Kind, key: PropertyKey): string {
  if (kind === "map" && typeof key !== "string" && (typeof key !== "number" || !Number.isFinite(key))) {
    throw Error("Tracked Map keys must be strings or finite numbers")
  }
  return String(key)
}

export function eachChild(value: any, type: Kind, visit: (value: any, key: PropertyKey) => void) {
  const raw = containerOf(value)?.raw
  if (type === "model") {
    for (const prop of Mosx.meta(value).props ?? []) { if (!prop.getter) { visit(value[prop.key], prop.key) } }
  } else if (type === "map") {
    for (const [key, child] of raw as Map<any, any>) { visit(child, key) }
  } else if (type === "set") {
    let index = 0
    for (const child of raw as Set<any>) { visit(child, String(index++)) }
  } else if (type === "array") {
    for (let i = 0; i < raw.length; i++) {
      const child = raw[i]
      if (child !== null && typeof child === "object") { visit(child, String(i)) }
    }
  } else {
    for (const key of Object.keys(raw)) { visit(raw[key], key) }
  }
}
