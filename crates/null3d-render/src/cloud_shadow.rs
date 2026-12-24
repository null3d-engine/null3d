//! The shadows that the sky's clouds cast on the scene.
//!
//! The pass draws a square map of the sun's light that the clouds let through, in the spare layer
//! of the frame group's shared array ([`crate::light_tables`]). Each texel stands for one ray of
//! the sun. The map lies across the rays, as the sun sees the scene, so a map as wide as the
//! shadows reach covers every point within that reach of the camera, high or low. Each of the four
//! channels holds the share of the light that one cloud layer lets through along the whole
//! ray. A receiver finds its ray, and takes from each layer the part of the shadow that the cloud
//! above it casts, so a mountain or a garden over a sea of cloud stays in the sun.
//!
//! The map follows the camera in whole texels of a grid that is fixed to the scene, so a camera
//! that moves never changes what a place in the scene reads, beyond which places the map covers.
//! The grid turns with the sun about a point near the camera. About the scene's origin, a small turn
//! would move it by many texels under a camera that is far from there.
//! It draws again, whole, in each frame whose clouds, sun or grid cell differ from the last one drawn.
//! A map drawn part by part would show the parts as steps when clouds or the sun move fast.
//!
//! The map has sky values of its own, seen from the middle of its grid. They hold the clouds of the
//! physical sky, or layers that a scene names for its shadows alone, which draw nowhere else and work
//! with any background.
//!
//! The lit shaders read the map in the code that the engine joins into them for the sun's soft
//! edges (`sun_join.wgsl`), so a scene without cloud shadows carries none of it.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, address, buffer_usage as usage, compare, format,
    layout as bind_layout, pass_flags, resource_kind, state_flags, template, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::bytes_of;
use crate::cloud_layers::{CloudLayer, CloudLayers, LayersUniform, MOST_LAYERS};
use crate::frame::{LINEAR_LEVEL, RecordError, SceneSettings, UploadArena, clamp_sampler};
use crate::physical_sky::{
    Atmosphere, BOTTOM_RADIUS, SkyUniform, UNIFORM_BYTES, cloud_group, unit,
};
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};

/// Texels along each side of the map.
pub const MAP_SIZE: u32 = 256;
/// The layer of the shared array that holds the map.
const MAP_LAYER: u32 = 0;
/// The sines of the sun's heights over which the shadows fade in. Below them the rays run so flat
/// through the clouds that every shadow smears into a long streak.
const FADE_FROM: f32 = 0.087;
const FADE_TO: f32 = 0.208;
/// Where the volumetric tier's clouds without a height of their own start and end, as shares of the
/// height that the shadows give them: the slab that `null3d::cloud_volume` marches.
const SLAB: [f32; 2] = [0.55, 1.45];
/// How the mean light under one way to draw clouds follows from their coverage and depth. The values
/// are fitted to the light that the map holds for that way.
#[derive(Clone, Copy, Debug)]
struct MeanShade {
    /// The coverages at which the clouds start to hide the sun and hide it everywhere: their noise
    /// seldom leaves the middle of its range.
    covers: [f32; 2],
    /// The mean depth of a cloud as a share of its full depth, for thin clouds.
    fill: f32,
    /// The mean depth that ever thicker clouds come near. A flat cloud has a wide soft rim, which
    /// stays thin however thick its middle is.
    most: f32,
}

/// The layers that the map marches, and those that it takes as flat sheets.
const MARCHED_LAYER: MeanShade = MeanShade {
    covers: [0.24, 0.92],
    fill: 0.6,
    most: f32::INFINITY,
};
const FLAT_LAYER: MeanShade = MeanShade {
    covers: [0.145, 1.1],
    fill: 0.94,
    most: 4.24,
};
/// The same two for the clouds that the sky draws without a height.
const MARCHED_PLAIN: MeanShade = MeanShade {
    covers: [0.4, 0.76],
    fill: 0.6,
    most: f32::INFINITY,
};
const FLAT_PLAIN: MeanShade = MeanShade {
    covers: [0.16, 1.09],
    fill: 0.36,
    most: 30.0,
};

/// The optical depth, at a density of 1, of a full unit of the clouds that the sky draws without a
/// height, as the map's shader has it.
const PLAIN_DEPTH: f32 = 12.0;
/// How many times the drawn depth of a cloud its shade counts. The sky draws every cloud thinner than
/// a real one, so that a march finds its edges. With this factor the shade agrees with the eye: a
/// cloud that hides the blue behind it leaves the ground little of the sun, and a veil leaves most.
const SHADE_DEPTH: f32 = 10.0;
/// The least depth, in kilometres, over which a receiver enters a layer's shadow, so a sheet of no
/// thickness has no hard edge in height.
const LEAST_DEPTH: f32 = 0.02;

/// How the sky's clouds shade the scene.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CloudShadows {
    /// The share of the clouds' shade that the scene draws, from 0 to 1. Above 1, the shade counts
    /// the clouds as so many times deeper.
    pub intensity: f32,
    /// How far from the camera the shadows reach, in the scene's units.
    pub distance: f32,
    /// The height above the ground, in meters, of the clouds that the sky draws without one.
    pub height: f32,
    /// Layers that cast the shadows in the place of the sky's clouds, with the time that moves them.
    pub own: Option<(CloudLayers, f32)>,
}

/// What the lit shaders read of the map, laid out as the shaders' `SunSoftClouds`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct ReceiverUniform {
    /// The direction along each side of the map, both across the sun's rays. The first has the
    /// shadows' strength with the low sun's fade after it, where 0 turns them off, and the second one
    /// over the distance that they reach.
    along: [f32; 4],
    down: [f32; 4],
    /// The camera's own place in the map, from 0 to 1 along each side, one over the map's width in
    /// the scene's units, and the map's share of its layer's width.
    place: [f32; 4],
    /// The share of each cloud layer that lies above a receiver at the camera's height, unclamped.
    above: [f32; 4],
    /// How much of that share a receiver loses for each unit it climbs.
    climb: [f32; 4],
    /// The mean light that each layer lets through, for receivers past the shadows' reach.
    mean: [f32; 4],
}

