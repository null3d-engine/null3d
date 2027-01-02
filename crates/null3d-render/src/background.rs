//! Backgrounds: what the camera's view draws behind every object, as three.js draws
//! `scene.background`. A background is one of five sources:
//!
//! - A texture, which covers the whole view and stretches to its size, with its first row at the
//!   bottom, as it sits on a plane.
//! - An environment map (see [`crate::environment`]), read in each pixel's direction at the level
//!   that holds the blur's roughness, as three.js reads its PMREM with `backgroundBlurriness`.
//! - A cube map of six images, read in each pixel's direction. Like three.js, it reads the map
//!   mirrored across x, as three.js's `CubeTextureLoader` maps are seen from inside the cube.
//! - three.js's analytic sky (`Sky` in its examples), from the sun's position, the air's
//!   scattering and the clouds.
//! - The physical sky ([`crate::physical_sky`]), from its tables, which its own pass draws and
//!   binds. It draws once every table holds the frame's sky.
//!
//! A plain background color is the clear color of the view's targets, and draws nothing, apart
//! from one case. On the 8-bit path with the vignette on, the scene shaders darken their light by
//! the vignette before their tone mapping, and the clear would leave the color as it is. There the
//! pass draws the color as a background too, with the cube map's pipeline and its plain color, so
//! the vignette darkens it before the tone mapping as the final pass does on the HDR path.
//!
//! An add-on's sky layer draws right after the background: a box around the camera at the far
//! plane, whose fragments call the add-on's `skyLayer` function over the core sky (see
//! [`SkyLayer`]). It takes the background's place and depth state, so it draws over the sky and
//! under every object, and it draws nothing where the background draws nothing.
//!
//! Each draws at the far plane in the camera's opaque pass, after the opaque objects and before
//! the transparent ones, with the depth test on and no depth write. It shades only the pixels
//! where no object wrote depth, so a costly background such as the sky costs nothing where objects
//! cover it. Drawn first, it would shade the whole view on GPUs that do not drop the fragments that
//! later objects cover. A depth write would store the far plane where the target already holds
//! it, so it writes none. On a Galaxy S25 (Adreno 830), a scene pass with a background takes about
//! 4.8 ms more GPU time, but any other extra object costs the same, so the background's order,
//! shape and depth state do not change it (D-68). While an opaque material writes no depth, the
//! background draws first with no depth test instead, as three.js draws `scene.background`, so
//! that material still shows over it. Its color goes into the scene color like an object's, so
//! exposure and tone mapping change it too: its shader multiplies the exposure into its light,
//! with the background's intensity, as three.js's `backgroundIntensity`.
//!
//! The texture draws as one triangle over the whole target. It binds the bind group of the
//! texture's array and sampler, as materials bind their maps, and names the texture's layer by its
//! first vertex: the shader reads the layer as its vertex index divided by three. The cube map and
//! the sky draw as a box around the camera, as three.js draws them, so each fragment's direction
//! comes from the view's own matrix. An orthographic camera's view rays are parallel, so the box
//! becomes one triangle over the view in the view's direction.
//!
//! The pass keeps a small uniform buffer of the background's values, written only when they
//! change, and a bind group of the buffer, the cube texture and its sampler. The texture
//! background reads the buffer for its intensity alone. The pipeline exists from the frame after
//! the sketch sets the background, so it builds while a texture loads. Until the texture's texels
//! are on the GPU, and once the texture is destroyed, the pass draws nothing, and the view shows
//! the background color.

use null3d_core::handle::Handle;
use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, layout as bind_layout, resource_kind, sizes, state_flags,
    template,
};

use crate::bloom::bytes_of;
use crate::cloud_history::{CloudHistory, CloudHistoryIds, CloudSteps, HISTORIES};
use crate::environment::inverse_rotation;
use crate::frame::{RecordError, SceneSettings, UploadArena, bind_frame_group};
use crate::id_table::IdRow;
use crate::physical_sky::Atmosphere;
use crate::pipelines::{DepthBias, DrawKey, PassTargets, PipelineCache};

/// What a background shows, and the texture it reads.
// The physical sky carries its cloud layers. A frame copies and compares the background whole, and
// a box would cost that copy an allocation.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BackgroundSource {
    /// A 2D texture that fills the view.
    Texture(Handle),
    /// The cube texture of an environment map, whose levels hold its light for each roughness.
    Environment(Handle),
    /// A cube texture of six images, of one level.
    Cubemap(Handle),
    /// three.js's analytic sky.
    Sky(Sky),
    /// The physical sky.
    Atmosphere(Atmosphere),
}

impl BackgroundSource {
    /// The texture that a material may show too, or `Handle::NONE`. A cube texture belongs to
    /// another table of handles, which no material reads.
    pub(crate) fn texture(&self) -> Handle {
        match self {
            Self::Texture(texture) => *texture,
            _ => Handle::NONE,
        }
    }
}

/// The scene's background as the sketch sets it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Background {
    pub source: BackgroundSource,
    /// The factor of the background's light, as three.js's `scene.backgroundIntensity`.
    pub intensity: f32,
    /// How much an environment blurs, as a roughness from 0 to 1, as three.js's
    /// `scene.backgroundBlurriness`. Other sources ignore it.
    pub blur: f32,
    /// The turn of a cube map or an environment about the scene, as Euler angles in radians in
    /// three.js's default order, X then Y then Z, as `scene.backgroundRotation`.
    pub rotation: [f32; 3],
    /// What of the sun the sky draws: 1 while no sky layer hides it, and less as a layer covers it.
    /// It scales the disc and its glow, and leaves the directional light's intensity alone.
    pub sun_visibility: f32,
}

