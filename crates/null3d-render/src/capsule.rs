//! Capsule shadows: soft dark patches that capsules hide from the ambient light, drawn after
//! ambient occlusion's denoise step into the first channel of its last target (see
//! [`crate::frame_graph`]).
//!
//! # Capsules
//!
//! The scene gives capsules as segments with radii, in world space, in meters: each an upright
//! capsule for a person's body, or a few for legs and body near the camera. TypeScript writes them
//! into a [`CapsuleStore`] in engine memory, whose records stay until the sketch replaces or
//! clears them. A frame without capsules draws none of this pass, asks for none of its pipelines,
//! and uploads no shader of it.
//!
//! # The pass
//!
//! Each frame that draws capsules uploads them relative to the camera in 64-bit floats, as the
//! debug lines do, one vertex record of [`CAPSULE_RECORD_BYTES`] bytes each, and draws one instance
//! of a box around each capsule's reach. The box covers the segment's bounds grown by its radius
//! and the reach. The fragment shader reads the depth copy and the normal that ambient occlusion's
//! steps leave, at ambient occlusion's grid, finds the capsule's nearest point to the surface and
//! writes the share of the ambient light that the capsule hides into the screen texture's first
//! channel. The pass blends with the smaller of the two and writes only that channel, so a shade
//! that ambient occlusion and a capsule both find counts once, and the depth, the reflections and
//! the contact shadows stay as the denoise wrote them. It runs without ambient occlusion, on the
//! steps' grid, where the target exists.
//!
//! The pass's settings live in one uniform block, uploaded only when a setting, the camera's lens,
//! the canvas, the render scale or the occlusion's scale changed. A new capsule count grows the
//! vertex buffer through the frame's arena, and the frame that first draws capsules creates the
//! pipeline through the builder's pipeline cache. WebGL2 counts rows from the bottom, and its shader
//! build turns rows around.

use std::collections::TryReserveError;

use null3d_gpu::drawlist::sizes::CAPSULE_RECORD_BYTES;
use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, format, layout as bind_layout, resource_kind, state_flags,
    template,
};

use crate::ao;
use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::frame::{RecordError, SceneSettings, UploadArena, grown_size_within};
use crate::graph::{RenderScale, Size};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::triangle_pass::set_corner;

/// How far from a capsule's surface its patch reaches, in meters, and where it fades to nothing.
pub(crate) const REACH: f32 = 1.5;

/// The strength that a scene that gives no strength draws with: how much of the ambient light a
/// capsule hides at most, from 0 to 1.
pub const DEFAULT_STRENGTH: f32 = 0.6;

/// The 64-bit floats of one capsule: the two ends of its segment, then its radius.
pub const FLOATS: usize = 7;

/// What capsule shadows draw with while they draw.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CapsuleShadow {
    /// From 0 to 1: how much of the ambient light a capsule hides at most.
    pub(crate) strength: f32,
    /// The camera's view matrix for positions relative to the camera.
    pub(crate) view: Mat4,
}

/// The capsules that one frame draws, seven 64-bit floats each in world space: the two ends of a
/// segment, `ax, ay, az, bx, by, bz`, then its radius, in meters.
#[derive(Clone, Copy, Debug, Default)]
pub struct Capsules<'a> {
    records: &'a [f64],
}

impl<'a> Capsules<'a> {
    /// No capsules, as in every frame of a scene that gives none.
    pub const NONE: Capsules<'static> = Capsules { records: &[] };

    /// The capsules of `records`. A last capsule without its seven floats draws nothing.
    pub fn new(records: &'a [f64]) -> Self {
        Self {
            records: &records[..records.len() - records.len() % FLOATS],
        }
    }

    /// The capsules that draw.
    pub fn count(&self) -> u32 {
        (self.records.len() / FLOATS) as u32
    }

    /// True when the frame draws no capsule.
    pub fn is_empty(&self) -> bool {
        self.count() == 0
    }

    /// The bytes that the frame's vertex buffer takes for the capsules.
    pub fn upload_bytes(&self) -> usize {
        self.records.len() / FLOATS * CAPSULE_RECORD_BYTES as usize
    }

