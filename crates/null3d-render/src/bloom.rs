//! Bloom: light that spreads from the brightest parts of the scene, through a chain of mip levels,
//! as Call of Duty: Advanced Warfare, Bevy and Filament spread it. The render graph's bloom passes
//! run between the scene passes and the final pass (see [`crate::frame_graph`]):
//!
//! 1. Steps down: the first reads the scene color, limits it to what a 16-bit float holds, keeps
//!    what passes the threshold, and holds back what is brighter than the threshold, so that a sun's
//!    or a moon's disc cannot hold every level past white. It reads every pixel under a tent around
//!    each texel, so the light of one pixel adds the same to the glow wherever it lies. The scene
//!    color holds exposed color (see [`crate::output`]), so the threshold and its soft edge take the
//!    exposure too: a threshold keeps its meaning in color before the exposure. Each later step
//!    takes a 13-tap filter of the level above into a level whose texels are exactly twice as wide.
//!    The last texels of a level reach past the image's edge where they do not fit it, so a level's
//!    width never jumps by a whole texel.
//! 2. Steps up: from the smallest level back to the base, each step reads the level below with a
//!    3x3 tent and blends it over its own level by the level's mix, through premultiplied
//!    blending into the same target. So the base level ends with every level's light in it, each
//!    level holding its share of the glow.
//! 3. The final pass reads the base level once and mixes, adds or screens it into the scene color
//!    before the output transform. It reads a coarse base, whose texels span many pixels, with a
//!    cubic B-spline in four taps, so a small, bright light glows round rather than square.
//!
//! The levels have the canvas's shape and a fixed number of texels on its short side, so the glow
//! keeps its size as a share of the screen at any pixel ratio, render scale or orientation. The
//! reference chain has [`LEVELS`] levels from [`MAX_SIZE`] texels down to 1. Each level takes a
//! share of the glow, its weight, and a frame draws only the levels up to the last one with a
//! weight: the default weights reach the level of 4 texels, a quarter of the short side. The quality
//! setting sets the base. The base is never more than half the canvas's short side, nor more than
//! half the drawn image's when a render scale shrinks it. Its levels may then lie between two of the
//! reference's, so the weights follow the levels' real widths ([`Bloom::shares`]): each reference
//! level's share goes to the two drawn levels around its width, and those finer than the base fold
//! into it.
//!
//! The governor's step halves the base during play with no new GPU object: every level draws into
//! a corner of half its target, and the steps of the last level do not run. A new render scale
//! changes where the first step reads the scene color and, where it shrinks the base, the corners,
//! a texel at a time. The steps' settings live in one uniform buffer, a block of 256 bytes per step
//! and one for the final pass. A frame writes and uploads it only when a setting, the canvas, the
//! render scale or the governor's step changed.
//!
//! WebGPU draws a corner into the first rows of its target. WebGL2 counts rows from the bottom and
//! draws a corner into the last ones, at the top, so its blocks place each corner there.

use null3d_gpu::drawlist::{
    DrawList, Op, layout as bind_layout, resource_kind, state_flags, template,
};
use null3d_gpu::pass_role::PassRole;

use crate::final_pass::BloomInputs;
use crate::frame::{RecordError, SceneSettings, UploadArena, create_shared_objects};
use crate::frame_graph::{Declare, Planned};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::scope;
use crate::triangle_pass::{draw_triangle, set_corner};

/// The pass that steps down into each level.
pub(crate) const BLOOM_DOWN: [&str; LEVELS] = [
    "BloomDown0",
    "BloomDown1",
    "BloomDown2",
    "BloomDown3",
    "BloomDown4",
    "BloomDown5",
    "BloomDown6",
    "BloomDown7",
    "BloomDown8",
    "BloomDown9",
];
/// The pass that steps up into each level.
pub(crate) const BLOOM_UP: [&str; LEVELS] = [
    "BloomUp0", "BloomUp1", "BloomUp2", "BloomUp3", "BloomUp4", "BloomUp5", "BloomUp6", "BloomUp7",
    "BloomUp8", "BloomUp9",
];
/// The target of each level, by its place in the chain.
pub(crate) const BLOOM_LEVELS: [&str; LEVELS] = [
    "bloomLevel0",
    "bloomLevel1",
    "bloomLevel2",
    "bloomLevel3",
    "bloomLevel4",
    "bloomLevel5",
    "bloomLevel6",
    "bloomLevel7",
    "bloomLevel8",
    "bloomLevel9",
];

/// The levels of the reference chain, whose base has [`MAX_SIZE`] texels on the short side and
/// whose last level has 1.
pub const LEVELS: usize = 10;

/// Texels on the short side of the reference chain's base level.
pub const MAX_SIZE: u32 = 512;

/// The fewest texels on the base's short side that the quality settings give it.
pub const MIN_SIZE: u32 = 4;

/// The format of the chain's levels: 16-bit floats, whatever the scene color's format. Each level
/// is written twice, by its step down and its step up, from levels that were written the same way.
/// In the scene color's smaller float format the rounding of those writes adds up, so the glow
/// loses light, most in blue, which has the fewest bits (D-21).
pub(crate) const FORMAT: u32 = null3d_gpu::drawlist::format::RGBA16_FLOAT;

/// The most steps of the chain: a step down into each level, then a step up into each but the
/// last.
pub(crate) const STEPS: usize = 2 * LEVELS - 1;

/// Canvas pixels under a base texel from which the first step reads blocks of four pixels instead of
/// single ones: a texel then still takes enough reads to weigh them evenly.
const BLOCK_SPAN: u32 = 4;

/// The kinds of step that `bloom.wgsl` draws: the first step down, a later step down, a step up.
const MODE_FIRST_DOWN: u32 = 0;
const MODE_DOWN: u32 = 1;
const MODE_UP: u32 = 2;

/// Bytes between two steps' blocks in the uniform buffer: the offset alignment that bind groups
/// need for a buffer range.
const BLOCK: usize = 256;

/// Where the final pass's block starts in the uniform buffer.
pub(crate) const FINAL_OFFSET: u32 = (STEPS * BLOCK) as u32;

/// Bytes of the uniform buffer: every step's block, then the final pass's.
const BUFFER_BYTES: usize = STEPS * BLOCK + std::mem::size_of::<FinalBlock>();

/// Each reference level's share of the glow by default, narrowest first: the shares of Bevy's
/// natural preset over its 8 levels, whose steps up keep 0.72, 0.74, then 0.745 of the light from
/// below. The two widest levels take none, so they do not draw.
pub const DEFAULT_WEIGHTS: [f32; LEVELS] = [
    0.28, 0.1872, 0.1359, 0.1012, 0.0754, 0.0562, 0.0419, 0.1223, 0.0, 0.0,
];

/// How the glow meets the scene color in the final pass.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Blend {
    /// The scene color moves toward the glow by the intensity, from 0 to 1, which keeps the
    /// image's light, as Bevy's default does.
    #[default]
    Mix,
    /// The glow, times the intensity, adds to the scene color, as three.js's bloom adds.
    Add,
    /// The glow, times the intensity, screens the scene color, as pmndrs's SCREEN blend does:
    /// `a + b - min(a * b, 1)`.
    Screen,
}

impl Blend {
    /// The blend of its code: 0 mixes, 1 adds, 2 screens.
    pub fn from_code(code: u32) -> Option<Self> {
        match code {
            0 => Some(Self::Mix),
            1 => Some(Self::Add),
            2 => Some(Self::Screen),
            _ => None,
        }
    }

    /// The code that `final.wgsl` reads.
    const fn code(self) -> f32 {
        match self {
            Self::Mix => 0.0,
            Self::Add => 1.0,
            Self::Screen => 2.0,
        }
    }
}

/// How bloom looks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bloom {
    /// The glow's weight in the blend: its share from 0 to 1 when it mixes, else its factor.
    pub intensity: f32,
    /// The luminance from which a pixel glows, in linear color before the exposure. At 0 every
    /// pixel glows.
    pub threshold: f32,
    /// The width of the threshold's soft edge, in luminance.
    pub knee: f32,
    /// How the glow meets the scene color.
    pub blend: Blend,
    /// Each reference level's share of the glow, narrowest first. They need not sum to 1: the
    /// chain divides them by their sum.
    pub weights: [f32; LEVELS],
}

