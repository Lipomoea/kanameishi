import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { compile, computed, createSSRApp, reactive, ref, watch } from 'vue'
import { renderToString } from 'vue/server-renderer'
import * as parameters from '../src/utils/EarthquakeParameters.js'
import travelTimes from '../src/utils/TravelTimes.js'

dayjs.extend(utc)
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const evaluate = (source, dependencies) => new Function(...Object.keys(dependencies), source)(...Object.values(dependencies))
const section = (source, start, end) => {
    const first = source.indexOf(start)
    const last = source.indexOf(end, first + start.length)
    assert(first >= 0 && last > first)
    return source.slice(first, last)
}
const earthquakeParameterFormats = evaluate(section(read('src/stores/status.js'),
    'export const earthquakeParameterFormats =', '\nconst createUsgsMessage').replace('export ', '') +
    '\nreturn earthquakeParameterFormats;', {})
const utilsSource = read('src/utils/Utils.js')
const extractUtility = name => section(utilsSource, `export const ${name} =`, '\nexport ').replace('export ', '')
const formatShindo = evaluate(extractUtility('formatShindo') + '\nreturn formatShindo;', {})
const formatHistoryTextFields = evaluate(section(read('src/stores/status.js'),
    'const formatHistoryTextFields =', '\nconst createUsgsMessage') + '\nreturn formatHistoryTextFields;', {
    ...parameters, formatShindo, earthquakeParameterFormats,
})
const math = evaluate('const EARTH_RADIUS_KM = 6371.0088;\n' +
    section(utilsSource, 'const calcLineDis =', 'export const calcCsis =') +
    ['calcWaveDistance', 'calcReachTime', 'calcCsis', 'getCsisLevelFromCsis', 'calcCsisLevel',
        'calcJmaShindo', 'getShindoFromInstShindo', 'calcJmaShindoLevel', 'calcMaxJmaShindoLevel',
        'shindoScale', 'getShindoRank'].map(extractUtility).join('\n') +
    '\nreturn { calcWaveDistance, calcReachTime, calcCsisLevel, calcJmaShindoLevel, calcMaxJmaShindoLevel, getShindoRank };', {
    calcDistanceKm: () => 100,
    formatShindo, jmaSeisIntLoc: { test: { location: [36, 140], arv: 1 } },
})

test('numeric parsing preserves real zeros and negative values while missing strings stay unknown', () => {
    for(const value of [null, undefined, NaN, Infinity, -Infinity, '', ' ', '不明', 'NaN', 'Infinity']) {
        assert.equal(parameters.parseEarthquakeNumber(value), null)
    }
    for(const value of [0, -1, -1.5, 5]) {
        assert.equal(parameters.parseEarthquakeNumber(String(value)), value)
        assert.equal(parameters.normalizeEarthquakeNumber(value), value)
    }
    assert.equal(parameters.normalizeEarthquakeNumber('5'), null)
})

test('calculation defaults remain separate from all four display combinations', () => {
    for(const [magnitude, depth, magnitudeText, depthText] of [
        [null, null, '震级: 不明', '深度: 不明'], [5, null, '震级: 5.0', '深度: 不明'],
        [null, 30, '震级: 不明', '深度: 30km'], [5, 30, '震级: 5.0', '深度: 30km'],
        [0, 0, '震级: 0.0', '深度: 0km'], [-1, -1, '震级: -1.0', '深度: -1km'],
    ]) {
        const raw = Object.freeze({ magnitude, depth })
        const calculation = parameters.getCalculationParameters(raw)
        assert.deepEqual(parameters.formatEarthquakeParameters(raw), { magnitudeText, depthText })
        assert.equal(calculation.calcMagnitude, magnitude ?? 0)
        assert.equal(calculation.calcDepth, depth ?? 10)
        assert.deepEqual(raw, { magnitude, depth })
    }
})

test('unknown parameter text follows the supplied language without suppressing either field', () => {
    const format = { magnitudePrefix: '규모: ', depthPrefix: '깊이: ', depthDigits: 0, shallowText: '', unknownText: '불명' }
    assert.deepEqual(parameters.formatEarthquakeParameters({ magnitude: null, depth: null }, format), {
        magnitudeText: '규모: 불명', depthText: '깊이: 불명',
    })
    assert.deepEqual(parameters.formatEarthquakeParameters({ magnitude: 0, depth: 0 }, format), {
        magnitudeText: '규모: 0.0', depthText: '깊이: 0km',
    })
    assert.equal(parameters.formatMagnitude(null), 'M不明')
    assert.equal(parameters.formatDepth({ magnitude: null, depth: null }, ''), '不明')
})

