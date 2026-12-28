import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import { computed, markRaw, reactive, watch, nextTick } from 'vue'
import * as dataSources from '../src/utils/DataSources.js'
import * as settingsRestore from '../src/utils/SettingsRestore.js'
import * as uiScale from '../src/utils/UiScale.js'
import * as usgsData from '../src/utils/UsgsData.js'
import * as earthquakeParameters from '../src/utils/EarthquakeParameters.js'
import * as tsunami from '../src/utils/Tsunami.js'
import { reportTime as tsunamiTime, tsunamiReport } from './fixtures/JmaTsunami.js'
import { decodeKmaPewsMessage } from '../src/utils/KmaPews.js'
import { createPewsFrame } from './fixtures/KmaPews.js'
import { jmaDetail, report as jmaReport, quake as jmaQuake } from './fixtures/JmaEarthquakeDetail.js'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const utilsSource = read('src/utils/Utils.js')
const shindoNames = ['shindoScale', 'formatShindo', 'getShindoRank', 'getShindoFromInstShindo', 'setClassName']
const shindoUtils = new Function(shindoNames.map(name => {
    const start = utilsSource.indexOf(`export const ${name} =`)
    assert.notEqual(start, -1, name)
    return utilsSource.slice(start, utilsSource.indexOf('\nexport ', start + 1)).replace('export const ', 'const ')
}).join('\n') + `\nreturn { ${shindoNames.join(', ')} };`)()
const evaluateStore = (path, name, dependencies, result = `${name}()`) => {
    const source = read(path)
        .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
        .replace(/^export \{[^\n]+\}\s*$/gm, '')
        .replaceAll('export const ', 'const ')
    return new Function(...Object.keys(dependencies), source + `\nreturn ${result};`)(...Object.values(dependencies))
}
const timeToStamp = (value, zone) => value ? Date.parse(value.replace(' ', 'T') + 'Z') - zone * 3600000 : 0
const stampToTime = (value, zone) => new Date(value + zone * 3600000).toISOString().slice(0, 19).replace('T', ' ')
const setup = (dependencies = {}) => {
    setActivePinia(createPinia())
    const messages = [], sounds = [], calls = [], warnings = [], intensityCalculations = []
    const settings = {
        mainSettings: { apiKeys: { lipoApiKey: 'test-key' }, onReport: { sound: true, focus: false, notification: false }, displayHistoryStations: true },
    }
    const http = {
        getResponse: async (...args) => { calls.push(args); return http.response },
        get: async () => http.feed,
    }
    const { store, sourceTypes, getProviderLabel } = evaluateStore('src/stores/status.js', 'useStatusStore', {
        ...dataSources, ...usgsData, ...earthquakeParameters, ...tsunami, ...shindoUtils, ...jmaDetail, defineStore, Http: http,
        eqUrls: {
            cencIr_http: 'https://example.test/cenc-ir', usgsEqlist_http: 'https://example.test/feed',
            jmaEqlist_http: 'https://example.test/quake',
            jmaDetail_http: 'https://example.test/jma-detail',
        },
        useTimeStore: () => ({ getTimeStamp: () => Date.now() }),
        iconUrls: {}, isTauri: () => false, useSettingsStore: () => settings,
        systemTimeZone: 8, timeToStamp, stampToTime,
        convertCompactTimeString: () => null,
        convertTimeString: (value, zone) => stampToTime(timeToStamp(value, zone), 8),
        calcTimeDiff: (a, az, b, bz) => timeToStamp(a, az) - timeToStamp(b, bz),
        getFEName: () => '', setClassName: (value, shindo, canceled) => canceled ? 'gray' : 'white',
        calcCsisLevel: (magnitude, depth, distance, useSymbol = true) => {
            intensityCalculations.push([magnitude, depth, distance])
            return Number.isFinite(magnitude) ? '3' : useSymbol ? '?' : '不明'
        },
        ElMessage: message => messages.push(message), playSound: sound => sounds.push(sound),
        focusWindow() {}, sendMyNotification() {},
        console: { log(error) { throw error }, warn(...args) { warnings.push(args) } },
        ...dependencies,
    }, '({ store: useStatusStore(), sourceTypes, getProviderLabel })')
    store.configureDataSources(Object.fromEntries(Object.keys(dataSources.lipoSourceTypes).map(source => [source, { lipo: true }])))
    store.sourceRoutes.usgsEqlist.usgs = true
    return { store, settings, messages, sounds, http, calls, warnings, intensityCalculations, sourceTypes, getProviderLabel }
}
const event = (overrides = {}) => ({
    source: 0,
    eventId: 'event-1', reportNum: 2, originTime: '2026-11-04 01:02:03', reportTime: '2026-11-04 01:02:10',
    originTimeStamp: Date.parse('2026-11-04T01:02:03Z'), reportTimeStamp: Date.parse('2026-11-04T01:02:10Z'),
    epicenter: 'test', latitude: 35, longitude: 140, depth: 0, magnitude: 4.2, maxIntensity: 0,
    ...overrides,
})
const cencIrRow = (overrides = {}) => ({
    City: '那曲市', County: '巴青县', Date: '2026-11-04 01:02:03', Dist: 12.34,
    INT: 1.5, IPGA: -0.5, IPGV: null, Mag: 4.2, PGA: 2.3, PGV: 0,
    Province: '西藏', Town: null, evName: '西藏那曲市巴青县', evdp: 10, evla: 31.93, evlo: 94.12,
    network: 'XZ', stID: '0001', stName: ' 测试站 ', stla: 31.8, stlo: 94.2, tag: 0,
    ...overrides,
})

const setupHttpPolling = t => {
    let now = 0, clockOffset = 0, nextTimerId = 0
    const timers = new Map(), requests = []
    t.mock.method(Date, 'now', () => now + clockOffset)
    t.mock.method(globalThis, 'setInterval', (callback, delay) => {
        const id = ++nextTimerId
        timers.set(id, { callback, delay, at: now + delay })
        return id
    })
    t.mock.method(globalThis, 'clearInterval', id => timers.delete(id))
    const { store, http } = setup()
    store.configureDataSources({
        jmaEqlist: { p2pquake: true }, jmaTsunami: { wolfx: true }, usgsEqlist: { usgs: true },
    })
    http.get = async url => { requests.push({ path: new URL(url).pathname, at: Date.now() }) }
    t.after(() => store.disconnect())
    const advance = async ms => {
        const until = now + ms
        while (true) {
            const timer = [...timers.values()].sort((a, b) => a.at - b.at)[0]
            if (!timer || timer.at > until) break
            now = timer.at
            timer.at += timer.delay
            await timer.callback()
        }
        now = until
    }
    const times = path => requests.filter(request => request.path === path).map(request => request.at)
    return { store, advance, times, setClockOffset: offset => { clockOffset = offset } }
}

test('P2PQuake polls every second while disconnected and every 30 seconds while connected', async t => {
    const { store, advance, times } = setupHttpPolling(t)
    store.eqMessage.jmaEqlist.id = 'cached-quake'
    store.tsunamiMessage.jmaTsunami.id = 'cached-tsunami'
    store.webSocketStatus.p2pquake.readyState = 0
    store.connect('http')
    await advance(4000)
    assert.deepEqual(times('/quake'), [1000, 2000, 3000, 4000])
    assert.deepEqual(times('/tsunami'), [])

    store.webSocketStatus.p2pquake.readyState = 1
    store.eqMessage.jmaEqlist.id = ''
    store.tsunamiMessage.jmaTsunami.id = ''
    await advance(30000)
    assert.deepEqual(times('/quake'), [1000, 2000, 3000, 4000, 5000])
    await advance(1000)
    assert.deepEqual(times('/quake'), [1000, 2000, 3000, 4000, 5000, 35000])
    store.webSocketStatus.p2pquake.readyState = 3
    await advance(3000)
    assert.deepEqual(times('/quake'), [1000, 2000, 3000, 4000, 5000, 35000, 36000, 37000, 38000])
    assert.deepEqual(times('/tsunami'), [])
    store.webSocketStatus.p2pquake.readyState = 1
    await advance(31000)
    assert.deepEqual(times('/quake'), [1000, 2000, 3000, 4000, 5000, 35000, 36000, 37000, 38000, 39000, 69000])
    assert.deepEqual(times('/tsunami'), [])
})

test('USGS authentication loss schedules fallback five ticks after last availability', async t => {
    const { store, advance, times } = setupHttpPolling(t)
    store.lipoSocket = { availableSources: new Set(['usgs_report']), close() {} }
    store.webSocketStatus.lipo.readyState = 1
    store.lipoAuthStatus = -1
    store.connect('http')
    await advance(6000)
    assert.deepEqual(times('/feed'), [1000, 6000])

    store.lipoAuthStatus = 1
    await advance(5000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000])
    store.lipoAuthStatus = 0
    await advance(1000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000])
    await advance(4000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000])
    await advance(10000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000, 21000, 26000])
    store.lipoAuthStatus = 1
    await advance(5000)
    await advance(30000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000, 21000, 26000, 31000, 61000])
})

test('USGS socket loss starts HTTP fallback before the pending 30-second request', async t => {
    const { store, advance, times } = setupHttpPolling(t)
    store.lipoSocket = { availableSources: new Set(['usgs_report']), close() {} }
    store.webSocketStatus.lipo.readyState = 1
    store.lipoAuthStatus = 1
    store.connect('http')
    await advance(4000)
    assert.deepEqual(times('/feed'), [1000])
    store.webSocketStatus.lipo.readyState = 3
    await advance(1000)
    assert.deepEqual(times('/feed'), [1000])
    await advance(4000)
    assert.deepEqual(times('/feed'), [1000, 9000])
    await advance(10000)
    assert.deepEqual(times('/feed'), [1000, 9000, 14000, 19000])
    store.webSocketStatus.lipo.readyState = 1
    await advance(5000)
    await advance(30000)
    assert.deepEqual(times('/feed'), [1000, 9000, 14000, 19000, 24000, 54000])
})

test('USGS source disappearance starts fallback once and missing snapshots retain five-second polling', async context => {
    const { store, advance, times } = setupHttpPolling(context)
    store.webSocketStatus.lipo.readyState = 1
    store.lipoAuthStatus = 1
    store.connect('http')
    await advance(1000)
    store.lipoSocket = { availableSources: new Set(['cenc_report']), close() {} }
    await advance(5000)
    assert.deepEqual(times('/feed'), [1000, 6000])

    store.lipoSocket.availableSources.add('usgs_report')
    await advance(5000)
    store.lipoSocket.availableSources.clear()
    await advance(1000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000])
    await advance(3000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000])
    await advance(1000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000])
    store.lipoSocket.availableSources.add('usgs_report')
    await advance(5000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000, 21000])
    await advance(30000)
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000, 21000, 51000])
})

test('USGS connection flapping preserves earlier deadlines without polling more than once every five ticks', async t => {
    const { store, advance, times } = setupHttpPolling(t)
    store.lipoSocket = { availableSources: new Set(['usgs_report']), close() {} }
    store.webSocketStatus.lipo.readyState = 1
    store.lipoAuthStatus = 1
    store.connect('http')
    await advance(1000)

    for(let tick = 2; tick <= 26; tick++) {
        store.webSocketStatus.lipo.readyState = tick % 2 === 0 ? 3 : 1
        await advance(1000)
    }
    assert.deepEqual(times('/feed'), [1000, 6000, 11000, 16000, 21000, 26000])
})

test('HTTP polling counts callbacks without waiting an extra tick when clock readings are 1 ms early', async t => {
    const { store, advance, times, setClockOffset } = setupHttpPolling(t)
    store.connect('http')
    await advance(1000)
    setClockOffset(-1)
    await advance(5000)
    assert.deepEqual(times('/quake'), [1000, 1999, 2999, 3999, 4999, 5999])
    assert.deepEqual(times('/tsunami'), [])
    assert.deepEqual(times('/feed'), [1000, 5999])

    store.webSocketStatus.p2pquake.readyState = 1
    store.webSocketStatus.lipo.readyState = 1
    store.lipoAuthStatus = 1
    store.lipoSocket = { availableSources: new Set(['usgs_report']), close() {} }
    await advance(5000)
    setClockOffset(-2)
    await advance(30000)
    assert.deepEqual(times('/quake'), [1000, 1999, 2999, 3999, 4999, 5999, 6999, 36998])
    assert.deepEqual(times('/tsunami'), [])
    assert.deepEqual(times('/feed'), [1000, 5999, 10999, 40998])
})

test('HTTP polling respects provider switches and replaces or stops its schedule on reconnect or disconnect', async t => {
    const { store, advance, times } = setupHttpPolling(t)
    store.configureDataSources({ jmaEqlist: { p2pquake: false, lipo: true }, usgsEqlist: { usgs: false, lipo: true } })
    store.connect('http')
    await advance(3000)
    assert.deepEqual(times('/quake'), [])
    assert.deepEqual(times('/tsunami'), [])
    assert.deepEqual(times('/feed'), [])

    store.configureDataSources({ jmaEqlist: { p2pquake: true }, jmaTsunami: { wolfx: true }, usgsEqlist: { usgs: true } })
    store.connect('http')
    store.connect('http')
    await advance(2000)
    assert.deepEqual(times('/quake'), [4000, 5000])
    assert.deepEqual(times('/tsunami'), [])
    assert.deepEqual(times('/feed'), [4000])
    store.disconnect()
    await advance(60000)
    assert.deepEqual(times('/quake'), [4000, 5000])
    assert.deepEqual(times('/tsunami'), [])
    assert.deepEqual(times('/feed'), [4000])
})

const setupLipoConnection = context => {
    class FakeClient {
        constructor(urls, options) { this.options = options }
        setStateHandler(handler) { handler(1, 0) }
        setCloseHandler(handler) { this.closeHandler = handler }
        setMessageHandler(handler) { this.messageHandler = handler }
        close() { this.closeHandler?.() }
    }
    const state = setup({ LipoApiClient: FakeClient, WolfxClient: FakeClient })
    context.after(() => state.store.disconnect())
    return state
}

test('Lipo subscribes only to enabled provider routes and includes CENC intensity summaries', context => {
    const { store } = setupLipoConnection(context)
    store.connect('ws')
    assert.deepEqual(new Set(store.lipoSocket.options.subscribe), new Set([
        'jma_eew', 'cea_eew', 'icl_eew', 'kma_eew', 'cwa_report', 'cenc_report',
        'kma_report', 'usgs_report', 'nmefc_tsunami', 'cenc_ir',
    ]))
    assert.equal(store.lipoSocket.options.subscribe.length, 10)
    store.configureDataSources({
        ceaEew: { lipo: true }, cwaEew: { wolfx: true },
        cencEqlist: { wolfx: true, lipo: false }, usgsEqlist: { usgs: true, lipo: true },
    })
    store.connect('ws')
    assert.deepEqual(store.lipoSocket.options.subscribe, ['cea_eew', 'usgs_report'])
    assert.deepEqual(store.lipoSocket.options.reportRequests, ['usgs_report_list'])
    store.configureDataSources({ cencEqlist: { wolfx: true, lipo: false } })
    store.connect('ws')
    assert.equal(store.lipoSocket, null)
})

