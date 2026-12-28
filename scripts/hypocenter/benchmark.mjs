import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHypocenterWasm, wasmUrl } from '../../src/wasm/HypocenterWasm.js'
import { archives, FindNiedHypocenter, stats, unpack } from './runtime.mjs'

const dir = archives + '/independent-scenarios.local'
const geometry = unpack(dir + '/geometry.json.gz')
const samples = unpack(dir + '/samples.json.gz')
const ids = process.argv.slice(2)
const selected = samples.filter(s => !ids.length || ids.includes(s.id))
assert(selected.length)
const repeats = Number(process.env.REPEATS || 3)
assert(Number.isSafeInteger(repeats) && repeats > 0)

const engine = await createHypocenterWasm(readFileSync(wasmUrl))
function fit(sample, history, wasm = false) {
    const f = new FindNiedHypocenter(sample.inactive, geometry.adjacency, geometry.density, geometry.table)
    f.stationPickMap = new Map(sample.presentStations.map(id => [id, new Set()]))
    const previous = history ? sample.previousResults : null
    const maps = f.createPreviousWaveMaps(previous)
    const start = performance.now()
    const result = wasm ? engine.solve(f, sample.picks, sample.initial, maps, previous)
        : f.findBestHypocenterWithEffectivePicks(sample.picks, sample.initial, maps, previous)
    return { ms: performance.now() - start, result }
}

for(const sample of selected) for(const history of [false,true]) {
    const expected = fit(sample, history).result
    assert.deepStrictEqual(fit(sample, history, true).result, expected)
    const times = { js: [], wasm: [] }
    for(let i = 0; i < repeats; i++) for(const key of i % 2 ? ['wasm', 'js'] : ['js', 'wasm']) {
        const { ms, result } = fit(sample, history, key === 'wasm')
        assert.deepStrictEqual(result, expected)
        times[key].push(ms)
    }
    console.log(JSON.stringify({ id: sample.id, picks: sample.picks.length, history,
        js: stats(times.js), wasm: stats(times.wasm), linearBytes: engine.exports.memory.buffer.byteLength }))
}
