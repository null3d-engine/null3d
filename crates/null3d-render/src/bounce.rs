//! Screen-space bounce light: one bounce of the indirect diffuse light that the camera's own view
//! showed in the frame before, which the camera's opaque pass mixes into the ambient light in place
//! of the environment's diffuse light. The render graph's steps run in the screen texture's block,
//! after ambient occlusion's steps and before the opaque pass (see [`crate::frame_graph`]), on
//! ambient occlusion's grid:
//!
//! 1. The trace takes each texel's surface position and normal, which ambient occlusion's depth
//!    copy and horizon step give it, and samples a disk of screen texels around it. A sample whose
//!    surface lies in the texel's hemisphere, within the reach, takes the color that the frame
//!    before showed there, from the copy that transmission and reflections read too, weighted by
//!    the cosine of its direction, by how bright it is, and by the sampled surface's diffuse share.
//!    The share comes from the depth prepass's one-byte surface term, which the prepass writes
//!    beside its depth, so a metal or glossy surface's specular color is not bounced as diffuse
//!    light. The texel writes the mean light times pi, and the share of the disk that found a
//!    surface. The light is in `crates/null3d-shaders/wgsl/bounce.wgsl`.
//! 2. The denoise blurs that light over a square of texels that keeps to each texel's own surface, by
//!    each tap's distance from its plane and its normal, as ambient occlusion's denoise does. A very
//!    bright texel takes a bounded share, so one sample that found a lamp shows as no blob. Light
//!    that few samples found fades.
//! 3. The denoise runs again over taps that lie farther apart, which spreads what is left of such a
//!    texel too thin to see.
//!
//! The second denoise writes the light into the second layer of the screen texture, which the opaque pass
//! reads beside the occlusion (`null3d::gtao`). Screen-space reflections' trace target holds a
//! second layer too, because either target can be the screen texture that the opaque pass binds.
//!
//! Every step reads a target that another step wrote, never its own. The settings live in one
//! uniform buffer, uploaded only when a setting, the camera's lens, the canvas or the render scale
//! changed. A new render scale makes no GPU object: the steps draw a corner of their targets, as
//! the render scale's passes do. WebGL2 counts rows from the bottom, and its shader builds turn
//! rows around.
//!
//! A mirror's color holds only what it shows this view, not light that its surface sends every way,
//! so the gather leaves out the samples that lie on a mirror view's plane.
//!
//! The feature draws only while the scene color is HDR: the copy that its samples read holds the
//! display's color on the 8-bit path, which is no radiance to bounce. There, while the page measures
//! it, the steps estimate it for the measure alone, after the camera's opaque pass and its color
//! copy: the depth copy takes sample 0 of the scene's own depth, as no prepass runs, and the
//! estimate bounds the light from above from the display's color (`estimate` in `bounce.wgsl`).
//! Nothing draws the estimate, so the scene's pipelines stay the 8-bit path's own.

use null3d_core::instances::BatchTable;
use null3d_core::layers::shares_layer;
use null3d_core::scene::{SceneStorage, flags};
use null3d_core::world::UNBOUNDED_RADIUS;
use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, buffer_usage as usage, format, layout as bind_layout, pass_flags,
    resource_kind, state_flags, template, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::frame::{RecordError, SceneSettings, UploadArena, address};
use crate::graph::{RenderScale, Size};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::triangle_pass::{draw_triangle, set_corner};
use crate::view::{View, ViewFrame};

/// The most mirrors whose surfaces the gather leaves out. A mirror past them sends bounce light as
/// any surface does.
pub(crate) const MAX_MIRRORS: usize = 2;

/// The steps: the trace, then the denoise's two passes.
pub(crate) const STEPS: usize = 3;
/// Each pass of the denoise: the taps that it takes to each side of a texel, and the texels from one
/// tap to the next. The first pass's weights fall to zero 3 texels away, where the second pass's
/// next tap lies, so the two leave no gap. They read 34 texels and reach 5 texels each way, where
/// one square of that reach reads 121.
const DENOISE: [(f32, f32); STEPS - 1] = [(2.0, 1.0), (1.0, 3.0)];
/// The place of the estimate's pipeline, which takes the trace's step on the 8-bit path.
const ESTIMATE: usize = STEPS;
/// The last tone mapping code that the estimate undoes, the built-in curves' last. A custom curve
/// takes the code past it, and the estimate counts its every light as unbounded.
const LAST_CURVE: u32 = 4;

/// The measure's grid of cells, across and down. A row of cells fills one row of the copy, whose
/// rows a copy to a buffer lays out 256 bytes apart.
pub(crate) const MEASURE_GRID: (u32, u32) = (64, 4);
/// The measure's target: each cell's count in base 256, in its red and green bytes.
const MEASURE_FORMAT: u32 = format::RGBA8_UNORM;
const MEASURE_ROW_BYTES: u32 = MEASURE_GRID.0 * 4;
const MEASURE_BYTES: u32 = MEASURE_ROW_BYTES * MEASURE_GRID.1;
/// The least change of a texel's light that the measure counts: the linear light whose sRGB code is
/// 2 of 255. The sRGB curve is steepest at black, and a tone curve's slope stays at most 1 there, so
/// a smaller change moves no display level by 2 anywhere.
pub(crate) const MEASURE_FLOOR: f32 = 0.000_607;
/// The frames in a row that must draw the bounce light before the measure counts one. The first
/// frame after the light starts gathers from a copy of the frame before, which may hold the 8-bit
/// path's display color.
const MEASURE_AFTER: u8 = 2;
/// The brightest diffuse light that stands for one that the measure cannot bound, as a reflection
/// probe's: every texel that the bounce light reaches counts.
pub(crate) const UNBOUNDED_LIGHT: f32 = 1e30;

/// The format of the steps' targets: the bounce light in rgb and its share in alpha.
pub(crate) const FORMAT: u32 = format::RGBA16_FLOAT;

/// The size of the steps' targets, and the screen texture's: half the render size, of which a
/// lower scale draws a corner.
pub(crate) const SIZE: Size = crate::ao::SIZE;

/// The most samples that one texel gathers.
pub const MAX_RAYS: u32 = 16;

/// The most distance from a texel that a sample's surface lights it, in meters.
pub const MAX_DISTANCE: f32 = 20.0;

/// How near the texel's own surface a sample must be to send nothing, in meters.
const BIAS: f32 = 0.05;

/// The radius of the disk of screen texels that each texel gathers, in texels of the steps, which
/// is twice this many pixels of the picture. The disk is wide enough that a wall beside a floor
/// still lights the floor under it, and narrow enough that the wall's color does not spread across
/// the surface it lands on as a haze.
const GATHER_RADIUS: f32 = 48.0;

/// The share of the screen over which the light fades toward its edges.
const EDGE_FADE: f32 = 0.1;

/// How far from a surface's plane the denoise still takes a tap, as a share of the surface's
/// distance from the camera: ambient occlusion's own share (`SURFACE_PLANE` in `ao.wgsl`), which
/// keeps light on its own surface.
const SURFACE_PLANE: f32 = 0.01;
/// The power that a tap's normal alignment is raised to: stronger than the occlusion's, so light
/// does not bend around a corner.
const NORMAL_POWER: f32 = 16.0;

/// Bytes of the steps' block, the alignment of a buffer binding's offset and size.
const BLOCK_STRIDE: u32 = 256;
const BLOCK_BYTES: u32 = 256;

/// Screen-space bounce light's settings, which the sketch's quality settings give.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounce {
    /// The samples that each texel gathers, from 1 to [`MAX_RAYS`].
    pub rays: u32,
    /// The most distance from a texel that a sample's surface lights it, in meters.
    pub max_distance: f32,
    /// From 0 to 1: the share of the ambient light that the bounce light takes.
    pub intensity: f32,
}

impl Default for Bounce {
    fn default() -> Self {
        Self {
            rays: 4,
            max_distance: MAX_DISTANCE,
            // The screen's disk over-represents what stands beside a texel, so the light takes a
            // share of the ambient light rather than all of it.
            intensity: 0.75,
        }
    }
}

/// The steps' block, as `bounce.wgsl` lays out its `Settings` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct Block {
    projection: Mat4,
    inverse_projection: Mat4,
    corners: [f32; 4],
    extents: [f32; 4],
    ray: [f32; 4],
    shape: [f32; 4],
    copy: [f32; 4],
    mirrors: [[f32; 4]; MAX_MIRRORS],
    vignette: [f32; 4],
}

/// The GPU objects of screen-space bounce light, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BounceIds {
    /// The uniform buffer of the steps' settings.
    pub(crate) buffer: u32,
    /// The bind group of each step, from this id on.
    pub(crate) first_group: u32,
    /// The measure's objects.
    pub(crate) measure: MeasureIds,
}