    /// Writes each capsule as a vertex record: its first end relative to `camera`, its radius, then
    /// its other end relative to `camera`, each end rounded once to 32-bit floats.
    fn write_vertices(&self, camera: [f64; 3], out: &mut [u8]) {
        let (records, _) = out.as_chunks_mut::<{ CAPSULE_RECORD_BYTES as usize }>();
        for (capsule, record) in records.iter_mut().take(self.count() as usize).enumerate() {
            let floats = &self.records[capsule * FLOATS..capsule * FLOATS + FLOATS];
            let mut write = |at: usize, value: f32| {
                record[at * 4..at * 4 + 4].copy_from_slice(&value.to_ne_bytes());
            };
            for axis in 0..3 {
                write(axis, (floats[axis] - camera[axis]) as f32);
            }
            write(3, floats[6] as f32);
            for axis in 0..3 {
                write(4 + axis, (floats[3 + axis] - camera[axis]) as f32);
            }
        }
    }
}

/// A scene's capsules, in engine memory, where TypeScript writes them. The array has room for
/// [`CapsuleStore::capacity`] capsules and grows only when TypeScript asks for more.
#[derive(Debug, Default)]
pub struct CapsuleStore {
    records: Vec<f64>,
    /// The capsules that draw.
    capsules: u32,
}

impl CapsuleStore {
    /// Makes room for `capsules` capsules, keeping those written, or fails when memory cannot
    /// grow. The array moves when it grows, so TypeScript reads its address again.
    pub fn reserve(&mut self, capsules: u32) -> Result<(), TryReserveError> {
        let floats = capsules as usize * FLOATS;
        if floats <= self.records.len() {
            return Ok(());
        }
        self.records
            .try_reserve_exact(floats - self.records.len())?;
        self.records.resize(floats, 0.0);
        Ok(())
    }

    /// The capsules the array has room for.
    pub fn capacity(&self) -> u32 {
        (self.records.len() / FLOATS) as u32
    }

    /// The floats that TypeScript writes the capsules into: seven for each capsule.
    pub fn records(&self) -> &[f64] {
        &self.records
    }

    /// Sets how many of the written capsules draw. Returns false, and draws none, when the array
    /// holds fewer.
    pub fn set_count(&mut self, capsules: u32) -> bool {
        let fits = capsules <= self.capacity();
        self.capsules = if fits { capsules } else { 0 };
        fits
    }

    /// The capsules that the next recorded frame draws.
    pub fn capsules(&self) -> Capsules<'_> {
        let records = self.capsules as usize * FLOATS;
        Capsules::new(&self.records[..records])
    }

    /// Forgets the capsules, as at teardown.
    pub fn clear(&mut self) {
        self.capsules = 0;
    }
}

/// The pass's block, as `capsule.wgsl` lays out its `Settings` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Block {
    projection: Mat4,
    inverse_projection: Mat4,
    view: Mat4,
    corners: [f32; 4],
    extents: [f32; 4],
    values: [f32; 4],
}

/// Bytes of the uniform buffer.
const BLOCK_BYTES: usize = std::mem::size_of::<Block>();

/// The GPU objects of capsule shadows, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct CapsuleIds {
    /// The uniform buffer of the pass's settings.
    pub(crate) buffer: u32,
    /// The vertex buffer of the capsules, one record each.
    pub(crate) vertices: u32,
    /// The pass's bind group.
    pub(crate) group: u32,
}

impl CapsuleIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            vertices: ids.buffers(1),
            group: ids.groups(1),
        }
    }
}

/// The pipeline of the pass: a box for each capsule into the screen texture's last target, with
/// the smallest blend and only its first channel written. It draws the faces of each box that point
/// away from the camera: its fragment reads the surface from the depth copy alone, so they cover
/// each pixel of the box once, also while the camera stands in the box.
const fn pipeline() -> PipelineKey {
    PipelineKey {
        template: template::CAPSULE,
        permutation: 0,
        vertex_format: 0,
        color_format: ao::FORMATS[ao::STEPS - 1],
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_FRONT | state_flags::BLEND_MIN | state_flags::COLOR_RED_ONLY,
        bias: DepthBias::NONE,
    }
}

