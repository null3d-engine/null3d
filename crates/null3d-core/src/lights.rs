//! Lights: the light table, and the pass that finds each frame's lights for a view.
//!
//! # The table
//!
//! Every light is a scene object (see [`crate::scene`]), so it moves, turns, has a parent, hides
//! and joins layers as other objects do. Its row in the [`LightTable`] holds what the object does
//! not: the light's [`kind`], its object's handle, its linear color and intensity, and the values
//! of its kind (see [`value`] and [`color`]). Rows count from 1, so 0 names no light, and a
//! destroyed light's row goes to the next light created. The table grows when a light is created,
//! never during a frame.
//!
//! Directional and spot lights send their light along their object's -Z axis, the way a camera
//! looks. The sky of a hemisphere light lies along its object's +Y axis. A light's range and cone
//! ignore its object's scale, as three.js's do.
//!
//! # Each frame
//!
//! [`LightTable::gather`] reads the world output of the frame's parity, after the transform
//! update. It skips a light whose object is not created yet, is hidden by its own visibility or
//! an ancestor's, or shares no layer with the view. Of the others:
//!
//! - The directional light created first gives the frame's main light: the direction its light
//!   travels and its color times its intensity. The next three directional lights, in creation
//!   order, give the frame's fill lights: each with its own direction and color, and no shadows. A
//!   further directional light gives no light.
//! - Ambient lights add up.
//! - Hemisphere lights add up too. A hemisphere light gives a surface three.js's blend from its
//!   ground color to its sky color, by the weight `0.5 * dot(normal, up) + 0.5`. That blend is
//!   half the sum of the two colors, plus `dot(normal, up)` times half their difference: a
//!   constant and a linear term of the normal. The constant joins the ambient sum, and the linear
//!   term adds to [`FrameLights::hemisphere`], which holds the color that each world axis adds.
//!   So any number of hemisphere lights reach the shaders as the same few values.
//! - Each point or spot light is culled with its range sphere against the view's frustum, at its
//!   position relative to the view's camera. The offset from the camera to the light's grid cell
//!   is computed in 64-bit floats, so lights far from the origin keep their precision. Each light
//!   that survives writes a [`VisibleLight`] record to the visible list, in row order.
//! - Rectangle and tube lights, the area lights, are culled the same way, once their tables have
//!   arrived (see [`LightTable::set_area_ready`]), and join the same list. A rectangle light's
//!   sides lie along its object's X and Y axes, and its light leaves along -Z. A tube runs along
//!   its object's Z axis. Their sizes ignore the object's scale, as a range does.
//!
//! Every color that the frame gets is the light's linear color times its intensity and the frame's
//! exposure, so a light in real units, such as a sun of 100,000 lux at an exposure for EV100 15,
//! gives the shaders values near 1, which a 16-bit float holds.
//!
//! # Shadows
//!
//! The main directional light casts shadows when its object has the cast-shadows flag. The frame
//! then reports the light's shadow numbers (see [`value`]) and its layer mask, which selects the
//! casters.
//!
//! A point or spot light with the flag lists a [`LightShadow`] record in the shadow list, in row
//! order, whether or not the view sees it: the record says where the light stands in the world and
//! how its shadows draw, and where the visible list holds it. A frame builder gives the visible
//! ones tiles of its shadow atlas, and writes each light's tile into its [`VisibleLight`] record.

use std::f32::consts::FRAC_PI_3;

use crate::cells::CellPosition;
use crate::culling::{Frustum, RowRanges, batch_ranges, farthest_sphere};
use crate::error::CoreError;
use crate::handle::Handle;
use crate::instances::BatchTable;
use crate::layers::{ALL_LAYERS, shares_layer};
use crate::scene::{SceneStorage, flags};
use crate::world::HIDDEN_RADIUS;

/// Kinds of light. A free row has kind [`kind::NONE`].
pub mod kind {
    /// A free row.
    pub const NONE: u32 = 0;
    /// Parallel light from one direction, as the sun gives.
    pub const DIRECTIONAL: u32 = 1;
    /// Light from a point in every direction, out to its range.
    pub const POINT: u32 = 2;
    /// Light from a point in a cone, out to its range.
    pub const SPOT: u32 = 3;
    /// Light from the sky above and the ground below.
    pub const HEMISPHERE: u32 = 4;
    /// The same light on every surface.
    pub const AMBIENT: u32 = 5;
    /// Light from a rectangle, out to its range: its light leaves the side its -Z axis points to.
    pub const RECT: u32 = 6;
    /// Light from a tube in every direction around it, out to its range: the tube runs along its
    /// -Z axis.
    pub const TUBE: u32 = 7;
    /// The last kind.
    pub const LAST: u32 = TUBE;
}

/// The colors of a light, which [`LightTable::set_color`] writes.
pub mod color {
    /// The light's color: the sky color of a hemisphere light.
    pub const MAIN: u32 = 0;
    /// The ground color of a hemisphere light.
    pub const GROUND: u32 = 1;
}

/// The numbers of a light, which [`LightTable::set_value`] writes.
pub mod value {
    /// The factor that scales the color. The default is 1.
    pub const INTENSITY: u32 = 0;
    /// The distance in meters where a point or spot light ends.
    pub const RANGE: u32 = 1;
    /// How fast a point or spot light fades with distance: 2, the default, is the physical rate.
    pub const DECAY: u32 = 2;
    /// The angle in radians from a spot light's direction to the edge of its cone. The default is
    /// a third of pi, as in three.js.
    pub const ANGLE: u32 = 3;
    /// The part of a spot light's cone, from 0 to 1, over which its light fades out toward the
    /// edge. The default is 0.
    pub const PENUMBRA: u32 = 4;
    /// How far a receiver's point moves toward the light before its shadow test, in meters, up to
    /// one texel of its cascade or its shadow tile. The default is 0.01.
    pub const SHADOW_BIAS: u32 = 5;
    /// How far a receiver's point moves along its normal before its shadow test, in meters, up to
    /// one texel of its cascade or its shadow tile. The default is 0.02.
    pub const SHADOW_NORMAL_BIAS: u32 = 6;
    /// The cascades of a directional light's shadows, from 1 to 4. The default is 3, and the
    /// quality preset sets its own through [`super::LightTable::set_default`].
    pub const SHADOW_CASCADES: u32 = 7;
    /// Texels on each side of each cascade's shadow map. The default is 2,048, and the quality
    /// preset sets its own through [`super::LightTable::set_default`].
    pub const SHADOW_MAP_SIZE: u32 = 8;
    /// The distance in meters from the camera, along its view, out to which a directional light's
    /// shadows fall. The default is [`super::SHADOW_DISTANCE_AUTO`], which follows the farthest
    /// visible receiver. A value above 0 fixes it.
    pub const SHADOW_DISTANCE: u32 = 9;
    /// How far a directional light's contact shadows reach from each surface toward the light, in
    /// meters: short shadows found in the camera's depth, which close the lit gap that the
    /// cascades leave where small objects meet the ground. 0 draws none. The default is 0.3.
    pub const SHADOW_CONTACT: u32 = 10;
    /// The width in meters of a rectangle light, along its X axis, or the length of a tube light.
    /// The default is 1.
    pub const WIDTH: u32 = 11;
    /// The height in meters of a rectangle light, along its Y axis. The default is 1.
    pub const HEIGHT: u32 = 12;
    /// The radius in meters of a tube light. The default is 0.025.
    pub const RADIUS: u32 = 13;
    /// The layer of the light's image in the frame builder's light tables, plus one, or 0 for a
    /// light without one: a rectangle light's picture, or the map that a spot light projects over
    /// its cone. The engine sets it when it places the image.
    pub const IMAGE: u32 = 14;
    /// Texels on each side of a directional light's hero tile: 1,024, 2,048 or 4,096. The default
    /// is 1,024, and the quality preset sets its own through [`super::LightTable::set_default`].
    /// A larger tile keeps the hero's shadow sharp over an object that a smaller one would blur,
    /// at the same texel ratio to the cascades' nearest one.
    pub const HERO_SIZE: u32 = 15;
    /// How much of a light's shadow it draws, from 0 for none to 1, the default, for all of it.
    /// The shader mixes each lookup's shadow toward full light by the rest.
    pub const SHADOW_INTENSITY: u32 = 16;
    /// The angular size in radians of a directional light, as a viewer on the ground sees its disc
    /// across. Its shadows' edges soften with the gap between the caster and the receiver. The
    /// default is 0, which keeps every edge at the filter's own width.
    pub const SHADOW_ANGULAR_SIZE: u32 = 17;
    /// The last number.
    pub const LAST: u32 = SHADOW_ANGULAR_SIZE;
}

