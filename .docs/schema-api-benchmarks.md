# Schema builder benchmarks

This benchmark compares equivalent models declared with decorators or `schema()`. All timed runs use the same Mosx tracker, `SchemaSerializer`, and PatchPack bound replay. The baseline uses the compiled decorator runtime captured immediately before the builder change, along with a repeated A/A baseline. The current decorator model also runs against the same build as the builder.

## Workloads

| Workload | Entities | Subscribers | Changes per tick |
| --- | ---: | ---: | --- |
| Public positions | 384 | 1 | Move 120 entities by updating both coordinates. |
| Mixed views | 384 | 4 | Move 42 entities. Update server-only HP, computed health bars, and owner-only inventory. Replace an entity every fifth tick. |

Each process warms up on two complete 150-tick runs. Five fresh processes per variant run in alternating order. The parity pass compares the entire decoded ordered patch stream per subscriber and the final replicas. Every timed run compares the replayed state with a fresh snapshot. Timings use bound replay and exclude the parity hash. Wire size sums all ordered frames delivered to subscribers.

```sh
npm run build
node benchmarks/schema/compare.mjs /path/to/baseline/dist/index.js
```

Omit the baseline path to run an A/A control using the current decorator build. The scripts compare the cost of the schema definition API within Mosx. They use ordered delivery throughout.

## Results

Apple M5 Pro, Node v26.13.1, V8 14.6.202.34-node.40. Times are in milliseconds. Tick p50 ranges are across the five fresh processes.

### Public positions

Matched 36,000 ordered callbacks per run across variants.

| Variant | Create | Tracker and joins | Producer p50 | Bound replay p50 | Tick p50 (min–max) | Tick p95 | Bytes/tick | Snapshot bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| baseline | 0.237 | 0.833 | 0.096 | 0.022 | 0.118 (0.117–0.120) | 0.157 | 985.09 | 3,715 |
| baseline AA | 0.240 | 0.856 | 0.097 | 0.022 | 0.119 (0.118–0.120) | 0.155 | 985.09 | 3,715 |
| current decorator | 0.239 | 0.917 | 0.098 | 0.022 | 0.120 (0.119–0.129) | 0.161 | 985.09 | 3,715 |
| builder | 0.296 | 0.923 | 0.099 | 0.022 | 0.122 (0.120–0.123) | 0.157 | 985.09 | 3,715 |

### Mixed views

Matched 58,633 ordered callbacks per run across variants.

| Variant | Create | Tracker and joins | Producer p50 | Bound replay p50 | Tick p50 (min–max) | Tick p95 | Bytes/tick | Snapshot bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| baseline | 0.582 | 2.817 | 0.155 | 0.045 | 0.206 (0.192–0.234) | 0.288 | 1,475.83 | 18,812 |
| baseline AA | 0.596 | 2.909 | 0.163 | 0.046 | 0.214 (0.201–0.261) | 0.296 | 1,475.83 | 18,812 |
| current decorator | 0.593 | 3.486 | 0.146 | 0.043 | 0.191 (0.182–0.203) | 0.272 | 1,475.83 | 18,812 |
| builder | 0.749 | 3.758 | 0.163 | 0.044 | 0.212 (0.202–0.255) | 0.295 | 1,476.03 | 19,268 |

Builder and decorator runs produced the same ordered decoded patches and final projections. Public wire size matched. The mixed-view builder sent fewer declarations in the shared catalog and uses ordinary record encoding for private shapes. That changes snapshot bytes and can add a small amount of patch traffic. Startup measurements include definition-specific record creation and collection initialization. The timing ranges and the A/A control show how much results varied on this machine.