test('Lipo keeps authentication success and shows a separate warning only for denied subscriptions', context => {
    const { store, messages } = setupLipoConnection(context)
    store.connect('ws')
    for (const success of [['cea_eew'], []]) {
        messages.length = 0
        store.lipoSocket.messageHandler({
            type: 'auth_ok',
            data: { subscription: { success, denied: ['icl_eew', 'cenc_ir'], unknown: ['unrecognized_source'] } },
        })
        assert.equal(store.lipoAuthStatus, 1)
        assert.equal(store.lipoError, '')
        assert.deepEqual(messages, [
            { message: 'Lipo API认证成功', type: 'success' },
            {
                message: 'Lipo API 以下数据源未获授权：icl_eew、cenc_ir',
                type: 'warning', duration: 10000, showClose: true,
            },
        ])
    }
    for (const subscription of [undefined, { success: [], denied: [], unknown: ['unrecognized_source'] }]) {
        messages.length = 0
        store.lipoSocket.messageHandler({ type: 'auth_ok', data: { subscription } })
        assert.equal(store.lipoAuthStatus, 1)
        assert.deepEqual(messages, [{ message: 'Lipo API认证成功', type: 'success' }])
    }
})

test('Lipo applies source-specific zero fallbacks while preserving report depths and time zones', () => {
    const { store, intensityCalculations } = setup()
    for(const [source, depth, intensity, depthText] of [
        ['ceaEew', 0, '3', '深度: 0km'],
        ['iclEew', null, '3', '深度: 不明'],
        ['kmaEew', null, '0', '깊이: 불명'],
        ['kmaEqlist', 0, '0', '깊이: 0km'],
    ]) {
        store.setEqMessage(source, event(), 'lipo')
        assert.equal(store.eqMessage[source].depth, depth, source)
        assert.equal(store.eqMessage[source].calcDepth, depth ?? 10, source)
        assert.equal(store.eqMessage[source].maxIntensity, intensity, source)
        assert.equal(store.eqMessage[source].depthText, depthText, source)
    }
    assert.deepEqual(intensityCalculations, [[4.2, 0, 0], [4.2, 10, 0]])
    assert.equal(store.eqMessage.ceaEew.reportTime, '2026-11-04 01:02:03')
    assert.equal(store.eqMessage.iclEew.reportTime, '2026-11-04 01:02:10')
    assert.equal(store.eqMessage.kmaEew.timeZone, 9)
    assert.equal(store.eqMessage.kmaEqlist.timeZone, 9)
    store.setEqMessage('usgsEqlist', event({ depth: -1.5, maxIntensity: undefined }), 'lipo')
    assert.equal(store.eqMessage.usgsEqlist.originTime, '2026-11-04 09:02:03')
    assert.equal(store.eqMessage.usgsEqlist.reportTime, '2026-11-04 09:02:10')
    assert.equal(store.eqMessage.usgsEqlist.timeZone, 8)
    assert.equal(store.eqMessage.usgsEqlist.depth, -1.5)
})

test('CEA and ICL estimate missing intensity while KMA leaves it empty and keeps supplied values', () => {
    const { store, intensityCalculations } = setup()
    for(const [index, missing] of [null, undefined].entries()) {
        intensityCalculations.length = 0
        for(const source of ['ceaEew', 'iclEew', 'kmaEew', 'kmaEqlist']) {
            store.setEqMessage(source, event({ reportNum: index + 1, depth: missing, maxIntensity: missing }), 'lipo')
            assert.equal(store.eqMessage[source].depth, null, source)
            assert.equal(store.eqMessage[source].calcDepth, 10, source)
            assert.equal(store.eqMessage[source].maxIntensity, source.startsWith('kma') ? '' : '3', source)
            assert.equal(store.eqMessage[source].isWarn, false, source)
        }
        assert.deepEqual(intensityCalculations, [[4.2, 10, 0], [4.2, 10, 0]])
        store.setHistory('kmaEqlist', [event({ maxIntensity: missing, depth: 0 })], 'lipo')
        assert.equal(store.history.kmaEqlist[0].maxIntensity, '')
        assert.equal(store.history.kmaEqlist[0].depth, 0)
    }
    intensityCalculations.length = 0
    for(const [index, magnitude] of [4.2, null].entries()) {
        for(const source of ['ceaEew', 'iclEew', 'kmaEew', 'kmaEqlist']) {
            store.setEqMessage(source, event({ reportNum: index + 3, magnitude, depth: 25, maxIntensity: 7 }), 'lipo')
            assert.equal(store.eqMessage[source].depth, 25, source)
            assert.equal(store.eqMessage[source].maxIntensity, '7', source)
            if(source.endsWith('Eew')) assert.equal(store.eqMessage[source].isWarn, true, source)
        }
    }
    assert.deepEqual(intensityCalculations, [])
})

test('Lipo KMA maps revisions to provider types and supplies Korean text for missing epicenters', () => {
    for(const [rev, epicenter] of [
        [0, null], [0, undefined], [0, ''], [undefined, null], [null, null],
        [0, '경북 상주시'], [1, '경북 상주시 북서쪽 22km 지역'],
    ]) {
        const { store, getProviderLabel } = setup()
        store.receiveLipoMessage({ type: 'kma_eew', data: event({ rev, epicenter }) })
        const message = store.eqMessage.kmaEew
        assert.equal(message.type, rev ?? 0)
        assert.equal(message.source, 'kmaEew')
        assert.equal(Object.hasOwn(message, 'rev'), false)
        assert.equal(getProviderLabel(message), 'Lipo')
        assert.equal(message.hypocenter, epicenter || '미상 지명')
        assert.equal(message.hypocenterText, '위치: ' + (epicenter || '미상 지명'))
        assert.equal(message.reportNumText, '제2보')
        assert.equal(message.reportTime, event().reportTime)
    }
})

test('Lipo KMA displays the last received version even when its report or revision is older', () => {
    const { store } = setup()
    const deliver = data => store.receiveLipoMessage({ type: 'kma_eew', data })
    const initial = event({ rev: 0, epicenter: null })
    deliver(initial)
    const original = { ...store.eqMessage.kmaEew }
    const epicenter = '경북 상주시 북서쪽 22km 지역'
    deliver({ ...initial, rev: 1, epicenter })
    const confirmed = { ...original, type: 1, hypocenter: epicenter, hypocenterText: '위치: ' + epicenter }
    assert.deepEqual(store.eqMessage.kmaEew, confirmed, 'Confirmation changes only the name and revision')

    for(const fields of [{ rev: 0 }, { rev: 1 }, { rev: undefined }, { reportNum: 1, rev: 1 }]) {
        deliver({ ...initial, rev: 1, epicenter })
        const incoming = { ...initial, ...fields, epicenter: 'last received name', reportTime: '2026-11-04 01:02:00' }
        deliver(incoming)
        assert.equal(store.eqMessage.kmaEew.reportNum, incoming.reportNum)
        assert.equal(store.eqMessage.kmaEew.type, incoming.rev ?? 0)
        assert.equal(store.eqMessage.kmaEew.reportTime, incoming.reportTime)
        assert.equal(store.eqMessage.kmaEew.hypocenter, incoming.epicenter)
        assert.equal(store.eqMessage.kmaEew.hypocenterText, '위치: ' + incoming.epicenter)
    }
    deliver({ ...initial, rev: 1, epicenter })
    deliver(null)
    assert.deepEqual(store.eqMessage.kmaEew, confirmed, 'An empty snapshot does not clear the event')

    deliver({ ...initial, reportNum: 3, magnitude: 4.5 })
    assert.equal(store.eqMessage.kmaEew.reportNum, 3)
    assert.equal(store.eqMessage.kmaEew.type, 0)
    assert.equal(store.eqMessage.kmaEew.magnitude, 4.5)
    assert.equal(store.eqMessage.kmaEew.hypocenter, '미상 지명')
    deliver({ ...initial, rev: 1, epicenter })
    assert.deepEqual(store.eqMessage.kmaEew, confirmed, 'The store follows reception order, including a lower report number')

    deliver({ ...initial, reportNum: 3, rev: 1, epicenter })
    deliver({ ...initial, reportNum: 4, rev: undefined })
    assert.equal(store.eqMessage.kmaEew.type, 0, 'A missing revision must not inherit the preceding report type')
    deliver({ ...initial, reportNum: 4, rev: 1, epicenter })
    deliver({ ...initial, eventId: 'next-event', reportNum: 1 })
    assert.equal(store.eqMessage.kmaEew.id, 'next-event')
    assert.equal(store.eqMessage.kmaEew.reportNum, 1)
    assert.equal(store.eqMessage.kmaEew.type, 0)
    assert.equal(store.eqMessage.kmaEew.hypocenter, '미상 지명')
})

test('Lipo KMA accepts a confirmation even when the place name does not change', () => {
    const { store } = setup()
    const data = event({ rev: 0, epicenter: '경북 상주시' })
    store.receiveLipoMessage({ type: 'kma_eew', data })
    const original = { ...store.eqMessage.kmaEew }
    store.receiveLipoMessage({ type: 'kma_eew', data: { ...data, rev: 1 } })
    assert.deepEqual(store.eqMessage.kmaEew, { ...original, type: 1 })
})

test('Lipo KMA rejects unknown revision identities without changing the displayed event', () => {
    const { store, warnings } = setup()
    store.receiveLipoMessage({ type: 'kma_eew', data: event({ rev: 0 }) })
    const original = { ...store.eqMessage.kmaEew }
    for(const rev of [-1, 2, 0.5]) {
        store.receiveLipoMessage({ type: 'kma_eew', data: event({ reportNum: 3, rev, epicenter: 'unknown version' }) })
        assert.deepEqual(store.eqMessage.kmaEew, original)
    }
    assert.equal(warnings.length, 3)
})

test('CWA reports use the supplied report time or the unchanged origin time', () => {
    const { store } = setup()
    for(const reportTime of [event().reportTime, undefined, null, '']) {
        store.setEqMessage('cwaEqlist', event({ reportTime, maxIntensity: '3級' }), 'lipo')
        assert.equal(store.eqMessage.cwaEqlist.reportTime, reportTime || event().originTime)
    }
})

test('Lipo JMA translates cancellation and final/training flags with its upstream priority', () => {
    const { store } = setup()
    store.setEqMessage('jmaEew', event({ maxIntensity: '5弱', isWarn: true, isFinal: true, isTraining: true, isCanceled: true }), 'lipo')
    const message = store.eqMessage.jmaEew
    assert.equal(message.type, 0)
    assert.equal(message.isCanceled, true)
    assert.equal(message.isFinal, true)
    assert.equal(message.reportNum, 2)
    assert.equal(message.timeZone, 9)
    assert.match(message.titleText, /訓練.*取消/)
    store.setEqMessage('jmaEew', event({ maxIntensity: undefined, depth: null, epicenter: undefined, magnitude: undefined }), 'lipo')
    assert.equal(message.isCanceled, false)
    assert.equal(message.isFinal, false)
    assert.equal(message.maxIntensity, '不明')
    assert.equal(message.magnitude, null)
    assert.equal(message.calcMagnitude, 0)
    assert.equal(message.magnitudeText, 'マグニチュード: 不明')
})

test('JMA assumption methods use provider-specific fields and clear the text on regular reports', () => {
    const { store } = setup()
    const wolfx = {
        EventID: 'jma-methods', Serial: 1, AnnouncedTime: '2026/11/04 01:02:10',
        OriginTime: '2026/11/04 01:02:03', Title: 'test', Hypocenter: 'test',
        Latitude: 35, Longitude: 140, Depth: 10, Magnitude: 5, MaxIntensity: '5弱',
        WarnArea: [], isCancel: false, isAssumption: false,
    }
    for(const [fields, text] of [
        [{ CodeType: '最大予測震度のみの緊急地震速報', Magnitude: 0 }, '大きな加速度を検知'],
        [{ isAssumption: true, Magnitude: 1 }, '仮定震源要素'],
        [{ CodeType: '最大予測震度のみの緊急地震速報', isAssumption: true }, '大きな加速度を検知'],
        [{ Magnitude: 0 }, ''],
        [{ Magnitude: 1 }, ''],
        [{}, ''],
    ]) {
        store.setEqMessage('jmaEew', { ...wolfx, ...fields }, 'wolfx')
        assert.equal(store.eqMessage.jmaEew.isAssumption, text !== '')
        assert.equal(store.eqMessage.jmaEew.assumptionText, text)
    }
    for(const source of [0, 1]) {
        for(const magnitude of [0, undefined, null]) {
            const data = event({ source, magnitude, depth: null })
            if(magnitude === undefined) delete data.magnitude
            store.setEqMessage('jmaEew', data, 'lipo')
            assert.equal(store.eqMessage.jmaEew.isAssumption, true)
            assert.equal(store.eqMessage.jmaEew.assumptionText, '大きな加速度を検知')
        }
        store.setEqMessage('jmaEew', event({ source, magnitude: 1, depth: 10 }), 'lipo')
        assert.equal(store.eqMessage.jmaEew.isAssumption, true)
        assert.equal(store.eqMessage.jmaEew.assumptionText, '仮定震源要素')
        for(const fields of [{ magnitude: 1, depth: 0 }, { magnitude: 1, depth: null }, { magnitude: 1, depth: undefined }, { magnitude: 1.1, depth: 10 }]) {
            store.setEqMessage('jmaEew', event({ source, ...fields }), 'lipo')
            assert.equal(store.eqMessage.jmaEew.isAssumption, false)
            assert.equal(store.eqMessage.jmaEew.assumptionText, '')
        }
    }
    store.setEqMessage('jmaEew', event({ magnitude: 0 }), 'lipo')
    store.setEqMessage('jmaEew', wolfx, 'wolfx')
    assert.equal(store.eqMessage.jmaEew.isAssumption, false)
    assert.equal(store.eqMessage.jmaEew.assumptionText, '')
    store.setEqMessage('jmaEew', { ...wolfx, isAssumption: true }, 'wolfx')
    store.setEqMessage('jmaEew', event(), 'lipo')
    assert.equal(store.eqMessage.jmaEew.isAssumption, false)
    assert.equal(store.eqMessage.jmaEew.assumptionText, '')

    for(const useShindo of [false, true]) {
        for(const isAssumption of [true, false]) {
            store.setEqMessage('mockEew', { useShindo, isAssumption, assumptionText: 'old text' }, 'mock')
            assert.equal(store.eqMessage.mockEew.assumptionText, isAssumption ? '假定震源要素' : '')
        }
    }
    assert.equal(store.eqMessage.ceaEew.assumptionText, '')
})

