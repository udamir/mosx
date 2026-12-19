import { expect, test } from "vite-plus/test"
import { applyDecodedPatches, PatchDecoder } from "patchpack"
import { createState, LightSerializer, Mosx, mx, schema, SchemaSerializer } from "../src/index"
import type { IMosxPatchParams, IReversibleJsonPatch, SchemaDefinition } from "../src/index"

function connect(root: object, options: IMosxPatchParams = {}) {
  const tracker = Mosx.createTracker(root)
  const decoder = new PatchDecoder()
  const patches: IReversibleJsonPatch[] = []
  const bytes: Buffer[] = []
  let replica: unknown
  tracker.onPatch(patch => {
    if (!patch.encoded) { throw Error("Missing frame") }
    bytes.push(patch.encoded)
    const decoded = decoder.decode(patch.encoded)
    patches.push(...decoded)
    applyDecodedPatches(replica, decoded)
  }, options)
  const initial = tracker.snapshot(options) as Buffer
  replica = decoder.decodeState(initial)
  return { initial, replica: () => replica, patches, bytes }
}

test("strict inline computed chains use local inputs and synchronize only changed outputs", () => {
  interface Player {
    id: string
    x: number
    hp: number
    shield: number
    readonly isCritical: boolean
    readonly healthBar: number
    readonly exactHealth: number
  }
  const Player = schema.for<Player>()("ComputedPlayer", s => ({
    id: s.string(), x: s.number().default(0), hp: s.number().default(60).noSync(), shield: s.number().default(20).noSync(),
    isCritical: s.boolean().public().computed(p => p.healthBar <= 2),
    healthBar: s.number().public().computed(p => Math.ceil(p.exactHealth / 10)),
    exactHealth: s.number().computed(p => p.hp + p.shield),
  }))
  if (false) {
    // @ts-expect-error Required id must survive the explicit model type.
    createState(Player)
    // @ts-expect-error Computed fields are not initialization inputs.
    createState(Player, { id: "p1", healthBar: 1 })
  }
  const player = createState(Player, { id: "p1" })
  const tracker = Mosx.createTracker(player, { serializer: SchemaSerializer })
  const view = connect(player)
  expect(view.replica()).toEqual({ id: "p1", x: 0, healthBar: 8, isCritical: false })
  player.x = 5
  player.shield = 10
  player.hp = 59
  expect(view.patches.map(patch => patch.path)).toEqual(["/x", "/healthBar"])
  player.hp = 10
  expect(view.replica()).toEqual({ id: "p1", x: 5, healthBar: 2, isCritical: true })
  expect(new PatchDecoder().decodeState(tracker.snapshot({ spy: true }) as Buffer)).toEqual(view.replica())
  for (const key of ["exactHealth", "shield", "hp"]) { expect(view.initial.includes(key)).toBe(false) }
  tracker.dispose()
})

test("copy and positional inheritance retain defaults, visibility, and stable field order", () => {
  const Actor = schema("BuilderActor", s => ({
    hp: s.number().default(100), secretBuilderToken: s.string().default("secret").private(),
  }))
  interface Boss { hp: number; secretBuilderToken: string; armor: number; readonly threat: number }
  const Positional = schema.for<Boss>()("Boss", Actor, s => ({
    hp: s.number().default(250).override(), armor: s.number().default(20),
    threat: s.number().public().computed(boss => boss.hp + boss.armor),
  }))
  const Copy = schema.for<Boss>()("Boss", s => ({
    ...s.copy(Actor), hp: s.number().default(250).override(), armor: s.number().default(20),
    threat: s.number().public().computed(boss => boss.hp + boss.armor),
  }))
  const first = createState(Positional)
  const second = createState(Copy)
  for (const boss of [first, second]) { Mosx.addTag(boss, "owner") }
  const one = Mosx.createTracker(first, { serializer: SchemaSerializer })
  const two = Mosx.createTracker(second, { serializer: SchemaSerializer })
  expect(one.snapshot()).toEqual(two.snapshot())
  const publicView = connect(first)
  const owner = connect(first, { tags: ["owner"], reversible: true })
  expect(owner.replica()).toEqual({ hp: 250, armor: 20, threat: 270, secretBuilderToken: "secret" })
  expect(publicView.initial.includes("secretBuilderToken")).toBe(false)
  Mosx.deleteTag(first, "owner")
  expect(owner.replica()).toEqual(publicView.replica())
  Mosx.addTag(first, "owner")
  expect(owner.replica()).toHaveProperty("secretBuilderToken", "secret")
  expect(() => schema("Ignored", s => { s.copy(Actor); return {} })).toThrow(/Spread/)
  expect(() => schema("Two", s => ({ ...s.copy(Actor), ...s.copy(Actor) }))).toThrow(/one base/)
  expect(() => schema("Conflict", Actor, s => ({ hp: s.string().override() }))).toThrow(/override/)
  expect(() => schema("Conflict", Actor, s => ({ hp: s.number() }))).toThrow(/override/)
  one.dispose()
  two.dispose()
})

