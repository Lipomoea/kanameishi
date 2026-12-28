import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computed, effectScope, markRaw, nextTick, reactive, ref, shallowReactive, watch } from 'vue'
import { compareFloat } from '../src/utils/Rounding.js'
import * as adjacency from '../src/features/stations/StationAdjacency.js'
import { StationFrameQueue } from '../src/features/stations/StationFrameQueue.js'
import { summarizePicks, useHypocenterGraphs } from '../src/features/stations/HypocenterGraphs.js'
import * as mapZoom from '../src/features/map/MapZoomController.js'
import { createInferenceLayers, createZoomMap } from './fixtures/MapZoom.js'

const startStamp = 1700000000000
const stationInfos = [{ station: 'first', lat: 23, lon: 121 }, { station: 'second', lat: 24, lon: 121 }]
const layerSource = readFileSync(new URL('../src/classes/TaiwanSeisNetLayers.js', import.meta.url), 'utf8')
    .replace(/^import[^\n]*\n/gm, '').replace(/^export /gm, '')
const TaiwanSeisNetLayers = new Function('computed', 'shallowReactive', 'watch', 'exactRound', layerSource + '\nreturn TaiwanSeisNetLayers;')(
    computed, shallowReactive, watch, (value, digits) => Number(value.toFixed(digits))
)
const frameTime = timestamp => new Date(timestamp + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
const settle = async () => { await Promise.resolve(); await nextTick() }
const setup = context => {
    const source = readFileSync(new URL('../src/components/components/PalertNet.vue', import.meta.url), 'utf8')
        .match(/<script setup>([\s\S]*?)<\/script>/)[1]
        .replace(/^import[^\n]*\n/gm, '')
        .replaceAll('import.meta.url', 'componentUrl')
    const scope = effectScope()
    const map = markRaw(createZoomMap())
    const { L, markers } = createInferenceLayers()
    const status = reactive({ map: null, seisNetReplayDelay: 0, isActive: { palertNet: false } })
    const settings = reactive({
        advancedSettings: { fallbackSvgStationRender: true },
        mainSettings: {
            displaySeisNet: { palertNet: true, palertSensitivity: 0, palertHypoInf: false, httpDataPriority: 'realtime' },
            onShake: {},
        },
    })
    const hypocenterGraphs = scope.run(() => useHypocenterGraphs(settings, () => 10))
    const provided = {
        hypocenterGraphs,
        palertUpdateTime: ref('1970-01-01 08:00:00'), palertMaxShindo: ref('?'),
        palertPeriodMaxShindo: ref('?'), palertPeriodBarClass: ref('gray'), activeEewList: ref([]),
        setView() {}, handleTempEqlists() {},
        isDrawerOpen: ref(false), getVisibleMapSize: () => ({ x: 1200, y: 800 }),
        taiwanSeisNetLayers: scope.run(() => new TaiwanSeisNetLayers(ref(false), () => {})),
    }
    const mounted = [], unmounted = [], listRequests = [], dataRequests = [], created = [], updates = []
    const timers = new Map()
    let timerId = 0
    class FakeStation {
        constructor(stationMap, id, latLng) {
            assert.equal(stationMap, map)
            this.id = id
            this.latLng = latLng
            this.level = this.holdLevel = this.recentMaxLevel = -1
            this.activity = 0
            this.isActive = false
            created.push(this)
        }
        update(frame, missingSeconds, render) { updates.push({ id: this.id, ...frame, missingSeconds, render }) }
        clearHistory() {}
        clearRecentData() {}
        updateHoldLevel() {}
        render() {}
        terminate() { this.terminated = true }
    }
    const dependencies = {
        ...mapZoom, ...adjacency, summarizePicks,
        reactive, computed, watch, StationFrameQueue,
        componentUrl: new URL('../src/components/components/PalertNet.vue', import.meta.url).href,
        onMounted: callback => mounted.push(callback),
        onBeforeUnmount: callback => unmounted.push(callback),
        inject: name => provided[name],
        useStatusStore: () => status,
        useSettingsStore: () => settings,
        useTimeStore: () => ({ getTimeStamp: () => startStamp }),
        isNetworkPeriodActive: () => false,
        Palert: {
            getStationList: () => new Promise(resolve => listRequests.push({ resolve })),
            getRealtimeData: (type, recordTime) => new Promise(resolve => dataRequests.push({ type, recordTime, resolve })),
        },
        PalertStation: FakeStation, simpleIcon: ref(false),
        TaiwanGridCanvasLayer: { getGridColorByLevel: () => 'green' },
        L, infHypoIconUrl: '', shouldDisplayInferredHypocenter: () => true,
        document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
        getShindoFromLevel: String, getPalertLevelFromPgaPgv: () => 0, stampToTime: frameTime,
        setInterval: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId },
        setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId },
        clearInterval: id => timers.delete(id), clearTimeout: id => timers.delete(id),
    }
    const state = scope.run(() => new Function(...Object.keys(dependencies), source + `
        return {
            stations, stationList, stationArray, fetchStationList, fetchRealtimeData, renderInferredHypocenters,
            pending: () => pendingStationFrame,
        };
    `)(...Object.values(dependencies)))
    mounted.forEach(callback => callback())
    let stopped = false
    const stop = () => {
        if(stopped) return
        stopped = true
        unmounted.forEach(callback => callback())
        scope.stop()
    }
    context.after(stop)
    return {
        ...state, map, markers, status, settings, created, updates, provided, dataRequests, stop,
        receiveList: async (items = stationInfos, version = 'test-roster') => {
            listRequests[0].resolve({ version, staInfos: structuredClone(items) })
            await settle()
        },
        refreshList: async (items = stationInfos, version = 'test-roster') => {
            const pending = state.fetchStationList()
            listRequests.at(-1).resolve({ version, staInfos: structuredClone(items) })
            await pending
            await settle()
        },
        receiveFrame: async (timestamp = startStamp, pgaData = { first: 0, second: 1 }, pgvData = null) => {
            const pending = state.fetchRealtimeData()
            dataRequests.at(-1).resolve({ timestamp, dataVals: pgaData })
            await settle()
            if(pgvData) {
                const request = dataRequests.at(-1)
                assert.equal(request.type, 1)
                assert.equal(request.recordTime, timestamp / 1000)
                request.resolve({ timestamp, dataVals: pgvData })
            }
            await pending
            await settle()
        },
    }
}

