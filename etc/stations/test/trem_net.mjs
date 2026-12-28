// node etc/stations/test/trem_net.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { computed, effectScope, markRaw, nextTick, reactive, ref, watch } from 'vue'
import { parse } from 'vue/compiler-sfc'
import { StationFrameQueue } from '../../../src/features/stations/StationFrameQueue.js'
import { tremConfig, setTremConfig, selectTremStationSource } from '../../../src/features/stations/TremConfig.js'
import { parseTremStationList, readTremFrame, connectTremRts, decodeTremRtsPayload } from '../../../src/features/stations/TremRtsClient.js'

const config = {
    seisNetUrls: { trem: {
        stationList: 'https://config.example/stations?key=test',
        stationReplay: 'https://archive.example/rts/?key=test',
        stationSources: [
            { id: 'first', name: '第一个', url: 'https://first.example/sse?topics=trem.rts.v1&mode=live' },
            { id: 'second', name: '第二个', url: 'https://second.example/sse?topics=trem.rts.v1&mode=live' }
        ]
    } }
}
setTremConfig(config)
const sources = tremConfig.value.stationSources
assert.equal(selectTremStationSource(sources, '').id, 'first')
assert.equal(selectTremStationSource(sources, 'lb-1').id, 'first')
assert.equal(selectTremStationSource(sources, 'second').id, 'second')
assert.equal(selectTremStationSource([...sources].reverse(), 'second').id, 'second')
assert.equal(selectTremStationSource([], 'old'), undefined)

const csv = 'loc_code,id,lat,lon,floor,code,net,time,work\r\n1,1A50B18,23.9,121.5,2,962,3,2026-02-16,1\r\n2,0012345,0,0,1,100,3,2026-02-16,0\r\n'
const roster = parseTremStationList(csv)
assert.deepEqual(Object.keys(roster), ['1A50B18', '0012345'])
assert.deepEqual(roster['0012345'].info, [{ lat: 0, lon: 0 }])
assert.deepEqual(parseTremStationList('id,lat,lon\nbad,,121\nbad2,91,0\nbad3,0,NaN\n'), {})
assert.deepEqual(parseTremStationList('<html>unavailable</html>'), {})
assert.deepEqual(parseTremStationList(undefined), {})
const base = 6_000_000
const frame = (ts, stations) => ({ source: 'test', ts, stations, eq: [] })
const encode = payload => gzipSync(JSON.stringify(payload)).toString('base64')
// Numeric alert:1 and no uppercase I, as in the 2026-10-24 04:48 earthquake archive.
const earthquake = frame(base, { '1A50B18': { i: 2.6, pga: 5.27, alert: 1 } })
assert.deepEqual(decodeTremRtsPayload(encode(earthquake)), earthquake)
assert.deepEqual(readTremFrame(earthquake), { timestamp: base, data: earthquake.stations })
for(const invalid of [null, {}, { ts: '1', stations: {} }, { ts: 1, stations: [] }, { time: 1, station: {} }]) {
    assert.equal(readTremFrame(invalid), null)
}
console.log('PASS server-defined source selection, CSV station IDs and rts.v1 decoding')

