#define_import_path null3d::ground
#import null3d::noise::{value3}

// Blending an object into the ground that it stands on. Near the ground, a rock, a wall or a root
// wears the ground's own maps, so moss climbs the rock and no hard line runs around its foot. The
// functions take values and texels, never textures, so a material may read its maps in its own way:
// `groundPicture` of `@null3d/engine/ground` holds the ground's height, layers and tint, and
// `groundedMaterial` there is a finished material built from these calls.

/// The ground's height in meters from a texel of the picture's heights and the picture's `grid`.
fn ground_height(texel: vec4f, grid: vec3f) -> f32 {
    return texel.x + grid.z;
}

/// The weights of the four layers from a texel of the picture's heights. They sum to one.
fn ground_weights(texel: vec4f) -> vec4f {
    let rest = saturate(1.0 - texel.y - texel.z - texel.w);
    return vec4f(rest, texel.yzw);
}

/// The ground's broad tint from a texel of the picture's tints: the factor of the color in `rgb`,
/// and the factor of the roughness in `a`.
fn ground_tint(texel: vec4f) -> vec4f {
    return vec4f(texel.rgb * 2.0, texel.a);
}

/// The ground's unit normal, from its height at a place and at one `step` in meters along x and z.
fn ground_normal(height: f32, along_x: f32, along_z: f32, step: f32) -> vec3f {
    return normalize(vec3f(height - along_x, step, height - along_z));
}

/// The two strongest of the four layers' weights, which sum to one, with the others at zero, so an
/// object's foot reads the maps of two layers at most. The third weight comes off the stronger ones,
/// so no edge shows where one pair of layers gives way to the next.
fn ground_strongest(weights: vec4f) -> vec4f {
    let high = max(weights.xz, weights.yw);
    let low = min(weights.xz, weights.yw);
    let third = min(min(high.x, high.y), max(low.x, low.y));
    let kept = max(weights - third, vec4f(0.0));
    let total = kept.x + kept.y + kept.z + kept.w;
    // Three equal weights cancel out, and the blend then keeps them all.
    return select(weights, kept / max(total, 1e-4), total > 1e-3);
}

/// How far a point lies from the ground in meters, from its height `above` the ground and the
/// ground's `normal`. On a slope the nearest ground lies to the side, so this is less than the height.
fn ground_distance(above: f32, normal: vec3f) -> f32 {
    return above * normal.y;
}

/// How high the ground's maps climb at a place on an object, in meters from the ground: `height`,
/// varied by a slow and a quick noise so the edge never runs level. `normal` is the object's unit
/// normal. Under a deep overhang, where no moss grows and no soil settles, only a narrow rim of the
/// ground is left along the contact.
fn ground_reach(height: f32, normal: vec3f, place: vec3f) -> f32 {
    let uneven = 0.5 + 0.6 * value3(place * 2.3) + 0.4 * value3(place * 9.7);
    return height * uneven * mix(0.2, 1.0, smoothstep(-0.8, -0.2, normal.y));
}

/// How much of the ground's maps comes from the side along x, from above, and from the side along z,
/// for an object's unit normal. The shares sum to one, and a side that shows least has none.
fn ground_sides(normal: vec3f) -> vec3f {
    let slant = abs(normal);
    let square = slant * slant;
    let shares = max(square * square * slant - 0.02, vec3f(0.0));
    return shares / (shares.x + shares.y + shares.z);
}

/// The way up the side `side` of an object, as a direction on the ground: 0 for the side along x, 1
/// for the top, which has none, and 2 for the side along z.
fn ground_fold(normal: vec3f, side: i32) -> vec2f {
    return vec2f(
        select(0.0, select(-1.0, 1.0, normal.x >= 0.0), side == 0),
        select(0.0, select(-1.0, 1.0, normal.z >= 0.0), side == 2),
    );
}

/// Where a side of an object reads the ground's maps, in meters: from above for the top, and for a
/// side by the height `above` the ground, so a map never stretches up a steep face. `fold` comes
/// from `ground_fold`. Give it the changes of `place` and `above` across a pixel, and it gives the
/// change of the result.
fn ground_place(place: vec3f, above: f32, fold: vec2f) -> vec2f {
    return place.xz * (1.0 - abs(fold)) - fold * above;
}

/// The world vector of a ground map's slope along x and z, on the side that `fold` gives. Weigh the
/// sides' vectors by `ground_sides` and add them to the normal that `ground_turn` turned.
fn ground_tilt(slope: vec2f, fold: vec2f) -> vec3f {
    return vec3f(slope.x * (1.0 - abs(fold.x)), -dot(slope, fold), slope.y * (1.0 - abs(fold.y)));
}

/// How much of the ground an object shows, from 0 to 1. `away` is the distance to the ground, and
/// `reach` how high its maps climb, where the two show alike. The heights of the two maps, from 0 to
/// 1, shape the edge, so the ground fills the object's hollows first and its own tufts stand out.
/// `softness` is the width of the edge. Nothing shows from twice the reach up.
fn ground_share(away: f32, reach: f32, ground: f32, own: f32, softness: f32) -> f32 {
    let lead = 1.0 - max(away, 0.0) / max(reach, 1e-4);
    return smoothstep(-softness, softness, lead * 2.2 + 1.2 * (ground - own));
}

/// How far the light on the ground's maps turns from the object's face to the ground's, from 0 to 1:
/// fully at the contact, so a steep face and the ground beside it take the same light there, and
/// not at all at the top of the band. A face that looks far down keeps its own light, and so its
/// shade. `normal` is the object's unit normal. Mix the normals of the object and the ground by it.
fn ground_turn(normal: vec3f, away: f32, reach: f32) -> f32 {
    return (1.0 - smoothstep(0.4, 1.6, away / max(reach, 1e-4))) * smoothstep(-0.95, -0.55, normal.y);
}
