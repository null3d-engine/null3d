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

use crate::bloom::{BloomIds, BloomPass};
use crate::depth_copy::{DepthCopy, DepthCopyIds};
use crate::dof::{DofIds, DofPass};
use crate::exposure::{ExposureIds, ExposurePass};
use crate::fog_volume::{FogVolumeIds, FogVolumePass};
use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_graph::{Declare, Planned};
use crate::graph::RenderScale;
use crate::id_table::IdRow;
use crate::local_exposure::{LocalExposureIds, LocalExposurePass};
use crate::moment::{MomentIds, MomentLayer};
use crate::motion_blur::{MotionBlurFrame, MotionBlurIds, MotionBlurPass};
use crate::output::SceneColor;
use crate::pipelines::{BuildsAhead, PipelineCache};
use crate::single_layer::{SingleIds, SingleLayer};
use crate::sorted::{SortedNeeds, SortedRows};
use crate::subsurface::{SubsurfaceIds, SubsurfacePass};
use crate::taa::{TaaFrame, TaaIds, TaaPass};
use crate::weighted::{WeightedIds, WeightedLayer};

/// What a feature's pipelines and blocks follow for as long as the scene's targets stand.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StepDevice {
    /// The scene color that the scene's passes draw into.
    pub(crate) color: SceneColor,
    /// The samples of the scene's color and depth.
    pub(crate) scene_samples: u32,
    /// True on WebGPU, which has compute passes and multisampled textures.
    pub(crate) compute: bool,
    /// True when the device draws the motion target at the scene's samples.
    pub(crate) draws_motion: bool,
}

impl StepDevice {
    /// The samples of the scene depth that a pass reads. WebGL2 has no multisampled textures: its
    /// backend gives the pass a copy of one sample.
    pub(crate) fn depth_samples(self) -> u32 {
        if self.compute { self.scene_samples } else { 1 }
    }

    /// True when a layer of one sample tests against a copy of the scene depth, which has more.
    pub(crate) fn copies_depth(self) -> bool {
        self.scene_samples > 1
    }

    /// True on WebGL2, which counts rows from the bottom.
    pub(crate) fn rows_from_bottom(self) -> bool {
        !self.compute
    }

    /// WebGPU with HDR color of `samples` samples.
    #[cfg(test)]
    pub(crate) const fn webgpu(samples: u32) -> Self {
        Self {
            color: SceneColor::from_format(null3d_gpu::drawlist::format::RGBA16_FLOAT),
            scene_samples: samples,
            compute: true,
            draws_motion: true,
        }
    }

    /// WebGL2 with HDR color of `samples` samples.
    #[cfg(test)]
    pub(crate) const fn webgl2(samples: u32) -> Self {
        Self {
            compute: false,
            ..Self::webgpu(samples)
        }
    }
}

/// The frame that a feature finds its settings for: the scene's positions of `parity`, and a canvas
/// of `canvas` pixels.
pub(crate) struct StepView<'a> {
    pub(crate) scene: &'a SceneStorage,
    pub(crate) parity: usize,
    pub(crate) canvas: (u32, u32),
    /// What the blended objects need the camera's view to draw.
    pub(crate) needs: SortedNeeds,
    /// True when some object's material has a scatter radius.
    pub(crate) scatters: bool,
    /// What the features that follow the camera from frame to frame draw with, which the settings
    /// find once for each frame (see [`SceneSettings::step_view`]).
    pub(crate) motion_blur: Option<MotionBlurFrame>,
    pub(crate) taa: Option<TaaFrame>,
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
    /// True when the final pass draws in two steps, the first at the render size.
    pub(crate) two_step: bool,
}

#[cfg(test)]
impl StepInput {
    /// A frame that draws the whole of `canvas` pixels, in the textures of the frame before.
    pub(crate) const fn drawn(canvas: (u32, u32)) -> Self {
        Self {
            canvas,
            scale: RenderScale::FULL,
            textures_made: false,
            draws: true,
            two_step: false,
        }
    }
}

/// What every feature that the frame graph records has: its settings, its GPU objects and its
/// uploads.
pub(crate) trait Feature: Sized + Debug {
    /// True for a feature that works on HDR color alone, which is off on the 8-bit path.
    const HDR_ONLY: bool = true;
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

    /// False for a `frame` that `device` cannot draw, which leaves the feature off.
    fn supported(_frame: &Self::Frame, _device: StepDevice) -> bool {
        true
    }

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