test("mixed model trees replay optional fields, late models, and escaped keys", () => {
  @mx.Object
  class Legacy { @mx n = 0 }
  const Child = schema("BuilderChild", s => ({ n: s.number().default(0) }))
  const Root = schema("MixedRoot", s => ({ title: s.string().optional(), children: s.map(Child), legacy: s.any() }))
  const state = createState(Root, { legacy: new Legacy() })
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const view = connect(state)
  state.title = "abc"
  state.title = undefined
  const child = createState(Child)
  state.children.set("/escape~", child)
  child.n = 6
  expect(() => state.children.set("elsewhere", child)).toThrow(/cannot appear twice/)
  state.children.delete("/escape~")
  state.children.set("", child)
  const Late = schema("LateChild", s => ({ v: s.boolean().default(true) }))
  state.legacy = createState(Late)
  expect(view.replica()).toEqual({ children: { "": { n: 6 } }, legacy: { v: true } })
  expect(view.patches.slice(0, 2)).toEqual([{ op: "add", path: "/title", value: "abc" }, { op: "remove", path: "/title" }])
  expect(new PatchDecoder().decodeState(tracker.snapshot() as Buffer)).toEqual(view.replica())
  tracker.dispose()
  const raw = Mosx.createTracker(state)
  const patches: unknown[] = []
  raw.onPatch(patch => patches.push(patch))
  state.title = "abc"
  state.title = undefined
  expect(JSON.parse(JSON.stringify(patches))).toEqual([{ op: "add", path: "/title", value: "abc" }, { op: "remove", path: "/title" }])
  raw.dispose()
})

test("computed mutable aliases publish immutable, equality-checked results", () => {
  interface View { counters: Record<string, number>; readonly result: Readonly<Record<string, number>> }
  const View = schema.for<View>()("MutableAlias", s => ({
    counters: s.record(s.number()).default(() => ({ a: 1 })).noSync(),
    result: s.record(s.number()).public().computed(state => state.counters),
  }))
  const state = createState(View)
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const first = connect(state)
  tracker.onPatch(patch => { if (patch.encoded) { patch.encoded.fill(0) } })
  const second = connect(state)
  state.counters.a = 2
  state.counters = { a: 2 }
  expect(first.patches).toHaveLength(1)
  expect(first.replica()).toEqual({ result: { a: 2 } })
  expect(second.replica()).toEqual(first.replica())
  expect(() => Object.assign(state.result, { a: 3 })).toThrow()
  tracker.dispose()
})

