import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FindNiedHypocenter, FindPalertHypocenter, load, read } from './runtime.mjs'
import { createWorkerSolver, createHypocenterWasm, wasmUrl } from '../../src/wasm/HypocenterWasm.js'

export function fixture(network) {
    const stations = Array.from({ length: 7 }, (_, i) => ({
        id: network === 'Nied' ? i : 'A' + i,
        latLng: [24.2 + i * .01, 121.5 + (i % 3) * .01],
        triggerStamp: 1789377644123 + i * 150,
        updateStamp: 1789377646123, ascend: 5, level: 10, maxLevel: 10, secondMaxLevel: 9
    }))
    const adjStations = Object.fromEntries(stations.map(s => [s.id, {
        ids: stations.map(t => t.id), distances: new Float64Array(stations.length).fill(8)
    }]))
    const picks = stations.map(({ id, ...p }) => ({ ...p, stationId: id, pickId: id + ':' + p.triggerStamp }))
    return {
        init: { type: 'init', adjStations },
        frame: { type: 'update', frameStamp: stations[0].updateStamp, activeStations: stations,
            inactiveStations: [], pickCandidates: picks, triggerStations: picks }
    }
}

for(const network of ['Nied', 'Palert']) {
    test(network + ' worker initializes without blocking, resets pending jobs and falls back on a trap', async t => {
        const module = await load('src/features/stations/' + network + 'HypocenterUpdates.js')
        const Base = network === 'Nied' ? FindNiedHypocenter : FindPalertHypocenter
        const source = read('src/workers/Find' + network + 'HypocenterWorker.js').replace(/^import .*$/gm, '')
        const timer = [], messages = []
        const self = { postMessage: m => messages.push(structuredClone(m)) }
        const loading = Promise.withResolvers()
        const instance = await createHypocenterWasm(readFileSync(wasmUrl))
        let calls = 0
        const warn = t.mock.method(console, 'warn', () => {})
        const setup = new Function('self', 'setTimeout', 'createWorkerSolver',
            'Find' + network + 'Hypocenter', 'merge' + network + 'HypocenterUpdates', source)
        setup(self, fn => timer.push(fn), () => createWorkerSolver(() => loading.promise),
            Base, module['merge' + network + 'HypocenterUpdates'])
        const { init, frame } = fixture(network)
        const send = data => self.onmessage({ data: structuredClone(data) })
        const flush = () => { while(timer.length) timer.shift()() }
        send(init)
        send({ ...frame, requestId: 1 })
        flush()
        const expected = messages.pop().results
        assert.equal(expected.length, 1)
        send({ ...frame, requestId: 2 })
        send({ type: 'reset', requestId: 3 })
        loading.resolve({ solve(...args) {
            calls++
            if(calls > 1) throw new WebAssembly.RuntimeError('simulated failure')
            return instance.solve(...args)
        } })
        await loading.promise
        flush()
        assert.deepEqual(messages, [{ requestId: 3, results: [] }])
        for(const requestId of [4, 5, 6]) {
            send(init)
            send({ ...frame, requestId })
            flush()
            assert.deepEqual(messages.pop(), { requestId, results: expected })
            assert.equal(calls, Math.min(requestId - 3, 2))
        }
        assert.equal(warn.mock.callCount(), 1)
    })
}

test('worker uses JS after a WASM load failure', async t => {
    const warn = t.mock.method(console, 'warn', () => {})
    const solver = createWorkerSolver(async () => { throw new Error('offline') })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(warn.mock.callCount(), 1)
    assert.equal(solver.solve(), null)
})
