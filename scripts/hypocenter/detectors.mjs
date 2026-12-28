// Replay current production detection on a virtual clock. Only inputs (station lists
// and raw frames) come from the archive. Capture the update before Worker batching.
import * as adjacency from '../../src/features/stations/StationAdjacency.js'
import { archives, hashes, load, read, sha } from './runtime.mjs'
import { buildNiedAdjacency, buildPalertAdjacency, section } from '../../tests/fixtures/StationAdjacency.js'

function source(file) {
    const text = read(file)
    hashes[file] = sha(text)
    return text
}
const nied = source('src/components/components/NiedNet.vue')
const palert = source('src/components/components/PalertNet.vue')
const classes = source('src/classes/StationClasses.js')
const utils = await load('src/utils/Utils.js')
const { niedSitePub } = await load('src/utils/NiedSitePub.js')
const { createHypocenterTriggerSnapshots } = await load('src/features/stations/HypocenterTriggerSnapshots.js')
const { createPalertHypocenterUpdate } = await load('src/features/stations/PalertHypocenterUpdates.js')

const raw = JSON.parse(read(archives + '/nied-no-mae-gate-20261225.local/sitelist.raw.json'))
export const niedList = raw.items
new Function('list', 'niedSitePub', 'exactRound', 'console',
    section(nied, '//使用NIED的测站数据提高经纬度精度', '            const listChanged =')
)(niedList, niedSitePub, utils.exactRound, { log() {} })
const valid = new Function(section(palert, 'const isValidStationInfo =', 'const fetchStationList =') +
    'return isValidStationInfo')()
export const palertStations = infos => Object.fromEntries(infos.filter(valid).map(s =>
    [s.station, { latLng: [s.lat, s.lon] }]))

function clock() {
    let stamp = 0, next = 0
    const timers = new Map()
    return {
        setTimeout(fn, delay) {
            timers.set(++next, { at: stamp + delay, fn })
            return next
        },
        clearTimeout(id) { timers.delete(id) },
        advance(target) {
            for(;;) {
                const at = Math.min(...Array.from(timers.values(), t => t.at))
                if(at > target) break
                stamp = at
                for(const [id, timer] of timers) if(timer.at === at) {
                    timers.delete(id)
                    timer.fn()
                }
            }
            stamp = target
        }
    }
}

const common = `
    const settingsStore = { mainSettings: { displaySeisNet: {
        niedNet: true, niedHypoInf: true, niedSensitivity: sensitivity,
        palertSensitivity: sensitivity, palertLevelHold: 1
    } } }
    const document = { visibilityState: 'hidden' }, useStationCanvasRenderer = { value: true }
    const markRaw = x => x, abnormalNiedStations = {}, console = { log() {} }
    const detectionAdjStations = graph.detection
    let stopped = false, pendingRender = false, pendingTimelineSwitch = false, requestGeneration = 0
    let latestFrameStamp = null, pendingStationFrame = null, lastUpdate = null
`
const factory = code => new Function('graph', 'roster', 'sensitivity', 'siteConfigId',
    '{ setTimeout, clearTimeout, advance }', 'createHypocenterTriggerSnapshots',
    'createPalertHypocenterUpdate', ...Object.keys(adjacency), ...Object.keys(utils), common + code)
const niedFactory = factory(`
    ${section(classes, 'export class NiedStation', 'export class KmaStation').replace('export ', '')}
    const statusStore = { isActive: { niedNet: false } }, stationList = roster
    const stations = roster.map((coords, id) => new NiedStation(null, id, coords, 'c', true))
    const stationData = {}, niedUpdateTime = {}, niedMaxShindo = {}
    const isNiedHypoInfEnabled = () => true, inFlightHypocenterRequestId = null
    let decimal = [0, 0], updateStamp
    ${section(nied, 'const activityThresArr1', 'const inferredHypocenterLabelOffset')}
    ${section(nied, 'const update = (frameStamp)=>', 'const getHypocenterWorker =')}
    ${section(nied, 'const chainActivate =', 'const renderAll =')}
    ${section(nied, 'const stationToInferredHypocenterSnapshot =', 'const postHypocenterUpdate =')}
    ${section(nied, 'const commitFrame =', 'onMounted(()=>')}
    // Preserve the historical digest field order.
    const postHypocenterUpdate = ({ triggerStations, ...u }) => { lastUpdate = { ...u, triggerStations } }
    return frame => {
        advance(frame.timestamp)
        lastUpdate = null
        commitFrame({ ...frame, generation: 0, siteConfigId: siteConfigId.value,
            frameTime: new Date(frame.timestamp + 9 * 3600000).toISOString().slice(0, 19) })
        statusStore.isActive.niedNet = stations.some(s => s.isActive)
        return lastUpdate
    }
`)
const palertFactory = factory(`
    ${section(classes, 'export class PalertStation', 'export class TremStation').replace('export ', '')}
    const stations = Object.fromEntries(Object.entries(roster).map(([id, s]) =>
        [id, new PalertStation(null, id, s.latLng, true)]))
    const palertUpdateTime = {}, stampToTime = x => x, isHypocenterEnabled = { value: true }
    const updateMaxShindo = () => {}, updateInferredHypocentersInWorker = u => { lastUpdate = u }
    ${section(palert, 'const normalizeMeasurement =', 'const parseTimestamp =')}
    ${section(palert, 'const chainActivate =', 'const updateMaxShindo =')}
    ${section(palert, 'const commitFrame =', 'const getHypocenterWorker =')}
    return frame => {
        const timestamp = frame.second * 1000
        advance(timestamp)
        if(frame.pga.unavailable) return null
        lastUpdate = null
        const pgaResponse = frame.pga
        ${section(palert, 'const needsPgv =', 'let pgvData = null')}
        commitFrame(timestamp, frame.pga.dataVals, needsPgv && !frame.pgv?.unavailable ? frame.pgv?.dataVals : null, 0)
        return lastUpdate
    }
`)

let niedGraph
export function createDetector(job) {
    const isNied = job.network === 'nied'
    const roster = isNied ? niedList : palertStations(JSON.parse(read(job.rosterFile)).staInfos)
    const graph = isNied ? (niedGraph ??= buildNiedAdjacency(roster)) : buildPalertAdjacency(roster)
    const feed = (isNied ? niedFactory : palertFactory)(graph, roster, job.sensitivity,
        { value: raw.siteConfigId }, clock(), createHypocenterTriggerSnapshots,
        createPalertHypocenterUpdate, ...Object.values(adjacency), ...Object.values(utils))
    return { graph, feed }
}
