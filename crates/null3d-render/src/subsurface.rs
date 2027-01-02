//! The subsurface blur of skin: light that enters skin leaves it a few millimetres away, redder
//! the further it went, so a shadow's edge, the light beside a nose and the pores of a skin map
//! soften. The render graph's subsurface passes run after the transparent passes, before the custom
//! effects (see [`crate::frame_graph`]):
//!
//! 1. The skin pass draws the objects whose material has a scatter radius again, from the
//!    subsurface view (see [`crate::view::ViewId::SUBSURFACE`]), with the camera's lights,
//!    shadows, ambient occlusion and environment. Its builds of the standard material write only
//!    the diffuse light that scatters, after the fog, as the camera's opaque pass added it to the
//!    scene color, into a target of the render size of one sample, with a depth target of its own.
//!    Each texel holds the view distance in alpha, and each channel's scatter distance in the low
//!    bits of its float (`null3d::subsurface`), so the steps need no material table.
//! 2. The across step blurs that light along the rows, into a target of half floats.
//! 3. The down step blurs that along the columns, and writes the scene's color plus the blurred
//!    light less the sharp light, where the skin is the surface in front, into a copy that the
//!    custom effects, depth of field, bloom and the final pass read in place of the scene color.
//!
//! Each tap's weight is Burley's diffusion profile of each channel's scatter distance, at the
//! distance in the world between the tap's surface and the pixel's. The steps are Jimenez et al.'s
//! separable subsurface scattering with that profile. Their settings live in one uniform buffer, a
//! block per step, which a frame writes and uploads only when the taps, the camera's lens, the
//! canvas or the render scale changed.

use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, format, layout as bind_layout, permutation, resource_kind,
    state_flags, template,
};
use null3d_gpu::pass_role::PassRole;

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_graph::{DEPTH_FORMAT, Declare, OBJECTS, Planned, Role, SCENE_COLOR, SCENE_DEPTH};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, DrawKey, PipelineCache, PipelineKey};
use crate::scope;
use crate::triangle_pass::draw_triangle;
use crate::view::ViewId;

/// The steps: across, then down.
pub(crate) const STEPS: usize = 2;

/// The subsurface view's culling pass on WebGPU, and the buffer of its compacted instances and
/// indirect draws.
pub(crate) const CULLING: &str = "SubsurfaceCulling";
const VISIBLE: &str = "subsurfaceVisible";
/// The skin pass, and the light and the depth that it creates.
pub(crate) const SKIN_PASS: &str = "Skin";
pub(crate) const SKIN_LIGHT: &str = "skinLight";
const SKIN_DEPTH: &str = "skinDepth";
/// The steps' passes, in order.
pub(crate) const PASSES: [&str; STEPS] = ["SubsurfaceAcross", "SubsurfaceDown"];
/// The across step's target.
const ACROSS: &str = "subsurfaceAcross";
/// The down step's target: the scene's color with the blurred light, which the chain after it reads
/// in place of the scene's color.
pub(crate) const COLOR: &str = "subsurfaceColor";

/// The format of the skin pass's target: 32-bit floats, whose low bits hold the scatter
/// distances.
pub(crate) const SKIN_FORMAT: u32 = format::RGBA32_FLOAT;

/// The format of the across step's target: the blurred light, with the view distance in alpha.
pub(crate) const ACROSS_FORMAT: u32 = format::RGBA16_FLOAT;

/// The format of the down step's target: HDR color, as the scene color holds it.
pub(crate) const FORMAT: u32 = format::RGBA16_FLOAT;

/// The tap counts of each step that the quality setting takes, from the lightest. Each count is
/// odd, so the pixel itself stands at the middle of its taps.
pub const TAP_COUNTS: [u32; 3] = [11, 17, 25];

/// Bytes between two steps' blocks in the uniform buffer, a multiple of the offset alignment that
/// bind groups need for a buffer range.
const BLOCK: usize = 256;

/// Bytes of the uniform buffer: a block for each step.
const BUFFER_BYTES: usize = STEPS * BLOCK;

