//! State that TypeScript reads in place, or that holds arrays it reads, and where that state lives.
//!
//! Every address that the core gives is a place in engine memory. In WebAssembly, that memory holds
//! the module's static data too, so a static can hold the state itself. A native library's static
//! data lies outside the range that its heap fills, so there the state goes on the heap, and the
//! static holds a pointer to it.

use std::ops::Deref;
use std::sync::OnceLock;
use std::sync::atomic::AtomicU32;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::atomic::{AtomicPtr, Ordering};

use null3d_core::jobs::JobSystem;

/// A value in engine memory, which a static holds.
#[cfg(target_arch = "wasm32")]
pub type Placed<T> = T;
/// A value in engine memory, which a static holds.
#[cfg(not(target_arch = "wasm32"))]
pub type Placed<T> = Box<T>;

/// Puts `value` in engine memory.
#[inline(always)]
pub fn placed<T>(value: T) -> Placed<T> {
    #[cfg(target_arch = "wasm32")]
    return value;
    #[cfg(not(target_arch = "wasm32"))]
    Box::new(value)
}

/// `N` counters in engine memory that start at 0.
#[cfg(target_arch = "wasm32")]
pub struct Words<const N: usize>([AtomicU32; N]);
/// `N` counters in engine memory that start at 0.
#[cfg(not(target_arch = "wasm32"))]
pub struct Words<const N: usize>(OnceLock<Box<[AtomicU32; N]>>);

