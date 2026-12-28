import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computed, effectScope, markRaw, nextTick, reactive, ref, watch } from 'vue'
import * as adjacency from '../src/features/stations/StationAdjacency.js'
import { StationFrameQueue } from '../src/features/stations/StationFrameQueue.js'
import { summarizePicks, useHypocenterGraphs } from '../src/features/stations/HypocenterGraphs.js'
import * as mapZoom from '../src/features/map/MapZoomController.js'
import { createInferenceLayers, createZoomMap } from './fixtures/MapZoom.js'

const coordinates = [[35, 135], [36, 136]]
const settle = async () => { await Promise.resolve(); await nextTick() }
const setup = (context, publishedCoordinates = coordinates, options = {}) => {
    const source = readFileSync(new URL('../src/components/components/NiedNet.vue', import.meta.url), 'utf8')
        .match(/<script setup>([\s\S]*?)<\/script>/)[1]
        .replace(/^import[^\n]*\n/gm, '')
        .replaceAll('import.meta.url', 'componentUrl')
    const scope = effectScope()
    const map = markRaw(Object.assign(createZoomMap(), { hasLayer() { return false }, eachLayer() {} }))
    const { L, markers } = createInferenceLayers()
    const status = reactive({ map: null, seisNetReplayDelay: 0, isActive: { niedNet: false } })
    const settings = reactive({
        advancedSettings: { fallbackSvgStationRender: true },
        mainSettings: {
            displaySeisNet: { niedNet: true, niedSensitivity: 1, niedHypoInf: false, httpDataPriority: 'realtime' },
            onShake: {},
        },
    })
    const hypocenterGraphs = scope.run(() => useHypocenterGraphs(settings, () => 10))
    const provided = {
        hypocenterGraphs,
        niedUpdateTime: ref('1970-01-01 09:00:00'), niedMaxShindo: ref('?'),
        niedPeriodMaxShindo: ref('?'), niedPeriodBarClass: ref('gray'), activeEewList: ref([]),
        setView() {}, handleTempEqlists() {},
        isDrawerOpen: ref(false), getVisibleMapSize: () => ({ x: 1200, y: 800 }),
    }
    const mounted = [], unmounted = [], requests = [], dataRequests = [], created = [], updates = [], builds = []
    const timers = new Map()
    const timeouts = new Map()
    const messages = []
    const requestedOffsets = []
    let timerId = 0
    let targetStamp = 1000
    class FakeStation {
        constructor(stationMap, id, latLng) {
            assert.equal(stationMap, map)
            this.id = id
            this.latLng = latLng
            this.map = stationMap
            this.level = -1
            this.activity = 0
            this.isActive = false
            this.recentLevel = []
            this.maxRecentLength = 60
            created.push(this)
        }
        update(intensity, timestamp) { updates.push({ id: this.id, intensity, timestamp }) }
        render() {}
        terminate() { this.terminated = true }
    }
    class FakeLayer {
        addTo() { return this }
        redraw() {}
        setGrids() {}
    }
    const dependencies = {
        ...mapZoom, ...adjacency, summarizePicks,
        ref, reactive, computed, watch, StationFrameQueue,
        componentUrl: new URL('../src/components/components/NiedNet.vue', import.meta.url).href,
        onMounted: callback => mounted.push(callback),
        onBeforeUnmount: callback => unmounted.push(callback),
        inject: name => provided[name],
        useStatusStore: () => status,
        useSettingsStore: () => settings,
        isNetworkPeriodActive: () => false,
        seisNetUrls: { nied: { nodes: ['https://east.nied.test', 'https://west.nied.test'],
            stationList: 'stations', stationData: 'data' } },
        Math: Object.assign(Object.create(Math), { random: () => options.random ?? 0 }),
        Http: { get: (url, config) => new Promise((resolve, reject) => requests.push({ url, config, resolve, reject }))
            .catch(() => undefined) },
        axios: { get: (url, config) => new Promise((resolve, reject) => dataRequests.push({ url, config, resolve, reject })) },
        getTimeNumberString: (zone, offset) => {
            requestedOffsets.push(offset)
            return new Date(targetStamp + zone * 3600000).toISOString().replace(/[-:T]/g, '').slice(0, 14)
        },
        NiedStation: FakeStation, NiedStationCanvasLayer: FakeLayer, NiedGridCanvasLayer: FakeLayer,
        niedSitePub: publishedCoordinates.map(([latitude, longitude]) => ({ latitude, longitude })),
        abnormalNiedStations: {}, simpleIcon: ref(false),
        L, infHypoIconUrl: '', shouldDisplayInferredHypocenter: () => true,
        document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
        exactRound: (value, digits) => Number(value.toFixed(digits)),
        buildNiedAdjacency: list => {
            builds.push(list.map(coords => [...coords]))
            return adjacency.buildNiedAdjacency(list)
        },
        getShindoFromLevel: String,
        timeToStamp: (time, zone) => Date.parse(time.replace(' ', 'T') + 'Z') - zone * 3600000,
        setInterval: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId },
        clearInterval: id => timers.delete(id),
        setTimeout: (callback, delay) => { timeouts.set(++timerId, { callback, delay }); return timerId },
        clearTimeout: id => timeouts.delete(id),
        ElMessage: message => messages.push(message),
    }
    const state = scope.run(() => new Function(...Object.keys(dependencies), source + `
        return {
            stations, stationList, siteConfigId, fetchStationList, commitFrame, renderInferredHypocenters,
            graph: () => ({ detectionAdjStations, adjStations4Hypo }),
            generation: () => requestGeneration,
            pending: () => pendingStationFrame,
            delay,
            health: () => ({ nodeIndex, nodeGeneration, lastSuccessId, connectionFailures }),
            delayTimer: () => delayInterval,
            listTimer: () => fetchStationInterval,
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
        ...state, map, markers, status, settings, created, updates, builds, provided, stop, dataRequests,
        requests, timers, timeouts, messages, requestedOffsets,
        poll: (timestamp = 1000) => {
            targetStamp = timestamp
            return [...timers.values()].find(timer => timer.delay === 500).callback()
        },
        receiveList: async (items = coordinates, siteConfigId = 'test-roster') => {
            requests[0].resolve({ siteConfigId, items: structuredClone(items) })
            await settle()
        },
        refreshList: async (items = coordinates, siteConfigId = 'test-roster') => {
            const pending = state.fetchStationList()
            requests.at(-1).resolve({ siteConfigId, items: structuredClone(items) })
            await pending
            await settle()
        },
        frame: (timestamp = 1000, intensity = 'ab', siteConfigId = 'test-roster') => ({
            timestamp, frameTime: new Date(timestamp + 9 * 3600000).toISOString().slice(0, 19),
            intensity, siteConfigId, generation: state.generation(),
        }),
    }
}

test('NIED activity changes immediately while only the latest inferred marker draws after zoom', async context => {
    const app = setup(context)
    app.status.map = app.map
    app.settings.mainSettings.displaySeisNet.niedHypoInf = true
    app.settings.effectiveNiedHypoInfTextInfo = 0
    app.settings.effectiveNiedHypoInfShowGraph = true
    const graphs = app.provided.hypocenterGraphs.graphs
    await nextTick()
    const render = lat => app.renderInferredHypocenters([{ clusterId: lat, updates: 1, score: 1, hypocenter: { depth: 10, lat, lng: 139 } }])
    app.map.fire('zoomstart')
    render(34)
    render(35)
    assert.equal(app.status.isActive.niedInfHypo, true)
    assert.deepEqual(app.markers, [])
    app.map.fire('zoomend')
    await Promise.resolve()
    assert.deepEqual(app.markers, [[35, 139]])
    assert.deepEqual(graphs.value.map(graph => graph.clusterId), [35])
    app.map.fire('zoomstart')
    render(36)
    app.renderInferredHypocenters([])
    assert.equal(app.status.isActive.niedInfHypo, false)
    assert.deepEqual(graphs.value, [])
    assert.deepEqual(app.markers, [])
    app.map.fire('zoomend')
    await Promise.resolve()
    assert.deepEqual(app.markers, [])
})

test('NIED retains an early station list and waits for the map before creating instances', async context => {
    const app = setup(context)
    await app.receiveList()
    assert.equal(app.siteConfigId.value, 'test-roster')
    assert.equal(app.created.length, 0)
    assert.equal(app.builds.length, 0)
    assert.equal(app.commitFrame(app.frame()), false)
    assert.equal(app.provided.niedUpdateTime.value, '1970-01-01 09:00:00')
    app.status.map = app.map
    await nextTick()
    assert.equal(app.stations.length, 2)
    assert.equal(app.builds.length, 1)
    assert.deepEqual(app.stations.map(station => [...station.latLng]), coordinates)
    assert.deepEqual(app.updates, [
        { id: 0, intensity: 'a', timestamp: 1000 },
        { id: 1, intensity: 'b', timestamp: 1000 },
    ])
    assert.equal(app.provided.niedUpdateTime.value, '1970-01-01 09:00:01')
    assert.equal(app.pending(), null)
    assert.equal(app.commitFrame(app.frame()), false)
    assert.equal(app.updates.length, 2)
})

test('NIED creates instances when the list follows the map and identical lists preserve them', async context => {
    const app = setup(context)
    app.status.map = app.map
    await nextTick()
    assert.equal(app.created.length, 0)
    await app.receiveList()
    const stations = [...app.stations]
    assert.equal(stations.length, 2)
    await app.refreshList()
    assert.equal(app.created.length, 2)
    assert.equal(app.builds.length, 1)
    assert.ok(stations.every((station, index) => station === app.stations[index]))
})

test('NIED normalizes coordinates before publishing the list without retriggering its watcher', async context => {
    const preciseCoordinates = [[35.01, 135.02], [36.03, 136.04]]
    const app = setup(context, preciseCoordinates)
    app.status.map = app.map
    await nextTick()
    await app.receiveList()
    assert.deepEqual(app.stationList, preciseCoordinates)
    assert.deepEqual(app.builds, [preciseCoordinates])
    assert.deepEqual(app.stations.map(station => [...station.latLng]), preciseCoordinates)
    await app.refreshList()
    assert.equal(app.created.length, 2)
    assert.equal(app.builds.length, 1)
})

test('NIED list changes rebuild instances and adjacency through the watcher without advancing data time', async context => {
    const app = setup(context)
    app.status.map = app.map
    await nextTick()
    await app.receiveList()
    app.commitFrame(app.frame())
    const previousStations = [...app.stations]
    await app.refreshList([coordinates[0]])
    assert.ok(previousStations.every(station => station.terminated))
    assert.equal(app.stations.length, 1)
    assert.equal(app.created.length, 3)
    assert.deepEqual(Object.keys(app.graph().detectionAdjStations), ['0'])
    assert.deepEqual(Object.keys(app.graph().adjStations4Hypo), ['0'])
    assert.deepEqual(app.graph().detectionAdjStations[0], { ids: [0], tolerances: new Float64Array([2000]) })
    assert.equal(app.provided.niedUpdateTime.value, '1970-01-01 09:00:01')
})

test('NIED cannot initialize a cached list after unmounting while waiting for the map', async context => {
    const app = setup(context)
    await app.receiveList()
    const frame = app.frame()
    app.commitFrame(frame)
    app.stop()
    assert.equal(app.pending(), null)
    assert.equal(app.commitFrame(frame), false)
    app.status.map = app.map
    await nextTick()
    app.stationList.splice(0, app.stationList.length, coordinates[0])
    await nextTick()
    assert.equal(app.created.length, 0)
})

for(const mapFirst of [true, false]) {
    test(`NIED applies only the newest early HTTP frame with ${mapFirst ? 'map' : 'list'} ready first`, async context => {
        const app = setup(context)
        for(const timestamp of [1000, 3000, 2000]) {
            const pending = app.poll(timestamp)
            const frame = app.frame(timestamp)
            app.dataRequests.at(-1).resolve({ status: 200, data: { realTimeData: {
                siteConfigId: frame.siteConfigId, dataTime: frame.frameTime + '+09:00', intensity: frame.intensity,
            } } })
            await pending
        }
        assert.equal(app.pending().timestamp, 3000)
        assert.equal(app.provided.niedUpdateTime.value, '1970-01-01 09:00:00')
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
        assert.ok(app.updates.every(update => update.timestamp === 3000))
        assert.equal(app.provided.niedUpdateTime.value, '1970-01-01 09:00:03')
        assert.equal(app.pending(), null)
        assert.equal(app.commitFrame(app.frame(3000)), false)
    })
}

for(const mismatch of ['version', 'count']) {
    test(`NIED discards an initial frame whose ${mismatch} does not match the arriving list`, async context => {
        const app = setup(context)
        app.commitFrame(app.frame(1000, mismatch === 'count' ? 'a' : 'ab', mismatch === 'version' ? 'old-roster' : 'test-roster'))
        await app.receiveList()
        assert.equal(app.pending(), null)
        app.status.map = app.map
        await nextTick()
        assert.equal(app.updates.length, 0)
        assert.equal(app.provided.niedUpdateTime.value, '1970-01-01 09:00:00')
        assert.equal(app.commitFrame(app.frame()), true)
        assert.equal(app.updates.length, 2)
    })
}

for(const change of ['identical', 'version', 'coordinates']) {
    test(`NIED ${change === 'identical' ? 'preserves' : 'discards'} initialization cache on ${change} list refresh`, async context => {
        const app = setup(context)
        await app.receiveList()
        app.commitFrame(app.frame())
        await app.refreshList(change === 'coordinates' ? [...coordinates].reverse() : coordinates,
            change === 'version' ? 'new-roster' : 'test-roster')
        app.status.map = app.map
        await nextTick()
        assert.equal(app.updates.length, change === 'identical' ? 2 : 0)
        assert.equal(app.pending(), null)
    })
}

for(const change of ['timeline', 'priority']) {
    test(`NIED clears early frames on ${change} change and rejects obsolete requests`, async context => {
        const app = setup(context)
        app.commitFrame(app.frame(3000))
        const pending = app.poll()
        if(change === 'timeline') app.status.seisNetReplayDelay = 1
        else app.settings.mainSettings.displaySeisNet.httpDataPriority = 'complete'
        await nextTick()
        assert.equal(app.pending(), null)
        app.dataRequests.at(-1).resolve({ status: 200, data: { realTimeData: {
            siteConfigId: 'test-roster', dataTime: '1970-01-01T09:00:04+09:00', intensity: 'ab',
        } } })
        await pending
        assert.equal(app.pending(), null)
        app.commitFrame(app.frame(1000))
        await app.receiveList()
        app.status.map = app.map
        await nextTick()
        assert.equal(app.updates.length, 2)
        assert.ok(app.updates.every(update => update.timestamp === 1000))
    })
}

test('NIED ignores a station list response arriving after unmounting', async context => {
    const app = setup(context)
    app.status.map = app.map
    await nextTick()
    app.stop()
    await app.receiveList()
    assert.equal(app.created.length, 0)
    assert.equal(app.siteConfigId.value, '')
})

const accessDenied = () => ({ code: 'ERR_BAD_REQUEST', response: {
    status: 403, data: '<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>',
} })
const frameResponse = (timestamp, overrides = {}) => ({ status: 200, data: { realTimeData: {
    siteConfigId: 'test-roster', intensity: 'ab',
    dataTime: new Date(timestamp + 9 * 3600000).toISOString().slice(0, 19) + '+09:00',
    ...overrides,
} } })
const beginRequest = (app, timestamp = 1000) => {
    const pending = app.poll(timestamp)
    return { ...app.dataRequests.at(-1), pending, timestamp }
}
const succeed = async (request, response = frameResponse(request.timestamp)) => {
    request.resolve(response)
    await request.pending
}
const fail = async (request, error = { code: 'ECONNABORTED' }) => {
    request.reject(error)
    await request.pending
}

for(const [random, node] of [[0, 'east'], [0.999, 'west']]) {
    test(`NIED can start at ${node} and uses separate list and frame timeouts`, async context => {
        const app = setup(context, coordinates, { random })
        assert.match(app.requests[0].url, new RegExp(`https://${node}\\.nied\\.test/stations\\?time=`))
        assert.equal(app.requests[0].config.timeout, 5000)
        const request = beginRequest(app)
        assert.equal(new URL(request.url).hostname, `${node}.nied.test`)
        assert.equal(request.config.timeout, 3000)
        assert.equal(app.requestedOffsets.at(-1), -1200)
        await succeed(request)
    })
}

