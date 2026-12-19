# Changelog

## 1.0.0

### State and replication

- Define state with `schema()` and `createState()`, or keep the existing TypeScript decorators. Schema fields support inheritance, computed values, private views and `.noSync()` inputs.
- Group computed updates with `Mosx.batch()`. Collect ordered operations with `tracker.batch()`, `onPatchBatch()` and `snapshotBatch()` while preserving individual callbacks.
- Publish final field values with `TickJournal` and replay them with `TickReplica`. Share public encoding across subscribers with separate private updates.
- Cache PatchPack locations on tree nodes per stream and resolve journal entity locations on first scalar change. [Performance results](https://udamir.github.io/mosx/performance.html)

### Upgrading from 0.8

- Use Node.js 22 or later. Mosx now handles observation internally. External MobX reactions need an explicit integration.
- Upgrade PatchPack 0.4 clients and install a fresh snapshot before consuming new binary frames. Mosx uses PatchPack 1.1, which retains the 1.0 wire format.
- Change tags with `Mosx.addTag()` and `Mosx.deleteTag()`. `Mosx.getTags()` returns a copy.
- Use operation filters only with raw or stateless subscriptions. Stateful streams require every operation in order.

See the [migration guide](https://udamir.github.io/mosx/native-runtime.html).
