//! Numbers TypeScript shares with the engine core, written out as a generated TypeScript module so
//! neither side copies them by hand.

use null3d_core::animation::{
    Channel, DEFAULT_RATE, EVENT_CAPACITY, EVENT_WORDS, Interpolation, MAX_BLEND, MAX_CLIP_KEYS,
    MAX_LAYERS as MAX_ANIMATION_LAYERS, NO_SOURCE, REST_FLOATS, TRACK_WORDS, event_kind, joints,
};
use null3d_core::cells::{CELL_SIZE, MAX_CELLS};
use null3d_core::handle::{DEAD_GENERATION, GENERATION_BITS, MAX_SLOTS, SLOT_BITS};
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::lights::{
    MAX_FILL_DIRECTIONAL_LIGHTS, color as light_color, kind as light_kind, value as light_value,
};
use null3d_core::lines::LineMode;
use null3d_core::scene::{NO_PARENT, flags, op};
use null3d_core::world::MATRIX_FLOATS;
use null3d_gpu::caps::{CUBE_TEXTURE_SIZE, Capabilities};
use null3d_gpu::drawlist::{address, filter, format, sizes, upload_flags};
use null3d_render::arrays::ArrayName;
use null3d_render::cpu_culled::{CpuCulledConfig, MAX_SOURCE_BITS};
use null3d_render::feature_instances;
use null3d_render::frame::{NO_MATERIAL, NO_MESH, pair_light};
use null3d_render::geometry::Shape;
use null3d_render::gpu_driven::{MAX_USEFUL_BINDING_BYTES, PORTABLE_MAX_SOURCES};
use null3d_render::light_tables;
use null3d_render::materials::{feature, flag, param};
use null3d_render::meshes::MAX_BUFFER_BYTES;
use null3d_render::output::{Antialias, ToneMapping};
use null3d_render::particles;
use null3d_render::skinning::SkinningMode;
use null3d_render::textures::{
    DEFAULT_MAX_ANISOTROPY, DEFAULT_UPLOAD_BUDGET, MAX_LAYERS, RESIDENCY_GROUPS,
};
use null3d_render::vertex_draws;
use null3d_render::{debug_view, fog};

/// Fields of `sceneArrays`.
pub mod scene_field {
    pub const POSITIONS: u32 = 0;
    pub const ROTATIONS: u32 = 1;
    pub const SCALES: u32 = 2;
    pub const LOCAL_RADII: u32 = 3;
    pub const DIRTY_WORDS: u32 = 4;
    pub const LOCAL_CENTERS: u32 = 5;
    pub const POSITION_CELLS: u32 = 6;
}

/// Fields of `batchArrays`.
pub mod batch_field {
    pub const POSITIONS: u32 = 0;
    pub const ROTATIONS: u32 = 1;
    pub const SCALES: u32 = 2;
    pub const COLORS: u32 = 3;
    /// A sprite batch's sizes, 2 floats a row.
    pub const SIZES: u32 = 4;
    /// A sprite batch's atlas frames, one 32-bit integer a row.
    pub const FRAMES: u32 = 5;
    /// The rows marked dirty since the last batch update, one bit a row, in 64-bit words.
    pub const DIRTY_WORDS: u32 = 6;
    /// An instance batch's own values, 4 floats a row, which shaders read.
    pub const VALUES: u32 = 7;
    /// An instance batch's own distance ranges, 2 floats a row.
    pub const RANGES: u32 = 8;
}

/// Fields of `debugLineArrays`.
pub mod debug_line_field {
    pub const POSITIONS: u32 = 0;
    pub const COLORS: u32 = 1;
}

/// Fields of `commandRing`.
pub mod ring_field {
    pub const RECORDS: u32 = 0;
    pub const CAPACITY: u32 = 1;
    pub const WRITE_INDEX: u32 = 2;
    pub const READ_INDEX: u32 = 3;
}

/// 32-bit words in one command record.
pub const COMMAND_WORDS: u32 = 4;

/// How a material shades, as `createMaterial` takes it.
pub mod shading {
    /// The standard material, lit as three.js's `MeshStandardMaterial`.
    pub const LIT: u32 = 0;
    /// The base color only, as three.js's `MeshBasicMaterial`.
    pub const UNLIT: u32 = 1;
    /// The first texture coordinates as red and green, for the engine's own tests.
    pub const TEXCOORDS: u32 = 2;
    /// The base color times the material's map, as three.js's `MeshBasicMaterial` with a `map`.
    pub const UNLIT_MAP: u32 = 3;
    /// Sprites, as three.js's `SpriteMaterial` draws them, for the rows of a sprite batch only.
    pub const SPRITE: u32 = 4;
    /// Wide lines, as three.js's `LineMaterial` draws them, for the rows of a line batch only.
    pub const LINE: u32 = 5;
    /// Wide lines lit as a standard material that faces the camera, for the rows of a line batch
    /// only.
    pub const LINE_LIT: u32 = 7;
    /// Particles of a particle system of the particles add-on, for a system's object only.
    pub const PARTICLE: u32 = 8;
    /// Particles that take the scene's light, for a system's object only.
    pub const PARTICLE_LIT: u32 = 9;
    /// Particles that join up into a strip, without the scene's light and with it.
    pub const PARTICLE_STRIP: u32 = 10;
    pub const PARTICLE_STRIP_LIT: u32 = 11;
    /// The first custom material: a shading from here up is a custom material's. Its low 16 bits
    /// are the render pipeline template of the material's compiled WGSL.
    pub const CUSTOM_FIRST: u32 = null3d_gpu::drawlist::template::CUSTOM_FIRST;
    /// Where a custom shading holds the optional vertex attributes (`vertex::*` bits) that its
    /// vertex stage reads.
    pub const CUSTOM_ATTRIBUTE_SHIFT: u32 = 16;
    /// The bits of the vertex attributes, once shifted down.
    pub const CUSTOM_ATTRIBUTE_MASK: u32 = 0x7f;
    /// The bit of a custom shading whose fragment shader discards pixels or writes its own depth,
    /// which keeps its surfaces out of the passes that draw depth with the vertex shader alone.
    pub const CUSTOM_SHAPES_DEPTH: u32 = 1 << 23;
    /// The bit of a custom shading whose shader reads the material's base color and opacity, as the
    /// standard template does.
    pub const CUSTOM_BASE_COLOR: u32 = 1 << 24;
    /// Where a custom shading holds the number of textures that its WGSL declares, from 0 to the
    /// map slots of a row, in 3 bits.
    pub const CUSTOM_TEXTURE_SHIFT: u32 = 25;
    /// The bit of a custom shading whose WGSL has the builds that let light through, which a
    /// material with the transmission feature draws with.
    pub const CUSTOM_TRANSMISSION: u32 = 1 << 28;
    /// The bit of a custom shading built from the standard material's template, which has the
    /// builds that draw the rows of instance batches with row values.
    pub const CUSTOM_ROW_VALUES: u32 = 1 << 29;
    /// The bit of a custom shading whose WGSL has a vertex offset, which has the builds of a
    /// shadow caster that moves by it.
    pub const CUSTOM_CASTER: u32 = 1 << 30;
    /// The bit of a custom shading whose WGSL reads an instance's index or an object's id, which
    /// the frame builders then keep in the table of object ranges.
    pub const CUSTOM_OBJECT_IDS: u32 = 1 << 31;
    /// A bit of `createMaterial`'s `extras`: the camera's one-sample layer draws the material's
    /// blended surfaces while the scene has more than one sample.
    pub const EXTRA_SINGLE_LAYER: u32 = 1;
    /// A bit of the extras: a custom material's WGSL declares `fn unlit`, so an overlay draws it.
    pub const EXTRA_UNLIT: u32 = 1 << 1;
    /// A bit of the extras: a custom material's WGSL never reads the frame's time, so an overlay
    /// that draws it rests while nothing else changes.
    pub const EXTRA_TIMELESS: u32 = 1 << 2;
}

/// The map slots that `setMaterialMap` takes, in the order of a material's row, then the maps that
/// take a slot the material has no other use for, in [`LayerMap::ALL`]'s order.
pub mod map_slot {
    use null3d_render::materials::{LayerMap, MAP_SLOTS, MapSlot};

    pub const BASE_COLOR: u32 = MapSlot::BaseColor as u32;
    pub const METAL_ROUGH: u32 = MapSlot::MetalRough as u32;
    pub const NORMAL: u32 = MapSlot::Normal as u32;
    pub const OCCLUSION: u32 = MapSlot::Occlusion as u32;
    pub const EMISSIVE: u32 = MapSlot::Emissive as u32;
    pub const LIGHT: u32 = MapSlot::Light as u32;
    pub const SPECULAR_INTENSITY: u32 = MapSlot::SpecularIntensity as u32;
    pub const SPECULAR_COLOR: u32 = MapSlot::SpecularColor as u32;
    /// A bump map, which takes the normal map's slot.
    pub const BUMP: u32 = MAP_SLOTS as u32 + LayerMap::ALL.len() as u32;
    /// A displacement map, which has a binding of its own.
    pub const DISPLACEMENT: u32 = BUMP + 1;
    /// A light map's direction map, which shares the light map's texture array.
    pub const LIGHT_MAP_DIRECTION: u32 = DISPLACEMENT + 1;
    /// The diffuse transmission map's slot in a material with the translucency feature.
    pub const DIFFUSE_TRANSMISSION: u32 = MapSlot::DIFFUSE_TRANSMISSION as u32;
    /// The diffuse transmission color map's slot in a material with the translucency feature.
    pub const DIFFUSE_TRANSMISSION_COLOR: u32 = MapSlot::DIFFUSE_TRANSMISSION_COLOR as u32;
    pub const COAT: u32 = layer(LayerMap::Coat);
    pub const COAT_ROUGHNESS: u32 = layer(LayerMap::CoatRoughness);
    pub const COAT_NORMAL: u32 = layer(LayerMap::CoatNormal);
    pub const SHEEN_COLOR: u32 = layer(LayerMap::SheenColor);
    pub const SHEEN_ROUGHNESS: u32 = layer(LayerMap::SheenRoughness);
    pub const IRIDESCENCE: u32 = layer(LayerMap::Iridescence);
    pub const IRIDESCENCE_THICKNESS: u32 = layer(LayerMap::IridescenceThickness);
    pub const ANISOTROPY: u32 = layer(LayerMap::Anisotropy);
    pub const TRANSMISSION: u32 = layer(LayerMap::Transmission);
    pub const THICKNESS: u32 = layer(LayerMap::Thickness);
    /// The row slot that holds a layer map's texture, and whose own texture coordinate transform
    /// the shader reads. A layer map shares one of the light and specular slots.
    pub const COAT_ROW: u32 = LayerMap::Coat.slot() as u32;
    pub const COAT_ROUGHNESS_ROW: u32 = LayerMap::CoatRoughness.slot() as u32;
    pub const COAT_NORMAL_ROW: u32 = LayerMap::CoatNormal.slot() as u32;
    pub const SHEEN_COLOR_ROW: u32 = LayerMap::SheenColor.slot() as u32;
    pub const SHEEN_ROUGHNESS_ROW: u32 = LayerMap::SheenRoughness.slot() as u32;
    pub const IRIDESCENCE_ROW: u32 = LayerMap::Iridescence.slot() as u32;
    pub const IRIDESCENCE_THICKNESS_ROW: u32 = LayerMap::IridescenceThickness.slot() as u32;
    pub const ANISOTROPY_ROW: u32 = LayerMap::Anisotropy.slot() as u32;
    pub const TRANSMISSION_ROW: u32 = LayerMap::Transmission.row_slot() as u32;
    pub const THICKNESS_ROW: u32 = LayerMap::Thickness.row_slot() as u32;

    /// The number that `setMaterialMap` takes for a layer map: its place after the map slots.
    const fn layer(map: LayerMap) -> u32 {
        let mut k = 0;
        while k < LayerMap::ALL.len() {
            if LayerMap::ALL[k] as u32 == map as u32 {
                return (MAP_SLOTS + k) as u32;
            }
            k += 1;
        }
        u32::MAX
    }
}

/// The flags of a reflection probe, which `setReflectionProbe` takes.
pub mod probe_flag {
    /// The probe projects its reflections onto its box.
    pub const BOX_PROJECTION: u32 = 1;
    /// The probe captures again in turns, as long as it exists.
    pub const ALWAYS: u32 = 2;
}

/// The flags of an effect that `setEffect` takes, and of a full-screen pass that `addPass` takes.
pub mod effect_flag {
    /// The effect or the pass reads the scene's depth.
    pub const DEPTH: u32 = 1;
    /// The flags' lowest bit of the bloom level that an effect reads, which the call holds plus
    /// one: 0 reads no bloom. The level itself is 0 to 9.
    pub const BLOOM_SHIFT: u32 = 8;
}

/// The kinds of pass that `addPass` adds.
pub mod pass_kind {
    /// A scene pass: the scene from a camera of the sketch.
    pub const SCENE: u32 = 0;
    /// A reflection pass: the camera's view mirrored across a plane.
    pub const REFLECTION: u32 = 1;
    /// A full-screen pass of the sketch's WGSL.
    pub const FULLSCREEN: u32 = 2;
}

/// The input image of a full-screen pass that `addPass` takes.
pub mod pass_source {
    /// None: the pass reads a blank texel.
    pub const NONE: u32 = 0;
    /// The scene color as the camera's passes leave it.
    pub const SCENE_COLOR: u32 = 1;
    /// The outline mask.
    pub const OUTLINE_MASK: u32 = 2;
}

