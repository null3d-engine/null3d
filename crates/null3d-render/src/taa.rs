//! Temporal anti-aliasing (D-408). Each frame moves the camera's projection by
//! a different fraction of a pixel, so over a few frames each pixel sees several places within
//! itself. A resolve step then blends the frame into a history of earlier frames, which it reads
//! where each pixel's surface was in the frame before, and limits that history to the colors of
//! the pixel's neighbors in this frame, so moving and uncovered surfaces do not leave trails.
//!
//! # The steps
//!
//! The render graph declares the steps around the scene's passes (see [`crate::frame_graph`]):
//!
//! 1. A copy of the scene's color after the opaque pass, before any blended surface draws over it.
//!    The resolve compares it with the composited color, where this frame's transparency mask
//!    comes from.
//! 2. The resolve reads the scene's color and depth, the motion target, the opaque-only copy and
//!    both histories, and writes the blend into a frame target that the rest of the chain reads in
//!    place of the scene's color.
//! 3. A copy step copies that target into the history that the frame after reads. Frames of even
//!    and odd numbers take turns: each frame reads the target that the frame before it wrote and
//!    writes the other, and the copy into the target it reads does not draw. A frame drawn again,
//!    as a capture draws it, then reads and writes the same targets and leaves the same history.
//!
//! The resolve finds where each pixel's surface lay in the last frame from two parts: the motion
//! target gives the surface's own move, the grass's wind among it, and the pixel's depth and the
//! last frame's camera give the camera's part. The history averages frames whose offsets nearly
//! cancel, so it holds the light close to the middle of each pixel, and neither frame's offset
//! counts in the lookup. The offsets follow the Halton sequence of bases 2 and 3, eight frames long,
//! as Unreal Engine's does.
//!
//! The phone path reads one depth sample of the pixel where the scene's depth is multisampled,
//! samples the history with four taps, and skips the transparency mask and the brightness
//! weighting. Both paths also read one depth sample of each neighbor. The phone path keeps the same
//! pipelines, so turning it on builds nothing of its own.

use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::{
    DrawList, Op, format, layout as bind_layout, resource_kind, state_flags, template,
};
use null3d_gpu::pass_role::PassRole;

use crate::bloom::bytes_of;
use crate::camera::{Mat4, invert, multiply, shift_clip};
use crate::canvas_passes::OUTPUT_COLOR;
use crate::frame::{RecordError, SceneSettings, UploadArena, create_shared_objects};
use crate::frame_graph::{Declare, Planned, SCENE_COLOR, SCENE_DEPTH};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::scope;
use crate::triangle_pass::draw_triangle;

/// The copy of the scene's color after the opaque pass, which the resolve compares with the
/// composited color to find where a blended surface drew.
pub(crate) const OPAQUE_PASS: &str = "TaaOpaque";
pub(crate) const OPAQUE: &str = "taaOpaqueColor";
/// The resolve's pass, and the copy into each of the two histories.
pub(crate) const RESOLVE_PASS: &str = "TaaResolve";
pub(crate) const COPY_PASSES: [&str; 2] = ["TaaCopy0", "TaaCopy1"];
/// The target of the resolve, which the chain after it reads in place of the scene's color, or of
/// the temporal upscale.
pub(crate) const COLOR: &str = "taaColor";
/// The kept targets that hold the resolved color of the last frame of each parity.
const HISTORIES: [&str; 2] = ["taaHistory0", "taaHistory1"];
/// The temporal upscale's first step into the target of each parity, what it keeps there, and the
/// step that rebuilds the canvas.
pub(crate) const CONVERT_PASSES: [&str; 2] = ["UpscaleConvert0", "UpscaleConvert1"];
pub(crate) const CONVERTED: [&str; 2] = ["upscaleConverted0", "upscaleConverted1"];
pub(crate) const UPSCALE_PASS: &str = "Upscale";

/// The steps: the opaque-only copy, the resolve, the copy into each history, and the temporal
/// upscale's own step of each parity.
pub(crate) const STEPS: usize = 6;

/// The step of the opaque-only copy.
pub(crate) const OPAQUE_STEP: usize = 0;
/// The step of the resolve, or of the temporal upscale while it takes the resolve's place.
pub(crate) const RESOLVE_STEP: usize = 1;
/// The step of the copy into the history of parity 0, and the one for parity 1.
pub(crate) const COPY_STEPS: [usize; 2] = [2, 3];

/// The temporal upscale's step at the render size, which keeps each pixel's motion, distance and
/// change for parity 0, and the one for parity 1.
pub(crate) const CONVERT_STEPS: [usize; 2] = [4, 5];

/// The format of the resolve's target and of the history: HDR color, as the scene color holds it.
pub(crate) const FORMAT: u32 = format::RGBA16_FLOAT;

/// The frames of the sequence of offsets.
pub const SEQUENCE: u32 = 8;

/// The temporal upscale's settings, a trial: the frame draws at the render scale, and one step
/// rebuilds the whole canvas from it and a history as large as the canvas.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Upscale {
    /// True to pick the levels of detail for the smaller picture, for measuring what the canvas's
    /// own levels cost. False picks them as a frame at the whole canvas's scale does.
    pub small_levels: bool,
}

/// The render scale whose pixels every choice by size on the screen counts, for a frame that draws at
/// `scale`: the whole canvas's while the upscale rebuilds the canvas.
pub fn counted_scale(upscale: Option<Upscale>, scale: RenderScale) -> RenderScale {
    match upscale {
        Some(upscale) if !upscale.small_levels => RenderScale::FULL,
        _ => scale,
    }
}

/// The frames of the upscale's sequence of offsets, for a canvas `canvas` pixels wide and a frame of
/// `drawn` pixels: eight samples for each pixel of the canvas, as FidelityFX FSR 2 documents.
pub fn upscale_sequence(canvas: u32, drawn: u32) -> u32 {
    let ratio = canvas.max(1) as f32 / drawn.max(1) as f32;
    ((SEQUENCE as f32 * ratio * ratio).ceil() as u32).max(SEQUENCE)
}

