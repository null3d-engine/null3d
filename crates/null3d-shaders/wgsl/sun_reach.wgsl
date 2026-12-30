// The nearest caster to the light in each square of 32 x 32 texels of the sun's shadow map, which the
// soft edges read before their search (`sun_soft_limit` in null3d::shadows). A caster hides light
// only inside the cone that the light's angular size opens from the receiver, so the height of the
// highest caster around a receiver says how far from it a caster can matter. Under low casters the
// search then leaves out most of its reads and finds the same edge.
//
// One triangle draws one cascade's square of the map, once the frame's cascades have drawn. Each texel
// holds the largest depth of its square of the shadow map, as depth is reversed, rounded up so that
// a half float never holds less. A texel of 0 is one that no cascade has drawn, and the search then
// reads all of its places. The renderer's `sun_reach` module places the squares.
//
// The pass costs as much as the texels that it reads. So a square whose casters stand away from
// everything that the camera shows takes four reads, and stays 0.

/// Where the receivers of each cascade's part stand.
struct Seen {
    /// Six planes for each cascade, around the part of the camera's view whose receivers read its
    /// part. A plane's value at a square's place in the part, a depth and 1 is at least 0 inside.
    planes: array<array<vec4f, 6>, 4>,
    /// How far above and below the depths of a square its receivers stand, as a depth.
    spans: vec4f,
}

@group(0) @binding(0) var shadow_map: texture_2d_array<f32>;
@group(0) @binding(1) var shadow_texels: sampler;
@group(0) @binding(2) var<uniform> seen: Seen;

/// The texels of the shadow map along each side of a texel's square: `SUN_SOFT_BLOCK`.
const BLOCK: u32 = 32u;
/// The least value of a drawn texel, which a half float holds in full precision.
const LEAST: f32 = 1e-4;
/// Two steps of a half float above 1, so the rounding of the target never lowers a depth.
const ROUND_UP: f32 = 1.002;

struct Corner {
    @builtin(position) place: vec4f,
    @location(0) @interpolate(flat, either) cascade: u32,
}

/// Each cascade draws the three vertices from three times its number on.
@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> Corner {
    let corner = vertex % 3u;
    let uv = vec2f(f32((corner << 1u) & 2u), f32(corner & 2u));
    return Corner(vec4f(uv * 2.0 - 1.0, 0.0, 1.0), vertex / 3u);
}

/// The first texel of a cascade's square in its layer, as `sun_soft_nearest` finds it.
fn first_texel(cascade: u32) -> vec2u {
    return vec2u(select(128u, 0u, cascade == 1u), select(0u, 128u, cascade == 1u || cascade == 2u));
}

/// The four depths around the corner `at` of a cascade's map, in texels.
fn depths_at(at: vec2f, cascade: u32) -> vec4f {
    let size = f32(textureDimensions(shadow_map).x);
    return textureGather(0, shadow_map, shadow_texels, at / size, cascade);
}

/// True where the camera may show a receiver in the light's column over a square at `place` in its
/// cascade's part, near casters from `lowest` to `highest`. The renderer widens the planes by the
/// squares that a receiver reads. Without a caster at the highest place, the whole column counts.
fn may_show(place: vec2f, cascade: u32, lowest: f32, highest: f32) -> bool {
    let span = seen.spans[cascade];
    let top = select(highest + span, 1.0, highest <= 0.0);
    let bottom = max(lowest - span, 0.0);
    // The share of the column from its top where it enters the view, and where it leaves it.
    var enters = 0.0;
    var leaves = 1.0;
    for (var k = 0u; k < 6u; k++) {
        let plane = seen.planes[cascade][k];
        let above = dot(plane.xy, place) + plane.z * top + plane.w;
        let below = dot(plane.xy, place) + plane.z * bottom + plane.w;
        if above < 0.0 && below < 0.0 {
            return false;
        }
        if above < 0.0 {
            enters = max(enters, above / (above - below));
        }
        if below < 0.0 {
            leaves = min(leaves, above / (above - below));
        }
    }
    return enters <= leaves;
}

@fragment
fn fs(corner: Corner) -> @location(0) vec4f {
    let place = corner.place.xy - vec2f(first_texel(corner.cascade));
    let first = floor(place) * f32(BLOCK);
    var lowest = 1.0;
    var highest = 0.0;
    for (var k = 0u; k < 4u; k++) {
        let depths = depths_at(first + vec2f(vec2u(k & 1u, k >> 1u)) * 16.0 + 8.0, corner.cascade);
        lowest = min(lowest, min(min(depths.x, depths.y), min(depths.z, depths.w)));
        highest = max(highest, max(max(depths.x, depths.y), max(depths.z, depths.w)));
    }
    if !may_show(place, corner.cascade, lowest, highest) {
        return vec4f(0.0);
    }
    var nearest = 0.0;
    // Reads that follow each other lie in one tile of 8 x 8 texels, which a GPU keeps together.
    for (var k = 0u; k < BLOCK * BLOCK / 4u; k++) {
        let tile = vec2u((k >> 4u) & 3u, k >> 6u) * 8u;
        let texel = tile + vec2u(k & 3u, (k >> 2u) & 3u) * 2u;
        // One read gives the four texels around the corner that they share.
        let depths = depths_at(first + vec2f(texel) + 1.0, corner.cascade);
        nearest = max(nearest, max(max(depths.x, depths.y), max(depths.z, depths.w)));
    }
    return vec4f(max(nearest * ROUND_UP, LEAST), 0.0, 0.0, 1.0);
}