/// The numbers that `textureStat` reads from the texture store.
/// The places of the post-processing values in the block that `postValues` gives: 32-bit floats
/// that TypeScript writes before it calls `setOutput`, `setBloom`, `setLut`, `setVignette`,
/// `setSharpen` or `setOutline`. The
/// values come through engine memory, not as arguments, because the browser stores each fraction
/// that it passes to a call it does not inline in an object of its own.
pub mod post_value {
    /// The exposure.
    pub const EXPOSURE: u32 = 0;
    /// Bloom's intensity, threshold and the threshold's soft edge.
    pub const BLOOM_INTENSITY: u32 = 1;
    pub const BLOOM_THRESHOLD: u32 = 2;
    pub const BLOOM_KNEE: u32 = 3;
    /// The color grading table's intensity.
    pub const LUT_INTENSITY: u32 = 4;
    /// The colors of the table's first texels, red first, then of its last texels.
    pub const LUT_DOMAIN_MIN: u32 = 5;
    pub const LUT_DOMAIN_MAX: u32 = 8;
    /// The vignette's intensity and size. Its falloff and roundness come after bloom's values.
    pub const VIGNETTE_INTENSITY: u32 = 11;
    pub const VIGNETTE_SIZE: u32 = 12;
    /// Ambient occlusion's radius, thickness, distance exponent, distance falloff, scale, samples
    /// and intensity.
    pub const AO_RADIUS: u32 = 13;
    pub const AO_THICKNESS: u32 = 14;
    pub const AO_DISTANCE_EXPONENT: u32 = 15;
    pub const AO_DISTANCE_FALLOFF: u32 = 16;
    pub const AO_SCALE: u32 = 17;
    pub const AO_SAMPLES: u32 = 18;
    pub const AO_INTENSITY: u32 = 19;
    /// The outline's linear line color, red first, then its linear color around hidden parts.
    pub const OUTLINE_COLOR: u32 = 20;
    pub const OUTLINE_HIDDEN_COLOR: u32 = 23;
    /// 1 where the outline draws around hidden parts, else 0, then the line's width in CSS pixels.
    pub const OUTLINE_HIDDEN: u32 = 26;
    pub const OUTLINE_WIDTH: u32 = 27;
    /// Bloom's blend (0 mixes, 1 adds, 2 screens), then the share of each of its 10 levels.
    pub const BLOOM_BLEND: u32 = 28;
    pub const BLOOM_WEIGHTS: u32 = 29;
    /// The vignette's falloff and roundness.
    pub const VIGNETTE_FALLOFF: u32 = 39;
    pub const VIGNETTE_ROUNDNESS: u32 = 40;
    /// Depth of field's focus distance, aperture as an f-number, focal length in millimetres (0
    /// for the camera's), largest blur as a share of the image's height, and aperture blades, in
    /// this order.
    pub const DOF_FOCUS_DISTANCE: u32 = 41;
    pub const DOF_APERTURE: u32 = 42;
    pub const DOF_FOCAL_LENGTH: u32 = 43;
    pub const DOF_MAX_BLUR: u32 = 44;
    pub const DOF_BLADES: u32 = 45;
    /// Depth of field's focus point, x first, then 1 where it focuses on that point, else 0.
    pub const DOF_FOCUS_POINT: u32 = 46;
    pub const DOF_FOCUS_ON_POINT: u32 = 49;
    /// The automatic exposure's metering (0 the mean, 1 the percentile mean), its two percentiles,
    /// its center weight, its speeds while the scene grows brighter and darker in stops per
    /// second, the darkest and the brightest scene it adapts to in stops, and its compensation in
    /// stops, in this order.
    pub const AUTO_EXPOSURE_METERING: u32 = 50;
    pub const AUTO_EXPOSURE_PERCENTILES: u32 = 51;
    pub const AUTO_EXPOSURE_CENTER_WEIGHT: u32 = 53;
    pub const AUTO_EXPOSURE_SPEED_UP: u32 = 54;
    pub const AUTO_EXPOSURE_SPEED_DOWN: u32 = 55;
    pub const AUTO_EXPOSURE_MIN_EV: u32 = 56;
    pub const AUTO_EXPOSURE_MAX_EV: u32 = 57;
    pub const AUTO_EXPOSURE_COMPENSATION: u32 = 58;
    /// Screen-space reflections' intensity, most distance, thickness and most roughness, in this
    /// order.
    pub const SSR_INTENSITY: u32 = 59;
    pub const SSR_MAX_DISTANCE: u32 = 60;
    pub const SSR_THICKNESS: u32 = 61;
    pub const SSR_MAX_ROUGHNESS: u32 = 62;
    /// The sharpening's strength, from 0 to 1.
    pub const SHARPEN: u32 = 63;
    /// Motion blur's shutter, as a share of 1/60 of a second.
    pub const MOTION_BLUR_SHUTTER: u32 = 64;
    /// The longest streak of motion blur, as a share of the image's height.
    pub const MOTION_BLUR_MAX: u32 = 65;
    /// The shares of their distance from middle gray that local exposure lets dark and bright
    /// places keep, in this order.
    pub const LOCAL_EXPOSURE_SHADOWS: u32 = 66;
    pub const LOCAL_EXPOSURE_HIGHLIGHTS: u32 = 67;
    /// The values in the block.
    pub const COUNT: u32 = 68;
}

/// The block of numbers that `callValues` gives: 64-bit floats that TypeScript writes before a
/// setter call that takes numbers, such as `setLightValue`, from place 0 on, in the order that the
/// call's comment gives. Wherever the browser does not inline a call into the core, it makes an
/// object of each fraction that the call takes as an argument. So a setter that a sketch may call
/// in every frame takes its numbers this way, and only whole numbers as arguments.
pub mod call_value {
    /// The numbers in the block: as many as the setter with the most numbers takes.
    pub const COUNT: u32 = 12;
}

/// The places of the local fog volumes' values in the block that `fogVolumeValues` gives:
/// 32-bit floats that TypeScript writes before it calls `setFogVolumes`. The first float is the
/// count, then sixteen floats for each volume: center xyz, density, half extents xyz, softness,
/// linear color rgb, noise amount, noise scale, drift xyz.
pub mod fog_volume_value {
    /// The most volumes a scene may set.
    pub const MAX: u32 = 8;
    /// The floats of one volume.
    pub const STRIDE: u32 = 16;
    /// The floats in the block.
    pub const COUNT: u32 = 1 + MAX * STRIDE;
}

/// The places of the environment's values in the block that `environmentValues` gives: 32-bit
/// floats that TypeScript writes before it calls `setEnvironment`, as the post-processing values
/// come.
pub mod environment_value {
    /// The factor of the environment's light.
    pub const INTENSITY: u32 = 0;
    /// The environment's turn as Euler angles in radians, in the order X, Y, Z.
    pub const ROTATION: u32 = 1;
    /// The nine coefficients of its diffuse light: red, green and blue for each.
    pub const SH: u32 = 4;
    /// The values in the block.
    pub const COUNT: u32 = 31;
}

/// The places of the light probe grid's values in the block that `lightProbeValues` gives: 32-bit
/// floats that TypeScript writes before it calls `setLightProbeGrid`, as the environment's come.
pub mod light_probe_value {
    /// The grid's corner of least x, y and z.
    pub const ORIGIN: u32 = 0;
    /// The spacing between probes along each axis.
    pub const SPACING: u32 = 3;
    /// The probes along each axis.
    pub const COUNTS: u32 = 6;
    /// The factor of the grid's light on every surface.
    pub const INTENSITY: u32 = 9;
    /// The share of the environment's diffuse light that the grid takes over.
    pub const ENVIRONMENT_WEIGHT: u32 = 10;
    /// 1 where the frame's sky and sun light the bounce of a grid that a white sky lit in its bake,
    /// and 0 where the probes hold the bounce itself.
    pub const LIVE_BOUNCE: u32 = 11;
    /// 1 where the probes see some of the sky, so the environment lights what lies past the grid's
    /// box, and 0 where they see none and the edge probes light it.
    pub const SEES_SKY: u32 = 12;
    /// The factor of the light that a live grid's bake took from lamps and glowing surfaces.
    pub const LAMP_INTENSITY: u32 = 13;
    /// 1 where the probes hold the light of more than one bounce, and 0 where they hold one.
    pub const LATER_BOUNCES: u32 = 14;
    /// The values in the block.
    pub const COUNT: u32 = 15;
}

/// The places of the background's values in the block that `backgroundValues` gives: 32-bit floats
/// that TypeScript writes before it calls `setBackgroundSource`, as the environment's values come.
pub mod background_value {
    /// The factor of the background's light.
    pub const INTENSITY: u32 = 0;
    /// An environment's blur, as a roughness from 0 to 1.
    pub const BLUR: u32 = 1;
    /// A cube map's or an environment's turn as Euler angles in radians, in the order X, Y, Z.
    pub const ROTATION: u32 = 2;
    /// The sky's values, with the names of three.js's `Sky` uniforms: a point toward the sun, then
    /// one number each.
    pub const SUN_POSITION: u32 = 5;
    pub const TURBIDITY: u32 = 8;
    pub const RAYLEIGH: u32 = 9;
    pub const MIE_COEFFICIENT: u32 = 10;
    pub const MIE_DIRECTIONAL_G: u32 = 11;
    pub const CLOUD_SCALE: u32 = 12;
    pub const CLOUD_SPEED: u32 = 13;
    pub const CLOUD_COVERAGE: u32 = 14;
    pub const CLOUD_DENSITY: u32 = 15;
    pub const CLOUD_ELEVATION: u32 = 16;
    pub const TIME: u32 = 17;
    /// 1 where the sky shows the sun's disc, else 0.
    pub const SUN_DISC: u32 = 18;
    /// A second sky's sun, whose light adds to the first sky's at the weight that follows.
    pub const SECOND_SUN_POSITION: u32 = 19;
    pub const SECOND_SKY_WEIGHT: u32 = 22;
    /// The physical sky's own values. It takes the sun's position, Rayleigh's factor, the Mie
    /// directional g, the clouds, the time and the sun's disc from the sky's values above.
    pub const SUN_INTENSITY: u32 = 23;
    pub const HAZE: u32 = 24;
    pub const OZONE: u32 = 25;
    pub const GROUND_ALBEDO: u32 = 26;
    pub const ALTITUDE: u32 = 27;
    pub const METERS_PER_UNIT: u32 = 28;
    pub const AERIAL_PERSPECTIVE: u32 = 29;
    /// A point toward the moon, then its light above the air, and the stars' brightness.
    pub const MOON_POSITION: u32 = 30;
    pub const MOON_INTENSITY: u32 = 33;
    pub const STARS: u32 = 34;
    /// The physical sky's layered clouds: 1 while they draw in place of the clouds of the five flat
    /// keys, else 0, then the number of layers, the wind in metres a second, the direction it blows
    /// toward in degrees, how far it has already carried the pattern in metres, the boil, the
    /// growth and the seed.
    pub const CLOUD_LAYERED: u32 = 35;
    pub const CLOUD_LAYER_COUNT: u32 = 36;
    pub const CLOUD_WIND: u32 = 37;
    pub const CLOUD_WIND_DIRECTION: u32 = 38;
    pub const CLOUD_BOIL: u32 = 39;
    pub const CLOUD_GROWTH: u32 = 40;
    pub const CLOUD_SEED: u32 = 41;
    /// How far the towers differ from each other and how often neighbours grow together, from 0 to 1.
    pub const CLOUD_VARIETY: u32 = 42;
    /// How solid the clouds look, from 0 for a soft, spraying edge to 1 for a crisp one.
    pub const CLOUD_DEFINITION: u32 = 43;
    /// How far along the wind's direction the pattern has already moved, in metres.
    pub const CLOUD_WIND_OFFSET: u32 = 44;
    /// The layers, [`cloud_layer_value::COUNT`] values each, in order.
    pub const CLOUD_LAYERS: u32 = 45;
    /// How the clouds shade the scene: the share of their shade that it draws, 0 for no shadows, how
    /// far from the camera the shadows reach, the height in metres of the clouds that the sky draws
    /// without one, and the time in seconds of the layers that cast shadows in the sky's place.
    pub const SHADE: u32 =
        CLOUD_LAYERS + super::cloud_layer_value::COUNT * super::cloud_layer_value::MOST;
    /// The star map's turn, a quaternion.
    pub const STAR_TURN: u32 = SHADE + 4;
    /// The values in the block.
    pub const COUNT: u32 = STAR_TURN + 4;
}

/// The places of one cloud layer's values among the background's layered cloud values, from the
/// layer's first place: its kind, then its heights and sizes in metres and its lifetime in seconds.
pub mod cloud_layer_value {
    /// The kind, as its place in `stratus`, `stratocumulus`, `cumulus`, `cumulonimbus`,
    /// `altocumulus` and `cirrus`.
    pub const KIND: u32 = 0;
    pub const BASE: u32 = 1;
    pub const THICKNESS: u32 = 2;
    pub const COVERAGE: u32 = 3;
    pub const DENSITY: u32 = 4;
    pub const SIZE: u32 = 5;
    pub const TOWERS: u32 = 6;
    pub const TOP: u32 = 7;
    pub const LIFETIME: u32 = 8;
    pub const OPACITY: u32 = 9;
    /// The values of one layer.
    pub const COUNT: u32 = 10;
    /// The most layers.
    pub const MOST: u32 = 4;
}

/// What `setBackgroundSource` draws behind every object.
pub mod background_kind {
    /// Only the background color.
    pub const NONE: u32 = 0;
    /// A 2D texture that fills the view.
    pub const TEXTURE: u32 = 1;
    /// An environment map, which can blur.
    pub const ENVIRONMENT: u32 = 2;
    /// A cube map of six images.
    pub const CUBEMAP: u32 = 3;
    /// three.js's analytic sky.
    pub const SKY: u32 = 4;
    /// The physical sky.
    pub const ATMOSPHERE: u32 = 5;
}