/// Capsule shadows' GPU objects, its settings and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct CapsulePass {
    ids: CapsuleIds,
    pipeline: Option<u32>,
    created: bool,
    /// Bytes of the vertex buffer, 0 before it exists.
    vertices_bytes: u32,
    staged: Block,
    uploaded: Option<Block>,
    /// The textures that the bind group reads: the depth copy and the horizon step's target.
    bound: [u32; 2],
    /// The capsules that the frame being recorded draws.
    count: u32,
}

impl CapsulePass {
    /// Capsule shadows' pass, with GPU objects from `ids`.
    pub(crate) fn new(ids: CapsuleIds) -> Self {
        Self {
            ids,
            pipeline: None,
            created: false,
            vertices_bytes: 0,
            staged: Block::default(),
            uploaded: None,
            bound: [0; 2],
            count: 0,
        }
    }

    /// Bytes a frame may copy into its arena: the whole uniform buffer. The capsules' vertices are
    /// counted by the builder, as the debug lines' are.
    pub(crate) const UPLOAD_BYTES: usize = BLOCK_BYTES;

    /// Asks `pipelines` for the pass's pipeline, and returns its id.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache) -> u32 {
        let id = pipelines.id(pipeline());
        self.pipeline = Some(id);
        id
    }

    /// Makes the buffers when the GPU lacks them, uploads the settings when they changed, uploads
    /// the frame's capsules into the vertex buffer, and binds the pass to its `textures` when the
    /// group is new or the frame made the plan's textures again. `shadow` is capsule shadows'
    /// settings while they draw, `projection` the camera's projection matrix and its inverse.
    #[optimize(size)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        shadow: CapsuleShadow,
        capsules: Capsules<'_>,
        (projection, inverse): (Mat4, Mat4),
        canvas: (u32, u32),
        scale: RenderScale,
        ao_scale: f32,
        textures: [u32; 2],
        eye: [f64; 3],
        buffer_bytes: u32,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        self.count = 0;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffer,
                    BLOCK_BYTES as u32,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.created = true;
        }
        self.staged = block(shadow, (projection, inverse), canvas, scale, ao_scale);
        if self.uploaded != Some(self.staged) {
            let (at, bytes) = arena.push(bytes_of(&self.staged))?;
            list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
            self.uploaded = Some(self.staged);
        }
        let bytes = capsules.upload_bytes() as u32;
        if bytes > 0 {
            if bytes > self.vertices_bytes {
                self.vertices_bytes = grown_size_within(bytes, buffer_bytes)?;
                list.push(
                    Op::CreateBuffer,
                    &[
                        ids.vertices,
                        self.vertices_bytes,
                        usage::VERTEX | usage::COPY_DST,
                    ],
                )?;
            }
            let (at, vertices) = arena.push_zeroed(bytes as usize)?;
            capsules.write_vertices(eye, vertices);
            list.push(Op::WriteBuffer, &[ids.vertices, 0, at, bytes])?;
            self.count = capsules.count();
        }
        if textures_made || self.bound != textures {
            let buffer = [0, resource_kind::BUFFER, ids.buffer, 0, BLOCK_BYTES as u32];
            let mut words = [0; 18];
            words[..3].copy_from_slice(&[ids.group, bind_layout::CAPSULE, 3]);
            words[3..8].copy_from_slice(&buffer);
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
            self.bound = textures;
        }
        Ok(())
    }

    /// Records the pass inside the render pass that the render graph began into the screen
    /// texture's last target, over the corner that the occlusion scale draws. It records nothing
    /// when the frame uploaded no capsule.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        (width, height): (u32, u32),
    ) -> Result<(), RecordError> {
        if self.count == 0 {
            return Ok(());
        }
        let pipeline = self.pipeline.expect("the pass asks for its pipeline first");
        set_corner(list, (width, height))?;
        list.push(Op::SetPipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[0, self.ids.group, 0])?;
        list.push(
            Op::SetVertexBuffer,
            &[0, self.ids.vertices, 0, self.count * CAPSULE_RECORD_BYTES],
        )?;
        list.push(Op::Draw, &[36, self.count, 0, 0])?;
        Ok(())
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipeline keeps its id, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.created = false;
        self.vertices_bytes = 0;
        self.uploaded = None;
        self.forget_sources();
        self.count = 0;
    }

    /// Forgets the textures that the bind group names, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [0; 2];
    }
}

