// Start a fresh Node process for each backend. Peak RSS includes archive loading.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { archives, FindNiedHypocenter, stats, unpack } from './runtime.mjs'

const [backend, id = 'e07-t163'] = process.argv.slice(2)
assert(['js', 'wasm'].includes(backend))
assert(global.gc, 'Use node --expose-gc')
const dir = archives + '/independent-scenarios.local'
const sample = unpack(dir + '/samples.json.gz').find(s => s.id === id)
assert(sample)
const g = unpack(dir + '/geometry.json.gz')
const finder = new FindNiedHypocenter(sample.inactive, g.adjacency, g.density, g.table)
finder.stationPickMap = new Map(sample.presentStations.map(id => [id, new Set()]))
const prev = sample.previousResults
const maps = finder.createPreviousWaveMaps(prev)
if(backend === 'wasm') {
    const { createHypocenterWasm, wasmUrl } = await import('../../src/wasm/HypocenterWasm.js')
    const bytes = readFileSync(wasmUrl)
    const start = performance.now()
    finder.fitEngine = await createHypocenterWasm(bytes)
    console.log({ initMs: performance.now() - start })
}

function snapshot() {
    global.gc()
    const { heapUsed, rss, external } = process.memoryUsage()
    return { heapUsed, rss, external, peakKiB: process.resourceUsage().maxRSS,
        linearBytes: finder.fitEngine?.exports.memory.buffer.byteLength }
}
const fit = () => finder.findBestHypocenterWithEffectivePicks(sample.picks, sample.initial, maps, prev)
const before = snapshot()
const scenario = fit().scenario
fit()
const warm = snapshot()
const times = Array.from({length: 10}, () => {
    const start = performance.now()
    const result = fit()
    const elapsed = performance.now() - start
    assert.equal(result.scenario, scenario)
    return elapsed
})
console.log({ backend, id, before, warm, after: snapshot(), times: stats(times) })
