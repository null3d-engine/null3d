// The volumetric fog's light step: one triangle over the grid's texture (null3d::fog_volume), whose
// texels are the grid's cells. Each cell takes a point of its own inside it, hashed from the cell's
// place so that the point holds still from frame to frame, and finds the fog's density there from
// the scene's fog. It adds the light that the fog scatters toward the camera: the sun's, where the
// shadow cascades see the point, and that of each point and spot light of the point's cluster,
// through its shadow tile. Then it blends the result with the last frame's grid at the same place
// in the world, which smooths the grid across the camera's motion. It writes the light scattered
// per meter in `rgb` and the fog's density in `a`.
//
// The step binds the camera's frame group at group 0, as the scene's background does, so it reads
// the sun's cascades, the clustered lights and the shadow atlas as the scene's surfaces do. Its own
// group holds its settings, the last frame's grid and a sampler.
//
// Under clouds that shade the scene (CLOUD_FOG), the sun's light at each cell also passes through
// the cloud shadow map's shade at the cell's own place, fading to the map's measured mean past its
// reach, so the clouds cast rays through the haze. The first tile past the drawn slices then holds
// the cloud shade at the grid's reach, which the apply step reads for the far haze.
#import null3d::fullscreen::{triangle}
#import null3d::fog_volume::{HEIGHT_EXPONENT_LIMIT, FogStep, SLICES_PER_ROW, fog_edge_distance, fog_grid_place, fog_phase, fog_point, fog_slice_edge}
#import null3d::local_fog::{MAX_LOCAL_FOG, local_fog_density}
#import null3d::lighting::{distance_attenuation, spot_attenuation}
#import null3d::lights::{KIND_RECT, cluster_lights, grid_word, light_of}
#import null3d::noise::{pcg3d, to_unit}
#ifdef SUN_JOIN
#import null3d::land_shadow::{land_shadow_visible}
#endif
#ifdef LAND_SHADOW
#ifndef SUN_JOIN
#import null3d::land_shadow::{land_shadow_visible}
#endif
#endif
#import null3d::shadows::{shadows, light_shadow, no_plane, sun_texels}
#ifdef CLOUD_FOG
#import null3d::shadows::{sun_soft_clouds}
#endif

@group(1) @binding(0) var<uniform> settings: FogStep;
@group(1) @binding(1) var history: texture_2d<f32>;
@group(1) @binding(2) var history_sampler: sampler;

/// The share of the shadow distance over which the sun's shadows fade out.
const FADE_SHARE: f32 = 0.1;

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// How much of the sun's light reaches a point in the air at `relative`: 1 in full light, 0 in full
/// shadow. The point takes the first cascade, from the one that holds its distance, whose box holds
/// it, and compares its depth with the four nearest texels, blended by its place between them. A
/// point in the air has no surface, so it takes no bias. Past the last cascade the height map's trace
/// takes over, crossfading with the cascade over the last fade band.
fn sun_seen(relative: vec3f, to_light: vec3f) -> f32 {
    let count = u32(shadows.cascades.forward.w);
    let seen = relative + shadows.cascades.origin.xyz;
    let along = dot(seen, shadows.cascades.forward.xyz);
    let end = shadows.cascades.ends[max(count, 1u) - 1u];
    if count == 0u {
        return 1.0;
    }
    if along >= end {
        return land_shadow_visible(shadows.land, relative, to_light);
    }
    let distance = mix(along, length(seen) * length(shadows.cascades.forward.xyz), shadows.cascades.biases.z);
    let size = shadows.cascades.kernel.x;
    let inside = 1.0 - 2.0 * shadows.cascades.kernel.y;
    var lit = 1.0;
    var found = false;
    // Every cell runs one pass per cascade, as the scene's surfaces do (see null3d::shadows).
    for (var k = 0u; k < count; k++) {
        let holds_distance = k + 1u == count || distance < shadows.cascades.ends[k];
        if !found && holds_distance {
            let clip = shadows.cascades.view_proj[k] * vec4f(relative, 1.0);
            if all(abs(clip.xy) <= vec2f(inside)) {
                found = true;
                var uv = clip.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
                // WebGL2 keeps the rows of a drawn texture bottom first.
                uv.y = 1.0 - uv.y;
#endif
                let at = uv * size - 0.5;
                let first = floor(at);
                let blend = at - first;
                let four = sun_texels(first, k, clip.z, no_plane(), size);
                lit = mix(mix(four.x, four.y, blend.x), mix(four.z, four.w, blend.x), blend.y);
            }
        }
    }
    let weight = smoothstep(end * (1.0 - FADE_SHARE), end, along);
    if weight <= 0.0 {
        return lit;
    }
    let far = land_shadow_visible(shadows.land, relative, to_light);
    return mix(lit, far, weight);
}

#ifdef CLOUD_FOG
/// The share of the sun's light that the clouds let through to the air at `relative`: the cloud
/// shadow map's value where its rays reach, fading to the map's measured mean past them, so the
/// shafts the clouds cast show across the fog.
fn clouds_open(relative: vec3f) -> f32 {
    if shadows.clouds.along.w <= 0.0 {
        return 1.0;
    }
    return sun_soft_clouds(relative);
}
#endif