test('Lipo JMA upstream priority preserves provider labels and replaces regional forecasts', () => {
    const { store, getProviderLabel, warnings } = setup()
    const values = [
        ['4', '5+', '5強'],
        ['4', '6弱', '6弱'],
        ['5+', 'over', '5強'],
        ['6-', 'over', '6弱'],
        ['0', 'over', '0'],
        ['不明', 'over', '不明'],
        [undefined, 'over', '不明'],
        [null, 'over', '不明'],
        ['', 'over', '不明'],
        [4, 'over', '不明'],
        ['4', '不明', '不明'],
        ['4', '0', '0'],
        ['4', undefined, '不明'],
        ['4', null, '不明'],
        ['4', '', '不明'],
        ['4', 4, '不明'],
    ]
    const warnArea = values.map(([from, to], index) => ({ name: `area-${index}`, code: index, intensity: { from, to } }))
    store.receiveLipoMessage({ type: 'jma_eew', data: event({ source: 1, warnArea, maxIntensity: '6弱' }) })
    const message = store.eqMessage.jmaEew
    assert.equal(message.type, 1)
    assert.equal(message.source, 'jmaEew')
    assert.equal(Object.hasOwn(message, 'lipoSource'), false)
    assert.equal(getProviderLabel(message), 'Lipo1')
    assert.deepEqual(JSON.parse(message.warnArea).map(({ name, intensity }) => [name, intensity]),
        values.map(([, , expected], index) => [`area-${index}`, expected]))
    for(const fields of [
        { source: 0, reportNum: 3, warnArea: null },
        { source: 0, warnArea },
        { source: 1, warnArea: [] },
        { source: 1, warnArea: null },
        { source: 1, warnArea: undefined },
        { source: 1, warnArea, isCanceled: true },
    ]) {
        store.setEqMessage('jmaEew', event({ source: 1, warnArea }), 'lipo')
        store.setEqMessage('jmaEew', event(fields), 'lipo')
        assert.equal(message.warnArea, '[]')
        assert.equal(message.type, fields.source === 1 ? 1 : 0)
        assert.equal(getProviderLabel(message), fields.source === 1 ? 'Lipo1' : 'Lipo0')
    }
    const previous = { ...message }
    for(const source of [2, undefined, null]) {
        store.receiveLipoMessage({ type: 'jma_eew', data: event({ source }) })
        assert.deepEqual(message, previous)
    }
    assert.equal(warnings.length, 3)
})

test('provider routing follows sourceTypes after reordering, including single-provider sources', () => {
    const { store, sourceTypes, getProviderLabel } = setup()
    const wolfx = {
        EventID: 'wolfx-event', Serial: 3, AnnouncedTime: '2026/11/04 01:02:10',
        OriginTime: '2026/11/04 01:02:03', Title: 'test', Hypocenter: 'Wolfx event',
        Latitude: 35, Longitude: 140, Depth: 10, Magnitude: 4.2, MaxIntensity: '4',
        WarnArea: [], isCancel: false,
    }
    store.setEqMessage('jmaEew', wolfx, 'wolfx')
    assert.equal(store.eqMessage.jmaEew.type, 2)
    assert.equal(getProviderLabel(store.eqMessage.jmaEew), 'Wolfx')
    sourceTypes.jmaEew = { 0: 'lipo_0', 1: 'wolfx', 2: 'lipo_1' }
    store.receiveLipoMessage({ type: 'jma_eew', data: event({ maxIntensity: '4' }) })
    assert.equal(store.eqMessage.jmaEew.type, 0)
    assert.equal(store.eqMessage.jmaEew.id, 'event-1')
    assert.equal(getProviderLabel(store.eqMessage.jmaEew), 'Lipo0')
    store.receiveLipoMessage({ type: 'jma_eew', data: event({ source: 1, maxIntensity: '4' }) })
    assert.equal(store.eqMessage.jmaEew.type, 2)
    assert.equal(getProviderLabel(store.eqMessage.jmaEew), 'Lipo1')
    store.setEqMessage('jmaEew', wolfx, 'wolfx')
    assert.equal(store.eqMessage.jmaEew.type, 1)
    assert.equal(store.eqMessage.jmaEew.id, 'wolfx-event')
    assert.equal(store.eqMessage.jmaEew.reportNum, 3)
    assert.equal(getProviderLabel(store.eqMessage.jmaEew), 'Wolfx')

    // The same provider has an independent rank for each source.
    store.setEqMessage('ceaEew', event(), 'lipo')
    assert.equal(store.eqMessage.ceaEew.type, 1)
    sourceTypes.ceaEew = { 0: 'lipo', 1: 'wolfx' }
    store.setEqMessage('ceaEew', event({ depth: 0 }), 'lipo')
    assert.equal(store.eqMessage.ceaEew.type, 0)
    assert.equal(store.eqMessage.ceaEew.depth, 0)
    store.setEqMessage('ceaEew', {
        EventID: 'cea-wolfx', ReportNum: 3, ReportTime: event().reportTime,
        OriginTime: event().originTime, HypoCenter: 'CEA event', Latitude: 30,
        Longitude: 105, Depth: 8, Magnitude: 5, MaxIntensity: 4,
    }, 'wolfx')
    assert.equal(store.eqMessage.ceaEew.type, 1)
    assert.equal(store.eqMessage.ceaEew.id, 'cea-wolfx')
    assert.equal(store.eqMessage.ceaEew.depth, 8)

    sourceTypes.cwaEew = { 2: 'wolfx' }
    store.setEqMessage('cwaEew', {
        ID: 'cwa-event', ReportNum: 1, ReportTime: event().reportTime, OriginTime: event().originTime,
        HypoCenter: 'CWA event', Latitude: 24, Longitude: 121, Depth: 10, Magnitude: 5, MaxIntensity: '4',
    }, 'wolfx')
    assert.equal(store.eqMessage.cwaEew.type, 2)
    assert.equal(store.eqMessage.cwaEew.id, 'cwa-event')
    sourceTypes.kmaEew = { 4: 'lipo_rev0', 5: 'lipo_rev1' }
    store.setEqMessage('kmaEew', event({ rev: 1, epicenter: '경북 상주시' }), 'lipo')
    assert.equal(store.eqMessage.kmaEew.type, 5)
    assert.equal(getProviderLabel(store.eqMessage.kmaEew), 'Lipo')
    store.setEqMessage('kmaEew', event({ rev: 0, epicenter: null }), 'lipo')
    assert.equal(store.eqMessage.kmaEew.type, 4)
    assert.equal(store.eqMessage.kmaEew.hypocenter, '미상 지명')
    assert.equal(getProviderLabel(store.eqMessage.kmaEew), 'Lipo')
    for(const source of ['iclEew', 'cwaEqlist', 'kmaEqlist']) {
        sourceTypes[source] = { 0: 'lipo' }
        store.setEqMessage(source, event({ maxIntensity: undefined, epicenter: undefined }), 'lipo')
        assert.equal(store.eqMessage[source].type, 0, source)
        assert.equal(store.eqMessage[source].id, 'event-1', source)
    }
})

test('unknown providers and failed parsing leave messages unchanged; mock payloads cannot override routing', () => {
    const { store, sourceTypes, warnings, getProviderLabel } = setup()
    store.setEqMessage('jmaEew', event({ maxIntensity: '4' }), 'lipo')
    const previous = { ...store.eqMessage.jmaEew }
    for(const provider of [undefined, 0, 1, 'unknown', 'usgs']) {
        store.setEqMessage('jmaEew', {}, provider)
    }
    store.setEqMessage('unknown', {}, 'lipo')
    assert.equal(warnings.length, 6)
    assert.deepEqual(store.eqMessage.jmaEew, previous)
    assert.throws(() => store.setEqMessage('jmaEew', { EventID: 'incomplete', Serial: 99 }, 'wolfx'))
    assert.deepEqual(store.eqMessage.jmaEew, previous)
    sourceTypes.mockEew = { 2: 'mock' }
    store.setEqMessage('mockEew', { source: 'jmaEew', type: 0, id: 'mock-event', isEew: true }, 'mock')
    assert.equal(store.eqMessage.mockEew.source, 'mockEew')
    assert.equal(store.eqMessage.mockEew.type, 2)
    assert.equal(getProviderLabel(store.eqMessage.mockEew), 'MOCK')
})

test('GQ stores quality separately, preserves it on cancellation, and resets it for a different event', () => {
    const { store, getProviderLabel } = setup()
    const report = {
        Id: 'gq-event', RevisionId: 1, OriginTime: '2026-11-04T01:02:03Z',
        LastUpdatedTime: '2026-11-04T01:02:10Z', Latitude: 30, Longitude: 105,
        Depth: 10, Magnitude: 5, Region: 'GQ event', Quality: { QualityLevel: 0 },
    }
    store.setEqMessage('gqEew', report, 'globalquake')
    assert.equal(store.eqMessage.gqEew.type, 0)
    assert.equal(store.eqMessage.gqEew.quality, 0)
    assert.equal(getProviderLabel(store.eqMessage.gqEew), 'GQ')
    store.setEqMessage('gqEew', { ...report, RevisionId: 2, Quality: { QualityLevel: 4 } }, 'globalquake')
    assert.equal(store.eqMessage.gqEew.type, 0)
    assert.equal(store.eqMessage.gqEew.quality, 4)
    store.setEqMessage('gqEew', { Id: report.Id, RevisionId: -1 }, 'globalquake')
    assert.equal(store.eqMessage.gqEew.isCanceled, true)
    assert.equal(store.eqMessage.gqEew.reportNum, 2)
    assert.equal(store.eqMessage.gqEew.quality, 4)
    store.setEqMessage('gqEew', { ...report, Id: 'gq-next', Quality: undefined }, 'globalquake')
    assert.equal(store.eqMessage.gqEew.quality, 9)
    assert.equal(store.eqMessage.gqEew.isCanceled, false)
})

test('CENC provider reordering preserves the time filter and does not relabel rejected reports', () => {
    const { store, sourceTypes } = setup()
    sourceTypes.cencEqlist = { 0: 'lipo', 1: 'wolfx' }
    store.setEqMessage('cencEqlist', event(), 'lipo')
    const previous = { ...store.eqMessage.cencEqlist }
    const wolfx = { No1: {
        EventID: 'cenc-wolfx', ReportTime: event().reportTime, time: event().originTime,
        type: 'reviewed', placeName: 'CENC event', latitude: '35', longitude: '140', depth: '10', magnitude: '5',
    } }
    store.setEqMessage('cencEqlist', wolfx, 'wolfx')
    assert.deepEqual(store.eqMessage.cencEqlist, previous)
    wolfx.No1.ReportTime = '2026-11-04 01:02:40'
    store.setEqMessage('cencEqlist', wolfx, 'wolfx')
    assert.equal(store.eqMessage.cencEqlist.type, 1)
    assert.equal(store.eqMessage.cencEqlist.id, 'cenc-wolfx')
})

test('CENC and CWA lists use new IDs/fields, preserve Wolfx merge, and replace empty snapshots', () => {
    const { store } = setup()
    store.setHistory('cencEqlist', [event({ eventId: 'cenc:123', reviewType: 'reviewed' })], 'lipo')
    store.setHistory('cencEqlist', { No1: {
        EventID: 'wolfx:123', time: '2026-11-04 01:02:03', type: 'reviewed', placeName: 'test',
        latitude: '35', longitude: '140', depth: '0', magnitude: '4.2',
    } }, 'wolfx')
    assert.equal(store.history.cencEqlist.length, 1)
    assert.equal(store.history.cencEqlist[0].id, 'cenc:123')
    store.setHistory('cwaEqlist', [event({ eventId: 'cwa:123', maxIntensity: '5弱', url: 'https://example.test/event' })], 'lipo')
    assert.equal(store.history.cwaEqlist[0].id, 'cwa:123')
    assert.equal(store.history.cwaEqlist[0].maxIntensity, '5弱')
    assert.equal(store.history.cwaEqlist[0].url, 'https://example.test/event')
    store.setHistory('cwaEqlist', [], 'lipo')
    assert.equal(store.history.cwaEqlist.length, 0)
    store.setHistory('cencEqlist', [], 'lipo')
    assert.equal(store.history.cencEqlist[0].id, 'wolfx:123')
})

test('CENC indexes all Lipo events at a timestamp and preserves unmatched Wolfx events in order', () => {
    let parses = 0
    const { store } = setup({ timeToStamp: (time, zone) => {
        parses++
        return timeToStamp(time, zone)
    } })
    const time = '2026-11-04 01:02:03'
    const wolfx = (EventID, latitude, overrides = {}) => ({
        EventID, time, type: 'reviewed', placeName: 'test',
        latitude, longitude: '140', depth: '0', magnitude: '4.2', ...overrides,
    })
    store.setHistory('cencEqlist', [
        event({ eventId: 'first' }),
        event({ eventId: 'second', latitude: 33 }),
        event({ eventId: 'invalid-lipo', originTime: 'invalid' }),
    ], 'lipo')
    parses = 0
    store.setHistory('cencEqlist', {
        No1: wolfx('matches-second', '33.0000000005'),
        No2: wolfx('matches-first', '35'),
        No3: wolfx('extra-1', '33.000000002'),
        No4: wolfx('extra-2', '33.000000002'),
        No5: wolfx('invalid-wolfx', '35', { time: 'invalid' }),
    }, 'wolfx')
    assert.equal(parses, 8)
    assert.deepEqual(store.history.cencEqlist.map(item => item.id),
        ['first', 'second', 'invalid-lipo', 'extra-1', 'extra-2', 'invalid-wolfx'])
    assert.equal(store.history.cencEqlist[0], store.cencHistoryCache.lipo[0])
    assert.equal(store.history.cencEqlist[3], store.cencHistoryCache.wolfx[2])
})

test('Wolfx JMA/CENC history skips empty EventID slots before parsing and replaces placeholder-only snapshots', () => {
    const { store } = setup()
    for(const source of ['jmaEqlist', 'cencEqlist']) {
        const valid = {
            EventID: 'event-1', time: '2026-11-04 01:02:03', time_full: '2026/11/04 01:02:03',
            location: 'test', placeName: 'test', type: 'reviewed',
            latitude: '35', longitude: '140', depth: source === 'jmaEqlist' ? '10km' : '10',
            magnitude: '0', shindo: '不明',
        }
        const placeholders = {
            No1: { EventID: '' }, No3: { EventID: null }, No4: {},
            No5: { EventID: '  ' }, No6: null,
        }
        store.setHistory(source, {
            ...placeholders, No2: valid, No7: { ...valid, EventID: 'event-2' }, md5: 'hash',
        }, 'wolfx')
        assert.deepEqual(store.history[source].map(item => item.id), ['event-1', 'event-2'])
        assert.equal(store.history[source][0].magnitude, 0)
        store.setHistory(source, placeholders, 'wolfx')
        assert.deepEqual(store.history[source], [])
        if(source === 'cencEqlist') assert.deepEqual(store.cencHistoryCache.wolfx, [])
    }
})