test('only map info panels and the history sidebar hide depth when both parameters are unknown', async () => {
    const formatHistoryDepth = evaluate(section(read('src/components/components/EqlistHistory.vue'),
        'const formatHistoryDepth =', 'const hasHypocenter') + '\nreturn formatHistoryDepth;', {
        ...parameters, earthquakeParameterFormats,
    })
    const panelPattern = /<div class="magnitude">[\s\S]*?<\/div>\s*<div[^>]*class="depth"[^>]*>[\s\S]*?<\/div>/g
    const panelTemplates = ['src/components/MainMapComponent.vue', 'src/components/components/EqlistHistory.vue']
        .flatMap(path => [...read(path).matchAll(panelPattern)].map(match => match[0]))
    assert.equal(panelTemplates.length, 3)
    for(const [index, template] of panelTemplates.entries()) {
        const render = compile('<div>' + template + '</div>')
        const sources = index === 2 ? ['JMA', 'CWA', 'KMA', 'CENC', 'USGS'] : index === 1 ? ['jmaEqlist', 'history'] : ['jmaEqlist']
        for(const source of sources) {
            for(const [magnitude, depth] of [[null, null], [5, null], [null, 30], [0, 0], [5, 30], [5, 10.5]]) {
                const message = { source, magnitude, depth, assumptionText: '' }
                Object.assign(message, parameters.formatEarthquakeParameters(message))
                const html = await renderToString(createSSRApp({
                    setup: () => ({ ...parameters, formatHistoryDepth, item: message, event: { eqMessage: message } }), render,
                }))
                assert.equal(html.includes('class="depth"'), magnitude != null || depth != null)
                assert(html.includes(magnitude == null ? '規模 調査中' : parameters.formatMagnitude(magnitude)))
                const depthText = depth == null ? source === 'KMA' ? '불명' : '不明'
                    : source === 'JMA' && depth === 0 ? 'ごく浅い' : depth.toFixed(0) + 'km'
                if(magnitude != null || depth != null) {
                    if(index === 2) assert.equal(html.match(/<div class="depth">([^<]*)<\/div>/)?.[1], depthText)
                    else assert(html.includes(depthText))
                }
            }
        }
    }
    const assumed = { magnitude: 1, depth: 10, assumptionText: '仮定震源要素', depthText: '深さ: 10km' }
    const assumedHtml = await renderToString(createSSRApp({
        setup: () => ({ ...parameters, event: { eqMessage: assumed } }), render: compile('<div>' + panelTemplates[0] + '</div>'),
    }))
    assert(assumedHtml.includes('仮定震源要素'))
    assert(!assumedHtml.includes('class="depth"'))
    const gridSource = read('src/components/components/EqGrid.vue')
    const gridDepthTemplate = gridSource.match(/<div[^>]*>{{ formatText\(eqMessage.depthText\) }}<\/div>/)[0]
    const gridHtml = await renderToString(createSSRApp({
        setup: () => ({ eqMessage: parameters.formatEarthquakeParameters({ magnitude: null, depth: null }),
            fontClass: '', formatText: text => text || 'N/A' }), render: compile(gridDepthTemplate),
    }))
    assert(gridHtml.includes('深度: 不明'))
})

