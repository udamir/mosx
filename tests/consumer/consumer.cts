import mosx = require("mosx")

class Model extends mosx.Mosx {
  @mosx.mx n = 0
}

const model = new Model()
const tracker = mosx.Mosx.createTracker(model, { serializer: mosx.SchemaSerializer })
tracker.onPatchBatch((_frame, root) => {
  const value: number = root.n
  void value
})
