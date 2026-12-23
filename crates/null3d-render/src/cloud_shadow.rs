//! The shadows that the sky's clouds cast on the scene.
//!
//! The pass draws a square map of the sun's light that the clouds let through, in the spare layer
//! of the frame group's shared array ([`crate::light_tables`]). Each texel stands for one ray of
//! the sun, named by the place where the ray meets the plane at the scene's height 0. Each of the
//! four channels holds the share of the light that one cloud layer lets through along the whole
//! ray. A receiver finds its ray, and takes from each layer the part of the shadow that the cloud
//! above it casts, so a mountain or a garden over a sea of cloud stays in the sun.
//!
//! The map follows the camera in whole texels of a grid that is fixed to the scene, so a camera
//! that moves never changes what a place on the ground reads, beyond which places the map covers.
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
use crate::cloud_layers::{CloudKind, CloudLayers, MOST_LAYERS};
use crate::frame::{LINEAR_LEVEL, RecordError, SceneSettings, UploadArena, clamp_sampler};
use crate::physical_sky::{
    Atmosphere, BOTTOM_RADIUS, PhysicalSkyPass, SkyUniform, UNIFORM_BYTES, cloud_group, unit,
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
/// The least depth, in kilometres, over which a receiver enters a layer's shadow, so a sheet of no
/// thickness has no hard edge in height.
const LEAST_DEPTH: f32 = 0.02;

/// How the sky's clouds shade the scene.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CloudShadows {
    /// The share of the clouds' shade that the scene draws, from 0 to 1.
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
    /// How far a sun ray runs along x and z for each unit it climbs, the shadows' strength with the
    /// low sun's fade, and one over the distance that they reach. A strength of 0 turns them off.
    sun: [f32; 4],
    /// The camera's own place in the map, from 0 to 1 along each side, one over the map's width in
    /// the scene's units, and the map's share of its layer's width.
    place: [f32; 4],
    /// The share of each cloud layer that lies above a receiver at the camera's height, unclamped.
    above: [f32; 4],
    /// How much of that share a receiver loses for each unit it climbs.
    climb: [f32; 4],
}

/// Bytes of the receivers' values at the end of the frame's shadow settings.
pub(crate) const RECEIVER_BYTES: u32 = std::mem::size_of::<ReceiverUniform>() as u32;

/// The values of the map's own draw, laid out as the shaders' `CloudShadowMap`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct MapUniform {
    /// The place of the map's corner along x and z, from the middle of the map, or from the scene's
    /// origin for clouds that the sky draws without a height, then the width of a texel, and the
    /// height of the plane that the map lies on, in kilometres.
    corner: [f32; 4],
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
}

/// What the map draws with: its own values, and those of its clouds.
type Values = (MapUniform, SkyUniform);

