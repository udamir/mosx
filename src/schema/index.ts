import { Mosx } from "../mosx"
import type { IMetaProperty } from "../mosx"
import { decorateComputed, decorateField } from "../reactivity/fields"
import type { FieldMode } from "../reactivity/fields"
import { enhance, enhanceTyped, isPlain } from "../reactivity/containers"
import { schemaMeta, schemaMetadata } from "./metadata"
import type { SchemaMeta } from "./metadata"
import { captureComputed, equalComputed } from "./projection"
import type { AnySchema, InferInput, InferState, SchemaFactory, SchemaOptions, SchemaVisibility } from "./types"

export type {
  InferInput, InferProjection, InferState, JsonValue, SchemaDefinition, SchemaField, SchemaOptions, StateFieldBuilder,
} from "./types"

const copyMarker = Symbol("Mosx schema base")
const schemaDetails = new WeakMap<object, CompiledSchema>()
const observeModes = new Set(["deep", "ref", "shallow", "struct"])
type ValueKind = "any" | "json" | "string" | "number" | "boolean" | "model" | "array" | "map" | "set" | "record"
type DefinitionRef = () => CompiledSchema
type Selector = (model: object) => unknown

type FieldOptions = {
  visibility?: SchemaVisibility
  observe?: FieldMode
  defaultValue?: unknown
  hasDefault?: boolean
  explicitDefault?: boolean
  optional?: boolean
  nullable?: boolean
  override?: boolean
  selector?: Selector
}

class Field {
  constructor(readonly kind: ValueKind, readonly options: FieldOptions = {}, readonly child?: Field | DefinitionRef) {
    Object.freeze(options)
    Object.freeze(this)
  }
  private with(options: FieldOptions) { return new Field(this.kind, { ...this.options, ...options }, this.child) }
  default(value: unknown) { return this.with({ defaultValue: value, hasDefault: true, explicitDefault: true }) }
  optional() { return this.with({ optional: true }) }
  nullable() { return this.with({ nullable: true }) }
  private audience(visibility: SchemaVisibility, observe?: FieldMode) {
    if (this.options.visibility !== undefined && this.options.visibility !== visibility) {
      throw Error("Conflicting Mosx schema field visibility")
    }
    return this.with(observe === undefined ? { visibility } : { visibility, observe })
  }
  public() { return this.audience("public") }
  private() { return this.audience("private") }
  noSync(options: { observe?: FieldMode } = {}) { return this.audience("local", options.observe) }
  override() { return this.with({ override: true }) }
  computed(selector: Selector) {
    if (typeof selector !== "function" || this.options.selector) { throw Error("Expected one Mosx computed selector") }
    return this.with({ selector })
  }
}

interface CompiledSchema {
  meta: SchemaMeta
  prototype: object
  fields: ReadonlyMap<string, Field>
  initialize: ReadonlyArray<(record: Record<string, unknown>, values: Record<string, unknown>) => void>
}

function details(value: unknown): CompiledSchema {
  const result = value !== null && typeof value === "object" ? schemaDetails.get(value) : undefined
  if (!result) { throw Error("Expected a Mosx schema descriptor") }
  return result
}

function asItem(value: unknown): Field {
  if (value instanceof Field && !value.options.selector && !value.options.visibility && !value.options.hasDefault && !value.options.override) {
    return value
  }
  if (value && typeof value === "object" && schemaDetails.has(value)) { return new Field("model", {}, () => details(value)) }
  throw Error("Expected a Mosx schema or an unmodified collection item field")
}

function collection(kind: ValueKind, item: unknown, defaultValue: () => unknown) {
  return new Field(kind, { hasDefault: true, defaultValue }, asItem(item))
}

