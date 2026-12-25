enable draw_index;

// Meshes drawn by instance in their material's color times its map, as three.js's
// MeshBasicMaterial draws them with a `map`. The map is a layer of a texture array, read at the
// first or the second texture coordinates through the material's texture coordinate transform,
// as three.js reads a texture with its `channel` and its transform. Materials whose maps share an
// array and a sampler share the maps' bind group, and each material's row in the material table
// gives its layer. A map whose image is not on the GPU yet has no layer, and the material draws as
// without it. The VERTEX_COLOR builds
// multiply the color by the mesh's vertex colors too. The ALPHA_MASK builds draw nothing where the
// alpha of the color, the map and the vertex colors falls below the material's cutoff. The
// ALPHA_COVERAGE builds fade it there for alpha to coverage, and the ALPHA_HASH builds test it
// against the alpha hash (null3d::cutout). A material that blends writes premultiplied color.
// null3d::mesh finds each instance on both GPU paths. The ROW_VALUES builds multiply the color by
// the row's color, for the rows of instance batches with row values. The LOD_FADE builds draw a
// level of detail inside the band where it hands over to the next, on its side of a 4 × 4 ordered
// dither.
// The mask entry draws the camera's depth prepass of a masked or fading pair with the build that
// shades it: it keeps only the fragments that the shading keeps whole and draws no color.
#import null3d::mesh::{InstanceIn, clip_of, exposed, find_instance, finish_exposed_material, fogged}
#ifdef CARDS
#import null3d::mesh::{thinned}
#endif
#import null3d::mesh::{fragment_color}
#import null3d::globals::{Material}
#import null3d::mesh::{map_layer, map_ready, material_of, relative_position, straight_texel}
#import null3d::vertex::{mesh_position, mesh_second_uv, mesh_uv}
#ifdef ROW_VALUES
#import null3d::mesh::{row_values_of}
#endif
#ifdef LOD_FADE
#import null3d::mesh::{instance_lod, lod_kept}
#endif
#ifdef ALPHA_COVERAGE
#import null3d::cutout::{alpha_coverage}
#endif
#ifdef ALPHA_HASH
#import null3d::cutout::{alpha_hash_threshold}
#endif
#ifdef SAMPLE_MASK
#import null3d::cutout::{MaskedFragment, masked_fragment}
#endif
#import null3d::surface_term::{diffuse_share}
#ifdef WEIGHTED
#import null3d::weighted::{WeightedFragment, weighted_fragment}
#endif
#ifdef MOMENT
#import null3d::moment::{moment_fragment}
#endif
#ifdef MOMENT_COLOUR
#import null3d::moment::{moment_colour_fragment}

/// The moment store that the colour pass reads at each fragment's own pixel (decision record
/// D-261), in the frame's group. It takes the light probe grid's binding, which the layer's own
/// frame layout leaves out because no moment build reads the grid.
@group(0) @binding(10) var moment_store: texture_2d<f32>;
#endif
#ifdef SKIN
#import null3d::mesh::{skin_of, skinned_direction, skinned_point}
#endif
#ifdef MORPH
#import null3d::mesh::{Morphed, morph_vertex}
#endif

// The maps' bind group comes after the frame's group, and on WebGL2 after the groups of the draw
// records and the data textures.
#ifdef WEBGL2
@group(3) @binding(0) var map_layers: texture_2d_array<f32>;
@group(3) @binding(1) var map_sampler: sampler;
#else
@group(1) @binding(0) var map_layers: texture_2d_array<f32>;
@group(1) @binding(1) var map_sampler: sampler;
#endif

/// The bit of a material's flags for a base color map on the second texture coordinates.
const SECOND_UV: u32 = 256u;