/// The shadow distance that follows the farthest visible receiver: the render worker finds the
/// farthest visible receiver of the view that places the cascades each frame and rounds it up on a
/// ladder of [`AUTO_LADDER`] times per step, holding it for one step before it falls. A directional
/// light that names a distance above 0 keeps it.
pub const SHADOW_DISTANCE_AUTO: f32 = 0.0;

/// The shadow distance's ladder: each step is this many times the one before.
pub const AUTO_LADDER: f32 = 1.25;

/// The shortest distance that the ladder gives, in meters.
pub const AUTO_MIN_DISTANCE: f32 = 1.0;

/// The distance that an auto light's shadows reach while the view sees no receiver.
pub const AUTO_FALLBACK: f32 = 200.0;

/// The numbers of a new light, by [`value`], until [`LightTable::set_default`] changes them.
const DEFAULT_VALUES: [f32; value::LAST as usize + 1] = [
    1.0,
    0.0,
    2.0,
    FRAC_PI_3,
    0.0,
    0.01,
    0.02,
    3.0,
    2048.0,
    SHADOW_DISTANCE_AUTO,
    0.3,
    1.0,
    1.0,
    0.025,
    0.0,
    1024.0,
    1.0,
    0.0,
];

/// The cone cosines of a point light's [`VisibleLight`] record. Every direction's cosine is above
/// both, so a shader that fades spot lights with a smooth step between them lets a point light's
/// light through in full.
pub const POINT_CONE: [f32; 2] = [-2.0, -1.0];

/// A visible point, spot or area light, as one frame's list holds it: 80 bytes, five groups of four
/// 32-bit values, ready for the GPU.
///
/// An area light needs no decay and no cone, so its record keeps its shape in their places (see
/// [`VisibleLight::area`]): its half sides, or its half axis and radius.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct VisibleLight {
    /// The light's position relative to the view's camera.
    pub position: [f32; 3],
    /// The distance in meters where its light ends.
    pub range: f32,
    /// Its linear color times its intensity and the frame's exposure.
    pub color: [f32; 3],
    /// How fast its light fades with distance.
    pub decay: f32,
    /// The direction a spot light's light travels, of length 1. For a point light with a pattern,
    /// the light's own -Y axis, which the pattern's straight down lies along, and zero for one
    /// without.
    pub direction: [f32; 3],
    /// The cosine of a spot light's cone angle, where its light ends ([`POINT_CONE`] for a point
    /// light).
    pub cone_cos: f32,
    /// The cosine of the angle where a spot light's penumbra starts, inside which its light is
    /// full.
    pub penumbra_cos: f32,
    /// The light's [`kind`].
    pub kind: u32,
    /// The light's row in the table.
    pub light: u32,
    /// The light's first tile in the frame builder's shadow atlas plus one, as a float, or 0 when
    /// the light has no tile. The core writes 0, and the frame builder the tile.
    pub shadow: f32,
    /// The up axis that a light's picture reads with, of length 1, or zero for a light without one.
    /// For a point light's pattern it is the light's own -Z axis, where the pattern's horizontal
    /// angles start. For a spot light's projected map it is the `+Y` axis of a camera that looks
    /// along the light with the world's up as near its own as it can be, as three.js turns a spot
    /// light's shadow camera.
    pub up: [f32; 3],
    /// The layer of the light's image in the frame builder's light tables plus one, or 0 when the
    /// light shows none: a spot light projects it over its cone, a point light throws it in every
    /// direction, and a rectangle light shows it over its area.
    pub image: f32,
}

impl VisibleLight {
    /// The record of an area light of `kind`, light `light`, at `position` relative to the camera
    /// with `range` and `color`. A rectangle light passes its half sides along its X and Y axes as
    /// `along` and `across`. A tube light passes half its axis as `along`, and its radius as
    /// `across[0]`. The record keeps `along` where a spot light keeps its direction, and `across`
    /// in the places of the decay and the two cone cosines, in that order. `image` is the layer of
    /// a rectangle light's image plus one, or 0.
    #[allow(clippy::too_many_arguments)]
    pub fn area(
        kind: u32,
        light: u32,
        position: [f32; 3],
        range: f32,
        color: [f32; 3],
        along: [f32; 3],
        across: [f32; 3],
        image: f32,
    ) -> Self {
        Self {
            position,
            range,
            color,
            decay: across[0],
            direction: along,
            cone_cos: across[1],
            penumbra_cos: across[2],
            kind,
            light,
            shadow: 0.0,
            up: [0.0; 3],
            image,
        }
    }
}

/// The place in the visible list of a light that the view does not see.
pub const NOT_VISIBLE: u32 = u32::MAX;

/// A point or spot light that casts shadows, as one frame's shadow list holds it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LightShadow {
    /// The light's row in the table.
    pub light: u32,
    /// The light's [`kind`]: [`kind::POINT`] or [`kind::SPOT`].
    pub kind: u32,
    /// The light's place in the visible list, or [`NOT_VISIBLE`].
    pub visible: u32,
    /// Where the light stands: its cell, and its position in the cell.
    pub at: CellPosition,
    /// The direction a spot light's light travels, of length 1; zero for a point light, also for
    /// one with a pattern.
    pub direction: [f32; 3],
    /// A spot light's cone angle in radians; 0 for a point light.
    pub angle: f32,
    /// The distance in meters where the light ends.
    pub range: f32,
    /// Its bias toward the light, in meters.
    pub bias: f32,
    /// Its normal bias, in meters.
    pub normal_bias: f32,
    /// How much of its shadow it draws, from 0 for none to 1 for all of it.
    pub intensity: f32,
    /// The light's angular size in radians across its emitting disc, or 0 for edges of the
    /// filter's own width.
    pub angular_size: f32,
    /// The light's layer mask: its tiles draw the casters whose masks share a bit with it.
    pub layers: u32,
}

/// The view a frame's lights are gathered for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LightView {
    /// The view's camera: its cell, and its position in the cell.
    pub camera: CellPosition,
    /// The view's frustum, relative to its camera.
    pub frustum: Frustum,
    /// The view's layer mask: a light lights the view when its mask shares a layer with it.
    pub layers: u32,
}

/// The most directional lights after the first that light one frame: the fill and rim lights. The
/// first directional light created keeps the shadows, and this many more light surfaces with it.
/// A further directional light gives no light.
pub const MAX_FILL_DIRECTIONAL_LIGHTS: usize = 3;

/// A directional light after the frame's main light: the direction its light travels, of length 1,
/// and its linear color times its intensity and the frame's exposure. It casts no shadows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FillLight {
    /// The direction the light travels, of length 1.
    pub direction: [f32; 3],
    /// Its linear color times its intensity and the exposure: black when unused.
    pub color: [f32; 3],
}

impl FillLight {
    /// A slot that gives no light. Its direction matches [`FrameLights::default`]'s sun.
    pub const NONE: FillLight = FillLight {
        direction: [0.0, -1.0, 0.0],
        color: [0.0; 3],
    };
}

impl Default for FillLight {
    fn default() -> Self {
        Self::NONE
    }
}

/// What the directional and ambient lights give one frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FrameLights {
    /// The direction the main directional light's light travels, of length 1. Straight down when
    /// there is no main light.
    pub sun_direction: [f32; 3],
    /// The main directional light's linear color times its intensity and the exposure: black when
    /// there is none.
    pub sun_color: [f32; 3],
    /// The directional lights after the main one, in the order they were created, up to
    /// [`MAX_FILL_DIRECTIONAL_LIGHTS`]. They light every surface the main light reaches, without
    /// shadows. The rest of the slots are [`FillLight::NONE`].
    pub fills: [FillLight; MAX_FILL_DIRECTIONAL_LIGHTS],
    /// The entries of [`FrameLights::fills`] that light the frame.
    pub fill_count: u32,
    /// The light that reaches a surface from every direction: the sum of the ambient lights'
    /// linear colors times their intensities, plus half the sum of each hemisphere light's sky and
    /// ground colors times its intensity, all times the exposure.
    pub ambient: [f32; 3],
    /// The light that a surface's normal adds along each world axis, x, y and z, from the
    /// hemisphere lights: half the difference of each light's sky and ground colors, times its
    /// intensity and the exposure, times its sky direction's component on that axis. A surface
    /// with unit normal `n` gets `ambient + n.x * hemisphere[0] + n.y * hemisphere[1] + n.z *
    /// hemisphere[2]`. All zero when no hemisphere light lights the frame.
    pub hemisphere: [[f32; 3]; 3],
    /// The main directional light's shadows, or `None` when it casts none or there is no main
    /// light.
    pub sun_shadow: Option<SunShadow>,
}

