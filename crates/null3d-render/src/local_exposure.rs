//! Local exposure: a picture with a dark place and a bright one shows detail in both, as an eye
//! sees them (decision record D-511). The final pass measures how bright the picture is around each
//! pixel, in stops from middle gray, and moves that brightness toward middle gray by a share. The
//! pixel keeps its own difference from its surroundings, which holds its detail (see
//! [`crate::final_pass`]).
//!
//! Three full-screen steps of a small, fixed size prepare what the final pass reads, from the color
//! that it reads, in the same frame (see `local_exposure.wgsl`): a small image of the picture's
//! brightness, a grid of that brightness by place and by brightness, and the atlas, which holds the
//! blurred grid and a wide blur. The brightness counts after automatic exposure's factor, so the
//! steps run after its meter, which meters the picture without local exposure (see
//! [`crate::exposure`]).
//!
//! Nothing passes from one frame to the next. A frame's picture follows from that frame alone.
//!
//! The steps own their few small GPU objects, so the render graph has no target of its own for
//! them. The frame graph records them before the final pass's render pass (see
//! [`crate::frame_graph`]). While local exposure is off, nothing of it is made or recorded.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, address, buffer_usage as usage, compare, format,
    layout as bind_layout, pass_flags, resource_kind, state_flags, template, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::{Area, CornerMap, bytes_of};
use crate::frame::{LINEAR_LEVEL, RecordError, UploadArena, clamp_sampler};
use crate::graph::{RenderScale, Size};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};

/// How far local exposure brings dark and bright places toward middle gray.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LocalExposure {
    /// The share of their distance from middle gray that dark places keep, from 0 to 1.
    pub shadows: f32,
    /// The share of their distance from middle gray that bright places keep, from 0 to 1.
    pub highlights: f32,
}

impl Default for LocalExposure {
    fn default() -> Self {
        Self::DEFAULT
    }
}

impl LocalExposure {
    /// The shares that draw while a sketch sets none.
    pub const DEFAULT: Self = Self {
        shadows: 0.7,
        highlights: 0.85,
    };

    /// The shares that the final pass takes away from dark and from bright places.
    pub(crate) fn taken(&self) -> [f32; 2] {
        let default = Self::default();
        [
            (self.shadows, default.shadows),
            (self.highlights, default.highlights),
        ]
        .map(|(kept, fallback)| {
            let kept = if kept.is_finite() { kept } else { fallback };
            1.0 - kept.clamp(0.0, 1.0)
        })
    }
}

/// The grid's cells along the picture's long side and its short side.
const CELLS: (u32, u32) = (24, 14);
/// The tiles along each side of the atlas's part that holds the grid's slices, as
/// `null3d::local_exposure` counts them.
const TILES: u32 = 4;
/// The soft blur's texels for each cell, along each side, as `null3d::local_exposure` counts them.
const SOFT_TEXELS: u32 = 2;
/// The brightness image's texels for each cell, along each side.
const LIGHT_TEXELS: u32 = 10;
/// The distance between two taps of the soft blur, as a share of the picture's short side.
const SOFT_STEP: f32 = 0.04;

/// The format of every texture of the steps, which every path that draws HDR color draws into and
/// filters.
const FORMAT: u32 = format::RGBA16_FLOAT;

/// The steps' settings, as `null3d::local_exposure` lays out its `Settings` struct. Every step
/// reads the same block.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Block {
    map: [f32; 4],
    bounds: [f32; 4],
    grid: [f32; 4],
    exposure: [f32; 4],
}

/// Bytes of the uniform buffer: one block.
const BLOCK_BYTES: u32 = std::mem::size_of::<Block>() as u32;

/// The steps of local exposure, each with a pipeline, a target and a bind group.
pub(crate) const STEPS: usize = 3;

