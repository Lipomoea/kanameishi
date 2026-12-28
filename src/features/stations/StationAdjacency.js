const waveSpeedKmPerSecond = 3.5
const fixedToleranceMilliseconds = 2000

export function createDetectionRow(neighbors) {
    return {
        ids: neighbors.map(n => n.stationId),
        tolerances: Float64Array.from(neighbors, n =>
            n.distance / waveSpeedKmPerSecond * 1000 + fixedToleranceMilliseconds)
    }
}

export function createHypocenterRow(neighbors) {
    return {
        ids: neighbors.map(n => n.stationId),
        distances: Float64Array.from(neighbors, n => n.distance)
    }
}

export const hasValidTriggerStamp = station =>
    Number.isFinite(station.triggerStamp) && station.triggerStamp > 0

export function isStationTriggerCompatible(center, neighbor, tolerance) {
    return hasValidTriggerStamp(center) && hasValidTriggerStamp(neighbor) &&
        Number.isFinite(tolerance) && Math.abs(center.triggerStamp - neighbor.triggerStamp) <= tolerance
}

// The threshold uses every eligible station. Read the tolerance at the original
// neighbor index even when other stations are excluded or have no valid trigger.
export function getDetectionNeighbors(center, row, stations, eligible) {
    let count = 0
    const compatible = []
    if(row) {
        for(let i = 0; i < row.ids.length; i++) {
            const neighbor = stations[row.ids[i]]
            if(!eligible(neighbor)) continue
            count++
            if(neighbor.activity > 0 && isStationTriggerCompatible(center, neighbor, row.tolerances[i])) {
                compatible.push(neighbor)
            }
        }
    }
    return { count, compatible }
}