impl Default for FrameLights {
    fn default() -> Self {
        Self {
            sun_direction: [0.0, -1.0, 0.0],
            sun_color: [0.0; 3],
            fills: [FillLight::NONE; MAX_FILL_DIRECTIONAL_LIGHTS],
            fill_count: 0,
            ambient: [0.0; 3],
            hemisphere: [[0.0; 3]; 3],
            sun_shadow: None,
        }
    }
}

/// The shadows of the main directional light, in a frame in which it casts them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SunShadow {
    /// Its cascades, from 1 to 4.
    pub cascades: u32,
    /// Texels on each side of each cascade's shadow map, at least 1.
    pub map_size: u32,
    /// Its bias toward the light, in meters.
    pub bias: f32,
    /// Its normal bias, in meters.
    pub normal_bias: f32,
    /// The distance along the camera's view out to which its shadows fall.
    pub distance: f32,
    /// True when the light names no distance, so [`LightTable::gather`] follows the farthest
    /// visible receiver.
    pub auto: bool,
    /// How far its contact shadows reach toward the light from each surface, in meters: 0 for
    /// none.
    pub contact: f32,
    /// How much of its shadow it draws, from 0 for none to 1 for all of it.
    pub intensity: f32,
    /// The light's layer mask: its cascades draw the casters whose masks share a bit with it.
    pub layers: u32,
    /// The scene slot of the object whose shadow the light draws into a tile of its own, or
    /// `None` for a light that names no hero.
    pub hero: Option<u32>,
    /// Texels on each side of the hero's tile.
    pub hero_size: u32,
    /// The light's angular size in radians, or 0 for edges of the filter's own width.
    pub angular_size: f32,
}

impl SunShadow {
    /// The shadows of a light with `values`, by [`value`], the layer mask `layers`, and the scene
    /// slot of its hero object, if the light names one that still exists.
    fn of(values: &[f32; value::LAST as usize + 1], layers: u32, hero: Option<u32>) -> Self {
        let whole = |code: u32, low: f32, high: f32| values[code as usize].clamp(low, high) as u32;
        let distance = values[value::SHADOW_DISTANCE as usize];
        Self {
            cascades: whole(value::SHADOW_CASCADES, 1.0, 4.0),
            map_size: whole(value::SHADOW_MAP_SIZE, 1.0, 16_384.0),
            bias: values[value::SHADOW_BIAS as usize],
            normal_bias: values[value::SHADOW_NORMAL_BIAS as usize],
            distance,
            auto: distance <= 0.0,
            contact: values[value::SHADOW_CONTACT as usize].max(0.0),
            intensity: values[value::SHADOW_INTENSITY as usize].clamp(0.0, 1.0),
            layers,
            hero,
            hero_size: whole(value::HERO_SIZE, 256.0, 16_384.0),
            angular_size: values[value::SHADOW_ANGULAR_SIZE as usize].max(0.0),
        }
    }
}

/// The distance from the view's camera to the farthest visible receiver's bounding sphere, plus
/// its radius, in meters, or 0 when the view sees no receiver. The receivers are the scene's
/// objects and the active rows of its instance batches. A hidden one, one that receives no shadows,
/// one on another layer and a row past the end of its draw range are left out. The sphere of each
/// is relative to its grid cell, so the offset from the camera's cell is added first; a sphere that
/// is not in the frustum is left out too. The scene object table, the batch table and the light
/// table hold rows that fit on the calling thread, so this allocates nothing.
pub fn farthest_receiver_distance(
    scene: &SceneStorage,
    batches: &BatchTable,
    parity: usize,
    view: &LightView,
) -> f32 {
    let world = scene.world(parity);
    let object_flags = scene.flags();
    let object_layers = scene.layers();
    let cells = scene.cells();
    let table = scene.cell_table();
    let offset_of = |cell: u32| view.camera.offset_to(table.coords(cell));
    let rows = world
        .rows()
        .min(object_flags.len())
        .min(object_layers.len())
        .min(cells.len());
    let wanted = flags::VISIBLE | flags::RECEIVE_SHADOWS;
    let receives = |row: usize| {
        object_flags[row] & wanted == wanted && shares_layer(object_layers[row], view.layers)
    };
    // An object that does not receive counts at no distance.
    let end = |row: usize| {
        if receives(row) {
            f32::INFINITY
        } else {
            f32::NEG_INFINITY
        }
    };
    let offset = |row: usize| offset_of(cells[row]);
    let mut far = farthest_sphere(&view.frustum, &world.spheres(), rows, offset, end);
    for (_, batch) in batches.iter() {
        if batch.shadows() & flags::RECEIVE_SHADOWS == 0
            || batch.mesh() == 0
            || !shares_layer(batch.layers(), view.layers)
        {
            continue;
        }
        let spheres = batch.world(parity).spheres();
        let cells = batch.cells();
        let rows = (batch.frame_active_count(parity) as usize).min(cells.len());
        let ranges = batch_ranges(batches, batch);
        let shared = batch.common_cell().map(offset_of);
        let reach = match (ranges, shared) {
            (RowRanges::One(range), Some(offset)) => {
                farthest_sphere(&view.frustum, &spheres, rows, |_| offset, |_| range.end)
            }
            (ranges, _) => {
                let offset = |row: usize| offset_of(cells[row]);
                let end = |row: usize| ranges.range(row).end;
                farthest_sphere(&view.frustum, &spheres, rows, offset, end)
            }
        };
        far = far.max(reach);
    }
    far
}

/// The distance that follows the farthest visible receiver: the smallest ladder step at or above
/// `raw`, held from `held` with one whole step of hysteresis. A rise happens at once. The held
/// step stays while `raw` lies within the step under it too, so a raw distance that hovers at a
/// step's boundary keeps one distance; it falls to the step at `raw` only once `raw` drops below
/// that step under the held one. `held` is 0 before the first frame that resolves the distance.
pub fn ladder_distance(held: f32, raw: f32) -> f32 {
    let raw = raw.max(AUTO_MIN_DISTANCE);
    let step = (raw / AUTO_MIN_DISTANCE).log(AUTO_LADDER).ceil().max(0.0);
    let up = AUTO_MIN_DISTANCE * AUTO_LADDER.powf(step);
    if held <= 0.0 || up > held || raw < held / (AUTO_LADDER * AUTO_LADDER) {
        up
    } else {
        held
    }
}

/// One light's row: see the module documentation.
#[derive(Clone, Copy, Debug)]
struct Row {
    kind: u32,
    object: Handle,
    /// The order in which the light was created, which picks the main directional light.
    order: u32,
    /// Linear colors, by [`color`].
    colors: [[f32; 3]; 2],
    /// Numbers, by [`value`].
    values: [f32; value::LAST as usize + 1],
    /// One bit for each number that the light was given, by [`value`]. The others follow the
    /// table's defaults.
    given: u32,
    /// The object that a directional light draws a shadow of its own for, or
    /// [`Handle::NONE`] for none.
    hero: Handle,
}

impl Row {
    /// A row that holds no light.
    const FREE: Row = Row {
        kind: kind::NONE,
        object: Handle::NONE,
        order: 0,
        colors: [[0.0; 3]; 2],
        values: [0.0; value::LAST as usize + 1],
        given: 0,
        hero: Handle::NONE,
    };
}

/// A directional light that a gather kept: its creation order, its row, its scene slot and its
/// exposed color. The gather keeps the ones created first, for the main light and the fills.
#[derive(Clone, Copy, Debug)]
struct KeptDirectional {
    order: u32,
    row: usize,
    slot: usize,
    color: [f32; 3],
}