test('P-Alert reuses reactive stations until the roster changes and matches readings by ID', async context => {
    const app = setup(context)
    app.status.map = app.map
    await app.receiveList()
    const layers = app.provided.taiwanSeisNetLayers
    const original = app.stationArray.value
    const combined = layers.getStations()
    assert.equal(combined[0], original[0])
    assert.equal(original[0], app.stations.first)
    app.stations.first.holdLevel = 8
    await app.receiveFrame()
    assert.equal(app.provided.palertMaxShindo.value, '8')
    await app.refreshList()
    assert.equal(app.stationArray.value, original)
    assert.equal(layers.getStations(), combined)

    await app.refreshList(stationInfos.toReversed(), 'replacement')
    const replacement = app.stationArray.value
    assert.notEqual(replacement, original)
    assert.notEqual(layers.getStations(), combined)
    assert.deepEqual(layers.getStations(), replacement)
    assert.equal(replacement[0], app.stations.second)
    assert.notEqual(replacement[0], original[1])
    assert.ok(original.every(station => station.terminated))
    await app.receiveFrame(startStamp + 1000, { first: 100, second: 0 }, { first: 5, second: 0 })
    assert.deepEqual(app.updates.slice(2).map(({ id, pga, pgv }) => [id, pga, pgv]), [
        ['second', 0, 0], ['first', 100, 5],
    ])
    assert.equal(app.stationArray.value, replacement)
})

