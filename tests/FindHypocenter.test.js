import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { selectTravelTimeTable } from '../src/utils/WaveTravel.js'
import { calcDistanceKm } from '../src/utils/Geo.js'

// Use fixed travel-time residuals so these tests exercise association independently of fitting.
const source = name => readFileSync(new URL(`../src/classes/${name}.js`, import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace('export ', '')
const { FindHypocenter, niedHypocenterProfile, palertHypocenterProfile } = new Function('calcLngDiff', 'selectTravelTimeTable', 'calcDistanceKm', `
    ${source('FindHypocenter')}
    ${source('NiedHypocenterProfile')}
    ${source('PalertHypocenterProfile')}
    return { FindHypocenter, niedHypocenterProfile, palertHypocenterProfile }
`)((a, b) => Math.abs(a - b), selectTravelTimeTable, calcDistanceKm)

function setup(profile, neighbors = []) {
    const id = n => profile === niedHypocenterProfile ? n : String(n)
    const pick = n => ({
        stationId: id(n), pickId: `${id(n)}:10000`, triggerStamp: 10000, latLng: [37, 139],
    })
    const finder = new FindHypocenter([], {
        [id(1197)]: { ids: neighbors.map(id), distances: new Float64Array(neighbors.length).fill(10) },
    }, profile)
    const addCluster = (n, P, S, count = 5) => {
        const stations = Array.from({ length: count }, (_, i) => pick(i === 0 ? n : n * 100 + i))
        stations.forEach(station => finder.addPickToStationIndex(station))
        const cluster = finder.createCluster(stations)
        if(P) {
            cluster.result = P
            cluster.matchResults = [P, S]
        }
        return cluster
    }
    finder.calcPickOriginOptions = (station, hypo) => {
        const residual = hypo.errors[station.stationId] ?? hypo.errors.own
        return { distance: 10, P: { originStamp: 1000 + residual }, S: { originStamp: 1000 - 20000 } }
    }
    const incoming = pick(1197)
    const assign = () => {
        finder.upsertPickCandidate(incoming, true)
        return finder.pickClusterMap.get(incoming.pickId)
    }
    return { finder, pick, addCluster, assign }
}

const solution = (own, neighbors = {}) => ({
    hypocenter: { lat: 37, lng: 139, depth: 10, errors: { own, ...neighbors } },
    originStamp: 1000, score: 1, pickResults: [],
})

for(const [name, profile] of [['NIED', niedHypocenterProfile], ['P-Alert', palertHypocenterProfile]]) {
    test(`${name} density excludes long links while association uses their actual distances`, () => {
        const { finder, pick, addCluster } = setup(profile, [1, 2, 3])
        const incoming = pick(1197)
        const row = finder.adjStations[incoming.stationId]
        row.distances.set([0, 30, 70])
        assert.equal(FindHypocenter.calcStationDensityWeights(finder.adjStations)[incoming.stationId], 1 / Math.sqrt(2))
        addCluster(1, null, null, 1)
        addCluster(2, null, null, 1)
        const far = addCluster(3, null, null, 1)
        incoming.triggerStamp += 22000
        assert.deepEqual(finder.findNeighborClusters(incoming), [far])
        incoming.triggerStamp++
        assert.deepEqual(finder.findNeighborClusters(incoming), [])
    })

    test(`${name} breadth includes non-neighbors once per station and stops at 50 stations`, () => {
        const { finder, pick } = setup(profile)
        for(const count of [1, 2, 5, 49, 50]) {
            const picks = Array.from({ length: count }, (_, i) => ({
                ...pick(i), latLng: [35, 135 + i * (count <= 5 ? 1 : 0.001)]
            }))
            const distances = picks.flatMap((a, i) =>
                picks.slice(0, i).map(b => calcDistanceKm(a.latLng, b.latLng)))
            const breadth = distances.reduce((sum, d) => sum + d, 0) / (distances.length || 1)
            const ctx = finder.createInactivePenaltyContext([...picks, { ...picks[0], pickId: 'duplicate' }])
            assert.equal(ctx.stationCount, count)
            assert.equal(ctx.inactivePenaltyWeight, profile.parameters.penaltyFullWeight *
                Math.max(0, 1 - (count + breadth / 10) / 50))
        }
    })

    test(`${name} station 1197 cannot bridge Iwate and Niigata through the alternate solution`, () => {
        const { addCluster, assign, finder } = setup(profile, [29])
        addCluster(26, solution(5766), solution(2338))
        const iwate = addCluster(29, solution(23915), solution(23915))
        assert.equal(assign(), iwate)
        assert.equal(finder.clusters.length, 2)
    })

    test(`${name} the same pick without an adjacent cluster can join through the alternate solution`, () => {
        const { addCluster, assign } = setup(profile)
        const niigata = addCluster(26, solution(5766), solution(2338))
        addCluster(29, solution(23915), solution(23915))
        assert.equal(assign(), niigata)
    })

    test(`${name} the Kumamoto alternate solution can absorb a three-station cluster`, () => {
        const { addCluster, assign, finder } = setup(profile, [10])
        addCluster(9, solution(5149), solution(1367))
        addCluster(10, null, null, 3)
        assert.equal(finder.getClusterStationCount(assign()), 9)
        assert.equal(finder.clusters.length, 1)
    })

    test(`${name} count distinct stations in each neighbor before adding the incoming pick`, () => {
        const { addCluster, assign, finder, pick } = setup(profile, [10, 11])
        addCluster(9, solution(6000), solution(1000))
        addCluster(10, null, null, 3)
        const four = addCluster(11, null, null, 4)
        finder.addPickToCluster({ ...pick(11), pickId: '11:9000', triggerStamp: 9000 }, four)
        assert.equal(finder.getClusterStationCount(assign()), 13)
        assert.equal(finder.clusters.length, 1)
    })

    test(`${name} one five-station neighbor blocks alternate matches even before its first fit`, () => {
        const { addCluster, assign, finder } = setup(profile, [10, 11])
        const other = addCluster(9, solution(6000), solution(1000))
        addCluster(10, null, null, 4)
        addCluster(11, null, null, 5)
        assert.equal(finder.getClusterStationCount(assign()), 10)
        assert.ok(finder.clusters.includes(other))
        assert.equal(finder.clusters.length, 2)
    })

    test(`${name} a winning solution can still connect two clusters`, () => {
        const { addCluster, assign, finder } = setup(profile, [29])
        addCluster(26, solution(5000), solution(9000))
        addCluster(29, solution(9000), solution(100))
        assert.equal(assign().picks.length, 11)
        assert.equal(finder.clusters.length, 1)
    })

    test(`${name} each branch must explain the entire neighborhood on its own`, () => {
        const { finder, addCluster, assign, pick } = setup(profile, [1, 2])
        finder.setTriggerStations([pick(1), pick(2)])
        addCluster(26, solution(0, { 1: 0, 2: 9000 }), solution(0, { 1: 9000, 2: 0 }))
        const consistent = addCluster(29, solution(9000), solution(1700))
        assert.equal(assign(), consistent)
    })

    test(`${name} mean residual ties include 500 / n ms for distinct triggered stations`, () => {
        for(const n of [2, 3, 8]) {
            const ids = Array.from({ length: n - 1 }, (_, i) => i + 1)
            for(const extra of [0, 1]) {
                const { finder, addCluster, pick } = setup(profile, [1197, ...ids, 1, 99])
                finder.setTriggerStations([pick(1197), ...ids.map(pick)])
                // Total residuals are 1000 and 1500 (+1) ms, with opposite own-pick preference.
                const bestMean = addCluster(26, solution(1000, Object.fromEntries(ids.map(id => [id, 0]))))
                const bestOwn = addCluster(29, solution(0, { 1: 1500 + extra }))
                assert.equal(finder.findBestMatchingCluster(pick(1197)), extra ? bestMean : bestOwn)
            }
        }
    })

    test(`${name} own-pick tie tolerance stays at 500 ms with or without neighbors`, () => {
        const { finder, addCluster, pick } = setup(profile, [1, 2])
        const first = addCluster(26, solution(500, { 1: 0, 2: 0 }))
        addCluster(29, solution(0, { 1: 250, 2: 250 }))
        assert.equal(finder.findBestMatchingCluster(pick(1197)), first)
        finder.setTriggerStations([pick(1), pick(2)])
        assert.equal(finder.findBestMatchingCluster(pick(1197)), first)
    })

    test(`${name} Kamaishi cannot bridge Ibaraki and dormant Aomori through the main solution`, () => {
        const { finder, addCluster, assign, pick } = setup(profile, [1307, 483])
        finder.setTriggerStations([pick(1307), pick(483)])
        const ibaraki = addCluster(483, solution(4476, { 1307: 3357, 483: 2156 }))
        const aomori = addCluster(67, solution(3144, { 1307: 4576, 483: 3123 }))
        aomori.dormantSince = 1000
        assert.equal(assign(), ibaraki)
        assert.equal(finder.clusters.length, 2)
    })

    test(`${name} both merge paths preserve the base ID without consuming new IDs`, () => {
        const { finder, addCluster, pick } = setup(profile)
        const first = addCluster(1, solution(0), null, 5)
        const base = addCluster(2, solution(0), null, 6)
        const merged = finder.mergeAdjacentClusters(pick(1197), [first, base], true)
        assert.equal(merged.id, base.id)
        const other = addCluster(3, solution(0))
        assert.equal(other.id, 3)
        merged.result = solution(0)
        finder.canMergeClusterResults = () => true
        finder.refreshClusterResults = () => {}
        finder.mergeCloseClusters()
        assert.deepEqual(finder.clusters.map(cluster => cluster.id), [base.id])
        assert.equal(finder.createCluster([]).id, 4)
    })

    test(`${name} a failed branch can seed the next search but cannot attract picks`, () => {
        const { finder, pick, assign } = setup(profile)
        const cluster = finder.createCluster([1, 2, 3, 4, 5].map(pick))
        const P = solution(9000), S = solution(1000)
        const fit = branch => {
            cluster.dirty = true
            finder.findBestHypocenterWithEffectivePicks = () => ({ ...P, previousResults: { P, S: branch } })
            finder.refreshClusterResults()
        }
        fit(S)
        assert.equal(finder.findBestMatchingCluster(pick(1197)), cluster)
        fit({ ...S, score: Infinity })
        assert.equal(cluster.previousResults.S, S)
        assert.notEqual(assign(), cluster)
        assert.equal(finder.clusters.length, 2)
    })
}