impl Default for Bloom {
    fn default() -> Self {
        Self {
            intensity: 0.15,
            threshold: 0.0,
            knee: 0.1,
            blend: Blend::Mix,
            weights: DEFAULT_WEIGHTS,
        }
    }
}

impl Bloom {
    /// The settings in exposed color for a frame whose exposure is `exposure`: the threshold and
    /// the width of its soft edge scaled by it, as the scene color is.
    pub fn exposed(self, exposure: f32) -> Bloom {
        Bloom {
            threshold: self.threshold * exposure,
            knee: self.knee * exposure,
            ..self
        }
    }

    /// Each level's share of the glow in a chain of `available` levels whose base has `base` texels
    /// on the short side. A reference level's light keeps its spread: see [`place_level`]. The base
    /// takes the light of the reference levels finer than it, and the last level that of the wider
    /// ones.
    fn shares(&self, base: u32, available: usize) -> [f32; LEVELS] {
        let levels = available.clamp(1, LEVELS);
        let weights = self
            .weights
            .map(|w| if w.is_finite() { w.max(0.0) } else { 0.0 });
        let sum: f32 = weights.iter().sum();
        let mut shares = [0.0; LEVELS];
        if sum <= 0.0 {
            shares[0] = 1.0;
            return shares;
        }
        for (reference, weight) in weights.iter().enumerate() {
            let share = weight / sum;
            let (level, next) = place_level(reference, base, levels);
            shares[level] += share * (1.0 - next);
            shares[(level + 1).min(levels - 1)] += share * next;
        }
        shares
    }

    /// The levels that a frame draws of a chain with these `shares`: those up to the last level with
    /// a share, and at least the base.
    fn drawn_levels(shares: &[f32; LEVELS]) -> usize {
        shares.iter().rposition(|&share| share > 0.0).unwrap_or(0) + 1
    }

    /// The mix of each step up, so that each level holds its share of the glow. A step up into
    /// level `k` keeps `1 - mix` of level `k`'s own light, and the rest comes from the levels below.
    fn mixes(shares: &[f32; LEVELS]) -> [f32; LEVELS] {
        let mut mixes = [0.0; LEVELS];
        let mut rest = 1.0f32;
        for (mix, share) in mixes.iter_mut().zip(shares) {
            *mix = if rest > 1e-6 {
                (1.0 - share / rest).clamp(0.0, 1.0)
            } else {
                0.0
            };
            rest *= *mix;
        }
        mixes
    }
}

/// The levels a chain declares for a base of `size` texels on the short side: the reference
/// chain's, less one for each halving of [`MAX_SIZE`] down to `size`.
pub fn declared_levels(size: u32) -> usize {
    let size = size.clamp(MIN_SIZE, MAX_SIZE);
    LEVELS - (MAX_SIZE / size).ilog2() as usize
}

/// Where reference level `reference` lies among the `levels` levels of a chain whose base has `base`
/// texels on the short side: the last level at least as fine as it, and the share of its light that
/// goes to the next one. The split goes by the squares of the levels' widths, so the light keeps its
/// spread.
fn place_level(reference: usize, base: u32, levels: usize) -> (usize, f32) {
    let last = levels - 1;
    // How many of a level's texels span the short side, and the square of a texel's width there.
    let size = |level: usize| base.max(1) as f32 / (1 << level) as f32;
    let square = |texels: f32| texels.powi(-2);
    let texels = (MAX_SIZE >> reference) as f32;
    let level = (0..levels).rposition(|k| size(k) >= texels).unwrap_or(0);
    let (finer, wider) = (square(size(level)), square(size((level + 1).min(last))));
    let next = if wider > finer {
        ((square(texels) - finer) / (wider - finer)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (level, next)
}

/// The size of level `level` of a chain whose base has `size` texels on the short side.
pub(crate) fn level_size(size: u32, level: usize) -> Size {
    Size::ShortSide {
        texels: size.clamp(MIN_SIZE, MAX_SIZE) as u16,
        halvings: level as u8,
    }
}

/// The chain's base size, which the quality setting sets, and the governor's halvings of it, which
/// draw each level into a corner of its target.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ChainFrame {
    /// Texels on the base's short side, which the quality setting sets.
    pub(crate) size: u32,
    /// The governor's halvings of the base: each draws every level into a corner of half its
    /// target, and drops the last level.
    pub(crate) halvings: u32,
}

/// The two levels of a frame's chain between which a reference level lies. An effect that reads that
/// reference level mixes them, so its glow keeps its width on the screen while the base's size moves
/// with the render scale.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LevelRead {
    /// The finer level and the wider one, or one level twice where the reference level is a drawn one.
    pub(crate) levels: (usize, usize),
    /// The wider level's share of the light.
    pub(crate) next: f32,
    /// The scale and the offset that turn a place on the image, from 0 to 1 with its top row at 0,
    /// into the finer level's texture coordinates.
    pub(crate) map: [f32; 4],
}

impl Default for ChainFrame {
    fn default() -> Self {
        Self {
            size: MAX_SIZE,
            halvings: 0,
        }
    }
}

impl ChainFrame {
    /// What an effect that reads reference level `reference` binds and mixes in a frame of `canvas`
    /// pixels at render scale `scale`, or `None` while the frame's chain for `bloom` does not draw it.
    pub(crate) fn level_read(
        self,
        reference: usize,
        bloom: &Bloom,
        canvas: (u32, u32),
        scale: RenderScale,
        rows_from_bottom: bool,
    ) -> Option<LevelRead> {
        let layout = Layout {
            canvas,
            scale,
            size: self.size,
            halvings: self.halvings,
        };
        let drawn = Bloom::drawn_levels(&layout.shares(bloom));
        let (base, levels) = layout.chain();
        let (level, next) = place_level(reference, base, levels);
        let wider = if next > 0.0 { level + 1 } else { level };
        let [across, down] = layout.share_of(level);
        (wider < drawn).then_some(LevelRead {
            levels: (level, wider),
            next,
            // WebGL2 holds the image's top row last.
            map: if rows_from_bottom {
                [across, -down, 0.0, 1.0]
            } else {
                [across, down, 0.0, 0.0]
            },
        })
    }
}

/// The level that step `step` of a chain of `levels` declared levels draws into, the level it
/// reads (`None` for the scene color), and whether it steps up.
fn chain_step(step: usize, levels: usize) -> (usize, Option<usize>, bool) {
    if step < levels {
        (step, step.checked_sub(1), false)
    } else {
        let level = 2 * levels - 2 - step;
        (level, Some(level + 1), true)
    }
}

/// True when step `step` of a chain of `levels` declared levels draws in a frame that draws
/// `active` levels: the steps down into those levels, and the steps up into each but the last.
pub(crate) fn step_draws(step: usize, levels: usize, active: usize) -> bool {
    let (level, _, up) = chain_step(step, levels);
    if up {
        level + 1 < active
    } else {
        level < active
    }
}

/// One step's block, as `bloom.wgsl` lays out its `Step` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct StepBlock {
    scale: [f32; 4],
    origin: [f32; 4],
    bounds: [f32; 4],
    edges: [f32; 4],
    threshold: f32,
    knee: f32,
    mode: u32,
    mix: f32,
}

const _: () = assert!(std::mem::size_of::<StepBlock>() <= BLOCK);

/// The final pass's block, as `final.wgsl` lays out its `Bloom` struct: the base level's drawn
/// corner in texels, the intensity, and the blend's code.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct FinalBlock {
    glow: [f32; 4],
}

/// The rows before the drawn corner of a texture of `extent` rows whose corner has `corner` rows:
/// none on WebGPU, and the rows below it on WebGL2, which counts rows from the bottom and draws a
/// corner into its top rows.
pub(crate) const fn rows_before(extent: u32, corner: u32, rows_from_bottom: bool) -> u32 {
    if rows_from_bottom { extent - corner } else { 0 }
}

