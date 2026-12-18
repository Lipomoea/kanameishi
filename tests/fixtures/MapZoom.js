import { initMapZoom } from '../../src/features/map/MapZoomController.js'

export const createZoomMap = (onAfterZoom) => {
    const listeners = new Map()
    const map = {
        on(types, callback, context) {
            for(const type of types.split(' ')) {
                if(!listeners.has(type)) listeners.set(type, new Map())
                listeners.get(type).set(callback, context)
            }
            return this
        },
        off(types, callback) {
            for(const type of types.split(' ')) listeners.get(type)?.delete(callback)
            return this
        },
        fire(type, data = {}) {
            for(const [callback, context] of [...(listeners.get(type) ?? [])]) callback.call(context, data)
            return this
        },
        listenerCount: type => listeners.get(type)?.size ?? 0,
    }
    initMapZoom(map, onAfterZoom)
    return map
}

export const createInferenceLayers = () => {
    const markers = []
    const L = {
        icon: options => options,
        layerGroup: () => ({ addTo() { return this }, clearLayers() { markers.length = 0 }, remove() {} }),
        marker: latLng => ({ addTo() { markers.push(latLng); return this } }),
    }
    return { L, markers }
}
