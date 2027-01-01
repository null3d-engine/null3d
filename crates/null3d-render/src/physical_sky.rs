//! The physical sky: Rayleigh and Mie scattering and ozone over a round planet, from Hillaire's
//! three lookup tables (2020), as Unreal Engine and Bevy draw it (D-143).
//!
//! The sketch sets it with `scene.setBackground({ atmosphere })`. Its pass keeps four textures of
//! 16-bit floats, which one shader draws, each as one triangle over the whole texture:
//!
//! - the transmittance table, 256 x 64, the share of light that passes from each height to the
//!   top of the air along each angle;
//! - the multiple scattering table, 32 x 32, the light that scatters more than once, for each
//!   height and sun angle;
//! - the sky view table, 256 x 128, the whole sky's light seen from the camera's height;
//! - the panorama, 512 x 256, the sky view with the clouds, which a sky map's stages read
//!   ([`crate::sky_maps`]).
//!
//! The first two hold the air alone, so they draw again only when the air changes. The sky view
//! draws again when the air, the sun, the moon or the camera's height changes, and the panorama
//! when a sky map starts a refresh. While the scene draws no physical sky, the pass records
//! nothing and holds no GPU object: one that it made goes in the first frame without the sky,
//! unless the settings keep it, as they do while a calibration may switch back to the sky, and
//! once no sky map's fill still reads the panorama. A
//! table draws only once its pipeline is built: until then the pass draws it again each frame,
//! and the background waits.
//!
//! The background ([`crate::background`]) reads the sky view in each pixel's direction with the
//! pass's bind group. The aerial perspective, the air between the camera and each surface, needs
//! no table: [`AerialUniform`] gives the shaders' fog step the values of each frame.

use null3d_core::handle::Handle;
use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, address, buffer_usage as usage, compare, format,
    layout as bind_layout, pass_flags, resource_kind, state_flags, template, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::bytes_of;
use crate::cloud_layers::{CloudLayers, LayersUniform, SLOW_LAYERS, within};
use crate::cloud_stores::CloudStores;
use crate::frame::{
    FrameInput, LINEAR_LEVEL, RecordError, SceneSettings, UploadArena, clamp_sampler,
};
use crate::graph::RenderScale;
use crate::id_table::IdRow;
use crate::physical_sky_light::{AirModel, HOLD_ROWS};
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};

/// The planet's radius and the top of its air, in kilometres, as Hillaire's earth.
pub const BOTTOM_RADIUS: f32 = 6360.0;
pub const TOP_RADIUS: f32 = 6460.0;
/// Rayleigh's scattering per kilometre at the ground, for the primaries' wavelengths.
pub const RAYLEIGH_SCATTERING: [f32; 3] = [5.802e-3, 13.558e-3, 33.1e-3];
/// The height over which Rayleigh's density falls by a factor of e, in kilometres.
pub const RAYLEIGH_HEIGHT: f32 = 8.0;
/// Mie's scattering and extinction per kilometre at the ground.
pub const MIE_SCATTERING: f32 = 3.996e-3;
pub const MIE_EXTINCTION: f32 = 4.40e-3;
/// The height over which Mie's density falls by a factor of e, in kilometres.
pub const MIE_HEIGHT: f32 = 1.2;
/// Ozone's absorption per kilometre at its densest.
pub const OZONE_ABSORPTION: [f32; 3] = [0.650e-3, 1.881e-3, 0.085e-3];
/// The cosines of the sun's and the moon's angular radii: 0.2678 and 0.2588 degrees.
/// How far, in kilometres, the camera may move up or down from the tables' height at `height` before
/// the tables take its new height: the sky changes little with height near the ground.
pub(crate) fn table_hold(height: f32) -> f32 {
    (0.02 * height).max(0.01)
}

const SUN_COS_RADIUS: f32 = 0.999_989_1;
const MOON_COS_RADIUS: f32 = 0.999_989_8;
/// The most by which a slow change moves a light: its direction, in radians, and its strength.
const SLOW_LIGHT: [f32; 4] = [0.003, 0.003, 0.003, 0.05];
/// The lowest camera height above the ground that the tables take, in kilometres, so a camera at
/// or under the ground still sees a sky.
const LOWEST_HEIGHT: f32 = 0.001;

/// The physical sky's settings, with the names of `scene.setBackground({ atmosphere })`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Atmosphere {
    /// A point toward the sun. Its direction places the sun.
    pub sun_position: [f32; 3],
    /// The sun's light above the air.
    pub sun_intensity: f32,
    /// True where the sky shows the sun's disc.
    pub sun_disc: bool,
    /// The factors of Rayleigh's scattering, of the haze's (Mie's) and of ozone's absorption.
    pub rayleigh: f32,
    pub haze: f32,
    pub ozone: f32,
    /// How much the haze scatters toward the light, from 0 to 1 (below 1).
    pub mie_directional_g: f32,
    /// The ground's albedo, from 0 to 1.
    pub ground_albedo: f32,
    /// The height of the scene's y = 0 above the ground, in metres.
    pub altitude: f32,
    /// The metres in one unit of the scene.
    pub meters_per_unit: f32,
    /// The factor of the air between the camera and each surface: 0 for none, 1 for the real air.
    pub aerial_perspective: f32,
    pub cloud_scale: f32,
    pub cloud_speed: f32,
    pub cloud_coverage: f32,
    pub cloud_density: f32,
    pub cloud_elevation: f32,
    /// The time in seconds that moves the clouds and makes the stars twinkle.
    pub time: f32,
    /// A point toward the moon, and its light above the air: 0 for no moon.
    pub moon_position: [f32; 3],
    pub moon_intensity: f32,
    /// The stars' brightness: 0 for none.
    pub stars: f32,
    /// The layered clouds, which draw in place of the clouds of the five flat keys while on.
    pub clouds: CloudLayers,
}