test('Wolfx CENC placeholder No1 does not overwrite the latest earthquake message', () => {
    const { store } = setup()
    store.setEqMessage('cencEqlist', event(), 'lipo')
    const previous = { ...store.eqMessage.cencEqlist }
    for(const No1 of [{ EventID: '' }, { EventID: null }, {}, { EventID: '  ' }, null]) {
        store.setEqMessage('cencEqlist', { No1 }, 'wolfx')
        assert.deepEqual(store.eqMessage.cencEqlist, previous)
    }
})

test('JMA/CWA history and replay keep kanji while display formatting and intensity ranks stay equivalent', () => {
    const { store } = setup()
    const component = read('src/components/components/EqlistHistory.vue')
    const source = component.slice(component.indexOf('const createMockEew'), component.indexOf('</script>'))
    const pending = []
    const dependencies = {
        statusStore: store, ...shindoUtils, ...earthquakeParameters, replayLeadSeconds: 5, replayState: {},
        timeStore: { getTimeStamp: () => 1 },
        dayjs: () => ({ add() { return this }, utcOffset() { return this }, format: () => event().originTime }),
        setTimeout: callback => pending.push(callback),
    }
    const createMockEew = new Function(...Object.keys(dependencies), source + '\nreturn createMockEew;')(...Object.values(dependencies))
    for(const [symbol, kanji] of [['0', '0'], ['5-', '5弱'], ['5+', '5強'], ['6-', '6弱'], ['6+', '6強'], ['?', '不明'], [null, '不明'], [undefined, '不明'], ['', '不明']]) {
        store.setHistory('jmaEqlist', { No1: {
            EventID: 'jma-history', time_full: '2026/11/04 01:02:03', location: 'test',
            latitude: '35', longitude: '140', depth: '10km', magnitude: '5', shindo: symbol,
        } }, 'wolfx')
        store.setHistory('cwaEqlist', [event({ maxIntensity: symbol ? kanji + '級' : symbol })], 'lipo')
        for(const name of ['jmaEqlist', 'cwaEqlist']) {
            const item = store.history[name][0]
            assert.equal(item.maxIntensity, kanji, name)
            createMockEew(item)
            pending.pop()()
            assert.equal(store.eqMessage.mockEew.maxIntensity, kanji)
            assert.equal(store.eqMessage.mockEew.maxIntensityText, '推定最大震度: ' + kanji)
            assert.equal(store.eqMessage.mockEew.isWarn, shindoUtils.getShindoRank(symbol) >= 5)
            assert.equal(shindoUtils.formatShindo(item.maxIntensity), symbol || '?')
            assert.equal(shindoUtils.formatShindo(symbol), symbol || '?')
            assert.equal(shindoUtils.formatShindo(symbol, false), kanji)
            assert.equal(shindoUtils.setClassName(item.maxIntensity, true), shindoUtils.setClassName(symbol, true))
        }
    }
})

test('live shindo messages normalize symbols before composing text and preserve cancellation and missing values', () => {
    const { store } = setup()
    const wolfx = {
        EventID: 'jma-live', ID: 'cwa-live', Serial: 1, ReportNum: 1,
        AnnouncedTime: '2026/11/04 01:02:10', ReportTime: event().reportTime, OriginTime: event().originTime,
        Title: 'test', Hypocenter: 'test', HypoCenter: 'test', Latitude: 35, Longitude: 140,
        Depth: 10, Magnitude: 5, MaxIntensity: '5+', WarnArea: [{ Chiiki: 'test', Shindo1: '6-' }],
    }
    for(const name of ['jmaEew', 'cwaEew']) {
        store.setEqMessage(name, wolfx, 'wolfx')
        assert.equal(store.eqMessage[name].maxIntensity, '5強')
        assert.ok(store.eqMessage[name].maxIntensityText.endsWith('5強'))
    }
    assert.equal(JSON.parse(store.eqMessage.jmaEew.warnArea)[0].intensity, '6弱')
    store.setEqMessage('jmaEew', { ...wolfx, isCancel: true, MaxIntensity: '' }, 'wolfx')
    assert.equal(store.eqMessage.jmaEew.maxIntensity, '不明')
    assert.equal(store.eqMessage.jmaEew.maxIntensityText, '推定最大震度: なし')
    for(const name of ['jmaEew', 'cwaEqlist']) {
        for(const [input, expected] of [['6+級', '6強'], ['0', '0'], ['?', '不明'], [null, '不明'], [undefined, '不明'], ['', '不明']]) {
            store.setEqMessage(name, event({ maxIntensity: input }), 'lipo')
            assert.equal(store.eqMessage[name].maxIntensity, expected, name)
            assert.ok(store.eqMessage[name].maxIntensityText.endsWith(expected))
        }
    }
    store.setEqMessage('mockEew', { useShindo: true, maxIntensity: '5-', maxIntensityText: '推定最大震度: 5-' }, 'mock')
    assert.equal(store.eqMessage.mockEew.maxIntensity, '5弱')
    assert.equal(store.eqMessage.mockEew.maxIntensityText, '推定最大震度: 5弱')
    for(const maxIntensity of [null, undefined, '']) {
        store.setEqMessage('mockEew', { useShindo: true, maxIntensity }, 'mock')
        assert.equal(store.eqMessage.mockEew.maxIntensity, '不明')
        assert.equal(store.eqMessage.mockEew.maxIntensityText, '推定最大震度: 不明')
    }
    store.setEqMessage('mockEew', { useShindo: false, maxIntensity: '5', maxIntensityText: '预估最大烈度: 5' }, 'mock')
    assert.equal(store.eqMessage.mockEew.maxIntensityText, '预估最大烈度: 5')
})

test('CENC IR uses ID differences after an empty baseline, ignores title/order changes, and updates history links', () => {
    const { store, messages, sounds } = setup()
    const id = 20261104010203
    store.setHistory('cencEqlist', [event({ eventId: 'cenc:123', reviewType: 'reviewed' })], 'lipo')
    store.receiveLipoMessage({ type: 'cenc_ir', data: [] })
    store.receiveLipoMessage({ type: 'cenc_ir', data: [{ id, title: 'new report' }] })
    assert.equal(messages.length, 1)
    assert.match(messages[0].message, /new report/)
    assert.equal(sounds.length, 1)
    assert.equal(store.history.cencEqlist[0].intReportId, String(id))
    store.receiveLipoMessage({ type: 'cenc_ir', data: [{ id, title: 'revised title' }] })
    store.receiveLipoMessage({ type: 'cenc_ir', data: [{ id, title: 'revised title' }] })
    assert.equal(messages.length, 1, 'Repeated query/reconnect snapshots do not notify again')
    store.receiveLipoMessage({ type: 'cenc_ir', data: [] })
    assert.equal(store.history.cencEqlist[0].intReportId, null)
    assert.equal(messages.length, 1)
    const cold = setup()
    cold.store.setIntReports([{ id, title: 'existing report' }])
    assert.equal(cold.messages.length, 0)
})

test('Lipo routes the new lists only while their sources are enabled', () => {
    const { store } = setup()
    store.receiveLipoMessage({ type: 'usgs_report_list', data: [event()] })
    store.receiveLipoMessage({ type: 'kma_report_list', data: [event()] })
    assert.equal(store.history.usgsEqlist.length, 1)
    assert.equal(store.history.kmaEqlist.length, 1)
    assert.equal(store.usgsRealtimeCache.size, 0, 'List responses do not seed realtime hashes')
    assert.equal(store.eqMessage.usgsEqlist.id, '')
    assert.equal(store.eqMessage.kmaEqlist.id, '')
    store.configureDataSources({ jmaEew: { wolfx: true, lipo: false } })
    store.receiveLipoMessage({ type: 'jma_eew', data: event() })
    assert.equal(store.eqMessage.jmaEew.id, '')
    store.receiveLipoMessage({ type: 'jma_eew', data: null })
    store.receiveLipoMessage({ type: 'kma_report_list', data: [event({ eventId: 'disabled' })] })
    store.receiveLipoMessage({ type: 'usgs_report_list', data: [event({ eventId: 'disabled' })] })
    assert.equal(store.history.kmaEqlist[0].id, 'event-1')
    assert.equal(store.history.usgsEqlist.length, 0)
})

const usgsPair = (overrides = {}) => {
    const lipo = event({ eventId: 'us-example', reviewType: 'reviewed', magnitudeType: 'mb',
        depth: -1.5, url: 'https://example.test/event', ...overrides })
    const geojson = {
        id: lipo.eventId, geometry: { coordinates: [lipo.longitude, lipo.latitude, lipo.depth] },
        properties: {
            code: 'example', type: 'earthquake', time: lipo.originTimeStamp, updated: lipo.reportTimeStamp,
            mag: lipo.magnitude, magType: lipo.magnitudeType, place: lipo.epicenter,
            status: lipo.reviewType, url: lipo.url,
        },
    }
    return { lipo, geojson }
}

test('USGS provider reordering preserves realtime version rejection and official history ties', () => {
    const { store, sourceTypes, getProviderLabel } = setup()
    sourceTypes.usgsEqlist = { 0: 'lipo', 1: 'usgs' }
    const first = usgsPair()
    store.setEqMessage('usgsEqlist', first.geojson, 'usgs')
    assert.equal(store.eqMessage.usgsEqlist.type, 1)
    assert.equal(getProviderLabel(store.eqMessage.usgsEqlist), 'USGS')
    const previous = { ...store.eqMessage.usgsEqlist }
    store.setEqMessage('usgsEqlist', usgsPair({ magnitude: 6 }).lipo, 'lipo')
    assert.deepEqual(store.eqMessage.usgsEqlist, previous, 'A lower type does not bypass equal-version rejection')
    assert.equal(store.history.usgsEqlist[0].magnitude, first.lipo.magnitude, 'Official history still wins a tie')
    store.setEqMessage('usgsEqlist', usgsPair({ reportTimeStamp: first.lipo.reportTimeStamp + 1, magnitude: 6 }).lipo, 'lipo')
    assert.equal(store.eqMessage.usgsEqlist.type, 0)
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 6)
    store.setEqMessage('usgsEqlist', usgsPair({ reportTimeStamp: first.lipo.reportTimeStamp + 2, magnitude: 5 }).geojson, 'usgs')
    assert.equal(store.eqMessage.usgsEqlist.type, 1)
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 5, 'Newer reports update regardless of type')
})

test('CENC and USGS preserve reviewType in live/history events and choose sounds independently of titles', () => {
    const classSource = read('src/classes/EewEqlistClasses.js')
    const start = classSource.indexOf('    handleActions(){', classSource.indexOf('export class EqlistEvent'))
    const end = classSource.indexOf('    handleClick()', start)
    for(const [source, provider] of [
        ['cencEqlist', 'wolfx'], ['cencEqlist', 'lipo'], ['usgsEqlist', 'usgs'], ['usgsEqlist', 'lipo'],
    ]) {
        for(const reviewType of ['automatic', 'reviewed']) {
            const { store, settings, sounds } = setup()
            let data
            if(source === 'cencEqlist') {
                const report = event({ reviewType })
                data = provider === 'lipo' ? report : { No1: {
                    EventID: report.eventId, type: reviewType, time: report.originTime, ReportTime: report.reportTime,
                    placeName: report.epicenter, latitude: String(report.latitude), longitude: String(report.longitude),
                    depth: String(report.depth), magnitude: String(report.magnitude),
                } }
            } else {
                const pair = usgsPair({ reviewType })
                data = provider === 'lipo' ? pair.lipo : pair.geojson
            }
            store.setEqMessage(source, data, provider)
            store.setHistory(source, provider === 'wolfx' ? data : [data], provider)
            assert.equal(store.eqMessage[source].reviewType, reviewType, `${source}/${provider} live`)
            assert.equal(store.history[source][0].reviewType, reviewType, `${source}/${provider} history`)

            const handleActions = new Function('settingsStore', 'playSound',
                'return ({' + classSource.slice(start, end) + '}).handleActions')(settings, sound => sounds.push(sound))
            const message = { ...store.eqMessage[source] }
            // Deliberately contradict the type with the old exact title to catch title-based branching.
            message.title = (source === 'cencEqlist' ? '中国地震台网' : 'USGS')
                + (reviewType === 'automatic' ? '正式' : '自动') + '测定'
            handleActions.call({ eqMessage: message, handleTempEqlists() {} })
            assert.deepEqual(sounds, [reviewType === 'automatic' ? 'hypocenter' : 'detail'], `${source}/${provider}`)
        }
    }
})

test('USGS accepts non-earthquake GeoJSON records in realtime and history', () => {
    const { store } = setup()
    const { geojson } = usgsPair()
    geojson.properties.type = 'quarry blast'
    store.setEqMessage('usgsEqlist', geojson, 'usgs')
    store.setHistory('usgsEqlist', [geojson], 'usgs')
    assert.equal(store.eqMessage.usgsEqlist.id, geojson.id)
    assert.equal(store.history.usgsEqlist.length, 1)
    assert.equal(store.history.usgsEqlist[0].id, geojson.id)
})

test('USGS fingerprints normalize both providers and exclude timestamps and ancillary metadata', () => {
    const pair = usgsPair({ magnitude: 0, depth: 0 })
    const fromLipo = usgsData.normalizeUsgsEvent(pair.lipo, 'lipo')
    const fromGeojson = usgsData.normalizeUsgsEvent(pair.geojson, 'usgs')
    assert.deepEqual(fromGeojson, fromLipo)
    const hash = usgsData.hashUsgsContent(fromLipo)
    pair.geojson.properties.updated += 123
    pair.geojson.properties.felt = 50
    pair.geojson.properties.cdi = 4
    pair.geojson.properties.mmi = 5
    pair.geojson.properties.url = 'https://example.test/changed-url'
    assert.equal(usgsData.hashUsgsContent(usgsData.normalizeUsgsEvent(pair.geojson, 'usgs')), hash)
    for(const [field, value] of Object.entries({ originTimeStamp: fromLipo.originTimeStamp + 1,
        latitude: 36, longitude: 141, depth: 1, magnitude: 1, magnitudeType: 'mw',
        epicenter: 'changed', reviewType: 'automatic' })) {
        assert.notEqual(usgsData.hashUsgsContent({ ...fromLipo, [field]: value }), hash, field)
    }
})