/// The permutation bits that the skin builds keep of a pair's own: what places and colors its
/// vertices, its mask's test, its shadows, its maps' frame and the light through it. Alpha to
/// coverage and the alpha hash test their alpha as a plain mask, as on a target of one sample.
const SKIN_BITS: u32 = permutation::VERTEX_COLOR
    | permutation::ALPHA_MASK
    | permutation::RECEIVE_SHADOWS
    | permutation::SKIN
    | permutation::MORPH
    | permutation::VERTEX_TANGENT
    | permutation::TRANSLUCENCY;

/// The key of the pipeline that draws a pair in the skin pass, or `None` for a pair that takes no
/// blur: a material other than the standard one, one that blends or lets light through, or one
/// whose pipeline reads its instances by index. It draws the pair's faces with its depth bias,
/// testing and writing the skin pass's own depth.
pub(crate) const fn skin_key(pipeline: DrawKey) -> Option<DrawKey> {
    let template = match pipeline.template {
        template::INSTANCED_LIT => template::SUBSURFACE,
        template::INSTANCED_STANDARD_MAPS => template::SUBSURFACE_MAPS,
        _ => return None,
    };
    if pipeline.sorts() || pipeline.permutation & permutation::INSTANCE_INDEX != 0 {
        return None;
    }
    let kept = state_flags::CULL_NONE
        | state_flags::CULL_FRONT
        | state_flags::CLOUD_SHADOWS_ONLY
        | state_flags::MIRRORED;
    Some(DrawKey {
        template,
        permutation: pipeline.permutation & SKIN_BITS,
        vertex_format: pipeline.vertex_format,
        state: pipeline.state & kept,
        bias: pipeline.bias,
    })
}

/// What a frame's subsurface steps draw with: the taps of each step, and the camera's projection
/// and its inverse.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SubsurfaceFrame {
    pub taps: u32,
    pub projection: Mat4,
    pub inverse_projection: Mat4,
}

/// A step's block, as `subsurface.wgsl` lays out its `Step` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Block {
    corner: [f32; 4],
    lens: [f32; 4],
    offset: [f32; 4],
    rows: [f32; 4],
    depth: [f32; 4],
    taps: [f32; 4],
}

const _: () = assert!(std::mem::size_of::<Block>() <= BLOCK);

/// The GPU objects of the steps, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SubsurfaceIds {
    /// The uniform buffer of both steps' blocks.
    pub(crate) buffer: u32,
    /// The bind group of each step, from this id on.
    pub(crate) first_group: u32,
}

impl SubsurfaceIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            first_group: ids.groups(STEPS as u32),
        }
    }
}

/// The textures that the steps read: the skin pass's target, the across step's, and the scene's
/// color and depth.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct SubsurfaceSources {
    pub(crate) skin: u32,
    pub(crate) across: u32,
    pub(crate) color: u32,
    pub(crate) depth: u32,
}

/// The pipeline of step `step`: one triangle into its target.
const fn pipeline(step: usize, multisampled: bool) -> PipelineKey {
    let (template, color_format) = match step {
        0 => (template::SUBSURFACE_BLUR, ACROSS_FORMAT),
        _ if multisampled => (template::SUBSURFACE_COMPOSITE_MS, FORMAT),
        _ => (template::SUBSURFACE_COMPOSITE, FORMAT),
    };
    PipelineKey {
        template,
        permutation: 0,
        vertex_format: 0,
        color_format,
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// The terms of an inverse projection that give a depth value's view-space z: the projection's
/// third and fourth rows do not depend on x and y, so neither do the inverse's.
fn depth_terms(inverse: &Mat4) -> [f32; 4] {
    [inverse[10], inverse[14], inverse[11], inverse[15]]
}

/// What a frame's blocks depend on. The frame writes them again only when one changes.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Staged {
    canvas: (u32, u32),
    scale: RenderScale,
    frame: SubsurfaceFrame,
}

/// The steps' GPU objects, their settings and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct SubsurfacePass {
    ids: SubsurfaceIds,
    /// True when the scene's depth target is multisampled, so the down step reads sample 0.
    multisampled: bool,
    /// True on WebGL2, which counts rows from the bottom.
    rows_from_bottom: bool,
    pipelines: [Option<u32>; STEPS],
    created: bool,
    staged: [u8; BUFFER_BYTES],
    staged_for: Option<Staged>,
    /// The textures that the steps' bind groups read, before the first group exists the default.
    bound: Option<SubsurfaceSources>,
}