/// True when no part of this frame's picture lies in the last frame's, by the far surfaces: the
/// camera cut to another view, so the history holds nothing of use.
pub(crate) fn cuts(reproject: &Mat4) -> bool {
    [
        [0.0, 0.0],
        [-0.8, -0.8],
        [0.8, -0.8],
        [-0.8, 0.8],
        [0.8, 0.8],
    ]
    .iter()
    .all(|&[x, y]: &[f32; 2]| {
        let at = |row: usize| reproject[row] * x + reproject[4 + row] * y + reproject[12 + row];
        let w = at(3);
        w <= 1e-6 || at(0).abs() > w || at(1).abs() > w
    })
}

/// Bytes of the uniform buffer: the resolve's block.
const BLOCK: usize = 256;

/// How temporal anti-aliasing blends.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Taa {
    /// The share of the history in each pixel's new color, from 0 to just below 1. Higher values
    /// smooth more and leave longer trails.
    pub feedback: f32,
    /// True to move the projection by the sequence's offsets. False keeps it still, so the
    /// resolve only blends frames, for measuring what the offsets add.
    pub jitter: bool,
    /// True for the phone path, which reads one depth sample of the pixel and one of each neighbor,
    /// samples the history with four taps, and skips the transparency mask and the brightness
    /// weighting.
    pub phone: bool,
    /// The transparency signals that lower the history: see [`Reactive`].
    pub reactive: Reactive,
    /// True to scale the history by this frame's exposure over the last frame's. False keeps the
    /// history's own exposure, for measuring what the ratio does.
    pub exposure: bool,
    /// The temporal upscale's settings while it takes the resolve's place, on WebGPU.
    pub upscale: Option<Upscale>,
}

/// The signals that tell the resolve where a blended surface moved, as bits: 1 reads the scene's
/// alpha, where the canvas shows through, and 2 compares the composited color with the opaque-only
/// copy, which finds a blended surface over an opaque one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reactive(pub u8);

impl Reactive {
    /// Every signal on.
    pub const ALL: Self = Self(3);
    /// The bits as the block holds them.
    const fn code(self) -> f32 {
        (self.0 & 3) as f32
    }
}

impl Default for Reactive {
    fn default() -> Self {
        Self::ALL
    }
}

impl Default for Taa {
    fn default() -> Self {
        Self {
            feedback: 0.9,
            jitter: true,
            phone: false,
            reactive: Reactive::ALL,
            exposure: true,
            upscale: None,
        }
    }
}

/// Element `index` of the Halton sequence of base `base`, from 0 to 1.
fn halton(mut index: u32, base: u32) -> f32 {
    let mut result = 0.0;
    let mut fraction = 1.0;
    while index > 0 {
        fraction /= base as f32;
        result += fraction * (index % base) as f32;
        index /= base;
    }
    result
}

/// The camera's offset in frame `frame`, in pixels from -0.5 to 0.5 along x and y: the Halton
/// sequence of bases 2 and 3 from its second element, which repeats every [`SEQUENCE`] frames.
pub fn jitter(frame: u32) -> [f32; 2] {
    jitter_of(frame, SEQUENCE)
}

/// [`jitter`] for a sequence of `length` frames.
pub fn jitter_of(frame: u32, length: u32) -> [f32; 2] {
    let index = frame % length.max(1) + 1;
    [halton(index, 2) - 0.5, halton(index, 3) - 0.5]
}

/// `view_proj` moved by `pixels` across a target of `size` pixels: clip space's x and y shift by
/// two pixels' share of the target per pixel, times w, so every point moves by the same part of a
/// pixel.
pub fn jittered(view_proj: &Mat4, pixels: [f32; 2], size: (u32, u32)) -> Mat4 {
    let mut m = *view_proj;
    shift_clip(
        &mut m,
        [
            2.0 * pixels[0] / size.0.max(1) as f32,
            2.0 * pixels[1] / size.1.max(1) as f32,
        ],
    );
    m
}

/// What the last frame's camera saw: its view-projection matrix without the offset, for positions
/// relative to it, and its place in the world.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LastView {
    pub(crate) view_proj: Mat4,
    pub(crate) at: [f64; 3],
}

/// The matrix that takes a point of this frame's clip space to the last frame's, both without their
/// offsets: the inverse of this frame's matrix, the
/// move from this camera's place to the last one's, then the last view's matrix. `None` when this
/// frame's matrix has no inverse.
pub(crate) fn reprojection(view_proj: &Mat4, at: [f64; 3], last: &LastView) -> Option<Mat4> {
    let inverse = invert(view_proj)?;
    let mut moved = [0.0f32; 16];
    moved[0] = 1.0;
    moved[5] = 1.0;
    moved[10] = 1.0;
    moved[15] = 1.0;
    for k in 0..3 {
        moved[12 + k] = (at[k] - last.at[k]) as f32;
    }
    Some(multiply(&last.view_proj, &multiply(&moved, &inverse)))
}

/// What a frame's resolve draws with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TaaFrame {
    pub taa: Taa,
    /// The render size in pixels.
    pub size: (u32, u32),
    /// The camera's projection, whose terms turn a depth value into a distance.
    pub projection: Mat4,
    /// From this frame's clip space to the last frame's: see [`reprojection`].
    pub reproject: Mat4,
    /// This frame's exposure over the last frame's, which the history takes before the blend.
    pub exposure_ratio: f32,
    /// True when the history holds nothing of use, as in the first frames after the resolve turns
    /// on: the resolve writes this frame's color alone.
    pub reset: bool,
    /// The history that this frame writes, 0 or 1, from its number: it reads the other.
    pub parity: u8,
    /// The camera's offset in this frame, in pixels of the render size, as [`jitter`] gives it.
    pub offset: [f32; 2],
}

impl TaaFrame {
    /// True while the temporal upscale takes the resolve's place.
    pub(crate) fn upscales(&self) -> bool {
        self.taa.upscale.is_some()
    }

    /// True when step `step` draws in this frame. A frame draws only the copy, and only the
    /// upscale's first step, of its own parity. `shows` is false in a frame whose final pass reads
    /// no smaller picture, which the upscale then leaves out.
    pub(crate) fn draws(&self, step: usize, shows: bool) -> bool {
        let shows = shows || !self.upscales();
        match step {
            OPAQUE_STEP => true,
            RESOLVE_STEP => shows,
            2 | 3 => shows && COPY_STEPS[usize::from(self.parity & 1)] == step,
            _ => CONVERT_STEPS[usize::from(self.parity & 1)] == step,
        }
    }
}

