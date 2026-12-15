import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createPinia, defineStore } from 'pinia'
import * as dataSources from '../src/utils/DataSources.js'
import * as settingsRestore from '../src/utils/SettingsRestore.js'
import * as uiScale from '../src/utils/UiScale.js'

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
    '\nreturn { getLayerViewTarget, collectFilledAreaBounds, collectStrokedAreaBounds, isInEqlistFocusRegion };', { L })
const networkHelpers = evaluate(withoutImports(read('src/features/eew/EewNetworkRelations.js')) +
    '\nreturn { getGridNetworkRelation, shouldIncludeEewSWaveBounds };', {})
const component = read('src/components/MainMapComponent.vue')
const focusSource = component.slice(component.indexOf('const collectViewFocusTargets ='), component.indexOf('const setView ='))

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
    active = {}, messages = {}, filled = group(), jp = group(), cn = group(), alwaysFocusTsunami = false,
    drawerOpen = false, currentZoom = 6, fitZoom = 8 } = {}) => {
    let fittedBounds, fitOptions, appliedView
    const mainSettings = { defaultZoom: 6, alwaysFocusTsunami }
    const map = {
        options: { zoomAnimationThreshold: 4 },
        eachLayer: callback => layers.forEach(callback),
        _getBoundsCenterZoom(bounds, options) {
            fittedBounds = bounds
            fitOptions = options
            return { center: bounds.getCenter(), zoom: Math.min(fitZoom, options.maxZoom) }
        },
        getCenter: () => ({ lat: -80, lng: -170 }), getZoom: () => currentZoom,
        getBounds: () => L.latLngBounds([[0, 0], [80, 120]]),
        getSize: () => ({ x: 1200, y: 800 }),
        containerPointToLatLng: ([x, y]) => L.latLng((800 - y) / 10, x / 10),
        project: ({ lat, lng }) => ({ add: ([x, y]) => ({ x: lng * 10 + x, y: -lat * 10 + y }) }),
        unproject: ({ x, y }) => L.latLng(-y / 10, x / 10),
    }
    const state = evaluate(focusSource + '\nreturn { collectViewFocusTargets, applyAutoView };', {
        L, ...boundsHelpers, ...networkHelpers, map,
        menuId: { value: menu }, tempEqlists: { value: temporary }, historyList: history,
        isDrawerOpen: { value: drawerOpen }, drawerWidth: 400,
        activeEqlistList: { value: earthquakes }, activeEewList: eews,
        statusStore: { isActive: active, tsunamiMessage: {
            jmaTsunami: { status: 1 }, nmefcTsunami: { status: 1 }, ...messages,
        } },
        eewBaseGroup: filled, eewBaseMapDefaultFill: 'default',
        jpTsunamiBaseMap: jp, cnTsunamiBaseMap: cn, tsunamiBaseMapDefaultStroke: 'default',
        document: { visibilityState: 'visible' }, isDisposed: false,
        settingsStore: { mainSettings },
        isValidViewLatLng: { value: false }, isValidUserLatLng: { value: false }, defaultLatLng: [38.1, 104.6],
        viewTask: null, isSameView: () => false,
        applyMapView: (center, zoom) => { appliedView = { center, zoom } },
    })
    const updateView = () => {
        fittedBounds = undefined
        appliedView = undefined
        const selection = state.collectViewFocusTargets()
        state.applyAutoView()
        return { ...selection, fittedBounds, fitOptions, appliedView }
    }
    return { ...updateView(), mainSettings, updateView }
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

test('temporary focus uses only valid epicenters from the selected source for the zoom cap', () => {
    const earthquakes = [earthquake('jmaEqlist', [36, 137]), earthquake('usgsEqlist', [-30, -70]),
        earthquake('jmaEqlist', [0, 0], false), earthquake('jmaEqlist', [NaN, 140])]
    assert.equal(setup({ temporary: 'jmaEqlist', earthquakes }).fitOptions.maxZoom, 8)
    assert.equal(setup({ temporary: 'usgsEqlist', earthquakes }).fitOptions.maxZoom, 6)
})

test('temporary tsunami focus isolates each source and uses the full coast only for clearance', () => {
    for(const [source, alwaysFocusTsunami] of ['jmaTsunami', 'nmefcTsunami'].flatMap(source =>
        [false, true].map(enabled => [source, enabled]))) {
        const coastKey = source === 'jmaTsunami' ? 'jp' : 'cn'
        const options = {
            temporary: source, alwaysFocusTsunami, active: { jmaTsunami: true, nmefcTsunami: true },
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
        alwaysFocusTsunami: true, history: [{}], temporary: 'jmaTsunami', active: { jmaTsunami: true }, jp: group(warning()),
        earthquakes: [earthquake('usgsEqlist', [-30, -70])], filled: group(intensity()),
        layers: [marker('historyMarkerPane', [36, 137]), marker('intReportStationPane-1', [37, 138]),
            marker('eqlistMarkerPane', [-40, -80]), marker('eewMarkerPane', [10, 100])],
    }), [[34, 135], [37, 138]])
})