pub mod texture_stat {
    /// The GPU bytes that every texture array holds, free layers included.
    pub const MEMORY_BYTES: u32 = 0;
    /// The GPU bytes of one texture: its layer, with every mip level.
    pub const TEXTURE_BYTES: u32 = 1;
    /// Texel bytes that the last recorded frame uploads.
    pub const LAST_FRAME_BYTES: u32 = 2;
    /// The most texel bytes that any frame uploaded.
    pub const LARGEST_FRAME_BYTES: u32 = 3;
    /// Textures with an image that is not on the GPU yet.
    pub const WAITING: u32 = 4;
    /// The last image id handed out, or 0 before the first.
    pub const IMAGES_SENT: u32 = 5;
    /// The widest and tallest texture the store takes.
    pub const MAX_SIZE: u32 = 6;
    /// The texel bytes that one frame may upload.
    pub const UPLOAD_BUDGET: u32 = 7;
    /// The largest anisotropy that samplers use.
    pub const MAX_ANISOTROPY: u32 = 8;
    /// The GPU bytes that the textures may take, or 0 for no budget.
    pub const MEMORY_BUDGET: u32 = 9;
    /// The largest mip levels of one texture that the memory budget dropped.
    pub const DROPPED_LEVELS: u32 = 10;
    /// The mip levels that the memory budget dropped from every texture.
    pub const DROPPED_TOTAL: u32 = 11;
    /// The textures that the memory budget dropped levels from.
    pub const DROPPED_TEXTURES: u32 = 12;
    /// A number that changes with each drop, each load again asked for and each swap.
    pub const BUDGET_EPOCH: u32 = 13;
    /// The dropped levels that one texture's load again asks for.
    pub const RELOAD_LEVEL: u32 = 14;
    /// The hidden texture that takes the texels of one texture's load again.
    pub const RELOAD_TEXTURE: u32 = 15;
    /// 1 while one texture waits for texels to upload, and 0 otherwise.
    pub const UPLOADING: u32 = 16;
    /// The GPU bytes of the layers of 2D texture arrays that hold a texture.
    pub const USED_MAP_BYTES: u32 = 17;
    /// The GPU bytes of the cube textures.
    pub const USED_CUBE_BYTES: u32 = 18;
    /// The GPU bytes of the 3D textures.
    pub const USED_VOLUME_BYTES: u32 = 19;
    /// The residency groups that hold a texture whose texels are not on the GPU yet, as a mask
    /// with bit `n` for group `n`.
    pub const WAITING_GROUPS: u32 = 20;
    /// The residency groups that hold a texture whose full chain is not on the GPU yet, as a mask
    /// with bit `n` for group `n`: those whose first map waits, and those that still draw a
    /// reduced chain.
    pub const WAITING_FULL_GROUPS: u32 = 21;
    /// The mip levels that a progressive first map holds back, until its full chain swaps in.
    pub const HELD_BACK_LEVELS: u32 = 22;
    /// The GPU bytes that the textures take once the memory budget has dropped every level that
    /// it can.
    pub const MEMORY_FLOOR: u32 = 23;
    /// The bytes of the texels in engine memory that the next frame can start to upload.
    pub const WAITING_BYTES: u32 = 24;
    /// 1 while one texture has no texels, on the GPU or in engine memory, and 0 otherwise.
    pub const EMPTY: u32 = 25;
}

/// The parts of the number that `shadowCasters` returns.
pub mod shadow_casters {
    /// The bits that hold the main directional light's shadow cascades, 0 when it casts none.
    pub const CASCADE_MASK: u32 = 0xff;
    /// Set when point or spot lights cast shadows into the shadow atlas.
    pub const TILES: u32 = 1 << 8;
}

/// What a camera's lens is for, in `setPerspectiveCamera` and `setOrthographicCamera`.
pub mod camera_target {
    /// The camera's view, which draws the frame.
    pub const VIEW: u32 = 0;
    /// The camera that fits the main directional light's cascades, for the debug API.
    pub const SHADOWS: u32 = 1;
    /// The camera of a scene pass's view: this number plus the view's place, from 1.
    pub const PASS_VIEWS: u32 = 2;
    /// The camera of an overlay: this number plus the overlay's place, from 1. It lies past the
    /// place of every view.
    pub const OVERLAYS: u32 = 1 << 8;
}

/// How a depth prepass that a screen step splits from the opaque pass starts the stand-in color
/// that it never draws, in `initEngine`'s `prepass_color`. A benchmark page picks it with
/// ?prepass-color=. `NONE` is the default that the device run chose (D-269).
pub mod prepass_color {
    /// Starts it from what the texture holds, then invalidates it. The engine's behavior before the
    /// device run, kept for measurement.
    pub const LOAD: u32 = 0;
    /// Clears it. The device run showed that the clear does not remove the charge.
    pub const CLEAR: u32 = 1;
    /// Gives the prepass a depth-only framebuffer, with no color attachment.
    pub const NONE: u32 = 2;
}

/// The costs that `setMemoryLimit` limits.
pub mod memory_limit {
    /// The meshes' vertices, indices and morph deltas.
    pub const GEOMETRY: u32 = 0;
    /// The sun's shadow cascades, and the shadow atlas of the spot and point lights.
    pub const SHADOWS: u32 = 1;
}

/// The figures that `memoryCost` gives.
pub mod memory_cost {
    /// The levels of detail that the geometry limit dropped, over every mesh.
    pub const DROPPED_MESH_LEVELS: u32 = 0;
    /// The GPU bytes that the shadow maps of the last recorded frame take.
    pub const SHADOWS: u32 = 1;
    /// The GPU bytes that they would take without the shadow limit.
    pub const SHADOWS_WANTED: u32 = 2;
    /// The bytes of new meshes that fit below the geometry limit before a level drops: 0 while
    /// levels are dropped, and infinite without a limit.
    pub const GEOMETRY_ROOM: u32 = 3;
    /// The GPU bytes that the meshes would take without the geometry limit, without the room that
    /// their buffers keep to grow.
    pub const GEOMETRY_WANTED: u32 = 4;
    /// The GPU bytes that the textures would take without the texture limit.
    pub const TEXTURES_WANTED: u32 = 5;
    /// The bytes that the targets of render passes take, which no limit shrinks.
    pub const PASS_TARGETS: u32 = 6;
}

/// The settings that `setTextureOption` changes.
pub mod texture_option {
    /// The texel bytes that one frame may upload.
    pub const UPLOAD_BUDGET: u32 = 0;
    /// The largest anisotropy that samplers use.
    pub const MAX_ANISOTROPY: u32 = 1;
    /// Any value makes the next recorded frame upload every image that arrived, whatever its
    /// budget, as a held frame must.
    pub const UPLOAD_ALL: u32 = 2;
    /// The GPU memory that the textures may take, in KiB, or 0 for no limit.
    pub const MEMORY_BUDGET_KIB: u32 = 3;
    /// Any value makes the store keep each texture's texels after its upload, so that a new GPU
    /// device uploads them again; 0 frees them once the upload is done (D-164).
    pub const KEEP_COPIES: u32 = 4;
    /// The value is a texture that a shader reads as a texture array, so the store gives it an
    /// array of its own.
    pub const READ_AS_ARRAY: u32 = 5;
}

/// The arrays that `createMeshFromArrays` finds in the staging words, and what it does with them.
/// The staging words hold, one after another, the positions and each array present in this
/// order, as 32-bit floats, then the indices, as 32-bit unsigned integers.
pub mod mesh_arrays {
    pub const NORMALS: u32 = 1;
    pub const UVS: u32 = 2;
    pub const UVS1: u32 = 4;
    /// Colors of three values per vertex, or four with `COLORS_ALPHA`.
    pub const COLORS: u32 = 8;
    pub const COLORS_ALPHA: u32 = 16;
    pub const TANGENTS: u32 = 32;
    pub const INDICES: u32 = 64;
    pub const COMPUTE_NORMALS: u32 = 128;
    pub const COMPUTE_TANGENTS: u32 = 256;
    pub const JOINTS: u32 = 512;
    pub const WEIGHTS: u32 = 1024;
    /// The four-number vertex record of a generated mesh, which a material's vertex offset reads.
    pub const TARGETS: u32 = 2048;
    /// The vertex record holds the mesh's leaf cards (`vertex::CARDS`): each vertex's card anchor
    /// and rank, which the mesh shaders thin the cards by. Needs `TARGETS`.
    pub const CARDS: u32 = 4096;
}

/// The morph target arrays that `createMeshFromArrays` finds in the staging words after the
/// indices: the deltas of the positions, the normals and the tangents, each three 32-bit floats
/// per vertex of each target, then of the colors, four 32-bit floats per vertex of each target,
/// target after target, in this order.
pub mod morph_arrays {
    pub const POSITIONS: u32 = 1;
    pub const NORMALS: u32 = 2;
    pub const TANGENTS: u32 = 4;
    pub const COLORS: u32 = 8;
}

/// The first detail of an E1206 failure: what is wrong with the arrays. The second detail is the
/// array's code, or for the last two problems the element's place.
pub mod arrays_problem {
    pub const NO_VERTICES: u32 = 1;
    pub const LENGTH: u32 = 2;
    pub const NOT_TRIANGLES: u32 = 3;
    pub const TWICE: u32 = 4;
    pub const MISSING: u32 = 5;
    /// The second detail is the place of the index in the indices.
    pub const INDEX_OUT_OF_RANGE: u32 = 6;
    /// The array's type of number is not one that its attribute takes.
    pub const TYPE: u32 = 7;
    /// The morph targets move one vertex more than 255 times, or every mesh's morph targets
    /// together pass what the engine holds. The second detail is that limit in texels.
    pub const MORPH_TOO_LARGE: u32 = 8;
    /// A morph target array does not hold its values per vertex of each target. The second
    /// detail is the array: 0 for positions, 1 for normals, 2 for tangents and 3 for colors.
    pub const MORPH_LENGTH: u32 = 9;
    /// A morph target delta is NaN or infinite. The second detail is its place, and the array's
    /// number, as in `MORPH_LENGTH`, times 2^28.
    pub const MORPH_NOT_FINITE: u32 = 10;
    /// A vertex update named a mesh with joints or morph targets, which take no updates.
    pub const POSED: u32 = 11;
    /// A level cannot draw the base mesh's vertices, because the base is split into parts or its
    /// vertices are posed. The caller copies the level's vertices instead.
    pub const LEVEL_BASE: u32 = 12;
    /// Plus the array's code; the second detail is the place of the value in the array.
    pub const NOT_FINITE: u32 = 16;
}

/// The second detail of a failure to give a mesh levels of detail: what is wrong with the levels.
pub mod level_problem {
    use null3d_render::levels::LevelError;

    /// More levels than a mesh holds, its base mesh included.
    pub const TOO_MANY: u32 = 1;
    /// An error that is not finite, not above 0, or not above the error of the level before.
    pub const ERRORS: u32 = 2;
    /// A level that names no live mesh, or the base mesh itself.
    pub const MESH: u32 = 3;
    /// A level whose vertices have other attributes than the base mesh's.
    pub const FORMAT: u32 = 4;
    /// A level that names a material that is destroyed.
    pub const MATERIAL: u32 = 5;

    /// The problem of a refused set of levels.
    pub fn of(error: LevelError) -> u32 {
        match error {
            LevelError::TooMany => TOO_MANY,
            LevelError::Errors => ERRORS,
            LevelError::Mesh => MESH,
            LevelError::Format => FORMAT,
            LevelError::Material => MATERIAL,
        }
    }
}

/// What a level's switch value measures, as the engine core names it: the level's error, a distance
/// in meters, or the share of the render's height that the bounds cover.
pub mod level_switch {
    use null3d_core::levels::Switch;

    /// The level's error, in the units of the base mesh's positions.
    pub const ERROR: u32 = Switch::Error as u32;
    /// A distance in meters from the camera to the nearest point of the bounds.
    pub const DISTANCE: u32 = Switch::Distance as u32;
    /// The share of the render's height that the bounds cover.
    pub const COVERAGE: u32 = Switch::Coverage as u32;
    /// A leading share of a leaf-card mesh's cards: the size in the mesh's units of a median card
    /// over the root of the share, which switches where a median card covers the quality's card
    /// size in pixels.
    pub const CARDS: u32 = Switch::Cards as u32;
    /// An error in a camera's view and a lamp's. The sun's views draw the level at every distance.
    pub const ERROR_FLAT_TO_SUN: u32 = Switch::ErrorFlatToSun as u32;
}

/// The arrays of the animation table that `animationArrays` returns.
pub mod animation_field {
    /// The clip of each sample slot, as 32-bit unsigned integers.
    pub const SLOT_CLIPS: u32 = 0;
    /// The time in seconds of each sample slot.
    pub const SLOT_TIMES: u32 = 1;
    /// The weight of each sample slot.
    pub const SLOT_WEIGHTS: u32 = 2;
    /// The skinning matrices: twelve floats per joint of each instance.
    pub const MATRICES: u32 = 3;
    /// The rate of each instance's time, which TypeScript writes.
    pub const TIME_SCALES: u32 = 4;
    /// The weight of each layer of each instance, `MAX_LAYERS` per instance, which TypeScript
    /// writes.
    pub const LAYER_WEIGHTS: u32 = 5;
    /// The last frame step's event records, `EVENT_WORDS` 32-bit words each.
    pub const EVENTS: u32 = 6;
    /// Two words: the last frame step's event records, and the events that did not fit.
    pub const EVENT_TOTALS: u32 = 7;
    /// The clip that a play put in each sample slot, as 32-bit unsigned integers, or
    /// `NO_SOURCE` for a slot that no play fills.
    pub const SLOT_SOURCES: u32 = 8;
    /// The blend value of each layer of each instance, `MAX_LAYERS` per instance, which
    /// TypeScript writes.
    pub const BLEND_VALUES: u32 = 9;
    /// The numbers of the next `animatorPlay` or `animatorPlayBlend` call, `play_arg::COUNT`
    /// floats, which TypeScript writes before the call.
    pub const PLAY_ARGS: u32 = 10;
    /// The joint overrides of every instance, `OVERRIDE_BLOCK` floats each, which TypeScript
    /// writes; made by `enableJointOverrides`.
    pub const JOINT_OVERRIDES: u32 = 11;
    /// The look-at target of every instance in the world, 3 64-bit floats each, which TypeScript
    /// writes; made by `enableJointOverrides`.
    pub const LOOK_TARGETS: u32 = 12;
    /// The frames between two frame steps of each instance's pose, 32-bit unsigned integers,
    /// which TypeScript writes.
    pub const UPDATE_INTERVALS: u32 = 13;
}

/// The places of the numbers in the `PLAY_ARGS` array. The numbers cross in engine memory, not as
/// call arguments, so a play allocates nothing in the browser whatever numbers its options hold.
pub mod play_arg {
    /// Seconds of the fade.
    pub const FADE: usize = 0;
    /// The rate of the clip's time, or of the blend.
    pub const SPEED: usize = 1;
    /// The start time in seconds, or the blend's start phase.
    pub const TIME: usize = 2;
    /// The clip's weight.
    pub const WEIGHT: usize = 3;
    /// The blend's value.
    pub const VALUE: usize = 4;
    /// The numbers in the array.
    pub const COUNT: usize = 5;
}

/// What `clipReady` returns while a job worker still resamples the clip: no clip id reaches it.
pub const CLIP_PENDING: u32 = u32::MAX;