impl BounceIds {
    /// Takes the ids of the objects of the steps and the measure from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            first_group: ids.groups(STEPS as u32),
            measure: MeasureIds {
                block: ids.buffers(1),
                read: ids.buffers(1),
                counts: ids.textures(1),
                group: ids.groups(1),
            },
        }
    }
}

/// The textures that each step reads at bindings 1 to 4: the depth copy, the horizon step's
/// target, the color copy for the trace or the step before's light for a denoise, and the depth
/// prepass's surface term.
pub(crate) type StepSources = [[u32; 4]; STEPS];

/// The pipeline of a step, or of the estimate: one triangle into its target.
const fn pipeline(step: usize) -> PipelineKey {
    let template = match step {
        0 => template::BOUNCE_TRACE,
        ESTIMATE => template::BOUNCE_ESTIMATE,
        _ => template::BOUNCE_DENOISE,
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

/// What a frame of the steps draws with, which the frame builder gives each frame while the bounce
/// light draws.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BounceFrame {
    pub(crate) bounce: Bounce,
    /// The camera's projection and its inverse.
    pub(crate) projection: (Mat4, Mat4),
    /// The planes of the scene's mirrors in the camera's view space: the normal and the camera's
    /// height over the plane, with a normal of zero for none.
    pub(crate) mirrors: [[f32; 4]; MAX_MIRRORS],
    /// What the 8-bit path's estimate reads the display's color with, or `None` on the HDR path.
    pub(crate) estimate: Option<Estimate>,
}

/// How the 8-bit path's fragment shaders turned light into the display's color, which the estimate
/// undoes: the tone mapping code, past the built-in codes for a custom curve, and the vignette's
/// values.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Estimate {
    pub(crate) curve: u32,
    pub(crate) vignette: [f32; 4],
}

impl Estimate {
    /// The estimate of the built-in curve `curve`, or of a custom one with `None`.
    pub(crate) fn new(curve: Option<u32>, vignette: [f32; 4]) -> Self {
        Self {
            curve: curve.unwrap_or(LAST_CURVE + 1),
            vignette,
        }
    }
}

/// A plane relative to the camera, as [`crate::mirror::Mirror::relative_to`] gives it, in the view
/// space of the column-major matrix `view`, which takes positions relative to the camera. A point
/// `p` of the view lies on the plane where the normal's product with `p` plus the height is 0.
pub(crate) fn view_plane(view: &Mat4, [x, y, z, height]: [f32; 4]) -> [f32; 4] {
    [
        view[0] * x + view[4] * y + view[8] * z,
        view[1] * x + view[5] * y + view[9] * z,
        view[2] * x + view[6] * y + view[10] * z,
        height,
    ]
}

impl BounceFrame {
    /// The most samples that the block takes, clamped to what the shader reads.
    fn rays(self) -> u32 {
        self.bounce.rays.clamp(1, MAX_RAYS)
    }
}

/// Screen-space bounce light's GPU objects, its settings and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct BouncePass {
    ids: BounceIds,
    /// The steps' pipelines, then the estimate's.
    pipelines: [Option<u32>; STEPS + 1],
    created: bool,
    uploaded: Option<[Block; STEPS]>,
    /// The textures that each step's bind group reads, or zeros before the groups exist.
    bound: StepSources,
}
impl BouncePass {
    /// The steps, with GPU objects from `ids`.
    pub(crate) fn new(ids: BounceIds) -> Self {
        Self {
            ids,
            pipelines: [None; STEPS + 1],
            created: false,
            uploaded: None,
            bound: [[0; 4]; STEPS],
        }
    }

    /// Bytes a frame may copy into its arena: the steps' blocks.
    pub(crate) const UPLOAD_BYTES: usize = (BLOCK_STRIDE * STEPS as u32) as usize;

    /// The places of the pipelines that the steps draw with: the estimate's in the trace's step
    /// while `estimate`.
    fn places(estimate: bool) -> [usize; STEPS] {
        [if estimate { ESTIMATE } else { 0 }, 1, 2]
    }

    /// The ids of the pipelines that the steps draw with, as [`Self::places`] picks them, that the
    /// pass asked for.
    pub(crate) fn pipeline_ids(&self, estimate: bool) -> impl Iterator<Item = u32> + '_ {
        Self::places(estimate)
            .into_iter()
            .filter_map(|place| self.pipelines[place])
    }

    /// Asks `pipelines` for the pipelines that the steps draw with, once.
    pub(crate) fn request_pipelines(&mut self, pipelines: &mut PipelineCache, estimate: bool) {
        for place in Self::places(estimate) {
            self.pipelines[place].get_or_insert_with(|| pipelines.id(pipeline(place)));
        }
    }

    /// Makes the buffer when the GPU lacks it, uploads the settings when they changed, and binds
    /// each step to its `sources` when its group is new or the frame made the plan's textures
    /// again. `corner` is the screen texture's drawn corner.
    #[optimize(size)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        frame: &BounceFrame,
        canvas: (u32, u32),
        scale: RenderScale,
        corner: (u32, u32),
        sources: &StepSources,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffer,
                    BLOCK_STRIDE * STEPS as u32,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.created = true;
        }
        let blocks = blocks(frame, canvas, scale, corner);
        if !same_bytes(self.uploaded.as_ref(), &blocks) {
            for (step, block) in blocks.iter().enumerate() {
                let (at, bytes) = arena.push(bytes_of(block))?;
                list.push(
                    Op::WriteBuffer,
                    &[ids.buffer, step as u32 * BLOCK_STRIDE, at, bytes],
                )?;
            }
            self.uploaded = Some(blocks);
        }
        if !textures_made && self.bound == *sources {
            return Ok(());
        }
        for (step, &textures) in sources.iter().enumerate() {
            let offset = step as u32 * BLOCK_STRIDE;
            let mut words = [0; 28];
            words[..3].copy_from_slice(&[ids.first_group + step as u32, bind_layout::BOUNCE, 5]);
            words[3..8].copy_from_slice(&[
                0,
                resource_kind::BUFFER,
                ids.buffer,
                offset,
                BLOCK_BYTES,
            ]);
            for (binding, &texture) in textures.iter().enumerate() {
                let at = 8 + 5 * binding;
                words[at..at + 5].copy_from_slice(&[
                    binding as u32 + 1,
                    resource_kind::TEXTURE,
                    texture,
                    0,
                    0,
                ]);
            }
            list.push(Op::CreateBindGroup, &words)?;
        }
        self.bound = *sources;
        Ok(())
    }

    /// Records step `step` inside the render pass that the render graph began into its target, over
    /// the corner `(width, height)`: the estimate in the trace's place while `estimate`.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        step: usize,
        (width, height): (u32, u32),
        estimate: bool,
    ) -> Result<(), RecordError> {
        let pipeline = self.pipelines[Self::places(estimate)[step]]
            .expect("the steps ask for their pipelines first");
        set_corner(list, (width, height))?;
        draw_triangle(list, pipeline, self.ids.first_group + step as u32)
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipelines keep their ids, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.uploaded = None;
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [[0; 4]; STEPS];
    }
}

/// What the measure counts with in a frame, while the page asks for it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MeasureFrame {
    /// The control slot that a landed count raises by one.
    pub(crate) slot: u32,
    /// The page's run of the measure, from 1: a count of an earlier run is dropped.
    pub(crate) run: u32,
    /// The strongest color channel of the brightest diffuse light that the bounce light can take
    /// the place of, in the frame's exposed units: the environment's, or [`UNBOUNDED_LIGHT`].
    pub(crate) brightest: f32,
}

/// A bound of every color channel of the diffuse light that the environment's nine coefficients
/// `sh`, times `intensity`, give a surface facing any way: each channel's terms at their largest, as
/// `sh_irradiance` in `lighting.wgsl` weights them, and the largest channel of the three.
pub(crate) fn brightest_diffuse(sh: &[[f32; 4]; 9], intensity: f32) -> f32 {
    const WEIGHTS: [f32; 9] = [
        0.886_227, 1.023_328, 1.023_328, 1.023_328, 0.429_043, 0.429_043, 0.495_417, 0.429_043,
        0.429_043,
    ];
    let channel = |c: usize| -> f32 {
        sh.iter()
            .zip(WEIGHTS)
            .map(|(term, weight)| term[c].abs() * weight)
            .sum()
    };
    channel(0).max(channel(1)).max(channel(2)) * intensity.max(0.0)
}