impl KeptDirectional {
    /// A slot that no light fills: a creation order past any real one.
    const NONE: KeptDirectional = KeptDirectional {
        order: u32::MAX,
        row: 0,
        slot: 0,
        color: [0.0; 3],
    };
}

/// Keeps a directional light among the ones created first, in creation order, dropping the light
/// created last once the slots are full.
fn keep_directional(
    kept: &mut [KeptDirectional],
    shown: &mut usize,
    order: u32,
    row: usize,
    slot: usize,
    color: [f32; 3],
) {
    let at = kept[..*shown]
        .iter()
        .position(|k| k.order > order)
        .unwrap_or(*shown);
    if at == kept.len() {
        return;
    }
    let end = (*shown).min(kept.len() - 1);
    for k in (at..end).rev() {
        kept[k + 1] = kept[k];
    }
    kept[at] = KeptDirectional {
        order,
        row,
        slot,
        color,
    };
    *shown = (*shown + 1).min(kept.len());
}

/// The scene's lights, one row each. See the module documentation.
#[derive(Debug)]
pub struct LightTable {
    /// Row 0 holds no light, so no light has the id 0.
    rows: Vec<Row>,
    free: Vec<u32>,
    created: u32,
    visible: Vec<VisibleLight>,
    shadows: Vec<LightShadow>,
    /// The numbers that each new light starts with, by [`value`].
    defaults: [f32; value::LAST as usize + 1],
    /// True once the shaders can light surfaces with area lights: their tables have arrived.
    /// Until then the visible list holds no area light.
    area_ready: bool,
}

impl Default for LightTable {
    fn default() -> Self {
        Self::new()
    }
}

impl LightTable {
    /// An empty table.
    pub fn new() -> Self {
        Self {
            rows: vec![Row::FREE],
            free: Vec::new(),
            created: 0,
            visible: Vec::new(),
            shadows: Vec::new(),
            defaults: DEFAULT_VALUES,
            area_ready: false,
        }
    }

    /// Lets area lights into the visible list from the next [`LightTable::gather`], once the
    /// shaders have their tables and their builds that shade area lights, or keeps them out.
    pub fn set_area_ready(&mut self, ready: bool) {
        self.area_ready = ready;
    }

    /// True when the table holds a rectangle or tube light.
    pub fn has_area_lights(&self) -> bool {
        self.rows
            .iter()
            .any(|row| matches!(row.kind, kind::RECT | kind::TUBE))
    }

    /// True when the table holds a point, spot, rectangle or tube light: a light that a view's
    /// light clusters list. A table of directional, hemisphere and ambient lights alone needs no
    /// clusters.
    pub fn has_local_lights(&self) -> bool {
        self.rows
            .iter()
            .any(|row| matches!(row.kind, kind::POINT | kind::SPOT | kind::RECT | kind::TUBE))
    }

    /// Sets the number, by [`value`], of each light that was given none of its own, such as the
    /// shadow cascades that the quality preset gives. It reaches the lights that exist and those
    /// created from now on.
    pub fn set_default(&mut self, which: u32, number: f32) -> Result<(), CoreError> {
        *self
            .defaults
            .get_mut(which as usize)
            .ok_or(past(which, value::LAST))? = number;
        for row in self.rows.iter_mut().filter(|row| row.kind != kind::NONE) {
            if row.given & (1 << which) == 0 {
                row.values[which as usize] = number;
            }
        }
        Ok(())
    }

    /// One past the highest row: loops over rows stop here.
    pub fn rows(&self) -> u32 {
        self.rows.len() as u32
    }

    /// The number of lights.
    pub fn len(&self) -> u32 {
        self.rows() - 1 - self.free.len() as u32
    }

    /// True when the table holds no light.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Adds a light of `kind` for the scene object `object`, white with an intensity of 1 and the
    /// table's defaults of [`value`], and returns its row. Fails with [`CoreError::OutOfRange`] for
    /// a kind that [`kind`] does not name, and with [`CoreError::OutOfMemory`] when memory cannot
    /// grow.
    pub fn create(&mut self, object: Handle, light_kind: u32) -> Result<u32, CoreError> {
        if light_kind == kind::NONE || light_kind > kind::LAST {
            return Err(CoreError::OutOfRange {
                value: light_kind,
                limit: kind::LAST,
            });
        }
        let row = match self.free.pop() {
            Some(row) => row,
            None => {
                self.grow()?;
                self.rows() - 1
            }
        };
        self.rows[row as usize] = Row {
            kind: light_kind,
            object,
            order: self.created,
            colors: [[1.0; 3]; 2],
            values: self.defaults,
            given: 0,
            hero: Handle::NONE,
        };
        self.created = self.created.wrapping_add(1);
        Ok(row)
    }

    /// Adds a light for the scene object `object` with the kind, colors and numbers of `light`, and
    /// returns its row. It counts as created now, as for [`LightTable::create`]. The copy names no
    /// image ([`value::IMAGE`] is 0): the engine lets the copy share the place of `light`'s, and
    /// writes its record then. Fails with [`CoreError::InvalidHandle`] for a row that holds no light.
    pub fn duplicate(&mut self, light: u32, object: Handle) -> Result<u32, CoreError> {
        let source = *self.row(light)?;
        let row = self.create(object, source.kind)?;
        let copy = &mut self.rows[row as usize];
        copy.colors = source.colors;
        copy.values = source.values;
        copy.given = source.given;
        copy.values[value::IMAGE as usize] = 0.0;
        copy.hero = source.hero;
        Ok(row)
    }

    /// Adds a free row at the end, with room in the free list, the visible list and the shadow
    /// list for every row.
    fn grow(&mut self) -> Result<(), CoreError> {
        let rows = self.rows.len() + 1;
        let per_row = size_of::<Row>() + size_of::<VisibleLight>() + size_of::<LightShadow>();
        let out_of_memory = |_| CoreError::OutOfMemory {
            bytes: u32::try_from(rows * per_row).unwrap_or(u32::MAX),
        };
        self.free
            .try_reserve(rows - self.free.len())
            .map_err(out_of_memory)?;
        self.visible
            .try_reserve(rows - self.visible.len())
            .map_err(out_of_memory)?;
        self.shadows
            .try_reserve(rows - self.shadows.len())
            .map_err(out_of_memory)?;
        self.rows.try_reserve(1).map_err(out_of_memory)?;
        self.rows.push(Row::FREE);
        Ok(())
    }

    /// The row of a light, or [`CoreError::InvalidHandle`] for a row that holds none.
    fn row(&self, light: u32) -> Result<&Row, CoreError> {
        self.rows
            .get(light as usize)
            .filter(|row| row.kind != kind::NONE)
            .ok_or(CoreError::InvalidHandle { raw: light })
    }

    fn row_mut(&mut self, light: u32) -> Result<&mut Row, CoreError> {
        self.rows
            .get_mut(light as usize)
            .filter(|row| row.kind != kind::NONE)
            .ok_or(CoreError::InvalidHandle { raw: light })
    }

    /// Frees a light's row, for the next light created.
    pub fn destroy(&mut self, light: u32) -> Result<(), CoreError> {
        *self.row_mut(light)? = Row::FREE;
        // The table reserved room for every row when it grew.
        self.free.push(light);
        Ok(())
    }

    /// The kind of a light, or [`kind::NONE`] for a row that holds none.
    pub fn kind(&self, light: u32) -> u32 {
        self.rows
            .get(light as usize)
            .map_or(kind::NONE, |row| row.kind)
    }

    /// The scene object of a light.
    pub fn object(&self, light: u32) -> Result<Handle, CoreError> {
        Ok(self.row(light)?.object)
    }

    /// True when the range of light `light` meets the sphere of `center` and `radius`, with the
    /// light's object where the last transform update placed it. Point, spot, rectangle and tube
    /// lights have a range; the other kinds reach every place. A spot light's cone and an area
    /// light's face are not tested, so a light that meets a sphere may still leave it dark. False
    /// for a row that holds no light, and for a light whose object the scene has not created yet.
    pub fn range_meets(
        &self,
        scene: &SceneStorage,
        light: u32,
        center: [f64; 3],
        radius: f32,
    ) -> bool {
        let Ok(row) = self.row(light) else {
            return false;
        };
        if !matches!(row.kind, kind::POINT | kind::SPOT | kind::RECT | kind::TUBE) {
            return row.kind != kind::NONE;
        }
        let Some(slot) = lit_slot(scene, row.object) else {
            return false;
        };
        let at = scene.cell_position(slot, scene.parity()).absolute();
        let reach = f64::from(row.values[value::RANGE as usize]) + f64::from(radius);
        let apart = (0..3).map(|k| (at[k] - center[k]).powi(2)).sum::<f64>();
        reach >= 0.0 && apart <= reach * reach
    }