/// The vertex attributes that the template reads.
struct VertexIn {
    @location(0) position: vec3f,
    @location(2) uv0: vec2f,
    /// The second texture coordinates, or the first on a mesh without a second set.
    @location(3) uv1: vec2f,
#ifdef VERTEX_COLOR
    @location(5) vertex_color: vec4f,
#endif
#ifdef SKIN
    @location(6) joints: vec4u,
    @location(7) weights: vec4f,
#endif
#ifdef MORPH
    @location(8) morph: vec2f,
#else ifdef CARDS
    /// The vertex record, which holds each leaf card's anchor and rank.
    @location(8) vertex_record: vec4f,
#endif
}

struct VertexOut {
    /// Invariant, so the depth prepass finds the same depth for each vertex as this template.
    @invariant @builtin(position) clip: vec4f,
    /// The first texture coordinates, then the second.
    @location(0) uv: vec4f,
    @location(1) @interpolate(flat, either) material: u32,
#ifdef VERTEX_COLOR
    @location(2) vertex_color: vec4f,
#endif
    /// The position relative to the camera.
    @location(3) relative: vec3f,
#ifdef ALPHA_HASH
    /// The position in the mesh's own space, where the alpha hash finds its pattern.
    @location(4) mesh_place: vec3f,
#endif
#ifdef ROW_VALUES
    /// The color of the instance's row.
    @location(5) @interpolate(flat, either) row_color: vec4f,
#endif
#ifdef LOD_FADE
    /// The fade value of the instance's level of detail, and the phase of its dither.
    @location(6) @interpolate(flat, either) lod: vec2f,
#endif
}

@vertex
fn vs(v: VertexIn, i: InstanceIn) -> VertexOut {
    let found = find_instance(i);
    var out: VertexOut;
#ifdef MORPH
    var source = Morphed(mesh_position(v.position), vec3f(0.0), vec3f(0.0), vec4f(1.0));
#ifdef VERTEX_COLOR
    source.color = v.vertex_color;
#endif
    let rest = morph_vertex(found, v.morph, source);
    let rest_position = rest.position;
#else
#ifdef CARDS
    let rest_position = thinned(i, mesh_position(v.position), v.vertex_record);
#else
    let rest_position = mesh_position(v.position);
#endif
#endif
#ifdef SKIN
    let skin = skin_of(found, v.joints, v.weights);
    let position = skinned_point(skin, rest_position);
#else
    let position = rest_position;
#endif
    out.relative = relative_position(found, position);
    out.clip = clip_of(found, out.relative);
    out.uv = vec4f(mesh_uv(v.uv0), mesh_second_uv(v.uv1));
    out.material = found.material;
#ifdef VERTEX_COLOR
#ifdef MORPH
    out.vertex_color = rest.color;
#else
    out.vertex_color = v.vertex_color;
#endif
#endif
#ifdef ALPHA_HASH
    out.mesh_place = mesh_position(v.position);
#endif
#ifdef ROW_VALUES
    out.row_color = row_values_of(found).color;
#endif
#ifdef LOD_FADE
    out.lod = instance_lod(i, found.source);
#endif
    return out;
}

/// The base color times the map, which the coordinates that the material's flags pick place through
/// its texture coordinate transform. Sampling decodes an sRGB map to linear values, and reads a
/// linear map as it is. The texture is sampled whether the map is ready or not, as sampling needs
/// the same control flow in every invocation, and a map that is not ready reads as white.
/// The fragment's color and alpha before its cut: the material's, times its map's, the vertex
/// colors and the row's color where the build has them.
fn color_of(in: VertexOut, m: Material) -> vec4f {
    let second = (u32(m.strengths.z) & SECOND_UV) != 0u;
    let raw = vec3f(select(in.uv.xy, in.uv.zw, second), 1.0);
    let uv = vec2f(dot(m.uv_u.xyz, raw), dot(m.uv_v.xyz, raw));
    let texel = textureSample(map_layers, map_sampler, uv, map_layer(m.maps.x));
    let map = select(vec4f(1.0), straight_texel(m, texel), map_ready(m.maps.x));
    var base = m.color.rgb * map.rgb;
    var alpha = m.color.a * map.a;
#ifdef VERTEX_COLOR
    base *= in.vertex_color.rgb;
    alpha *= in.vertex_color.a;
#endif
#ifdef ROW_VALUES
    base *= in.row_color.rgb;
    alpha *= in.row_color.a;
#endif
    return vec4f(base, alpha);
}

