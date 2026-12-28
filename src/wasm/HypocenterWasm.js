import travelTimes from '../utils/TravelTimes.js'

// Use the host's trigonometry for identical rounding at JS phase/score boundaries.
// No wasm-bindgen, shared memory or cross-origin isolation is required.
export const wasmUrl = new URL('../../src-wasm/target/wasm32-unknown-unknown/release/hypocenter.wasm', import.meta.url)

// One instance per Worker, independent of finder resets. Never wait for a
// download on the warning path. A fit that has already begun stays synchronous.
export function createWorkerSolver(load = createHypocenterWasm) {
    if(import.meta.env?.VITE_HYPOCENTER_BACKEND === 'js') return null
    let engine
    const disable = error => {
        engine = null
        console.warn('Hypocenter WASM unavailable, using JS', error)
    }
    load().then(value => { engine = value }).catch(disable)
    return {
        solve(...args) {
            if(!engine) return null
            try {
                return engine.solve(...args)
            } catch(error) {
                disable(error)
                return null
            }
        }
    }
}

export async function createHypocenterWasm(bytes) {
    if(!bytes) {
        const response = await fetch(wasmUrl)
        if(!response.ok) throw new Error('Hypocenter WASM HTTP ' + response.status)
        bytes = await response.arrayBuffer()
    }
    const { instance } = await WebAssembly.instantiate(bytes, {
        env: { js_sin: Math.sin, js_cos: Math.cos, js_atan2: Math.atan2 }
    })
    return new HypocenterWasm(instance.exports)
}

class HypocenterWasm {
    constructor(exports) {
        if(exports.abi_version() !== 1) throw new Error('Incompatible hypocenter ABI')
        this.exports = exports
        const tables = [travelTimes.jma2001, travelTimes.jb]
        const size = tables.reduce((sum, { depths, distances }) => sum + 2 + depths.length +
            distances.length + 2 * depths.length * distances.length, 0)
        const buffer = this.input(size)
        let offset = 0
        for(const { depths, distances, p_times, s_times } of tables) {
            for(const row of [[depths.length, distances.length], depths, distances, ...p_times, ...s_times]) {
                buffer.set(row, offset)
                offset += row.length
            }
        }
        exports.init_tables()
    }

    input(length) {
        // reserve_input can grow linear memory and detach any previous view.
        const ptr = this.exports.reserve_input(length)
        return new Float64Array(this.exports.memory.buffer, ptr, length)
    }

    output(length) {
        return new Float64Array(this.exports.memory.buffer, this.exports.output_ptr(), length)
    }

    solve(finder, picks, initial, maps, previous) {
        const { parameters: p, profile } = finder
        const context = finder.createInactivePenaltyContext(picks)
        const inactive = context.stationCount >= p.penaltyZeroWeightStationCount ? []
            : finder.getInactivePenaltyCandidates(picks).filter(s => Number.isFinite(s.updateStamp))
        const seed = initial || { ...finder.calcInitialHypocenterLatLng(picks), depth: p.initialDepth }
        // Match model::Input::read. Flatten the tiny profile once per fit and
        // stream the two variable-length station sections into linear memory.
        const header = [
            p.minDepth, p.maxDepth, p.maxHypocenterSearchIterations, p.minInferenceStationCount,
            p.minReliablePickCount, p.duplicatePickResidualTieTolerance, p.unexplainedPickPenaltyWeight,
            p.penaltyReferenceQuantile, p.waveCountPenaltySlope ?? 1,
            p.minGreedyOutlierPickCount, p.residualOutlierToleranceRatio, p.minResidualThreshold,
            p.defaultWaveCountPenaltyConfig.thresholdRatio, p.defaultWaveCountPenaltyConfig.maxPenalty,
            p.hypocenterSearchSteps.length
        ]
        for(const step of p.hypocenterSearchSteps) header.push(step.degree, step.depth)
        header.push(p.inheritedOutlierFilterStages.length)
        for(const stage of p.inheritedOutlierFilterStages) {
            const config = stage.waveCountPenalty ?? p.defaultWaveCountPenaltyConfig
            header.push(stage.level, stage.minCount, stage.ratio, stage.minResidual,
                stage.minRemainingInheritedRatio, stage.maxMeanResidual ?? Infinity,
                config.thresholdRatio, config.maxPenalty)
        }
        for(const phase of ['P','S']) {
            const old = previous?.[phase]
            const center = Number.isFinite(old?.score) && old.hypocenter ? old.hypocenter : seed
            header.push(center.lat, center.lng, center.depth ?? p.initialDepth)
        }
        header.push(context.stationCount, context.inactivePenaltyWeight, picks.length)
        const data = this.input(header.length + picks.length * 10 + 1 + inactive.length * 2)
        data.set(header)
        let i = header.length
        const stations = new Map()
        const order = new Map(picks.map(pick => pick.pickId).sort().map((id, k) => [id, k]))
        for(const pick of picks) {
            const { stationId, pickId, latLng, triggerStamp, maxAscend } = pick
            if(!stations.has(stationId)) stations.set(stationId, stations.size)
            // Malformed input uses the legacy rules for this fit only. Do not
            // disable a healthy instance for subsequent frames.
            if(!validPoint(latLng) || !finder.hasValidTriggerStamp(pick)) return null
            data[i++] = stations.get(stationId)
            data[i++] = latLng[0]
            data[i++] = latLng[1]
            data[i++] = triggerStamp
            data[i++] = finder.getPickWeight(pick)
            data[i++] = profile.getEffectivePickStrength({ pick, maxAscend })
            data[i++] = order.get(pickId)
            data[i++] = Number(profile.isPenaltyReferencePick(pick))
            data[i++] = encodeWave(maps?.P?.get(pickId))
            data[i++] = encodeWave(maps?.S?.get(pickId))
        }
        data[i++] = inactive.length
        for(const station of inactive) {
            if(!validPoint(station.latLng)) return null
            data[i++] = station.latLng[0]
            data[i++] = station.latLng[1]
        }
        const output = this.output(this.exports.solve())
        return decode(output, finder, picks, context.inactivePenaltyWeight)
    }
}