test('only history epicenters can lower the history zoom cap, not stations or colored areas', () => {
    const layers = [marker('historyMarkerPane', [36, 137]), marker('intReportStationPane-1', [47, 106])]
    const state = setup({ history: [{}], layers, filled: group(area([[48, 105], [49, 106]], { fillColor: 'red' })) })
    assert.equal(state.fitOptions.maxZoom, 8)
    layers.push(marker('historyMarkerPane', [47, 106]))
    assert.equal(state.updateView().fitOptions.maxZoom, 6)
})

test('history without usable geometry uses the default view despite other active events', () => {
    assertDefault(setup({
        alwaysFocusTsunami: true, history: [{}], temporary: 'jmaTsunami', active: { jmaTsunami: true }, jp: group(warning()),
        earthquakes: [earthquake('usgsEqlist', [30, 120])],
        layers: [area([], { pane: 'historyMarkerPane' }), marker('eqlistMarkerPane', [35, 135])],
    }))
})

test('active eqlists and both tsunamis share the view without inactive events or EEWs', () => {
    assertBounds(setup({
        alwaysFocusTsunami: true,
        earthquakes: [earthquake('jmaEqlist', [36, 137]), earthquake('usgsEqlist', [NaN, 100])],
        active: { jmaTsunami: true, nmefcTsunami: true }, jp: group(warning(), inactiveCoast()),
        cn: group(area([[22, 118], [24, 120]], { color: 'orange' })), filled: group(intensity()),
        layers: [marker('eqlistMarkerPane', [-40, -80]), marker('eewMarkerPane', [10, 100])],
    }), [[22, 118], [36, 137]])
})

test('tsunami and earthquake targets share the zoom cap of the selected epicenters', () => {
    for(const menu of ['eqlists', 'main', 'settings']) {
        const earthquakes = []
        const options = { menu, earthquakes, alwaysFocusTsunami: true, active: { jmaTsunami: true }, jp: group(warning()) }
        const state = setup(options)
        assert.equal(state.fitOptions.maxZoom, 8)
        earthquakes.push(earthquake('usgsEqlist', [47, 106]), earthquake('jmaEqlist', [36, 137]))
        const mixed = state.updateView()
        assertBounds(mixed, [[30, 106], [47, 137]])
        assert.equal(mixed.fitOptions.maxZoom, 6)
        assert.equal(mixed.appliedView.zoom, 6)
        assert.equal(setup({ ...options, fitZoom: 4 }).appliedView.zoom, 4)
        earthquakes.shift()
        assert.equal(state.updateView().fitOptions.maxZoom, 8)
    }
})

test('active events without usable geometry do not select inactive eqlists', () => {
    const layers = [marker('eqlistMarkerPane', [35, 135])]
    assertDefault(setup({ earthquakes: [earthquake('jmaEqlist', [0, 0], false)], layers }))
    assertDefault(setup({ alwaysFocusTsunami: true, active: { nmefcTsunami: true }, cn: null, layers }))
    assertBounds(setup({ alwaysFocusTsunami: true, active: { jmaTsunami: true }, jp: group(warning()), layers,
        filled: group(intensity()) }), [[30, 130], [32, 132]])
})

