// Offline archive integration. Each worker processes consecutive frames in order,
// with the same detector input on both runs. See README.md for archive layout.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHypocenterWasm, wasmUrl } from '../../src/wasm/HypocenterWasm.js'
import { isMainThread, Worker, workerData } from 'node:worker_threads'
import { pathToFileURL } from 'node:url'
import { archives, FindNiedHypocenter, FindPalertHypocenter, hashes, read, sha, stats, unpack } from './runtime.mjs'

const root = archives + '/wasm.local'
const nied = archives + '/nied-no-mae-gate-20261225.local'
const palert = archives + '/palert-expanded-20261125.local'
const backend = process.argv[2] || 'js'
assert(['js', 'wasm'].includes(backend))
const dir = root + '/' + backend
const name = job => job.group + '-' + job.event.index
const jobs = [nied, palert].flatMap(p => JSON.parse(read(p + '/manifest.json')).events)
    .sort((a, b) => b.cost - a.cost)
const file = (folder, job) => folder + '/' + name(job) + '.json'

if(isMainThread) {
    mkdirSync(dir, { recursive: true })
    const selected = jobs.filter(j => !process.argv[3] || process.argv.slice(3).includes(name(j)))
    assert(selected.length)
    const threads = Math.min(Number(process.env.REPLAY_THREADS || 4), selected.length)
    assert(Number.isSafeInteger(threads) && threads > 0)
    const pool = Array.from({ length: threads }, () => ({ jobs: [], cost: 0 }))
    for(const job of selected) {
        const queue = pool.reduce((a,b) => a.cost <= b.cost ? a : b)
        queue.jobs.push(name(job))
        queue.cost += job.cost
    }
    await Promise.all(pool.map(q => new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: q.jobs, argv: process.argv.slice(2) })
        worker.on('error', reject).on('exit', code => code ? reject(new Error('replay exited ' + code)) : resolve())
    })))
    const data = selected.map(job => JSON.parse(read(file(dir, job))))
    const summary = {
        backend, windows: data.length, frames: data.flatMap(j => j.rows).length,
        updates: stats(data.flatMap(j => j.updates)), fits: stats(data.flatMap(j => j.fits)),
        differences: data.flatMap(j => j.differences)
    }
    console.log(JSON.stringify(summary).slice(0, 1300))
    if(summary.differences.length) process.exitCode = 1
} else {
    const engine = backend === 'wasm' ? await createHypocenterWasm(readFileSync(wasmUrl)) : null
    // The NIED archive also contains the matching P-Alert station and detector sources.
    const r = await import(pathToFileURL(nied + '/runtime-base.mjs'))
    for(const [p, text] of Object.entries(r.snapshot.sources)) {
        if(/StationClasses|Net\.vue|HypocenterUpdates|TriggerSnapshots|NiedSitePub/.test(p))
            assert.equal(sha(read(p)), sha(text), p)
    }
    const detector = read(palert + '/palert-detector.mjs')
    const createReplay = new Function('assert', 'snapshot', 'section', 'u', 'palertUpdates',
        detector.slice(detector.indexOf('const source=')).replace(/^export /gm, '') + '\nreturn createReplay'
    )(assert, r.snapshot, r.section, r.utilities, r.palertUpdates)
    for(const key of workerData) {
        const job = jobs.find(j => name(j) === key)
        if(process.env.REPLAY_RESUME && existsSync(file(dir, job))) continue
        const isNied = job.network === 'nied'
        if(!isNied) assert.equal(sha(read(job.rosterFile)), job.rosterHash)
        const frames = isNied ? unpack(job.rawFile, job.rawHash)
            : job.rawFiles.flatMap(f => unpack(f.path, f.hash))
        assert.equal(frames.length, job.rawFrames)
        const d = isNied ? r.makeDetector(job.sensitivity)
            : createReplay(JSON.parse(read(job.rosterFile)).staInfos, job.sensitivity)
        const graph = isNied ? r.graphForReplay : d.adjacency
        const adjacency = isNied ? graph.adjStations4Hypo : graph.hypocenterAdjStations
        const Base = isNied ? FindNiedHypocenter : FindPalertHypocenter
        const density = Base.calcStationDensityWeights(adjacency)
        const rows = [], updates = [], fits = [], differences = []
        const baseline = backend === 'js' ? null : JSON.parse(read(file(root + '/js', job)))
        if(baseline) assert.equal(baseline.rows.length, frames.length)
        let wasmCalls = 0
        const checkedEngine = engine && {
            solve(...args) {
                const result = engine.solve(...args)
                assert(result, 'Unexpected JS fallback in ' + key)
                wasmCalls++
                return result
            }
        }
        class Finder extends Base {
            constructor(...args) {
                super(...args)
                this.fitEngine = checkedEngine
            }
            findBestHypocenterWithEffectivePicks(...args) {
                const start = performance.now()
                const result = super.findBestHypocenterWithEffectivePicks(...args)
                fits.push(performance.now() - start)
                return result
            }
        }
        let finder = null
        for(const [i, frame] of frames.entries()) {
            const stamp = isNied ? frame.timestamp : frame.second * 1000
            assert.equal(stamp, job.event.start + i * 1000)
            const u = d.feed(frame)
            if(isNied) u.triggerStations = r.createTriggerSnapshots(d.stations)
            const row = { stamp, input: u ? sha(JSON.stringify(u)) : null }
            if(u) {
                const start = performance.now()
                if(!finder && (u.activeStations.length || u.pickCandidates.length))
                    finder = new Finder(u.inactiveStations, adjacency, density, graph.stationDistanceTable)
                const results = finder?.update(u.pickCandidates, u.inactiveStations, u.activeStations, u.frameStamp, u.triggerStations) ?? []
                if(!u.activeStations.length && !finder?.clusters.length) finder = null
                updates.push(performance.now() - start)
                const clusters = (finder?.clusters || []).map(c => ({
                    id: c.id, picks: c.picks.map(p => p.pickId), dormant: c.dormantSince,
                    report: c.reportNum, stable: c.stable, previous: c.previousResults, matching: c.matchResults
                }))
                row.display = digest(results)
                row.state = digest(clusters)
            }
            rows.push(row)
            if(baseline) {
                const expected = baseline.rows[i]
                for(const field of ['stamp','input','display','state']) {
                    if(expected[field] !== row[field]) differences.push({key, i, stamp, field})
                }
            }
        }
        if(engine) {
            assert.equal(wasmCalls, fits.length, key)
            if(fits.length !== baseline.fits.length) differences.push({ key, field: 'fits' })
        }
        const linearBytes = engine?.exports.memory.buffer.byteLength
        const data = { key, hashes, rows, updates, fits, wasmCalls, differences, memory: process.memoryUsage(), linearBytes }
        writeFileSync(file(dir, job), JSON.stringify(data))
        console.log(key, rows.length, fits.length, differences.length, 'differences')
    }
}

// Include non-finite scores and undefined fields. Result field order is irrelevant.
function digest(value) {
    return sha(JSON.stringify(value, (_, v) => {
        if(typeof v === 'number' && !Number.isFinite(v)) return String(v)
        if(v === undefined) return '<undefined>'
        if(v && typeof v === 'object' && !Array.isArray(v)) {
            const ordered = {}
            for(const k of Object.keys(v).sort()) ordered[k] = v[k]
            return ordered
        }
        return v
    }))
}