/// The GPU objects of the measure, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct MeasureIds {
    /// The uniform buffer of the measure's block, and the buffer that the counts copy into.
    pub(crate) block: u32,
    pub(crate) read: u32,
    /// The grid of counts that the measure draws.
    pub(crate) counts: u32,
    /// The measure's bind group.
    pub(crate) group: u32,
}

/// The measure of the bounce light: on a frame that the page asks for, a small grid's fragments
/// count the texels of the screen texture where the bounce light can change the picture by more
/// than [`MEASURE_FLOOR`], and the counts come back to engine memory. One count is on its way at
/// a time, and the page takes it once its control slot rose. A count reads only a frame whose
/// light gathered from a frame that drew the light too, so no frame of a switch to HDR color
/// counts. The count of the same frame is the same on every run: it depends on the frame's pixels
/// alone.
#[derive(Debug)]
pub(crate) struct BounceMeasure {
    ids: MeasureIds,
    pipeline: Option<u32>,
    made: bool,
    uploaded: Option<Block>,
    bound: [u32; 4],
    /// Where a count lands, as the GPU writes the grid's texels.
    landed: Box<[u8; MEASURE_BYTES as usize]>,
    /// The run and the texels of the count on its way back, while one is.
    pending: Option<(u32, u32)>,
    /// The frames in a row that drew the bounce light, up to [`MEASURE_AFTER`], and whether they
    /// drew the 8-bit path's estimate of it.
    drawn: u8,
    estimated: bool,
    /// The texels of the count that this frame records, once [`Self::prepare`] chose to.
    records: Option<u32>,
}

impl BounceMeasure {
    pub(crate) fn new(ids: MeasureIds) -> Self {
        Self {
            ids,
            pipeline: None,
            made: false,
            uploaded: None,
            bound: [0; 4],
            landed: Box::new([0; MEASURE_BYTES as usize]),
            pending: None,
            drawn: 0,
            estimated: false,
            records: None,
        }
    }

    /// Bytes a frame may copy into its arena: the measure's block.
    pub(crate) const UPLOAD_BYTES: usize = BLOCK_STRIDE as usize;

    /// Asks `pipelines` for the measure's pipeline, once, and returns its id.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache) -> u32 {
        *self.pipeline.get_or_insert_with(|| {
            pipelines.id(PipelineKey {
                template: template::BOUNCE_MEASURE,
                color_format: MEASURE_FORMAT,
                ..pipeline(1)
            })
        })
    }

    /// Notes whether this frame draws the bounce light, with `Some`, and whether it draws the
    /// 8-bit path's estimate of it, which a count waits for in a row, and forgets the last frame's
    /// choice to count. A move between the light and the estimate starts the row again: the first
    /// frame of either may ask for pipelines that its draws cannot use yet.
    pub(crate) fn note_frame(&mut self, draws: Option<bool>) {
        self.records = None;
        self.drawn = match draws {
            Some(estimated) if estimated == self.estimated => {
                self.drawn.saturating_add(1).min(MEASURE_AFTER)
            }
            Some(_) => 1,
            None => 0,
        };
        self.estimated = draws.unwrap_or(self.estimated);
    }

    /// Chooses whether this frame counts: the page asks for `measure`, the pipeline is `built`, no
    /// count is on its way, and the light drew in the frames before. When it does, makes the GPU
    /// objects that the GPU lacks, uploads the block when it changed, and binds the screen texture
    /// and the steps' other `sources`. `corner` is the screen texture's drawn corner.
    #[optimize(size)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        frame: &BounceFrame,
        measure: Option<MeasureFrame>,
        built: bool,
        canvas: (u32, u32),
        scale: RenderScale,
        corner: (u32, u32),
        sources: [u32; 4],
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let Some(measure) = measure.filter(|measure| measure.run != 0) else {
            return Ok(());
        };
        if !built || self.pending.is_some() || self.drawn < MEASURE_AFTER {
            return Ok(());
        }
        let ids = self.ids;
        if !self.made {
            list.push(
                Op::CreateBuffer,
                &[ids.block, BLOCK_STRIDE, usage::UNIFORM | usage::COPY_DST],
            )?;
            list.push(
                Op::CreateBuffer,
                &[ids.read, MEASURE_BYTES, usage::MAP_READ | usage::COPY_DST],
            )?;
            list.push(
                Op::CreateTexture,
                &[
                    ids.counts,
                    MEASURE_GRID.0,
                    MEASURE_GRID.1,
                    1,
                    MEASURE_FORMAT,
                    texture_usage::RENDER_ATTACHMENT | texture_usage::COPY_SRC,
                    1,
                    1,
                    view::D2,
                ],
            )?;
            self.made = true;
        }
        let [mut block, ..] = blocks(frame, canvas, scale, corner);
        block.ray = [
            measure.brightest.max(0.0),
            frame.bounce.intensity.clamp(0.0, 1.0),
            MEASURE_FLOOR,
            0.0,
        ];
        // The measure reads the screen texture's second layer, or the estimate's one layer.
        let layer = if frame.estimate.is_some() { 0.0 } else { 1.0 };
        block.shape = [MEASURE_GRID.0 as f32, MEASURE_GRID.1 as f32, layer, 0.0];
        if !same_bytes(self.uploaded.as_ref(), &block) {
            let (at, bytes) = arena.push(bytes_of(&block))?;
            list.push(Op::WriteBuffer, &[ids.block, 0, at, bytes])?;
            self.uploaded = Some(block);
        }
        if textures_made || self.bound != sources {
            let mut words = [0; 28];
            words[..3].copy_from_slice(&[ids.group, bind_layout::BOUNCE, 5]);
            words[3..8].copy_from_slice(&[0, resource_kind::BUFFER, ids.block, 0, BLOCK_BYTES]);
            for (binding, &texture) in sources.iter().enumerate() {
                let at = 8 + 5 * binding;
                words[at..at + 5].copy_from_slice(&[
                    binding as u32 + 1,
                    resource_kind::TEXTURE,
                    texture,
                    0,
                    0,
                ]);
            }
            list.push(Op::CreateBindGroup, &words)?;
            self.bound = sources;
        }
        self.records = Some(corner.0 * corner.1);
        self.pending = Some((measure.run, corner.0 * corner.1));
        Ok(())
    }

    /// Records the count that [`Self::prepare`] chose, outside any render pass: the grid's render
    /// pass, the copy of its texels and their read into engine memory, which raises `slot`.
    #[optimize(size)]
    pub(crate) fn record(&self, list: &mut DrawList, slot: u32) -> Result<(), RecordError> {
        if self.records.is_none() {
            return Ok(());
        }
        let ids = self.ids;
        let pipeline = self.pipeline.expect("a counting frame has the pipeline");
        list.push(
            Op::BeginRenderPass,
            &[
                ids.counts,
                NO_TARGET,
                NO_TARGET,
                0,
                0,
                0,
                0,
                0f32.to_bits(),
                pass_flags::STORE_COLOR,
                pass_role::label(PassRole::Bounce, STEPS as u32),
            ],
        )?;
        draw_triangle(list, pipeline, ids.group)?;
        list.push(Op::EndRenderPass, &[])?;
        list.push(
            Op::CopyTextureToBuffer,
            &[
                ids.counts,
                0,
                0,
                0,
                0,
                ids.read,
                0,
                MEASURE_ROW_BYTES,
                MEASURE_GRID.1,
                MEASURE_GRID.0,
                MEASURE_GRID.1,
            ],
        )?;
        list.push(
            Op::ReadBuffer,
            &[ids.read, 0, MEASURE_BYTES, address(&self.landed[..]), slot],
        )?;
        Ok(())
    }

    /// True while a count is on its way back, from the frame that chose it until it is taken.
    pub(crate) fn pending(&self) -> bool {
        self.pending.is_some()
    }

    /// Takes the count on its way back, once the page saw its slot rise: the texels that changed
    /// and the texels read, when the count belongs to the run `run`, and nothing for an earlier
    /// run's. Either way the next frame may count again.
    pub(crate) fn take(&mut self, run: u32) -> Option<(u32, u32)> {
        let (counted_run, texels) = self.pending.take()?;
        if counted_run != run {
            return None;
        }
        let counted = self
            .landed
            .as_chunks::<4>()
            .0
            .iter()
            .map(|[low, high, _, _]| u32::from(*low) + 256 * u32::from(*high))
            .sum();
        Some((counted, texels))
    }

    /// Lands a count in which every cell of the grid holds `counted` texels.
    #[cfg(test)]
    pub(crate) fn land(&mut self, counted: u8) {
        self.landed.fill(0);
        for cell in self.landed.as_chunks_mut::<4>().0 {
            cell[0] = counted;
        }
    }

    /// Forgets the GPU objects after the thread that draws replaced the GPU, and the count on its
    /// way, which the lost GPU never sends.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.made = false;
        self.uploaded = None;
        self.pending = None;
        self.drawn = 0;
        self.records = None;
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [0; 4];
    }
}