/// The map's values and the receivers' for the sky `atmosphere` lit by a light toward `sun`, seen
/// from `camera`. `share` is the map's part of its layer's width, and `steps` is above 0 where the
/// map marches the clouds' depth, and 0 where it takes each layer as a sheet.
fn values_of(
    shadows: &CloudShadows,
    atmosphere: &Atmosphere,
    sun: [f32; 3],
    camera: [f32; 3],
    share: f32,
    steps: u32,
) -> Option<(Values, ReceiverUniform)> {
    let [sx, sy, sz] = unit(sun);
    let fade = ((sy - FADE_FROM) / (FADE_TO - FADE_FROM)).clamp(0.0, 1.0);
    let strength = shadows.intensity.clamp(0.0, 1.0) * fade * fade * (3.0 - 2.0 * fade);
    // Where each layer starts and ends, in kilometres above the ground.
    let mut spans = [None; MOST_LAYERS];
    let mut depths = [CloudKind::Cumulus.real_depth(); MOST_LAYERS];
    let layered = atmosphere.clouds.on;
    for (k, layer) in atmosphere.clouds.drawn().iter().enumerate() {
        let base = layer.base * 1e-3;
        spans[k] = Some((base, base + layer.thickness * 1e-3));
        depths[k] = layer.kind.real_depth();
    }
    if !layered && atmosphere.cloud_coverage > 0.0 {
        spans[0] = Some((shadows.height * 1e-3, 0.0));
    }
    if strength <= 0.0 || spans[0].is_none() || shadows.distance <= 0.0 {
        return None;
    }
    let slope = [sx / sy, sz / sy];
    let km = f64::from(atmosphere.meters_per_unit) * 1e-3;
    // The map holds the distance on each side of the camera, with a texel to spare for the grid.
    let texel = f64::from(shadows.distance) / f64::from(MAP_SIZE / 2 - 1);
    let width = texel * f64::from(MAP_SIZE);
    let mut corner = [0.0; 4];
    let mut middle = [0.0; 3];
    let mut place = [0.0; 4];
    for (axis, at) in [camera[0], camera[2]]
        .into_iter()
        .map(f64::from)
        .enumerate()
    {
        let center = (at / texel).round() * texel;
        let from = center - f64::from(MAP_SIZE / 2) * texel;
        middle[axis * 2] = center as f32;
        // The clouds without a height of their own have a place from the scene's origin.
        let seen = if layered { center } else { 0.0 };
        corner[axis] = ((from - seen) * km) as f32;
        let ray = at - f64::from(slope[axis]) * f64::from(camera[1]);
        place[axis] = ((ray - from) / width) as f32;
    }
    corner[2] = (texel * km) as f32;
    corner[3] = atmosphere.height_of(0.0);
    place[2] = (1.0 / width) as f32;
    place[3] = share;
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
                sun: [slope[0], slope[1], 1.0 / sy, shadows.height * 1e-3],
            },
            SkyUniform::of(atmosphere, BOTTOM_RADIUS, 1.0, steps, middle).with_depths(depths),
        ),
        ReceiverUniform {
            sun: [slope[0], slope[1], strength, 1.0 / shadows.distance],
            place,
            above,
            climb,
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
        sky: &PhysicalSkyPass,
        camera: [f32; 3],
        built: impl Fn(u32) -> bool,
    ) -> Result<(), RecordError> {
        let array = settings
            .probes()
            .array()
            .zip(settings.probes().array_size());
        let pipeline = self.pipeline.filter(|&id| built(id));
        let marches = if sky.cloud_group().is_some() {
            settings.cloud_steps()
        } else {
            0
        };
        let clouds = settings.cloud_shadows().and_then(|shadows| {
            let sky = settings.clouded_sky();
            // A scene's own layers draw as sheets, which need no noise field on any background.
            match shadows.own {
                Some((clouds, time)) => {
                    let sky = sky.unwrap_or_default();
                    Some((
                        shadows,
                        Atmosphere {
                            clouds,
                            time,
                            ..sky
                        },
                        0,
                    ))
                }
                None => sky.map(|sky| (shadows, sky, marches)),
            }
        });
        let made = match (clouds, array, pipeline) {
            (Some((shadows, atmosphere, steps)), Some((array, size)), Some(pipeline)) => {
                let [x, y, z, _] = settings.sun_direction();
                let share = MAP_SIZE as f32 / size as f32;
                values_of(shadows, &atmosphere, [-x, -y, -z], camera, share, steps)
                    .map(|(values, receiver)| (values, receiver, array, pipeline, steps > 0))
            }
            _ => None,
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
    use crate::cloud_layers::{CloudLayer, CloudLayers};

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

    /// The middle of the map along one side, for a camera at `at` and shadows that reach `distance`.
    fn grid(at: f32, distance: f32) -> f32 {
        let texel = distance / (MAP_SIZE / 2 - 1) as f32;
        (at / texel).round() * texel
    }

    /// Where the receivers' values put the scene's point `p`, and the scene's place on the map's
    /// plane that the map draws there, for a camera at `camera`.
    fn seen(camera: [f32; 3], p: [f32; 3]) -> ([f32; 2], [f32; 2]) {
        let ((map, _), receiver) =
            values_of(&shadows(1000.0), &sky(0.0), SUN, camera, 1.0, 0).unwrap();
        let rel = [p[0] - camera[0], p[1] - camera[1], p[2] - camera[2]];
        let uv = [0, 1].map(|axis| {
            (rel[axis * 2] - receiver.sun[axis] * rel[1]) * receiver.place[2] + receiver.place[axis]
        });
        let plane = [0, 1].map(|axis| {
            let across = map.corner[axis] + uv[axis] * MAP_SIZE as f32 * map.corner[2];
            grid(camera[axis * 2], 1000.0) + across * 1000.0
        });
        (uv, plane)
    }

    #[test]
    fn every_point_reads_the_ray_that_reaches_it() {
        let p = [120.0, 60.0, -340.0];
        let [sx, sy, sz] = unit(SUN);
        let ray = [p[0] - p[1] * sx / sy, p[2] - p[1] * sz / sy];
        for camera in [[0.0, 2.0, 0.0], [310.0, 500.0, 90.0], [-80.5, 7.0, -700.25]] {
            let (_, plane) = seen(camera, p);
            for (got, want) in plane.iter().zip(ray) {
                assert!((got - want).abs() < 0.02, "{plane:?} against {ray:?}");
            }
        }
    }

    #[test]
    fn the_map_draws_again_only_when_the_camera_enters_another_cell() {
        let texel = 1000.0 / 127.0;
        let at = |x: f32, y: f32| {
            let camera = [x, y, 5.0];
            values_of(&shadows(1000.0), &sky(0.0), SUN, camera, 1.0, 0)
                .unwrap()
                .0
        };
        let first = at(0.0, 20.0);
        assert_eq!(at(texel * 0.4, 90.0), first);
        let next = at(texel * 0.6, 20.0);
        assert_ne!(next, first);
        assert_eq!(next.0, first.0);
    }

    #[test]
    fn a_receiver_above_a_layer_stands_in_the_sun() {
        let above = |altitude: f32, y: f32| {
            let camera = [0.0, 10.0, 0.0];
            let (_, r) = values_of(&shadows(1000.0), &sky(altitude), SUN, camera, 1.0, 0).unwrap();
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
    fn a_low_sun_and_an_empty_sky_cast_no_shadows() {
        let made = |sun: [f32; 3], sky: &Atmosphere| {
            values_of(&shadows(1000.0), sky, sun, [0.0; 3], 1.0, 0).map(|(_, r)| r.sun[2])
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
        let ((map, _), r) = values_of(&shadows(1000.0), &sky, SUN, camera, 1.0, 0).unwrap();
        let above = |y: f32| (r.above[0] - r.climb[0] * (y - camera[1])).clamp(0.0, 1.0);
        assert_eq!((above(1400.0), above(1600.0)), (1.0, 0.0));
        // The map's corner stands half the map from the camera, counted from the scene's origin.
        let half = MAP_SIZE as f32 / 2.0 * map.corner[2];
        assert!((map.corner[0] + half - 0.3).abs() < map.corner[2]);
        assert!((map.corner[1] + half + 0.2).abs() < map.corner[2]);
        assert_eq!((r.above[1], r.climb[1]), (0.0, 0.0));
    }
}
