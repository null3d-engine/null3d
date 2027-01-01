//! Ambient occlusion: how much of the sky each surface sees, which the camera's opaque pass
//! multiplies its ambient light by. The render graph's ambient occlusion passes run between the
//! depth prepass and the opaque pass (see [`crate::frame_graph`]), each a full-screen step into a
//! target of half the render size:
//!
//! 1. The depth step copies one texel of the prepass's depth per pixel: sample 0 of a multisampled
//!    target. The opaque pass draws the same depth, so the occlusion lines up with its surfaces.
//! 2. The horizon step rebuilds each surface's normal from the depth around it, and searches a few
//!    slices around the view. It treats each depth sample as a slab of the set `thickness` deep,
//!    and counts the sectors of each slice's half circle that no slab hides; the fade from each
//!    slab's front face to its back face decides how much of a distant sector counts. Three
//!    samples in a row on one straight surface count as one surface, so a surface seen at a low
//!    angle leaves no gaps of sky between its samples. The step also marches the sun's contact
//!    shadows through the depth copy.
//! 3. The denoise step blurs the occlusion over the 5 x 5 texels around each texel, with the
//!    weights of three.js's Poisson denoise that keep it to the pixel's own surface, and writes it
//!    beside the depth. The same taps blur the contact shadows into the fourth channel, which
//!    smooths the noise of each march's start. The hash that picks each partial sector's share
//!    spreads it over the 5 x 5 texels, so the denoise averages the share the fade calls for.
//!
//! The sun's contact shadows use the same steps, as they read the same depth copy. When they draw
//! without ambient occlusion, the horizon step skips its search and the denoise writes no
//! occlusion.
//!
//! The opaque pass then reads the four texels around each pixel, weighted by how close their depth
//! lies to the pixel's own (`null3d::gtao`). It darkens only the ambient light, the light that
//! comes from all around, not the finished image, so direct light keeps its strength.
//!
//! Every step reads a target that another step wrote, never its own. The settings live in one
//! uniform block that every step reads, uploaded only when a setting, the camera's lens, the
//! canvas, the render scale or the occlusion's scale changed. A new scale makes no GPU object: the
//! steps draw a corner of their targets, as the render scale's passes do. WebGL2 counts rows from
//! the bottom, and its shader builds turn rows around.

use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, format, layout as bind_layout, resource_kind, state_flags,
    template,
};

use crate::bloom::bytes_of;
use crate::camera::{Mat4, multiply};
use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::graph::{RenderScale, Size};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::triangle_pass::{draw_triangle, set_corner};
use crate::view::ViewFrame;

/// The steps before the opaque pass: the depth copy, the horizon search and the denoise.
pub(crate) const STEPS: usize = 3;

/// The most steps that one march of contact shadows takes.
pub const MAX_CONTACT_STEPS: u32 = 32;

/// How thick the march of contact shadows takes each surface of the depth copy to be, as a share
/// of their reach. A ray that passes further behind a surface goes behind it, not into it.
const CONTACT_THICKNESS: f32 = 0.5;

/// The main directional light's contact shadows, as the horizon step marches them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Contact {
    /// The unit direction toward the light, in the camera's view space.
    pub to_light: [f32; 3],
    /// How far they reach from each surface toward the light, in meters.
    pub distance: f32,
    /// The steps of each march.
    pub steps: u32,
}

/// The format of each step's target: the depth copy in one float, then the occlusion with the
/// normal and the contact shadows, then the occlusion with the depth and the contact shadows.
pub(crate) const FORMATS: [u32; STEPS] = [
    format::R32_FLOAT,
    format::RGBA16_FLOAT,
    format::RGBA16_FLOAT,
];

/// The size of the steps' targets. A lower occlusion scale draws a corner of them.
pub(crate) const SIZE: Size = Size::HALF;

/// The largest occlusion scale: the targets' size, half the render size each way.
pub const MAX_SCALE: f32 = 0.5;

/// three.js's PoissonDenoise settings in GTAOPass: the luma and normal phi. Its depth phi, a fixed
/// tolerance in world units, is a share of each surface's distance from the camera in `ao.wgsl`
/// instead, so the blur keeps to one surface at every scale of scene.
const DENOISE: [f32; 2] = [10.0, 3.0];

