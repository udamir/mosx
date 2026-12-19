# Serializer

## Concept

By default, subscribers receive raw patches and projected snapshots.

Mosx includes three serializers.

- MPackSerializer
- LightSerializer
- SchemaSerializer

## **MPackSerializer**

This stateless serializer encodes a patch as a tuple using the PatchPack 1.1 value codec.

The first tuple element is the numeric operation code.

| patch.op  | op  |
| --------- | --- |
| "add"     | 0   |
| "replace" | 1   |
| "remove"  | 2   |

The second element is the JSON Pointer path. Remaining elements contain the new and old values when the operation carries them.

Example of Json patch:
```json
{
  "op": "add",
  "path": "/players/0",
  "value": { "id": "1", "name": "John" }
}
```
Patch converted to array:
```ts
[ 0, "/players/0", { "id": "1", "name": "John" } ]
```

## **LightSerializer**

LightSerializer uses compact path headers and the PatchPack 1.1 value codec for patch payloads and snapshots.

Install the snapshot before decoding patches from another process. It carries the sender's type indexes and ordered property names, so the receiver can replay a stream without registering the same model classes. Fields outside the snapshot's index use literal escaped path segments.

The first header byte is the operation code from the table above. The second is the length of the path section in bytes. An indexed segment uses a type byte and a property byte. A literal segment uses the byte `0xff` and consumes the next string from the payload array. Remaining array entries contain the value and, where present, the old value.

## **SchemaSerializer**

SchemaSerializer uses the PatchPack 1.1 session codec. Subscribe with view options, send the initial snapshot, then send all encoded messages for that subscription in order. A joining client gets a snapshot of the live session for its view. Object and Map placeholder transitions follow PatchPack's presence rules. See the [version and session migration guide](native-runtime.md#transport-migration).

SchemaSerializer binds each visible object and collection to a PatchPack location on its internal tree node. Each view and delivery mode gets an independent address. Repeated scalar writes in ordered batches can use that address and a field index directly. An array shift keeps the surviving objects’ locations. Numeric map keys remain strings.

When you insert an object and immediately edit it in the same batch, Mosx queues the edit by JSON Pointer until PatchPack registers the object at flush. Visibility changes also use pointers for the rest of that batch so a revoked and restored object receives a fresh address. Per-patch callbacks still receive paths, and reversible updates retain old values.

## Custom serializer

Extend `Serializer` and implement `encodeSnapshot`, `decodeSnapshot`, `encodePatch`, and `decodePatch` to define a custom wire format. Snapshot data has type `unknown`; validate its shape before use. Built-in serializers can also be extended to customize a lifecycle hook while retaining their wire format.

```ts
import { MPackSerializer, type ITreeNode } from "mosx"

class InstrumentedSerializer extends MPackSerializer {
  public override onCreateNode(entry: ITreeNode, _target: object): void {
    console.debug("Tracked node", entry.path)
  }
}
```

Pass the serializer class as the `serializer` option on `Mosx.createTracker()`. Callback buffers returned by a custom stateless serializer should have independently owned backing stores.
