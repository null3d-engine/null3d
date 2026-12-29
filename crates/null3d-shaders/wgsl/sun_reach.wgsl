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

@group(0) @binding(0) var shadow_map: texture_2d_array<f32>;
@group(0) @binding(1) var shadow_texels: sampler;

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

@fragment
fn fs(corner: Corner) -> @location(0) vec4f {
    let size = f32(textureDimensions(shadow_map).x);
    let first = vec2f((vec2u(corner.place.xy) - first_texel(corner.cascade)) * BLOCK);
    var nearest = 0.0;
    for (var y = 0u; y < BLOCK; y += 2u) {
        for (var x = 0u; x < BLOCK; x += 2u) {
            // One read gives the four texels around the corner that they share.
            let at = (first + vec2f(vec2u(x, y)) + 1.0) / size;
            let depths = textureGather(0, shadow_map, shadow_texels, at, corner.cascade);
            nearest = max(nearest, max(max(depths.x, depths.y), max(depths.z, depths.w)));
        }
    }
    return vec4f(max(nearest * ROUND_UP, LEAST), 0.0, 0.0, 1.0);
}