/// How ambient occlusion looks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ao {
    /// How far from a surface the search reaches, in world units.
    pub radius: f32,
    /// How deep behind a surface, along the view, a depth sample hides the sky, as a slab, in
    /// world units.
    pub thickness: f32,
    /// How the search's steps spread over the radius: above 1 they gather near the surface.
    pub distance_exponent: f32,
    /// From 0 to 1: how much less the farther samples count. A sample's hidden sky fades over the
    /// outer part of the radius; at 0 it counts in full out to the radius.
    pub distance_falloff: f32,
    /// The power that the occlusion is raised to: above 1 darkens it.
    pub scale: f32,
    /// The samples of the horizon search: under 30 they take 3 slices, else 5.
    pub samples: u32,
    /// From 0 to 1: how much of the occlusion reaches the ambient light.
    pub intensity: f32,
}

impl Default for Ao {
    fn default() -> Self {
        Self {
            radius: 0.25,
            thickness: 0.1,
            distance_exponent: 1.0,
            distance_falloff: 1.0,
            scale: 1.0,
            samples: 16,
            intensity: 1.0,
        }
    }
}

impl Ao {
    /// The slices around the view and the steps along each, as three.js splits its samples.
    pub fn slices_and_steps(self) -> (u32, u32) {
        let samples = self.samples.max(1);
        let slices = if samples < 30 { 3 } else { 5 };
        (slices, samples.div_ceil(slices))
    }
}

/// The steps' block, as `ao.wgsl` lays out its `Settings` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Block {
    projection: Mat4,
    inverse_projection: Mat4,
    corners: [f32; 4],
    extents: [f32; 4],
    horizon: [f32; 4],
    shape: [f32; 4],
    denoise: [f32; 4],
    contact: [f32; 4],
    march: [f32; 4],
}

/// Bytes of the uniform buffer.
const BLOCK_BYTES: usize = std::mem::size_of::<Block>();

/// The drawn corner of the steps' targets: the render size times the occlusion scale, rounded up,
/// at least one pixel each way.
pub(crate) fn corner(canvas: (u32, u32), scale: RenderScale, ao_scale: f32) -> (u32, u32) {
    let (width, height) = Size::Full.viewport(canvas, scale);
    let ao_scale = ao_scale.clamp(0.0, MAX_SCALE);
    let side = |pixels: u32| ((pixels as f32 * ao_scale).ceil() as u32).clamp(1, pixels.max(1));
    (side(width), side(height))
}

/// The frame uniform's occlusion values for the camera's view: the strength, 0 without ambient
/// occlusion, the scene target's height, and the steps' texels per scene pixel across and down.
pub(crate) fn frame_values(
    ao: Option<Ao>,
    canvas: (u32, u32),
    scale: RenderScale,
    ao_scale: f32,
) -> [f32; 4] {
    let [height, across, down] = grid_values(canvas, scale, ao_scale);
    [
        ao.map_or(0.0, |ao| ao.intensity.max(f32::MIN_POSITIVE)),
        height,
        across,
        down,
    ]
}

/// The frame uniform's values of the screen texture's grid, at `grid_scale` of the render size:
/// the scene target's height, and the grid's texels per scene pixel across and down.
pub(crate) fn grid_values(canvas: (u32, u32), scale: RenderScale, grid_scale: f32) -> [f32; 3] {
    let render = Size::Full.viewport(canvas, scale);
    let drawn = corner(canvas, scale, grid_scale);
    [
        canvas.1.max(1) as f32,
        drawn.0 as f32 / render.0.max(1) as f32,
        drawn.1 as f32 / render.1.max(1) as f32,
    ]
}

/// The GPU objects of ambient occlusion, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AoIds {
    /// The uniform buffer of the steps' settings.
    pub(crate) buffer: u32,
    /// The bind group of each step, from this id on.
    pub(crate) first_group: u32,
    /// The blank array that the denoise reads in place of the reflections' trace while they draw
    /// none: a texture of the screen texture's shape that changes no light.
    pub(crate) blank: u32,
}

