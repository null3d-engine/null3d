//! Motion blur: the streaks that things leave on film while a camera's shutter is open. The render
//! graph's motion blur passes run after depth of field and before bloom (see
//! [`crate::frame_graph`]), on linear HDR color, so a bright light draws a bright streak and bloom
//! glows from it:
//!
//! 1. The setup step writes each pixel's streak at the render size: how far its surface moves across
//!    the image while the shutter is open. The camera's part comes from the pixel's depth, and the
//!    surface's own from the motion target (see [`crate::motion`]).
//! 2. Two steps keep two streaks of each tile of the image: the longest, and the one that reaches
//!    farthest across it. A third step joins them with those of the tile's neighbors.
//! 3. The gather takes pairs of taps along the two directions into a target that bloom and the final
//!    pass read. Its weights follow the order in depth, so a moving surface spreads over what lies
//!    behind it, and a still surface in front keeps its edge.
//!
//! The shutter stays open for a fixed time, a share of 1/60 of a second. A frame that took longer
//! shows more motion, so the shutter sees a smaller share of it, and a streak has one length at every
//! frame rate. A frame that moved the sketch's clock by no time draws no streak.
//!
//! [`BlurHistory`] keeps what the camera saw in the frame before. It tells a cut from a move: a
//! camera that jumped, turned around at once or changed its lens in one frame draws that frame with
//! no blur, and so do another camera and a canvas of another shape. An object that jumped has no
//! streak of its own: the motion pass finds it by [`MotionBlurFrame::jump`].
//!
//! The steps' settings live in one uniform buffer, a block per step, which each frame uploads. The
//! still-camera accumulation's comparison leaves out the values that follow the frame's time.

use null3d_core::handle::Handle;
use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::{
    DrawList, Op, format, layout as bind_layout, resource_kind, state_flags, template,
};
use null3d_gpu::pass_role::PassRole;

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::frame::{RecordError, SceneSettings, UploadArena, create_shared_objects};
use crate::frame_graph::{Declare, Planned, SCENE_DEPTH};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::motion::{IDENTITY, JumpTest};
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::scope;
use crate::taa::{self, LastView};
use crate::triangle_pass::draw_triangle;
use crate::view::MAX_VIEWS;

/// The steps' passes, in order.
pub(crate) const PASSES: [&str; STEPS] = [
    "MotionBlurSetup",
    "MotionBlurLongest",
    "MotionBlurTiles",
    "MotionBlurSpread",
    "MotionBlurGather",
];
/// The target that each step creates.
pub(crate) const TARGETS: [&str; STEPS] = [
    "motionBlurStreaks",
    "motionBlurLongest",
    "motionBlurTiles",
    "motionBlurSpread",
    COLOR,
];
/// The gather's target, which the chain after it reads in place of the color before it.
pub(crate) const COLOR: &str = "motionBlurColor";

/// The steps: the setup, the two that keep the longest streaks, the spread and the gather.
pub(crate) const STEPS: usize = 5;

/// The format of every target: streaks with a distance, and HDR color.
pub(crate) const FORMAT: u32 = format::RGBA16_FLOAT;

/// The taps of the gather that the quality setting takes, from the lightest.
pub const SAMPLE_COUNTS: [u32; 4] = [6, 10, 16, 24];

/// The time that a shutter of 1 stays open, in seconds.
const EXPOSURE_SECONDS: f32 = 1.0 / 60.0;

/// The shortest frame step that a streak follows, in seconds: a shorter step says too little about
/// how fast things move.
const SHORTEST_STEP: f32 = 0.001;

/// The halvings from the render size to the first reducing step's target.
const FIRST_HALVINGS: u8 = 3;

/// The halvings from the render size to the tiles, at the fewest and the most.
const TILE_HALVINGS: std::ops::RangeInclusive<u8> = 4..=8;

/// An object whose origin crosses this many image heights of the view per 1/60 of a second jumped.
const JUMP_HEIGHTS: f32 = 0.25;

/// A camera that moves faster than this, in meters per second, and [`CUT_GROWTH`] times as fast as
/// in the frame before, jumped.
const CUT_SPEED: f32 = 60.0;
/// The same for its turn, in radians per second.
const CUT_TURN: f32 = 20.0;
const CUT_GROWTH: f32 = 6.0;
/// The largest change of the lens in one frame that is a zoom, as a ratio of its magnification.
const CUT_ZOOM: f32 = 1.2;
/// The largest change of the image's shape in one frame that leaves no visible streak, as a share.
const CUT_ASPECT: f32 = 1e-3;

/// Bytes between two steps' blocks in the uniform buffer, a multiple of the offset alignment that
/// bind groups need for a buffer range.
const BLOCK: usize = 256;

/// Bytes of the uniform buffer: a block for each step.
const BUFFER_BYTES: usize = STEPS * BLOCK;

/// How motion blur looks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MotionBlur {
    /// The share of 1/60 of a second that the shutter stays open.
    pub shutter: f32,
    /// The longest streak, as a share of the image's height.
    pub max_blur: f32,
}

impl Default for MotionBlur {
    fn default() -> Self {
        Self {
            shutter: 0.5,
            max_blur: 0.05,
        }
    }
}

