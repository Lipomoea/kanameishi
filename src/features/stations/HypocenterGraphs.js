import { shallowRef, watch } from 'vue'
import { calcReachTime, getTravelTimeNodes, selectTravelTimeTable } from '../../utils/WaveTravel.js'

const nearTable = selectTravelTimeTable(0)

export const summarizePicks = (result, calcDistanceKm, previous) => {
    const counts = { P: 0, S: 0, O: 0, D: 0 }
    const points = calcDistanceKm ? [] : null
    const { lat, lng, depth } = result.hypocenter
    let maxDistance = 0, minTime = 0, maxTime = 1
    const picks = result.pickResults ?? []
    for(const item of picks) {
        const wave = item.excludedReason === 'duplicate-phase' ? 'D' : item.wave
        const used = item.weight > 0 && (wave === 'P' || wave === 'S')
        if(used || wave === 'O' || wave === 'D') counts[wave]++
        if(!points) continue
        const { pick } = item
        const distance = wave === 'D' ? calcDistanceKm([lat, lng], pick.latLng) : item.distance
        const time = (pick.triggerStamp - result.originStamp) / 1000
        if(!Number.isFinite(distance) || !Number.isFinite(time)) continue
        maxDistance = Math.max(maxDistance, distance)
        minTime = Math.min(minTime, time)
        maxTime = Math.max(maxTime, time)
        points.push({ distance, time, level: pick.maxLevel, used })
    }
    if(!points) return { counts }
    const cached = previous?.depth === depth ? previous : null
    const table = selectTravelTimeTable(maxDistance)
    const nearNodes = cached?.nearNodes ?? getTravelTimeNodes(nearTable, depth)
    const farNodes = cached?.farNodes ?? (table === nearTable ? null : getTravelTimeNodes(table, depth))
    const { distances, sTimes } = table === nearTable ? nearNodes : farNodes
    const end = distances.findIndex(distance => distance > 0 && distance >= maxDistance)
    if(end >= 0) maxDistance = distances[end]
    const endTime = end >= 0 ? sTimes[end] : calcReachTime(false, depth, maxDistance)
    maxTime = Math.ceil(Math.max(maxTime, endTime) / 5) * 5
    return {
        total: picks.length, counts, points, lat, lng, depth, nearNodes, farNodes,
        maxDistance, minTime: Math.floor(minTime), maxTime
    }
}

export const useHypocenterGraphs = (settings, calcDistanceKm) => {
    const graphs = shallowRef([])
    const enabled = {
        nied: () => settings.effectiveNiedHypoInfShowGraph,
        palert: () => settings.effectivePalertHypoInfShowGraph
    }
    const clear = source => {
        if(graphs.value.some(graph => graph.source === source)) {
            graphs.value = graphs.value.filter(graph => graph.source !== source)
        }
    }
    for(const source of Object.keys(enabled)) {
        watch(enabled[source], active => {
            if(!active) clear(source)
        }, { flush: 'sync' })
    }
    const update = (source, results) => {
        if(!enabled[source]()) return
        const previous = graphs.value
        const current = new Map()
        for(const result of results) {
            const { clusterId, updates, rmse } = result
            const existing = previous.find(graph => graph.source === source && graph.clusterId === clusterId)
            const graph = existing && existing.updates === updates && existing.rmse === rmse
                ? existing
                : { source, clusterId, updates, rmse, ...summarizePicks(result, calcDistanceKm, existing) }
            current.set(clusterId, graph)
        }
        const ordered = []
        for(const graph of previous) {
            if(graph.source !== source) ordered.push(graph)
            else if(current.has(graph.clusterId)) ordered.push(current.get(graph.clusterId))
        }
        for(const graph of current.values()) {
            if(!ordered.includes(graph)) ordered.push(graph)
        }
        if(previous.length !== ordered.length || ordered.some((graph, index) => graph !== previous[index])) {
            graphs.value = ordered
        }
        return current
    }
    return { graphs, update, clear }
}
