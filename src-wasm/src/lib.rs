//! One instance per station worker. JS writes to the input slice before a
//! synchronous call and reads the output before the next allocation.
use std::cell::RefCell;

const ABI: u32 = 1;

#[derive(Default)]
struct Buffers {
    input: Vec<f64>,
    output: Vec<f64>,
}

thread_local! {
    static BUFFERS: RefCell<Buffers> = RefCell::default();
}

#[no_mangle]
pub extern "C" fn abi_version() -> u32 {
    ABI
}

#[no_mangle]
pub extern "C" fn reserve_input(len: usize) -> *mut f64 {
    BUFFERS.with_borrow_mut(|b| {
        b.input.resize(len, 0.0);
        b.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn output_ptr() -> *const f64 {
    BUFFERS.with_borrow(|b| b.output.as_ptr())
}