test('NIED switches after ten failures, preserves delay, and keeps polling after both nodes fail', async context => {
    const app = setup(context)
    for(let index = 0; index < 20; index++) {
        const request = beginRequest(app, (index + 1) * 1000)
        assert.equal(new URL(request.url).hostname, index < 10 ? 'east.nied.test' : 'west.nied.test')
        await fail(request, accessDenied())
        assert.equal(app.health().connectionFailures, (index + 1) % 10)
        assert.equal(app.health().nodeGeneration, Math.floor((index + 1) / 10))
    }
    assert.equal(app.delay.value, 3000)
    const request = beginRequest(app, 21000)
    assert.equal(new URL(request.url).hostname, 'east.nied.test')
    await succeed(request)
    assert.equal(app.delay.value, 3000)
})

for(const [olderSuccess, newerSuccess, newerFirst, expected] of [
    [false, false, false, 2], [false, false, true, 2],
    [false, true, false, 0], [false, true, true, 0],
    [true, false, false, 1], [true, false, true, 0],
]) {
    test(`NIED counts responses with old=${olderSuccess}, new=${newerSuccess}, newFirst=${newerFirst}`, async context => {
        const app = setup(context)
        const older = beginRequest(app, 1000), newer = beginRequest(app, 2000)
        const results = [[older, olderSuccess], [newer, newerSuccess]]
        if(newerFirst) results.reverse()
        for(const [request, success] of results) {
            if(success) await succeed(request)
            else await fail(request)
        }
        assert.equal(app.health().connectionFailures, expected)
    })
}

