//! Automatic exposure: the picture adapts to the scene's brightness, as an eye or a camera does
//! (decision record D-148). The scene color keeps the camera's exposure, which the core puts into
//! every light (see [`crate::output`]). A meter on the GPU reads the color that the final pass
//! reads, in the same frame, and writes the exposure into one texel. The final pass multiplies the
//! HDR color by it before FXAA, the vignette and the tone mapping (see [`crate::final_pass`]).
//!
//! The meter reads the scene's brightness in stops over middle gray, weights the image's center,
//! and takes the weighted mean of every sample or of the samples between two shares of the total
//! weight. The adapted stops move toward the metered ones, within the eye's range, at one speed
//! while the scene grows brighter and another while it grows darker. The factor is
//! `2^(compensation - adapted)`. The first frame that the meter reads after it starts takes the
//! metered stops at once. Hold mode draws one frame, so its image is the adapted image.
//!
//! The meter has two paths, by the quality setting and the device:
//!
//! - The histogram, on WebGPU: a compute step bins a grid of the color's samples, 128 on the
//!   render size's short side, and a second meters the bins, writes the state buffer and stores
//!   the exposure's texel.
//! - The downsample, on WebGL2 and wherever the quality setting asks for it: a full-screen step
//!   draws 16 x 16 cells of mean stops and center weights, a second draws the exposure's texel
//!   from them and the stored texel, and a copy then stores it for the next frame.
//!
//! The meter owns its few small GPU objects, which keep the state from frame to frame, so the
//! render graph has no target of its own for them. The frame graph records the meter's steps
//! before the final pass's render pass (see [`crate::frame_graph`]). While automatic exposure is
//! off, nothing of it is made or recorded.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, buffer_usage as usage, format, layout as bind_layout, pass_flags,
    resource_kind, state_flags, template, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::{Area, CornerMap, bytes_of};
use crate::frame::{RecordError, SceneSettings, UploadArena, create_shared_objects};
use crate::frame_graph::Planned;
use crate::frame_step::{Feature, FinalStep, StepDevice, StepInput, StepView};
use crate::graph::Size;
use crate::id_table::IdRow;
use crate::pipelines::{BuildsAhead, Created, DepthBias, PipelineCache, PipelineKey};
use crate::triangle_pass::draw_triangle;

/// How the meter averages the scene's brightness.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Metering {
    /// The weighted mean of every sample's stops.
    Mean,
    /// The weighted mean of the samples between two shares of the total weight, which leaves out
    /// the darkest and the brightest parts of the image.
    #[default]
    Percentile,
}

impl Metering {
    /// The metering of its code: 0 the mean, 1 the percentile mean.
    pub fn from_code(code: u32) -> Option<Self> {
        match code {
            0 => Some(Self::Mean),
            1 => Some(Self::Percentile),
            _ => None,
        }
    }
}

/// How automatic exposure adapts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AutoExposure {
    /// How the meter averages the scene's brightness.
    pub metering: Metering,
    /// The shares of the total weight, from 0 to 1, between which the percentile mean averages.
    pub percentiles: [f32; 2],
    /// How much more the image's center counts, from 0, even, to 1.
    pub center_weight: f32,
    /// Stops per second while the scene grows brighter.
    pub speed_up: f32,
    /// Stops per second while the scene grows darker.
    pub speed_down: f32,
    /// The darkest scene that the eye adapts to, in stops from the camera's exposure.
    pub min_ev: f32,
    /// The brightest scene that the eye adapts to, in stops from the camera's exposure.
    pub max_ev: f32,
    /// Stops added to the adapted exposure: above 0 brightens the picture.
    pub compensation: f32,
}

impl Default for AutoExposure {
    fn default() -> Self {
        Self {
            metering: Metering::Percentile,
            percentiles: [0.1, 0.9],
            center_weight: 0.5,
            speed_up: 3.0,
            speed_down: 1.0,
            min_ev: -4.0,
            max_ev: 4.0,
            compensation: 0.0,
        }
    }
}

impl AutoExposure {
    /// The shares of the total weight that the meter averages between: 0 and 1 for the mean, the
    /// percentiles in order for the percentile mean.
    fn shares(&self) -> [f32; 2] {
        match self.metering {
            Metering::Mean => [0.0, 1.0],
            Metering::Percentile => {
                let low = finite_or(self.percentiles[0], 0.1).clamp(0.0, 1.0);
                let high = finite_or(self.percentiles[1], 0.9).clamp(low, 1.0);
                [low, high]
            }
        }
    }
}

/// `value`, or `fallback` for a value that is not finite.
fn finite_or(value: f32, fallback: f32) -> f32 {
    if value.is_finite() { value } else { fallback }
}

