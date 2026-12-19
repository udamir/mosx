# Production tick benchmark adapter

The game runner's [`mosx-tick` adapter](production.mjs) exercises `TickJournal`, `TickReplica`, and standard PatchPack encoding. It audits replay and per-view privacy in verification mode. Run all four scenarios using the [game benchmark instructions](../rpg/README.md).

## PatchPack incremental pair eligibility

After `npm ci`, run `npm run build && node benchmarks/tick/pair-eligibility.mjs` from Mosx. This standalone diagnostic instruments direct batches in its own process. It counts nonempty encoder calls after projection and coalescing, including private channels and counting a shared public channel once. The seed is 1937 with 30 warm-up and 120 audited ticks.

| Scenario | Channel frames | Operations | Consecutive x/y pairs | Unsigned byte pairs | Entire byte-pair frames |
|---|---:|---:|---:|---:|---:|
| RPG | 2,880 | 107,401 | 9,430 | 0 | 0 |
| FPS | 3,840 | 413,056 | 105,017 | 0 | 0 |
| Arcade | 240 | 86,166 | 19,607 | 19,607 | 0 |
| Racing | 2,880 | 106,230 | 17,280 | 0 | 0 |

Pairs require adjacent indexed x then y replacements on the same actor. These counts measure eligibility, not speed. A separate positive control compares movement, entry and departure frames byte for byte with the journal and replays them using TickReplica.

The production journal now uses general indexed batches so mixed frames retain their original order and precision. See [the comparison with Colyseus](locations.md).