test('travel times keep the depth fallback while intensity requires a real magnitude', () => {
    const raw = { magnitude: null, depth: null }
    const { calcDepth } = parameters.getCalculationParameters(raw)
    for(const isPWave of [true, false]) {
        assert.deepEqual(math.calcWaveDistance(travelTimes.jma2001, isPWave, calcDepth, 30),
            math.calcWaveDistance(travelTimes.jma2001, isPWave, 10, 30))
        const reach = math.calcReachTime(travelTimes.jma2001, isPWave, calcDepth, 100)
        assert(Number.isFinite(reach) && reach > 0)
        assert.equal(reach, math.calcReachTime(travelTimes.jma2001, isPWave, 10, 100))
    }
    const location = { location: [36, 140], arv: 1 }
    for(const magnitude of [null, undefined, NaN, Infinity, -Infinity, '', '0', '5']) {
        for(const useSymbol of [true, false]) {
            const unknown = useSymbol ? '?' : '不明'
            assert.equal(math.calcCsisLevel(magnitude, calcDepth, 100, useSymbol), unknown)
            assert.equal(math.calcJmaShindoLevel(magnitude, calcDepth, 35, 140, location, useSymbol), unknown)
            assert.equal(math.calcMaxJmaShindoLevel(magnitude, calcDepth, 35, 140, useSymbol), unknown)
        }
    }
    for(const magnitude of [-1, 0, 5]) {
        assert.equal(math.calcCsisLevel(magnitude, calcDepth, 100), math.calcCsisLevel(magnitude, 10, 100))
        assert(Number.isFinite(Number(math.calcCsisLevel(magnitude, calcDepth, 100))))
        assert(math.getShindoRank(math.calcJmaShindoLevel(magnitude, calcDepth, 35, 140, location)) >= 0)
        assert(math.getShindoRank(math.calcMaxJmaShindoLevel(magnitude, calcDepth, 35, 140)) >= 0)
    }
    assert.deepEqual(raw, { magnitude: null, depth: null })
})

test('active EEW updates use raw magnitude for intensity while other calculations retain defaults', () => {
    const source = read('src/classes/EewEqlistClasses.js')
    const calls = []
    const settingsStore = { mainSettings: { actionMag: 0.1, actionLocalCsis: 0, intenseLocalCsis: 10 },
        advancedSettings: { forceCalcInt: true }, actionWhiteListArr: [] }
    const update = evaluate('return ({' + section(source, '    update(eqMessage, time, isFirst = false){', '    handleActions(') + '}).update', {
        settingsStore, travelTimes, calcDistanceKm: () => 100,
        calcReachTime: (table, isPWave, depth, distance) => {
            calls.push(['reach', depth]); return math.calcReachTime(table, isPWave, depth, distance)
        },
        calcCsisLevel: (magnitude, depth, distance) => {
            calls.push(['intensity', magnitude, depth]); return math.calcCsisLevel(magnitude, depth, distance)
        },
        setTimeout: () => 1, clearTimeout() {},
    })
    const event = { eqMessage: {}, isValidUserLatLng: true, userLatLng: [36, 140], maxRadius1: 2000,
        mute: true, shouldAction: false, drawWaves() {}, setMark() {}, setView() {} }
    for(const [index, [magnitude, depth]] of [[null, null], [5, 30], [null, null]].entries()) {
        calls.length = 0
        const message = { magnitude, depth, ...parameters.getCalculationParameters({ magnitude, depth }),
            reportNum: index + 1, type: 0, isCanceled: false, lat: 35, lng: 140, hypocenter: 'test' }
        update.call(event, message, 180000, index === 0)
        assert.deepEqual(calls, [['reach', depth ?? 10], ['reach', depth ?? 10], ['intensity', magnitude, depth ?? 10]])
        assert.equal(event.userCsis, magnitude == null ? '?' : math.calcCsisLevel(magnitude, depth, 100))
        assert.equal(event.maxWaveRadius, magnitude === 5 ? 1250 : 200)
        assert.equal(event.eqMessage.magnitude, magnitude)
        assert.equal(event.eqMessage.depth, depth)
        if(index === 0) assert.equal(event.shouldAction, false)
        if(index === 1) assert.equal(event.shouldAction, true)
        assert(Number.isFinite(event.pReachTime))
        assert(Number.isFinite(event.sReachTime))
    }
})

