//! The quality settings whose change draws the scene's opaque objects with other pipelines: the
//! depth prepass and its surface term, which contact shadows, ambient occlusion and bounce light
//! ask for, and the fades between levels of detail. Their pipelines may need a shader file that the
//! page has not loaded. So a change only names what is wanted, the layouts ask for its pipelines,
//! and the objects keep the ones that they have until all of the new ones are built. An object whose
//! new build can never be made, as its file did not load, keeps out of the change: the layouts give it
//! pipelines without the fade or the prepass, and the switch waits for those.

use null3d_gpu::drawlist::format;

use crate::frame_graph::MASK_FORMAT;
use crate::pipelines::{PassTargets, PipelineCache, built_by};

/// Which builds the opaque objects draw with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Builds {
    /// A depth prepass comes before the pass that shades them.
    pub prepass: bool,
    /// The mirrors draw without the prepass that the other views have.
    pub alone: bool,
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
    /// The builds that the last switch left, while the layouts list the same objects as then and
    /// all of those builds are there, so a switch back needs no wait.
    left: Option<Builds>,
    /// The frame that last built the layouts.
    listed_in: u32,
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
    /// or where the last switch left them, or once the pipelines that the layouts asked for since the
    /// wish came are all `built`. `pipelines_built` is the newest frame whose pipelines are all
    /// built. Returns true when the layouts must be built again: to ask for the pipelines of a new
    /// wish, or to draw with them.
    pub fn step(
        &mut self,
        wanted: Builds,
        at_once: bool,
        pipelines_built: u32,
        built: impl FnOnce() -> bool,
    ) -> bool {
        let wish = wanted != self.wanted;
        self.wanted = wanted;
        let back = self.left == Some(wanted);
        let moves = self.drawn != wanted && (at_once || back || (!wish && built()));
        if at_once {
            self.left = None;
        } else if moves {
            self.left = built_by(self.listed_in, pipelines_built).then_some(self.drawn);
        }
        if moves {
            self.drawn = wanted;
        }
        wish || moves
    }

    /// Notes that `frame` built the layouts again: for a switch alone, which `same_objects` says, or
    /// for objects that may need other pipelines.
    pub fn listed(&mut self, frame: u32, same_objects: bool) {
        self.listed_in = frame;
        if !same_objects {
            self.left = None;
        }
    }
}

/// The features of the frame that change which builds the scene's objects draw with. The builds of
/// each may come in shader files that load on first use, and leave out the code of the features that
/// are off, so a scene without them does not pay for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ObjectBuilds {
    /// A light casts shadows, so the objects that receive shadows read the shadow maps.
    pub shadows: bool,
    /// The sky's clouds cast shadows, so every object that the sun lights reads them.
    pub clouds: bool,
    /// The scene holds a rectangle or tube light whose tables have arrived, so the lit templates
    /// shade area lights (decision records D-145 and D-156). A build without their code skips
    /// them.
    pub areas: bool,
    /// The materials with parallax draw it, as the quality preset says.
    pub parallax: bool,
}

impl Default for ObjectBuilds {
    /// The builds of a scene that casts no shadow and holds no area light, on a preset that draws
    /// parallax.
    fn default() -> Self {
        Self {
            shadows: false,
            clouds: false,
            areas: false,
            parallax: true,
        }
    }
}

/// The builds that the scene's objects draw with, and the change that waits. The layouts of every
/// pass hold such objects, so while a change waits, they are all built once as after it. That lists
/// exactly the pipelines that the change needs: none of an object that it leaves alone, or that has
/// left the scene.
#[derive(Debug, Default)]
pub(crate) struct ObjectShading {
    drawn: ObjectBuilds,
    wanted: ObjectBuilds,
    /// The pipelines of the layouts as after the change, or `None` until they are listed.
    coming: Option<Vec<u32>>,
    /// The builds that the objects draw with while the layouts are built as after the change.
    held: ObjectBuilds,
}

impl ObjectShading {
    /// The builds that the objects draw with.
    pub fn drawn(&self) -> ObjectBuilds {
        self.drawn
    }

    /// True while the objects wait for the pipelines of a change.
    pub fn waits(&self) -> bool {
        self.drawn != self.wanted
    }

    /// True while a change waits whose pipelines no layouts have listed.
    pub fn asks(&self) -> bool {
        self.waits() && self.coming.is_none()
    }

