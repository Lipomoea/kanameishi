# Hypocenter regression runs

## Build and portable tests

Use Node 24, pnpm and current stable Rust with the `wasm32-unknown-unknown`
target. Run `pnpm wasm:test` from the repository root. It compiles the module
and runs Rust tests, travel-time comparisons, synthetic fits for both networks
and the worker lifecycle tests. No external packages or data are needed for
the Rust crate. The test harness uses Node's experimental VM modules to load
the same JS classes as Vite.

The two workers instantiate the same binary separately. While it loads,
the original JS solver processes incoming fits. A module load failure or a
trap keeps that worker on JS. Invalid coordinates fall back for a single fit.
Set `VITE_HYPOCENTER_BACKEND=js` in the Vite environment to force JS for
the session. Restart Vite or rebuild after changing the environment.

Each fit sends one numeric input to Rust. Profile rules for station eligibility,
strength, initial seeds, penalty context and quality grades stay in JS. The
two winning branches return with their original pick indices. Update both
`src-wasm/src/model.rs` and `src/wasm/HypocenterWasm.js` for input changes,
and `Fit::write` and `decode` for output changes. Bump the ABI version on
both sides if the layout changes.

## Station adjacency

See [station adjacency results](ADJACENCY_RESULTS.md) for the JS changes,
old and new timings, memory measurements and replay coverage.
Run the exhaustive small-roster checks without archives or a WASM build.

```sh
node --test tests/StationAdjacency.test.js
```

The archived adjacency benchmark needs Node with `--expose-gc`. It reports
one JSON line per roster. Set `ADJACENCY_BASELINE` to the path of an earlier
UTF-8 JSONL run to require the same rosters, neighbor order, trigger tolerances
and distances. The comparison ignores timing and memory fluctuations.

## Offline archives

These commands use the ignored local archives under `etc/hypocenter/test/`.
Build the module first for WASM runs. By default the WASM replay compares
against a JS run from the same checkout. Both write to `adjacency.local`,
leaving the original `wasm.local` results intact. Set `REPLAY_BASELINE` to a
directory of frozen window JSON files to compare either backend with an earlier run.

```sh
node --experimental-vm-modules --expose-gc scripts/hypocenter/adjacency.mjs
node --experimental-vm-modules scripts/hypocenter/benchmark.mjs e07-t12 e10-t170
node --experimental-vm-modules scripts/hypocenter/replay.mjs js 50-1 palert-1
node --experimental-vm-modules scripts/hypocenter/replay.mjs wasm 50-1 palert-1
node --experimental-vm-modules --expose-gc scripts/hypocenter/memory.mjs js
node --experimental-vm-modules --expose-gc scripts/hypocenter/memory.mjs wasm
```

Omit the sample/window IDs for full runs. The benchmark uses the geometry and
40 archived inputs from `independent-scenarios.local`, both with and without
previous P/S solutions. Each timed trial compares the complete result with
the warmed JS reference, including the losing branch. Timings include data
conversion and exclude assertions. Use REPEATS to change the trial count.
The memory commands run 2 warm-ups and 10 more fits on e07-t163 by default.
Run them in separate processes. Peak RSS includes input decompression and
JS runtime costs. WASM linear memory is reported separately.

The replay uses the NIED 50+14 manifest and roster from
`nied-no-mae-gate-20261225.local` and the 15 P-Alert windows from `palert-expanded-20261125.local`. Both detectors use the current checkout and virtual timers. Raw files must be at the manifest paths.
The solver is loaded from the checkout. Each update is processed synchronously,
without dropping frames for wall-clock backpressure. The update timings include
association and result assembly but exclude detection, message transport and hashing.
Parallel replay timings are diagnostic only. Use REPLAY_THREADS=1 for timing runs.
Individual input, output and history digests go in `adjacency.local`. Resume interrupted
runs with REPLAY_RESUME=1 only if the code and inputs are unchanged.
The WASM run fails on a fallback, a different fit count or a mismatch in
the input, displayed results, cluster membership or stored P/S histories.
