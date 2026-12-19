<template>
    <div>

    </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, inject } from 'vue';
import Http from '@/classes/Http';
import { StationFrameQueue } from '@/features/stations/StationFrameQueue';
import { isNetworkPeriodActive, shouldDisplayInferredHypocenter } from '@/features/eew/EewNetworkRelations';
import axios from 'axios';
import { useStatusStore } from '@/stores/status';
import { useSettingsStore } from '@/stores/settings';
import { seisNetUrls, iconUrls } from '@/utils/Urls';
import { getTimeNumberString, playSound, sendMyNotification, focusWindow, getShindoFromLevel, exactRound, timeToStamp, calcDistanceKm, calcBearingDeg, stampToTime, calcWaveDistance } from '@/utils/Utils';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { abnormalNiedStations, NiedStation, simpleIcon } from '@/classes/StationClasses';
import { NiedStationCanvasLayer } from '@/classes/StationCanvasLayer';
import { NiedGridCanvasLayer } from '@/classes/GridCanvasLayer';
import { requestMapDraw, cancelMapDraw, isMapZooming } from '@/features/map/MapZoomController';
import { niedSitePub } from '@/utils/NiedSitePub';
import { mergeNiedHypocenterUpdates } from '@/features/stations/NiedHypocenterUpdates';
import { createHypocenterTriggerSnapshots } from '@/features/stations/HypocenterTriggerSnapshots';
import travelTimes from '@/utils/TravelTimes';
import infHypoIconUrl from '@/assets/icon/hypocenter/infHypo.svg';

const statusStore = useStatusStore()
const settingsStore = useSettingsStore()
const useStationCanvasRenderer = computed(() => !settingsStore.advancedSettings.fallbackSvgStationRender)
const infHypoIcon = L.icon({
    iconUrl: infHypoIconUrl,
    iconSize: [40, 40],
    iconAnchor: [20, 20]
})
const stationList = reactive([])
const stationData = ref([])
const stations = reactive([])
const siteConfigId = ref('')
let map
const defaultDelay = 1200
const maxDelay = 3000
const requestIntervalMs = 500
const requestTimeoutMs = 3000
const stationListTimeoutMs = 5000
const stationListRetryIntervalMs = 10000
const connectionFailureLimit = 10
const delayIncreaseStep = 100
const delaySlowDecreaseStep = 10
const delayFastDecreaseStep = 100
const delayFastDecreaseThreshold = 2000
const delayDecreaseIntervalMs = 10000
const delay = ref(defaultDelay)
const niedMaxShindo = inject('niedMaxShindo')
const niedUpdateTime = inject('niedUpdateTime')
const niedPeriodMaxShindo = inject('niedPeriodMaxShindo')
const niedPeriodBarClass = inject('niedPeriodBarClass')
const handleTempEqlists = inject('handleTempEqlists')
const setView = inject('setView')
const getVisibleMapSize = inject('getVisibleMapSize')
const isDrawerOpen = inject('isDrawerOpen')
const activeEewList = inject('activeEewList')
let periodMaxLevel = -1
const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && pendingRender) {
        pendingRender = false
        renderAll()
    }
}
const currentMaxShindo = computed(()=>{
    const currentMaxLevel = Math.max(...grids.value.map(grid => grid.level), -1)
    if(currentMaxLevel == -1) return -1
    else if(currentMaxLevel <= 7) return 0
    else if(currentMaxLevel <= 9) return 1
    else if(currentMaxLevel <= 11) return 2
    else if(currentMaxLevel <= 13) return 3
    else if(currentMaxLevel <= 15) return 4
    else if(currentMaxLevel <= 17) return 5
    else if(currentMaxLevel <= 19) return 6
    else return 7
})
const adjStationIds = {}
const adjStations4Hypo = {}
const triggerCompatibilityConfig = {
    waveSpeedKmPerSecond: 3.5,
    fixedToleranceMilliseconds: 2000
}
const triggerDiffToleranceMatrix = [[]]
let stationDistanceTable = null
const bearingDirections = ['N', 'E', 'S', 'W']
const minHypocenterNeighborsPerDirection = 2
let decimal = [0, 0]
const activeStations = computed(() => stations.filter(station => station.isActive))
const grids = computed(()=>{
    const gridMap = {}
    activeStations.value.forEach(station=>{
        const latLng = station.latLng.map((l, index) => Math.round(exactRound(l - decimal[index], 10)) + decimal[index])
        const level = station.level
        const key = JSON.stringify(latLng)
        if(key in gridMap){
            if(level > gridMap[key].level) gridMap[key].level = level
        }
        else {
            gridMap[key] = {
                latLng,
                level
            }
        }
    })
    return Object.values(gridMap)
})
const resetRequestFailures = () => {
    lastSuccessId = 0
    connectionFailures = 0
}
const isCurrentRequest = request => !stopped &&
    request.generation === requestGeneration && request.nodeGeneration === nodeGeneration