test('inactive eqlists prefer epicenters on the inclusive edges of all eight focus rectangles', () => {
    for(const coordinates of [
        [34, 73], [50, 97], [26, 78], [44, 100], [21, 97], [29, 132], [54, 111], [50, 136],
        [30, 150], [46, 149], [3, 107], [18, 120], [23, 138], [29, 144], [23, 153], [25, 155],
    ]) {
        assertBounds(setup({ layers: [marker('eqlistMarkerPane', coordinates),
            marker('eqlistMarkerPane', [18, 73]), marker('eqlistMarkerPane', [54, 149]),
            marker('eqlistMarkerPane', [24, 152.99])] }), [coordinates, coordinates])
    }
})

test('a marker in overlapping focus rectangles is selected only once', () => {
    const result = setup({ layers: [marker('eqlistMarkerPane', [42, 124]),
        marker('eqlistMarkerPane', [47.92, 106.92])] })
    assert.equal(result.focusTargets.length, 1)
    assert.equal(result.fitOptions.maxZoom, 8)
    assertBounds(result, [[42, 124], [42, 124]])
})

test('inactive eqlists fall back to outside markers only without preferred markers or colored areas', () => {
    const layers = [marker('eqlistMarkerPane', [-40, -80]), marker('eqlistMarkerPane', [55, 150])]
    const colored = setup({ layers, filled: group(intensity()) })
    assertBounds(colored, [[34, 135], [35, 136]])
    assert.equal(colored.fitOptions.maxZoom, 8)
    const fallback = setup({ layers })
    assertBounds(fallback, [[-40, -80], [55, 150]])
    assert.equal(fallback.fitOptions.maxZoom, 6)
    assertDefault(setup())
})

test('EEW view includes inferred markers, hidden grids and eligible S waves across sources', () => {
    const eews = [
        { eqMessage: { source: 'jmaEew' }, sWaveFill: area([[34, 138], [38, 142]]) },
        { eqMessage: { source: 'cwaEew' }, sWaveFill: area([[-40, -80], [50, 160]]) },
    ]
    for(const menu of ['eews', 'main', 'settings']) {
        const result = setup({ menu, alwaysFocusTsunami: true, temporary: 'jmaTsunami', history: [{}], eews,
            active: { palertNet: true, jmaTsunami: true }, jp: group(inactiveCoast(), warning()),
            earthquakes: [earthquake('usgsEqlist', [-30, -70])], filled: group(intensity()),
            layers: [marker('eewMarkerPane', [25, 121]), grid(), grid('niedGridPane', false),
                marker('historyMarkerPane', [-40, -80]), marker('eqlistMarkerPane', [55, 150])],
        })
        assertBounds(result, [[23, 121], [38, 142]])
        assert.equal(result.stableMode, true)
        assert.equal(result.fitOptions.maxZoom, 8)
    }
})

test('EEW menu never selects ordinary earthquakes or tsunamis', () => {
    assertDefault(setup({ menu: 'eews', alwaysFocusTsunami: true, temporary: 'jmaTsunami',
        active: { jmaTsunami: true }, jp: group(warning()),
        earthquakes: [earthquake('jmaEqlist', [36, 137])], filled: group(intensity()),
    }))
})

