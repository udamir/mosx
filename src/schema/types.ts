import type { FieldMode } from "../reactivity/fields"

export type SchemaVisibility = "public" | "private" | "local"

type ReadonlyKeys<T> = {
  [K in keyof T]-?: (<U>() => U extends { [P in K]: T[P] } ? 1 : 2) extends
    (<U>() => U extends { -readonly [P in K]: T[P] } ? 1 : 2) ? never : K
}[keyof T]

type ReadonlyModel<T> = T extends Map<infer K, infer V> ? ReadonlyMap<K, ReadonlyModel<V>>
  : T extends Set<infer V> ? ReadonlySet<ReadonlyModel<V>>
  : T extends object ? { readonly [K in keyof T]: ReadonlyModel<T[K]> } : T

export const fieldType = Symbol("Mosx schema field type")
export const definitionType = Symbol("Mosx schema definition type")
declare const copiedBaseType: unique symbol

type DeclaredVisibility = SchemaVisibility | "default"
type ResolvedVisibility<V extends DeclaredVisibility, K extends "value" | "computed"> = V extends "default"
  ? K extends "computed" ? "local" : "public"
  : V

type Wire<T> = T extends Date | Uint8Array | ArrayBuffer ? T
  : T extends ReadonlyMap<string | number, infer U> ? Record<string, Wire<U>>
  : T extends ReadonlySet<infer U> ? Wire<U>[] : T extends readonly (infer U)[] ? Wire<U>[]
  : T extends object ? { [K in keyof T]: Wire<T[K]> } : T

export interface SchemaField<T, Model = never, Defaulted extends boolean = false,
  Kind extends "value" | "computed" = "value", Visibility extends DeclaredVisibility = "default",
  Optional extends boolean = false, Projection = Wire<T>, WireOptional extends boolean = false> {
  readonly [fieldType]: {
    value: T; defaulted: Defaulted; kind: Kind; visibility: ResolvedVisibility<Visibility, Kind>;
    optional: Optional; projection: Projection; wireOptional: WireOptional
  }
  default(value: T | (() => T)): SchemaField<T, Model, true, Kind, Visibility, Optional, Projection, WireOptional>
  optional(): SchemaField<T | undefined, Model, Defaulted, Kind, Visibility, true, Projection, WireOptional>
  nullable(): SchemaField<T | null, Model, Defaulted, Kind, Visibility, Optional, Projection | null, WireOptional>
  public(): SchemaField<T, Model, Defaulted, Kind, "public", Optional, Projection, WireOptional>
  private(): SchemaField<T, Model, Defaulted, Kind, "private", Optional, Projection, WireOptional>
  noSync(options?: { observe?: FieldMode }): SchemaField<T, Model, Defaulted, Kind, "local", Optional, Projection, WireOptional>
  override(): SchemaField<T, Model, Defaulted, Kind, Visibility, Optional, Projection, WireOptional>
  computed(selector: (model: ReadonlyModel<Model>) => ReadonlyModel<T>):
    SchemaField<T, Model, false, "computed", Visibility, Optional, Projection, WireOptional>
}

type FieldInfo = {
  value: unknown; defaulted: boolean; kind: "value" | "computed"; visibility: SchemaVisibility;
  optional: boolean; projection: unknown; wireOptional: boolean
}
export type FieldMap = Record<string, { readonly [fieldType]: FieldInfo }>
type Info<F> = F extends { readonly [fieldType]: infer I extends FieldInfo } ? I : never
export type InferFields<F extends FieldMap> = {
  -readonly [K in Extract<keyof F, string> as Info<F[K]>["kind"] extends "computed" ? never : K]: Info<F[K]>["value"]
} & {
  readonly [K in Extract<keyof F, string> as Info<F[K]>["kind"] extends "computed" ? K : never]: ReadonlyModel<Info<F[K]>["value"]>
}

type Init<F extends FieldMap> = {
  [K in Extract<keyof F, string> as Info<F[K]>["kind"] extends "computed" ? never :
    true extends (Info<F[K]>["defaulted"] | Info<F[K]>["optional"]) ? never : K]: Info<F[K]>["value"]
} & {
  [K in Extract<keyof F, string> as Info<F[K]>["kind"] extends "computed" ? never :
    true extends (Info<F[K]>["defaulted"] | Info<F[K]>["optional"]) ? K : never]?: Info<F[K]>["value"]
}

type MayOmit<F> = true extends (Info<F>["optional"] | Info<F>["wireOptional"]) ? true : false
type View<F extends FieldMap> = {
  [K in Extract<keyof F, string> as Info<F[K]>["visibility"] extends "public" ?
    MayOmit<F[K]> extends true ? never : K : never]: Info<F[K]>["projection"]
} & {
  [K in Extract<keyof F, string> as Info<F[K]>["visibility"] extends "local" ? never :
    Info<F[K]>["visibility"] extends "public" ? MayOmit<F[K]> extends true ? K : never : K]?: Info<F[K]>["projection"]
}