/// The resolve's block, as `taa.wgsl` lays out its `Block` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Block {
    reproject: [f32; 16],
    /// xy: the drawn corner's size in pixels. zw: its reciprocal.
    size: [f32; 4],
    /// The projection's terms that give a distance from a depth value: x * depth + y over
    /// z * depth + w.
    depth: [f32; 4],
    /// x: the share of the history that a pixel keeps. y: 1 while the histories hold no frame. z:
    /// this frame's exposure over the last frame's. w: unused.
    settings: [f32; 4],
    /// x: 1 while the frame writes the second history target, so it reads the first. yz: the scale
    /// from the drawn corner's texture coordinates into the history target's. w: 1 on the phone
    /// path.
    parity: [f32; 4],
    /// x: the transparency signals to read, as [`Reactive`]'s bits. y: 1 while the opaque-only copy
    /// is bound. zw: unused.
    reactive: [f32; 4],
    /// The upscale's alone. xy: the frame's offset in pixels of the render size. zw: the canvas's
    /// size in pixels.
    offset: [f32; 4],
}

const _: () = assert!(std::mem::size_of::<Block>() <= BLOCK);

/// The GPU objects of temporal anti-aliasing, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct TaaIds {
    /// The uniform buffer of the resolve's block.
    pub(crate) buffer: u32,
    /// The linear sampler that reads the history.
    pub(crate) sampler: u32,
    /// The bind groups from this id on: the resolve's or the upscale's, the history copy's, the
    /// opaque-only copy's, and that of the upscale's first step.
    pub(crate) first_group: u32,
}

impl TaaIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            first_group: ids.groups(STEPS as u32),
        }
    }
}

/// The textures that the steps read: the scene's color, depth and motion, the two histories, the
/// resolve's target, and the copy of the scene's color after the opaque pass.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TaaSources {
    pub(crate) color: u32,
    pub(crate) depth: u32,
    pub(crate) motion: u32,
    pub(crate) histories: [u32; 2],
    pub(crate) resolved: u32,
    /// The scene's color, which the opaque-only copy reads after the opaque pass. It differs from
    /// `color` when the subsurface blur drew between the two.
    pub(crate) scene: u32,
    /// The copy of the scene's color after the opaque pass, which the resolve reads where a blended
    /// surface may have changed the color.
    pub(crate) opaque: u32,
    /// The smaller picture's display color, and what the upscale's first step kept in each parity:
    /// 0 while the resolve draws.
    pub(crate) output: u32,
    pub(crate) converted: [u32; 2],
}

/// The pipeline of step `step`: the resolve, a copy, or a step of the upscale while it `upscales`.
const fn pipeline(step: usize, multisampled: bool, upscales: bool) -> PipelineKey {
    let template = match step {
        4 | 5 => template::UPSCALE_CONVERT,
        RESOLVE_STEP if upscales => template::UPSCALE_TEMPORAL,
        RESOLVE_STEP if multisampled => template::TAA_RESOLVE_MS,
        RESOLVE_STEP => template::TAA_RESOLVE,
        _ => template::TAA_COPY,
    };
    PipelineKey {
        template,
        permutation: 0,
        vertex_format: 0,
        color_format: FORMAT,
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// What a frame's block depends on. The frame writes it again only when one changes.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Staged {
    canvas: (u32, u32),
    frame: TaaFrame,
}

/// Temporal anti-aliasing's GPU objects, and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct TaaPass {
    ids: TaaIds,
    /// True when the scene's depth target is multisampled, so the resolve reads its samples.
    multisampled: bool,
    /// True while the temporal upscale takes the resolve's place.
    upscales: bool,
    pipelines: [Option<u32>; STEPS],
    created: bool,
    staged_for: Option<Staged>,
    bound: Option<TaaSources>,
    /// The steps that the frame draws which the pass last uploaded for.
    drawn: [bool; STEPS],
}

impl TaaPass {
    /// Records the resolve's bind group, which reads the scene's color, depth and motion, the
    /// histories and the opaque-only copy, and the copy's, which reads the resolve's target. The
    /// opaque-only step reads the scene's color through a group of its own.
    #[optimize(size)]
    fn bind(&self, list: &mut DrawList, sources: TaaSources) -> Result<(), RecordError> {
        let ids = self.ids;
        let layout = if self.multisampled {
            bind_layout::TAA_MS
        } else {
            bind_layout::TAA
        };
        let texture = |binding: u32, id: u32| [binding, resource_kind::TEXTURE, id, 0, 0];
        let mut group = |id: u32, maps: [u32; 3], opaque: u32| {
            let entries = [
                [0, resource_kind::BUFFER, ids.buffer, 0, BLOCK as u32],
                texture(1, maps[0]),
                texture(2, maps[1]),
                texture(3, maps[2]),
                texture(4, sources.histories[0]),
                texture(5, sources.histories[1]),
                [6, resource_kind::SAMPLER, ids.sampler, 0, 0],
                texture(7, opaque),
            ];
            let mut words = [0u32; 3 + 8 * 5];
            words[..3].copy_from_slice(&[id, layout, entries.len() as u32]);
            for (place, entry) in entries.iter().enumerate() {
                words[3 + 5 * place..][..5].copy_from_slice(entry);
            }
            list.push(Op::CreateBindGroup, &words)
        };
        let scene = [sources.color, sources.depth, sources.motion];
        if self.upscales {
            // The upscale reads no opaque copy, whose texture another target may take by then, so
            // a history stands in for it.
            let maps = [sources.output, sources.converted[0], sources.converted[1]];
            group(ids.first_group, maps, sources.histories[0])?;
            group(ids.first_group + 3, scene, sources.opaque)?;
        } else {
            group(ids.first_group, scene, sources.opaque)?;
        }
        let view_copy = |group: u32, id: u32| {
            [
                group,
                bind_layout::VIEW_COPY,
                1,
                0,
                resource_kind::TEXTURE,
                id,
                0,
                0,
            ]
        };
        list.push(
            Op::CreateBindGroup,
            &view_copy(ids.first_group + 1, sources.resolved),
        )?;
        if sources.opaque != 0 {
            list.push(
                Op::CreateBindGroup,
                &view_copy(ids.first_group + 2, sources.scene),
            )?;
        }
        Ok(())
    }