test('local shindo falls back to unknown after a magnitude update but preserves upstream forecasts', () => {
    const source = read('src/classes/EewEqlistClasses.js')
    const settingsStore = { mainSettings: { actionMag: 0, actionLocalShindo: 0, intenseLocalShindo: 9 },
        advancedSettings: { forceCalcInt: true }, actionWhiteListArr: [] }
    const update = evaluate('return ({' + section(source, '    update(eqMessage, time, isFirst = false){', '    handleActions(') + '}).update', {
        ...math, settingsStore, travelTimes, calcDistanceKm: () => 100, setTimeout: () => 1, clearTimeout() {},
    })
    const event = { eqMessage: {}, isValidUserLatLng: true, userLatLng: [36, 140], maxRadius1: 2000,
        nearestJmaLoc: { location: [36, 140], arv: 1, sect: 'test' },
        mute: true, drawWaves() {}, setMark() {}, setView() {} }
    for(const [index, [magnitude, warnArea, expected]] of [
        [5, [], math.calcJmaShindoLevel(5, 10, 35, 140, event.nearestJmaLoc)],
        [null, [], '?'], [0, [], '0'], [null, [{ name: 'test', intensity: '5弱' }], '5-'],
    ].entries()) {
        const message = { magnitude, depth: null, ...parameters.getCalculationParameters({ magnitude, depth: null }),
            reportNum: index + 1, type: 0, lat: 35, lng: 140, hypocenter: 'test', warnArea: JSON.stringify(warnArea) }
        update.call(event, message, 180000, index === 0)
        assert.equal(event.userShindo, expected)
    }
})

test('regional estimates drop unknown magnitudes and rebuild coloring while upstream shindo remains', () => {
    const source = read('src/components/MainMapComponent.vue')
    const message = reactive({ source: 'jmaEew', magnitude: 5, depth: null,
        ...parameters.getCalculationParameters({ magnitude: 5, depth: null }),
        lat: 35, lng: 140, warnArea: JSON.stringify([{ name: 'upstream', intensity: '5弱' }]) })
    const event = { eqMessage: message, hypoMarker: {} }
    const menuId = ref('eews')
    const dependencies = {
        computed, menuId, activeEewList: [event], historyList: [event],
        activeEqlistList: ref([]), tempEqlists: ref(''), eqlistList: [],
    }
    const { jpEewInfoList, eewInfoList } = evaluate(section(source, 'const jpEewInfoList =', 'onBeforeUnmount(') +
        '\nreturn { jpEewInfoList, eewInfoList };', dependencies)
    const settingsStore = { advancedSettings: { forceCalcInt: true } }
    const setClassName = intensity => 'intensity-' + intensity
    const jmaWarnArea = evaluate(section(source, 'const jmaWarnArea =', 'const csisList =') + '\nreturn jmaWarnArea;', {
        ...dependencies, ...math, settingsStore, jpEewInfoList, setClassName,
        jmaSeisIntLoc: { test: { location: [36, 140], arv: 1, sect: 'estimated' } },
        mergeJmaHistoryAreas: () => ({ observed: { intensity: '4' } }),
    })
    const maps = ['china', 'korea'].map(name => ({
        feature: { properties: { name } }, style: null,
        eachLayer(callback) { callback({ feature: this.feature }) },
        setStyle(callback) { this.style = callback(this.feature) },
    }))
    const stops = [], csisList = ref([])
    const colors = Object.fromEntries(Array.from({ length: 12 }, (_, index) => ['intensity-' + (index + 1), 'color-' + (index + 1)]))
    const watcher = section(source, '            trackMapLoadWatch(watch(eewInfoList', "\n        if(settingsStore.isDataSourceEnabled('jmaTsunami'))")
    evaluate('if(settingsStore.advancedSettings.forceCalcInt) {\n' + watcher, {
        ...math, settingsStore, eewInfoList, csisList, setClassName,
        watch: (target, callback, options) => watch(target, callback, { ...options, flush: 'sync' }),
        trackMapLoadWatch: stop => stops.push(stop), cnEewBaseMap: maps[0], krEewBaseMap: maps[1],
        pointDistToCnArea: () => 0, pointDistToKrArea: () => 0,
        classNameColors: colors, eewBaseMapDefaultFill: 'default',
        eewBaseMapDefaultStroke: 'default-stroke', eewBaseMapActiveStroke: 'active-stroke',
    })
    try {
        assert(jmaWarnArea.value.estimated)
        assert.equal(jmaWarnArea.value.upstream.intensity, '5弱')
        for(const menu of ['eews', 'eqlists']) {
            menuId.value = menu
            for(const magnitude of [5, null, 0, null]) {
                Object.assign(message, { magnitude }, parameters.getCalculationParameters({ magnitude, depth: null }))
                const expectedCount = magnitude == null ? 0 : 1
                assert.equal(eewInfoList.value.length, expectedCount)
                assert.equal(jpEewInfoList.value.length, expectedCount)
                if(magnitude != null) assert.equal(eewInfoList.value[0].magnitude, magnitude)
                for(const map of maps) {
                    assert.equal(map.style.fillColor, magnitude === 5 ? 'color-' + math.calcCsisLevel(5, 10, 0) : 'default')
                }
                assert.equal(csisList.value.length, magnitude === 5 ? 2 : 0)
                if(menu === 'eews') {
                    assert.equal(!!jmaWarnArea.value.estimated, magnitude === 5)
                    assert.equal(jmaWarnArea.value.upstream.intensity, '5弱')
                }
                else assert.equal(jmaWarnArea.value.observed.intensity, '4')
            }
        }
    }
    finally {
        stops.forEach(stop => stop())
    }
})