/// Bytes of the receivers' values at the end of the frame's shadow settings.
pub(crate) const RECEIVER_BYTES: u32 = std::mem::size_of::<ReceiverUniform>() as u32;
const _: () = assert!(RECEIVER_BYTES == null3d_gpu::drawlist::sizes::SHADOW_CLOUDS_BYTES);

/// The values of the map's own draw, laid out as the shaders' `CloudShadowMap`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct MapUniform {
    /// Where the ray of the map's corner meets the scene's height 0, along x and z, from where the
    /// middle ray does, or from the scene's origin for clouds that the sky draws without a height,
    /// then the width of a texel, and that height above the ground, in kilometres.
    corner: [f32; 4],
    /// How far that place moves for each texel along the map's two sides.
    steps: [f32; 4],
    /// How far a sun ray runs along x and z for each unit it climbs, the length of its path, and the
    /// height, in kilometres, of the clouds that the sky draws without one.
    sun: [f32; 4],
}

const MAP_BYTES: u32 = std::mem::size_of::<MapUniform>() as u32;

/// The GPU ids of the pass's objects.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CloudShadowIds {
    /// The uniform buffers of [`MapUniform`] and, after it, of the clouds' values.
    pub buffers: u32,
    /// The view of the map's layer.
    pub view: u32,
    /// The bind group of the map's own values, then the clouds' with the noise field, then the
    /// clouds' without it, from this id.
    pub groups: u32,
    /// The texels in the places of the noise field and, after it, of the sky's tables, which the
    /// map never reads, and their sampler.
    pub blanks: u32,
    pub blank_sampler: u32,
    /// The noise field of the volumetric cloud tier and its sampler.
    pub noise: [u32; 2],
    /// The frame's shadow settings, whose end holds the receivers' values, and the place there.
    pub settings: u32,
    pub offset: u32,
}

/// The map's draw and what the GPU holds of it.
#[derive(Debug)]
pub(crate) struct CloudShadowPass {
    ids: CloudShadowIds,
    pipeline: Option<u32>,
    /// True once the GPU has the buffers, the texels and the group without the noise field, and once
    /// it has the group with the field.
    created: bool,
    marches: bool,
    /// The array that the view shows a layer of, with its generation.
    viewed: Option<(u32, u32)>,
    /// The values that the map on the GPU was drawn with, and the values in the buffers.
    drawn: Option<Values>,
    written: Option<Values>,
    /// The receivers' values on the GPU, once a frame wrote some.
    held: Option<ReceiverUniform>,
    /// A corner of the grid's texels in the scene. It starts at the scene's origin each time that the
    /// shadows turn on, so a scene's first picture is the same each time.
    anchor: [f64; 3],
}

/// What the map draws with: its own values, and those of its clouds.
type Values = (MapUniform, SkyUniform);

/// The directions along the map's two sides, across the unit direction `sun`: the scene's x axis as
/// the sun sees it, and the one at a right angle to both. They turn smoothly as the sun moves
/// overhead.
fn across(sun: [f32; 3]) -> [[f64; 3]; 2] {
    let [x, y, z] = sun.map(f64::from);
    let length = y.hypot(z).max(1e-9);
    [
        [length, -x * y / length, -x * z / length],
        [0.0, -z / length, y / length],
    ]
}

/// The way from `anchor` to `camera`, and how far such a way goes along `side`.
fn from(anchor: [f64; 3], camera: [f32; 3]) -> [f64; 3] {
    [0, 1, 2].map(|k| f64::from(camera[k]) - anchor[k])
}
fn along(side: [f64; 3], way: [f64; 3]) -> f64 {
    side.iter().zip(way).map(|(side, way)| side * way).sum()
}

/// The corner of the grid's texels nearest to `camera`, for a grid of the directions `sides` with a
/// corner at `anchor` and texels `texel` wide. The corner that the camera is near already stays, so
/// the sun then turns the grid about it. Where the camera is in another texel, the new corner lies
/// on the same grid.
fn grid_near(anchor: [f64; 3], sides: [[f64; 3]; 2], camera: [f32; 3], texel: f64) -> [f64; 3] {
    let way = from(anchor, camera);
    let across = sides.map(|side| along(side, way));
    let whole = across.map(|across| (across / texel).round());
    // How far the corner lies from the camera along the sun's rays, where no grid tells it.
    let deep = along(way, way) - across[0] * across[0] - across[1] * across[1];
    if whole == [0.0; 2] && deep < texel * texel {
        return anchor;
    }
    let left = across_way(sides, [0, 1].map(|k| across[k] - whole[k] * texel));
    [0, 1, 2].map(|k| f64::from(camera[k]) - left[k])
}

/// The way that goes `lengths` along each of `sides`.
fn across_way(sides: [[f64; 3]; 2], lengths: [f64; 2]) -> [f64; 3] {
    [0, 1, 2].map(|k| sides[0][k] * lengths[0] + sides[1][k] * lengths[1])
}

