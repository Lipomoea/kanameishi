import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { markRaw, reactive } from 'vue'
import { cancelMapDraw, destroyMapZoom, initMapZoom, isMapZooming, requestMapDraw } from '../src/features/map/MapZoomController.js'
import { createZoomMap } from './fixtures/MapZoom.js'

test('zoom state is shared with Vue proxies, isolated by map and unaffected by panning', async () => {
    const order = []
    const map = createZoomMap(() => order.push('focus'))
    const proxy = reactive(map), other = createZoomMap()
    initMapZoom(proxy)
    assert.equal(map.listenerCount('zoomstart'), 1)
    map.fire('movestart')
    requestMapDraw(proxy, 'a', deferred => order.push(['pan', deferred]))
    map.fire('moveend').fire('zoomstart')
    assert.equal(isMapZooming(proxy), true)
    requestMapDraw(proxy, 'a', () => order.push('stale'))
    requestMapDraw(map, 'b', () => order.push('cancelled'))
    requestMapDraw(map, 'a', deferred => order.push(['latest', deferred]))
    requestMapDraw(other, 'a', () => order.push('other'))
    cancelMapDraw(proxy, 'b')
    map.fire('moveend')
    assert.deepEqual(order, [['pan', false], 'other'])
    map.on('moveend', () => order.push('project'))
    map.fire('zoomend').fire('moveend')
    assert.equal(isMapZooming(proxy), false)
    await Promise.resolve()
    assert.deepEqual(order, [['pan', false], 'other', 'project', ['latest', true], 'focus'])
})

test('a new zoom before or during a flush postpones all remaining draws and focus', async () => {
    const order = []
    const map = createZoomMap(() => order.push('focus'))
    map.fire('zoomstart')
    requestMapDraw(map, 'a', () => { order.push('a'); map.fire('zoomstart') })
    requestMapDraw(map, 'b', () => order.push('b'))
    map.fire('zoomend').fire('zoomstart')
    await Promise.resolve()
    assert.deepEqual(order, [])
    map.fire('zoomend')
    await Promise.resolve()
    assert.deepEqual(order, ['a'])
    map.fire('zoomend').fire('zoomstart').fire('zoomend')
    await Promise.resolve()
    assert.deepEqual(order, ['a', 'b', 'focus'])
})

test('new synchronous draws replace queued ones and disposal invalidates scheduled work', async () => {
    const order = []
    const map = createZoomMap(() => order.push('focus'))
    map.fire('zoomstart')
    requestMapDraw(map, 'a', () => order.push('stale'))
    map.fire('zoomend')
    requestMapDraw(map, 'a', () => order.push('new'))
    await Promise.resolve()
    assert.deepEqual(order, ['new', 'focus'])
    map.fire('zoomstart')
    requestMapDraw(map, 'a', () => order.push('disposed'))
    map.fire('zoomend')
    destroyMapZoom(reactive(map))
    assert.equal(map.listenerCount('zoomstart'), 0)
    assert.equal(map.listenerCount('zoomend'), 0)
    requestMapDraw(map, 'a', () => order.push('late'))
    initMapZoom(map)
    await Promise.resolve()
    assert.deepEqual(order, ['new', 'focus'])
})

test('EEW ticks keep counting, rebuild once at current time and never revive stopped waves or markers', async () => {
    const map = createZoomMap(), ticks = [], draws = [], markers = new Set(), timers = new Set()
    map.hasLayer = layer => markers.has(layer)
    map.removeLayer = layer => markers.delete(layer)
    let now = 1000
    const source = readFileSync(new URL('../src/classes/EewEqlistClasses.js', import.meta.url), 'utf8')
        .split('export class EewEvent ')[1].split('export class EqlistEvent')[0]
    const deps = {
        requestMapDraw, cancelMapDraw, markRaw, settingsStore: { mainSettings: { maxWaveRenderRate: 30 } },
        calcPassedTime: () => now, setTimeout: fn => { timers.add(fn); return fn }, clearTimeout: fn => timers.delete(fn),
        L: { marker: latLng => ({ latLng, bindTooltip() {}, addTo() { markers.add(this) } }) },
        eewCrossIcon: {}, formatTimeZone: String, formatMagnitude: String, earthquakeParameterFormats: {},
    }
    const EewEvent = new Function(...Object.keys(deps), 'return class EewEvent ' + source)(...Object.values(deps))
    const event = reactive(new EewEvent(map, {}))
    event.handleCountdown = time => ticks.push(time)
    event.switchDrawWaves = (time, updated) => draws.push([time, updated])
    map.fire('zoomstart')
    event.hypoLatLng = [35, 139]
    event.drawWaves(true)
    event.setMark()
    now = 1100
    event.hypoLatLng = [36, 140]
    event.setMark()
    timers.values().next().value()
    assert.equal(timers.size, 1)
    assert.deepEqual(ticks, [1, 1.1])
    assert.deepEqual(draws, [])
    assert.equal(markers.size, 0)
    now = 1250
    map.fire('zoomend')
    await Promise.resolve()
    assert.deepEqual(draws, [[1.25, true]])
    assert.equal(markers.size, 1)
    assert.deepEqual(event.hypoMarker.latLng, [36, 140])
    now = 1300
    event.drawWaves()
    assert.deepEqual(draws[1], [1.3, false])
    map.fire('zoomstart')
    event.drawWaves(true)
    event.setMark()
    event.renderStop()
    assert.equal(markers.size, 0)
    assert.equal(timers.size, 0)
    map.fire('zoomend')
    await Promise.resolve()
    assert.equal(markers.size, 0)
    assert.equal(draws.length, 2)
})
