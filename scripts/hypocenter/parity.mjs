// Portable fixtures for both networks, independent of the local replay archives.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { FindNiedHypocenter, FindPalertHypocenter, load } from './runtime.mjs'
import { createHypocenterWasm, wasmUrl } from '../../src/wasm/HypocenterWasm.js'
import { calcReachTime } from '../../src/utils/WaveTravel.js'

const engine = await createHypocenterWasm(readFileSync(wasmUrl))
const { calcDistanceKm } = await load('src/utils/Utils.js')
const stamp = 1789377644123
const center = { lat: 24.2, lng: 121.5, depth: 30 }

for(const Base of [FindNiedHypocenter, FindPalertHypocenter]) {
    const nied = Base === FindNiedHypocenter
    const id = i => nied ? i : 'A' + i
    const inactive = [0, 1, 2].map(i => ({
        id: id(200 + i), updateStamp: stamp + 30000, latLng: [24.2, 121.5 + i * 0.01],
        nonQuietBoundaryStamp: i === 0 ? stamp + 90000 : stamp - 10000
    }))
    const f = new Base(inactive, {})
    function makePicks(n, weak = false) {
        return Array.from({ length: n }, (_, i) => {
            const latLng = [24.2 + Math.cos(i) * (i + 1) / 60, 121.5 + Math.sin(i) * (i + 1) / 60]
            const dist = calcDistanceKm([center.lat, center.lng], latLng)
            const phase = i % 4 !== 2
            const triggerStamp = stamp + Math.round(calcReachTime(phase, 30, dist) * 1000) + i % 7 * 30
            const stationId = id(i)
            const metrics = nied ? { maxAscend: weak ? 1 : 5, maxLevel: 8 }
                : { maxLevel: weak ? 3 : 11, secondMaxLevel: i % 10 }
            return { stationId, pickId: stationId + ':' + triggerStamp, latLng, triggerStamp,
                ...metrics, densityWeight: 1 / Math.sqrt(1 + i % 5) }
        }).sort((a,b) => a.triggerStamp - b.triggerStamp)
    }
    function compare(picks, initial, previous) {
        const maps = f.createPreviousWaveMaps(previous)
        const expected = f.findBestHypocenterWithEffectivePicks(picks, initial, maps, previous)
        const result = engine.solve(f, picks, initial, maps, previous)
        assert.deepStrictEqual(result, expected)
        return result
    }

    test(Base.name + ' independent seeds, inactive stations, PREV and no weighted anchors', () => {
        const picks = makePicks(12)
        // Co-locate an eligible station with the only P-Alert reference pick.
        inactive[1].latLng = picks.find(p => p.stationId === id(9)).latLng
        assert.equal(f.getInactivePenaltyCandidates(picks).length, nied ? 3 : 2)
        const result = compare(picks, null, null)
        assert(Number.isFinite(result.score))
        assert(result.inactivePenalty > 0)
        const large = makePicks(120)
        const { previousResults } = compare(large, center, null)
        previousResults.S.hypocenter = { ...center, depth: 130 }
        compare(large, null, previousResults)
        assert.equal(compare(makePicks(6, true), center, null).score, Infinity)
    })

    test(Base.name + ' duplicate phases retain the original pick in the output', () => {
        const picks = makePicks(20)
        const first = picks[0]
        const triggerStamp = first.triggerStamp + 1
        picks.splice(1, 0, { ...first, triggerStamp, pickId: first.stationId + ':' + triggerStamp })
        const result = compare(picks, center, null)
        assert(result.pickResults.some(p => p.excludedReason === 'duplicate-phase'))
        compare(picks, center, result.previousResults)
    })

    test(Base.name + ' a malformed coordinate falls back for one fit only', () => {
        const picks = makePicks(8)
        const invalid = picks.map((pick, i) => i ? pick : { ...pick, latLng: [NaN, 0] })
        assert.equal(engine.solve(f, invalid, center), null)
        assert(Number.isFinite(compare(picks, center, null).score))
    })
}