const fields = {
  any: () => new Field("any"),
  json: () => new Field("json"),
  string: () => new Field("string"),
  number: () => new Field("number"),
  boolean: () => new Field("boolean"),
  object: (definition: AnySchema) => { const child = details(definition); return new Field("model", {}, () => child) },
  lazy: (resolve: () => AnySchema) => new Field("model", {}, () => details(resolve())),
  array: (item: unknown) => collection("array", item, () => []),
  map: (item: unknown) => collection("map", item, () => new Map()),
  set: (item: unknown) => collection("set", item, () => new Set()),
  record: (item: unknown) => collection("record", item, () => ({})),
}

function matches(field: Field, value: unknown): boolean {
  if (value === null && field.options.nullable) { return true }
  switch (field.kind) {
    case "any": return true
    case "json": return value === null || typeof value === "number" && Number.isFinite(value)
      || typeof value === "string" || typeof value === "boolean" || typeof value === "object" && (Array.isArray(value) || isPlain(value))
    case "model": {
      const expected = (field.child as DefinitionRef)()
      if (value === null || typeof value !== "object") { return false }
      let actual = schemaMetadata(value)
      for (; actual; actual = actual.parents?.()) { if (expected.meta === actual) { return true } }
      return false
    }
    case "array": return Array.isArray(value)
    case "map": return value instanceof Map
    case "set": return value instanceof Set
    case "record": return value !== null && typeof value === "object" && isPlain(value)
    default: return typeof value === field.kind
  }
}

function prepare(field: Field, label: string, positional = false, observe = true): (value: unknown) => unknown {
  const { kind, options } = field
  const json = kind === "json" ? jsonConverter(label) : undefined
  const child = field.child instanceof Field
    ? prepare(field.child, label, kind === "array" || kind === "set", options.observe !== "shallow") : undefined
  const nested = (item: unknown, key?: PropertyKey) => {
    if ((kind === "map" || kind === "record") && typeof key !== "string") { throw Error(`${label} requires string keys`) }
    return child!(item)
  }
  return value => {
    if (value === undefined && options.optional) { return value }
    if (!matches(field, value) || value === undefined || kind === "any" && wireVisibility(field) !== "local" &&
      (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint")) {
      throw Error(`Invalid ${kind} value for ${label}`)
    }
    if (positional && value && typeof value === "object" && Mosx.meta(value).hidden) {
      throw Error(`${label}: private models require a Map or record instead of positional membership`)
    }
    if (!value || typeof value !== "object") { return value }
    if (!observe || options.observe === "ref" || options.observe === "struct") {
      if (kind === "json") { validateJson(value, new Set(), label) }
      return value
    }
    if (child) { return enhanceTyped(value, nested) }
    if (json) { return json(value) }
    return enhance(value, options.observe !== "shallow")
  }
}

function validateJson(value: unknown, seen: Set<object>, label: string) {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
    typeof value === "number" && Number.isFinite(value)) { return }
  if (!value || typeof value !== "object" || seen.has(value) || (!Array.isArray(value) && !isPlain(value))) {
    throw Error(`Expected acyclic JSON at ${label}`)
  }
  seen.add(value)
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") { throw Error(`Expected string keys at ${label}`) }
    if (Object.prototype.propertyIsEnumerable.call(value, key)) {
      validateJson((value as Record<string, unknown>)[key], seen, label)
    }
  }
  seen.delete(value)
}

function jsonConverter(label: string) {
  const active = new Set<object>()
  const convert = (value: unknown, key?: PropertyKey): unknown => {
    if (key !== undefined && typeof key !== "string") { throw Error(`Expected string keys at ${label}`) }
    if (!value || typeof value !== "object") {
      validateJson(value, active, label)
      return value
    }
    if (active.has(value) || (!Array.isArray(value) && !isPlain(value))) {
      throw Error(`Expected acyclic JSON at ${label}`)
    }
    active.add(value)
    try { return enhanceTyped(value, convert) } finally { active.delete(value) }
  }
  return convert
}