const connections = []
class FakeEventSource {
    constructor(url) {
        this.url = url
        this.closed = false
        this.listeners = new Map()
        connections.push(this)
    }
    addEventListener(type, fn) { this.listeners.set(type, fn) }
    removeEventListener(type, fn) { if(this.listeners.get(type) === fn) this.listeners.delete(type) }
    close() { this.closed = true }
    emit(payload) { this.listeners.get('trem.rts.v1')?.({ data: encode(payload) }) }
    fail() { this.listeners.get('error')?.() }
}
const originalEventSource = globalThis.EventSource
globalThis.EventSource = FakeEventSource
const read = file => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8')
const utilsSource = read('src/utils/Utils.js')
const intensityMath = new Function(utilsSource.slice(
    utilsSource.indexOf('export const getShindoFromLevel'), utilsSource.indexOf('export const getCsisLevelFromCsis')
).replaceAll('export ', '') + '\nreturn { getShindoFromLevel, getShindoFromInstShindo, getLevelFromInstShindo };')()
const settings = reactive({
    advancedSettings: { fallbackSvgStationRender: false },
    mainSettings: {
        displaySeisNet: { tremApi: 'lb-1', httpDataPriority: 'realtime' },
        onShake: { sound: false, notification: false, focus: false }
    }
})
// Use the real station update/level code; the canvas itself is outside this transport test.
const stationSource = read('src/classes/StationClasses.js')
const TremStation = new Function('markRaw', 'useSettingsStore', ...Object.keys(intensityMath),
    'let settingsStore;\n' + stationSource.slice(stationSource.indexOf('export class TremStation'),
        stationSource.indexOf('export class NiedStation')).replace('export ', '') + '\nreturn TremStation;'
)(markRaw, () => settings, ...Object.values(intensityMath))
const map = markRaw({ on() {}, off() {} })
const status = reactive({ map, seisNetReplayDelay: 0, isActive: { tremNet: false } })
let clock = base
const requests = []
const Http = { get(url, options) {
    let resolve
    const result = new Promise(done => { resolve = done })
    requests.push({ url, options, resolve })
    return result
} }
const intervals = new Map(), timeouts = new Map()
let timerId = 0, redraws = 0, unregistered = false
const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
let registeredStations
const provided = {
    tremMaxShindo: ref('?'), tremUpdateTime: ref(null), tremPeriodMaxShindo: ref('?'), tremPeriodBarClass: ref('gray'),
    handleTempEqlists() {},
    taiwanSeisNetLayers: {
        registerSource(id, stationArray) {
            assert.equal(id, 'trem')
            registeredStations = stationArray
            return () => { unregistered = true }
        },
        redrawStations() { redraws++ }
    }
}
const mounted = [], unmounted = []
const imports = {
    reactive, computed, watch, Http, StationFrameQueue, tremConfig, selectTremStationSource,
    parseTremStationList, readTremFrame, connectTremRts, TremStation,
    ...intensityMath,
    useStatusStore: () => status, useSettingsStore: () => settings, useTimeStore: () => ({ getTimeStamp: () => clock }),
    onMounted: fn => mounted.push(fn), onBeforeUnmount: fn => unmounted.push(fn), inject: key => provided[key],
    simpleIcon: ref(false), TaiwanGridCanvasLayer: { getGridColorByLevel: () => 'test-color' },
    isNetworkPeriodActive: (key, active) => active[key], stampToTime: stamp => stamp,
    iconUrls: {}, playSound() {}, sendMyNotification() {}, focusWindow() {}, document,
    setInterval: (fn, ms) => { const id = ++timerId; intervals.set(id, { fn, ms }); return id },
    clearInterval: id => intervals.delete(id),
    setTimeout: (fn, ms) => { const id = ++timerId; timeouts.set(id, { fn, ms }); return id },
    clearTimeout: id => timeouts.delete(id)
}
const script = parse(read('src/components/components/TremNet.vue')).descriptor.scriptSetup.content
const setup = new Function(...Object.keys(imports), script.replace(/^import .*$/gm, '') +
    '\nreturn { stations, stationList, fetchStationList, handleVisibilityChange };')
