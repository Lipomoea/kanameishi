import assert from 'node:assert/strict'
import test from 'node:test'
import { buildKmaAdjacency, buildNiedAdjacency, buildPalertAdjacency, getDetectionNeighbors } from '../src/features/stations/StationAdjacency.js'
import { calcBearingDeg, calcDistanceKm } from '../src/utils/Geo.js'

// Independent, exhaustive reference. Preserve input order on ties, including colocated stations.
function compare(points) {
    const kma = buildKmaAdjacency(points.map(([latitude, longitude]) => ({ latitude, longitude })))
    const nied = buildNiedAdjacency(points)
    const names = points.map((_, i) => 'S' + (points.length - i))
    const palert = buildPalertAdjacency(Object.fromEntries(points.map((latLng, i) => [names[i], { latLng }])))
    assert.equal(Object.keys(kma).length, points.length)
    for(const [i, center] of points.entries()) {
        const all = points.map((point, index) => ({
            index, distance: calcDistanceKm(center, point),
            direction: Math.floor(((calcBearingDeg(center, point) + 45) % 360) / 90)
        })).sort((a, b) => a.distance - b.distance)
        const local = all.filter(x => x.distance <= 30)
        const extra = all.filter(x => x.distance > 30 && x.distance <= 40)
        assert.deepEqual(kma[i], local.map(x => x.index))
        for(const graph of [nied, palert]) {
            const japan = graph === nied
            const id = j => japan ? j : names[j]
            const detect = local.concat(extra.slice(0, Math.max(0, (japan ? 2 : 4) - local.length)))
            if(japan) detect.splice(6)
            assert.deepEqual(graph.detection[id(i)], {
                ids: detect.map(x => id(x.index)),
                tolerances: Float64Array.from(detect, x => x.distance / 3.5 * 1000 + 2000)
            })
            const selected = new Set(local)
            for(let direction = 0; direction < 4; direction++) {
                const inSector = all.filter(x => x.index !== i && x.direction === direction &&
                    x.distance <= (japan ? 300 : 100))
                for(const x of inSector.slice(0, japan ? 2 : 3)) selected.add(x)
            }
            const hypo = all.filter(x => selected.has(x))
            assert.deepEqual(graph.hypocenter[id(i)], {
                ids: hypo.map(x => id(x.index)),
                distances: Float64Array.from(hypo, x => x.distance)
            })
        }
    }
}

test('detection keeps tolerance indices across missing, quiet and ineligible neighbors', () => {
    const row = { ids: ['A', 'B', 'C', 'D'], tolerances: new Float64Array([5, 10, 15, 20]) }
    const stations = {
        B: { activity: 0, triggerStamp: 100, level: 0 },
        C: { activity: 1, triggerStamp: 100, level: -1 },
        D: { activity: 1, triggerStamp: 120, level: 0 }
    }
    const read = triggerStamp => getDetectionNeighbors({ triggerStamp }, row, stations, s => s?.level >= 0)
    assert.deepEqual(read(100), { count: 2, compatible: [stations.D] })
    assert.deepEqual(read(99), { count: 2, compatible: [] })
    assert.deepEqual(read(0), { count: 2, compatible: [] })
})

test('KMA uses numeric bounds for station coordinates transmitted as strings', () => {
    const roster = [
        { latitude: '36.05', longitude: '127.51' },
        { latitude: '36.08', longitude: '127.50' },
        { latitude: '36.58', longitude: '127.50' }
    ]
    assert.deepEqual(buildKmaAdjacency(roster), { 0: [0, 1], 1: [1, 0], 2: [2] })
})

const degrees = km => km / 6371.0088 * 180 / Math.PI
test('adjacency keeps identity, ties and sparse stations across roster replacement', () => {
    const points = [[24, 121], [24, 121], [24.1, 121], [23.9, 121], [25, 123], [40, 142]]
    for(const roster of [[], [[0, 0]], points, points.toReversed(), points.slice(1, 4)]) compare(roster)
    compare([[0, 179.94], [0, -179.98], [0, 179], [0, 178], [0, -179.3]])
    compare([[89.9, 0], [89.9, 180], [89, -170], [88.3, 50], [87.7, 25]])
    compare([[-75, 15], [-75, 16], [-75, 16.37], [-75, 18.44], [-75, 25.15]])
    compare(Array.from({ length: 130 }, (_, i) => [0, (i % 3 - 1) * 0.1]))
})
test('adjacency respects distance and azimuth boundaries and fills each direction independently', () => {
    for(const radius of [30, 40, 100, 300]) for(const delta of [-1e-8, 0, 1e-8]) {
        const d = degrees(radius + delta)
        compare([[0, 0], [0, d], [d, 0], [-d, 0], [0, -d]])
    }
    const points = [[0, 0]]
    for(const bearing of [45, 135, 225, 315]) for(const delta of [-1e-8, 0, 1e-8]) {
        const a = (bearing + delta) * Math.PI / 180, d = 65 / 6371.0088
        points.push([Math.asin(Math.sin(d) * Math.cos(a)) * 180 / Math.PI,
            Math.atan2(Math.sin(a) * Math.sin(d), Math.cos(d)) * 180 / Math.PI])
    }
    compare(points)
    compare([0, 31, 32, 35, 36, 41, 65, 101, 152, 210, 285].map(km => [degrees(km), 0]))
})

test('multi-pass results preserve order across index partitions and sparse directions', () => {
    const points = Array.from({ length: 223 }, (_, i) => [
        35 + Math.sin(i * 13) * (i % 11) / 4, 137 + Math.cos(i * 17) * (i % 19) / 4
    ])
    compare(points)
    compare(points.toReversed())
})