impl AoIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            first_group: ids.groups(STEPS as u32),
            blank: ids.textures(1),
        }
    }
}

/// The texture that each step reads at binding 1, at binding 2 and at binding 3. The horizon step
/// reads only the first, and binds it at each. The denoise reads the third, the target of
/// screen-space reflections' trace, only while they draw, and binds the first in its place else.
pub(crate) type StepSources = [[u32; 3]; STEPS];

/// The pipeline of a step: one triangle into its target.
const fn pipeline(step: usize, multisampled: bool) -> PipelineKey {
    let template = match step {
        0 if multisampled => template::AO_DEPTH_MS,
        0 => template::AO_DEPTH,
        1 => template::AO,
        _ => template::AO_DENOISE,
    };
    PipelineKey {
        template,
        permutation: 0,
        vertex_format: 0,
        color_format: FORMATS[step],
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// Ambient occlusion's GPU objects, its settings and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct AoPass {
    ids: AoIds,
    /// True when the scene's depth target is multisampled, so the depth step reads sample 0.
    multisampled: bool,
    pipelines: [Option<u32>; STEPS],
    created: bool,
    staged: Block,
    uploaded: Option<Block>,
    /// The textures that each step's bind group reads, or zeros before the group exists.
    bound: StepSources,
}

impl AoPass {
    /// Ambient occlusion's steps, with GPU objects from `ids`, for a scene depth of `samples`.
    pub(crate) fn new(ids: AoIds, samples: u32) -> Self {
        Self {
            ids,
            multisampled: samples > 1,
            pipelines: [None; STEPS],
            created: false,
            staged: Block::default(),
            uploaded: None,
            bound: [[0; 3]; STEPS],
        }
    }

    /// Bytes a frame may copy into its arena: the whole uniform buffer.
    pub(crate) const UPLOAD_BYTES: usize = BLOCK_BYTES;

    /// The ids of the steps' pipelines, once the pass asked for them.
    pub(crate) fn pipeline_ids(&self) -> impl Iterator<Item = u32> + '_ {
        self.pipelines.iter().flatten().copied()
    }

    /// Asks `pipelines` for the steps' pipelines, once.
    pub(crate) fn request_pipelines(&mut self, pipelines: &mut PipelineCache) {
        for (step, slot) in self.pipelines.iter_mut().enumerate() {
            if slot.is_none() {
                *slot = Some(pipelines.id(pipeline(step, self.multisampled)));
            }
        }
    }

    /// Makes the buffer when the GPU lacks it, uploads the settings when they changed, and binds
    /// each step to its `sources` when its group is new or the frame made the plan's textures
    /// again. `ao` is ambient occlusion's settings while it draws, `contact` the contact
    /// shadows' while they draw, `projection` the camera's projection matrix and `inverse` its
    /// inverse. While screen-space reflections draw, `reflections` holds their trace's drawn
    /// corner, and the denoise copies their ray lengths from the third source.
    #[optimize(size)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        ao: Option<Ao>,
        contact: Option<Contact>,
        (projection, inverse): (Mat4, Mat4),
        canvas: (u32, u32),
        scale: RenderScale,
        ao_scale: f32,
        sources: &StepSources,
        reflections: Option<(u32, u32)>,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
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
        self.staged = block(
            ao,
            contact,
            (projection, inverse),
            canvas,
            scale,
            ao_scale,
            reflections,
        );
        if self.uploaded != Some(self.staged) {
            let (at, bytes) = arena.push(bytes_of(&self.staged))?;
            list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
            self.uploaded = Some(self.staged);
        }
        for (step, &textures) in sources.iter().enumerate() {
            if !textures_made && self.bound[step] == textures {
                continue;
            }
            let group = ids.first_group + step as u32;
            let buffer = [0, resource_kind::BUFFER, ids.buffer, 0, BLOCK_BYTES as u32];
            if step == 0 {
                let layout = if self.multisampled {
                    bind_layout::AO_DEPTH_MS
                } else {
                    bind_layout::AO_DEPTH
                };
                let mut words = [0; 13];
                words[..3].copy_from_slice(&[group, layout, 2]);
                words[3..8].copy_from_slice(&buffer);
                words[8..].copy_from_slice(&[1, resource_kind::TEXTURE, textures[0], 0, 0]);
                list.push(Op::CreateBindGroup, &words)?;
            } else {
                let mut words = [0; 23];
                words[..3].copy_from_slice(&[group, bind_layout::AO, 4]);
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
            }
            self.bound[step] = textures;
        }
        Ok(())
    }

    /// Records step `step` inside the render pass that the render graph began into its target,
    /// over the corner that the occlusion scale draws.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        step: usize,
        (width, height): (u32, u32),
    ) -> Result<(), RecordError> {
        let pipeline = self.pipelines[step].expect("the steps ask for their pipelines first");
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
        self.bound = [[0; 3]; STEPS];
    }
}