/// The meter that the quality setting picks.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Meter {
    /// The downsample: two full-screen steps of a fixed small size, on every GPU path.
    Downsample,
    /// The compute histogram, on WebGPU; WebGL2 takes the downsample.
    #[default]
    Histogram,
}

impl Meter {
    /// The meter of its code: 0 the downsample, 1 the histogram.
    pub fn from_code(code: u32) -> Option<Self> {
        match code {
            0 => Some(Self::Downsample),
            1 => Some(Self::Histogram),
            _ => None,
        }
    }
}

/// The downsample's cells each way.
pub const CELLS: u32 = 16;

/// The histogram's samples on the render size's short side.
pub const HISTOGRAM_SIDE: u32 = 128;

/// The invocations of a histogram workgroup each way, as `exposure_histogram.wgsl` sets them.
const WORKGROUP: u32 = 8;

/// The format of the downsample's cells: the mean stops and the center weight.
pub(crate) const CELL_FORMAT: u32 = format::RGBA16_FLOAT;

/// The format of the exposure's texel and of the stored texel: the factor, the adapted stops, the
/// metered stops and 1, in 32-bit floats, so a frame's small step of adaptation is not lost.
pub(crate) const TEXEL_FORMAT: u32 = format::RGBA32_FLOAT;

/// Bytes of the histogram buffer: one word per bin, as `null3d::exposure` counts them.
const HISTOGRAM_BYTES: u32 = 128 * 4;

/// Bytes of the state buffer: the last exposure's texel.
const STATE_BYTES: u32 = 16;

/// The meter's settings, as `null3d::exposure` lays out its `Settings` struct. Every step reads
/// the same block.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Block {
    map: [f32; 4],
    bounds: [f32; 4],
    grid: [f32; 4],
    shares: [f32; 4],
    limits: [f32; 4],
    adapt: [f32; 4],
}

/// Bytes of the uniform buffer: one block.
const BLOCK_BYTES: u32 = std::mem::size_of::<Block>() as u32;

/// The meter's compute objects, which only WebGPU's frame builder has.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ComputeIds {
    /// The histogram's bins.
    pub(crate) histogram: u32,
    /// The stored exposure.
    pub(crate) state: u32,
    /// The compute pipelines of the histogram and of the adaptation.
    pub(crate) pipelines: [u32; 2],
}

/// The GPU objects of the meter, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ExposureIds {
    /// The uniform buffer of the meter's block.
    pub(crate) buffer: u32,
    /// The linear sampler that the meter reads the color with.
    pub(crate) sampler: u32,
    /// The downsample's cells.
    pub(crate) cells: u32,
    /// The exposure's texel, which the final pass reads.
    pub(crate) texel: u32,
    /// The downsample's stored texel, which its next frame reads.
    pub(crate) stored: u32,
    /// The bind groups of the downsample's two steps, then of the histogram's steps.
    pub(crate) first_group: u32,
    /// The histogram's objects, on WebGPU.
    pub(crate) compute: Option<ComputeIds>,
}

impl ExposureIds {
    /// Takes the ids of the meter's objects from `ids`, those of its compute path among them.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            cells: ids.textures(1),
            texel: ids.textures(1),
            stored: ids.textures(1),
            first_group: ids.groups(GROUPS),
            compute: Some(ComputeIds {
                histogram: ids.buffers(1),
                state: ids.buffers(1),
                pipelines: [ids.pipelines(1), ids.pipelines(1)],
            }),
        }
    }
}

/// The bind groups that the meter makes.
pub(crate) const GROUPS: u32 = 3;

/// What a frame's meter draws with: the settings, the meter, and the seconds since the frame
/// before.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ExposureFrame {
    pub(crate) settings: AutoExposure,
    pub(crate) meter: Meter,
    pub(crate) seconds: f32,
}

