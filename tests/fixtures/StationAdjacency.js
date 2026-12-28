// Exercise the same builders used by each component, without mounting a map.
import { createDetectionRow, createHypocenterRow } from '../../src/features/stations/StationAdjacency.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = file => readFileSync(new URL('../../src/' + file, import.meta.url), 'utf8')
export function section(source, start, end) {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length)
    assert(a >= 0 && b > a, 'Missing source section ' + start)
    return source.slice(a, b)
}
const geo = section(read('utils/Utils.js'), 'const EARTH_RADIUS_KM', 'export const formatNumber')
export const { calcDistanceKm, calcBearingDeg } = new Function(
    geo.replaceAll('export ', '') + 'return { calcDistanceKm, calcBearingDeg }'
)()
const component = name => read('components/components/' + name + 'Net.vue')
const n = component('Nied'), p = component('Palert'), k = component('Kma')
const factory = body => new Function('calcDistanceKm', 'calcBearingDeg', 'createDetectionRow', 'createHypocenterRow', body)(calcDistanceKm, calcBearingDeg, createDetectionRow, createHypocenterRow)

export const buildNiedAdjacency = factory(`return stationList => {
    ${section(n, 'const detectionAdjStations =', 'let decimal =')}
    ${section(n, 'const calcBearingDirection =', 'let pendingRender =')}
    ${section(n, 'const nearbyLength =', 'const activityThresArr1')}
    ${section(n, '            const latLngs = stationList', '            stationList.forEach((latLng, index)=>')}
    return { detection: detectionAdjStations, hypocenter: adjStations4Hypo }
}`)
export const buildPalertAdjacency = factory(`return stations => {
    ${section(p, 'const bearingDirections =', 'const isHypocenterEnabled =')}
    ${section(p, 'const calcBearingDirection =', 'const clearTimelineState =')}
    const a = buildAdjStations()
    return { detection: a.detectionAdjStations, hypocenter: a.hypocenterAdjStations }
}`)
export const buildKmaAdjacency = factory(`return newVal => {
    const stationList = { value: newVal }
    let distMatrix, adjStationIds
    ${section(k, '                distMatrix = [[]]', '                newVal.forEach((item, index)=>')}
    return { detection: adjStationIds, distMatrix }
}`)