impl SubsurfacePass {
    /// Records each step's bind group: the across step reads the skin pass's target, and the down
    /// step reads it with the across step's target and the scene's color and depth.
    #[optimize(size)]
    fn bind(&self, list: &mut DrawList, sources: SubsurfaceSources) -> Result<(), RecordError> {
        let ids = self.ids;
        let block = |step: usize| {
            [
                0,
                resource_kind::BUFFER,
                ids.buffer,
                (step * BLOCK) as u32,
                std::mem::size_of::<Block>() as u32,
            ]
        };
        let texture = |binding: u32, id: u32| [binding, resource_kind::TEXTURE, id, 0, 0];
        let down_layout = if self.multisampled {
            bind_layout::SUBSURFACE_COMPOSITE_MS
        } else {
            bind_layout::SUBSURFACE_COMPOSITE
        };
        let steps: [(u32, &[[u32; 5]]); STEPS] = [
            (
                bind_layout::SUBSURFACE_BLUR,
                &[block(0), texture(1, sources.skin)],
            ),
            (
                down_layout,
                &[
                    block(1),
                    texture(1, sources.skin),
                    texture(2, sources.across),
                    texture(3, sources.color),
                    texture(4, sources.depth),
                ],
            ),
        ];
        let mut words = [0u32; 3 + 5 * 5];
        for (step, (layout, entries)) in steps.into_iter().enumerate() {
            words[..3].copy_from_slice(&[
                ids.first_group + step as u32,
                layout,
                entries.len() as u32,
            ]);
            for (place, entry) in entries.iter().enumerate() {
                words[3 + 5 * place..][..5].copy_from_slice(entry);
            }
            list.push(Op::CreateBindGroup, &words[..3 + 5 * entries.len()])?;
        }
        Ok(())
    }

    /// Writes both steps' blocks into the staging copy.
    fn stage(&mut self, inputs: Staged) {
        let Staged {
            canvas,
            scale,
            frame,
        } = inputs;
        let p = &frame.projection;
        let (width, height) = Size::Full.viewport(canvas, scale);
        let extent = Size::Full.extent(canvas);
        // WebGL2 draws the corner into a texture's last rows.
        let first_row = if self.rows_from_bottom {
            extent.1.saturating_sub(height)
        } else {
            0
        };
        let mut block = Block {
            corner: [
                0.0,
                first_row as f32,
                width.max(1) as f32 - 1.0,
                (first_row + height.max(1)) as f32 - 1.0,
            ],
            lens: [p[0], p[5], p[8], p[9]],
            offset: [p[12], p[13], p[11], p[15]],
            rows: [
                if self.rows_from_bottom { -1.0 } else { 1.0 },
                0.0,
                0.0,
                0.0,
            ],
            depth: depth_terms(&frame.inverse_projection),
            taps: [0.0; 4],
        };
        let taps = frame.taps.max(3) as f32;
        for step in 0..STEPS {
            block.taps = if step == 0 {
                [1.0, 0.0, taps, width as f32]
            } else {
                [0.0, 1.0, taps, height as f32]
            };
            self.staged[step * BLOCK..][..std::mem::size_of::<Block>()]
                .copy_from_slice(bytes_of(&block));
        }
    }
}

impl Feature for SubsurfacePass {
    /// The whole uniform buffer.
    const UPLOAD_BYTES: usize = BUFFER_BYTES;
    type Ids = SubsurfaceIds;
    type Frame = SubsurfaceFrame;
    type Sources = SubsurfaceSources;

    fn new(ids: SubsurfaceIds, device: StepDevice) -> Self {
        Self {
            ids,
            multisampled: device.depth_samples() > 1,
            rows_from_bottom: device.rows_from_bottom(),
            pipelines: [None; STEPS],
            created: false,
            staged: [0; BUFFER_BYTES],
            staged_for: None,
            bound: None,
        }
    }