/// The measure's run that keeps the light's rest on ([`BounceRest`]), in place of a page's runs.
pub const REST_RUN: u32 = u32::MAX;

/// The frames from one look at the bounce light to the next, while its rest is on.
const LOOK_FRAMES: u8 = 30;
/// The looks in a row that must find the light negligible before it rests.
const QUIET_LOOKS: u8 = 4;
/// The frames that the light takes to fade in or out.
const FADE_FRAMES: u8 = 24;
/// The light counts as negligible where at most one measured texel in this many shows it: the
/// page's share for the 8-bit path's verdict (`NEGLIGIBLE_SHARE`).
const NEGLIGIBLE_ONE_IN: u32 = 1000;

/// The bounce light's rest on the HDR path. Every [`LOOK_FRAMES`] frames the measure counts where
/// the light shows. Once [`QUIET_LOOKS`] looks in a row find it negligible, it fades out, and the
/// frames then leave out its steps and its color copy, except the few that look again. The first
/// look that finds the light fades it in. The passes stay declared, so a rest makes and releases no
/// GPU object and changes no pipeline. Until the page turns the rest on, the light always draws.
#[derive(Debug)]
pub(crate) struct BounceRest {
    on: bool,
    resting: bool,
    /// The frame's place between two looks. The first [`MEASURE_AFTER`] frames draw the light, and
    /// the last of them counts it.
    frame: u8,
    quiet: u8,
    /// The light's strength, in steps of [`FADE_FRAMES`].
    fade: u8,
}

impl Default for BounceRest {
    fn default() -> Self {
        Self {
            on: false,
            resting: false,
            frame: 0,
            quiet: 0,
            fade: FADE_FRAMES,
        }
    }
}

impl BounceRest {
    /// Steps the rest by one frame, or starts it over with the light drawn while the page has it
    /// off. A `still` view, which blends equal frames, ends the rest and makes no look: a look would
    /// start the blend again, and without one a rest would hide what changed right before the view
    /// stopped. The view soon draws no frames at all, so the light costs it little.
    pub(crate) fn advance(&mut self, on: bool, still: bool) {
        if !on {
            *self = Self::default();
        } else if !self.on {
            self.on = true;
        } else {
            if still {
                self.quiet = 0;
                self.resting = false;
                self.frame = self.frame.max(MEASURE_AFTER);
            } else {
                self.frame = (self.frame + 1) % LOOK_FRAMES;
            }
            self.fade = if self.resting {
                self.fade.saturating_sub(1)
            } else {
                (self.fade + 1).min(FADE_FRAMES)
            };
        }
    }

    /// True while the page has the rest on.
    pub(crate) fn on(&self) -> bool {
        self.on
    }

    /// True in a frame that runs the light's steps and the color copy that they read.
    pub(crate) fn runs(&self) -> bool {
        !self.resting || self.fade > 0 || self.frame < MEASURE_AFTER
    }

    /// True in a frame that counts the light where it shows.
    pub(crate) fn looks(&self) -> bool {
        self.frame == MEASURE_AFTER - 1
    }

    /// The share of its strength that the light draws with, from 0 to 1.
    pub(crate) fn strength(&self) -> f32 {
        f32::from(self.fade) / f32::from(FADE_FRAMES)
    }

    /// Takes a look's count: the texels that the light changes, of `texels` read.
    pub(crate) fn take(&mut self, counted: u32, texels: u32) {
        if !self.on || texels == 0 {
            return;
        }
        if counted.saturating_mul(NEGLIGIBLE_ONE_IN) > texels {
            self.quiet = 0;
            self.resting = false;
        } else {
            self.quiet = (self.quiet + 1).min(QUIET_LOOKS);
            self.resting |= self.quiet == QUIET_LOOKS;
        }
    }
}

/// The steps' blocks for a canvas of `canvas` pixels at render scale `scale`, on the screen
/// texture's drawn corner `corner`. The blocks differ only in `shape`, whose first two values each
/// step reads in its own way.
fn blocks(
    frame: &BounceFrame,
    canvas: (u32, u32),
    scale: RenderScale,
    corner: (u32, u32),
) -> [Block; STEPS] {
    let render = Size::Full.viewport(canvas, scale);
    let extent = SIZE.extent(canvas);
    let (projection, inverse_projection) = frame.projection;
    let block = Block {
        projection,
        inverse_projection,
        corners: [
            render.0 as f32,
            render.1 as f32,
            corner.0 as f32,
            corner.1 as f32,
        ],
        // The depth copy and the steps' targets have the target size, which a lower render scale
        // draws a corner of, so the rows that these values turn are the targets' own.
        extents: [
            extent.0 as f32,
            extent.1 as f32,
            extent.0 as f32,
            extent.1 as f32,
        ],
        ray: [
            frame.rays() as f32,
            GATHER_RADIUS,
            frame.bounce.max_distance.max(1e-3),
            BIAS,
        ],
        shape: [EDGE_FADE, 0.0, SURFACE_PLANE, NORMAL_POWER],
        copy: [
            canvas.0.max(1) as f32,
            canvas.1.max(1) as f32,
            render.0 as f32,
            render.1 as f32,
        ],
        mirrors: frame.mirrors,
        vignette: [0.0; 4],
    };
    let mut blocks = [block; STEPS];
    // The estimate alone takes the tone mapping code.
    if let Some(estimate) = frame.estimate {
        blocks[0].shape[1] = estimate.curve as f32;
        blocks[0].vignette = estimate.vignette;
    }
    for (block, (reach, stride)) in blocks[1..].iter_mut().zip(DENOISE) {
        [block.shape[0], block.shape[1]] = [reach, stride];
    }
    blocks
}

/// True when `uploaded` holds the same bytes as `block`: a block that is bit for bit the one
/// uploaded last needs no upload. A compare of the bytes costs less code than one of each field.
fn same_bytes<T: Copy>(uploaded: Option<&T>, block: &T) -> bool {
    uploaded.is_some_and(|uploaded| bytes_of(uploaded) == bytes_of(block))
}

/// Writes screen-space bounce light's values into the camera's frame values: the strength, 0 when
/// the view draws none, and the spare values that the shader leaves.
pub(crate) fn write_frame_values(uniform: &mut crate::frame_data::FrameUniform, strength: f32) {
    uniform.bounce = [strength.clamp(0.0, 1.0), 0.0, 0.0, 0.0];
}

/// The share of the objects in view at the mark that must leave it, or the share of them that
/// objects new to the view must outnumber, for the view to have changed as a whole: the page's
/// rules for a change of the scene as a whole.
pub const VIEW_GONE_SHARE: f32 = 0.5;
pub const VIEW_NEW_SHARE: f32 = 1.0;
/// The fewest objects that a change of the view as a whole moves, so that one object that comes
/// into view or leaves it never counts as one.
pub const VIEW_CHANGE_LEAST: u32 = 2;

/// The drawn objects that the camera's view held at a mark, which finds a change of the view as a
/// whole: more than half of the marked objects out of view, or more objects new to the view than
/// marked ones, and at least two either way. The bounce light's verdict marks the view that it
/// measured, and measures again after such a change. An object that bounds nothing lies in every
/// view, so it counts for nothing, nor does one that draws no mesh, a hidden one, or one on a layer
/// that the view leaves out. A batch of instances counts as one object, as the page's check of the
/// scene as a whole counts it, in view while any of its drawn rows is. A check walks the scene's
/// rows once and each batch's rows until one is in view, and allocates only when the scene has
/// grown.
#[derive(Debug, Default)]
pub struct ViewMark {
    /// One bit for each row in view at the mark, and for each row in view at the check.
    marked: Vec<u64>,
    seen: Vec<u64>,
    /// The rows in view at the mark.
    marked_count: u32,
    marked_once: bool,
}