test('main and settings select active epicenters and tsunami coasts when there are no EEW targets', () => {
    for(const menu of ['main', 'settings']) {
        const options = { menu, alwaysFocusTsunami: true, temporary: 'jmaTsunami', history: [{}],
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

test('disabled tsunami focus excludes both coasts from every menu while keeping earthquake targets', () => {
    for(const menu of ['eqlists', 'main', 'settings', 'eews']) {
        const options = { menu, active: { jmaTsunami: true, nmefcTsunami: true },
            jp: group(warning()), cn: group(area([[22, 118], [24, 120]], { color: 'orange' })),
            earthquakes: [earthquake('jmaEqlist', [36, 137])], filled: group(intensity()),
        }
        const result = setup(options)
        if(menu === 'eews') assertDefault(result)
        else assertBounds(result, menu === 'eqlists' ? [[34, 135], [36, 137]] : [[36, 137], [36, 137]])
        if(menu !== 'eqlists') assertDefault(setup({ ...options, earthquakes: [] }))
    }
})

test('disabled tsunami-only activity in eqlists uses the inactive earthquake regional rules', () => {
    for(const source of ['jmaTsunami', 'nmefcTsunami']) {
        const options = { active: { [source]: true }, jp: group(warning()), cn: group(warning()) }
        for(const coordinates of [[35, 135], [3, 107], [24, 154]]) {
            assertBounds(setup({ ...options, layers: [marker('eqlistMarkerPane', coordinates),
                marker('eqlistMarkerPane', [-40, -80])] }), [coordinates, coordinates])
        }
        assertBounds(setup({ ...options, layers: [marker('eqlistMarkerPane', [-40, -80])],
            filled: group(intensity()) }), [[34, 135], [35, 136]])
        assertBounds(setup({ ...options, layers: [marker('eqlistMarkerPane', [-40, -80])] }), [[-40, -80], [-40, -80]])
        assertDefault(setup(options))
    }
})

test('the next setView reads the changed tsunami setting in either direction', () => {
    const state = setup({ active: { jmaTsunami: true }, jp: group(warning()),
        layers: [marker('eqlistMarkerPane', [35, 135])] })
    assertBounds(state, [[35, 135], [35, 135]])
    state.mainSettings.alwaysFocusTsunami = true
    assertBounds(state.updateView(), [[30, 130], [32, 132]])
    state.mainSettings.alwaysFocusTsunami = false
    assertBounds(state.updateView(), [[35, 135], [35, 135]])
})

test('tsunami focus defaults off and settings restoration preserves explicit boolean choices', () => {
    const store = evaluate(withoutImports(read('src/stores/settings.js')) + '\nreturn useSettingsStore(pinia);', {
        defineStore, pinia: createPinia(), ...dataSources, ...settingsRestore, ...uiScale,
    })
    assert.equal(store.mainSettings.alwaysFocusTsunami, false)
    for(const [saved, expected] of [[{}, false], [{ alwaysFocusTsunami: true }, true],
        [{ alwaysFocusTsunami: false }, false], [{ alwaysFocusTsunami: 'true' }, false]]) {
        store.setMainSettings(JSON.stringify(saved))
        assert.equal(store.mainSettings.alwaysFocusTsunami, expected)
    }
})

test('drawer reserves its final width in bounds fitting without resizing the map', () => {
    for(const drawerOpen of [false, true]) {
        const result = setup({ drawerOpen, earthquakes: [earthquake('jmaEqlist', [36, 137])] })
        assert.deepEqual(result.fitOptions, {
            paddingTopLeft: [50, 50], paddingBottomRight: [drawerOpen ? 450 : 50, 50], maxZoom: 8,
        })
    }
})

test('default location is centered in the map area outside the drawer', () => {
    const result = setup({ drawerOpen: true })
    assert.equal(result.appliedView.zoom, 6)
    assert.equal(result.appliedView.center.lat, 38.1)
    assert.equal(result.appliedView.center.lng, 124.6, '200 projected pixels offset the full map center')
    assertDefault(setup())
})

test('stable network focus excludes geometry hidden behind the drawer', () => {
    const covered = { options: { pane: 'niedGridPane', isGridCanvasLayer: true }, hasGrid: () => true,
        getBounds: () => L.latLngBounds([[30, 90], [40, 95]]) }
    const visible = { ...covered, getBounds: () => L.latLngBounds([[30, 60], [40, 70]]) }
    const options = { menu: 'settings', drawerOpen: true, currentZoom: 8 }
    assert.ok(setup({ ...options, layers: [covered] }).appliedView, 'covered targets require recentering')
    assert.equal(setup({ ...options, layers: [visible] }).appliedView, undefined, 'visible targets remain stable')
    assert.equal(setup({ ...options, drawerOpen: false, layers: [covered] }).appliedView, undefined)
})