/// What a frame's motion blur draws with: the settings, the samples of the gather, the inverse of the
/// camera's projection, its move since the frame before, and the share of the frame's motion that
/// the shutter sees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MotionBlurFrame {
    pub blur: MotionBlur,
    pub samples: u32,
    pub inverse_projection: Mat4,
    /// The matrix from this frame's clip space to the last frame's.
    pub reproject: Mat4,
    /// The share of the motion since the last frame that the shutter sees, or 0 for no blur.
    pub open: f32,
    /// The motion pass's test for objects that jumped, which have no streak of their own.
    pub jump: JumpTest,
    /// The halvings from the render size to the tiles.
    pub(crate) halvings: u8,
}

/// The halvings from the render size to the tiles for a canvas of `height` pixels, whose streaks are
/// at most `max_blur` of it: a tile is at least as wide as a streak reaches each way, so a tile's
/// neighbors hold every surface whose streak can cross it.
pub(crate) fn tile_halvings(max_blur: f32, height: u32) -> u8 {
    let reach = 0.5 * max_blur * height as f32;
    TILE_HALVINGS
        .into_iter()
        .find(|&halvings| (1u32 << halvings) as f32 >= reach)
        .unwrap_or(*TILE_HALVINGS.end())
}

/// The size of the target of step `step`, for tiles of `halvings` halvings.
pub(crate) const fn target_size(step: usize, halvings: u8) -> Size {
    match step {
        0 | 4 => Size::Full,
        1 => Size::Halved(FIRST_HALVINGS),
        _ => Size::Halved(halvings),
    }
}

/// The camera of a frame, as motion blur's cut test sees it.
#[derive(Clone, Copy, Debug)]
struct Seen {
    camera: Handle,
    view: LastView,
    /// The direction that the camera looks in.
    ahead: [f32; 3],
    /// The projection's scales from side to side and from top to bottom. A zoom changes both, and a
    /// new shape of the image their ratio.
    lens: [f32; 2],
}

/// What the camera saw in the frame before, and how fast it moved, which gives each frame the
/// camera's part of its streaks and tells a cut from a move.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct BlurHistory {
    last: Option<Seen>,
    /// Meters and radians per second in the frame before.
    rates: [f32; 2],
}

impl BlurHistory {
    /// The matrix from the clip space of a frame to that of the frame before it, or `None` when no
    /// streak can follow the camera between them: at the first frame, over a cut, for another
    /// camera or another shape of the image, and in a frame that took no time. `camera` draws the
    /// frame with `view_proj` from `at` in the world, looks along `ahead` with a projection whose
    /// scales from side to side and from top to bottom are `lens`, and `seconds` passed since the
    /// frame before.
    pub(crate) fn advance(
        &mut self,
        camera: Handle,
        view_proj: &Mat4,
        at: [f64; 3],
        ahead: [f32; 3],
        lens: [f32; 2],
        seconds: f32,
    ) -> Option<Mat4> {
        let seen = Seen {
            camera,
            view: LastView {
                view_proj: *view_proj,
                at,
            },
            ahead,
            lens,
        };
        let last = self.last.replace(seen)?;
        if camera != last.camera {
            // The speeds of one camera say nothing about another's.
            self.rates = [0.0; 2];
            return None;
        }
        if seconds <= 0.0 {
            return None;
        }
        let step = seconds.max(SHORTEST_STEP);
        let moved = (0..3)
            .map(|k| (at[k] - last.view.at[k]).powi(2))
            .sum::<f64>()
            .sqrt() as f32;
        let turned = {
            let (a, b) = (last.ahead, ahead);
            let cross = [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ];
            let along = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            // Both directions are 1 long, so the squares cannot overflow.
            let across = cross.iter().map(|c| c * c).sum::<f32>().sqrt();
            across.atan2(along)
        };
        let rates = [moved / step, turned / step];
        let before = std::mem::replace(&mut self.rates, rates);
        let floors = [CUT_SPEED, CUT_TURN];
        let jumped = (0..2).any(|k| rates[k] > floors[k].max(before[k] * CUT_GROWTH));
        if jumped {
            // A jump's own speed would hide a second jump in the next frame.
            self.rates = [0, 1].map(|k| rates[k].min(floors[k]));
        }
        let zoom = lens[1] / last.lens[1];
        let widened = lens[0] / last.lens[0] / zoom;
        let reshaped = (widened - 1.0).abs() > CUT_ASPECT;
        if jumped || reshaped || !(1.0 / CUT_ZOOM..=CUT_ZOOM).contains(&zoom) {
            return None;
        }
        taa::reprojection(view_proj, at, &last.view)
    }

    /// Forgets the frame before, so the next frame draws no blur.
    pub(crate) fn forget(&mut self) {
        *self = Self::default();
    }
}

/// The share of the motion since the frame before that a shutter open for `shutter` of 1/60 of a
/// second sees, when the frame took `seconds`.
pub(crate) fn open_share(shutter: f32, seconds: f32) -> f32 {
    if seconds <= 0.0 {
        return 0.0;
    }
    shutter.max(0.0) * EXPOSURE_SECONDS / seconds.max(SHORTEST_STEP)
}