impl ViewMark {
    /// True when the drawn objects in `view`, of `scene` and `batches`, changed as a whole since the
    /// mark, which then moves to the view as it stands. With `mark` the mark moves either way. The
    /// first check marks the view and finds no change.
    #[optimize(size)]
    pub fn check(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        parity: usize,
        view: &ViewFrame,
        mark: bool,
    ) -> bool {
        let world = scene.world(parity);
        let (object_flags, layers, meshes, cells) =
            (scene.flags(), scene.layers(), scene.meshes(), scene.cells());
        let table = scene.cell_table();
        let rows = world
            .rows()
            .min(object_flags.len())
            .min(layers.len())
            .min(meshes.len())
            .min(cells.len());
        let items = rows + batches.len() as usize;
        self.seen.clear();
        self.seen.resize(items.div_ceil(64), 0);
        let (mut in_view, mut kept) = (0u32, 0u32);
        let mut note = |seen: &mut [u64], item: usize| {
            let (word, bit) = (item / 64, 1u64 << (item % 64));
            seen[word] |= bit;
            in_view += 1;
            if self
                .marked
                .get(word)
                .is_some_and(|marked| marked & bit != 0)
            {
                kept += 1;
            }
        };
        for row in 0..rows {
            let radius = world.radii()[row];
            // A hidden row carries a negative radius, and an unculled one the unbounded radius.
            if !radius.is_finite() || radius < 0.0 || radius == UNBOUNDED_RADIUS {
                continue;
            }
            if meshes[row] == 0
                || object_flags[row] & flags::VISIBLE == 0
                || !shares_layer(layers[row], view.layers)
                || scene.in_overlay(row)
            {
                continue;
            }
            let offset = view.camera.offset_to(table.coords(cells[row]));
            let (x, y, z) = (
                world.xs()[row] + offset[0],
                world.ys()[row] + offset[1],
                world.zs()[row] + offset[2],
            );
            if view.frustum.contains_sphere(x, y, z, radius) {
                note(&mut self.seen, row);
            }
        }
        for (k, (_, batch)) in batches.iter().enumerate() {
            let drawn = shares_layer(batch.layers(), view.layers) && !batches.in_overlay(batch);
            if batch.mesh() == 0 || !drawn {
                continue;
            }
            if batch_in_view(batch, table, parity, view) {
                note(&mut self.seen, rows + k);
            }
        }
        let changed = self.marked_once && changed_as_whole(self.marked_count, in_view, kept);
        if changed || mark || !self.marked_once {
            std::mem::swap(&mut self.marked, &mut self.seen);
            self.marked_count = in_view;
            self.marked_once = true;
        }
        changed
    }
}

/// True when any drawn row of `batch` lies in `view`.
fn batch_in_view(
    batch: &null3d_core::instances::InstanceBatch,
    table: &null3d_core::cells::CellTable,
    parity: usize,
    view: &ViewFrame,
) -> bool {
    let world = batch.world(parity);
    let cells = batch.cells();
    let rows = (batch.frame_active_count(parity) as usize)
        .min(world.rows())
        .min(cells.len());
    (0..rows).any(|row| {
        let radius = world.radii()[row];
        if !radius.is_finite() || radius < 0.0 || radius == UNBOUNDED_RADIUS {
            return false;
        }
        let offset = view.camera.offset_to(table.coords(cells[row]));
        view.frustum.contains_sphere(
            world.xs()[row] + offset[0],
            world.ys()[row] + offset[1],
            world.zs()[row] + offset[2],
            radius,
        )
    })
}

/// True when a view that held `marked` objects at the mark, and holds `in_view` now, `kept` of them
/// marked, changed as a whole.
fn changed_as_whole(marked: u32, in_view: u32, kept: u32) -> bool {
    let gone = marked - kept;
    let fresh = in_view - kept;
    (gone >= VIEW_CHANGE_LEAST && gone as f32 > marked as f32 * VIEW_GONE_SHARE)
        || (fresh >= VIEW_CHANGE_LEAST && fresh as f32 > marked as f32 * VIEW_NEW_SHARE)
}

/// What the quality settings ask of screen-space bounce light, and the page's measure of it.
#[derive(Debug, Default)]
pub(crate) struct BounceSettings {
    /// The samples that each texel gathers, or 0 for none.
    rays: u32,
    /// The run that the measure counts in and its control slot, while the page readies it.
    measure: Option<(u32, u32)>,
}

impl SceneSettings {
    /// Screen-space bounce light's settings while it draws: while the quality settings ask for
    /// rays, the scene color is HDR, no debug view draws, and the scene sets no light probe grid
    /// whose bounce its bake lit. The copy that its rays read holds the display's color on the
    /// 8-bit path, which is no radiance to bounce. Such a grid holds the bounce of one hour. A
    /// grid with a live bounce goes on beside it: the screen's light takes the place of the grid's
    /// bounce first, and of its sky only past that.
    pub fn bounce(&self) -> Option<Bounce> {
        (self.bounce.rays > 0
            && self.canvas.scene_color.is_hdr()
            && !self.debug_view.is_debug()
            && self.probe_grid.is_none_or(|grid| grid.live_bounce))
        .then(|| Bounce {
            rays: self.bounce.rays,
            ..Bounce::default()
        })
    }

    /// Screen-space bounce light's settings while the quality settings ask for rays, no debug view
    /// draws and the scene sets no light probe grid, or only one whose bounce is live, on either
    /// path.
    fn bounce_asked(&self) -> Option<Bounce> {
        (self.bounce.rays > 0
            && !self.debug_view.is_debug()
            && self.probe_grid.is_none_or(|grid| grid.live_bounce))
        .then(|| Bounce {
            rays: self.bounce.rays,
            ..Bounce::default()
        })
    }

    /// Sets the samples that each texel of screen-space bounce light gathers, from 0, which draws
    /// none, to [`MAX_RAYS`], from the next recorded frame on.
    pub fn set_bounce_rays(&mut self, rays: u32) {
        self.bounce.rays = rays.min(MAX_RAYS);
    }

    /// What screen-space bounce light's steps draw with in a frame of a canvas of `canvas` pixels,
    /// or `None` while it draws nothing or without a camera. On the 8-bit path, while the page
    /// counts the light's measure, the frame holds the estimate of the light that HDR color would
    /// draw, which the steps bound from the display's color for the measure alone.
    pub(crate) fn bounce_frame(
        &self,
        canvas: (u32, u32),
        scene: &SceneStorage,
        parity: usize,
    ) -> Option<BounceFrame> {
        let (bounce, estimate) = match self.bounce() {
            Some(bounce) => (bounce, None),
            None => {
                let counts = self
                    .bounce
                    .measure
                    .is_some_and(|(run, _)| run != 0 && run != REST_RUN);
                let bounce = self.bounce_asked().filter(|_| counts)?;
                let curve = self.tone_curve().is_none();
                let estimate = Estimate::new(
                    curve.then_some(self.output.tone_mapping as u32),
                    self.scene_vignette(),
                );
                (bounce, Some(estimate))
            }
        };
        let view = self.views.first()?;
        view.camera()?;
        let mut mirrors = [[0.0; 4]; MAX_MIRRORS];
        let planes = self.views.iter().filter_map(View::mirrored);
        if let Some(camera) = view.transform(scene, parity, 1.0) {
            for (slot, plane) in mirrors.iter_mut().zip(planes) {
                *slot = view_plane(&camera.view, plane.relative_to(camera.cell.absolute()));
            }
        }
        Some(BounceFrame {
            bounce,
            projection: self.camera_projection(canvas)?,
            mirrors,
            estimate,
        })
    }

    /// Readies the bounce light's measure while control slot `slot` is not 0, so its pipeline
    /// builds behind the first frame that draws the light, and has it count in run `run`, from 1,
    /// raising the slot when a count lands. A run of 0 counts nothing. Slot 0, the frame counter,
    /// never takes a count, and forgets the measure. The run [`REST_RUN`] has the light rest on
    /// the HDR path while it shows nowhere, by a count every few frames.
    pub fn measure_bounce(&mut self, run: u32, slot: u32) {
        self.bounce.measure = (slot > 0).then_some((run, slot));
    }

