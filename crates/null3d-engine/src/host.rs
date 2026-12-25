//! What the engine needs from the program that runs it: a clock, a way to ask for job workers, and a
//! place for messages. A page gives the browser's own functions. A native program gives callbacks,
//! and each has a default, so the engine also runs in a program that gives none.

#[cfg(all(target_arch = "wasm32", not(panic = "immediate-abort")))]
pub(crate) use browser::console_error;
#[cfg(target_arch = "wasm32")]
pub(crate) use browser::{performance_now, want_job_workers};
#[cfg(all(not(target_arch = "wasm32"), not(panic = "immediate-abort")))]
pub(crate) use native::console_error;
#[cfg(not(target_arch = "wasm32"))]
pub use native::{Host, set_host, stop_job_workers, wake_job_workers};
#[cfg(not(target_arch = "wasm32"))]
pub(crate) use native::{performance_now, want_job_workers};

#[cfg(target_arch = "wasm32")]
mod browser {
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        /// The browser's clock, in milliseconds, on the thread that calls it.
        #[wasm_bindgen(js_namespace = performance, js_name = now)]
        pub fn performance_now() -> f64;
        /// Asks the thread's host for job workers, which it starts as the work grows: the global
        /// function that the module with the job workers' task ports defines
        /// (`shared/task-host.ts`) in each thread that runs a sketch. The job system calls it when
        /// it queues a background task before any job worker has joined.
        #[wasm_bindgen(js_namespace = globalThis, js_name = __null3dWantJobWorkers)]
        pub fn want_job_workers();
        /// The browser's console, for the message of a panic, which a trap would otherwise lose.
        #[cfg(not(panic = "immediate-abort"))]
        #[wasm_bindgen(js_namespace = console, js_name = error)]
        pub fn console_error(text: &str);
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use std::io::Write;
    use std::sync::OnceLock;
    use std::time::Instant;

    use null3d_core::jobs::JobSystem;

    /// The functions of the program that runs the core. Any thread that runs the core may call them.
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct Host {
        /// A clock in milliseconds that never goes back. The default counts from its first call.
        pub now: Option<extern "C" fn() -> f64>,
        /// Asks the program to start its job workers. The default does nothing, so the calling thread
        /// does all the work unless the program starts the workers by itself.
        pub want_job_workers: Option<extern "C" fn()>,
        /// Takes a message for the developer, as UTF-8 bytes and their count, such as a panic's. It
        /// must not call the core. The default writes to the standard error stream.
        pub report: Option<extern "C" fn(*const u8, usize)>,
    }

    static HOST: OnceLock<Host> = OnceLock::new();

    /// Sets the program's functions. Returns false, and keeps the first ones, after the first call.
    pub fn set_host(host: Host) -> bool {
        HOST.set(host).is_ok()
    }

    pub fn performance_now() -> f64 {
        if let Some(now) = HOST.get().and_then(|host| host.now) {
            return now();
        }
        static START: OnceLock<Instant> = OnceLock::new();
        #[allow(
            clippy::disallowed_methods,
            reason = "a native program has the system's clock"
        )]
        let now = Instant::now();
        now.duration_since(*START.get_or_init(|| now)).as_secs_f64() * 1000.0
    }

    pub fn want_job_workers() {
        if let Some(want) = HOST.get().and_then(|host| host.want_job_workers) {
            want();
        }
    }

    #[cfg(not(panic = "immediate-abort"))]
    pub fn console_error(text: &str) {
        if let Some(report) = HOST.get().and_then(|host| host.report) {
            return report(text.as_ptr(), text.len());
        }
        // A stream that takes no text leaves nowhere else to report to.
        let mut stream = std::io::stderr().lock();
        let _ = stream.write_all(text.as_bytes());
        let _ = stream.write_all(b"\n");
    }

    /// Ends the loops of the job workers, which a native program calls before it ends their threads
    /// or destroys the engine. A page does the same through the words at `jobsWakeAddress` and
    /// `jobsStopAddress`, with the browser's wake call, which reaches no native thread.
    pub fn stop_job_workers() {
        crate::JOBS.used(JobSystem::shutdown);
    }

    /// Wakes every job worker that waits for work, so that it reads the yield word again, as the
    /// browser's wake call on the word at `jobsWakeAddress` does in a page.
    pub fn wake_job_workers() {
        crate::JOBS.used(JobSystem::wake);
    }
}