test("validates runtime writes and keeps private positional models out of client-visible membership", () => {
  const Private = schema("BuilderHiddenName", s => ({ marker: s.number().default(42) }), { visibility: "private" })
  const Root = schema("ValidationRoot", s => ({ rows: s.array(Private), map: s.map(Private), scores: s.set(s.number()), n: s.number() }))
  expect(() => Reflect.apply(createState, null, [Root, { n: undefined }])).toThrow(/Invalid number/)
  const root = createState(Root, { n: 1 })
  expect(() => Reflect.set(root, "n", "bad")).toThrow(/Invalid/)
  expect(() => Reflect.apply(root.scores.add, root.scores, ["bad"])).toThrow(/Invalid/)
  expect(() => root.rows.push(createState(Private))).toThrow(/positional membership/)
  expect(() => Reflect.apply(root.map.set, root.map, [5, createState(Private)])).toThrow(/string keys/)
  const item = createState(Private)
  Mosx.addTag(item, "owner")
  root.map.set("hidden", item)
  const tracker = Mosx.createTracker(root, { serializer: SchemaSerializer })
  const publicView = connect(root)
  expect(publicView.replica()).toEqual({ rows: [], map: {}, scores: [], n: 1 })
  expect(publicView.initial.includes("BuilderHiddenName")).toBe(false)
  expect(connect(root, { tags: ["owner"] }).replica()).toHaveProperty("map.hidden.marker", 42)
  tracker.dispose()
})

test("LightSerializer uses declared layout for builder paths", () => {
  const Root = schema("BuilderLight", s => ({ n: s.number().default(0) }))
  const root = createState(Root)
  const tracker = Mosx.createTracker(root, { serializer: LightSerializer })
  const light = tracker.serializer!
  expect(light.decodeSnapshot(tracker.snapshot() as Buffer)).toEqual({ n: 0 })
  const patches: unknown[] = []
  tracker.onPatch(patch => { if (patch.encoded) { patches.push(light.decodePatch(patch.encoded)) } })
  root.n = 4
  expect(patches).toEqual([{ op: "replace", path: "/n", value: 4 }])
  tracker.dispose()
})

test("a data-dependent computed cycle or thrown selector can recover without a new view", () => {
  interface Model { mode: number; n: number; readonly left: number; readonly right: number }
  const Model = schema.for<Model>()("RecoverableComputed", s => ({
    mode: s.number().default(0).noSync(), n: s.number().default(1).noSync(),
    left: s.number().public().computed(p => {
      if (p.mode === 2) { throw Error("bad input") }
      return p.mode === 1 ? p.right : p.n
    }),
    right: s.number().public().computed(p => p.left + 1),
  }))
  const state = createState(Model)
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const view = connect(state)
  expect(() => { state.mode = 1 }).toThrow(/cycle/)
  expect(view.replica()).toEqual({ left: 1, right: 2 })
  expect(() => tracker.snapshot()).toThrow(/cycle/)
  state.mode = 0
  expect(() => { state.mode = 2 }).toThrow(/bad input/)
  state.mode = 0
  state.n = 4
  expect(view.replica()).toEqual({ left: 4, right: 5 })
  expect(new PatchDecoder().decodeState(tracker.snapshot() as Buffer)).toEqual(view.replica())
  tracker.dispose()
})

test("recursive children allow valid trees and reject physical cycles", () => {
  interface Branch { label: string; next: Branch | undefined }
  const Branch: SchemaDefinition<Branch, { label: string; next?: Branch }> = schema.for<Branch>()("RecursiveBranch", s => ({
    label: s.string(), next: s.lazy(() => Branch).optional(),
  }))
  const root = createState(Branch, { label: "root", next: createState(Branch, { label: "leaf" }) })
  const tracker = Mosx.createTracker(root, { serializer: SchemaSerializer })
  const view = connect(root)
  expect(() => { root.next!.next = root }).toThrow(/cannot appear twice/)
  root.next = createState(Branch, { label: "replacement" })
  expect(view.replica()).toEqual({ label: "root", next: { label: "replacement" } })
  tracker.dispose()
})

test("computed Maps and Sets are deeply read-only and preserve iteration order", () => {
  interface Model { values: Map<string, number>; readonly derived: ReadonlyMap<string, number> }
  const Model = schema.for<Model>()("ComputedMap", s => ({
    values: s.map(s.number()).noSync(),
    derived: s.map(s.number()).public().computed(p => p.values),
  }))
  const state = createState(Model, { values: new Map([["a", 1], ["b", 2]]) })
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const view = connect(state)
  expect(() => Reflect.apply((state.derived as Map<string, number>).set, state.derived, ["a", 99])).toThrow(/read-only/)
  state.derived.forEach((_value, _key, collection) => expect(collection).toBe(state.derived))
  state.values.set("a", 3)
  expect(view.replica()).toEqual({ derived: { a: 3, b: 2 } })
  state.values = new Map([["b", 2], ["a", 3]])
  expect([...state.derived.keys()]).toEqual(["b", "a"])
  tracker.dispose()
})