test('NIED late successes never move the maximum successful request sequence backwards', async context => {
    const app = setup(context)
    const oldest = beginRequest(app, 1000), middle = beginRequest(app, 2000), newest = beginRequest(app, 3000)
    await succeed(newest)
    await succeed(oldest)
    await fail(middle)
    assert.equal(app.health().lastSuccessId, 3)
    assert.equal(app.health().connectionFailures, 0)
})

test('NIED probes delay independently when a newer success covers an older failure', async context => {
    const app = setup(context)
    const older = beginRequest(app, 1000), newer = beginRequest(app, 2000)
    await succeed(newer)
    await fail(older, accessDenied())
    assert.equal(app.health().connectionFailures, 0)
    assert.equal(app.delay.value, 1300)
})

test('NIED keeps the existing queue guard on delay feedback for a completed duplicate frame', async context => {
    const app = setup(context)
    const older = beginRequest(app), newer = beginRequest(app)
    await succeed(newer)
    await fail(older, accessDenied())
    assert.equal(app.health().connectionFailures, 0)
    assert.equal(app.delay.value, 1200)
})

test('NIED valid duplicate responses clear failures even when their queue ticket is closed', async context => {
    const app = setup(context)
    const older = beginRequest(app), newer = beginRequest(app)
    await succeed(older)
    await fail(beginRequest(app, 2000))
    assert.equal(app.health().connectionFailures, 1)
    await succeed(newer)
    assert.equal(app.health().connectionFailures, 0)
    assert.equal(app.health().lastSuccessId, 2)
})