impl MotionBlurFrame {
    /// The frame of `blur` with `samples` taps on a canvas of `canvas` pixels, whose step took
    /// `seconds`. `reproject` is the camera's move, or `None` for a frame that draws no streak.
    pub(crate) fn new(
        blur: MotionBlur,
        samples: u32,
        canvas: (u32, u32),
        inverse_projection: Mat4,
        reproject: Option<Mat4>,
        seconds: f32,
    ) -> Self {
        Self {
            blur,
            samples,
            inverse_projection,
            reproject: reproject.unwrap_or(IDENTITY),
            open: reproject.map_or(0.0, |_| open_share(blur.shutter, seconds)),
            // The view's own measure counts from the image's middle to its edge as 1.
            jump: JumpTest {
                limit: 2.0 * JUMP_HEIGHTS * seconds.max(0.0) / EXPOSURE_SECONDS,
                aspect: canvas.0 as f32 / canvas.1.max(1) as f32,
            },
            halvings: tile_halvings(blur.max_blur, canvas.1),
        }
    }
}

/// A step's block, as `motion_blur.wgsl` lays out its `Step` struct. The last vector holds the values
/// that change with every frame's time.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Block {
    render: [f32; 4],
    source: [f32; 4],
    counts: [f32; 4],
    limits: [f32; 4],
    depth: [f32; 4],
    reproject: Mat4,
    shutter: [f32; 4],
}

const _: () = assert!(std::mem::size_of::<Block>() <= BLOCK);

/// The GPU objects of motion blur, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct MotionBlurIds {
    /// The uniform buffer of every step's block.
    pub(crate) buffer: u32,
    /// The linear sampler of every step.
    pub(crate) sampler: u32,
    /// The bind group of each step, from this id on.
    pub(crate) first_group: u32,
}

impl MotionBlurIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            first_group: ids.groups(STEPS as u32),
        }
    }
}

/// The textures that the steps read: the scene's color and depth, the motion target or a blank
/// texture where the device draws none, and the targets of the steps before the gather.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct MotionBlurSources {
    pub(crate) color: u32,
    pub(crate) depth: u32,
    pub(crate) motion: u32,
    pub(crate) streaks: [u32; STEPS - 1],
}