/// The bits of `animatorPlay`'s and `animatorPlayBlend`'s `flags`.
pub mod play_flag {
    /// The clip repeats.
    pub const LOOP: u32 = 1;
    /// The clip adds its change from its first frame to the pose.
    pub const ADDITIVE: u32 = 2;
    /// The play gives a start time, or a blend a start phase.
    pub const TIME: u32 = 4;
    /// The play gives the clip's weight.
    pub const WEIGHT: u32 = 8;
    /// The clip plays beside the other clips of its layer.
    pub const JOIN: u32 = 16;
    /// The blend gives its layer's blend value.
    pub const VALUE: u32 = 32;
    /// The play switches its layer with an inertial transition.
    pub const INERTIAL: u32 = 64;
}

/// The first detail of an E1218 failure: what is wrong with the animation data. The second detail
/// says where, as each problem documents.
pub mod animation_problem {
    /// The second detail is the joint count.
    pub const JOINTS: u32 = 1;
    /// The second detail is the joint whose parent is not before it.
    pub const PARENT: u32 = 2;
    /// The second detail is 0 for the rest pose and 1 for the inverse bind matrices.
    pub const LENGTH: u32 = 3;
    /// The second detail is the joint whose value is NaN or infinite.
    pub const NOT_FINITE: u32 = 4;
    /// The second detail is the keys the clip would hold, its frames times its tracks, which pass
    /// the core's limit per clip.
    pub const KEYS: u32 = 5;
    /// The second detail is the skeleton id.
    pub const UNKNOWN_SKELETON: u32 = 6;
    /// The second detail is the clip's joint count.
    pub const WRONG_SKELETON: u32 = 7;
    /// The second detail is the clip event whose time is out of range or not finite.
    pub const EVENTS: u32 = 8;
    /// The second detail is the joint whose mask weight lies outside 0 to 1, or the weight count.
    pub const MASK: u32 = 9;
    /// The second detail is 0 for the fade and 1 for the speed.
    pub const PLAY: u32 = 10;
    /// The second detail is the instance id.
    pub const UNKNOWN_INSTANCE: u32 = 11;
    /// The second detail is the clip id.
    pub const UNKNOWN_CLIP: u32 = 12;
    /// The second detail is the layer.
    pub const LAYER: u32 = 13;
    /// The second detail is the mask id.
    pub const UNKNOWN_MASK: u32 = 14;
    /// Plus the track problem's number (`TrackProblem`); the second detail is the track.
    pub const TRACK: u32 = 16;
}

/// Raycasts and overlap queries: the arrays `queryArrays` names, the query kinds, and the layout
/// of the numbers they read and write. Every array holds 64-bit floats.
pub mod query {
    /// The query's input: a ray's origin and direction, then its far limit; a sphere's centre,
    /// then its radius at the far limit's place; or a box's lowest and highest corners. A
    /// raycast's input goes on with its thresholds and the camera that sprites, points and lines
    /// face, from `INPUT_POINT_THRESHOLD` on.
    pub const INPUT: u32 = 0;
    /// The hit records that queries write, `HIT_FLOATS` numbers each.
    pub const HITS: u32 = 1;
    /// How many hit records the hit array holds now; it moves when it grows.
    pub const HIT_CAPACITY: u32 = 2;
    /// The rays of a batch, `RAY_FLOATS` numbers each: origin, then direction.
    pub const RAYS: u32 = 3;

    /// Numbers in the input array.
    pub const INPUT_FLOATS: u32 = 27;
    /// Where the input holds the far limit or the radius.
    pub const INPUT_LIMIT: u32 = 6;
    /// The point threshold, or a number below 0 for none.
    pub const INPUT_POINT_THRESHOLD: u32 = 7;
    /// The line threshold, or a number below 0 for none.
    pub const INPUT_LINE_THRESHOLD: u32 = 8;
    /// The camera's kind: one of `CAMERA_NONE`, `CAMERA_PERSPECTIVE` and `CAMERA_ORTHOGRAPHIC`.
    pub const INPUT_CAMERA: u32 = 9;
    /// The camera's position in the world, three numbers.
    pub const INPUT_EYE: u32 = 10;
    /// The camera's unit axes to the right, up and along its view, three numbers each.
    pub const INPUT_RIGHT: u32 = 13;
    pub const INPUT_UP: u32 = 16;
    pub const INPUT_FORWARD: u32 = 19;
    /// The world units of a CSS pixel across and up the view: at a depth of 1 for a perspective
    /// camera.
    pub const INPUT_PIXEL: u32 = 22;
    /// The distances to the camera's near and far planes.
    pub const INPUT_NEAR: u32 = 24;
    pub const INPUT_FAR: u32 = 25;
    /// 1 to test both faces of every triangle, whatever its material's side says, and 0 to test
    /// the faces that materials draw.
    pub const INPUT_ALL_FACES: u32 = 26;
    /// No camera: rays miss the rows that need one.
    pub const CAMERA_NONE: u32 = 0;
    /// A perspective camera.
    pub const CAMERA_PERSPECTIVE: u32 = 1;
    /// An orthographic camera.
    pub const CAMERA_ORTHOGRAPHIC: u32 = 2;
    /// Numbers per ray of a batch.
    pub const RAY_FLOATS: u32 = 6;

    /// Numbers per hit record.
    pub const HIT_FLOATS: u32 = 21;
    /// The object's slot, or 0 for a batch row.
    pub const HIT_SLOT: u32 = 0;
    /// The batch's id, or 0 for an object.
    pub const HIT_BATCH: u32 = 1;
    /// The batch row, or -1 for an object.
    pub const HIT_ROW: u32 = 2;
    /// The triangle's index in its mesh, or -1 for an overlap.
    pub const HIT_TRIANGLE: u32 = 3;
    /// The distance along the ray, or -1 for a ray that hit nothing.
    pub const HIT_DISTANCE: u32 = 4;
    /// The hit's point in the world, three numbers.
    pub const HIT_POINT: u32 = 5;
    /// The triangle's unit normal in the world, facing the ray's origin, three numbers.
    pub const HIT_NORMAL: u32 = 8;
    /// The first texture coordinates at the hit, two numbers: NaN when the hit has none.
    pub const HIT_UV: u32 = 11;
    /// 1 when the hit carries first texture coordinates, 0 when it does not.
    pub const HIT_HAS_UV: u32 = 13;
    /// 1 when the ray met the back of the triangle, whose own normal points along the ray, and 0
    /// when it met the front.
    pub const HIT_BACK_FACING: u32 = 14;
    /// The second texture coordinates at the hit, two numbers: NaN when the hit has none.
    pub const HIT_UV1: u32 = 15;
    /// 1 when the hit carries second texture coordinates, 0 when it does not.
    pub const HIT_HAS_UV1: u32 = 17;
    /// The mesh's interpolated vertex normal at the hit, in the world, three numbers: NaN when the
    /// hit has none.
    pub const HIT_MESH_NORMAL: u32 = 18;

    /// The closest hit.
    pub const CLOSEST: u32 = 0;
    /// Whether anything is hit.
    pub const ANY: u32 = 1;
    /// Every hit, nearest first.
    pub const ALL: u32 = 2;
    /// Items with a triangle within a sphere.
    pub const SPHERE: u32 = 3;
    /// Items with a triangle within a box.
    pub const BOX: u32 = 4;

    /// What a query returns when it fails.
    pub const FAILED: u32 = u32::MAX;
}

/// What a per-frame count returns where the core does not count, such as visible entries where the
/// GPU culls.
pub const NOT_COUNTED: u32 = u32::MAX;

