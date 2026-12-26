//! The settling leaves of the particles add-on, as a WebAssembly module: they fall from their
//! crowns, slide with the wind until the ground holds them, gather in sheltered places, float down
//! the water and over its falls, and set off again in a gust.
//!
//! The page fills one block of numbers and calls [`leaves_begin`] and [`leaves_run`] in a
//! worker, which gives back the leaves as they lie at the sketch's start. The sketch's own thread
//! then runs a step for each thirtieth of a second, and [`leaves_draw`] writes the rows.

mod ground;
mod layout;
mod math;
mod motion;
mod rows;
#[cfg(test)]
mod tests;

use std::cell::{Cell, RefCell};

use layout::{H_ACTIVE, H_STEP};
use rows::Rows;

/// The block and the rows that this module holds.
#[derive(Default)]
struct Room {
    block: Vec<f32>,
    rows: Rows,
}

thread_local! {
    static ROOM: RefCell<Room> = RefCell::default();
    static TIME: Cell<f64> = const { Cell::new(0.0) };
}

/// Makes room for a block of `floats` numbers, and returns where the page writes it.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_block(floats: usize) -> *mut f32 {
    ROOM.with_borrow_mut(|room| {
        room.block.clear();
        room.block.resize(floats, 0.0);
        room.block.as_mut_ptr()
    })
}

/// Scatters the leaves, long before the sketch's start.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_begin() {
    ROOM.with_borrow_mut(|room| motion::begin(&mut room.block));
}

/// Runs the steps up to `last`, counted from the sketch's start, and returns the leaves that move then.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_run(last: i32) -> u32 {
    let last = f64::from(last);
    ROOM.with_borrow_mut(|room| {
        while motion::steps(&room.block, room.block[H_STEP]) < last {
            motion::step(&mut room.block);
        }
        room.block[H_ACTIVE] as u32
    })
}

/// Makes the rows for the block that the page wrote, and returns where they are: first the rows of
/// the leaves in motion, and then a row for each leaf.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_rows() -> *const f32 {
    ROOM.with_borrow_mut(|room| {
        room.rows.reset(&room.block);
        room.rows.rows.as_ptr()
    })
}

/// Where [`leaves_draw`] lists the leaves whose rows at rest changed.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_changed() -> *const u32 {
    ROOM.with_borrow(|room| room.rows.changed.as_ptr())
}

/// Where the page writes the time of the sketch that [`leaves_draw`] takes. The time is a fraction,
/// and the browser makes an object for each fraction that crosses a call it does not inline.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_time() -> *mut f64 {
    TIME.with(Cell::as_ptr)
}

/// Writes the rows for the time at [`leaves_time`], and returns how many rows at rest changed.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_draw() -> usize {
    ROOM.with_borrow_mut(|room| {
        let Room { block, rows } = room;
        rows.draw(block, TIME.get());
        rows.changed.len()
    })
}