    /// Takes the builds that this frame wants. The objects move `at_once`, as before the first
    /// frame, or once every listed pipeline is there or can never be built. An object with such a lost
    /// build keeps its pipeline (see [`PipelineCache::id`]). `lost` says that a build was lost since
    /// the list was made. Returns true when the objects move, so the layouts take their keys again.
    pub fn step(
        &mut self,
        wanted: ObjectBuilds,
        at_once: bool,
        lost: bool,
        pipelines: &PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        if wanted != self.wanted {
            self.wanted = wanted;
            self.coming = None;
        }
        let moves = self.waits()
            && (at_once
                || !lost
                    && self.coming.as_ref().is_some_and(|coming| {
                        pipelines.all_settled(coming.iter().copied(), pipelines_built)
                    }));
        if moves {
            self.drawn = wanted;
        }
        if !self.waits() {
            self.coming = None;
        }
        moves
    }

    /// Starts the list of the pipelines that a waiting change needs: until [`Self::listed`], the
    /// layouts are built as after the change.
    pub fn list(&mut self, pipelines: &mut PipelineCache) {
        self.held = std::mem::replace(&mut self.drawn, self.wanted);
        pipelines.note_ids();
    }

    /// Ends the list that [`Self::list`] started.
    pub fn listed(&mut self, pipelines: &mut PipelineCache) {
        self.drawn = self.held;
        self.coming = Some(pipelines.take_noted());
    }

    /// Forgets every pipeline, after the thread that draws replaced the GPU.
    pub fn forget(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PREPASS: Builds = Builds {
        prepass: true,
        alone: false,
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
        assert!(!switches.step(Builds::default(), false, 9, || true));
        assert!(switches.step(PREPASS, false, 9, || true), "asks first");
        assert_eq!(switches.next(), Some(PREPASS));
        assert!(!switches.step(PREPASS, false, 9, || false));
        assert_eq!(switches.drawn(), Builds::default());
        assert!(switches.step(PREPASS, false, 9, || true));
        assert_eq!((switches.drawn(), switches.next()), (PREPASS, None));
        assert!(!switches.step(PREPASS, false, 9, || true));
    }

    #[test]
    fn two_changes_in_one_wait_end_on_the_last() {
        let mut switches = Switches::default();
        switches.step(PREPASS, false, 9, || false);
        assert!(switches.step(MASK, false, 9, || true), "asks again");
        assert_eq!(switches.next(), Some(MASK));
        assert!(switches.step(MASK, false, 9, || true));
        assert_eq!(switches.drawn(), MASK);
        // A change that is taken back leaves nothing to wait for.
        switches.step(PREPASS, false, 9, || false);
        assert!(switches.step(MASK, false, 9, || false));
        assert_eq!((switches.drawn(), switches.next()), (MASK, None));
    }

    #[test]
    fn a_first_frame_draws_what_is_wanted() {
        let mut switches = Switches::default();
        assert!(switches.step(MASK, true, 9, || false));
        assert_eq!((switches.drawn(), switches.next()), (MASK, None));
    }

    #[test]
    fn a_switch_back_draws_at_once_while_the_objects_stay_the_same() {
        let switched = || {
            let mut switches = Switches::default();
            switches.listed(1, false);
            switches.step(PREPASS, false, 9, || false);
            switches.listed(10, true);
            switches.step(PREPASS, false, 10, || true);
            switches.listed(11, true);
            assert_eq!(switches.drawn(), PREPASS);
            switches
        };
        let mut switches = switched();
        assert!(switches.step(Builds::default(), false, 10, || false));
        assert_eq!(
            (switches.drawn(), switches.next()),
            (Builds::default(), None)
        );
        // The builds of the last layouts are not there yet, so the way back again waits.
        switches.listed(12, true);
        assert!(switches.step(PREPASS, false, 10, || false));
        assert_eq!(switches.next(), Some(PREPASS));
        // New objects may need builds that the last switch did not leave.
        let mut switches = switched();
        switches.listed(12, false);
        assert!(switches.step(Builds::default(), false, 12, || false));
        assert_eq!(switches.next(), Some(Builds::default()));
        // A new GPU has none of the builds.
        let mut switches = switched();
        switches.step(PREPASS, true, 0, || false);
        switches.step(Builds::default(), false, 12, || false);
        assert_eq!(switches.next(), Some(Builds::default()));
    }
}
