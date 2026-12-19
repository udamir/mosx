# Mosx API

Import `Mosx` from `mosx`. Both [schema records](schema-api.md) and [decorated models](state-definition-examples.md) support snapshots and tracking.

## Mosx.createTracker

`Mosx.createTracker(root, options?)` returns an `IMosxBatchTracker`. Create it on a Mosx root without a virtual owner. Calling it again on the same active root returns the existing tracker. Choose the serializer and default reversible setting on the first call.

```ts
import { Mosx, SchemaSerializer } from "mosx"

const tracker = Mosx.createTracker(root, {
  serializer: SchemaSerializer,
  reversible: true,
})
```

Without a serializer, listeners receive raw JSON patches. With `SchemaSerializer`, use one matching snapshot and subscription per stream. See [tracker options and disposal](tracker-api.md).

## Mosx.getTracker

`Mosx.getTracker(target)` looks for a tracker on the object and its virtual owners. It returns `null` if none exists.

## Mosx.getSnapshot

`Mosx.getSnapshot(target, tags?, spy?)` returns the projected value as `unknown`. Pass a string or a list of tags. The default public view excludes private fields. Setting `spy` to true grants full visibility. Reserve it for trusted server code. Use the tracker's snapshot methods when sending binary state.

## Mosx.batch

`Mosx.batch(fn)` groups synchronous writes for computed values and returns the function's result. To group transport frames, use [tracker.batch](batch-delivery.md).

## Mosx.getTags

`Mosx.getTags(target)` returns a copy of the effective tags or `null` for an unregistered object. Editing the returned set has no effect on subscriptions.

## Mosx.addTag

`Mosx.addTag(target, tags)` grants one tag or a list of tags. A grant can expose an existing field to a matching subscriber immediately.

## Mosx.deleteTag

`Mosx.deleteTag(target, tag)` removes one tag. A subscriber that loses access receives the corresponding visibility changes.

## Constructor

A class extending `Mosx` can call `super(owner, tags)` to register a virtual owner and initial tags. Both arguments are optional. A class using `@mx.Object` can receive its tags after construction.

## Mosx.inject

`Mosx.inject(target, owner?, tags?)` attaches Mosx metadata and returns the same object. Declare tracked fields with decorators or the schema builder.

## Mosx.new

`Mosx.new(Model, owner?, tags?)(...args)` constructs a model with the supplied constructor arguments and registers ownership and tags.

## Mosx.setParent

`Mosx.setParent(target, owner)` sets the virtual owner. Omit the owner to detach. Ownership must remain acyclic. This operation does not move a child between physical tree paths.

## Mosx.getParent

`Mosx.getParent(target)` returns the immediate virtual owner or `null`.

## Mosx.isParent

`Mosx.isParent(target, candidate)` checks whether the candidate occurs anywhere in the target's virtual owner chain.
