import { toRaw } from 'vue'

const zoomStates = new WeakMap()

export const initMapZoom = (map, onAfterZoom) => {
    const target = toRaw(map)
    if(zoomStates.has(target)) return
    const pendingDraws = new Map()
    let flushScheduled = false
    const canFlush = () => zoomStates.get(target) === state && !state.zooming && !flushScheduled
    const flush = () => {
        flushScheduled = false
        for(const [key, draw] of pendingDraws) {
            if(!canFlush()) return
            pendingDraws.delete(key)
            try {
                draw(true)
            } catch(error) {
                console.error('Failed to redraw map layer', error)
            }
        }
        if(canFlush()) onAfterZoom?.()
    }
    const state = {
        zooming: false,
        pendingDraws,
        onStart() {
            state.zooming = true
        },
        onEnd() {
            // Synchronous viewreset handlers already need the final zoom.
            state.zooming = false
            // Let Leaflet finish projecting paths and updating renderers on zoomend/moveend.
            if(flushScheduled) return
            flushScheduled = true
            queueMicrotask(flush)
        }
    }
    zoomStates.set(target, state)
    target.on('zoomstart', state.onStart)
    target.on('zoomend', state.onEnd)
}

export const isMapZooming = map => zoomStates.get(toRaw(map))?.zooming ?? false

// draw(deferred) runs synchronously outside a zoom. During a zoom only the latest draw per key survives.
export const requestMapDraw = (map, key, draw) => {
    const state = zoomStates.get(toRaw(map))
    if(!state) return
    if(state.zooming) {
        state.pendingDraws.set(key, draw)
        return
    }
    state.pendingDraws.delete(key)
    draw(false)
}

export const cancelMapDraw = (map, key) => {
    zoomStates.get(toRaw(map))?.pendingDraws.delete(key)
}

export const destroyMapZoom = map => {
    const target = toRaw(map)
    const state = zoomStates.get(target)
    if(!state) return
    target.off('zoomstart', state.onStart)
    target.off('zoomend', state.onEnd)
    state.pendingDraws.clear()
    zoomStates.delete(target)
}