    /// The gap in meters from the point or spot light `light` to the world bounding sphere at
    /// `center` with `radius`, 0 when the light lies inside the sphere: `None` for a light of
    /// another kind, or a light whose object is gone.
    pub fn surface_gap(
        &self,
        scene: &SceneStorage,
        light: u32,
        center: [f64; 3],
        radius: f32,
    ) -> Option<f64> {
        let row = self.row(light).ok()?;
        if !matches!(row.kind, kind::POINT | kind::SPOT) {
            return None;
        }
        let slot = lit_slot(scene, row.object)?;
        let at = scene.cell_position(slot, scene.parity()).absolute();
        let apart = (0..3)
            .map(|k| (at[k] - center[k]).powi(2))
            .sum::<f64>()
            .sqrt();
        Some((apart - f64::from(radius)).max(0.0))
    }

    /// Sets one of a light's linear colors, by [`color`].
    pub fn set_color(&mut self, light: u32, which: u32, rgb: [f32; 3]) -> Result<(), CoreError> {
        let colors = &mut self.row_mut(light)?.colors;
        *colors
            .get_mut(which as usize)
            .ok_or(past(which, color::GROUND))? = rgb;
        Ok(())
    }

    /// A light's linear color, by [`color`].
    pub fn color(&self, light: u32, which: u32) -> Result<[f32; 3], CoreError> {
        let colors = &self.row(light)?.colors;
        colors
            .get(which as usize)
            .copied()
            .ok_or(past(which, color::GROUND))
    }

    /// Sets one of a light's numbers, by [`value`], which no longer follows the table's default.
    pub fn set_value(&mut self, light: u32, which: u32, number: f32) -> Result<(), CoreError> {
        let row = self.row_mut(light)?;
        *row.values
            .get_mut(which as usize)
            .ok_or(past(which, value::LAST))? = number;
        row.given |= 1 << which;
        Ok(())
    }

    /// One of a light's numbers, by [`value`].
    pub fn value(&self, light: u32, which: u32) -> Result<f32, CoreError> {
        let values = &self.row(light)?.values;
        values
            .get(which as usize)
            .copied()
            .ok_or(past(which, value::LAST))
    }

    /// Sets the object that a directional light draws a hero shadow of, or [`Handle::NONE`] to
    /// stop drawing one. Fails with [`CoreError::InvalidHandle`] for a row that holds no light.
    pub fn set_hero(&mut self, light: u32, object: Handle) -> Result<(), CoreError> {
        self.row_mut(light)?.hero = object;
        Ok(())
    }

    /// The point and spot lights that the last [`LightTable::gather`] found visible, in row order.
    pub fn visible(&self) -> &[VisibleLight] {
        &self.visible
    }

    /// The point and spot lights that cast shadows, as the last [`LightTable::gather`] found them,
    /// in row order.
    pub fn shadows(&self) -> &[LightShadow] {
        &self.shadows
    }

    /// Gathers the lights of the frame whose world output is `parity`'s, for `view`, or for no
    /// view: then every layer counts, and the visible and shadow lists stay empty. Each color it
    /// gives is multiplied by `exposure`, the frame's exposure. See the module documentation. It
    /// allocates nothing.
    pub fn gather(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        view: Option<&LightView>,
        exposure: f32,
    ) -> FrameLights {
        let mut frame = FrameLights::default();
        // One slot more than the fills, for the main light, as the table reserved room for these
        // when it grew.
        const KEPT: usize = MAX_FILL_DIRECTIONAL_LIGHTS + 1;
        let mut kept = [KeptDirectional::NONE; KEPT];
        let mut shown = 0;
        self.visible.clear();
        self.shadows.clear();
        let layers = view.map_or(ALL_LAYERS, |v| v.layers);
        let world = scene.world(parity);
        for (index, row) in self.rows.iter().enumerate().skip(1) {
            if row.kind == kind::NONE {
                continue;
            }
            let Some(slot) = lit_slot(scene, row.object) else {
                continue;
            };
            let s = slot as usize;
            if world.radii()[s] == HIDDEN_RADIUS || !shares_layer(scene.layers()[s], layers) {
                continue;
            }
            let [intensity, range, _, angle, _, bias, normal_bias, ..] = row.values;
            let lit = row.colors[color::MAIN as usize].map(|c| c * intensity * exposure);
            match row.kind {
                kind::AMBIENT => {
                    for (sum, add) in frame.ambient.iter_mut().zip(lit) {
                        *sum += add;
                    }
                }
                kind::HEMISPHERE => {
                    let ground = row.colors[color::GROUND as usize];
                    let up = up(world.matrix(s));
                    for c in 0..3 {
                        let ground = ground[c] * intensity * exposure;
                        frame.ambient[c] += 0.5 * (lit[c] + ground);
                        let half_difference = 0.5 * (lit[c] - ground);
                        for (axis, along) in frame.hemisphere.iter_mut().zip(up) {
                            axis[c] += along * half_difference;
                        }
                    }
                }
                kind::DIRECTIONAL => {
                    keep_directional(&mut kept, &mut shown, row.order, index, s, lit)
                }
                kind::POINT | kind::SPOT => {
                    let Some(view) = view else {
                        continue;
                    };
                    let placed = Placed::of(row, scene, slot, parity, view);
                    // The table reserved room for every row in both lists when it grew.
                    if scene.flags()[s] & flags::CAST_SHADOWS != 0 {
                        self.shadows.push(LightShadow {
                            light: index as u32,
                            kind: row.kind,
                            visible: if placed.seen {
                                self.visible.len() as u32
                            } else {
                                NOT_VISIBLE
                            },
                            at: placed.at,
                            // A point light's cube faces all ways, so its shadows need no draw
                            // when its pattern turns.
                            direction: if row.kind == kind::SPOT {
                                placed.direction
                            } else {
                                [0.0; 3]
                            },
                            angle: if row.kind == kind::SPOT { angle } else { 0.0 },
                            range,
                            bias,
                            normal_bias,
                            intensity: row.values[value::SHADOW_INTENSITY as usize].clamp(0.0, 1.0),
                            angular_size: row.values[value::SHADOW_ANGULAR_SIZE as usize]
                                .clamp(0.0, 0.2),
                            layers: scene.layers()[s],
                        });
                    }
                    if placed.seen {
                        self.visible
                            .push(placed.record(row, index as u32, exposure));
                    }
                }
                kind::RECT | kind::TUBE => {
                    let Some(view) = view else {
                        continue;
                    };
                    if !self.area_ready {
                        continue;
                    }
                    let placed = Placed::of(row, scene, slot, parity, view);
                    if placed.seen {
                        // The table reserved room for every row in the visible list when it grew.
                        self.visible.push(placed.area_record(
                            row,
                            index as u32,
                            world.matrix(s),
                            exposure,
                        ));
                    }
                }
                _ => {}
            }
        }
        if shown > 0 {
            let main = kept[0];
            frame.sun_direction = forward(world.matrix(main.slot));
            frame.sun_color = main.color;
            let row = &self.rows[main.row];
            let casts = scene.flags()[main.slot] & flags::CAST_SHADOWS != 0;
            frame.sun_shadow = casts.then(|| {
                // A hero object that the sketch destroyed leaves the light without one.
                let hero = (row.hero != Handle::NONE)
                    .then(|| scene.resolve(row.hero).ok())
                    .flatten();
                SunShadow::of(&row.values, scene.layers()[main.slot], hero)
            });
        }
        if shown > 1 {
            for (fill, kept) in frame.fills.iter_mut().zip(&kept[1..shown]) {
                fill.direction = forward(world.matrix(kept.slot));
                fill.color = kept.color;
            }
        }
        frame.fill_count = shown.saturating_sub(1) as u32;
        frame
    }