/// A texture's size and the corner that a frame draws into it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Area {
    pub(crate) extent: (u32, u32),
    pub(crate) corner: (u32, u32),
}

/// How a full-screen step reads a source from its target: the source's texture coordinates of each
/// of the target's pixels, the bounds of the source's drawn corner, and the source's size. A pixel's
/// place in the target's corner maps onto the source's corner. WebGL2 counts rows from the bottom
/// (`rows_from_bottom`) and draws a corner into a texture's last rows, so the map starts there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CornerMap {
    /// xy: the source's texture coordinates per pixel of the target. zw: those of the target's
    /// first pixel.
    pub(crate) map: [f32; 4],
    /// The texture coordinates of the centers of the source corner's first and last texels.
    pub(crate) bounds: [f32; 4],
    /// The source's size in texels, then one texel in texture coordinates.
    pub(crate) source: [f32; 4],
}

impl CornerMap {
    /// The area of a texture of `size` for a frame of `canvas` at render scale `scale`.
    pub(crate) fn area(size: Size, canvas: (u32, u32), scale: RenderScale) -> Area {
        Area {
            extent: size.extent(canvas),
            corner: size.viewport(canvas, scale),
        }
    }

    /// The map from `target`'s drawn corner onto `source`'s.
    pub(crate) fn new(source: Area, target: Area, rows_from_bottom: bool) -> Self {
        let ratio = [
            source.corner.0 as f32 / target.corner.0 as f32,
            source.corner.1 as f32 / target.corner.1 as f32,
        ];
        Self::scaled(source, target, ratio, rows_from_bottom)
    }

    /// The map that sets each pixel of `target` over `ratio` texels of `source`, from the image's
    /// top left on. The last pixels may reach past the source's corner, where a read clamps.
    fn scaled(source: Area, target: Area, ratio: [f32; 2], rows_from_bottom: bool) -> Self {
        let (extent, corner) = (source.extent, source.corner);
        let per_pixel = [ratio[0] / extent.0 as f32, ratio[1] / extent.1 as f32];
        let source_rows = rows_before(extent.1, corner.1, rows_from_bottom) as f32;
        // Rows from the bottom hold the image's top row last, so the two last rows line up.
        let first_row = if rows_from_bottom {
            1.0 - target.extent.1 as f32 * per_pixel[1]
        } else {
            0.0
        };
        Self {
            map: [per_pixel[0], per_pixel[1], 0.0, first_row],
            bounds: [
                0.5 / extent.0 as f32,
                (source_rows + 0.5) / extent.1 as f32,
                (corner.0 as f32 - 0.5) / extent.0 as f32,
                (source_rows + corner.1 as f32 - 0.5) / extent.1 as f32,
            ],
            source: [
                extent.0 as f32,
                extent.1 as f32,
                1.0 / extent.0 as f32,
                1.0 / extent.1 as f32,
            ],
        }
    }
}

/// Where the chain's textures and corners lie in one frame.
#[derive(Clone, Copy, Debug)]
struct Layout {
    canvas: (u32, u32),
    scale: RenderScale,
    size: u32,
    halvings: u32,
}

impl Layout {
    /// The most texels on the short side of a drawn base: the setting's, less the governor's
    /// halvings.
    fn largest_base(self) -> u32 {
        let (width, height) = level_size(self.size, 0).extent(self.canvas);
        width.min(height).div_ceil(1 << self.halvings.min(31))
    }

    /// The pixels between two of the first step's reads. A read at a pixel's center takes that
    /// pixel, and one between two pixels takes a block of four. A base texel that spans at least
    /// [`BLOCK_SPAN`] pixels of the canvas reads blocks. The canvas decides, not the render size, so
    /// the reads keep their kind while the render scale moves.
    fn first_step(self) -> u32 {
        let short = self.canvas.0.min(self.canvas.1);
        if short >= BLOCK_SPAN * self.largest_base() {
            2
        } else {
            1
        }
    }

    /// The base's drawn corner. Its texels span at least two of the first step's reads each way, so
    /// that the tent's weights add up evenly: a render scale that leaves fewer pixels shrinks it.
    fn base_corner(self) -> (u32, u32) {
        let short = self.canvas.0.min(self.canvas.1).max(1);
        let (width, height) = self.scene().corner;
        let base = self
            .largest_base()
            .min(width.min(height).div_ceil(2 * self.first_step()))
            .max(1);
        let extent = level_size(self.size, 0).extent(self.canvas);
        let side = |pixels: u32, most: u32| {
            let scaled =
                (u64::from(pixels) * u64::from(base) + u64::from(short) / 2) / u64::from(short);
            (scaled as u32).clamp(1, most)
        };
        (side(self.canvas.0, extent.0), side(self.canvas.1, extent.1))
    }

    /// Each level's share of `bloom`'s glow in this frame.
    fn shares(self, bloom: &Bloom) -> [f32; LEVELS] {
        let (base, levels) = self.chain();
        bloom.shares(base, levels)
    }

    /// The texels on the short side of the base, and the levels that such a base can have: the last
    /// has 1 texel on the short side.
    fn chain(self) -> (u32, usize) {
        let corner = self.base_corner();
        let base = corner.0.min(corner.1);
        let levels = declared_levels(self.size).min(base.next_power_of_two().ilog2() as usize + 1);
        (base, levels)
    }

    /// The area of level `level`: its target, and the corner that the frame draws.
    fn level(self, level: usize) -> Area {
        let halve = |(width, height): (u32, u32)| {
            let by = 1u32 << level.min(31);
            (width.div_ceil(by), height.div_ceil(by))
        };
        Area {
            extent: halve(level_size(self.size, 0).extent(self.canvas)),
            corner: halve(self.base_corner()),
        }
    }

    /// The shares of level `level`'s texture that the image spans, across and down. Each level halves
    /// the base's corner exactly, so the image can end inside a texel.
    fn share_of(self, level: usize) -> [f32; 2] {
        let (corner, extent) = (self.base_corner(), self.level(level).extent);
        let span =
            |texels: u32, of: u32| texels as f32 / (1u32 << level.min(31)) as f32 / of as f32;
        [span(corner.0, extent.0), span(corner.1, extent.1)]
    }

    /// The scene color's area: the canvas, and the corner of the render scale.
    fn scene(self) -> Area {
        CornerMap::area(Size::Full, self.canvas, self.scale)
    }
}

/// The block of step `step` of a chain of `levels` declared levels, for the frame's `layout`, with
/// rows counted from the bottom on WebGL2 (`rows_from_bottom`).
fn step_block(
    step: usize,
    levels: usize,
    bloom: &Bloom,
    mixes: &[f32; LEVELS],
    layout: Layout,
    rows_from_bottom: bool,
) -> StepBlock {
    let (level, source_level, up) = chain_step(step, levels);
    let source = source_level.map_or(layout.scene(), |l| layout.level(l));
    let target = layout.level(level);
    let CornerMap {
        map,
        bounds,
        source: texel,
    } = if source_level.is_none() {
        CornerMap::new(source, target, rows_from_bottom)
    } else {
        // A level's texels are exactly twice as wide as those of the level above it, also where its
        // corner rounds up to whole texels. So the widths follow the base's without a jump.
        let ratio = if up { 0.5 } else { 2.0 };
        CornerMap::scaled(source, target, [ratio; 2], rows_from_bottom)
    };
    // A step down spaces its taps by half a pixel of its target: a source texel where the source
    // has twice the target's size. A step up spaces its tent by a texel of its source.
    let spacing = if up {
        [texel[2], texel[3]]
    } else {
        [0.5 * map[0], 0.5 * map[1]]
    };
    let first = source_level.is_none();
    // A level's last texels hang over the image's edge where its size does not halve evenly, and a
    // read turns back at that edge. The first step's reads clamp at the scene's last pixels, so its
    // edges lie beyond every read.
    let edges = source_level.map_or([-1.0, -1.0, 2.0, 2.0], |level| {
        let [across, down] = layout.share_of(level);
        if rows_from_bottom {
            [0.0, 1.0 - down, across, 1.0]
        } else {
            [0.0, 0.0, across, down]
        }
    });
    StepBlock {
        scale: [map[0], map[1], spacing[0], spacing[1]],
        origin: [
            map[2],
            map[3],
            if first {
                layout.first_step() as f32
            } else {
                0.0
            },
            0.0,
        ],
        bounds,
        edges,
        threshold: if first { bloom.threshold.max(0.0) } else { 0.0 },
        knee: bloom.knee.max(0.0),
        mode: if up {
            MODE_UP
        } else if first {
            MODE_FIRST_DOWN
        } else {
            MODE_DOWN
        },
        mix: if up { mixes[level] } else { 0.0 },
    }
}