/// Bytes of the blank texture's two texels: four half floats each.
pub(crate) const BLANK_BYTES: usize = 16;

/// The blank texture's texels, in half floats, layer by layer: no occlusion, no depth, no reflected
/// ray, and the sun's light in full past contact shadows in the first, and no bounce light in the
/// second.
const BLANK_TEXEL: [u16; 8] = [0x3c00, 0, 0, 0x3c00, 0, 0, 0, 0];

/// Records the creation of the texture that frame groups bind in place of the steps' result while
/// they draw no frame: one texel in each of its two layers, which [`upload_blank`] fills with
/// values that change no light.
pub(crate) fn create_blank(list: &mut DrawList, id: u32) -> Result<(), RecordError> {
    use null3d_gpu::drawlist::texture_usage;
    list.push(
        Op::CreateTexture,
        &[
            id,
            1,
            1,
            2,
            FORMATS[STEPS - 1],
            texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
            1,
            1,
            null3d_gpu::drawlist::view::D2_ARRAY,
        ],
    )?;
    Ok(())
}

/// Records the upload of the blank texture's texels, which [`create_blank`] made. A frame may read
/// it before the steps' pipelines are built, so it must leave every light as it is.
pub(crate) fn upload_blank(
    list: &mut DrawList,
    arena: &mut UploadArena,
    id: u32,
) -> Result<(), RecordError> {
    let mut texel = [0u8; BLANK_BYTES];
    for (bytes, half) in texel.as_chunks_mut::<2>().0.iter_mut().zip(BLANK_TEXEL) {
        *bytes = half.to_le_bytes();
    }
    let (at, bytes) = arena.push(&texel)?;
    list.push(Op::WriteTexture, &[id, 0, 0, 0, 0, 1, 1, 2, at, bytes])?;
    Ok(())
}

/// The steps' block for a canvas of `canvas` pixels at render scale `scale`, with ambient
/// occlusion's settings `ao` while it draws, contact shadows' `contact` while they draw, and the
/// drawn corner of screen-space reflections' trace while they draw.
fn block(
    ao: Option<Ao>,
    contact: Option<Contact>,
    (projection, inverse): (Mat4, Mat4),
    canvas: (u32, u32),
    scale: RenderScale,
    ao_scale: f32,
    reflections: Option<(u32, u32)>,
) -> Block {
    let render = Size::Full.viewport(canvas, scale);
    let drawn = corner(canvas, scale, ao_scale);
    let traced = reflections.unwrap_or(drawn);
    let extent = SIZE.extent(canvas);
    let occlusion = ao.is_some();
    let ao = ao.unwrap_or_default();
    let (slices, steps) = ao.slices_and_steps();
    let [luma, normal] = DENOISE;
    let (contact, march) = match contact {
        Some(c) => (
            [c.to_light[0], c.to_light[1], c.to_light[2], c.distance],
            [c.steps as f32, c.distance * CONTACT_THICKNESS],
        ),
        None => ([0.0; 4], [0.0; 2]),
    };
    Block {
        projection,
        inverse_projection: inverse,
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
        horizon: [
            ao.radius,
            ao.thickness,
            ao.distance_exponent,
            ao.distance_falloff,
        ],
        shape: [
            ao.scale,
            slices as f32,
            steps as f32,
            f32::from(u8::from(reflections.is_some())),
        ],
        denoise: [luma, normal, traced.0 as f32, traced.1 as f32],
        contact,
        march: [march[0], march[1], f32::from(u8::from(occlusion)), 0.0],
    }
}