/// True when the shading drops at least one sample of the fragment: by the mask, the alpha hash,
/// alpha to coverage short of full cover, or the level fade's dither.
fn cuts_a_sample(in: VertexOut, m: Material, alpha: f32) -> bool {
#ifdef ALPHA_HASH
    var cut = alpha < alpha_hash_threshold(in.mesh_place);
#else ifdef ALPHA_COVERAGE
    var cut = alpha_coverage(alpha, fwidth(alpha), m.emissive.w, m.coverage_shift) < 1.0;
#else ifdef ALPHA_MASK
    var cut = alpha < m.emissive.w;
#else
    var cut = false;
#endif
#ifdef LOD_FADE
    cut = cut | !lod_kept(in.lod.x, in.clip.xy, u32(in.lod.y));
#endif
    return cut;
}

@fragment
#ifdef SAMPLE_MASK
fn fs(in: VertexOut) -> MaskedFragment {
#else ifdef WEIGHTED
fn fs(in: VertexOut) -> WeightedFragment {
#else ifdef MOMENT_COLOUR
fn fs(in: VertexOut) -> @location(0) vec4f {
#else
fn fs(in: VertexOut) -> @location(0) vec4f {
#endif
    let m = material_of(in.material);
    let color = color_of(in, m);
    let base = color.rgb;
    var alpha = color.a;
#ifdef ALPHA_HASH
    if alpha < alpha_hash_threshold(in.mesh_place) {
        discard;
    }
#else ifdef ALPHA_COVERAGE
    alpha = alpha_coverage(alpha, fwidth(alpha), m.emissive.w, m.coverage_shift);
    if alpha <= 0.0 {
        discard;
    }
#else ifdef ALPHA_MASK
    if alpha < m.emissive.w {
        discard;
    }
#endif
#ifdef LOD_FADE
    if !lod_kept(in.lod.x, in.clip.xy, u32(in.lod.y)) {
        discard;
    }
#endif
    let finished = finish_exposed_material(m, fogged(exposed(base), in.relative, m), in.clip.xy);
#ifdef SAMPLE_MASK
    return masked_fragment(vec4f(finished.rgb, alpha));
#else ifdef ALPHA_COVERAGE
    return vec4f(finished.rgb, alpha);
#else ifdef WEIGHTED
    return weighted_fragment(fragment_color(m, finished.rgb, alpha), in.relative);
#else ifdef MOMENT
    return moment_fragment(alpha, in.relative);
#else ifdef MOMENT_COLOUR
    return moment_colour_fragment(
        fragment_color(m, finished.rgb, alpha),
        in.relative,
        textureLoad(moment_store, vec2u(in.clip.xy), 0),
    );
#else
    return fragment_color(m, finished.rgb, alpha);
#endif
}

/// The depth prepass's fragment, in the build that shades the pair. A masked or fading pair keeps a
/// fragment only where the shading keeps every sample of it, and writes its depth for all of
/// them, so the opaque pass shades only what stands in front. It draws no color, and writes the
/// surface term's diffuse share where the prepass keeps one, as the depth template does for an
/// opaque surface.
@fragment
fn fs_mask(in: VertexOut) -> @location(0) vec4f {
    let m = material_of(in.material);
#ifdef ALPHA_MASK
    if cuts_a_sample(in, m, color_of(in, m).a) {
        discard;
    }
#else ifdef LOD_FADE
    if cuts_a_sample(in, m, color_of(in, m).a) {
        discard;
    }
#endif
    return vec4f(diffuse_share(m.surface));
}
