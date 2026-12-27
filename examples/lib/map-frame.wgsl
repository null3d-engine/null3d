// The directions of a normal map on a mesh without tangents, which the examples' shaders share.
//
// Pixel rows count down on WebGPU and up on WebGL2, so a change along `dpdy` has the opposite sign
// on the two. The functions take the sign from the turn between the screen's axes, and give the
// same directions on every GPU path, whether or not the texture lies mirrored on the mesh.
#define_import_path examples::map_frame

/// The directions along a surface in which its texture coordinates grow. The longer one is a unit,
/// and both are zero where the coordinates do not change.
struct MapFrame {
    u: vec3f,
    v: vec3f,
}

/// The map's directions at a pixel with the unit normal `n`. `dp1` and `dp2` are the `dpdx` and
/// `dpdy` of the surface's position, and `duv1` and `duv2` those of its texture coordinates. `front`
/// is false on the back of a two-sided surface, where `n` faces the camera and a bump of the front
/// shows as a hollow.
fn map_frame(n: vec3f, front: bool, dp1: vec3f, dp2: vec3f, duv1: vec2f, duv2: vec2f) -> MapFrame {
    let across1 = cross(n, dp1);
    let across2 = cross(dp2, n);
    let u = across2 * duv1.x + across1 * duv2.x;
    let v = across2 * duv1.y + across1 * duv2.y;
    let turn = sign(dot(cross(dp1, dp2), n)) * select(-1.0, 1.0, front);
    let scale = turn * inverseSqrt(max(max(dot(u, u), dot(v, v)), 1e-20));
    return MapFrame(u * scale, v * scale);
}

/// The unit normal that a normal map gives, from its texel's `bent` direction, each part from -1 to
/// 1. The map's green points up the image, against the second coordinate, as in a glTF file.
fn map_normal(n: vec3f, bent: vec3f, frame: MapFrame) -> vec3f {
    return normalize(frame.u * bent.x - frame.v * bent.y + n * bent.z);
}
