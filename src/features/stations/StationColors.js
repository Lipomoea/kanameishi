const colorBand = {
    nied: [
        '#0003cf',
        '#0014da', '#0037f0', '#006cdc', '#00b3a2', '#12dc72',
        '#31f049', '#64fb2a', '#9dfe17', '#ccff09', '#ebff03',
        '#fff500', '#ffe500', '#ffca00', '#ffa600', '#ff7e00',
        '#ff5900', '#fd3500', '#f81100', '#e50000', '#bd0000'
    ],
    srev: [
        '#ffffff00',
        '#ffffff11', '#ffffff33', '#ffffff66', '#ffffffaa', '#ffffffff',
        '#31f049', '#64fb2a', '#9dfe17', '#ccff09', '#ebff03',
        '#fff500', '#ffe500', '#ffca00', '#ffa600', '#ff7e00',
        '#ff5900', '#fd3500', '#f81100', '#e50000', '#bd0000'
    ],
    mix: [
        '#0003cf00',
        '#0014da11', '#0037f033', '#006cdc66', '#00b3a2aa', '#12dc72ff',
        '#31f049', '#64fb2a', '#9dfe17', '#ccff09', '#ebff03',
        '#fff500', '#ffe500', '#ffca00', '#ffa600', '#ff7e00',
        '#ff5900', '#fd3500', '#f81100', '#e50000', '#bd0000'
    ]
}

export const stationLevelColor = (level, style, hideNoData) => {
    const band = colorBand[style] ?? colorBand.nied
    if(Number.isInteger(level) && level >= 0 && level < band.length) return band[level]
    if(style === 'nied') return hideNoData ? '#cfcfcf00' : '#cfcfcf'
    return band[0]
}