impl Default for Atmosphere {
    fn default() -> Self {
        Self {
            sun_position: [0.0, 0.342, -0.94],
            sun_intensity: 3.6,
            sun_disc: true,
            rayleigh: 1.0,
            haze: 1.0,
            ozone: 1.0,
            mie_directional_g: 0.8,
            ground_albedo: 0.3,
            altitude: 0.0,
            meters_per_unit: 1.0,
            aerial_perspective: 1.0,
            cloud_scale: 0.0002,
            cloud_speed: 0.00002,
            cloud_coverage: 0.4,
            cloud_density: 0.4,
            cloud_elevation: 0.5,
            time: 0.0,
            moon_position: [0.0, 1.0, 0.0],
            moon_intensity: 0.0,
            stars: 0.0,
            clouds: CloudLayers::default(),
        }
    }
}

/// A map of the real stars, which the physical sky draws in place of the ones it scatters itself.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StarMap {
    /// The 3D texture of the map's cells: a layer for each face of a cube around the camera.
    pub texture: Handle,
    /// The quaternion that takes the sky's equatorial directions, with x toward the equinox of
    /// March and z toward the north pole of the sky, into the scene.
    pub turn: [f32; 4],
}

/// A unit vector along `v`, or straight up for a vector of no length.
pub(crate) fn unit(v: [f32; 3]) -> [f32; 3] {
    let length = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if length > 0.0 {
        v.map(|c| c / length)
    } else {
        [0.0, 1.0, 0.0]
    }
}

impl Atmosphere {
    /// The air's coefficients, as the shaders' `Air` holds them.
    pub fn air(&self) -> Air {
        let r = RAYLEIGH_SCATTERING.map(|c| c * self.rayleigh);
        let o = OZONE_ABSORPTION.map(|c| c * self.ozone);
        let a = self.ground_albedo;
        Air {
            rayleigh: [r[0], r[1], r[2], -1.0 / RAYLEIGH_HEIGHT],
            mie: [
                MIE_SCATTERING * self.haze,
                MIE_EXTINCTION * self.haze,
                -1.0 / MIE_HEIGHT,
                self.mie_directional_g,
            ],
            ozone: [o[0], o[1], o[2], 0.0],
            ground: [a, a, a, BOTTOM_RADIUS],
        }
    }

    /// The unit direction toward the sun.
    pub fn sun(&self) -> [f32; 3] {
        unit(self.sun_position)
    }

    /// The unit direction toward the moon.
    pub fn moon(&self) -> [f32; 3] {
        unit(self.moon_position)
    }

    /// The height above the ground, in kilometres, of a camera at height `y` in the scene.
    pub fn height_of(&self, y: f32) -> f32 {
        ((self.altitude + y * self.meters_per_unit) * 1e-3)
            .clamp(LOWEST_HEIGHT, TOP_RADIUS - BOTTOM_RADIUS - 1.0)
    }

    /// The place of a camera at `camera` in the scene, in kilometres: across the ground from the
    /// scene's origin, and its height above the ground.
    pub fn place_of(&self, camera: [f32; 3]) -> [f64; 3] {
        let km = f64::from(self.meters_per_unit) * 1e-3;
        [
            f64::from(camera[0]) * km,
            f64::from(self.height_of(camera[1])),
            f64::from(camera[2]) * km,
        ]
    }
}

/// The air's coefficients in kilometres, laid out as the shaders' `Air`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Air {
    /// Rayleigh's scattering, and the fall of its density per kilometre up.
    pub rayleigh: [f32; 4],
    /// Mie's scattering, extinction, the fall of its density, and its directional g.
    pub mie: [f32; 4],
    /// Ozone's absorption, and a spare.
    pub ozone: [f32; 4],
    /// The ground's albedo, and the planet's radius.
    pub ground: [f32; 4],
}

/// The physical sky's uniform block, laid out as the shaders' `SkyValues`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct SkyUniform {
    air: Air,
    /// The camera's distance from the planet's center, the top of the air, the background's
    /// intensity, and the cloud march's step count, 0 for the flat layer.
    view: [f32; 4],
    sun: [f32; 4],
    moon: [f32; 4],
    /// The cosines of the sun's and the moon's angular radii, the sun's disc, and the stars'
    /// brightness, below 0 for those of a star map.
    discs: [f32; 4],
    clouds: [f32; 4],
    /// The clouds' elevation, time and definition, and the share of the canvas's pixels across that
    /// the render scale leaves out, for the stars alone.
    cloud_place: [f32; 4],
    /// The star map's turn.
    star_turn: [f32; 4],
    /// The layered clouds' values, all 0 while the five flat keys' clouds draw.
    layers: LayersUniform,
}

pub(crate) const UNIFORM_BYTES: u32 = std::mem::size_of::<SkyUniform>() as u32;
const _: () = assert!(UNIFORM_BYTES == 176 + std::mem::size_of::<LayersUniform>() as u32);