export interface SchemaDefinition<Model extends object, Input extends object = Partial<Model>, Output extends object = object,
  Fields extends FieldMap = FieldMap, Private extends boolean = boolean> {
  readonly name: string
  readonly [definitionType]: { model: Model; input: Input; output: Output; fields: Fields; private: Private }
}

export type AnySchema = SchemaDefinition<object, object, object, FieldMap>
export type InferState<D extends AnySchema> = D[typeof definitionType]["model"]
export type InferInput<D extends AnySchema> = D[typeof definitionType]["input"]
export type InferProjection<D extends AnySchema> = D[typeof definitionType]["output"]
export type FieldsOf<D extends AnySchema> = D[typeof definitionType]["fields"]
export type MergeFields<Base extends FieldMap, Extra extends FieldMap> = Omit<Base, keyof Extra> & Extra
export type Definition<F extends FieldMap, P extends boolean = false> =
  SchemaDefinition<InferFields<F>, Init<F>, true extends P ? Partial<View<F>> : View<F>, F, P>
export type LooseDefinition<M extends object> = SchemaDefinition<M, Partial<Omit<M, ReadonlyKeys<M>>>>

export interface SchemaOptions {
  readonly visibility?: "public" | "private"
  readonly override?: readonly string[]
}

type IsPrivate<D extends AnySchema> = D[typeof definitionType]["private"]
type CopiedScope<F> = F extends { [copiedBaseType]: infer P extends boolean } ? P : false
type Scope<O, Base extends boolean = false> = O extends { visibility: "private" } ? true
  : O extends { visibility: "public" } ? false : Base

type Item = AnySchema | { readonly [fieldType]: FieldInfo }
type ItemValue<I extends Item> = I extends AnySchema ? InferState<I> : Info<I>["value"]
type ItemProjection<I extends Item> = I extends AnySchema ? InferProjection<I> : Info<I>["projection"]

export interface StateFieldBuilder<Model = never> {
  any(): SchemaField<unknown, Model>
  json(): SchemaField<JsonValue, Model>
  string(): SchemaField<string, Model>
  number(): SchemaField<number, Model>
  boolean(): SchemaField<boolean, Model>
  object<D extends AnySchema>(definition: D): SchemaField<InferState<D>, Model, false, "value", "default", false, InferProjection<D>, IsPrivate<D>>
  lazy<D extends AnySchema>(resolve: () => D): SchemaField<InferState<D>, Model, false, "value", "default", false, InferProjection<D>, IsPrivate<D>>
  array<I extends Item>(item: I): SchemaField<ItemValue<I>[], Model, true, "value", "default", false, ItemProjection<I>[]>
  map<I extends Item>(item: I): SchemaField<Map<string, ItemValue<I>>, Model, true, "value", "default", false, Record<string, ItemProjection<I>>>
  set<I extends Item>(item: I): SchemaField<Set<ItemValue<I>>, Model, true, "value", "default", false, ItemProjection<I>[]>
  record<I extends Item>(item: I): SchemaField<Record<string, ItemValue<I>>, Model, true, "value", "default", false, Record<string, ItemProjection<I>>>
  copy<D extends AnySchema>(base: D): Omit<FieldsOf<D>, typeof copiedBaseType> & { [copiedBaseType]: IsPrivate<D> }
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export type ModelFields<M extends object> = {
  [K in keyof M]-?: { readonly [fieldType]: FieldInfo & { value: M[K] } }
}

export interface TypedSchema<M extends object> {
  <const F extends FieldMap, const O extends SchemaOptions | undefined = undefined>(name: string,
    fields: (s: StateFieldBuilder<M>) => F & ModelFields<M>, options?: O): Definition<F, Scope<O, CopiedScope<F>>>
  <B extends AnySchema, const F extends FieldMap, const O extends SchemaOptions | undefined = undefined>(name: string, base: B,
    fields: (s: StateFieldBuilder<M>) => F & Omit<ModelFields<M>, keyof InferState<B>>, options?: O):
    Definition<MergeFields<FieldsOf<B>, F>, Scope<O, IsPrivate<B>>>
}

export interface SchemaFactory {
  <const F extends FieldMap, const O extends SchemaOptions | undefined = undefined>(name: string,
    fields: (s: StateFieldBuilder) => F, options?: O): Definition<F, Scope<O, CopiedScope<F>>>
  <B extends AnySchema, const F extends FieldMap, const O extends SchemaOptions | undefined = undefined>(name: string,
    base: B, fields: (s: StateFieldBuilder) => F, options?: O): Definition<MergeFields<FieldsOf<B>, F>, Scope<O, IsPrivate<B>>>
  <M extends object>(name: string, fields: (s: StateFieldBuilder<M>) => ModelFields<M>, options?: SchemaOptions):
    LooseDefinition<M>
  <M extends object>(name: string, base: AnySchema, fields: (s: StateFieldBuilder<M>) => Partial<ModelFields<M>>,
    options?: SchemaOptions): LooseDefinition<M>
  for<M extends object>(): TypedSchema<M>
}
