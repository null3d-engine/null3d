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
mod pool;
mod rows;
#[cfg(test)]
mod tests;

use std::cell::RefCell;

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
pub extern "C" fn leaves_run(last: f64) -> u32 {
    ROOM.with_borrow_mut(|room| {
        while motion::steps(&room.block, room.block[H_STEP]) < last {
            motion::step(&mut room.block);
        }
        room.block[H_ACTIVE] as u32
    })
}

/// Makes the rows for the block that the page wrote, and returns where they are: first the rows of
/// the leaves in motion, and then as many rows at rest as there are leaves.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_rows() -> *const f32 {
    ROOM.with_borrow_mut(|room| {
        room.rows.reset(&room.block);
        room.rows.rows.as_ptr()
    })
}

/// Takes the places of laid leaves in and out of use for a camera at `x`, `y`, `z` that sees leaves
/// up to `range` meters away. A place shows at most `most` leaves. It returns the place, counted from
/// 1, whose map the page has to fill, or 0 for none. It names that place again in each call until the
/// page calls [`leaves_mapped`] or the place goes out of use.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_near(x: f32, y: f32, z: f32, range: f32, most: u32) -> u32 {
    ROOM.with_borrow_mut(|room| {
        let Room { block, rows } = room;
        rows.near(block, [x, y, z], range, most as usize);
        pool::next(block, [x, y, z]).map_or(0, |place| place as u32 + 1)
    })
}

/// Takes the map into use that the page has filled for a place, counted from 1.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_mapped(place: u32) {
    ROOM.with_borrow_mut(|room| pool::filled(&mut room.block, place as usize - 1))
}

/// The wind's speed across the ground at a place just over it, in meters a second.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_wind(x: f32, z: f32, time: f64) -> f32 {
    ROOM.with_borrow(|room| motion::Air::drawn(&room.block, time).near_ground(x, z))
}

/// Where [`leaves_draw`] lists the rows at rest that changed.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_changed() -> *const u32 {
    ROOM.with_borrow(|room| room.rows.changed.as_ptr())
}

/// Writes the rows for a time of the sketch, and returns how many rows at rest changed.
#[unsafe(no_mangle)]
pub extern "C" fn leaves_draw(time: f64) -> usize {
    ROOM.with_borrow_mut(|room| {
        let Room { block, rows } = room;
        rows.draw(block, time);
        rows.changed.len()
    })
}
