import { readFileSync, writeFileSync } from 'node:fs'

const source = new URL('../../public/json/jp.eew.topo.json', import.meta.url)
const target = new URL('../../src/utils/JmaAreaOrder.js', import.meta.url)
const { geometries } = JSON.parse(readFileSync(source, 'utf8')).objects.region
const keys = new Set()
const rows = geometries.map(({ properties: { name, code } }, index) => {
    const entries = code ? [name, code] : [name]
    return '    ' + entries.map(key => {
        if(!key || keys.has(key)) throw new Error(`Invalid or duplicate JMA area key at feature ${index}: ${key}`)
        keys.add(key)
        return `${JSON.stringify(key)}: ${index},`
    }).join(' ')
})

writeFileSync(target, `// Generated from public/json/jp.eew.topo.json by node etc/utils/generate_jma_area_order.mjs
export const jmaAreaOrder = Object.freeze({
    __proto__: null,
${rows.join('\n')}
})
`)
