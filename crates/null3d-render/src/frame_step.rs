//! The interface of a renderer feature that the frame graph records itself, such as the volumetric
//! fog or depth of field (D-180). A feature is one module: it implements [`Feature`] on its pass,
//! with one of two traits that say how it records, and takes one line in [`frame_steps!`]:
//!
//! - [`FrameStep`]: the feature declares its passes, and the graph orders them by what they read and
//!   write.
//! - [`FinalStep`]: the feature owns its targets and records its own passes just before the final
//!   pass, which reads the result.
//!
//! The frame graph keeps a [`StepSlot`] for each, and its functions walk the list, so a new feature
//! adds no branch to them.

use std::fmt::Debug;

use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::DrawList;
use null3d_gpu::pass_role::PassRole;

use crate::dof::{DofIds, DofPass};
use crate::exposure::{ExposureIds, ExposurePass};
use crate::fog_volume::{FogVolumeIds, FogVolumePass};
use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_graph::{Declare, Planned};
use crate::graph::RenderScale;
use crate::id_table::IdRow;
use crate::local_exposure::{LocalExposureIds, LocalExposurePass};
use crate::pipelines::{BuildsAhead, PipelineCache};

/// What a feature's pipelines and blocks follow for as long as the scene's targets stand.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StepDevice {
    /// The samples of the scene depth that the steps read. WebGL2 has no multisampled textures:
    /// its backend gives the steps a copy of one sample.
    pub(crate) samples: u32,
    /// True on WebGL2, which counts rows from the bottom.
    pub(crate) rows_from_bottom: bool,
    /// True on WebGPU, which has compute passes.
    pub(crate) compute: bool,
}

/// The frame that a feature finds its settings for: the scene's positions of `parity`, and a canvas
/// of `canvas` pixels.
pub(crate) struct StepView<'a> {
    pub(crate) scene: &'a SceneStorage,
    pub(crate) parity: usize,
    pub(crate) canvas: (u32, u32),
}

/// What an upload takes from the frame beside the feature's own settings.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StepInput {
    pub(crate) canvas: (u32, u32),
    pub(crate) scale: RenderScale,
    /// True when the frame made the plan's textures again, so each bind group is stale.
    pub(crate) textures_made: bool,
    /// False for a frame that loads only.
    pub(crate) draws: bool,
}

/// What every feature that the frame graph records has: its settings, its GPU objects and its
/// uploads.
pub(crate) trait Feature: Sized + Debug {
    /// The most bytes that the feature uploads in one frame.
    const UPLOAD_BYTES: usize;
    /// The ids of the GPU objects that the feature owns.
    type Ids: Copy + Debug;
    /// What the feature draws with in a frame.
    type Frame: Copy + Debug;
    /// The textures that the passes read, which the graph finds by name.
    type Sources: Copy + Debug;

    fn new(ids: Self::Ids, device: StepDevice) -> Self;