test('USGS A -> B -> A metadata changes and stale/equal revisions cannot retrigger actions; newer content keeps millisecond precision', () => {
    const { store } = setup()
    const classSource = read('src/classes/EewEqlistClasses.js')
    const start = classSource.indexOf('    update(eqMessage, time, isFirst = false){', classSource.indexOf('export class EqlistEvent'))
    const end = classSource.indexOf('    setMark(){', start)
    const update = new Function('timeToStamp', 'setTimeout', 'clearTimeout',
        'return ({' + classSource.slice(start, end) + '}).update')(timeToStamp, () => 0, () => {})
    const actions = []
    const view = { eqMessage: {}, setMark() {}, setView() {},
        handleActions() { actions.push({ ...this.eqMessage }) } }
    const deliver = (data, provider) => {
        store.setEqMessage('usgsEqlist', data, provider)
        update.call(view, { ...store.eqMessage.usgsEqlist }, 60000, actions.length === 0)
    }
    const a = usgsPair(), stamp = a.lipo.reportTimeStamp
    deliver(a.geojson, 'usgs')
    deliver(usgsPair({ eventId: 'us-older-b', originTimeStamp: a.lipo.originTimeStamp - 3600000,
        reportTimeStamp: stamp + 1000, magnitude: 5 }).lipo, 'lipo')
    const displayedB = { ...store.eqMessage.usgsEqlist }
    const metadata = usgsPair({ reportTimeStamp: stamp + 2000 }).geojson
    metadata.properties.felt = 99
    deliver(metadata, 'usgs')
    assert.deepEqual(store.eqMessage.usgsEqlist, displayedB, 'Do not mutate provider or report time on a duplicate')
    assert.equal(store.usgsRealtimeCache.get(a.lipo.eventId).timestamp, stamp + 2000)
    deliver(usgsPair({ reportTimeStamp: stamp + 1500, magnitude: 6 }).lipo, 'lipo')
    deliver(usgsPair({ reportTimeStamp: stamp + 2000, magnitude: 6 }).geojson, 'usgs')
    assert.equal(actions.length, 2)
    deliver(usgsPair({ reportTimeStamp: stamp + 2001, magnitude: 5.1 }).lipo, 'lipo')
    deliver(usgsPair({ reportTimeStamp: stamp + 2002, magnitude: 5.2 }).geojson, 'usgs')
    assert.equal(actions.length, 4)
    assert.equal(actions[2].reportTime, actions[3].reportTime)
    assert.equal(actions[3].reportTimeStamp, stamp + 2002)
    deliver(usgsPair({ reportTimeStamp: stamp + 3000 }).lipo, 'lipo')
    assert.equal(actions.length, 5, 'A real return to an earlier content value is a valid revision')
    assert.equal(store.eqMessage.usgsEqlist.id, a.geojson.id)
})

test('USGS history unions complete feature IDs, selects newer whole records, prefers official ties, and sorts by origin time', () => {
    const { store } = setup()
    const a = usgsPair(), stamp = a.lipo.reportTimeStamp
    const older = usgsPair({ eventId: 'ci-example', originTimeStamp: a.lipo.originTimeStamp - 3600000,
        reportTimeStamp: stamp + 9999 })
    const lipoNewer = usgsPair({ reportTimeStamp: stamp + 1, magnitude: 5 })
    store.setHistory('usgsEqlist', [lipoNewer.lipo, older.lipo], 'lipo')
    store.setHistory('usgsEqlist', [a.geojson], 'usgs')
    assert.deepEqual(store.history.usgsEqlist.map(item => item.id), ['us-example', 'ci-example'])
    assert.equal(store.history.usgsEqlist[0].magnitude, 5)
    const officialTie = usgsPair({ reportTimeStamp: stamp + 1, magnitude: 6, url: 'https://example.test/official' })
    store.setHistory('usgsEqlist', [officialTie.geojson], 'usgs')
    assert.equal(store.history.usgsEqlist[0].magnitude, 6)
    assert.equal(store.history.usgsEqlist[0].url, officialTie.lipo.url)
    assert.equal(store.history.usgsEqlist[0].depth, -1.5)
    assert.equal(store.history.usgsEqlist[0].originTime, '2026-11-04 09:02:03')
    store.setHistory('usgsEqlist', [lipoNewer.lipo, older.lipo], 'lipo')
    assert.equal(store.history.usgsEqlist[0].magnitude, 6, 'Arrival order does not override the tie rule')
    assert.equal(store.usgsRealtimeCache.size, 0)
    assert.equal(store.eqMessage.usgsEqlist.id, '')
    store.setEqMessage('usgsEqlist', officialTie.geojson, 'usgs')
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 6, 'History arriving first does not swallow realtime updates')
    const next = usgsPair({ reportTimeStamp: stamp + 2, magnitude: 7 })
    store.setHistory('usgsEqlist', [next.lipo], 'lipo')
    assert.equal(store.usgsRealtimeCache.get(a.lipo.eventId).timestamp, stamp + 1)
    store.setEqMessage('usgsEqlist', next.lipo, 'lipo')
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 7)
})

test('USGS realtime hashes survive hidden rows and one-provider removal, and are reclaimed only outside the full union', () => {
    const { store } = setup()
    const events = Array.from({ length: 120 }, (_, index) => usgsPair({ eventId: `us-${index}`,
        originTimeStamp: event().originTimeStamp - index * 1000 }))
    store.setHistory('usgsEqlist', events.map(item => item.lipo), 'lipo')
    const hidden = events.at(-1)
    store.setEqMessage('usgsEqlist', hidden.lipo, 'lipo')
    store.setHistory('usgsEqlist', [hidden.geojson], 'usgs')
    assert.equal(store.history.usgsEqlist.length, 120)
    assert.ok(store.usgsRealtimeCache.has(hidden.lipo.eventId))
    store.receiveLipoMessage({ type: 'usgs_report', data: events[0].lipo })
    assert.ok(store.usgsRealtimeCache.has(hidden.lipo.eventId), 'A latest-event snapshot is not a deletion snapshot')
    store.setHistory('usgsEqlist', [], 'lipo')
    assert.deepEqual(store.history.usgsEqlist.map(item => item.id), [hidden.lipo.eventId])
    assert.ok(store.usgsRealtimeCache.has(hidden.lipo.eventId))
    store.setHistory('usgsEqlist', null, 'usgs')
    assert.ok(store.usgsRealtimeCache.has(hidden.lipo.eventId))
    store.setHistory('usgsEqlist', [], 'usgs')
    assert.equal(store.history.usgsEqlist.length, 0)
    assert.equal(store.usgsRealtimeCache.size, 0)
    const live = usgsPair({ eventId: 'us-live' })
    store.setEqMessage('usgsEqlist', live.lipo, 'lipo')
    store.setHistory('usgsEqlist', [], 'usgs')
    assert.ok(store.usgsRealtimeCache.has('us-live'), 'Live pushes protect membership until that provider sends a full list')
    store.configureDataSources({ usgsEqlist: { lipo: false, usgs: true } })
    assert.equal(store.history.usgsEqlist.length, 0)
    assert.equal(store.usgsRealtimeCache.size, 0)
})

test('USGS HTTP failures preserve snapshots, empty feeds clear only their own route, and late requests cannot restore stale data', async () => {
    const { store, http } = setup()
    const pending = []
    http.get = () => new Promise(resolve => pending.push(resolve))
    const first = store.fetchUsgsReports(), second = store.fetchUsgsReports()
    const a = usgsPair(), newer = usgsPair({ reportTimeStamp: a.lipo.reportTimeStamp + 1, magnitude: 6 })
    pending[1]({ features: [newer.geojson] })
    await second
    pending[0]({ features: [a.geojson] })
    await first
    assert.equal(store.history.usgsEqlist[0].magnitude, 6)
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 6)
    http.get = async () => null
    await store.fetchUsgsReports()
    assert.equal(store.history.usgsEqlist[0].magnitude, 6)
    store.setHistory('usgsEqlist', [a.lipo], 'lipo')
    http.get = async () => ({ features: [] })
    await store.fetchUsgsReports()
    assert.equal(store.history.usgsEqlist[0].magnitude, a.lipo.magnitude)
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 6)
    http.get = () => new Promise(resolve => pending.push(resolve))
    const last = store.fetchUsgsReports()
    store.disconnect()
    pending.at(-1)({ features: [newer.geojson] })
    await last
    assert.equal(store.usgsHistoryCache.usgs.size, 0)
})

test('KMA history keeps UTC+9, raw I-XII intensity, zeros and missing optional fields', () => {
    const { store } = setup()
    store.receiveLipoMessage({ type: 'kma_report_list', data: [
        event({ eventId: '3_20261104010203', maxIntensity: 12, magnitude: 0, depth: 0 }),
        event({ eventId: '3_20261104000000', maxIntensity: 11, depth: null, magnitude: undefined,
            latitude: undefined, longitude: undefined }),
    ] })
    const [first, second] = store.history.kmaEqlist
    assert.equal(first.source, 'KMA')
    assert.equal(first.timeZone, 9)
    assert.equal(first.originTime, '2026-11-04 01:02:03')
    assert.equal(first.maxIntensity, '12')
    assert.equal(second.maxIntensity, '11')
    assert.equal(first.depth, 0)
    assert.equal(first.magnitude, 0)
    assert.equal(second.depth, null)
    assert.equal(second.magnitude, null)
    assert.equal(second.lat, null)
    assert.equal(second.url, '')
    store.receiveLipoMessage({ type: 'kma_report_list', data: [] })
    assert.equal(store.history.kmaEqlist.length, 0)
})

test('all live providers preserve nullable parameters and refresh calculation fields on every accepted update', () => {
    const wolfx = data => ({
        EventID: data.eventId, ID: data.eventId, Serial: data.reportNum, ReportNum: data.reportNum,
        AnnouncedTime: data.reportTime, ReportTime: data.reportTime, OriginTime: data.originTime,
        Title: 'test', Hypocenter: 'test', HypoCenter: 'test', Latitude: 35, Longitude: 140,
        Depth: data.depth, Magnitude: data.magnitude, MaxIntensity: '3', WarnArea: [],
    })
    const cases = [
        ['jmaEew', 'wolfx', wolfx],
        ['jmaEew', 'lipo', data => data],
        ['jmaEew', 'lipo', data => ({ ...data, source: 1 })],
        ['cwaEew', 'wolfx', wolfx],
        ['ceaEew', 'wolfx', data => ({ ...wolfx(data), MaxIntensity: 0 })],
        ...['ceaEew', 'iclEew', 'kmaEew', 'cwaEqlist', 'cencEqlist', 'kmaEqlist'].map(source =>
            [source, 'lipo', data => ({ ...data, maxIntensity: source === 'cwaEqlist' ? '3' : 0 })]),
        ['cencEqlist', 'wolfx', data => ({ No1: {
            EventID: data.eventId, ReportTime: data.reportTime, time: data.originTime, type: 'reviewed',
            placeName: 'test', latitude: '35', longitude: '140', depth: data.depth == null ? '' : String(data.depth),
            magnitude: data.magnitude == null ? '不明' : String(data.magnitude),
        } })],
        ['gqEew', 'globalquake', data => ({
            Id: data.eventId, RevisionId: data.reportNum, OriginTime: data.originTimeStamp,
            LastUpdatedTime: data.reportTimeStamp, Latitude: 35, Longitude: 140,
            Depth: data.depth, Magnitude: data.magnitude,
        })],
        ['mockEew', 'mock', data => ({ ...data, id: data.eventId, lat: 35, lng: 140,
            calcMagnitude: 99, calcDepth: 99, magnitudeText: 'stale', depthText: 'stale' })],
        ['usgsEqlist', 'lipo', data => usgsPair(data).lipo],
        ['usgsEqlist', 'usgs', data => usgsPair(data).geojson],
    ]
    for(const [source, provider, payload] of cases) {
        const { store } = setup()
        const states = [[null, null], [5, null], [null, 30], [0, 0], [-1, -1], [undefined, undefined], [4.5, 20], [null, null], [NaN, Infinity]]
        for(const [index, [magnitude, depth]] of states.entries()) {
            const stamp = event().reportTimeStamp + index * 60000
            store.setEqMessage(source, payload(event({ magnitude, depth, reportNum: index + 1,
                reportTimeStamp: stamp, reportTime: stampToTime(stamp, 0) })), provider)
            const message = store.eqMessage[source]
            const expectedMagnitude = source === 'jmaEew' && magnitude === 0 ? null : earthquakeParameters.normalizeEarthquakeNumber(magnitude)
            const expectedDepth = ['jmaEew', 'iclEew', 'kmaEew'].includes(source) && depth === 0 ? null : earthquakeParameters.normalizeEarthquakeNumber(depth)
            const label = `${source}/${provider} state ${index}`
            assert.equal(message.magnitude, expectedMagnitude, label)
            assert.equal(message.depth, expectedDepth, label)
            assert.equal(message.calcMagnitude, expectedMagnitude ?? 0, label)
            assert.equal(message.calcDepth, expectedDepth ?? 10, label)
            if(['ceaEew', 'iclEew', 'gqEew', 'cencEqlist', 'usgsEqlist'].includes(source)) {
                assert.equal(message.maxIntensity, expectedMagnitude == null ? '不明' : '3', label)
                assert.equal(message.maxIntensityText, '预估最大烈度: ' + message.maxIntensity, label)
            }
            const unknownText = source.startsWith('kma') ? '불명' : '不明'
            if(expectedMagnitude == null) assert(message.magnitudeText.endsWith(': ' + unknownText), label)
            if(expectedDepth == null) assert(message.depthText.endsWith(': ' + unknownText), label)
            assert.doesNotMatch(message.depthText, /不明km|null|undefined|NaN/, label)
        }
    }
})

