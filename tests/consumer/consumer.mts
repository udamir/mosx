import { Mosx, mx, SchemaSerializer, Serializer } from "mosx"
import type { IJsonPatch, IMosxSnapshotParams, IMosxTrackerParams, ObservableArray } from "mosx"

@mx.Object
class Model {
  @mx n = 0
  @mx items = mx.observable.array<number>()
}

class CustomSerializer extends SchemaSerializer {}

class ModelSerializer extends Serializer<Model> {
  override encodeSnapshot(_value: unknown) { return Buffer.alloc(0) }
  override decodeSnapshot(_buffer: Buffer): unknown { return {} }
  override encodePatch(_patch: IJsonPatch) { return Buffer.alloc(0) }
  override decodePatch(_buffer: Buffer): IJsonPatch { return { op: "remove", path: "/n" } }
}

const model = new Model()
const options: IMosxTrackerParams = { serializer: CustomSerializer }
const tracker = Mosx.createTracker(model, options)
const typedOptions: IMosxTrackerParams = { serializer: ModelSerializer }
void typedOptions
const codec: Serializer | undefined = tracker.serializer

// @ts-expect-error a tracker needs an object
Mosx.createTracker(42)
// @ts-expect-error a serializer is a constructor
const invalidOptions: IMosxTrackerParams = { serializer: 42 }
// @ts-expect-error visibility options do not accept operation filters
const invalidSnapshot: IMosxSnapshotParams = { filter: "add" }
// @ts-expect-error add requires a value even when explicitly undefined
const invalidAdd: IJsonPatch = { op: "add", path: "/n" }

const validAdd: IJsonPatch = { op: "add", path: "/n", value: undefined }
const snapshot: unknown = Mosx.getSnapshot(model)
// @ts-expect-error serialized/projected data requires narrowing
const uncheckedSnapshot: string = Mosx.getSnapshot(model)

const list: ObservableArray<number> = model.items
list.replace([1, 2])
list.clear()
list.remove(1)
Mosx.inject(model).n = 2

tracker.onPatch((patch, object, root) => {
  const changed: object = object
  const source: Model = root
  if (patch.op === "replace" && typeof patch.value === "number") {
    const numeric: number = patch.value
    void numeric
  }
  // @ts-expect-error patch values are unknown until narrowed
  const invalidValue: Date = patch.value
  void [changed, source, invalidValue]
})

void [codec, invalidOptions, invalidSnapshot, invalidAdd, validAdd, snapshot, uncheckedSnapshot]

import { createState, schema } from "mosx"
import type { InferInput, InferProjection, InferState } from "mosx"

interface BuilderModel { id: string; hp: number; readonly health: number }
const Builder = schema.for<BuilderModel>()("ConsumerBuilder", s => ({
  id: s.string(), hp: s.number().default(100).noSync(),
  health: s.number().public().computed(record => record.hp),
}))
const created: InferState<typeof Builder> = createState(Builder, { id: "client" })
const input: InferInput<typeof Builder> = { id: "client", hp: 50 }
const wire: InferProjection<typeof Builder> = { id: "client", health: 50 }
// @ts-expect-error a required builder key cannot be omitted
createState(Builder)
// @ts-expect-error a computed key cannot be assigned
created.health = 12
// @ts-expect-error a server-only key is absent from the projection
wire.hp
void [input, wire]
