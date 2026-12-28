// Load just the production solver and its pure helpers without Vue or a DOM.
// Run with node --experimental-vm-modules from the checkout root.
import { createHypocenterRow } from '../../src/features/stations/StationAdjacency.js'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { SourceTextModule } from 'node:vm'
import { gunzipSync } from 'node:zlib'

export const archives = 'etc/hypocenter/test'
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export const read = file => readFileSync(file, 'utf8')
export function unpack(file, hash) {
    const bytes = readFileSync(file)
    if(hash) assert.equal(sha(bytes), hash, file)
    return JSON.parse(gunzipSync(bytes))
}

// Only the archived benchmarks use the old object rows. Drop the archived matrix.
export function loadGeometry(dir) {
    const { adjacency, density } = unpack(dir + '/geometry.json.gz')
    for(const id of Object.keys(adjacency)) adjacency[id] = createHypocenterRow(adjacency[id])
    return { adjacency, density }
}

export function section(source, start, end) {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length)
    assert(a >= 0 && b > a, 'Missing source section ' + start)
    return source.slice(a, b)
}

export const hashes = {}
const modules = new Map()
const source = file => {
    const text = read(file)
    hashes[file] = sha(text)
    if(file !== 'src/utils/Utils.js') return text
    return "export * from './Geo.js'\n" + [
        ['export const getShindoFromChar', 'export const getShindoFromInstShindo'],
        ['export const exactRound', 'export const getCoordByDistanceBearing']
    ].map(([a, b]) => section(text, a, b)).join('\n')
}

function moduleFor(file) {
    if(!modules.has(file)) modules.set(file, new SourceTextModule(source(file), { identifier: file }))
    return modules.get(file)
}
export async function load(file) {
    const mod = moduleFor(file)
    if(mod.status === 'unlinked') await mod.link((name, parent) => {
        const p = name.startsWith('@/') ? 'src/' + name.slice(2)
            : path.posix.join(path.posix.dirname(parent.identifier), name)
        return moduleFor(path.extname(p) ? p : p + '.js')
    })
    if(mod.status === 'linked') await mod.evaluate()
    return mod.namespace
}

export const { FindNiedHypocenter } = await load('src/classes/NiedHypoInf.js')
export const { FindPalertHypocenter } = await load('src/classes/PalertHypoInf.js')

export function stats(values) {
    const sorted = values.toSorted((a,b) => a-b)
    const percentile = p => sorted[Math.ceil(p * sorted.length) - 1] || 0
    return { n: values.length, mean: values.reduce((a,b) => a+b, 0) / (values.length || 1),
        p50: percentile(.5), p95: percentile(.95), max: percentile(1) }
}