/// The most texels on the short side of a base that the final pass reads with a cubic B-spline in
/// four taps, as `final.wgsl` does: Low's base.
const SMOOTH_READ_BASE: u32 = 128;
/// How many canvas rows a row of such a base must span before the final pass reads it with the
/// B-spline, as `final.wgsl` does.
const SMOOTH_READ_TEXEL: f64 = 4.0;

/// The final pass's reads of the base for each pixel: four taps of a B-spline on a coarse base whose
/// rows each span many rows of the canvas, and one linear read otherwise.
fn final_reads(canvas: (u32, u32), base: (u32, u32)) -> f64 {
    let coarse = base.0.min(base.1) <= SMOOTH_READ_BASE;
    if coarse && f64::from(canvas.1) > SMOOTH_READ_TEXEL * f64::from(base.1) {
        4.0
    } else {
        1.0
    }
}

/// Texture reads per pixel of the canvas, counted over every step and the final pass's reads, for
/// `bloom` on a canvas of `canvas` pixels, with a base of `size` texels halved `halvings` times:
/// the measure that D-21 compares methods by. The second number counts the reads of the steps
/// up's blending, which reads each target once.
pub fn texels_per_pixel(bloom: &Bloom, canvas: (u32, u32), size: u32, halvings: u32) -> (f64, f64) {
    let layout = Layout {
        canvas,
        scale: RenderScale::FULL,
        size,
        halvings,
    };
    let active = Bloom::drawn_levels(&layout.shares(bloom));
    let canvas_pixels = f64::from(canvas.0.max(1)) * f64::from(canvas.1.max(1));
    // The first step's tent spans two texels each way, so each canvas pixel falls under four tents.
    let mut reads = 4.0 * canvas_pixels / f64::from(layout.first_step().pow(2));
    let mut blends = 0.0;
    for level in 0..active {
        let (w, h) = layout.level(level).corner;
        let pixels = f64::from(w) * f64::from(h);
        if level > 0 {
            reads += 13.0 * pixels;
        }
        if level + 1 < active {
            reads += 9.0 * pixels;
            blends += pixels;
        }
    }
    let base = layout.level(0).corner;
    (
        reads / canvas_pixels + final_reads(canvas, base),
        blends / canvas_pixels,
    )
}

/// The GPU objects of bloom, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BloomIds {
    /// The uniform buffer of every step's settings and the final pass's.
    pub(crate) buffer: u32,
    /// The linear sampler that every step and the final pass read with.
    pub(crate) sampler: u32,
    /// The bind group of each step, from this id on.
    pub(crate) first_group: u32,
}

impl BloomIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            first_group: ids.groups(STEPS as u32),
        }
    }
}

/// The pipeline of the steps: one triangle into a target of bloom's format. The steps up blend
/// over their target, premultiplied by the step's mix.
const fn pipeline(format: u32, blend: bool) -> PipelineKey {
    PipelineKey {
        template: template::BLOOM,
        permutation: 0,
        vertex_format: 0,
        color_format: format,
        depth_format: null3d_gpu::drawlist::format::NONE,
        samples: 1,
        state: if blend {
            state_flags::CULL_NONE | state_flags::BLEND_NORMAL
        } else {
            state_flags::CULL_NONE
        },
        bias: DepthBias::NONE,
    }
}

/// What a frame draws bloom with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct BloomFrame {
    /// The settings in exposed color (see [`Bloom::exposed`]), as the steps compare exposed color.
    pub(crate) bloom: Bloom,
    pub(crate) chain: ChainFrame,
}

/// The textures that bloom's steps read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BloomSources {
    /// The color that the first step reads.
    color: u32,
    /// Each declared level's target, and 0 for the others.
    levels: [u32; LEVELS],
}

impl BloomSources {
    /// The texture that step `step` of a chain of `levels` declared levels reads.
    pub(crate) fn of(&self, step: usize, levels: usize) -> u32 {
        chain_step(step, levels)
            .1
            .map_or(self.color, |level| self.levels[level])
    }
}

/// What a frame's settings depend on. The frame writes them again only when one changes.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Staged {
    canvas: (u32, u32),
    scale: RenderScale,
    frame: BloomFrame,
}

/// Bloom's GPU objects, its settings and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct BloomPass {
    ids: BloomIds,
    /// True on WebGL2, which counts rows from the bottom.
    rows_from_bottom: bool,
    /// The levels declared for the staged settings, which the base's size sets.
    levels: usize,
    /// The pipelines of the steps down and of the steps up.
    pipelines: Option<(u32, u32)>,
    created: bool,
    /// The uniform buffer's contents, and the inputs they were written for, which the GPU holds.
    staged: [u8; BUFFER_BYTES],
    staged_for: Option<Staged>,
    /// The levels that the frame draws.
    active: usize,
    /// The corner that each step draws into.
    corners: [(u32, u32); STEPS],
    /// The texture that each step's bind group reads, or 0 before the group exists.
    bound: [u32; STEPS],
    /// The base level's texture, which the final pass reads.
    base: u32,
}

impl BloomPass {
    /// The steps declared: a step down into each level, then a step up into each but the last.
    fn steps(&self) -> usize {
        2 * self.levels - 1
    }

    /// What the final pass reads of the chain that the frame uploaded.
    pub(crate) fn final_inputs(&self) -> BloomInputs {
        BloomInputs {
            buffer: self.ids.buffer,
            sampler: self.ids.sampler,
            base: self.base,
        }
    }

    /// Writes every block of the uniform buffer into the staging copy, and notes the levels that
    /// draw and each step's corner.
    fn stage(&mut self, inputs: Staged) {
        let Staged {
            canvas,
            scale,
            frame: BloomFrame { bloom, chain },
        } = inputs;
        self.levels = declared_levels(chain.size);
        let layout = Layout {
            canvas,
            scale,
            size: chain.size,
            halvings: chain.halvings,
        };
        let shares = layout.shares(&bloom);
        self.active = Bloom::drawn_levels(&shares).min(self.levels);
        let mixes = Bloom::mixes(&shares);
        for step in 0..self.steps() {
            let block = step_block(
                step,
                self.levels,
                &bloom,
                &mixes,
                layout,
                self.rows_from_bottom,
            );
            self.staged[step * BLOCK..][..std::mem::size_of::<StepBlock>()]
                .copy_from_slice(bytes_of(&block));
            self.corners[step] = layout.level(chain_step(step, self.levels).0).corner;
        }
        let corner = layout.level(0).corner;
        let intensity = match bloom.blend {
            Blend::Mix => bloom.intensity.clamp(0.0, 1.0),
            Blend::Add | Blend::Screen => bloom.intensity.max(0.0),
        };
        let block = FinalBlock {
            glow: [
                corner.0 as f32,
                corner.1 as f32,
                intensity,
                bloom.blend.code(),
            ],
        };
        self.staged[FINAL_OFFSET as usize..].copy_from_slice(bytes_of(&block));
    }
}

impl Feature for BloomPass {
    /// The whole uniform buffer.
    const UPLOAD_BYTES: usize = BUFFER_BYTES;
    type Ids = BloomIds;
    type Frame = BloomFrame;
    type Sources = BloomSources;

    fn new(ids: BloomIds, device: StepDevice) -> Self {
        Self {
            ids,
            rows_from_bottom: device.rows_from_bottom(),
            levels: LEVELS,
            pipelines: None,
            created: false,
            staged: [0; BUFFER_BYTES],
            staged_for: None,
            active: 0,
            corners: [(1, 1); STEPS],
            bound: [0; STEPS],
            base: 0,
        }
    }

