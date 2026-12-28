import assert from 'node:assert/strict'
import { archives, FindNiedHypocenter, stats, unpack } from './runtime.mjs'

const dir = archives + '/independent-scenarios.local'
const geometry = unpack(dir + '/geometry.json.gz')
const samples = unpack(dir + '/samples.json.gz')
const ids = process.argv.slice(2)
const selected = samples.filter(s => !ids.length || ids.includes(s.id))
assert(selected.length)
const repeats = Number(process.env.REPEATS || 3)
assert(Number.isSafeInteger(repeats) && repeats > 0)

function fit(sample, history) {
    const f = new FindNiedHypocenter(sample.inactive, geometry.adjacency, geometry.density, geometry.table)
    f.stationPickMap = new Map(sample.presentStations.map(id => [id, new Set()]))
    const previous = history ? sample.previousResults : null
    const maps = f.createPreviousWaveMaps(previous)
    const start = performance.now()
    const result = f.findBestHypocenterWithEffectivePicks(sample.picks, sample.initial, maps, previous)
    return { ms: performance.now() - start, result }
}

for(const sample of selected) for(const history of [false,true]) {
    const expected = fit(sample, history).result
    const times = []
    for(let i = 0; i < repeats; i++) {
        const { ms, result } = fit(sample, history)
        assert.deepStrictEqual(result, expected, sample.id)
        times.push(ms)
    }
    console.log(JSON.stringify({ id: sample.id, picks: sample.picks.length, history, js: stats(times) }))
}