impl SkyUniform {
    /// The block of `atmosphere`, its tables seen from `radius` kilometres from the planet's
    /// center, for a camera at `camera` in the scene.
    pub(crate) fn of(
        atmosphere: &Atmosphere,
        radius: f32,
        intensity: f32,
        cloud_steps: u32,
        camera: [f32; 3],
    ) -> Self {
        let a = atmosphere;
        let [sx, sy, sz] = a.sun();
        let [mx, my, mz] = a.moon();
        Self {
            air: a.air(),
            view: [radius, TOP_RADIUS, intensity, cloud_steps as f32],
            sun: [sx, sy, sz, a.sun_intensity],
            moon: [mx, my, mz, a.moon_intensity],
            discs: [
                SUN_COS_RADIUS,
                MOON_COS_RADIUS,
                if a.sun_disc { 1.0 } else { 0.0 },
                a.stars,
            ],
            // The block carries the page's cloud settings and the march's step count, in the spare
            // view value. The physical sky's shaders leave the flat layer out while the count is
            // above 0, and the cloud shader marches with the same coverage.
            clouds: [
                a.cloud_scale,
                a.cloud_speed,
                a.cloud_coverage,
                a.cloud_density,
            ],
            cloud_place: [a.cloud_elevation, a.time, a.clouds.definition, 0.0],
            star_turn: [0.0, 0.0, 0.0, 1.0],
            layers: LayersUniform::of(&a.clouds, a.time, a.aerial_perspective, a.place_of(camera)),
        }
    }
}

impl SkyUniform {
    /// The block for a sky with the star map `map`. The stars' brightness goes below 0, so the build
    /// of the sky that scatters stars shows none while the map is on its way.
    fn with_star_map(mut self, map: &StarMap) -> Self {
        self.star_turn = map.turn;
        self.discs[3] = -self.discs[3];
        self
    }

    /// True where the light in the clouds of `other` differs from the light in these by no more than
    /// the share `share` of a slow change of the clouds, the camera's place and the lights. The air
    /// decides at dusk which light is the stronger, so a share below 1 allows no change of it.
    pub(crate) fn clouds_within(&self, other: &Self, share: f32) -> bool {
        (share >= 1.0 || self.air == other.air)
            && within(&self.sun, &other.sun, &SLOW_LIGHT, share)
            && within(&self.moon, &other.moon, &SLOW_LIGHT, share)
            && within(&self.layers, &other.layers, &SLOW_LAYERS, share)
    }

    /// The block for a picture at the render scale `scale`, which keeps each star the size that the
    /// whole canvas gives it. A sky without stars, and one at the full scale, keeps its block.
    fn at_scale(mut self, scale: RenderScale) -> Self {
        if self.discs[3] != 0.0 {
            self.cloud_place[3] = (1000 - scale.thousandths()) as f32 / 1000.0;
        }
        self
    }

    /// The block for the map of the clouds' shadows, which draws no sky: the factor of
    /// the clouds' depth takes the place of the first of the discs' values.
    pub(crate) fn with_cloud_depth(self, factor: f32) -> Self {
        Self {
            discs: [factor, 0.0, 0.0, 0.0],
            ..self
        }
    }
}

/// The air between the camera and each surface, laid out as the shaders' `Aerial` in
/// `null3d::sky_scattering`: lengths in the scene's units, light exposed. All zero without a physical sky.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AerialUniform {
    pub rayleigh: [f32; 4],
    pub shape: [f32; 4],
    pub sun: [f32; 4],
    pub sun_light: [f32; 4],
    pub moon: [f32; 4],
    pub moon_light: [f32; 4],
    /// The clear sky's color for the fog at eight elevations from the horizon to straight up:
    /// each row's five `vec4f`s hold the sun's Rayleigh coefficient, the sun's Mie coefficient,
    /// the moon's Rayleigh and Mie coefficients, and the multiple-scattering and ground term, in
    /// RGB. The last term's fourth number is above 0 when the sky colors the fog: the luminance that
    /// the haze over near things holds to ([`AirModel::haze_limit`]).
    pub sky: [[f32; 4]; 40],
}

const _: () = assert!(std::mem::size_of::<AerialUniform>() == 736);

impl Default for AerialUniform {
    fn default() -> Self {
        Self {
            rayleigh: [0.0; 4],
            shape: [0.0; 4],
            sun: [0.0; 4],
            sun_light: [0.0; 4],
            moon: [0.0; 4],
            moon_light: [0.0; 4],
            sky: [[0.0; 4]; 40],
        }
    }
}