    /// The blur draws only while some object's material has a scatter radius.
    fn frame(settings: &SceneSettings, view: &StepView<'_>) -> Option<SubsurfaceFrame> {
        view.scatters
            .then(|| settings.subsurface_frame(view.canvas))
            .flatten()
    }

    #[optimize(size)]
    fn sources(textures: &Planned<'_>) -> SubsurfaceSources {
        SubsurfaceSources {
            skin: textures.id(SKIN_LIGHT),
            across: textures.id(ACROSS),
            color: textures.id(SCENE_COLOR),
            depth: textures.id(SCENE_DEPTH),
        }
    }

    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &SubsurfaceFrame,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let multisampled = self.multisampled;
        for (step, slot) in self.pipelines.iter_mut().enumerate() {
            slot.get_or_insert_with(|| pipelines.id(pipeline(step, multisampled)));
        }
        pipelines.all_built(self.pipelines.into_iter().flatten(), pipelines_built)
    }

    /// The blocks upload only when an input changed.
    #[optimize(size)]
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &SubsurfaceFrame,
        sources: SubsurfaceSources,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffer,
                    BUFFER_BYTES as u32,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.created = true;
        }
        let inputs = Staged {
            canvas: input.canvas,
            scale: input.scale,
            frame: *frame,
        };
        if self.staged_for != Some(inputs) {
            self.stage(inputs);
            let (at, bytes) = arena.push(&self.staged)?;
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

impl FrameStep for SubsurfacePass {
    const ID: StepId = StepId::Subsurface;

    /// On WebGPU the subsurface view's culling pass, then the skin pass, which draws with the
    /// camera's lights and the textures that the camera's view reads, into a light and a depth of its
    /// own. The frame builder records both. Then the across step, which reads the skin pass's light,
    /// and the down step, which reads it with the across step's target and the scene's color and
    /// depth as every pass leaves them.
    #[optimize(size)]
    fn declare(_frame: &SubsurfaceFrame, graph: &mut Declare<'_>) {
        if graph.camera_size().is_none() {
            return;
        }
        let mut skin = Pass::new(SKIN_PASS, PassKind::Scene)
            .creates(SKIN_LIGHT, Target::color(SKIN_FORMAT))
            .creates(SKIN_DEPTH, Target::depth(DEPTH_FORMAT));
        if graph.culls_in_passes() {
            let culling = Pass::new(CULLING, PassKind::Compute)
                .reads(OBJECTS)
                .creates_buffer(VISIBLE);
            graph.add_for_builder(culling, Role::Cull(ViewId::SUBSURFACE));
            skin = skin.reads(VISIBLE);
        }
        let skin = graph.reads_surfaces(graph.reads_scene_light(skin));
        graph.add_for_builder(skin, Role::SkinLight);
        graph.add(
            Pass::new(PASSES[0], PassKind::Fullscreen)
                .reads(SKIN_LIGHT)
                .creates(ACROSS, Target::color(ACROSS_FORMAT)),
        );
        graph.add(
            Pass::new(PASSES[1], PassKind::Fullscreen)
                .reads(SKIN_LIGHT)
                .reads(ACROSS)
                .reads(SCENE_COLOR)
                .reads(SCENE_DEPTH)
                .creates(COLOR, Target::color(FORMAT)),
        );
    }

    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        _builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        let pipeline = self.pipelines[usize::from(pass)];
        draw_triangle(
            list,
            pipeline.expect("the steps ask for their pipelines first"),
            self.ids.first_group + u32::from(pass),
        )
    }

    fn label(pass: u8) -> (PassRole, u32) {
        (PassRole::Subsurface, u32::from(pass))
    }

    fn scope(pass: u8) -> u32 {
        scope::of(scope::SUBSURFACE, u32::from(pass))
    }
}

impl SceneSettings {
    /// The taps of each step of the subsurface blur while it may draw: 0 while the quality
    /// settings give it none, or a debug view draws.
    pub fn subsurface_taps(&self) -> u32 {
        if self.debug_view.is_debug() {
            0
        } else {
            self.subsurface_taps
        }
    }