/// three.js's sky, with the names of its uniforms.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sky {
    /// A point toward the sun. Its direction places the sun, and its height fades the sun once it
    /// sinks hundreds of thousands of units below the horizon, as three.js's `sunPosition`.
    pub sun_position: [f32; 3],
    pub turbidity: f32,
    pub rayleigh: f32,
    pub mie_coefficient: f32,
    pub mie_directional_g: f32,
    pub cloud_scale: f32,
    pub cloud_speed: f32,
    pub cloud_coverage: f32,
    pub cloud_density: f32,
    pub cloud_elevation: f32,
    /// The time in seconds that moves the clouds.
    pub time: f32,
    /// True where the sky shows the sun's disc.
    pub sun_disc: bool,
    /// How many times smaller than three.js's disc the area of the sun's disc is, with as many times
    /// the brightness, so its whole light stays the same. 1 is three.js's disc.
    pub disc_focus: f32,
    /// A point toward the sun of a second sky, whose light adds to this sky's at
    /// `second_sky_weight`, with the same air and clouds. A weight of 0 draws no second sky.
    pub second_sun_position: [f32; 3],
    pub second_sky_weight: f32,
}

/// What moves the core sky's clouds: the sky's time in seconds, and the speed, the scale and the
/// elevation that turn a change of the time into the clouds' drift across the sky.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CloudClock {
    pub(crate) time: f32,
    pub(crate) speed: f32,
    pub(crate) scale: f32,
    pub(crate) elevation: f32,
}

impl Background {
    /// The core sky's cloud clock. A background that draws no sky has none.
    pub(crate) fn cloud_clock(&self) -> Option<CloudClock> {
        let (time, speed, scale, elevation) = match self.source {
            BackgroundSource::Sky(sky) => (
                sky.time,
                sky.cloud_speed,
                sky.cloud_scale,
                sky.cloud_elevation,
            ),
            BackgroundSource::Atmosphere(atmosphere) => (
                atmosphere.time,
                atmosphere.cloud_speed,
                atmosphere.cloud_scale,
                atmosphere.cloud_elevation,
            ),
            BackgroundSource::Texture(_)
            | BackgroundSource::Environment(_)
            | BackgroundSource::Cubemap(_) => return None,
        };
        Some(CloudClock {
            time,
            speed,
            scale,
            elevation,
        })
    }

    /// The background with the core sky's time at `time`. A background that draws no sky stays
    /// as it is.
    pub(crate) fn at_time(&self, time: f32) -> Self {
        let mut background = *self;
        match &mut background.source {
            BackgroundSource::Sky(sky) => sky.time = time,
            BackgroundSource::Atmosphere(atmosphere) => atmosphere.time = time,
            BackgroundSource::Texture(_)
            | BackgroundSource::Environment(_)
            | BackgroundSource::Cubemap(_) => {}
        }
        background
    }

    /// The core sky's cloud coverage, density, elevation and scale, as a sky layer reads them. A
    /// background that draws no sky has none.
    pub fn clouds(&self) -> [f32; 4] {
        match self.source {
            BackgroundSource::Sky(sky) => [
                sky.cloud_coverage,
                sky.cloud_density,
                sky.cloud_elevation,
                sky.cloud_scale,
            ],
            BackgroundSource::Atmosphere(atmosphere) => [
                atmosphere.cloud_coverage,
                atmosphere.cloud_density,
                atmosphere.cloud_elevation,
                atmosphere.cloud_scale,
            ],
            BackgroundSource::Texture(_)
            | BackgroundSource::Environment(_)
            | BackgroundSource::Cubemap(_) => [0.0; 4],
        }
    }
}

impl Sky {
    /// The second sun's heading about +Y and elevation, in radians, as the shaders read it from
    /// the spare values of the clouds' place. Both are 0 without a second sky.
    pub(crate) fn second_angles(&self) -> [f32; 2] {
        if self.second_sky_weight <= 0.0 {
            return [0.0, 0.0];
        }
        let [x, y, z] = self.second_sun_position;
        let length = (x * x + y * y + z * z).sqrt().max(1e-9);
        [z.atan2(x), (y / length).clamp(-1.0, 1.0).asin()]
    }

    /// The sky of the second sun alone.
    pub(crate) fn second(&self) -> Self {
        Self {
            sun_position: self.second_sun_position,
            second_sky_weight: 0.0,
            ..*self
        }
    }
}

impl Default for Sky {
    /// three.js's defaults, with the sun on the horizon at +Z.
    fn default() -> Self {
        Self {
            sun_position: [0.0, 0.0, 1.0],
            turbidity: 2.0,
            rayleigh: 1.0,
            mie_coefficient: 0.005,
            mie_directional_g: 0.8,
            cloud_scale: 0.0002,
            cloud_speed: 0.00002,
            cloud_coverage: 0.4,
            cloud_density: 0.4,
            cloud_elevation: 0.5,
            time: 0.0,
            sun_disc: true,
            disc_focus: 1.0,
            second_sun_position: [0.0, 1.0, 0.0],
            second_sky_weight: 0.0,
        }
    }
}

