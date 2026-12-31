// Capsule shadows: soft dark patches that capsule shapes hide from the ambient light, drawn after
// ambient occlusion's denoise step into the screen texture's first channel.
//
// The scene gives the capsules as segments with radii, in world space. Each instance of the pass
// draws a box around one capsule's reach: the segment's bounds, grown by its radius and the reach.
// The box is drawn over the screen texture's corner at ambient occlusion's scale, with the smallest
// blend and only the first channel written, so a capsule darkens the occlusion that the opaque pass
// reads without counting the same shade twice where ambient occlusion already darkened it.
//
// At each pixel of the box the fragment rebuilds the surface's position in the camera's view space
// from the depth copy, and takes the surface's normal from the horizon step. It finds the point of
// the capsule's segment nearest to the surface, treats that point as the center of a sphere of the
// capsule's radius, and writes the share of the ambient light that the sphere hides: the cosine of
// the angle between the surface's normal and the direction to the sphere's center, times the
// sphere's share of the sky at that distance, faded to nothing at the reach. A surface on or very
// near its own capsule, such as the person's body and feet, keeps its light: the hidden share fades
// in from nothing at the capsule's surface over a margin, so a pixel beside it takes no step.
//
// Positions are in the camera's view space, from texture coordinates of the render size that count
// from the top left. A texel of the steps stands for the pixel of the scene under its center.
// WebGPU draws the corner into its target's first rows, and WebGL2, which counts rows from the
// bottom, into its last, so the pass turns rows around there. Every read clamps inside the drawn
// corner.
#import null3d::depth::view_position

/// The pass's settings, which the frame builder writes when they change.
struct Settings {
    /// The camera's projection matrix, and its inverse.
    projection: mat4x4f,
    inverse_projection: mat4x4f,
    /// The camera's view matrix for positions relative to the camera.
    view: mat4x4f,
    /// xy: the scene's drawn corner in pixels, the render size. zw: the drawn corner.
    corners: vec4f,
    /// xy: the canvas size in pixels, which the pass does not read. zw: the size of the steps'
    /// targets in pixels, whose w is the row count that WebGL2 turns rows around by.
    extents: vec4f,
    /// x: the strength, how much of the ambient light a capsule hides at most. y: the reach from the
    /// capsule's surface, in meters, where the patch fades to nothing. zw: spare.
    values: vec4f,
}

// Binding 1 is ambient occlusion's copy of the scene depth, and binding 2 the horizon step's target,
// which holds the surface's normal in its second and third channels.
@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var horizons: texture_2d<f32>;

/// A capsule of the scene: the first end of its segment relative to the camera and its radius, then
/// the segment's other end.
struct Capsule {
    @location(0) a: vec4f,
    @location(1) b: vec3f,
}

struct Varyings {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat, either) a: vec4f,
    @location(1) @interpolate(flat, either) b: vec3f,
}

/// How far outside a capsule's surface the hidden share fades in from nothing, which keeps a
/// person's body and feet unshaded and softens the edge where a capsule meets a surface.
const SELF_MARGIN: f32 = 0.08;

/// The smallest squared distance that the share divides by, so a surface at the capsule's center
/// hides all of it without dividing by nothing.
const NEAREST: f32 = 1e-4;

@vertex
fn vs(capsule: Capsule, @builtin(vertex_index) vertex: u32) -> Varyings {
    // The corners of two triangles on a face of the box, from 0 to 1 across it, and the face's axis
    // and side. The two directions across a face trade places where their turn would point into the
    // box, so every face runs counterclockwise from outside. The pass draws the faces that point
    // away from the camera alone: they cover the box once, also while the camera stands in it.
    let face = vertex / 6u;
    let k = vertex % 6u;
    let across = select(0.0, 1.0, k == 1u || k == 2u || k == 4u);
    let along = select(0.0, 1.0, k == 2u || k == 4u || k == 5u);
    let axis = face / 2u;
    let far_side = (face & 1u) == 0u;
    let turned_face = far_side == (axis == 1u);
    let side = select(0.0, 1.0, far_side);
    let u = select(across, along, turned_face);
    let v = select(along, across, turned_face);
    let reach = capsule.a.w + settings.values.y;
    let low = min(capsule.a.xyz, capsule.b) - vec3f(reach);
    let high = max(capsule.a.xyz, capsule.b) + vec3f(reach);
    var corner = vec3f(0.0);
    if axis == 0u {
        corner = vec3f(mix(low.x, high.x, side), mix(low.y, high.y, u), mix(low.z, high.z, v));
    } else if axis == 1u {
        corner = vec3f(mix(low.x, high.x, u), mix(low.y, high.y, side), mix(low.z, high.z, v));
    } else {
        corner = vec3f(mix(low.x, high.x, u), mix(low.y, high.y, v), mix(low.z, high.z, side));
    }
    var out: Varyings;
    out.position = settings.projection * settings.view * vec4f(corner, 1.0);
    // Depth runs from 1 at the near plane to 0 at the far one. A side of the box past the far plane
    // stands on it instead, so a surface just before that plane keeps its patch.
    out.position.z = max(out.position.z, 0.0);
    out.a = capsule.a;
    out.b = capsule.b;
    return out;
}

