#define_import_path null3d::material_maps

#import null3d::mesh::{map_layer}
#ifdef WEBGL2
#import null3d::mesh::{map_unit}
#endif
#ifdef PARALLAX
#import null3d::mesh::{custom_value, map_ready}
#import null3d::relief::{relief_at, relief_light, relief_shadow_at, relief_shadow_start, relief_shadow_step}
#import null3d::relief::{relief_start, relief_step, relief_uv}
#endif

// A standard material's maps as the shaders that bind its maps group read them: a map's transform
// of the texture coordinates, the shared units that hold the maps on WebGL2, the displacement map,
// and the shift of the texture coordinates by parallax occlusion mapping. The standard material's
// shader reads its maps through it, and the light-map debug views place the light map through it,
// so a view reads each texel where the lit surface reads it.
//
// A build writes each name once and numbers its later uses, and the WebGL2 builds pass a struct as
// numbered values of its members. A build compiles this module's functions before its own code.
// So they take and return no struct, and no other shader code uses the names of their parameters
// and locals: the names of the code after them read the same in the builds that hold them and in
// the builds that do not, and the builds keep sharing their text.

/// The map slot that holds a material's normal map, and the bump or displacement map that takes
/// its place in the builds that read a height.
const NORMAL_SLOT: u32 = 2u;

/// The raw texture coordinates `place_raw` through a map's transform, whose rows are `place_u` and
/// `place_v`.
fn map_place(place_u: vec4f, place_v: vec4f, place_raw: vec2f) -> vec2f {
    return vec2f(dot(place_u.xyz, vec3f(place_raw, 1.0)), dot(place_v.xyz, vec3f(place_raw, 1.0)));
}

/// The change `change_raw` of the raw texture coordinates through the linear part of a map's
/// transform, whose rows are `change_u` and `change_v`.
fn map_change(change_u: vec4f, change_v: vec4f, change_raw: vec2f) -> vec2f {
    return vec2f(dot(change_u.xy, change_raw), dot(change_v.xy, change_raw));
}

// The maps' bind group comes after the frame's group, and on WebGL2 after the groups of the draw
// records and the data textures. On WebGL2 it holds the shared units' texture arrays from binding
// 0, and their samplers from the binding after the last slot's texture. The displacement map's
// array and sampler follow every slot's on both paths.
#ifdef WEBGL2
@group(3) @binding(0) var unit_0_map: texture_2d_array<f32>;
@group(3) @binding(1) var unit_1_map: texture_2d_array<f32>;
@group(3) @binding(2) var unit_2_map: texture_2d_array<f32>;
@group(3) @binding(3) var unit_3_map: texture_2d_array<f32>;
@group(3) @binding(4) var unit_4_map: texture_2d_array<f32>;
@group(3) @binding(5) var unit_5_map: texture_2d_array<f32>;
@group(3) @binding(8) var unit_0_sampler: sampler;
@group(3) @binding(9) var unit_1_sampler: sampler;
@group(3) @binding(10) var unit_2_sampler: sampler;
@group(3) @binding(11) var unit_3_sampler: sampler;
@group(3) @binding(12) var unit_4_sampler: sampler;
@group(3) @binding(13) var unit_5_sampler: sampler;
#ifdef DISPLACEMENT
@group(3) @binding(16) var height_map: texture_2d_array<f32>;
@group(3) @binding(17) var height_sampler: sampler;
#endif

