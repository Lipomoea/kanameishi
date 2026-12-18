import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computed, effectScope, nextTick, reactive, ref, toRaw, watch, watchEffect } from 'vue'
import { initMapZoom, destroyMapZoom, isMapZooming, requestMapDraw } from '../src/features/map/MapZoomController.js'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const component = read('src/components/MainMapComponent.vue')
const leaflet = read('node_modules/leaflet/src/map/Map.js')
const evaluate = (source, dependencies) => new Function(...Object.keys(dependencies), source)(...Object.values(dependencies))
const section = (start, end) => component.slice(component.indexOf(start), component.indexOf(end, component.indexOf(start)))

// Run Leaflet's installed zoom implementation, including its RAF and proxy race,
// with controlled timers and stand-ins for layout/DOM, rather than a mock setView.
const setup = ({ zoom = 6, targetZoom = 8, zoomAnimated = true } = {}) => {
    let id = 0
    const timers = new Map(), intervals = new Map(), frames = new Map(), listeners = new Map(), unmount = []
    const calls = [], events = []
    let pollingTime = 0
    const setTimeout = (callback, delay) => { timers.set(++id, { callback, delay }); return id }
    const clearTimeout = id => timers.delete(id)
    const setInterval = (callback, delay) => {
        intervals.set(++id, { callback, delay, nextAt: pollingTime + delay })
        return id
    }
    const clearInterval = id => intervals.delete(id)
    const advancePollingTime = duration => {
        const end = pollingTime + duration
        while(true) {
            const next = [...intervals.values()].filter(timer => timer.nextAt <= end)
                .sort((a, b) => a.nextAt - b.nextAt)[0]
            if(!next) break
            pollingTime = next.nextAt
            next.nextAt += next.delay
            next.callback()
        }
        pollingTime = end
    }
    const flushTimers = (delay = 0) => {
        for(let pass = 0; pass < 20; pass++) {
            const pending = [...timers].filter(([, timer]) => timer.delay === delay)
            if(!pending.length) return
            for(const [id, timer] of pending) {
                if(timers.delete(id)) timer.callback()
            }
        }
        throw new Error('Timer loop did not settle')
    }
    const frame = () => {
        const pending = [...frames.values()]
        frames.clear()
        pending.forEach(callback => callback())
    }
    const target = { center: { lat: 35, lng: 140 }, zoom: targetZoom }
    const map = {
        _zoom: zoom, center: { lat: 30, lng: 120 }, _loaded: true, _zoomAnimated: zoomAnimated,
        options: { zoomAnimationThreshold: 4 }, _mapPane: {}, _panes: { mapPane: { appendChild() {} } },
        on(types, callback, context) {
            for(const type of types.split(' ')) {
                const list = listeners.get(type) ?? []
                list.push({ callback, context })
                listeners.set(type, list)
            }
            return this
        },
        _on(...args) { return this.on(...args) },
        off(type, callback) {
            listeners.set(type, (listeners.get(type) ?? []).filter(item => item.callback !== callback))
            return this
        },
        once(type, callback) {
            const once = event => { this.off(type, once); callback(event) }
            return this.on(type, once)
        },
        fire(type, data) {
            events.push(type)
            for(const { callback, context } of [...(listeners.get(type) ?? [])]) callback.call(context, data)
            return this
        },
        getZoom() { return this._zoom }, getCenter() { return { ...this.center } },
        getBounds() { return { contains: () => this.containsBounds } },
        containerWidth: 1200, cachedWidth: 1200,
        invalidateSize() {
            events.push('invalidateSize')
            this.cachedWidth = this.containerWidth
            return this
        },
        _limitZoom: zoom => Math.max(2, Math.min(12, zoom)), _limitCenter: center => center,
        _nothingToAnimate: () => false,
        getZoomScale(zoom, from = this._zoom) { return 2 ** (zoom - from) },
        project: (center, zoom) => ({ x: center.lng * 2 ** zoom, y: center.lat * 2 ** zoom }),
        unproject: ([x, y], zoom) => ({ lat: y / 2 ** zoom, lng: x / 2 ** zoom }),
        _getCenterOffset: center => ({ center, _divideBy() { return this }, _trunc() { return this } }),
        _move(center, zoom) { this.center = { ...center }; this._zoom = zoom; return this },
        _getBoundsCenterZoom: () => ({ center: { ...target.center }, zoom: target.zoom }),
        layers: [{ options: { pane: 'historyMarkerPane' } }],
        eachLayer(callback) { this.layers.forEach(callback) },
        hasLayer: layer => layer.attached,
        removeLayer(layer) { layer.attached = false },
        panBy(offset) {
            if(this.zeroPan) return this.fire('moveend')
            let timer
            this._panAnim = { _inProgress: true, stop: () => {
                if(!this._panAnim._inProgress) return
                clearTimeout(timer)
                this._panAnim._inProgress = false
                this.fire('moveend')
            } }
            this.fire('movestart')
            timer = setTimeout(() => {
                this.center = { ...offset.center }
                this._panAnim._inProgress = false
                this.fire('move').fire('moveend')
            }, 250)
            return this
        },
        remove() {},
    }
    const leafletDependencies = {
        Util: {
            extend: Object.assign, bind: (fn, context) => fn.bind(context),
            requestAnimFrame: (callback, context) => { frames.set(++id, () => callback.call(context)); return id },
            cancelAnimFrame: id => frames.delete(id),
        },
        DomUtil: {
            TRANSFORM: 'transform', create: () => ({ style: {} }),
            setTransform: (element, point, scale) => { element.style.transform = JSON.stringify([point, scale]) },
            addClass() {}, removeClass() {}, setPosition() {},
        },
        Point: class { constructor(x, y) { this.x = x; this.y = y } },
        toLatLng: center => center, setTimeout, clearTimeout,
    }
    for(const name of ['setView', '_stop', '_resetView', '_moveStart', '_moveEnd', '_tryAnimatedPan',
        '_tryAnimatedZoom', '_createAnimProxy', '_animMoveEnd', '_animateZoom', '_onZoomTransitionEnd']) {
        const start = leaflet.indexOf(`\t${name}: function`)
        assert.notEqual(start, -1, `Leaflet method ${name}`)
        const method = leaflet.slice(leaflet.indexOf('function', start), leaflet.indexOf('\n\t}', start) + 3)
        map[name] = evaluate(`return (${method})`, leafletDependencies)
    }
    map._createAnimProxy()
    const nativeSetView = map.setView
    map.setView = function(center, zoom, options) {
        calls.push({ center: { ...center }, zoom, animate: options.animate,
            fromCenter: this.getCenter(), fromZoom: this.getZoom() })
        return nativeSetView.call(this, center, zoom, options)
    }
    const group = () => ({ attached: true, addTo() { this.attached = true } })
    const eewBaseGroup = group(), tsunamiBaseGroup = group()
    const activeEewList = []
    const historyList = reactive([{ deactivate() { historyList.shift() } }])
    const statusStore = reactive({ map, historyList, isActive: {} })
    const isAutoZoom = ref(true), menuId = { value: 'eqlists' }
    const document = { visibilityState: 'visible', removeEventListener() {} }
    const source = `let isDisposed = false, autoZoomTimer;
        let mainInterval, terminatorInterval, terminatorUpdateTimer,
            mapLoadMessageTimer, mapLoadRetryTimer, tempEqlistsTimer;
        ${section('const handleManual =', 'const handleMenu =')}
        ${section('const clearHistoryList =', 'watch(() => settingsStore.mainSettings.displayHistoryStations,')}
        ${section('const handleVisibilityChange =', 'onMounted(')}
        ${section('let pendingMapUpdate =', "provide('setView'")}
        ${section('    initMapZoom(map,', '    statusStore.map = map')}
        ${section('let autoZoomInterval', 'const jmaWarnArea =')}
        ${section('onBeforeUnmount(()=>{', '</script>')}
        return { setView, applyAutoView, requestMapUpdate, handleManual, handleHome, handleVisibilityChange }`
    const state = evaluate(source, {
        initMapZoom, destroyMapZoom, isMapZooming,
        map, document, isAutoZoom, menuId, nextTick, watch, setTimeout, clearTimeout, setInterval, clearInterval,
        isDrawerOpen: ref(false), drawerWidth: 400,
        requestAnimationFrame: callback => { frames.set(++id, callback); return id },
        cancelAnimationFrame: id => frames.delete(id),
        eewBaseGroup, tsunamiBaseGroup,
        L: { latLngBounds: () => ({ valid: false, isValid() { return this.valid }, extend(target) { if(target) this.valid = true } }) },
        tempEqlists: { value: '' }, historyList, activeEewList, activeEqlistList: { value: [] }, eqlistList: [],
        collectFilledAreaBounds: () => ({ isValid: () => false }), shouldIncludeEewSWaveBounds: () => true,
        getLayerViewTarget: layer => layer.getBounds?.() ?? { lat: 35, lng: 140 },
        isInEqlistFocusRegion: () => true,
        eewBaseMapDefaultFill: '', getGridNetworkRelation: pane => pane === 'grid',
        statusStore, toRaw, settingsStore: { mainSettings: { defaultZoom: 6 } },
        isValidViewLatLng: { value: false }, isValidUserLatLng: { value: false }, defaultLatLng: [38.1, 104.6],
        mapLoadWatchStops: new Set(), handleKeydown() {},
        onBeforeUnmount: callback => unmount.push(callback), onUnmounted: callback => unmount.push(callback),
    })
    return {
        ...state, map, statusStore, target, calls, events, timers, intervals, frames, document, menuId, isAutoZoom,
        activeEewList, eewBaseGroup, tsunamiBaseGroup, frame, flushTimers,
        advancePollingTime,
        flushUpdate: async () => { await nextTick(); frame() },
        finish: () => flushTimers(250), dispose: () => unmount.forEach(callback => callback()),
        listenerCount: type => listeners.get(type)?.length ?? 0,
    }
}