const createStation = (palertLevelHold = 1) => {
    const source = readFileSync(new URL('../src/classes/StationClasses.js', import.meta.url), 'utf8')
    const code = source.slice(source.indexOf('class PalertStation'), source.indexOf('export class TremStation'))
    const displaySeisNet = { palertLevelHold }
    const Station = new Function('settingsStore', 'markRaw', 'getShindoFromLevel', 'compareFloat',
        code + '\nreturn PalertStation;')({ mainSettings: { displaySeisNet } }, markRaw, String, compareFloat)
    const station = reactive(new Station({}, 'first', [23, 121], true))
    const update = (second, level, missing = 0) =>
        station.update({ timestamp: startStamp + second * 1000, pga: 1, pgv: null, level }, missing)
    return { station, displaySeisNet, update }
}

test('P-Alert keeps the 12-sample activity and 60-sample peak windows across gaps', () => {
    const { station, update } = createStation()
    update(0, 10)
    update(11, 5, 10)
    assert.equal(station.activity, 2)
    assert.equal(station.holdLevel, 5)
    assert.deepEqual(station.recentData[1], { timestamp: startStamp + 10000, pga: null, pgv: null, level: -1 })
    update(12, 5)
    assert.equal(station.activity, 0)
    update(59, 6, 46)
    assert.equal(station.recentMaxLevel, 10)
    assert.equal(station.activity, 0.2)
    update(60, 7)
    assert.equal(station.recentMaxLevel, 7)
    assert.equal(station.activity, 0.5)
    update(60, 20)
    update(50, 20)
    assert.equal(station.recentData.length, 60)
    assert.equal(station.recentData[0].level, 7)
    update(121, 3, 60)
    assert.equal(station.recentData.length, 60)
    assert.equal(station.recentData.at(-1).timestamp, startStamp + 62000)
    assert.equal(station.activity, 0)
    assert.equal(station.recentMaxLevel, 3)
})

test('P-Alert counts missing frames in the hold window and recalculates when the setting changes', () => {
    const { station, displaySeisNet, update } = createStation(5)
    update(0, 9)
    update(4.1, 8, 3)
    assert.equal(station.holdLevel, 9)
    assert.equal(station.activity, 1.5)
    update(5.1, 3)
    assert.equal(station.holdLevel, 8)
    displaySeisNet.palertLevelHold = 1
    station.updateHoldLevel()
    assert.equal(station.holdLevel, 3)
    displaySeisNet.palertLevelHold = 60
    station.updateHoldLevel()
    assert.equal(station.holdLevel, 9)
    station.clearHistory()
    assert.equal(station.holdLevel, -1)
    assert.equal(station.recentMaxLevel, -1)
    assert.equal(station.activity, 0)
    update(0, 8)
    assert.equal(station.activity, 1)
    assert.equal(station.holdLevel, 8)
})

test('P-Alert counts each accepted sub-second update as one frame in the hold window', () => {
    const { station, update } = createStation(5)
    update(0, 9)
    update(0.5, 8)
    update(1, 3)
    update(2, 3)
    update(3, 3)
    assert.equal(station.holdLevel, 9)
    update(4, 3)
    assert.equal(station.holdLevel, 8)
})