    /// The resolve's block for `inputs`.
    #[optimize(size)]
    fn block(&self, inputs: Staged) -> Block {
        let Staged { canvas, frame, .. } = inputs;
        let extent = Size::Full.extent(canvas);
        let (width, height) = frame.size;
        let (width, height) = (width.max(1), height.max(1));
        let m = frame.projection;
        Block {
            reproject: frame.reproject,
            size: [
                width as f32,
                height as f32,
                1.0 / width as f32,
                1.0 / height as f32,
            ],
            depth: [-m[15], m[14], m[11], -m[10]],
            settings: [
                frame.taa.feedback.clamp(0.0, 0.99),
                if frame.reset { 1.0 } else { 0.0 },
                frame.exposure_ratio,
                0.0,
            ],
            parity: [
                f32::from(frame.parity & 1),
                width as f32 / extent.0.max(1) as f32,
                height as f32 / extent.1.max(1) as f32,
                if frame.taa.phone { 1.0 } else { 0.0 },
            ],
            // The opaque-only copy is always bound while the resolve draws.
            reactive: [frame.taa.reactive.code(), 1.0, 0.0, 0.0],
            offset: [
                frame.offset[0],
                frame.offset[1],
                canvas.0.max(1) as f32,
                canvas.1.max(1) as f32,
            ],
        }
    }
}

impl Feature for TaaPass {
    /// The resolve's block.
    const UPLOAD_BYTES: usize = BLOCK;
    type Ids = TaaIds;
    type Frame = TaaFrame;
    type Sources = TaaSources;

    fn new(ids: TaaIds, device: StepDevice) -> Self {
        Self {
            ids,
            multisampled: device.depth_samples() > 1,
            upscales: false,
            pipelines: [None; STEPS],
            created: false,
            staged_for: None,
            bound: None,
            drawn: [false; STEPS],
        }
    }

    fn frame(_settings: &SceneSettings, view: &StepView<'_>) -> Option<TaaFrame> {
        view.taa
    }

    /// Both read the motion target, and the upscale's steps read the scene's one sample for each
    /// pixel, on WebGPU.
    fn supported(frame: &TaaFrame, device: StepDevice) -> bool {
        let one_sample = device.compute && device.scene_samples == 1;
        device.draws_motion && (one_sample || !frame.upscales())
    }

    #[optimize(size)]
    fn sources(textures: &Planned<'_>) -> TaaSources {
        let upscales = textures.upscales();
        // The upscale's later steps leave the plan in a frame that draws no smaller picture.
        let written = |name: &str| textures.find(name).unwrap_or(0);
        let kept = |name: &str| if upscales { written(name) } else { 0 };
        TaaSources {
            color: textures.unresolved_color(),
            depth: textures.id(SCENE_DEPTH),
            motion: textures.motion(),
            histories: HISTORIES.map(written),
            resolved: written(COLOR),
            scene: textures.so_far(SCENE_COLOR),
            opaque: textures.id(OPAQUE),
            output: kept(OUTPUT_COLOR),
            converted: CONVERTED.map(kept),
        }
    }

    /// The resolve's pipelines, or the upscale's while it takes the resolve's place.
    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        frame: &TaaFrame,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let upscales = frame.upscales();
        if self.upscales != upscales {
            self.upscales = upscales;
            self.pipelines = [None; STEPS];
            self.bound = None;
        }
        let multisampled = self.multisampled;
        let steps = if upscales { STEPS } else { CONVERT_STEPS[0] };
        for (step, slot) in self.pipelines[..steps].iter_mut().enumerate() {
            slot.get_or_insert_with(|| pipelines.id(pipeline(step, multisampled, upscales)));
        }
        pipelines.all_built(self.pipelines.into_iter().flatten(), pipelines_built)
    }

    /// The block uploads only when an input changed. An upscale without a smaller picture draws
    /// nothing, and so makes and binds nothing.
    #[optimize(size)]
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &TaaFrame,
        sources: TaaSources,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        let runs = !self.upscales || sources.output != 0;
        self.drawn = std::array::from_fn(|step| runs && frame.draws(step, input.two_step));
        if !runs {
            return Ok(());
        }
        if !self.created {
            create_shared_objects(list, (ids.buffer, BLOCK as u32), ids.sampler)?;
            self.created = true;
        }
        let inputs = Staged {
            canvas: input.canvas,
            frame: *frame,
        };
        if self.staged_for != Some(inputs) {
            let block = self.block(inputs);
            let (at, bytes) = arena.push(bytes_of(&block))?;
            list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
            self.staged_for = Some(inputs);
        }
        if input.textures_made || self.bound != Some(sources) {
            self.bind(list, sources)?;
            self.bound = Some(sources);
        }
        Ok(())
    }

    fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.staged_for = None;
    }

    fn forget_sources(&mut self) {
        self.bound = None;
    }
}

/// The passes go by the place of their step, as they come from three places in the frame.
impl FrameStep for TaaPass {
    const ID: StepId = StepId::Taa;

    /// The upscale declares other passes than the resolve.
    fn layout(frame: &TaaFrame) -> u32 {
        u32::from(frame.upscales())
    }

    /// The copy of the color that the opaque pass and the debug lines leave, before a blended
    /// surface draws over it, so the resolve can tell where this frame blended. It reads the
    /// scene's color so far, which places it between the two passes.
    #[optimize(size)]
    fn declare(_frame: &TaaFrame, graph: &mut Declare<'_>) {
        let Some(size) = graph.camera_size() else {
            return;
        };
        let copy = Pass::new(OPAQUE_PASS, PassKind::Fullscreen)
            .size(size)
            .reads_so_far(SCENE_COLOR)
            .creates(OPAQUE, Target::color(FORMAT));
        graph.add_as(copy, OPAQUE_STEP);
    }

