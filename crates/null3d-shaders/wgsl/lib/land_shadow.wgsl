#define_import_path null3d::land_shadow

#import null3d::land::{SunLand}
#import null3d::tables::{light_tables, environment_sampler}

// The height map's trace toward the sun, which lit surfaces past the sun's last shadow cascade and
// the volumetric fog read. The map takes the corner of layer 3 of the light tables: row 0 is the
// ground's low z corner, and each texel holds the ground's height in meters in its red channel.

/// The height of the ground at `xz`, in meters, blended between the map's four nearest samples.
fn land_shadow_height(land: SunLand, xz: vec2f) -> f32 {
    let last = land.area.z;
    let at = clamp((xz / land.area.x + vec2f(0.5)) * last, vec2f(0.0), vec2f(last));
    let width = f32(textureDimensions(light_tables).x);
    let uv = (at + vec2f(0.5)) / width;
    return textureSampleLevel(light_tables, environment_sampler, uv, 3, 0.0).x;
}

/// How much of the sun reaches the point `relative` from the camera across the height map: 1 in
/// full light or without a map, and 0 where the ground stands between the point and `to_light`.
/// `relative` is the point's position relative to the camera, and `to_light` the unit direction
/// toward the sun. The steps grow evenly so that they cover the ground from any of its points, and a
/// ray whose clearance from the ground falls toward zero is in the ground's shadow, eased over the
/// trace's bias. The trace stops once the ray rises above the map's highest point or leaves the map
/// after entering it, since it cannot return.
fn land_shadow_visible(land: SunLand, relative: vec3f, to_light: vec3f) -> f32 {
    if land.camera.w <= 0.0 || to_light.y <= 0.0 {
        return 1.0;
    }
    let world = relative + land.camera.xyz;
    let half = land.area.y;
    let bias = land.trace.w;
    let top = land.area.w + bias;
    // A receiver on the ground starts above the height map's own sample there, so a mesh that sits
    // slightly under its samples does not shade itself. One outside the square starts at its own
    // height: a hill near the border can still shade the land or the sea beyond it.
    let ground = select(0.0, land_shadow_height(land, world.xz), all(abs(world.xz) <= vec2f(half)));
    let start = vec3f(world.x, max(world.y, ground) + bias, world.z);
    if start.y > top {
        return 1.0;
    }
    let count = u32(land.trace.z);
    var clearance = 1.0e9;
    var distance = 0.0;
    var step = land.trace.x;
    var entered = all(abs(start.xz) <= vec2f(half));
    for (var k = 0u; k < count; k++) {
        distance += step;
        step += land.trace.y;
        let p = start + to_light * distance;
        if p.y > top {
            break;
        }
        if all(abs(p.xz) <= vec2f(half)) {
            entered = true;
            clearance = min(clearance, p.y - land_shadow_height(land, p.xz));
        } else if entered {
            break;
        }
    }
    return 1.0 - land.camera.w * (1.0 - smoothstep(0.0, bias, clearance));
}