const recordRequestSuccess = request => {
    if(!isCurrentRequest(request)) return
    lastSuccessId = Math.max(lastSuccessId, request.id)
    connectionFailures = 0
}
const recordRequestFailure = request => {
    if(!isCurrentRequest(request) || request.id <= lastSuccessId) return
    connectionFailures++
    if(connectionFailures >= connectionFailureLimit) {
        nodeIndex = (nodeIndex + 1) % seisNetUrls.nied.nodes.length
        nodeGeneration++
        resetRequestFailures()
    }
}
const getData = async (url, request)=>{
    try {
        const res = await axios.get(url, { timeout: requestTimeoutMs })
        const data = res.data?.realTimeData
        if(res.status !== 200 || typeof data?.dataTime !== 'string' ||
            !data.dataTime.endsWith('+09:00') || Date.parse(data.dataTime) !== request.targetStamp ||
            typeof data.intensity !== 'string' || data.intensity.length === 0 ||
            typeof data.siteConfigId !== 'string' || data.siteConfigId.length === 0 ||
            (data.siteConfigId === siteConfigId.value && data.intensity.length !== stationList.length)) {
            throw new Error('Invalid NIED realtime frame')
        }
        // Node health is independent of whether the frame queue still needs this frame.
        recordRequestSuccess(request)
        return res
    }
    catch (e) {
        // Keep delay probing independent of lastSuccessId and the failure counter.
        if(isCurrentRequest(request) && request.isRealtime && frameQueue.isPending(request.ticket) &&
            e.response?.status === 403 && typeof e.response.data === 'string' &&
            /<Code>\s*AccessDenied\s*<\/Code>/.test(e.response.data) &&
            delay.value <= maxDelay - delayIncreaseStep) {
            delay.value += delayIncreaseStep
        }
        recordRequestFailure(request)
    }
}
const calcBearingDirection = ([fromLat, fromLng], [toLat, toLng]) => {
    const bearing = calcBearingDeg([fromLat, fromLng], [toLat, toLng])
    return Number.isFinite(bearing)
        ? bearingDirections[Math.floor(((bearing + 45) % 360) / 90)]
        : null
}
let pendingRender = false
const nearbyLength = 6
const activityThresArr1 = [Infinity, 10, 14, 16, 18, 19, 20]
const activityThresArr2 = [Infinity, 8, 11, 13, 14, 15, 16]
const activityThresArr3 = [Infinity, 6, 9, 11, 12, 13, 14]
const inferredHypocenterLabelOffset = 24
let inferredHypocenterMap = null
const inferredHypocenterDrawKey = Symbol()
let inferredHypocenterLayers = null
let inferredHypocenterLabelLayers = []
let stationCanvasLayer = null
let gridCanvasLayer = null
let stopped = false
let requestGeneration = 0
let nodeIndex = Math.floor(Math.random() * seisNetUrls.nied.nodes.length)
let nodeGeneration = 0
let requestId = 0
let lastSuccessId = 0
let connectionFailures = 0
let latestFrameStamp = null
let pendingStationFrame = null
let pendingTimelineSwitch = false
const frameQueue = new StationFrameQueue(
    frame => commitFrame(frame),
    () => settingsStore.mainSettings.displaySeisNet.httpDataPriority === 'complete'
)
let hypocenterWorker = null
let hypocenterRequestId = 0
let inFlightHypocenterRequestId = null
let pendingHypocenterUpdate = null
let updateStamp = null
const isNiedHypoInfEnabled = () => 
    settingsStore.mainSettings.displaySeisNet.niedNet &&
    settingsStore.mainSettings.displaySeisNet.niedHypoInf
const update = (frameStamp)=>{
    if(stationList.length == stations.length && stations.length == stationData.value.length){
        const render = document.visibilityState === 'visible'
        if(!render) pendingRender = true
        updateStamp = frameStamp
        let maxLevel = -1
        for(let i = 0; i < stationList.length; i++){
            stations[i].update(stationData.value[i], updateStamp, render)
            if(stations[i].level > maxLevel) maxLevel = stations[i].level
        }
        niedMaxShindo.value = getShindoFromLevel(maxLevel)
        const possibleStations = stations.filter(station=>station.activity > 0);
        const activeStations = new Set();
        const inactiveStations = new Set();
        const checkedStations = new Set();
        possibleStations.forEach(station=>{
            if(!checkedStations.has(station)){
                if(station.isActive && station.ascend > 0 && hasValidTriggerStamp(station)) {
                    chainActivate(station, activeStations, checkedStations)
                    return
                }
                const nearbyStations = adjStationIds[station.id].map(id=>stations[id]).filter(station=>station.level > -1)
                const compatibleNearbyStations = getCompatibleNearbyStations(station, nearbyStations)
                const nearbyActiveNum = compatibleNearbyStations.reduce((sum, nearbyStation) => {
                    let score = 1;
                    if (nearbyStation.isActive) return sum + score;
                    if (nearbyStation.ascend <= 1) score /= 2;
                    return sum + score;
                }, 0);
                let numThres, activityThres
                switch(settingsStore.mainSettings.displaySeisNet.niedSensitivity) {
                    case 1:
                        numThres = nearbyStations.length / 2 + 1
                        activityThres = activityThresArr1[nearbyStations.length]
                        break
                    case 2:
                        numThres = nearbyStations.length <= 2 ? (nearbyStations.length + 1) / 2 : nearbyStations.length / 2
                        activityThres = activityThresArr2[nearbyStations.length]
                        break
                    case 3:
                        numThres = nearbyStations.length / 2
                        activityThres = activityThresArr3[nearbyStations.length]
                        break
                    default:
                        return
                }
                if (nearbyActiveNum >= numThres) {
                    const numActivity = nearbyActiveNum * (nearbyActiveNum + 1) / 2
                    const nearbyActivity = compatibleNearbyStations.reduce(
                        (sum, nearbyStation) => sum + nearbyStation.activity,
                        numActivity
                    )
                    if (nearbyActivity >= activityThres) {
                        chainActivate(station, activeStations, checkedStations)
                    }
                }
            }
        })
        if(!statusStore.isActive.niedNet) {
            let first = null
            activeStations.forEach(station=>{
                if(!first || station.level > first.level) {
                    first = station
                }
            })
            if(first) decimal = first.latLng.map(val => exactRound((val + 180) % 1, 2))
        }
        stations.forEach(station => {
            if (activeStations.has(station)) {
                station.setActive();
            } else if (station.level > -1 && station.level < 5 && station.activity <= 0 && !station.isActive) {
                inactiveStations.add(station);
            }
        })
        const currentActiveStations = stations.filter(station => station.isActive)
        if(render && useStationCanvasRenderer.value) renderAll()
        if(!isNiedHypoInfEnabled()) {
            terminateHypocenterWorker()
            clearInferredHypocenters()
        }
        else {
            const pickCandidateStations = currentActiveStations.filter(station =>
                station.ascend >= 2 && Number.isFinite(station.triggerStamp) && station.triggerStamp > 0
            )
            updateInferredHypocentersInWorker(pickCandidateStations, currentActiveStations, inactiveStations, updateStamp)
        }
    }
}
const hasValidTriggerStamp = station =>
    Number.isFinite(station.triggerStamp) && station.triggerStamp > 0