/// The pipeline of a downsample step: one triangle into the cells or into the texel.
const fn pipeline(adapt: bool) -> PipelineKey {
    PipelineKey {
        template: if adapt {
            template::EXPOSURE_ADAPT
        } else {
            template::EXPOSURE_LUMINANCE
        },
        permutation: 0,
        vertex_format: 0,
        color_format: if adapt { TEXEL_FORMAT } else { CELL_FORMAT },
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// The meter's GPU objects and what they hold.
#[derive(Debug)]
pub(crate) struct ExposurePass {
    ids: ExposureIds,
    /// True on WebGL2, which counts rows from the bottom.
    rows_from_bottom: bool,
    /// The downsample's pipelines, once asked for.
    pipelines: Option<[u32; 2]>,
    /// The frame whose list created the histogram's compute pipelines, once it did.
    compute_created: Created,
    created: bool,
    /// The texture that the groups read, or `None` before they exist.
    bound: Option<u32>,
    /// The meter of the last frame that metered, or `None` when the frame before did not meter,
    /// so the next frame takes the metered stops at once. A frame notes its meter as it prepares.
    metered: Option<Meter>,
    /// The meter that the frame being recorded uses and its grid, once it is prepared, or `None` in
    /// a frame that does not meter.
    current: Option<(Meter, (u32, u32))>,
}

impl ExposurePass {
    /// The meter that `meter` asks for runs as: the histogram only where the builder has compute.
    pub(crate) fn path(&self, meter: Meter) -> Meter {
        match (meter, self.ids.compute) {
            (Meter::Histogram, Some(_)) => Meter::Histogram,
            _ => Meter::Downsample,
        }
    }

    /// The block of a frame of `frame` that meters with `meter` over a `grid` of the color whose
    /// area is `scene`.
    fn block(&self, frame: ExposureFrame, meter: Meter, scene: Area, grid: (u32, u32)) -> Block {
        let settings = frame.settings;
        let cells = Area {
            extent: grid,
            corner: grid,
        };
        let map = CornerMap::new(scene, cells, self.rows_from_bottom);
        let (width, height) = scene.corner;
        let [low, high] = settings.shares();
        let min_ev = finite_or(settings.min_ev, -4.0);
        let snap = self.metered != Some(meter);
        Block {
            map: map.map,
            bounds: map.bounds,
            grid: [
                grid.0 as f32,
                grid.1 as f32,
                width.max(1) as f32 / height.max(1) as f32,
                0.0,
            ],
            shares: [
                low,
                high,
                finite_or(settings.center_weight, 0.5).clamp(0.0, 1.0),
                0.0,
            ],
            limits: [
                min_ev,
                finite_or(settings.max_ev, 4.0).max(min_ev),
                finite_or(settings.compensation, 0.0),
                0.0,
            ],
            adapt: [
                finite_or(settings.speed_up, 3.0).max(0.0),
                finite_or(settings.speed_down, 1.0).max(0.0),
                finite_or(frame.seconds, 0.0).clamp(0.0, 1.0),
                if snap { 1.0 } else { 0.0 },
            ],
        }
    }

    /// Records the creation of the uniform buffer, the sampler, the cells and the two texels, and
    /// on WebGPU the histogram and the state buffer.
    #[optimize(size)]
    fn create_objects(&self, list: &mut DrawList) -> Result<(), RecordError> {
        let ids = self.ids;
        create_shared_objects(list, (ids.buffer, BLOCK_BYTES), ids.sampler)?;
        let drawn = texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING;
        let storage = if ids.compute.is_some() {
            texture_usage::STORAGE_BINDING
        } else {
            0
        };
        for (id, size, format, usage) in [
            (ids.cells, CELLS, CELL_FORMAT, drawn),
            (
                ids.texel,
                1,
                TEXEL_FORMAT,
                drawn | texture_usage::COPY_SRC | storage,
            ),
            (
                ids.stored,
                1,
                TEXEL_FORMAT,
                texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
            ),
        ] {
            list.push(
                Op::CreateTexture,
                &[id, size, size, 1, format, usage, 1, 1, view::D2],
            )?;
        }
        if let Some(compute) = ids.compute {
            list.push(
                Op::CreateBuffer,
                &[compute.histogram, HISTOGRAM_BYTES, usage::STORAGE],
            )?;
            list.push(
                Op::CreateBuffer,
                &[compute.state, STATE_BYTES, usage::STORAGE],
            )?;
        }
        Ok(())
    }

    /// Records the steps' bind groups: the downsample reads `source`, its adaptation the cells and
    /// the stored texel, and the histogram's steps `source`, the buffers and the texel.
    #[optimize(size)]
    fn bind(&self, list: &mut DrawList, source: u32) -> Result<(), RecordError> {
        let ids = self.ids;
        let block = [0, resource_kind::BUFFER, ids.buffer, 0, BLOCK_BYTES];
        let texture = |binding: u32, id: u32| [binding, resource_kind::TEXTURE, id, 0, 0];
        let sampler = [2, resource_kind::SAMPLER, ids.sampler, 0, 0];
        let mut groups: [(u32, [[u32; 5]; 6], usize); 3] = [
            (
                bind_layout::EFFECT,
                [
                    block,
                    texture(1, source),
                    sampler,
                    texture(3, ids.stored),
                    [0; 5],
                    [0; 5],
                ],
                4,
            ),
            (
                bind_layout::EFFECT,
                [
                    block,
                    texture(1, ids.cells),
                    sampler,
                    texture(3, ids.stored),
                    [0; 5],
                    [0; 5],
                ],
                4,
            ),
            (bind_layout::EXPOSURE, [[0; 5]; 6], 0),
        ];
        if let Some(compute) = ids.compute {
            groups[2].1 = [
                block,
                texture(1, source),
                sampler,
                [
                    3,
                    resource_kind::BUFFER,
                    compute.histogram,
                    0,
                    HISTOGRAM_BYTES,
                ],
                [4, resource_kind::BUFFER, compute.state, 0, STATE_BYTES],
                texture(5, ids.texel),
            ];
            groups[2].2 = 6;
        }
        let mut words = [0u32; 3 + 5 * 6];
        for (index, (layout, entries, count)) in groups.iter().enumerate() {
            if *count == 0 {
                continue;
            }
            words[..3].copy_from_slice(&[ids.first_group + index as u32, *layout, *count as u32]);
            for (place, entry) in entries.iter().take(*count).enumerate() {
                words[3 + 5 * place..][..5].copy_from_slice(entry);
            }
            list.push(Op::CreateBindGroup, &words[..3 + 5 * count])?;
        }
        Ok(())
    }

    /// The exposure's texel, which the final pass reads.
    pub(crate) fn texel(&self) -> u32 {
        self.ids.texel
    }
}

impl Feature for ExposurePass {
    /// The block.
    const UPLOAD_BYTES: usize = BLOCK_BYTES as usize;
    type Ids = ExposureIds;
    type Frame = ExposureFrame;
    /// The color that the final pass reads.
    type Sources = u32;

    /// Only WebGPU has compute passes, so WebGL2 meters with its fragment steps alone.
    fn new(ids: ExposureIds, device: StepDevice) -> Self {
        Self {
            ids: ExposureIds {
                compute: ids.compute.filter(|_| device.compute),
                ..ids
            },
            rows_from_bottom: device.rows_from_bottom(),
            pipelines: None,
            compute_created: Created::default(),
            created: false,
            bound: None,
            metered: None,
            current: None,
        }
    }

    fn frame(settings: &SceneSettings, _view: &StepView<'_>) -> Option<ExposureFrame> {
        settings.exposure_frame()
    }

    fn sources(textures: &Planned<'_>) -> u32 {
        textures.final_color()
    }

    /// Asks for the downsample's pipelines once. The histogram's are compute pipelines, which
    /// [`FinalStep::create_compute_pipelines`] makes.
    fn request_pipelines(
        &mut self,
        frame: &ExposureFrame,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        if self.path(frame.meter) == Meter::Histogram {
            return (self.compute_created).built(pipelines.builds_ahead(), pipelines_built);
        }
        let ids = *self
            .pipelines
            .get_or_insert_with(|| [pipelines.id(pipeline(false)), pipelines.id(pipeline(true))]);
        pipelines.all_built(ids.into_iter(), pipelines_built)
    }

    #[optimize(size)]
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &ExposureFrame,
        source: u32,
    ) -> Result<(), RecordError> {
        if !self.created {
            self.create_objects(list)?;
            self.created = true;
        }
        let meter = self.path(frame.meter);
        let scene = CornerMap::area(Size::Full, input.canvas, input.scale);
        let grid = grid_of(meter, scene.corner);
        let block = self.block(*frame, meter, scene, grid);
        let (at, bytes) = arena.push(bytes_of(&block))?;
        list.push(Op::WriteBuffer, &[self.ids.buffer, 0, at, bytes])?;
        if input.textures_made || self.bound != Some(source) {
            self.bind(list, source)?;
            self.bound = Some(source);
        }
        self.current = Some((meter, grid));
        self.metered = Some(meter);
        Ok(())
    }

    /// A frame that does not meter makes the next frame that meters take its stops at once.
    fn rest(&mut self) {
        self.metered = None;
        self.current = None;
    }

    /// The compute pipelines are made again too.
    fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.rest();
        self.compute_created = Created::default();
    }

    fn forget_sources(&mut self) {
        self.bound = None;
    }
}

