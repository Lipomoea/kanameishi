import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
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