/// The background's uniform block, laid out as the shaders' `Backdrop` reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct BackdropUniform {
    /// The rows of the matrix that turns a direction in the world into the cube map's direction.
    rotation: [[f32; 4]; 3],
    /// The intensity, the blur, the cube map's last mip level, and the second sky's weight.
    params: [f32; 4],
    /// The sun's position, and 1 where the sky shows its disc.
    sun: [f32; 4],
    /// The turbidity, the Rayleigh and Mie coefficients, and the Mie directional g.
    scattering: [f32; 4],
    /// The cloud scale, speed, coverage and density.
    clouds: [f32; 4],
    /// The cloud elevation, the time, and the second sky's sun as a heading and an elevation.
    cloud_place: [f32; 4],
    /// A plain color, exposed linear color, and 1 when the background draws it, else 0.
    color: [f32; 4],
    /// What of the sun the sky draws, which scales its disc and glow, then the cloud march's step
    /// count, 0 for the flat layer, then two spare values.
    layer: [f32; 4],
}

const _: () =
    assert!(std::mem::size_of::<BackdropUniform>() == sizes::BACKGROUND_UNIFORM_BYTES as usize);

impl BackdropUniform {
    /// The values of `background`, whose cube texture, if it reads one, has `levels` mip levels.
    fn of(background: &Background, levels: u32, cloud_steps: u32) -> Self {
        let mut uniform = Self {
            rotation: inverse_rotation(background.rotation),
            params: [
                background.intensity,
                0.0,
                levels.saturating_sub(1) as f32,
                0.0,
            ],
            layer: [background.sun_visibility, 0.0, 0.0, 0.0],
            ..Self::default()
        };
        match background.source {
            BackgroundSource::Environment(_) => uniform.params[1] = background.blur,
            // three.js mirrors a cube texture across x, so a map of six images reads as seen from
            // inside its cube.
            BackgroundSource::Cubemap(_) => {
                for value in &mut uniform.rotation[0] {
                    *value = -*value;
                }
            }
            BackgroundSource::Sky(sky) => {
                let [x, y, z] = sky.sun_position;
                uniform.sun = [x, y, z, if sky.sun_disc { sky.disc_focus } else { 0.0 }];
                uniform.scattering = [
                    sky.turbidity,
                    sky.rayleigh,
                    sky.mie_coefficient,
                    sky.mie_directional_g,
                ];
                // The block carries the page's cloud settings and the march's step count. The sky's
                // shader leaves its flat layer out while the count is above 0, and the cloud shader
                // marches with the same coverage.
                uniform.clouds = [
                    sky.cloud_scale,
                    sky.cloud_speed,
                    sky.cloud_coverage,
                    sky.cloud_density,
                ];
                uniform.layer[1] = cloud_steps as f32;
                let [heading, elevation] = sky.second_angles();
                uniform.cloud_place = [sky.cloud_elevation, sky.time, heading, elevation];
                uniform.params[3] = sky.second_sky_weight;
            }
            BackgroundSource::Texture(_) | BackgroundSource::Atmosphere(_) => {}
        }
        uniform
    }

    /// The values of a plain background color, exposed linear color.
    fn color([r, g, b]: [f32; 3]) -> Self {
        Self {
            color: [r, g, b, 1.0],
            ..Self::default()
        }
    }
}

/// A layer that an add-on draws over the background, from the template that its compiled WGSL gave
/// the page (see the shader's `background_layer.wgsl`), and the template of the same WGSL built
/// into the shader that fills the sky's environment map (`environment.wgsl`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SkyLayer {
    /// The render pipeline template of the layer's shader, which the page sent.
    pub template: u32,
    /// The template of the same WGSL built into the sky map's shader, or 0 while the page sent
    /// none. The map's cube faces then hold the layer, so its reflections and its light do too.
    pub map: u32,
    /// The layer's opacity, from 0 to 1.
    pub opacity: f32,
    /// The share of the sun that the layer hides, from 0 to 1, which dims the disc that the core
    /// sky draws.
    pub sun: f32,
    /// The seconds between the sky map's captures of a layer that its clock moves, or 0 for a
    /// layer that stands still and leaves its map to fill when the sky or its values change.
    pub refresh: f32,
}

/// The layer's uniform block, laid out as the sky-layer template's `Layer` reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct LayerUniform {
    /// The core sky's cloud coverage, cloud density, cloud elevation and cloud scale.
    clouds: [f32; 4],
    /// The share of the sun that the layer hides, its opacity, a value that the box does not read,
    /// and the background's intensity, which the layer's color takes as the sky around it does.
    view: [f32; 4],
}

const _: () =
    assert!(std::mem::size_of::<LayerUniform>() == sizes::BACKGROUND_LAYER_UNIFORM_BYTES as usize);

impl LayerUniform {
    /// The values of `layer`, over the core sky's `clouds`, under a background of `intensity`.
    fn of(layer: &SkyLayer, clouds: [f32; 4], intensity: f32) -> Self {
        Self {
            clouds,
            view: [
                layer.sun.clamp(0.0, 1.0),
                layer.opacity.clamp(0.0, 1.0),
                0.0,
                intensity,
            ],
        }
    }
}

/// The GPU ids of the pass's objects, and of the objects it binds that the builder makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BackgroundIds {
    /// The uniform buffer of the background's values.
    pub buffer: u32,
    /// The bind group of the buffer, the cube texture and its sampler.
    pub group: u32,
    /// The blank cube that the group binds when the background reads no cube texture.
    pub blank_cube: u32,
    /// The filtering sampler of cube textures.
    pub sampler: u32,
    /// The uniform buffer of the layer's values.
    pub layer_buffer: u32,
    /// The bind group of the layer's buffer.
    pub layer_group: u32,
    /// The noise field of the volumetric cloud tier, its sampler, and the bind group of the
    /// analytic sky's cloud draw.
    pub noise: u32,
    pub noise_sampler: u32,
    pub cloud_group: u32,
    /// The objects of each view's cloud step: the camera's, then the mirrors'.
    pub(crate) cloud_history: [CloudHistoryIds; HISTORIES],
}

