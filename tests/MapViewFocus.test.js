import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const withoutImports = source => source.replace(/^import[^\n]*\n/gm, '').replace(/^export /gm, '')
const evaluate = (source, dependencies) => new Function(...Object.keys(dependencies), source)(...Object.values(dependencies))
// Use Leaflet's actual geometry without loading its browser/DOM integration.
const L = evaluate(
    withoutImports(read('node_modules/leaflet/src/geo/LatLng.js')) +
    withoutImports(read('node_modules/leaflet/src/geo/LatLngBounds.js')) +
    '\nreturn { latLng: toLatLng, latLngBounds: toLatLngBounds };',
    { Util: { isArray: Array.isArray } },
)
const boundsHelpers = evaluate(withoutImports(read('src/features/map/MapViewBounds.js')) +
    '\nreturn { getLayerViewTarget, collectFilledAreaBounds, collectStrokedAreaBounds };', { L })
const networkHelpers = evaluate(withoutImports(read('src/features/eew/EewNetworkRelations.js')) +
    '\nreturn { getGridNetworkRelation, shouldIncludeEewSWaveBounds };', {})
const component = read('src/components/MainMapComponent.vue')
const focusSource = component.slice(component.indexOf('const collectViewFocusTargets ='), component.indexOf('const smartSetView ='))

const marker = (pane, coordinates) => ({ options: { pane }, getLatLng: () => L.latLng(coordinates) })
const area = (corners, options = {}) => ({ options, getBounds: () => L.latLngBounds(corners) })
const group = (...layers) => ({
    eachLayer: callback => layers.forEach(callback),
    getBounds: () => layers.reduce((bounds, layer) => bounds.extend(layer.getBounds()), L.latLngBounds([])),
})
const earthquake = (source, hypoLatLng, isValidHypo = true) => ({ eqMessage: { source }, hypoLatLng, isValidHypo })
const intensity = () => area([[34, 135], [35, 136]], { fillColor: 'red' })
const warning = () => area([[30, 130], [32, 132]], { color: 'red' })
const inactiveCoast = () => area([[20, 120], [45, 145]], { color: 'default' })
const grid = (pane = 'taiwanGridPane', hasGrid = true) => ({
    ...area([[23, 121], [24, 122]], { pane, isGridCanvasLayer: true, opacity: 0 }),
    hasGrid: () => hasGrid,
})

const setup = ({ menu = 'eqlists', temporary = '', history = [], earthquakes = [], eews = [], layers = [],
    active = {}, messages = {}, filled = group(), jp = group(), cn = group() } = {}) => {
    let fittedBounds, appliedView
    const map = {
        eachLayer: callback => layers.forEach(callback),
        _getBoundsCenterZoom(bounds) {
            fittedBounds = bounds
            return { center: bounds.getCenter(), zoom: 8 }
        },
        getCenter: () => ({ lat: -80, lng: -170 }), getZoom: () => 6,
        getBounds: () => ({ contains: () => false }),
    }
    const state = evaluate(focusSource + '\nreturn { collectViewFocusTargets, setView };', {
        L, ...boundsHelpers, ...networkHelpers, map,
        menuId: { value: menu }, tempEqlists: { value: temporary }, historyList: history,
        activeEqlistList: { value: earthquakes }, activeEewList: eews,
        statusStore: { isActive: active, tsunamiMessage: {
            jmaTsunami: { status: 1 }, nmefcTsunami: { status: 1 }, ...messages,
        } },
        eewBaseGroup: filled, eewBaseMapDefaultFill: 'default',
        jpTsunamiBaseMap: jp, cnTsunamiBaseMap: cn, tsunamiBaseMapDefaultStroke: 'default',
        document: { visibilityState: 'visible' }, isDisposed: false,
        settingsStore: { mainSettings: { defaultZoom: 6 } },
        isValidViewLatLng: { value: false }, isValidUserLatLng: { value: false }, defaultLatLng: [38.1, 104.6],
        viewTask: null, isSameView: () => false,
        applyMapView: (center, zoom) => { appliedView = { center, zoom } },
    })
    const selection = state.collectViewFocusTargets()
    state.setView()
    return { ...selection, fittedBounds, appliedView }
}
const assertBounds = (result, corners) => {
    assert.ok(result.fittedBounds, 'setView should fit the selected targets')
    assert.ok(result.fittedBounds.equals(L.latLngBounds(corners)), result.fittedBounds.toBBoxString())
}
const assertDefault = result => {
    assert.equal(result.focusTargets.length, 0)
    assert.equal(result.fittedBounds, undefined)
    assert.deepEqual(result.appliedView, { center: { lat: 38.1, lng: 104.6 }, zoom: 6 })
}