/// The texel of shared unit `unit_slot` at `unit_uv` in layer `unit_index`, with the coordinates'
/// changes `unit_dx` and `unit_dy` across the pixel. GLSL ES 3.00 picks a sampler only with a
/// constant, so a switch picks the unit at run time.
fn unit_texel(unit_slot: u32, unit_index: u32, unit_uv: vec2f, unit_dx: vec2f, unit_dy: vec2f) -> vec4f {
    switch unit_slot {
        case 0u: { return textureSampleGrad(unit_0_map, unit_0_sampler, unit_uv, unit_index, unit_dx, unit_dy); }
        case 1u: { return textureSampleGrad(unit_1_map, unit_1_sampler, unit_uv, unit_index, unit_dx, unit_dy); }
        case 2u: { return textureSampleGrad(unit_2_map, unit_2_sampler, unit_uv, unit_index, unit_dx, unit_dy); }
        case 3u: { return textureSampleGrad(unit_3_map, unit_3_sampler, unit_uv, unit_index, unit_dx, unit_dy); }
        case 4u: { return textureSampleGrad(unit_4_map, unit_4_sampler, unit_uv, unit_index, unit_dx, unit_dy); }
        default: { return textureSampleGrad(unit_5_map, unit_5_sampler, unit_uv, unit_index, unit_dx, unit_dy); }
    }
}
#else ifdef DISPLACEMENT
@group(1) @binding(16) var height_map: texture_2d_array<f32>;
@group(1) @binding(17) var height_sampler: sampler;
#endif

#ifdef DISPLACEMENT
/// The displacement map's scale and the height up its relief at which the drawn surface lies, both
/// in world units, at a vertex whose unit normal turns to `relief_direction` in the world and
/// which the map moved by `relief_moved` along it, in the mesh's units: the material's scale times
/// the object's scale along the normal, then the move past the bias at that scale.
/// `relief_values` are the map's layer, scale, bias and coordinate set, from the material's custom
/// values. Parallax's march starts from them.
fn relief_heights(relief_direction: vec3f, relief_values: vec4f, relief_moved: f32) -> vec2f {
    return vec2f(relief_values.y, relief_moved - relief_values.z) * length(relief_direction);
}
#endif

#ifdef PARALLAX
/// The displacement map's red channel at `height_at`, with the coordinates' changes `height_dx`
/// and `height_dy` across the pixel, as the fragment stage reads it for parallax. The map's layer,
/// as the row holds it, is `height_layer`.
fn height_texel(height_layer: f32, height_at: vec2f, height_dx: vec2f, height_dy: vec2f) -> f32 {
    let height_index = map_layer(height_layer);
#ifdef WEBGL2
    return unit_texel(map_unit(height_layer), height_index, height_at, height_dx, height_dy).r;
#else
    return textureSampleGrad(height_map, height_sampler, height_at, height_index, height_dx, height_dy).r;
#endif
}

/// How the relief of a parallax material moves a pixel's coordinates and shades it.
struct Parallax {
    /// How far the raw texture coordinates move, first set then second.
    moves: vec4f,
    /// How much of the sun's light passes the relief around the place that the pixel shows, from 0
    /// to 1.
    sunlight: f32,
}

/// How far parallax occlusion mapping shifts the coordinates of the displacement map at
/// `march_uv`, which change by `march_dx` and `march_dy` across the pixel, where the view ray
/// first meets the map's relief, in `xy`. The relief stands along the surface's normal
/// `march_normal`, `march_scale` world units per unit of the map, and the pixel shows the surface at
/// `march_surface` world units up it. The ray toward the camera is `march_view`. It starts where it
/// enters the relief, above or below the surface that the mesh draws. `march_x` and `march_y` are
/// the position's changes across the pixel, in the GPU's row order. `z` is how much of the light
/// from `march_light` passes the relief, all of it where that direction is zero.
fn parallax_shift(
    march_layer: f32,
    march_uv: vec2f,
    march_dx: vec2f,
    march_dy: vec2f,
    march_normal: vec3f,
    march_view: vec3f,
    march_x: vec3f,
    march_y: vec3f,
    march_scale: f32,
    march_surface: f32,
    march_light: vec3f,
) -> vec3f {
    let march_depth = abs(march_scale);
    var march = relief_start(
        march_uv, march_dx, march_dy, march_normal, march_view, march_x, march_y, march_depth,
    );
    if march.steps == 0u {
        return vec3f(0.0, 0.0, 1.0);
    }
    // The coordinates move with the depth, so the way up from the surface to the relief's top moves
    // them back.
    march.start -= march.across * ((max(march_scale, 0.0) - march_surface) / march_depth);
    // A negative scale turns the map upside down: its highest values are then the relief's bottom.
    let march_turn = select(vec2f(0.0, 1.0), vec2f(1.0, -1.0), march_scale < 0.0);
    while march.steps > 0u {
        let march_texel = height_texel(march_layer, relief_at(march), march_dx, march_dy);
        relief_step(&march, march_turn.x + march_turn.y * march_texel);
    }
    var march_shadow = relief_shadow_start(march, march_light);
    while march_shadow.steps > 0u {
        let march_texel = height_texel(march_layer, relief_shadow_at(march_shadow), march_dx, march_dy);
        relief_shadow_step(&march_shadow, march_turn.x + march_turn.y * march_texel);
    }
    return vec3f(relief_uv(march) - march_uv, relief_light(march_shadow));
}