/// The GPU objects of local exposure, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct LocalExposureIds {
    /// The uniform buffer of the steps' block.
    pub(crate) buffer: u32,
    /// The linear sampler of the steps.
    pub(crate) sampler: u32,
    /// The first of the steps' targets, one for each step: the brightness image, the grid and the
    /// atlas, which the final pass reads.
    pub(crate) first_texture: u32,
    /// The first of the steps' bind groups, one for each step.
    pub(crate) first_group: u32,
}

impl LocalExposureIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            first_texture: ids.textures(STEPS as u32),
            first_group: ids.groups(STEPS as u32),
        }
    }
}

/// The color that the steps read, and automatic exposure's texel while it runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct LocalExposureSource {
    pub(crate) color: u32,
    pub(crate) exposure: Option<u32>,
}

/// The pipeline of step `step`: one triangle over its target.
fn pipeline(step: usize) -> PipelineKey {
    PipelineKey {
        template: [
            template::LOCAL_EXPOSURE_LIGHT,
            template::LOCAL_EXPOSURE_GRID,
            template::LOCAL_EXPOSURE_ATLAS,
        ][step],
        permutation: 0,
        vertex_format: 0,
        color_format: FORMAT,
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// The grid's cells across and down for a picture that is `wide`, or taller than it is wide.
fn cells_of(wide: bool) -> (u32, u32) {
    let (long, short) = CELLS;
    if wide { (long, short) } else { (short, long) }
}

/// The sizes of the steps' targets for a picture that is `wide`, in step order.
fn sizes_of(wide: bool) -> [(u32, u32); STEPS] {
    let (across, down) = cells_of(wide);
    let soft = TILES + SOFT_TEXELS;
    [
        (across * LIGHT_TEXELS, down * LIGHT_TEXELS),
        (across * TILES, down * TILES),
        if wide {
            (across * TILES, down * soft)
        } else {
            (across * soft, down * TILES)
        },
    ]
}

/// Local exposure's GPU objects and what they hold.
#[derive(Debug)]
pub(crate) struct LocalExposurePass {
    ids: LocalExposureIds,
    /// True on WebGL2, which counts rows from the bottom.
    rows_from_bottom: bool,
    /// The steps' pipelines, once asked for.
    pipelines: Option<[u32; STEPS]>,
    created: bool,
    /// Whether the targets fit a wide picture or a tall one, or `None` before they exist.
    wide: Option<bool>,
    /// The block that the buffer holds, or `None` before the first upload.
    uploaded: Option<Block>,
    /// What the groups read, or `None` before they exist.
    bound: Option<LocalExposureSource>,
    /// True once the frame being recorded prepared the steps.
    prepared: bool,
}

impl LocalExposurePass {
    /// The steps, with GPU objects from `ids`, on WebGL2 with `rows_from_bottom`.
    pub(crate) fn new(ids: LocalExposureIds, rows_from_bottom: bool) -> Self {
        Self {
            ids,
            rows_from_bottom,
            pipelines: None,
            created: false,
            wide: None,
            uploaded: None,
            bound: None,
            prepared: false,
        }
    }

    /// Bytes a frame may copy into its arena: the block.
    pub(crate) const UPLOAD_BYTES: usize = BLOCK_BYTES as usize;

    /// Asks `pipelines` for the steps' pipelines, once, and returns whether they are built, by
    /// `pipelines_built`.
    pub(crate) fn request_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let ids = *self
            .pipelines
            .get_or_insert_with(|| std::array::from_fn(|step| pipelines.id(pipeline(step))));
        pipelines.all_built(ids.into_iter(), pipelines_built)
    }

    /// Makes the steps' objects when the GPU lacks them or the picture turned from wide to tall,
    /// uploads the block when it changed, and binds the steps to `source` when it changed or the
    /// frame made the plan's textures again.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        (canvas, scale): ((u32, u32), RenderScale),
        source: LocalExposureSource,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        if !self.created {
            self.create_objects(list)?;
            self.created = true;
        }
        let wide = canvas.0 >= canvas.1;
        let resized = self.wide != Some(wide);
        if resized {
            self.create_textures(list, wide)?;
            self.wide = Some(wide);
        }
        let block = self.block(canvas, scale, wide, source.exposure.is_some());
        if self.uploaded != Some(block) {
            let (at, bytes) = arena.push(bytes_of(&block))?;
            list.push(Op::WriteBuffer, &[self.ids.buffer, 0, at, bytes])?;
            self.uploaded = Some(block);
        }
        if textures_made || resized || self.bound != Some(source) {
            self.bind(list, source)?;
            self.bound = Some(source);
        }
        self.prepared = true;
        Ok(())
    }

    /// The block for a color of `canvas` drawn at `scale`, whose picture is `wide`, with or without
    /// automatic exposure's factor.
    fn block(&self, canvas: (u32, u32), scale: RenderScale, wide: bool, exposed: bool) -> Block {
        let scene = CornerMap::area(Size::Full, canvas, scale);
        let light = sizes_of(wide)[0];
        let target = Area {
            extent: light,
            corner: light,
        };
        let map = CornerMap::new(scene, target, self.rows_from_bottom);
        let (across, down) = cells_of(wide);
        let (width, height) = (canvas.0.max(1) as f32, canvas.1.max(1) as f32);
        let step = SOFT_STEP * width.min(height);
        Block {
            map: map.map,
            bounds: map.bounds,
            grid: [across as f32, down as f32, step / width, step / height],
            exposure: [if exposed { 1.0 } else { 0.0 }, 0.0, 0.0, 0.0],
        }
    }

    /// Records the creation of the uniform buffer and the sampler.
    fn create_objects(&self, list: &mut DrawList) -> Result<(), RecordError> {
        list.push(
            Op::CreateBuffer,
            &[
                self.ids.buffer,
                BLOCK_BYTES,
                usage::UNIFORM | usage::COPY_DST,
            ],
        )?;
        clamp_sampler(
            list,
            self.ids.sampler,
            address::CLAMP_TO_EDGE,
            LINEAR_LEVEL,
            0.0,
            compare::NONE,
        )?;
        Ok(())
    }

    /// Records the creation of the steps' targets for a picture that is `wide`.
    fn create_textures(&self, list: &mut DrawList, wide: bool) -> Result<(), RecordError> {
        for (id, (width, height)) in (self.ids.first_texture..).zip(sizes_of(wide)) {
            list.push(
                Op::CreateTexture,
                &[
                    id,
                    width,
                    height,
                    1,
                    FORMAT,
                    texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
                    1,
                    1,
                    view::D2,
                ],
            )?;
        }
        Ok(())
    }

    /// Records the steps' bind groups. The first step reads the color, and automatic exposure's
    /// texel while it runs. The second reads the brightness image, and the third that image and the
    /// grid. A step with nothing to read in the second place binds the atlas, which it does not
    /// read.
    fn bind(&self, list: &mut DrawList, source: LocalExposureSource) -> Result<(), RecordError> {
        let ids = self.ids;
        let [light, grid, atlas] = self.textures();
        for (group, (first, second)) in (ids.first_group..).zip([
            (source.color, source.exposure.unwrap_or(atlas)),
            (light, atlas),
            (light, grid),
        ]) {
            list.push(
                Op::CreateBindGroup,
                &[
                    group,
                    bind_layout::EFFECT,
                    4,
                    0,
                    resource_kind::BUFFER,
                    ids.buffer,
                    0,
                    BLOCK_BYTES,
                    1,
                    resource_kind::TEXTURE,
                    first,
                    0,
                    0,
                    2,
                    resource_kind::SAMPLER,
                    ids.sampler,
                    0,
                    0,
                    3,
                    resource_kind::TEXTURE,
                    second,
                    0,
                    0,
                ],
            )?;
        }
        Ok(())
    }

    /// Records the steps for the frame that [`Self::prepare`] prepared, outside any render pass.
    pub(crate) fn record(&self, list: &mut DrawList) -> Result<(), RecordError> {
        if !self.prepared {
            return Ok(());
        }
        let pipelines = self
            .pipelines
            .expect("local exposure asks for its pipelines before it records");
        for (step, (target, pipeline)) in self.textures().into_iter().zip(pipelines).enumerate() {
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
                    pass_role::label(PassRole::LocalExposure, step as u32),
                ],
            )?;
            list.push(Op::SetPipeline, &[pipeline])?;
            list.push(
                Op::SetBindGroup,
                &[0, self.ids.first_group + step as u32, 0],
            )?;
            list.push(Op::Draw, &[3, 1, 0, 0])?;
            list.push(Op::EndRenderPass, &[])?;
        }
        Ok(())
    }

    /// Notes a frame that draws no local exposure, so it records none of the steps.
    /// Its groups may name textures that the graph makes again meanwhile, so the next frame that draws
    /// it binds again.
    pub(crate) fn skip(&mut self) {
        self.prepared = false;
        self.bound = None;
    }

    /// The steps' targets, in step order.
    fn textures(&self) -> [u32; STEPS] {
        std::array::from_fn(|step| self.ids.first_texture + step as u32)
    }

    /// The atlas, which the final pass reads.
    pub(crate) fn atlas(&self) -> u32 {
        self.textures()[STEPS - 1]
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipelines keep their ids, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.wide = None;
        self.uploaded = None;
        self.prepared = false;
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = None;
    }
}

