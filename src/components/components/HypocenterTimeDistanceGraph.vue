<template>
    <svg class="hypocenter-time-distance" viewBox="0 0 200 180" role="img" aria-label="震源推算图表">
        <rect class="plot-background" :x="plot.left" :y="plot.top" :width="plot.width" :height="plot.height" />
        <path class="wave p-wave" :d="curvePath(true)" />
        <path class="wave s-wave" :d="curvePath(false)" />
        <circle
            v-for="(station, index) in stationPoints"
            :key="`${station.stationId ?? index}-${index}`"
            class="station-point"
            :cx="station.x"
            :cy="station.y"
            r="2.25"
            :fill="station.color"
        />
        <text class="axis-label distance-label" :x="plot.right" :y="plot.bottom-5">→距离</text>
        <text class="axis-label time-label" transform="rotate(90 0 0)" x="0" y="-5">时间←</text>
    </svg>
</template>

<script setup>
import { computed } from 'vue'
import travelTimes from '@/utils/TravelTimes'
import { calcReachTime } from '@/utils/Utils'
import { colorBand } from '@/classes/StationClasses'
import { useSettingsStore } from '@/stores/settings'

const props = defineProps({
    result: { type: Object, required: true },
    source: { type: String, default: 'nied' }
})

const settingsStore = useSettingsStore()

const plot = Object.freeze({ left: 0, right: 200, top: 0, bottom: 180, width: 200, height: 180 })

const detectedStations = computed(() => {
    const picks = Array.isArray(props.result.pickResults) ? props.result.pickResults : []
    return picks
        .filter(item => Number.isFinite(item.distance))
        .map(item => ({
            stationId: item.pick?.stationId,
            distance: Math.max(0, item.distance),
            triggerStamp: item.pick?.triggerStamp,
            maxLevel: item.maxLevel ?? item.pick?.maxLevel,
            secondMaxLevel: item.secondMaxLevel ?? item.pick?.secondMaxLevel
        }))
})

const maxDistance = computed(() => {
    const distance = Math.max(0, ...detectedStations.value.map(station => station.distance))
    return distance > 0 ? distance : 1
})

const originStamp = computed(() => Number.isFinite(props.result.originStamp) ? props.result.originStamp : null)
const maxTime = computed(() => {
    const relativeTimes = detectedStations.value
        .map(station => originStamp.value == null ? 0 : (station.triggerStamp - originStamp.value) / 1000)
        .filter(Number.isFinite)
    const detectedMax = relativeTimes.length ? Math.max(0, ...relativeTimes) : 0
    const travelMax = [true, false].reduce((maximum, isPWave) => {
        const time = calcReachTime(travelTimes.jma2001, isPWave, props.result.hypocenter?.depth ?? 0, maxDistance.value)
        return Number.isFinite(time) ? Math.max(maximum, time) : maximum
    }, 0)
    return Math.max(detectedMax, travelMax, 1)
})

const xFor = distance => plot.left + (distance / maxDistance.value) * plot.width
const yFor = time => plot.bottom - (time / maxTime.value) * plot.height

const curvePath = isPWave => {
    const points = []
    const samples = 50
    for(let i = 0; i <= samples; i++) {
        const distance = maxDistance.value * i / samples
        const time = calcReachTime(travelTimes.jma2001, isPWave, props.result.hypocenter?.depth ?? 0, distance)
        if(!Number.isFinite(time)) continue
        points.push(`${i === 0 ? 'M' : 'L'}${xFor(distance).toFixed(2)},${yFor(time).toFixed(2)}`)
    }
    return points.join(' ')
}

const intensityColor = level => {
    const style = settingsStore.mainSettings.displaySeisNet.style
    const band = colorBand[style] ?? colorBand.nied
    const numericLevel = Number(level)
    if(!Number.isFinite(numericLevel) || numericLevel < 0 || numericLevel >= band.length) {
        if(style === 'nied') {
            return settingsStore.mainSettings.displaySeisNet.hideNoData ? '#cfcfcf00' : '#cfcfcf'
        }
        return band[0]
    }
    return band[numericLevel]
}

const stationPoints = computed(() => detectedStations.value.map(station => {
    const elapsed = originStamp.value == null ? 0 : (station.triggerStamp - originStamp.value) / 1000
    return {
        ...station,
        x: xFor(station.distance),
        y: yFor(Math.max(0, Number.isFinite(elapsed) ? elapsed : 0)),
        color: intensityColor(station.maxLevel)
    }
}))
</script>

<style scoped>
.hypocenter-time-distance { width: 200px; height: 180px; display: block; }
.plot-background { fill: rgba(96,96,96,.28); }
.wave { fill: none; stroke-width: 1.5; vector-effect: non-scaling-stroke; }
.p-wave { stroke: #fff; }
.s-wave { stroke: #ffa500; }
.station-point { stroke: rgba(0,0,0,.45); stroke-width: .5; vector-effect: non-scaling-stroke; }
.axis-label { fill: #fff; font-size: 20px; text-anchor: middle; paint-order: stroke fill; stroke: rgba(0,0,0,.55); stroke-width: 2px; }
.distance-label { text-anchor: end; }
.time-label { text-anchor: start; }
</style>
