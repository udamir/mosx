# Mosx schema API audit

The proposed `schema()` builder can retain the current decorator state model. Implementation should start with the typed factory signature, the rules for replicated computed values, and a descriptor registry that both snapshots and patches can use. The current review also needs explicit contracts for optional values, inherited overrides, and private layout metadata.

The findings below record the pre-implementation audit. The implementation status table summarizes the resulting API decisions and their compatibility boundaries. [Schema builder reference](schema-api.md) · [Paired examples](state-definition-examples.md)

## Implementation status

| Finding | Implemented behavior |
| --- | --- |
| Type inference | `schema.for<Model>()` preserves required, optional, defaulted, computed, and visibility information. `schema<Model>()` types selectors and checks required inputs at runtime. |
| Mutable computed results | The builder tracks the properties it copies, publishes detached read-only results, and suppresses equal projected values. Live tracked model references in replicated results are excluded. Decorated getters preserve their existing object identity semantics. |
| Computed failure and recovery | The runtime resets failed dependents so subsequent valid writes can publish again. Tests cover a data-dependent cycle, a thrown selector, and recovery on the same encoded stream. |
| Encoded metadata and privacy | Builder-aware sessions scope advertised metadata to public reachable declarations. Joined views replay authorized private values without advertising their layout names in public snapshots. Private schema models use keyed collections. Legacy decorator-only sessions preserve their existing wire behavior. |
| Optional values | Builder snapshots omit cleared fields. Raw and encoded builder streams use presence transitions, and `.nullable()` permits a distinct present `null` value. |
| Copy and override | The build callback records and validates one copy operation. Both inheritance forms retain layouts and accept inline `.override()`. |
| Layout and lifecycle | Tests cover raw and encoded replay, LightSerializer, mixed decorated and builder children, late insertion, recursive definitions, duplicate ownership, late reattachment after removal, and isolated listeners. |
| Performance | Fresh-process A/A, baseline, current decorator, and builder runs compare equivalent traces with bound replay. [Schema benchmark](schema-api-benchmarks.md) |

## Findings to resolve before implementation

| Priority | Finding | Status |
| --- | --- | --- |
| P0 | An explicit `schema<Model>()` can erase the inferred flags needed for correct `createState()` inputs and client types. | Reproduced with a minimal TypeScript signature. |
| P0 | A computed result can change in fresh snapshots without producing a patch when it returns a mutable object with stable identity. | Reproduced with the current runtime. |
| P0 | Metadata and serializer discovery currently depend on decorators and constructors. Registering a builder record for observation alone does not integrate it with encoded replay. | Confirmed in source. |
| P1 | Private values are gated, but encoded public snapshots reveal private declaration names. Visible arrays and Sets also reveal hidden positions. | Reproduced with PatchPack. |
| P1 | Optional values behave differently in raw JavaScript, JSON, and encoded state. | Reproduced for raw and JSON, verified against the PatchPack specification for encoded behavior. |
| P1 | `...s.copy(Base)` needs provenance beyond the merged object. JavaScript spread can erase base markers and overridden descriptors before validation. | Reproduced with ordinary object spread. |
| P1 | Computed failures, visibility modifier conflicts, ownership, and public wire types lack complete builder examples and acceptance cases. | Open design decisions. |

## TypeScript and initialization