test('temporary earthquake focus selects its source and colored regions only', () => {
    assertBounds(setup({
        temporary: 'jmaEqlist',
        earthquakes: [earthquake('jmaEqlist', [36, 137]), earthquake('usgsEqlist', [-30, -70])],
        active: { jmaTsunami: true }, jp: group(warning()),
        layers: [marker('eqlistMarkerPane', [40, 100]), marker('eewMarkerPane', [10, 110])],
        filled: group(group(intensity()), area([[-80, -170], [80, 170]], { fillColor: 'default' })),
    }), [[34, 135], [36, 137]])
    assertDefault(setup({ temporary: 'jmaEqlist', earthquakes: [earthquake('usgsEqlist', [10, 100])],
        filled: group(intensity()) }))
})

test('temporary tsunami focus isolates each source and uses the full coast only for clearance', () => {
    for(const source of ['jmaTsunami', 'nmefcTsunami']) {
        const coastKey = source === 'jmaTsunami' ? 'jp' : 'cn'
        const options = {
            temporary: source, active: { jmaTsunami: true, nmefcTsunami: true },
            jp: group(area([[-60, -80], [-50, -70]], { color: 'red' })),
            cn: group(area([[-60, -80], [-50, -70]], { color: 'red' })),
            earthquakes: [earthquake('jmaEqlist', [40, 140])], filled: group(intensity()),
        }
        assertBounds(setup({ ...options, [coastKey]: group(inactiveCoast(), warning()) }), [[30, 130], [32, 132]])
        assertBounds(setup({ ...options, [coastKey]: group(inactiveCoast()), active: {},
            messages: { [source]: { status: 0 } } }), [[20, 120], [45, 145]])
        assertDefault(setup({ ...options, [coastKey]: group(inactiveCoast()) }))
        assertDefault(setup({ ...options, [coastKey]: null, messages: { [source]: { status: 0 } } }))
    }
})

test('history selection overrides pending temporary focus and includes stations and colored areas', () => {
    assertBounds(setup({
        history: [{}], temporary: 'jmaTsunami', active: { jmaTsunami: true }, jp: group(warning()),
        earthquakes: [earthquake('usgsEqlist', [-30, -70])], filled: group(intensity()),
        layers: [marker('historyMarkerPane', [36, 137]), marker('intReportStationPane-1', [37, 138]),
            marker('eqlistMarkerPane', [-40, -80]), marker('eewMarkerPane', [10, 100])],
    }), [[34, 135], [37, 138]])
})

test('history without usable geometry uses the default view despite other active events', () => {
    assertDefault(setup({
        history: [{}], temporary: 'jmaTsunami', active: { jmaTsunami: true }, jp: group(warning()),
        earthquakes: [earthquake('usgsEqlist', [30, 120])],
        layers: [area([], { pane: 'historyMarkerPane' }), marker('eqlistMarkerPane', [35, 135])],
    }))
})

test('active eqlists and both tsunamis share the view without inactive events or EEWs', () => {
    assertBounds(setup({
        earthquakes: [earthquake('jmaEqlist', [36, 137]), earthquake('usgsEqlist', [NaN, 100])],
        active: { jmaTsunami: true, nmefcTsunami: true }, jp: group(warning(), inactiveCoast()),
        cn: group(area([[22, 118], [24, 120]], { color: 'orange' })), filled: group(intensity()),
        layers: [marker('eqlistMarkerPane', [-40, -80]), marker('eewMarkerPane', [10, 100])],
    }), [[22, 118], [36, 137]])
})