test('history replay creates and stops an EEW with unknown magnitude or depth after the normal nine-second lead', () => {
    const source = read('src/components/components/EqlistHistory.vue')
    for(const [magnitude, depth] of [[null, null], [5, null], [null, 30], [0, 0], [-1, -1]]) {
        const messages = [], pending = new Map(), terminated = []
        const statusStore = { setEqMessage: (...args) => messages.push(args) }
        const replayState = { itemId: null, mockEewId: null, issued: false }
        const settingsStore = { advancedSettings: { mockEew: true, mockOnReplay: true } }
        const activeEewList = []
        const dependencies = {
            ...parameters, statusStore, replayState, settingsStore, activeEewList, dayjs,
            replayLeadSeconds: 9, maxReplayDuration: 600000, timeStore: { getTimeStamp: () => 1800000000000 },
            calcPassedTime: () => 60000, exactRound: value => Math.round(value * 100) / 100,
            setTimeout: (callback, delay) => { const timer = { callback, delay }; pending.set(timer, timer); return timer },
            clearTimeout: timer => pending.delete(timer), nextTick: callback => callback(), getShindoRank: () => 0,
        }
        const replay = evaluate(section(source, 'const hasHypocenter', 'const maxHistoryNumber') +
            section(source, 'const isReplaying', 'const handleCopy') + section(source, 'const createMockEew', '</script>') +
            '\nreturn { toggleReplay };', dependencies)
        const item = { id: 'history', source: 'KMA', timeZone: 9, originTime: '2026-12-06 00:00:00',
            lat: 35, lng: 128, hypocenter: 'test', maxIntensity: '3', magnitude, depth }
        replay.toggleReplay(item)
        assert(statusStore.seisNetReplayDelay > 0)
        assert.equal(messages.length, 0)
        const timer = [...pending.values()].find(timer => timer.delay === 9000)
        assert(timer)
        pending.delete(timer)
        timer.callback()
        const [channel, message, provider] = messages[0]
        assert.equal(channel, 'mockEew')
        assert.equal(provider, 'mock')
        assert.equal(message.magnitude, magnitude)
        assert.equal(message.depth, depth)
        assert.equal(message.calcMagnitude, magnitude ?? 0)
        assert.equal(message.calcDepth, depth ?? 10)
        assert.equal(message.maxIntensity, item.maxIntensity)
        assert.equal(message.isFinal, true)
        assert.equal(Object.hasOwn(message, 'magnitudeText'), false)
        assert.equal(Object.hasOwn(message, 'depthText'), false)
        activeEewList.push({ eqMessage: { ...message, source: channel }, terminate: () => terminated.push(message.id) })
        replay.toggleReplay(item)
        assert(terminated.includes(message.id))
        assert.equal(statusStore.seisNetReplayDelay, 0)
        assert.equal(pending.size, 0)
        for(const blocked of ['mockEew', 'mockOnReplay']) {
            settingsStore.advancedSettings[blocked] = false
            replay.toggleReplay(item)
            assert.equal([...pending.values()].some(timer => timer.delay === 9000), false)
            replay.toggleReplay(item)
            settingsStore.advancedSettings[blocked] = true
        }
        replay.toggleReplay({ ...item, lat: null })
        assert.equal([...pending.values()].some(timer => timer.delay === 9000), false)
    }
})