/// The pass's block for a canvas of `canvas` pixels at render scale `scale`, with capsule shadows'
/// settings `shadow` while they draw.
fn block(
    shadow: CapsuleShadow,
    (projection, inverse): (Mat4, Mat4),
    canvas: (u32, u32),
    scale: RenderScale,
    ao_scale: f32,
) -> Block {
    let render = Size::Full.viewport(canvas, scale);
    let drawn = ao::corner(canvas, scale, ao_scale);
    let extent = ao::SIZE.extent(canvas);
    Block {
        projection,
        inverse_projection: inverse,
        view: shadow.view,
        corners: [
            render.0 as f32,
            render.1 as f32,
            drawn.0 as f32,
            drawn.1 as f32,
        ],
        extents: [
            canvas.0.max(1) as f32,
            canvas.1.max(1) as f32,
            extent.0 as f32,
            extent.1 as f32,
        ],
        values: [shadow.strength, REACH, 0.0, 0.0],
    }
}

impl SceneSettings {
    /// Capsule shadows' strength while they may draw: while the scene turns them on, no debug view
    /// draws, and the sketch gives at least one capsule. A strength of 0 draws none.
    pub fn capsule_strength(&self) -> f32 {
        if self.debug_view.is_debug() {
            0.0
        } else {
            self.capsule_strength
        }
    }