const scope = effectScope()
const settle = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick() }
const poll = () => { assert.equal(intervals.size, 1); [...intervals.values()][0].fn(); return requests.at(-1) }
const runTimeout = milliseconds => {
    const entry = [...timeouts].find(([, timer]) => timer.ms === milliseconds)
    assert.ok(entry, `Expected a ${milliseconds} ms timer`)
    const [timerId, timer] = entry
    timeouts.delete(timerId)
    return timer.fn()
}
const originalSetTimeout = globalThis.setTimeout, originalClearTimeout = globalThis.clearTimeout
globalThis.setTimeout = imports.setTimeout
globalThis.clearTimeout = imports.clearTimeout
let app
try {
    app = scope.run(() => setup(...Object.values(imports)))
    mounted.forEach(fn => fn())
    assert.deepEqual(registeredStations.value, [])
    const first = connections[0]
    assert.equal(first.url, sources[0].url, 'Old lb-1 selection uses the first supplied source')
    assert.equal(intervals.size, 0, 'Realtime does not HTTP-poll')
    assert.equal(requests[0].options.responseType, 'text')
    assert.equal(new URL(requests[0].url).searchParams.get('key'), 'test')
    first.emit(earthquake)
    assert.equal(provided.tremUpdateTime.value, null, 'Receiving data without station instances cannot advance update time')
    first.emit(frame(base - 1000, { '1A50B18': { i: 6, alert: 1 } }))
    requests[0].resolve(csv)
    await settle()
    const originalStations = registeredStations.value
    assert.deepEqual(originalStations, Object.values(app.stations))
    assert.equal(app.stations['1A50B18'].intensity, 2.6, 'A frame arriving before metadata is applied after it loads')
    assert.equal(provided.tremUpdateTime.value, base, 'Applying the newest cached frame advances update time')
    assert.equal(app.stations['1A50B18'].isActive, true)
    assert.equal(app.stations['1A50B18'].shindo, '3')
    assert.equal(app.stations['0012345'].intensity, -3.1)
    assert.equal(status.isActive.tremNet, true)
    assert.equal(provided.tremMaxShindo.value, '3')
    for(const ts of [base, base - 1000]) first.emit(frame(ts, { '1A50B18': { i: 6, alert: 1 } }))
    assert.equal(app.stations['1A50B18'].intensity, 2.6, 'Duplicate and older frames cannot overwrite the map')
    first.emit(frame(base + 500, { '1A50B18': { i: 0.4, alert: 1 } }))
    assert.equal(app.stations['1A50B18'].intensity, 0.4, 'A second frame within the same second updates the station')
    assert.equal(provided.tremUpdateTime.value, base + 500)
    first.emit(frame(base + 1000, { '1A50B18': { i: 0.1 }, '0012345': { i: null, alert: 1 } }))
    await settle()
    assert.equal(status.isActive.tremNet, false, 'Missing alert is inactive')
    assert.equal(app.stations['0012345'].isActive, false, 'Invalid intensity cannot activate a station')

    first.emit(frame(base + 1250, { '1A50B18': { i: -2.9, alert: 1 }, '0012345': { i: -4, alert: 1 } }))
    await settle()
    assert.equal(app.stations['1A50B18'].intensity, -2.9, 'Valid negative intensity is preserved')
    assert.equal(app.stations['1A50B18'].level, 1)
    assert.equal(app.stations['1A50B18'].isActive, true)
    assert.equal(app.stations['0012345'].intensity, -3.1, 'Values below -3 use the missing-data sentinel')
    assert.equal(app.stations['0012345'].isActive, false)
    assert.equal(provided.tremMaxShindo.value, '0')
    assert.equal(status.isActive.tremNet, true)
    first.emit(frame(base + 1500, { '1A50B18': { i: -3, alert: 1 }, '0012345': { i: -3.1, alert: 1 } }))
    await settle()
    for(const station of Object.values(app.stations)) {
        assert.equal(station.intensity, -3.1)
        assert.equal(station.level, -1, 'No signal is missing data instead of a valid minimum intensity')
        assert.equal(station.shindo, '?')
        assert.equal(station.isActive, false, 'No signal cannot activate a station')
    }
    assert.equal(provided.tremMaxShindo.value, '?', 'An all-no-signal frame has no maximum intensity')
    assert.equal(status.isActive.tremNet, false)

    document.visibilityState = 'hidden'
    const beforeHidden = redraws
    first.emit(frame(base + 2000, { '1A50B18': { i: 3, alert: 1 }, NEW: { i: 1.2, alert: 1 } }))
    await settle()
    assert.equal(status.isActive.tremNet, true)
    assert.equal(redraws, beforeHidden)
    assert.equal(provided.tremUpdateTime.value, base + 2000, 'Updating station instances in the background still advances time')
    document.visibilityState = 'visible'
    app.handleVisibilityChange()
    assert(redraws > beforeHidden)
    assert.equal(registeredStations.value, originalStations)
    const refresh = runTimeout(10 * 60 * 1000)
    requests.at(-1).resolve(csv + '3,NEW,24,121,1,100,3,2026-02-16,1\n')
    await refresh
    await settle()
    const refreshedStations = registeredStations.value
    assert.notEqual(refreshedStations, originalStations)
    assert.deepEqual(refreshedStations, Object.values(app.stations))
    assert.ok(originalStations.every(station => station.map === null))
    assert.equal(connections.length, 1, 'Roster refresh retains the SSE connection')
    assert.equal(app.stations.NEW.intensity, 1.2)
    first.emit(frame(base + 3000, { NEW: { i: 2.2, alert: 1 } }))
    await settle()
    assert.equal(app.stations.NEW.intensity, 2.2, 'Roster refresh does not invalidate the connection generation')
    const badList = runTimeout(10 * 60 * 1000)
    requests.at(-1).resolve('<html>upstream unavailable</html>')
    await badList
    assert.equal(registeredStations.value, refreshedStations)
    assert.equal(Object.keys(app.stations).length, 3, 'Failed list parsing retains the roster')
    console.log('PASS early frames, numeric alerts, missing data, visibility and roster refresh')

    const staleListener = first.listeners.get('trem.rts.v1')
    first.fail()
    assert.equal(first.closed, true)
    assert.equal(app.stations.NEW.intensity, 2.2, 'Disconnecting retains the displayed intensity')
    assert.equal(status.isActive.tremNet, true, 'Disconnecting retains station activity')
    assert.equal(provided.tremUpdateTime.value, base + 3000)
    runTimeout(1000)
    assert.equal(connections.at(-1).url, sources[0].url)
    connections.at(-1).fail()
    runTimeout(2000)
    const fallback = connections.at(-1)
    assert.equal(fallback.url, sources[1].url, 'Two failures switch to a configured fallback')
    assert.equal(settings.mainSettings.displaySeisNet.tremApi, 'lb-1', 'Failover preserves the selected preference')
    staleListener({ data: encode(frame(base + 99_000, { NEW: { i: 7, alert: 1 } })) })
    fallback.emit(frame(base + 2000, { NEW: { i: 6, alert: 1 } }))
    assert.equal(app.stations.NEW.intensity, 2.2, 'A recovered node cannot roll the displayed timestamp backward')
    fallback.emit(frame(base + 3500, { NEW: { i: 2.4, alert: 1 } }))
    assert.equal(app.stations.NEW.intensity, 2.4)
    assert.equal(provided.tremUpdateTime.value, base + 3500)
    fallback.fail()
    const retryBeforeSwitch = [...timeouts.values()].find(timer => timer.ms === 1000).fn
    settings.mainSettings.displaySeisNet.tremApi = 'second'
    assert.equal(fallback.closed, true)
    const second = connections.at(-1)
    assert.equal(second.url, sources[1].url)
    retryBeforeSwitch()
    assert.equal(connections.at(-1), second, 'Manual switching cancels a pending recovery')
    staleListener({ data: encode(frame(base + 99_000, { NEW: { i: 7, alert: 1 } })) })
    second.emit(frame(base + 4000, { NEW: { i: 1.4, alert: 1 } }))
    assert.equal(app.stations.NEW.intensity, 1.4, 'A closed source cannot advance the timestamp')
    settings.mainSettings.displaySeisNet.httpDataPriority = 'complete'
    assert.equal(connections.at(-1), second, 'HTTP ordering changes do not restart realtime')
    second.fail()
    const retryBeforeReplay = [...timeouts.values()].find(timer => timer.ms === 1000).fn
    status.seisNetReplayDelay = 1
    assert.equal(second.closed, true)
    retryBeforeReplay()
    assert.equal(connections.at(-1), second, 'Entering replay cannot revive a realtime retry')
    assert.equal([...timeouts.values()].some(timer => timer.ms === 1000), false)
    assert.equal(intervals.size, 1)
    assert.equal(requests.at(-1).url, 'https://archive.example/rts/5940?key=test')
    requests.at(-1).resolve(frame(base - 60_000, { NEW: { i: 0.8, alert: 1 } }))
    await settle()
    assert.equal(provided.tremUpdateTime.value, base - 60_000, 'Replay can start before the last live frame')
    clock += 1000
    const earlier = poll()
    clock += 1000
    const later = poll()
    later.resolve(frame(base - 58_000, { NEW: { i: 2 } }))
    await settle()
    assert.equal(provided.tremUpdateTime.value, base - 60_000, 'Complete mode waits for the preceding frame')
    earlier.resolve(frame(base - 59_000, { NEW: { i: 1 } }))
    await settle()
    assert.equal(provided.tremUpdateTime.value, base - 58_000)
    clock += 1000
    const staleReplay = poll()
    status.seisNetReplayDelay = 2
    assert.equal(staleReplay.options.signal.aborted, true)
    const olderTimeline = requests.at(-1)
    staleReplay.resolve(frame(base + 99_000, { NEW: { i: 7 } }))
    olderTimeline.resolve(frame(base - 117_000, { NEW: { i: 0.5 } }))
    await settle()
    assert.equal(provided.tremUpdateTime.value, base - 117_000)
    clock += 1000
    const leavingReplay = poll()
    status.seisNetReplayDelay = 0
    assert.equal(leavingReplay.options.signal.aborted, true)
    assert.equal(intervals.size, 0)
    leavingReplay.resolve(frame(base + 99_000, { NEW: { i: 7 } }))
    const resumed = connections.at(-1)
    resumed.emit(frame(base + 5000, { NEW: { i: 1.5, alert: 1 } }))
    await settle()
    assert.equal(provided.tremUpdateTime.value, base + 5000)
    console.log('PASS recovery preserves the map, preference and 2 Hz frames; switching and replay isolate retries')

    const pendingList = runTimeout(10 * 60 * 1000)
    const listRequest = requests.at(-1)
    resumed.fail()
    const retryBeforeUnmount = [...timeouts.values()].find(timer => timer.ms === 1000).fn
    unmounted.forEach(fn => fn())
    scope.stop()
    retryBeforeUnmount()
    assert.equal(connections.at(-1), resumed, 'Unmounting cancels all realtime recovery')
    assert.equal(resumed.closed, true)
    assert.equal(listRequest.options.signal.aborted, true)
    listRequest.resolve(csv)
    await pendingList
    assert.equal(unregistered, true)
    assert.equal(status.isActive.tremNet, false)
    assert.deepEqual(Object.keys(app.stations), [])
    assert.deepEqual(registeredStations.value, [])
    assert.ok(refreshedStations.every(station => station.map === null))
    assert.equal(intervals.size, 0)
    assert.equal(timeouts.size, 0)
    console.log('PASS teardown closes SSE, aborts requests and releases station layers')
}
finally {
    scope.stop()
    globalThis.EventSource = originalEventSource
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
}