impl FinalStep for ExposurePass {
    /// Creates the histogram's compute pipelines, while the frame meters with it, unless the GPU has
    /// them (see [`Created::wanted`]).
    fn create_compute_pipelines(
        &mut self,
        frame: &ExposureFrame,
        list: &mut DrawList,
        number: u32,
        builds: BuildsAhead,
        pipelines_built: u32,
    ) -> Result<bool, RecordError> {
        if self.path(frame.meter) != Meter::Histogram {
            return Ok(false);
        }
        let Some(compute) = self.ids.compute else {
            return Ok(false);
        };
        if !(self.compute_created).wanted(number, builds, pipelines_built) {
            return Ok(false);
        }
        for (id, template) in compute.pipelines.into_iter().zip([
            template::EXPOSURE_HISTOGRAM,
            template::EXPOSURE_ADAPT_HISTOGRAM,
        ]) {
            list.push(Op::CreateComputePipeline, &[id, template, 0])?;
        }
        Ok(true)
    }

    /// The histogram's compute pass, or the downsample's two render passes and the copy of the new
    /// texel into the stored one.
    #[optimize(size)]
    fn record(&self, list: &mut DrawList) -> Result<(), RecordError> {
        let Some((meter, grid)) = self.current else {
            return Ok(());
        };
        let ids = self.ids;
        match (meter, ids.compute) {
            (Meter::Histogram, Some(compute)) => {
                list.push(
                    Op::BeginComputePass,
                    &[pass_role::label(PassRole::ExposureHistogram, 0)],
                )?;
                list.push(Op::SetComputePipeline, &[compute.pipelines[0]])?;
                list.push(Op::SetBindGroup, &[0, ids.first_group + 2, 0])?;
                list.push(
                    Op::Dispatch,
                    &[grid.0.div_ceil(WORKGROUP), grid.1.div_ceil(WORKGROUP), 1],
                )?;
                list.push(Op::SetComputePipeline, &[compute.pipelines[1]])?;
                list.push(Op::Dispatch, &[1, 1, 1])?;
                list.push(Op::EndComputePass, &[])?;
            }
            _ => {
                let [downsample, adapt] = self
                    .pipelines
                    .expect("the downsample asks for its pipelines before it records");
                for (role, (target, pipeline, group)) in [
                    (
                        PassRole::ExposureDownsample,
                        (ids.cells, downsample, ids.first_group),
                    ),
                    (
                        PassRole::ExposureAdapt,
                        (ids.texel, adapt, ids.first_group + 1),
                    ),
                ] {
                    list.push(
                        Op::BeginRenderPass,
                        &[
                            target,
                            NO_TARGET,
                            NO_TARGET,
                            0,
                            0,
                            0,
                            0,
                            0f32.to_bits(),
                            pass_flags::STORE_COLOR,
                            pass_role::label(role, 0),
                        ],
                    )?;
                    draw_triangle(list, pipeline, group)?;
                    list.push(Op::EndRenderPass, &[])?;
                }
                list.push(
                    Op::CopyTextureToTexture,
                    &[ids.texel, 0, 0, 0, 0, ids.stored, 0, 0, 0, 0, 1, 1, 1],
                )?;
            }
        }
        Ok(())
    }
}