test('JMA report sentinels and history strings normalize independently of EEW zero conventions', () => {
    const { store } = setup()
    const report = (type, magnitude, depth, time = '2026/11/04 01:02:03') => ({
        earthquake: { time, maxScale: 30, hypocenter: { name: 'test', latitude: 35, longitude: 140, magnitude, depth } },
        issue: { type, time: '2026/11/04 01:03:00' }, points: [],
    })
    for(const type of ['Destination', 'ScaleAndDestination', 'Foreign']) {
        for(const value of [-1, null, undefined, 0, 10]) {
            store.setEqMessage('jmaEqlist', report(type, value, value), 'p2pquake')
            assert.equal(store.eqMessage.jmaEqlist.depth, value === -1 || value == null ? null : value)
            assert.equal(store.eqMessage.jmaEqlist.magnitude, value === -1 || value == null ? null : value)
        }
    }
    store.setEqMessage('jmaEqlist', report('ScalePrompt', -1, -1), 'p2pquake')
    assert.equal(store.eqMessage.jmaEqlist.magnitude, 10)
    store.setEqMessage('jmaEqlist', report('ScalePrompt', -1, -1, '2026/11/04 02:02:03'), 'p2pquake')
    assert.equal(store.eqMessage.jmaEqlist.magnitude, null)
    assert.equal(store.eqMessage.jmaEqlist.depth, null)
    assert.equal(store.eqMessage.jmaEqlist.calcDepth, 10)
    for(const [Title, magnitude, depth, expectedMagnitude, expectedDepth] of [
        ['震度速報', '0', '0km', null, null],
        ['遠地地震に関する情報', '7.5', '0km', 7.5, null],
        ['震源・震度情報', '0', '0km', 0, 0],
        ['震源・震度情報', '不明', '不明', null, null],
        ['震源・震度情報', '', '', null, null],
        ['震源・震度情報', null, undefined, null, null],
    ]) {
        store.setHistory('jmaEqlist', { No1: { Title, magnitude, depth, EventID: 'jma-history',
            time_full: '2026/11/04 01:02:03', latitude: '35', longitude: '140', shindo: '3' } })
        const item = store.history.jmaEqlist[0]
        assert.equal(item.magnitude, expectedMagnitude)
        assert.equal(item.depth, expectedDepth)
        assert.equal(item.calcMagnitude, expectedMagnitude ?? 0)
        assert.equal(item.calcDepth, expectedDepth ?? 10)
    }
})

test('CENC history deduplication compares missing parameters as data rather than calculation defaults', () => {
    for(const [lipoMagnitude, lipoDepth, wolfxMagnitude, wolfxDepth, count] of [
        [null, null, '', '', 1], [null, 10, '0', '10', 2],
        [0, null, '0', '10', 2], [5, null, '5', '0', 2],
        [0, 0, '0', '0', 1], [-1, -1, '-1', '-1', 1],
    ]) {
        const { store } = setup()
        store.setHistory('cencEqlist', [event({ magnitude: lipoMagnitude, depth: lipoDepth })], 'lipo')
        store.setHistory('cencEqlist', { No1: { EventID: 'wolfx-id', type: 'reviewed',
            time: event().originTime, latitude: '35', longitude: '140', magnitude: wolfxMagnitude, depth: wolfxDepth } }, 'wolfx')
        assert.equal(store.history.cencEqlist.length, count)
        for(const item of store.history.cencEqlist) {
            assert.equal(item.calcMagnitude, item.magnitude ?? 0)
            assert.equal(item.calcDepth, item.depth ?? 10)
        }
    }
})

test('USGS detects unknown-to-known changes even when calculation values stay identical', () => {
    const { store } = setup()
    const unknown = usgsPair({ magnitude: null, depth: null })
    store.setEqMessage('usgsEqlist', unknown.lipo, 'lipo')
    store.setHistory('usgsEqlist', [unknown.geojson], 'usgs')
    assert.equal(store.history.usgsEqlist[0].magnitude, null)
    assert.equal(store.history.usgsEqlist[0].depth, null)
    assert.equal(store.history.usgsEqlist[0].calcMagnitude, 0)
    assert.equal(store.history.usgsEqlist[0].calcDepth, 10)
    const known = usgsPair({ magnitude: 0, depth: 10, reportTimeStamp: unknown.lipo.reportTimeStamp + 1 })
    store.setEqMessage('usgsEqlist', known.geojson, 'usgs')
    assert.equal(store.eqMessage.usgsEqlist.magnitude, 0)
    assert.equal(store.eqMessage.usgsEqlist.depth, 10)
    assert.equal(store.eqMessage.usgsEqlist.reportTimeStamp, known.lipo.reportTimeStamp)
    assert.notEqual(usgsData.hashUsgsContent(usgsData.normalizeUsgsEvent(unknown.lipo, 'lipo')),
        usgsData.hashUsgsContent(usgsData.normalizeUsgsEvent(known.lipo, 'lipo')))
})

test('history records populate localized parameter text fields just like live reports', () => {
    const { store } = setup()
    for(const [magnitude, depth, shindo, csis] of [[4.2, 10.5, '5弱', 5], [null, null, '', null], [0, 0, '0', 0]]) {
        store.setHistory('jmaEqlist', { No1: {
            EventID: 'jma-history', time_full: '2026/11/04 01:02:03', location: 'test',
            latitude: '35', longitude: '140', magnitude: magnitude == null ? '' : String(magnitude),
            depth: depth == null ? '' : depth + 'km', shindo,
        } }, 'wolfx')
        for(const source of ['cwaEqlist', 'cencEqlist', 'kmaEqlist']) {
            store.setHistory(source, [event({ magnitude, depth, maxIntensity: source === 'cwaEqlist' ? shindo : csis })], 'lipo')
        }
        store.setHistory('usgsEqlist', [usgsPair({ magnitude, depth }).geojson], 'usgs')
        const records = Object.values(store.history).flat()
        assert.equal(records.length, 5)
        const magnitudeValue = magnitude == null ? '不明' : magnitude.toFixed(1)
        const depthValue = depth == null ? '不明' : depth.toFixed(0) + 'km'
        const expected = {
            JMA: ['マグニチュード: ' + magnitudeValue, '深さ: ' + (depth === 0 ? 'ごく浅い' : depthValue), '最大震度: ' + (shindo || '不明')],
            CWA: ['規模: ' + magnitudeValue, '深度: ' + depthValue, '最大震度: ' + (shindo || '不明')],
            CENC: ['震级: ' + magnitudeValue, '深度: ' + depthValue, '预估最大烈度: ' + (magnitude == null ? '不明' : '3')],
            KMA: ['규모: ' + (magnitude == null ? '불명' : magnitudeValue), '깊이: ' + (depth == null ? '불명' : depthValue), '최대진도: ' + (csis ?? '불명')],
            USGS: ['震级: ' + magnitudeValue, '深度: ' + depthValue, '预估最大烈度: ' + (magnitude == null ? '不明' : '3')],
        }
        for(const item of records) {
            assert.deepEqual([item.magnitudeText, item.depthText, item.maxIntensityText], expected[item.source], item.source)
            assert.equal(item.magnitude, magnitude)
            assert.equal(item.depth, depth)
            assert.equal(item.calcMagnitude, magnitude ?? 0)
            assert.equal(item.calcDepth, depth ?? 10)
        }
    }
    store.setEqMessage('kmaEqlist', event({ magnitude: null, depth: null }), 'lipo')
    assert.equal(store.eqMessage.kmaEqlist.magnitudeText, '규모: 불명')
    assert.equal(store.eqMessage.kmaEqlist.depthText, '깊이: 불명')
    assert.match(store.eqMessage.kmaEqlist.maxIntensityText, /^최대진도: /)
    store.setEqMessage('usgsEqlist', usgsPair().geojson, 'usgs')
    assert.match(store.eqMessage.usgsEqlist.magnitudeText, /^震级: /)
    assert.match(store.eqMessage.usgsEqlist.depthText, /^深度: /)
    assert.match(store.eqMessage.usgsEqlist.maxIntensityText, /^预估最大烈度: /)
})

test('history map display supports JMA without a hypocenter and keeps equal IDs from different sources independent', () => {
    const tooltips = [], historyList = reactive([]), requested = []
    const statusStore = { map: { off() {} }, getIrDetail() {}, getJmaDetail: event => requested.push(event.eqMessage.jmaEventId) }
    const L = { marker: () => ({
        bindTooltip(text) { tooltips.push(text) }, addTo() {},
    }) }
    class EqlistEvent {
        constructor(map, eqMessage, unused, setView) {
            Object.assign(this, { map, eqMessage, setView })
        }
        removeMark() {}
    }
    const historySource = read('src/classes/EewEqlistClasses.js').split('export class HistoryEvent ')[1]
    const HistoryEvent = new Function('EqlistEvent', 'statusStore', 'L', 'markRaw', 'formatTimeZone', 'formatMagnitude', 'earthquakeParameterFormats',
        'requestMapDraw', 'cancelMapDraw',
        'const cancelCrossIcon = {}, eqlistCrossIcon = {}; return class HistoryEvent ' + historySource)(
        EqlistEvent, statusStore, L, markRaw, zone => `UTC+${zone}`, earthquakeParameters.formatMagnitude,
        { kmaEqlist: { unknownText: '불명' } }, (map, key, draw) => draw(false), () => {})
    const component = read('src/components/components/EqlistHistory.vue')
    const helpers = component.slice(component.indexOf('const hasHypocenter'), component.indexOf('const maxHistoryNumber'))
    const display = component.slice(component.indexOf('const displayIds'), component.indexOf('const createMockEew'))
    const dependencies = {
        statusStore, historyList, defaultEqMessage: { magnitudeText: '', depthText: '', maxIntensityText: '' },
        reactive, computed, HistoryEvent, ...earthquakeParameters,
        timeStore: { getTimeStamp: () => Date.parse('2026-11-04T02:00:00Z') }, stampToTime, setView() {},
    }
    const { displayOnMap, displayIds } = new Function(...Object.keys(dependencies),
        helpers + display + '\nreturn { displayOnMap, displayIds };')(...Object.values(dependencies))
    const missing = { id: 'kma-test', source: 'KMA', timeZone: 9, originTime: '2026-11-04 10:00:00',
        magnitude: null, depth: null, lat: null, lng: 128, hypocenter: 'test', maxIntensity: '', useShindo: false,
        magnitudeText: '규모: 불명', depthText: '깊이: 불명', maxIntensityText: '최대진도: 불명' }
    displayOnMap(missing)
    assert.equal(historyList.length, 0)
    displayOnMap({ ...missing, lat: 36 })
    assert.equal(historyList.length, 1)
    assert.match(tooltips[0], /M불명/)
    assert.match(tooltips[0], /깊이: 불명/)
    assert.match(tooltips[0], /최대진도: 불명/)
    for(const field of ['maxIntensityText', 'magnitudeText', 'depthText']) {
        assert.equal(historyList[0].eqMessage[field], missing[field], field)
    }
    assert.equal(historyList[0].eqMessage.magnitude, null)
    assert.equal(historyList[0].eqMessage.depth, null)
    assert.equal(historyList[0].eqMessage.calcMagnitude, 0)
    assert.equal(historyList[0].eqMessage.calcDepth, 10)
    const jma = { ...missing, source: 'JMA' }
    displayOnMap(jma)
    assert.equal(historyList.length, 2)
    assert.equal(historyList[0].isValidHypo, false)
    assert.equal(tooltips.length, 1, 'An unknown JMA epicenter does not create an invalid marker')
    assert.deepEqual(requested, [jma.id])
    assert.deepEqual(displayIds.value, new Set(['JMA:kma-test', 'KMA:kma-test']))
    displayOnMap(jma)
    assert.equal(historyList.length, 1, 'Cancel removes only the selected source')
    assert.equal(historyList[0].eqMessage.historySource, 'KMA')
})

test('KMA consumes decoded binary station envelopes and preserves JSON frame acceptance and gap filling', () => {
    const component = read('src/components/components/KmaNet.vue')
    const intensityStart = component.indexOf('const handleStationIntensity =')
    const intensityEnd = component.indexOf('let kmaSocket =', intensityStart)
    const start = component.indexOf('kmaSocket.setMessageHandler(')
    const end = component.indexOf("    document.addEventListener('visibilitychange'", start)
    assert.ok(start >= 0 && end > start)
    let receive
    const stationList = { value: [] }
    const stations = Array.from({ length: 2 }, () => ({ recentLevel: [], recentSeconds: 60 }))
    const kmaUpdateTime = { value: '2026-11-04 10:00:00' }
    const updates = []
    const dependencies = {
        kmaSocket: { setMessageHandler: handler => { receive = handler } },
        stopped: false, stationList, stations, kmaUpdateTime, map: {}, pendingStationIntensity: null,
        calcTimeDiff: (a, az, b, bz) => timeToStamp(a, az) - timeToStamp(b, bz),
        update: mmi => updates.push(mmi),
    }
    const source = component.slice(intensityStart, intensityEnd) + component.slice(start, end)
    new Function(...Object.keys(dependencies), source)(...Object.values(dependencies))
    const coordinates = [{ latitude: 36.41, longitude: 128.94 }, { latitude: 36.57, longitude: 128.7 }]
    const baselineSecond = timeToStamp('2026-11-04 10:00:00', 9) / 1000
    receive(decodeKmaPewsMessage(createPewsFrame(1, [641 * 1024 + 894, 657 * 1024 + 870], baselineSecond - 3600)))
    assert.deepEqual(stationList.value, coordinates)
    receive(decodeKmaPewsMessage(createPewsFrame(1, [657 * 1024 + 870, 641 * 1024 + 894], baselineSecond)))
    assert.deepEqual(stationList.value, [...coordinates].reverse())
    const frame = (second, codes) => receive(decodeKmaPewsMessage(createPewsFrame(2, codes, baselineSecond + second)))
    frame(1, [13, 2])
    frame(2, [8, 0])
    frame(2, [8])
    frame(0, [9, 9])
    assert.deepEqual(updates, [[0, 2]])
    assert.equal(kmaUpdateTime.value, '2026-11-04 10:00:01')
    frame(2, [8, 9])
    assert.equal(kmaUpdateTime.value, '2026-11-04 10:00:02')
    frame(2, [10, 11])
    frame(1, [10, 11])
    frame(5, [1, 14])
    assert.deepEqual(updates, [[0, 2], [8, 9], [-2, 1]])
    assert.equal(kmaUpdateTime.value, '2026-11-04 10:00:05')
    assert.deepEqual(stations[0].recentLevel, [-1, -1])
    frame(100, [2, 3])
    assert.equal(stations[0].recentLevel.length, 60)
    assert.ok(stations[0].recentLevel.every(level => level === -1))
})

test('tsunami ordering uses issueTime and tolerates a missing issueTime', () => {
    const { store } = setup()
    const data = {
        reportId: 'report-1', warningInfo: { level: '黄色' }, forecasts: [],
        timeInfo: { issueTime: '2026-11-04 10:00:00', updateDate: '2026-11-04 12:00:00' },
    }
    store.setTsunamiMessage('nmefcTsunami', data)
    assert.equal(store.tsunamiMessage.nmefcTsunami.reportTime, '2026-11-04 10:00:00')
    assert.equal(store.tsunamiMessage.nmefcTsunami.status, 2)
    store.setTsunamiMessage('nmefcTsunami', { ...data, timeInfo: { ...data.timeInfo, issueTime: null } })
    assert.equal(store.tsunamiMessage.nmefcTsunami.reportTime, '2026-11-04 10:00:00')
})