    /// What the bounce light's measure counts with in a frame, while the page readies it: the
    /// brightest diffuse light that the bounce light may take the place of is the environment's,
    /// or unbounded while a reflection probe may light a surface.
    #[optimize(size)]
    pub(crate) fn bounce_measure_frame(&self) -> Option<MeasureFrame> {
        let (run, slot) = self.bounce.measure?;
        let brightest = if self.probes.any() {
            UNBOUNDED_LIGHT
        } else {
            let (_, uniform) = self.environment_map(0);
            brightest_diffuse(&uniform.sh, uniform.params[1])
        };
        Some(MeasureFrame {
            slot,
            run,
            brightest,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mirror_plane_lands_in_the_view_space_of_the_camera_that_looks_at_it() {
        // A view that turns a quarter about y: x in the world is z in view space, and the height
        // stays the camera's height over the plane.
        let view = [
            0.0, 0.0, 1.0, 0.0, //
            0.0, 1.0, 0.0, 0.0, //
            -1.0, 0.0, 0.0, 0.0, //
            0.0, 0.0, 0.0, 1.0,
        ];
        assert_eq!(
            view_plane(&view, [1.0, 0.0, 0.0, 3.0]),
            [0.0, 0.0, 1.0, 3.0]
        );
        assert_eq!(
            view_plane(&view, [0.0, 1.0, 0.0, 2.0]),
            [0.0, 1.0, 0.0, 2.0]
        );
    }

    #[test]
    fn the_shader_lays_out_the_block_as_the_core_writes_it() {
        let source = include_str!("../../null3d-shaders/wgsl/bounce.wgsl");
        let mut at = 0;
        for field in [
            "projection: mat4x4f,",
            "inverse_projection: mat4x4f,",
            "corners: vec4f,",
            "extents: vec4f,",
            "ray: vec4f,",
            "shape: vec4f,",
            "copy: vec4f,",
        ] {
            let found = source[at..].find(field).map(|k| k + at);
            assert!(found.is_some(), "bounce.wgsl lacks {field} in order");
            at = found.unwrap();
        }
        assert_eq!(std::mem::size_of::<Block>(), BLOCK_BYTES as usize);
    }

    /// The denoise takes a tap by its distance from the plane of the texel's surface. When it took
    /// one by the gap in depth, a floor seen at a low angle lost its neighbours in the rows above
    /// and below, and the noise of each texel's few samples showed as bright specks.
    #[test]
    fn the_denoise_keeps_to_the_plane_of_a_surface_and_not_to_its_depth() {
        let source = include_str!("../../null3d-shaders/wgsl/bounce.wgsl");
        let denoise = source
            .split_once("fn denoise(")
            .and_then(|(_, rest)| rest.split_once("\n}\n"))
            .map(|(body, _)| body)
            .expect("bounce.wgsl holds the denoise");
        assert!(denoise.contains("abs(dot(center - position_of(at, tap_depth), normal))"));
        assert!(denoise.contains("let plane_reach = settings.shape.z * -center.z;"));
        assert!(denoise.contains("* plane_weight * normal_weight;"));
        assert!(!denoise.contains("- depth)"));
        let occlusion = include_str!("../../null3d-shaders/wgsl/ao.wgsl");
        assert!(occlusion.contains(&format!("const SURFACE_PLANE: f32 = {SURFACE_PLANE};")));
    }

    /// The denoise's two passes together weight every texel within their reach. A pattern with gaps
    /// copies one very bright texel, such as one whose sample found a lamp, as a patch of dots.
    #[test]
    fn the_denoise_leaves_no_gap_between_its_taps() {
        // The weights of one pass along an axis, as the shader's `near` gives them.
        let pass = |light: &[f32], (reach, stride): (f32, f32)| -> Vec<f32> {
            let (reach, stride) = (reach as i32, stride as i32);
            (0..light.len() as i32)
                .map(|texel| {
                    (-reach..=reach)
                        .map(|tap| {
                            let near = 1.0 - tap.abs() as f32 / (reach + 1) as f32;
                            near * light
                                .get((texel + tap * stride) as usize)
                                .copied()
                                .unwrap_or(0.0)
                        })
                        .sum()
                })
                .collect()
        };
        let mut light = vec![0.0; 21];
        light[10] = 1.0;
        for step in DENOISE {
            light = pass(&light, step);
        }
        let lit: Vec<usize> = (0..21).filter(|&k| light[k] > 0.0).collect();
        assert_eq!(lit, (5..=15).collect::<Vec<_>>());
        // The light only falls away from the bright texel, so it leaves no ring either.
        assert!(light[10..].is_sorted_by(|near, far| near >= far));

        let blocks = blocks(
            &BounceFrame {
                bounce: Bounce::default(),
                projection: (Mat4::default(), Mat4::default()),
                mirrors: Default::default(),
                estimate: Some(Estimate::new(Some(3), [0.0; 4])),
            },
            (320, 180),
            RenderScale::FULL,
            (160, 90),
        );
        let shapes = blocks.map(|block| [block.shape[0], block.shape[1]]);
        assert_eq!(shapes, [[EDGE_FADE, 3.0], [2.0, 1.0], [1.0, 3.0]]);
    }

    /// What `denoise` in `bounce.wgsl` gives for texels of one plane that count alike: their light
    /// in rgb, and their share in alpha.
    fn denoised(texels: &[[f32; 4]]) -> [f32; 4] {
        let source = include_str!("../../null3d-shaders/wgsl/bounce.wgsl");
        for line in [
            "const BRIGHT_BOUND: f32 = 2.0;",
            "const FAINT_SHARE: f32 = 0.125;",
            "let strongest = max(found.r, max(found.g, found.b));",
            "let bounded = weight * found.a / (1.0 + BRIGHT_BOUND * strongest);",
            "sum += found.rgb * bounded;",
            "share += found.a * weight;",
            "return vec4f(sum / total * min(1.0, mean_share / FAINT_SHARE), mean_share);",
        ] {
            assert!(source.contains(line), "bounce.wgsl holds no `{line}`");
        }
        let weight = |t: &[f32; 4]| t[3] / (1.0 + 2.0 * t[0].max(t[1]).max(t[2]));
        let total: f32 = texels.iter().map(weight).sum();
        let share = texels.iter().map(|t| t[3]).sum::<f32>() / texels.len() as f32;
        if total <= 0.0 {
            return [0.0; 4];
        }
        let light = |k: usize| {
            let sum: f32 = texels.iter().map(|t| t[k] * weight(t)).sum();
            sum / total * (share / 0.125).min(1.0)
        };
        [light(0), light(1), light(2), share]
    }

    /// A texel's part of the denoise shrinks as its light rises. Without that bound, one texel
    /// whose sample found a lamp shows as a soft blob. The bound takes the strongest channel, so the
    /// mean of the 8-bit path's estimate, which holds that channel in all three, is never below the
    /// mean of the light that it bounds, whatever its color.
    #[test]
    fn a_bright_texel_takes_a_bounded_share_of_the_denoise() {
        // One texel of 25 found a blue lamp 40 times as bright as white.
        let mut texels = vec![[0.1, 0.1, 0.1, 0.5]; 25];
        texels[12] = [0.5, 0.5, 40.0, 0.5];
        let light = denoised(&texels);
        assert!(light[2] < 0.2, "{light:?}");
        let estimate: Vec<[f32; 4]> = texels
            .iter()
            .map(|t| {
                let strongest = t[0].max(t[1]).max(t[2]) * 1.1;
                [strongest, strongest, strongest, t[3]]
            })
            .collect();
        assert!(denoised(&estimate)[2] >= light[2]);
    }

    /// Texels whose samples found nothing lower the share of the light and not its color. The
    /// lighting multiplies the two, so black in the color would darken the light twice, and cut the
    /// glow of a bright wall short.
    #[test]
    fn a_texel_that_found_nothing_lowers_the_share_alone() {
        let mut texels = vec![[8.0, 2.0, 2.0, 0.5]; 24];
        for texel in texels.iter_mut().step_by(2) {
            *texel = [0.0; 4];
        }
        let light = denoised(&texels);
        assert!((light[0] - 8.0).abs() < 1e-3, "{light:?}");
        assert!((light[3] - 0.25).abs() < 1e-6, "{light:?}");
        assert_eq!(denoised(&[[0.0; 4]; 25]), [0.0; 4]);
    }

    /// The light of a few lone samples fades, so it shows as no faint patch. One texel of 25 with one
    /// sample of four has a mean share of 0.01, against the 0.125 where the light counts whole.
    #[test]
    fn the_light_of_a_few_lone_samples_fades() {
        let mut texels = vec![[0.0; 4]; 25];
        texels[12] = [1.0, 0.2, 0.2, 0.25];
        let light = denoised(&texels);
        assert!((light[0] - 0.08).abs() < 1e-3, "{light:?}");
    }

    /// A sample's share of the bounce light shrinks as its own brightness rises, so one sun glint
    /// cannot outweigh the lit surfaces around it.
    #[test]
    fn a_bright_sample_takes_a_bounded_share_of_the_bounce_light() {
        let source = include_str!("../../null3d-shaders/wgsl/bounce.wgsl");
        let gather = source
            .split_once("fn gathered(")
            .map(|(_, rest)| rest)
            .expect("bounce.wgsl holds the gather");
        assert!(
            gather.contains("held.w / (1.0 + luminance(color))"),
            "the gather gives a sample the share that its brightness bounds"
        );
        assert!(
            gather.contains("color * share"),
            "the sample's light takes that bounded share"
        );
    }

    #[test]
    fn the_gather_binds_the_copy_at_binding_three_and_the_mask_at_four() {
        let ids = BounceIds {
            buffer: 1,
            first_group: 2,
            measure: MeasureIds {
                block: 3,
                read: 4,
                counts: 5,
                group: 4,
            },
        };
        let mut pass = BouncePass::new(ids);
        let mut pipelines = PipelineCache::default();
        pass.request_pipelines(&mut pipelines, false);
        let mut list = DrawList::with_capacity(4096);
        let mut arena = UploadArena::default();
        // Distinct values, so a swap of two slots shows: depth 11, normals 12, copy 13, mask 14,
        // the traced light 15 and the first denoise's 16.
        let sources = [[11, 12, 13, 14], [11, 12, 15, 14], [11, 12, 16, 14]];
        let frame = BounceFrame {
            mirrors: Default::default(),
            estimate: None,
            bounce: Bounce::default(),
            projection: (Mat4::default(), Mat4::default()),
        };
        arena.begin_frame().unwrap();
        pass.prepare(
            &mut list,
            &mut arena,
            &frame,
            (320, 180),
            RenderScale::FULL,
            (160, 90),
            &sources,
            false,
        )
        .unwrap();
        let groups: Vec<&[u32]> = null3d_gpu::drawlist::decode(list.words())
            .filter_map(|command| command.ok())
            .filter(|command| command.op == Op::CreateBindGroup)
            .map(|command| command.operands)
            .collect();
        assert_eq!(groups.len(), STEPS);
        // A group's operands are its id, layout and count, the uniform entry's five words, then five
        // words for each texture: binding, resource kind, resource id, and two zeros. The layout puts
        // the color copy at binding 3 and the surface term at binding 4.
        let bound = |step: usize, texture: usize| groups[step][8 + 5 * texture + 2];
        assert_eq!(bound(0, 0), 11, "binding 1 reads the depth copy");
        assert_eq!(bound(0, 1), 12, "binding 2 reads the normals");
        assert_eq!(bound(0, 2), 13, "binding 3 reads the color copy");
        assert_eq!(bound(0, 3), 14, "binding 4 reads the surface term");
        assert_eq!(
            bound(1, 2),
            15,
            "the denoise reads the traced light at binding 3"
        );
        assert_eq!(
            bound(1, 3),
            14,
            "the denoise keeps the surface term at binding 4"
        );
        assert_eq!(
            bound(2, 2),
            16,
            "the second denoise reads the first one's light at binding 3"
        );
    }

    #[test]
    fn a_new_scale_uploads_new_settings_and_makes_no_object() {
        let ids = BounceIds {
            buffer: 1,
            first_group: 2,
            measure: MeasureIds {
                block: 3,
                read: 4,
                counts: 5,
                group: 4,
            },
        };
        let mut pass = BouncePass::new(ids);
        let mut pipelines = PipelineCache::default();
        pass.request_pipelines(&mut pipelines, false);
        let mut list = DrawList::with_capacity(4096);
        let mut arena = UploadArena::default();
        let sources = [[7, 7, 7, 7], [8, 9, 7, 8], [8, 9, 6, 8]];
        let frame = BounceFrame {
            mirrors: Default::default(),
            estimate: None,
            bounce: Bounce::default(),
            projection: (Mat4::default(), Mat4::default()),
        };
        let mut draw = |pass: &mut BouncePass, list: &mut DrawList, scale| {
            list.clear();
            arena.begin_frame().unwrap();
            pass.prepare(
                list,
                &mut arena,
                &frame,
                (320, 180),
                scale,
                (160, 90),
                &sources,
                false,
            )
            .unwrap();
        };
        draw(&mut pass, &mut list, RenderScale::FULL);
        let ops: Vec<_> = null3d_gpu::drawlist::decode(list.words())
            .map(|c| c.unwrap().op)
            .collect();
        assert_eq!(
            ops.iter().filter(|&&op| op == Op::CreateBindGroup).count(),
            STEPS
        );
        draw(&mut pass, &mut list, RenderScale::FULL);
        assert!(list.is_empty(), "nothing changed, so nothing records");
        draw(&mut pass, &mut list, RenderScale::from_thousandths(700));
        let ops: Vec<_> = null3d_gpu::drawlist::decode(list.words())
            .map(|c| c.unwrap().op)
            .collect();
        assert_eq!(
            ops,
            [Op::WriteBuffer; STEPS],
            "a new scale only uploads the settings"
        );
    }

    /// A measure whose frame draws the light, with GPU ids that its commands show.
    fn measure_ids() -> MeasureIds {
        MeasureIds {
            block: 31,
            read: 32,
            counts: 33,
            group: 34,
        }
    }

    /// Prepares and records one frame of `measure`, and returns its commands' ops and the
    /// operands of its read.
    fn measure_frame(
        measure: &mut BounceMeasure,
        asks: Option<MeasureFrame>,
        draws: bool,
    ) -> (Vec<Op>, Option<Vec<u32>>) {
        let mut list = DrawList::with_capacity(4096);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let frame = BounceFrame {
            mirrors: Default::default(),
            estimate: None,
            bounce: Bounce::default(),
            projection: (Mat4::default(), Mat4::default()),
        };
        measure.note_frame(draws.then_some(false));
        if draws {
            measure
                .prepare(
                    &mut list,
                    &mut arena,
                    &frame,
                    asks,
                    true,
                    (320, 180),
                    RenderScale::FULL,
                    (160, 90),
                    [11, 12, 13, 14],
                    false,
                )
                .unwrap();
        }
        // The graph records the measure in every frame that asks for it, and the measure itself
        // records only a frame that counts.
        measure
            .record(&mut list, asks.map_or(0, |m| m.slot))
            .unwrap();
        let commands: Vec<_> = null3d_gpu::drawlist::decode(list.words())
            .map(|command| command.unwrap())
            .collect();
        let read = commands
            .iter()
            .find(|command| command.op == Op::ReadBuffer)
            .map(|command| command.operands.to_vec());
        (commands.iter().map(|command| command.op).collect(), read)
    }

    const ASKS: MeasureFrame = MeasureFrame {
        slot: 86,
        run: 1,
        brightest: 0.5,
    };

    /// No frame of a switch or a start counts until the light gathered from a frame that drew it:
    /// the measure waits for the second frame in a row that draws the light.
    #[test]
    fn the_measure_counts_only_a_frame_whose_light_gathered_from_a_frame_that_drew_it() {
        let mut measure = BounceMeasure::new(measure_ids());
        let mut pipelines = PipelineCache::default();
        measure.request_pipeline(&mut pipelines);
        let (ops, _) = measure_frame(&mut measure, Some(ASKS), true);
        assert!(
            !ops.contains(&Op::ReadBuffer),
            "the first frame of the light counts nothing"
        );
        measure_frame(&mut measure, Some(ASKS), false);
        let (ops, _) = measure_frame(&mut measure, Some(ASKS), true);
        assert!(
            !ops.contains(&Op::ReadBuffer),
            "a frame without the light starts the wait over"
        );
        let (ops, read) = measure_frame(&mut measure, Some(ASKS), true);
        assert!(ops.contains(&Op::BeginRenderPass) && ops.contains(&Op::CopyTextureToBuffer));
        let read = read.expect("the second frame in a row counts");
        assert_eq!((read[0], read[2], read[4]), (32, MEASURE_BYTES, 86));
    }

    /// A move from the light to the 8-bit path's estimate, or back, starts the row again, so the
    /// first frame of the estimate, whose pipelines may not draw yet, never counts.
    #[test]
    fn a_move_between_the_light_and_its_estimate_starts_the_row_again() {
        let mut measure = BounceMeasure::new(measure_ids());
        let mut rows = Vec::new();
        for draws in [
            Some(false),
            Some(false),
            Some(true),
            Some(true),
            Some(false),
            None,
        ] {
            measure.note_frame(draws);
            rows.push(measure.drawn);
        }
        assert_eq!(rows, [1, MEASURE_AFTER, 1, MEASURE_AFTER, 1, 0]);
    }

    /// One count is on its way at a time, and a count of an earlier run never reaches the page.
    #[test]
    fn the_measure_sends_one_count_at_a_time_and_drops_an_earlier_runs() {
        let mut measure = BounceMeasure::new(measure_ids());
        let mut pipelines = PipelineCache::default();
        measure.request_pipeline(&mut pipelines);
        let wait = |measure: &mut BounceMeasure| {
            for _ in 1..MEASURE_AFTER {
                measure_frame(measure, Some(ASKS), true);
            }
        };
        wait(&mut measure);
        let (_, read) = measure_frame(&mut measure, Some(ASKS), true);
        assert!(read.is_some());
        let (ops, _) = measure_frame(&mut measure, Some(ASKS), false);
        assert!(
            !ops.contains(&Op::BeginRenderPass),
            "a frame without the light records no count, whose textures it may have freed"
        );
        wait(&mut measure);
        let (_, read) = measure_frame(&mut measure, Some(ASKS), true);
        assert!(read.is_none(), "the count on its way holds the next");
        // Two cells: 3 + 256 * 2 texels, and 7.
        measure.landed[..8].copy_from_slice(&[3, 2, 0, 0, 7, 0, 0, 0]);
        assert_eq!(measure.take(1), Some((3 + 512 + 7, 160 * 90)));
        assert_eq!(measure.take(1), None, "a count is taken once");
        let (_, read) = measure_frame(&mut measure, Some(ASKS), true);
        assert!(read.is_some());
        assert_eq!(
            measure.take(2),
            None,
            "a count of an earlier run is dropped"
        );
        let (_, read) = measure_frame(&mut measure, None, true);
        assert!(read.is_none(), "nothing counts while the page does not ask");
        let readied = MeasureFrame { run: 0, ..ASKS };
        let (_, read) = measure_frame(&mut measure, Some(readied), true);
        assert!(
            read.is_none(),
            "nothing counts while the page only readies the measure"
        );
    }

    /// An environment of one saturated color is bounded by that channel, which its luminance
    /// understates: pure blue's luminance is a fourteenth of its blue.
    #[test]
    fn a_saturated_environment_is_bounded_by_its_strongest_channel() {
        let mut sh = [[0.0; 4]; 9];
        sh[0] = [0.0, 0.0, 1.0, 0.0];
        let bound = brightest_diffuse(&sh, 1.0);
        assert!((bound - 0.886_227).abs() < 1e-6);
        assert!(0.0722 * 0.886_227 < bound / 13.0);
    }

    /// The floor is the linear light of sRGB code 2, and the environment's bound is never below
    /// any color channel of the light that its coefficients give any direction.
    #[test]
    fn the_measure_floor_and_the_environments_bound_hold() {
        let code = 2.0f32 / 255.0;
        assert!((MEASURE_FLOOR - code / 12.92).abs() < 1e-6);
        let sh = [
            [0.8, 0.7, 0.6, 0.0],
            [0.3, -0.2, 0.1, 0.0],
            [0.5, 0.4, 0.3, 0.0],
            [-0.2, 0.1, 0.0, 0.0],
            [0.1, 0.2, -0.1, 0.0],
            [0.05, 0.0, 0.1, 0.0],
            [-0.3, -0.2, -0.1, 0.0],
            [0.2, 0.1, 0.05, 0.0],
            [-0.1, 0.2, 0.3, 0.0],
        ];
        let bound = brightest_diffuse(&sh, 2.0);
        for k in 0..2000 {
            let z = 1.0 - 2.0 * (k as f32 + 0.5) / 2000.0;
            let r = (1.0 - z * z).sqrt();
            let a = k as f32 * 2.399_963;
            let (x, y) = (r * a.cos(), r * a.sin());
            let basis = [
                0.886_227,
                2.0 * 0.511_664 * y,
                2.0 * 0.511_664 * z,
                2.0 * 0.511_664 * x,
                2.0 * 0.429_043 * x * y,
                2.0 * 0.429_043 * y * z,
                0.743_125 * z * z - 0.247_708,
                2.0 * 0.429_043 * x * z,
                0.429_043 * (x * x - y * y),
            ];
            let light: [f32; 3] = std::array::from_fn(|c| {
                sh.iter()
                    .zip(basis)
                    .map(|(term, b)| term[c] * b)
                    .sum::<f32>()
                    * 2.0
            });
            assert!(light.iter().all(|channel| channel.abs() <= bound + 1e-5));
        }
    }

    /// A view changes as a whole once more than half of its marked objects leave it, or more new
    /// objects than marked ones come into it, and at least two either way.
    #[test]
    fn a_view_changes_as_a_whole_past_half_of_its_marked_objects() {
        // Ten marked objects: five gone is half, six is more.
        assert!(!changed_as_whole(10, 5, 5));
        assert!(changed_as_whole(10, 4, 4));
        // Ten new objects beside ten kept is as many as were marked, eleven is more.
        assert!(!changed_as_whole(10, 20, 10));
        assert!(changed_as_whole(10, 21, 10));
        // One object leaving or coming never counts, even in a view of one.
        assert!(!changed_as_whole(1, 0, 0));
        assert!(!changed_as_whole(0, 1, 0));
        assert!(changed_as_whole(0, 2, 0));
    }

    /// The shader counts the layer that its settings name, the light's in HDR color and the
    /// estimate's own on the 8-bit path, and writes the count in base 256.
    #[test]
    fn the_measure_reads_the_light_layer_and_writes_its_count_in_base_256() {
        let source = include_str!("../../null3d-shaders/wgsl/bounce.wgsl");
        let measure = source
            .split_once("fn measure(")
            .map(|(_, rest)| rest)
            .expect("bounce.wgsl holds the measure");
        assert!(measure.contains("let layer = i32(settings.shape.z);"));
        assert!(measure.contains("settings.extents.w)), layer, 0)"));
        assert!(measure.contains("change > settings.ray.z"));
        // A display level moves per channel: the strongest channel counts, not the luminance.
        assert!(measure.contains("max(max(light.r, light.g), light.b)"));
        assert!(!measure.contains("luminance("));
        assert!(measure.contains("counted % 256u), f32(counted / 256u)"));
    }

    /// Steps `rest` through `frames` frames, each look finding `counted` of 10,000 texels, and
    /// returns how many of the frames ran the light's steps.
    fn step(rest: &mut BounceRest, frames: u32, counted: u32) -> u32 {
        (0..frames)
            .map(|_| {
                rest.advance(true, false);
                if rest.looks() {
                    rest.take(counted, 10_000);
                }
                u32::from(rest.runs())
            })
            .sum()
    }

    #[test]
    fn a_light_that_shows_nowhere_fades_out_and_rests_between_its_looks() {
        let mut rest = BounceRest::default();
        let period = u32::from(LOOK_FRAMES);
        // It draws whole until enough looks in a row found it negligible.
        assert_eq!(step(&mut rest, period * 3, 10), period * 3);
        assert_eq!(rest.strength(), 1.0);
        step(&mut rest, period, 10);
        assert!(rest.strength() < 1.0);
        step(&mut rest, period, 10);
        assert_eq!(rest.strength(), 0.0);
        // At rest, a look's frames alone run its steps.
        assert_eq!(
            step(&mut rest, period * 4, 10),
            4 * u32::from(MEASURE_AFTER)
        );
        assert_eq!(rest.strength(), 0.0);
    }

    #[test]
    fn a_look_that_finds_the_light_fades_it_in_and_starts_the_row_again() {
        let mut rest = BounceRest::default();
        let period = u32::from(LOOK_FRAMES);
        step(&mut rest, period * 6, 0);
        assert_eq!(rest.strength(), 0.0);
        step(&mut rest, period, 11);
        let part = rest.strength();
        assert!(part > 0.0 && rest.runs());
        assert_eq!(step(&mut rest, period, 11), period);
        assert_eq!(rest.strength(), 1.0);
        step(&mut rest, period * 3, 0);
        assert_eq!(rest.strength(), 1.0, "three quiet looks are not enough");
    }

    #[test]
    fn a_still_view_ends_the_rest_without_a_look_and_the_light_then_rests_again() {
        let mut rest = BounceRest::default();
        step(&mut rest, u32::from(LOOK_FRAMES) * 6, 0);
        assert_eq!(rest.strength(), 0.0);
        // Nothing looks at what changed right before the view stopped, so the light draws.
        for frame in 1..200 {
            rest.advance(true, true);
            assert!(rest.runs() && !rest.looks());
            let strength = f32::from(FADE_FRAMES.min(frame)) / f32::from(FADE_FRAMES);
            assert_eq!(rest.strength(), strength);
        }
        // A view that moves again takes as long to rest as at first.
        step(&mut rest, u32::from(LOOK_FRAMES * QUIET_LOOKS), 0);
        assert_eq!(rest.strength(), 0.0);
    }

    #[test]
    fn a_page_without_the_rest_draws_the_light_whatever_a_count_says() {
        let mut rest = BounceRest::default();
        step(&mut rest, u32::from(LOOK_FRAMES) * 6, 0);
        // A frame that read no texel says nothing.
        rest.take(0, 0);
        assert!(rest.on() && rest.strength() == 0.0);
        rest.advance(false, false);
        rest.take(0, 10_000);
        assert!(rest.runs() && rest.strength() == 1.0 && !rest.on());
    }
}