    /// Appends to `out` the point, spot and area lights that `view` sees, in row order, as
    /// [`LightTable::gather`] lists the camera's: positions relative to `view`'s camera, colors
    /// times `exposure`, and no shadow tile. A view other than the camera's gathers its lights
    /// with this, so the table's own lists stay the camera's. It allocates nothing while `out` has
    /// room for a record per row of the table.
    pub fn gather_view(
        &self,
        scene: &SceneStorage,
        parity: usize,
        view: &LightView,
        exposure: f32,
        out: &mut Vec<VisibleLight>,
    ) {
        let world = scene.world(parity);
        for (index, row) in self.rows.iter().enumerate().skip(1) {
            let area = matches!(row.kind, kind::RECT | kind::TUBE);
            if !(matches!(row.kind, kind::POINT | kind::SPOT) || area && self.area_ready) {
                continue;
            }
            let Some(slot) = lit_slot(scene, row.object) else {
                continue;
            };
            let s = slot as usize;
            if world.radii()[s] == HIDDEN_RADIUS || !shares_layer(scene.layers()[s], view.layers) {
                continue;
            }
            let placed = Placed::of(row, scene, slot, parity, view);
            if !placed.seen {
                continue;
            }
            out.push(if area {
                placed.area_record(row, index as u32, world.matrix(s), exposure)
            } else {
                placed.record(row, index as u32, exposure)
            });
        }
    }

    /// A key of where the lights that give light stand and which way they point, in coarse steps,
    /// for the bounce light's verdict: it comes back the same while no light crosses a step, so a
    /// light that moves a little never asks for a measure, and one that moves far does. A
    /// direction counts in [`PLACE_ANGLE_STEP`] bands of height above the horizon and of turn
    /// about the up axis, each centered on the axes and on the diagonals between them, so a light
    /// that points straight down or along an axis never sits on a step. A point, spot or area
    /// light's position counts in steps of [`PLACE_RANGE_SHARE`] of its range, the part of the
    /// scene that it lights, and its range in steps of half a doubling. A spot light's cone counts
    /// in angle steps too. Lights that are hidden or give no light count for nothing. It walks the
    /// table and allocates nothing.
    #[optimize(size)]
    pub fn place_key(&self, scene: &SceneStorage, parity: usize) -> u32 {
        let world = scene.world(parity);
        let mut key = 0x9e37_79b9_u32;
        for (index, row) in self.rows.iter().enumerate().skip(1) {
            if matches!(row.kind, kind::NONE | kind::AMBIENT) {
                continue;
            }
            let Some(slot) = lit_slot(scene, row.object) else {
                continue;
            };
            let s = slot as usize;
            let colors = if row.kind == kind::HEMISPHERE { 2 } else { 1 };
            let dark = row.colors[..colors].iter().flatten().all(|c| *c <= 0.0);
            let [intensity, range, _, angle, ..] = row.values;
            if world.radii()[s] == HIDDEN_RADIUS || intensity <= 0.0 || dark {
                continue;
            }
            let m = world.matrix(s);
            let pointing = if row.kind == kind::HEMISPHERE {
                up(m)
            } else {
                forward(m)
            };
            let mut light = mix_key(index as u32 ^ row.kind << 24, direction_step(pointing));
            if matches!(row.kind, kind::POINT | kind::SPOT | kind::RECT | kind::TUBE) {
                let step = f64::from(range) * PLACE_RANGE_SHARE;
                for at in scene.cell_position(slot, parity).absolute() {
                    let steps = if step > 0.0 {
                        (at / step).round() as i64
                    } else {
                        0
                    };
                    light = mix_key(light, steps as u32 ^ (steps >> 32) as u32);
                }
                light = mix_key(light, half_doublings(range));
                if row.kind == kind::SPOT {
                    light = mix_key(light, (angle / PLACE_ANGLE_STEP).round() as u32);
                }
            }
            key = mix_key(key, light);
        }
        key
    }
}

/// Where a point, spot or area light stands for a view: its cell position, its position relative to the
/// view's camera, the direction it points and the up axis that a spot light's map reads with, and
/// whether its range sphere meets the view's frustum.
struct Placed {
    at: CellPosition,
    relative: [f32; 3],
    direction: [f32; 3],
    up: [f32; 3],
    seen: bool,
}

impl Placed {
    /// Places the light of `row`, whose object has scene slot `slot`, for `view`. The offset from
    /// the camera to the light's grid cell is computed in 64-bit floats.
    fn of(row: &Row, scene: &SceneStorage, slot: u32, parity: usize, view: &LightView) -> Self {
        let at = scene.cell_position(slot, parity);
        let offset = view.camera.offset_to(at.cell);
        let relative: [f32; 3] = std::array::from_fn(|k| offset[k] + at.local[k]);
        let range = row.values[value::RANGE as usize];
        let seen = view
            .frustum
            .contains_sphere(relative[0], relative[1], relative[2], range);
        let (direction, up) = if row.kind == kind::SPOT {
            let direction = forward(scene.world(parity).matrix(slot as usize));
            (direction, map_up(direction))
        } else if row.values[value::IMAGE as usize] > 0.0 {
            let matrix = scene.world(parity).matrix(slot as usize);
            (up(matrix).map(|v| -v), forward(matrix))
        } else {
            ([0.0; 3], [0.0; 3])
        };
        Self {
            at,
            relative,
            direction,
            up,
            seen,
        }
    }

    /// The light's record in a visible list, with colors times `exposure` and no shadow tile.
    fn record(&self, row: &Row, light: u32, exposure: f32) -> VisibleLight {
        let [intensity, range, decay, angle, penumbra, ..] = row.values;
        let [cone_cos, penumbra_cos] = if row.kind == kind::SPOT {
            [cosine(angle), cosine(angle * (1.0 - penumbra))]
        } else {
            POINT_CONE
        };
        VisibleLight {
            position: self.relative,
            range,
            color: row.colors[color::MAIN as usize].map(|c| c * intensity * exposure),
            decay,
            direction: self.direction,
            cone_cos,
            penumbra_cos,
            kind: row.kind,
            light,
            shadow: 0.0,
            up: self.up,
            image: row.values[value::IMAGE as usize],
        }
    }

    /// The record of the area light of `row`, whose object's world matrix is `matrix`, with its
    /// color times `exposure` and its image's layer in the shadow tile's place. A rectangle's half
    /// sides lie along the matrix's X and Y axes, and a tube's half axis along its -Z axis.
    fn area_record(
        &self,
        row: &Row,
        light: u32,
        matrix: &[f32; 12],
        exposure: f32,
    ) -> VisibleLight {
        let [intensity, range, ..] = row.values;
        let [width, height, radius, image] =
            [value::WIDTH, value::HEIGHT, value::RADIUS, value::IMAGE]
                .map(|v| row.values[v as usize]);
        let (along, across, image) = if row.kind == kind::RECT {
            let (x, y) = sides(matrix);
            (
                x.map(|v| v * 0.5 * width),
                y.map(|v| v * 0.5 * height),
                image,
            )
        } else {
            let axis = forward(matrix);
            (axis.map(|v| v * 0.5 * width), [radius, 0.0, 0.0], 0.0)
        };
        VisibleLight::area(
            row.kind,
            light,
            self.relative,
            range,
            row.colors[color::MAIN as usize].map(|c| c * intensity * exposure),
            along,
            across,
            image,
        )
    }
}

/// The error for a color or number code past the last one, `limit`.
fn past(code: u32, limit: u32) -> CoreError {
    CoreError::OutOfRange { value: code, limit }
}

/// The cosine of an angle, through the 64-bit cosine that the engine's geometry already uses, so
/// the core's download carries one cosine.
fn cosine(angle: f32) -> f32 {
    f64::from(angle).cos() as f32
}

/// The angle, in radians, of one step of a light's direction in [`LightTable::place_key`]: a
/// sixteenth of a turn, 22.5 degrees, so a sun that crosses the sky from dawn to noon crosses
/// four steps, and a light that sways a few degrees crosses none.
pub const PLACE_ANGLE_STEP: f32 = std::f32::consts::PI / 8.0;

/// The share of a local light's range that one step of its position spans in
/// [`LightTable::place_key`]: a light that moves a quarter of the distance it lights moves what
/// it lights by about as much as a sun that turns one angle step.
pub const PLACE_RANGE_SHARE: f64 = 0.25;

