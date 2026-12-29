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
/// toward the sun. The trace covers only the part of the ray that the ground can shade: over the map,
/// and under its highest point. A step is as long as the ray's height above the ground allows, and
/// never shorter than an even share of what is left, so the last step ends the ray. A ray whose
/// clearance from the ground falls toward zero is in the ground's shadow, eased over the trace's bias,
/// and one that meets the ground stops there. The processor's copy is `land_shadow.rs`, whose tests
/// compare the two texts.
fn land_shadow_visible(land: SunLand, relative: vec3f, to_light: vec3f) -> f32 {
    if land.camera.w <= 0.0 || to_light.y <= 0.0 {
        return 1.0;
    }
    let world = relative + land.camera.xyz;
    let half = land.area.y;
    let bias = land.trace.w;
    // The ray's distances to the two sides of the square on each axis, for one along an axis too.
    let run = select(to_light.xz, vec2f(1.0e-6), abs(to_light.xz) < vec2f(1.0e-6));
    let to_near = (-sign(run) * half - world.xz) / run;
    let to_far = (sign(run) * half - world.xz) / run;
    let enter = max(max(to_near.x, to_near.y), 0.0);
    // A receiver on the ground starts above the height map's own sample there, so a mesh that sits
    // slightly under its samples does not shade itself. One outside the square starts at its own
    // height: a hill near the border can still shade the land or the sea beyond it.
    let ground = select(0.0, land_shadow_height(land, world.xz), all(abs(world.xz) <= vec2f(half)));
    let start = vec3f(world.x, max(world.y, ground) + bias, world.z);
    let leave = min(min(to_far.x, to_far.y), (land.area.w + bias - start.y) / to_light.y);
    if enter >= leave {
        return 1.0;
    }
    let spacing = land.trace.x;
    let count = u32(land.trace.z);
    var clearance = 1.0e9;
    var distance = enter + min(spacing, (leave - enter) * 0.5);
    for (var k = 1u; k <= count; k++) {
        let p = start + to_light * distance;
        let above = p.y - land_shadow_height(land, p.xz);
        clearance = min(clearance, above);
        if above <= 0.0 || k == count {
            break;
        }
        distance += max(max(above * land.trace.y, spacing), (leave - distance) / f32(count - k));
        if distance > leave {
            break;
        }
    }
    return 1.0 - land.camera.w * (1.0 - smoothstep(0.0, bias, clearance));
}
