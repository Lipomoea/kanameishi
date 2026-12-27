import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import * as settingsRestore from '../src/utils/SettingsRestore.js'
import * as dataSources from '../src/utils/DataSources.js'
import { isValidUiScale } from '../src/utils/UiScale.js'
import { effectScope, isReactive, reactive } from 'vue'
import { summarizePicks, useHypocenterGraphs } from '../src/features/stations/HypocenterGraphs.js'
import { stationLevelColor } from '../src/features/stations/StationColors.js'

test('advanced graph permission works independently of text mode and resets saved switches', () => {
    setActivePinia(createPinia())
    const advanced = reactive({ enabled: true })
    const settingsSource = readFileSync(new URL('../src/stores/settings.js', import.meta.url), 'utf8')
        .replace(/^import .*$/gm, '').replace('export const useSettingsStore', 'const useSettingsStore')
    const dependencies = {
        ...settingsRestore, ...dataSources, defineStore, isValidUiScale,
        useAccessStore: () => ({ canUse: feature => feature !== 'advancedHypoInf' || advanced.enabled })
    }
    const settings = new Function(...Object.keys(dependencies), settingsSource + '\nreturn useSettingsStore()')(...Object.values(dependencies))
    const graphSettings = {
        niedNet: true, niedHypoInf: true, niedHypoInfShowGraph: true, niedHypoInfTextInfo: 0,
        palertNet: true, palertHypoInf: true, palertHypoInfShowGraph: true, palertHypoInfTextInfo: 2
    }
    settings.setMainSettings(JSON.stringify({ displaySeisNet: graphSettings }))
    assert.equal(settings.effectiveNiedHypoInfShowGraph, true)
    assert.equal(settings.effectivePalertHypoInfShowGraph, true)
    settings.mainSettings.displaySeisNet.niedHypoInf = false
    assert.equal(settings.effectiveNiedHypoInfShowGraph, false)
    advanced.enabled = false
    assert.equal(settings.effectivePalertHypoInfShowGraph, false)
    settings.resetUnauthorizedFeatureSettings()
    const net = settings.mainSettings.displaySeisNet
    assert.equal(net.niedHypoInfShowGraph, false)
    assert.equal(net.palertHypoInfShowGraph, false)
    assert.equal(net.niedHypoInfTextInfo, 0)
    assert.equal(net.palertHypoInfTextInfo, 1)
})

const result = (clusterId, updates = 1) => ({
    clusterId, updates, originStamp: 10000, hypocenter: { lat: 35, lng: 139, depth: 10 },
    pickResults: [
        { wave: 'P', weight: 0.1, distance: 8, pick: { triggerStamp: 12000, maxLevel: 6 } },
        { wave: 'S', weight: 1, distance: 11, pick: { triggerStamp: 14500, maxLevel: 10 } }
    ]
})

test('all picks retain their peak level, negative time and final epicentral distance', () => {
    const event = result(1)
    assert.equal(summarizePicks(event, () => 0).minTime, 0)
    event.pickResults.push(
        { wave: 'L', weight: 0, distance: 2, pick: { triggerStamp: 9150, maxLevel: 3 } },
        { wave: 'O', weight: 0, distance: 3, pick: { triggerStamp: 43000, maxLevel: 5 } },
        { wave: 'P', weight: 0, excludedReason: 'duplicate-phase', distance: 50,
            pick: { triggerStamp: 13000, maxLevel: 12, latLng: [35, 140] } }
    )
    const graph = summarizePicks(event, (epicenter, station) => {
        assert.deepEqual(epicenter, [35, 139])
        assert.deepEqual(station, [35, 140])
        return 91
    })
    assert.equal(graph.total, 5)
    assert.deepEqual([graph.lat, graph.lng, graph.depth], [35, 139, 10])
    assert.deepEqual(graph.counts, { P: 1, S: 1, O: 1, D: 1 })
    assert.deepEqual(summarizePicks(event), { counts: graph.counts })
    assert.deepEqual(graph.points.map(point => point.level), [6, 10, 3, 5, 12])
    assert.deepEqual(graph.points.map(point => point.used), [true, true, false, false, false])
    assert.equal(graph.points[2].time, -0.85)
    assert.equal(graph.points[4].distance, 91)
    assert.equal(graph.minTime, -1)
    assert.ok(graph.maxTime >= 33)
    assert.equal(graph.maxDistance, 95)
    assert.equal(event.pickResults[4].distance, 50)
})

