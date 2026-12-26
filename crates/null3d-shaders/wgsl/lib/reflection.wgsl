#define_import_path null3d::reflection

// Planar reflections. A reflection pass draws the camera's view mirrored across a plane, into a
// texture that a custom material reads where the surface shows on the screen. The texture holds
// the mirrored image turned around across x. A surface function finds its place with
// `reflection_uv`, or with `rippled_reflection` where ripples tilt its normal. It then puts the color
// into the surface's `reflection`, which the engine's lighting reflects in place of the environment.
//
// Technical details: the texture's row order
//
// Its rows start at the top on the HDR WebGPU path, where the view draws into it directly; on the
// other paths a copy turns them, so they start at the bottom, as every pass texture stands.

/// The texture coordinates in a reflection pass's texture of a surface point at clip position
/// `clip`, moved by `offset` on the screen: to the right along x and down along y, in shares of the
/// picture's size. Give it the point's clip position from the camera's matrix:
/// `camera.viewProjection * vec4f(input.relativePosition, 1.0)`. A flat mirror takes no offset, and
/// a rippled one finds its place with `rippled_reflection`. The lookup decides from the shader
/// permutation, not from the pass that the texture comes from: on the HDR WebGPU path it turns the
/// rows. Read a reflection pass's texture with it, and no scene pass's, which would look flipped on
/// that path.
fn reflection_uv(clip: vec4f, offset: vec2f) -> vec2f {
    let place = vec2f(0.5, 0.5) + vec2f(0.5, -0.5) * clip.xy / clip.w + offset;
    var v = 1.0 - place.y;
#ifndef WEBGL2
#ifndef TONE_MAP
    // On the HDR WebGPU path a reflection view draws into the texture that this reads, and WebGPU
    // draws its rows from the top. The 8-bit path keeps the copy that turns them, and the copy also
    // decodes the display color.
    v = place.y;
#endif
#endif
    return vec2f(1.0 - place.x, v);
}

/// How far past the picture's border a ripple's lookup may land before nothing of the mirror counts,
/// in shares of the picture's size.
const BORDER_FADE: f32 = 0.15;
/// How steeply a ripple may send the line of sight down into the plane before nothing of the mirror
/// counts, as the sine of the angle.
const PLANE_FADE: f32 = 0.2;

/// What a rippled surface mirrors, for any camera and any plane: the texture coordinates in a
/// reflection pass's texture in `xy`, and in `z` the share of the mirror to use, from 0 to 1. Give
/// the share to the surface's reflection as its alpha, and the environment's light fills the rest.
/// `view_projection` is `camera.viewProjection`, and `position` the point's `input.relativePosition`.
/// `normal` is the rippled surface's unit normal in the world, and `plane` the unit normal of the
/// pass's plane, such as `vec3f(0.0, 1.0, 0.0)` for water. `reach` is about how far the mirrored
/// things stand from the surface, in the scene's units: a ripple moves a far thing further than a
/// near one. The share falls where the ripple looks past the picture's border, which the mirror does
/// not hold, or down into the plane. A surface with no ripple gives the place that `reflection_uv`
/// gives, and a share of 1 from the side that the plane's normal points to.
fn rippled_reflection(
    view_projection: mat4x4f,
    position: vec3f,
    normal: vec3f,
    plane: vec3f,
    reach: f32,
) -> vec3f {
    // The line of sight goes from the camera through the point. An orthographic camera's lines all
    // run against its depth, which rises toward the camera.
    let rows = transpose(view_projection);
    let sight = select(-rows[2].xyz, position, any(rows[3].xyz != vec3f(0.0)));
    // The light that the ripple sends to the camera, and where the flat mirror shows that light. A
    // bounce into the plane runs along it instead.
    let bounced = reflect(normalize(sight), normal);
    let rise = dot(bounced, plane);
    let seen = bounced - plane * (rise + max(rise, 0.0));
    let still = view_projection * vec4f(position, 1.0);
    let moved = view_projection * vec4f(position + seen * reach, 1.0);
    let ahead = moved.w > 0.0;
    let uv = reflection_uv(select(still, moved, ahead), vec2f(0.0));
    // A lookup a little past the border folds back into the picture, so no border texel smears.
    let past = max(abs(uv - 0.5) - 0.5, vec2f(0.0));
    let inside = clamp(uv - 2.0 * sign(uv - 0.5) * past, vec2f(0.0), vec2f(1.0));
    let held = 1.0 - smoothstep(0.0, BORDER_FADE, max(past.x, past.y));
    let above = 1.0 - smoothstep(0.0, PLANE_FADE, -rise);
    return vec3f(inside, select(0.0, held * above, ahead));
}