test('same targets before the first frame and during zoom start only one animation', () => {
    const s = setup()
    s.applyAutoView()
    s.applyAutoView(true)
    s.flushTimers()
    s.applyAutoView(true)
    assert.equal(s.calls.length, 1)
    s.frame()
    assert.equal(s.map._animatingZoom, true)
    s.applyAutoView()
    assert.equal(s.calls.length, 1)
    s.finish()
    assert.equal(s.events.filter(type => type === 'zoomend').length, 1)
    assert.equal(s.map._animatingZoom, false)
})

test('the installed Leaflet reproduces the original bug without the duplicate guard', () => {
    const s = setup()
    s.map.setView(s.target.center, 8, { animate: true })
    s.map.setView(s.target.center, 8, { animate: true })
    s.frame()
    assert.equal(s.map._animatingZoom, false)
})

test('different targets before the first frame are immediately passed to native setView', () => {
    const s = setup()
    s.applyAutoView()
    s.target.center.lat += 2
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
    assert.deepEqual(s.calls[1].center, s.target.center)
    s.applyAutoView(true)
    assert.equal(s.calls.length, 2, 'only an equivalent latest target is suppressed')
})

test('focus waits for the latest S wave draw without delaying size changes or ending the zoom', async () => {
    const s = setup()
    s.setView()
    await s.flushUpdate()
    s.frame()
    const order = []
    s.menuId.value = 'eews'
    s.activeEewList.push({ eqMessage: {}, sWaveFill: { getBounds() { order.push('bounds'); return {} } } })
    s.map.containerWidth = 800
    for(const zoom of [7, 9]) {
        requestMapDraw(s.map, 'wave', () => { order.push('draw'); s.target.zoom = zoom })
        s.setView()
        await s.flushUpdate()
    }
    assert.equal(s.map.cachedWidth, 800)
    assert.deepEqual(order, [])
    assert.equal(s.calls.length, 1)
    assert.equal(s.map._animatingZoom, true)
    s.finish()
    await Promise.resolve()
    assert.deepEqual(order, ['draw'])
    await s.flushUpdate()
    assert.deepEqual(order, ['draw', 'bounds'])
    assert.equal(s.calls.length, 2)
    assert.equal(s.calls[1].zoom, 9)
})