impl BackgroundIds {
    /// Takes the ids of the pass's own objects from `ids`. The blank cube, its sampler, and the
    /// noise field with its sampler are the builder's.
    pub(crate) const fn take(
        ids: &mut IdRow,
        blank_cube: u32,
        sampler: u32,
        [noise, noise_sampler]: [u32; 2],
    ) -> Self {
        Self {
            buffer: ids.buffers(1),
            group: ids.groups(1),
            blank_cube,
            sampler,
            layer_buffer: ids.buffers(1),
            layer_group: ids.groups(1),
            noise,
            noise_sampler,
            cloud_group: ids.groups(1),
            cloud_history: CloudHistoryIds::take_each(ids),
        }
    }
}

/// The index at which the texture background binds the background's own values, after the frame's
/// group, as every background binds them. The texture's group follows.
const BACKGROUND_GROUP: u32 = 1;

/// Where the background draws in the camera's opaque pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Place {
    /// Before the objects, with no depth test, while an opaque material writes no depth: the
    /// objects draw over every pixel of it.
    First,
    /// After the opaque objects, at the far plane, only where no object wrote depth.
    Last,
}

impl Place {
    /// First while an opaque material writes no depth (`depthless`), else last.
    pub(crate) const fn of(depthless: bool) -> Self {
        if depthless { Self::First } else { Self::Last }
    }

    /// The depth state of the background's pipeline in this place.
    const fn depth_state(self) -> u32 {
        match self {
            Self::First => state_flags::NO_DEPTH_TEST,
            Self::Last => state_flags::DEPTH_OR_EQUAL | state_flags::NO_DEPTH_WRITE,
        }
    }
}

/// How the frame's background draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shape {
    /// The triangle over the view of a texture: the bind group of the texture's array and
    /// sampler, and the texture's layer in its array.
    Texture { group: u32, layer: u32 },
    /// The box around the camera of a cube map or the sky.
    Box,
    /// The box around the camera of the physical sky, with the bind group of its tables.
    Physical { group: u32 },
}

/// The draw of one frame's background.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Draw {
    pipeline: u32,
    shape: Shape,
    place: Place,
}

/// The layer's own pipeline, buffer and bind group, and whether this frame draws it.
#[derive(Debug)]
struct LayerPass {
    ids: LayerIds,
    /// The id of the layer's pipeline, from the builder's pipeline cache, or 0 without a layer.
    pipeline: u32,
    /// True once the GPU has the uniform buffer.
    created: bool,
    /// The values in the buffer, once written.
    written: Option<LayerUniform>,
}

/// The ids of the layer's objects.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LayerIds {
    buffer: u32,
    group: u32,
}

impl LayerPass {
    fn new(ids: LayerIds) -> Self {
        Self {
            ids,
            pipeline: 0,
            created: false,
            written: None,
        }
    }
}

/// The background's pipeline, its buffer and bind group, and the draw of the frame being recorded.
#[derive(Debug)]
pub(crate) struct BackgroundPass {
    ids: BackgroundIds,
    /// The id of the pipeline, from the builder's pipeline cache, or 0 without a background.
    pipeline: u32,
    /// Where the pipeline draws.
    place: Place,
    draw: Option<Draw>,
    /// True once the GPU has the uniform buffer.
    created: bool,
    /// The GPU id and the handle of the cube texture that the group binds, or none before the
    /// group is made. A destroyed texture's GPU id may come back for another texture.
    bound: Option<(u32, Handle)>,
    /// The values in the buffer, once written.
    written: Option<BackdropUniform>,
    /// The layer that an add-on draws over the background.
    layer: LayerPass,
    /// True when this frame's background drew and its layer's bindings are ready.
    layer_ready: bool,
    /// The volumetric cloud tier's pipeline, 0 while the tier draws the flat layer or the
    /// background is no sky.
    cloud_pipeline: u32,
    /// The pipeline of the physical sky with a star map, 0 without a map.
    star_pipeline: u32,
    /// The draw of a view's clouds from its cloud step's history, 0 without one.
    composite_pipeline: u32,
    /// Each view's cloud step: the camera's, then the mirrors'.
    histories: [CloudHistory; HISTORIES],
    /// Where the cloud tier's draw goes, as the background's place.
    cloud_place: Place,
    /// The frame's cloud draw: its bind group, which the analytic sky's background makes or the
    /// physical sky's pass hands in.
    cloud: Option<CloudDraw>,
    /// True once the analytic sky's cloud bind group is made.
    cloud_group_made: bool,
}

/// One frame's draw of the volumetric cloud tier.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CloudDraw {
    /// The bind group of the cloud shader's own group.
    group: u32,
    place: Place,
}

impl BackgroundPass {
    /// Bytes a frame may copy into its arena: both uniform blocks, and the cloud steps'.
    pub(crate) const UPLOAD_BYTES: usize = sizes::BACKGROUND_UNIFORM_BYTES as usize
        + sizes::BACKGROUND_LAYER_UNIFORM_BYTES as usize
        + HISTORIES * CloudHistory::UPLOAD_BYTES;