    /// The resolve, which reads the lit color as the subsurface blur leaves it, the scene's depth,
    /// the motion target, the copy of the opaque color and both histories as the last frames left
    /// them, and a copy step into each history. Each frame draws only the copy of its parity.
    ///
    /// The upscale has its first step here instead: it reads the same inputs but the histories, and
    /// keeps what it finds for this frame and the next in the target of the frame's parity.
    #[optimize(size)]
    fn declare_after(frame: &TaaFrame, graph: &mut Declare<'_>) {
        let upscales = frame.upscales();
        let target = Target::color(FORMAT);
        let size = if upscales { Size::Canvas } else { Size::Full };
        for (converted, history) in CONVERTED.into_iter().zip(HISTORIES) {
            if upscales {
                graph.keep(converted, target, Size::Scaled(0));
            }
            graph.keep(history, target, size);
        }
        let inputs = |graph: &Declare<'_>, name| {
            let pass = Pass::new(name, PassKind::Fullscreen)
                .reads(graph.unresolved_color())
                .reads(SCENE_DEPTH);
            graph.reads_motion(pass).reads(OPAQUE)
        };
        if upscales {
            for (parity, name) in CONVERT_PASSES.into_iter().enumerate() {
                let convert = inputs(graph, name)
                    .size(Size::Scaled(0))
                    .writes(CONVERTED[parity]);
                graph.add_as(convert, CONVERT_STEPS[parity]);
            }
        } else {
            let resolve = inputs(graph, RESOLVE_PASS);
            declare_blend(resolve, size, graph);
        }
    }

    /// The upscale, which reads the smaller picture's display color, what its first step kept of
    /// this frame and the last, and both histories, and creates the whole canvas's picture, and the
    /// copy step into each history.
    #[optimize(size)]
    fn declare_shown(frame: &TaaFrame, graph: &mut Declare<'_>) {
        if frame.upscales() {
            let upscale = Pass::new(UPSCALE_PASS, PassKind::Fullscreen)
                .reads(OUTPUT_COLOR)
                .reads(CONVERTED[0])
                .reads(CONVERTED[1]);
            declare_blend(upscale, Size::Canvas, graph);
        }
    }

    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        _builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        let step = usize::from(pass);
        let pipeline = self.pipelines[step].expect("the steps ask for their pipelines first");
        let group = match step {
            OPAQUE_STEP => 2,
            RESOLVE_STEP => 0,
            4 | 5 => 3,
            _ => 1,
        };
        draw_triangle(list, pipeline, self.ids.first_group + group)
    }

    fn draws(&self, pass: u8) -> bool {
        self.drawn[usize::from(pass)]
    }

    fn label(pass: u8) -> (PassRole, u32) {
        (PassRole::Taa, u32::from(pass))
    }

    fn scope(pass: u8) -> u32 {
        scope::of(scope::TAA, u32::from(pass))
    }
}

/// Declares `blend`, the resolve or the upscale, into a target of `size` with both histories, and
/// the copy of that target into each history.
#[optimize(size)]
fn declare_blend(blend: Pass, size: Size, graph: &mut Declare<'_>) {
    let blend = blend
        .size(size)
        .reads_so_far(HISTORIES[0])
        .reads_so_far(HISTORIES[1])
        .creates(COLOR, Target::color(FORMAT));
    graph.add_as(blend, RESOLVE_STEP);
    for (parity, name) in COPY_PASSES.into_iter().enumerate() {
        let copy = Pass::new(name, PassKind::Fullscreen)
            .size(size)
            .reads(COLOR)
            .writes(HISTORIES[parity]);
        graph.add_as(copy, COPY_STEPS[parity]);
    }
}

/// What the sketch asks of temporal anti-aliasing, and what the camera saw.
#[derive(Debug)]
pub(crate) struct TaaSettings {
    /// Its settings while the sketch turns it on.
    asked: Option<Taa>,
    /// What the camera saw in the last recorded frame.
    last: Option<LastView>,
    /// The camera's offset in the frame, in clip space.
    pub(crate) jitter: [f32; 2],
    /// The frames that the history has held since it last started again.
    frames: u32,
    /// The exposure that the last recorded frame drew with.
    last_exposure: f32,
}

impl Default for TaaSettings {
    fn default() -> Self {
        Self {
            asked: None,
            last: None,
            jitter: [0.0; 2],
            frames: 0,
            last_exposure: 1.0,
        }
    }
}

impl TaaSettings {
    /// Starts the history again from the next recorded frame.
    pub(crate) fn cut(&mut self) {
        self.last = None;
        self.frames = 0;
    }

    /// Forgets the history and the camera's offset, while nothing resolves.
    fn rest(&mut self) {
        self.cut();
        self.jitter = [0.0; 2];
        self.last_exposure = 1.0;
    }
}

impl SceneSettings {
    /// Temporal anti-aliasing's settings while it is on and no debug view draws.
    pub fn taa(&self) -> Option<Taa> {
        self.taa.asked.filter(|_| !self.debug_view.is_debug())
    }

    /// The temporal upscale's settings while it takes the resolve's place.
    pub fn upscale(&self) -> Option<Upscale> {
        self.taa().and_then(|taa| taa.upscale)
    }

    /// Turns temporal anti-aliasing on with its settings, or off with `None`, from the next
    /// recorded frame on. Its history starts again.
    pub fn set_taa(&mut self, taa: Option<Taa>) {
        if taa.is_none() {
            self.taa.rest();
        }
        self.taa.asked = taa;
    }