    /// Sets the taps of each step of the subsurface blur, one of [`TAP_COUNTS`] or 0,
    /// which draws no blur and no skin pass, from the next recorded frame on. A count above 0
    /// changes only the steps' blocks, so it makes no GPU object.
    pub fn set_subsurface_taps(&mut self, taps: u32) {
        self.subsurface_taps = taps;
    }

    /// What the subsurface blur draws with for the camera's view of a canvas of `canvas` pixels,
    /// or `None` while it has no taps or without a camera.
    pub(crate) fn subsurface_frame(&self, canvas: (u32, u32)) -> Option<SubsurfaceFrame> {
        let taps = self.subsurface_taps();
        if taps == 0 {
            return None;
        }
        let (projection, inverse_projection) = self.camera_projection(canvas)?;
        Some(SubsurfaceFrame {
            taps,
            projection,
            inverse_projection,
        })
    }
}

#[cfg(test)]
mod tests {
    use null3d_gpu::drawlist::{decode, vertex};

    use super::*;

    fn key(template: u32, permutation: u32, state: u32) -> DrawKey {
        DrawKey {
            template,
            permutation,
            vertex_format: vertex::UV0,
            state,
            bias: DepthBias::from_polygon_offset(1.0, 1.0),
        }
    }

    #[test]
    fn the_skin_pass_draws_the_standard_materials_with_their_own_builds() {
        let lit = key(
            template::INSTANCED_LIT,
            permutation::VERTEX_COLOR
                | permutation::ALPHA_MASK
                | permutation::ALPHA_HASH
                | permutation::RECEIVE_SHADOWS
                | permutation::TRANSLUCENCY,
            state_flags::CULL_NONE | state_flags::ALPHA_TO_COVERAGE,
        );
        let skin = skin_key(lit).unwrap();
        assert_eq!(skin.template, template::SUBSURFACE);
        // A mask tests its alpha by its cutoff on a target of one sample, and the skin pass
        // writes and tests depth of its own.
        assert_eq!(
            skin.permutation,
            permutation::VERTEX_COLOR
                | permutation::ALPHA_MASK
                | permutation::RECEIVE_SHADOWS
                | permutation::TRANSLUCENCY
        );
        assert_eq!(skin.state, state_flags::CULL_NONE);
        assert!(skin.writes_depth());
        assert_eq!(
            (skin.vertex_format, skin.bias),
            (lit.vertex_format, lit.bias)
        );
        let maps = key(
            template::INSTANCED_STANDARD_MAPS,
            permutation::VERTEX_TANGENT,
            0,
        );
        let skin = skin_key(maps).unwrap();
        assert_eq!(skin.template, template::SUBSURFACE_MAPS);
        assert_eq!(skin.permutation, permutation::VERTEX_TANGENT);
        // Blended surfaces, surfaces that let light through, and other materials take no blur.
        assert_eq!(
            skin_key(key(template::INSTANCED_LIT, 0, state_flags::BLEND_NORMAL)),
            None
        );
        let glass = key(template::INSTANCED_LIT, permutation::TRANSMISSION, 0);
        assert_eq!(skin_key(glass), None);
        assert_eq!(skin_key(key(template::INSTANCED_UNLIT, 0, 0)), None);
        assert_eq!(skin_key(key(template::CUSTOM_FIRST, 0, 0)), None);
    }

    #[test]
    fn the_shader_lays_out_the_block_as_the_core_writes_it() {
        let shader = include_str!("../../null3d-shaders/wgsl/subsurface.wgsl");
        let fields = ["corner", "lens", "offset", "rows", "depth", "taps"];
        let mut at = 0;
        for field in fields {
            let found = shader[at..]
                .find(&format!("    {field}: vec4f,"))
                .unwrap_or_else(|| {
                    panic!("subsurface.wgsl lacks {field} after the fields before it")
                });
            at += found + 1;
        }
        assert_eq!(std::mem::size_of::<Block>(), fields.len() * 16);
    }