**The model type and the field descriptors carry different information.** `PlayerState.hp: number` cannot say whether the caller must supply HP, a default factory supplies it, or the field stays local. A signature shaped like `schema<Model, Fields = FieldsFor<Model>>()` uses the default for `Fields` when `Model` is specified. The compiler probe confirmed that the exact field flag was widened in this form. A staged generic retained it. The failure applies to this signature shape. It leaves room for other declarations or different tradeoffs. [TypeScript generic parameter defaults](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-2-3.html#generic-parameter-defaults)

Keep the inline field list and prototype a typed entry point such as `schema.for<PlayerState>()(name, buildFields)` that infers the full field descriptor in the second call. Keep `schema(name, buildFields)` for fully inferred writable models. To preserve the current `schema<PlayerState>(name, callback)` spelling, test an alternative signature and document any inference tradeoff before accepting it. Verify required versus defaulted keys, optional fields, readonly computed output, disallowed computed inputs, inherited required inputs, selector return types, and unknown or missing field descriptors with positive and negative TypeScript cases. Reject computed selectors that return a Promise. Give selectors a readonly view of the model, with the runtime mutation guard covering writes that escape static checks.

**Initialization needs a presence table.** Test an omitted input, an explicit `undefined`, `null`, a mutable factory result, an unknown key, and a computed key supplied via an untyped input. Decide whether `.default()` and `.optional()` may be combined and what happens when callers supply `undefined` to a defaulted field. Document whether schema validation runs during creation, every supported mutation, or at explicit ingress points. A typed descriptor cannot imply that invalid runtime writes are rejected if the implementation checks only construction. Test JavaScript callers in addition to strict TypeScript.

## Computed fields and replay

**Stable identity can hide a wire change.** The reproduced getter returns its local observable record. Updating a nested key changes the fresh snapshot while the subscription emits zero patches. The tracker skips computed getters when attaching child nodes and the computation engine compares the produced reference with `Object.is`. A collection-valued decorator maps to the proposed builder on paper, so the parity table currently overstates the supported semantics. [Tracked child traversal](https://github.com/udamir/mosx/blob/master/src/tree/node.ts) · [Computed publication](https://github.com/udamir/mosx/blob/master/src/reactivity/computation.ts)

Define a replicated computed result as either a scalar or a detached value built from tracked reads. For an initial implementation, start with scalars and explicitly mark collection-valued parity as pending. If collection results ship with the first version, add a projection and equality policy and test readback, array edits, Map and Set results, aliasing, repeated equal projections, and ownership. A detached result still needs tracked reads of every input that should invalidate it. Snapshot and encoded replay must match after each supported change.

**Selector failures need a session policy.** The current runtime detected a cycle during tracker construction and cleaned up its tracker attachment. The proposal still needs cases for a cycle introduced by a data-dependent branch, a selector throwing after a mutation, recovery after the input is corrected, and a failed default factory. Decide whether the server retains the last valid projected result or invalidates and reopens the stream when a selector fails. Test raw and encoded sessions separately so a source edit cannot leave a client silently stale.

**Computed chains need a publication contract.** The documented health-bar chain validates ordinary scalar updates. Add a forward reference, a diamond dependency with shared input, and a branch that changes its dependency set. Evaluation must use current inputs regardless of declaration order. Define the callback order promise separately from evaluation order and cover `Mosx.batch()` and `tracker.batch()` independently. For `TickJournal`, publish the final projected values once per tick and test a change that returns to the previous client value within that tick.

## Inheritance and descriptor identity

**`s.copy(Base)` needs an explicit base record during schema construction.** In the spread probe, a repeated enumerable symbol marker survived only as its last value, just like an ordinary repeated property. An object returned by the callback cannot reconstruct overwritten field declarations. Keep the positional base as the reference behavior. For `s.copy()`, capture the copy call in the callback's build context and verify that an opaque marker from that call appears in the returned field map. Reject two copy calls, an ignored copy result, and combining copy with a positional base. Normalize to the base's slots, then append new fields. Document JavaScript property enumeration for integer-like names or reject them when the claimed layout order is source order.

**One override policy is easier to verify.** The examples currently use `{ override: ["hp"] }` for a writable field and `.override()` for a computed field. Prefer one explicit rule for both and confirm that it rejects misspelled override names, type changes that invalidate inherited selectors, incompatible collection changes, and implicit changes from private to public. Decide how to express a compatible default-only override. Cover two levels of inheritance, an inherited calculation reading an overridden member, independent inherited default factories, and inherited whole-model privacy when the derived schema contains public fields.

**Both serializers and the tracker need the same metadata path.** `Mosx.meta()` reads the constructor, the ordered tracker uses the constructor name for node metadata, and the schema and light serializers read the decorator registry. An injected plain object therefore needs shared instance-to-descriptor lookup plus registration visible to serializer sessions. Decide whether registration is per tracker or another explicit scope, reject duplicate qualified names before opening a view, and test late insertion of a previously unseen type into an active session. Include decorated children inside a builder root and builder children inside a decorated root. Test raw, SchemaSerializer, and LightSerializer if all three are in scope. [Mosx metadata](https://github.com/udamir/mosx/blob/master/src/mosx.ts) · [SchemaSerializer registration](https://github.com/udamir/mosx/blob/master/src/serializer/schema.ts) · [LightSerializer registration](https://github.com/udamir/mosx/blob/master/src/serializer/light.ts)

**A schema name is a registration label.** PatchPack can encode names in the declaration section, matches plain records structurally, and excludes names from the declaration fingerprint. A name alone cannot identify the decoded subtype or version a layout. Test equal projected shapes with different names, declaration ordering across registrations, name collisions, and a rolling deployment. Use an explicit replicated discriminator if the application has to distinguish two decoded shapes, and define when clients require a fresh snapshot. [PatchPack wire specification](https://github.com/udamir/patchpack/blob/master/SPEC.md)

## Privacy and wire projection

**Values, names, and collection membership have separate visibility.** In a public encoded snapshot, the probe found the bytes for private type and field names, but no private or local values. The same decoded snapshot contained `undefined` placeholders in public arrays and Sets for private entries. A Map omitted its hidden entry. Document which metadata and positions are visible. If names or membership must also be hidden, use views with scoped type declarations and explicitly project visible collection members. Tests should inspect the decoded state and encoded bytes. Include a parent gate and a child gate with different tags, grant and revocation, tagless private records, reversible patches, and `spy`. [Snapshot projection](https://github.com/udamir/mosx/blob/master/src/tree/snapshot.ts) · [Ordered tracker views](tracker-api.md)

**Make modifier conflicts explicit.** Define the outcome of `.private().noSync()`, `.public().private()`, `.public().noSync()`, `.default().computed()`, and `.noSync({ observe: "ref" }).computed()`. Prefer rejecting contradictory chains and modifiers that have no meaning for the field kind. Require an explicit `.public()` to publish a result derived from private or `.noSync()` inputs. Server listener callbacks receive live model references as well as projected payloads. Treat those references as authoritative state and forward the projected payload to clients. [Listener API](tracker-api.md)

**Optional values need one documented representation per transport.** The raw probe found an own `title` property with `undefined` in the snapshot. JSON omitted the property and serialized a later `replace` without its `value`. PatchPack represents an undefined property as absent. Define and test absent to value, value to absent, absent to `null`, and reversibility for each advertised transport. If raw patches will be sent over JSON, define `add` and `remove` for presence changes or specify an explicit tagged wire representation. Keep the existing decorator behavior compatible by choosing an opt-in or versioned migration if required. [PatchPack wire specification](https://github.com/udamir/patchpack/blob/master/SPEC.md)

**Server and client types need separate names.** A server `Map` projects to a keyed record, a `Set` to an array, and hidden fields can disappear. `.noSync()` and local calculations need to be removed from client output types, while private fields need an optional representation in generic views. Document separate types for initialization, the live server model, and the projected wire shape. Use a typed Map payload case that demonstrates the difference. Add explicit cases for string keys containing `/`, `~`, and the empty string, and decide whether the builder supports the finite number keys that the decorator tracker accepts. Numeric and string keys that stringify to the same value must have a defined collision policy.

## Remaining examples and release checks

| Case absent or underspecified in the API review | Expected test or resolution |
| --- | --- |
| Local-only computed field | Verify that it stays absent in public, owner, and `spy` state while a replicated computed field can read it. |
| Recursive or mutually recursive models | Decide whether recursive children need an explicit lazy descriptor. Test a valid tree and the rejection of a physical cycle. |
| Child replacement and ownership | Replace or detach an owned model, reattach where supported, and reject inserting the same child into two tracked locations. Compare replay with a fresh snapshot. |
| Schema and open-record keys | Test constructor-like names, numeric ordering, and escaped keys. Define accepted key domains and serializer behavior at schema construction. |
| Numeric and unconstrained values | Specify `NaN`, infinities, `-0`, large integers, and unsupported `s.any()` values for each codec. Standard `number` keeps PatchPack's existing numeric semantics. |
| Mutation tracking of an ordinary record | Define assignment, `delete`, whole-field replacement, and unsupported reflective writes for fixed fields. Add default object and collection instances to the test. |
| Fast paths and decoder cost | Compare equivalent decorated and builder models with the same layout, views, and mutations. Separate instantiation, mutation and invalidation, encoding, decoding, replay, and bytes per tick. The audit established no builder performance result. |

Start implementation with a small type prototype and explicit decisions for scalar computed results, optional-field transitions, and metadata registration. Then validate an end-to-end mixed decorated and builder tree through public and owner views, raw and encoded replay, and callbacks. Add alias and privacy cases to the acceptance suite before claiming parity for collection-valued computed fields or hidden collection membership.

## Checks performed

The TypeScript probe compared explicit/defaulted generics with a staged generic using the repository compiler. Local runtime probes used the current decorator runtime and PatchPack to verify the mutable computed alias, private names and positional placeholders in the public encoded snapshot, optional raw patches and JSON serialization, and tracker cleanup after a computed cycle. A separate JavaScript probe verified spread overwrite behavior. The implemented builder has separate contract and consumer type tests. See the implementation status above for the chosen behaviors.