    pub(crate) fn new(ids: BackgroundIds) -> Self {
        Self {
            ids,
            pipeline: 0,
            place: Place::Last,
            draw: None,
            created: false,
            bound: None,
            written: None,
            layer: LayerPass::new(LayerIds {
                buffer: ids.layer_buffer,
                group: ids.layer_group,
            }),
            layer_ready: false,
            cloud_pipeline: 0,
            star_pipeline: 0,
            composite_pipeline: 0,
            histories: ids.cloud_history.map(CloudHistory::new),
            cloud_place: Place::Last,
            cloud: None,
            cloud_group_made: false,
        }
    }

    /// Asks `pipelines` for the pipeline of the scene's background, which draws into the scene's
    /// `targets` in `place`, while its texture lives or it reads none. A builder asks before it
    /// records the pipelines that its frame creates, so the list creates this one with the others,
    /// at its start. While the frame graph keeps cloud histories, `history`, it also asks for the
    /// cloud steps' pipeline and the draw of a history.
    pub(crate) fn request_pipeline(
        &mut self,
        settings: &SceneSettings,
        pipelines: &mut PipelineCache,
        targets: PassTargets,
        place: Place,
        history: bool,
    ) {
        let live = |texture| settings.textures().is_live(texture);
        let template =
            match settings.background().map(|b| b.source) {
                Some(BackgroundSource::Texture(texture)) if live(texture) => template::BACKGROUND,
                Some(
                    BackgroundSource::Environment(texture) | BackgroundSource::Cubemap(texture),
                ) if live(texture) => template::BACKGROUND_CUBE,
                Some(BackgroundSource::Sky(_)) => template::BACKGROUND_SKY,
                Some(BackgroundSource::Atmosphere(_)) => template::BACKGROUND_ATMOSPHERE,
                None if settings.shaded_background_color().is_some() => template::BACKGROUND_CUBE,
                _ => 0,
            };
        self.place = place;
        let mut sky = |template: u32| {
            let state = if template == template::BACKGROUND {
                place.depth_state()
            } else {
                place.depth_state() | state_flags::CULL_NONE
            };
            let key = DrawKey {
                template,
                permutation: 0,
                vertex_format: 0,
                state,
                bias: DepthBias::NONE,
            };
            pipelines.id(key.in_pass(targets.tone_map_only()))
        };
        self.pipeline = if template == 0 { 0 } else { sky(template) };
        // The sky without its map draws until the pipeline and the map are on the GPU.
        self.star_pipeline = match template {
            template::BACKGROUND_ATMOSPHERE if settings.star_map().is_some() => {
                sky(template::BACKGROUND_ATMOSPHERE_STARS)
            }
            _ => 0,
        };
        // The layer takes the background's place: it draws over the sky, under every object, and it
        // takes the same tone mapping builds. It blends its color over the sky by its coverage.
        let layer = if self.pipeline != 0 {
            settings.sky_layer()
        } else {
            None
        };
        self.layer.pipeline = layer.map_or(0, |layer| {
            let key = DrawKey {
                template: layer.template,
                permutation: 0,
                vertex_format: 0,
                state: place.depth_state() | state_flags::CULL_NONE | state_flags::BLEND_NORMAL,
                bias: DepthBias::NONE,
            };
            pipelines.id(key.in_pass(targets.tone_map_only()))
        });
        self.cloud_place = place;
        self.cloud_pipeline = 0;
        self.composite_pipeline = 0;
        let cloud = match settings.background().map(|b| b.source) {
            _ if settings.cloud_steps() == 0 => 0,
            Some(BackgroundSource::Sky(_)) => template::BACKGROUND_CLOUDS,
            Some(BackgroundSource::Atmosphere(atmosphere)) if atmosphere.clouds.on => {
                template::BACKGROUND_CLOUD_LAYERS
            }
            Some(BackgroundSource::Atmosphere(_)) => template::BACKGROUND_CLOUDS_ATMOSPHERE,
            _ => 0,
        };
        let draw = |template: u32, pipelines: &mut PipelineCache| {
            let key = DrawKey {
                template,
                permutation: 0,
                vertex_format: 0,
                state: place.depth_state() | state_flags::CULL_NONE | state_flags::BLEND_NORMAL,
                bias: DepthBias::NONE,
            };
            pipelines.id(key.in_pass(targets.tone_map_only()))
        };
        if cloud != 0 {
            self.cloud_pipeline = draw(cloud, pipelines);
        }
        let composite = match cloud {
            template::BACKGROUND_CLOUDS => template::BACKGROUND_CLOUDS_HISTORY,
            template::BACKGROUND_CLOUDS_ATMOSPHERE => {
                template::BACKGROUND_CLOUDS_ATMOSPHERE_HISTORY
            }
            template::BACKGROUND_CLOUD_LAYERS => template::BACKGROUND_CLOUD_LAYERS_HISTORY,
            _ => 0,
        };
        if history && composite != 0 {
            self.composite_pipeline = draw(composite, pipelines);
        }
        // Every view's step draws with one pipeline.
        let stepped = if history && composite != 0 { cloud } else { 0 };
        for history in &mut self.histories {
            history.request_pipeline(pipelines, stepped);
        }
    }