function validateComputed(field: Field, value: unknown, label: string) {
  if (value === undefined && field.options.optional) { return }
  if (!matches(field, value) || value === undefined) { throw Error(`Invalid computed result for ${label}`) }
  if (field.kind === "json") { validateJson(value, new Set(), label) }
  if (value === null || !(field.child instanceof Field)) { return }
  const child = field.child
  if (value instanceof Map || value instanceof Set) {
    for (const item of value.values()) { validateComputed(child, item, label) }
  } else {
    for (const item of Object.values(value as object)) { validateComputed(child, item, label) }
  }
}

function wireVisibility(field: Field) {
  return field.options.visibility ?? (field.options.selector ? "local" : "public")
}

function compatible(base: Field, derived: Field): boolean {
  if (base === derived) { return true }
  const before = base.options
  const after = derived.options
  if (base.kind !== derived.kind || !!before.selector !== !!after.selector || (!before.optional && after.optional) || (!before.nullable && after.nullable)) { return false }
  if (base.child instanceof Field && derived.child instanceof Field) { return compatible(base.child, derived.child) }
  if (typeof base.child === "function" && typeof derived.child === "function") { return base.child() === derived.child() }
  return base.child === derived.child
}

function childrenOf(field: Field): SchemaMeta[] {
  if (field.child instanceof Field) { return childrenOf(field.child) }
  return field.child ? [field.child().meta] : []
}