test('forced focus survives ordinary requests during zoom but manual input cancels it', async () => {
    for(const manual of [true, false]) {
        const s = setup()
        s.applyAutoView()
        s.frame()
        s.menuId.value = 'main'
        s.map.layers = [{ options: { pane: 'grid', isGridCanvasLayer: true }, hasGrid: () => true }]
        s.map.containsBounds = true
        s.target.center.lat += 2
        s.setView(true)
        await s.flushUpdate()
        s.setView()
        await s.flushUpdate()
        assert.equal(s.calls.length, 1)
        if(manual) s.handleManual()
        s.finish()
        await Promise.resolve()
        await s.flushUpdate()
        assert.equal(s.calls.length, manual ? 1 : 2)
        s.dispose()
    }
})

test('different pan targets interrupt through native setView while identical targets are skipped', async () => {
    const s = setup({ targetZoom: 6 })
    s.setView()
    await s.flushUpdate()
    s.setView()
    await s.flushUpdate()
    assert.equal(s.calls.length, 1)
    s.target.center.lat += 2
    s.setView()
    await s.flushUpdate()
    assert.equal(s.calls.length, 2)
    assert.equal(s.events.filter(type => type === 'moveend').length, 1, 'native setView stopped the first pan')
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
    s.finish()
    assert.deepEqual(s.map.getCenter(), s.target.center)
})

