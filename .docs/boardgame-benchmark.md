# Turn-based state with boardgame.io and Mosx

boardgame.io 0.50.2 handles server-authoritative game actions through a reducer with game state in `G` and turn and phase data in `ctx`. For multiplayer, `playerView` and the plugin filters build each recipient's visible state. The default update sends the filtered state plus the redacted action delta log. With `deltaState: true`, the server filters the previous and current states for each recipient and computes RFC 6902 operations. The 0.50.2 client patch reducer clones its previous state through JSON before applying the operations. boardgame.io also provides game rules and lifecycle services such as turn progression, undo, storage, and client actions. [Game config source](https://github.com/boardgameio/boardgame.io/blob/v0.50.2/src/core/game.ts) · [Player-view filtering](https://github.com/boardgameio/boardgame.io/blob/v0.50.2/src/master/filter-player-view.ts) · [Client and server reducer](https://github.com/boardgameio/boardgame.io/blob/v0.50.2/src/core/reducer.ts)

## Workload and parity

Four players take turns on a board of 64 or 4,096 tiles. Each move consumes one private card, draws a replacement, updates one public tile, and advances the turn. All four players and a spectator receive state. The spectator sees the whole board and no hand. A player sees the whole board and their own hand. The same shipped boardgame.io reducer runs each command for all implementations, with undo disabled. This holds simulation and rule semantics constant.

- **boardgame.io full and delta** use the shipped per-player filter, JSON serialization, and client reducer. The payload measurement counts the UTF-8 bytes of the event array `[type, ...args]`, including state metadata and the action delta log. The delta run also checks previous and resulting state IDs.
- **Mosx TickJournal** publishes the one touched tile, advances turn metadata in the shared public frame, and publishes the hand only to its owner. `TickReplica(true)` applies the public and private sections directly. The payload measurement counts the raw binary frames including the Mosx shared-stream header. The app supplies the touched tile ID and owner; the journal avoids scanning prior state. The Mosx stream carries the visible game projection and lacks boardgame.io's extra plugin metadata and action log.

Each variant verified 96 moves per board against a plain-state oracle, checking the starting state, every tile, the current turn, and each recipient's exact private view after every move. Timed runs also compare the final projections by digest. Five running-order-alternated, fresh processes per variant each warm up for 80 moves and time 160 moves. A repeated delta baseline provides an A/A control. Network, storage, authentication, connection setup, and initial snapshot traffic are outside the measured interval. Payload bytes exclude network headers and compression. [boardgame.io transport events](https://github.com/boardgameio/boardgame.io/blob/v0.50.2/src/server/transport/socketio.ts) · [Mosx tick API](production-tick.md)

[Benchmark runner and reproduction commands](https://github.com/udamir/mosx/tree/master/benchmarks/boardgame)

## Results

Apple M5 Pro, Node v26.13.1, V8 14.6.202.34-node.40. Times are in milliseconds. Values are medians of the five runs. Payload size is the average per move across all five recipients.

### 64 tiles

| Implementation | Rules p50 | Publish p50 | Replay p50 | Publish + replay p50 | Total p50 (min–max) | Total p95 | Bytes/move |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| boardgame.io full | 0.090 | 0.036 | 0.040 | 0.077 | 0.168 (0.166–0.176) | 0.219 | 12,798.4 |
| boardgame.io delta | 0.092 | 0.133 | 0.065 | 0.199 | 0.294 (0.293–0.297) | 0.363 | 3,077.0 |
| boardgame.io delta A/A | 0.093 | 0.134 | 0.065 | 0.201 | 0.297 (0.293–0.302) | 0.373 | 3,077.0 |
| Mosx TickJournal | 0.093 | 0.005 | 0.003 | 0.007 | 0.102 (0.102–0.103) | 0.141 | 99.1 |

### 4,096 tiles

| Implementation | Rules p50 | Publish p50 | Replay p50 | Publish + replay p50 | Total p50 (min–max) | Total p95 | Bytes/move |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| boardgame.io full | 3.843 | 1.248 | 2.601 | 3.850 | 7.785 (7.661–8.278) | 8.334 | 632,218.0 |
| boardgame.io delta | 3.916 | 3.712 | 3.992 | 7.724 | 11.786 (11.455–12.572) | 12.742 | 3,375.8 |
| boardgame.io delta A/A | 3.908 | 3.720 | 3.956 | 7.702 | 11.789 (11.641–12.673) | 13.200 | 3,375.8 |
| Mosx TickJournal | 3.837 | 0.009 | 0.005 | 0.014 | 3.853 (3.816–4.069) | 4.158 | 113.9 |

On the large board, boardgame.io delta delivery cuts payload size substantially compared with full updates, while taking longer to publish and replay on this fixture. Mosx receives the touched tile from the move and applies binary updates in place. The shared boardgame.io rules reducer accounts for most of its measured time on the large board. These results compare application-level state delivery on one turn-based workload.