impl AerialUniform {
    /// The values for a camera at height `y` in the scene, in a frame whose light takes the factor
    /// `light`: the background's intensity times the exposure. `model` holds the air's tables.
    /// `fog` is true while the scene's fog takes the sky's color and the physical sky itself draws, which
    /// adds the sky's direction color rows for the fog; without it those rows stay zero.
    #[optimize(size)]
    pub fn of(atmosphere: &Atmosphere, model: &AirModel, y: f32, light: f32, fog: bool) -> Self {
        let a = atmosphere;
        if a.aerial_perspective <= 0.0 {
            return Self::default();
        }
        let height = a.height_of(y);
        let air = a.air();
        let radius = BOTTOM_RADIUS + height;
        // Kilometres in one unit of the scene, for the densities' fall with height, and for the
        // path, scaled by the strength of the haze.
        let km = a.meters_per_unit * 1e-3;
        let path = km * a.aerial_perspective;
        let rayleigh_density = (air.rayleigh[3] * height).exp();
        let mie_density = (air.mie[2] * height).exp();
        let r = [air.rayleigh[0], air.rayleigh[1], air.rayleigh[2]]
            .map(|c| c * rayleigh_density * path);
        let sun = a.sun();
        let moon = a.moon();
        let sun_light = model
            .light_at(radius, sun[1], a.sun_intensity)
            .map(|c| c * light);
        let moon_light = model
            .light_at(radius, moon[1], a.moon_intensity)
            .map(|c| c * light);
        let again_sun = model.multiscatter(radius, sun[1]);
        let again_moon = model.multiscatter(radius, moon[1]);
        let again: [f32; 3] = std::array::from_fn(|c| {
            (again_sun[c] * a.sun_intensity + again_moon[c] * a.moon_intensity) * light
        });
        let mut sky = [[0.0f32; 4]; 40];
        if fog {
            const ROWS: [f32; 8] = [
                0.0,
                0.004_363_3,
                0.013_089_6,
                0.034_899_5,
                HOLD_ROWS[0],
                HOLD_ROWS[1],
                HOLD_ROWS[2],
                1.0,
            ];
            let mut held = [[[0.0f32; 3]; 5]; 3];
            for (row, up) in ROWS.into_iter().enumerate() {
                let terms = model.sky_coeffs(a, radius, up);
                if let Some(held) = row.checked_sub(4).and_then(|k| held.get_mut(k)) {
                    *held = terms;
                }
                for (out, value) in sky[row * 5..].iter_mut().zip(terms) {
                    *out = [value[0] * light, value[1] * light, value[2] * light, 0.0];
                }
            }
            let limit = AirModel::haze_limit(held.each_ref());
            sky[39][3] = (limit * light).max(1e-9);
        }
        Self {
            rayleigh: [r[0], r[1], r[2], air.mie[0] * mie_density * path],
            shape: [
                air.mie[1] * mie_density * path,
                km / RAYLEIGH_HEIGHT,
                km / MIE_HEIGHT,
                a.mie_directional_g,
            ],
            sun: [sun[0], sun[1], sun[2], again[0]],
            sun_light: [sun_light[0], sun_light[1], sun_light[2], again[1]],
            moon: [moon[0], moon[1], moon[2], again[2]],
            moon_light: [moon_light[0], moon_light[1], moon_light[2], 1.0],
            sky,
        }
    }
}

/// Records a frame's physical sky tables for a frame builder: the tables of `settings`' physical
/// sky, seen from the camera at `camera` in the world, with the pipelines of `pipelines` that the
/// thread that draws built by the frame that `input` names. A frame that does not draw leaves the
/// tables to the next frame that does, as the thread that draws would drop their draws. The
/// frame's texture work draws the panorama later, once it knows which sky maps are ready
/// ([`crate::frame::SceneSettings::record_materials`]).
pub(crate) fn record_frame(
    pass: &mut PhysicalSkyPass,
    settings: &mut SceneSettings,
    (pipelines, input): (&PipelineCache, &FrameInput<'_>),
    camera: [f32; 3],
    list: &mut DrawList,
    arena: &mut UploadArena,
) -> Result<(), RecordError> {
    let sky = settings
        .physical_sky()
        .map(|(atmosphere, intensity)| (*atmosphere, intensity));
    let cloud_steps = settings.cloud_steps();
    pass.record(
        list,
        arena,
        sky.as_ref().map(|(atmosphere, _)| atmosphere),
        camera,
        sky.map_or(1.0, |(_, intensity)| intensity),
        (
            cloud_steps,
            settings.keeps_sky_tiers() || settings.sky_maps().reads_panorama(),
        ),
        (settings.star_map(), input.render_scale),
        |id| input.draws && pipelines.built(id, input.pipelines_built),
    )?;
    if let Some(height) = pass.height() {
        settings.sky_maps_mut().set_height(height);
    }
    Ok(())
}

/// Records the star map of a frame's physical sky, while `stars_built` says that the frame can draw
/// it. Call it after the frame's texture work, so the first frame with the map draws it, and a held
/// frame holds its stars.
pub(crate) fn record_stars(
    pass: &mut PhysicalSkyPass,
    settings: &SceneSettings,
    stars_built: bool,
    list: &mut DrawList,
) -> Result<(), RecordError> {
    if settings.physical_sky().is_none() {
        return Ok(());
    }
    let map = settings.star_map().filter(|_| stars_built);
    let held = map.and_then(|map| {
        let texture = settings.textures().held_volume(map.texture)?;
        Some((map.texture, texture))
    });
    pass.record_stars(list, held)
}

/// True where the volumetric cloud tier of `cloud_steps` marches the layered clouds of `sky`.
fn marches_layers(sky: &Atmosphere, cloud_steps: u32) -> bool {
    sky.clouds.on && cloud_steps > 0
}

/// The tables' sizes, and the panorama's.
const TRANSMITTANCE_SIZE: (u32, u32) = (256, 64);
const MULTISCATTER_SIZE: (u32, u32) = (32, 32);
const SKY_VIEW_SIZE: (u32, u32) = (256, 128);
const PANORAMA_SIZE: (u32, u32) = (512, 256);
/// The texture format of every table: 16-bit floats, which every GPU path draws and filters.
const FORMAT: u32 = format::RGBA16_FLOAT;

/// The steps of the tables' shader, which each draw's first vertex names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Transmittance = 0,
    Multiscatter = 1,
    SkyView = 2,
    Panorama = 3,
}

impl Step {
    const ALL: [Step; 4] = [
        Step::Transmittance,
        Step::Multiscatter,
        Step::SkyView,
        Step::Panorama,
    ];