    #[optimize(size)]
    fn frame(settings: &SceneSettings, _view: &StepView<'_>) -> Option<BloomFrame> {
        let exposure = settings.drawn_output().exposure;
        Some(BloomFrame {
            bloom: settings.bloom()?.exposed(exposure),
            chain: settings.bloom_chain(),
        })
    }

    #[optimize(size)]
    fn sources(textures: &Planned<'_>) -> BloomSources {
        BloomSources {
            color: textures.glow_color(),
            levels: BLOOM_LEVELS.map(|name| textures.find(name).unwrap_or(0)),
        }
    }

    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &BloomFrame,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let (down, up) = *self.pipelines.get_or_insert_with(|| {
            (
                pipelines.id(pipeline(FORMAT, false)),
                pipelines.id(pipeline(FORMAT, true)),
            )
        });
        pipelines.all_built([down, up].into_iter(), pipelines_built)
    }

    /// The settings upload only when an input changed, and a step binds only when its texture did.
    #[optimize(size)]
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        frame: &BloomFrame,
        sources: BloomSources,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            create_shared_objects(list, (ids.buffer, BUFFER_BYTES as u32), ids.sampler)?;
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
        for step in 0..self.steps() {
            let source = sources.of(step, self.levels);
            if input.textures_made || self.bound[step] != source {
                list.push(
                    Op::CreateBindGroup,
                    &[
                        ids.first_group + step as u32,
                        bind_layout::BLOOM,
                        3,
                        0,
                        resource_kind::BUFFER,
                        ids.buffer,
                        (step * BLOCK) as u32,
                        std::mem::size_of::<StepBlock>() as u32,
                        1,
                        resource_kind::TEXTURE,
                        source,
                        0,
                        0,
                        2,
                        resource_kind::SAMPLER,
                        ids.sampler,
                        0,
                        0,
                    ],
                )?;
                self.bound[step] = source;
            }
        }
        self.base = sources.levels[0];
        Ok(())
    }

    fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.staged_for = None;
    }

    fn forget_sources(&mut self) {
        self.bound = [0; STEPS];
    }
}

impl FrameStep for BloomPass {
    const ID: StepId = StepId::Bloom;

    /// A new base size makes the levels' targets again. The governor's halvings change only what the
    /// frames draw.
    fn layout(frame: &BloomFrame) -> u32 {
        frame.chain.size
    }

    /// A step down into each level, the first from the scene's color and each later one from the
    /// level above as the steps before it leave it. Then a step up into each level but the last,
    /// which reads the level below and blends into its own.
    #[optimize(size)]
    fn declare(frame: &BloomFrame, graph: &mut Declare<'_>) {
        let size = frame.chain.size;
        let levels = declared_levels(size);
        for step in 0..2 * levels - 1 {
            let (level, source, up) = chain_step(step, levels);
            let target = BLOOM_LEVELS[level];
            let name = if up { BLOOM_UP } else { BLOOM_DOWN }[level];
            let pass = Pass::new(name, PassKind::Fullscreen).size(level_size(size, level));
            let pass = if up {
                pass.reads(BLOOM_LEVELS[level + 1]).writes(target)
            } else {
                let pass = pass.creates(target, Target::color(FORMAT));
                match source {
                    Some(source) => pass.reads_so_far(BLOOM_LEVELS[source]),
                    None => pass.reads(graph.glow_color()),
                }
            };
            graph.add(pass);
        }
    }

    /// Draws one triangle over the step's corner.
    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        _builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        let step = usize::from(pass);
        let (down, up) = self
            .pipelines
            .expect("bloom asks for its pipelines before it records");
        let steps_up = chain_step(step, self.levels).2;
        set_corner(list, self.corners[step])?;
        draw_triangle(
            list,
            if steps_up { up } else { down },
            self.ids.first_group + u32::from(pass),
        )
    }

    /// False for a step that the frame drops, as the governor's halving drops the last level.
    fn draws(&self, pass: u8) -> bool {
        step_draws(usize::from(pass), self.levels, self.active)
    }

    fn label(pass: u8) -> (PassRole, u32) {
        (PassRole::Bloom, u32::from(pass))
    }

    fn scope(pass: u8) -> u32 {
        scope::of(scope::BLOOM, u32::from(pass))
    }
}

/// A block's bytes: blocks are `repr(C)` and made of 4-byte fields only. Ambient occlusion's
/// block reads the same way.
pub(crate) fn bytes_of<T: Copy>(block: &T) -> &[u8] {
    // SAFETY: callers pass `repr(C)` blocks of 4-byte fields, which have no padding, so every
    // byte is initialized.
    unsafe {
        std::slice::from_raw_parts((block as *const T).cast::<u8>(), std::mem::size_of::<T>())
    }
}

/// What the sketch and the quality settings ask of bloom.
#[derive(Debug, Default)]
pub(crate) struct BloomSettings {
    /// Its settings while the sketch turns it on.
    asked: Option<Bloom>,
    /// The size of its base and the governor's halvings of it.
    chain: ChainFrame,
}

impl SceneSettings {
    /// Bloom's settings while it is on, and `None` while it is off or a debug view draws, whose
    /// colors reach the canvas as its shader writes them.
    pub fn bloom(&self) -> Option<Bloom> {
        self.bloom.asked.filter(|_| !self.debug_view.is_debug())
    }

    /// Turns bloom on with its settings, or off with `None`, from the next recorded frame on.
    pub fn set_bloom(&mut self, bloom: Option<Bloom>) {
        self.bloom.asked = bloom;
    }

    /// The size of bloom's base and the governor's halvings of it.
    pub(crate) fn bloom_chain(&self) -> ChainFrame {
        self.bloom.chain
    }