for(const [name, error] of [
    ['404', { code: 'ERR_BAD_REQUEST', response: { status: 404, data: accessDenied().response.data } }],
    ['403 HTML', { code: 'ERR_BAD_REQUEST', response: { status: 403, data: '<html>AccessDenied</html>' } }],
    ['403 other XML code', { response: { status: 403, data: '<Error><Code>OtherError</Code></Error>' } }],
    ['500', { response: { status: 500, data: accessDenied().response.data } }],
    ['timeout', { code: 'ECONNABORTED' }], ['network error', { code: 'ERR_NETWORK' }],
]) {
    test(`NIED counts ${name} without changing the probe delay`, async context => {
        const app = setup(context)
        await fail(beginRequest(app), error)
        assert.equal(app.health().connectionFailures, 1)
        assert.equal(app.delay.value, 1200)
    })
}

test('NIED keeps both automatic delay decrease rates and the error increase limit', async context => {
    const app = setup(context)
    const tick = () => app.timers.get(app.delayTimer()).callback()
    tick()
    assert.equal(app.delay.value, 1190)
    app.delay.value = 2000
    tick()
    assert.equal(app.delay.value, 1990)
    app.delay.value = 2100
    tick()
    assert.equal(app.delay.value, 2000)
    app.delay.value = 2900
    await fail(beginRequest(app), accessDenied())
    assert.equal(app.delay.value, 3000)
    await fail(beginRequest(app), accessDenied())
    assert.equal(app.delay.value, 3000)
})

