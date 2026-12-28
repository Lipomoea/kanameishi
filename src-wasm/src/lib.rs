//! One instance per station worker. JS writes to the input slice before a
//! synchronous call and reads the output before the next allocation.
use std::cell::RefCell;
mod model;
mod scenario;
mod scoring;
mod search;
mod travel;

const ABI: u32 = 1;

#[derive(Default)]
struct Buffers {
    input: Vec<f64>,
    output: Vec<f64>,
    tables: Option<travel::Tables>,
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

#[no_mangle]
pub extern "C" fn init_tables() {
    BUFFERS.with_borrow_mut(|b| {
        b.tables = Some(travel::Tables::read(&b.input));
        b.input = Vec::new();
    });
}

#[no_mangle]
pub extern "C" fn travel_times(depth: f64, distance: f64) {
    BUFFERS.with_borrow_mut(|b| {
        b.output.clear();
        b.output
            .extend(b.tables.as_ref().unwrap().times(depth, distance));
    });
}

#[no_mangle]
pub extern "C" fn solve() -> usize {
    BUFFERS.with_borrow_mut(|b| {
        let input = model::Input::read(&b.input);
        b.output.clear();
        search::solve(&input, b.tables.as_ref().unwrap(), &mut b.output);
        b.output.len()
    })
}