#[cfg(target_arch = "wasm32")]
impl<const N: usize> Words<N> {
    pub const fn new() -> Self {
        Self([const { AtomicU32::new(0) }; N])
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl<const N: usize> Words<N> {
    pub const fn new() -> Self {
        Self(OnceLock::new())
    }
}

impl<const N: usize> Deref for Words<N> {
    type Target = [AtomicU32; N];

    #[inline(always)]
    fn deref(&self) -> &[AtomicU32; N] {
        #[cfg(target_arch = "wasm32")]
        return &self.0;
        #[cfg(not(target_arch = "wasm32"))]
        self.0
            .get_or_init(|| Box::new([const { AtomicU32::new(0) }; N]))
    }
}

/// The job system of the thread's engine. A page gives each threaded engine new statics, so one
/// system lasts as long as they do.
#[cfg(target_arch = "wasm32")]
pub struct Jobs(OnceLock<JobSystem>);
/// The job system of the process's engine. A native process keeps its statics from one engine to the
/// next, so a new system takes the place of one that has stopped, and frees it.
#[cfg(not(target_arch = "wasm32"))]
pub struct Jobs {
    current: AtomicPtr<JobSystem>,
    /// Filled once there is a system, for a job worker that waits for the first one.
    made: OnceLock<()>,
    /// The calls that use a system now and that any thread may make. It lies outside the systems, so
    /// a call counts itself before it looks which system there is.
    users: AtomicU32,
}

#[cfg(target_arch = "wasm32")]
impl Jobs {
    pub const fn new() -> Self {
        Self(OnceLock::new())
    }

    /// The job system, once `initEngine` has made one.
    #[inline(always)]
    pub fn get(&'static self) -> Option<&'static JobSystem> {
        self.0.get()
    }

    /// Runs `work` with the job system, if there is one. Any thread may call it.
    #[inline(always)]
    pub fn used<R>(&'static self, work: impl FnOnce(&JobSystem) -> R) -> Option<R> {
        self.0.get().map(work)
    }

    /// Runs `work` with the job system, after a wait for it. Any thread may call it.
    #[inline(always)]
    pub fn used_once_made<R>(&'static self, work: impl FnOnce(&JobSystem) -> R) -> R {
        work(self.0.wait())
    }

    /// Whether [`Jobs::set`] may put a new system in the place of `jobs`.
    #[inline(always)]
    pub fn gives_way(_jobs: &JobSystem) -> bool {
        false
    }

    /// Makes `jobs` the job system, and returns whether it is. Only the sketch thread calls it,
    /// when there is no system.
    pub fn set(&self, jobs: JobSystem) -> bool {
        self.0.set(jobs).is_ok()
    }
}

/// One call in the count of a job system's users, until it ends or panics.
#[cfg(not(target_arch = "wasm32"))]
struct Counted<'a>(&'a AtomicU32);

#[cfg(not(target_arch = "wasm32"))]
impl<'a> Counted<'a> {
    fn new(users: &'a AtomicU32) -> Self {
        users.fetch_add(1, Ordering::SeqCst);
        Self(users)
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Drop for Counted<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Jobs {
    pub const fn new() -> Self {
        Self {
            current: AtomicPtr::new(std::ptr::null_mut()),
            made: OnceLock::new(),
            users: AtomicU32::new(0),
        }
    }

    /// The job system, once `initEngine` has made one. Only the sketch thread calls it; any other
    /// uses [`Jobs::used`].
    #[inline(always)]
    pub fn get(&'static self) -> Option<&'static JobSystem> {
        // SAFETY: the pointer is null or names the system that `set` put there. The sketch thread is
        // also the one that puts another in its place, and it keeps no reference past an engine.
        unsafe { self.current.load(Ordering::Acquire).as_ref() }
    }

    /// Runs `work` with the job system, if there is one. Any thread may call it. The system stays
    /// allocated until `work` returns, also when the program starts another engine meanwhile.
    pub fn used<R>(&'static self, work: impl FnOnce(&JobSystem) -> R) -> Option<R> {
        let _counted = Counted::new(&self.users);
        // SAFETY: the pointer is null or names the system that `set` put there. `set` frees a system
        // only when it counts no user after it has replaced it. This call counted itself before this
        // read, so it got the newer system or keeps the older one.
        unsafe { self.current.load(Ordering::SeqCst).as_ref() }.map(work)
    }

    /// Runs `work` as [`Jobs::used`] does, after a wait for the first system.
    pub fn used_once_made<R>(&'static self, work: impl FnOnce(&JobSystem) -> R) -> R {
        self.made.wait();
        self.used(work)
            .expect("a job system stays once there is one")
    }

    /// Whether [`Jobs::set`] may put a new system in the place of `jobs`.
    #[inline(always)]
    pub fn gives_way(jobs: &JobSystem) -> bool {
        jobs.is_shut_down()
    }

    /// Makes `jobs` the job system, and returns whether it is. Only the sketch thread calls it,
    /// when there is no system or the one there gives way.
    pub fn set(&self, jobs: JobSystem) -> bool {
        self.replace(jobs);
        true
    }

    /// Puts `jobs` in the place of a stopped system, and returns whether it freed that one. A system
    /// that a call still uses stays allocated for good, because nothing says when the call ends.
    fn replace(&self, jobs: JobSystem) -> bool {
        let stopped = self
            .current
            .swap(Box::into_raw(Box::new(jobs)), Ordering::SeqCst);
        let _ = self.made.set(());
        if stopped.is_null() {
            return false;
        }
        // SAFETY: nothing has freed the system yet, because only this function does.
        debug_assert!(unsafe { &*stopped }.is_shut_down());
        if self.users.load(Ordering::SeqCst) != 0 {
            return false;
        }
        // SAFETY: the address came from a box. No call uses the system, and each that comes
        // now finds the new one.
        drop(unsafe { Box::from_raw(stopped) });
        true
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[allow(clippy::disallowed_methods)] // Native job workers are threads.
mod tests {
    use std::sync::mpsc::channel;
    use std::thread;

    use null3d_core::jobs::JobConfig;

    use super::*;

    fn system(workers: u32) -> JobSystem {
        JobSystem::with_config(JobConfig {
            workers,
            ..JobConfig::default()
        })
    }

    #[test]
    fn a_stopped_job_system_goes_once_no_worker_uses_it() {
        static JOBS: Jobs = Jobs::new();
        assert!(!JOBS.replace(system(1)));
        let (entered, has_entered) = channel();
        let (leave, may_leave) = channel::<()>();
        let worker = thread::spawn(move || {
            JOBS.used_once_made(|jobs| {
                entered.send(()).unwrap();
                may_leave.recv().unwrap();
                (jobs.worker_count(), jobs.is_shut_down())
            })
        });
        has_entered.recv().unwrap();
        JOBS.get().unwrap().shutdown();
        // The worker has not left the first system, so it stays.
        assert!(!JOBS.replace(system(2)));
        assert_eq!(JOBS.get().unwrap().worker_count(), 2);
        leave.send(()).unwrap();
        assert_eq!(worker.join().unwrap(), (1, true));
        assert_eq!(JOBS.used(JobSystem::worker_count), Some(2));
        // A call that panics does not count any more.
        let failed = thread::spawn(|| JOBS.used(|_| panic!("a call fails in this test")));
        assert!(failed.join().is_err());
        JOBS.used(JobSystem::shutdown);
        assert!(JOBS.replace(system(3)));
        assert_eq!(JOBS.get().unwrap().worker_count(), 3);
    }
}