    /// What the scene's settings ask the feature to draw in the frame `view`, or `None` while it
    /// is off.
    fn frame(settings: &SceneSettings, view: &StepView<'_>) -> Option<Self::Frame>;

    /// Finds the textures that the passes read.
    fn sources(textures: &Planned<'_>) -> Self::Sources;

    /// Asks `pipelines` for the pipelines of `frame`. Returns true when the passes can draw, by
    /// `pipelines_built`, the newest frame whose pipelines are all built.
    fn request_pipelines(
        &mut self,
        frame: &Self::Frame,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool;

    /// Makes the objects that the GPU lacks, uploads the blocks for `frame`, and binds the passes to
    /// `sources`.
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &Self::Frame,
        sources: Self::Sources,
    ) -> Result<(), RecordError>;

    /// Tells the feature that it does not draw: the frame has it off, or only loads.
    fn rest(&mut self) {}

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipelines keep their ids, which the cache creates again.
    fn reset_gpu(&mut self);

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    fn forget_sources(&mut self);
}

/// A feature whose passes the frame graph orders and records. Its passes are numbered from 0, in the
/// order that it declares them.
pub(crate) trait FrameStep: Feature {
    /// The feature's place in the list.
    const ID: StepId;

    /// A number that changes when the passes of `frame` need another declaration, as for another
    /// size of their targets.
    fn layout(_frame: &Self::Frame) -> u32 {
        0
    }

    /// Declares the feature's passes for `frame`.
    fn declare(frame: &Self::Frame, graph: &mut Declare<'_>);

    /// Records pass `pass` inside the render pass that the frame graph began. `bind_camera` binds
    /// the camera's frame group at index 0 under the pipeline that is set, for a pass that reads the
    /// scene's lights and shadows.
    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        bind_camera: BindCamera<'_>,
    ) -> Result<(), RecordError>;

    /// False for a declared pass that this frame leaves out.
    fn draws(&self, _pass: u8) -> bool {
        true
    }

    /// The label of pass `pass` in the draw list: its role, and its place among the passes of that
    /// role.
    fn label(pass: u8) -> (PassRole, u32);

    /// The GPU scope of pass `pass`, by which the timings name it.
    fn scope(pass: u8) -> u32;
}

/// A feature that prepares what the final pass reads, in targets of its own. The plan stays the same
/// whether it draws or not.
pub(crate) trait FinalStep: Feature {
    /// Records the creation of the compute pipelines for `frame` that the GPU lacks, in the list of
    /// frame `number`. Returns true when it recorded any.
    fn create_compute_pipelines(
        &mut self,
        _frame: &Self::Frame,
        _list: &mut DrawList,
        _number: u32,
        _builds: BuildsAhead,
        _pipelines_built: u32,
    ) -> Result<bool, RecordError> {
        Ok(false)
    }

    /// Records the feature's passes outside any render pass, for the frame that it uploaded, or
    /// nothing while it rests.
    fn record(&self, list: &mut DrawList) -> Result<(), RecordError>;
}

/// Binds the camera's frame group, which the frame builder records.
pub(crate) type BindCamera<'a> = &'a mut dyn FnMut(&mut DrawList) -> Result<(), RecordError>;

/// A value that a frame finds in the compiled plan, once for each [`PlanStamp`]: the stamp it was
/// found at, and the value. A frame whose graph compiled since, or whose textures moved since,
/// finds it again, and so does one after [`CompileCache::clear`]. The stamp lives here for every
/// such value, so no finder carries a comparison of its own.
#[derive(Clone, Copy, Debug)]
pub(crate) struct CompileCache<T> {
    found: Option<(PlanStamp, T)>,
}

/// The compile of the graph and the make of its textures that a value found in the plan holds
/// for. A texture's id follows the slot that holds it, and a make can move a texture to another
/// slot without a compile, as a new canvas size does, or after the compile that a value was found
/// in, as an early compile allows.
pub(crate) type PlanStamp = (u32, u32);

impl<T> Default for CompileCache<T> {
    fn default() -> Self {
        Self { found: None }
    }
}

impl<T: Copy> CompileCache<T> {
    /// The value, from `find` when it was not found at this stamp yet.
    pub(crate) fn get_or(&mut self, stamp: PlanStamp, find: impl FnOnce() -> T) -> T {
        if let Some((at, value)) = self.found
            && at == stamp
        {
            return value;
        }
        let value = find();
        self.found = Some((stamp, value));
        value
    }

    /// Forgets the value, as when the textures that it names are gone.
    pub(crate) fn clear(&mut self) {
        self.found = None;
    }

    /// The value that the last compile found, or `None` before one did.
    pub(crate) fn last(&self) -> Option<T> {
        self.found.map(|(_, value)| value)
    }
}

/// What the frame graph keeps of one feature.
#[derive(Debug)]
pub(crate) struct StepSlot<T: Feature> {
    ids: T::Ids,
    /// The feature's pass, once the sketch first turns it on.
    pass: Option<T>,
    /// What the feature draws with in the frame, while the sketch turns it on.
    frame: Option<T::Frame>,
    /// True once the pipelines draw: built, after the frame whose list created them was drawn.
    built: bool,
    /// The layout that the graph declared the passes for, while they are declared.
    declared: Option<u32>,
    sources: CompileCache<T::Sources>,
}

impl<T: Feature> StepSlot<T> {
    fn new(ids: T::Ids) -> Self {
        Self {
            ids,
            pass: None,
            frame: None,
            built: false,
            declared: None,
            sources: CompileCache::default(),
        }
    }

    /// True while the sketch turns the feature on.
    pub(crate) fn wanted(&self) -> bool {
        self.frame.is_some()
    }

    /// True while the feature draws: the sketch turned it on, and its pipelines are built.
    pub(crate) fn draws(&self) -> bool {
        self.wanted() && self.built
    }

    /// Turns the feature on with what the next frames draw it with, or off with `None`.
    pub(crate) fn set(&mut self, frame: Option<T::Frame>) {
        self.frame = frame;
        if !self.draws() {
            self.rest();
        }
    }

    /// Tells the pass, once it exists, that it does not draw.
    pub(crate) fn rest(&mut self) {
        if let Some(pass) = self.pass.as_mut() {
            pass.rest();
        }
    }

    /// Asks for the pipelines of the frame while the feature is on. Returns true when the feature
    /// starts or stops drawing, so that the graph must declare its passes again.
    pub(crate) fn request_pipelines(
        &mut self,
        device: StepDevice,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let drew = self.draws();
        let ids = self.ids;
        self.built = self.frame.as_ref().is_some_and(|frame| {
            self.pass
                .get_or_insert_with(|| T::new(ids, device))
                .request_pipelines(frame, pipelines, pipelines_built)
        });
        self.draws() != drew
    }

    /// The frame to upload for while the feature draws.
    pub(crate) fn drawn(&self) -> Option<T::Frame> {
        self.frame.filter(|_| self.built)
    }

    /// Uploads `frame`, and binds the passes to `sources`.
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &T::Frame,
        sources: T::Sources,
    ) -> Result<(), RecordError> {
        self.pass
            .as_mut()
            .expect(RUNS_BUILT)
            .upload(list, arena, input, frame, sources)
    }

    fn upload_bound(&self) -> usize {
        if self.wanted() { T::UPLOAD_BYTES } else { 0 }
    }

    /// Drops the pass, as its pipelines draw into other targets than the scene's now.
    fn restart(&mut self) {
        self.pass = None;
        self.built = false;
    }

    /// The feature's pass, which exists once its pipelines are built.
    pub(crate) fn pass(&self) -> &T {
        self.pass.as_ref().expect(RUNS_BUILT)
    }
}

impl<T: FrameStep> StepSlot<T> {
    /// True while the graph's passes hold the feature's.
    pub(crate) fn declared(&self) -> bool {
        self.declared.is_some()
    }