test('the distance axis ends at the first positive node covering the farthest pick', () => {
    const event = result(1)
    event.pickResults.length = 0
    assert.equal(summarizePicks(event, () => 0).maxDistance, 2)
    for(const [distance, expected] of [
        [0, 2], [2, 2], [11.3, 12], [50, 50], [50.1, 55], [81.2, 85], [136.2, 140],
        [200, 200], [200.1, 210], [2000, 2000], [2000.1, 2100], [2200, 2200],
        [10000, 10000], [10001, 10001]
    ]) {
        event.pickResults = [{ wave: 'O', weight: 0, distance, pick: { triggerStamp: 11000, maxLevel: 4 } }]
        assert.equal(summarizePicks(event, () => 0).maxDistance, expected)
    }
})

test('graphs reuse depth interpolation across distance changes and load JB only when needed', context => {
    const scope = effectScope()
    context.after(() => scope.stop())
    const settings = { effectiveNiedHypoInfShowGraph: true, effectivePalertHypoInfShowGraph: true }
    const { update } = scope.run(() => useHypocenterGraphs(settings, () => 0))
    let updates = 0
    const next = (distance, depth = 13) => {
        const event = result(1, ++updates)
        event.hypocenter.depth = depth
        event.pickResults[0].distance = distance
        return update('nied', [event]).get(1)
    }
    const near = next(2000)
    assert.equal(near.farNodes, null)
    const far = next(2001)
    assert.equal(far.nearNodes, near.nearNodes)
    assert.equal(far.farNodes.distances[0], 2000)
    const small = next(16)
    assert.equal(small.maxDistance, 16)
    assert.equal(small.maxTime, 10)
    assert.equal(next(2500).farNodes, far.farNodes)
    const changed = next(2500, 15)
    assert.notEqual(changed.nearNodes, near.nearNodes)
    assert.notEqual(changed.farNodes, far.farNodes)
})

test('graphs follow first appearance across sources and merges, with independent cleanup', context => {
    const scope = effectScope()
    context.after(() => scope.stop())
    const settings = reactive({ effectiveNiedHypoInfShowGraph: false, effectivePalertHypoInfShowGraph: true })
    const { graphs, update, clear } = scope.run(() => useHypocenterGraphs(settings, () => 0))
    const order = () => graphs.value.map(graph => graph.source + graph.clusterId)
    assert.equal(update('nied', [result(1)]), undefined)
    assert.deepEqual(order(), [])
    settings.effectiveNiedHypoInfShowGraph = true
    update('nied', [result(1), result(2)])
    update('palert', [result(1)])
    const previous = graphs.value
    assert.equal(isReactive(previous[0].points), false)
    update('nied', [result(2), result(1)])
    assert.equal(graphs.value, previous)
    update('nied', [result(3), result(1, 2)])
    assert.deepEqual(order(), ['nied1', 'palert1', 'nied3'])
    assert.equal(graphs.value[0].updates, 2)
    assert.equal(graphs.value[1], previous[2])
    settings.effectiveNiedHypoInfShowGraph = false
    assert.deepEqual(order(), ['palert1'])
    clear('palert')
    assert.deepEqual(order(), [])
})

test('graphs keep the latest solver RMSE for each network, including zero', context => {
    const scope = effectScope()
    context.after(() => scope.stop())
    const settings = { effectiveNiedHypoInfShowGraph: true, effectivePalertHypoInfShowGraph: true }
    const { graphs, update } = scope.run(() => useHypocenterGraphs(settings, () => 0))
    update('nied', [{ ...result(1), rmse: 0.123 }])
    update('palert', [{ ...result(1), rmse: 1.25 }])
    assert.deepEqual(graphs.value.map(graph => graph.rmse), [0.123, 1.25])
    update('nied', [{ ...result(1), rmse: 0 }])
    assert.deepEqual(graphs.value.map(graph => graph.rmse), [0, 1.25])
})

test('station colors follow the selected palette and missing data settings', () => {
    assert.equal(stationLevelColor(6, 'nied', false), '#31f049')
    assert.equal(stationLevelColor(1, 'mix', false), '#0014da11')
    assert.equal(stationLevelColor(1, 'srev', false), '#ffffff11')
    assert.equal(stationLevelColor(-1, 'nied', false), '#cfcfcf')
    assert.equal(stationLevelColor(-1, 'nied', true), '#cfcfcf00')
})

test('the NIED palette used by graph points is opaque at every level', () => {
    for(let level = 0; level <= 20; level++) {
        assert.match(stationLevelColor(level, 'nied', false), /^#[0-9a-f]{6}$/i)
    }
})