for(const minutes of [0.001, 0.05, 1]) {
    test(`NIED fixes replay delay at ${minutes} minutes, including short replays`, async context => {
        const app = setup(context)
        await fail(beginRequest(app))
        app.status.seisNetReplayDelay = minutes
        assert.equal(app.health().connectionFailures, 0)
        assert.equal(app.delay.value, minutes * 60000)
        assert.equal(app.timers.has(app.delayTimer()), false)
        for(let index = 0; index < 10; index++) await fail(beginRequest(app), accessDenied())
        assert.equal(app.health().nodeIndex, 1)
        assert.equal(app.delay.value, minutes * 60000)
        assert.equal(app.requestedOffsets.at(-1), -minutes * 60000)
        app.status.seisNetReplayDelay = minutes * 2
        assert.equal(app.delay.value, minutes * 120000)
        app.status.seisNetReplayDelay = 0
        assert.equal(app.delay.value, 1200)
        assert.equal(app.timers.has(app.delayTimer()), true)
    })
}

for(const lateSuccess of [false, true]) {
    test(`NIED ignores old timeline ${lateSuccess ? 'success' : 'failure'} for health and delay`, async context => {
        const app = setup(context)
        const old = beginRequest(app)
        app.status.seisNetReplayDelay = 1
        await fail(beginRequest(app, 2000))
        if(lateSuccess) await succeed(old)
        else await fail(old, accessDenied())
        assert.equal(app.health().connectionFailures, 1)
        assert.equal(app.delay.value, 60000)
        assert.equal(app.pending(), null)
    })
}