/// A row counted from the top of a drawn corner, as a row of a texture of `rows` rows: the same on
/// WebGPU, and turned around on WebGL2.
fn turned(row: i32, rows: f32) -> i32 {
#ifdef WEBGL2
    return i32(rows) - 1 - row;
#else
    return row;
#endif
}

/// The texel of the steps' corner that a fragment covers, counted from the corner's top left.
fn corner_texel(position: vec4f) -> vec2i {
    let texel = vec2i(position.xy);
    return vec2i(texel.x, turned(texel.y, settings.extents.w));
}

/// The pixel of the scene that a texel of the steps stands for, from the top left.
fn scene_pixel(texel: vec2i) -> vec2i {
    let at = floor((vec2f(texel) + 0.5) * settings.corners.xy / settings.corners.zw);
    return min(vec2i(at), vec2i(settings.corners.xy) - 1);
}

/// The texture coordinates of the scene pixel that a texel of the steps stands for.
fn texel_uv(texel: vec2i) -> vec2f {
    return (vec2f(scene_pixel(texel)) + 0.5) / settings.corners.xy;
}

/// The depth that the steps' copy holds at a texel, clamped inside the corner.
fn depth_at(texel: vec2i) -> f32 {
    let inside = clamp(texel, vec2i(0), vec2i(settings.corners.zw) - 1);
    return textureLoad(source, vec2i(inside.x, turned(inside.y, settings.extents.w)), 0).x;
}

/// The horizon step's normal at a texel, clamped inside the corner.
fn horizon_at(texel: vec2i) -> vec4f {
    let inside = clamp(texel, vec2i(0), vec2i(settings.corners.zw) - 1);
    return textureLoad(horizons, vec2i(inside.x, turned(inside.y, settings.extents.w)), 0);
}

/// The unit normal whose x and y the horizon step wrote. It faces the camera, so its z is positive.
fn unpacked_normal(xy: vec2f) -> vec3f {
    return vec3f(xy, sqrt(max(1.0 - dot(xy, xy), 0.0)));
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
    let texel = corner_texel(in.position);
    let held_depth = depth_at(texel);
    // The far plane shows no surface for a capsule to shade.
    if held_depth <= 0.0 {
        return vec4f(1.0);
    }
    let uv = texel_uv(texel);
    let p = view_position(uv, held_depth, settings.inverse_projection);
    let normal = unpacked_normal(horizon_at(texel).yz);
    let a = (settings.view * vec4f(in.a.xyz, 1.0)).xyz;
    let b = (settings.view * vec4f(in.b, 1.0)).xyz;
    let radius = in.a.w;
    let along = b - a;
    let span = dot(along, along);
    let t = select(0.0, clamp(dot(p - a, along) / max(span, NEAREST), 0.0, 1.0), span > NEAREST);
    let to_center = a + along * t - p;
    let square = max(dot(to_center, to_center), NEAREST);
    let distance = sqrt(square);
    let toward = to_center / distance;
    let open = max(dot(normal, toward), 0.0);
    // The share of the sky that a sphere at the nearest point hides, faded in from the capsule's
    // own surface and out to nothing at the reach.
    let reach = max(settings.values.y, 1e-3);
    let near = smoothstep(radius, radius + SELF_MARGIN, distance);
    let fade = 1.0 - smoothstep(0.0, reach, distance - radius);
    let hidden = clamp(open * radius * radius / square * near * fade * settings.values.x, 0.0, 1.0);
    return vec4f(1.0 - hidden);
}
