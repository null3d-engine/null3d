// The one sampling function for a reader of the wind field. A material that already has its own
// WGSL, such as a plant's leaf material, imports the steady air from `null3d::air` and copies the
// block between the markers into its own file. The block reads the material's own texture, which a
// library function cannot take. A test compares each copy with this one and fails when one is
// edited alone.
//
// A reader declares the field's texture, and the engine declares its sampler beside it. The pass
// keeps two states, so the texture is an array: `layer` names the first layer of the state that the
// last run wrote, which `field.texture.layer` gives each frame.
#import null3d::air::{WIND_FULL_HEIGHT, WindAir, wind_steady, wind_surge}

var wind: texture_2d_array<f32>;

// <wind-sample>
/// The air at a world place: the wind across the ground in red and blue, the wind's rise in green,
/// and its speed in alpha, at the height the field's texture holds it. Inside the box the grid's
/// state gives it, with one read, and the long gusts, which the grid does not hold, add to it.
/// Outside the box, and on a device that keeps no grid, the steady field gives it, so the air
/// carries on past the box instead of holding the box's edge.
fn wind_sample(world: vec3f, origin: vec2f, size: f32, layer: i32, air: WindAir) -> vec4f {
    if (size > 0.0) {
        let uv = (vec2f(world.x, world.z) - origin) / size;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            // The grid keeps the air across the ground in red and green, the pressure in blue and
            // the step of its cycle in alpha.
            let state = textureSampleLevel(wind, windSampler, uv, layer, 0.0);
            let across = state.rg + wind_surge(air);
            return vec4f(across.x, 0.0, across.y, length(across));
        }
    }
    let v = wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z));
    return vec4f(v, length(v));
}
// </wind-sample>