    /// What temporal anti-aliasing resolves with in this frame of `scene`'s positions of `parity`,
    /// on a canvas of `canvas` pixels at render scale `scale`, or `None` while it is off or without
    /// a camera. It takes the camera's offset for this frame, which the camera's view then draws
    /// with, and keeps what the camera sees for the next frame. Call it once per recorded frame. A
    /// frame that does not draw, `draws` false, writes no history, so the two frames that draw
    /// after it start the history again.
    pub(crate) fn taa_frame(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) -> Option<TaaFrame> {
        let Some(settings) = self.taa() else {
            self.taa.rest();
            return None;
        };
        let view = self.views.first()?;
        let size = view.draw_size(canvas, scale);
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let camera = view.transform(scene, parity, aspect)?;
        let sequence = match settings.upscale {
            Some(_) => upscale_sequence(canvas.0, size.0),
            None => SEQUENCE,
        };
        self.taa.jitter = if settings.jitter {
            jitter_of(self.clock[2].to_bits(), sequence)
        } else {
            [0.0; 2]
        };
        let at = camera.cell.absolute();
        let previous = self.taa.last.replace(LastView {
            view_proj: camera.view_proj,
            at,
        });
        // The resolve reads the history of the other parity, so both must hold a frame before
        // either is trusted.
        let reproject = previous.and_then(|last| reprojection(&camera.view_proj, at, &last));
        let cut = settings.upscale.is_some() && reproject.as_ref().is_some_and(cuts);
        let reset = previous.is_none() || self.taa.frames < 2 || cut;
        self.taa.frames = if draws {
            self.taa.frames.saturating_add(1)
        } else {
            0
        };
        // The history holds the colors that the frame before wrote, under the exposure it drew
        // with. A frame that changes the exposure scales the history into its own before blending.
        let exposure = self.drawn_output().exposure;
        let last_exposure = std::mem::replace(&mut self.taa.last_exposure, exposure);
        let exposure_ratio =
            if reset || !settings.exposure || last_exposure <= 0.0 || exposure <= 0.0 {
                1.0
            } else {
                exposure / last_exposure
            };
        let mut identity = [0.0; 16];
        for k in 0..4 {
            identity[k * 5] = 1.0;
        }
        Some(TaaFrame {
            taa: settings,
            size,
            projection: camera.projection,
            reproject: reproject.unwrap_or(identity),
            exposure_ratio,
            reset,
            parity: (self.clock[2].to_bits() & 1) as u8,
            offset: self.taa.jitter,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{orthographic_reversed, perspective_reversed};

    /// The block's depth terms, as [`TaaPass::block`] gives them for a projection.
    fn depth_terms(projection: &Mat4) -> [f32; 4] {
        [
            -projection[15],
            projection[14],
            projection[11],
            -projection[10],
        ]
    }

    /// The distance that the block's terms give for a depth value.
    fn distance(terms: &[f32; 4], depth: f32) -> f32 {
        -((terms[0] * depth + terms[1]) / (terms[2] * depth + terms[3]))
    }

    #[test]
    fn the_depth_terms_give_the_distance_in_front_of_the_camera() {
        let perspective = perspective_reversed(1.0, 1.5, 0.1, 100.0);
        let orthographic = orthographic_reversed(-4.0, 4.0, -2.0, 2.0, 1.0, 10.0);
        for (projection, distances) in [
            (perspective, [0.1f32, 1.0, 50.0, 100.0].as_slice()),
            (orthographic, [1.0f32, 5.5, 7.75, 10.0].as_slice()),
        ] {
            let terms = depth_terms(&projection);
            for &expected in distances {
                let z = -expected;
                let clip_z = projection[10] * z + projection[14];
                let clip_w = projection[11] * z + projection[15];
                let given = distance(&terms, clip_z / clip_w);
                assert!(
                    (given - expected).abs() < 1e-3 * expected,
                    "{expected}: {given}"
                );
            }
        }
    }

    fn frame(upscale: Option<Upscale>) -> TaaFrame {
        TaaFrame {
            taa: Taa {
                upscale,
                ..Taa::default()
            },
            size: (960, 540),
            projection: perspective_reversed(1.0, 1.5, 0.1, 100.0),
            reproject: [0.0; 16],
            exposure_ratio: 1.0,
            reset: false,
            parity: 1,
            offset: [0.0; 2],
        }
    }

    #[test]
    fn a_frame_draws_the_copy_of_its_parity_and_an_upscale_waits_for_a_smaller_picture() {
        let ids = TaaIds {
            buffer: 1,
            sampler: 2,
            first_group: 3,
        };
        let drawn = |upscale: Option<Upscale>, two_step: bool, output: u32| {
            let mut pass = TaaPass::new(ids, StepDevice::webgpu(1));
            let mut pipelines = PipelineCache::default();
            pass.request_pipelines(&frame(upscale), &mut pipelines, 0);
            let mut list = DrawList::with_capacity(4096);
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            let input = StepInput {
                two_step,
                ..StepInput::drawn((1920, 1080))
            };
            let sources = TaaSources {
                output,
                ..TaaSources::default()
            };
            pass.upload(&mut list, &mut arena, input, &frame(upscale), sources)
                .unwrap();
            // The graph holds the upscale's own steps only while it upscales.
            let held = if upscale.is_some() {
                STEPS
            } else {
                CONVERT_STEPS[0]
            };
            let steps: Vec<u8> = (0..held as u8).filter(|&step| pass.draws(step)).collect();
            (steps, list.is_empty())
        };
        assert_eq!(drawn(None, false, 0), (vec![0, 1, 3], false));
        let upscale = Some(Upscale::default());
        assert_eq!(drawn(upscale, true, 9), (vec![0, 1, 3, 5], false));
        // The graph holds the smaller picture, and this frame draws at the whole canvas's scale.
        assert_eq!(drawn(upscale, false, 9), (vec![0, 5], false));
        // The graph holds none, so no step has what it reads.
        assert_eq!(drawn(upscale, false, 0), (vec![], true));
    }

    #[test]
    fn the_offsets_stay_within_half_a_pixel_and_repeat_every_eight_frames() {
        let offsets: Vec<[f32; 2]> = (0..SEQUENCE).map(jitter).collect();
        for offset in &offsets {
            assert!(offset.iter().all(|v| v.abs() <= 0.5), "{offset:?}");
        }
        assert_eq!(jitter(3), jitter(3 + SEQUENCE));
        // The eight offsets are all different and balance near the pixel's center.
        let mean = offsets
            .iter()
            .fold([0.0; 2], |sum, o| [sum[0] + o[0], sum[1] + o[1]]);
        assert!(
            mean.iter().all(|v| (v / SEQUENCE as f32).abs() < 0.07),
            "{mean:?}"
        );
        assert_eq!(jitter(0), [0.0, 1.0 / 3.0 - 0.5]);
    }

    #[test]
    fn the_upscale_draws_eight_offsets_for_each_pixel_of_the_canvas() {
        // The three ratios of the trial, for a canvas 3024 pixels wide.
        for (drawn, frames) in [(2144, 16), (1854, 22), (1748, 24), (3024, 8)] {
            assert_eq!(upscale_sequence(3024, drawn), frames, "{drawn}");
        }
        let offsets: Vec<[f32; 2]> = (0..22).map(|frame| jitter_of(frame, 22)).collect();
        for (place, offset) in offsets.iter().enumerate() {
            assert!(offset.iter().all(|v| v.abs() <= 0.5), "{offset:?}");
            assert!(!offsets[..place].contains(offset), "{offset:?}");
        }
        assert_eq!(jitter_of(22, 22), jitter_of(0, 22));
    }

    #[test]
    fn a_cut_is_a_picture_that_shares_nothing_with_the_last_one() {
        let turned = |angle: f32| {
            let projection = perspective_reversed(1.0, 1.5, 0.1, 100.0);
            let (sin, cos) = angle.sin_cos();
            let turn = [
                cos, 0.0, -sin, 0.0, 0.0, 1.0, 0.0, 0.0, sin, 0.0, cos, 0.0, 0.0, 0.0, 0.0, 1.0,
            ];
            let last = LastView {
                view_proj: projection,
                at: [0.0; 3],
            };
            reprojection(&multiply(&projection, &turn), [0.0; 3], &last).unwrap()
        };
        assert!(!cuts(&turned(0.0)));
        assert!(!cuts(&turned(0.05)));
        assert!(!cuts(&turned(-0.6)));
        assert!(cuts(&turned(2.0)));
        assert!(cuts(&turned(std::f32::consts::PI)));
    }

    #[test]
    fn a_frame_draws_the_steps_of_its_own_parity() {
        let frame = |upscale: Option<Upscale>, parity: u8| TaaFrame {
            taa: Taa {
                upscale,
                ..Taa::default()
            },
            size: (64, 64),
            projection: [0.0; 16],
            reproject: [0.0; 16],
            exposure_ratio: 1.0,
            reset: false,
            parity,
            offset: [0.0; 2],
        };
        let drawn = |frame: TaaFrame, shows: bool| -> Vec<usize> {
            (0..STEPS)
                .filter(|&step| frame.draws(step, shows))
                .collect()
        };
        let upscale = Some(Upscale::default());
        assert_eq!(drawn(frame(upscale, 0), true), [0, 1, 2, 4]);
        assert_eq!(drawn(frame(upscale, 1), true), [0, 1, 3, 5]);
        // A frame that shows the scene's own color leaves the history as it was.
        assert_eq!(drawn(frame(upscale, 1), false), [0, 5]);
        assert_eq!(drawn(frame(None, 1), false)[..3], [0, 1, 3]);
    }

    #[test]
    fn a_still_camera_reprojects_each_point_onto_itself_without_the_offset() {
        let projection = perspective_reversed(1.0, 1.5, 0.1, 100.0);
        let last = LastView {
            view_proj: projection,
            at: [1.0, 2.0, 3.0],
        };
        let m = reprojection(&projection, [1.0, 2.0, 3.0], &last).unwrap();
        // A point of this frame's clip space lands where the projection puts it.
        let clip = [0.2f32, -0.4, 0.5, 1.0];
        let out: Vec<f32> = (0..4)
            .map(|row| (0..4).map(|k| m[k * 4 + row] * clip[k]).sum())
            .collect();
        let (x, y) = (out[0] / out[3], out[1] / out[3]);
        assert!((x - clip[0]).abs() < 1e-4, "{x}");
        assert!((y - clip[1]).abs() < 1e-4, "{y}");
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use super::*;
    use crate::capsule::Capsules;
    use crate::effects::{self, Effect, EffectJoins, EffectMaps};
    use crate::frame_graph::test_graph::{IDS, frame_graph, operands, set_step, steps};
    use crate::frame_graph::{FrameGraph, MOTION_TARGET, Role};
    use crate::grading::Grading;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    /// True for the bind group of a step of temporal anti-aliasing.
    fn taa_step(group: u32) -> bool {
        (IDS.steps.taa.first_group..IDS.steps.taa.first_group + STEPS as u32).contains(&group)
    }

    #[test]
    fn the_resolve_copies_the_opaque_color_before_a_blend_draws() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        frames.set_transparent(true);
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        let mut identity = [0.0; 16];
        for k in 0..4 {
            identity[k * 5] = 1.0;
        }
        set_step(
            &mut frames,
            |steps| &mut steps.taa,
            Some(TaaFrame {
                taa: Taa::default(),
                size: canvas,
                projection: identity,
                reproject: identity,
                exposure_ratio: 1.0,
                reset: true,
                parity: 1,
                offset: [0.0; 2],
            }),
        );
        let list_pipelines = |frames: &mut FrameGraph, pipelines: &mut PipelineCache| {
            frames.request_pipelines(pipelines, 1, 1);
            pipelines
                .create_new(&mut DrawList::with_capacity(8192), 2)
                .unwrap();
            frames.request_pipelines(pipelines, 2, 2);
        };
        list_pipelines(&mut frames, &mut pipelines);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        assert!(names.iter().any(|name| name == OPAQUE_PASS), "{names:?}");
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        assert!(place(OPAQUE_PASS) < place("Transparent"), "{names:?}");
        assert!(place(OPAQUE_PASS) < place(RESOLVE_PASS), "{names:?}");
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        // The copy reads the scene color as the opaque pass resolved it, and the resolve reads it
        // with the blended surfaces.
        let so_far = frames.sampled_so_far_id(SCENE_COLOR).unwrap();
        let last = frames.sampled_id(SCENE_COLOR).unwrap();
        assert_ne!(so_far, last);
        let groups = operands(&list, Op::CreateBindGroup);
        let reads = |layout: u32, id: u32| {
            groups
                .iter()
                .filter(|group| taa_step(group[0]) && group[1] == layout)
                .any(|group| {
                    group[3..]
                        .chunks(5)
                        .any(|entry| entry[1] == resource_kind::TEXTURE && entry[2] == id)
                })
        };
        assert!(reads(bind_layout::VIEW_COPY, so_far));
        assert!(!reads(bind_layout::VIEW_COPY, last));
        assert!(reads(bind_layout::TAA_MS, last));
        assert!(!reads(bind_layout::TAA_MS, so_far));
        let layouts: Vec<u32> = operands(&list, Op::CreateBindGroup)
            .iter()
            .filter(|group| taa_step(group[0]))
            .map(|group| group[1])
            .collect();
        let resolve = if true {
            bind_layout::TAA_MS
        } else {
            bind_layout::TAA
        };
        assert_eq!(
            layouts,
            [resolve, bind_layout::VIEW_COPY, bind_layout::VIEW_COPY]
        );
    }

    #[test]
    fn the_temporal_upscale_draws_between_the_two_steps_of_the_final_pass() {
        let canvas = (1280, 720);
        let scale = RenderScale::from_thousandths(613);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::None, true, true);
        frames.set_scaling(true, scale);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        let mut identity = [0.0; 16];
        for k in 0..4 {
            identity[k * 5] = 1.0;
        }
        set_step(
            &mut frames,
            |steps| &mut steps.taa,
            Some(TaaFrame {
                taa: Taa {
                    upscale: Some(Upscale::default()),
                    ..Taa::default()
                },
                size: (785, 441),
                projection: identity,
                reproject: identity,
                exposure_ratio: 1.0,
                reset: false,
                parity: 1,
                offset: [0.25, -0.125],
            }),
        );
        frames.request_pipelines(&mut pipelines, 1, 1);
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(frames.features().taa.draws());
        frames.sync(&[View::default()]);
        frames.prepare(&mut list, canvas, scale).unwrap();
        // The scene's color goes on to the effects and the first step without a resolve.
        assert_eq!(frames.scene_output(), SCENE_COLOR);
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        for pass in CONVERT_PASSES {
            assert!(place(pass) < place(UPSCALE_PASS), "{names:?}");
        }
        assert!(place("Output") < place(UPSCALE_PASS), "{names:?}");
        for copy in COPY_PASSES {
            assert!(place(UPSCALE_PASS) < place(copy), "{names:?}");
        }
        assert!(place(UPSCALE_PASS) < place("Final"), "{names:?}");
        assert!(!names.iter().any(|name| name == RESOLVE_PASS));
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        // The upscale's group reads the smaller picture and both converted targets, and its first
        // step's the scene.
        let id = |name: &str| frames.sampled_id(name).unwrap();
        let groups = operands(&list, Op::CreateBindGroup);
        let reads = |id: u32| {
            groups
                .iter()
                .filter(|group| group[1] == bind_layout::TAA)
                .filter(|group| {
                    group[3..]
                        .chunks(5)
                        .any(|entry| entry[1] == resource_kind::TEXTURE && entry[2] == id)
                })
                .count()
        };
        for name in [OUTPUT_COLOR, SCENE_DEPTH, MOTION_TARGET, OPAQUE] {
            assert_eq!(reads(id(name)), 1, "{name}");
        }
        for name in CONVERTED {
            assert_eq!(reads(id(name)), 1, "{name}");
        }
        assert!(
            frames.draws(Role::Step(StepId::Taa, 1)) && frames.draws(Role::Step(StepId::Taa, 5))
        );
        assert!(
            !frames.draws(Role::Step(StepId::Taa, 2)) && !frames.draws(Role::Step(StepId::Taa, 4))
        );
        // Several samples for each pixel leave the upscale out.
        let mut msaa = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, true);
        let frame = frames.features().taa.frame().unwrap();
        set_step(&mut msaa, |steps| &mut steps.taa, Some(frame));
        assert!(!msaa.features().taa.wanted());
        // Neither does a device that draws no motion target.
        frames.allow_motion(false, true);
        set_step(&mut frames, |steps| &mut steps.taa, Some(frame));
        assert!(!frames.features().taa.wanted());
    }

    #[test]
    fn temporal_anti_aliasing_resolves_before_the_effects_and_keeps_its_history() {
        let canvas = (1280, 720);
        for gpu_culling in [true, false] {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, gpu_culling, false);
            frames.sync(&[View::default()]);
            let mut list = DrawList::with_capacity(8192);
            let mut pipelines = PipelineCache::default();
            let effect = Effect {
                template: 64,
                depth: false,
                bloom: None,
                values: [0.0; effects::EFFECT_FLOATS],
                maps: EffectMaps::NONE,
            };
            frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
            let mut identity = [0.0; 16];
            for k in 0..4 {
                identity[k * 5] = 1.0;
            }
            set_step(
                &mut frames,
                |steps| &mut steps.taa,
                Some(TaaFrame {
                    taa: Taa::default(),
                    size: canvas,
                    projection: identity,
                    reproject: identity,
                    exposure_ratio: 1.0,
                    reset: true,
                    parity: 1,
                    offset: [0.0; 2],
                }),
            );
            frames.request_pipelines(&mut pipelines, 1, 1);
            assert!(!frames.features().taa.draws(), "it waits for its pipelines");
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            assert!(frames.features().taa.draws());
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
            let place = |name: &str| names.iter().position(|n| n == name).unwrap();
            assert!(place(RESOLVE_PASS) < place(COPY_PASSES[0]), "{names:?}");
            assert!(place(RESOLVE_PASS) < place(COPY_PASSES[1]), "{names:?}");
            assert!(place(COPY_PASSES[1]) < place("Final"), "{names:?}");
            assert!(place(RESOLVE_PASS) < place(effects::PASSES[0]), "{names:?}");
            assert_eq!(frames.scene_output(), COLOR);
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            list.clear();
            frames
                .upload(
                    &mut list,
                    &mut arena,
                    Output::default(),
                    Grading::default(),
                    Capsules::NONE,
                    None,
                    0,
                )
                .unwrap();
            let layouts: Vec<u32> = operands(&list, Op::CreateBindGroup)
                .iter()
                .filter(|group| taa_step(group[0]) && group[0] < IDS.steps.taa.first_group + 2)
                .map(|group| group[1])
                .collect();
            let resolve = if gpu_culling {
                bind_layout::TAA_MS
            } else {
                bind_layout::TAA
            };
            assert_eq!(layouts, [resolve, bind_layout::VIEW_COPY]);
            // A frame of parity 1 draws only the copy into the second history.
            assert!(
                !frames.draws(Role::Step(StepId::Taa, 2))
                    && frames.draws(Role::Step(StepId::Taa, 3))
            );
        }
    }
}