const isStationTriggerCompatible = (station1, station2) => {
    if(!hasValidTriggerStamp(station1) || !hasValidTriggerStamp(station2)) return false
    const toleranceMilliseconds = triggerDiffToleranceMatrix[station1.id]?.[station2.id]
    if(!Number.isFinite(toleranceMilliseconds)) return false
    return Math.abs(station1.triggerStamp - station2.triggerStamp) <= toleranceMilliseconds
}
const getCompatibleNearbyStations = (centerStation, nearbyStations) => {
    if(!hasValidTriggerStamp(centerStation)) return []
    return nearbyStations.filter(station =>
        station.activity > 0 && isStationTriggerCompatible(centerStation, station)
    )
}
const getHypocenterWorker = () => {
    if(hypocenterWorker) return hypocenterWorker
    const worker = new Worker(new URL('@/workers/FindNiedHypocenterWorker.js', import.meta.url), { type: 'module' })
    hypocenterWorker = worker
    worker.onmessage = event => {
        const { requestId, results } = event.data || {}
        if(hypocenterWorker !== worker || requestId !== inFlightHypocenterRequestId) return
        inFlightHypocenterRequestId = null
        if(!isNiedHypoInfEnabled()) {
            pendingHypocenterUpdate = null
            return
        }
        const visibleResults = (results || [])
            .filter(result => result.hypocenter && Number.isFinite(result.score))
            .filter(shouldDisplayHypocenterResult)
        statusStore.inferredHypocenterResults.nied = visibleResults
        renderInferredHypocenters(results || [])
        postPendingHypocenterUpdate()
    }
    worker.onerror = err => {
        if(hypocenterWorker !== worker) return
        terminateHypocenterWorker()
        clearInferredHypocenters()
        console.error(err)
    }
    worker.postMessage({
        type: 'init',
        adjStations: adjStations4Hypo,
        stationDistanceTable
    })
    return worker
}
const resetHypocenterWorker = () => {
    inFlightHypocenterRequestId = null
    pendingHypocenterUpdate = null
    if(!hypocenterWorker) return
    const requestId = ++hypocenterRequestId
    hypocenterWorker.postMessage({
        type: 'reset',
        requestId
    })
}
const terminateHypocenterWorker = () => {
    hypocenterRequestId++
    inFlightHypocenterRequestId = null
    pendingHypocenterUpdate = null
    if(!hypocenterWorker) return
    hypocenterWorker.terminate()
    hypocenterWorker = null
}
const stationToInferredHypocenterSnapshot = station => ({
    id: station.id,
    latLng: [...station.latLng],
    triggerStamp: station.triggerStamp,
    updateStamp: station.updateStamp,
    ascend: station.ascend,
    level: station.level,
    isActive: station.isActive
})
const stationToInferredHypocenterPickSnapshot = station => ({
    pickId: `${station.id}:${station.triggerStamp}`,
    stationId: station.id,
    latLng: [...station.latLng],
    triggerStamp: station.triggerStamp,
    updateStamp: station.updateStamp,
    ascend: station.ascend,
    level: station.level
})
const updateInferredHypocentersInWorker = (pickCandidateStations, activeStations, inactiveStations, frameStamp) => {
    if(!isNiedHypoInfEnabled()) return
    const update = {
        frameStamp,
        triggerStations: createHypocenterTriggerSnapshots(stations),
        pickCandidates: pickCandidateStations.map(stationToInferredHypocenterPickSnapshot),
        activeStations: activeStations.map(stationToInferredHypocenterSnapshot),
        inactiveStations: [...inactiveStations].map(stationToInferredHypocenterSnapshot)
    }
    if(inFlightHypocenterRequestId !== null) {
        pendingHypocenterUpdate = mergeNiedHypocenterUpdates(pendingHypocenterUpdate, update)
        return
    }
    postHypocenterUpdate(update)
}
const postHypocenterUpdate = update => {
    const requestId = ++hypocenterRequestId
    inFlightHypocenterRequestId = requestId
    getHypocenterWorker().postMessage({
        type: 'update',
        requestId,
        ...update
    })
}
const postPendingHypocenterUpdate = () => {
    if(!pendingHypocenterUpdate) return
    const update = pendingHypocenterUpdate
    pendingHypocenterUpdate = null
    postHypocenterUpdate(update)
}
const getPickDisplayWave = pickResult => {
    if(pickResult.excludedReason === 'duplicate-phase') return 'D'
    if(pickResult.weight > 0 || pickResult.wave === 'O' || pickResult.wave === 'L') return pickResult.wave
    return null
}
const getFilterStageText = result => {
    const inferenceLevels = Array.isArray(result.inferenceFilterStageLevels) && result.inferenceFilterStageLevels.length > 0
        ? result.inferenceFilterStageLevels
        : [result.filterStageLevel ?? 0]
    return inferenceLevels.join(' -> ')
}
const renderInferredHypocenters = results => {
    if(inferredHypocenterMap !== statusStore.map) {
        destroyInferredHypocenterLayers()
        inferredHypocenterMap = statusStore.map
        if(inferredHypocenterMap) {
            inferredHypocenterLayers = L.layerGroup().addTo(inferredHypocenterMap)
            inferredHypocenterMap.on('zoomend moveend', layoutInferredHypocenterLabels)
        }
    }
    if(!isNiedHypoInfEnabled() || !inferredHypocenterMap || !Array.isArray(results)) {
        clearInferredHypocenters()
        return
    }
    const visibleResults = results
        .filter(result => result.hypocenter && Number.isFinite(result.score))
        .filter(shouldDisplayHypocenterResult)
    if(visibleResults.length) {
        statusStore.isActive.niedInfHypo = true
        requestMapDraw(inferredHypocenterMap, inferredHypocenterDrawKey, () => drawInferredHypocenters(visibleResults))
    }
    else clearInferredHypocenters()
    setView()
}
const drawInferredHypocenters = visibleResults => {
    inferredHypocenterLayers.clearLayers()
    inferredHypocenterLabelLayers = []
    visibleResults
        .forEach(result => {
            const { lat, lng, depth } = result.hypocenter
            const latLng = [lat, lng]
            const pickResults = Array.isArray(result.pickResults) ? result.pickResults : []
            const waveCounts = pickResults.reduce((counts, pickResult) => {
                const displayWave = getPickDisplayWave(pickResult)
                if(!displayWave) return counts
                counts[displayWave] = (counts[displayWave] || 0) + 1
                return counts
            }, {})
            const clusterStationCount = result.clusterStationCount ?? result.effectiveStationCount ?? 0
            const originTimeJst = Number.isFinite(result.originStamp) ? stampToTime(result.originStamp, 9) : '-'
            createInferredWaveLayers(latLng, result)
            L.marker(latLng, {
                icon: infHypoIcon,
                opacity: 1,
                interactive: false,
                pane: 'eewMarkerPane',
            }).addTo(inferredHypocenterLayers)
            const labelLayer = createInferredHypocenterLabelLayer(result, latLng, {
                lat,
                lng,
                depth,
                clusterStationCount,
                originTimeJst,
                waveCounts
            })
            if(labelLayer) {
                inferredHypocenterLabelLayers.push(labelLayer)
            }
        })
    layoutInferredHypocenterLabels()
}
const layoutInferredHypocenterLabels = () => {
    if(!inferredHypocenterMap || isMapZooming(inferredHypocenterMap)) return
    const placedBoxes = []
    const collisionGap = 4
    const edgePadding = 8
    const mapSize = getVisibleMapSize()
    inferredHypocenterLabelLayers.forEach(labelLayer => {
        const labelElement = labelLayer.getElement()?.firstElementChild
        if(!labelElement) return
        const width = labelElement.offsetWidth
        const height = labelElement.offsetHeight
        if(width <= 0 || height <= 0) return
        const point = inferredHypocenterMap.latLngToContainerPoint(labelLayer.getLatLng())
        const candidates = [
            { left: point.x - width / 2, top: point.y + inferredHypocenterLabelOffset, transform: `translate(-50%, ${inferredHypocenterLabelOffset}px)` },
            { left: point.x - width / 2, top: point.y - inferredHypocenterLabelOffset - height, transform: `translate(-50%, calc(-100% - ${inferredHypocenterLabelOffset}px))` },
            { left: point.x + inferredHypocenterLabelOffset, top: point.y - height / 2, transform: `translate(${inferredHypocenterLabelOffset}px, -50%)` },
            { left: point.x - inferredHypocenterLabelOffset - width, top: point.y - height / 2, transform: `translate(calc(-100% - ${inferredHypocenterLabelOffset}px), -50%)` }
        ].map(candidate => ({
            ...candidate,
            right: candidate.left + width,
            bottom: candidate.top + height
        }))
        const isNonOverlapping = candidate => placedBoxes.every(box =>
            candidate.right + collisionGap <= box.left ||
            candidate.left >= box.right + collisionGap ||
            candidate.bottom + collisionGap <= box.top ||
            candidate.top >= box.bottom + collisionGap
        )
        const isWithinMap = candidate =>
            candidate.left >= edgePadding &&
            candidate.top >= edgePadding &&
            candidate.right <= mapSize.x - edgePadding &&
            candidate.bottom <= mapSize.y - edgePadding
        const placement = candidates.find(candidate => isNonOverlapping(candidate) && isWithinMap(candidate)) ??
            candidates.find(isNonOverlapping) ??
            candidates.find(isWithinMap) ??
            candidates[0]
        labelElement.style.transform = placement.transform
        placedBoxes.push(placement)
    })
}
watch(isDrawerOpen, layoutInferredHypocenterLabels, { flush: 'post' })
const createInferredHypocenterLabelLayer = (result, latLng, labelInfo) => {
    const labelHtml = createInfLabelHtml(result, labelInfo)
    if(!labelHtml) return null
    return L.marker(latLng, {
        icon: L.divIcon({
            className: '',
            iconSize: null,
            iconAnchor: [0, 0],
            html: labelHtml
        }),
        // pane: 'eewMarkerPane',
        interactive: false
    }).addTo(inferredHypocenterLayers)
}
const shouldDisplayHypocenterResult = result => shouldDisplayInferredHypocenter(
    'niedNet', result, activeEewList, settingsStore.mainSettings.displaySeisNet.niedHypoInfAlwaysOn
)
const createInfLabelHtml = (result, labelInfo) => {
    const textInfoMode = settingsStore.effectiveNiedHypoInfTextInfo
    if(textInfoMode === 0) return ''
    const { lat, lng, depth, clusterStationCount, originTimeJst, waveCounts } = labelInfo
    const reportText = result.reportNum ?? '-'
    const stableText = result.stable ? '（稳定）' : ''
    const qualityText = result.qualityRank ? `质量${result.qualityRank}` : ''
    const detailedHtml = textInfoMode === 2 ? `
        <div style="opacity: 0.6;">
            latlng: ${lat.toFixed(1)}, ${lng.toFixed(1)}<br>
            clusterId: ${result.clusterId ?? '-'} / updates: ${result.updates ?? '-'}<br>
            effective: ${result.effectiveStationCount} (${result.effectivePickCount ?? '-'}) / qualityScore: ${result.qualityScore.toFixed(2)} / filter: ${getFilterStageText(result)}<br>
            loss: ${result.score.toFixed(2)} / rmse: ${result.rmse.toFixed(2)} / penalty: ${result.inactivePenalty.toFixed(2)} * ${result.inactivePenaltyWeight.toFixed(2)} + ${result.waveCountPenalty.toFixed(2)} + ${result.unexplainedPickPenalty.toFixed(2)}<br>
            scenario: ${result.scenario ?? '-'} / P: ${waveCounts.P || 0} S: ${waveCounts.S || 0} O: ${waveCounts.O || 0} D: ${waveCounts.D || 0}
        </div>
    ` : ''
    return `
        <div style="
            display: inline-block;
            width: max-content;
            max-width: 360px;
            padding: 8px 10px;
            color: #fff;
            -webkit-text-stroke: 0.35px #000000cc;
            paint-order: stroke fill;
            text-shadow: 0 0 2px #000000cc, 0 0 4px #000000aa, 1px 1px 2px #000000cc, -1px -1px 2px #000000cc;
            font-size: 12px;
            line-height: 1.25;
            text-align: center;
            overflow: hidden;
            pointer-events: none;
            white-space: nowrap;
            transform: translate(-50%, ${inferredHypocenterLabelOffset}px);
        ">
            <div style="font-size: 14px; font-weight: 700; line-height: 1.25; opacity: 0.8;">
                NIED震源推算 第${reportText}报${stableText}<br>
                ${originTimeJst} (+9)<br>
                深${depth.toFixed(0)}km<br>
                ${clusterStationCount}测站 ${qualityText}
            </div>
            ${detailedHtml}
        </div>
    `
}
const createInferredWaveLayers = (latLng, result) => {
    if(!Number.isFinite(result.originStamp)) return []
    if(!Number.isFinite(updateStamp)) return []
    const passedTime = (updateStamp - result.originStamp) / 1000
    if(!Number.isFinite(passedTime) || passedTime < 0) return []
    return [
        createInferredWaveLayer(latLng, result.hypocenter.depth, passedTime, true, 'white'),
        createInferredWaveLayer(latLng, result.hypocenter.depth, passedTime, false, 'var(--swave-orange)')
    ].filter(Boolean)
}
const createInferredWaveLayer = (latLng, depth, passedTime, isPWave, color) => {
    let waveInfo = calcWaveDistance(travelTimes.jma2001, isPWave, depth, passedTime)
    if(waveInfo.radius > 2000) waveInfo = calcWaveDistance(travelTimes.jb, isPWave, depth, passedTime)
    if(!Number.isFinite(waveInfo.radius) || waveInfo.radius <= 0) return null
    return L.circle(latLng, {
        radius: waveInfo.radius * 1000,
        color,
        weight: 2,
        opacity: 1,
        fill: false,
        dashArray: '8 8',
        interactive: false,
        pane: 'wavePane'
    }).addTo(inferredHypocenterLayers)
}
const clearInferredHypocenters = () => {
    cancelMapDraw(inferredHypocenterMap, inferredHypocenterDrawKey)
    inferredHypocenterLayers?.clearLayers()
    inferredHypocenterLabelLayers = []
    statusStore.isActive.niedInfHypo = false
    statusStore.inferredHypocenterResults.nied = []
}
const destroyInferredHypocenterLayers = () => {
    inferredHypocenterMap?.off('zoomend moveend', layoutInferredHypocenterLabels)
    clearInferredHypocenters()
    inferredHypocenterLayers?.remove()
    inferredHypocenterLayers = null
    inferredHypocenterMap = null
}
const chainActivate = (seedStation, activeStations, checkedStations)=>{
    if(!hasValidTriggerStamp(seedStation)) return
    const pendingStations = new Set([seedStation])
    while(pendingStations.size > 0){
        const currentStation = pendingStations.values().next().value
        pendingStations.delete(currentStation)
        checkedStations.add(currentStation)
        activeStations.add(currentStation)
        adjStationIds[currentStation.id].forEach(id=>{
            const neighbor = stations[id]
            if(checkedStations.has(neighbor) || pendingStations.has(neighbor)) return
            if(neighbor.activity <= 0) return
            if(!isStationTriggerCompatible(currentStation, neighbor)) return
            pendingStations.add(neighbor)
        })
    }
}
const renderAll = ()=>{
    if(useStationCanvasRenderer.value) {
        stationCanvasLayer?.redraw()
        return
    }
    stations.forEach(station=>{
        station.render()
    })
}
const initStationCanvasLayer = () => {
    if(!useStationCanvasRenderer.value) return
    if(!map || stationCanvasLayer || stations.length === 0) return
    stationCanvasLayer = new NiedStationCanvasLayer(stations).addTo(map)
}
const initGridCanvasLayer = () => {
    if(!map || gridCanvasLayer) return
    gridCanvasLayer = new NiedGridCanvasLayer(grids.value).addTo(map)
}
let fetchStationInterval, requestInterval, delayInterval
let disableReloadTimer, enableReloadTimer
let reloadStarted = false
let fetchingStationList = false
const fetchStationList = async () => {
    if(stopped || fetchingStationList) return
    fetchingStationList = true
    try {
        let res = null
        const firstNodeIndex = nodeIndex
        for(let attempt = 0; attempt < seisNetUrls.nied.nodes.length; attempt++) {
            const node = seisNetUrls.nied.nodes[(firstNodeIndex + attempt) % seisNetUrls.nied.nodes.length]
            res = await Http.get(`${node}/${seisNetUrls.nied.stationList}?time=${Date.now()}`,
                { timeout: stationListTimeoutMs })
            if(stopped) return
            if(typeof res?.siteConfigId === 'string' && res.siteConfigId.length > 0 &&
                Array.isArray(res.items) && res.items.length > 0 && res.items.every(item =>
                    Array.isArray(item) && item.length === 2 && item.every(Number.isFinite))) break
            res = null
        }
        if(res) {
            clearInterval(fetchStationInterval)
            const list = res.items

            //使用NIED的测站数据提高经纬度精度
            let searchIndex = -1
            const maxTry = 10
            for(let stationIndex = 0; stationIndex < list.length; stationIndex++){
                const previousIndex = searchIndex
                const targetLat = exactRound(list[stationIndex][0], 1)
                const targetLng = exactRound(list[stationIndex][1], 1)
                let possibleSite = null
                let found = false
                for(let attempt = 0; attempt < maxTry; attempt++) {
                    searchIndex++
                    if(searchIndex >= niedSitePub.length) break
                    possibleSite = niedSitePub[searchIndex]
                    const { latitude, longitude } = possibleSite
                    if(exactRound(latitude, 1) == targetLat && exactRound(longitude, 1) == targetLng) {
                        found = true
                        break
                    }
                }
                if(found) {
                    const { latitude, longitude } = possibleSite
                    list[stationIndex] = [latitude, longitude]
                } else {
                    searchIndex = previousIndex
                    console.log(`未匹配的测站经纬度: ${list[stationIndex]}`)
                }
            }

            const listChanged = JSON.stringify(list) !== JSON.stringify(stationList)
            const initialFrame = pendingStationFrame?.generation === requestGeneration &&
                pendingStationFrame.siteConfigId == res.siteConfigId &&
                pendingStationFrame.intensity.length === list.length &&
                (!siteConfigId.value || (!listChanged && siteConfigId.value == res.siteConfigId))
                ? pendingStationFrame : null
            requestGeneration++
            frameQueue.reset(pendingTimelineSwitch ? null : latestFrameStamp)
            pendingStationFrame = initialFrame ? { ...initialFrame, generation: requestGeneration } : null
            siteConfigId.value = res.siteConfigId
            if(listChanged) {
                stationList.splice(0, stationList.length, ...list)
            }
        }
    } catch (err) {
        console.log(err);
    }
    finally {
        fetchingStationList = false
    }
}
const clearAbnormalList = () => 
    Object.keys(abnormalNiedStations).forEach(key => delete abnormalNiedStations[key])