/// `x` eased from 0 at `from` to 1 at `to`.
fn smoothstep(from: f32, to: f32, x: f32) -> f32 {
    let t = ((x - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// How strongly `shadows` darken the scene under a sun whose height has the sine `up`.
fn strength_of(shadows: &CloudShadows, up: f32) -> f32 {
    shadows.intensity.clamp(0.0, 1.0) * smoothstep(FADE_FROM, FADE_TO, up)
}

/// How many times the drawn depth of the clouds the shade of `shadows` counts.
fn depth_factor(shadows: &CloudShadows) -> f32 {
    SHADE_DEPTH * shadows.intensity.max(1.0)
}

/// The clouds that cast the shadows of `settings`, as a sky that holds them, with the steps that march
/// them, or `None` while the shadows are off or no clouds are there.
fn casting(settings: &SceneSettings) -> Option<(&CloudShadows, Atmosphere, u32)> {
    let shadows = settings.cloud_shadows()?;
    let sky = settings.clouded_sky();
    // A scene's own layers draw as sheets, which need no noise field on any background.
    if let Some((clouds, time)) = shadows.own {
        let sky = sky.unwrap_or_default();
        return Some((
            shadows,
            Atmosphere {
                clouds,
                time,
                ..sky
            },
            0,
        ));
    }
    Some((shadows, sky?, settings.cloud_steps()))
}

/// The light that a cloud of the optical depth `depth` straight up passes on to the ground under a
/// sun whose height has the sine `up`, as the map's shader works it out.
fn cloud_passes(depth: f32, up: f32) -> f32 {
    const TURNED_BACK: f32 = 0.135;
    let third = 2.0 / 3.0;
    let passed =
        third + up + (third - up) * (-depth * TURNED_BACK * (2.0 - TURNED_BACK) / up).exp();
    passed / (2.0 * third + TURNED_BACK * depth)
}

impl MeanShade {
    /// The mean light, under a sun whose height has the sine `up`, that clouds of the coverage
    /// `cover` and the optical depth `depth` straight up pass on to the ground.
    fn passes(&self, shadows: &CloudShadows, cover: f32, depth: f32, up: f32) -> f32 {
        let thin = depth * self.fill;
        let depth = if self.most.is_finite() {
            self.most * (1.0 - (-thin / self.most).exp())
        } else {
            thin
        };
        let [from, to] = self.covers;
        1.0 - smoothstep(from, to, cover) * (1.0 - cloud_passes(depth * depth_factor(shadows), up))
    }

    /// The rule for `layer`, where the map takes `steps` through the clouds that it marches.
    fn of_layer(layer: &CloudLayer, steps: u32) -> Self {
        if steps > 0 && layer.thickness > 0.0 {
            MARCHED_LAYER
        } else {
            FLAT_LAYER
        }
    }

    /// The rule for the clouds without a height.
    fn of_plain(steps: u32) -> Self {
        if steps > 0 { MARCHED_PLAIN } else { FLAT_PLAIN }
    }
}

/// The share of the sun's light that the clouds of `settings` leave to the air round `camera`: 1
/// without cloud shadows.
pub(crate) fn light_through(settings: &SceneSettings, camera: [f32; 3]) -> f32 {
    let [x, y, z, _] = settings.sun_direction();
    casting(settings).map_or(1.0, |(shadows, sky, steps)| {
        mean_light(shadows, &sky, steps, [-x, -y, -z], camera)
    })
}

/// The optical depth straight up of a full cloud among those that `sky` draws without a height.
fn plain_depth(sky: &Atmosphere) -> f32 {
    PLAIN_DEPTH * sky.cloud_density
}

/// The share of the light from `sun` that the clouds of `sky` leave to the air round `camera`. The
/// volumetric fog's sunlight takes this one value for the whole view. It is the mean over the clouds
/// near the sun as the camera sees it, worked out from each layer's coverage there and its depth. It
/// follows the banks and gaps of a wide cloud field, and changes slowly under small clouds, so no
/// single cloud's edge makes the fog blink.
fn mean_light(
    shadows: &CloudShadows,
    sky: &Atmosphere,
    steps: u32,
    sun: [f32; 3],
    camera: [f32; 3],
) -> f32 {
    let [sx, sy, sz] = unit(sun);
    let strength = strength_of(shadows, sy);
    if strength <= 0.0 {
        return 1.0;
    }
    let at = sky.place_of(camera);
    let height = at[1] as f32;
    let open = |shade: MeanShade, cover: f32, depth: f32, base: f32, top: f32| {
        let top = top.max(base + LEAST_DEPTH);
        let above = ((top - height) / (top - base)).clamp(0.0, 1.0);
        1.0 - above * (1.0 - shade.passes(shadows, cover, depth, sy))
    };
    let mut through = 1.0;
    if sky.clouds.on {
        let values = LayersUniform::of(&sky.clouds, sky.time, 1.0, at);
        let covers = values.covers([sx / sy, sz / sy]);
        for (layer, cover) in sky.clouds.drawn().iter().zip(covers) {
            let base = layer.base * 1e-3;
            let top = base + layer.thickness * 1e-3;
            let shade = MeanShade::of_layer(layer, steps);
            through *= open(shade, cover, layer.depth(), base, top);
        }
    } else {
        let [base, top] = if steps > 0 { SLAB } else { [1.0; 2] };
        let middle = shadows.height * 1e-3;
        let depth = plain_depth(sky);
        let shade = MeanShade::of_plain(steps);
        through = open(
            shade,
            sky.cloud_coverage,
            depth,
            middle * base,
            middle * top,
        );
    }
    1.0 - strength * (1.0 - through)
}

/// The map's values and the receivers' for the sky `atmosphere` lit by a light toward `sun`, seen
/// from `camera`. `share` is the map's part of its layer's width, and `steps` is above 0 where the
/// map marches the clouds' depth, and 0 where it takes each layer as a sheet. `anchor` is a corner of
/// the grid's texels in the scene, which this moves to the texel that the camera is in.
fn values_of(
    shadows: &CloudShadows,
    atmosphere: &Atmosphere,
    sun: [f32; 3],
    camera: [f32; 3],
    share: f32,
    steps: u32,
    anchor: &mut [f64; 3],
) -> Option<(Values, ReceiverUniform)> {
    let [sx, sy, sz] = unit(sun);
    let strength = strength_of(shadows, sy);
    // Where each layer starts and ends, in kilometres above the ground.
    let mut spans = [None; MOST_LAYERS];
    let mut mean = [1.0; MOST_LAYERS];
    let layered = atmosphere.clouds.on;
    for (k, layer) in atmosphere.clouds.drawn().iter().enumerate() {
        let base = layer.base * 1e-3;
        spans[k] = Some((base, base + layer.thickness * 1e-3));
        mean[k] =
            MeanShade::of_layer(layer, steps).passes(shadows, layer.coverage, layer.depth(), sy);
    }
    if !layered && atmosphere.cloud_coverage > 0.0 {
        let height = shadows.height * 1e-3;
        let depth = plain_depth(atmosphere);
        mean[0] = MeanShade::of_plain(steps).passes(shadows, atmosphere.cloud_coverage, depth, sy);
        spans[0] = Some(if steps > 0 {
            (height * SLAB[0], height * SLAB[1])
        } else {
            (height, height)
        });
    }
    if strength <= 0.0 || spans[0].is_none() || shadows.distance <= 0.0 {
        return None;
    }
    let slope = [sx / sy, sz / sy];
    let km = f64::from(atmosphere.meters_per_unit) * 1e-3;
    // The map holds the distance on each side of the camera, with a texel to spare for the grid.
    let texel = f64::from(shadows.distance) / f64::from(MAP_SIZE / 2 - 1);
    let width = texel * f64::from(MAP_SIZE);
    let sides = across([sx, sy, sz]);
    *anchor = grid_near(*anchor, sides, camera, texel);
    // Where the ray through a point across the sun's rays meets the scene's height 0.
    let foot = |[x, y, z]: [f64; 3]| {
        let up = y / f64::from(sy);
        [x - f64::from(sx) * up, z - f64::from(sz) * up]
    };
    let mut steps_on = [0.0; 4];
    let mut middle = [0.0; 2];
    let mut place = [0.0, 0.0, (1.0 / width) as f32, share];
    for (k, side) in sides.into_iter().enumerate() {
        place[k] = (along(side, from(*anchor, camera)) / width + 0.5) as f32;
        let center = along(side, *anchor);
        for (axis, step) in foot(side).into_iter().enumerate() {
            middle[axis] += step * center;
            steps_on[k * 2 + axis] = (step * texel * km) as f32;
        }
    }
    // The clouds without a height of their own have a place from the scene's origin.
    let seen = if layered { [0.0; 2] } else { middle };
    let half = (MAP_SIZE / 2) as f32;
    let corner = [
        (seen[0] * km) as f32 - half * (steps_on[0] + steps_on[2]),
        (seen[1] * km) as f32 - half * (steps_on[1] + steps_on[3]),
        (texel * km) as f32,
        atmosphere.height_of(0.0),
    ];
    let middle = [middle[0] as f32, 0.0, middle[1] as f32];
    let [side, down] = sides.map(|side| side.map(|value| value as f32));
    let height = atmosphere.height_of(camera[1]);
    let mut above = [0.0; MOST_LAYERS];
    let mut climb = [0.0; MOST_LAYERS];
    for (i, (base, top)) in spans.into_iter().flatten().enumerate() {
        let top = top.max(base + LEAST_DEPTH);
        above[i] = (top - height) / (top - base);
        climb[i] = km as f32 / (top - base);
    }
    Some((
        (
            MapUniform {
                corner,
                steps: steps_on,
                sun: [slope[0], slope[1], 1.0 / sy, shadows.height * 1e-3],
            },
            SkyUniform::of(atmosphere, BOTTOM_RADIUS, 1.0, steps, middle)
                .with_cloud_depth(depth_factor(shadows)),
        ),
        ReceiverUniform {
            along: [side[0], side[1], side[2], strength],
            down: [down[0], down[1], down[2], 1.0 / shadows.distance],
            place,
            above,
            climb,
            mean,
        },
    ))
}

impl CloudShadowPass {
    /// Bytes a frame may copy into its arena.
    pub(crate) const UPLOAD_BYTES: usize = (MAP_BYTES + UNIFORM_BYTES + RECEIVER_BYTES) as usize;

    pub(crate) fn new(ids: CloudShadowIds) -> Self {
        Self {
            ids,
            pipeline: None,
            created: false,
            marches: false,
            viewed: None,
            drawn: None,
            written: None,
            held: None,
            anchor: [0.0; 3],
        }
    }

    /// Asks `pipelines` for the map's pipeline while the scene's clouds cast shadows.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache, wanted: bool) {
        if wanted && self.pipeline.is_none() {
            self.pipeline = Some(pipelines.id(PipelineKey {
                template: template::CLOUD_SHADOW_LAYERS,
                permutation: 0,
                vertex_format: 0,
                color_format: format::RGBA16_FLOAT,
                depth_format: format::NONE,
                samples: 1,
                state: state_flags::CULL_NONE | state_flags::NO_DEPTH_TEST,
                bias: DepthBias::NONE,
            }));
        }
    }

    /// Records the frame's map, when it differs from the one on the GPU, and the receivers' values.
    /// `built` says whether the map's pipeline draws in this frame: while it does not, the
    /// receivers see no shadow.
    pub(crate) fn record(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        settings: &SceneSettings,
        camera: [f32; 3],
        built: impl Fn(u32) -> bool,
    ) -> Result<(), RecordError> {
        let array = settings
            .probes()
            .array()
            .zip(settings.probes().array_size());
        let pipeline = self.pipeline.filter(|&id| built(id));
        let made = match (casting(settings), array, pipeline) {
            (Some((shadows, atmosphere, steps)), Some((array, size)), Some(pipeline)) => {
                let [x, y, z, _] = settings.sun_direction();
                let share = MAP_SIZE as f32 / size as f32;
                let sun = [-x, -y, -z];
                let anchor = &mut self.anchor;
                values_of(shadows, &atmosphere, sun, camera, share, steps, anchor)
                    .map(|(values, receiver)| (values, receiver, array, pipeline, steps > 0))
            }
            _ => {
                self.anchor = [0.0; 3];
                None
            }
        };
        let receiver = made.map_or_else(ReceiverUniform::default, |(_, receiver, ..)| receiver);
        if let Some((values, _, array, pipeline, marches)) = made {
            self.draw_map(list, arena, values, array, pipeline, marches)?;
        }
        // The buffer starts as zeros, which turn the shadows off, so a scene that never had them
        // writes nothing.
        if self.held.unwrap_or_default() != receiver {
            let (at, bytes) = arena.push(bytes_of(&receiver))?;
            list.push(
                Op::WriteBuffer,
                &[self.ids.settings, self.ids.offset, at, bytes],
            )?;
            self.held = Some(receiver);
        }
        Ok(())
    }

    /// Makes the buffers, the texels that stand in for what the map never reads, and the groups of
    /// the map's values and of clouds without the noise field.
    fn create(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        let ids = self.ids;
        for (k, bytes) in [MAP_BYTES, UNIFORM_BYTES].into_iter().enumerate() {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffers + k as u32,
                    bytes,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
        }
        for (k, shape) in [view::D3, view::D2].into_iter().enumerate() {
            list.push(
                Op::CreateTexture,
                &[
                    ids.blanks + k as u32,
                    1,
                    1,
                    1,
                    format::RGBA8_UNORM,
                    texture_usage::TEXTURE_BINDING,
                    1,
                    1,
                    shape,
                ],
            )?;
        }
        clamp_sampler(
            list,
            ids.blank_sampler,
            address::CLAMP_TO_EDGE,
            LINEAR_LEVEL,
            0.0,
            compare::NONE,
        )?;
        list.push(
            Op::CreateBindGroup,
            &[
                ids.groups,
                bind_layout::BACKGROUND_LAYER,
                1,
                0,
                resource_kind::BUFFER,
                ids.buffers,
                0,
                MAP_BYTES,
            ],
        )?;
        self.create_group(list, 2, [ids.blanks, ids.blank_sampler])?;
        self.created = true;
        Ok(())
    }

    /// Makes the group at `place` that holds the clouds' values with the noise field `noise`.
    fn create_group(
        &self,
        list: &mut DrawList,
        place: u32,
        noise: [u32; 2],
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        list.push(
            Op::CreateBindGroup,
            &cloud_group(
                ids.groups + place,
                ids.buffers + 1,
                [ids.blanks + 1; 3],
                [ids.blank_sampler; 2],
                noise,
            ),
        )?;
        Ok(())
    }

    fn draw_map(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        values: Values,
        array: (u32, u32),
        pipeline: u32,
        marches: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            self.create(list)?;
        }
        if marches && !self.marches {
            self.create_group(list, 1, ids.noise)?;
            self.marches = true;
        }
        if self.viewed != Some(array) {
            if self.viewed.is_some() {
                list.push(Op::DestroyTexture, &[ids.view])?;
            }
            list.push(Op::CreateTextureView, &[ids.view, array.0, 0, MAP_LAYER])?;
            self.viewed = Some(array);
            self.drawn = None;
        }
        if self.drawn == Some(values) {
            return Ok(());
        }
        let (map, sky) = values;
        if self.written.map(|(map, _)| map) != Some(map) {
            let (at, bytes) = arena.push(bytes_of(&map))?;
            list.push(Op::WriteBuffer, &[ids.buffers, 0, at, bytes])?;
        }
        if self.written.map(|(_, sky)| sky) != Some(sky) {
            let (at, bytes) = arena.push(bytes_of(&sky))?;
            list.push(Op::WriteBuffer, &[ids.buffers + 1, 0, at, bytes])?;
        }
        self.written = Some(values);
        let zero = 0f32.to_bits();
        list.push(
            Op::BeginRenderPass,
            &[
                ids.view,
                NO_TARGET,
                NO_TARGET,
                zero,
                zero,
                zero,
                zero,
                zero,
                pass_flags::STORE_COLOR,
                pass_role::label(PassRole::Sky, 4),
            ],
        )?;
        // A layer may be wider than the map, which keeps to its corner.
        list.push(
            Op::SetViewport,
            &[0, 0, MAP_SIZE, MAP_SIZE, zero, 1f32.to_bits()],
        )?;
        list.push(Op::SetPipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[0, ids.groups, 0])?;
        list.push(
            Op::SetBindGroup,
            &[1, ids.groups + if marches { 1 } else { 2 }, 0],
        )?;
        list.push(Op::Draw, &[3, 1, 0, 0])?;
        list.push(Op::EndRenderPass, &[])?;
        self.drawn = Some(values);
        Ok(())
    }

    /// Forgets the GPU's objects after the thread that draws replaced the GPU.
    pub(crate) fn reset_gpu(&mut self) {
        *self = Self {
            pipeline: self.pipeline,
            ..Self::new(self.ids)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SUN: [f32; 3] = [0.5, 0.8, 0.3];

    fn sky(altitude: f32) -> Atmosphere {
        let mut clouds = CloudLayers {
            on: true,
            count: 1,
            ..CloudLayers::default()
        };
        clouds.layers[0] = CloudLayer {
            base: 1000.0,
            thickness: 500.0,
            ..CloudLayer::default()
        };
        Atmosphere {
            altitude,
            clouds,
            ..Atmosphere::default()
        }
    }

    fn shadows(distance: f32) -> CloudShadows {
        CloudShadows {
            intensity: 1.0,
            distance,
            height: 1500.0,
            own: None,
        }
    }

    fn dot(a: [f64; 3], b: [f32; 3]) -> f64 {
        a.iter().zip(b).map(|(a, b)| a * f64::from(b)).sum()
    }

    /// The place in the map, from 0 to 1 along each side, that the receivers' values give the scene's
    /// point `p`, and the place on the scene's height 0 that the map draws there, for a camera at
    /// `camera` and a sun toward `sun`.
    fn seen(camera: [f32; 3], sun: [f32; 3], p: [f32; 3]) -> ([f32; 2], [f32; 2]) {
        // Clouds without a height keep their place from the scene's origin.
        let sky = Atmosphere {
            cloud_coverage: 0.4,
            ..Atmosphere::default()
        };
        let ((map, _), r) =
            values_of(&shadows(1000.0), &sky, sun, camera, 1.0, 0, &mut [0.0; 3]).unwrap();
        let rel = [p[0] - camera[0], p[1] - camera[1], p[2] - camera[2]];
        let uv = [r.along, r.down].map(|side| [side[0], side[1], side[2]].map(f64::from));
        let uv = [0, 1].map(|k| dot(uv[k], rel) as f32 * r.place[2] + r.place[k]);
        let at = uv.map(|uv| uv * MAP_SIZE as f32);
        let plane = [0, 1].map(|axis| {
            (map.corner[axis] + map.steps[axis] * at[0] + map.steps[axis + 2] * at[1]) * 1000.0
        });
        (uv, plane)
    }

    #[test]
    fn every_point_reads_the_ray_that_reaches_it() {
        let p = [120.0, 60.0, -340.0];
        for sun in [SUN, [0.0, 1.0, 0.0], [-3.0, 0.8, 0.1]] {
            let [sx, sy, sz] = unit(sun);
            let ray = [p[0] - p[1] * sx / sy, p[2] - p[1] * sz / sy];
            for camera in [[0.0, 2.0, 0.0], [310.0, 500.0, 90.0], [-80.5, 7.0, -700.25]] {
                let (_, plane) = seen(camera, sun, p);
                for (got, want) in plane.iter().zip(ray) {
                    assert!((got - want).abs() < 0.05, "{plane:?} against {ray:?}");
                }
            }
        }
    }

    #[test]
    fn the_map_holds_every_point_within_the_shadows_reach_at_any_height() {
        for sun in [SUN, [0.0, 1.0, 0.0], [3.7, 1.0, 0.0], [-1.0, 0.2, 2.0]] {
            for ground in [0.0, 600.0, 3000.0] {
                let camera = [40.0, ground + 300.0, -90.0];
                for k in 0..64 {
                    let turn = k as f32 * 2.4;
                    let y = 1.0 - (k as f32 + 0.5) / 32.0;
                    let r = (1.0 - y * y).sqrt();
                    let p = [
                        camera[0] + 990.0 * r * turn.cos(),
                        camera[1] + 990.0 * y,
                        camera[2] + 990.0 * r * turn.sin(),
                    ];
                    let (uv, _) = seen(camera, sun, p);
                    assert!(uv.iter().all(|uv| (0.0..=1.0).contains(uv)), "{uv:?}");
                }
            }
        }
    }

    #[test]
    fn the_map_draws_again_only_when_the_camera_enters_another_cell() {
        let texel = 1000.0 / 127.0;
        let [along, _] = across(unit(SUN));
        let at = |cells: f32| {
            let camera = along.map(|side| side as f32 * cells * texel);
            values_of(
                &shadows(1000.0),
                &sky(0.0),
                SUN,
                camera,
                1.0,
                0,
                &mut [0.0; 3],
            )
            .unwrap()
            .0
        };
        let first = at(0.0);
        assert_eq!(at(0.4), first);
        let next = at(0.6);
        assert_ne!(next, first);
        assert_eq!(next.0, first.0);
    }

    #[test]
    fn a_turning_sun_moves_the_grid_evenly_far_from_the_origin() {
        // The part of a texel by which the camera's place in the map moves in each small turn.
        for far in [0.0, 200_000.0] {
            let camera = [far + 3.0, 300.0, far * 0.5 - 7.0];
            let mut anchor = [0.0; 3];
            let mut last = None;
            for step in 0..400 {
                let turn = (40.0 + step as f32 * 0.02).to_radians();
                let sun = [turn.cos(), turn.sin(), 0.3];
                let shadows = shadows(1000.0);
                let (_, r) =
                    values_of(&shadows, &sky(0.0), sun, camera, 1.0, 0, &mut anchor).unwrap();
                let place = [0, 1].map(|k| r.place[k] * MAP_SIZE as f32);
                if let Some(last) = last.replace(place) {
                    let moved: [f32; 2] = [0, 1].map(|k| (place[k] - last[k]).abs());
                    assert!(
                        moved.iter().all(|&moved| moved < 0.01),
                        "{moved:?} at {step}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_camera_that_flies_keeps_the_grid_in_its_place() {
        // Every texel's corner lies a whole count of texels from the scene's origin under a sun that
        // stands still, however the camera came there.
        let texel = 1000.0 / 127.0;
        let sides = across(unit(SUN));
        let mut anchor = [0.0; 3];
        for step in 0..500 {
            let camera = [step as f32 * 91.7, 40.0 + step as f32, step as f32 * -33.3];
            anchor = grid_near(anchor, sides, camera, texel);
            let way = from(anchor, camera);
            for side in sides {
                assert!(along(side, way).abs() <= texel * 0.5 + 1e-6);
                let cells = along(side, anchor) / texel;
                assert!((cells - cells.round()).abs() < 1e-5, "{cells} at {step}");
            }
        }
    }

    #[test]
    fn a_receiver_above_a_layer_stands_in_the_sun() {
        let above = |altitude: f32, y: f32| {
            let camera = [0.0, 10.0, 0.0];
            let (_, r) = values_of(
                &shadows(1000.0),
                &sky(altitude),
                SUN,
                camera,
                1.0,
                0,
                &mut [0.0; 3],
            )
            .unwrap();
            (r.above[0] - r.climb[0] * (y - camera[1])).clamp(0.0, 1.0)
        };
        // The clouds stand from 1000 to 1500 m.
        assert_eq!(above(0.0, 0.0), 1.0);
        assert_eq!(above(2000.0, 0.0), 0.0);
        assert_eq!(above(0.0, 1600.0), 0.0);
        assert!((above(0.0, 1250.0) - 0.5).abs() < 1e-3);
        assert_eq!(above(1400.0, -500.0), 1.0);
    }

    #[test]
    fn land_past_the_shadows_reach_takes_each_layers_mean_light() {
        let mut sky = sky(0.0);
        sky.clouds.count = 2;
        sky.clouds.layers[0].coverage = 0.6;
        let sheet = CloudLayer {
            base: 6000.0,
            thickness: 0.0,
            coverage: 0.0,
            ..CloudLayer::default()
        };
        sky.clouds.layers[1] = sheet;
        let mean = |sky: &Atmosphere| {
            let (_, r) =
                values_of(&shadows(1000.0), sky, SUN, [0.0; 3], 1.0, 0, &mut [0.0; 3]).unwrap();
            r.mean
        };
        let some = mean(&sky);
        assert!(some[0] < 0.9 && some[0] > 0.2, "{some:?}");
        // A layer without clouds, and the channels that no layer takes, pass every ray.
        assert_eq!(some[1..], [1.0; 3]);
        sky.clouds.layers[0].coverage = 1.0;
        assert!(mean(&sky)[0] < some[0]);
        // The clouds of the flat keys have a mean too.
        let flat = Atmosphere {
            cloud_coverage: 0.7,
            ..Atmosphere::default()
        };
        assert!(mean(&flat)[0] < 1.0);
        assert_eq!(mean(&flat)[1..], [1.0; 3]);
    }

    /// `x` eased as the shaders' `smoothstep` does.
    fn eased(from: f64, to: f64, x: f64) -> f64 {
        f64::from(smoothstep(from as f32, to as f32, x as f32))
    }

    #[test]
    fn far_land_takes_the_mean_light_of_flat_clouds() {
        // Gradient noise as the flat clouds draw it, with cells of `cell` at the place `p`.
        let noise = |p: [f64; 2], cell: f64, seed: u32| {
            let q = p.map(|p| p / cell);
            let base = q.map(f64::floor);
            let f = [q[0] - base[0], q[1] - base[1]];
            let u = f.map(|f| f * f * f * (f * (f * 6.0 - 15.0) + 10.0));
            let corner = |dx: f64, dy: f64| {
                let part = |salt: u32| {
                    let mut h = ((base[0] + dx) as u32)
                        .wrapping_mul(374_761_393)
                        .wrapping_add(((base[1] + dy) as u32).wrapping_mul(668_265_263))
                        .wrapping_add((seed * 2 + salt).wrapping_mul(2_246_822_519));
                    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
                    f64::from((h ^ (h >> 16)) & 0xffff) / 32767.5 - 1.0
                };
                part(0) * (f[0] - dx) + part(1) * (f[1] - dy)
            };
            let mix = |a: f64, b: f64, t: f64| a + (b - a) * t;
            1.6 * mix(
                mix(corner(0.0, 0.0), corner(1.0, 0.0), u[0]),
                mix(corner(0.0, 1.0), corner(1.0, 1.0), u[0]),
                u[1],
            )
        };
        let up = 0.7;
        for cover in [0.2, 0.45, 0.6, 0.8, 0.95] {
            for (thickness, density) in [(100.0, 0.5), (400.0, 1.0), (400.0, 2.0), (2500.0, 5.0)] {
                let layer = CloudLayer {
                    thickness,
                    density,
                    coverage: cover,
                    ..CloudLayer::default()
                };
                let full = f64::from(layer.depth());
                let mut drawn = 0.0;
                let count = 60;
                for k in 0..count * count {
                    let p = [k % count, k / count].map(|k| f64::from(k) * 13.7);
                    let shape: f64 = (0..4u32)
                        .map(|o| noise(p, 8.0 / f64::from(1 << o), o) / f64::from(1 << o))
                        .sum();
                    let weather = noise(p.map(|p| p * 0.157), 16.0, 9);
                    let cover = (f64::from(cover) + weather * 0.35).clamp(0.0, 1.0);
                    let excess = (shape * 0.7 + 0.5).clamp(0.0, 1.0) - (1.0 - cover);
                    let thick = (excess / 0.4).clamp(0.0, 1.0);
                    let opacity =
                        eased(0.0, 0.3, excess) * (1.0 - (-full * (0.2 + 0.8 * thick)).exp());
                    let depth = -(1.0 - opacity).max(1e-3).ln() as f32;
                    drawn += f64::from(cloud_passes(depth * SHADE_DEPTH, up));
                }
                let drawn = drawn / f64::from(count * count);
                let rule = FLAT_LAYER.passes(&shadows(1000.0), cover, layer.depth(), up);
                let off = (f64::from(rule) - drawn).abs();
                assert!(
                    off < 0.06,
                    "{rule} against {drawn} at {cover}, {thickness}, {density}"
                );
            }
        }
    }

    #[test]
    fn a_low_sun_and_an_empty_sky_cast_no_shadows() {
        let made = |sun: [f32; 3], sky: &Atmosphere| {
            values_of(&shadows(1000.0), sky, sun, [0.0; 3], 1.0, 0, &mut [0.0; 3])
                .map(|(_, r)| r.along[3])
        };
        assert_eq!(made([1.0, 0.05, 0.0], &sky(0.0)), None);
        let low = made([1.0, 0.15, 0.0], &sky(0.0)).unwrap();
        assert!(low > 0.0 && low < 1.0);
        assert_eq!(made([1.0, 0.3, 0.0], &sky(0.0)), Some(1.0));
        let empty = Atmosphere {
            cloud_coverage: 0.0,
            ..Atmosphere::default()
        };
        assert_eq!(made(SUN, &empty), None);
    }

    #[test]
    fn clouds_without_a_height_stand_at_the_one_that_the_shadows_name() {
        let sky = Atmosphere {
            cloud_coverage: 0.4,
            ..Atmosphere::default()
        };
        let camera = [300.0, 10.0, -200.0];
        let (_, r) = values_of(&shadows(1000.0), &sky, SUN, camera, 1.0, 0, &mut [0.0; 3]).unwrap();
        let above = |y: f32| (r.above[0] - r.climb[0] * (y - camera[1])).clamp(0.0, 1.0);
        assert_eq!((above(1400.0), above(1600.0)), (1.0, 0.0));
        // The volumetric tier's clouds fill a slab about that height.
        let (_, r) =
            values_of(&shadows(1000.0), &sky, SUN, camera, 1.0, 48, &mut [0.0; 3]).unwrap();
        let above = |y: f32| (r.above[0] - r.climb[0] * (y - camera[1])).clamp(0.0, 1.0);
        assert_eq!((above(800.0), above(2200.0)), (1.0, 0.0));
        assert!((above(1500.0) - 0.5).abs() < 1e-3);
        assert_eq!((r.above[1], r.climb[1]), (0.0, 0.0));
    }

    #[test]
    fn the_fog_takes_the_shade_of_the_clouds_over_the_camera() {
        let through = |coverage: f32, altitude: f32, shadows: CloudShadows| {
            let mut sky = sky(altitude);
            sky.clouds.layers[0].coverage = coverage;
            mean_light(&shadows, &sky, 0, SUN, [0.0; 3])
        };
        let on = shadows(1000.0);
        assert_eq!(through(0.0, 0.0, on), 1.0);
        let [some, whole] = [0.5, 1.0].map(|coverage| through(coverage, 0.0, on));
        assert!(whole < some && some < 1.0, "{whole} {some}");
        assert!(whole > 0.05, "a thick cloud still passes light: {whole}");
        // Half the strength takes half the shade, and a camera over the clouds sees none.
        let half = CloudShadows {
            intensity: 0.5,
            ..shadows(1000.0)
        };
        assert!((through(1.0, 0.0, half) - (1.0 + whole) / 2.0).abs() < 1e-5);
        assert_eq!(through(1.0, 2000.0, on), 1.0);
        // Above the whole strength the clouds count as deeper, and still pass some light.
        let deep = CloudShadows {
            intensity: 2.0,
            ..shadows(1000.0)
        };
        assert!((0.03..whole).contains(&through(1.0, 0.0, deep)));
    }

    #[test]
    fn the_fogs_shade_has_no_step_as_the_camera_climbs_or_the_sun_turns() {
        let mut sky = sky(0.0);
        sky.clouds.layers[0].coverage = 0.8;
        let mut last = [None; 2];
        let mut step = |k: usize, now: f32, what: f32| {
            let before: f32 = last[k].replace(now).unwrap_or(now);
            assert!((now - before).abs() < 0.03, "{before} to {now} at {what}");
        };
        for meters in (0..2000).step_by(10) {
            let camera = [0.0, meters as f32, 0.0];
            let light = mean_light(&shadows(1000.0), &sky, 0, SUN, camera);
            step(0, light, meters as f32);
        }
        for tenths in 0..900 {
            let up = (tenths as f32 * 0.1).to_radians();
            let sun = [up.cos(), up.sin(), 0.0];
            step(
                1,
                mean_light(&shadows(1000.0), &sky, 0, sun, [0.0; 3]),
                tenths as f32,
            );
        }
        assert_eq!(last[0], Some(1.0), "over the clouds the air is lit whole");
    }

    #[test]
    fn the_fog_takes_the_shade_of_every_layer_over_it() {
        let mut one = sky(0.0);
        one.clouds.layers[0].coverage = 1.0;
        let mut two = one;
        two.clouds.count = 2;
        two.clouds.layers[1] = CloudLayer {
            base: 3000.0,
            ..one.clouds.layers[0]
        };
        let light = |sky: &Atmosphere, height: f32| {
            mean_light(&shadows(1000.0), sky, 0, SUN, [0.0, height, 0.0])
        };
        assert!(light(&two, 0.0) < light(&one, 0.0));
        // Between the two layers only the upper one shades the air.
        assert!(light(&two, 2000.0) > light(&two, 0.0));
        assert!(light(&two, 2000.0) < 1.0);
    }

    #[test]
    fn a_camera_far_from_the_origin_reads_the_same_rays() {
        let p = [120.0, 60.0, -340.0];
        for far in [0.0, 100_000.0] {
            let camera = [far + 10.0, 2.0, far - 20.0];
            let there = [far + p[0], p[1], far + p[2]];
            let (_, plane) = seen(camera, SUN, there);
            let [sx, sy, sz] = unit(SUN);
            let ray = [there[0] - p[1] * sx / sy, there[2] - p[1] * sz / sy];
            // A texel of the map is about 8 units wide.
            for (got, want) in plane.iter().zip(ray) {
                assert!((got - want).abs() < 0.4, "{plane:?} against {ray:?}");
            }
        }
    }

    #[test]
    fn each_layer_shades_a_receiver_by_its_own_height() {
        let mut sky = sky(0.0);
        sky.clouds.count = 2;
        sky.clouds.layers[1] = CloudLayer {
            base: 3000.0,
            thickness: 1000.0,
            ..sky.clouds.layers[0]
        };
        let (_, r) =
            values_of(&shadows(1000.0), &sky, SUN, [0.0; 3], 1.0, 0, &mut [0.0; 3]).unwrap();
        let above = |y: f32| [0, 1].map(|k| (r.above[k] - r.climb[k] * y).clamp(0.0, 1.0));
        assert_eq!(above(0.0), [1.0, 1.0]);
        assert_eq!(above(2000.0), [0.0, 1.0]);
        assert_eq!(above(4500.0), [0.0, 0.0]);
    }

    #[test]
    fn a_shade_above_its_whole_strength_counts_the_clouds_as_deeper() {
        let values = |intensity: f32| {
            let shadows = CloudShadows {
                intensity,
                ..shadows(1000.0)
            };
            values_of(&shadows, &sky(0.0), SUN, [0.0; 3], 1.0, 1, &mut [0.0; 3]).expect("a map")
        };
        let ((_, whole), at_whole) = values(1.0);
        let ((_, deep), at_deep) = values(2.0);
        let ((_, half), at_half) = values(0.5);
        assert_eq!(deep, whole.with_cloud_depth(SHADE_DEPTH * 2.0));
        assert_eq!(half, whole);
        assert_eq!(at_deep.along[3], at_whole.along[3]);
        assert_eq!(at_half.along[3], at_whole.along[3] * 0.5);
    }

    #[test]
    fn a_cloud_that_hides_the_sky_shades_the_ground_and_a_veil_hardly_does() {
        // The light under a sun half way up, by the share of the blue that the drawn cloud hides.
        let left = |hidden: f32| cloud_passes(-(1.0 - hidden).ln() * SHADE_DEPTH, 0.7);
        assert!(left(0.05) > 0.9);
        assert!(left(0.95) < 0.3);
        assert!(left(0.999) > 0.1, "no cloud blackens the ground");
    }

    #[test]
    fn the_fog_does_not_pump_as_the_clouds_drift() {
        let mut sky = sky(0.0);
        sky.clouds.wind = 20.0;
        sky.clouds.layers[0].size = 700.0;
        let mut last = None;
        for second in 0..1800 {
            sky.time = second as f32;
            let now = mean_light(&shadows(1000.0), &sky, 0, SUN, [0.0; 3]);
            if let Some(last) = last {
                let moved: f32 = now - last;
                assert!(moved.abs() < 0.01, "{moved} in second {second}");
            }
            last = Some(now);
        }
    }

    #[test]
    fn the_shade_reads_the_clouds_that_the_sky_marches() {
        let source = include_str!("../../null3d-shaders/wgsl/lib/cloud_volume.wgsl");
        // The view's march and the shade's each hold these, so a change to one must reach the other.
        for shared in [
            "smoothstep(0.0, 0.22, height) * (1.0 - smoothstep(0.72, 1.0, height))",
            "let vertical = height * 16.0 + drift * 0.15;",
            "let shape = n.r * 0.65 + n.g * 0.35;",
            "cloud_body(shape + n.b * 0.12 - threshold, cloud_lost_variance(level))",
            "(0.55 + 0.9 * height)",
        ] {
            assert_eq!(source.matches(shared).count(), 2, "{shared}");
        }
        assert!(source.contains("plane * 0.55") && source.contains("plane * 0.9;"));
        assert_eq!(SLAB, [0.55, 0.55 + 0.9]);
    }
}