test('a new target at the current pan position stops the old pan instead of being skipped', () => {
    const s = setup({ targetZoom: 6 })
    s.applyAutoView()
    const oldPan = s.map._panAnim
    s.map.center = { lat: 32.5, lng: 130 }
    s.target.center = { ...s.map.center }
    // Once the old pan stops, the new target requires no pixel movement.
    s.map.zeroPan = true
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
    assert.equal(oldPan._inProgress, false)
    s.flushTimers()
    s.finish()
    assert.deepEqual(s.map.getCenter(), s.target.center, 'the old destination must no longer move the map')
    s.applyAutoView()
    assert.equal(s.calls.length, 2, 'the same view is still skipped after the map stops')
})

test('stable-mode containment does not suppress a changed target while panning or zooming', () => {
    for(const targetZoom of [6, 8]) {
        const s = setup({ targetZoom })
        s.menuId.value = 'main'
        s.map.layers = [{ options: { pane: 'grid', isGridCanvasLayer: true }, hasGrid: () => true }]
        s.applyAutoView()
        s.frame()
        s.map.containsBounds = true
        s.target.center = { lat: 36, lng: 141 }
        s.applyAutoView()
        assert.equal(s.calls.length, 2, 'temporary containment during an animation must not suppress the new target')
        assert.deepEqual(s.calls[1].center, s.target.center)
        s.applyAutoView()
        assert.equal(s.calls.length, 2, 'the in-flight target guard still skips repeated targets')
        s.finish()
        s.flushTimers()
        s.target.center.lat += 2
        s.applyAutoView()
        assert.equal(s.calls.length, 2, 'stable mode still preserves a containing view after animations finish')
    }
})

test('resize moveend does not release duplicate protection during zoom or pan', () => {
    for(const targetZoom of [6, 8]) {
        const s = setup({ targetZoom })
        s.applyAutoView()
        s.map.fire('moveend').fire('resize')
        s.flushTimers()
        s.applyAutoView()
        s.frame()
        s.map.fire('moveend').fire('resize')
        s.flushTimers()
        s.applyAutoView()
        assert.equal(s.calls.length, 1)
    }
})

test('target tolerance and force retain the existing view semantics', () => {
    const s = setup({ targetZoom: 6 })
    s.menuId.value = 'main'
    s.map.layers = [{ options: { pane: 'grid', isGridCanvasLayer: true }, hasGrid: () => true }]
    s.map.containsBounds = true
    s.applyAutoView()
    assert.equal(s.calls.length, 0)
    s.applyAutoView(true)
    s.target.center.lat += 0.5 / 2 ** 6
    s.applyAutoView(true)
    assert.equal(s.calls.length, 1)
    s.target.center.lat += 1 / 2 ** 6
    s.applyAutoView(true)
    assert.equal(s.calls.length, 2)
})

test('completed targets do not block later returns to the same location', () => {
    const s = setup()
    s.applyAutoView()
    s.frame()
    s.finish()
    s.map.center.lat -= 2
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
})

test('manual input preserves native animation and disables deferred automatic requests', async () => {
    const s = setup()
    s.applyAutoView()
    s.frame()
    s.target.center.lat += 2
    s.setView()
    s.handleManual()
    assert.equal(s.map._animatingZoom, true, 'the manual handler does not replace Leaflet interruption behavior')
    await s.flushUpdate()
    s.flushTimers()
    s.finish()
    assert.equal(s.calls.length, 1)
    s.handleHome()
    await s.flushUpdate()
    assert.equal(s.calls.length, 2)
})

test('large jumps, unsupported animations and zero-pixel pans do not leave a permanent guard', () => {
    for(const options of [{ zoom: 2 }, { zoomAnimated: false }, { targetZoom: 6 }]) {
        const s = setup(options)
        s.map.zeroPan = true
        s.applyAutoView()
        s.frame()
        s.flushTimers()
        assert.equal(s.eewBaseGroup.attached, true)
        assert.equal(s.tsunamiBaseGroup.attached, true)
        if(options.zoom === 2) assert.equal(s.calls[0].animate, false)
        s.target.center.lat += 2
        s.applyAutoView()
        assert.equal(s.calls.length, 2)
    }
    const s = setup({ zoom: 4 })
    s.applyAutoView()
    assert.equal(s.calls[0].animate, true)
    s.frame()
    assert.equal(s.map._animatingZoom, true)
})