/// The generated module's text.
pub fn typescript() -> String {
    let mut out = String::from(
        "// Generated by `cargo test -p null3d-wasm` from crates/null3d-wasm/src/constants.rs.\n\
         // Do not edit: set NULL3D_UPDATE_GENERATED=1 and run that command to rewrite it.\n\n",
    );
    // A slice, not an array of a stated length, so work that adds a group changes no count.
    let groups: &[(&str, &[(&str, u32)])] = &[
        (
            "COMMAND",
            &[
                ("CREATE", op::CREATE),
                ("DESTROY", op::DESTROY),
                ("SET_PARENT", op::SET_PARENT),
                ("SET_MESH", op::SET_MESH),
                ("SET_MATERIAL", op::SET_MATERIAL),
                ("SET_DYNAMIC", op::SET_DYNAMIC),
                ("SET_VISIBLE", op::SET_VISIBLE),
                ("SET_LAYERS", op::SET_LAYERS),
                ("SET_FLAGS", op::SET_FLAGS),
                ("SET_RENDER_ORDER", op::SET_RENDER_ORDER),
                ("SET_SKIN", op::SET_SKIN),
                ("SET_MORPH", op::SET_MORPH),
                ("SET_LEVEL_BIAS", op::SET_LEVEL_BIAS),
                ("SET_DRAW_RANGE", op::SET_DRAW_RANGE),
                ("KEEP_WORLD", op::KEEP_WORLD),
                ("WORDS", COMMAND_WORDS),
            ],
        ),
        (
            "FLAG",
            &[
                ("DYNAMIC", flags::DYNAMIC),
                ("VISIBLE", flags::VISIBLE),
                ("CAST_SHADOWS", flags::CAST_SHADOWS),
                ("RECEIVE_SHADOWS", flags::RECEIVE_SHADOWS),
                ("UNCULLED", flags::UNCULLED),
                ("CUSTOM_BOUNDS", flags::CUSTOM_BOUNDS),
                ("OUTLINED", flags::OUTLINED),
                ("OCCLUDER", flags::OCCLUDER),
                ("NOT_OCCLUDER", flags::NOT_OCCLUDER),
                ("TRACKED", flags::TRACKED),
            ],
        ),
        ("LAYERS", &[("DEFAULT", DEFAULT_LAYERS)]),
        // The layer of the light tables that holds the first reflection probe's map.
        (
            "PROBE_MAP",
            &[("FIRST_LAYER", light_tables::FIRST_IMAGE_LAYER)],
        ),
        (
            "CAPSULE",
            &[
                (
                    "DEFAULT_STRENGTH_BITS",
                    null3d_render::capsule::DEFAULT_STRENGTH.to_bits(),
                ),
                ("FLOATS", null3d_render::capsule::FLOATS as u32),
            ],
        ),
        ("CELL", &[("SIZE", CELL_SIZE as u32), ("MAX", MAX_CELLS)]),
        (
            "LIGHT_KIND",
            &[
                ("DIRECTIONAL", light_kind::DIRECTIONAL),
                ("POINT", light_kind::POINT),
                ("SPOT", light_kind::SPOT),
                ("HEMISPHERE", light_kind::HEMISPHERE),
                ("AMBIENT", light_kind::AMBIENT),
                ("RECT", light_kind::RECT),
                ("TUBE", light_kind::TUBE),
            ],
        ),
        (
            "LIGHT_COLOR",
            &[("MAIN", light_color::MAIN), ("GROUND", light_color::GROUND)],
        ),
        // The directional lights that a view draws: the shown ones that share a layer with it,
        // the first created first, the main light and its fill lights.
        (
            "LIGHT_DIRECTIONAL",
            &[("KEPT", MAX_FILL_DIRECTIONAL_LIGHTS as u32 + 1)],
        ),
        (
            "LIGHT_VALUE",
            &[
                ("INTENSITY", light_value::INTENSITY),
                ("RANGE", light_value::RANGE),
                ("DECAY", light_value::DECAY),
                ("ANGLE", light_value::ANGLE),
                ("PENUMBRA", light_value::PENUMBRA),
                ("SHADOW_BIAS", light_value::SHADOW_BIAS),
                ("SHADOW_NORMAL_BIAS", light_value::SHADOW_NORMAL_BIAS),
                ("SHADOW_CASCADES", light_value::SHADOW_CASCADES),
                ("SHADOW_MAP_SIZE", light_value::SHADOW_MAP_SIZE),
                ("SHADOW_DISTANCE", light_value::SHADOW_DISTANCE),
                ("SHADOW_CONTACT", light_value::SHADOW_CONTACT),
                ("WIDTH", light_value::WIDTH),
                ("HEIGHT", light_value::HEIGHT),
                ("RADIUS", light_value::RADIUS),
                ("IMAGE", light_value::IMAGE),
                ("HERO_SIZE", light_value::HERO_SIZE),
                ("SHADOW_INTENSITY", light_value::SHADOW_INTENSITY),
                ("SHADOW_ANGULAR_SIZE", light_value::SHADOW_ANGULAR_SIZE),
            ],
        ),
        (
            "SCENE_FIELD",
            &[
                ("POSITIONS", scene_field::POSITIONS),
                ("ROTATIONS", scene_field::ROTATIONS),
                ("SCALES", scene_field::SCALES),
                ("LOCAL_RADII", scene_field::LOCAL_RADII),
                ("DIRTY_WORDS", scene_field::DIRTY_WORDS),
                ("LOCAL_CENTERS", scene_field::LOCAL_CENTERS),
                ("POSITION_CELLS", scene_field::POSITION_CELLS),
            ],
        ),
        (
            "BATCH_FIELD",
            &[
                ("POSITIONS", batch_field::POSITIONS),
                ("ROTATIONS", batch_field::ROTATIONS),
                ("SCALES", batch_field::SCALES),
                ("COLORS", batch_field::COLORS),
                ("SIZES", batch_field::SIZES),
                ("FRAMES", batch_field::FRAMES),
                ("DIRTY_WORDS", batch_field::DIRTY_WORDS),
                ("VALUES", batch_field::VALUES),
                ("RANGES", batch_field::RANGES),
            ],
        ),
        (
            "SPRITE",
            &[("MAX_ATLAS_SIDE", null3d_core::sprites::MAX_ATLAS_SIDE)],
        ),
        (
            "LINE_MODE",
            &[
                ("SEGMENTS", LineMode::Segments as u32),
                ("STRIP", LineMode::Strip as u32),
                ("LOOP", LineMode::Loop as u32),
            ],
        ),
        (
            "QUERY",
            &[
                ("INPUT", query::INPUT),
                ("HITS", query::HITS),
                ("HIT_CAPACITY", query::HIT_CAPACITY),
                ("RAYS", query::RAYS),
                ("INPUT_FLOATS", query::INPUT_FLOATS),
                ("INPUT_LIMIT", query::INPUT_LIMIT),
                ("INPUT_POINT_THRESHOLD", query::INPUT_POINT_THRESHOLD),
                ("INPUT_LINE_THRESHOLD", query::INPUT_LINE_THRESHOLD),
                ("INPUT_CAMERA", query::INPUT_CAMERA),
                ("INPUT_EYE", query::INPUT_EYE),
                ("INPUT_RIGHT", query::INPUT_RIGHT),
                ("INPUT_UP", query::INPUT_UP),
                ("INPUT_FORWARD", query::INPUT_FORWARD),
                ("INPUT_PIXEL", query::INPUT_PIXEL),
                ("INPUT_NEAR", query::INPUT_NEAR),
                ("INPUT_FAR", query::INPUT_FAR),
                ("INPUT_ALL_FACES", query::INPUT_ALL_FACES),
                ("CAMERA_NONE", query::CAMERA_NONE),
                ("CAMERA_PERSPECTIVE", query::CAMERA_PERSPECTIVE),
                ("CAMERA_ORTHOGRAPHIC", query::CAMERA_ORTHOGRAPHIC),
                ("RAY_FLOATS", query::RAY_FLOATS),
                ("HIT_FLOATS", query::HIT_FLOATS),
                ("HIT_SLOT", query::HIT_SLOT),
                ("HIT_BATCH", query::HIT_BATCH),
                ("HIT_ROW", query::HIT_ROW),
                ("HIT_TRIANGLE", query::HIT_TRIANGLE),
                ("HIT_DISTANCE", query::HIT_DISTANCE),
                ("HIT_POINT", query::HIT_POINT),
                ("HIT_NORMAL", query::HIT_NORMAL),
                ("HIT_UV", query::HIT_UV),
                ("HIT_HAS_UV", query::HIT_HAS_UV),
                ("HIT_BACK_FACING", query::HIT_BACK_FACING),
                ("HIT_UV1", query::HIT_UV1),
                ("HIT_HAS_UV1", query::HIT_HAS_UV1),
                ("HIT_MESH_NORMAL", query::HIT_MESH_NORMAL),
                ("CLOSEST", query::CLOSEST),
                ("ANY", query::ANY),
                ("ALL", query::ALL),
                ("SPHERE", query::SPHERE),
                ("BOX", query::BOX),
                ("FAILED", query::FAILED),
            ],
        ),
        (
            "DEBUG_LINE_FIELD",
            &[
                ("POSITIONS", debug_line_field::POSITIONS),
                ("COLORS", debug_line_field::COLORS),
            ],
        ),
        (
            "RING_FIELD",
            &[
                ("RECORDS", ring_field::RECORDS),
                ("CAPACITY", ring_field::CAPACITY),
                ("WRITE_INDEX", ring_field::WRITE_INDEX),
                ("READ_INDEX", ring_field::READ_INDEX),
            ],
        ),
        (
            "HANDLE",
            &[
                ("SLOT_BITS", SLOT_BITS),
                ("GENERATION_BITS", GENERATION_BITS),
                ("DEAD_GENERATION", DEAD_GENERATION),
            ],
        ),
        (
            "CORE",
            &[
                ("NO_PARENT", NO_PARENT),
                ("NO_MESH", NO_MESH),
                ("NO_MATERIAL", NO_MATERIAL),
                ("MATRIX_FLOATS", MATRIX_FLOATS as u32),
                ("NOT_COUNTED", NOT_COUNTED),
            ],
        ),
        (
            "LIMIT",
            &[
                (
                    "PORTABLE_STORAGE_BINDING_BYTES",
                    sizes::PORTABLE_STORAGE_BINDING_BYTES,
                ),
                ("PORTABLE_BUFFER_BYTES", MAX_BUFFER_BYTES as u32),
                ("MAX_USEFUL_BINDING_BYTES", MAX_USEFUL_BINDING_BYTES),
                ("INSTANCE_STRIDE", sizes::INSTANCE_STRIDE),
                ("PORTABLE_MAX_SOURCES", PORTABLE_MAX_SOURCES),
                ("MATRICES_PER_TEXTURE_ROW", sizes::MATRICES_PER_TEXTURE_ROW),
                (
                    "WEBGL2_MIN_TEXTURE_SIZE",
                    CpuCulledConfig::default().max_texture_size,
                ),
                ("WEBGL2_MAX_SOURCES", 1 << MAX_SOURCE_BITS),
                ("MSAA_SAMPLES", Antialias::Msaa.samples()),
                ("START_OBJECTS", crate::START_OBJECTS),
                ("MAX_OBJECTS", MAX_SLOTS),
            ],
        ),
        (
            "CAPABILITY",
            &[
                ("MULTI_DRAW", Capabilities::MULTI_DRAW.0 as u32),
                ("TEXTURE_BC", Capabilities::TEXTURE_BC.0 as u32),
                ("TEXTURE_ETC2", Capabilities::TEXTURE_ETC2.0 as u32),
                ("TEXTURE_ASTC", Capabilities::TEXTURE_ASTC.0 as u32),
                (
                    "TRANSIENT_ATTACHMENTS",
                    Capabilities::TRANSIENT_ATTACHMENTS.0 as u32,
                ),
                ("FLOAT16_TARGETS", Capabilities::FLOAT16_TARGETS.0 as u32),
                (
                    "FIRST_PROVOKING_VERTEX",
                    Capabilities::FIRST_PROVOKING_VERTEX.0 as u32,
                ),
                (
                    "WHOLE_COMPRESSED_LAYERS",
                    Capabilities::WHOLE_COMPRESSED_LAYERS.0 as u32,
                ),
            ],
        ),
        (
            "ANTIALIAS",
            &[
                ("NONE", Antialias::None.code()),
                ("FXAA", Antialias::Fxaa.code()),
                ("MSAA", Antialias::Msaa.code()),
            ],
        ),
        // WebGPU's skinning modes, which ?skinning= picks: the vertex shaders by default, or the
        // skinning pass with or without its savings (decision record D-20).
        (
            "SKINNING",
            &[
                ("LEAN", SkinningMode::LEAN.code()),
                ("VERTEX", SkinningMode::VERTEX.code()),
                ("FULL", SkinningMode::FULL.code()),
                ("SKIP_ONLY", SkinningMode::SKIP_ONLY.code()),
                ("NARROW_ONLY", SkinningMode::NARROW_ONLY.code()),
            ],
        ),
        (
            "TONE_MAPPING",
            &[
                ("ACES", ToneMapping::Aces.code()),
                ("AGX", ToneMapping::Agx.code()),
                ("NEUTRAL", ToneMapping::Neutral.code()),
                ("NONE", ToneMapping::None.code()),
                ("AGX_PUNCHY", ToneMapping::AgxPunchy.code()),
            ],
        ),
        // The layout of a particle system's records and values in engine memory.
        (
            "PARTICLE",
            &[
                ("RECORD_BYTES", particles::RECORD_BYTES),
                ("BIRTH_FLOATS", particles::BIRTH_FLOATS as u32),
                ("PARAM_FLOATS", particles::PARAM_FLOATS as u32),
                ("FRAME_FLOATS", particles::FRAME_FLOATS as u32),
                ("MAX_SYSTEMS", particles::MAX_SYSTEMS as u32),
                ("MAX_RECORDS", particles::MAX_RECORDS),
                (
                    "EMITTER_HEADER_FLOATS",
                    particles::EMITTER_HEADER_FLOATS as u32,
                ),
                ("EMITTER_ROW_FLOATS", particles::EMITTER_ROW_FLOATS as u32),
                (
                    "EMITTER_FIXED_FLOATS",
                    particles::EMITTER_FIXED_FLOATS as u32,
                ),
                (
                    "EMITTER_SUB_MATRIX_FLOATS",
                    particles::EMITTER_SUB_MATRIX_FLOATS as u32,
                ),
            ],
        ),
        // The most that a draw whose instance count the GPU writes holds.
        (
            "FEATURE_INSTANCE",
            &[
                ("MAX_DRAWS", feature_instances::MAX_FEATURE_INSTANCES),
                ("MAX_CAPACITY", feature_instances::MAX_CAPACITY),
                ("INSTANCE_FLOATS", feature_instances::INSTANCE_FLOATS),
                ("INSTANCE_BYTES", feature_instances::INSTANCE_BYTES),
                ("COUNT_BYTES", feature_instances::COUNT_BYTES),
            ],
        ),
        // The most that a draw which makes its own vertices holds.
        (
            "VERTEX_DRAW",
            &[
                ("MAX_DRAWS", vertex_draws::MAX_DRAWS as u32),
                ("MAX_VERTICES", vertex_draws::MAX_VERTICES),
                ("MAX_INSTANCES", vertex_draws::MAX_INSTANCES),
            ],
        ),
        (
            "SHADING",
            &[
                ("LIT", shading::LIT),
                ("UNLIT", shading::UNLIT),
                ("TEXCOORDS", shading::TEXCOORDS),
                ("UNLIT_MAP", shading::UNLIT_MAP),
                ("SPRITE", shading::SPRITE),
                ("LINE", shading::LINE),
                ("LINE_LIT", shading::LINE_LIT),
                ("PARTICLE", shading::PARTICLE),
                ("PARTICLE_LIT", shading::PARTICLE_LIT),
                ("PARTICLE_STRIP", shading::PARTICLE_STRIP),
                ("PARTICLE_STRIP_LIT", shading::PARTICLE_STRIP_LIT),
                ("CUSTOM_FIRST", shading::CUSTOM_FIRST),
                ("CUSTOM_ATTRIBUTE_SHIFT", shading::CUSTOM_ATTRIBUTE_SHIFT),
                ("CUSTOM_BASE_COLOR", shading::CUSTOM_BASE_COLOR),
                ("CUSTOM_TEXTURE_SHIFT", shading::CUSTOM_TEXTURE_SHIFT),
                ("CUSTOM_TRANSMISSION", shading::CUSTOM_TRANSMISSION),
                ("CUSTOM_ROW_VALUES", shading::CUSTOM_ROW_VALUES),
                ("CUSTOM_CASTER", shading::CUSTOM_CASTER),
                ("CUSTOM_OBJECT_IDS", shading::CUSTOM_OBJECT_IDS),
                ("CUSTOM_SHAPES_DEPTH", shading::CUSTOM_SHAPES_DEPTH),
                ("EXTRA_SINGLE_LAYER", shading::EXTRA_SINGLE_LAYER),
                ("EXTRA_UNLIT", shading::EXTRA_UNLIT),
                ("EXTRA_TIMELESS", shading::EXTRA_TIMELESS),
            ],
        ),
        // The row flags that a material may change after its creation.
        (
            "MATERIAL_FLAG",
            &[
                ("NO_PROBES", flag::NO_PROBES),
                ("NO_ENVIRONMENT_DIFFUSE", flag::NO_ENVIRONMENT_DIFFUSE),
                ("LIGHT_MAP_RGBM", flag::LIGHT_MAP_RGBM),
            ],
        ),
        // The float of a material's row that holds its row flags as a whole number, which the
        // scene's lighting report reads.
        ("MATERIAL_ROW", &[("FLAGS", param::FLAGS as u32)]),
        // What a mesh and material pair takes light from, as `pairLight` gives it.
        (
            "PAIR_LIGHT",
            &[("DRAWN", pair_light::DRAWN), ("GRID", pair_light::GRID)],
        ),
        // The features that `createMaterial` takes, fixed from then on.
        (
            "MATERIAL_FEATURE",
            &[
                ("DOUBLE_SIDED", feature::DOUBLE_SIDED),
                ("VERTEX_COLORS", feature::VERTEX_COLORS),
                ("FLAT_SHADING", feature::FLAT_SHADING),
                ("ALPHA_MASK", feature::ALPHA_MASK),
                ("BLEND", feature::BLEND),
                ("NO_DEPTH_WRITE", feature::NO_DEPTH_WRITE),
                ("NO_DEPTH_TEST", feature::NO_DEPTH_TEST),
                ("NO_COLOR_WRITE", feature::NO_COLOR_WRITE),
                ("ADDITIVE", feature::ADDITIVE),
                ("MULTIPLY", feature::MULTIPLY),
                ("NO_FOG", feature::NO_FOG),
                ("NO_CONTACT_SHADOWS", feature::NO_CONTACT_SHADOWS),
                ("ALPHA_TO_COVERAGE", feature::ALPHA_TO_COVERAGE),
                ("ALPHA_HASH", feature::ALPHA_HASH),
                ("SINGLE_PASS", feature::SINGLE_PASS),
                ("TRANSMISSION", feature::TRANSMISSION),
                ("TRANSLUCENCY", feature::TRANSLUCENCY),
                ("SUBSURFACE", feature::SUBSURFACE),
                ("SHADOW_CATCHER", feature::SHADOW_CATCHER),
                ("COAT_SHEEN", feature::COAT_SHEEN),
                ("WEIGHTED", feature::WEIGHTED),
                ("DECAL", feature::DECAL),
                ("WIREFRAME", feature::WIREFRAME),
                ("PARALLAX", feature::PARALLAX),
                ("NO_TONE_MAP", feature::NO_TONE_MAP),
                ("SCENE_DEPTH", feature::SCENE_DEPTH),
                ("IRIDESCENCE", feature::IRIDESCENCE),
                ("ANISOTROPY", feature::ANISOTROPY),
                ("CASTS_BOTH_FACES", feature::CASTS_BOTH_FACES),
                ("MOVING_VERTICES", feature::MOVING_VERTICES),
                ("STILL_CASTER", feature::STILL_CASTER),
                ("CASTER_COVERAGE", feature::CASTER_COVERAGE),
            ],
        ),
        // The debug views that `setDebugView` takes.
        (
            "DEBUG_VIEW",
            &[
                ("LIT", debug_view::code::LIT),
                ("NORMALS", debug_view::code::NORMALS),
                ("DEPTH", debug_view::code::DEPTH),
                ("OVERDRAW", debug_view::code::OVERDRAW),
                ("WIREFRAME", debug_view::code::WIREFRAME),
                ("SHADOWS", debug_view::code::SHADOWS),
                ("MOTION", debug_view::code::MOTION),
                ("LEVELS", debug_view::code::LEVELS),
                ("LIGHT_MAP", debug_view::code::LIGHT_MAP),
                ("LIGHT_MAP_DIRECTION", debug_view::code::LIGHT_MAP_DIRECTION),
                ("LIGHT_MAP_ZERO", debug_view::code::LIGHT_MAP_ZERO),
                ("LIGHT_MAP_WEIGHT", debug_view::code::LIGHT_MAP_WEIGHT),
                ("ENVIRONMENT_SHARE", debug_view::code::ENVIRONMENT_SHARE),
                ("SHADING_NORMAL", debug_view::code::SHADING_NORMAL),
                ("SHADOWS_LOCAL", debug_view::code::SHADOWS_LOCAL),
            ],
        ),
        // The bits of the debug switches that `setDebugRows` takes.
        (
            "DEBUG_ROWS",
            &[
                ("NO_LIGHT_MAPS", debug_view::row_switch::NO_LIGHT_MAPS),
                (
                    "NO_LIGHT_MAP_DIRECTIONS",
                    debug_view::row_switch::NO_LIGHT_MAP_DIRECTIONS,
                ),
                (
                    "METAL_ENVIRONMENT_OFF",
                    debug_view::row_switch::METAL_ENVIRONMENT_OFF,
                ),
                (
                    "METAL_ENVIRONMENT_ON",
                    debug_view::row_switch::METAL_ENVIRONMENT_ON,
                ),
            ],
        ),
        // The fog curves that `setFog` takes, and its code for no fog.
        (
            "FOG_CURVE",
            &[
                ("NONE", fog::curve::NONE),
                ("LINEAR", fog::curve::LINEAR),
                ("EXP2", fog::curve::EXP2),
                ("EXPONENTIAL", fog::curve::EXPONENTIAL),
            ],
        ),
        (
            "MAP_SLOT",
            &[
                ("BASE_COLOR", map_slot::BASE_COLOR),
                ("METAL_ROUGH", map_slot::METAL_ROUGH),
                ("NORMAL", map_slot::NORMAL),
                ("OCCLUSION", map_slot::OCCLUSION),
                ("EMISSIVE", map_slot::EMISSIVE),
                ("LIGHT", map_slot::LIGHT),
                ("SPECULAR_INTENSITY", map_slot::SPECULAR_INTENSITY),
                ("SPECULAR_COLOR", map_slot::SPECULAR_COLOR),
                ("DIFFUSE_TRANSMISSION", map_slot::DIFFUSE_TRANSMISSION),
                (
                    "DIFFUSE_TRANSMISSION_COLOR",
                    map_slot::DIFFUSE_TRANSMISSION_COLOR,
                ),
                ("COAT", map_slot::COAT),
                ("COAT_ROUGHNESS", map_slot::COAT_ROUGHNESS),
                ("COAT_NORMAL", map_slot::COAT_NORMAL),
                ("SHEEN_COLOR", map_slot::SHEEN_COLOR),
                ("SHEEN_ROUGHNESS", map_slot::SHEEN_ROUGHNESS),
                ("IRIDESCENCE", map_slot::IRIDESCENCE),
                ("IRIDESCENCE_THICKNESS", map_slot::IRIDESCENCE_THICKNESS),
                ("ANISOTROPY", map_slot::ANISOTROPY),
                ("TRANSMISSION", map_slot::TRANSMISSION),
                ("THICKNESS", map_slot::THICKNESS),
                ("BUMP", map_slot::BUMP),
                ("DISPLACEMENT", map_slot::DISPLACEMENT),
                ("LIGHT_MAP_DIRECTION", map_slot::LIGHT_MAP_DIRECTION),
            ],
        ),
        // The row slot that holds each map's texture, which is the slot whose own transform the
        // shader reads: the layer maps and the maps that take the normal map's slot share one.
        (
            "MAP_ROW_SLOT",
            &[
                ("COAT", map_slot::COAT_ROW),
                ("COAT_ROUGHNESS", map_slot::COAT_ROUGHNESS_ROW),
                ("COAT_NORMAL", map_slot::COAT_NORMAL_ROW),
                ("SHEEN_COLOR", map_slot::SHEEN_COLOR_ROW),
                ("SHEEN_ROUGHNESS", map_slot::SHEEN_ROUGHNESS_ROW),
                ("IRIDESCENCE", map_slot::IRIDESCENCE_ROW),
                ("IRIDESCENCE_THICKNESS", map_slot::IRIDESCENCE_THICKNESS_ROW),
                ("ANISOTROPY", map_slot::ANISOTROPY_ROW),
                ("TRANSMISSION", map_slot::TRANSMISSION_ROW),
                ("THICKNESS", map_slot::THICKNESS_ROW),
                ("BUMP", map_slot::NORMAL),
                ("DISPLACEMENT", map_slot::NORMAL),
            ],
        ),
        // The values that `setMaterialValue` changes, by the float where each starts in a row.
        (
            "MATERIAL_PARAM",
            &[
                ("COLOR", param::COLOR as u32),
                ("OPACITY", param::OPACITY as u32),
                ("EMISSIVE", param::EMISSIVE as u32),
                ("EMISSIVE_INTENSITY", param::EMISSIVE_INTENSITY as u32),
                ("ALPHA_CUTOFF", param::ALPHA_CUTOFF as u32),
                ("METALNESS", param::METALNESS as u32),
                ("ROUGHNESS", param::ROUGHNESS as u32),
                ("NORMAL_SCALE", param::NORMAL_SCALE as u32),
                ("OCCLUSION_STRENGTH", param::OCCLUSION_STRENGTH as u32),
                ("OCCLUSION_DIRECT", param::OCCLUSION_DIRECT as u32),
                ("HEX_TILING_STRENGTH", param::HEX_TILING_STRENGTH as u32),
                ("HEX_TILING_SCALE", param::HEX_TILING_SCALE as u32),
                ("SURFACE_MASKS", param::SURFACE_MASKS as u32),
                ("LIGHT_MAP_INTENSITY", param::LIGHT_MAP_INTENSITY as u32),
                (
                    "LIGHT_MAP_MIN_RADIANCE",
                    param::LIGHT_MAP_MIN_RADIANCE as u32,
                ),
                ("ALPHA_COVERAGE_SHIFT", param::ALPHA_COVERAGE_SHIFT as u32),
                ("LIGHT_MAP_BAKE_SCALE", param::LIGHT_MAP_BAKE_SCALE as u32),
                ("ENV_INTENSITY", param::ENV_INTENSITY as u32),
                ("UV_U", param::UV_U as u32),
                ("UV_V", param::UV_V as u32),
                ("MAP_UV", param::MAP_UV as u32),
                ("MAP_UV_STRIDE", param::MAP_UV_STRIDE as u32),
                ("REFLECTANCE", param::REFLECTANCE as u32),
                ("SPECULAR_COLOR", param::SPECULAR_COLOR as u32),
                ("SPECULAR_INTENSITY", param::SPECULAR_INTENSITY as u32),
                ("TRANSMISSION", param::TRANSMISSION as u32),
                ("THICKNESS", param::THICKNESS as u32),
                ("IOR", param::IOR as u32),
                ("ATTENUATION_COLOR", param::ATTENUATION_COLOR as u32),
                ("ATTENUATION_DISTANCE", param::ATTENUATION_DISTANCE as u32),
                (
                    "DIFFUSE_TRANSMISSION_COLOR",
                    param::DIFFUSE_TRANSMISSION_COLOR as u32,
                ),
                ("DIFFUSE_TRANSMISSION", param::DIFFUSE_TRANSMISSION as u32),
                ("SHADOW_TRANSMISSION", param::SHADOW_TRANSMISSION as u32),
                ("SUBSURFACE_COLOR", param::SUBSURFACE_COLOR as u32),
                ("SUBSURFACE_RADIUS", param::SUBSURFACE_RADIUS as u32),
                ("CLEARCOAT", param::CLEARCOAT as u32),
                ("CLEARCOAT_ROUGHNESS", param::CLEARCOAT_ROUGHNESS as u32),
                (
                    "CLEARCOAT_NORMAL_SCALE",
                    param::CLEARCOAT_NORMAL_SCALE as u32,
                ),
                ("SHEEN_COLOR", param::SHEEN_COLOR as u32),
                ("SHEEN_ROUGHNESS", param::SHEEN_ROUGHNESS as u32),
                ("IRIDESCENCE", param::IRIDESCENCE as u32),
                ("IRIDESCENCE_IOR", param::IRIDESCENCE_IOR as u32),
                (
                    "IRIDESCENCE_THICKNESS_MIN",
                    param::IRIDESCENCE_THICKNESS_MIN as u32,
                ),
                (
                    "IRIDESCENCE_THICKNESS_MAX",
                    param::IRIDESCENCE_THICKNESS_MAX as u32,
                ),
                ("ANISOTROPY", param::ANISOTROPY as u32),
                ("ANISOTROPY_ROTATION", param::ANISOTROPY_ROTATION as u32),
                ("DISPERSION", param::DISPERSION as u32),
                ("LIGHT_MAP_SCALE", param::LIGHT_MAP_SCALE as u32),
                ("LIGHT_MAP_OFFSET", param::LIGHT_MAP_OFFSET as u32),
                ("DECAL_FADE_START", param::DECAL_FADE_START as u32),
                ("DECAL_FADE_END", param::DECAL_FADE_END as u32),
                ("DECAL_EDGE_FADE", param::DECAL_EDGE_FADE as u32),
                ("DECAL_MODE", param::DECAL_MODE as u32),
                ("WETNESS", param::WETNESS as u32),
                ("WETNESS_PACKED", param::WETNESS_PACKED as u32),
            ],
        ),
        // The custom effects that `setEffect` takes, and the floats of each one's uniforms, which
        // TypeScript writes at `effectValues` first.
        (
            "EFFECT",
            &[
                ("MAX", null3d_render::effects::MAX_EFFECTS as u32),
                ("FLOATS", null3d_render::effects::EFFECT_FLOATS as u32),
                ("TEXTURES", null3d_render::effects::MAX_TEXTURES as u32),
                ("DEPTH", effect_flag::DEPTH),
                ("BLOOM_SHIFT", effect_flag::BLOOM_SHIFT),
            ],
        ),
        // The kinds of pass that `addPass` adds, and the input images of a full-screen pass.
        (
            "PASS_KIND",
            &[
                ("SCENE", pass_kind::SCENE),
                ("REFLECTION", pass_kind::REFLECTION),
                ("FULLSCREEN", pass_kind::FULLSCREEN),
            ],
        ),
        (
            "PASS_SOURCE",
            &[
                ("NONE", pass_source::NONE),
                ("SCENE_COLOR", pass_source::SCENE_COLOR),
                ("OUTLINE_MASK", pass_source::OUTLINE_MASK),
            ],
        ),
        // The most scene passes that draw at once: every view but the camera's.
        (
            "SCENE_PASS",
            &[("MAX", null3d_render::view::MAX_VIEWS as u32 - 1)],
        ),
        // Reflection probes: the most a scene has, the views that their captures take while it has
        // one, and the flags of `setReflectionProbe`.
        (
            "REFLECTION_PROBE",
            &[
                ("MAX", null3d_render::probes::MAX_PROBES as u32),
                ("VIEWS", 6),
                ("BOX_PROJECTION", probe_flag::BOX_PROJECTION),
                ("ALWAYS", probe_flag::ALWAYS),
            ],
        ),
        (
            "POST_VALUE",
            &[
                ("EXPOSURE", post_value::EXPOSURE),
                ("BLOOM_INTENSITY", post_value::BLOOM_INTENSITY),
                ("BLOOM_THRESHOLD", post_value::BLOOM_THRESHOLD),
                ("BLOOM_KNEE", post_value::BLOOM_KNEE),
                ("LUT_INTENSITY", post_value::LUT_INTENSITY),
                ("LUT_DOMAIN_MIN", post_value::LUT_DOMAIN_MIN),
                ("LUT_DOMAIN_MAX", post_value::LUT_DOMAIN_MAX),
                ("VIGNETTE_INTENSITY", post_value::VIGNETTE_INTENSITY),
                ("VIGNETTE_SIZE", post_value::VIGNETTE_SIZE),
                ("VIGNETTE_FALLOFF", post_value::VIGNETTE_FALLOFF),
                ("VIGNETTE_ROUNDNESS", post_value::VIGNETTE_ROUNDNESS),
                ("AO_RADIUS", post_value::AO_RADIUS),
                ("AO_THICKNESS", post_value::AO_THICKNESS),
                ("AO_DISTANCE_EXPONENT", post_value::AO_DISTANCE_EXPONENT),
                ("AO_DISTANCE_FALLOFF", post_value::AO_DISTANCE_FALLOFF),
                ("AO_SCALE", post_value::AO_SCALE),
                ("AO_SAMPLES", post_value::AO_SAMPLES),
                ("AO_INTENSITY", post_value::AO_INTENSITY),
                ("OUTLINE_COLOR", post_value::OUTLINE_COLOR),
                ("OUTLINE_HIDDEN_COLOR", post_value::OUTLINE_HIDDEN_COLOR),
                ("OUTLINE_HIDDEN", post_value::OUTLINE_HIDDEN),
                ("OUTLINE_WIDTH", post_value::OUTLINE_WIDTH),
                ("BLOOM_BLEND", post_value::BLOOM_BLEND),
                ("BLOOM_WEIGHTS", post_value::BLOOM_WEIGHTS),
                ("DOF_FOCUS_DISTANCE", post_value::DOF_FOCUS_DISTANCE),
                ("DOF_APERTURE", post_value::DOF_APERTURE),
                ("DOF_FOCAL_LENGTH", post_value::DOF_FOCAL_LENGTH),
                ("DOF_MAX_BLUR", post_value::DOF_MAX_BLUR),
                ("DOF_BLADES", post_value::DOF_BLADES),
                ("DOF_FOCUS_POINT", post_value::DOF_FOCUS_POINT),
                ("DOF_FOCUS_ON_POINT", post_value::DOF_FOCUS_ON_POINT),
                ("AUTO_EXPOSURE_METERING", post_value::AUTO_EXPOSURE_METERING),
                (
                    "AUTO_EXPOSURE_PERCENTILES",
                    post_value::AUTO_EXPOSURE_PERCENTILES,
                ),
                (
                    "AUTO_EXPOSURE_CENTER_WEIGHT",
                    post_value::AUTO_EXPOSURE_CENTER_WEIGHT,
                ),
                ("AUTO_EXPOSURE_SPEED_UP", post_value::AUTO_EXPOSURE_SPEED_UP),
                (
                    "AUTO_EXPOSURE_SPEED_DOWN",
                    post_value::AUTO_EXPOSURE_SPEED_DOWN,
                ),
                ("AUTO_EXPOSURE_MIN_EV", post_value::AUTO_EXPOSURE_MIN_EV),
                ("AUTO_EXPOSURE_MAX_EV", post_value::AUTO_EXPOSURE_MAX_EV),
                (
                    "AUTO_EXPOSURE_COMPENSATION",
                    post_value::AUTO_EXPOSURE_COMPENSATION,
                ),
                ("SSR_INTENSITY", post_value::SSR_INTENSITY),
                ("SSR_MAX_DISTANCE", post_value::SSR_MAX_DISTANCE),
                ("SSR_THICKNESS", post_value::SSR_THICKNESS),
                ("SSR_MAX_ROUGHNESS", post_value::SSR_MAX_ROUGHNESS),
                ("SHARPEN", post_value::SHARPEN),
                ("MOTION_BLUR_SHUTTER", post_value::MOTION_BLUR_SHUTTER),
                ("MOTION_BLUR_MAX", post_value::MOTION_BLUR_MAX),
                ("LOCAL_EXPOSURE_SHADOWS", post_value::LOCAL_EXPOSURE_SHADOWS),
                (
                    "LOCAL_EXPOSURE_HIGHLIGHTS",
                    post_value::LOCAL_EXPOSURE_HIGHLIGHTS,
                ),
                ("COUNT", post_value::COUNT),
            ],
        ),
        ("CALL_VALUE", &[("COUNT", call_value::COUNT)]),
        (
            "FOG_VOLUME_VALUE",
            &[
                ("MAX", fog_volume_value::MAX),
                ("STRIDE", fog_volume_value::STRIDE),
                ("COUNT", fog_volume_value::COUNT),
            ],
        ),
        (
            "ENVIRONMENT_VALUE",
            &[
                ("INTENSITY", environment_value::INTENSITY),
                ("ROTATION", environment_value::ROTATION),
                ("SH", environment_value::SH),
                ("COUNT", environment_value::COUNT),
            ],
        ),
        (
            "LIGHT_PROBE_VALUE",
            &[
                ("ORIGIN", light_probe_value::ORIGIN),
                ("SPACING", light_probe_value::SPACING),
                ("COUNTS", light_probe_value::COUNTS),
                ("INTENSITY", light_probe_value::INTENSITY),
                ("ENVIRONMENT_WEIGHT", light_probe_value::ENVIRONMENT_WEIGHT),
                ("LIVE_BOUNCE", light_probe_value::LIVE_BOUNCE),
                ("SEES_SKY", light_probe_value::SEES_SKY),
                ("LAMP_INTENSITY", light_probe_value::LAMP_INTENSITY),
                ("LATER_BOUNCES", light_probe_value::LATER_BOUNCES),
                ("COUNT", light_probe_value::COUNT),
            ],
        ),
        (
            "BACKGROUND_VALUE",
            &[
                ("INTENSITY", background_value::INTENSITY),
                ("BLUR", background_value::BLUR),
                ("ROTATION", background_value::ROTATION),
                ("SUN_POSITION", background_value::SUN_POSITION),
                ("TURBIDITY", background_value::TURBIDITY),
                ("RAYLEIGH", background_value::RAYLEIGH),
                ("MIE_COEFFICIENT", background_value::MIE_COEFFICIENT),
                ("MIE_DIRECTIONAL_G", background_value::MIE_DIRECTIONAL_G),
                ("CLOUD_SCALE", background_value::CLOUD_SCALE),
                ("CLOUD_SPEED", background_value::CLOUD_SPEED),
                ("CLOUD_COVERAGE", background_value::CLOUD_COVERAGE),
                ("CLOUD_DENSITY", background_value::CLOUD_DENSITY),
                ("CLOUD_ELEVATION", background_value::CLOUD_ELEVATION),
                ("TIME", background_value::TIME),
                ("SUN_DISC", background_value::SUN_DISC),
                ("SECOND_SUN_POSITION", background_value::SECOND_SUN_POSITION),
                ("SECOND_SKY_WEIGHT", background_value::SECOND_SKY_WEIGHT),
                ("SUN_INTENSITY", background_value::SUN_INTENSITY),
                ("HAZE", background_value::HAZE),
                ("OZONE", background_value::OZONE),
                ("GROUND_ALBEDO", background_value::GROUND_ALBEDO),
                ("ALTITUDE", background_value::ALTITUDE),
                ("METERS_PER_UNIT", background_value::METERS_PER_UNIT),
                ("AERIAL_PERSPECTIVE", background_value::AERIAL_PERSPECTIVE),
                ("MOON_POSITION", background_value::MOON_POSITION),
                ("MOON_INTENSITY", background_value::MOON_INTENSITY),
                ("STARS", background_value::STARS),
                ("CLOUD_LAYERED", background_value::CLOUD_LAYERED),
                ("CLOUD_LAYER_COUNT", background_value::CLOUD_LAYER_COUNT),
                ("CLOUD_WIND", background_value::CLOUD_WIND),
                (
                    "CLOUD_WIND_DIRECTION",
                    background_value::CLOUD_WIND_DIRECTION,
                ),
                ("CLOUD_BOIL", background_value::CLOUD_BOIL),
                ("CLOUD_GROWTH", background_value::CLOUD_GROWTH),
                ("CLOUD_SEED", background_value::CLOUD_SEED),
                ("CLOUD_VARIETY", background_value::CLOUD_VARIETY),
                ("CLOUD_DEFINITION", background_value::CLOUD_DEFINITION),
                ("CLOUD_WIND_OFFSET", background_value::CLOUD_WIND_OFFSET),
                ("CLOUD_LAYERS", background_value::CLOUD_LAYERS),
                ("SHADE", background_value::SHADE),
                ("STAR_TURN", background_value::STAR_TURN),
                ("COUNT", background_value::COUNT),
            ],
        ),
        (
            "CLOUD_LAYER_VALUE",
            &[
                ("KIND", cloud_layer_value::KIND),
                ("BASE", cloud_layer_value::BASE),
                ("THICKNESS", cloud_layer_value::THICKNESS),
                ("COVERAGE", cloud_layer_value::COVERAGE),
                ("DENSITY", cloud_layer_value::DENSITY),
                ("SIZE", cloud_layer_value::SIZE),
                ("TOWERS", cloud_layer_value::TOWERS),
                ("TOP", cloud_layer_value::TOP),
                ("LIFETIME", cloud_layer_value::LIFETIME),
                ("OPACITY", cloud_layer_value::OPACITY),
                ("COUNT", cloud_layer_value::COUNT),
                ("MOST", cloud_layer_value::MOST),
            ],
        ),
        (
            "BACKGROUND_KIND",
            &[
                ("NONE", background_kind::NONE),
                ("TEXTURE", background_kind::TEXTURE),
                ("ENVIRONMENT", background_kind::ENVIRONMENT),
                ("CUBEMAP", background_kind::CUBEMAP),
                ("SKY", background_kind::SKY),
                ("ATMOSPHERE", background_kind::ATMOSPHERE),
            ],
        ),
        (
            "TEXTURE_STAT",
            &[
                ("MEMORY_BYTES", texture_stat::MEMORY_BYTES),
                ("TEXTURE_BYTES", texture_stat::TEXTURE_BYTES),
                ("LAST_FRAME_BYTES", texture_stat::LAST_FRAME_BYTES),
                ("LARGEST_FRAME_BYTES", texture_stat::LARGEST_FRAME_BYTES),
                ("WAITING", texture_stat::WAITING),
                ("IMAGES_SENT", texture_stat::IMAGES_SENT),
                ("MAX_SIZE", texture_stat::MAX_SIZE),
                ("UPLOAD_BUDGET", texture_stat::UPLOAD_BUDGET),
                ("MAX_ANISOTROPY", texture_stat::MAX_ANISOTROPY),
                ("MEMORY_BUDGET", texture_stat::MEMORY_BUDGET),
                ("DROPPED_LEVELS", texture_stat::DROPPED_LEVELS),
                ("DROPPED_TOTAL", texture_stat::DROPPED_TOTAL),
                ("DROPPED_TEXTURES", texture_stat::DROPPED_TEXTURES),
                ("BUDGET_EPOCH", texture_stat::BUDGET_EPOCH),
                ("RELOAD_LEVEL", texture_stat::RELOAD_LEVEL),
                ("RELOAD_TEXTURE", texture_stat::RELOAD_TEXTURE),
                ("UPLOADING", texture_stat::UPLOADING),
                ("USED_MAP_BYTES", texture_stat::USED_MAP_BYTES),
                ("USED_CUBE_BYTES", texture_stat::USED_CUBE_BYTES),
                ("USED_VOLUME_BYTES", texture_stat::USED_VOLUME_BYTES),
                ("WAITING_GROUPS", texture_stat::WAITING_GROUPS),
                ("WAITING_FULL_GROUPS", texture_stat::WAITING_FULL_GROUPS),
                ("HELD_BACK_LEVELS", texture_stat::HELD_BACK_LEVELS),
                ("MEMORY_FLOOR", texture_stat::MEMORY_FLOOR),
                ("WAITING_BYTES", texture_stat::WAITING_BYTES),
                ("EMPTY", texture_stat::EMPTY),
            ],
        ),
        (
            "CAMERA_TARGET",
            &[
                ("VIEW", camera_target::VIEW),
                ("SHADOWS", camera_target::SHADOWS),
                ("PASS_VIEWS", camera_target::PASS_VIEWS),
                ("OVERLAYS", camera_target::OVERLAYS),
            ],
        ),
        (
            "PREPASS_COLOR",
            &[
                ("LOAD", prepass_color::LOAD),
                ("CLEAR", prepass_color::CLEAR),
                ("NONE", prepass_color::NONE),
            ],
        ),
        (
            "SHADOW_CASTERS",
            &[
                ("CASCADE_MASK", shadow_casters::CASCADE_MASK),
                ("TILES", shadow_casters::TILES),
            ],
        ),
        // The scopes of a GPU pass, which the page names in the stats overlay and which a feature
        // adds up to report its own GPU time. A scope's index, where it has one, is in the high 16
        // bits.
        (
            "SCOPE",
            &[
                ("NONE", null3d_render::scope::NONE),
                ("LIGHT_CLUSTERS", null3d_render::scope::LIGHT_CLUSTERS),
                ("SKIN", null3d_render::scope::SKIN),
                ("CULL", null3d_render::scope::CULL),
                ("PREPASS", null3d_render::scope::PREPASS),
                ("OPAQUE", null3d_render::scope::OPAQUE),
                ("OCCLUDERS", null3d_render::scope::OCCLUDERS),
                ("PYRAMID", null3d_render::scope::PYRAMID),
                ("LATE_CULL", null3d_render::scope::LATE_CULL),
                ("SHADOW", null3d_render::scope::SHADOW),
                ("DEBUG_LINES", null3d_render::scope::DEBUG_LINES),
                ("TRANSPARENT", null3d_render::scope::TRANSPARENT),
                ("DECALS", null3d_render::scope::DECALS),
                ("DECAL_REDRAW", null3d_render::scope::DECAL_REDRAW),
                ("PICK", null3d_render::scope::PICK),
                ("PICK_RESOLVE", null3d_render::scope::PICK_RESOLVE),
                ("RESOLVE", null3d_render::scope::RESOLVE),
                ("BLOOM", null3d_render::scope::BLOOM),
                ("OUTLINE_MASK", null3d_render::scope::OUTLINE_MASK),
                ("SKIN_LIGHT", null3d_render::scope::SKIN_LIGHT),
                ("SUBSURFACE", null3d_render::scope::SUBSURFACE),
                ("AO", null3d_render::scope::AO),
                ("SSR", null3d_render::scope::SSR),
                ("EFFECT", null3d_render::scope::EFFECT),
                ("DOF", null3d_render::scope::DOF),
                ("FOG_LIGHT", null3d_render::scope::FOG_LIGHT),
                ("FOG_BLOCK", null3d_render::scope::FOG_BLOCK),
                ("FOG_SUM", null3d_render::scope::FOG_SUM),
                ("FOG_APPLY", null3d_render::scope::FOG_APPLY),
                ("TAA", null3d_render::scope::TAA),
                ("VIEW_COPY", null3d_render::scope::VIEW_COPY),
                ("FULLSCREEN", null3d_render::scope::FULLSCREEN),
                ("COMPUTE", null3d_render::scope::COMPUTE),
                ("TRANSMISSION_COPY", null3d_render::scope::TRANSMISSION_COPY),
                ("MOTION", null3d_render::scope::MOTION),
                ("MOTION_VIEW", null3d_render::scope::MOTION_VIEW),
                ("WEIGHTED", null3d_render::scope::WEIGHTED),
                (
                    "WEIGHTED_COMPOSITE",
                    null3d_render::scope::WEIGHTED_COMPOSITE,
                ),
                (
                    "PARTICLE_DEPTH_COPY",
                    null3d_render::scope::PARTICLE_DEPTH_COPY,
                ),
                ("ACCUMULATE", null3d_render::scope::ACCUMULATE),
                ("FINAL", null3d_render::scope::FINAL),
                ("FINAL_STILL", null3d_render::scope::FINAL_STILL),
                ("FINAL_BLOOM", null3d_render::scope::FINAL_BLOOM),
                ("OUTPUT", null3d_render::scope::OUTPUT),
                ("OUTPUT_BLOOM", null3d_render::scope::OUTPUT_BLOOM),
                ("LIGHT_DEPTH", null3d_render::scope::LIGHT_DEPTH),
                ("SINGLE", null3d_render::scope::SINGLE),
                ("SINGLE_COMPOSITE", null3d_render::scope::SINGLE_COMPOSITE),
                ("CLOUDS", null3d_render::scope::CLOUDS),
                ("MOTION_BLUR", null3d_render::scope::MOTION_BLUR),
                ("CAPSULE_SHADOWS", null3d_render::scope::CAPSULE_SHADOWS),
                ("OVERLAYS", null3d_render::scope::OVERLAYS),
            ],
        ),
        // The draw list's codes that `createTexture` takes, so the sketch thread needs no import of
        // the GPU layer's constants, which the bundler would put in a file of their own.
        (
            "TEXTURE",
            &[
                ("FORMAT_SRGB", format::RGBA8_UNORM_SRGB),
                ("FORMAT_LINEAR", format::RGBA8_UNORM),
                ("FORMAT_HALF_FLOAT", format::RGBA16_FLOAT),
                ("FORMAT_SHARED_EXPONENT", format::RGB9E5_UFLOAT),
                ("CUBE_MAX_SIZE", CUBE_TEXTURE_SIZE),
                ("FORMAT_ASTC", format::ASTC_4X4_UNORM),
                ("FORMAT_ASTC_SRGB", format::ASTC_4X4_UNORM_SRGB),
                ("FORMAT_BC7", format::BC7_RGBA_UNORM),
                ("FORMAT_BC7_SRGB", format::BC7_RGBA_UNORM_SRGB),
                ("FORMAT_BC6H", format::BC6H_RGB_UFLOAT),
                ("FORMAT_ETC2_RGB", format::ETC2_RGB8_UNORM),
                ("FORMAT_ETC2_RGB_SRGB", format::ETC2_RGB8_UNORM_SRGB),
                ("FORMAT_ETC2_RGBA", format::ETC2_RGBA8_UNORM),
                ("FORMAT_ETC2_RGBA_SRGB", format::ETC2_RGBA8_UNORM_SRGB),
                ("PREMULTIPLIED_ALPHA", upload_flags::PREMULTIPLIED_ALPHA),
                ("MAX_DEPTH", MAX_LAYERS),
                ("RESIDENCY_GROUPS", RESIDENCY_GROUPS),
                ("WRAP_CLAMP", address::CLAMP_TO_EDGE),
                ("WRAP_REPEAT", address::REPEAT),
                ("WRAP_MIRROR", address::MIRROR_REPEAT),
                ("FILTER_NEAREST", filter::NEAREST),
                ("FILTER_LINEAR", filter::LINEAR),
            ],
        ),
        (
            "TEXTURE_OPTION",
            &[
                ("UPLOAD_BUDGET", texture_option::UPLOAD_BUDGET),
                ("MAX_ANISOTROPY", texture_option::MAX_ANISOTROPY),
                ("UPLOAD_ALL", texture_option::UPLOAD_ALL),
                ("MEMORY_BUDGET_KIB", texture_option::MEMORY_BUDGET_KIB),
                ("KEEP_COPIES", texture_option::KEEP_COPIES),
                ("READ_AS_ARRAY", texture_option::READ_AS_ARRAY),
                ("DEFAULT_UPLOAD_BUDGET", DEFAULT_UPLOAD_BUDGET),
                ("DEFAULT_MAX_ANISOTROPY", DEFAULT_MAX_ANISOTROPY),
            ],
        ),
        (
            "MEMORY_LIMIT",
            &[
                ("GEOMETRY", memory_limit::GEOMETRY),
                ("SHADOWS", memory_limit::SHADOWS),
            ],
        ),
        (
            "MEMORY_COST",
            &[
                ("DROPPED_MESH_LEVELS", memory_cost::DROPPED_MESH_LEVELS),
                ("SHADOWS", memory_cost::SHADOWS),
                ("SHADOWS_WANTED", memory_cost::SHADOWS_WANTED),
                ("GEOMETRY_ROOM", memory_cost::GEOMETRY_ROOM),
                ("GEOMETRY_WANTED", memory_cost::GEOMETRY_WANTED),
                ("TEXTURES_WANTED", memory_cost::TEXTURES_WANTED),
                ("PASS_TARGETS", memory_cost::PASS_TARGETS),
            ],
        ),
        (
            "SHAPE",
            &[
                ("BOX", Shape::Box as u32),
                ("SPHERE", Shape::Sphere as u32),
                ("PLANE", Shape::Plane as u32),
                ("CYLINDER", Shape::Cylinder as u32),
                ("TORUS", Shape::Torus as u32),
                ("CAPSULE", Shape::Capsule as u32),
                ("CIRCLE", Shape::Circle as u32),
                ("RING", Shape::Ring as u32),
            ],
        ),
        (
            "MESH_ARRAYS",
            &[
                ("NORMALS", mesh_arrays::NORMALS),
                ("UVS", mesh_arrays::UVS),
                ("UVS1", mesh_arrays::UVS1),
                ("COLORS", mesh_arrays::COLORS),
                ("COLORS_ALPHA", mesh_arrays::COLORS_ALPHA),
                ("TANGENTS", mesh_arrays::TANGENTS),
                ("INDICES", mesh_arrays::INDICES),
                ("COMPUTE_NORMALS", mesh_arrays::COMPUTE_NORMALS),
                ("COMPUTE_TANGENTS", mesh_arrays::COMPUTE_TANGENTS),
                ("JOINTS", mesh_arrays::JOINTS),
                ("WEIGHTS", mesh_arrays::WEIGHTS),
                ("TARGETS", mesh_arrays::TARGETS),
                ("CARDS", mesh_arrays::CARDS),
            ],
        ),
        // The morph target arrays of `createMeshFromArrays`, the morph weight table, and the bytes of
        // each delta texel on the GPU.
        (
            "MORPH",
            &[
                ("POSITIONS", morph_arrays::POSITIONS),
                ("NORMALS", morph_arrays::NORMALS),
                ("TANGENTS", morph_arrays::TANGENTS),
                ("COLORS", morph_arrays::COLORS),
                ("MAX_WEIGHTS", null3d_core::morph::MAX_WEIGHTS),
                ("MAX_TARGETS", null3d_core::morph::MAX_TARGETS),
                ("WEIGHTS_PER_JOINT", null3d_core::morph::WEIGHTS_PER_JOINT),
                ("DELTA_BYTES", null3d_render::morph::DELTA_BYTES),
            ],
        ),
        (
            "ARRAY",
            &[
                ("POSITIONS", ArrayName::Positions as u32),
                ("NORMALS", ArrayName::Normals as u32),
                ("UVS", ArrayName::Uvs as u32),
                ("UVS1", ArrayName::Uvs1 as u32),
                ("COLORS", ArrayName::Colors as u32),
                ("TANGENTS", ArrayName::Tangents as u32),
                ("INDICES", ArrayName::Indices as u32),
                ("JOINTS", ArrayName::Joints as u32),
                ("WEIGHTS", ArrayName::Weights as u32),
                ("TARGETS", ArrayName::Targets as u32),
            ],
        ),
        (
            "ANIMATION_FIELD",
            &[
                ("SLOT_CLIPS", animation_field::SLOT_CLIPS),
                ("SLOT_TIMES", animation_field::SLOT_TIMES),
                ("SLOT_WEIGHTS", animation_field::SLOT_WEIGHTS),
                ("MATRICES", animation_field::MATRICES),
                ("TIME_SCALES", animation_field::TIME_SCALES),
                ("LAYER_WEIGHTS", animation_field::LAYER_WEIGHTS),
                ("EVENTS", animation_field::EVENTS),
                ("EVENT_TOTALS", animation_field::EVENT_TOTALS),
                ("SLOT_SOURCES", animation_field::SLOT_SOURCES),
                ("BLEND_VALUES", animation_field::BLEND_VALUES),
                ("PLAY_ARGS", animation_field::PLAY_ARGS),
                ("JOINT_OVERRIDES", animation_field::JOINT_OVERRIDES),
                ("LOOK_TARGETS", animation_field::LOOK_TARGETS),
                ("UPDATE_INTERVALS", animation_field::UPDATE_INTERVALS),
            ],
        ),
        // The animation table's layout, the numbers of `createClip`'s track headers, the bits of
        // `animatorPlay`'s flags, and the kinds of event in an event record's second word.
        (
            "ANIMATION",
            &[
                ("MAX_BLEND", MAX_BLEND as u32),
                ("MAX_LAYERS", MAX_ANIMATION_LAYERS as u32),
                ("MAX_CLIP_KEYS", MAX_CLIP_KEYS as u32),
                ("EVENT_CAPACITY", EVENT_CAPACITY as u32),
                ("EVENT_WORDS", EVENT_WORDS as u32),
                ("PLAY_LOOP", play_flag::LOOP),
                ("PLAY_ADDITIVE", play_flag::ADDITIVE),
                ("PLAY_TIME", play_flag::TIME),
                ("PLAY_WEIGHT", play_flag::WEIGHT),
                ("PLAY_JOIN", play_flag::JOIN),
                ("PLAY_VALUE", play_flag::VALUE),
                ("PLAY_INERTIAL", play_flag::INERTIAL),
                ("NO_SOURCE", NO_SOURCE),
                ("ARG_FADE", play_arg::FADE as u32),
                ("ARG_SPEED", play_arg::SPEED as u32),
                ("ARG_TIME", play_arg::TIME as u32),
                ("ARG_WEIGHT", play_arg::WEIGHT as u32),
                ("ARG_VALUE", play_arg::VALUE as u32),
                ("ARGS", play_arg::COUNT as u32),
                ("EVENT_CLIP", event_kind::EVENT),
                ("EVENT_LOOP", event_kind::LOOP),
                ("EVENT_FINISHED", event_kind::FINISHED),
                ("REST_FLOATS", REST_FLOATS as u32),
                ("TRACK_WORDS", TRACK_WORDS),
                ("CLIP_PENDING", CLIP_PENDING),
                ("DEFAULT_RATE", DEFAULT_RATE as u32),
                ("TRANSLATION", Channel::Translation as u32),
                ("ROTATION", Channel::Rotation as u32),
                ("SCALE", Channel::Scale as u32),
                ("LINEAR", Interpolation::Linear as u32),
                ("STEP", Interpolation::Step as u32),
                ("CUBIC_SPLINE", Interpolation::CubicSpline as u32),
            ],
        ),
        // The layout of each instance's block of joint overrides (`animation::joints`).
        (
            "JOINT_OVERRIDE",
            &[
                ("BLOCK", joints::BLOCK_FLOATS as u32),
                ("SLOTS", joints::MAX_OVERRIDES as u32),
                ("FLOATS", joints::OVERRIDE_FLOATS as u32),
                ("JOINT", joints::place::JOINT as u32),
                ("MODE", joints::place::MODE as u32),
                ("WEIGHT", joints::place::WEIGHT as u32),
                ("ROTATION", joints::place::ROTATION as u32),
                ("SET", joints::mode::SET),
                ("ADD", joints::mode::ADD),
                ("LOOK_WEIGHT", joints::place::LOOK_WEIGHT as u32),
                ("LOOK_COUNT", joints::place::LOOK_COUNT as u32),
                ("LOOK_FORWARD", joints::place::LOOK_FORWARD as u32),
                ("LOOK_JOINTS", joints::place::LOOK_JOINTS as u32),
                ("LOOK_JOINT_FLOATS", joints::place::LOOK_JOINT_FLOATS as u32),
                ("MAX_LOOK_JOINTS", joints::MAX_LOOK_JOINTS as u32),
            ],
        ),
        (
            "ANIMATION_PROBLEM",
            &[
                ("JOINTS", animation_problem::JOINTS),
                ("PARENT", animation_problem::PARENT),
                ("LENGTH", animation_problem::LENGTH),
                ("NOT_FINITE", animation_problem::NOT_FINITE),
                ("KEYS", animation_problem::KEYS),
                ("UNKNOWN_SKELETON", animation_problem::UNKNOWN_SKELETON),
                ("WRONG_SKELETON", animation_problem::WRONG_SKELETON),
                ("EVENTS", animation_problem::EVENTS),
                ("MASK", animation_problem::MASK),
                ("PLAY", animation_problem::PLAY),
                ("UNKNOWN_INSTANCE", animation_problem::UNKNOWN_INSTANCE),
                ("UNKNOWN_CLIP", animation_problem::UNKNOWN_CLIP),
                ("LAYER", animation_problem::LAYER),
                ("UNKNOWN_MASK", animation_problem::UNKNOWN_MASK),
                ("TRACK", animation_problem::TRACK),
            ],
        ),
        (
            "ARRAYS_PROBLEM",
            &[
                ("NO_VERTICES", arrays_problem::NO_VERTICES),
                ("LENGTH", arrays_problem::LENGTH),
                ("NOT_TRIANGLES", arrays_problem::NOT_TRIANGLES),
                ("TWICE", arrays_problem::TWICE),
                ("MISSING", arrays_problem::MISSING),
                ("INDEX_OUT_OF_RANGE", arrays_problem::INDEX_OUT_OF_RANGE),
                ("TYPE", arrays_problem::TYPE),
                ("MORPH_TOO_LARGE", arrays_problem::MORPH_TOO_LARGE),
                ("MORPH_LENGTH", arrays_problem::MORPH_LENGTH),
                ("MORPH_NOT_FINITE", arrays_problem::MORPH_NOT_FINITE),
                ("POSED", arrays_problem::POSED),
                ("LEVEL_BASE", arrays_problem::LEVEL_BASE),
                ("NOT_FINITE", arrays_problem::NOT_FINITE),
            ],
        ),
        (
            "LEVEL_PROBLEM",
            &[
                ("TOO_MANY", level_problem::TOO_MANY),
                ("ERRORS", level_problem::ERRORS),
                ("MESH", level_problem::MESH),
                ("FORMAT", level_problem::FORMAT),
                ("MATERIAL", level_problem::MATERIAL),
            ],
        ),
        (
            "LEVEL_SWITCH",
            &[
                ("ERROR", level_switch::ERROR),
                ("DISTANCE", level_switch::DISTANCE),
                ("COVERAGE", level_switch::COVERAGE),
                ("CARDS", level_switch::CARDS),
                ("ERROR_FLAT_TO_SUN", level_switch::ERROR_FLAT_TO_SUN),
            ],
        ),
        (
            "LEVELS",
            &[("MAX", null3d_render::levels::MAX_LEVELS as u32)],
        ),
    ];
    for &(prefix, entries) in groups {
        for (name, value) in entries {
            out.push_str(&format!("export const {prefix}_{name} = {value};\n"));
        }
        out.push('\n');
    }
    out.pop();
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_generated_module_is_current() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/engine/src/generated/core.ts"
        );
        let expected = super::typescript();
        if std::env::var_os("NULL3D_UPDATE_GENERATED").is_some() {
            std::fs::write(path, &expected).unwrap();
        }
        let actual = std::fs::read_to_string(path).unwrap_or_default();
        assert!(
            actual == expected,
            "{path} is out of date: run `NULL3D_UPDATE_GENERATED=1 cargo test -p null3d-wasm`"
        );
    }
}