    fn size(self) -> (u32, u32) {
        match self {
            Step::Transmittance => TRANSMITTANCE_SIZE,
            Step::Multiscatter => MULTISCATTER_SIZE,
            Step::SkyView => SKY_VIEW_SIZE,
            Step::Panorama => PANORAMA_SIZE,
        }
    }
}

/// The words that create `group`, a bind group of the layered clouds' shaders: the sky's values in
/// `buffer`, its three `tables` with their two `samplers`, and the noise field with its sampler.
pub(crate) fn cloud_group(
    group: u32,
    buffer: u32,
    tables: [u32; 3],
    samplers: [u32; 2],
    noise: [u32; 2],
) -> [u32; 3 + 5 * 8] {
    let mut words = [0u32; 3 + 5 * 8];
    words[..3].copy_from_slice(&[group, bind_layout::CLOUDS_ATMOSPHERE, 8]);
    words[3..8].copy_from_slice(&[0, resource_kind::BUFFER, buffer, 0, UNIFORM_BYTES]);
    let texture = resource_kind::TEXTURE;
    let sampler = resource_kind::SAMPLER;
    let bound = [
        (texture, tables[0]),
        (texture, tables[1]),
        (texture, tables[2]),
        (sampler, samplers[0]),
        (sampler, samplers[1]),
        (texture, noise[0]),
        (sampler, noise[1]),
    ];
    for (k, (kind, id)) in bound.into_iter().enumerate() {
        let binding = 1 + k as u32;
        words[3 + 5 * (1 + k)..][..5].copy_from_slice(&[binding, kind, id, 0, 0]);
    }
    words
}

/// The GPU ids of the pass's objects.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PhysicalSkyIds {
    /// The uniform buffer of [`SkyUniform`].
    pub buffer: u32,
    /// The four textures, in [`Step`]'s order, from this id.
    pub textures: u32,
    /// The clamped sampler, and the one that repeats across the width after it.
    pub samplers: u32,
    /// The bind groups of the transmittance, multiple scattering and sky view steps, then the
    /// group that the background and the panorama read, then the cloud tier's group, the group
    /// of the sky with a star map and that of the light which the layered clouds store, from this id.
    pub groups: u32,
    /// The noise field of the volumetric cloud tier and its sampler.
    pub noise: u32,
    pub noise_sampler: u32,
    /// The textures that the layered clouds store their shapes and their light in, from this id.
    pub stores: u32,
}

impl PhysicalSkyIds {
    /// Takes the ids of the pass's own objects from `ids`. The noise field and its sampler are the
    /// builder's.
    pub(crate) const fn take(ids: &mut IdRow, [noise, noise_sampler]: [u32; 2]) -> Self {
        Self {
            buffer: ids.buffers(1),
            textures: ids.textures(TEXTURES),
            samplers: ids.samplers(SAMPLERS),
            groups: ids.groups(GROUPS),
            noise,
            noise_sampler,
            stores: ids.textures(crate::cloud_stores::TEXTURES),
        }
    }
}

/// The pass's ids of textures, samplers and groups that it takes after the first of each.
pub(crate) const TEXTURES: u32 = 4;
pub(crate) const SAMPLERS: u32 = 2;
pub(crate) const GROUPS: u32 = 7;

/// What a sky view drawn into its table shows: the air, the lights and the camera's height.
#[derive(Clone, Copy, Debug, PartialEq)]
struct ViewKey {
    air: Air,
    sun: [f32; 4],
    moon: [f32; 4],
    height: f32,
}

/// The physical sky's tables and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct PhysicalSkyPass {
    ids: PhysicalSkyIds,
    /// The id of the tables' pipeline, once asked for.
    pipeline: Option<u32>,
    /// True once the GPU has the buffer, the textures, the samplers and the groups.
    created: bool,
    /// The values in the buffer, once written.
    written: Option<SkyUniform>,
    /// The air that the transmittance and multiple scattering tables hold.
    air: Option<Air>,
    /// What the sky view table holds.
    view: Option<ViewKey>,
    /// True once every table holds the frame's sky, so the background may read them.
    ready: bool,
    /// True once the volumetric cloud tier's bind group is on the GPU.
    cloud_group_made: bool,
    /// What the layered clouds store, while the tier marches them.
    stores: CloudStores,
    /// True while the frame's sky marches layered clouds, which draw from their stores.
    layered: bool,
    /// The star map's texture that the bind group of the sky with a star map holds, and its GPU id. A
    /// map made after another was destroyed may take the same id, so the id alone does not name it.
    stars_bound: Option<(Handle, u32)>,
    /// True while the frame's sky draws its star map.
    stars_drawn: bool,
}

impl PhysicalSkyPass {
    /// Bytes a frame may copy into its arena: the uniform block.
    pub(crate) const UPLOAD_BYTES: usize = UNIFORM_BYTES as usize;

    pub(crate) fn new(ids: PhysicalSkyIds) -> Self {
        Self {
            ids,
            pipeline: None,
            created: false,
            written: None,
            air: None,
            view: None,
            ready: false,
            cloud_group_made: false,
            stores: CloudStores::new(ids.stores, ids.groups + 6),
            layered: false,
            stars_bound: None,
            stars_drawn: false,
        }
    }

    /// The bind group that the background and the panorama read, while every table holds the
    /// frame's sky.
    pub(crate) fn group(&self) -> Option<u32> {
        self.ready.then_some(self.ids.groups + 3)
    }