const jmaHistoryEvent = (id, applied) => ({
    eqMessage: { jmaEventId: id },
    setJmaDetail(detail) { applied.push([id, detail]) },
})

test('JMA history shares one HTTP snapshot across events and applies concurrent calls once per event', async t => {
    t.mock.method(Date, 'now', () => 123456789)
    const { store, http, calls } = setup(), applied = []
    store.historyList = ['a', 'b'].map(id => jmaHistoryEvent(id, applied))
    const [a, b] = store.historyList
    let resolve
    http.getResponse = (...args) => {
        calls.push(args)
        return new Promise(done => { resolve = done })
    }
    assert.equal(calls.length, 0, 'Opening the history list does not fetch details')
    const first = store.getJmaDetail(a), duplicate = store.getJmaDetail(a), second = store.getJmaDetail(b)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], ['https://example.test/jma-detail', { params: { time: 123456789 } }])
    resolve({ data: { events: [jmaQuake('a'), jmaQuake('b')] } })
    await Promise.all([first, duplicate, second])
    assert.deepEqual(applied.map(([id]) => id), ['a', 'b'])
    store.historyList = [jmaHistoryEvent('a', applied)]
    await store.getJmaDetail(store.historyList[0])
    assert.equal(calls.length, 1, 'Reopening within five minutes reuses the compact cache')
    assert.equal(applied[2][1], applied[0][1])
})

test('closing and reopening JMA during a request draws only the new event, and a bulletin refetches immediately', async () => {
    const { store, http, calls } = setup(), applied = []
    store.historyList = [jmaHistoryEvent('a', applied)]
    const old = store.historyList[0]
    let resolve
    http.getResponse = (...args) => {
        calls.push(args)
        return new Promise(done => { resolve = done })
    }
    const first = store.getJmaDetail(old)
    store.historyList = []
    old.eqMessage = null
    store.historyList.push(jmaHistoryEvent('a', applied))
    const reopened = store.historyList[0]
    const second = store.getJmaDetail(reopened)
    assert.equal(calls.length, 1)
    resolve({ data: { events: [jmaQuake('a', [jmaReport({ title: '震度速報' })])] } })
    await Promise.all([first, second])
    assert.equal(applied.length, 1)
    assert.equal(applied[0][1].title, '震度速報')
    const refresh = store.getJmaDetail(reopened)
    assert.equal(calls.length, 2)
    resolve({ data: { events: [jmaQuake('a')] } })
    await refresh
    assert.equal(applied[1][1].title, '震源・震度情報')
})

test('JMA request errors notify once per displayed event, permit retry and stay silent after closing', async () => {
    const { store, http, messages } = setup(), applied = []
    store.historyList = [jmaHistoryEvent('a', applied)]
    const displayed = store.historyList[0]
    let reject
    http.getResponse = () => new Promise((resolve, fail) => { reject = fail })
    const first = store.getJmaDetail(displayed), duplicate = store.getJmaDetail(displayed)
    reject(new Error('offline'))
    await Promise.all([first, duplicate])
    assert.deepEqual(messages, [{ message: 'JMA震度详情读取失败', type: 'error' }])
    assert.deepEqual(applied, [])
    const retry = store.getJmaDetail(displayed)
    store.historyList = []
    displayed.eqMessage = null
    reject(new Error('offline again'))
    await retry
    assert.equal(messages.length, 1)
    http.getResponse = async () => ({ data: { events: [] } })
    store.historyList = [jmaHistoryEvent('a', applied)]
    await store.getJmaDetail(store.historyList[0])
    assert.deepEqual(applied, [['a', null]])
    assert.equal(messages.length, 1, 'Missing details do not show an additional notification')
})

test('history station toggle skips CENC requests and late results while JMA details remain available for regions', async () => {
    const { store, settings, http, calls, messages } = setup(), drawn = [], jmaApplied = []
    const id = '20261104010203'
    store.historyList = [
        { eqMessage: { intReportId: id }, createStations: data => drawn.push(data) },
        jmaHistoryEvent('jma', jmaApplied),
    ]
    settings.mainSettings.displayHistoryStations = false
    await store.getIrDetail(id)
    assert.equal(calls.length, 0)
    http.response = { data: { events: [jmaQuake('jma')] } }
    await store.getJmaDetail(store.historyList[1])
    assert.equal(calls.length, 1)
    assert.equal(jmaApplied[0][1].areas[0].intensity, '5弱')

    settings.mainSettings.displayHistoryStations = true
    let resolve
    http.getResponse = (...args) => {
        calls.push(args)
        return new Promise(done => { resolve = done })
    }
    const pending = store.getIrDetail(id)
    settings.mainSettings.displayHistoryStations = false
    const detail = [cencIrRow()]
    resolve({ status: 200, data: { data: detail }, headers: { etag: '"toggle-etag"' } })
    await pending
    assert.deepEqual(drawn, [], 'An in-flight response cannot show stations after disabling')
    settings.mainSettings.displayHistoryStations = true
    const reopened = store.getIrDetail(id)
    assert.equal(calls.at(-1)[1].headers['If-None-Match'], '"toggle-etag"')
    resolve({ status: 304, headers: {} })
    await reopened
    assert.deepEqual(drawn, [detail])

    let reject
    http.getResponse = () => new Promise((resolve, fail) => { reject = fail })
    const failing = store.getIrDetail(id)
    settings.mainSettings.displayHistoryStations = false
    reject(new Error('offline'))
    await failing
    assert.deepEqual(messages, [])
})

test('CENC details reuse ETag/304, clear 404s, and ignore a response after the history event closes', async () => {
    const { store, http, calls } = setup()
    const id = '20261104010203', drawn = []
    const detail = [cencIrRow()]
    let cleared = 0
    store.historyList = [{ eqMessage: { intReportId: id }, createStations: data => drawn.push(data), terminateStations: () => cleared++ }]
    http.response = { status: 200, data: { type: 'cenc_ir', data: detail }, headers: { etag: '"etag-1"' } }
    await store.getIrDetail(id)
    assert.equal(drawn.length, 1)
    assert.deepEqual(drawn[0], detail)
    assert.deepEqual(calls[0][1].params, { id, key: 'test-key' })
    http.response = { status: 304, headers: {} }
    await store.getIrDetail(id)
    assert.equal(calls[1][1].headers['If-None-Match'], '"etag-1"')
    assert.equal(drawn.length, 2)
    assert.deepEqual(drawn[1], detail)
    http.response = { status: 404, headers: {} }
    await store.getIrDetail(id)
    assert.equal(cleared, 1)
    let resolve
    http.getResponse = () => new Promise(done => { resolve = done })
    const pending = store.getIrDetail(id)
    store.historyList = []
    resolve({ status: 200, data: { data: detail }, headers: {} })
    await pending
    assert.equal(drawn.length, 2)
})

test('concurrent CENC detail calls apply each response once and allow later refreshes', async () => {
    const { store, http, calls } = setup()
    const id = '20261104010203', drawn = []
    let cleared = 0, resolve
    store.historyList = [{ eqMessage: { intReportId: id }, createStations: data => drawn.push(data), terminateStations: () => cleared++ }]
    http.getResponse = (...args) => {
        calls.push(args)
        return new Promise(done => { resolve = done })
    }
    const detail = [cencIrRow()], updated = [cencIrRow({ INT: 3 })]
    const responses = [
        { status: 200, data: { data: detail }, headers: { etag: '"etag-1"' } },
        { status: 304, headers: {} },
        { status: 404, headers: {} },
        { status: 200, data: { data: updated }, headers: {} },
    ]
    for (const [index, response] of responses.entries()) {
        const first = store.getIrDetail(id), second = store.getIrDetail(id)
        assert.equal(calls.length, index + 1, 'Concurrent callers share one HTTP request')
        const previousDraws = drawn.length, previousClears = cleared
        resolve(response)
        await Promise.all([first, second])
        assert.equal(drawn.length - previousDraws, response.status === 404 ? 0 : 1)
        assert.equal(cleared - previousClears, response.status === 404 ? 1 : 0)
    }
    assert.deepEqual(drawn, [detail, detail, updated])
    assert.equal(calls[1][1].headers['If-None-Match'], '"etag-1"')
    assert.deepEqual(calls[3][1].headers, {}, 'A 404 invalidates the cached ETag')
})

test('different CENC events load independently when responses arrive out of order', async () => {
    const { store, http } = setup()
    const ids = ['20261104010203', '20261104020304'], requests = new Map(), drawn = []
    store.historyList = ids.map(id => ({ eqMessage: { intReportId: id }, createStations: data => drawn.push([id, data]) }))
    http.getResponse = (url, { params }) => new Promise(resolve => requests.set(params.id, resolve))
    const first = store.getIrDetail(ids[0]), second = store.getIrDetail(ids[1])
    assert.equal(requests.size, 2)
    const details = [[cencIrRow({ INT: 1 })], [cencIrRow({ INT: 4 })]]
    requests.get(ids[1])({ status: 200, data: { data: details[1] }, headers: {} })
    await second
    assert.deepEqual(drawn, [[ids[1], details[1]]])
    requests.get(ids[0])({ status: 200, data: { data: details[0] }, headers: {} })
    await first
    assert.deepEqual(drawn, [[ids[1], details[1]], [ids[0], details[0]]])
})

test('concurrent CENC detail failures notify once and permit a later retry', async () => {
    const { store, http, calls, messages } = setup()
    const id = '20261104010203', drawn = []
    let reject
    store.historyList = [{ eqMessage: { intReportId: id }, createStations: data => drawn.push(data) }]
    http.getResponse = (...args) => {
        calls.push(args)
        return new Promise((resolve, fail) => { reject = fail })
    }
    const first = store.getIrDetail(id), second = store.getIrDetail(id)
    assert.equal(calls.length, 1)
    reject({ response: { status: 401 } })
    await Promise.all([first, second])
    assert.equal(messages.length, 1)
    assert.match(messages[0].message, /API Key/)
    const detail = [cencIrRow()]
    http.getResponse = async (...args) => {
        calls.push(args)
        return { status: 200, data: { data: detail }, headers: {} }
    }
    await store.getIrDetail(id)
    assert.equal(calls.length, 2)
    assert.deepEqual(drawn, [detail])
})

test('CENC raw Excel rows render station coordinates, intensity and optional values with confirmed units', async () => {
    const { store, http, messages } = setup()
    const layers = new Set(), listeners = new Map(), intensityInputs = []
    const map = {
        getZoom: () => 8,
        hasLayer: layer => layers.has(layer), removeLayer: layer => layers.delete(layer),
        on: (name, handler) => listeners.set(name, handler), off: name => listeners.delete(name),
    }
    const L = { marker: (latLng, options) => ({
        latLng, options,
        bindTooltip(text) { this.tooltip = text }, addTo() { layers.add(this) }, setIcon() {},
    }) }
    const stationSource = read('src/classes/StationClasses.js').split('export class intReportStation ')[1]
    const intReportStation = new Function('L', 'markRaw', 'intIcons', 'getCsisLevelFromCsis',
        'let settingsStore = {}; return class intReportStation ' + stationSource)(L, markRaw, { 8: {} }, value => {
        intensityInputs.push(value)
        return { 1.5: '2', 0: '0' }[value]
    })
    const historySource = read('src/classes/EewEqlistClasses.js').split('export class HistoryEvent ')[1]
    const HistoryEvent = new Function('EqlistEvent', 'intReportStation', 'markRaw', 'requestMapDraw', 'cancelMapDraw',
        'return class HistoryEvent ' + historySource)(class {}, intReportStation, markRaw, (map, key, draw) => draw(false), () => {})
    const history = Object.assign(Object.create(HistoryEvent.prototype), {
        map, eqMessage: { intReportId: '20261104010203' }, setView() {},
    })
    history.renderAllStations = history.renderAllStations.bind(history)
    store.historyList = [markRaw(history)]
    const detail = [Object.freeze(cencIrRow({ extraColumn: ' 001 ' })), Object.freeze(cencIrRow({
        stID: '0002', stName: null, stla: 0, stlo: 94, INT: 0, IPGA: undefined, IPGV: -1.2,
        Province: null, City: null, County: null, Dist: null, PGA: null, PGV: undefined,
    }))]
    http.response = { status: 200, data: { type: 'cenc_ir', data: detail }, headers: {} }
    await store.getIrDetail(history.eqMessage.intReportId)
    assert.equal(messages.length, 0)
    assert.deepEqual(intensityInputs, [1.5, 0])
    assert.equal(layers.size, 2, 'tag=0 and a single zero coordinate do not discard valid rows')
    const [first, second] = history.stations
    assert.equal(first.id, '0001')
    assert.deepEqual(first.latLng, [31.8, 94.2])
    assert.deepEqual(second.latLng, [0, 94])
    assert.equal(first.detail, detail[0], 'Keep raw values, extra columns and column order')
    assert.equal(first.marker.options.pane, 'intReportStationPane2')
    assert.match(first.marker.tooltip, / 测试站  \(0001\)/)
    assert.match(first.marker.tooltip, /地点: 西藏那曲市巴青县/)
    assert.match(first.marker.tooltip, /震中距: 12\.34 km/)
    assert.match(first.marker.tooltip, /仪器烈度: 1\.5 \(I_PGA: -0\.5, I_PGV: 不明\)/)
    assert.match(first.marker.tooltip, /PGA: 2\.3 gal/)
    assert.match(first.marker.tooltip, /PGV: 0\.0 kine/)
    assert.equal(second.marker.options.pane, 'intReportStationPane0')
    assert.match(second.marker.tooltip, /不明 \(0002\)/)
    assert.match(second.marker.tooltip, /地点: 不明/)
    assert.match(second.marker.tooltip, /震中距: 不明 km/)
    assert.match(second.marker.tooltip, /I_PGA: 不明, I_PGV: -1\.2/)
    assert.match(second.marker.tooltip, /PGA: 不明 gal/)
    assert.match(second.marker.tooltip, /PGV: 不明 kine/)
    assert.equal(listeners.size, 1)
    http.response = { status: 404, headers: {} }
    await store.getIrDetail(history.eqMessage.intReportId)
    assert.equal(layers.size, 0)
    assert.equal(listeners.size, 0)
})

