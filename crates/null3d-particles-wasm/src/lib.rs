//! The particles add-on's per-frame system and matrix math as a WebAssembly module.
//!
//! The module imports nothing and holds fixed buffers, so a call in every frame allocates nothing.
//! Its exports mirror the add-on's TypeScript form for the same numbers:
//!
//! - `particle_frame(emitting, prewarm)` takes the five 64-bit floats at `particle_input()`: the
//!   system's time, the step, the rate, the count emitted so far and the longest lifetime. It writes
//!   the five numbers that one frame gives the core's emitter to `particle_frames()`, and the second
//!   is the system's new time. A negative count says that it did not need reading. The call carries
//!   whole numbers only: the browser makes an object for each fraction that crosses a call it does
//!   not inline.
//! - `mat_invert()` inverts the sixteen 64-bit floats at `mat_input()` into `mat_output()` with the
//!   engine's matrix inverse and answers the output's address.

use std::cell::RefCell;

/// A fixed buffer of 64-bit numbers, aligned for the add-on's views.
#[repr(C, align(8))]
struct Floats<const N: usize>([f64; N]);

thread_local! {
    static FRAMES: RefCell<Floats<5>> = const { RefCell::new(Floats([0.0; 5])) };
    static INPUT: RefCell<Floats<16>> = const { RefCell::new(Floats([0.0; 16])) };
    static OUTPUT: RefCell<Floats<16>> = const { RefCell::new(Floats([0.0; 16])) };
    static FRAME: RefCell<Floats<5>> = const { RefCell::new(Floats([0.0; 5])) };
}

/// The address of the five float64 frame numbers.
#[unsafe(no_mangle)]
pub extern "C" fn particle_frames() -> *const f64 {
    FRAMES.with_borrow(|frames| frames.0.as_ptr())
}

/// The address of the five floats that `particle_frame` takes.
#[unsafe(no_mangle)]
pub extern "C" fn particle_input() -> *mut f64 {
    FRAME.with_borrow_mut(|floats| floats.0.as_mut_ptr())
}

/// Computes one frame's emitter numbers.
#[unsafe(no_mangle)]
pub extern "C" fn particle_frame(emitting: i32, prewarm: i32) {
    let [time, dt, rate, emitted, longest] = FRAME.with_borrow(|floats| floats.0);
    let mut from = time;
    let mut warming = false;
    if time == 0.0 && prewarm != 0 && emitted == 0.0 {
        warming = true;
        from = longest;
    }
    // Math.max(dt, 0): a NaN stays NaN and a negative number gives +0.
    let step = if dt.is_nan() || dt > 0.0 { dt } else { 0.0 };
    let to = from + step;
    FRAMES.with_borrow_mut(|frames| {
        let f = &mut frames.0;
        f[0] = from;
        f[1] = to;
        f[2] = rate;
        f[3] = if emitting != 0 { 1.0 } else { 0.0 };
        f[4] = if warming { 1.0 } else { 0.0 };
    });
}

/// The address of the matrix that `mat_invert` reads.
#[unsafe(no_mangle)]
pub extern "C" fn mat_input() -> *mut f64 {
    INPUT.with_borrow_mut(|input| input.0.as_mut_ptr())
}

/// The address of the matrix that `mat_invert` wrote.
#[unsafe(no_mangle)]
pub extern "C" fn mat_output() -> *const f64 {
    OUTPUT.with_borrow(|output| output.0.as_ptr())
}

/// Inverts the matrix at `mat_input` into `mat_output` and answers the output's address.
#[unsafe(no_mangle)]
pub extern "C" fn mat_invert() -> *const f64 {
    INPUT.with_borrow(|input| {
        OUTPUT.with_borrow_mut(|output| {
            invert(&input.0, &mut output.0);
            output.0.as_ptr()
        })
    })
}

/// The engine's matrix inverse: `mat4.invert` in the engine's math.
fn invert(a: &[f64; 16], out: &mut [f64; 16]) {
    let a00 = a[0];
    let a01 = a[1];
    let a02 = a[2];
    let a03 = a[3];
    let a10 = a[4];
    let a11 = a[5];
    let a12 = a[6];
    let a13 = a[7];
    let a20 = a[8];
    let a21 = a[9];
    let a22 = a[10];
    let a23 = a[11];
    let a30 = a[12];
    let a31 = a[13];
    let a32 = a[14];
    let a33 = a[15];
    let b00 = a00 * a11 - a01 * a10;
    let b01 = a00 * a12 - a02 * a10;
    let b02 = a00 * a13 - a03 * a10;
    let b03 = a01 * a12 - a02 * a11;
    let b04 = a01 * a13 - a03 * a11;
    let b05 = a02 * a13 - a03 * a12;
    let b06 = a20 * a31 - a21 * a30;
    let b07 = a20 * a32 - a22 * a30;
    let b08 = a20 * a33 - a23 * a30;
    let b09 = a21 * a32 - a22 * a31;
    let b10 = a21 * a33 - a23 * a31;
    let b11 = a22 * a33 - a23 * a32;
    let determinant = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if determinant == 0.0 {
        out.fill(0.0);
        return;
    }
    let d = 1.0 / determinant;
    out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d;
    out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d;
    out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d;
    out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
    out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d;
    out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d;
    out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d;
    out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
    out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d;
    out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d;
    out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d;
    out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
    out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d;
    out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d;
    out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d;
    out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs one frame on the floats that it takes, and gives the system's new time.
    fn frame(input: [f64; 5], emitting: i32, prewarm: i32) -> f64 {
        FRAME.with_borrow_mut(|floats| floats.0 = input);
        particle_frame(emitting, prewarm);
        FRAMES.with_borrow(|frames| frames.0[1])
    }

    #[test]
    fn a_frame_advances_by_a_positive_step_and_a_negative_step_adds_nothing() {
        assert_eq!(frame([0.0, 0.5, 12.0, -1.0, 1.0], 1, 0), 0.5);
        let first = FRAMES.with_borrow(|f| f.0);
        assert_eq!(first, [0.0, 0.5, 12.0, 1.0, 0.0]);
        assert_eq!(frame([1.0, -1.0, 4.0, -1.0, 1.0], 0, 0), 1.0);
        assert_eq!(FRAMES.with_borrow(|f| f.0), [1.0, 1.0, 4.0, 0.0, 0.0]);
    }

    #[test]
    fn a_prewarmed_system_starts_at_the_longest_lifetime() {
        assert_eq!(frame([0.0, 0.25, 4.0, 0.0, 2.0], 1, 1), 2.25);
        assert_eq!(FRAMES.with_borrow(|f| f.0), [2.0, 2.25, 4.0, 1.0, 1.0]);
        assert_eq!(frame([0.0, 0.25, 4.0, 1.0, 2.0], 1, 1), 0.25);
    }

    #[test]
    fn the_inverse_of_a_translation_is_its_opposite() {
        let matrix = [
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 2.0, 3.0, -4.0, 1.0,
        ];
        INPUT.with_borrow_mut(|input| input.0 = matrix);
        mat_invert();
        let out = OUTPUT.with_borrow(|output| output.0);
        assert_eq!(
            out,
            [
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -2.0, -3.0, 4.0, 1.0
            ]
        );
    }
}
