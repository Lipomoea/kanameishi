import KDBush from 'kdbush'
import { around } from 'geokdbush'
import { calcBearingDeg, calcDistanceKm, toRadians } from '../../utils/Geo.js'

const localRadius = 30
const waveSpeedKmPerSecond = 3.5
const fixedToleranceMilliseconds = 2000

function createDetectionRow(neighbors) {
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

// A box query avoids sorting candidates twice. One degree of latitude is
// over 110 km. Using the highest reachable latitude also bounds longitude
// conservatively along the entire path. The exact cutoff is applied below.
function queryCandidates(index, lat, lng, radius) {
    const latDelta = radius / 110
    const maxLatitude = Math.abs(lat) + latDelta
    const lngDelta = latDelta / Math.cos(toRadians(maxLatitude))
    if(maxLatitude >= 90 || Math.abs(lng) + lngDelta >= 180) {
        return around(index, lng, lat, Infinity, radius)
    }
    return index.range(lng - lngDelta, lat - latDelta, lng + lngDelta, lat + latDelta)
}

// The spatial index is temporary. Use the project's distance for cutoffs and
// tie-break by roster order, including stations at identical coordinates.
function createQuery(coords, ids) {
    const index = new KDBush(coords.length, 16)
    for(const [lat, lng] of coords) index.add(lng, lat)
    index.finish()
    // Tag accepted neighbors by center so wider queries only process new links.
    const seen = new Uint32Array(coords.length)
    return (center, radius) => {
        const [lat, lng] = coords[center]
        const neighbors = []
        for(const i of queryCandidates(index, lat, lng, radius)) {
            if(seen[i] === center + 1) continue
            const distance = calcDistanceKm(coords[center], coords[i])
            if(distance > radius) continue
            seen[i] = center + 1
            neighbors.push({ index: i, stationId: ids ? ids[i] : i, distance })
        }
        return neighbors.sort((a, b) => a.distance - b.distance || a.index - b.index)
    }
}

function buildAdjacency(coords, ids, { radii, minDetection, maxDetection, perDirection }) {
    const query = createQuery(coords, ids)
    const detection = {}, hypocenter = {}
    for(let i = 0; i < coords.length; i++) {
        const id = ids ? ids[i] : i
        const selected = []
        const counts = [0, 0, 0, 0]
        for(const radius of radii) {
            const candidates = query(i, radius)
            if(radius === radii[0]) {
                // Only the 40 km pass may fill a sparse detection neighborhood.
                let local = 0
                while(local < candidates.length && candidates[local].distance <= localRadius) local++
                const size = Math.min(maxDetection, Math.max(minDetection, local))
                detection[id] = createDetectionRow(candidates.slice(0, size))
            }
            for(const candidate of candidates) {
                if(candidate.distance > localRadius && counts.every(count => count >= perDirection)) break
                // Include the station itself without crediting a compass direction.
                if(candidate.index !== i) {
                    const bearing = calcBearingDeg(coords[i], coords[candidate.index])
                    const sector = Math.floor(((bearing + 45) % 360) / 90)
                    if(candidate.distance > localRadius && counts[sector] >= perDirection) continue
                    counts[sector]++
                }
                selected.push(candidate)
            }
            if(counts.every(count => count >= perDirection)) break
        }
        hypocenter[id] = createHypocenterRow(selected)
    }
    return { detection, hypocenter }
}

export function buildNiedAdjacency(stationList) {
    const coords = stationList.map(([lat, lng]) => [lat, lng])
    return buildAdjacency(coords, null, {
        radii: [40, 100, 300], minDetection: 2, maxDetection: 6, perDirection: 2
    })
}

export function buildPalertAdjacency(stations) {
    const ids = Object.keys(stations)
    const coords = ids.map(id => [...stations[id].latLng])
    return buildAdjacency(coords, ids, {
        radii: [40, 100], minDetection: 4, maxDetection: Infinity, perDirection: 3
    })
}

export function buildKmaAdjacency(stationList) {
    // KMA passes the feed through. Keep numeric strings from concatenating with the box size.
    const coords = stationList.map(({ latitude, longitude }) => [Number(latitude), Number(longitude)])
    const query = createQuery(coords)
    const detection = {}
    for(let i = 0; i < coords.length; i++) {
        detection[i] = query(i, localRadius).map(n => n.stationId)
    }
    return detection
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
