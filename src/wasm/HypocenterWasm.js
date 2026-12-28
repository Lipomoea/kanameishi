import travelTimes from '../utils/TravelTimes.js'

// Use the host's trigonometry for identical rounding at JS phase/score boundaries.
// No wasm-bindgen, shared memory or cross-origin isolation is required.
export const wasmUrl = new URL('../../src-wasm/target/wasm32-unknown-unknown/release/hypocenter.wasm', import.meta.url)

export async function createHypocenterWasm(bytes) {
    if(!bytes) {
        const response = await fetch(wasmUrl)
        if(!response.ok) throw new Error('Hypocenter WASM HTTP ' + response.status)
        bytes = await response.arrayBuffer()
    }
    const { instance } = await WebAssembly.instantiate(bytes, {
        env: { sin: Math.sin, cos: Math.cos, atan2: Math.atan2 }
    })
    return new HypocenterWasm(instance.exports)
}

class HypocenterWasm {
    constructor(exports) {
        if(exports.abi_version() !== 1) throw new Error('Incompatible hypocenter ABI')
        this.exports = exports
        const tables = [travelTimes.jma2001, travelTimes.jb]
        const size = tables.reduce((sum, { depths, distances }) => sum + 2 + depths.length +
            distances.length + 2 * depths.length * distances.length, 0)
        const buffer = this.input(size)
        let offset = 0
        for(const { depths, distances, p_times, s_times } of tables) {
            for(const row of [[depths.length, distances.length], depths, distances, ...p_times, ...s_times]) {
                buffer.set(row, offset)
                offset += row.length
            }
        }
        exports.init_tables()
    }

    input(length) {
        // reserve_input can grow linear memory and detach any previous view.
        const ptr = this.exports.reserve_input(length)
        return new Float64Array(this.exports.memory.buffer, ptr, length)
    }

    output(length) {
        return new Float64Array(this.exports.memory.buffer, this.exports.output_ptr(), length)
    }
}