#[cfg(test)]
mod tests {
    use null3d_gpu::drawlist::decode;

    use super::*;

    const IDS: LocalExposureIds = LocalExposureIds {
        buffer: 20,
        sampler: 5,
        first_texture: 40,
        first_group: 60,
    };
    const SOURCE: LocalExposureSource = LocalExposureSource {
        color: 7,
        exposure: None,
    };

    /// Prepares and records one frame of `pass` on `canvas` at `scale`, and returns its commands,
    /// each its op and its operands.
    fn drawn(
        pass: &mut LocalExposurePass,
        canvas: (u32, u32),
        scale: RenderScale,
        source: LocalExposureSource,
    ) -> Vec<(Op, Vec<u32>)> {
        let mut list = DrawList::with_capacity(512);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        pass.request_pipelines(&mut PipelineCache::default(), 0);
        pass.prepare(&mut list, &mut arena, (canvas, scale), source, false)
            .unwrap();
        pass.record(&mut list).unwrap();
        decode(list.words())
            .map(|command| command.unwrap())
            .map(|command| (command.op, command.operands.to_vec()))
            .collect()
    }

    /// The operands of each command of `op` in `list`.
    fn operands(list: &[(Op, Vec<u32>)], op: Op) -> Vec<&[u32]> {
        list.iter()
            .filter(|(o, _)| *o == op)
            .map(|(_, operands)| operands.as_slice())
            .collect()
    }