    /// Finds the frame's draw once the frame recorded its texture work, and makes what it binds:
    /// the uniform buffer when the GPU lacks it, the values when they changed, and the group when
    /// the cube texture it binds changed. A texture or cube map draws once its texels are on the
    /// GPU, and the physical sky once its pass gives the bind group of its tables, the first of
    /// `sky_groups`. The next two are its clouds' group and the group of its star map.
    /// The camera and the mirrors draw their clouds from the histories of their steps, `clouds`, once
    /// the step and the draw of a history can draw.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        settings: &SceneSettings,
        sky_groups: [Option<u32>; 3],
        pipelines: (&PipelineCache, u32),
        clouds: [CloudSteps; HISTORIES],
    ) -> Result<(), RecordError> {
        self.prepare_draws(list, arena, settings, sky_groups, pipelines)?;
        let drawn = self.cloud.is_some()
            && self.composite_pipeline != 0
            && pipelines.0.built(self.composite_pipeline, pipelines.1);
        for (history, clouds) in self.histories.iter_mut().zip(clouds) {
            let clouds = CloudSteps {
                frame: clouds.frame.filter(|_| drawn),
                ..clouds
            };
            history.prepare(list, arena, clouds, pipelines)?;
        }
        Ok(())
    }

    /// True when the thread that draws built the pipeline of the sky with a star map by the frame
    /// `pipelines_built`.
    pub(crate) fn stars_built(&self, pipelines: &PipelineCache, pipelines_built: u32) -> bool {
        self.star_pipeline != 0 && pipelines.built(self.star_pipeline, pipelines_built)
    }

    /// True when the view of history `place` draws its clouds from it in this frame.
    pub(crate) fn clouds_from_history(&self, place: usize) -> bool {
        self.histories[place].ready()
    }

    /// True when the frame records the cloud step into history `place`.
    pub(crate) fn clouds_march(&self, place: usize) -> bool {
        self.histories[place].marches()
    }

    /// Records the cloud step into history `place`, inside the step's render pass, with the frame
    /// group `frame_group` of the history's view bound at the dynamic offsets `offsets`.
    pub(crate) fn record_cloud_step(
        &self,
        list: &mut DrawList,
        place: usize,
        frame_group: u32,
        offsets: &[u32],
    ) -> Result<(), RecordError> {
        match self.cloud {
            Some(cloud) => self.histories[place].record(list, frame_group, offsets, cloud.group),
            None => Ok(()),
        }
    }

    /// [`Self::prepare`]'s draws of the background, its clouds and its layer.
    fn prepare_draws(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        settings: &SceneSettings,
        [sky_group, sky_cloud_group, star_group]: [Option<u32>; 3],
        pipelines: (&PipelineCache, u32),
    ) -> Result<(), RecordError> {
        self.draw = None;
        self.layer_ready = false;
        self.cloud = None;
        if self.pipeline == 0 {
            return Ok(());
        }
        if matches!(
            settings.background().map(|b| b.source),
            Some(BackgroundSource::Atmosphere(_))
        ) {
            let Some(group) = sky_group else {
                return Ok(());
            };
            let (pipeline, group) = match star_group {
                Some(stars) => (self.star_pipeline, stars),
                None => (self.pipeline, group),
            };
            self.draw = Some(Draw {
                pipeline,
                shape: Shape::Physical { group },
                place: self.place,
            });
            if self.cloud_pipeline != 0
                && pipelines.0.built(self.cloud_pipeline, pipelines.1)
                && let Some(clouds) = sky_cloud_group
            {
                self.cloud = Some(CloudDraw {
                    group: clouds,
                    place: self.cloud_place,
                });
            }
            self.prepare_layer(list, arena, settings)?;
            return Ok(());
        }
        let textures = settings.textures();
        let blank = (self.ids.blank_cube, Handle::NONE);
        let (shape, cube, uniform) = match settings.background() {
            Some(background) => {
                let (shape, cube, levels) = match background.source {
                    BackgroundSource::Texture(texture) => {
                        let (Some(layer), Some(group)) =
                            (textures.ready_layer(texture), textures.group_id(texture))
                        else {
                            return Ok(());
                        };
                        (Shape::Texture { group, layer }, blank, 1)
                    }
                    BackgroundSource::Environment(texture) | BackgroundSource::Cubemap(texture) => {
                        let Some((cube, levels)) = textures.ready_cube(texture) else {
                            return Ok(());
                        };
                        (Shape::Box, (cube, texture), levels)
                    }
                    BackgroundSource::Sky(_) | BackgroundSource::Atmosphere(_) => {
                        (Shape::Box, blank, 1)
                    }
                };
                (
                    shape,
                    cube,
                    BackdropUniform::of(&background, levels, settings.cloud_steps()),
                )
            }
            None => match settings.shaded_background_color() {
                Some(color) => (Shape::Box, blank, BackdropUniform::color(color)),
                None => return Ok(()),
            },
        };
        let ids = self.ids;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffer,
                    sizes::BACKGROUND_UNIFORM_BYTES,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.created = true;
        }
        if self.written != Some(uniform) {
            let (at, bytes) = arena.push(bytes_of(&uniform))?;
            list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
            self.written = Some(uniform);
        }
        if self.bound != Some(cube) {
            list.push(
                Op::CreateBindGroup,
                &[
                    ids.group,
                    bind_layout::BACKGROUND,
                    3,
                    0,
                    resource_kind::BUFFER,
                    ids.buffer,
                    0,
                    sizes::BACKGROUND_UNIFORM_BYTES,
                    1,
                    resource_kind::TEXTURE,
                    cube.0,
                    0,
                    0,
                    2,
                    resource_kind::SAMPLER,
                    ids.sampler,
                    0,
                    0,
                ],
            )?;
            self.bound = Some(cube);
        }
        self.draw = Some(Draw {
            pipeline: self.pipeline,
            shape,
            place: self.place,
        });
        // The analytic sky's cloud draw reads the background's own block and the noise field.
        if self.cloud_pipeline != 0
            && matches!(
                settings.background().map(|b| b.source),
                Some(BackgroundSource::Sky(_))
            )
            && pipelines.0.built(self.cloud_pipeline, pipelines.1)
        {
            if !self.cloud_group_made {
                list.push(
                    Op::CreateBindGroup,
                    &[
                        ids.cloud_group,
                        bind_layout::CLOUDS,
                        3,
                        0,
                        resource_kind::BUFFER,
                        ids.buffer,
                        0,
                        sizes::BACKGROUND_UNIFORM_BYTES,
                        6,
                        resource_kind::TEXTURE,
                        ids.noise,
                        0,
                        0,
                        7,
                        resource_kind::SAMPLER,
                        ids.noise_sampler,
                        0,
                        0,
                    ],
                )?;
                self.cloud_group_made = true;
            }
            self.cloud = Some(CloudDraw {
                group: ids.cloud_group,
                place: self.cloud_place,
            });
        }
        self.prepare_layer(list, arena, settings)?;
        Ok(())
    }

    /// Makes what the layer binds: its uniform buffer when the GPU lacks it, its values when they
    /// changed, and its group once. A frame with no layer, or whose background draws nothing,
    /// draws none.
    fn prepare_layer(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        settings: &SceneSettings,
    ) -> Result<(), RecordError> {
        self.layer_ready = false;
        let Some(layer) = settings.sky_layer() else {
            return Ok(());
        };
        if self.layer.pipeline == 0 {
            return Ok(());
        }
        let clouds = settings.background().map_or([0.0; 4], |b| b.clouds());
        // The layer's own light takes the background's intensity, but not the gain that dims an
        // analytic stand-in's sky: on a preset without the physical sky, that gain would put out
        // the layer itself.
        let intensity = settings.layer_intensity();
        let uniform = LayerUniform::of(&layer, clouds, intensity);
        let ids = self.layer.ids;
        if !self.layer.created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffer,
                    sizes::BACKGROUND_LAYER_UNIFORM_BYTES,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.layer.created = true;
            list.push(
                Op::CreateBindGroup,
                &[
                    ids.group,
                    bind_layout::BACKGROUND_LAYER,
                    1,
                    0,
                    resource_kind::BUFFER,
                    ids.buffer,
                    0,
                    sizes::BACKGROUND_LAYER_UNIFORM_BYTES,
                ],
            )?;
        }
        if self.layer.written != Some(uniform) {
            let (at, bytes) = arena.push(bytes_of(&uniform))?;
            list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
            self.layer.written = Some(uniform);
        }
        self.layer_ready = true;
        Ok(())
    }

    /// Records the background inside the render pass that a view's opaque pass began, at `place`
    /// among its objects, with the view's frame group `frame_group` bound at the dynamic offsets
    /// `offsets` as the opaque pass binds it. It records nothing without a background whose texels
    /// are on the GPU, or when the background draws in the other place. It sets every binding it
    /// reads, so it can follow a render bundle, which clears them. A sky layer draws right after
    /// the background that it lies over. A view with a `history`, by its place, draws its clouds
    /// from it while the frame steps it; every other view marches them in its draw.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        frame_group: u32,
        offsets: &[u32],
        place: Place,
        history: Option<usize>,
    ) -> Result<(), RecordError> {
        let Some(draw) = self.draw.filter(|draw| draw.place == place) else {
            return Ok(());
        };
        list.push(Op::SetPipeline, &[draw.pipeline])?;
        bind_frame_group(list, frame_group, offsets)?;
        match draw.shape {
            Shape::Texture { group, layer } => {
                list.push(Op::SetBindGroup, &[BACKGROUND_GROUP, self.ids.group, 0])?;
                list.push(Op::SetBindGroup, &[BACKGROUND_GROUP + 1, group, 0])?;
                list.push(Op::Draw, &[3, 1, layer * 3, 0])?;
            }
            Shape::Box => {
                list.push(Op::SetBindGroup, &[1, self.ids.group, 0])?;
                list.push(Op::Draw, &[36, 1, 0, 0])?;
            }
            Shape::Physical { group } => {
                list.push(Op::SetBindGroup, &[1, group, 0])?;
                list.push(Op::Draw, &[36, 1, 0, 0])?;
            }
        }
        // The volumetric clouds blend over the sky in the same place and depth state, before an
        // add-on's sky layer draws over them.
        if let Some(cloud) = self.cloud.filter(|cloud| cloud.place == place) {
            let history = history.and_then(|place| self.histories[place].drawn_group());
            let pipeline = match history {
                Some(_) => self.composite_pipeline,
                None => self.cloud_pipeline,
            };
            list.push(Op::SetPipeline, &[pipeline])?;
            bind_frame_group(list, frame_group, offsets)?;
            list.push(Op::SetBindGroup, &[1, cloud.group, 0])?;
            if let Some(group) = history {
                list.push(Op::SetBindGroup, &[2, group, 0])?;
            }
            list.push(Op::Draw, &[36, 1, 0, 0])?;
        }
        if self.layer_ready {
            list.push(Op::SetPipeline, &[self.layer.pipeline])?;
            bind_frame_group(list, frame_group, offsets)?;
            list.push(Op::SetBindGroup, &[1, self.layer.ids.group, 0])?;
            list.push(Op::Draw, &[36, 1, 0, 0])?;
        }
        Ok(())
    }

    /// Forgets the bind group of the analytic sky's clouds after the noise field that it reads was
    /// released, so the next frame that draws the clouds makes it again with the next field.
    pub(crate) fn forget_cloud_group(&mut self) {
        self.cloud_group_made = false;
    }

    /// Forgets the GPU's objects after the GPU was lost, so the next frame makes them again.
    pub(crate) fn reset_gpu(&mut self) {
        self.created = false;
        self.bound = None;
        self.written = None;
        self.layer.created = false;
        self.layer.written = None;
        self.layer_ready = false;
        self.cloud = None;
        self.cloud_group_made = false;
        for history in &mut self.histories {
            history.reset_gpu();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn background(source: BackgroundSource) -> Background {
        Background {
            source,
            intensity: 2.0,
            blur: 0.5,
            rotation: [0.0, 0.0, 0.0],
            sun_visibility: 1.0,
        }
    }

    #[test]
    fn an_environment_takes_its_blur_and_its_last_level() {
        let uniform = BackdropUniform::of(
            &background(BackgroundSource::Environment(Handle::NONE)),
            9,
            0,
        );
        assert_eq!(uniform.params, [2.0, 0.5, 8.0, 0.0]);
        assert_eq!(uniform.rotation[0], [1.0, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn a_cube_map_reads_mirrored_across_x_and_takes_no_blur() {
        let uniform =
            BackdropUniform::of(&background(BackgroundSource::Cubemap(Handle::NONE)), 1, 0);
        assert_eq!(uniform.params, [2.0, 0.0, 0.0, 0.0]);
        assert_eq!(uniform.rotation[0], [-1.0, 0.0, 0.0, 0.0]);
        assert_eq!(uniform.rotation[1], [0.0, 1.0, 0.0, 0.0]);
        assert_eq!(uniform.rotation[2], [0.0, 0.0, 1.0, 0.0]);
    }

    #[test]
    fn a_plain_color_draws_its_exposed_color_and_nothing_else() {
        let uniform = BackdropUniform::color([0.25, 0.5, 2.0]);
        assert_eq!(uniform.color, [0.25, 0.5, 2.0, 1.0]);
        assert_eq!(uniform.params, [0.0; 4]);
        let cube = BackdropUniform::of(&background(BackgroundSource::Cubemap(Handle::NONE)), 1, 0);
        assert_eq!(cube.color[3], 0.0, "a cube map reads its texture");
    }

    #[test]
    fn the_sky_writes_three_js_uniforms_in_place() {
        let sky = Sky {
            sun_position: [1.0, 2.0, 3.0],
            sun_disc: false,
            time: 7.0,
            ..Sky::default()
        };
        let uniform = BackdropUniform::of(&background(BackgroundSource::Sky(sky)), 1, 0);
        assert_eq!(uniform.sun, [1.0, 2.0, 3.0, 0.0]);
        assert_eq!(uniform.scattering, [2.0, 1.0, 0.005, 0.8]);
        assert_eq!(uniform.clouds, [0.0002, 0.00002, 0.4, 0.4]);
        assert_eq!(uniform.cloud_place, [0.5, 7.0, 0.0, 0.0]);
        assert_eq!(uniform.params[1], 0.0, "only environments blur");
    }

    #[test]
    fn the_cloud_tier_keeps_the_coverage_and_carries_its_step_count() {
        let sky = Sky {
            cloud_coverage: 0.6,
            cloud_density: 0.7,
            ..Sky::default()
        };
        let flat = BackdropUniform::of(&background(BackgroundSource::Sky(sky)), 1, 0);
        assert_eq!(
            flat.clouds[2], 0.6,
            "the flat layer keeps the page's coverage"
        );
        assert_eq!(flat.layer[1], 0.0, "no cloud march draws");
        let volume = BackdropUniform::of(&background(BackgroundSource::Sky(sky)), 1, 32);
        assert_eq!(volume.layer[1], 32.0, "the block carries the step count");
        assert_eq!(volume.clouds[2], 0.6, "the march reads the same coverage");
        assert_eq!(volume.clouds[3], 0.7, "the march reads the same density");
    }

    #[test]
    fn the_disc_reaches_the_block_with_its_focus_and_a_hidden_one_as_0() {
        let written = |sky| {
            let uniform = BackdropUniform::of(&background(BackgroundSource::Sky(sky)), 1, 0);
            uniform.sun[3]
        };
        let own = Sky::default();
        assert_eq!(written(own), 1.0, "a page's sky draws the disc of three.js");
        let focused = Sky {
            disc_focus: 3.0,
            ..own
        };
        assert_eq!(written(focused), 3.0);
        let hidden = Sky {
            sun_disc: false,
            ..focused
        };
        assert_eq!(written(hidden), 0.0);
    }

    #[test]
    fn a_second_sky_writes_its_weight_and_its_sun_as_angles() {
        let sky = Sky {
            second_sun_position: [0.0, 2.0, 2.0],
            second_sky_weight: 3.0,
            ..Sky::default()
        };
        let uniform = BackdropUniform::of(&background(BackgroundSource::Sky(sky)), 1, 0);
        assert_eq!(uniform.params[3], 3.0);
        let [heading, elevation] = [uniform.cloud_place[2], uniform.cloud_place[3]];
        assert!((heading - std::f32::consts::FRAC_PI_2).abs() < 1e-6);
        assert!((elevation - std::f32::consts::FRAC_PI_4).abs() < 1e-6);
    }
}