    /// The bind group of the volumetric cloud tier's draw, which adds the noise field to the
    /// physical sky's values and tables, or none while the tier draws the flat layer or the stores
    /// of the layered clouds wait for their pipelines.
    pub(crate) fn cloud_group(&self) -> Option<u32> {
        let stored = !self.layered || self.stores.ready();
        (self.ready && self.cloud_group_made && stored).then_some(self.ids.groups + 4)
    }

    /// The texture of the shapes of the layered clouds' towers, once it holds them.
    pub(crate) fn cloud_bubbles(&self) -> Option<u32> {
        self.stores.drawn_bubbles()
    }

    /// The bind group of the sky with a star map, which adds the map to the physical sky's values
    /// and tables, while the frame draws the map.
    pub(crate) fn star_group(&self) -> Option<u32> {
        (self.ready && self.stars_drawn).then_some(self.ids.groups + 5)
    }

    /// The bind groups that the background draws the sky, its clouds and its star map from.
    pub(crate) fn background_groups(&self) -> [Option<u32>; 3] {
        [self.group(), self.cloud_group(), self.star_group()]
    }

    /// The GPU id of the panorama.
    pub(crate) fn panorama(&self) -> u32 {
        self.ids.textures + Step::Panorama as u32
    }

    /// Asks `pipelines` for the tables' pipeline while the scene draws a physical sky, and for those
    /// of the stores while the sky marches layered clouds. A builder asks before it records the
    /// pipelines that its frame creates.
    pub(crate) fn request_pipeline(
        &mut self,
        pipelines: &mut PipelineCache,
        settings: &SceneSettings,
    ) {
        let sky = settings.physical_sky();
        let layered = sky.is_some_and(|(sky, _)| marches_layers(sky, settings.cloud_steps()));
        self.stores.request_pipelines(pipelines, layered);
        if sky.is_some() && self.pipeline.is_none() {
            self.pipeline = Some(pipelines.id(PipelineKey {
                template: template::SKY_TABLE,
                permutation: 0,
                vertex_format: 0,
                color_format: FORMAT,
                depth_format: format::NONE,
                samples: 1,
                state: state_flags::CULL_NONE | state_flags::NO_DEPTH_TEST,
                bias: DepthBias::NONE,
            }));
        }
    }

    /// The height above the ground, in kilometres, that the sky view table holds, once drawn.
    pub(crate) fn height(&self) -> Option<f32> {
        self.view.map(|view| view.height)
    }

    #[allow(clippy::too_many_arguments)]
    /// Records the frame's tables for `atmosphere` seen from a camera at `camera` in the scene,
    /// with the background's `intensity`, or nothing without a physical sky, which then frees the
    /// tables unless `keep` holds them, as the settings do and as a sky map's fill that still reads
    /// the panorama does. `cloud_steps` is the cloud tier's. `stars` is the scene's star map, which
    /// [`PhysicalSkyPass::record_stars`] draws, and the frame's render scale. `built` says whether
    /// the tables' pipeline draws in this frame: while it does not, the tables wait and the frame
    /// shows no physical sky, so no frame counts a table as drawn that the GPU never drew.
    pub(crate) fn record(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        atmosphere: Option<&Atmosphere>,
        camera: [f32; 3],
        intensity: f32,
        (cloud_steps, keep): (u32, bool),
        (stars, scale): (Option<StarMap>, RenderScale),
        built: impl Fn(u32) -> bool,
    ) -> Result<(), RecordError> {
        self.ready = false;
        self.layered = atmosphere.is_some_and(|sky| marches_layers(sky, cloud_steps));
        // The cloud tier's group holds the stores while the layered clouds march, and it is made again
        // when they come or go.
        if self.layered {
            if self.stores.prepare(list)? {
                self.cloud_group_made = false;
            }
        } else if !keep && self.stores.release(list)? {
            self.cloud_group_made = false;
        }
        let Some(atmosphere) = atmosphere else {
            return if keep { Ok(()) } else { self.release(list) };
        };
        let Some(pipeline) = self.pipeline else {
            return Ok(());
        };
        if !self.created {
            self.create(list)?;
        }
        // The cloud tier's group reads the noise field, which goes while the tier draws the flat
        // layer, so the tier's next frame makes the group again with the next field.
        if cloud_steps == 0 {
            self.cloud_group_made = false;
        } else if !self.cloud_group_made {
            self.create_cloud_group(list)?;
        }
        let height = atmosphere.height_of(camera[1]);
        let shown = self.view.map(|v| v.height);
        let height = match shown {
            Some(shown) if (height - shown).abs() <= table_hold(height) => shown,
            _ => height,
        };
        let mut uniform = SkyUniform::of(
            atmosphere,
            BOTTOM_RADIUS + height,
            intensity,
            cloud_steps,
            camera,
        );
        if let Some(map) = &stars {
            uniform = uniform.with_star_map(map);
        }
        let uniform = uniform.at_scale(scale);
        if self.written != Some(uniform) {
            let (at, bytes) = arena.push(bytes_of(&uniform))?;
            list.push(Op::WriteBuffer, &[self.ids.buffer, 0, at, bytes])?;
            self.written = Some(uniform);
        }
        if !built(pipeline) {
            return Ok(());
        }
        let air = uniform.air;
        if self.air != Some(air) {
            self.draw(list, pipeline, Step::Transmittance)?;
            self.draw(list, pipeline, Step::Multiscatter)?;
            self.air = Some(air);
            self.view = None;
        }
        let key = ViewKey {
            air,
            sun: uniform.sun,
            moon: uniform.moon,
            height,
        };
        if self.view != Some(key) {
            self.draw(list, pipeline, Step::SkyView)?;
            self.view = Some(key);
        }
        if self.layered {
            self.stores.record(list, &uniform, built)?;
        }
        self.ready = true;
        Ok(())
    }