/// What the sketch and the quality settings ask of ambient occlusion and of contact shadows.
#[derive(Debug)]
pub(crate) struct AoSettings {
    /// Ambient occlusion's settings while the sketch turns it on.
    asked: Option<Ao>,
    /// The size of its targets, as a share of the render size each way, or 0 for none.
    scale: f32,
    /// The steps of each march of the contact shadows, or 0 for none.
    contact_steps: u32,
}

impl Default for AoSettings {
    fn default() -> Self {
        Self {
            asked: None,
            scale: MAX_SCALE,
            contact_steps: 0,
        }
    }
}

impl SceneSettings {
    /// Ambient occlusion's settings while it draws: while the sketch turns it on, its scale is
    /// above 0, and no debug view draws.
    pub fn ao(&self) -> Option<Ao> {
        self.ao
            .asked
            .filter(|_| self.ao.scale > 0.0 && !self.debug_view.is_debug())
    }

    /// Turns ambient occlusion on with its settings, or off with `None`, from the next recorded
    /// frame on.
    pub fn set_ao(&mut self, ao: Option<Ao>) {
        self.ao.asked = ao;
    }

    /// The size of ambient occlusion's targets, as a share of the render size each way.
    pub fn ao_scale(&self) -> f32 {
        self.ao.scale
    }

    /// Sets the size of ambient occlusion's targets, from 0, which draws none, to
    /// [`MAX_SCALE`], from the next recorded frame on. A scale above 0 draws a corner of the
    /// same targets, so it makes no GPU object.
    pub fn set_ao_scale(&mut self, scale: f32) {
        self.ao.scale = scale.clamp(0.0, MAX_SCALE);
    }

    /// The size of the targets of ambient occlusion's steps, as a share of the render size each
    /// way: ambient occlusion's scale, or the largest when that is 0 and only contact shadows
    /// draw.
    pub fn screen_scale(&self) -> f32 {
        if self.ao.scale > 0.0 {
            self.ao.scale
        } else {
            MAX_SCALE
        }
    }

    /// Sets the steps of each march of the main directional light's contact shadows, from 0,
    /// which draws none, from the next recorded frame on. A new count above 0 changes only the
    /// steps' settings, so it makes no GPU object.
    pub fn set_contact_steps(&mut self, steps: u32) {
        self.ao.contact_steps = steps.min(MAX_CONTACT_STEPS);
    }

    /// How far the main directional light's contact shadows reach, in meters, while they draw:
    /// while the light casts shadows with a reach above 0, the quality settings give each march
    /// steps, and no debug view draws.
    pub(crate) fn contact_reach(&self) -> Option<f32> {
        let reach = self.lighting.sun_shadow?.contact;
        (reach > 0.0 && self.ao.contact_steps > 0 && !self.debug_view.is_debug()).then_some(reach)
    }

