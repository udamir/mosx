# PatchPack locations in Mosx

Both Mosx builds used PatchPack 1.1.0. The baseline was the working build immediately before this integration. The results isolate changes to Mosx. Node 26.13.1 on Apple M5 Pro, Colyseus Schema 5.0.52. All times are microseconds per tick. Snapshot setup, patch application and verification are outside the timers.

## Ordered tree updates

The [upstream steady-tick benchmark](../colyseus/README.md) changes x and y in a map of 1,000 players. It measures mutation and encoding with one Mosx batch subscriber. Each time is the median of six process medians, with the interquartile range in parentheses. [Raw runs](tree-results.json)

| Movers | Previous Mosx | Cached nodes | Colyseus | Bytes/tick, either Mosx | Bytes/tick, Colyseus |
|---:|---:|---:|---:|---:|---:|
| 10 | 2.558 (0.061) | 2.592 (0.063) | 1.059 (0.021) | 101 | 100 |
| 100 | 27.273 (0.788) | 25.109 (1.255) | 11.236 (0.239) | 958 | 1,073 |

The 100-mover workload took 7.9% less time. At 10 movers the 1.4% slowdown was smaller than the interquartile range. Colyseus was faster in both workloads.

Previously, Mosx cached scalar paths and prepared fields. Now the encoder binds projected containers to their source nodes. A node stores one stream token and location directly, with a weak map for additional streams. A shift preserves the surviving nodes. Changes to a newly inserted subtree can use ordered pointers until registration at flush. Visibility diffs use pointers through the end of the batch to handle revocation and re-entry. No cache fields enter the model or its snapshots.

## Tick journal

The game workloads use a separate journal. Previously each stream eagerly bound its actors. The journal now resolves a location on the first scalar update per actor membership. Structural replacements discard the old location. These results measure the journal change independently of the ordered tree cache.

Server publication includes projection work in the publisher, journal writes, encoding, instrumentation and packet delivery. Times show p50 / p95. Bytes are mean payload totals across recipients, rounded to the nearest byte. [Raw runs](locations-results.json)

| Game | Clients | Previous Mosx | Mosx | Colyseus | Bytes/tick, either Mosx | Bytes/tick, Colyseus |
|---|---:|---:|---:|---:|---:|---:|
| RPG | 24 | 199.88 / 953.25 | 198.54 / 887.75 | 414.13 / 1647.25 | 12,622 | 17,434 |
| FPS | 32 | 365.29 / 447.75 | 353.62 / 426.71 | 372.29 / 437.42 | 29,473 | 38,228 |
| Arcade | 32 | 81.96 / 130.96 | 74.96 / 114.79 | 141.83 / 245.71 | 77,864 | 83,742 |
| Racing | 24 | 57.75 / 82.46 | 53.96 / 75.08 | 57.08 / 79.54 | 5,413 | 5,566 |

Codec timings sum calls per tick before taking p50. Mosx encode measures batch finish, excluding queue construction. Colyseus measures encode and encodeView. Its decoder applies changes during decode, so only standalone PatchPack decode is shown. Zeroes for Colyseus decode in the raw data mean unmeasured.

| Game | Previous encode | Mosx encode | Colyseus encode | Mosx decode |
|---|---:|---:|---:|---:|
| RPG | 87.25 | 79.25 | 135.75 | 57.42 |
| FPS | 149.67 | 135.66 | 213.67 | 138.33 |
| Arcade | 10.79 | 10.42 | 54.50 | 14.62 |
| Racing | 16.42 | 16.92 | 29.00 | 22.79 |

Racing publication improved despite a 3% increase in encode time. Treat small differences cautiously. The same-build control differed by 4.8% in Arcade and under 1% elsewhere. Five rounds alternated process order with seed 1937, 48 warm-up ticks and 192 measured ticks. Verification compares packets against the baseline, replays all views against the world model, checks private updates and independent buffers, and reconnects a peer midway.

## Reproduce

Use the [Colyseus setup](../colyseus/README.md). For before/after runs, set BASELINE_ROOT to a saved directory containing mosx/dist, its matching mosx/node_modules/patchpack linked to the same directory's patchpack package. Omit both baseline variables for a current-only comparison.

```sh
npm run build
node benchmarks/colyseus/run.mjs --verify
export MOSX_BASELINE_BUILD="$BASELINE_ROOT/mosx/dist/index.js"
ENCODER_ONLY=1 node benchmarks/colyseus/run.mjs 6 > tree-results.json
ROUNDS=5 node benchmarks/tick/binding.mjs > locations-results.json
```
