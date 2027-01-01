#define_import_path null3d::backdrop

// What the background shaders share: the background's uniform block, as the renderer's
// `background` module writes it, and the box around the camera that the cube map and the sky draw
// as, which gives each fragment its direction in the world.

/// The background's values. The cube map reads the rotation and the first vector, and the sky
/// reads the rest with the intensity.
struct Backdrop {
    /// The rows of the matrix that turns a direction in the world into the cube map's direction,
    /// each in `xyz`.
    rotation: array<vec4f, 3>,
    /// The factor of the background's light, the blur as a roughness from 0 to 1, the cube map's
    /// last mip level, and the weight of the sky's second sky, 0 for none.
    params: vec4f,
    /// The sky's sun position in `xyz`, a point toward the sun that the sky's `sunPosition` sets,
    /// and the focus of the sun's disc where the sky shows it, 1 for three.js's disc, else 0 (see
    /// null3d::atmosphere's `disc_share`).
    sun: vec4f,
    /// The sky's turbidity, Rayleigh coefficient, Mie coefficient and Mie directional g.
    scattering: vec4f,
    /// The sky's cloud scale, cloud speed, cloud coverage and cloud density.
    clouds: vec4f,
    /// The sky's cloud elevation, its time in seconds, and its second sky's sun as a heading and an
    /// elevation in radians.
    cloud_place: vec4f,
    /// A plain color in `xyz`, exposed linear color, and 1 in `w` when the background draws it in
    /// place of the cube map, else 0.
    color: vec4f,
    /// What of the sun the sky draws: 1 while no sky layer hides it, and less as a layer covers it.
    /// `x` scales the disc and its glow; the rest is spare.
    layer: vec4f,
}

/// The direction in the world that the view looks in at `place`, in normalized device coordinates.
/// It is linear in `place`, so a triangle over the view interpolates it exactly, and its length has
/// no meaning. The direction is square to two planes: the points that `view_proj` puts at the
/// place's x, and those that it puts at its y. The depth takes no part, so a view that a mirror's
/// plane clips gives the same direction. An orthographic camera looks the same way everywhere.
fn view_direction(place: vec2f, view_proj: mat4x4f, camera_position: vec4f) -> vec3f {
    if camera_position.w == 0.0 {
        return -camera_position.xyz;
    }
    let rows = transpose(view_proj);
    let ahead = rows[3].xyz;
    let direction = cross(rows[0].xyz - place.x * ahead, rows[1].xyz - place.y * ahead);
    // The product points behind the camera or ahead of it, by the turn of the view's axes.
    return direction * sign(dot(direction, ahead));
}

/// A corner of the box around the camera, and the direction in the world that it stands for.
struct BoxCorner {
    clip: vec4f,
    direction: vec3f,
}

/// Corner `vertex` of 36: the box of two triangles per face around the camera, which the cube map
/// and the sky draw as. The box's center is the camera's place, which is the origin of positions
/// relative to the camera, or the mirrored camera's place in a reflection, and a corner's offset
/// from it is its direction. Every corner sits at the far plane, depth 0 in reversed depth, which
/// every depth mapping keeps at the edge of the clip volume, and triangles that pass behind the
/// camera are clipped where w reaches 0. An orthographic camera's view rays are parallel, so every
/// pixel looks the same way: its first three corners make one triangle over the whole view, in the
/// view's direction, and the rest make none.
fn box_corner(vertex: u32, view_proj: mat4x4f, camera_position: vec4f) -> BoxCorner {
    var out: BoxCorner;
    if camera_position.w == 0.0 {
        let corner = vec2f(f32((vertex << 1u) & 2u), f32(vertex & 2u));
        let inside = vertex < 3u;
        out.clip = select(vec4f(0.0), vec4f(corner * 2.0 - 1.0, 0.0, 1.0), inside);
        out.direction = -camera_position.xyz;
        return out;
    }
    let face = vertex / 6u;
    // The corners of two triangles on a face, from -1 to 1 across it.
    let k = vertex % 6u;
    let u = select(-1.0, 1.0, k == 1u || k == 2u || k == 4u);
    let v = select(-1.0, 1.0, k == 2u || k == 4u || k == 5u);
    let side = select(1.0, -1.0, (face & 1u) == 1u);
    let axis = face / 2u;
    var p = vec3f(side, u, v);
    if axis == 1u {
        p = vec3f(u, side, v);
    } else if axis == 2u {
        p = vec3f(u, v, side);
    }
    let clip = view_proj * vec4f(camera_position.xyz + p, 1.0);
    out.clip = vec4f(clip.xy, 0.0, clip.w);
    out.direction = p;
    return out;
}