    #[test]
    fn three_steps_draw_the_brightness_the_grid_and_the_atlas() {
        let mut pass = LocalExposurePass::new(IDS, false);
        let list = drawn(&mut pass, (1600, 900), RenderScale::FULL, SOURCE);
        let targets: Vec<u32> = operands(&list, Op::BeginRenderPass)
            .iter()
            .map(|pass| pass[0])
            .collect();
        assert_eq!(targets, [40, 41, 42]);
        assert_eq!(pass.atlas(), 42);
        let sizes: Vec<_> = operands(&list, Op::CreateTexture)
            .iter()
            .map(|texture| (texture[1], texture[2]))
            .collect();
        assert_eq!(sizes, [(240, 140), (96, 56), (96, 84)]);
        // No step binds the target that it draws into.
        for (group, target) in operands(&list, Op::CreateBindGroup).iter().zip(targets) {
            for entry in group[3..].chunks(5) {
                assert!(entry[1] != resource_kind::TEXTURE || entry[2] != target);
            }
        }
    }

    #[test]
    fn a_still_frame_records_only_the_steps_and_a_turned_picture_makes_new_targets() {
        let mut pass = LocalExposurePass::new(IDS, true);
        drawn(&mut pass, (1600, 900), RenderScale::FULL, SOURCE);
        let still = drawn(&mut pass, (1600, 900), RenderScale::FULL, SOURCE);
        for op in [Op::CreateTexture, Op::CreateBindGroup, Op::WriteBuffer] {
            assert!(operands(&still, op).is_empty());
        }
        // Another size of the same shape keeps the targets.
        let larger = drawn(&mut pass, (1920, 1080), RenderScale::FULL, SOURCE);
        assert!(operands(&larger, Op::CreateTexture).is_empty());
        let tall = drawn(&mut pass, (900, 1600), RenderScale::FULL, SOURCE);
        let sizes: Vec<_> = operands(&tall, Op::CreateTexture)
            .iter()
            .map(|texture| (texture[1], texture[2]))
            .collect();
        assert_eq!(sizes, [(140, 240), (56, 96), (84, 96)]);
        assert_eq!(operands(&tall, Op::CreateBindGroup).len(), STEPS);
        // A frame without local exposure records nothing.
        pass.skip();
        let mut list = DrawList::with_capacity(16);
        pass.record(&mut list).unwrap();
        assert!(list.words().is_empty());
    }

