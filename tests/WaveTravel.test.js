import assert from 'node:assert/strict'
import test from 'node:test'
import tables from '../src/utils/TravelTimes.js'
import { calcReachTime, calcReachTimeByTable, calcWaveDistance, getTravelTimeNodes, selectTravelTimeTable } from '../src/utils/WaveTravel.js'

test('depth profiles match both tables at every original distance including both 2000 km endpoints', () => {
    for(const table of [tables.jma2001, tables.jb]) {
        for(const depth of [0, 4, 13, 195, 600, 700]) {
            const { distances, pTimes, sTimes } = getTravelTimeNodes(table, depth)
            assert.equal(distances, table.distances)
            for(const [i, distance] of distances.entries()) {
                assert.ok(Math.abs(pTimes[i] - calcReachTimeByTable(table, true, depth, distance)) < 1e-9)
                assert.ok(Math.abs(sTimes[i] - calcReachTimeByTable(table, false, depth, distance)) < 1e-9)
            }
        }
    }
})

for(const isPWave of [true, false]) {
    const phase = isPWave ? 'P' : 'S'
    test(`${phase} uses JMA through 2000 km and JB beyond, with unmodified travel times`, () => {
        for(const distance of [0, 100, 1999.99, 2000, 2000.01, 3000, 10000]) {
            const table = distance <= 2000 ? tables.jma2001 : tables.jb
            assert.equal(selectTravelTimeTable(distance), table)
            for(const depth of [0, 4, 10, 600, 700]) {
                const elapsed = calcReachTime(isPWave, depth, distance)
                assert.equal(elapsed, calcReachTimeByTable(table, isPWave, depth, distance))
                if(distance === 100 || distance === 3000) {
                    assert.ok(Math.abs(calcWaveDistance(isPWave, depth, elapsed).radius - distance) < 1e-6)
                }
            }
        }
    })

    test(`${phase} tracks surface arrival without dividing by zero at zero depth`, () => {
        const arrival = calcReachTime(isPWave, 10, 0)
        assert.deepEqual(calcWaveDistance(isPWave, 10, 0), { reach: 0, radius: 0 })
        assert.deepEqual(calcWaveDistance(isPWave, 10, arrival / 2), { reach: 0.5, radius: 0 })
        assert.deepEqual(calcWaveDistance(isPWave, 10, arrival), { reach: 1, radius: 0 })
        assert.deepEqual(calcWaveDistance(isPWave, 0, 0), { reach: 1, radius: 0 })
    })

    test(`${phase} continues beyond the last JB distance so the wave can leave the map`, () => {
        const lastDistance = tables.jb.distances.at(-1)
        const arrival = calcReachTime(isPWave, 10, lastDistance)
        assert.ok(calcWaveDistance(isPWave, 10, arrival + 1).radius > lastDistance)
    })

    test(`${phase} holds the wavefront at 2000 km during the time gap at 4 km depth`, () => {
        const start = calcReachTime(isPWave, 4, 2000)
        const end = calcReachTimeByTable(tables.jb, isPWave, 4, 2000)
        assert.ok(start < end)
        assert.equal(calcWaveDistance(isPWave, 4, 0).radius, 0)
        assert.ok(calcWaveDistance(isPWave, 4, start - 0.01).radius < 2000)
        assert.deepEqual(calcWaveDistance(isPWave, 4, (start + end) / 2), { reach: 1, radius: 2000 })
        assert.ok(calcWaveDistance(isPWave, 4, end + 0.01).radius > 2000)
    })
}
