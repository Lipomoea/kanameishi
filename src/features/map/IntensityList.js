export const selectIntensityDisplayLists = (csisList, shindoList, classNameArray, maxItems = 100) => {
    const displayLists = { csisList: [], shindoList: [] }
    if(!Number.isSafeInteger(maxItems) || maxItems <= 0) return displayLists
    const buckets = new Map(classNameArray.map(className => [className, { csis: [], shindo: [] }]))
    csisList.forEach(item => buckets.get(item.className)?.csis.push(item))
    shindoList.forEach(item => buckets.get(item.className)?.shindo.push(item))
    let displayedItems = 0
    for(const className of [...classNameArray].reverse()) {
        const bucket = buckets.get(className)
        const batchSize = bucket.csis.length + bucket.shindo.length
        if(batchSize === 0) continue
        const remaining = maxItems - displayedItems
        if(batchSize <= remaining) {
            displayLists.csisList.push(...bucket.csis)
            displayLists.shindoList.push(...bucket.shindo)
            displayedItems += batchSize
            if(displayedItems === maxItems) break
            continue
        }
        const csisQuota = Math.round(remaining * bucket.csis.length / batchSize)
        const shindoQuota = remaining - csisQuota
        displayLists.csisList.push(...bucket.csis.slice(0, csisQuota))
        displayLists.shindoList.push(...bucket.shindo.slice(0, shindoQuota))
        break
    }
    return displayLists
}
