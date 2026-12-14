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
/// system lasts as long as they do. A native process keeps its statics from one engine to the next,
/// so there a new system takes the place of one that has stopped. The stopped one stays allocated,
/// because a job worker may still be on its way out of it.
pub struct Jobs {
    first: OnceLock<Placed<JobSystem>>,
    #[cfg(not(target_arch = "wasm32"))]
    later: AtomicPtr<JobSystem>,
}

impl Jobs {
    pub const fn new() -> Self {
        Self {
            first: OnceLock::new(),
            #[cfg(not(target_arch = "wasm32"))]
            later: AtomicPtr::new(std::ptr::null_mut()),
        }
    }

    /// The job system, once `initEngine` has made one.
    #[inline(always)]
    pub fn get(&'static self) -> Option<&'static JobSystem> {
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(later) = self.later() {
            return Some(later);
        }
        match self.first.get() {
            Some(jobs) => Some(jobs),
            None => None,
        }
    }

    /// The job system, after a wait for the first one.
    pub fn wait(&'static self) -> &'static JobSystem {
        let first = self.first.wait();
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(later) = self.later() {
            return later;
        }
        first
    }

    /// Whether [`Jobs::set`] may put a new system in the place of `jobs`.
    #[inline(always)]
    pub fn gives_way(jobs: &JobSystem) -> bool {
        cfg!(not(target_arch = "wasm32")) && jobs.is_shut_down()
    }

    /// Makes `jobs` the job system, and returns whether it is. Only the sketch thread calls it,
    /// when there is no system or the one there gives way.
    pub fn set(&self, jobs: JobSystem) -> bool {
        #[cfg(not(target_arch = "wasm32"))]
        if self.first.get().is_some() {
            self.later
                .store(Box::into_raw(Box::new(jobs)), Ordering::Release);
            return true;
        }
        self.first.set(placed(jobs)).is_ok()
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn later(&self) -> Option<&'static JobSystem> {
        // SAFETY: the pointer is null or names a system that `set` leaked, which nothing frees.
        unsafe { self.later.load(Ordering::Acquire).as_ref() }
    }
}