    #[test]
    fn the_first_step_reads_the_automatic_exposure_while_it_runs() {
        let mut pass = LocalExposurePass::new(IDS, false);
        let plain = pass.block((800, 400), RenderScale::FULL, true, false);
        assert_eq!(plain.exposure[0], 0.0);
        assert_eq!(plain.grid, [24.0, 14.0, 0.02, 0.04]);
        drawn(&mut pass, (800, 400), RenderScale::FULL, SOURCE);
        let metered = LocalExposureSource {
            exposure: Some(9),
            ..SOURCE
        };
        let list = drawn(&mut pass, (800, 400), RenderScale::FULL, metered);
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(groups[0][3 + 5 * 3 + 2], 9);
        assert_eq!(operands(&list, Op::WriteBuffer).len(), 1);
    }

    #[test]
    fn the_steps_read_the_drawn_corner_in_either_row_order() {
        let half = RenderScale::from_thousandths(500);
        let from_top = LocalExposurePass::new(IDS, false).block((800, 400), half, true, false);
        let from_bottom = LocalExposurePass::new(IDS, true).block((800, 400), half, true, false);
        assert_eq!(from_top.map[3], 0.0);
        assert_eq!(from_bottom.map[3], 0.5);
        assert!(from_top.bounds[3] < 0.5 && from_bottom.bounds[1] > 0.5);
    }

    #[test]
    fn the_shares_stay_in_range() {
        let taken = LocalExposure::default().taken();
        assert!((taken[0] - 0.3).abs() < 1e-6 && (taken[1] - 0.15).abs() < 1e-6);
        let wild = LocalExposure {
            shadows: -1.0,
            highlights: 3.0,
        };
        assert_eq!(wild.taken(), [1.0, 0.0]);
        let unset = LocalExposure {
            shadows: f32::NAN,
            highlights: f32::NAN,
        };
        assert_eq!(unset.taken(), taken);
    }

    #[test]
    fn the_shader_library_agrees_on_the_layout() {
        let library = include_str!("../../null3d-shaders/wgsl/lib/local_exposure.wgsl");
        for field in ["map", "bounds", "grid", "exposure"] {
            assert!(library.contains(&format!("    {field}: vec4f,")));
        }
        assert!(library.contains(&format!("const TILES: f32 = {TILES}.0;")));
        assert!(library.contains(&format!("const SOFT_TEXELS: f32 = {SOFT_TEXELS}.0;")));
    }
}