    fn frame() -> SubsurfaceFrame {
        let projection = crate::camera::Lens::Perspective(crate::camera::Perspective {
            fov_degrees: 50.0,
            near: 0.1,
            far: 100.0,
            shift: [0.0; 2],
        })
        .projection(16.0 / 9.0);
        SubsurfaceFrame {
            taps: 17,
            projection,
            inverse_projection: crate::camera::invert(&projection).unwrap(),
        }
    }

    fn ops(list: &DrawList) -> Vec<Op> {
        decode(list.words()).map(|c| c.unwrap().op).collect()
    }

    #[test]
    fn a_moving_camera_only_uploads_the_blocks() {
        let ids = SubsurfaceIds {
            buffer: 1,
            first_group: 3,
        };
        let mut pass = SubsurfacePass::new(ids, StepDevice::webgl2(1));
        let mut pipelines = PipelineCache::default();
        pass.request_pipelines(&frame(), &mut pipelines, 1);
        assert_eq!(pipelines.keys().len(), STEPS);
        let mut list = DrawList::with_capacity(4096);
        let mut arena = UploadArena::default();
        let sources = SubsurfaceSources {
            skin: 10,
            across: 11,
            color: 12,
            depth: 13,
        };
        let mut run = |pass: &mut SubsurfacePass, list: &mut DrawList, frame: SubsurfaceFrame| {
            list.clear();
            arena.begin_frame().unwrap();
            let input = StepInput::drawn((1920, 1080));
            pass.upload(list, &mut arena, input, &frame, sources)
                .unwrap();
        };
        run(&mut pass, &mut list, frame());
        let groups: Vec<u32> = decode(list.words())
            .map(|c| c.unwrap())
            .filter(|c| c.op == Op::CreateBindGroup)
            .map(|c| c.operands[1])
            .collect();
        assert_eq!(
            groups,
            [
                bind_layout::SUBSURFACE_BLUR,
                bind_layout::SUBSURFACE_COMPOSITE
            ],
            "a depth of one sample takes the plain layout"
        );
        run(&mut pass, &mut list, frame());
        assert!(list.is_empty(), "nothing changed, so nothing records");
        let mut moved = frame();
        moved.projection[5] *= 1.2;
        run(&mut pass, &mut list, moved);
        assert_eq!(ops(&list), [Op::WriteBuffer], "a new lens only uploads");
    }

