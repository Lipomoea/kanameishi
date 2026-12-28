import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { calcReachTime } from '../src/utils/WaveTravel.js'
import { createHypocenterWasm, wasmUrl } from '../src/wasm/HypocenterWasm.js'

const wasmTest = existsSync(wasmUrl) ? test : test.skip

wasmTest('workers have separate WASM buffers that survive input growth', async () => {
    const bytes = readFileSync(wasmUrl)
    const a = await createHypocenterWasm(bytes)
    const b = await createHypocenterWasm(bytes)
    a.input(3).set([1.25, -0, 1789377644123])
    b.input(3).fill(19)
    assert.deepEqual([...a.input(200000).slice(0, 3)], [1.25, -0, 1789377644123])
    assert.deepEqual([...b.input(3)], [19, 19, 19])
})

wasmTest('both travel tables match JS at nodes, boundaries and extrapolations', async () => {
    const engine = await createHypocenterWasm(readFileSync(wasmUrl))
    for(const depth of [0, 1.25, 10, 60, 300, 700]) {
        for(const distance of [0, 0.125, 27.49, 2000, 2000.00001, 3400, 10000, 16200]) {
            engine.exports.travel_times(depth, distance)
            assert.deepEqual([...engine.output(2)], [true,false].map(p => calcReachTime(p, depth, distance) * 1000))
        }
    }
})
