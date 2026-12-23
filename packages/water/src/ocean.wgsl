// The ocean's surface: the heights that the transform chain wrote, summed over the bands and sampled
// at each band's own scale, give the waves that move the surface's vertices and the slopes that light
// it. A mirror of the sky and the far shore bends with those slopes, foam breaks on the crests, and
// the water fades where the bed behind it rises to meet the surface. Each band is a layer of the
// texture that `bands.wgsl` writes: red holds its height in meters, and green and blue its slopes.
#import null3d::noise::{value2}
#import null3d::reflection::{reflection_uv}

struct Uniforms {
    // The meters that one tile of each band covers, in band order.
    tiles: vec3f,
    // The height at which foam starts to break, in meters.
    foam: f32,
    // The bands that the sea holds: two or three.
    count: f32,
    // The meters of the gap to the bed over which the water fades to nothing at a shore.
    softness: f32,
    // The linear color of the light that deep water scatters back, and the meters of depth over which
    // it takes over from the bed. A distance of 0 leaves it out.
    body: vec4f,
}

// The three bands of the sea, a layer each, and the mirror of the scene above the water.
var bands: texture_2d_array<f32>;
var mirror: texture_2d<f32>;

/// The meters that a band's tile covers.
fn band_tile(band: u32) -> f32 {
    if (band == 0u) { return material.tiles.x; }
    if (band == 1u) { return material.tiles.y; }
    return material.tiles.z;
}

/// Where a world point reads a band's texture, wrapping around the tile. The texture repeats the
/// tile's first row and column past its last ones, so the filter blends across the tile's edge.
fn band_uv(p: vec2f, band: u32) -> vec2f {
    let size = vec2f(textureDimensions(bands));
    return (fract(p / band_tile(band)) * (size - 1.0) + 0.5) / size;
}

/// A band's height at a world point, in meters.
fn band_height(p: vec2f, band: u32) -> f32 {
    return textureSampleLevel(bands, bandsSampler, band_uv(p, band), band, 0.0).x;
}

/// The sea's height at a world point, in meters, and the slopes along x and z that the bands add.
fn sea(p: vec2f) -> vec3f {
    var height = 0.0;
    var slope = vec2f(0.0);
    for (var band = 0u; band < u32(material.count); band = band + 1u) {
        let texel = textureSampleLevel(bands, bandsSampler, band_uv(p, band), band, 0.0);
        height += texel.x;
        slope += texel.yz;
    }
    return vec3f(height, slope);
}

fn vertexOffset(input: VertexInput) -> vec3f {
    // The mesh holds the camera's own place, so a vertex's world place is the object's origin with
    // the vertex's place in the mesh.
    let p = object.position.xz + input.position.xz;
    var height = 0.0;
    for (var band = 0u; band < u32(material.count); band = band + 1u) {
        height += band_height(p, band);
    }
    return vec3f(0.0, height, 0.0);
}

/// The distance in front of the camera of a depth value, as sceneDistance converts the copy's.
fn distance_of(depth: f32) -> f32 {
    let near = engine_frame.camera_range.x;
    let far = engine_frame.camera_range.y;
    if engine_frame.camera_position.w > 0.5 {
        return near * far / (near + depth * (far - near));
    }
    return far - depth * (far - near);
}

/// The share of the way from a pixel to the horizon that a lookup of the mirror may move.
const MIRROR_RISE: f32 = 0.25;

/// The mirror's texels that a lookup at the horizon moves away from it, and the texels from the
/// horizon over which that move fades to nothing.
const MIRROR_LIFT: f32 = 3.0;
const MIRROR_LIFT_SPAN: f32 = 64.0;

/// The least fall from the camera to a point that the mirror is read for, for each meter away.
const MIRROR_FALL: f32 = 0.0005;

/// The place at which to read the mirror for a surface point at `relative` to the camera. A crest
/// that stands above the camera would lie past the horizon in the mirror, so its place is held just
/// below the horizon.
fn below_eye(relative: vec3f) -> vec3f {
    let fall = MIRROR_FALL * length(relative.xz);
    return vec3f(relative.x, min(relative.y, -fall), relative.z);
}