    /// Sets the frame as [`Self::set`] does. Returns true when the graph must declare its passes
    /// again: when the feature starts or stops drawing, or its passes need another layout. Other
    /// settings change only the blocks.
    pub(crate) fn set_declared(&mut self, frame: Option<T::Frame>) -> bool {
        let drew = self.draws();
        self.set(frame);
        self.draws() != drew
            || (self.declared() && self.frame.as_ref().map(T::layout) != self.declared)
    }

    /// Notes whether the graph's next passes hold the feature's. Returns the frame to declare them
    /// for, or `None` while the feature does not draw.
    pub(crate) fn declare(&mut self) -> Option<T::Frame> {
        let frame = self.drawn();
        self.declared = frame.as_ref().map(T::layout);
        frame
    }

    /// The frame and the sources to upload for, while the passes are declared.
    pub(crate) fn upload_of(&self) -> Option<(T::Frame, CompileCache<T::Sources>)> {
        let frame = self.frame.filter(|_| self.declared())?;
        Some((frame, self.sources))
    }

    /// Keeps the sources that an upload found.
    pub(crate) fn keep_sources(&mut self, found: CompileCache<T::Sources>) {
        self.sources = found;
    }
}

impl<T: FinalStep> StepSlot<T> {
    /// Records the creation of the compute pipelines that the frame needs while the feature is on
    /// (see [`FinalStep::create_compute_pipelines`]).
    fn create_compute_pipelines(
        &mut self,
        device: StepDevice,
        list: &mut DrawList,
        number: u32,
        builds: BuildsAhead,
        pipelines_built: u32,
    ) -> Result<bool, RecordError> {
        let ids = self.ids;
        let Some(frame) = self.frame.as_ref() else {
            return Ok(false);
        };
        self.pass
            .get_or_insert_with(|| T::new(ids, device))
            .create_compute_pipelines(frame, list, number, builds, pipelines_built)
    }
}

const RUNS_BUILT: &str = "a feature's passes run once its pipelines are built";

/// Names the features that the frame graph records, each with its pass and the pass's ids: under
/// `passes` those of [`FrameStep`], and under `before_final` those of [`FinalStep`], in the order
/// that they record. A new feature adds one line.
macro_rules! frame_steps {
    (
        passes { $($(#[$doc:meta])* $name:ident: $id:ident($pass:ty, $ids:ident);)* }
        before_final { $($(#[$last_doc:meta])* $last:ident: ($last_pass:ty, $last_ids:ident);)* }
    ) => {
        /// A feature that the frame graph records through [`FrameStep`].
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub(crate) enum StepId { $($(#[$doc])* $id),* }

        /// The ids of the features' GPU objects.
        #[derive(Clone, Copy, Debug)]
        pub(crate) struct StepIds {
            $(pub(crate) $name: $ids,)*
            $(pub(crate) $last: $last_ids,)*
        }

        impl StepIds {
            /// Takes the ids of every feature from `ids`.
            pub(crate) const fn take(ids: &mut IdRow) -> Self {
                Self {
                    $($name: $ids::take(ids),)*
                    $($last: $last_ids::take(ids),)*
                }
            }
        }

        /// The features that the frame graph records.
        #[derive(Debug)]
        pub(crate) struct Steps {
            $($(#[$doc])* pub(crate) $name: StepSlot<$pass>,)*
            $($(#[$last_doc])* pub(crate) $last: StepSlot<$last_pass>,)*
        }

        impl Steps {
            pub(crate) fn new(ids: StepIds) -> Self {
                Self {
                    $($name: StepSlot::new(ids.$name),)*
                    $($last: StepSlot::new(ids.$last),)*
                }
            }

            /// Sets what each feature draws with in the next frame, from the scene's `settings`, or
            /// turns every one off without HDR color, as on the 8-bit path. Returns true when the
            /// graph must declare its passes again.
            pub(crate) fn set_frames(
                &mut self,
                settings: &SceneSettings,
                view: &StepView<'_>,
                hdr: bool,
            ) -> bool {
                let mut again = false;
                $(again |= self.$name.set_declared(
                    if hdr { <$pass as Feature>::frame(settings, view) } else { None },
                );)*
                $(self.$last.set(
                    if hdr { <$last_pass as Feature>::frame(settings, view) } else { None },
                );)*
                again
            }

            /// The most bytes that the features upload in one frame.
            pub(crate) fn upload_bound(&self) -> usize {
                0 $(+ self.$name.upload_bound())* $(+ self.$last.upload_bound())*
            }

            /// Drops the pass of every feature that draws into the scene's targets or reads their
            /// samples, as those changed. A [`FinalStep`] does neither, so it keeps its pass.
            pub(crate) fn restart(&mut self) {
                $(self.$name.restart();)*
            }

            pub(crate) fn reset_gpu(&mut self) {
                $(if let Some(pass) = self.$name.pass.as_mut() {
                    pass.reset_gpu();
                })*
                $(if let Some(pass) = self.$last.pass.as_mut() {
                    pass.reset_gpu();
                })*
            }

            pub(crate) fn forget_sources(&mut self) {
                $(if let Some(pass) = self.$name.pass.as_mut() {
                    pass.forget_sources();
                })*
                $(if let Some(pass) = self.$last.pass.as_mut() {
                    pass.forget_sources();
                })*
            }

            /// Records the creation of the compute pipelines that the features before the final pass
            /// need, in the list of frame `number`. Returns true when it recorded any.
            pub(crate) fn create_compute_pipelines(
                &mut self,
                device: StepDevice,
                list: &mut DrawList,
                number: u32,
                builds: BuildsAhead,
                pipelines_built: u32,
            ) -> Result<bool, RecordError> {
                let mut created = false;
                $(created |= self.$last.create_compute_pipelines(
                    device, list, number, builds, pipelines_built,
                )?;)*
                Ok(created)
            }

            /// Records the passes of every feature before the final pass.
            pub(crate) fn record_before_final(&self, list: &mut DrawList) -> Result<(), RecordError> {
                $(if let Some(pass) = self.$last.pass.as_ref() {
                    pass.record(list)?;
                })*
                Ok(())
            }

            /// Records pass `pass` of `step` (see [`FrameStep::record`]).
            pub(crate) fn record(
                &self,
                list: &mut DrawList,
                (step, pass): (StepId, u8),
                bind_camera: BindCamera<'_>,
            ) -> Result<(), RecordError> {
                match step {
                    $(StepId::$id => self.$name.pass().record(list, pass, bind_camera)),*
                }
            }

            /// False for a declared pass that this frame leaves out.
            pub(crate) fn draws(&self, step: StepId, pass: u8) -> bool {
                match step {
                    $(StepId::$id => self.$name.pass().draws(pass)),*
                }
            }
        }

        impl StepId {
            /// The label of pass `pass` in the draw list (see [`FrameStep::label`]).
            pub(crate) fn label(self, pass: u8) -> (PassRole, u32) {
                match self {
                    $(Self::$id => <$pass as FrameStep>::label(pass)),*
                }
            }

            /// The GPU scope of pass `pass`.
            pub(crate) fn scope(self, pass: u8) -> u32 {
                match self {
                    $(Self::$id => <$pass as FrameStep>::scope(pass)),*
                }
            }
        }
    };
}

frame_steps! {
    passes {
        /// Depth of field (see [`crate::dof`]).
        dof: Dof(DofPass, DofIds);
        /// The volumetric fog (see [`crate::fog_volume`]).
        fog: Fog(FogVolumePass, FogVolumeIds);
    }
    before_final {
        /// Automatic exposure's meter (see [`crate::exposure`]).
        exposure: (ExposurePass, ExposureIds);
        /// Local exposure, which reads the meter's texel (see [`crate::local_exposure`]).
        local_exposure: (LocalExposurePass, LocalExposureIds);
    }
}