/// The grid that `meter` reads over a drawn corner of `corner` pixels: the downsample's cells, or
/// the histogram's samples, [`HISTOGRAM_SIDE`] on the short side, or fewer on a smaller corner.
pub(crate) fn grid_of(meter: Meter, corner: (u32, u32)) -> (u32, u32) {
    if meter == Meter::Downsample {
        return (CELLS, CELLS);
    }
    let (width, height) = (corner.0.max(1), corner.1.max(1));
    let side = HISTOGRAM_SIDE.min(width.min(height));
    let long = |long: u32, short: u32| {
        (u64::from(side) * u64::from(long)).div_ceil(u64::from(short)) as u32
    };
    if width >= height {
        (long(width, height), side)
    } else {
        (side, long(height, width))
    }
}

/// What the sketch and the quality settings ask of automatic exposure.
#[derive(Debug, Default)]
pub(crate) struct ExposureSettings {
    /// Its settings while the sketch turns it on.
    asked: Option<AutoExposure>,
    /// Its meter.
    meter: Meter,
}

impl SceneSettings {
    /// The automatic exposure's settings while it adapts: while the sketch turns it on and no debug
    /// view draws.
    pub fn auto_exposure(&self) -> Option<AutoExposure> {
        self.exposure.asked.filter(|_| !self.debug_view.is_debug())
    }

    /// Turns automatic exposure on with its settings, or off with `None`, from the next recorded
    /// frame on.
    pub fn set_auto_exposure(&mut self, auto_exposure: Option<AutoExposure>) {
        self.exposure.asked = auto_exposure;
    }

    /// Sets the meter of automatic exposure, which the quality settings set, from the next
    /// recorded frame on.
    pub fn set_exposure_meter(&mut self, meter: Meter) {
        self.exposure.meter = meter;
    }