test('unmount clears the proxied map in the store and preserves a replacement map', () => {
    const current = setup()
    assert.notEqual(current.statusStore.map, current.map)
    assert.equal(toRaw(current.statusStore.map), current.map)
    current.dispose()
    assert.equal(current.statusStore.map, null)

    const previous = setup()
    const replacement = {}
    previous.statusStore.map = replacement
    previous.dispose()
    assert.equal(toRaw(previous.statusStore.map), replacement)
})

test('unmount deactivates displayed history before map removal and releases only its own list', async () => {
    for(const replaced of [false, true]) {
        const s = setup()
        const list = s.statusStore.historyList
        const order = []
        list.push({ deactivate() {
            order.push('deactivate')
            list.splice(list.indexOf(this), 1)
            s.setView()
        } })
        const replacement = reactive([{}])
        if(replaced) s.statusStore.historyList = replacement
        s.map.remove = () => order.push('remove')
        s.dispose()
        await nextTick()
        assert.deepEqual(order, ['deactivate', 'remove'])
        assert.equal(list.length, 0)
        assert.equal(s.statusStore.historyList, replaced ? replacement : null)
        assert.equal(s.frames.size, 0)
    }
})

test('hidden pages and unmount retain deferred-view behavior and clean up task listeners', async () => {
    const s = setup()
    s.document.visibilityState = 'hidden'
    s.setView()
    await s.flushUpdate()
    assert.equal(s.calls.length, 0)
    s.document.visibilityState = 'visible'
    s.handleVisibilityChange()
    await s.flushUpdate()
    assert.equal(s.calls.length, 1)
    s.frame()
    s.finish()
    s.target.center.lat += 2
    s.applyAutoView()
    assert.equal(s.listenerCount('movestart'), 1)
    assert.equal(s.listenerCount('resize'), 1)
    s.setView()
    await nextTick()
    s.dispose()
    assert.equal(s.frames.size, 0)
    assert.equal(s.listenerCount('movestart'), 0)
    assert.equal(s.listenerCount('resize'), 0)
    s.flushTimers()
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
})

test('a newer pan owns the recorded target while an older zoom is still running', () => {
    const s = setup()
    s.applyAutoView()
    s.frame()
    const A = { ...s.target.center }
    s.target.center = { lat: 37, lng: 142 }
    s.applyAutoView()
    s.map.center = { lat: 36, lng: 141 }
    s.applyAutoView()
    assert.equal(s.calls.length, 2, 'duplicate B must not interrupt the newer pan')
    s.target.center = A
    s.applyAutoView()
    assert.equal(s.calls.length, 3, 'A must be submitted because the recorded task is now B')
    assert.equal(s.events.filter(type => type === 'moveend').length, 1, 'native setView stops B')
    s.flushTimers()
    s.applyAutoView()
    assert.equal(s.calls.length, 3, 'the stopped old pan must not clear the new task')
})

test('an older zoom completion does not clear the latest pan task', () => {
    const s = setup()
    s.applyAutoView()
    s.frame()
    s.target.center = { lat: 37, lng: 142 }
    s.applyAutoView()
    s.map.center = { lat: 36, lng: 141 }
    s.map._onZoomTransitionEnd()
    s.flushTimers()
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
    s.finish()
    s.flushTimers()
    s.map.center.lat -= 2
    s.applyAutoView()
    assert.equal(s.calls.length, 3, 'the task is cleared when its own pan completes')
})

test('synchronous completion and failed submissions do not retain obsolete tasks', () => {
    const s = setup({ zoomAnimated: false })
    s.applyAutoView()
    s.map.center.lat -= 2
    s.applyAutoView()
    assert.equal(s.calls.length, 2)
    const submit = s.map.setView
    s.map.setView = () => { throw new Error('submission failed') }
    s.target.center.lat += 2
    assert.throws(() => s.applyAutoView(), /submission failed/)
    s.map.setView = submit
    s.applyAutoView()
    assert.equal(s.calls.length, 3)
})