/// The shift of the raw texture coordinates that moves a map by `map_shift` in its own
/// coordinates, where `shift_u` and `shift_v` are the linear part of the map's transform rows: the
/// inverse of that part, which the transform applies to the raw coordinates. A matrix with no
/// inverse, as a zero scale makes, shifts nothing.
fn raw_shift(shift_u: vec2f, shift_v: vec2f, map_shift: vec2f) -> vec2f {
    let shift_det = shift_u.x * shift_v.y - shift_u.y * shift_v.x;
    if abs(shift_det) < 1e-20 {
        return vec2f(0.0);
    }
    return vec2f(
        (shift_v.y * map_shift.x - shift_u.y * map_shift.y) / shift_det,
        (shift_u.x * map_shift.y - shift_v.x * map_shift.x) / shift_det,
    );
}

/// The moves of the raw texture coordinates of a pixel of material `move_material`, first set then
/// second. The set that the displacement map reads moves to where the view ray meets the map's
/// relief, and the other set stays. `move_u` and `move_v` are the displacement map's transform
/// rows. The raw coordinates of each set, and their changes across the pixel and up a row, follow.
/// The march works in the map's own coordinates, so its shift comes back through the map's scale
/// and turn, and each map then takes it through its own transform. `move_heights` are the scale
/// and the surface's height that `relief_heights` gives, and the other values are
/// `parallax_shift`'s. A map whose image is not on the GPU yet moves nothing and shades nothing.
fn parallax_moves(
    move_material: u32,
    move_u: vec4f,
    move_v: vec4f,
    first_at: vec2f,
    first_dx: vec2f,
    first_dy: vec2f,
    second_at: vec2f,
    second_dx: vec2f,
    second_dy: vec2f,
    move_normal: vec3f,
    move_view: vec3f,
    move_x: vec3f,
    move_y: vec3f,
    move_heights: vec2f,
    move_light: vec3f,
) -> Parallax {
    let move_layer = custom_value(move_material, 2u).w;
    if !map_ready(move_layer) {
        return Parallax(vec4f(0.0), 1.0);
    }
    let on_second = custom_value(move_material, 0u).w != 0.0;
    let set_at = map_place(move_u, move_v, select(first_at, second_at, on_second));
    let set_dx = map_change(move_u, move_v, select(first_dx, second_dx, on_second));
    let set_dy = map_change(move_u, move_v, select(first_dy, second_dy, on_second));
    let march_shift = parallax_shift(
        move_layer, set_at, set_dx, set_dy, move_normal, move_view, move_x, move_y,
        move_heights.x, move_heights.y, move_light,
    );
    let raw_move = raw_shift(move_u.xy, move_v.xy, march_shift.xy);
    return Parallax(
        select(vec4f(raw_move, vec2f(0.0)), vec4f(vec2f(0.0), raw_move), on_second),
        march_shift.z,
    );
}
#endif