/// The offset from a pixel to the horizon straight ahead of it, in the mirror's texture coordinates,
/// for a surface point at `relative` to the camera whose own place in the mirror is `uv`. It is zero
/// where the camera looks so steeply down that the horizon lies beside or behind it.
fn to_horizon(relative: vec3f, uv: vec2f) -> vec2f {
    let ahead = camera.viewProjection * vec4f(relative.x, 0.0, relative.z, 0.0);
    if ahead.w <= 0.001 * length(relative.xz) {
        return vec2f(0.0);
    }
    return reflection_uv(ahead, vec2f(0.0)) - uv;
}

/// An offset of the mirror's lookup, folded back where it nears the horizon. A wave that tilts away
/// from a low camera hides behind the wave before it, so the water shows the tilts that send the view
/// up, and none that send it below the horizon. The mirror holds no scene there either: past the far
/// shore it shows bare sky, which would draw a pale band along the shore. `rise` is the offset to the
/// horizon (`to_horizon`).
fn hold_below(offset: vec2f, rise: vec2f) -> vec2f {
    let reach = dot(rise, rise);
    if reach <= 0.0 {
        return offset;
    }
    // The offset's own share of the way to the horizon, and how far it passes the line that it may
    // reach.
    let past = max(dot(offset, rise) / reach - MIRROR_RISE, 0.0);
    return offset - rise * (2.0 * past);
}

/// The small move that keeps the last rows of far water off the bare sky that the mirror holds past
/// the shore, whose texels a filtered read of the shore's own row would blend in. `rise` is the
/// offset to the horizon (`to_horizon`).
fn off_the_shore(rise: vec2f) -> vec2f {
    let size = vec2f(textureDimensions(mirror));
    let texels = length(rise * size);
    if texels <= 0.0 {
        return vec2f(0.0);
    }
    return rise * (-MIRROR_LIFT * max(1.0 - texels / MIRROR_LIFT_SPAN, 0.0) / texels);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let wave = sea(p);
    s.normal = normalize(vec3f(-wave.y, 1.0, -wave.z));
    let seen = below_eye(input.relativePosition);
    let clip = camera.viewProjection * vec4f(seen, 1.0);
    let still = reflection_uv(clip, vec2f(0.0));
    let rise = to_horizon(seen, still);
    let mirrorUv = still
        + off_the_shore(rise)
        + hold_below(vec2f(wave.y, wave.z) * 0.06, rise);
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, mirrorUv, 0.0).rgb, 1.0);
    // The water's depth: the gap between the sheet and the geometry behind the pixel along the view
    // ray, from the copy of the opaque scene's depth.
    let place = input.fragCoord.xy / frame.resolution;
    let gap = max(sceneDistance(place) - distance_of(input.fragCoord.z), 0.0);
    let depth = gap * abs(input.viewDirection.y);
    s.thickness = max(depth, 0.02);
    // Foam breaks on the crests, in patches that the noise tears apart so the line is not even.
    let crest = smoothstep(material.foam, material.foam * 1.7, wave.x);
    let flecks = 0.55 * value2(p * 0.7 + vec2f(frame.time * 0.15, 0.0))
        + 0.45 * value2(p * 1.9 - vec2f(0.0, frame.time * 0.11));
    let foam = crest * smoothstep(0.35, 0.75, flecks);
    // Water scatters light back as it deepens, so the deep hides its bed behind a color of its own,
    // which the scene's lights light as they light any other surface.
    // One color tints both the bed's light and the scattered light, so the share that passes takes up
    // the difference in brightness: half-clear water then scatters its own dark color, not the tint.
    var passes = 1.0;
    if material.body.w > 0.0 {
        // The shallows stay clear and the deep closes over, faster than an even haze would.
        let clear = exp(-pow(depth / material.body.w, 1.5));
        let body = material.body.rgb;
        let scattered = max(max(body.r, body.g), body.b) * (1.0 - clear);
        s.baseColor = mix(body, s.baseColor, clear);
        passes = clear / max(clear + scattered, 1e-4);
    }
    s.baseColor = mix(s.baseColor, vec3f(0.82), foam);
    s.roughness = mix(s.roughness, 0.55, foam);
    s.transmission = passes * (1.0 - 0.8 * foam);
    // The soft shore: the water fades to nothing as its gap to the bed closes, so its edge lies in a
    // band against the bed rather than on the mesh's own edge.
    s.alpha = smoothstep(0.0, material.softness, gap);
    return s;
}