test('manual mock keeps unknown automatic intensity and preserves manually supplied intensity', () => {
    const source = read('src/components/components/MockEew.vue')
    const calls = []
    const useShindo = { value: false }
    const { generateEqMessage, defaultMessage } = evaluate(
        section(source, 'const defaultMessage =', 'const createDefaultMessage') +
        section(source, 'const generateEqMessage =', 'const submitScenario') +
        '\nreturn { generateEqMessage, defaultMessage };', {
            ...parameters, ...math, forms: [{}], title: { value: '' }, useShindo,
            getFEName: () => 'test', timeStore: { getTimeStamp: () => 1800000000000 },
            dayjs: () => ({ add() { return this }, tz() { return this }, format: () => '2026-12-06 00:00:00' }),
            calcCsisLevel: (...values) => { calls.push(values); return math.calcCsisLevel(...values) },
        })
    assert.equal(defaultMessage.magnitude, 5)
    assert.equal(defaultMessage.depth, 10)
    const form = { ...defaultMessage, magnitude: undefined, depth: undefined, maxIntensity: '自动' }
    const message = generateEqMessage(form, 0, 'mock')
    assert.equal(message.magnitude, null)
    assert.equal(message.depth, null)
    assert.equal(message.calcMagnitude, 0)
    assert.equal(message.calcDepth, 10)
    assert.deepEqual(calls, [[null, 10, 0, false]])
    assert.equal(message.maxIntensity, '不明')
    assert.equal(message.maxIntensityText, '预估最大烈度: 不明')
    assert.equal(message.isWarn, false)
    assert.equal(Object.hasOwn(message, 'magnitudeText'), false)
    assert.equal(Object.hasOwn(message, 'depthText'), false)
    for(const shindo of [false, true]) {
        useShindo.value = shindo
        assert.equal(generateEqMessage({ ...form }, 0, 'mock').maxIntensity, '不明')
        assert.equal(generateEqMessage({ ...form, magnitude: 0 }, 0, 'mock').maxIntensity, '0')
        const manual = generateEqMessage({ ...form, maxIntensity: shindo ? '5弱' : '7', isWarn: true }, 0, 'mock')
        assert.equal(manual.maxIntensity, shindo ? '5弱' : '7')
        assert.equal(manual.isWarn, true)
    }
})

test('live map tooltips follow source language', () => {
    const source = read('src/classes/EewEqlistClasses.js')
    for(const [className, nextMethod] of [['EewEvent', '    clearReachBar'], ['EqlistEvent', '    removeMark']]) {
        const classSource = source.slice(source.indexOf(`export class ${className}`))
        const method = section(classSource, '    setMark(){', nextMethod)
        const tooltips = []
        const setMark = evaluate('return ({' + method + '}).setMark', {
            requestMapDraw: (map, key, draw) => draw(false),
            ...parameters, earthquakeParameterFormats, markRaw: value => value, formatTimeZone: () => '+9',
            L: { marker: () => ({ bindTooltip: text => tooltips.push(text), addTo() {} }) },
            eewCrossIcon: {}, eewCircleIcon: {}, eqlistCrossIcon: {}, cancelCrossIcon: {}, cancelCircleIcon: {},
        })
        const sources = className === 'EewEvent' ? ['kmaEew', 'jmaEew', 'mockEew']
            : ['kmaEqlist', 'jmaEqlist', 'cencEqlist']
        for(const eventSource of sources) {
            for(const [magnitude, depth] of [[null, null], [5, null], [null, 30], [0, 0], [-1, -1]]) {
                const message = { source: eventSource, historySource: 'KMA', magnitude, depth,
                    ...parameters.formatEarthquakeParameters({ magnitude, depth }, earthquakeParameterFormats[eventSource]) }
                setMark.call({ eqMessage: message, hypoLatLng: [35, 140], isValidHypo: true, removeMark() {}, map: {} })
                const tooltip = tooltips.at(-1)
                const expectedMagnitude = magnitude == null ? (eventSource.startsWith('kma') ? 'M불명' : 'M不明')
                    : 'M' + magnitude.toFixed(1)
                assert(tooltip.includes(expectedMagnitude), eventSource)
                assert(tooltip.includes(message.depthText), eventSource)
                if(depth == null) assert(tooltip.includes(eventSource.startsWith('kma') ? '깊이: 불명' : '不明'), eventSource)
                assert.doesNotMatch(tooltip, /規模 調査中/)
            }
        }
    }
})