/// The step of `direction`, a unit vector: its height above the horizon in bands of
/// [`PLACE_ANGLE_STEP`], and its turn about the up axis in 16 sectors near the horizon and 8
/// higher up, about as wide on the sky. Bands and sectors center on 0, so the axes and the
/// diagonals between them sit in the middle of one, and the bands around straight up and straight
/// down are one sector each.
fn direction_step(direction: [f32; 3]) -> u32 {
    let height = direction[1].clamp(-1.0, 1.0).asin();
    let band = (height / PLACE_ANGLE_STEP).round();
    // The sectors that fit the circle at each band's height, as multiples of 8: the circle at 45
    // and 67.5 degrees is 0.71 and 0.38 times the horizon's.
    let turns = match band.abs() as u32 {
        0 | 1 => 16.0,
        2 | 3 => 8.0,
        _ => 1.0,
    };
    let turn = direction[2]
        .atan2(direction[0])
        .rem_euclid(2.0 * std::f32::consts::PI);
    let sector = (turn / (2.0 * std::f32::consts::PI) * turns).round() % turns;
    ((band + 8.0) as u32) << 8 | sector as u32
}

/// `value` in steps of half a doubling, as the lighting state's other steps count: 0 for none.
fn half_doublings(value: f32) -> u32 {
    if value > 0.0 && value.is_finite() {
        ((value.log2() * 2.0).round() + 512.0).clamp(1.0, 1023.0) as u32
    } else {
        0
    }
}

/// `key` and `value` hashed into one, with MurmurHash3's finish, so a value moves every bit.
fn mix_key(key: u32, value: u32) -> u32 {
    let mut h = (key ^ value).wrapping_mul(0xcc9e_2d51);
    h ^= h >> 16;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^ h >> 16
}

/// The slot of a light's object, or `None` before the frame that creates the object.
fn lit_slot(scene: &SceneStorage, object: Handle) -> Option<u32> {
    scene
        .is_created(object)
        .then(|| scene.resolve(object).ok())
        .flatten()
}

/// The direction of a world matrix's -Z axis, of length 1: the way a light points. Straight down
/// when the matrix flattens the axis.
fn forward(m: &[f32; 12]) -> [f32; 3] {
    unit_or([-m[2], -m[6], -m[10]], [0.0, -1.0, 0.0])
}

/// The +Y axis of the frame that a camera looking along `direction` with the world's up axis holds:
/// the frame that a spot light's projected map reads, as three.js aims the camera that casts and
/// projects a spot light's map. The map turns with the direction alone, so rolling the light about
/// its own axis leaves the map as it is. A light that points along the world's up axis takes the
/// same small tilt as three.js's `lookAt`, which keeps the frame defined there.
fn map_up(direction: [f32; 3]) -> [f32; 3] {
    let world_up = [0.0, 1.0, 0.0];
    let mut z = direction.map(|v| -v);
    let mut x = cross(world_up, z);
    if dot(x, x) < 1e-8 {
        z[2] += 0.0001;
        z = unit_or(z, [0.0, 0.0, -1.0]);
        x = cross(world_up, z);
    }
    cross(z, unit_or(x, [1.0, 0.0, 0.0]))
}

/// The cross product of `a` and `b`.
fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// The dot product of `a` and `b`.
fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The X and Y axes of a world matrix of three rows, made unit length and at right angles to each
/// other and to its Z axis, so a scale or a shear in the matrix leaves an area light's shape as its
/// numbers give it. A matrix that flattens an axis gives the world's X and Y axes.
fn sides(m: &[f32; 12]) -> ([f32; 3], [f32; 3]) {
    let z = unit_or([m[2], m[6], m[10]], [0.0, 0.0, 1.0]);
    let x = [m[0], m[4], m[8]];
    let along = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
    let x = unit_or(
        std::array::from_fn(|k| x[k] - along * z[k]),
        [1.0, 0.0, 0.0],
    );
    let y = [
        z[1] * x[2] - z[2] * x[1],
        z[2] * x[0] - z[0] * x[2],
        z[0] * x[1] - z[1] * x[0],
    ];
    (x, y)
}

/// The +Y axis of a world matrix of three rows, scaled to length 1: the direction of a hemisphere
/// light's sky. Straight up for a matrix that squashes the axis to nothing.
fn up(m: &[f32; 12]) -> [f32; 3] {
    unit_or([m[1], m[5], m[9]], [0.0, 1.0, 0.0])
}