test("bindings distinguish optional, nullable, and nested projected types", () => {
  const Hidden = schema("HiddenProjection", s => ({ x: s.number().default(1) }), { visibility: "private" })
  const Copy = schema("HiddenCopy", s => ({ ...s.copy(Hidden) }))
  const Model = schema("ProjectionRoot", s => ({
    hidden: s.object(Copy).default(() => createState(Copy)),
    title: s.string().nullable().optional(),
    settings: s.record(s.json()),
  }))
  const projected: import("../src/index").InferProjection<typeof Model> = { settings: {} }
  expect(projected).not.toHaveProperty("hidden")
  const state = createState(Model)
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const view = connect(state)
  state.title = null
  expect(view.replica()).toEqual({ settings: {}, title: null })
  state.title = undefined
  state.settings.current = { tag: "valid" }
  expect(() => Reflect.set(state.settings.current as object, "tag", Symbol("invalid"))).toThrow(/JSON/)
  expect(view.replica()).toEqual({ settings: { current: { tag: "valid" } } })
  expect(() => Reflect.apply(createState, null, [Model, null])).toThrow(/initial value record/)
  tracker.dispose()
})

test("nested privacy requires both authorized gates and omits private layout names in mixed sessions", () => {
  @mx.Object.private
  class LegacyHiddenAudit { @mx legacySecretAudit = 31 }
  const Child = schema("BuilderNestedSecretAudit", s => ({ extraSecretAudit: s.number().default(7) }), { visibility: "private" })
  const Root = schema("NestedPrivacyRoot", s => ({ items: s.map(Child).private(), legacy: s.any() }))
  const legacy = new LegacyHiddenAudit()
  Mosx.addTag(legacy, "owner")
  const state = createState(Root, { legacy })
  Mosx.addTag(state, "team")
  const child = createState(Child)
  Mosx.addTag(child, "owner")
  state.items.set("id", child)
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const publicView = connect(state)
  for (const name of ["BuilderNestedSecretAudit", "extraSecretAudit", "LegacyHiddenAudit", "legacySecretAudit"]) {
    expect(publicView.initial.includes(name)).toBe(false)
  }
  const team = connect(state, { tags: ["team"] })
  const owner = connect(state, { tags: ["owner", "team"] })
  expect(publicView.replica()).toEqual({})
  expect(team.replica()).toEqual({ items: {}, legacy: { legacySecretAudit: 31 } })
  expect(owner.replica()).toEqual({ items: { id: { extraSecretAudit: 7 } }, legacy: { legacySecretAudit: 31 } })
  child.extraSecretAudit = 9
  expect(team.patches).toHaveLength(0)
  expect(owner.replica()).toHaveProperty("items.id.extraSecretAudit", 9)
  Mosx.deleteTag(child, "owner")
  expect(owner.replica()).toEqual({ items: {}, legacy: { legacySecretAudit: 31 } })
  tracker.dispose()
})

test("ordered batches keep the builder callback sequence and replay the final state", () => {
  interface Model { n: number; readonly double: number }
  const Model = schema.for<Model>()("BuilderBatch", s => ({
    n: s.number().default(0), double: s.number().public().computed(p => p.n * 2),
  }))
  const state = createState(Model)
  const tracker = Mosx.createTracker(state, { serializer: SchemaSerializer })
  const view = connect(state)
  const decoder = new PatchDecoder()
  let batchCount = 0
  tracker.onPatchBatch(encoded => { decoder.applyBound(encoded); batchCount++ })
  const replica = decoder.bindState(tracker.snapshotBatch())
  tracker.batch(() => { state.n = 1; state.n = 2 })
  expect(view.patches.map(patch => patch.path)).toEqual(["/double", "/n", "/double", "/n"])
  expect(batchCount).toBe(1)
  expect(replica).toEqual({ n: 2, double: 4 })
  expect(replica).toEqual(view.replica())
  tracker.dispose()
})
