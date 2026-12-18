import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, ref } from 'vue'
import { selectIntensityDisplayLists } from '../src/features/map/IntensityList.js'
import { jmaAreaOrder } from '../src/utils/JmaAreaOrder.js'
import { read, shindoUtils } from './fixtures/JmaEarthquakeDetail.js'

const utilsSource = read('src/utils/Utils.js')
const classNamesStart = utilsSource.indexOf('export const classNameArray =')
const classNames = new Function(utilsSource.slice(classNamesStart, utilsSource.indexOf('\nexport ', classNamesStart + 1))
    .replace('export const ', 'const ') + '\nreturn classNameArray;')()
const item = (name, className) => ({ name, className })
const names = list => list.map(entry => entry.name)
const items = (prefix, count, className) => Array.from({ length: count }, (_, index) => item(`${prefix}-${index}`, className))

test('selects complete class batches from highest to lowest with a shared limit', () => {
    const csis = [item('csis-purple', 'purple'), item('csis-red', 'red'), item('csis-blue', 'blue')]
    const shindo = [item('shindo-purple', 'purple'), item('shindo-dark-red', 'dark-red'), item('shindo-blue', 'blue')]
    const result = selectIntensityDisplayLists(csis, shindo, classNames, 100)
    assert.deepEqual(names(result.csisList), ['csis-purple', 'csis-red', 'csis-blue'])
    assert.deepEqual(names(result.shindoList), ['shindo-purple', 'shindo-dark-red', 'shindo-blue'])
})

test('allocates the final class batch by its intensity and shindo counts', () => {
    const csis = Array.from({ length: 14 }, (_, index) => item(`csis-${index}`, 'gray'))
    const shindo = Array.from({ length: 6 }, (_, index) => item(`shindo-${index}`, 'gray'))
    const previous = Array.from({ length: 90 }, (_, index) => item(`previous-${index}`, 'purple'))
    const result = selectIntensityDisplayLists([...previous, ...csis], shindo, classNames, 100)
    assert.equal(result.csisList.length, 97)
    assert.equal(result.shindoList.length, 3)
    assert.deepEqual(names(result.csisList.slice(-7)), csis.slice(0, 7).map(entry => entry.name))
    assert.deepEqual(names(result.shindoList), shindo.slice(0, 3).map(entry => entry.name))
})

test('gives an exactly tied remainder to the intensity list', () => {
    const csis = Array.from({ length: 99 }, (_, index) => item(`previous-${index}`, 'purple'))
    csis.push(item('csis-final', 'gray'))
    const shindo = [item('shindo-final', 'gray')]
    const result = selectIntensityDisplayLists(csis, shindo, classNames, 100)
    assert.deepEqual(names(result.csisList.slice(-1)), ['csis-final'])
    assert.equal(result.shindoList.length, 0)
})

test('does not fill lower classes after the final partial batch', () => {
    const csis = Array.from({ length: 100 }, (_, index) => item(`csis-gray-${index}`, 'gray'))
    const shindo = [item('shindo-gray', 'gray'), item('shindo-dark-gray', 'dark-gray')]
    const result = selectIntensityDisplayLists(csis, shindo, classNames, 100)
    assert.equal(result.csisList.length, 99)
    assert.deepEqual(names(result.shindoList), ['shindo-gray'])
})

test('higher shindo classes can use all 100 places while lower intensity classes are excluded', () => {
    const csis = items('csis', 120, 'blue')
    const shindo = items('shindo', 120, 'red')
    const result = selectIntensityDisplayLists(csis, shindo, classNames)
    assert.deepEqual(result.csisList, [])
    assert.deepEqual(result.shindoList, shindo.slice(0, 100))
})

test('rounds partial batch quotas to the nearer integer in either direction', () => {
    const previous = items('previous', 95, 'purple')
    for(const [csisCount, shindoCount, csisQuota, shindoQuota] of [[4, 8, 2, 3], [8, 4, 3, 2]]) {
        const csis = items('csis', csisCount, 'gray')
        const shindo = items('shindo', shindoCount, 'gray')
        const result = selectIntensityDisplayLists([...previous, ...csis], shindo, classNames)
        assert.deepEqual(result.csisList, [...previous, ...csis.slice(0, csisQuota)])
        assert.deepEqual(result.shindoList, shindo.slice(0, shindoQuota))
    }
})

test('keeps blue and sky-blue in separate batches using the actual intensity colors', () => {
    const csis = [
        { name: 'intensity-4', intensity: '4', className: shindoUtils.setClassName('4', false) },
        ...items('intensity-3', 100, shindoUtils.setClassName('3', false)),
    ]
    const shindo = items('shindo-2', 99, shindoUtils.setClassName('2', true))
    const result = selectIntensityDisplayLists(csis, shindo, classNames)
    assert.deepEqual(result.csisList, csis.slice(0, 1))
    assert.deepEqual(result.shindoList, shindo)
})