/// `axis` scaled to length 1, or `fallback` when it has no length or an infinite one.
fn unit_or(axis: [f32; 3], fallback: [f32; 3]) -> [f32; 3] {
    let length = axis.iter().map(|v| v * v).sum::<f32>().sqrt();
    if length > 0.0 && length.is_finite() {
        axis.map(|v| v / length)
    } else {
        fallback
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_count_from_one_and_come_back_after_a_destroy() {
        let mut table = LightTable::new();
        assert!(table.is_empty());
        let a = table.create(Handle::new(4, 0), kind::POINT).unwrap();
        let b = table.create(Handle::new(5, 0), kind::SPOT).unwrap();
        assert_eq!((a, b), (1, 2));
        assert_eq!((table.len(), table.rows()), (2, 3));
        table.destroy(a).unwrap();
        assert_eq!(table.kind(a), kind::NONE);
        assert_eq!(table.len(), 1);
        let c = table.create(Handle::new(6, 0), kind::AMBIENT).unwrap();
        assert_eq!(c, a);
        assert_eq!(table.object(c).unwrap(), Handle::new(6, 0));
        assert_eq!(table.kind(c), kind::AMBIENT);
    }

    #[test]
    fn only_point_spot_and_area_lights_count_as_local() {
        let mut table = LightTable::new();
        for global in [kind::DIRECTIONAL, kind::HEMISPHERE, kind::AMBIENT] {
            table.create(Handle::new(1, 0), global).unwrap();
        }
        assert!(!table.has_local_lights());
        for local in [kind::POINT, kind::SPOT, kind::RECT, kind::TUBE] {
            let light = table.create(Handle::new(2, 0), local).unwrap();
            assert!(table.has_local_lights(), "kind {local}");
            table.destroy(light).unwrap();
            assert!(
                !table.has_local_lights(),
                "a destroyed light of kind {local}"
            );
        }
    }

    #[test]
    fn a_light_keeps_its_hero_and_a_free_row_takes_none() {
        let mut table = LightTable::new();
        let sun = table.create(Handle::new(1, 0), kind::DIRECTIONAL).unwrap();
        assert_eq!(table.row(sun).unwrap().hero, Handle::NONE);
        table.set_hero(sun, Handle::new(9, 0)).unwrap();
        assert_eq!(table.row(sun).unwrap().hero, Handle::new(9, 0));
        table.destroy(sun).unwrap();
        assert!(table.set_hero(sun, Handle::new(9, 0)).is_err());
    }

    #[test]
    fn a_lights_hero_tile_takes_its_default_and_its_own_size() {
        let mut table = LightTable::new();
        let sun = table.create(Handle::new(1, 0), kind::DIRECTIONAL).unwrap();
        assert_eq!(table.value(sun, value::HERO_SIZE).unwrap(), 1024.0);
        table.set_value(sun, value::HERO_SIZE, 4096.0).unwrap();
        assert_eq!(table.value(sun, value::HERO_SIZE).unwrap(), 4096.0);
        // The quality preset sets the default, and a light keeps the size that it was given.
        table.set_default(value::HERO_SIZE, 2048.0).unwrap();
        let later = table.create(Handle::new(2, 0), kind::DIRECTIONAL).unwrap();
        assert_eq!(table.value(later, value::HERO_SIZE).unwrap(), 2048.0);
        assert_eq!(table.value(sun, value::HERO_SIZE).unwrap(), 4096.0);
    }

    #[test]
    fn lights_follow_a_default_until_they_get_a_number_of_their_own() {
        let mut table = LightTable::new();
        let plain = table.create(Handle::new(1, 0), kind::DIRECTIONAL).unwrap();
        let own = table.create(Handle::new(2, 0), kind::DIRECTIONAL).unwrap();
        // A number of its own counts also when it equals the default of that moment.
        let first = table.value(own, value::SHADOW_MAP_SIZE).unwrap();
        table.set_value(own, value::SHADOW_MAP_SIZE, first).unwrap();
        let plain_copy = table.duplicate(plain, Handle::new(3, 0)).unwrap();
        let own_copy = table.duplicate(own, Handle::new(4, 0)).unwrap();
        for size in [4096.0, 1024.0] {
            table.set_default(value::SHADOW_MAP_SIZE, size).unwrap();
            let map = |light| table.value(light, value::SHADOW_MAP_SIZE).unwrap();
            assert_eq!([map(plain), map(plain_copy)], [size; 2]);
            assert_eq!([map(own), map(own_copy)], [first; 2]);
        }
        // Another number of the same light still follows its default.
        table.set_default(value::SHADOW_CASCADES, 4.0).unwrap();
        assert_eq!(table.value(own, value::SHADOW_CASCADES).unwrap(), 4.0);
        assert!(table.set_default(value::LAST + 1, 1.0).is_err());
    }

    #[test]
    fn a_new_light_is_white_with_three_js_defaults() {
        let mut table = LightTable::new();
        let spot = table.create(Handle::new(1, 0), kind::SPOT).unwrap();
        assert_eq!(table.color(spot, color::MAIN).unwrap(), [1.0; 3]);
        assert_eq!(table.color(spot, color::GROUND).unwrap(), [1.0; 3]);
        assert_eq!(table.value(spot, value::INTENSITY).unwrap(), 1.0);
        assert_eq!(table.value(spot, value::DECAY).unwrap(), 2.0);
        assert_eq!(table.value(spot, value::ANGLE).unwrap(), FRAC_PI_3);
        assert_eq!(table.value(spot, value::PENUMBRA).unwrap(), 0.0);
    }

    #[test]
    fn values_and_colors_land_in_their_fields() {
        let mut table = LightTable::new();
        let light = table.create(Handle::new(1, 0), kind::HEMISPHERE).unwrap();
        table
            .set_color(light, color::MAIN, [0.1, 0.2, 0.3])
            .unwrap();
        table
            .set_color(light, color::GROUND, [0.4, 0.5, 0.6])
            .unwrap();
        for (which, number) in [(0, 2.5), (1, 12.0), (2, 1.5), (3, 0.4), (4, 0.25)] {
            table.set_value(light, which, number).unwrap();
        }
        assert_eq!(table.color(light, color::MAIN).unwrap(), [0.1, 0.2, 0.3]);
        assert_eq!(table.color(light, color::GROUND).unwrap(), [0.4, 0.5, 0.6]);
        for (which, number) in [(0, 2.5), (1, 12.0), (2, 1.5), (3, 0.4), (4, 0.25)] {
            assert_eq!(table.value(light, which).unwrap(), number);
        }
    }

    #[test]
    fn a_duplicate_copies_the_kind_colors_and_numbers_for_its_own_object() {
        let mut table = LightTable::new();
        let light = table.create(Handle::new(1, 0), kind::SPOT).unwrap();
        table
            .set_color(light, color::MAIN, [0.1, 0.2, 0.3])
            .unwrap();
        table.set_value(light, value::RANGE, 12.0).unwrap();
        table.set_value(light, value::PENUMBRA, 0.4).unwrap();
        table.set_value(light, value::IMAGE, 5.0).unwrap();
        let copy = table.duplicate(light, Handle::new(9, 0)).unwrap();
        assert_ne!(copy, light);
        assert_eq!(table.kind(copy), kind::SPOT);
        assert_eq!(table.object(copy).unwrap(), Handle::new(9, 0));
        assert_eq!(table.color(copy, color::MAIN).unwrap(), [0.1, 0.2, 0.3]);
        assert_eq!(table.value(copy, value::RANGE).unwrap(), 12.0);
        assert_eq!(table.value(copy, value::PENUMBRA).unwrap(), 0.4);
        // The image's place belongs to the source, so the copy names none until it has its own.
        assert_eq!(table.value(copy, value::IMAGE).unwrap(), 0.0);
        assert_eq!(table.value(light, value::IMAGE).unwrap(), 5.0);
        assert_eq!(
            table.duplicate(7, Handle::new(9, 0)),
            Err(CoreError::InvalidHandle { raw: 7 })
        );
    }

    #[test]
    fn calls_on_rows_without_a_light_fail() {
        let mut table = LightTable::new();
        let light = table.create(Handle::new(1, 0), kind::POINT).unwrap();
        assert_eq!(
            table.create(Handle::new(2, 0), 9),
            Err(CoreError::OutOfRange { value: 9, limit: 7 })
        );
        assert_eq!(
            table.create(Handle::new(2, 0), kind::NONE),
            Err(CoreError::OutOfRange { value: 0, limit: 7 })
        );
        assert_eq!(
            table.set_value(light, value::LAST + 1, 1.0),
            Err(CoreError::OutOfRange {
                value: value::LAST + 1,
                limit: value::LAST
            })
        );
        assert_eq!(
            table.set_color(light, 2, [1.0; 3]),
            Err(CoreError::OutOfRange { value: 2, limit: 1 })
        );
        table.destroy(light).unwrap();
        for bad in [0, light, 7] {
            let invalid = Err(CoreError::InvalidHandle { raw: bad });
            assert_eq!(table.destroy(bad), invalid);
            assert_eq!(table.set_value(bad, value::RANGE, 1.0), invalid);
            assert_eq!(table.set_color(bad, color::MAIN, [1.0; 3]), invalid);
        }
    }

    #[test]
    fn forward_is_the_minus_z_axis_of_length_one() {
        // A quarter turn back about X points -Z straight down; a scale of 3 does not lengthen it.
        let m = [
            3.0, 0.0, 0.0, 5.0, //
            0.0, 0.0, 3.0, 6.0, //
            0.0, -3.0, 0.0, 7.0,
        ];
        assert_eq!(forward(&m), [0.0, -1.0, 0.0]);
        assert_eq!(forward(&[0.0; 12]), [0.0, -1.0, 0.0]);
    }

    #[test]
    fn up_is_the_y_axis_of_length_one() {
        // The same quarter turn points +Y along -Z; a scale of 3 does not lengthen it.
        let m = [
            3.0, 0.0, 0.0, 5.0, //
            0.0, 0.0, 3.0, 6.0, //
            0.0, -3.0, 0.0, 7.0,
        ];
        assert_eq!(up(&m), [0.0, 0.0, -1.0]);
        assert_eq!(up(&[0.0; 12]), [0.0, 1.0, 0.0]);
    }

    #[test]
    fn the_ladder_rounds_up_and_holds_for_one_step() {
        let close = |a: f32, b: f32| assert!((a - b).abs() <= b * 1e-5, "{a} vs {b}");
        // 1 m is the shortest step; each next is 1.25 times the one before.
        assert_eq!(ladder_distance(0.0, 0.5), 1.0);
        assert_eq!(ladder_distance(0.0, 1.0), 1.0);
        assert_eq!(ladder_distance(0.0, 1.1), 1.25);
        close(ladder_distance(0.0, 14.0), 14.551915);
        // A raw distance inside the held step, or inside the step under it, keeps the held one.
        close(ladder_distance(14.551915, 14.0), 14.551915);
        close(ladder_distance(14.551915, 12.0), 14.551915);
        close(ladder_distance(14.551915, 11.0), 14.551915);
        close(ladder_distance(14.551915, 9.4), 14.551915);
        // A rise happens at once when the raw distance crosses the held step.
        close(ladder_distance(14.551915, 16.0), 18.189894);
        // A fall happens once the raw distance drops a whole step below the held one, to the step
        // at the raw distance.
        close(ladder_distance(14.551915, 9.2), 9.313226);
        close(ladder_distance(14.551915, 5.0), 5.960464);
    }

    #[test]
    fn a_raw_distance_that_hovers_at_a_step_boundary_keeps_one_distance() {
        // The raw distance swings just above and just below the boundary between two steps, as a
        // receiver at the edge of the view does while the camera sways. After the first frame's
        // rise, every frame keeps the same distance.
        let boundary = 11.641532;
        let mut held = 0.0;
        let mut first = None;
        for frame in 0..600 {
            let swing = if frame % 2 == 0 { 1.002 } else { 0.998 };
            let wobble = 1.0 + 0.0005 * ((frame % 7) as f32 - 3.0);
            held = ladder_distance(held, boundary * swing * wobble);
            let kept = *first.get_or_insert(held);
            assert_eq!(
                held, kept,
                "frame {frame} moved the distance from {kept} to {held}"
            );
        }
        assert!(
            (held - 14.551915).abs() < 1e-3,
            "the step above the boundary, got {held}"
        );
    }
}