/// The pipeline of step `step`: one triangle into its target.
const fn pipeline(step: usize, multisampled: bool) -> PipelineKey {
    let template = match step {
        0 if multisampled => template::MOTION_BLUR_SETUP_MS,
        0 => template::MOTION_BLUR_SETUP,
        1 | 2 => template::MOTION_BLUR_LONGEST,
        3 => template::MOTION_BLUR_SPREAD,
        _ => template::MOTION_BLUR_GATHER,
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

/// Motion blur's GPU objects and what they bind.
#[derive(Debug)]
pub(crate) struct MotionBlurPass {
    ids: MotionBlurIds,
    /// True when the scene draws with several samples, so a texel of the motion target averages them.
    averaged: bool,
    /// True when the steps read a multisampled depth.
    multisampled: bool,
    pipelines: [Option<u32>; STEPS],
    created: bool,
    /// The textures that the steps' bind groups read, or `None` before the first group exists.
    bound: Option<MotionBlurSources>,
    /// The drawn corner of the setup's target in the frame that the steps last uploaded for.
    size: (u32, u32),
    /// The areas of the frame's image that the setup leaves out.
    covered: Areas,
}

/// Areas of the canvas: for each its left and top texel, then its width and height. The count says
/// how many of them the frame has.
pub(crate) type Areas = ([[u32; 4]; MAX_VIEWS], usize);

impl MotionBlurPass {
    /// Gives the steps the areas where other views lie over the camera's image in this frame.
    pub(crate) fn cover(&mut self, areas: Areas) {
        self.covered = areas;
    }

    /// Records each step's bind group: the setup reads the motion and the depth, each reducing step
    /// the target before it, and the gather the scene's color, the streaks and the tiles.
    #[optimize(size)]
    fn bind(&self, list: &mut DrawList, sources: MotionBlurSources) -> Result<(), RecordError> {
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
        let sampler = [2, resource_kind::SAMPLER, ids.sampler, 0, 0];
        let mut words = [0u32; 3 + 5 * 5];
        for step in 0..STEPS {
            let (layout, entries): (u32, &[[u32; 5]]) = match step {
                0 => (
                    if self.multisampled {
                        bind_layout::EFFECT_DEPTH_MS
                    } else {
                        bind_layout::EFFECT
                    },
                    &[
                        block(0),
                        texture(1, sources.motion),
                        sampler,
                        texture(3, sources.depth),
                    ],
                ),
                1..=3 => (
                    bind_layout::BLOOM,
                    &[block(step), texture(1, sources.streaks[step - 1]), sampler],
                ),
                _ => (
                    bind_layout::DOF_COMPOSITE,
                    &[
                        block(step),
                        texture(1, sources.color),
                        sampler,
                        texture(3, sources.streaks[0]),
                        texture(4, sources.streaks[3]),
                    ],
                ),
            };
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
}

impl Feature for MotionBlurPass {
    /// The whole uniform buffer.
    const UPLOAD_BYTES: usize = BUFFER_BYTES;
    type Ids = MotionBlurIds;
    type Frame = MotionBlurFrame;
    type Sources = MotionBlurSources;

    fn new(ids: MotionBlurIds, device: StepDevice) -> Self {
        Self {
            ids,
            averaged: device.scene_samples > 1,
            multisampled: device.depth_samples() > 1,
            pipelines: [None; STEPS],
            created: false,
            bound: None,
            size: (1, 1),
            covered: ([[0; 4]; MAX_VIEWS], 0),
        }
    }

    fn frame(_settings: &SceneSettings, view: &StepView<'_>) -> Option<MotionBlurFrame> {
        view.motion_blur
    }

    #[optimize(size)]
    fn sources(textures: &Planned<'_>) -> MotionBlurSources {
        MotionBlurSources {
            color: textures.focused_color(),
            depth: textures.id(SCENE_DEPTH),
            motion: textures.motion(),
            streaks: std::array::from_fn(|step| textures.id(TARGETS[step])),
        }
    }

    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &MotionBlurFrame,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let multisampled = self.multisampled;
        for (step, slot) in self.pipelines.iter_mut().enumerate() {
            slot.get_or_insert_with(|| pipelines.id(pipeline(step, multisampled)));
        }
        pipelines.all_built(self.pipelines.into_iter().flatten(), pipelines_built)
    }

    /// Every frame uploads the blocks, because the shutter's share follows the frame's time.
    #[optimize(size)]
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &MotionBlurFrame,
        sources: MotionBlurSources,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        let size = (input.canvas, input.scale);
        self.size = Size::Full.viewport(input.canvas, input.scale);
        if !self.created {
            create_shared_objects(list, (ids.buffer, BUFFER_BYTES as u32), ids.sampler)?;
            self.created = true;
        }
        let mut staged = [0u8; BUFFER_BYTES];
        let shutter = std::mem::offset_of!(Block, shutter);
        for (step, bytes) in staged.as_chunks_mut::<BLOCK>().0.iter_mut().enumerate() {
            let block = block(step, size, frame, self.averaged);
            bytes[..std::mem::size_of::<Block>()].copy_from_slice(bytes_of(&block));
        }
        let timed = std::array::from_fn::<_, STEPS, _>(|step| {
            let start = step * BLOCK + shutter;
            start..start + std::mem::size_of::<[f32; 4]>()
        });
        let (at, bytes) = arena.push_masked(&staged, &timed)?;
        list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
        if input.textures_made || self.bound != Some(sources) {
            self.bind(list, sources)?;
            self.bound = Some(sources);
        }
        Ok(())
    }

    fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
    }

    fn forget_sources(&mut self) {
        self.bound = None;
    }
}

impl FrameStep for MotionBlurPass {
    const ID: StepId = StepId::MotionBlur;

    /// A longer streak needs wider tiles, whose targets have another size.
    fn layout(frame: &MotionBlurFrame) -> u32 {
        u32::from(frame.halvings)
    }

    /// The setup reads the scene's depth and the motion target, each step after it the target
    /// before it, and the gather the scene's color as the lens leaves it, the streaks and the tiles.
    #[optimize(size)]
    fn declare(frame: &MotionBlurFrame, graph: &mut Declare<'_>) {
        if graph.camera_size().is_none() {
            return;
        }
        for (step, name) in PASSES.into_iter().enumerate() {
            let pass =
                Pass::new(name, PassKind::Fullscreen).size(target_size(step, frame.halvings));
            let pass = match step {
                0 => graph.reads_motion(pass.reads(SCENE_DEPTH)),
                1..=3 => pass.reads(TARGETS[step - 1]),
                _ => pass
                    .reads(graph.focused_color())
                    .reads(TARGETS[0])
                    .reads(TARGETS[3]),
            };
            graph.add(pass.creates(TARGETS[step], Target::color(FORMAT)));
        }
    }

    /// The streaks start from zeros, a still surface in front of everything.
    fn starts_empty(_pass: u8) -> bool {
        true
    }

    /// The setup leaves out the areas where other views lie over the camera's image: its target
    /// starts from zeros, so those views stay as they are, and no streak reaches them.
    #[optimize(size)]
    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        _builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        let step = usize::from(pass);
        let pipeline = self.pipelines[step].expect("the steps ask for their pipelines first");
        let group = self.ids.first_group + u32::from(pass);
        let (mut areas, count) = self.covered;
        if step != 0 || count == 0 {
            return draw_triangle(list, pipeline, group);
        }
        list.push(Op::SetPipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[0, group, 0])?;
        for_each_uncovered(self.size, &mut areas[..count], |area| {
            list.push(Op::SetScissor, &area)?;
            list.push(Op::Draw, &[3, 1, 0, 0])
        })?;
        Ok(())
    }

    fn label(pass: u8) -> (PassRole, u32) {
        (PassRole::MotionBlur, u32::from(pass))
    }

    fn scope(pass: u8) -> u32 {
        scope::of(scope::MOTION_BLUR, u32::from(pass))
    }
}

/// Calls `draw` for rectangles that together cover the image of `size` texels once, apart from the
/// areas `covered`. Each is its left and top texel, then its width and height. It sorts `covered`.
fn for_each_uncovered<E>(
    (width, height): (u32, u32),
    covered: &mut [[u32; 4]],
    mut draw: impl FnMut([u32; 4]) -> Result<(), E>,
) -> Result<(), E> {
    // An insertion sort, as a frame has few views, and the library's sort takes far more code.
    for end in 1..covered.len() {
        for at in (1..=end).rev() {
            if covered[at] >= covered[at - 1] {
                break;
            }
            covered.swap(at, at - 1);
        }
    }
    let mut top = 0;
    while top < height {
        // The band of rows down to the next row where an area starts or ends, so each area covers
        // all of the band's rows or none.
        let bottom = covered
            .iter()
            .flat_map(|&[_, y, _, rows]| [y, y + rows])
            .filter(|&edge| edge > top)
            .fold(height, u32::min);
        let mut left = 0;
        for &[x, y, columns, rows] in covered.iter() {
            if y > top || y + rows <= top {
                continue;
            }
            if x > left {
                draw([left, top, x - left, bottom - top])?;
            }
            left = left.max(x + columns);
        }
        if left < width {
            draw([left, top, width - left, bottom - top])?;
        }
        top = bottom;
    }
    Ok(())
}