/// The light of the point and spot lights of the cluster that holds `relative`, scattered toward a
/// camera that looks along `toward`, through each light's shadow tile.
fn lamps_seen(relative: vec3f, toward: vec3f) -> vec3f {
    var sum = vec3f(0.0);
    let found = cluster_lights(relative);
    let g = settings.sun_direction.w;
    for (var k = 0u; k < found.y; k++) {
        let lamp = light_of(grid_word(found.x + k));
        // The grid lists area lights while the lit templates shade them, and a lamp's record holds
        // a rectangle's shape and image layer where a point or spot light keeps its decay, cone
        // and shadow tile. The fog scatters the point and spot lights, so it leaves them out.
        if bitcast<u32>(lamp.penumbra.y) >= KIND_RECT {
            continue;
        }
        let offset = lamp.position_range.xyz - relative;
        let gap = length(offset);
        let to_lamp = offset / max(gap, 1e-6);
        // Close to a lamp the light grows without bound, which the grid's cells cannot hold.
        let closest = max(gap, settings.medium.w);
        let fade = distance_attenuation(closest, lamp.position_range.w, lamp.color_decay.w);
        let cosine = dot(-to_lamp, lamp.direction_cone.xyz);
        var strength = fade * spot_attenuation(lamp.direction_cone.w, lamp.penumbra.x, cosine);
        let tile = lamp.penumbra.w;
        if tile > 0.5 && strength > 0.0 {
            strength *= light_shadow(u32(tile) - 1u, relative, to_lamp, to_lamp, to_lamp, gap);
        }
        sum += lamp.color_decay.rgb * (strength * fog_phase(g, dot(to_lamp, toward)));
    }
    return sum;
}

/// The point of a cell that the light step samples, as a part of the cell from -0.5 to 0.5 each way:
/// a hash of the cell's place in the grid. Neighboring cells take different points, and a cell keeps
/// its own from one frame to the next. It lies inside the cell, so no sample reads another cell's
/// light.
fn cell_offset(index: vec2u, slice: u32) -> vec3f {
    let hashed = pcg3d(vec3u(index, slice));
    return vec3f(to_unit(hashed.x), to_unit(hashed.y), to_unit(hashed.z)) - vec3f(0.5);
}

@fragment
fn light(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let grid = settings.grid;
    let size = vec2u(grid.cells.xy);
    let texel = vec2u(position.xy);
    let tile = texel / size;
    let slice = tile.y * SLICES_PER_ROW + tile.x;
    if f32(slice) >= grid.cells.z {
#ifdef CLOUD_FOG
        if slice == u32(grid.cells.z) {
            let screen = (vec2f(texel % size) + 0.5) / grid.cells.xy;
            let point = fog_point(
                settings.grid,
                settings.forward.xyz,
                settings.right.xyz,
                settings.up.xyz,
                screen,
                grid.cells.w,
            );
            return vec4f(vec3f(0.0), clouds_open(point));
        }
#endif
        return vec4f(0.0);
    }
    let index = texel % size;
    let cell = vec2f(index);
    // A frame with no last grid samples each cell's center, so a held image does not depend on the
    // frame's number. Once a frame reads the last grid, each cell takes its own fixed point: a point
    // that moved every frame would set the whole grid pulsing with the cycle of its offsets, which
    // the last grid's weight, below one, never averages away.
    let offset = select(vec3f(0.0), cell_offset(index, slice), settings.medium.z > 0.0);
    let screen = (cell + 0.5 + offset.xy) / grid.cells.xy;
    let distance = fog_edge_distance(grid, f32(slice) + 0.5 + offset.z);
    let relative = fog_point(
        settings.grid,
        settings.forward.xyz,
        settings.right.xyz,
        settings.up.xyz,
        screen,
        distance,
    );
    let toward = select(settings.forward.xyz, normalize(relative), grid.texel.w > 0.5);
    let medium = settings.medium;
    let climb = clamp(-medium.y * relative.y, -HEIGHT_EXPONENT_LIMIT, HEIGHT_EXPONENT_LIMIT);
    let base_density = medium.x * exp(climb);
    var local = vec4f(0.0);
    let volume_count = min(u32(settings.local.x), MAX_LOCAL_FOG);
    for (var v = 0u; v < MAX_LOCAL_FOG; v++) {
        if v < volume_count {
            local += local_fog_density(settings.volumes[v], relative, settings.local.y);
        }
    }
    let density = base_density + local.a;
    let scatter = vec3f(base_density) + local.rgb;
    let g = settings.sun_direction.w;
    let to_sun = -settings.sun_direction.xyz;
#ifdef CLOUD_FOG
    let seen = sun_seen(relative, to_sun) * clouds_open(relative);
    var scattered = settings.sun_color.rgb * (seen * fog_phase(g, dot(to_sun, toward)));
#else
    var scattered = settings.sun_color.rgb * (sun_seen(relative, to_sun) * fog_phase(g, dot(to_sun, toward)));
#endif
    scattered += lamps_seen(relative, toward) * settings.sun_color.w;
    var result = vec4f(scattered * scatter, density);
    // The last frame's grid at the same place in the world, where its view held the place.
    if medium.z > 0.0 {
        let clip = settings.history_view_proj * vec4f(relative, 1.0);
        let before = dot(settings.history_row, vec4f(relative, 1.0));
        if clip.w > 0.0 && before > 0.0 && before < grid.cells.w {
            let ndc = clip.xy / clip.w;
            let down = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
            let up = vec2f(down.x, 0.5 + ndc.y * 0.5);
            let place = select(down, up, grid.texel.z > 0.5);
            if all(place >= vec2f(0.0)) && all(place <= vec2f(1.0)) {
                let at = vec3f(place * grid.cells.xy, fog_slice_edge(grid, before));
                let read = fog_grid_place(grid, at);
                let near = textureSampleLevel(history, history_sampler, read.near, 0.0);
                let far = textureSampleLevel(history, history_sampler, read.far, 0.0);
                result = mix(result, mix(near, far, read.blend), medium.z);
            }
        }
    }
    return result;
}