const validPoint = point => Number.isFinite(point?.[0]) && Number.isFinite(point?.[1])
const encodeWave = wave => wave === 'P' ? 1 : wave === 'S' ? 2 : 0
const phases = ['P','S','L','O']

// Reconstruct JS snapshots for the two winning paths only. Cluster state and
// the original provider-specific fields never cross the WASM boundary.
function decode(data, finder, picks, inactivePenaltyWeight) {
    let i = 0
    function branch(firstWave) {
        const center = { lat: data[i++], lng: data[i++], depth: data[i++] }
        const last = data[i++]
        const lastWave = last === 2 ? null : phases[last]
        const firstLevel = data[i++], filterStageLevel = data[i++]
        const inferenceFilterStageLevels = data[i++] ? [firstLevel, filterStageLevel] : [firstLevel]
        const duplicateFailure = data[i++] === 1
        const originStamp = data[i++], rmse = data[i++], inactivePenalty = data[i++]
        const unexplainedPickPenalty = data[i++], searchScore = data[i++], waveCountPenalty = data[i++]
        const count = data[i++]
        if(count !== 0 && count !== picks.length) throw new Error('Invalid WASM pick count')
        const pickResults = []
        for(let j = 0; j < count; j++) {
            const wave = phases[data[i++]], origin = data[i++], time = data[i++]
            const distance = data[i++], triggerRankWeight = data[i++], weight = data[i++]
            const duplicate = data[i++] === 1
            const source = picks[j]
            const used = wave === 'P' || wave === 'S'
            const result = {
                pick: finder.createPickResultSnapshot(source), wave,
                originStamp: used ? origin : null, reachTime: used ? time : null, distance,
                maxAscend: source.maxAscend, triggerRankWeight, weight
            }
            if(duplicate) result.excludedReason = 'duplicate-phase'
            pickResults.push(result)
        }
        if(!Number.isFinite(searchScore)) {
            const invalid = duplicateFailure ? finder.createInvalidLikelihood() :
                finder.createInvalidLikelihood(firstWave, lastWave)
            return { hypocenter: duplicateFailure ? null : center, ...invalid, pickResults, inferenceFilterStageLevels }
        }
        const effectivePickCount = finder.calcEffectivePickCount(pickResults)
        const effectiveStationCount = finder.calcEffectiveStationCount(pickResults)
        const effectiveCount = (effectivePickCount + effectiveStationCount) / 2
        const score = searchScore + waveCountPenalty
        const qualityScore = finder.calcQualityScore(score, effectiveCount)
        return {
            hypocenter: center, originStamp, rmse, inactivePenalty, inactivePenaltyWeight, waveCountPenalty,
            firstWave, lastWave, scenario: firstWave + (lastWave ?? '_PREV'), filterStageLevel,
            searchScore, score, unexplainedPickPenalty, effectivePickCount, effectiveStationCount,
            qualityScore, qualityRank: finder.calcQualityRank(qualityScore, effectiveCount),
            pickResults, inferenceFilterStageLevels
        }
    }
    const P = branch('P'), S = branch('S')
    if(i !== data.length) throw new Error('Invalid WASM result size')
    return { ...(S.score < P.score ? S : P), previousResults: { P, S } }
}