/// The block of step `step` for a canvas at a render scale. `averaged` says that a texel
/// of the motion target averages several samples.
#[optimize(size)]
fn block(
    step: usize,
    (canvas, scale): ((u32, u32), RenderScale),
    frame: &MotionBlurFrame,
    averaged: bool,
) -> Block {
    let halvings = frame.halvings;
    let area = |size: Size| {
        let (extent, drawn) = (size.extent(canvas), size.viewport(canvas, scale));
        [
            drawn.0 as f32,
            drawn.1 as f32,
            extent.0 as f32,
            extent.1 as f32,
        ]
    };
    let render = area(Size::Full);
    let source = match step {
        // The gather reads the tiles, and the steps between read the step before them.
        4 => Size::Halved(halvings),
        0 => Size::Full,
        _ => target_size(step - 1, halvings),
    };
    let side = match step {
        1 => 1u32 << FIRST_HALVINGS,
        2 => 1 << (halvings - FIRST_HALVINGS),
        _ => 1,
    };
    Block {
        render,
        source: area(source),
        counts: [
            area(target_size(step, halvings))[3],
            side as f32,
            (1u32 << halvings) as f32,
            (frame.samples / 2) as f32,
        ],
        limits: [
            frame.blur.max_blur.max(0.0) * render[1],
            f32::from(u8::from(averaged)),
            f32::from(u8::from(step == 2)),
            0.0,
        ],
        depth: crate::dof::depth_terms(&frame.inverse_projection),
        reproject: frame.reproject,
        shutter: [frame.open, 0.0, 0.0, 0.0],
    }
}

/// What the sketch and the quality settings ask of motion blur, and what the camera saw.
#[derive(Debug)]
pub(crate) struct MotionBlurSettings {
    /// Its settings while the sketch turns it on.
    asked: Option<MotionBlur>,
    /// The taps of its gather, or 0 for none.
    samples: u32,
    /// What the camera saw in the last recorded frame.
    history: BlurHistory,
}

impl Default for MotionBlurSettings {
    fn default() -> Self {
        Self {
            asked: None,
            samples: SAMPLE_COUNTS[1],
            history: BlurHistory::default(),
        }
    }
}

impl MotionBlurSettings {
    /// Forgets what the camera saw, so the next recorded frame draws no motion blur.
    pub(crate) fn cut(&mut self) {
        self.history.forget();
    }
}

impl SceneSettings {
    /// Motion blur's settings while it draws: while the sketch turns it on, its gather has taps, and
    /// no debug view draws.
    pub fn motion_blur(&self) -> Option<MotionBlur> {
        self.motion_blur
            .asked
            .filter(|_| self.motion_blur.samples > 0 && !self.debug_view.is_debug())
    }

    /// Turns motion blur on with its settings, or off with `None`, from the next recorded frame on.
    pub fn set_motion_blur(&mut self, blur: Option<MotionBlur>) {
        self.motion_blur.asked = blur;
    }

    /// Sets the taps of motion blur's gather, one of [`SAMPLE_COUNTS`] or 0, which
    /// draws none, from the next recorded frame on. A count above 0 changes only the gather's block,
    /// so it makes no GPU object.
    pub fn set_motion_blur_samples(&mut self, samples: u32) {
        self.motion_blur.samples = samples;
    }

