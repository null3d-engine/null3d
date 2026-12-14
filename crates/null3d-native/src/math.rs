//! The web build's mathematics, for a library that must give the same bits as the web build.
//!
//! A WebAssembly module holds Rust's own sines, powers and logarithms. A native library takes the
//! system's, which are faster and round some results another way. With the `web-math` feature, this
//! file defines the functions that the compiler calls for them, from the crate that Rust's own come
//! from. The comparison of the two bindings (`tests/native/`) uses it, and a shipped library does
//! not, because every library of the process could then find these functions before the system's.

macro_rules! functions {
    ($($name:ident($($argument:ident),+): $number:ty;)+) => {$(
        #[unsafe(no_mangle)]
        extern "C" fn $name($($argument: $number),+) -> $number {
            libm::$name($($argument),+)
        }
    )+};
}

functions! {
    acosf(x): f32;
    asinf(x): f32;
    atanf(x): f32;
    atan2f(y, x): f32;
    cbrtf(x): f32;
    cosf(x): f32;
    expf(x): f32;
    exp2f(x): f32;
    hypotf(x, y): f32;
    log10f(x): f32;
    log2f(x): f32;
    logf(x): f32;
    powf(x, y): f32;
    sinf(x): f32;
    tanf(x): f32;
    acos(x): f64;
    asin(x): f64;
    atan(x): f64;
    atan2(y, x): f64;
    cbrt(x): f64;
    cos(x): f64;
    exp(x): f64;
    exp2(x): f64;
    hypot(x, y): f64;
    log(x): f64;
    log10(x): f64;
    log2(x): f64;
    pow(x, y): f64;
    sin(x): f64;
    tan(x): f64;
}

/// The sine and the cosine of one angle, as the compiler asks for both at once on Apple systems.
#[cfg(target_vendor = "apple")]
mod both {
    #[repr(C)]
    struct Both<T> {
        sine: T,
        cosine: T,
    }

    #[unsafe(no_mangle)]
    extern "C" fn __sincosf_stret(x: f32) -> Both<f32> {
        let (sine, cosine) = (libm::sinf(x), libm::cosf(x));
        Both { sine, cosine }
    }

    #[unsafe(no_mangle)]
    extern "C" fn __sincos_stret(x: f64) -> Both<f64> {
        let (sine, cosine) = (libm::sin(x), libm::cos(x));
        Both { sine, cosine }
    }
}

/// The sine and the cosine of one angle, as the compiler asks for both at once on other systems.
#[cfg(not(target_vendor = "apple"))]
mod both {
    #[unsafe(no_mangle)]
    unsafe extern "C" fn sincosf(x: f32, sine: *mut f32, cosine: *mut f32) {
        // SAFETY: the compiler gives a place for each result.
        unsafe {
            sine.write(libm::sinf(x));
            cosine.write(libm::cosf(x));
        }
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn sincos(x: f64, sine: *mut f64, cosine: *mut f64) {
        // SAFETY: as above.
        unsafe {
            sine.write(libm::sin(x));
            cosine.write(libm::cos(x));
        }
    }
}