test('P-Alert anchors the shared grid by trigger peak and colors it by held level', async context => {
    const app = setup(context)
    app.status.map = app.map
    await app.receiveList([stationInfos[0], { station: 'second', lat: 23.25, lon: 121.25 }])
    const { first, second } = app.stations
    const layers = app.provided.taiwanSeisNetLayers
    const trem = reactive({ third: { isActive: true, latLng: [23.1, 121.1], level: 9 } })
    const unregisterTrem = layers.registerSource('trem', computed(() => Object.values(trem)), station => station.level)
    const combined = layers.getStations()
    assert.deepEqual(combined, [first, second, trem.third])
    Object.assign(first, { isActive: true, holdLevel: 10, maxLevel: 10 })
    Object.assign(second, { isActive: true, holdLevel: 6, maxLevel: 14 })
    await nextTick()
    assert.deepEqual(layers.grids, [{ latLng: [23.25, 121.25], level: 10 }])

    first.holdLevel = 7
    second.isActive = false
    await nextTick()
    assert.deepEqual(layers.grids, [{ latLng: [23.25, 121.25], level: 9 }])

    first.isActive = trem.third.isActive = false
    await nextTick()
    assert.equal(layers.decimal, null)
    first.isActive = trem.third.isActive = true
    trem.third.level = 11
    await nextTick()
    assert.deepEqual(layers.grids, [{ latLng: [23.1, 121.1], level: 11 }])
    assert.equal(layers.getStations(), combined)

    trem.third = { isActive: true, latLng: [23.1, 121.1], level: 12 }
    await nextTick()
    assert.notEqual(layers.getStations(), combined)
    assert.equal(layers.getStations()[2], trem.third)
    assert.equal(layers.grids[0].level, 12)
    unregisterTrem()
    await nextTick()
    assert.deepEqual(layers.getStations(), [first, second])
    assert.equal(layers.grids[0].level, 7)
    app.stop()
    await nextTick()
    assert.deepEqual(layers.getStations(), [])
})

test('P-Alert draws inferred markers during pan and cancels pending replacements when disabled', async context => {
    const app = setup(context)
    app.status.map = app.map
    app.settings.mainSettings.displaySeisNet.palertHypoInf = true
    app.settings.effectivePalertHypoInfTextInfo = 0
    app.settings.effectivePalertHypoInfShowGraph = true
    const graphs = app.provided.hypocenterGraphs.graphs
    await nextTick()
    const render = lat => app.renderInferredHypocenters([{ clusterId: lat, updates: 1, score: 1, hypocenter: { depth: 10, lat, lng: 121 } }])
    app.map.fire('movestart')
    render(23)
    app.map.fire('moveend').fire('zoomstart')
    render(24)
    assert.equal(app.status.isActive.palertInfHypo, true)
    assert.deepEqual(app.markers, [[23, 121]])
    assert.deepEqual(graphs.value.map(graph => graph.clusterId), [23])
    app.settings.mainSettings.displaySeisNet.palertHypoInf = false
    await nextTick()
    assert.equal(app.status.isActive.palertInfHypo, false)
    assert.deepEqual(graphs.value, [])
    assert.deepEqual(app.markers, [])
    app.map.fire('zoomend')
    await Promise.resolve()
    assert.deepEqual(app.markers, [])
})

for(const mapFirst of [true, false]) {
    test(`P-Alert applies only the latest complete PGA/PGV pair with ${mapFirst ? 'map' : 'list'} ready first`, async context => {
        const app = setup(context)
        await app.receiveFrame(startStamp)
        await app.receiveFrame(startStamp + 2000, { first: 100, second: 0 }, { first: 5, second: 0 })
        await app.receiveFrame(startStamp + 1000)
        assert.equal(app.pending().timestamp, startStamp + 2000)
        assert.equal(app.provided.palertUpdateTime.value, '1970-01-01 08:00:00')
        if(mapFirst) {
            app.status.map = app.map
            await nextTick()
            await app.receiveList()
        } else {
            await app.receiveList()
            app.status.map = app.map
            await nextTick()
        }
        assert.equal(app.updates.length, 2)
        assert.deepEqual(app.updates.map(({ id, timestamp, pga, pgv, missingSeconds }) => ({ id, timestamp, pga, pgv, missingSeconds })), [
            { id: 'first', timestamp: startStamp + 2000, pga: 100, pgv: 5, missingSeconds: 0 },
            { id: 'second', timestamp: startStamp + 2000, pga: 0, pgv: 0, missingSeconds: 0 },
        ])
        assert.equal(app.provided.palertUpdateTime.value, frameTime(startStamp + 2000))
        assert.equal(app.pending(), null)
        await app.receiveFrame(startStamp + 2000)
        assert.equal(app.updates.length, 2)
        await app.receiveFrame(startStamp + 5000)
        assert.equal(app.updates.length, 4)
        assert.equal(app.updates.at(-1).missingSeconds, 2)
    })
}