    #[test]
    fn webgl2_corners_lie_in_the_last_rows_of_the_targets() {
        let ids = SubsurfaceIds {
            buffer: 1,
            first_group: 3,
        };
        let block_of = |device: StepDevice| {
            let mut pass = SubsurfacePass::new(ids, device);
            let half = RenderScale::from_thousandths(500);
            pass.stage(Staged {
                canvas: (200, 100),
                scale: half,
                frame: frame(),
            });
            let words = &pass.staged[..std::mem::size_of::<Block>()];
            let floats: Vec<f32> = words
                .chunks(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect();
            floats
        };
        let top = block_of(StepDevice::webgpu(1));
        assert_eq!(&top[..4], &[0.0, 0.0, 99.0, 49.0]);
        assert_eq!(top[12], 1.0, "rows count down the image on WebGPU");
        let bottom = block_of(StepDevice::webgl2(1));
        assert_eq!(&bottom[..4], &[0.0, 50.0, 99.0, 99.0]);
        assert_eq!(bottom[12], -1.0);
        // The across step steps along the rows over the corner's width, the down step along the
        // columns over its height.
        assert_eq!(&top[20..24], &[1.0, 0.0, 17.0, 100.0]);
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::template::CUSTOM_FIRST as CUSTOM;

    use super::*;
    use crate::capsule::Capsules;
    use crate::effects::{self, Effect, EffectJoins, EffectMaps};
    use crate::frame_graph::test_graph::{
        IDS, frame_graph, operands, set_step, set_steps_for, steps,
    };
    use crate::grading::Grading;
    use crate::output::{Antialias, Output};
    use crate::sorted::SortedNeeds;
    use crate::view::View;

    /// Turns transmission on in `frames` and builds the copy's pipeline, as a builder's frames do:
    /// the first frame asks for it, and a later one finds it built.
    fn subsurface_frame() -> SubsurfaceFrame {
        let lens = crate::camera::Lens::Perspective(crate::camera::Perspective {
            fov_degrees: 50.0,
            near: 0.1,
            far: 100.0,
            shift: [0.0; 2],
        });
        let projection = lens.projection(16.0 / 9.0);
        SubsurfaceFrame {
            taps: TAP_COUNTS[1],
            projection,
            inverse_projection: crate::camera::invert(&projection).unwrap(),
        }
    }

    #[test]
    fn the_subsurface_blur_draws_after_the_scene_feeds_the_effects_and_costs_nothing_while_off() {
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
        let textures = frames.graph().plan().unwrap().textures().len();
        let keys = pipelines.keys().len();

        // With taps but no object whose material scatters, the frame declares and asks for
        // nothing of the blur, and so it does without taps.
        for (taps, scatters) in [(TAP_COUNTS[1], false), (0, true)] {
            set_steps_for(&mut frames, SortedNeeds::default(), scatters, |settings| {
                settings.set_subsurface_taps(taps);
            });
            frames.sync(&[View::default()]);
            frames.request_pipelines(&mut pipelines, 1, 1);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
            assert_eq!(pipelines.keys().len(), keys);
        }

        let effect = Effect {
            template: CUSTOM,
            depth: false,
            bloom: None,
            values: [0.0; effects::EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
        set_step(
            &mut frames,
            |steps| &mut steps.subsurface,
            Some(subsurface_frame()),
        );
        frames.sync(&[View::default()]);
        frames.request_pipelines(&mut pipelines, 1, 1);
        assert!(
            !frames.subsurface_draws(),
            "the blur waits for its steps' pipelines"
        );
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(frames.subsurface_draws());
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        // The skin view culls before the skin pass, which draws after the camera's passes, and the
        // steps run before the effects, which read the down step's copy.
        assert!(place(CULLING) < place(SKIN_PASS));
        assert!(place("Opaque") < place(SKIN_PASS));
        assert!(place(SKIN_PASS) < place(PASSES[0]));
        assert!(place(PASSES[0]) < place(PASSES[1]));
        assert!(place(PASSES[1]) < place("Effect0"));
        assert_eq!(frames.scene_output(), COLOR);
        assert_eq!(frames.effects_output(), effects::TARGETS[0]);
        // The skin pass draws in a render pass of its own, which clears its light to zero.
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
            .filter(|group| {
                let first = IDS.steps.subsurface.first_group;
                (first..first + STEPS as u32).contains(&group[0])
            })
            .map(|group| group[1])
            .collect();
        assert_eq!(
            layouts,
            [
                bind_layout::SUBSURFACE_BLUR,
                bind_layout::SUBSURFACE_COMPOSITE_MS
            ]
        );
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.5; 4],
                |_| false,
                |_, _| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let skin_light = frames.sampled_id(SKIN_LIGHT).unwrap();
        let cleared: Vec<_> = operands(&list, Op::BeginRenderPass)
            .into_iter()
            .filter(|pass| pass[0] == skin_light)
            .collect();
        assert_eq!(
            cleared.len(),
            1,
            "the skin pass has a render pass of its own"
        );
        assert_eq!(&cleared[0][3..7], &[0f32.to_bits(); 4], "it clears to zero");
        // A moving camera uploads the blocks again and declares nothing.
        let compiles = frames.graph().compiles();
        let mut moved = subsurface_frame();
        moved.projection[0] *= 1.1;
        set_step(&mut frames, |steps| &mut steps.subsurface, Some(moved));
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert_eq!(frames.graph().compiles(), compiles);

        // Off again, the plan loses every pass and target of the blur.
        frames.set_effects(&[], &EffectJoins::default(), [0.0; 2], None);
        set_step(&mut frames, |steps| &mut steps.subsurface, None);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert_eq!(steps(&frames), without);
        assert_eq!(frames.graph().plan().unwrap().textures().len(), textures);
    }
}