test('groups intensity 12, 11 and 10 together and preserves their order within purple', () => {
    const csis = ['12', '11', '10'].flatMap(intensity =>
        items(`intensity-${intensity}`, 30, shindoUtils.setClassName(intensity, false)))
    const shindo = items('shindo-7', 30, shindoUtils.setClassName('7', true))
    const result = selectIntensityDisplayLists(csis, shindo, classNames)
    assert.deepEqual(result.csisList, csis.slice(0, 75))
    assert.deepEqual(result.shindoList, shindo.slice(0, 25))
})

test('handles empty and single-scale lists without mutating inputs or the shared class order', () => {
    const classOrder = [...classNames]
    const candidates = Object.freeze(items('candidate', 120, 'purple').map(Object.freeze))
    assert.deepEqual(selectIntensityDisplayLists([], [], classNames), { csisList: [], shindoList: [] })
    assert.deepEqual(selectIntensityDisplayLists(candidates, [], classNames), {
        csisList: candidates.slice(0, 100), shindoList: [],
    })
    assert.deepEqual(selectIntensityDisplayLists([], candidates, classNames), {
        csisList: [], shindoList: candidates.slice(0, 100),
    })
    assert.deepEqual(classNames, classOrder)
})

const createIntensityLists = jmaWarnArea => {
    const component = read('src/components/MainMapComponent.vue')
    const start = component.indexOf('const csisList = ref([])')
    const end = component.indexOf('const jpEewInfoList =', start)
    assert.ok(start >= 0 && end > start)
    const dependencies = { ...shindoUtils, computed, ref, jmaWarnArea, jmaAreaOrder, classNameArray: classNames, selectIntensityDisplayLists }
    return new Function(...Object.keys(dependencies),
        component.slice(start, end) + '\nreturn { csisList, shindoList, displayIntensityLists };')(...Object.values(dependencies))
}

const regions = JSON.parse(read('public/json/jp.eew.topo.json')).objects.region.geometries

test('static JMA name and code indices match the current map feature order', () => {
    const expected = Object.create(null)
    regions.forEach(({ properties: { name, code } }, index) => {
        expected[name] = index
        if(code) expected[code] = index
    })
    assert.deepEqual(jmaAreaOrder, expected, 'Regenerate with node etc/utils/generate_jma_area_order.mjs')
})

test('same-shindo names follow feature order before the cutoff from the first render across provider changes', () => {
    const areas = regions.slice(0, 110).map(({ properties }) => [properties.name, { intensity: '4' }])
    const jmaWarnArea = ref(Object.fromEntries([...areas].reverse()))
    const { displayIntensityLists } = createIntensityLists(jmaWarnArea)
    const displayed = () => names(displayIntensityLists.value.shindoList)
    const expected = areas.slice(0, 100).map(([name]) => name)
    assert.deepEqual(displayed(), expected)
    jmaWarnArea.value = Object.fromEntries(areas)
    assert.deepEqual(displayed(), expected)
})

test('history follows feature order within each shindo and keeps unmatched areas last in their original order', () => {
    const jmaWarnArea = ref({
        '1': { name: 'A', intensity: '4' },
        '2': { name: 'B', intensity: '4' },
        '100': { name: '石狩地方北部', intensity: '4' },
        '101': { name: '石狩地方中部', intensity: '4' },
        '102': { name: '石狩地方南部', intensity: '5弱' },
    })
    const { shindoList } = createIntensityLists(jmaWarnArea)
    assert.deepEqual(names(shindoList.value), ['石狩地方南部', '石狩地方北部', '石狩地方中部', 'A', 'B'])
})

test('component keeps full candidates and recomputes display allocation when either list changes', () => {
    const component = read('src/components/MainMapComponent.vue')
    const jmaWarnArea = ref(Object.fromEntries(items('jma', 120, 'red').map(entry =>
        [entry.name, { ...entry, intensity: '6-' }])))
    const { csisList, shindoList, displayIntensityLists } = createIntensityLists(jmaWarnArea)
    assert.equal(shindoList.value.length, 120)
    assert.equal(displayIntensityLists.value.shindoList.length, 100)

    const csisStart = component.indexOf('const newNewCsisList = []')
    const csisEnd = component.indexOf('\n            }, { deep: true, immediate: true }))', csisStart)
    assert.ok(csisStart >= 0 && csisEnd > csisStart)
    new Function('newCsisList', 'csisList', 'setClassName', component.slice(csisStart, csisEnd))({
        8: names(items('csis', 120, 'dark-orange')),
    }, csisList, shindoUtils.setClassName)
    assert.equal(csisList.value.length, 120)
    assert.equal(displayIntensityLists.value.csisList.length, 0)

    jmaWarnArea.value = Object.fromEntries(Object.entries(jmaWarnArea.value).slice(0, 60))
    assert.equal(displayIntensityLists.value.shindoList.length, 60)
    assert.equal(displayIntensityLists.value.csisList.length, 40)
    assert.equal(csisList.value.length, 120)

    csisList.value = csisList.value.map(entry => ({ ...entry, intensity: '9', className: 'red' }))
    assert.equal(displayIntensityLists.value.csisList.length, 67)
    assert.equal(displayIntensityLists.value.shindoList.length, 33)
    assert.equal(shindoList.value.length, 60)
})
