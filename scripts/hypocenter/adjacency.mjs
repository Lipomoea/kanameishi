// node --experimental-vm-modules --expose-gc scripts/hypocenter/adjacency.mjs
import assert from 'node:assert/strict'
import { archives, read, sha, stats } from './runtime.mjs'
import { niedList, palertStations } from './detectors.mjs'
import { buildNiedAdjacency, buildPalertAdjacency, buildKmaAdjacency } from '../../src/features/stations/StationAdjacency.js'

const repeats = Number(process.env.REPEATS || 11)
assert(Number.isSafeInteger(repeats) && repeats > 0)
assert(global.gc, 'Use --expose-gc')
const baseline = process.env.ADJACENCY_BASELINE && new Map(
    read(process.env.ADJACENCY_BASELINE).trim().split(/\r?\n/).map(line => {
        const { name, digest } = JSON.parse(line)
        return [name, digest]
    })
)

function memory() {
    global.gc()
    global.gc()
    const { heapUsed, arrayBuffers } = process.memoryUsage()
    return heapUsed + arrayBuffers
}
function digest(graph) {
    if(!graph.hypocenter) return sha(JSON.stringify(graph.detection))
    return sha(JSON.stringify(Object.keys(graph.detection).map(id => [
        id, graph.detection[id].ids, [...graph.detection[id].tolerances],
        graph.hypocenter[id].ids, [...graph.hypocenter[id].distances]
    ])))
}
function measure(name, build) {
    const builds = [], copies = []
    let expected
    for(let i = -2; i < repeats; i++) {
        const start = performance.now()
        const graph = build()
        const end = performance.now()
        const init = graph.hypocenter && structuredClone({ adjStations: graph.hypocenter })
        if(i >= 0) {
            builds.push(end - start)
            if(init) copies.push(performance.now() - end)
        }
        const hash = digest(graph)
        expected ??= hash
        assert.equal(hash, expected)
    }
    if(baseline) {
        assert.equal(expected, baseline.get(name), name + ' adjacency changed')
        baseline.delete(name)
    }
    return { name, digest: expected, buildMs: stats(builds), cloneMs: stats(copies) }
}
async function profile(name, build) {
    const result = measure(name, build)
    await new Promise(resolve => setImmediate(resolve))
    const start = memory()
    const graph = build()
    const main = memory()
    const clone = graph.hypocenter && structuredClone({ adjStations: graph.hypocenter })
    const end = clone ? memory() : main
    assert.equal(digest(graph), result.digest)
    if(clone) assert.deepEqual(clone.adjStations, graph.hypocenter)
    console.log(JSON.stringify({ ...result, mainBytes: main - start, cloneBytes: end - main }))
}

await profile('NIED', () => buildNiedAdjacency(niedList))
const files = JSON.parse(read(archives + '/palert-expanded-20261125.local/manifest.json')).events
const seen = new Set()
for(const { rosterFile, rosterHash } of files) {
    const text = read(rosterFile)
    assert.equal(sha(text), rosterHash)
    const stations = palertStations(JSON.parse(text).staInfos)
    const key = sha(JSON.stringify(stations))
    if(seen.has(key)) continue
    seen.add(key)
    await profile('P-Alert ' + Object.keys(stations).length, () => buildPalertAdjacency(stations))
}
// No archived KMA feed is required for a repeatable spatial query workload.
const grid = Array.from({ length: 400 }, (_, i) => ({
    latitude: 34 + Math.floor(i / 20) / 5, longitude: 126 + (i % 20) / 5
}))
await profile('KMA synthetic 20x20', () => ({ detection: buildKmaAdjacency(grid) }))
if(baseline) assert.equal(baseline.size, 0, 'Missing roster from baseline')