    /// Makes the group of the sky with a star map: `map` is the map's texture with its GPU id, where
    /// the frame can draw it.
    fn record_stars(
        &mut self,
        list: &mut DrawList,
        map: Option<(Handle, u32)>,
    ) -> Result<(), RecordError> {
        let map = map.filter(|_| self.created);
        if let Some((_, texture)) = map
            && self.stars_bound != map
        {
            self.create_group(list, 5, None, [texture, self.ids.samplers])?;
            self.stars_bound = map;
        }
        self.stars_drawn = map.is_some();
        Ok(())
    }

    /// Records the panorama of the frame's sky, once every table holds it, and returns true when
    /// it did.
    pub(crate) fn record_panorama(&self, list: &mut DrawList) -> Result<bool, RecordError> {
        match self.pipeline.filter(|_| self.ready) {
            Some(pipeline) => {
                self.draw(list, pipeline, Step::Panorama)?;
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Records one step: a render pass into its texture, with its group, and one triangle whose
    /// first vertex names the step.
    fn draw(&self, list: &mut DrawList, pipeline: u32, step: Step) -> Result<(), RecordError> {
        let index = step as u32;
        let zero = 0f32.to_bits();
        list.push(
            Op::BeginRenderPass,
            &[
                self.ids.textures + index,
                NO_TARGET,
                NO_TARGET,
                zero,
                zero,
                zero,
                zero,
                zero,
                pass_flags::STORE_COLOR,
                pass_role::label(PassRole::Sky, index),
            ],
        )?;
        list.push(Op::SetPipeline, &[pipeline])?;
        // The panorama reads what the background reads.
        let group = self.ids.groups + index.min(3);
        list.push(Op::SetBindGroup, &[0, group, 0])?;
        list.push(Op::Draw, &[3, 1, 3 * index, 0])?;
        list.push(Op::EndRenderPass, &[])?;
        Ok(())
    }

    /// Records the buffer, the textures, the samplers and the bind groups.
    fn create(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        let ids = self.ids;
        list.push(
            Op::CreateBuffer,
            &[ids.buffer, UNIFORM_BYTES, usage::UNIFORM | usage::COPY_DST],
        )?;
        for step in Step::ALL {
            let (width, height) = step.size();
            list.push(
                Op::CreateTexture,
                &[
                    ids.textures + step as u32,
                    width,
                    height,
                    1,
                    FORMAT,
                    texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT,
                    1,
                    1,
                    view::D2,
                ],
            )?;
        }
        for (k, across) in [address::CLAMP_TO_EDGE, address::REPEAT]
            .into_iter()
            .enumerate()
        {
            clamp_sampler(
                list,
                ids.samplers + k as u32,
                across,
                LINEAR_LEVEL,
                0.0,
                compare::NONE,
            )?;
        }
        // Each step binds every table but the one it draws, in whose place it binds another that
        // it does not read.
        let texture = |step: Step| ids.textures + step as u32;
        let (t, m, v) = (
            texture(Step::Transmittance),
            texture(Step::Multiscatter),
            texture(Step::SkyView),
        );
        for (k, tables) in [[m, m, v], [t, v, v], [t, m, m], [t, m, v]]
            .into_iter()
            .enumerate()
        {
            let mut words = [0u32; 3 + 5 * 6];
            words[..3].copy_from_slice(&[ids.groups + k as u32, bind_layout::ATMOSPHERE, 6]);
            words[3..8].copy_from_slice(&[0, resource_kind::BUFFER, ids.buffer, 0, UNIFORM_BYTES]);
            for (place, table) in tables.into_iter().enumerate() {
                let binding = 1 + place as u32;
                words[3 + 5 * binding as usize..][..5].copy_from_slice(&[
                    binding,
                    resource_kind::TEXTURE,
                    table,
                    0,
                    0,
                ]);
            }
            for s in 0..2u32 {
                words[3 + 5 * (4 + s) as usize..][..5].copy_from_slice(&[
                    4 + s,
                    resource_kind::SAMPLER,
                    ids.samplers + s,
                    0,
                    0,
                ]);
            }
            list.push(Op::CreateBindGroup, &words)?;
        }
        self.created = true;
        Ok(())
    }

    /// Records the bind group of the volumetric cloud tier's draw, which adds the noise field.
    fn create_cloud_group(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        let noise = [self.ids.noise, self.ids.noise_sampler];
        if self.layered {
            let stores = &self.stores;
            let (bubbles, store) = (stores.bubbles_texture(), stores.texture());
            self.create_group(list, 4, Some(store), noise)?;
            self.create_group(list, 6, Some(bubbles), noise)?;
        } else {
            self.create_group(list, 4, None, noise)?;
        }
        self.cloud_group_made = true;
        Ok(())
    }

    /// Records the pass's bind group `place`, which adds a 3D texture and its sampler, `volume`, to
    /// the values and tables that the background reads, at the bindings that the shared cloud
    /// module names. The layered clouds' `store` takes the place of the multiple scattering table, which
    /// no cloud shader reads.
    fn create_group(
        &self,
        list: &mut DrawList,
        place: u32,
        store: Option<u32>,
        volume: [u32; 2],
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        let texture = |step: Step| ids.textures + step as u32;
        let (t, m, v) = (
            texture(Step::Transmittance),
            texture(Step::Multiscatter),
            texture(Step::SkyView),
        );
        list.push(
            Op::CreateBindGroup,
            &cloud_group(
                ids.groups + place,
                ids.buffer,
                [t, store.unwrap_or(m), v],
                [ids.samplers, ids.samplers + 1],
                volume,
            ),
        )?;
        Ok(())
    }

    /// Records the release of the buffer and the textures once the scene draws no physical sky, so
    /// a page that drew it, or only built its pipelines ahead, holds no table that it does not draw.
    /// The next frame with a physical sky makes them again and draws every table.
    fn release(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        if !self.created {
            return Ok(());
        }
        list.push(Op::DestroyBuffer, &[self.ids.buffer])?;
        for step in Step::ALL {
            list.push(Op::DestroyTexture, &[self.ids.textures + step as u32])?;
        }
        self.reset_gpu();
        Ok(())
    }

    /// Forgets the GPU's objects after the thread that draws replaced the GPU, so the next frame
    /// makes them again and draws every table.
    pub(crate) fn reset_gpu(&mut self) {
        self.created = false;
        self.written = None;
        self.air = None;
        self.view = None;
        self.ready = false;
        self.cloud_group_made = false;
        self.stores.reset_gpu();
        self.stars_bound = None;
        self.stars_drawn = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_aerial_uniform_colors_the_fog_from_its_sky_and_leaves_it_alone_without_air() {
        let atmosphere = Atmosphere::default();
        let model = AirModel::new(atmosphere.air());
        let air = AerialUniform::of(&atmosphere, &model, 0.0, 1.0, true);
        assert!(air.sky[39][3] > 0.0, "the sky colors the fog");
        assert!(
            air.sky[4][0] > air.sky[39][0],
            "the sunlit horizon is brighter than the zenith"
        );
        let none = AerialUniform::of(
            &Atmosphere {
                aerial_perspective: 0.0,
                ..atmosphere
            },
            &model,
            0.0,
            1.0,
            true,
        );
        assert_eq!(
            none,
            AerialUniform::default(),
            "no air keeps the fog's own color"
        );
        let without = AerialUniform::of(&atmosphere, &model, 0.0, 1.0, false);
        assert_eq!(without.sky, [[0.0; 4]; 40], "no fog marches no sky rows");
        assert!(without.rayleigh[0] > 0.0, "the air still hazes far land");
    }

    #[test]
    fn a_star_map_hides_the_scattered_stars_and_keeps_a_day_without_stars() {
        let block = |stars: f32| {
            let atmosphere = Atmosphere {
                stars,
                ..Atmosphere::default()
            };
            SkyUniform::of(&atmosphere, BOTTOM_RADIUS, 1.0, 0, [0.0; 3])
        };
        let map = StarMap {
            texture: Handle::NONE,
            turn: [0.0, 0.0, 0.0, 1.0],
        };
        assert_eq!(block(0.7).with_star_map(&map).discs[3], -0.7);
        assert_eq!(block(0.0).with_star_map(&map), block(0.0));
        // The stars, mapped or scattered, learn how much of the canvas the picture leaves out. The
        // full scale and a sky without stars change nothing of the block.
        let half = RenderScale::from_thousandths(500);
        for stars in [block(0.7), block(0.7).with_star_map(&map)] {
            assert_eq!(stars.at_scale(half).cloud_place[3], 0.5);
            assert_eq!(stars.at_scale(RenderScale::FULL), stars);
        }
        assert_eq!(block(0.0).at_scale(half), block(0.0));
    }

    /// The `const <name>: vec2f = vec2f(<width>.0, <height>.0);` lines of a WGSL source.
    fn table_sizes(source: &str) -> Vec<(String, (u32, u32))> {
        source
            .lines()
            .filter_map(|line| {
                let (name, values) = line
                    .strip_prefix("const ")?
                    .split_once(": vec2f = vec2f(")?;
                let (width, height) = values.trim_end_matches(");").split_once(", ")?;
                let width: f32 = width.parse().ok()?;
                let height: f32 = height.parse().ok()?;
                Some((name.to_owned(), (width as u32, height as u32)))
            })
            .collect()
    }

    #[test]
    fn the_shaders_place_the_sky_tables_in_targets_of_the_size_the_renderer_makes() {
        // The renderer sizes each table's target, and the shaders read a texel's place and count
        // the rows of the table they write by the same numbers. A size that one side changes alone
        // reads another texel of a table, or a row of another table.
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../null3d-shaders/wgsl");
        let declared: Vec<(String, (u32, u32))> = ["lib/sky_scattering.wgsl", "sky_tables.wgsl"]
            .iter()
            .flat_map(|name| {
                let path = dir.join(name);
                let source = std::fs::read_to_string(&path)
                    .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
                table_sizes(&source)
            })
            .collect();
        for (name, size) in [
            ("TRANSMITTANCE_SIZE", TRANSMITTANCE_SIZE),
            ("MULTISCATTER_SIZE", MULTISCATTER_SIZE),
            ("SKY_VIEW_SIZE", SKY_VIEW_SIZE),
            ("PANORAMA_SIZE", PANORAMA_SIZE),
        ] {
            assert!(
                declared.contains(&(name.to_owned(), size)),
                "the shaders declare {declared:?}, and the renderer sizes {name} as {size:?}",
            );
        }
    }
}