test('P-Alert waits for PGV before caching a new high-PGA frame', async context => {
    const app = setup(context)
    await app.receiveFrame(startStamp)
    const pending = app.fetchRealtimeData()
    app.dataRequests.at(-1).resolve({ timestamp: startStamp + 1000, dataVals: { first: 100 } })
    await settle()
    assert.equal(app.pending().timestamp, startStamp)
    app.dataRequests.at(-1).resolve({ timestamp: startStamp + 1000, dataVals: { first: 5 } })
    await pending
    assert.equal(app.pending().timestamp, startStamp + 1000)
    assert.deepEqual(app.pending().pgvData, { first: 5 })
})

for(const change of ['identical', 'version', 'coordinates']) {
    test(`P-Alert ${change === 'identical' ? 'preserves' : 'discards'} initialization cache on ${change} list refresh`, async context => {
        const app = setup(context)
        await app.receiveList()
        await app.receiveFrame()
        await app.refreshList(change === 'coordinates' ? [stationInfos[0]] : stationInfos,
            change === 'version' ? 'new-roster' : 'test-roster')
        app.status.map = app.map
        await nextTick()
        assert.equal(app.updates.length, change === 'identical' ? 2 : 0)
        assert.equal(app.pending(), null)
    })
}

for(const change of ['timeline', 'priority']) {
    test(`P-Alert clears initialization cache on ${change} change and rejects obsolete PGV completions`, async context => {
        const app = setup(context)
        await app.receiveFrame(startStamp + 3000)
        const pending = app.fetchRealtimeData()
        app.dataRequests.at(-1).resolve({ timestamp: startStamp + 4000, dataVals: { first: 100 } })
        await settle()
        const pgvRequest = app.dataRequests.at(-1)
        assert.equal(pgvRequest.type, 1)
        if(change === 'timeline') app.status.seisNetReplayDelay = 1
        else app.settings.mainSettings.displaySeisNet.httpDataPriority = 'complete'
        await nextTick()
        assert.equal(app.pending(), null)
        pgvRequest.resolve({ timestamp: startStamp + 4000, dataVals: { first: 5 } })
        await pending
        assert.equal(app.pending(), null)
        await app.receiveFrame(startStamp)
        await app.receiveList()
        app.status.map = app.map
        await nextTick()
        assert.equal(app.updates.length, 2)
        assert.ok(app.updates.every(update => update.timestamp === startStamp))
    })
}

test('P-Alert clears initialization cache on unmount and ignores late data and list responses', async context => {
    const app = setup(context)
    await app.receiveFrame()
    app.stop()
    assert.equal(app.pending(), null)
    app.dataRequests[0].resolve({ timestamp: startStamp + 1000, dataVals: { first: 1 } })
    await app.receiveList()
    app.status.map = app.map
    await nextTick()
    assert.equal(app.pending(), null)
    assert.equal(app.created.length, 0)
    assert.equal(app.updates.length, 0)
})

test('P-Alert ignores a late frame from before a roster replacement while waiting for the map', async context => {
    const app = setup(context)
    await app.receiveList()
    const pending = app.fetchRealtimeData()
    const request = app.dataRequests.at(-1)
    await app.refreshList([stationInfos[0]], 'new-roster')
    request.resolve({ timestamp: startStamp, dataVals: { first: 1, second: 0 } })
    await pending
    assert.equal(app.pending(), null)
    app.status.map = app.map
    await nextTick()
    assert.equal(app.updates.length, 0)
    await app.receiveFrame()
    assert.equal(app.updates.length, 1)
    assert.equal(app.updates[0].id, 'first')
})
