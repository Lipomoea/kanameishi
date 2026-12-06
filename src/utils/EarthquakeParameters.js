export const normalizeEarthquakeNumber = value => Number.isFinite(value) ? value : null

export const parseEarthquakeNumber = value => {
    if(typeof value === 'string') {
        if(!value.trim()) return null
        return normalizeEarthquakeNumber(Number(value))
    }
    return normalizeEarthquakeNumber(value)
}

export const getCalculationParameters = ({ magnitude, depth }) => ({
    calcMagnitude: magnitude ?? 0,
    calcDepth: depth ?? 10,
})

export const formatMagnitude = (magnitude, prefix = 'M', unknownText = '不明') =>
    prefix + (magnitude == null ? unknownText : magnitude.toFixed(1))

export const formatDepth = ({ depth }, prefix = '深度: ', digits = 0, shallowText = '', unknownText = '不明') => {
    if(depth == null) return prefix + unknownText
    if(depth === 0 && shallowText) return prefix + shallowText
    return prefix + depth.toFixed(digits) + 'km'
}

export const formatEarthquakeParameters = (parameters, {
    magnitudePrefix = '震级: ', depthPrefix = '深度: ', depthDigits = 0, shallowText = '', unknownText = '不明',
} = {}) => ({
    magnitudeText: formatMagnitude(parameters.magnitude, magnitudePrefix, unknownText),
    depthText: formatDepth(parameters, depthPrefix, depthDigits, shallowText, unknownText),
})