test('focus waits for Vue layout updates and first fits the expanded drawer size', async () => {
    const s = setup()
    const menu = ref('main')
    let fits = 0
    s.map._getBoundsCenterZoom = () => {
        fits++
        return { center: { ...s.target.center }, zoom: s.map.cachedWidth === 1200 ? 8 : 7 }
    }
    const stop = watch(menu, () => {
        s.map.containerWidth = 800
        s.requestMapUpdate()
        s.setView(true)
    }, { flush: 'post' })
    try {
        // A report requests focus before its temporary-focus menu has rendered.
        s.setView()
        menu.value = 'eqlists'
        assert.equal(fits, 0)
        await nextTick()
        assert.equal(s.map.containerWidth, 800)
        assert.equal(s.map.cachedWidth, 1200)
        assert.equal(fits, 0, 'nextTick only schedules the frame')
        assert.equal(s.frames.size, 1, 'all report and layout requests share one frame')
        s.frame()
        assert.equal(fits, 1)
        assert.equal(s.calls.length, 1)
        assert.equal(s.calls[0].zoom, 7, 'the first submission already uses the new size')
        s.frame()
        s.finish()
        s.setView()
        await s.flushUpdate()
        assert.equal(s.calls.length, 1, 'the next poll has no correction to animate')
    }
    finally { stop(); s.dispose() }
})

test('requests use the latest target and merge force until the scheduled frame', async () => {
    const s = setup({ targetZoom: 6 })
    s.menuId.value = 'main'
    s.map.layers = [{ options: { pane: 'grid', isGridCanvasLayer: true }, hasGrid: () => true }]
    s.map.containsBounds = true
    s.setView()
    await nextTick()
    s.setView(true)
    s.requestMapUpdate()
    s.setView()
    s.target.center = { lat: 37, lng: 142 }
    assert.equal(s.calls.length, 0)
    assert.equal(s.frames.size, 1)
    s.frame()
    assert.equal(s.calls.length, 1, 'force survives ordinary and size-only requests')
    assert.deepEqual(s.calls[0].center, s.target.center)
    assert.equal(s.events.filter(event => event === 'invalidateSize').length, 1)
})

test('a request after a flush schedules a new update', async () => {
    const s = setup({ targetZoom: 6 })
    s.setView()
    await s.flushUpdate()
    s.target.center.lat += 2
    s.setView()
    assert.equal(s.calls.length, 1)
    await s.flushUpdate()
    assert.equal(s.calls.length, 2)
    assert.deepEqual(s.calls[1].center, s.target.center)
})

test('active focus requests restart the one-second polling delay from the latest request', async () => {
    const s = setup({ targetZoom: 6 })
    const updates = () => s.events.filter(event => event === 'invalidateSize').length
    s.advancePollingTime(900)
    s.setView()
    await s.flushUpdate()
    assert.equal(updates(), 1)
    s.advancePollingTime(500)
    await s.flushUpdate()
    assert.equal(updates(), 1, 'the original polling deadline must be canceled')
    s.setView(true)
    await s.flushUpdate()
    assert.equal(updates(), 2)
    s.advancePollingTime(999)
    await s.flushUpdate()
    assert.equal(updates(), 2, 'another active request postpones polling for a full second')
    const intervalId = [...s.intervals.keys()][0]
    s.advancePollingTime(1)
    await s.flushUpdate()
    assert.equal(updates(), 3)
    assert.deepEqual([...s.intervals.keys()], [intervalId], 'a poll must not recreate its own interval')
    s.advancePollingTime(1000)
    await s.flushUpdate()
    assert.equal(updates(), 4, 'polling continues every second after resuming')
    s.dispose()
})

test('direct focus requests postpone polling while size-only updates preserve its cadence', async () => {
    const s = setup({ targetZoom: 6 })
    const updates = () => s.events.filter(event => event === 'invalidateSize').length
    s.advancePollingTime(400)
    s.requestMapUpdate({ focus: true })
    await s.flushUpdate()
    s.advancePollingTime(500)
    s.requestMapUpdate()
    await s.flushUpdate()
    assert.equal(updates(), 2)
    s.advancePollingTime(499)
    await s.flushUpdate()
    assert.equal(updates(), 2)
    s.advancePollingTime(1)
    await s.flushUpdate()
    assert.equal(updates(), 3, 'poll one second after focus, not one second after resizing')
    s.dispose()
})