const scheduleTimelineSwitch = () => {
    pendingStationFrame = null
    requestGeneration++
    resetRequestFailures()
    frameQueue.reset()
    pendingTimelineSwitch = true
    stations.forEach(station => {
        station.recentLevel.length = 0
    })
    clearAbnormalList()
    cancelMapDraw(inferredHypocenterMap, inferredHypocenterDrawKey)
    resetHypocenterWorker()
}
const commitFrame = frame => {
    const { timestamp: frameStamp, frameTime, intensity, generation, siteConfigId: frameConfigId } = frame
    if(stopped || generation != requestGeneration) return false
    if(!Number.isFinite(frameStamp) || typeof frameTime !== 'string' ||
        typeof intensity !== 'string' || intensity.length === 0 || !frameConfigId) return false
    if(siteConfigId.value && (frameConfigId != siteConfigId.value || intensity.length !== stationList.length)) return false
    const isFirstFrameAfterTimelineSwitch = pendingTimelineSwitch
    if(!isFirstFrameAfterTimelineSwitch && latestFrameStamp !== null && frameStamp <= latestFrameStamp) return false
    if(stations.length === 0) {
        if(!pendingStationFrame || frameStamp >= pendingStationFrame.timestamp) pendingStationFrame = frame
        return false
    }
    if(stationList.length !== stations.length || intensity.length !== stations.length) return false
    stationData.value = intensity.split('')
    const timeDiff = latestFrameStamp === null || isFirstFrameAfterTimelineSwitch
        ? 0 : frameStamp - latestFrameStamp
    if(timeDiff > 1000) {
        const popNum = Math.min(Math.round(timeDiff / 1000) - 1, 60)
        const noDataArr = Array(popNum).fill(-1)
        stations.forEach(station => {
            station.recentLevel.unshift(...noDataArr)
            station.recentLevel.splice(station.maxRecentLength)
        })
    }
    if(timeDiff > 10000) stations.forEach(station => { station.isActive = false })
    if(isFirstFrameAfterTimelineSwitch) {
        stations.forEach(station => {
            station.ascend = 0
            station.triggerStamp = 0
            station.activity = 0
            station.isActive = false
            clearTimeout(station.activeTimer)
        })
        clearInferredHypocenters()
    }
    update(frameStamp)
    pendingStationFrame = null
    pendingTimelineSwitch = false
    latestFrameStamp = frameStamp
    niedUpdateTime.value = frameTime.replace('T', ' ')
    return true
}
onMounted(()=>{
    fetchStationInterval = setInterval(fetchStationList, stationListRetryIntervalMs);
    fetchStationList()
    requestInterval = setInterval(async () => {
        if(stopped) return
        const generation = requestGeneration
        const time = getTimeNumberString(9, -delay.value)
        const targetTime = `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}T`
            + `${time.slice(8, 10)}:${time.slice(10, 12)}:${time.slice(12, 14)}`
        const targetStamp = timeToStamp(targetTime, 9)
        const ticket = frameQueue.begin(targetStamp)
        const request = { id: ++requestId, generation, nodeGeneration, targetStamp, ticket,
            isRealtime: statusStore.seisNetReplayDelay === 0 }
        let frame = null
        try {
            const date = time.slice(0, 8)
            const node = seisNetUrls.nied.nodes[nodeIndex]
            const res = await getData(`${node}/${seisNetUrls.nied.stationData}/${date}/${time}.json`, request)
            if(stopped || generation != requestGeneration || !frameQueue.isPending(ticket)) return
            if(res?.status == 200) {
                const data = res.data
                if(!siteConfigId.value || data.realTimeData.siteConfigId == siteConfigId.value) {
                    if(typeof data.realTimeData.dataTime !== 'string' || typeof data.realTimeData.intensity !== 'string') return
                    const frameTime = data.realTimeData.dataTime.slice(0, -6)
                    const frameStamp = timeToStamp(frameTime, 9)
                    if(!Number.isFinite(frameStamp)) return
                    const isFirstFrameAfterTimelineSwitch = pendingTimelineSwitch
                    if(!isFirstFrameAfterTimelineSwitch && latestFrameStamp !== null && frameStamp <= latestFrameStamp) return

                    frame = { timestamp: frameStamp, frameTime, intensity: data.realTimeData.intensity,
                        siteConfigId: data.realTimeData.siteConfigId, generation }
                }
                else if(siteConfigId.value && request.isRealtime){
                    clearInterval(requestInterval)
                    ElMessage({
                        message: 'NIED站点数据已更新，正在重新加载。此过程可能重复数次，请耐心等待。',
                        type: 'warning',
                    })
                    disableReloadTimer = setTimeout(() => {
                        if(stopped) return
                        reloadStarted = true
                        statusStore.isNiedUpdating = true
                        settingsStore.mainSettings.displaySeisNet.niedNet = false
                    }, 0);
                    enableReloadTimer = setTimeout(() => {
                        if(!reloadStarted) return
                        settingsStore.mainSettings.displaySeisNet.niedNet = true
                        statusStore.isNiedUpdating = false
                        reloadStarted = false
                    }, 5000);
                }
            }
        } catch (err) {
            console.log(err);
        }
        finally {
            frameQueue.finish(ticket, frame)
        }
    }, requestIntervalMs);
    document.addEventListener('visibilitychange', handleVisibilityChange)
})
let unwatchGrids, unwatchStationList, unwatchRender, unwatchDelay
watch(()=>statusStore.map, newVal=>{
    if(newVal !== null){
        map = newVal
        initStationCanvasLayer()
        initGridCanvasLayer()
        map.on('zoomend', renderAll)
        unwatchStationList = watch(stationList, newVal=>{
            if(stopped || newVal.length === 0) return
            terminateHypocenterWorker()
            clearInferredHypocenters()
            stations.forEach(station => station.terminate())
            stations.length = 0
            Object.keys(adjStationIds).forEach(key => delete adjStationIds[key])
            Object.keys(adjStations4Hypo).forEach(key => delete adjStations4Hypo[key])
            const latLngs = stationList.map(latLng => [...latLng])
            const distanceMatrix = []
            triggerDiffToleranceMatrix.length = 0
            for(let stationIndex = 0; stationIndex < latLngs.length; stationIndex++){
                const distances = []
                distanceMatrix[stationIndex] = new Float64Array(latLngs.length)
                for(let neighborIndex = 0; neighborIndex < latLngs.length; neighborIndex++){
                    let distance
                    if(neighborIndex < stationIndex) {
                        distance = distanceMatrix[neighborIndex][stationIndex]
                    }
                    else if(neighborIndex == stationIndex) {
                        distance = 0
                    }
                    else {
                        distance = calcDistanceKm(latLngs[stationIndex], latLngs[neighborIndex])
                    }
                    distanceMatrix[stationIndex][neighborIndex] = distance
                    distances.push({ id: neighborIndex, distance })
                }
                const sortedDistances = distances.sort((first, second) => first.distance - second.distance)
                const nearbyDistances = sortedDistances.filter(obj => obj.distance <= 30)
                if(nearbyDistances.length <= 1) {
                    const candidate = sortedDistances.find(obj => obj.distance > 30 && obj.distance <= 40)
                    if(candidate) nearbyDistances.push(candidate)
                }
                nearbyDistances.splice(nearbyLength)
                adjStationIds[stationIndex] = nearbyDistances.map(obj => obj.id)
                const hypoDirectionCounts = Object.fromEntries(bearingDirections.map(direction => [direction, 0]))
                const hypoDistances = sortedDistances.filter(obj => {
                    if(obj.distance > 30) return false
                    if(obj.id === stationIndex) return true
                    const direction = calcBearingDirection(latLngs[stationIndex], latLngs[obj.id])
                    if(direction) hypoDirectionCounts[direction]++
                    return true
                })
                sortedDistances
                    .filter(obj => obj.distance > 30 && obj.distance <= 300)
                    .some(obj => {
                        if(bearingDirections.every(direction => hypoDirectionCounts[direction] >= minHypocenterNeighborsPerDirection)) return true
                        const direction = calcBearingDirection(latLngs[stationIndex], latLngs[obj.id])
                        if(!direction || hypoDirectionCounts[direction] >= minHypocenterNeighborsPerDirection) return false
                        hypoDistances.push(obj)
                        hypoDirectionCounts[direction]++
                        return bearingDirections.every(direction => hypoDirectionCounts[direction] >= minHypocenterNeighborsPerDirection)
                    })
                adjStations4Hypo[stationIndex] = hypoDistances.map(obj => ({
                    stationId: obj.id,
                    distance: obj.distance
                }))
            }
            distanceMatrix.forEach(distanceRow => {
                triggerDiffToleranceMatrix.push(distanceRow.map(distance =>
                    distance / triggerCompatibilityConfig.waveSpeedKmPerSecond * 1000 +
                    triggerCompatibilityConfig.fixedToleranceMilliseconds
                ))
            })
            stationDistanceTable = {
                indexes: Object.fromEntries(stationList.map((latLng, index) => [index, index])),
                rows: distanceMatrix
            }
            stationList.forEach((latLng, index)=>{
                const station = reactive(new NiedStation(map, index, latLng, 'c', useStationCanvasRenderer.value))
                stations.push(station)
            })
            initStationCanvasLayer()
            renderAll()
            clearAbnormalList()
            if(pendingStationFrame) {
                const frame = pendingStationFrame
                pendingStationFrame = null
                commitFrame(frame)
            }
        }, { immediate: true })
        unwatchGrids = watch(grids, (newVal)=>{
            let maxLevel = -1
            gridCanvasLayer?.setGrids(newVal)
            newVal.forEach(item => {
                if(item.level > maxLevel) {
                    maxLevel = item.level
                }
                if(item.level > periodMaxLevel) periodMaxLevel = item.level
            })
            niedPeriodMaxShindo.value = getShindoFromLevel(periodMaxLevel)
            niedPeriodBarClass.value = maxLevel >= 0 ? NiedGridCanvasLayer.getGridColorByLevel(maxLevel) : 'gray'
            statusStore.isActive.niedNet = newVal.length > 0
        }, { immediate: true })
        unwatchRender = watch(
            ()=>`${settingsStore.mainSettings.displaySeisNet.style}
            |${settingsStore.mainSettings.displaySeisNet.displayNiedShindo}
            |${settingsStore.mainSettings.displaySeisNet.hideNoData}
            |${simpleIcon.value}
            |${settingsStore.mainSettings.displaySeisNet.displayShindo0}`, 
            renderAll
        )
    }
}, { immediate: true })
watch(() => isNetworkPeriodActive('niedNet', statusStore.isActive), newVal=>{
    if(newVal){
        if(periodMaxLevel == -1){
            periodMaxLevel = 0
            niedPeriodMaxShindo.value = getShindoFromLevel(periodMaxLevel)
        }
    }
    else{
        periodMaxLevel = -1
        niedPeriodMaxShindo.value = getShindoFromLevel(periodMaxLevel)
    }
}, { immediate: true })
watch(() => grids.value.length, () => setView())
watch(
    () => isNiedHypoInfEnabled(),
    enabled => {
        if(enabled) return
        terminateHypocenterWorker()
        clearInferredHypocenters()
    },
    { immediate: true }
)
let shake1Notified = false, shake2Notified = false
let focused = false
watch(currentMaxShindo, (newVal, oldVal)=>{
    if(newVal > oldVal){
        if(settingsStore.mainSettings.onShake.sound){
            const type = `shindo${newVal}`
            playSound(type)
        }
        if(settingsStore.mainSettings.onShake.notification){
            if(newVal >= 1 && newVal <= 3 && !shake1Notified){
                sendMyNotification('揺れを検出', 
                    '揺れに注意してください。', 
                    iconUrls.caution
                )
                shake1Notified = true
            }
            else if(newVal >= 4 && !shake2Notified){
                sendMyNotification('強い揺れを検出', 
                    '強い揺れに警戒してください。', 
                    iconUrls.warn
                )
                shake1Notified = true
                shake2Notified = true
            }
        }
        if(settingsStore.mainSettings.onShake.focus){
            if(newVal >= 1 && !focused){
                focusWindow()
                focused = true
            }
        }
        handleTempEqlists(0)
    }
    else{
        shake1Notified = false
        shake2Notified = false
        focused = false
    }
})
unwatchDelay = watch(()=>statusStore.seisNetReplayDelay, (newVal, oldVal)=>{
    if(oldVal !== undefined) scheduleTimelineSwitch()
    clearInterval(delayInterval)
    if(newVal > 0){
        delay.value = newVal * 60000
    }
    else{
        delay.value = defaultDelay
        delayInterval = setInterval(() => {
            if(delay.value <= delayFastDecreaseThreshold) delay.value -= delaySlowDecreaseStep
            else delay.value -= delayFastDecreaseStep
        }, delayDecreaseIntervalMs);
    }
}, { immediate: true, flush: 'sync' })
watch(() => settingsStore.mainSettings.displaySeisNet.httpDataPriority, () => {
    pendingStationFrame = null
    requestGeneration++
    frameQueue.reset(pendingTimelineSwitch ? null : latestFrameStamp)
}, { flush: 'sync' })
onBeforeUnmount(()=>{
    stopped = true
    pendingStationFrame = null
    requestGeneration++
    frameQueue.reset()
    clearInterval(fetchStationInterval)
    clearInterval(requestInterval)
    clearInterval(delayInterval)
    clearTimeout(disableReloadTimer)
    if(!reloadStarted) clearTimeout(enableReloadTimer)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    if(unwatchGrids) unwatchGrids()
    if(unwatchStationList) unwatchStationList()
    if(unwatchRender) unwatchRender()
    if(unwatchDelay) unwatchDelay()
    if(map) {
        map.off('zoomend', renderAll)
        if(stationCanvasLayer && map.hasLayer(stationCanvasLayer)) map.removeLayer(stationCanvasLayer)
        if(gridCanvasLayer && map.hasLayer(gridCanvasLayer)) map.removeLayer(gridCanvasLayer)
        map.eachLayer(layer=>{
            if(layer.options.pane == 'niedGridPane' || layer.options.pane?.includes('niedStationPane')){
                map.removeLayer(layer)
            }
        })
    }
    stationCanvasLayer = null
    gridCanvasLayer = null
    stations.forEach((station, index)=>{
        station.terminate()
        stations[index] = null
    })
    stations.length = 0
    clearAbnormalList()
    terminateHypocenterWorker()
    destroyInferredHypocenterLayers()
    statusStore.isActive.niedNet = false
})
</script>

<style lang="scss" scoped>

</style>