    /// Sets capsule shadows' strength from 0, which draws none, to 1, which hides the whole of the
    /// ambient light under a capsule, from the next recorded frame on.
    pub fn set_capsule_strength(&mut self, strength: f32) {
        self.capsule_strength = strength.clamp(0.0, 1.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_core::cells::{CellPosition, split};
    use null3d_gpu::drawlist::decode;

    /// The records of the vertices that `capsules` writes for a camera at `camera`.
    fn vertices(capsules: &Capsules<'_>, camera: [f64; 3]) -> Vec<[f32; 7]> {
        let mut out = vec![0; capsules.upload_bytes()];
        capsules.write_vertices(camera, &mut out);
        out.as_chunks::<{ CAPSULE_RECORD_BYTES as usize }>()
            .0
            .iter()
            .map(|record| {
                std::array::from_fn(|k| {
                    f32::from_ne_bytes(record[k * 4..k * 4 + 4].try_into().unwrap())
                })
            })
            .collect()
    }

    #[test]
    fn capsules_are_written_relative_to_the_camera() {
        let records = [1.0, 2.0, 3.0, -4.0, 0.5, 8.0, 0.25, 9.0, 9.0, 9.0];
        // The last capsule has three floats only, so it draws nothing.
        let capsules = Capsules::new(&records);
        assert_eq!(capsules.count(), 1);
        assert_eq!(capsules.upload_bytes(), CAPSULE_RECORD_BYTES as usize);
        assert_eq!(
            vertices(&capsules, [1.0, 1.0, 1.0]),
            [[0.0, 1.0, 2.0, 0.25, -5.0, -0.5, 7.0]]
        );
        assert!(Capsules::NONE.is_empty());
    }

    #[test]
    fn capsules_far_from_the_origin_keep_their_places_near_the_camera() {
        let (cell, local) = split([100_000.3, 1.7, -2.9]);
        let camera = CellPosition { cell, local }.absolute();
        let from = [camera[0] + 0.0125, camera[1] - 0.004, camera[2] - 0.1];
        let to = [camera[0] - 0.02, camera[1] + 0.001, camera[2] - 0.1];
        let records = [from[0], from[1], from[2], to[0], to[1], to[2], 0.25];
        let written = vertices(&Capsules::new(&records), camera);
        assert_eq!(written.len(), 1);
        for (k, value) in written[0][..3].iter().enumerate() {
            assert_eq!(*value, (from[k] - camera[k]) as f32);
        }
        for (k, value) in written[0][4..].iter().enumerate() {
            assert_eq!(*value, (to[k] - camera[k]) as f32);
        }
        assert_eq!(written[0][3], 0.25);
    }

    #[test]
    fn the_store_grows_keeping_its_capsules_and_draws_only_what_it_holds() {
        let mut store = CapsuleStore::default();
        assert!(store.capsules().is_empty());
        store.reserve(2).unwrap();
        store.records.copy_from_slice(&[
            1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0,
        ]);
        store.reserve(64).unwrap();
        assert_eq!(store.capacity(), 64);
        assert_eq!(&store.records()[..7], [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0]);
        assert!(store.set_count(2));
        assert_eq!(store.capsules().count(), 2);
        store.clear();
        assert!(store.capsules().is_empty());
        assert!(!store.set_count(65));
        assert!(store.capsules().is_empty());
    }

    #[test]
    fn the_shader_lays_out_the_block_as_the_core_writes_it() {
        let shader = include_str!("../../null3d-shaders/wgsl/capsule.wgsl");
        let settings = shader
            .split("struct Settings {")
            .nth(1)
            .and_then(|rest| rest.split('}').next())
            .expect("the shader declares the settings block");
        let fields: Vec<&str> = settings
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with("//"))
            .map(|line| line.split(':').next().unwrap().trim())
            .collect();
        assert_eq!(
            fields,
            [
                "projection",
                "inverse_projection",
                "view",
                "corners",
                "extents",
                "values"
            ]
        );
        assert_eq!(BLOCK_BYTES, 240);
    }

    /// The sizes that a frame's list made its capsule vertex buffer with.
    fn created(list: &DrawList) -> Vec<u32> {
        decode(list.words())
            .filter_map(|command| {
                let command = command.expect("the buffer commands decode");
                (command.op == Op::CreateBuffer && command.operands[0] == 3)
                    .then_some(command.operands[1])
            })
            .collect()
    }

    #[test]
    fn a_capsule_buffer_is_capped_at_the_largest_buffer_of_its_path() {
        let limit = 1024;
        let ids = CapsuleIds {
            buffer: 1,
            vertices: 3,
            group: 2,
        };
        let mut pass = CapsulePass::new(ids);
        let shadow = CapsuleShadow {
            strength: 0.6,
            view: Mat4::default(),
        };
        let eye = [0.0; 3];
        let mut list = DrawList::with_capacity(64);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        // Thirty-six capsules take 1008 bytes, within the limit.
        let records = [0.0f64; 36 * FLOATS];
        pass.prepare(
            &mut list,
            &mut arena,
            shadow,
            Capsules::new(&records),
            (Mat4::default(), Mat4::default()),
            (320, 180),
            RenderScale::FULL,
            0.5,
            [10, 11],
            eye,
            limit,
            false,
        )
        .expect("the capsules fit the buffer");
        let made = created(&list);
        let [size] = made[..] else {
            panic!("one vertex buffer: {made:?}");
        };
        assert!(size >= 36 * CAPSULE_RECORD_BYTES);
        assert!(size <= limit, "{size} bytes past the {limit}-byte limit");
        // Sixty-four capsules take 1792 bytes, past the limit.
        let records = [0.0f64; 64 * FLOATS];
        let mut list = DrawList::with_capacity(64);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        assert_eq!(
            pass.prepare(
                &mut list,
                &mut arena,
                shadow,
                Capsules::new(&records),
                (Mat4::default(), Mat4::default()),
                (320, 180),
                RenderScale::FULL,
                0.5,
                [10, 11],
                eye,
                limit,
                false,
            ),
            Err(RecordError::BufferFull { bytes: limit })
        );
        assert!(
            created(&list).is_empty(),
            "a buffer was made past the limit"
        );
    }
}