test('manual mode and unmount stop polling without active requests restarting it', async () => {
    const s = setup({ targetZoom: 6 })
    s.handleManual()
    await nextTick()
    assert.equal(s.intervals.size, 0)
    s.setView()
    await s.flushUpdate()
    assert.equal(s.intervals.size, 0)
    assert.equal(s.calls.length, 0)
    s.advancePollingTime(2000)
    await s.flushUpdate()
    assert.equal(s.calls.length, 0)
    s.handleHome()
    await s.flushUpdate()
    assert.equal(s.intervals.size, 1)
    const updates = s.events.filter(event => event === 'invalidateSize').length
    s.advancePollingTime(999)
    await s.flushUpdate()
    assert.equal(s.events.filter(event => event === 'invalidateSize').length, updates)
    s.advancePollingTime(1)
    await s.flushUpdate()
    assert.equal(s.events.filter(event => event === 'invalidateSize').length, updates + 1)
    s.dispose()
    assert.equal(s.intervals.size, 0)
    s.setView()
    s.advancePollingTime(2000)
    await s.flushUpdate()
    assert.equal(s.intervals.size, 0)
    assert.equal(s.frames.size, 0)
})

test('size-only updates never focus, including with automatic focus enabled', async () => {
    for(const auto of [true, false]) {
        const s = setup()
        s.isAutoZoom.value = auto
        s.map.containerWidth = 800
        s.requestMapUpdate({ force: true })
        await s.flushUpdate()
        assert.equal(s.map.cachedWidth, 800)
        assert.equal(s.calls.length, 0)
        assert.equal(s.frames.size, 0, 'size updates do not request another focus')
    }
})

test('viewport resizing preserves map position before any focus animation', async () => {
    const start = leaflet.indexOf('\tinvalidateSize: function')
    const resizeSource = leaflet.slice(leaflet.indexOf('function', start), leaflet.indexOf('\n\t}', start) + 3)
    class Point {
        constructor(x, y) { this.x = x; this.y = y }
        divideBy(value) { return new Point(this.x / value, this.y / value) }
        round() { return new Point(Math.round(this.x), Math.round(this.y)) }
        subtract(other) { return new Point(this.x - other.x, this.y - other.y) }
    }
    for(const open of [true, false]) for(const auto of [true, false]) {
        const s = setup({ targetZoom: 6 })
        s.isAutoZoom.value = auto
        const shifts = []
        s.map.containerWidth = s.map.cachedWidth = open ? 1200 : 800
        s.map.getSize = function() {
            if(this._sizeChanged) {
                this.cachedWidth = this.containerWidth
                this._sizeChanged = false
            }
            return new Point(this.cachedWidth, 800)
        }
        s.map._rawPanBy = offset => shifts.push(offset.x)
        s.map.invalidateSize = evaluate(`return (${resizeSource})`, { Util: { extend: Object.assign } })
        const menuId = ref('eqlists')
        const settingsStore = reactive({ mainSettings: { hideDrawer: open } })
        const stop = evaluate('return ' + section('    watch([menuId,', '    watch(defaultMenuId,'), {
            watch, menuId, isDrawerOpen: computed(() => !settingsStore.mainSettings.hideDrawer),
            isAutoZoom: s.isAutoZoom, requestMapUpdate: s.requestMapUpdate,
        })
        try {
            settingsStore.mainSettings.hideDrawer = !open
            s.map.containerWidth = open ? 800 : 1200
            await nextTick()
            await s.flushUpdate()
            assert.equal(s.map.cachedWidth, open ? 800 : 1200)
            assert.deepEqual(shifts, [], 'Leaflet must not apply an instant half-width pan')
            assert.equal(s.events.includes('resize'), true, 'layers still receive the size change')
            assert.equal(s.calls.length, auto ? 1 : 0, 'auto focus starts without waiting for the poll')
            if(auto) assert.equal(s.calls[0].animate, true)
        }
        finally { stop(); s.dispose() }
    }
})