test('NIED rejects old node feedback even after switching back to the same hostname', async context => {
    const app = setup(context)
    const oldSuccess = beginRequest(app, 1000), oldFailure = beginRequest(app, 2000)
    for(let index = 0; index < 21; index++) await fail(beginRequest(app, (index + 3) * 1000))
    assert.equal(app.health().nodeIndex, 0)
    assert.equal(app.health().nodeGeneration, 2)
    await succeed(oldSuccess)
    await fail(oldFailure, accessDenied())
    assert.equal(app.health().connectionFailures, 1)
    assert.equal(app.delay.value, 1200)
    assert.equal(app.pending().timestamp, 1000, 'A valid old-node frame can still enter the data queue')
})

for(const priority of ['realtime', 'complete']) {
    test(`NIED keeps ${priority} frame handling while changing nodes`, async context => {
        const app = setup(context)
        app.status.map = app.map
        await app.receiveList()
        app.settings.mainSettings.displaySeisNet.httpDataPriority = priority
        await nextTick()
        const stations = [...app.stations]
        const generation = app.generation()
        const older = beginRequest(app, 1000)
        for(let index = 0; index < 10; index++) await fail(beginRequest(app, 2000))
        assert.equal(app.health().nodeIndex, 1)
        assert.equal(app.generation(), generation)
        await succeed(beginRequest(app, 3000))
        assert.equal(app.updates.length, priority === 'complete' ? 0 : 2)
        await succeed(older)
        assert.deepEqual(app.updates.map(update => update.timestamp),
            priority === 'complete' ? [1000, 1000, 3000, 3000] : [3000, 3000])
        assert.ok(stations.every((station, index) => station === app.stations[index]))
        assert.equal(app.health().connectionFailures, 0)
    })
}

