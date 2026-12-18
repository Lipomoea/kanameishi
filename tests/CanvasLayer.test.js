import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { isMapZooming } from '../src/features/map/MapZoomController.js'
import { createZoomMap } from './fixtures/MapZoom.js'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const withoutImports = source => source.replace(/^import[^\n]*\n/gm, '').replace(/^export /gm, '')
const evaluate = (source, dependencies) => new Function(...Object.keys(dependencies), source)(...Object.values(dependencies))
// Use Leaflet's projection and coordinate conversions; no browser is needed to verify alignment.
const geometry = [
    'geometry/Point', 'geometry/Bounds', 'geo/LatLng', 'geo/LatLngBounds',
    'geometry/Transformation', 'geo/crs/CRS', 'geo/projection/Projection.SphericalMercator',
    'geo/crs/CRS.Earth', 'geo/crs/CRS.EPSG3857',
].map(path => withoutImports(read(`node_modules/leaflet/src/${path}.js`))).join('\n')
const L = evaluate(geometry + '\nreturn { point: toPoint, latLng: toLatLng, EPSG3857 };', {
    isArray: Array.isArray,
    Util: { extend: Object.assign, isArray: Array.isArray },
})
const mapSource = read('node_modules/leaflet/src/map/Map.js')
const mapMethods = Object.fromEntries([
    'getZoomScale', 'project', 'unproject', 'layerPointToLatLng', 'containerPointToLatLng',
    'containerPointToLayerPoint', '_getNewPixelOrigin', '_latLngToNewLayerPoint',
].map(name => {
    const start = mapSource.indexOf('\t' + name + ': function')
    assert.notEqual(start, -1)
    const source = mapSource.slice(mapSource.indexOf('function', start), mapSource.indexOf('\n\t},', start) + 3)
    return [name, evaluate('return ' + source, { toPoint: L.point, toLatLng: L.latLng })]
}))

const setup = () => {
    let id = 0
    const frames = new Map(), transforms = []
    const CanvasLayer = evaluate(withoutImports(read('src/classes/CanvasLayer.js')) + '\nreturn CanvasLayer;', {
        isMapZooming,
        L: {
            ...L, Layer: class {},
            DomUtil: {
                setPosition() {},
                setTransform(canvas, offset, scale) { transforms.push({ offset, scale }) },
            },
        },
        requestAnimationFrame: callback => { frames.set(++id, callback); return id },
        cancelAnimationFrame: id => frames.delete(id),
        window: { devicePixelRatio: 1 },
    })
    const map = Object.assign(createZoomMap(), {
        ...mapMethods,
        options: { crs: L.EPSG3857 },
        _zoom: 6,
        panePosition: L.point(0, 0),
        getSize: () => L.point(1200, 800),
        getZoom() { return this._zoom },
        getPixelOrigin() { return this.pixelOrigin },
        _getMapPanePos() { return this.panePosition },
        getCenter() { return this.center },
        setLogicalView(center, zoom) {
            this.center = center
            this._zoom = zoom
            this.pixelOrigin = this._getNewPixelOrigin(center, zoom)
        },
    })
    map.setLogicalView(L.latLng(35, 137), 6)
    const layer = new CanvasLayer()
    layer.createCanvas = () => {
        layer.canvas = { style: {}, clientWidth: 1200, remove() {} }
        layer.context = { setTransform() {}, clearRect() {} }
    }
    const attach = () => layer.onAdd(map)
    attach()
    const frame = () => {
        const callbacks = [...frames.values()]
        frames.clear()
        callbacks.forEach(callback => callback())
    }
    // Geographic control points corresponding to known pixels in the drawn canvas.
    const controlPoints = () => [L.point(200, 250), L.point(700, 500)].map(pixel => ({
        pixel,
        latLng: map.layerPointToLatLng(layer.topLeft.add(pixel)),
    }))
    const assertAlignment = (points, target) => {
        const { offset, scale } = transforms.at(-1)
        for(const { pixel, latLng } of points) {
            const actual = pixel.multiplyBy(scale).add(offset)
            const expected = map._latLngToNewLayerPoint(latLng, target.zoom, target.center)
            assert.ok(actual.distanceTo(expected) < 1e-7,
                `drawn point must reach its projected target: error ${actual.distanceTo(expected)}px`)
        }
    }
    return { layer, map, transforms, frame, attach, controlPoints, assertAlignment }
}