function buildSchema(name: string, baseOrBuild: object | Function, maybeBuild?: Function | SchemaOptions, maybeOptions?: SchemaOptions) {
  if (typeof name !== "string" || name.trim() === "" || /[\uD800-\uDFFF]/u.test(name)) { throw Error("Invalid Mosx schema name") }
  const build = typeof baseOrBuild === "function" ? baseOrBuild : maybeBuild
  if (typeof build !== "function") { throw Error("Expected a Mosx schema field callback") }
  const options = (typeof baseOrBuild === "function" ? maybeBuild : maybeOptions) as SchemaOptions | undefined
  let base = typeof baseOrBuild === "function" ? undefined : details(baseOrBuild)
  let copied: CompiledSchema | undefined
  const builder = {
    ...fields,
    copy(definition: AnySchema) {
      if (base || copied) { throw Error("A Mosx schema accepts one base") }
      copied = details(definition)
      return { ...Object.fromEntries(copied.fields), [copyMarker]: copied }
    },
  }
  const returned: unknown = build(builder)
  if (!returned || typeof returned !== "object" || !isPlain(returned)) { throw Error("Expected a schema field record") }
  if (copied) {
    if ((returned as { [copyMarker]?: CompiledSchema })[copyMarker] !== copied) { throw Error("Spread the result of s.copy()") }
    base = copied
  }
  if (options?.visibility !== undefined && options.visibility !== "private" && options.visibility !== "public") {
    throw Error("Invalid Mosx schema visibility")
  }
  const pendingOverrides = new Set(options?.override)
  const definitions = new Map(base?.fields)
  for (const key of Reflect.ownKeys(returned)) {
    if (key === copyMarker) { continue }
    if (typeof key !== "string" || /^\d+$/.test(key) || key === "constructor" || key === "__proto__" ||
      /[\uD800-\uDFFF]/u.test(key)) { throw Error(`Invalid Mosx schema field ${String(key)}`) }
    const descriptor = Object.getOwnPropertyDescriptor(returned, key)
    const field: unknown = descriptor?.value
    if (!descriptor?.enumerable || !(field instanceof Field)) { throw Error(`Invalid Mosx field descriptor for ${key}`) }
    const inherited = base?.fields.get(key)
    if (inherited === field) { continue }
    const override = pendingOverrides.delete(key) || field.options.override
    if (inherited ? !override || !compatible(inherited, field) : override) {
      throw Error(`Invalid Mosx schema override for ${key}`)
    }
    definitions.set(key, field)
  }
  if (pendingOverrides.size) { throw Error(`Unknown Mosx schema override: ${[...pendingOverrides].join(", ")}`) }

  const prototype = Object.create(Object.prototype) as object
  const props: IMetaProperty[] = []
  const meta: SchemaMeta = {
    type: name, schema: true, props, hidden: options?.visibility === undefined ? !!base?.meta.hidden : options.visibility === "private",
    children: () => [...definitions.values()].filter(field => wireVisibility(field) !== "local").flatMap(childrenOf),
    publicChildren: () => [...definitions.values()].filter(field => wireVisibility(field) === "public").flatMap(childrenOf),
    parents: () => base?.meta,
  }
  Object.defineProperty(prototype, schemaMeta, { value: meta })
  const initialize: CompiledSchema["initialize"][number][] = []
  for (const [key, field] of definitions) {
    const fieldOptions = field.options
    const visibility = wireVisibility(field)
    const tracked = visibility !== "local"
    const label = `${name}.${key}`
    if (fieldOptions.observe !== undefined && (!observeModes.has(fieldOptions.observe) || fieldOptions.selector)) {
      throw Error(`Invalid observation mode for ${label}`)
    }
    if (fieldOptions.selector && fieldOptions.explicitDefault) {
      throw Error(`Computed field ${label} cannot have a default`)
    }
    if (tracked) { props.push(Object.freeze({ key, type: "any", hidden: visibility === "private", getter: !!fieldOptions.selector })) }
    const selector = fieldOptions.selector
    if (selector) {
      const previous = new WeakMap<object, unknown>()
      Object.defineProperty(prototype, key, decorateComputed({ enumerable: true, get(this: object) {
        const value = selector(this)
        if (value && typeof value === "object" && typeof (value as { then?: unknown }).then === "function") {
          throw Error(`Async computed selector for ${label}`)
        }
        validateComputed(field, value, label)
        if (!tracked || !value || typeof value !== "object") { return value }
        const owned = captureComputed(value)
        const old = previous.get(this)
        if (equalComputed(old, owned)) { return old }
        previous.set(this, owned)
        return owned
      } }))
      continue
    }
    const convert = prepare(field, label)
    decorateField(prototype, key, tracked, fieldOptions.observe, { prepare: convert })
    initialize.push((record, values) => {
      if (Object.hasOwn(values, key)) { record[key] = values[key]; return }
      if (fieldOptions.hasDefault) {
        const value = fieldOptions.defaultValue
        if (value && typeof value === "object") { throw Error(`Use a default factory for ${label}`) }
        record[key] = typeof value === "function" ? value() : value
      } else if (fieldOptions.optional) { record[key] = undefined }
      else { throw Error(`Missing required Mosx field ${label}`) }
    })
  }
  Object.freeze(props)
  Object.freeze(meta)
  Object.freeze(prototype)
  const definition = Object.freeze({ name })
  schemaDetails.set(definition, { meta, prototype, fields: definitions, initialize })
  return definition
}

export const schema: SchemaFactory = Object.assign(buildSchema, { for: () => buildSchema }) as SchemaFactory

export function createState<D extends AnySchema>(definition: D,
  ...args: {} extends InferInput<D> ? [values?: InferInput<D>] : [values: InferInput<D>]): InferState<D> {
  const compiled = details(definition)
  const input = args[0] === undefined ? {} : args[0]
  if (input === null || typeof input !== "object" || !isPlain(input)) { throw Error("Expected a Mosx initial value record") }
  for (const key of Reflect.ownKeys(input)) {
    const field = typeof key === "string" ? compiled.fields.get(key) : undefined
    if (!field || field.options.selector) { throw Error(`Invalid initial field ${String(key)} for ${definition.name}`) }
  }
  const record = Mosx.inject(Object.create(compiled.prototype) as Record<string, unknown>)
  for (const start of compiled.initialize) { start(record, input as Record<string, unknown>) }
  return Object.preventExtensions(record) as InferState<D>
}