for(const [name, response] of [
    ['missing fields', { status: 200, data: {} }],
    ['invalid time', frameResponse(1000, { dataTime: 'invalid' })],
    ['wrong frame', frameResponse(2000)],
    ['empty intensity', frameResponse(1000, { intensity: '' })],
    ['empty configuration', frameResponse(1000, { siteConfigId: '' })],
    ['wrong station count', frameResponse(1000, { intensity: 'a' })],
]) {
    test(`NIED counts ${name} as failure without updating data or delay`, async context => {
        const app = setup(context)
        await app.receiveList()
        await fail(beginRequest(app))
        await succeed(beginRequest(app), response)
        assert.equal(app.health().connectionFailures, 2)
        assert.equal(app.delay.value, 1200)
        assert.equal(app.pending(), null)
    })
}

for(const replay of [false, true]) {
    test(`NIED retains station configuration change handling in ${replay ? 'replay' : 'realtime'}`, async context => {
        const app = setup(context)
        await app.receiveList()
        if(replay) app.status.seisNetReplayDelay = 1
        await fail(beginRequest(app))
        await succeed(beginRequest(app), frameResponse(1000, { siteConfigId: 'new-roster' }))
        assert.equal(app.health().connectionFailures, 0)
        assert.equal(app.messages.length, replay ? 0 : 1)
        assert.equal([...app.timers.values()].some(timer => timer.delay === 500), replay)
    })
}

test('NIED lists fall back once without switching the data node or overlapping retries', async context => {
    const app = setup(context)
    await app.fetchStationList()
    assert.equal(app.requests.length, 1)
    app.requests[0].reject(new Error('list timeout'))
    await settle()
    assert.equal(app.requests.length, 2)
    assert.equal(new URL(app.requests[1].url).hostname, 'west.nied.test')
    assert.equal(app.requests[1].config.timeout, 5000)
    await app.timers.get(app.listTimer()).callback()
    assert.equal(app.requests.length, 2)
    app.requests[1].resolve({ siteConfigId: 'test-roster', items: structuredClone(coordinates) })
    await settle()
    assert.equal(app.siteConfigId.value, 'test-roster')
    assert.equal(app.health().nodeIndex, 0)
    assert.equal(app.health().connectionFailures, 0)
    assert.equal(app.timers.has(app.listTimer()), false)
})

test('NIED retries after both lists fail and rejects malformed coordinate data', async context => {
    const app = setup(context)
    app.requests[0].resolve({ siteConfigId: 'test-roster', items: [[NaN, 135]] })
    await settle()
    app.requests[1].resolve(undefined)
    await settle()
    assert.equal(app.stationList.length, 0)
    const retry = app.timers.get(app.listTimer()).callback()
    assert.equal(app.requests.length, 3)
    app.requests[2].resolve({ siteConfigId: 'test-roster', items: structuredClone(coordinates) })
    await retry
    assert.equal(app.stationList.length, 2)
})

test('NIED unmount prevents late results from adjusting delay, health, or fetching a backup list', async context => {
    const app = setup(context)
    const oldSuccess = beginRequest(app), oldFailure = beginRequest(app, 2000)
    app.stop()
    await succeed(oldSuccess)
    await fail(oldFailure, accessDenied())
    app.requests[0].resolve(undefined)
    await settle()
    assert.equal(app.requests.length, 1)
    assert.equal(app.delay.value, 1200)
    assert.equal(app.health().connectionFailures, 0)
    assert.equal(app.health().lastSuccessId, 0)
})