    /// What the meter of automatic exposure draws with in the frame, or `None` while it is off.
    pub(crate) fn exposure_frame(&self) -> Option<ExposureFrame> {
        Some(ExposureFrame {
            settings: self.auto_exposure()?,
            meter: self.exposure.meter,
            seconds: self.clock[1],
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::graph::RenderScale;
    use null3d_gpu::drawlist::decode;

    use super::*;

    const COMPUTE: ComputeIds = ComputeIds {
        histogram: 21,
        state: 22,
        pipelines: [31, 32],
    };

    const WEBGPU: StepDevice = StepDevice::webgpu(1);
    const WEBGL2: StepDevice = StepDevice::webgl2(1);

    fn ids() -> ExposureIds {
        ExposureIds {
            buffer: 20,
            sampler: 5,
            cells: 40,
            texel: 41,
            stored: 42,
            first_group: 60,
            compute: Some(COMPUTE),
        }
    }

    fn frame(meter: Meter) -> ExposureFrame {
        ExposureFrame {
            settings: AutoExposure::default(),
            meter,
            seconds: 1.0 / 60.0,
        }
    }

    /// The commands of a list, each its op and its operands.
    fn commands(list: &DrawList) -> Vec<(Op, Vec<u32>)> {
        decode(list.words())
            .map(|command| command.unwrap())
            .map(|command| (command.op, command.operands.to_vec()))
            .collect()
    }

    /// The block that a frame of `meter` would upload next from `pass`, on a canvas of 1920 x 1080.
    fn next_block(pass: &ExposurePass, meter: Meter) -> Block {
        let scene = CornerMap::area(Size::Full, (1920, 1080), RenderScale::FULL);
        let path = pass.path(meter);
        pass.block(frame(meter), path, scene, grid_of(path, scene.corner))
    }

    /// Prepares and records one frame of `pass` with `meter`, and returns its commands.
    fn metered(pass: &mut ExposurePass, meter: Meter) -> Vec<(Op, Vec<u32>)> {
        let mut list = DrawList::with_capacity(512);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let mut pipelines = PipelineCache::default();
        pass.request_pipelines(&frame(meter), &mut pipelines, 0);
        let input = StepInput::drawn((1920, 1080));
        pass.upload(&mut list, &mut arena, input, &frame(meter), 7)
            .unwrap();
        pass.record(&mut list).unwrap();
        commands(&list)
    }

    /// The operands of each command of `op` in `list`.
    fn operands(list: &[(Op, Vec<u32>)], op: Op) -> Vec<Vec<u32>> {
        list.iter()
            .filter(|(o, _)| *o == op)
            .map(|(_, operands)| operands.clone())
            .collect()
    }

    #[test]
    fn the_histogram_reads_128_samples_on_the_short_side_and_the_downsample_16_cells() {
        assert_eq!(grid_of(Meter::Downsample, (1920, 1080)), (16, 16));
        assert_eq!(grid_of(Meter::Histogram, (1920, 1080)), (228, 128));
        assert_eq!(grid_of(Meter::Histogram, (1080, 1920)), (128, 228));
        // A corner smaller than the grid reads each pixel once.
        assert_eq!(grid_of(Meter::Histogram, (50, 40)), (50, 40));
    }

    #[test]
    fn the_mean_averages_every_share_and_the_percentiles_keep_their_order() {
        let mean = AutoExposure {
            metering: Metering::Mean,
            ..AutoExposure::default()
        };
        assert_eq!(mean.shares(), [0.0, 1.0]);
        assert_eq!(AutoExposure::default().shares(), [0.1, 0.9]);
        let crossed = AutoExposure {
            percentiles: [0.8, 0.2],
            ..AutoExposure::default()
        };
        assert_eq!(crossed.shares(), [0.8, 0.8]);
        let wild = AutoExposure {
            percentiles: [f32::NAN, 2.0],
            ..AutoExposure::default()
        };
        assert_eq!(wild.shares(), [0.1, 1.0]);
    }

    #[test]
    fn webgl2_meters_with_the_downsample_and_copies_its_texel_for_the_next_frame() {
        let mut pass = ExposurePass::new(ids(), WEBGL2);
        assert_eq!(pass.path(Meter::Histogram), Meter::Downsample);
        let list = metered(&mut pass, Meter::Histogram);
        let targets: Vec<u32> = operands(&list, Op::BeginRenderPass)
            .iter()
            .map(|operands| operands[0])
            .collect();
        assert_eq!(targets, [40, 41], "the cells, then the texel");
        assert_eq!(
            operands(&list, Op::CopyTextureToTexture),
            [vec![41, 0, 0, 0, 0, 42, 0, 0, 0, 0, 1, 1, 1]]
        );
        assert!(operands(&list, Op::BeginComputePass).is_empty());
        for texture in operands(&list, Op::CreateTexture) {
            assert_eq!(texture[5] & texture_usage::STORAGE_BINDING, 0);
        }
    }

    #[test]
    fn webgpu_bins_the_grid_in_one_compute_pass() {
        let mut pass = ExposurePass::new(ids(), WEBGPU);
        let mut list = DrawList::with_capacity(64);
        assert!(
            pass.create_compute_pipelines(
                &frame(Meter::Histogram),
                &mut list,
                3,
                BuildsAhead::default(),
                0
            )
            .unwrap()
        );
        assert!(
            !pass
                .create_compute_pipelines(
                    &frame(Meter::Histogram),
                    &mut list,
                    4,
                    BuildsAhead::default(),
                    0
                )
                .unwrap()
        );
        let mut pipelines = PipelineCache::default();
        // The pipelines that frame 3 created are built once the thread that draws has drawn it.
        assert!(!pass.request_pipelines(&frame(Meter::Histogram), &mut pipelines, 2));
        assert!(pass.request_pipelines(&frame(Meter::Histogram), &mut pipelines, 3));
        assert!(
            pipelines.keys().is_empty(),
            "the histogram asks for no render pipeline"
        );
        let list = metered(&mut pass, Meter::Histogram);
        assert_eq!(
            operands(&list, Op::Dispatch),
            [vec![29, 16, 1], vec![1, 1, 1]]
        );
        assert!(operands(&list, Op::BeginRenderPass).is_empty());
        let groups = operands(&list, Op::CreateBindGroup);
        let histogram = groups
            .iter()
            .find(|group| group[0] == 62)
            .expect("the histogram's group");
        assert_eq!(histogram[1], bind_layout::EXPOSURE);
        // The Low preset's downsample runs on WebGPU too.
        let list = metered(&mut pass, Meter::Downsample);
        assert_eq!(operands(&list, Op::BeginRenderPass).len(), 2);
    }

    #[test]
    fn the_first_frame_that_meters_takes_its_stops_at_once() {
        let mut pass = ExposurePass::new(ids(), WEBGL2);
        assert_eq!(next_block(&pass, Meter::Downsample).adapt[3], 1.0);
        metered(&mut pass, Meter::Downsample);
        assert_eq!(next_block(&pass, Meter::Downsample).adapt[3], 0.0);
        // A frame without the meter snaps the next one again, as a new GPU does.
        pass.rest();
        assert_eq!(next_block(&pass, Meter::Downsample).adapt[3], 1.0);
        metered(&mut pass, Meter::Downsample);
        pass.reset_gpu();
        assert_eq!(next_block(&pass, Meter::Downsample).adapt[3], 1.0);
        // So does a change of meter, whose state lives elsewhere.
        let mut webgpu = ExposurePass::new(ids(), WEBGPU);
        metered(&mut webgpu, Meter::Downsample);
        assert_eq!(next_block(&webgpu, Meter::Histogram).adapt[3], 1.0);
    }

    #[test]
    fn the_block_keeps_the_range_in_order_and_the_shader_library_agrees() {
        let pass = ExposurePass::new(ids(), WEBGL2);
        let settings = AutoExposure {
            min_ev: 2.0,
            max_ev: -3.0,
            speed_up: -1.0,
            compensation: f32::INFINITY,
            ..AutoExposure::default()
        };
        let scene = CornerMap::area(Size::Full, (200, 100), RenderScale::FULL);
        let frame = ExposureFrame {
            settings,
            meter: Meter::Downsample,
            seconds: 5.0,
        };
        let block = pass.block(frame, Meter::Downsample, scene, (16, 16));
        assert_eq!(block.limits, [2.0, 2.0, 0.0, 0.0]);
        assert_eq!(
            block.adapt[..3],
            [0.0, 1.0, 1.0],
            "a long pause adapts at most a second"
        );
        assert_eq!(block.grid, [16.0, 16.0, 2.0, 0.0]);
        let library = include_str!("../../null3d-shaders/wgsl/lib/exposure.wgsl");
        for field in ["map", "bounds", "grid", "shares", "limits", "adapt"] {
            assert!(
                library.contains(&format!("    {field}: vec4f,")),
                "null3d::exposure's Settings lacks {field}"
            );
        }
        assert_eq!(BLOCK_BYTES, 6 * 16);
        assert!(library.contains(&format!("const BINS: u32 = {}u;", HISTOGRAM_BYTES / 4)));
        let histogram = include_str!("../../null3d-shaders/wgsl/exposure_histogram.wgsl");
        assert!(histogram.contains(&format!("@workgroup_size({WORKGROUP}, {WORKGROUP})")));
        let downsample = include_str!("../../null3d-shaders/wgsl/exposure.wgsl");
        assert!(downsample.contains(&format!("{CELLS} x {CELLS} cells")));
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use super::*;
    use crate::capsule::Capsules;
    use crate::frame_graph::FrameGraph;
    use crate::frame_graph::test_graph::{IDS, exposure_frame, frame_graph, set_steps_with, steps};
    use crate::grading::Grading;
    use crate::graph::RenderScale;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    #[test]
    fn the_exposure_meter_runs_before_the_final_pass_and_costs_nothing_while_off() {
        use crate::exposure::Meter;
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        pipelines.create_new(&mut list, 1).unwrap();
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let without = steps(&frames);
        let keys = pipelines.keys().len();
        let bound = frames.upload_bound();
        let record = |frames: &mut FrameGraph, list: &mut DrawList| {
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            list.clear();
            frames
                .upload(
                    list,
                    &mut arena,
                    Output::default(),
                    Grading::default(),
                    Capsules::NONE,
                    None,
                    0,
                )
                .unwrap();
            frames
                .record(
                    list,
                    |_| [0.0; 4],
                    |_| false,
                    |_, _| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                )
                .unwrap();
            null3d_gpu::drawlist::decode(list.words())
                .map(|command| command.unwrap())
                .map(|command| (command.op, command.operands.to_vec()))
                .collect::<Vec<_>>()
        };

        // Off, the frame declares, asks for, uploads and records nothing of the meter, and the
        // final pass binds the blank texel with its flag clear.
        frames.features_mut().exposure.set(None);
        frames.request_pipelines(&mut pipelines, 1, 1);
        assert_eq!(pipelines.keys().len(), keys);
        assert_eq!(frames.upload_bound(), bound);
        let commands = record(&mut frames, &mut list);
        assert!(
            !commands
                .iter()
                .any(|(op, _)| *op == Op::Dispatch || *op == Op::CopyTextureToTexture)
        );
        assert_eq!(steps(&frames), without);

        // On, the histogram's compute pass runs just before the final pass's render pass, and the
        // final pass binds the meter's texel at binding 12.
        frames
            .features_mut()
            .exposure
            .set(Some(exposure_frame(Meter::Histogram)));
        assert!(
            frames
                .create_step_pipelines(&mut list, 2, BuildsAhead::default(), 1)
                .unwrap()
        );
        frames.request_pipelines(&mut pipelines, 1, 1);
        assert!(
            !frames.features().exposure.draws(),
            "the meter waits for its pipelines"
        );
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(frames.features().exposure.draws());
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert_eq!(steps(&frames), without, "the plan stays as it was");
        let commands = record(&mut frames, &mut list);
        let place = |op: Op| commands.iter().rposition(|(o, _)| *o == op).unwrap();
        let final_pass = commands
            .iter()
            .rposition(|(op, operands)| *op == Op::BeginRenderPass && operands[0] == 0)
            .expect("the final pass draws into the canvas");
        assert!(place(Op::Dispatch) < final_pass);
        assert!(place(Op::EndComputePass) < final_pass);
        let final_group = commands
            .iter()
            .find(|(op, operands)| {
                *op == Op::CreateBindGroup && operands[0] == IDS.canvas.final_pass.group
            })
            .expect("the final pass's group");
        let texel = final_group.1[3..]
            .chunks(5)
            .find(|entry| entry[0] == 12)
            .expect("binding 12");
        assert_eq!(texel[2], IDS.steps.exposure.texel);

        // Off again, the final pass binds the blank texel.
        frames.features_mut().exposure.set(None);
        frames.request_pipelines(&mut pipelines, 2, 2);
        let commands = record(&mut frames, &mut list);
        let final_group = commands
            .iter()
            .find(|(op, operands)| {
                *op == Op::CreateBindGroup && operands[0] == IDS.canvas.final_pass.group
            })
            .expect("the final pass's group again");
        let texel = final_group.1[3..]
            .chunks(5)
            .find(|entry| entry[0] == 12)
            .expect("binding 12");
        assert_eq!(texel[2], IDS.canvas.final_pass.blank_outline);
        assert!(!commands.iter().any(|(op, _)| *op == Op::Dispatch));
    }

    #[test]
    fn the_8_bit_path_meters_no_exposure() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, false, false);
        frames.sync(&[View::default()]);
        set_steps_with(&mut frames, |settings| {
            settings.set_auto_exposure(Some(crate::exposure::AutoExposure::default()));
            settings.set_exposure_meter(crate::exposure::Meter::Downsample);
        });
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 0, 0);
        assert!(!frames.features().exposure.draws());
        assert!(
            pipelines.keys().is_empty()
                || pipelines.keys().iter().all(|key| {
                    key.template != null3d_gpu::drawlist::template::EXPOSURE_LUMINANCE
                })
        );
    }
}