    /// Gives bloom's chain a base of `size` texels on the canvas's short side, a power of two from
    /// [`MIN_SIZE`] to [`MAX_SIZE`], halved `halvings` times during play, from the next recorded
    /// frame on. A new size makes the chain's targets again; the halvings make no GPU object.
    /// Either way the glow keeps its size.
    pub fn set_bloom_chain(&mut self, size: u32, halvings: u32) {
        let size = size.clamp(MIN_SIZE, MAX_SIZE);
        self.bloom.chain = ChainFrame {
            size: 1 << size.ilog2(),
            halvings: halvings.min(LEVELS as u32 - 1),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The layout of a frame of `canvas` pixels at `thousandths` of its scale.
    fn layout(canvas: (u32, u32), thousandths: u32, size: u32, halvings: u32) -> Layout {
        Layout {
            canvas,
            scale: RenderScale::from_thousandths(thousandths),
            size,
            halvings,
        }
    }

    /// The square of the glow's width as a share of the image's short side, less what its narrowest
    /// part adds: the levels' squared widths, weighed by their shares.
    fn spread(shares: &[f32; LEVELS], base: u32) -> f32 {
        let level = |k: usize| shares[k] * (base as f32 / (1 << k) as f32).powi(-2);
        (0..LEVELS).map(level).sum()
    }

    #[test]
    fn the_mixes_give_each_level_its_share() {
        let bloom = Bloom {
            weights: [1.0, 1.0, 2.0, 0.0, 0.0, 0.0, 0.0, 4.0, 0.0, 0.0],
            ..Bloom::default()
        };
        let shares = bloom.shares(512, LEVELS);
        assert_eq!(shares[..8], [0.125, 0.125, 0.25, 0.0, 0.0, 0.0, 0.0, 0.5]);
        assert_eq!(Bloom::drawn_levels(&shares), 8);
        let mixes = Bloom::mixes(&shares);
        let mut rest = 1.0;
        for (level, share) in shares.iter().enumerate().take(8) {
            assert!((rest * (1.0 - mixes[level]) - share).abs() < 1e-6);
            rest *= mixes[level];
        }
        // A base two levels smaller holds the three narrowest levels' light.
        let folded = bloom.shares(128, LEVELS - 2);
        assert_eq!(folded[..6], [0.5, 0.0, 0.0, 0.0, 0.0, 0.5]);
        // The widest levels draw only with a weight.
        let wide = Bloom {
            weights: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            ..bloom
        };
        assert_eq!(Bloom::drawn_levels(&wide.shares(512, LEVELS)), LEVELS);
        assert_eq!(Bloom::drawn_levels(&wide.shares(64, 4)), 4);
        // Weights of 0 put all the light in the base.
        let none = Bloom {
            weights: [0.0; LEVELS],
            ..Bloom::default()
        };
        assert_eq!(Bloom::mixes(&none.shares(512, LEVELS))[0], 0.0);
    }

    #[test]
    fn the_glow_keeps_its_width_at_any_height() {
        // Weights without the levels finer than the smallest base here, which fold into it.
        let bloom = Bloom {
            weights: [0.0, 0.0, 0.2, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
            ..Bloom::default()
        };
        let reference = spread(&bloom.shares(512, LEVELS), 512);
        for short in [300, 540, 720, 900, 1000, 1080, 1440, 2160] {
            let at = layout((short * 16 / 9, short), 1000, 512, 0);
            let base = at.base_corner().1;
            let shares = at.shares(&bloom);
            assert!((shares.iter().sum::<f32>() - 1.0).abs() < 1e-5);
            let width = spread(&shares, base);
            assert!((width / reference - 1.0).abs() < 1e-3, "{short}: {width}");
        }
    }

    #[test]
    fn the_glow_changes_smoothly_as_the_render_scale_moves() {
        let bloom = Bloom::default();
        for (canvas, size, halvings) in [
            ((1600, 900), 512, 0),
            ((1920, 1080), 512, 0),
            ((2560, 1440), 512, 0),
            ((3840, 2160), 512, 0),
            ((1920, 1080), 512, 1),
            ((540, 932), 64, 0),
        ] {
            let whole = layout(canvas, 1000, size, halvings);
            let (mut corner, mut shares) = (whole.base_corner(), whole.shares(&bloom));
            for thousandths in (250..1000).rev() {
                let at = layout(canvas, thousandths, size, halvings);
                assert_eq!(at.first_step(), whole.first_step(), "{canvas:?}");
                assert_eq!(at.level(0).extent, whole.level(0).extent, "no new texture");
                let (next, now) = (at.base_corner(), at.shares(&bloom));
                assert!(
                    corner.0 - next.0 <= 4 && corner.1 - next.1 <= 4,
                    "{canvas:?}"
                );
                // The levels take the glow over from each other, and its width stays.
                let (before, after) = (
                    spread(&shares, corner.0.min(corner.1)),
                    spread(&now, next.0.min(next.1)),
                );
                assert!(
                    (after / before - 1.0).abs() < 0.01,
                    "{canvas:?} at {thousandths}: {before} to {after}"
                );
                let scene = at.scene().corner;
                let span = scene.0.min(scene.1) as f32 / next.0.min(next.1) as f32;
                assert!(span > 1.95 * at.first_step() as f32, "{canvas:?}: {span}");
                (corner, shares) = (next, now);
            }
        }
    }

    #[test]
    fn the_base_is_at_most_half_the_drawn_image() {
        assert_eq!(declared_levels(512), 10);
        assert_eq!(declared_levels(256), 9);
        assert_eq!(declared_levels(128), 8);
        assert_eq!(declared_levels(64), 7);
        let canvas = (1920, 1080);
        // The last level has 1 texel on the short side, and the default's widest level 4, at every
        // size.
        for size in [512, 256, 128, 64] {
            let at = layout(canvas, 1000, size, 0);
            let levels = declared_levels(size);
            assert_eq!(at.level(levels - 1).corner.1, 1, "{size}");
            let drawn = Bloom::drawn_levels(&at.shares(&Bloom::default()));
            assert_eq!(at.level(drawn - 1).corner.1, 4, "{size}");
        }
        assert_eq!(level_size(512, 0).extent(canvas), (910, 512));
        // A portrait canvas takes its width as the short side.
        assert_eq!(level_size(128, 0).extent((540, 932)), (128, 221));
        assert_eq!(level_size(512, 0).extent((1600, 900)), (800, 450));
        assert_eq!(
            layout((1600, 900), 1000, 512, 0).level(0).corner,
            (800, 450)
        );
        // At half the render scale the base shrinks to half the drawn rows, and the governor's
        // halving halves the setting's base first.
        assert_eq!(layout(canvas, 500, 512, 0).level(0).corner, (480, 270));
        assert_eq!(layout(canvas, 1000, 512, 1).level(0).corner, (455, 256));
        assert_eq!(layout((2, 2), 1000, 512, 1).level(0).corner, (1, 1));
        // Tall canvases and coarse bases read blocks of four pixels.
        assert_eq!(layout((2560, 1440), 1000, 512, 0).first_step(), 1);
        assert_eq!(layout((3840, 2160), 1000, 512, 0).first_step(), 2);
        assert_eq!(layout((540, 932), 1000, 64, 0).first_step(), 2);
    }

    #[test]
    fn the_steps_go_down_then_up_and_the_governor_drops_the_last_level() {
        assert_eq!(chain_step(0, 3), (0, None, false));
        assert_eq!(chain_step(2, 3), (2, Some(1), false));
        assert_eq!(chain_step(3, 3), (1, Some(2), true));
        assert_eq!(chain_step(4, 3), (0, Some(1), true));
        // With two of three levels, the step down into the last level and the step up from it
        // stay off.
        let draws: Vec<bool> = (0..5).map(|step| step_draws(step, 3, 2)).collect();
        assert_eq!(draws, [true, true, false, false, true]);
    }

    #[test]
    fn each_step_reads_its_source_inside_the_drawn_corners() {
        let bloom = Bloom::default();
        let canvas = (1920, 1080);
        let layout = Layout {
            canvas,
            scale: RenderScale::FULL,
            size: 512,
            halvings: 0,
        };
        let mixes = Bloom::mixes(&layout.shares(&bloom));
        let first = step_block(0, 8, &bloom, &mixes, layout, false);
        assert_eq!(first.mode, MODE_FIRST_DOWN);
        // The threshold and its soft edge take the exposure, as the scene color does.
        let lit = Bloom {
            threshold: 1.0,
            knee: 0.5,
            ..bloom
        };
        let exposed = step_block(0, 8, &lit.exposed(0.25), &mixes, layout, false);
        assert_eq!((exposed.threshold, exposed.knee), (0.25, 0.125));
        assert_eq!(first.scale[1], 1.0 / 512.0);
        assert_eq!(first.bounds[3], 1079.5 / 1080.0);
        assert_eq!(first.origin[2], 1.0);
        let half = Layout {
            scale: RenderScale::from_thousandths(960),
            ..layout
        };
        // At a scale that leaves the base whole, the first step reads less far into the scene color
        // per pixel, and the later steps read as they did.
        let first_half = step_block(0, 8, &bloom, &mixes, half, false);
        assert!((first_half.scale[1] - 1037.0 / (512.0 * 1080.0)).abs() < 1e-8);
        assert_eq!(
            step_block(3, 8, &bloom, &mixes, layout, true),
            step_block(3, 8, &bloom, &mixes, half, true)
        );
        let up = step_block(14, 8, &bloom, &mixes, layout, false);
        assert_eq!((up.mode, up.mix), (MODE_UP, mixes[0]));
        assert_eq!(up.scale[3], 1.0 / 256.0);
        // The governor's halving draws level 1 into 128 of its 256 rows, and reads level 0's
        // corner of 256 of its 512 rows.
        let governed = Layout {
            halvings: 1,
            ..layout
        };
        let down = step_block(1, 8, &bloom, &mixes, governed, false);
        assert_eq!(down.bounds[3], 255.5 / 512.0);
        assert_eq!(down.scale[1], 256.0 / (128.0 * 512.0));
        // A corner of 225 texels takes 113 below it, and each still spans exactly two.
        let odd = Layout {
            canvas: (1600, 900),
            scale: RenderScale::from_thousandths(500),
            ..layout
        };
        assert_eq!((odd.level(0).corner.1, odd.level(1).corner.1), (225, 113));
        let rows = odd.level(0).extent.1 as f32;
        let down = step_block(1, 8, &bloom, &mixes, odd, false);
        assert_eq!(down.scale[1] * rows, 2.0);
        let up = step_block(14, 8, &bloom, &mixes, odd, false);
        assert_eq!(up.scale[1] * odd.level(1).extent.1 as f32, 0.5);
        // The image spans 112.5 of them, which an effect that reads the level follows.
        assert_eq!(odd.share_of(1)[1] * odd.level(1).extent.1 as f32, 112.5);
        // Level 2's reads of it turn back there: half a texel inside the last of the 113 rows.
        let down = step_block(2, 8, &bloom, &mixes, odd, false);
        assert_eq!(down.edges[3] * odd.level(1).extent.1 as f32, 112.5);
        assert_eq!(down.bounds[3] * odd.level(1).extent.1 as f32, 112.5);
        // Rows from the bottom hang over at the other end.
        let gl = step_block(2, 8, &bloom, &mixes, odd, true);
        assert_eq!((1.0 - gl.edges[1]) * odd.level(1).extent.1 as f32, 112.5);
        assert_eq!((gl.edges[0], gl.edges[3]), (0.0, 1.0));
        // The first step's reads stay inside the scene, where nothing turns them back.
        let first = step_block(0, 8, &bloom, &mixes, odd, false);
        assert_eq!(first.edges, [-1.0, -1.0, 2.0, 2.0]);
        // The top row reads the same place where rows count from the bottom.
        let gl = step_block(1, 8, &bloom, &mixes, odd, true);
        let top = odd.level(1).extent.1 as f32 - 0.5;
        assert!((1.0 - (top * gl.scale[1] + gl.origin[1]) - 0.5 * gl.scale[1]).abs() < 1e-6);
        // WebGL2 draws the same corners into the top rows: level 1's corner starts at row 128 of
        // 256, and its first row reads between level 0's rows 256 and 257 of 512.
        let gl = step_block(1, 8, &bloom, &mixes, governed, true);
        let place = |row: f32| row * gl.scale[1] + gl.origin[1];
        assert!((place(128.5) - 257.0 / 512.0).abs() < 1e-6);
        assert_eq!(gl.bounds[1], 256.5 / 512.0);
    }

    #[test]
    fn an_effects_level_keeps_its_width_at_every_scale() {
        // A tent of a texel's width around a level's texel spreads light by the square of the
        // texel, so the mix of two levels must have the square of the reference level's texel.
        let bloom = Bloom::default();
        for size in [MAX_SIZE, 64] {
            let frame = ChainFrame { size, halvings: 0 };
            for reference in 4..7 {
                let texel = 1.0 / (MAX_SIZE >> reference) as f32;
                for thousandths in 500..=1000 {
                    let scale = RenderScale::from_thousandths(thousandths);
                    let read = frame
                        .level_read(reference, &bloom, (1920, 1080), scale, false)
                        .expect("the default glow draws the level");
                    let (base, _) = layout((1920, 1080), thousandths, size, 0).chain();
                    let square = |level: usize| ((1u32 << level) as f32 / base as f32).powi(2);
                    let spread = square(read.levels.0) * (1.0 - read.next)
                        + square(read.levels.1) * read.next;
                    assert!((spread.sqrt() / texel - 1.0).abs() < 1e-3, "{read:?}");
                }
            }
        }
    }

    #[test]
    fn an_effect_reads_no_level_that_the_chain_does_not_draw() {
        let frame = ChainFrame::default();
        let narrow = Bloom {
            weights: [1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            ..Bloom::default()
        };
        for thousandths in (500..=1000).step_by(5) {
            let scale = RenderScale::from_thousandths(thousandths);
            let read = |level| frame.level_read(level, &narrow, (1920, 1080), scale, false);
            assert!(read(2).is_some() && read(3).is_none(), "at {thousandths}");
        }
        // WebGL2 holds the image's top row at the texture's last row.
        let read = frame
            .level_read(1, &narrow, (1920, 1080), RenderScale::FULL, true)
            .unwrap();
        assert_eq!((read.map[1], read.map[3]), (-1.0, 1.0));
    }

    #[test]
    fn the_chain_reads_fewer_texels_than_the_canvas_has() {
        let bloom = Bloom::default();
        let (reads, blends) = texels_per_pixel(&bloom, (1920, 1080), 512, 0);
        assert!(reads > 8.0 && reads < 9.0, "{reads}");
        assert!(blends < 0.4, "{blends}");
        // On a phone's canvas a base of 128 or Low's 64 spans more than 4 pixels a texel, so the
        // final pass reads 4 taps of it. The chain still reads fewer texels than
        // `UnrealBloomPass`'s steps, about 10.8.
        let phone = texels_per_pixel(&bloom, (540, 932), 128, 0).0;
        assert!(phone > 5.0 && phone < 6.5, "{phone}");
        let low = texels_per_pixel(&bloom, (540, 932), 64, 0).0;
        assert!(low > 5.0 && low < 5.5, "{low}");
        assert!(texels_per_pixel(&bloom, (1920, 1080), 512, 1).0 < reads / 2.0);
        // Every canvas stays below those steps, and a tall one costs less per pixel.
        for (canvas, most) in [((1600, 900), 9.2), ((2560, 1440), 7.5), ((3840, 2160), 3.2)] {
            let reads = texels_per_pixel(&bloom, canvas, 512, 0).0;
            assert!(reads < most, "{canvas:?}: {reads}");
        }
    }

    #[test]
    fn a_new_scale_or_governor_step_only_uploads_the_settings() {
        let ids = BloomIds {
            buffer: 1,
            sampler: 2,
            first_group: 3,
        };
        let mut pass = BloomPass::new(ids, StepDevice::webgpu(1));
        let mut list = DrawList::with_capacity(4096);
        let mut arena = UploadArena::default();
        let sources = BloomSources {
            color: 7,
            levels: [7; LEVELS],
        };
        let mut frame = |pass: &mut BloomPass, list: &mut DrawList, scale, halvings| {
            list.clear();
            arena.begin_frame().unwrap();
            let chain = ChainFrame {
                size: 512,
                halvings,
            };
            pass.upload(
                list,
                &mut arena,
                StepInput {
                    scale,
                    ..StepInput::drawn((1920, 1080))
                },
                &BloomFrame {
                    bloom: Bloom::default(),
                    chain,
                },
                sources,
            )
            .unwrap();
        };
        let ops = |list: &DrawList| -> Vec<Op> {
            null3d_gpu::drawlist::decode(list.words())
                .map(|c| c.unwrap().op)
                .collect()
        };
        frame(&mut pass, &mut list, RenderScale::FULL, 0);
        let first = ops(&list);
        assert_eq!(
            first
                .iter()
                .filter(|&&op| op == Op::CreateBindGroup)
                .count(),
            STEPS
        );
        frame(&mut pass, &mut list, RenderScale::FULL, 0);
        assert!(list.is_empty(), "nothing changed, so nothing records");
        frame(&mut pass, &mut list, RenderScale::from_thousandths(700), 0);
        assert_eq!(ops(&list), [Op::WriteBuffer], "a new scale only uploads");
        frame(&mut pass, &mut list, RenderScale::from_thousandths(700), 1);
        assert_eq!(
            ops(&list),
            [Op::WriteBuffer],
            "the governor's step only uploads"
        );
        // Of the 10 levels declared, the default weights draw 8, and the halving 7.
        assert!(!pass.draws(7) && !pass.draws(12) && pass.draws(13));
        // The halved base reads blocks of four pixels, so it has a quarter of the 756 drawn rows.
        assert_eq!(pass.corners[0], (336, 189));
    }

    #[test]
    fn the_shaders_lay_out_the_blocks_as_the_core_writes_them() {
        let bloom = include_str!("../../null3d-shaders/wgsl/bloom.wgsl");
        for field in [
            "scale: vec4f,",
            "origin: vec4f,",
            "bounds: vec4f,",
            "edges: vec4f,",
            "threshold: f32,",
            "knee: f32,",
            "mode: u32,",
            "mix: f32,",
        ] {
            assert!(bloom.contains(field), "bloom.wgsl lacks {field}");
        }
        assert_eq!(std::mem::size_of::<StepBlock>(), 80);
        let final_pass = include_str!("../../null3d-shaders/wgsl/final.wgsl");
        assert!(final_pass.contains("struct Bloom {\n    glow: vec4f,\n}"));
        assert_eq!(std::mem::size_of::<FinalBlock>(), 16);
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::format;
    use null3d_gpu::drawlist::template::CUSTOM_FIRST as CUSTOM;

    use super::*;
    use crate::capsule::Capsules;
    use crate::frame_graph::FrameGraph;
    use crate::frame_graph::test_graph::{frame_graph, operands, set_bloom, set_steps_with, steps};
    use crate::grading::Grading;
    use crate::graph::Surface;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    #[test]
    fn bloom_runs_its_chain_between_the_scene_and_the_final_pass_only_while_it_is_on() {
        let canvas = (1920, 1080);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let without = frames.graph().plan().unwrap().textures().len();
        assert_eq!(steps(&frames).last().unwrap(), &["Final"]);

        let chain = ChainFrame::default();
        set_bloom(&mut frames, Some(chain));
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names = steps(&frames);
        let mut expected: Vec<Vec<String>> = BLOOM_DOWN
            .iter()
            .chain(BLOOM_UP[..LEVELS - 1].iter().rev())
            .map(|name| vec![name.to_string()])
            .collect();
        expected.push(vec!["FinalBloom".into()]);
        assert_eq!(names[names.len() - expected.len()..], expected[..]);
        // Each level has a target of its own at its size, which its step down creates and its step
        // up blends into.
        let plan = frames.graph().plan().unwrap();
        let textures = plan.textures();
        assert_eq!(textures.len(), without + LEVELS);
        let texture = |name: &str| plan.texture_of(frames.graph().find_resource(name).unwrap());
        for (level, name) in BLOOM_LEVELS.iter().enumerate() {
            let Some(Surface::Texture(index)) = texture(name) else {
                panic!("bloom draws into textures")
            };
            assert_eq!(textures[usize::from(index)].size, level_size(512, level));
        }

        // A new render scale and the governor's step make no GPU object: the frame only uploads
        // new settings.
        let mut arena = UploadArena::default();
        let output = Output::default();
        arena.begin_frame().unwrap();
        frames
            .upload(
                &mut list,
                &mut arena,
                output,
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        frames.set_scaling(true, RenderScale::from_thousandths(500));
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        let only_uploads =
            |frames: &mut FrameGraph, list: &mut DrawList, arena: &mut UploadArena| {
                list.clear();
                frames
                    .prepare(list, canvas, RenderScale::from_thousandths(500))
                    .unwrap();
                arena.begin_frame().unwrap();
                frames
                    .upload(
                        list,
                        arena,
                        output,
                        Grading::default(),
                        Capsules::NONE,
                        None,
                        0,
                    )
                    .unwrap();
                let ops: Vec<Op> = null3d_gpu::drawlist::decode(list.words())
                    .map(|command| command.unwrap().op)
                    .collect();
                assert!(ops.iter().all(|&op| op == Op::WriteBuffer), "{ops:?}");
            };
        // The scale switches the final pass's output on once, which compiles the graph again.
        list.clear();
        frames
            .prepare(&mut list, canvas, RenderScale::from_thousandths(700))
            .unwrap();
        arena.begin_frame().unwrap();
        frames
            .upload(
                &mut list,
                &mut arena,
                output,
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        only_uploads(&mut frames, &mut list, &mut arena);
        let record = |frames: &mut FrameGraph, list: &mut DrawList| {
            list.clear();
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
            (
                operands(list, Op::BeginRenderPass).len(),
                operands(list, Op::SetViewport),
            )
        };
        let (passes, viewports) = record(&mut frames, &mut list);
        // The scene's corner, then each level's: the base first, with half the drawn rows, the
        // default weights' widest level, and the base again for its step up. The two widest levels
        // have no weight, so they do not draw.
        assert_eq!(viewports[0][2..4], [960, 540]);
        assert_eq!(viewports[1][2..4], [480, 270]);
        assert_eq!(viewports[8][2..4], [4, 3]);
        // The two-step pass draws the first step's whole render size, after bloom's levels.
        assert_eq!(viewports.last().unwrap()[2..4], [960, 540]);
        assert_eq!(viewports.len(), 2 + 15);

        // The governor's halving draws each level into a corner of half the size, and drops the
        // last level's two steps.
        set_bloom(
            &mut frames,
            Some(ChainFrame {
                halvings: 1,
                ..chain
            }),
        );
        only_uploads(&mut frames, &mut list, &mut arena);
        let (halved, viewports) = record(&mut frames, &mut list);
        assert_eq!(halved, passes - 2);
        assert_eq!(viewports[1][2..4], [240, 135]);
        assert_eq!(viewports[7][2..4], [4, 3]);

        // A smaller base declares the chain again with one level fewer.
        set_bloom(
            &mut frames,
            Some(ChainFrame {
                size: 256,
                halvings: 0,
            }),
        );
        frames.sync(&[View::default()]);
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let plan = frames.graph().plan().unwrap();
        // The chain's levels, and the two-step pass's own target, which the declarations hold
        // whenever the render scale can drop.
        assert_eq!(plan.textures().len(), without + LEVELS - 1 + 1);
        assert!(frames.graph().find_pass(BLOOM_DOWN[LEVELS - 1]).is_none());

        // Off again, the steps and their targets are gone.
        set_bloom(&mut frames, None);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert_eq!(frames.graph().plan().unwrap().textures().len(), without + 1);
    }

    #[test]
    fn bloom_draws_after_the_first_frame_only_once_its_pipelines_are_built() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut pipelines = PipelineCache::default();
        let mut list = DrawList::with_capacity(4096);
        frames.request_pipelines(&mut pipelines, 0, 0);
        pipelines.create_new(&mut list, 1).unwrap();
        // The sketch turns bloom on in frame 5, after the thread that draws drew frame 3.
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.request_pipelines(&mut pipelines, 3, 3);
        pipelines.create_new(&mut list, 5).unwrap();
        assert!(
            !frames.features().bloom.draws(),
            "bloom waits for its pipelines"
        );
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        assert_eq!(steps(&frames).last().unwrap(), &["Final"]);
        frames.request_pipelines(&mut pipelines, 4, 4);
        assert!(!frames.features().bloom.draws());
        frames.request_pipelines(&mut pipelines, 5, 5);
        assert!(
            frames.features().bloom.draws(),
            "bloom draws once a frame drew them built"
        );
        // As a frame does, the passes are declared after the pipelines are asked for.
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        assert_eq!(steps(&frames).last().unwrap(), &["FinalBloom"]);
        set_bloom(&mut frames, None);
        frames.request_pipelines(&mut pipelines, 6, 6);
        assert!(!frames.features().bloom.draws());
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.request_pipelines(&mut pipelines, 6, 6);
        assert!(
            frames.features().bloom.draws(),
            "built pipelines draw at once"
        );
        // A new tone curve has a final build of its own, which bloom waits for too: a final pass
        // that draws nothing would leave the canvas without its frame.
        frames.set_tone_curve(Some(CUSTOM));
        frames.request_pipelines(&mut pipelines, 6, 6);
        assert!(
            !frames.features().bloom.draws(),
            "the curve's build is not built"
        );
        pipelines.create_new(&mut list, 7).unwrap();
        frames.request_pipelines(&mut pipelines, 7, 7);
        assert!(frames.features().bloom.draws());
    }

    #[test]
    fn the_8_bit_path_draws_no_bloom() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, false, false);
        frames.sync(&[View::default()]);
        set_steps_with(&mut frames, |settings| {
            settings.set_bloom(Some(Bloom::default()));
        });
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        assert!(!frames.features().bloom.draws());
        let mut list = DrawList::with_capacity(1024);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert!(frames.graph().find_pass("BloomDown0").is_none());
        assert_eq!(steps(&frames), [vec!["Opaque", "Resolve"]]);
    }
}
