import L from 'leaflet'

// 地震列表自动视野优先区：[最小纬度, 最大纬度, 最小经度, 最大经度]
const EQLIST_FOCUS_RECTS = [
    [34, 50, 73, 97],   // 新疆及西北
    [26, 44, 78, 124],  // 青藏至华北
    [21, 32, 97, 132],  // 云南至琉球
    [41, 54, 111, 136], // 东北及内蒙古东部
    [30, 46, 123, 150], // 朝鲜半岛及日本四大岛
    [3, 22, 107, 120],  // 海南及南海
    [23, 32, 138, 144], // 伊豆及小笠原
    [23, 25, 153, 155], // 南鸟岛
]

export const isInEqlistFocusRegion = ({ lat, lng }) =>
    EQLIST_FOCUS_RECTS.some(([minLat, maxLat, minLng, maxLng]) =>
        lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng
    )

export const getLayerViewTarget = layer => {
    if(!layer) return null
    if(typeof layer.getBounds === 'function') {
        const layerBounds = layer.getBounds()
        if(layerBounds?.isValid()) return layerBounds
    }
    else if(typeof layer.getLatLng === 'function') {
        const latLng = layer.getLatLng()
        if(latLng && Number.isFinite(latLng.lat) && Number.isFinite(latLng.lng)) {
            return latLng
        }
    }
    return null
}

export const extendLayerBounds = (bounds, layer) => {
    const target = getLayerViewTarget(layer)
    if(target) bounds.extend(target)
    return bounds
}

const collectStyledAreaBounds = (group, property, defaultColor) => {
    const bounds = L.latLngBounds([])
    const visit = layer => {
        if(!layer) return
        // Inspect descendants before geometry: a group's bounds include unstyled areas.
        if(typeof layer.eachLayer === 'function') {
            layer.eachLayer(visit)
            return
        }
        const color = layer.options?.[property]
        if(color && color !== defaultColor) extendLayerBounds(bounds, layer)
    }
    visit(group)
    return bounds
}

export const collectFilledAreaBounds = (group, defaultFillColor) =>
    collectStyledAreaBounds(group, 'fillColor', defaultFillColor)

export const collectStrokedAreaBounds = (group, defaultStrokeColor) =>
    collectStyledAreaBounds(group, 'color', defaultStrokeColor)