test('saved routes migrate to Lipo without migrating a FAN credential or bypassing ICL local authorization', () => {
    setActivePinia(createPinia())
    const store = evaluateStore('src/stores/settings.js', 'useSettingsStore', {
        ...dataSources, ...settingsRestore, ...uiScale, defineStore, useAccessStore: () => ({ canUse: () => false }),
    })
    store.setMainSettings(JSON.stringify({
        dataSources: { jmaEew: { wolfx: true, fan: false }, cwaEew: { wolfx: false, fan: true },
            ceaEew: { wolfx: false, fan: true }, iclEew: { fan: true } },
        apiKeys: { fanApiKey: 'old-key' }, apiAuthAutoReconnect: true,
    }))
    assert.deepEqual(store.mainSettings.dataSources.jmaEew, { wolfx: true, lipo: false })
    assert.deepEqual(store.mainSettings.dataSources.cwaEew, { wolfx: false })
    assert.deepEqual(store.mainSettings.dataSources.ceaEew, { wolfx: false, lipo: true })
    assert.deepEqual(store.mainSettings.apiKeys, { lipoApiKey: '' })
    assert.equal(store.mainSettings.apiAuthAutoReconnect, true)
    assert.equal(store.effectiveDataSources.iclEew.lipo, false)
    store.setMainSettings(JSON.stringify({ dataSources: { ceaEew: { fan: true, lipo: false } }, apiKeys: { lipoApiKey: 'new-key' } }))
    assert.equal(store.mainSettings.dataSources.ceaEew.lipo, false)
    assert.equal(store.mainSettings.apiKeys.lipoApiKey, 'new-key')
})

test('KMA history can be selected and restored without adding it to an existing user selection', () => {
    setActivePinia(createPinia())
    const store = evaluateStore('src/stores/settings.js', 'useSettingsStore', {
        ...dataSources, ...settingsRestore, ...uiScale, defineStore, useAccessStore: () => ({ canUse: () => false }),
    })
    assert.ok(store.mainSettings.historySources.includes('KMA'))
    store.setMainSettings(JSON.stringify({ historySources: ['CENC', 'USGS'] }))
    assert.deepEqual(store.mainSettings.historySources, ['CENC', 'USGS'])
    store.setMainSettings(JSON.stringify({ historySources: ['KMA', 'USGS', 'UNKNOWN'] }))
    assert.deepEqual(store.mainSettings.historySources, ['KMA', 'USGS'])
    store.setMainSettings(JSON.stringify({ historySources: [] }))
    assert.deepEqual(store.mainSettings.historySources, [])
})


test('Wolfx tsunami renewal, local hiding and official clear remain independent', () => {
    let now = tsunamiTime
    const { store } = setup({ useTimeStore: () => ({ getTimeStamp: () => now }) })
    store.configureDataSources({ jmaTsunami: { wolfx: true }, nmefcTsunami: { lipo: true } })
    store.setTsunamiMessage('nmefcTsunami', {
        reportId: 'cn', timeInfo: { issueTime: '2026-11-24 08:00:00' },
        warningInfo: { level: '蓝色' }, forecasts: [{ warningLevel: '蓝色', forecastArea: 'test', estimatedArrivalTime: '09:00' }],
    })
    assert.equal(store.tsunamiMessage.nmefcTsunami.status, 1)
    assert.equal(JSON.parse(store.tsunamiMessage.nmefcTsunami.warnArea)[0].description, '30cm')
    store.setTsunamiMessage('jmaTsunami', tsunamiReport())
    assert.equal(store.isActive.jmaTsunami, true)
    const action = store.jmaTsunamiAction
    assert.equal(action.action, 'issue')
    now = tsunamiTime + 90000 + tsunami.tsunamiExpiryGrace + 1
    store.updateJmaTsunamiDisplay()
    assert.equal(store.jmaTsunamiDisplayState, 'expired')
    assert.equal(store.isActive.jmaTsunami, false)
    assert.equal(store.isActive.nmefcTsunami, true)
    assert.equal(store.tsunamiMessage.jmaTsunami.status, 3)
    assert.equal(store.jmaTsunamiAction, action)
    store.setTsunamiMessage('jmaTsunami', tsunamiReport())
    assert.equal(store.isActive.jmaTsunami, false)
    store.setTsunamiMessage('jmaTsunami', tsunamiReport({ validUntil: new Date(now + 90000).toISOString() }))
    assert.equal(store.isActive.jmaTsunami, true)
    assert.equal(store.jmaTsunamiAction, action)
    now += 90000 + tsunami.tsunamiExpiryGrace + 1
    store.updateJmaTsunamiDisplay()
    const changed = tsunamiReport({ validUntil: new Date(now + 90000).toISOString() })
    changed.areas[0].maxWave.height = 4
    store.setTsunamiMessage('jmaTsunami', changed)
    assert.equal(store.isActive.jmaTsunami, true)
    assert.equal(store.jmaTsunamiAction.action, 'update')
    now += 90000 + tsunami.tsunamiExpiryGrace + 1
    store.updateJmaTsunamiDisplay()
    store.setTsunamiMessage('jmaTsunami', tsunamiReport({ status: 'cleared' }))
    assert.equal(store.jmaTsunamiAction.action, 'clear')
    assert.equal(store.jmaTsunamiAction.status, 3)
    const clearAction = store.jmaTsunamiAction
    store.setTsunamiMessage('jmaTsunami', tsunamiReport({ status: 'expired' }))
    store.setTsunamiMessage('jmaTsunami', tsunamiReport({ validUntil: new Date(now + 90000).toISOString() }))
    assert.equal(store.jmaTsunamiAction, clearAction)
    assert.equal(store.isActive.jmaTsunami, false)
})

test('NMEFC levels include blue and keep strict issueTime ordering', () => {
    const { store } = setup()
    for (const [i, level] of ['蓝色', '黄色', '橙色', '红色'].entries()) {
        const data = { reportId: String(i), timeInfo: { issueTime: '2026-11-24 08:0' + i + ':00' }, warningInfo: { level }, forecasts: [] }
        store.setTsunamiMessage('nmefcTsunami', data)
        assert.equal(store.tsunamiMessage.nmefcTsunami.status, i + 1)
        store.setTsunamiMessage('nmefcTsunami', { ...data, warningInfo: { level: '解除' } })
        assert.equal(store.tsunamiMessage.nmefcTsunami.status, i + 1)
    }
})


const mountTsunamiScript = (name, store, settings) => {
    const source = read('src/components/components/' + name + '.vue').split('<script setup>')[1].split('</script>')[0]
        .replace(/^import[^\n]*$/gm, '')
    const cleanups = [], sounds = [], notifications = [], focuses = [], temporary = []
    const dependencies = {
        ...tsunami, computed,
        defaultTsunamiMessage: { status: 0, title: '', warnArea: '[]' },
        useStatusStore: () => store, useSettingsStore: () => settings,
        watch: (...args) => { const stop = watch(...args); cleanups.push(stop); return stop },
        inject: () => (...args) => temporary.push(args), onBeforeUnmount: fn => cleanups.push(fn),
        openUrl() {}, playSound: value => sounds.push(value),
        sendMyNotification: (...args) => notifications.push(args), focusWindow: () => focuses.push(true),
        iconUrls: { info: 'info', caution: 'caution', warn: 'warn' },
    }
    new Function(...Object.keys(dependencies), source)(...Object.values(dependencies))
    return { sounds, notifications, focuses, temporary, dispose: () => cleanups.forEach(fn => fn()) }
}

test('JMA UI expiry is silent, recovery compares content, and later official clear alerts once', async t => {
    let now = tsunamiTime
    const { store, settings } = setup({ useTimeStore: () => ({ getTimeStamp: () => now }) })
    store.configureDataSources({ jmaTsunami: { wolfx: true } })
    store.map = {}
    settings.mainSettings.onTsunami = { sound: true, notification: true, focus: true }
    settings.mainSettings.tempTsunamiDuration = 15
    const ui = mountTsunamiScript('JmaTsunami', store, settings)
    t.after(ui.dispose)
    const report = () => {
        const data = tsunamiReport()
        data.report.title = '津波注意報・津波予報'
        data.areas[0].level = 'advisory'
        return data
    }
    store.setTsunamiMessage('jmaTsunami', report())
    await nextTick()
    assert.deepEqual(ui.sounds, ['tsunami-advisory-issue'])
    now = tsunamiTime + 90000 + tsunami.tsunamiExpiryGrace + 1
    store.updateJmaTsunamiDisplay()
    await nextTick()
    assert.equal(ui.sounds.length, 1)
    const renewal = report()
    renewal.validUntil = new Date(now + 90000).toISOString()
    store.setTsunamiMessage('jmaTsunami', renewal)
    await nextTick()
    assert.equal(store.isActive.jmaTsunami, true)
    assert.equal(ui.sounds.length, 1)
    renewal.validUntil = new Date(now + 180000).toISOString()
    renewal.areas[0].maxWave.text = '３ｍ以上'
    store.setTsunamiMessage('jmaTsunami', renewal)
    await nextTick()
    assert.equal(ui.sounds.at(-1), 'tsunami-advisory-update')
    now += 180000 + tsunami.tsunamiExpiryGrace + 1
    store.updateJmaTsunamiDisplay()
    await nextTick()
    assert.equal(ui.sounds.length, 2)
    store.setTsunamiMessage('jmaTsunami', { ...report(), status: 'cleared' })
    await nextTick()
    assert.equal(ui.sounds.at(-1), 'tsunami-advisory-clear')
    store.setTsunamiMessage('jmaTsunami', { ...report(), status: 'expired' })
    await nextTick()
    assert.equal(ui.sounds.length, 3)
    assert.equal(ui.notifications.length, 3)
    assert.equal(ui.focuses.length, 3)
    assert.equal(ui.temporary.length, 3)
})

test('NMEFC still alerts on newer reports even when forecast content is unchanged', async t => {
    const { store, settings } = setup()
    store.map = {}
    settings.mainSettings.onTsunami = { sound: true, notification: true, focus: true }
    settings.mainSettings.tempTsunamiDuration = 15
    const ui = mountTsunamiScript('NmefcTsunami', store, settings)
    t.after(ui.dispose)
    const data = { reportId: 'cn', timeInfo: { issueTime: '2026-11-24 08:00:00' }, warningInfo: { level: '蓝色' }, forecasts: [] }
    store.setTsunamiMessage('nmefcTsunami', data)
    await nextTick()
    data.timeInfo.issueTime = '2026-11-24 08:01:00'
    store.setTsunamiMessage('nmefcTsunami', data)
    await nextTick()
    assert.deepEqual(ui.sounds, ['tsunami-forecast-issue', 'tsunami-forecast-update'])
    data.timeInfo.issueTime = '2026-11-24 08:02:00'
    data.warningInfo.level = '黄色'
    store.setTsunamiMessage('nmefcTsunami', data)
    await nextTick()
    assert.equal(ui.sounds.at(-1), 'tsunami-advisory-issue')
    data.timeInfo.issueTime = '2026-11-24 08:03:00'
    data.warningInfo.level = '蓝色'
    store.setTsunamiMessage('nmefcTsunami', data)
    await nextTick()
    assert.equal(ui.sounds.at(-1), 'tsunami-forecast-switch')
    data.timeInfo.issueTime = '2026-11-24 08:04:00'
    data.warningInfo.level = '解除'
    store.setTsunamiMessage('nmefcTsunami', data)
    await nextTick()
    assert.equal(ui.sounds.at(-1), 'tsunami-forecast-clear')
    data.timeInfo.issueTime = '2026-11-24 08:05:00'
    store.setTsunamiMessage('nmefcTsunami', data)
    await nextTick()
    assert.equal(ui.sounds.length, 5)
    assert.deepEqual(ui.notifications, [
        ['现正发布海啸留意报', '请留意后续情报。', 'info'],
        ['海啸留意报更新了', '请留意后续情报。', 'info'],
        ['现正发布海啸注意报', '请从海岸边撤离！', 'caution'],
        ['已切换到海啸留意报', '请留意后续情报。', 'info'],
        ['海啸留意报已解除', '请留意后续情报。', 'info'],
    ])
    assert.equal(ui.focuses.length, 5)
    assert.equal(ui.temporary.length, 5)
})

test('both tsunami sources keep scheduled warning audio after an official clear', async t => {
    const timers = new Map()
    let nextId = 0
    t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
        const id = ++nextId
        timers.set(id, { callback, delay })
        return id
    })
    t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id))
    for (const [source, component, warning, clear] of [
        ['jmaTsunami', 'JmaTsunami', tsunamiReport(), tsunamiReport({ status: 'cleared' })],
        ['nmefcTsunami', 'NmefcTsunami',
            { reportId: 'cn', timeInfo: { issueTime: '2026-11-24 08:00:00' }, warningInfo: { level: '橙色' }, forecasts: [] },
            { reportId: 'cn', timeInfo: { issueTime: '2026-11-24 08:01:00' }, warningInfo: { level: '解除' }, forecasts: [] }],
    ]) {
        const { store, settings } = setup({ useTimeStore: () => ({ getTimeStamp: () => tsunamiTime }) })
        store.configureDataSources({ jmaTsunami: { wolfx: true }, nmefcTsunami: { lipo: true } })
        store.map = {}
        settings.mainSettings.onTsunami = { sound: true, notification: true, focus: true }
        settings.mainSettings.tempTsunamiDuration = 15
        const ui = mountTsunamiScript(component, store, settings)
        t.after(ui.dispose)
        store.setTsunamiMessage(source, warning)
        await nextTick()
        assert.deepEqual(ui.sounds, [])
        assert.deepEqual([...timers.values()].map(timer => timer.delay), [1500, 12000])
        store.setTsunamiMessage(source, clear)
        await nextTick()
        assert.deepEqual(ui.sounds, ['tsunami-warning-clear'])
        assert.equal(timers.size, 2)
        for (const [id, timer] of [...timers]) {
            timers.delete(id)
            timer.callback()
        }
        assert.deepEqual(ui.sounds, ['tsunami-warning-clear', 'ews', 'tsunami-warning-issue'])
        ui.dispose()
    }
})

test('JMA coast visibility uses codes and local expiry leaves NMEFC coasts visible', () => {
    let now = tsunamiTime
    const { store } = setup({ useTimeStore: () => ({ getTimeStamp: () => now }) })
    store.configureDataSources({ jmaTsunami: { wolfx: true } })
    store.setTsunamiMessage('jmaTsunami', tsunamiReport())
    store.tsunamiMessage.nmefcTsunami.warnArea = JSON.stringify([{ name: 'CN', className: 'yellow' }])
    store.isActive.nmefcTsunami = true
    const src = read('src/components/MainMapComponent.vue')
    const start = src.indexOf('const jmaTsunamiWarnArea =')
    const end = src.indexOf('const activeSources =', start)
    const { jp, cn } = new Function('computed', 'statusStore', src.slice(start, end) + '\nreturn { jp: jmaTsunamiWarnArea, cn: nmefcTsunamiWarnArea }')(computed, store)
    assert.equal(jp.value['772'].name, '奄美諸島・トカラ列島')
    now = tsunamiTime + 90000 + tsunami.tsunamiExpiryGrace + 1
    store.updateJmaTsunamiDisplay()
    assert.deepEqual(jp.value, {})
    assert.equal(cn.value.CN.className, 'yellow')
})