    /// Declares the feature's passes for `frame`. A feature that adds none is not declared.
    fn declare(frame: &Self::Frame, graph: &mut Declare<'_>);

    /// Declares the passes that follow other features' passes, for a feature that needs them apart
    /// from those of [`FrameStep::declare`]. Their numbers go on from those.
    fn declare_after(_frame: &Self::Frame, _graph: &mut Declare<'_>) {}

    /// Declares the passes that read the display color of the two-step final pass's first step, in
    /// a graph that holds that step.
    fn declare_shown(_frame: &Self::Frame, _graph: &mut Declare<'_>) {}

    /// The blended surfaces that the frame builder draws in pass `pass`, if any.
    fn surfaces(_pass: u8) -> Option<SortedRows> {
        None
    }

    /// True when the targets that pass `pass` creates start from zeros, and false when they start
    /// from the camera's background.
    fn starts_empty(pass: u8) -> bool {
        Self::surfaces(pass).is_some()
    }

    /// Records pass `pass` inside the render pass that the frame graph began. `builder` records the
    /// frame builder's part (see [`BuilderPart`]).
    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        builder: BuilderPart<'_>,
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

/// Records the frame builder's part of a pass: it draws the surfaces of [`FrameStep::surfaces`]. In a
/// pass without surfaces it binds the camera's frame group at index 0 under the pipeline that is
/// set, for a pass that reads the scene's lights and shadows or the camera's values.
pub(crate) type BuilderPart<'a> = &'a mut dyn FnMut(&mut DrawList) -> Result<(), RecordError>;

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
    /// The layout that the graph declared the passes for and their count, while they are declared.
    declared: Option<(u32, u8)>,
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

    /// What the feature draws with in the frame, while the sketch turns it on.
    pub(crate) fn frame(&self) -> Option<T::Frame> {
        self.frame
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

    /// Asks for the pipelines of the frame while the feature is on. It draws once they are built and
    /// the passes that read its targets can draw too, as `readers_built` says. Returns true when the
    /// feature starts or stops drawing, so that the graph must declare its passes again.
    pub(crate) fn request_pipelines(
        &mut self,
        device: StepDevice,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
        readers_built: bool,
    ) -> bool {
        let drew = self.draws();
        let ids = self.ids;
        self.built = self.frame.as_ref().is_some_and(|frame| {
            self.pass
                .get_or_insert_with(|| T::new(ids, device))
                .request_pipelines(frame, pipelines, pipelines_built)
        }) && readers_built;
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
        self.pass_mut().upload(list, arena, input, frame, sources)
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

    pub(crate) fn pass_mut(&mut self) -> &mut T {
        self.pass.as_mut().expect(RUNS_BUILT)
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
            || (self.declared()
                && self.frame.as_ref().map(T::layout) != self.declared.map(|(layout, _)| layout))
    }

    /// Notes that the graph's next passes hold `passes` of the feature, declared for `frame`.
    pub(crate) fn note_declared(&mut self, frame: Option<&T::Frame>, passes: u8) {
        self.declared = frame
            .filter(|_| passes > 0)
            .map(|frame| (T::layout(frame), passes));
    }

    /// The frame that the passes are declared for and their count, while they are declared.
    pub(crate) fn declared_for(&self) -> Option<(T::Frame, u8)> {
        self.frame.zip(self.declared.map(|(_, passes)| passes))
    }

    /// The textures that the passes read as the last compile found them.
    pub(crate) fn found(&self) -> CompileCache<T::Sources> {
        self.sources
    }

    /// Keeps the textures that a compile found.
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

/// What `settings` ask feature `T` to draw in the frame `view`, where `device` can draw it.
fn found<T: Feature>(
    settings: &SceneSettings,
    view: &StepView<'_>,
    device: StepDevice,
) -> Option<T::Frame> {
    if T::HDR_ONLY && !device.color.is_hdr() {
        return None;
    }
    T::frame(settings, view).filter(|frame| T::supported(frame, device))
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
            /// turns it off where it needs HDR color and the frame has none, or something else that
            /// `device` lacks. Returns true when the graph must declare its passes again.
            pub(crate) fn set_frames(
                &mut self,
                settings: &SceneSettings,
                view: &StepView<'_>,
                device: StepDevice,
            ) -> bool {
                let mut again = false;
                $(again |= self.$name.set_declared(found::<$pass>(settings, view, device));)*
                $(self.$last.set(found::<$last_pass>(settings, view, device));)*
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
                builder: BuilderPart<'_>,
            ) -> Result<(), RecordError> {
                match step {
                    $(StepId::$id => self.$name.pass().record(list, pass, builder)),*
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

            /// The blended surfaces that the frame builder draws in pass `pass` (see
            /// [`FrameStep::surfaces`]).
            pub(crate) fn surfaces(self, pass: u8) -> Option<SortedRows> {
                match self {
                    $(Self::$id => <$pass as FrameStep>::surfaces(pass)),*
                }
            }

            /// True when the targets that pass `pass` creates start from zeros (see
            /// [`FrameStep::starts_empty`]).
            pub(crate) fn starts_empty(self, pass: u8) -> bool {
                match self {
                    $(Self::$id => <$pass as FrameStep>::starts_empty(pass)),*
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
        /// Motion blur (see [`crate::motion_blur`]).
        motion_blur: MotionBlur(MotionBlurPass, MotionBlurIds);
        /// Bloom (see [`crate::bloom`]).
        bloom: Bloom(BloomPass, BloomIds);
        /// The blur of the light under skin (see [`crate::subsurface`]).
        subsurface: Subsurface(SubsurfacePass, SubsurfaceIds);
        /// Temporal anti-aliasing and the temporal upscale (see [`crate::taa`]).
        taa: Taa(TaaPass, TaaIds);
        /// The volumetric fog (see [`crate::fog_volume`]).
        fog: Fog(FogVolumePass, FogVolumeIds);
        /// The copy of the camera's opaque depth (see [`crate::depth_copy`]).
        depth_copy: DepthCopy(DepthCopy, DepthCopyIds);
        /// The camera's one-sample layer (see [`crate::single_layer`]).
        single: Single(SingleLayer, SingleIds);
        /// The camera's weighted layer (see [`crate::weighted`]).
        weighted: Weighted(WeightedLayer, WeightedIds);
        /// The camera's moment layer (see [`crate::moment`]).
        moment: Moment(MomentLayer, MomentIds);
    }
    before_final {
        /// Automatic exposure's meter (see [`crate::exposure`]).
        exposure: (ExposurePass, ExposureIds);
        /// Local exposure, which reads the meter's texel (see [`crate::local_exposure`]).
        local_exposure: (LocalExposurePass, LocalExposureIds);
    }
}
