//! The quality settings whose change draws the scene's opaque objects with other pipelines: the
//! depth prepass and its surface term, which contact shadows, ambient occlusion and bounce light
//! ask for, and the fades between levels of detail. Their pipelines may need a shader file that the
//! page has not loaded. So a change only names what is wanted, the layouts ask for its pipelines,
//! and the objects keep the ones that they have until all of the new ones are built. A pipeline that
//! cannot be built does not count as building, so it holds no change back.

use null3d_gpu::drawlist::format;

use crate::frame_graph::MASK_FORMAT;
use crate::pipelines::PassTargets;

/// Which builds the opaque objects draw with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Builds {
    /// A depth prepass comes before the pass that shades them.
    pub prepass: bool,
    /// The prepass writes the bounce light's surface term.
    pub mask: bool,
    /// The buckets of sources that draw in a distance band have fade buckets.
    pub bands: bool,
    /// A measured level hands over in a fading band.
    pub measured: bool,
}

impl Builds {
    /// The `targets` of a scene pass with the prepass's surface term as these builds have it.
    pub fn targets(self, targets: PassTargets) -> PassTargets {
        PassTargets {
            mask_format: if self.mask { MASK_FORMAT } else { format::NONE },
            ..targets
        }
    }
}

/// The builds that the objects draw with, and the ones that the settings want.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Switches {
    drawn: Builds,
    wanted: Builds,
}

impl Switches {
    /// The builds that the objects draw with.
    pub fn drawn(&self) -> Builds {
        self.drawn
    }

    /// The builds that a switch waits for, or `None` while none waits.
    pub fn next(&self) -> Option<Builds> {
        (self.wanted != self.drawn).then_some(self.wanted)
    }

    /// Takes the builds `wanted` for this frame. They draw `at_once`, as before the first frame,
    /// or once the pipelines that the layouts asked for since the wish came are all `built`.
    /// Returns true when the layouts must be built again: to ask for the pipelines of a new wish,
    /// or to draw with them.
    pub fn step(&mut self, wanted: Builds, at_once: bool, built: impl FnOnce() -> bool) -> bool {
        let wish = wanted != self.wanted;
        self.wanted = wanted;
        let moves = self.drawn != wanted && (at_once || (!wish && built()));
        if moves {
            self.drawn = wanted;
        }
        wish || moves
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PREPASS: Builds = Builds {
        prepass: true,
        mask: false,
        bands: false,
        measured: false,
    };
    const MASK: Builds = Builds {
        mask: true,
        ..PREPASS
    };

    #[test]
    fn a_switch_draws_once_its_pipelines_are_built() {
        let mut switches = Switches::default();
        assert!(!switches.step(Builds::default(), false, || true));
        assert!(switches.step(PREPASS, false, || true), "asks first");
        assert_eq!(switches.next(), Some(PREPASS));
        assert!(!switches.step(PREPASS, false, || false));
        assert_eq!(switches.drawn(), Builds::default());
        assert!(switches.step(PREPASS, false, || true));
        assert_eq!((switches.drawn(), switches.next()), (PREPASS, None));
        assert!(!switches.step(PREPASS, false, || true));
    }

    #[test]
    fn two_changes_in_one_wait_end_on_the_last() {
        let mut switches = Switches::default();
        switches.step(PREPASS, false, || false);
        assert!(switches.step(MASK, false, || true), "asks again");
        assert_eq!(switches.next(), Some(MASK));
        assert!(switches.step(MASK, false, || true));
        assert_eq!(switches.drawn(), MASK);
        // A change that is taken back leaves nothing to wait for.
        switches.step(PREPASS, false, || false);
        assert!(switches.step(MASK, false, || false));
        assert_eq!((switches.drawn(), switches.next()), (MASK, None));
    }

    #[test]
    fn a_first_frame_draws_what_is_wanted() {
        let mut switches = Switches::default();
        assert!(switches.step(MASK, true, || false));
        assert_eq!((switches.drawn(), switches.next()), (MASK, None));
    }
}