test('zoom 2 canvas stays aligned across viewport heights and pans', () => {
    for(const height of [700, 800, 900, 1000, 1400]) {
        for(const panePosition of [[0, 0], [-80, 30]]) {
            const s = setup()
            s.map.getSize = () => L.point(1600, height)
            s.map.panePosition = L.point(panePosition)
            s.map.setLogicalView(L.latLng(38.1, 104.6), 2)
            s.layer.performReset()
            // Stations remain inside Mercator bounds even when the canvas top-left is outside.
            const points = [[25, 121], [35, 137], [37, 128]].map(coords => {
                const latLng = L.latLng(coords)
                const pixel = s.map.project(latLng, 2).subtract(s.map.getPixelOrigin()).subtract(s.layer.topLeft)
                return { pixel, latLng }
            })
            for(const [lat, lng, zoom] of [[38.1, 104.6, 3], [39, 105, 4]]) {
                const target = { center: L.latLng(lat, lng), zoom }
                s.map.fire('zoomstart')
                s.layer.animateZoom(target)
                s.assertAlignment(points, target)
                s.map.setLogicalView(target.center, target.zoom)
            }
        }
    }
})

test('consecutive zoom callbacks retain the drawn basis as map center and zoom advance', () => {
    const s = setup()
    s.layer.performReset()
    const points = s.controlPoints()
    for(const [lat, lng, zoom] of [[35.2, 137.5, 7], [36, 138, 8], [34, 136, 5]]) {
        const target = { center: L.latLng(lat, lng), zoom }
        s.map.fire('zoomstart')
        s.layer.animateZoom(target)
        s.assertAlignment(points, target)
        // Leaflet updates logical state after zoomanim, before the next queued callback.
        s.map.setLogicalView(target.center, target.zoom)
        assert.equal(s.layer.prepareDraw(), null)
    }
})

test('completed redraws refresh the basis, including after a pan and a data-only redraw', () => {
    const s = setup()
    s.layer.performReset()
    const first = { center: L.latLng(36, 138), zoom: 7 }
    s.map.fire('zoomstart')
    s.layer.animateZoom(first)
    s.map.setLogicalView(first.center, first.zoom)
    s.map.fire('zoomend')
    s.frame()

    s.map.panePosition = L.point(-80, 30)
    // A data redraw can occur before the canvas is repositioned after a pan.
    s.layer.redraw(true)
    let points = s.controlPoints()
    const second = { center: L.latLng(34, 135), zoom: 8 }
    s.map.fire('zoomstart')
    s.layer.animateZoom(second)
    s.assertAlignment(points, second)
    s.map.setLogicalView(second.center, second.zoom)
    s.map.fire('zoomend')
    s.frame()

    s.map.panePosition = L.point(-120, 50)
    s.layer.performReset()
    points = s.controlPoints()
    const third = { center: L.latLng(35, 136), zoom: 6 }
    s.map.fire('zoomstart')
    s.layer.animateZoom(third)
    s.assertAlignment(points, third)
})

test('pinch transforms the last draw and viewreset repaints synchronously at the final zoom', () => {
    const s = setup()
    s.frame()
    const points = s.controlPoints()
    const target = { center: L.latLng(36, 138), zoom: 6.5 }
    s.layer.redraw()
    s.map.fire('zoomstart')
    s.map.setLogicalView(target.center, target.zoom)
    s.map.fire('zoom', { pinch: true })
    s.assertAlignment(points, target)
    s.frame()
    assert.equal(s.layer.renderZoom, 6, 'an earlier RAF cannot paint at a fractional zoom')
    s.layer.onRemove()
    s.attach()
    s.frame()
    assert.equal(s.layer.renderZoom, null, 'a new canvas shares the active zoom')
    s.map.setLogicalView(target.center, 7)
    s.map.fire('zoomend').fire('moveend').fire('viewreset')
    assert.equal(s.layer.renderZoom, 7)
})

test('an empty or reattached canvas waits for its first draw before transforming', () => {
    const s = setup()
    const target = { center: L.latLng(36, 138), zoom: 8 }
    s.layer.animateZoom(target)
    assert.equal(s.transforms.length, 0)
    s.layer.performReset()
    s.layer.animateZoom(target)
    assert.equal(s.transforms.length, 1)

    s.layer.onRemove()
    s.attach()
    s.layer.animateZoom(target)
    assert.equal(s.transforms.length, 1, 'do not reuse the removed canvas basis')
    s.layer.performReset()
    const points = s.controlPoints()
    s.layer.animateZoom(target)
    assert.equal(s.transforms.length, 2)
    s.assertAlignment(points, target)
})