    /// The main directional light's contact shadows for a frame whose camera view has the values
    /// `camera`, on a canvas of `canvas` pixels, or `None` while they draw nothing.
    pub fn contact(&self, camera: Option<&ViewFrame>, canvas: (u32, u32)) -> Option<Contact> {
        let distance = self.contact_reach()?;
        let (_, inverse) = self.camera_projection(canvas)?;
        // The camera's view-projection matrix for positions relative to it is its projection after
        // its turn, so the inverse projection leaves the turn, which takes the direction toward
        // the light into view space.
        let turn = multiply(&inverse, &camera?.uniform.view_proj);
        let [x, y, z, _] = self.lighting.sun_direction;
        let toward = [-x, -y, -z];
        let view: [f32; 3] =
            std::array::from_fn(|row| (0..3).map(|k| turn[k * 4 + row] * toward[k]).sum());
        let length = view.iter().map(|c| c * c).sum::<f32>().sqrt();
        (length > 0.0).then(|| Contact {
            to_light: view.map(|c| c / length),
            distance,
            steps: self.ao.contact_steps,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_split_into_slices_and_steps_as_three_js_splits_them() {
        let split = |samples| {
            Ao {
                samples,
                ..Ao::default()
            }
            .slices_and_steps()
        };
        assert_eq!(split(16), (3, 6));
        assert_eq!(split(8), (3, 3));
        assert_eq!(split(32), (5, 7));
        assert_eq!(split(0), (3, 1));
    }

    #[test]
    fn the_corner_is_the_render_size_times_the_scale_rounded_up() {
        let canvas = (320, 181);
        assert_eq!(corner(canvas, RenderScale::FULL, 0.5), (160, 91));
        assert_eq!(corner(canvas, RenderScale::FULL, 0.25), (80, 46));
        let half = RenderScale::from_thousandths(500);
        assert_eq!(corner(canvas, half, 0.5), (80, 46));
        // The corner always fits the targets of half the canvas's size.
        let extent = SIZE.extent(canvas);
        for thousandths in [250, 500, 750, 1000] {
            let drawn = corner(canvas, RenderScale::from_thousandths(thousandths), 0.5);
            assert!(drawn.0 <= extent.0 && drawn.1 <= extent.1);
        }
        let values = frame_values(Some(Ao::default()), canvas, RenderScale::FULL, 0.5);
        assert_eq!(values, [1.0, 181.0, 0.5, 91.0 / 181.0]);
    }

    #[test]
    fn a_new_scale_uploads_new_settings_and_makes_no_object() {
        let ids = AoIds {
            buffer: 1,
            first_group: 2,
            blank: 3,
        };
        let mut pass = AoPass::new(ids, 4);
        let mut pipelines = PipelineCache::default();
        pass.request_pipelines(&mut pipelines);
        let mut list = DrawList::with_capacity(4096);
        let mut arena = UploadArena::default();
        let sources = [[7, 7, 7], [8, 8, 8], [8, 9, 8]];
        let lens = (Mat4::default(), Mat4::default());
        let mut frame = |pass: &mut AoPass, list: &mut DrawList, scale, ao_scale| {
            list.clear();
            arena.begin_frame().unwrap();
            pass.prepare(
                list,
                &mut arena,
                Some(Ao::default()),
                None,
                lens,
                (320, 180),
                scale,
                ao_scale,
                &sources,
                None,
                false,
            )
            .unwrap();
        };
        frame(&mut pass, &mut list, RenderScale::FULL, 0.5);
        let ops: Vec<_> = null3d_gpu::drawlist::decode(list.words())
            .map(|c| c.unwrap().op)
            .collect();
        assert_eq!(
            ops.iter().filter(|&&op| op == Op::CreateBindGroup).count(),
            STEPS
        );
        frame(&mut pass, &mut list, RenderScale::FULL, 0.5);
        assert!(list.is_empty(), "nothing changed, so nothing records");
        for (scale, ao_scale) in [
            (RenderScale::from_thousandths(700), 0.5),
            (RenderScale::FULL, 0.25),
        ] {
            frame(&mut pass, &mut list, scale, ao_scale);
            let ops: Vec<_> = null3d_gpu::drawlist::decode(list.words())
                .map(|c| c.unwrap().op)
                .collect();
            assert_eq!(
                ops,
                [Op::WriteBuffer],
                "a new scale only uploads the settings"
            );
        }
    }

    #[test]
    fn the_shader_lays_out_the_block_as_the_core_writes_it() {
        let source = include_str!("../../null3d-shaders/wgsl/ao.wgsl");
        let fields = [
            "projection: mat4x4f,",
            "inverse_projection: mat4x4f,",
            "corners: vec4f,",
            "extents: vec4f,",
            "horizon: vec4f,",
            "shape: vec4f,",
            "denoise: vec4f,",
            "contact: vec4f,",
            "march: vec4f,",
        ];
        let mut at = 0;
        for field in fields {
            let found = source[at..].find(field).map(|k| k + at);
            assert!(found.is_some(), "ao.wgsl lacks {field} in order");
            at = found.unwrap();
        }
        assert_eq!(BLOCK_BYTES, 240);
    }
}
