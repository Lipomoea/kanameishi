<template>
    <div ref="viewport" class="scrolling-text" :style="scrollStyle" :title="overflow ? text : undefined">
        <span :key="text" ref="content" class="scrolling-text-content" :class="{ scrolling: visible && overflow > 0 }">{{ text }}</span>
    </div>
</template>

<script setup>
import { computed, ref, shallowRef, watch } from 'vue'

defineProps({
    text: { type: String, default: '' },
})

const viewport = shallowRef(null)
const content = shallowRef(null)
const overflow = ref(0)
const visible = ref(false)

const scrollStyle = computed(() => overflow.value > 0 ? {
    '--scroll-offset': `-${overflow.value}px`,
    '--scroll-duration': `${Math.min(5, Math.max(1.7, overflow.value / 30))}s`,
} : undefined)

watch(viewport, (element, _, onCleanup) => {
    if(!element) return
    const observer = new IntersectionObserver(([entry]) => {
        visible.value = entry.isIntersecting
    })
    observer.observe(element)
    onCleanup(() => observer.disconnect())
}, { flush: 'post' })

watch(content, (label, _, onCleanup) => {
    if(!label) return
    const element = viewport.value
    const measureOverflow = () => {
        const width = element.clientWidth
        overflow.value = width > 0 ? Math.max(0, label.scrollWidth - width) : 0
    }
    const observer = new ResizeObserver(measureOverflow)
    observer.observe(element)
    observer.observe(label)
    measureOverflow()
    onCleanup(() => observer.disconnect())
}, { flush: 'post' })
</script>

<style scoped>
.scrolling-text {
    overflow: hidden;
    white-space: nowrap;
}

.scrolling-text-content {
    display: block;
    width: max-content;
}

.scrolling {
    animation: scroll-text var(--scroll-duration) linear infinite alternate;
}

@keyframes scroll-text {
    0%, 15% {
        transform: translateX(0);
    }
    85%, 100% {
        transform: translateX(var(--scroll-offset));
    }
}

@media (prefers-reduced-motion: reduce) {
    .scrolling-text-content {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        animation: none;
    }
}
</style>
