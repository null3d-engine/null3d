#define_import_path null3d::vertex

// Helpers for vertex shaders: instance transforms, and positions relative to the camera. The engine
// stores each instance's world transform as three rows of a 3 x 4 affine matrix. It draws
// everything relative to the camera, so positions stay precise far from the origin. Each frame, it
// moves each transform by the offset from the camera to the transform's grid cell. The frame's
// view-projection matrix then puts the camera at the origin.

/// A world transform as the engine stores it: the rows of a 3 x 4 affine matrix that give x, y and
/// z. The w component of each row holds the translation.
struct Transform {
    /// The row that gives x.
    x: vec4f,
    /// The row that gives y.
    y: vec4f,
    /// The row that gives z.
    z: vec4f,
}

// What vertex shaders multiply a mesh's positions and texture coordinates by. A mesh may keep them
// as plain 8-bit or 16-bit integers, which glTF reads as whole numbers. WebGL2 reads them so, but
// WebGPU has no such vertex format: it reads them as fractions of the type's largest value, and
// the engine sets that value here in each pipeline that draws such a mesh. Each constant's id is
// 1000 plus its attribute's location.
@id(1000) override position_scale: f32 = 1.0;
@id(1002) override uv_scale: f32 = 1.0;
@id(1003) override second_uv_scale: f32 = 1.0;
@id(1008) override record_scale: f32 = 1.0;

/// A mesh's position as its vertex shader reads it, at location 0, in the mesh's own units. Plain
/// integer positions keep their whole values on every GPU path, as glTF reads them.
fn mesh_position(p: vec3f) -> vec3f {
    return p * position_scale;
}

/// A mesh's first texture coordinates as its vertex shader reads them, at location 2. Plain
/// integer coordinates keep their whole values on every GPU path, as glTF reads them.
fn mesh_uv(uv: vec2f) -> vec2f {
    return uv * uv_scale;
}

/// A mesh's second texture coordinates as its vertex shader reads them, at location 3. Plain
/// integer coordinates keep their whole values on every GPU path, as glTF reads them.
fn mesh_second_uv(uv: vec2f) -> vec2f {
    return uv * second_uv_scale;
}

/// A mesh's vertex record as its vertex shader reads it, at location 8. Plain integer records keep
/// their whole values on every GPU path, as positions do.
fn mesh_record(r: vec4f) -> vec4f {
    return r * record_scale;
}

/// The parts of one that a leaf card's rank counts in the vertex record (`vertex::CARD_RANK_SCALE`).
const CARD_RANK_SCALE: f32 = 65536.0;
/// The share of the cards past the keep share over which a dropped card shrinks to nothing: a card
/// of rank `r` draws whole under the keep share `k` and nothing from `k / (1 - CARD_BAND)` on.
const CARD_BAND: f32 = 0.3;
/// The mean of a smoothstep's square over its band: the share of the band's width that its
/// shrinking cards still cover.
const CARD_BAND_COVER: f32 = 0.3714;

/// A vertex of a leaf card at `position`, with its card's vertex `record`, for an instance that
/// draws the share `keep` of its cards. The cards ranked under the share draw whole, the next ones
/// shrink to nothing over the band past it, and every card grows by the root of the cover that the
/// share drops, so the crown keeps its cover. A card grows and shrinks about the anchor that its
/// record names, which lies outward of its middle, so a grown card moves in toward the crown's
/// middle as it grows. A vertex of no card has its own position as its anchor, and stays.
fn card_place(position: vec3f, record: vec4f, keep: f32) -> vec3f {
    let rank = record.w / CARD_RANK_SCALE;
    let gone = keep / (1.0 - CARD_BAND);
    let kept = 1.0 - smoothstep(keep, gone, rank);
    let cover = min(1.0, keep + CARD_BAND_COVER * (min(gone, 1.0) - keep));
    let grow = kept * inverseSqrt(max(cover, 1e-4));
    return record.xyz + (position - record.xyz) * grow;
}

/// A clip-space position outside the clip volume on every axis. A triangle whose three corners
/// all get it draws nothing.
const OUTSIDE_CLIP = vec4f(2.0, 2.0, 2.0, 1.0);

/// A point through the transform: rotated, scaled and moved.
fn transform_point(t: Transform, p: vec3f) -> vec3f {
    let q = vec4f(p, 1.0);
    return vec3f(dot(t.x, q), dot(t.y, q), dot(t.z, q));
}

/// A direction through the transform: rotated and scaled, but not moved.
fn transform_direction(t: Transform, d: vec3f) -> vec3f {
    let q = vec4f(d, 0.0);
    return vec3f(dot(t.x, q), dot(t.y, q), dot(t.z, q));
}

/// A unit normal through the transform. It uses the inverse transpose of the transform's 3 x 3
/// part. Normals then stay at right angles to their surface under uneven scale, and keep facing out
/// under a mirror.
fn transform_normal(t: Transform, n: vec3f) -> vec3f {
    let a = t.x.xyz;
    let b = t.y.xyz;
    let c = t.z.xyz;
    let bc = cross(b, c);
    let ca = cross(c, a);
    let ab = cross(a, b);
    let facing = select(-1.0, 1.0, dot(a, bc) >= 0.0);
    return normalize(vec3f(dot(bc, n), dot(ca, n), dot(ab, n)) * facing);
}

/// True when the transform mirrors the mesh: the determinant of its 3 x 3 part is negative, so an
/// odd number of its axes turn about and every triangle's winding on the screen reverses.
fn transform_mirrored(t: Transform) -> bool {
    return dot(t.x.xyz, cross(t.y.xyz, t.z.xyz)) < 0.0;
}

/// The 4 x 4 matrix of a 3 x 4 affine transform whose rows that give x, y and z are `x`, `y` and
/// `z`, with its translation in their w components.
fn affine_matrix(x: vec4f, y: vec4f, z: vec4f) -> mat4x4f {
    return transpose(mat4x4f(x, y, z, vec4f(0.0, 0.0, 0.0, 1.0)));
}

/// The inverse transpose of the 3 x 3 part of the affine transform whose rows are `x`, `y` and `z`:
/// the matrix that turns a normal as `transform_normal` turns it, before normalizing.
fn affine_normal_matrix(x: vec4f, y: vec4f, z: vec4f) -> mat3x3f {
    let a = x.xyz;
    let b = y.xyz;
    let c = z.xyz;
    let bc = cross(b, c);
    let det = dot(a, bc);
    let scale = select(0.0, 1.0 / det, det != 0.0);
    return transpose(mat3x3f(bc, cross(c, a), cross(a, b))) * scale;
}

/// The transform moved by `offset`. Moving a transform relative to its grid cell by the offset
/// from the camera to the cell makes it relative to the camera.
fn move_transform(t: Transform, offset: vec3f) -> Transform {
    return Transform(
        t.x + vec4f(0.0, 0.0, 0.0, offset.x),
        t.y + vec4f(0.0, 0.0, 0.0, offset.y),
        t.z + vec4f(0.0, 0.0, 0.0, offset.z),
    );
}

/// A position relative to the camera in clip space, through a view-projection matrix that puts
/// the camera at the origin.
fn to_clip(view_proj: mat4x4f, relative_position: vec3f) -> vec4f {
    return view_proj * vec4f(relative_position, 1.0);
}