test('EEW and report notifications retain four body fields and localized unknown parameters', () => {
    const source = read('src/classes/EewEqlistClasses.js')
    const notifications = []
    const settingsStore = { mainSettings: { onEew: { notification: true }, onReport: { notification: true }, tempEqlistDuration: 5 } }
    for(const [className, start, end] of [
        ['EewEvent', '    handleActions(isFirst = false){', '    handleCountdown'],
        ['EqlistEvent', '    handleActions(){', '    handleClick'],
    ]) {
        const classSource = source.slice(source.indexOf(`export class ${className}`))
        const handleActions = evaluate('return ({' + section(classSource, start, end) + '}).handleActions', {
            settingsStore, iconUrls: { info: 'info', caution: 'caution' },
            sendMyNotification: (title, body) => notifications.push({ title, body }),
        })
        const eqMessage = { titleText: 'test', reportNumText: '第1报', hypocenterText: '', maxIntensityText: '',
            ...parameters.formatEarthquakeParameters({ magnitude: null, depth: null }, {
                magnitudePrefix: '규모: ', depthPrefix: '깊이: ', depthDigits: 0, shallowText: '', unknownText: '불명',
            }),
        }
        handleActions.call({ eqMessage, handleTempEqlists() {} })
        assert.deepEqual(notifications.at(-1), {
            title: className === 'EewEvent' ? 'test 第1报' : 'test', body: '\n깊이: 불명\n규모: 불명\n',
        })
    }
})

test('history tooltips and copying consume localized text fields for every source', async () => {
    const copied = [], tooltips = []
    const source = read('src/components/components/EqlistHistory.vue')
    const handleCopy = evaluate(section(source, 'const handleCopy', 'const displayIds') + '\nreturn handleCopy;', {
        ...parameters, earthquakeParameterFormats, formatTimeZone: () => '+9', isTauri: () => true,
        writeText: async text => copied.push(text), ElMessage() {},
    })
    const classSource = read('src/classes/EewEqlistClasses.js').split('export class HistoryEvent')[1]
    const setMark = evaluate('return ({' + section(classSource, '    setMark(){', '    update') + '}).setMark', {
        requestMapDraw: (map, key, draw) => draw(false),
        ...parameters, earthquakeParameterFormats, markRaw: value => value, formatTimeZone: () => '+9',
        L: { marker: () => ({ bindTooltip: text => tooltips.push(text), addTo() {} }) },
        eqlistCrossIcon: {}, cancelCrossIcon: {},
    })
    for(const source of ['KMA', 'JMA', 'CWA', 'CENC', 'USGS']) {
        const useShindo = source === 'JMA' || source === 'CWA'
        const intensityTitle = source === 'KMA' ? '최대진도' : useShindo ? '最大震度' : '预估最大烈度'
        const unknown = source === 'KMA' ? '불명' : '不明'
        const depthPrefix = source === 'KMA' ? '깊이: ' : source === 'JMA' ? '深さ: ' : '深度: '
        const item = { source, historySource: source, useShindo, intTitle: intensityTitle,
            hypocenter: 'test', originTime: '2026-12-06 12:00:00',
            titleText: '历史地震', lat: 35, lng: 140 }
        for(const [magnitude, depth, magnitudeText, depthText] of [
            [null, null, 'M' + unknown, unknown], [5, null, 'M5.0', unknown],
            [null, 10.5, 'M' + unknown, '11km'], [0, 0, 'M0.0', source === 'JMA' ? 'ごく浅い' : '0km'],
        ]) {
            for(const [maxIntensity, intensity] of [
                [null, unknown], [undefined, unknown], ['', unknown], ['?', unknown], ['0', '0'],
                ...(useShindo ? [['5-', '5弱'], ['5強', '5強']] : [[0, '0'], ['12', '12']]),
            ]) {
                const message = { ...item, magnitude, depth, maxIntensity }
                Object.assign(message, formatHistoryTextFields(message))
                await handleCopy(message)
                assert.equal(copied.at(-1), `test 2026-12-06 12:00:00 (UTC+9) ${magnitudeText} ${depthPrefix}${depthText} ${intensityTitle}: ${intensity}`)
                setMark.call({ eqMessage: message, hypoLatLng: [35, 140], isValidHypo: true, removeMark() {}, map: {} })
                const tooltip = tooltips.at(-1)
                assert(tooltip.includes(magnitudeText), source)
                assert(tooltip.includes(depthPrefix + depthText), source)
                assert(tooltip.includes(`${intensityTitle}: ${intensity}`), source)
                assert.doesNotMatch(tooltip, /undefined|null|規模 調査中/)
            }
        }
    }
})
