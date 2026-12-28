# Hypocenter regression runs

Run from the repository root with Node 24. These offline integration runs need the
local archives under `etc/hypocenter/test/`, which are intentionally ignored.
The small deterministic tests in `tests/` can be run without the archives.

```sh
node --experimental-vm-modules scripts/hypocenter/benchmark.mjs e07-t12 e10-t170
node --experimental-vm-modules scripts/hypocenter/replay.mjs js 50-1 palert-1
```

Omit the sample/window IDs for full runs. The benchmark uses the geometry and
40 archived inputs from `independent-scenarios.local`, both with and without
previous P/S solutions. Timings cover one synchronous fit, after warm-up.
Use REPEATS to change the number of timed trials.

The replay uses the NIED 50+14 manifest, detector and roster from
`nied-no-mae-gate-20261225.local` and the 15 P-Alert windows and detector
factory from `palert-expanded-20261125.local`. Both detectors use the matching
station sources in the NIED snapshot. Raw files must be at the manifest paths.
The solver is loaded from the checkout. Each update is processed synchronously,
without dropping frames for wall-clock backpressure. The update timings include
association and result assembly but exclude detection, message transport and hashing.
Parallel replay timings are diagnostic only. Use REPLAY_THREADS=1 for timing runs.
Individual input, output and history digests go in `wasm.local`. Resume interrupted
runs with REPLAY_RESUME=1 only if the code and inputs are unchanged.
