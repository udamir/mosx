import { Mosx } from "../mosx"
import type { IMeta } from "../mosx"
import { eachChild, kind } from "../tree/node"
import { schemaMetadata } from "./metadata"
import type { SchemaMeta } from "./metadata"

/** A tracker pins its reachable declarations. Later types can use the codec's literal paths. */
export function schemaCatalog(root: unknown) {
  const schemas = new Map<string, SchemaMeta>()
  const publicSchemas = new Map<string, IMeta>()
  let includesBuilder = false
  const seen = new Set<object>()
  const include = (meta: SchemaMeta, visible: boolean) => {
    includesBuilder = true
    const prior = schemas.get(meta.type)
    if (prior && prior !== meta) { throw Error(`Duplicate Mosx schema name ${meta.type}`) }
    if (!prior) {
      schemas.set(meta.type, meta)
      for (const child of meta.children()) { include(child, false) }
    }
    if (visible && !meta.hidden && !publicSchemas.has(meta.type)) {
      publicSchemas.set(meta.type, meta)
      for (const child of meta.publicChildren()) { include(child, true) }
    }
  }
  const visit = (value: unknown, visible: boolean) => {
    if (!value || typeof value !== "object" || seen.has(value)) { return }
    const type = kind(value)
    if (!type) { return }
    seen.add(value)
    const meta = type === "model" ? Mosx.meta(value) : undefined
    const builder = type === "model" ? schemaMetadata(value) : undefined
    const exposed = visible && !meta?.hidden
    if (builder) { include(builder, exposed) }
    else if (meta && exposed) {
      const name = value.constructor.name
      const previous = publicSchemas.get(name)
      if (previous?.schema) { throw Error(`Duplicate Mosx schema name ${name}`) }
      if (!previous) { publicSchemas.set(name, meta) }
    }
    const gated = meta?.props?.some(prop => prop.hidden) ? new Set(meta.props.filter(prop => prop.hidden).map(prop => prop.key)) : undefined
    eachChild(value, type, (child, key) => visit(child, exposed && !gated?.has(String(key))))
  }
  visit(root, true)
  for (const [name, meta] of publicSchemas) {
    if (!meta.schema && schemas.has(name)) { throw Error(`Duplicate Mosx schema name ${name}`) }
  }
  return { schemas, publicSchemas, includesBuilder }
}