test('active events without usable geometry do not select inactive eqlists', () => {
    const layers = [marker('eqlistMarkerPane', [35, 135])]
    assertDefault(setup({ earthquakes: [earthquake('jmaEqlist', [0, 0], false)], layers }))
    assertDefault(setup({ active: { nmefcTsunami: true }, cn: null, layers }))
    assertBounds(setup({ active: { jmaTsunami: true }, jp: group(warning()), layers,
        filled: group(intensity()) }), [[30, 130], [32, 132]])
})

test('inactive eqlists preserve both inclusive regional boxes and exclude outside candidates', () => {
    for(const coordinates of [[18, 73], [54, 149], [3, 107], [18, 120]]) {
        assertBounds(setup({ layers: [marker('eqlistMarkerPane', coordinates),
            marker('eqlistMarkerPane', [-40, -80])] }), [coordinates, coordinates])
    }
    assertBounds(setup({ layers: [marker('eqlistMarkerPane', [-40, -80])], filled: group(intensity()) }),
        [[34, 135], [35, 136]])
    assertBounds(setup({ layers: [marker('eqlistMarkerPane', [-40, -80]),
        marker('eqlistMarkerPane', [55, 150])] }), [[-40, -80], [55, 150]])
    assertDefault(setup())
})

test('EEW view includes inferred markers, hidden grids and eligible S waves across sources', () => {
    const eews = [
        { eqMessage: { source: 'jmaEew' }, sWaveFill: area([[34, 138], [38, 142]]) },
        { eqMessage: { source: 'cwaEew' }, sWaveFill: area([[-40, -80], [50, 160]]) },
    ]
    for(const menu of ['eews', 'main', 'settings']) {
        const result = setup({ menu, temporary: 'jmaTsunami', history: [{}], eews,
            active: { palertNet: true, jmaTsunami: true }, jp: group(inactiveCoast(), warning()),
            earthquakes: [earthquake('usgsEqlist', [-30, -70])], filled: group(intensity()),
            layers: [marker('eewMarkerPane', [25, 121]), grid(), grid('niedGridPane', false),
                marker('historyMarkerPane', [-40, -80]), marker('eqlistMarkerPane', [55, 150])],
        })
        assertBounds(result, [[23, 121], [38, 142]])
        assert.equal(result.stableMode, true)
    }
})

test('EEW menu never selects ordinary earthquakes or tsunamis', () => {
    assertDefault(setup({ menu: 'eews', temporary: 'jmaTsunami',
        active: { jmaTsunami: true }, jp: group(warning()),
        earthquakes: [earthquake('jmaEqlist', [36, 137])], filled: group(intensity()),
    }))
})

test('main and settings select active epicenters and tsunami coasts when there are no EEW targets', () => {
    for(const menu of ['main', 'settings']) {
        const options = { menu, temporary: 'jmaTsunami', history: [{}],
            active: { jmaTsunami: true }, jp: group(warning()),
            earthquakes: [earthquake('jmaEqlist', [36, 137])],
            filled: group(area([[-40, -80], [50, 160]], { fillColor: 'red' })),
            layers: [marker('historyMarkerPane', [-40, -80]), marker('eqlistMarkerPane', [55, 150])],
        }
        assertBounds(setup(options), [[30, 130], [36, 137]])
        assertDefault(setup({ ...options, active: {}, earthquakes: [] }))
    }
})

test('layer targets reject empty geometry and nonfinite coordinates while accepting zero', () => {
    const { getLayerViewTarget } = boundsHelpers
    assert.equal(getLayerViewTarget(undefined), null)
    assert.equal(getLayerViewTarget(area([])), null)
    assert.equal(getLayerViewTarget({ getLatLng: () => ({ lat: NaN, lng: 1 }) }), null)
    assert.equal(getLayerViewTarget({ getLatLng: () => ({ lat: 1, lng: Infinity }) }), null)
    assert.deepEqual(getLayerViewTarget(marker('eqlistMarkerPane', [0, 0])), L.latLng(0, 0))
})