    /// What motion blur draws with in this frame of `scene`'s positions of `parity`, for the
    /// camera's view of a canvas of `canvas` pixels, or `None` while it is off or without a camera.
    /// It keeps what the camera sees for the next frame. Call it once per recorded frame, before
    /// the camera's view takes the offset of temporal anti-aliasing.
    pub(crate) fn motion_blur_frame(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
    ) -> Option<MotionBlurFrame> {
        let Some(blur) = self.motion_blur() else {
            self.motion_blur.history.forget();
            return None;
        };
        let (_, inverse_projection) = self.camera_projection(canvas)?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let view = self.views.first()?;
        let (object, _) = view.camera()?;
        let camera = view.transform(scene, parity, aspect)?;
        let seconds = self.clock[1];
        let reproject = self.motion_blur.history.advance(
            object,
            &camera.view_proj,
            camera.cell.absolute(),
            [2, 6, 10].map(|k| -camera.view[k]),
            [camera.projection[0], camera.projection[5]],
            seconds,
        );
        Some(MotionBlurFrame::new(
            blur,
            self.motion_blur.samples,
            canvas,
            inverse_projection,
            reproject,
            seconds,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::perspective_reversed;

    const STEP: f32 = 1.0 / 60.0;
    const CAMERA: Handle = Handle::new(3, 1);

    fn projection() -> Mat4 {
        perspective_reversed(1.0, 16.0 / 9.0, 0.1, 100.0)
    }

    /// A camera at `x` meters along x that looks `turn` radians off its first direction.
    fn see(history: &mut BlurHistory, x: f64, turn: f32, seconds: f32) -> Option<Mat4> {
        let ahead = [turn.sin(), 0.0, -turn.cos()];
        let p = projection();
        history.advance(CAMERA, &p, [x, 0.0, 0.0], ahead, [p[0], p[5]], seconds)
    }

    #[test]
    fn a_streak_has_one_length_at_every_frame_rate_and_a_frame_without_time_has_none() {
        // A thing that moves at one speed moves `speed × seconds` in a frame, and its streak is the
        // share of that which the shutter sees.
        let streak = |seconds: f32| 300.0 * seconds * open_share(0.5, seconds);
        for rate in [24.0, 30.0, 60.0, 144.0, 240.0] {
            assert!((streak(1.0 / rate) - 2.5).abs() < 1e-4, "{rate}");
        }
        assert_eq!(open_share(0.5, 0.0), 0.0, "a paused frame");
        assert_eq!(open_share(0.0, STEP), 0.0, "a closed shutter");
        assert!(open_share(4.0, 1e-9).is_finite());
    }

    #[test]
    fn tiles_are_as_wide_as_a_streak_reaches() {
        assert_eq!(tile_halvings(0.05, 1080), 5);
        assert_eq!(tile_halvings(0.05, 2160), 6);
        assert_eq!(tile_halvings(0.0, 1080), 4, "never finer than the first");
        assert_eq!(tile_halvings(0.2, 20_000), 8, "never coarser than the last");
        for (max_blur, height) in [(0.05, 720), (0.2, 1080), (0.13, 1440)] {
            let tile = (1u32 << tile_halvings(max_blur, height)) as f32;
            assert!(tile >= 0.5 * max_blur * height as f32);
        }
    }

    #[test]
    fn a_camera_that_moves_streaks_and_one_that_jumps_does_not() {
        let mut history = BlurHistory::default();
        assert_eq!(see(&mut history, 0.0, 0.0, STEP), None, "the first frame");
        let still = see(&mut history, 0.0, 0.0, STEP).unwrap();
        assert!(
            still
                .iter()
                .zip(IDENTITY)
                .all(|(a, b)| (a - b).abs() < 1e-5)
        );
        // It speeds up to 100 meters per second over a few frames, as a racing game's does.
        let mut x = 0.0;
        for speed in [20.0, 50.0, 80.0, 100.0] {
            x += f64::from(speed * STEP);
            assert!(see(&mut history, x, 0.0, STEP).is_some(), "{speed}");
        }
        x += f64::from(100.0 * STEP);
        assert!(see(&mut history, x, 0.0, STEP).is_some());
        // It then appears 40 meters away, and drives on from there.
        assert_eq!(see(&mut history, x + 40.0, 0.0, STEP), None, "a cut");
        assert!(see(&mut history, x + 40.5, 0.0, STEP).is_some());
        // A flick of the mouse turns it fast, and a cut turns it around in one frame.
        let mut turn = 0.0;
        for step in [0.05, 0.2, 0.4, 0.3] {
            turn += step;
            assert!(see(&mut history, x + 40.5, turn, STEP).is_some(), "{step}");
        }
        assert!(see(&mut history, x + 40.5, turn, STEP).is_some());
        assert_eq!(see(&mut history, x + 40.5, turn + 1.5, STEP), None);
        // A frame in which no time passes has no streaks, nor has the frame after a cut was told.
        assert_eq!(see(&mut history, x + 40.6, turn + 1.5, 0.0), None);
        assert!(see(&mut history, x + 40.7, turn + 1.5, STEP).is_some());
        history.forget();
        assert_eq!(see(&mut history, x + 40.8, turn + 1.5, STEP), None);
    }

    #[test]
    fn two_cuts_in_a_row_both_draw_no_streak() {
        let mut history = BlurHistory::default();
        see(&mut history, 0.0, 0.0, STEP);
        assert!(see(&mut history, 0.0, 0.0, STEP).is_some());
        assert_eq!(see(&mut history, 40.0, 0.0, STEP), None);
        assert_eq!(see(&mut history, 0.0, 0.0, STEP), None, "a cut back");
        // A camera that keeps the speed that it took in one frame streaks from the next frame on.
        assert!(see(&mut history, 0.0, 0.0, STEP).is_some());
        assert_eq!(see(&mut history, 5.0, 0.0, STEP), None);
        assert!(see(&mut history, 10.0, 0.0, STEP).is_some());
    }

    #[test]
    fn the_setup_draws_each_texel_that_no_other_view_covers_once() {
        let size = (20, 12);
        for areas in [
            vec![[12, 1, 7, 4]],
            vec![[0, 0, 10, 12], [10, 0, 10, 12]],
            vec![[0, 0, 10, 12]],
            // Views that overlap, touch an edge and lie inside another.
            vec![[8, 3, 6, 6], [2, 5, 9, 7], [9, 4, 2, 2], [15, 0, 5, 3]],
        ] {
            let mut drawn = [[0; 20]; 12];
            let mut sorted = areas.clone();
            for_each_uncovered(size, &mut sorted, |[x, y, width, height]| {
                for row in &mut drawn[y as usize..(y + height) as usize] {
                    for texel in &mut row[x as usize..(x + width) as usize] {
                        *texel += 1;
                    }
                }
                Ok::<_, ()>(())
            })
            .unwrap();
            for (y, row) in (0..).zip(&drawn) {
                for (x, &times) in (0..).zip(row) {
                    let covered = areas.iter().any(|&[left, top, width, height]| {
                        (left..left + width).contains(&x) && (top..top + height).contains(&y)
                    });
                    assert_eq!(times, i32::from(!covered), "{x}, {y} of {areas:?}");
                }
            }
        }
    }

    #[test]
    fn a_zoom_streaks_and_a_new_lens_does_not() {
        let mut history = BlurHistory::default();
        let mut zoom = |lens: f32| {
            history
                .advance(
                    CAMERA,
                    &projection(),
                    [0.0; 3],
                    [0.0, 0.0, -1.0],
                    [lens / 2.0, lens],
                    STEP,
                )
                .is_some()
        };
        assert!(!zoom(2.0));
        assert!(zoom(2.1));
        assert!(!zoom(4.0));
        assert!(zoom(3.9));
        assert!(!zoom(2.0));
    }

    #[test]
    fn a_new_shape_of_the_canvas_and_another_camera_close_by_draw_no_streak() {
        let mut history = BlurHistory::default();
        let mut see = |camera: Handle, x: f64, aspect: f32| {
            let p = perspective_reversed(1.0, aspect, 0.1, 100.0);
            history
                .advance(
                    camera,
                    &p,
                    [x, 0.0, 0.0],
                    [0.0, 0.0, -1.0],
                    [p[0], p[5]],
                    STEP,
                )
                .is_some()
        };
        assert!(!see(CAMERA, 0.0, 1.5));
        assert!(see(CAMERA, 0.0, 1.5));
        assert!(!see(CAMERA, 0.0, 1.4), "a narrower canvas");
        assert!(see(CAMERA, 0.0, 1.4));
        let other = Handle::new(CAMERA.slot() + 1, 1);
        assert!(!see(other, 0.1, 1.4), "another camera a short step away");
        assert!(see(other, 0.2, 1.4));
        assert!(!see(CAMERA, 0.2, 1.4), "and back to the first");
    }

    fn frame() -> MotionBlurFrame {
        MotionBlurFrame::new(
            MotionBlur::default(),
            16,
            (1920, 1080),
            IDENTITY,
            Some(IDENTITY),
            STEP,
        )
    }

    #[test]
    fn each_step_reads_the_drawn_corner_of_the_step_before_it() {
        let size = ((1920, 1080), RenderScale::FULL);
        let at = |step| block(step, size, &frame(), true);
        assert_eq!(at(0).render, [1920.0, 1080.0, 1920.0, 1080.0]);
        assert_eq!(at(0).limits, [54.0, 1.0, 0.0, 0.0]);
        assert_eq!(at(0).shutter[0], 0.5);
        // The second reduction alone reads blocks that hold two streaks.
        assert_eq!(
            [1, 2, 3, 4].map(|step| at(step).limits[2]),
            [0.0, 1.0, 0.0, 0.0]
        );
        // The first reduction takes blocks of 8 pixels into 240 by 135 texels, and the second blocks
        // of 4 of those into tiles of 32 pixels.
        assert_eq!(at(1).source, [1920.0, 1080.0, 1920.0, 1080.0]);
        assert_eq!(at(1).counts[..2], [135.0, 8.0]);
        assert_eq!(at(2).source, [240.0, 135.0, 240.0, 135.0]);
        assert_eq!(at(2).counts[..2], [34.0, 4.0]);
        assert_eq!(at(3).source, [60.0, 34.0, 60.0, 34.0]);
        assert_eq!(at(4).source, [60.0, 34.0, 60.0, 34.0]);
        assert_eq!(at(4).counts, [1080.0, 1.0, 32.0, 8.0]);
    }

    #[test]
    fn the_shader_lays_out_the_block_as_the_core_writes_it() {
        let shader = include_str!("../../null3d-shaders/wgsl/motion_blur.wgsl");
        let mut last = 0;
        for field in [
            "render: vec4f,",
            "source: vec4f,",
            "counts: vec4f,",
            "limits: vec4f,",
            "depth: vec4f,",
            "reproject: mat4x4f,",
            "shutter: vec4f,",
        ] {
            let at = shader.find(field).expect(field);
            assert!(at > last, "{field} is out of order");
            last = at;
        }
        assert_eq!(std::mem::size_of::<Block>(), 6 * 16 + 64);
    }

    #[test]
    fn a_moving_camera_only_uploads_the_blocks() {
        let ids = MotionBlurIds {
            buffer: 1,
            sampler: 2,
            first_group: 3,
        };
        let sources = MotionBlurSources {
            color: 10,
            depth: 11,
            motion: 12,
            streaks: [13, 14, 15, 16],
        };
        let record = |pass: &mut MotionBlurPass, frame: MotionBlurFrame| {
            let mut list = DrawList::with_capacity(4096);
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            pass.upload(
                &mut list,
                &mut arena,
                StepInput::drawn((1920, 1080)),
                &frame,
                sources,
            )
            .unwrap();
            // The values that follow the frame's time do not end a still view's rest.
            assert_eq!(arena.volatile().len(), STEPS);
            null3d_gpu::drawlist::decode(list.words())
                .map(|c| c.unwrap())
                .map(|c| (c.op, c.operands.to_vec()))
                .collect::<Vec<_>>()
        };
        for (device, setup) in [
            (StepDevice::webgpu(4), bind_layout::EFFECT_DEPTH_MS),
            (StepDevice::webgl2(4), bind_layout::EFFECT),
        ] {
            let mut pass = MotionBlurPass::new(ids, device);
            let layouts: Vec<u32> = record(&mut pass, frame())
                .into_iter()
                .filter(|(op, _)| *op == Op::CreateBindGroup)
                .map(|(_, operands)| operands[1])
                .collect();
            let [bloom, last] = [bind_layout::BLOOM, bind_layout::DOF_COMPOSITE];
            assert_eq!(layouts, [setup, bloom, bloom, bloom, last]);
            let mut moved = frame();
            moved.reproject[12] = 0.1;
            let ops: Vec<Op> = record(&mut pass, moved)
                .into_iter()
                .map(|(op, _)| op)
                .collect();
            assert_eq!(ops, [Op::WriteBuffer]);
        }
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use super::*;
    use crate::bloom::{BLOOM_DOWN, ChainFrame};
    use crate::capsule::Capsules;
    use crate::dof::{self, DOF_COLOR};
    use crate::frame_graph::test_graph::{
        IDS, dof_frame, frame_graph, operands, set_bloom, set_dof, set_step, steps,
    };
    use crate::frame_graph::{FrameGraph, MOTION_PASS};
    use crate::grading::Grading;
    use crate::motion;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    /// What a frame draws motion blur with, for a canvas 720 pixels high.
    fn blur_frame(max_blur: f32) -> MotionBlurFrame {
        MotionBlurFrame::new(
            MotionBlur {
                max_blur,
                ..MotionBlur::default()
            },
            10,
            (1280, 720),
            motion::IDENTITY,
            Some(motion::IDENTITY),
            1.0 / 60.0,
        )
    }

    #[test]
    fn motion_blur_runs_after_the_lens_and_before_bloom_and_costs_nothing_while_off() {
        let canvas = (1280, 720);
        for (gpu_culling, draws_motion) in [(true, true), (false, true), (false, false)] {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, gpu_culling, false);
            frames.allow_motion(draws_motion, draws_motion);
            set_dof(&mut frames, Some(dof_frame()));
            set_bloom(&mut frames, Some(ChainFrame::default()));
            frames.sync(&[View::default()]);
            let mut list = DrawList::with_capacity(8192);
            let mut pipelines = PipelineCache::default();
            let mut draw = |frames: &mut FrameGraph, frame: u32| -> Vec<String> {
                frames.request_pipelines(&mut pipelines, frame - 1, frame - 1);
                pipelines.create_new(&mut list, frame).unwrap();
                frames.sync(&[View::default()]);
                list.clear();
                frames
                    .prepare(&mut list, canvas, RenderScale::FULL)
                    .unwrap();
                steps(frames).into_iter().flatten().collect()
            };
            draw(&mut frames, 1);
            let without = draw(&mut frames, 2);
            let textures = frames.graph().plan().unwrap().textures().len();
            assert!(!without.iter().any(|name| name.starts_with("Motion")));

            set_step(
                &mut frames,
                |steps| &mut steps.motion_blur,
                Some(blur_frame(0.05)),
            );
            assert_eq!(draw(&mut frames, 3), without, "it waits for its pipelines");
            let names = draw(&mut frames, 4);
            let place = |name: &str| names.iter().position(|n| n == name).unwrap();
            for step in 1..STEPS {
                assert!(place(PASSES[step - 1]) < place(PASSES[step]));
            }
            assert!(place(dof::PASSES[3]) < place(PASSES[0]));
            assert!(place(PASSES[4]) < place(BLOOM_DOWN[0]));
            assert_eq!(frames.color_output(), COLOR);
            assert_eq!(frames.focused_output(), DOF_COLOR);
            // A device that draws no motion target blurs the camera's motion alone.
            assert_eq!(frames.motion_draws(), draws_motion);
            assert_eq!(names.iter().any(|name| name == MOTION_PASS), draws_motion);
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            let mut uploads = DrawList::with_capacity(8192);
            frames
                .upload(
                    &mut uploads,
                    &mut arena,
                    Output::default(),
                    Grading::default(),
                    Capsules::NONE,
                    None,
                    0,
                )
                .unwrap();
            let setup = operands(&uploads, Op::CreateBindGroup)
                .into_iter()
                .find(|group| group[0] == IDS.steps.motion_blur.first_group)
                .unwrap();
            assert_eq!(setup[10] == IDS.motion.blank, !draws_motion, "{setup:?}");

            // A moving camera declares nothing, and a longer streak needs wider tiles.
            let compiles = frames.graph().compiles();
            let mut moved = blur_frame(0.05);
            moved.reproject[12] = 0.1;
            set_step(&mut frames, |steps| &mut steps.motion_blur, Some(moved));
            draw(&mut frames, 5);
            assert_eq!(frames.graph().compiles(), compiles);
            set_step(
                &mut frames,
                |steps| &mut steps.motion_blur,
                Some(blur_frame(0.2)),
            );
            draw(&mut frames, 6);
            assert_eq!(frames.graph().compiles(), compiles + 1);

            set_step(&mut frames, |steps| &mut steps.motion_blur, None);
            assert_eq!(draw(&mut frames, 7), without);
            assert_eq!(frames.graph().plan().unwrap().textures().len(), textures);
        }
    }
}