test('menu activity shares a 100ms throttle and only runs outside the default menu', async () => {
    const scope = effectScope()
    const document = new EventTarget()
    const types = ['pointermove', 'pointerdown', 'touchmove', 'wheel', 'keydown', 'input']
    const menuId = ref('main'), defaultMenuId = ref('main'), isAutoZoom = ref(false)
    const statusStore = { showStatusPanel: true }
    const timers = new Map(), updates = []
    let now = 0
    scope.run(() => evaluate(section('    const activityEvents =', '    watch(menuId,'), {
        document, watchEffect, menuId, defaultMenuId, isAutoZoom, statusStore,
        performance: { now: () => now },
        setTimeout(fn, delay) { timers.set(fn, now + delay); return fn },
        clearTimeout: fn => timers.delete(fn),
        requestMapUpdate: update => updates.push(update),
    }))
    const checkInactive = () => {
        assert.equal(timers.size, 0)
        for(const type of types) assert.equal(getEventListeners(document, type).length, 0)
    }
    checkInactive()
    menuId.value = 'settings'
    await nextTick()
    assert.deepEqual([...timers.values()], [60000])
    now = 10
    for(const type of types) {
        assert.equal(getEventListeners(document, type).length, 1)
        const deadline = now + 60000
        document.dispatchEvent(new Event(type))
        assert.deepEqual([...timers.values()], [deadline])
        now += 99
        document.dispatchEvent(new Event('input'))
        assert.deepEqual([...timers.values()], [deadline])
        now++
    }
    assert.equal(isAutoZoom.value, false)
    now = [...timers.values()][0]
    const [expire] = timers.keys()
    expire()
    await nextTick()
    assert.equal(menuId.value, 'main')
    assert.equal(statusStore.showStatusPanel, false)
    assert.deepEqual(updates, [{ focus: false }])
    checkInactive()

    menuId.value = 'eews'
    await nextTick()
    document.dispatchEvent(new Event('wheel'))
    now += 20
    menuId.value = 'main'
    await nextTick()
    checkInactive()
    now += 20
    menuId.value = 'settings'
    await nextTick()
    assert.deepEqual([...timers.values()], [now + 60000])
    scope.stop()
    checkInactive()
})

test('drawer content survives closing and follows the latest open menu on reversal', async () => {
    const scope = effectScope()
    const menuId = ref('settings')
    const settingsStore = reactive({ mainSettings: { hideDrawer: false } })
    const state = scope.run(() => evaluate(section('const drawerWidth =', 'let autoZoomTimer') +
        '\nreturn { isDrawerOpen, drawerMenuId };', { computed, ref, watch, menuId, settingsStore }))
    try {
        assert.equal(state.isDrawerOpen.value, true)
        assert.equal(state.drawerMenuId.value, 'settings')
        menuId.value = 'main'
        await nextTick()
        assert.equal(state.isDrawerOpen.value, false)
        assert.equal(state.drawerMenuId.value, 'settings', 'the closing panel must not become empty')
        menuId.value = 'eqlists'
        await nextTick()
        assert.equal(state.isDrawerOpen.value, true)
        assert.equal(state.drawerMenuId.value, 'eqlists')
        settingsStore.mainSettings.hideDrawer = true
        await nextTick()
        assert.equal(state.isDrawerOpen.value, false)
        assert.equal(state.drawerMenuId.value, 'eqlists')
        menuId.value = 'settings'
        await nextTick()
        assert.equal(state.isDrawerOpen.value, true, 'the list preference does not hide settings')
        assert.equal(state.drawerMenuId.value, 'settings')
    }
    finally { scope.stop() }
})

test('manual input cancels pending focus and force but retains layout updates', async () => {
    const s = setup({ targetZoom: 6 })
    s.menuId.value = 'main'
    s.map.layers = [{ options: { pane: 'grid', isGridCanvasLayer: true }, hasGrid: () => true }]
    s.map.containsBounds = true
    s.setView(true)
    await nextTick()
    s.handleManual()
    s.map.containerWidth = 800
    s.requestMapUpdate()
    s.isAutoZoom.value = true
    s.setView()
    s.frame()
    assert.equal(s.map.cachedWidth, 800)
    assert.equal(s.calls.length, 0, 'the canceled force must not leak into a later request')
})

test('hidden requests survive both nextTick and RAF visibility changes', async () => {
    for(const stage of ['request', 'nextTick', 'frame']) {
        const s = setup()
        if(stage === 'request') s.document.visibilityState = 'hidden'
        s.setView(true)
        if(stage === 'frame') await nextTick()
        s.document.visibilityState = 'hidden'
        await s.flushUpdate()
        assert.equal(s.events.includes('invalidateSize'), false)
        assert.equal(s.calls.length, 0)
        s.target.center.lat += 2
        s.document.visibilityState = 'visible'
        s.handleVisibilityChange()
        await s.flushUpdate()
        assert.equal(s.calls.length, 1)
        assert.deepEqual(s.calls[0].center, s.target.center)
        s.dispose()
    }
})

test('unmount cancels updates before nextTick and after RAF scheduling', async () => {
    for(const scheduled of [false, true]) {
        const s = setup()
        s.setView()
        if(scheduled) await nextTick()
        s.dispose()
        await s.flushUpdate()
        assert.equal(s.frames.size, 0)
        assert.equal(s.events.includes('invalidateSize'), false)
        assert.equal(s.calls.length, 0)
    }
})
