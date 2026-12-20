<template>
    <div class="hypocenter-graph">
        <div class="graph-title">
            {{ graph.source === 'nied' ? 'NIED' : 'P-Alert' }} #{{ graph.clusterId }}
            <span class="graph-location">({{ graph.lat.toFixed(1) }} , {{ graph.lng.toFixed(1) }} , {{ graph.depth.toFixed(0) }})</span>
        </div>
        <div class="graph-counts">
            <span>T {{ graph.total }}</span>
            <span v-for="phase in ['P', 'S', 'O', 'D']" :key="phase">{{ phase }} {{ graph.counts[phase] }}</span>
        </div>
        <div class="graph-plot">
            <canvas ref="canvas" role="img" aria-label="震源走时图，白线为 P 波，橙线为 S 波，实心点表示参与拟合的触发记录，空心点表示未参与拟合的触发记录"></canvas>
            <div class="graph-rmse">RMSE {{ Number.isFinite(graph.rmse) ? graph.rmse.toFixed(2) + ' s' : '—' }}</div>
        </div>
    </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { calcReachTime } from '@/utils/WaveTravel'
import { stationLevelColor } from '@/features/stations/StationColors'

const props = defineProps({ graph: { type: Object, required: true } })
const settings = useSettingsStore()
const canvas = ref(null)
let frame = null
let curveKey = ''
let curves
let observer

const draw = () => {
    frame = null
    const element = canvas.value
    const width = element.clientWidth
    const height = element.clientHeight
    if(!width || !height || document.hidden) return
    const ratio = Math.max(1, (window.devicePixelRatio || 1) * element.getBoundingClientRect().width / width)
    const pixelWidth = Math.round(width * ratio)
    const pixelHeight = Math.round(height * ratio)
    if(element.width !== pixelWidth) element.width = pixelWidth
    if(element.height !== pixelHeight) element.height = pixelHeight
    const context = element.getContext('2d')
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0)
    context.clearRect(0, 0, width, height)

    const { points, depth, nearNodes, farNodes, maxDistance, minTime, maxTime } = props.graph
    const distanceScale = (width - 8) / maxDistance
    const timeScale = (height - 8) / (maxTime - minTime)
    const offset = height - 4 + minTime * timeScale
    const key = [depth, maxDistance, minTime, maxTime, width, height].join(':')
    if(key !== curveKey) {
        const pPath = new Path2D(), sPath = new Path2D()
        const appendNodes = ({ distances, pTimes, sTimes }) => {
            const start = 4 + distances[0] * distanceScale
            pPath.moveTo(start, offset - pTimes[0] * timeScale)
            sPath.moveTo(start, offset - sTimes[0] * timeScale)
            for(let i = 1; i < distances.length && distances[i] <= maxDistance; i++) {
                const x = 4 + distances[i] * distanceScale
                pPath.lineTo(x, offset - pTimes[i] * timeScale)
                sPath.lineTo(x, offset - sTimes[i] * timeScale)
            }
        }
        appendNodes(nearNodes)
        if(farNodes && maxDistance > farNodes.distances[0]) {
            appendNodes(farNodes)
            if(maxDistance > farNodes.distances.at(-1)) {
                pPath.lineTo(width - 4, offset - calcReachTime(true, depth, maxDistance) * timeScale)
                sPath.lineTo(width - 4, offset - calcReachTime(false, depth, maxDistance) * timeScale)
            }
        }
        curves = [pPath, sPath]
        curveKey = key
    }
    context.lineWidth = 1.5
    context.strokeStyle = '#fff'
    context.stroke(curves[0])
    context.strokeStyle = getComputedStyle(element).getPropertyValue('--swave-orange').trim()
    context.stroke(curves[1])

    const { style, hideNoData } = settings.mainSettings.displaySeisNet
    context.lineWidth = 0.5
    for(const point of points) {
        const color = stationLevelColor(point.level, style, hideNoData)
        context.beginPath()
        context.arc(4 + point.distance * distanceScale, offset - point.time * timeScale, 2.25, 0, Math.PI * 2)
        if(point.used) {
            context.fillStyle = color
            context.fill()
        }
        context.strokeStyle = point.used ? '#000' : color
        context.stroke()
    }
}

const scheduleDraw = () => {
    if(frame === null && !document.hidden) frame = requestAnimationFrame(draw)
}
watch([
    () => props.graph,
    () => settings.mainSettings.displaySeisNet.style,
    () => settings.mainSettings.displaySeisNet.hideNoData,
    () => settings.effectiveUiScale
], scheduleDraw, { flush: 'post' })
onMounted(() => {
    observer = new ResizeObserver(scheduleDraw)
    observer.observe(canvas.value)
    window.addEventListener('resize', scheduleDraw)
    document.addEventListener('visibilitychange', scheduleDraw)
    scheduleDraw()
})
onBeforeUnmount(() => {
    observer.disconnect()
    window.removeEventListener('resize', scheduleDraw)
    document.removeEventListener('visibilitychange', scheduleDraw)
    if(frame !== null) cancelAnimationFrame(frame)
})
</script>

<style scoped>
.hypocenter-graph {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: 216px;
    height: 200px;
    min-height: 150px;
    padding: 8px 12px 6px;
    border-radius: 10px;
    background: rgba(48, 52, 58, .76);
    color: #fff;
    font-variant-numeric: tabular-nums;
}
.graph-title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 4px;
    font-weight: 600;
    font-size: 15px;
    line-height: 19px;
}
.graph-location { margin-left: auto; font-weight: 400; font-size: 12px; word-spacing: -0.5px; white-space: nowrap; }
.graph-counts, .graph-rmse { font-size: 12px; line-height: 18px; }
.graph-counts { display: flex; justify-content: space-between; }
.graph-plot { position: relative; flex: 1 1 0; min-height: 0; margin-top: 5px; }
.graph-rmse { position: absolute; top: 0; left: 0; text-shadow: 0 1px 2px #000; }
canvas { display: block; width: 100%; height: 100%; }
</style>
