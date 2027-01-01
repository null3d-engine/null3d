#define_import_path null3d::shadows

#import null3d::mesh::{CASTER_OFFSET_TEXELS}
#ifdef SUN_JOIN
#import null3d::land::{SunLand}
#import null3d::tables::{light_tables, environment_sampler}
#import null3d::land_shadow::{land_shadow_visible}
#endif
#ifdef LAND_SHADOW
#ifndef SUN_JOIN
#import null3d::land::{SunLand}
#endif
#endif

// The shadows of the main directional light, which lit templates read where a surface receives
// shadows. Each frame the core fits up to four cascades to the camera's view, near ones small and
// far ones large, and draws the depth of the light's shadow casters into one layer of a depth
// texture array per cascade. Far cascades draw only every few frames, and keep the box they drew
// with in between. A receiver picks the cascade that holds its distance along the camera's view,
// or the next one whose box holds it, and compares its depth from the light with the depth that
// the cascade stored. Over a band at the far end of each cascade but the last, it blends that
// shadow with the next cascade's, so no line shows where the cascades meet.
//
// Depth is reversed, as everywhere in the engine: 1 on the light's side of a cascade and 0 on the
// far side. A point is lit where its depth is at least the stored depth. The filter reads the
// cascade's texels four at a time and compares each with the receiver's plane at that texel's
// center, then blends them, so a shadow's edge fades over a square of 3 or 5 texels.
//
// A light with an angular size of its own softens each edge with the gap between the caster and the
// receiver instead. A search over the texels around the receiver finds how far away the casters
// that can hide the light stand, which gives the radius of the soft edge in meters. A disc of taps
// of that radius then gives the share of the light that arrives. Every tap keeps its place in the
// shadow map's axes, so an edge holds no noise and stays still under a moving camera. An edge too
// wide for the taps reads a coarser cascade, so its width in meters is the same in every cascade.
// Most edges are narrower than the texels can show, and take four reads and no disc. Where every
// caster around the receiver is too low to widen an edge, the search does not run either.
//
// The soft edges are in the SUN_JOIN builds alone, which no page downloads before a light asks for
// them. The engine then puts their functions into the shaders of the scene's materials as text, in
// place of `sun_shadow_unmixed` (see `sun_join.wgsl`). So a scene without soft edges carries none
// of their code.
//
// Point and spot lights cast shadows into the tiles of the shadow atlas, a second depth texture
// array with one tile per layer. A spot light's tile is a perspective view from the light that
// holds its cone. A point light has six tiles in a row, one per face of a cube around it. Each
// light's record in the light list holds its first tile plus one, or 0 without one, and the
// tiles' uniform block holds each tile's matrix with the light's biases. The tiles' filter has the
// cascades' size and reads four texels at a time: WebGPU gathers their depths and compares them
// itself, and WebGL2 reads them through the comparison sampler. In the SUN_JOIN builds a light whose
// shadow has an angular size adds a blocker search and a disc of taps. Those builds read the atlas as
// floats, so WebGL2 fetches each texel there.

/// The cascades of the main directional light's shadows, as the core writes them each frame.
struct ShadowCascades {
    /// Each cascade's matrix from positions relative to the camera into its clip space.
    view_proj: array<mat4x4f, 4>,
    /// Where each cascade ends along the camera's view. Past the last, nothing is shadowed.
    ends: vec4f,
    /// The vector whose dot product with a position relative to the camera gives its distance
    /// along the camera's view, then the cascade count. Its fraction, in sixteenths, is the mask of
    /// the cascades whose soft edges search less of the map (`sun_soft_short`).
    forward: vec4f,
    /// The size in meters of one texel of each cascade's layer.
    texels: vec4f,
    /// The light's bias toward the light and its normal bias, in meters, then 1 when receivers pick
    /// their cascade by their distance from the camera, or 0 by their distance along its view, and
    /// the share of its shadow that the light draws, from 0 to 1.
    biases: vec4f,
    /// The texels on each side of each layer, the size of one texel in texture coordinates, the
    /// texels on each side of the filter's square: 3 or 5, or less for the short lookup of the
    /// lowest quality tier (`sun_quick`), and the step between two depths that the map stores: 1 / 65,535
    /// for 16-bit depth, or 0 for floats.
    kernel: vec4f,
    /// The camera that draws, relative to the camera that fitted the cascades, whose distances
    /// pick each receiver's cascade: 0 unless another camera fitted them, as the debug API's
    /// shadow camera does. The fourth holds the soft edges of a light with an angular size, or 0: the
    /// taps of the disc that blends an edge, plus the tangent of half the angular size.
    origin: vec4f,
    /// Where each cascade's band starts, as receivers measure their distance to pick a cascade.
    /// From there to the cascade's end, a receiver blends its shadow with the next cascade's. The
    /// last cascade's band starts at its end.
    bands: vec4f,
}

/// The tiles of the shadow atlas, as the core writes them each frame.
struct ShadowTiles {
    /// Each tile's matrix from positions relative to the camera into its clip space.
    view_proj: array<mat4x4f, 24>,
    /// Each tile's texel size per meter of distance from its light, the light's bias and normal
    /// bias in meters, and the light's tiles: 1 for a spot light, 6 for a point light.
    params: array<vec4f, 24>,
    /// The filter's values for the atlas's tiles, as the cascades' `kernel` holds them. The fourth
    /// value's whole part holds the taps of a soft edge's disc, and a half step past it says that
    /// the frame draws tinted shadows.
    kernel: vec4f,
}

#ifdef SUN_JOIN
// The soft edges read the depths themselves. WebGL2 fetches each texel, with no sampler.
@group(0) @binding(4) var shadow_map: texture_2d_array<f32>;
#ifndef WEBGL2
@group(0) @binding(14) var shadow_texels: sampler;
#endif
#else ifdef WEBGL2
// WebGL2's shading language has no read of four texels at once, so the filter compares each texel
// on its own, through the comparison sampler at the texel's center. In WebGL2's `standard` depth
// mode, the backend makes that sampler pass every comparison, as the map holds depths the other
// way round there.
@group(0) @binding(4) var shadow_map: texture_depth_2d_array;
#else
// The cascades' depths, which the filter reads four texels at a time as floats, so that each texel
// compares with a depth of its own. WebGPU's compatibility mode reads a depth texture through a
// comparison sampler alone, so the map binds as a float texture.
@group(0) @binding(4) var shadow_map: texture_2d_array<f32>;
@group(0) @binding(14) var shadow_texels: sampler;
#endif
@group(0) @binding(5) var shadow_sampler: sampler_comparison;
/// The sun's hero shadow: the tile that holds one object's own shadow, fitted tightly to it, which
/// receivers near the object read in place of the cascades.
struct ShadowHero {
    /// The matrix from positions relative to the camera into the tile's clip space.
    view_proj: mat4x4f,
    /// The size in meters of one texel, the light's bias and normal bias in meters, and the tile's
    /// layer plus one, or 0 when the light names no hero.
    params: vec4f,
}

#ifdef SUN_JOIN
/// What a receiver reads of the shadows that the sky's clouds cast, as the renderer's
/// `cloud_shadow` module writes it. Their map takes the first layer of the light tables: each texel
/// stands for one ray of the sun, and each channel holds the share of the light that one layer of
/// clouds lets through along the whole ray.
struct SunSoftClouds {
    /// The direction along each side of the map, both across the sun's rays: the first with the
    /// shadows' strength after it, 0 for none, and the second with one over the distance from the
    /// camera that they reach.
    along: vec4f,
    down: vec4f,
    /// The camera's own place in the map, from 0 to 1 along each side, one over the map's width in
    /// the scene's units, and the map's share of its layer's width.
    place: vec4f,
    /// The share of each layer of clouds that lies above a receiver at the camera's height,
    /// unclamped, and how much of it a receiver loses for each unit it climbs.
    above: vec4f,
    climb: vec4f,
}
#endif

/// The frame's shadow settings: the sun's cascades, the point and spot lights' tiles and the sun's
/// hero in one block (D-146). One block rather than two frees binding 10 of the frame's group for
/// the light probe grid, and the parts are uploaded together whenever one changes.
struct ShadowSettings {
    cascades: ShadowCascades,
    tiles: ShadowTiles,
    hero: ShadowHero,
#ifdef SUN_JOIN
    land: SunLand,
    clouds: SunSoftClouds,
    /// Each tile's light's angular size in radians across its emitting disc, or 0 for hard edges,
    /// in groups of four for the uniform layout's sixteen-byte stride. The soft edge reads it; a
    /// shader without the join has neither the field nor the bytes.
    angular: array<vec4f, 6>,
#endif
#ifdef LAND_SHADOW
#ifndef SUN_JOIN
    land: SunLand,
#endif
#endif
}

@group(0) @binding(6) var<uniform> shadows: ShadowSettings;
#ifdef SUN_JOIN
// The soft edges read the tiles' depths themselves, as they read the cascades'.
@group(0) @binding(9) var shadow_atlas: texture_2d_array<f32>;
#else ifdef WEBGL2
// Four texels cost WebGL2 four fetches, so the filter keeps the comparison sampler there, which
// blends four texels in one read, until a scene asks for soft edges.
@group(0) @binding(9) var shadow_atlas: texture_depth_2d_array;
#else
// A float texture, as the cascades' map: a filter reads four texels at once through the
// non-filtering sampler, and compares them itself.
@group(0) @binding(9) var shadow_atlas: texture_2d_array<f32>;
#endif

/// The most cascades that the main directional light has.
const MAX_CASCADES: u32 = 4u;

#ifdef OBJECT_PARTS
#import null3d::opaque_copy::{transmission_map}

/// True while the view's frame draws tinted shadows and a surface may take them. The frame binds
/// the shadow tint map at the opaque copy's binding while it does, and an opaque lit surface of a
/// weighted or blended material takes no tint: its pass binds another view of that binding, and
/// its light stays scalar.
fn shadow_tint_active() -> bool {
    return fract(shadows.tiles.kernel.w) > 0.25;
}

/// The layer of the tint map that holds a tile of the shadow atlas.
fn tint_tile_layer(tile: u32) -> u32 {
    return u32(shadows.cascades.forward.w) + tile;
}

/// The transmitted color at texel `at` of tint layer `layer`, clamped to the map's edges.
fn tint_texel(at: vec2i, layer: u32) -> vec3f {
    let dims = vec2i(textureDimensions(transmission_map, 0).xy);
    let p = clamp(at, vec2i(0), max(dims - vec2i(1), vec2i(0)));
    let layers = max(textureNumLayers(transmission_map), 1u);
    return textureLoad(transmission_map, p, layer % layers, 0).rgb;
}

/// The transmitted color of the shadow that falls at `uv` in tint layer `layer`, blended between
/// the four texels around the point. A one-texel map holds no tint.
fn tint_at(uv: vec2f, layer: u32) -> vec3f {
    if !shadow_tint_active() {
        return vec3f(0.0);
    }
    let dims = vec2i(textureDimensions(transmission_map, 0).xy);
    if dims.x < 2 || dims.y < 2 {
        return vec3f(0.0);
    }
    let at = uv * vec2f(dims) - vec2f(0.5);
    let base = vec2i(floor(at));
    let f = fract(at);
    let row0 = mix(tint_texel(base, layer), tint_texel(base + vec2i(1, 0), layer), f.x);
    let row1 = mix(tint_texel(base + vec2i(0, 1), layer), tint_texel(base + vec2i(1, 1), layer), f.x);
    return mix(row0, row1, f.y);
}

/// The share of a light that reaches a receiver after a shadow takes its transmitted color: `lit`
/// where the light reaches it, and the tint where it does not. A black tint gives the light's
/// own visibility, so an opaque caster's shadow stays dark.
fn tinted_light(lit: f32, tint: vec3f) -> vec3f {
    return vec3f(lit) + (vec3f(1.0) - vec3f(lit)) * tint;
}
#endif

/// The share of the shadow distance over which shadows fade out.
const FADE_SHARE: f32 = 0.1;

/// The most that a surface at a steep angle to the light scales its depth bias by.
const MAX_SLOPE: f32 = 2.0;
/// The steepest that a receiver's plane rises toward the light, as the tangent of its angle to the
/// light, when the filter's texels compare with the plane. A steeper surface takes this slope.
const MAX_PLANE_SLOPE: f32 = 10.0;
/// How far below a receiver's plane, in meters, a caster must lie for the filter to ignore it. It
/// only needs to cover the rounding of depths.
const PLANE_MARGIN: f32 = 0.01;
/// The fewest steps of a cascade's stored depth that a receiver's bias toward the light and its
/// plane's margin cover. A step is the cascade's box length over 65,535 in 16-bit depth: about
/// 14 mm in a far cascade 200 m out, more than the margin and the default bias.
const DEPTH_STEPS_FLOOR: f32 = 1.5;

/// The plane of a receiver in the texels of a cascade: where the receiver's own point lies, in
/// texels from the map's corner, its depth there less `PLANE_MARGIN`, and how much its depth
/// changes per texel along each axis.
struct ReceiverPlane {
    at: vec2f,
    depth: f32,
    slope: vec2f,
}

/// A plane for receivers that face away from the light. Its depth lies below every depth that a
/// shadow map holds, which run from 0 to 1, so every texel compares with the receiver's own depth.
fn no_plane() -> ReceiverPlane {
    return ReceiverPlane(vec2f(0.0), -2.0, vec2f(0.0));
}

/// How far a receiver moves before its shadow lookup, relative to its position. `normal` is the
/// mesh's unit normal before a normal map bends it, `to_light` the unit direction toward the light,
/// `biases` the light's bias toward the light and normal bias in meters, and `cap` the most that
/// each may move: one texel for the sun's cascades, and no limit for a spot or point light, whose
/// tile's texels change nothing about the depth error that its surface has. Each bias keeps its
/// size in meters in every cascade, so it does not jump where one cascade gives way to the next.
/// `floor` is the least move toward the light, as a share of a texel, for a light with no receiver
/// plane: a surface that faces it straight on has no angle to scale, and the rounding of its depth
/// against its own stored depth needs a little room of its own. Then the move scales by the
/// surface's angle to the light: the normal bias by the angle's sine, and the bias toward the light
/// by its tangent, up to `MAX_SLOPE`. A surface that faces the light moves little, so a caster's
/// shadow starts where it stands on such a surface. One at a steep angle moves further, as its
/// depth changes faster across each texel.
fn bias_offset(
    normal: vec3f,
    to_light: vec3f,
    biases: vec2f,
    cap: vec2f,
    texel: f32,
    floor: f32,
) -> vec3f {
    let cosine = clamp(dot(normal, to_light), 0.0, 1.0);
    let sine = sqrt(1.0 - cosine * cosine);
    let slope = min(sine, MAX_SLOPE * cosine) / max(cosine, 1e-4);
    let capped = min(biases, cap);
    let toward = max(capped.x * slope, texel * floor);
    return to_light * toward + normal * (capped.y * sine);
}

/// The texels by which a receiver's own face clears the tile's stored copy of that face, beyond the
/// casters' move and the filter's reach. It covers the stored depths' rounding, and the fold
/// between two faces of a coarse mesh within the filter's reach.
const OWN_FACE_MARGIN: f32 = 1.0;

/// How far a receiver whose triangle faces away from a light moves before its lookup, relative to
/// its position. Casters draw their faces that point away from the light, so the shadow map holds
/// that triangle itself, moved toward the light by the casters' move. Such a receiver is the side
/// of a closed mesh that the light shines through, or the band at the edge of a smooth-shaded
/// mesh's light where its flat faces turn away from the light first. It moves along its triangle's
/// normal, turned toward the light, until it clears its own stored face over the whole filter. The
/// map stores depth along its view, so a face's stored depth rises toward the light across the
/// texels that the filter reads by the face's tilt across the map's image. A spot or point light's
/// face square to the light has that tilt too, away from the tile's center. The move covers that
/// rise over the filter's reach, the casters' move and a margin. `face_normal` is the triangle's
/// unit normal, facing away from the light, `texel` the map's texel at the point, `view_proj` the
/// map's matrix, perspective or orthographic, and `taps` the filter's square. A smooth normal
/// would give each flat face of a coarse mesh another share of the rise, so each face would come
/// out lit or shadowed in a cell of its own.
fn own_face_offset(
    face_normal: vec3f,
    to_light: vec3f,
    texel: f32,
    view_proj: mat4x4f,
    taps: f32,
) -> vec3f {
    let up = -face_normal;
    // The map's axes across its image, and its view's axis from the matrix's last row, which an
    // orthographic view leaves empty: its axis is the light's direction.
    let across = normalize(vec3f(view_proj[0].x, view_proj[1].x, view_proj[2].x));
    let down = normalize(vec3f(view_proj[0].y, view_proj[1].y, view_proj[2].y));
    let row = vec3f(view_proj[0].w, view_proj[1].w, view_proj[2].w);
    let perspective = dot(row, row) > 0.0;
    let axis_cosine = select(1.0, max(dot(normalize(row), -to_light), 0.0), perspective);
    let tilt = abs(dot(across, up)) + abs(dot(down, up));
    let cosine = clamp(dot(up, to_light), 0.0, 1.0);
    // The texels that the filter reads past the point along each axis: the comparison sampler's
    // 2 x 2 texels reach 1, the square of 3 reads 4 x 4 texels, and the square of 5 reads 6 x 6.
    let reach = select(0.5 * (taps + 1.0), 1.0, taps < 3.0);
    let texels = axis_cosine * (reach * tilt + CASTER_OFFSET_TEXELS * cosine) + OWN_FACE_MARGIN;
    return up * (texel * texels);
}

/// How far a receiver moves before its lookup in a shadow map: by the light's biases along the
/// mesh's own normal (`bias_offset`), or off its own stored face where its triangle faces away from
/// the light (`own_face_offset`). `face_normal` is the triangle's unit normal turned toward the
/// camera, and the other values are those of the two. A material that casts both faces passes its
/// triangle's normal turned toward the light, or zero, which keeps the biases: its shadow map holds
/// the face of its mesh that meets the light first, not the triangle that faces away.
fn receiver_offset(
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    biases: vec2f,
    cap: vec2f,
    texel: f32,
    floor: f32,
    view_proj: mat4x4f,
    taps: f32,
) -> vec3f {
    if dot(face_normal, to_light) < 0.0 {
        return own_face_offset(face_normal, to_light, texel, view_proj, taps);
    }
    return bias_offset(mesh_normal, to_light, biases, cap, texel, floor);
}

/// The least move toward the light of a point or spot light's receiver, as a share of a texel at
/// the receiver's distance from the light: its tiles have no receiver plane, so the depth rounding
/// that a surface faces a light with is its own. The sun's floor is its depth steps instead.
const LOCAL_BIAS_FLOOR: f32 = 0.5;

/// The plane of a receiver at `relative`, with unit normal `plane_normal` and unit direction `to_light`
/// toward the light, in the texels of a cascade whose matrix is `view_proj` and whose layers have
/// `size` texels on each side. The normal is the plane of the mesh's triangle, turned toward the
/// light: it is the geometry that the shadow map holds, so a normal map does not move the plane off
/// the triangle that casts the depth. The cascade's projection is orthographic: each row of the matrix's
/// upper 3 x 3 part is one of the light's axes, scaled. So the plane stays a plane in the map, and
/// the depth's change per texel comes straight from the normal in the light's axes: along each
/// axis, the normal's share there over its share toward the light, scaled by the rows' sizes. The
/// plane lies `PLANE_MARGIN` below the receiver, or `DEPTH_STEPS_FLOOR` steps of the cascades'
/// stored depth where those are longer.
fn receiver_plane(
    view_proj: mat4x4f,
    relative: vec3f,
    plane_normal: vec3f,
    to_light: vec3f,
    size: f32,
) -> ReceiverPlane {
    let cosine = dot(plane_normal, to_light);
    if cosine <= 0.0 {
        return no_plane();
    }
    // The normal in clip space's axes: each component is the normal's share along that axis, times
    // the row's size.
    let n = (view_proj * vec4f(plane_normal, 0.0)).xyz;
    if abs(n.z) < 1e-12 {
        return no_plane();
    }
    let row_x = vec3f(view_proj[0].x, view_proj[1].x, view_proj[2].x);
    let row_y = vec3f(view_proj[0].y, view_proj[1].y, view_proj[2].y);
    let row_z = vec3f(view_proj[0].z, view_proj[1].z, view_proj[2].z);
    var flip = vec2f(0.5, -0.5);
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    flip.y = 0.5;
#endif
    let clip = view_proj * vec4f(relative, 1.0);
    let at = (clip.xy * flip + 0.5) * size;
    // A surface nearly edge-on to the light rises steeply across each texel. It takes the steepest
    // slope that the filter follows, as a smaller rise only leaves more of the old comparison.
    let sine = sqrt(max(1.0 - cosine * cosine, 0.0));
    let steepness = min(1.0, MAX_PLANE_SLOPE * cosine / max(sine, 1e-4));
    let scales = vec2f(dot(row_x, row_x), dot(row_y, row_y)) * flip * size;
    let slope = -(dot(row_z, row_z) / n.z) * n.xy / scales * steepness;
    let margin = max(PLANE_MARGIN * dot(row_z, to_light), DEPTH_STEPS_FLOOR * shadows.cascades.kernel.w);
    return ReceiverPlane(at, clip.z - margin, slope);
}

#ifdef SUN_JOIN
/// The depths that four texels of layer `layer` of the cascades store, loaded one by one: the texel
/// at `first`, in whole texels from the map's corner, the next along x, the next along y and the
/// next along both. `size` is the texels on each side of a layer. Texels past the layer's edge read
/// the edge's own. A vertex shader reads the map this way on both GPU paths, because a gather is
/// a fragment shader operation.
fn sun_soft_loaded(first: vec2f, layer: u32, size: f32) -> vec4f {
    let last = vec2i(i32(size) - 1);
    let near = clamp(vec2i(first), vec2i(0), last);
    let far = clamp(vec2i(first) + 1, vec2i(0), last);
    return vec4f(
        textureLoad(shadow_map, near, layer, 0).r,
        textureLoad(shadow_map, vec2i(far.x, near.y), layer, 0).r,
        textureLoad(shadow_map, vec2i(near.x, far.y), layer, 0).r,
        textureLoad(shadow_map, far, layer, 0).r,
    );
}

/// The depths that four texels of layer `layer` of the cascades store: the texel at `first`, in whole
/// texels from the map's corner, the next along x, the next along y and the next along both.
/// `size` is the texels on each side of a layer. Texels past the layer's edge read the edge's own.
fn sun_soft_stored(first: vec2f, layer: u32, size: f32) -> vec4f {
#ifdef WEBGL2
    return sun_soft_loaded(first, layer, size);
#else
    // One read gives the four texels around the corner that they share: the next along y, the
    // next along both, the next along x, then the first.
    return textureGather(0, shadow_map, shadow_texels, (first + 1.0) / size, layer).wzxy;
#endif
}

#endif

/// Whether the receiver sees past each of four texels of layer `layer` of the cascades: 1 for a
/// texel that lies behind it, 0 for one that shadows it. `first` is the first texel's place, in
/// whole texels from the map's corner. The others are the next along x, the next along y and the
/// next along both, in that order. Each texel compares with the receiver's `plane` at the texel's
/// center, or with the receiver's own `depth` where that lies nearer the light. A caster such as a
/// pavement slab holds its own bottom face under its lit top. That face rises toward the light
/// across the texels as the top does, so it stays below the plane at every texel, and the top
/// stays lit however coarse the texels are. A caster on the plane or in front of it, such as a box
/// standing on it, shadows it, so the shadow meets the box's base. `size` is the texels on each
/// side of a layer.
fn sun_texels(first: vec2f, layer: u32, depth: f32, plane: ReceiverPlane, size: f32) -> vec4f {
    let slope = plane.slope;
    let at_first = plane.depth + dot(first + 0.5 - plane.at, slope);
    let reference = max(vec4f(depth), at_first + vec4f(0.0, slope.x, slope.y, slope.x + slope.y));
#ifdef WEBGL2
#ifdef SUN_JOIN
    return step(sun_soft_stored(first, layer, size), reference);
#else
    // A comparison at a texel's center tests that texel alone.
    let center = (first + 0.5) / size;
    let next = vec2f(1.0 / size, 0.0);
    return vec4f(
        textureSampleCompareLevel(shadow_map, shadow_sampler, center, layer, reference.x),
        textureSampleCompareLevel(shadow_map, shadow_sampler, center + next, layer, reference.y),
        textureSampleCompareLevel(shadow_map, shadow_sampler, center + next.yx, layer, reference.z),
        textureSampleCompareLevel(shadow_map, shadow_sampler, center + next.xx, layer, reference.w),
    );
#endif
#else
    // One read gives the four texels around the corner that they share: the next along y, the
    // next along both, the next along x, then the first.
    let stored = textureGather(0, shadow_map, shadow_texels, (first + 1.0) / size, layer).wzxy;
    return step(stored, reference);
#endif
}

/// The blend of the block of 2 x 2 texels from `first` on (`sun_texels`), with the weights `x` of
/// its two columns and `y` of its two rows.
fn sun_block(
    first: vec2f,
    x: vec2f,
    y: vec2f,
    layer: u32,
    depth: f32,
    plane: ReceiverPlane,
    size: f32,
) -> f32 {
    return dot(x.xyxy * y.xxyy, sun_texels(first, layer, depth, plane, size));
}

/// The share of the main directional light that reaches a receiver at `uv` in layer `layer` of the
/// cascades, blended over the filter's square of texels. `kernel` holds the texels on each side of
/// a layer and the filter's square. Each texel takes its share in the atlas's filter (`filtered`),
/// whose samples blend the texels in pairs. So the square of 3 texels weights 4 x 4 texels, the
/// square of 5 weights 6 x 6, and a smaller value the 2 x 2 around the point, as one sample of the
/// comparison sampler does. Each texel compares with `depth` and `plane` (`sun_texels`), four at a
/// time, so the squares of 3 and 5 take 4 and 9 reads, as many as the atlas's filter.
fn sun_filtered(kernel: vec4f, uv: vec2f, layer: u32, depth: f32, plane: ReceiverPlane) -> f32 {
    let size = kernel.x;
    let taps = kernel.z;
    // The texel corner nearest to the point, and the point's place from the center of the texel
    // before that corner, from 0 to 1 on each axis. That texel's place is `corner - 1`.
    let corner = floor(uv * size + 0.5);
    let s = uv * size + 0.5 - corner;
    let t = vec2f(1.0) - s;
    if taps < 3.0 {
        return sun_block(corner - 1.0, vec2f(t.x, s.x), vec2f(t.y, s.y), layer, depth, plane, size);
    }
    if taps < 5.0 {
        // Along each axis, the first block's texels weigh 1 - s and 2 - s, the second's 1 + s and
        // s, out of 4.
        let b = vec2f(2.0) - s;
        let c = vec2f(1.0) + s;
        let x0 = vec2f(t.x, b.x);
        let y0 = vec2f(t.y, b.y);
        let x1 = vec2f(c.x, s.x);
        let y1 = vec2f(c.y, s.y);
        let first = corner - 2.0;
        let sum = sun_block(first, x0, y0, layer, depth, plane, size)
            + sun_block(first + vec2f(2.0, 0.0), x1, y0, layer, depth, plane, size)
            + sun_block(first + vec2f(0.0, 2.0), x0, y1, layer, depth, plane, size)
            + sun_block(first + 2.0, x1, y1, layer, depth, plane, size);
        return sum / 16.0;
    }
    // Along each axis, the three blocks' texels weigh 1 - s and 3 - 2s, 4 - s and 3 + s, then
    // 1 + 2s and s, out of 12.
    let b = vec2f(3.0) - 2.0 * s;
    let c = vec2f(4.0) - s;
    let d = vec2f(3.0) + s;
    let e = vec2f(1.0) + 2.0 * s;
    let x0 = vec2f(t.x, b.x);
    let y0 = vec2f(t.y, b.y);
    let x1 = vec2f(c.x, d.x);
    let y1 = vec2f(c.y, d.y);
    let x2 = vec2f(e.x, s.x);
    let y2 = vec2f(e.y, s.y);
    let first = corner - 3.0;
    var sum = sun_block(first, x0, y0, layer, depth, plane, size);
    sum += sun_block(first + vec2f(2.0, 0.0), x1, y0, layer, depth, plane, size);
    sum += sun_block(first + vec2f(4.0, 0.0), x2, y0, layer, depth, plane, size);
    sum += sun_block(first + vec2f(0.0, 2.0), x0, y1, layer, depth, plane, size);
    sum += sun_block(first + vec2f(2.0, 2.0), x1, y1, layer, depth, plane, size);
    sum += sun_block(first + vec2f(4.0, 2.0), x2, y1, layer, depth, plane, size);
    sum += sun_block(first + vec2f(0.0, 4.0), x0, y2, layer, depth, plane, size);
    sum += sun_block(first + vec2f(2.0, 4.0), x1, y2, layer, depth, plane, size);
    sum += sun_block(first + vec2f(4.0, 4.0), x2, y2, layer, depth, plane, size);
    return sum / 144.0;
}

/// The main directional light's bias toward the light and its normal bias in cascade `cascade`, in
/// meters. The bias toward the light covers at least `DEPTH_STEPS_FLOOR` steps of the depth that
/// the cascade stores, which grow with the length of its box. The cascade's matrix gives the
/// change in depth over one meter along the light in its third row.
fn sun_biases(cascade: u32) -> vec2f {
    let row = vec3f(
        shadows.cascades.view_proj[cascade][0].z,
        shadows.cascades.view_proj[cascade][1].z,
        shadows.cascades.view_proj[cascade][2].z,
    );
    let least = DEPTH_STEPS_FLOOR * shadows.cascades.kernel.w / length(row);
    return vec2f(max(shadows.cascades.biases.x, least), shadows.cascades.biases.y);
}

/// How much of the main directional light reaches a point through the light's hero tile, or -1
/// where the hero's box does not reach the point, which the cascades then shadow. The box holds
/// the object's own shadow alone, so a point outside it in the light's view sees no caster of the
/// tile's. `face_normal` is the triangle's unit normal turned toward the camera
/// (`receiver_offset`).
fn sun_hero(relative: vec3f, mesh_normal: vec3f, face_normal: vec3f, to_light: vec3f) -> f32 {
    let params = shadows.hero.params;
    if params.w < 0.5 {
        return -1.0;
    }
    let view_proj = shadows.hero.view_proj;
    let taps = shadows.tiles.kernel.z;
    let texel = params.x;
    let offset = receiver_offset(
        mesh_normal,
        face_normal,
        to_light,
        params.yz,
        vec2f(texel),
        texel,
        0.0,
        view_proj,
        taps,
    );
    let clip = view_proj * vec4f(relative + offset, 1.0);
    if clip.z < 0.0 || clip.z > 1.0 || max(abs(clip.x), abs(clip.y)) > 1.0 {
        return -1.0;
    }
    var uv = clip.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    uv.y = 1.0 - uv.y;
#endif
    return filtered(shadows.tiles.kernel, uv, u32(params.w) - 1u, clip.z);
}

#ifdef SUN_JOIN
/// What the sky's clouds and the far hills do to the light that the objects let through at
/// `relative`: the share of it that the clouds leave, then what the hills' shadow adds, zero or less.
fn sun_soft_sky(relative: vec3f, to_light: vec3f) -> vec2f {
    var hills = 0.0;
    let weight = sun_soft_land_weight(relative);
    if weight > 0.0 {
        let far = land_shadow_visible(shadows.land, relative, to_light);
        hills = weight * shadows.cascades.biases.w * (far - 1.0);
    }
    return vec2f(sun_soft_clouds(relative), hills);
}
#endif

/// How much of the main directional light reaches a point: 1 in full light, 0 in full shadow,
/// mixed toward full light by the share of its shadow that the light draws.
fn sun_shadow(relative: vec3f, mesh_normal: vec3f, face_normal: vec3f, to_light: vec3f) -> f32 {
#ifdef SUN_JOIN
    // The clouds' shadows have a strength of their own, which the light's leaves alone. Per pixel
    // beyond the cascades, the height map's far shadow replaces the cascade's faded light, with the
    // light's own strength too.
    let shadow = mix(
        1.0,
        sun_shadow_unmixed(relative, mesh_normal, face_normal, to_light),
        shadows.cascades.biases.w,
    );
    let sky = sun_soft_sky(relative, to_light);
    return (shadow + sky.y) * sky.x;
#else
    return mix(
        1.0,
        sun_shadow_unmixed(relative, mesh_normal, face_normal, to_light),
        shadows.cascades.biases.w,
    );
#endif
}

/// The distance by which a receiver at `seen` picks its cascade, where `along` is its distance along
/// the camera's view. Behind a perspective camera it is the distance from the camera, which turning
/// the camera leaves alone, so its shadow stays the same as the view turns. Behind an orthographic
/// camera, whose cascades have texels of one size, it is the distance along the view.
fn sun_distance(seen: vec3f, along: f32) -> f32 {
    return mix(along, length(seen) * length(shadows.cascades.forward.xyz), shadows.cascades.biases.z);
}

/// The first of `count` cascades that holds the distance `distance`.
fn sun_first(distance: f32, count: u32) -> u32 {
    // This loop and the one in `sun_shadow_unmixed` run one pass per cascade at every pixel, and the
    // pixel's distance only chooses the passes that do work. Adreno 830's driver ran a loop the
    // wrong number of times when its pass count differed between the pixels of a work group, as the
    // fractal noise in null3d::noise found. The cascade count comes from the uniforms, so every
    // pixel of a draw runs the same passes. A fixed MAX_CASCADES passes slowed the scene pass on
    // Apple's GPUs, most of all at Low, whose light has fewer cascades than that. The cascades end
    // farther out one after another, so the cascade that holds the distance comes after each cascade
    // whose end the distance passed.
    var first = 0u;
    for (var k = 0u; k < count; k++) {
        if k + 1u < count && distance >= shadows.cascades.ends[k] {
            first = k + 1u;
        }
    }
    return first;
}

/// The clip position in cascade `cascade` of a receiver at `relative` for `sun_quick`: moved one of
/// the cascade's texels along its unit normal, and by the light's bias toward the light.
fn quick_clip(cascade: u32, relative: vec3f, mesh_normal: vec3f, to_light: vec3f) -> vec4f {
    let offset = mesh_normal * shadows.cascades.texels[cascade] + to_light * shadows.cascades.biases.x;
    return shadows.cascades.view_proj[cascade] * vec4f(relative + offset, 1.0);
}

/// The shadow lookup of the lowest quality tier, which a filter below 3 texels chooses: one read of
/// the four texels around the point, against the point's own depth. It fits no plane to the
/// receiver, blends no two cascades and reads no hero tile, so edges are harder, and a shadow starts
/// up to a texel away from its caster. On a slow GPU the full lookup takes most of a lit pixel's
/// time.
fn sun_quick(relative: vec3f, mesh_normal: vec3f, to_light: vec3f) -> f32 {
    let count = u32(shadows.cascades.forward.w);
    let seen = relative + shadows.cascades.origin.xyz;
    let along = dot(seen, shadows.cascades.forward.xyz);
    let end = shadows.cascades.ends[max(count, 1u) - 1u];
    if count == 0u || along >= end {
        return 1.0;
    }
    var cascade = sun_first(sun_distance(seen, along), count);
    var clip = quick_clip(cascade, relative, mesh_normal, to_light);
    if !sun_holds(clip) {
        cascade = min(cascade + 1u, count - 1u);
        clip = quick_clip(cascade, relative, mesh_normal, to_light);
        if !sun_holds(clip) {
            return 1.0;
        }
    }
    let uv = sun_uv(clip);
    let size = shadows.cascades.kernel.x;
#ifdef WEBGL2
#ifdef SUN_JOIN
    // The join binds the map as a plain texture and reads its texels directly.
    let corner = floor(uv * size + 0.5);
    let s = uv * size + 0.5 - corner;
    let t = vec2f(1.0) - s;
    let stored = sun_soft_stored(corner - 1.0, cascade, size);
    let lit = dot(vec4f(t.x, s.x, t.x, s.x) * vec4f(t.y, t.y, s.y, s.y), step(stored, vec4f(clip.z)));
#else
    let lit = textureSampleCompareLevel(shadow_map, shadow_sampler, uv, cascade, clip.z);
#endif
#else
    let corner = floor(uv * size + 0.5);
    let s = uv * size + 0.5 - corner;
    let t = vec2f(1.0) - s;
    let stored = textureGather(0, shadow_map, shadow_texels, corner / size, cascade).wzxy;
    let lit = dot(vec4f(t.x, s.x, t.x, s.x) * vec4f(t.y, t.y, s.y, s.y), step(stored, vec4f(clip.z)));
#endif
    return mix(lit, 1.0, smoothstep(end * (1.0 - FADE_SHARE), end, along));
}

/// The place in a cascade's layer of the clip position `clip`.
fn sun_uv(clip: vec4f) -> vec2f {
    var uv = clip.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    uv.y = 1.0 - uv.y;
#endif
    return uv;
}

/// The shadow lookup that `sun_shadow` mixes, with the light's own shadow strength left out.
/// `relative` is the point's position relative to the main camera: in another view, its position
/// relative to that view's camera plus the frame's `shadow_origin`. `mesh_normal` is the surface's
/// unit normal before a normal map bends it, which moves the point off its own surface before the
/// lookup, `face_normal` the unit normal of the triangle's plane turned toward the camera, or
/// toward the light for a material that casts both faces, and `to_light` the unit direction toward
/// the light. Where the triangle faces the light, each stored depth compares with its plane
/// (`sun_layer`). Where it faces away, the map holds the triangle itself, and the point moves off
/// it instead (`receiver_offset`).
#ifdef SUN_JOIN
fn sun_soft_fixed(relative: vec3f, mesh_normal: vec3f, face_normal: vec3f, to_light: vec3f) -> f32 {
#else
fn sun_shadow_unmixed(relative: vec3f, mesh_normal: vec3f, face_normal: vec3f, to_light: vec3f) -> f32 {
#endif
    if shadows.cascades.kernel.z < 3.0 {
        return sun_quick(relative, mesh_normal, to_light);
    }
    // The hero object draws its own shadow into a tile of the atlas, fitted tightly to it. A
    // receiver inside that box reads it before the cascades, whose texels are far coarser there.
    let hero = sun_hero(relative, mesh_normal, face_normal, to_light);
    if hero >= 0.0 {
        return hero;
    }
    let count = u32(shadows.cascades.forward.w);
    let seen = relative + shadows.cascades.origin.xyz;
    let along = dot(seen, shadows.cascades.forward.xyz);
    let end = shadows.cascades.ends[max(count, 1u) - 1u];
    if count == 0u || along >= end {
        return 1.0;
    }
    let distance = sun_distance(seen, along);
    let first = sun_first(distance, count);
    // A box that kept its place while the camera turned can miss the point; the next cascade's
    // box is larger.
    var cascade = MAX_CASCADES;
    var clip = vec4f(0.0);
    for (var k = 0u; k < count; k++) {
        if cascade == MAX_CASCADES && k >= first {
            let at = sun_clip(k, relative, mesh_normal, face_normal, to_light);
            if sun_holds(at) {
                cascade = k;
                clip = at;
            }
        }
    }
    if cascade == MAX_CASCADES {
        return 1.0;
    }
    var lit = sun_layer(cascade, clip, relative, face_normal, to_light);
    // In the band at the cascade's far end, the shadow fades linearly into the next cascade's, which
    // the next box holds there. Only the band's receivers read a second layer.
    let band = shadows.cascades.bands[cascade];
    if cascade == first && cascade + 1u < count && distance > band {
        let next = cascade + 1u;
        let at = sun_clip(next, relative, mesh_normal, face_normal, to_light);
        if sun_holds(at) {
            let weight = (distance - band) / max(shadows.cascades.ends[cascade] - band, 1e-6);
            lit = mix(lit, sun_layer(next, at, relative, face_normal, to_light), min(weight, 1.0));
        }
    }
    return mix(lit, 1.0, smoothstep(end * (1.0 - FADE_SHARE), end, along));
}

/// The clip position in cascade `cascade` of a receiver at `relative`, with the mesh's unit normal
/// `mesh_normal`, its triangle's unit normal `face_normal` turned toward the camera and unit
/// direction `to_light` toward the light, after `receiver_offset` at that cascade's texels moves
/// it.
fn sun_clip(
    cascade: u32,
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
) -> vec4f {
    let texel = shadows.cascades.texels[cascade];
    let view_proj = shadows.cascades.view_proj[cascade];
    let taps = shadows.cascades.kernel.z;
    let offset = receiver_offset(
        mesh_normal,
        face_normal,
        to_light,
        sun_biases(cascade),
        vec2f(texel),
        texel,
        0.0,
        view_proj,
        taps,
    );
    return view_proj * vec4f(relative + offset, 1.0);
}

/// True when a cascade's box holds the clip position `clip`, with the texels that the filter reads
/// beyond the point, up to three, inside its layer.
fn sun_holds(clip: vec4f) -> bool {
    let inside = 1.0 - 6.0 * shadows.cascades.kernel.y;
    return !any(abs(clip.xy) > vec2f(inside));
}

#ifdef OBJECT_PARTS
/// The tint that the main directional light takes in its shadow at the receiver, in the cascade or
/// hero tile that shadows it.
fn sun_tint(relative: vec3f, mesh_normal: vec3f, face_normal: vec3f, to_light: vec3f) -> vec3f {
    let hero = shadows.hero.params;
    // The lowest tier's lookup (`sun_quick`) reads no hero tile, so its tint comes from the cascades.
    if hero.w >= 0.5 && shadows.cascades.kernel.z >= 3.0 {
        let view_proj = shadows.hero.view_proj;
        let offset = receiver_offset(
            mesh_normal,
            face_normal,
            to_light,
            hero.yz,
            vec2f(hero.x),
            hero.x,
            0.0,
            view_proj,
            shadows.tiles.kernel.z,
        );
        let clip = view_proj * vec4f(relative + offset, 1.0);
        if clip.z >= 0.0 && clip.z <= 1.0 && max(abs(clip.x), abs(clip.y)) <= 1.0 {
            return tint_at(sun_uv(clip), tint_tile_layer(u32(hero.w) - 1u));
        }
    }
    let count = u32(shadows.cascades.forward.w);
    let seen = relative + shadows.cascades.origin.xyz;
    let along = dot(seen, shadows.cascades.forward.xyz);
    if count == 0u || along >= shadows.cascades.ends[max(count, 1u) - 1u] {
        return vec3f(0.0);
    }
    let distance = sun_distance(seen, along);
    let first = sun_first(distance, count);
    var cascade = MAX_CASCADES;
    var clip = vec4f(0.0);
    for (var k = 0u; k < count; k++) {
        if cascade == MAX_CASCADES && k >= first {
            let at = sun_clip(k, relative, mesh_normal, face_normal, to_light);
            if sun_holds(at) {
                cascade = k;
                clip = at;
            }
        }
    }
    if cascade == MAX_CASCADES {
        return vec3f(0.0);
    }
    var tint = tint_at(sun_uv(clip), cascade);
    let band = shadows.cascades.bands[cascade];
    if cascade == first && cascade + 1u < count && distance > band {
        let next = cascade + 1u;
        let at = sun_clip(next, relative, mesh_normal, face_normal, to_light);
        if sun_holds(at) {
            let weight = min((distance - band) / max(shadows.cascades.ends[cascade] - band, 1e-6), 1.0);
            tint = mix(tint, tint_at(sun_uv(at), next), weight);
        }
    }
    return tint;
}

/// What the sky's clouds and the far hills do to the light that the objects let through: the share
/// that the clouds leave, then what the hills' shadow adds, zero or less. This build has neither, and
/// the join of the soft edges puts `sun_soft_sky` in this function's place.
fn sun_tint_sky(relative: vec3f, to_light: vec3f) -> vec2f {
    return vec2f(1.0, 0.0);
}
#endif

/// The main directional light's shadow color at a receiver: its visibility with the transmitted
/// color of whatever casts the shadow blended in. The tint fills the light that objects hide alone,
/// and the clouds and the far hills then shade both, so glass under a cloud passes no more light
/// than the cloud does. It is a part of the shaders (null3d::object_parts): until a scene has a
/// caster that lets colored light through, it gives the visibility alone. A surface whose
/// `tint_shadow` is false takes no color.
fn sun_shadow_factor(
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    tint_shadow: bool,
) -> vec3f {
#ifdef OBJECT_PARTS
    if !tint_shadow || !shadow_tint_active() {
        return vec3f(sun_shadow(relative, mesh_normal, face_normal, to_light));
    }
    let lit = mix(
        1.0,
        sun_shadow_unmixed(relative, mesh_normal, face_normal, to_light),
        shadows.cascades.biases.w,
    );
    let sky = sun_tint_sky(relative, to_light);
    return (tinted_light(lit, sun_tint(relative, mesh_normal, face_normal, to_light)) + sky.y) * sky.x;
#else
    return vec3f(sun_shadow(relative, mesh_normal, face_normal, to_light));
#endif
}

/// The main directional light's shadow color, as `sun_shadow_factor` gives it, in the builds whose
/// passes bind the map of the colored shadows. A surface that lets light through holds the opaque
/// copy at that map's binding, and one with a parallax map keeps the plain visibility too.
fn sun_shadow_color(
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    tint_shadow: bool,
) -> vec3f {
#ifdef SHADOW_TINT
#ifndef TRANSMISSION
#ifndef PARALLAX
    return sun_shadow_factor(relative, mesh_normal, face_normal, to_light, tint_shadow);
#else
    return vec3f(sun_shadow(relative, mesh_normal, face_normal, to_light));
#endif
#else
    return vec3f(sun_shadow(relative, mesh_normal, face_normal, to_light));
#endif
#else
    return vec3f(sun_shadow(relative, mesh_normal, face_normal, to_light));
#endif
}

/// How much of the main directional light reaches a receiver through cascade `cascade`, where the
/// receiver lies at `clip` in the cascade's clip space (`sun_clip`), blended over the filter's
/// square of texels. `face_normal` is the unit normal of the receiver's triangle, turned toward
/// the camera. Where the triangle faces the light, the filter compares each stored depth with its
/// plane. Where it faces away, `sun_clip` moved the point off the triangle's own stored face, and
/// each stored depth compares with the point's own depth.
fn sun_layer(
    cascade: u32,
    clip: vec4f,
    relative: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
) -> f32 {
    let uv = sun_uv(clip);
    var plane = no_plane();
    if dot(face_normal, to_light) >= 0.0 {
        let m = shadows.cascades.view_proj[cascade];
        plane = receiver_plane(m, relative, face_normal, to_light, shadows.cascades.kernel.x);
    }
    return sun_filtered(shadows.cascades.kernel, uv, cascade, clip.z, plane);
}

#ifdef SUN_JOIN
/// The depths that four texels of the atlas's layer `layer` store: the texel at `first`, in whole
/// texels from the tile's corner, the next along x, the next along y and the next along both.
/// `size` is the texels on each side of a tile. Texels past the tile's edge read the edge's own.
fn tile_stored(first: vec2f, layer: u32, size: f32) -> vec4f {
#ifdef WEBGL2
    let last = vec2i(i32(size) - 1);
    let near = clamp(vec2i(first), vec2i(0), last);
    let far = clamp(vec2i(first) + 1, vec2i(0), last);
    return vec4f(
        textureLoad(shadow_atlas, near, layer, 0).x,
        textureLoad(shadow_atlas, vec2i(far.x, near.y), layer, 0).x,
        textureLoad(shadow_atlas, vec2i(near.x, far.y), layer, 0).x,
        textureLoad(shadow_atlas, far, layer, 0).x,
    );
#else
    return textureGather(0, shadow_atlas, shadow_texels, (first + 1.0) / size, layer).wzxy;
#endif
}

/// The share of the light that reaches a point at `uv` in a tile of `size` texels, comparing the
/// four texels around it at depth `depth` with linear weights: the comparison sampler's blend,
/// read from the atlas's floats.
fn tile_lit(uv: vec2f, layer: u32, depth: f32, size: f32) -> f32 {
    let at = uv * size - 0.5;
    let first = floor(at);
    let s = at - first;
    let part = vec4f(
        (1.0 - s.x) * (1.0 - s.y),
        s.x * (1.0 - s.y),
        (1.0 - s.x) * s.y,
        s.x * s.y,
    );
    return dot(part, step(tile_stored(first, layer, size), vec4f(depth)));
}

/// The blend of the block of 2 x 2 texels from `first` on (`tile_stored`), with the weights `x` of
/// its two columns and `y` of its two rows.
fn tile_block(first: vec2f, x: vec2f, y: vec2f, layer: u32, depth: f32, size: f32) -> f32 {
    let stored = tile_stored(first, layer, size);
    return dot(x.xyxy * y.xxyy, step(stored, vec4f(depth)));
}
#else ifdef WEBGL2
/// The blend of the block of 2 x 2 texels from `first` on, with the weights `x` of its two columns
/// and `y` of its two rows. One read of the comparison sampler blends the four, at the place between
/// their centers where its own weights stand in the same ratio.
fn tile_block(first: vec2f, x: vec2f, y: vec2f, layer: u32, depth: f32, size: f32) -> f32 {
    let weight = vec2f(x.x + x.y, y.x + y.y);
    let at = (first + 0.5 + vec2f(x.y, y.y) / weight) / size;
    let lit = textureSampleCompareLevel(shadow_atlas, shadow_sampler, at, layer, depth);
    return weight.x * weight.y * lit;
}
#else
/// The blend of the block of 2 x 2 texels from `first` on, with the weights `x` of its two columns
/// and `y` of its two rows. One read gathers the four stored depths, and each compares on its own.
fn tile_block(first: vec2f, x: vec2f, y: vec2f, layer: u32, depth: f32, size: f32) -> f32 {
    let stored = textureGather(0, shadow_atlas, shadow_texels, (first + 1.0) / size, layer).wzxy;
    return dot(x.xyxy * y.xxyy, step(stored, vec4f(depth)));
}
#endif

/// The comparison of `depth` with layer `layer` of the shadow atlas around `uv`, blended over the
/// filter's square of texels with even weights. `kernel` holds the texels on each side of a layer,
/// the size of one texel and the filter's square. A square of 3 texels takes 4 blocks of 2 x 2
/// (`tile_block`) and a square of 5 takes 9, whose weights give each texel of the square its share
/// (Ignacio Castaño's filter for The Witness).
fn filtered(kernel: vec4f, uv: vec2f, layer: u32, depth: f32) -> f32 {
    let size = kernel.x;
    let taps = kernel.z;
    let corner = floor(uv * size + 0.5);
    let s = uv * size + 0.5 - corner;
    let t = vec2f(1.0) - s;
    if taps < 3.0 {
        return tile_block(corner - 1.0, vec2f(t.x, s.x), vec2f(t.y, s.y), layer, depth, size);
    }
    if taps < 5.0 {
        let b = vec2f(2.0) - s;
        let c = vec2f(1.0) + s;
        let x0 = vec2f(t.x, b.x);
        let y0 = vec2f(t.y, b.y);
        let x1 = vec2f(c.x, s.x);
        let y1 = vec2f(c.y, s.y);
        let first = corner - 2.0;
        let sum = tile_block(first, x0, y0, layer, depth, size)
            + tile_block(first + vec2f(2.0, 0.0), x1, y0, layer, depth, size)
            + tile_block(first + vec2f(0.0, 2.0), x0, y1, layer, depth, size)
            + tile_block(first + 2.0, x1, y1, layer, depth, size);
        return sum / 16.0;
    }
    let b = vec2f(3.0) - 2.0 * s;
    let c = vec2f(4.0) - s;
    let d = vec2f(3.0) + s;
    let e = vec2f(1.0) + 2.0 * s;
    let x0 = vec2f(t.x, b.x);
    let y0 = vec2f(t.y, b.y);
    let x1 = vec2f(c.x, d.x);
    let y1 = vec2f(c.y, d.y);
    let x2 = vec2f(e.x, s.x);
    let y2 = vec2f(e.y, s.y);
    let first = corner - 3.0;
    var sum = tile_block(first, x0, y0, layer, depth, size);
    sum += tile_block(first + vec2f(2.0, 0.0), x1, y0, layer, depth, size);
    sum += tile_block(first + vec2f(4.0, 0.0), x2, y0, layer, depth, size);
    sum += tile_block(first + vec2f(0.0, 2.0), x0, y1, layer, depth, size);
    sum += tile_block(first + vec2f(2.0, 2.0), x1, y1, layer, depth, size);
    sum += tile_block(first + vec2f(4.0, 2.0), x2, y1, layer, depth, size);
    sum += tile_block(first + vec2f(0.0, 4.0), x0, y2, layer, depth, size);
    sum += tile_block(first + vec2f(2.0, 4.0), x1, y2, layer, depth, size);
    sum += tile_block(first + vec2f(4.0, 4.0), x2, y2, layer, depth, size);
    return sum / 144.0;
}

/// The face of a point light's cube that a direction from the light points through, in the order
/// of its tiles: +x, -x, +y, -y, +z, -z.
fn cube_face(direction: vec3f) -> u32 {
    let size = abs(direction);
    if size.x >= size.y && size.x >= size.z {
        return select(1u, 0u, direction.x > 0.0);
    }
    if size.y >= size.z {
        return select(3u, 2u, direction.y > 0.0);
    }
    return select(5u, 4u, direction.z > 0.0);
}

/// How much of a point or spot light reaches a point: 1 in full light, 0 in full shadow, mixed
/// toward full light by the share of its shadow that the light draws. `first`
/// is the light's first tile. `relative` is the point's position relative to the main camera, as
/// `sun_shadow` takes it, `mesh_normal` the surface's unit normal before a normal map bends it,
/// which moves the sample off its own surface, `face_normal` the unit normal of the mesh's
/// triangle, turned toward the camera, or zero for a material that casts both faces, `to_light`
/// the unit direction toward the light, and `gap` the distance to it.
/// The light's biases are in meters, up to one texel of the tile at the point's distance from the
/// light (`bias_offset`). A triangle that faces away from the light moves off its own stored face
/// instead (`own_face_offset`). A point outside its tile's view is lit.
fn light_shadow(
    first: u32,
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    gap: f32,
) -> f32 {
    let params = shadows.tiles.params[first];
    let texel = params.x * gap;
    let point_light = params.w > 1.5;
    // A point light's tile is the face of its cube that the direction from the light points
    // through.
    var tile = first + select(0u, cube_face(-to_light), point_light);
    let moved =
        relative
        + receiver_offset(
            mesh_normal,
            face_normal,
            to_light,
            params.yz,
            vec2f(1e9),
            texel,
            LOCAL_BIAS_FLOOR,
            shadows.tiles.view_proj[tile],
            shadows.tiles.kernel.z,
        );
    if point_light {
        tile = first + cube_face(moved - (relative + to_light * gap));
    }
    let clip = shadows.tiles.view_proj[tile] * vec4f(moved, 1.0);
    if clip.w <= 0.0 {
        return 1.0;
    }
    let ndc = clip.xyz / clip.w;
    if abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0 {
        return 1.0;
    }
    var uv = ndc.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    uv.y = 1.0 - uv.y;
#endif
    // The light's shadow strength rides in the fourth value's half step past its tile count.
    let intensity = (params.w - floor(params.w)) * 2.0;
#ifdef SUN_JOIN
    let angular = lamp_soft_angular(first);
    if angular > 0.0 && shadows.tiles.kernel.w >= 1.0 {
        // A material that casts both faces passes no triangle normal, so its plane takes the
        // mesh's normal instead.
        let plane_normal = select(mesh_normal, face_normal, dot(face_normal, face_normal) > 1e-6);
        return mix(
            1.0,
            lamp_soft_shadow(
                tile,
                relative,
                clip,
                ndc.z,
                uv,
                params,
                plane_normal,
                to_light,
                angular,
                gap,
            ),
            intensity,
        );
    }
#endif
    return mix(1.0, filtered(shadows.tiles.kernel, uv, tile, ndc.z), intensity);
}

#ifdef OBJECT_PARTS
/// The tint that a point or spot light takes in its shadow at the receiver, in the tile that
/// shadows it.
fn light_tint(
    first: u32,
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    gap: f32,
) -> vec3f {
    let params = shadows.tiles.params[first];
    let texel = params.x * gap;
    let point_light = params.w > 1.5;
    var tile = first + select(0u, cube_face(-to_light), point_light);
    let moved =
        relative
        + receiver_offset(
            mesh_normal,
            face_normal,
            to_light,
            params.yz,
            vec2f(1e9),
            texel,
            LOCAL_BIAS_FLOOR,
            shadows.tiles.view_proj[tile],
            shadows.tiles.kernel.z,
        );
    if point_light {
        tile = first + cube_face(moved - (relative + to_light * gap));
    }
    let clip = shadows.tiles.view_proj[tile] * vec4f(moved, 1.0);
    if clip.w <= 0.0 {
        return vec3f(0.0);
    }
    let ndc = clip.xyz / clip.w;
    if abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0 {
        return vec3f(0.0);
    }
    var uv = ndc.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
    uv.y = 1.0 - uv.y;
#endif
    return tint_at(uv, tint_tile_layer(tile));
}

#endif

/// A point or spot light's shadow color at a receiver: its visibility with the transmitted color
/// of whatever casts the shadow blended in. It is a part, as `sun_shadow_factor` is.
fn light_shadow_factor(
    first: u32,
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    gap: f32,
    tint_shadow: bool,
) -> vec3f {
    let lit = light_shadow(first, relative, mesh_normal, face_normal, to_light, gap);
#ifdef OBJECT_PARTS
    if tint_shadow && shadow_tint_active() {
        return tinted_light(lit, light_tint(first, relative, mesh_normal, face_normal, to_light, gap));
    }
#endif
    return vec3f(lit);
}

/// A point or spot light's shadow color, as `light_shadow_factor` gives it, in the builds that
/// `sun_shadow_color` names.
fn light_shadow_color(
    first: u32,
    relative: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_light: vec3f,
    gap: f32,
    tint_shadow: bool,
) -> vec3f {
#ifdef SHADOW_TINT
#ifndef TRANSMISSION
#ifndef PARALLAX
    return light_shadow_factor(first, relative, mesh_normal, face_normal, to_light, gap, tint_shadow);
#else
    return vec3f(light_shadow(first, relative, mesh_normal, face_normal, to_light, gap));
#endif
#else
    return vec3f(light_shadow(first, relative, mesh_normal, face_normal, to_light, gap));
#endif
#else
    return vec3f(light_shadow(first, relative, mesh_normal, face_normal, to_light, gap));
#endif
}

#ifdef SUN_JOIN
/// The taps of the wide disc that searches for the casters of a soft lamp shadow: twelve places
/// spread evenly over the search disc.
const LAMP_SOFT_SEARCH_TAPS: u32 = 12u;
/// The near taps of a soft lamp shadow's blocker search, on a ring around the receiver at
/// `LAMP_SOFT_LEAST_TEXELS`: they cover the hole at the center of the wide disc, so a narrow
/// caster over the receiver meets a tap.
const LAMP_SOFT_NEAR_TAPS: u32 = 4u;
/// The least gap, in meters, that a blocker in a soft lamp shadow counts: one that touches the
/// receiver does not make its edge wider than a texel.
const LAMP_SOFT_LEAST_GAP: f32 = 0.01;
/// The most meters of gap between a soft lamp's caster and receiver that widen an edge.
const LAMP_SOFT_GAP: f32 = 20.0;
/// The widest radius of a soft lamp's edge, in meters.
const LAMP_SOFT_RADIUS: f32 = 0.5;
/// The smallest radius of a soft lamp's disc, in texels of the tile.
const LAMP_SOFT_LEAST_TEXELS: f32 = 1.7;
/// The steepest that a soft lamp receiver's plane rises toward the light, as the tangent of its
/// angle to the tile's view: a steeper surface takes this slope.
const LAMP_SOFT_PLANE_SLOPE: f32 = 10.0;
/// How far, in meters, a soft lamp receiver's plane lies toward the light of the surface, which
/// covers the rounding of the stored depths.
const LAMP_SOFT_PLANE_MARGIN: f32 = 0.01;
/// The most that a caster's back face moves toward the light, in meters (`CASTER_OFFSET_MAX`),
/// which the margin of a receiver's plane also covers where the receiver casts both faces.
const LAMP_SOFT_CASTER_MARGIN: f32 = 0.05;

/// The angular size of the light that tile `tile` belongs to, from the packed angular values.
fn lamp_soft_angular(tile: u32) -> f32 {
    let group = shadows.angular[tile >> 2u];
    let lane = tile & 3u;
    return select(
        select(select(group.w, group.z, lane == 2u), group.y, lane == 1u),
        group.x,
        lane == 0u,
    );
}

/// The perspective projection's constants for the depth of a tile: the change of clip depth per
/// unit of view depth, and its value at the far plane times that change. These recover the distance
/// along the tile's view axis from a stored reversed depth, `m14 / (depth + m10)`.
fn lamp_soft_projection(tile: u32) -> vec2f {
    let m = shadows.tiles.view_proj[tile];
    let row_z = vec3f(m[0].z, m[1].z, m[2].z);
    let row_w = vec3f(m[0].w, m[1].w, m[2].w);
    let m10 = -dot(row_z, row_w) / max(dot(row_w, row_w), 1e-20);
    let m14 = m[3].z + m10 * m[3].w;
    return vec2f(m10, m14);
}

/// The distance along the tile's view axis from its light to the surface at stored depth `depth`.
fn lamp_soft_axis(depth: f32, projection: vec2f) -> f32 {
    return projection.y / max(depth + projection.x, 1e-6);
}

/// The next direction of a soft lamp's disc after `turn`, a golden angle on.
fn lamp_soft_turn(turn: vec2f) -> vec2f {
    return vec2f(
        turn.x * -0.737368878 - turn.y * 0.675490294,
        turn.x * 0.675490294 + turn.y * -0.737368878,
    );
}

/// The plane of a soft lamp receiver in the texels of a tile: where the receiver lies, in texels
/// from the tile's corner, its distance along the tile's view axis there less a margin toward the
/// light, and how that distance changes per texel along each axis.
struct LampSoftPlane {
    at: vec2f,
    axis: f32,
    slope: vec2f,
}

/// The distance along the tile's view axis at the texel center `center` on a receiver's plane.
fn lamp_soft_plane_axis(plane: LampSoftPlane, center: vec2f) -> f32 {
    return plane.axis + dot(center - plane.at, plane.slope);
}

/// The plane of a soft lamp receiver (`LampSoftPlane`) in tile `tile`: through the receiver's
/// point `relative` before the light's biases move it, with unit normal `normal`, less a margin
/// toward the light, its distance along the tile's view axis changing as the surface tilts across
/// the tile. `to_light` is the unit direction toward the light, `gap` its distance from the
/// receiver, `texel_per_meter` the light's tile value and `size` the texels on each side of the
/// tile. Each row of the tile's perspective matrix gives one clip coordinate of a step along the
/// surface; requiring the step to lie in the surface's plane and solving for the change of the
/// axis distance against the change of the clip x and y coordinates gives the slopes. A surface
/// nearly edge-on to the view stops at `LAMP_SOFT_PLANE_SLOPE`. A plane that cannot be formed
/// lies beyond every depth, so every comparison keeps the receiver's own depth.
fn lamp_soft_plane(
    tile: u32,
    relative: vec3f,
    normal: vec3f,
    to_light: vec3f,
    gap: f32,
    texel_per_meter: f32,
    size: f32,
) -> LampSoftPlane {
    let m = shadows.tiles.view_proj[tile];
    let clip = m * vec4f(relative, 1.0);
    let q = clip.xy / max(clip.w, 1e-4);
    if clip.w <= 1e-4 || abs(q.x) > 1.25 || abs(q.y) > 1.25 || dot(normal, normal) < 1e-12 {
        return LampSoftPlane(vec2f(0.0), 1e30, vec2f(0.0));
    }
    let row_x = vec3f(m[0].x, m[1].x, m[2].x);
    let row_y = vec3f(m[0].y, m[1].y, m[2].y);
    let row_w = vec3f(m[0].w, m[1].w, m[2].w);
    var flip = vec2f(0.5, -0.5);
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    flip.y = 0.5;
#endif
    let at = (q * flip + 0.5) * size;
    let texel = texel_per_meter * gap;
    let margin = (LAMP_SOFT_PLANE_MARGIN + min(texel, LAMP_SOFT_CASTER_MARGIN)) * abs(dot(row_w, to_light));
    // Along a step `step` that lies in the surface (dot(normal, step) = 0), the clip x and y
    // coordinates change by `(a_x . step) / w` and `(a_y . step) / w`, and the axis distance
    // `w` by `row_w . step`. Solving `w row_w = t_x a_x + t_y a_y + mu normal` gives the axis
    // distance's change per unit of clip x and y.
    let a_x = row_x - q.x * row_w;
    let a_y = row_y - q.y * row_w;
    let b = clip.w * row_w;
    let det = dot(a_x, cross(a_y, normal));
    if abs(det) < 1e-12 {
        return LampSoftPlane(at, clip.w - margin, vec2f(0.0));
    }
    var slope = vec2f(
        dot(b, cross(a_y, normal)) / (det * flip.x * size),
        dot(a_x, cross(b, normal)) / (det * flip.y * size),
    );
    let rate = length(slope) / max(texel, 1e-6);
    slope *= min(1.0, LAMP_SOFT_PLANE_SLOPE / max(rate, 1e-6));
    return LampSoftPlane(at, clip.w - margin, slope);
}

/// The search's counts for the texel that holds stored depth `stored`: the root of the blocker's
/// gap to the receiver and one over that root where the texel lies closer to the light than the
/// receiver's reference distance by more than `least_axis`, and zero otherwise. `projection` gives
/// the tile's distance along its view axis from a stored depth (`lamp_soft_projection`), and
/// `ratio` is the receiver's gap over its axis distance, which turns a distance along the axis
/// into meters.
fn lamp_soft_blocker(
    stored: f32,
    projection: vec2f,
    reference: f32,
    least_axis: f32,
    ratio: f32,
) -> vec2f {
    let away = reference - lamp_soft_axis(stored, projection);
    if away <= least_axis {
        return vec2f(0.0);
    }
    let gap = away * max(ratio, 1e-4);
    let root = sqrt(max(gap, LAMP_SOFT_LEAST_GAP));
    return vec2f(root, 1.0 / root);
}

/// The share of a soft lamp's light that reaches a point at `uv` in tile `tile` of `size` texels,
/// with `depth` the receiver's biased depth and `plane` its receiver plane: the four texels around
/// the point compare with the receiver plane's depth at each texel's center, or with the receiver's
/// own depth where that lies nearer the light, with linear weights, as the sun's filter compares
/// its cascade's texels (`sun_texels`). `projection` is the tile's (`lamp_soft_projection`).
fn lamp_soft_lit(
    uv: vec2f,
    tile: u32,
    depth: f32,
    plane: LampSoftPlane,
    projection: vec2f,
    size: f32,
) -> f32 {
    let at = uv * size - 0.5;
    let first = floor(at);
    let s = at - first;
    let part = vec4f(
        (1.0 - s.x) * (1.0 - s.y),
        s.x * (1.0 - s.y),
        (1.0 - s.x) * s.y,
        s.x * s.y,
    );
    let stored = tile_stored(first, tile, size);
    let last = vec2f(size - 1.0);
    let near = clamp(first, vec2f(0.0), last);
    let far = clamp(first + 1.0, vec2f(0.0), last);
    let half = vec2f(0.5);
    let a0 = max(lamp_soft_plane_axis(plane, near + half), 1e-6);
    let a1 = max(lamp_soft_plane_axis(plane, vec2f(far.x, near.y) + half), 1e-6);
    let a2 = max(lamp_soft_plane_axis(plane, vec2f(near.x, far.y) + half), 1e-6);
    let a3 = max(lamp_soft_plane_axis(plane, far + half), 1e-6);
    let references = max(
        vec4f(depth),
        vec4f(
            projection.y / a0 - projection.x,
            projection.y / a1 - projection.x,
            projection.y / a2 - projection.x,
            projection.y / a3 - projection.x,
        ),
    );
    return dot(part, step(stored, references));
}

/// How much of a point or spot light reaches a receiver at `clip` through the tile `tile` of the
/// shadow atlas, with a soft edge whose radius follows the gap to the casters. `relative` is the
/// receiver's point relative to the camera before the light's biases move it, `depth` its biased
/// depth at `uv`, `params` the light's tile values, `normal` the unit normal of the receiver's
/// surface, `to_light` the unit direction toward the light, `angular` the light's angular size in
/// radians, and `gap` its distance from the light in meters. One texel at the receiver's own place
/// and four on a ring around it, then a wide disc of `LAMP_SOFT_SEARCH_TAPS` loads, find the mean
/// gap of the blockers against the receiver's plane; the golden-angle disc of
/// `shadows.tiles.kernel.w` taps blends the edge against that plane; and the width stops at the
/// tile's taps and the edge's cap.
fn lamp_soft_shadow(
    tile: u32,
    relative: vec3f,
    clip: vec4f,
    depth: f32,
    uv: vec2f,
    params: vec4f,
    normal: vec3f,
    to_light: vec3f,
    angular: f32,
    gap: f32,
) -> f32 {
    let kernel = shadows.tiles.kernel;
    let size = kernel.x;
    let texel_uv = kernel.y;
    let taps = u32(kernel.w);
    let slope = tan(angular * 0.5);
    let axis = max(clip.w, 1e-4);
    let texel = max(params.x * axis, 1e-6);
    let ratio = gap / axis;
    let projection = lamp_soft_projection(tile);
    let plane = lamp_soft_plane(tile, relative, normal, to_light, gap, params.x, size);
    let reach_texels = max(slope / max(params.x, 1e-6), LAMP_SOFT_LEAST_TEXELS);
    let search_texels = min(reach_texels, 0.5 * f32(taps));
    let least_axis = LAMP_SOFT_LEAST_GAP / max(ratio, 1e-4);
    let at = uv * size;
    let last = vec2f(size - 1.0);
    var gaps = 0.0;
    var hidden = 0.0;
    // One texel at the receiver's own place: a narrow caster over the receiver is stored there.
    let center = clamp(floor(at), vec2f(0.0), last);
    let center_stored = textureLoad(shadow_atlas, vec2i(center), tile, 0).x;
    let center_reference = min(axis, lamp_soft_plane_axis(plane, center + vec2f(0.5)));
    let center_found = lamp_soft_blocker(center_stored, projection, center_reference, least_axis, ratio);
    gaps += center_found.x;
    hidden += center_found.y;
    // Four texels on a ring at the filter's own reach, at the corners of its square.
    let ring = LAMP_SOFT_LEAST_TEXELS * vec2f(0.70710678, -0.70710678);
    var side = vec2f(1.0, 1.0);
    for (var k = 0u; k < LAMP_SOFT_NEAR_TAPS; k++) {
        let place = clamp(floor(at + side * ring), vec2f(0.0), last);
        side = vec2f(side.y, -side.x);
        let stored = textureLoad(shadow_atlas, vec2i(place), tile, 0).x;
        let reference = min(axis, lamp_soft_plane_axis(plane, place + vec2f(0.5)));
        let found = lamp_soft_blocker(stored, projection, reference, least_axis, ratio);
        gaps += found.x;
        hidden += found.y;
    }
    // The wide disc: places spread evenly over its area, so a far caster is met wherever it lies.
    var turn = vec2f(1.0, 0.0);
    for (var k = 0u; k < LAMP_SOFT_SEARCH_TAPS; k++) {
        let out = sqrt((f32(k) + 0.5) / f32(LAMP_SOFT_SEARCH_TAPS));
        let place = clamp(floor(at + turn * (out * search_texels)), vec2f(0.0), last);
        turn = lamp_soft_turn(turn);
        let stored = textureLoad(shadow_atlas, vec2i(place), tile, 0).x;
        let reference = min(axis, lamp_soft_plane_axis(plane, place + vec2f(0.5)));
        let found = lamp_soft_blocker(stored, projection, reference, least_axis, ratio);
        gaps += found.x;
        hidden += found.y;
    }
    if hidden < 1e-4 {
        return 1.0;
    }
    let mean_gap = gaps / hidden;
    let widest = min(min(LAMP_SOFT_RADIUS, slope * LAMP_SOFT_GAP), 0.5 * f32(taps) * texel);
    let radius = clamp(slope * mean_gap, 0.0, widest);
    let radius_texels = clamp(radius / texel, LAMP_SOFT_LEAST_TEXELS, 0.5 * f32(taps));
    let radius_uv = radius_texels * texel_uv;
    let low = vec2f(texel_uv * 0.5);
    let high = vec2f(1.0 - texel_uv * 0.5);
    var sum = 0.0;
    var ring_turn = vec2f(1.0, 0.0);
    for (var k = 0u; k < taps; k++) {
        let out = sqrt((f32(k) + 0.5) / f32(taps));
        let place = clamp(uv + ring_turn * (out * radius_uv), low, high);
        ring_turn = lamp_soft_turn(ring_turn);
        sum += lamp_soft_lit(place, tile, depth, plane, projection, size);
    }
    return sum / f32(taps);
}

/// The lookup that `sun_shadow` mixes, in the shaders of a scene whose sun has an angular size: the
/// soft edges, or the fixed filter while the quality settings turn them off.
fn sun_shadow_unmixed(relative: vec3f, mesh_normal: vec3f, face_normal: vec3f, to_light: vec3f) -> f32 {
    if shadows.cascades.origin.w <= 0.0 {
        return sun_soft_fixed(relative, mesh_normal, face_normal, to_light);
    }
    return sun_soft_light(SunSoftReceiver(relative, mesh_normal, face_normal, to_light));
}

/// Texels along each side of the map of the clouds' shadows.
const SUN_SOFT_CLOUD_TEXELS: f32 = 256.0;

fn sun_soft_cloud_map(uv: vec2f) -> vec4f {
    return textureSampleLevel(light_tables, environment_sampler, uv, 0, 0.0);
}

/// The share of the sun's light that each layer of clouds lets through along the ray that reaches the
/// point at `relative`, from the map, which covers every point within the shadows' reach.
fn sun_soft_cloud_layers(relative: vec3f) -> vec4f {
    let clouds = shadows.clouds;
    let across = vec2f(dot(relative, clouds.along.xyz), dot(relative, clouds.down.xyz));
    let place = across * clouds.place.z + clouds.place.xy;
    // The map's texels are tens of meters wide, and a blend of four of them shows their corners. The
    // cubic B-spline blends sixteen, in four samples between texels, and leaves no corner.
    let at = clamp(place * SUN_SOFT_CLOUD_TEXELS, vec2f(2.0), vec2f(SUN_SOFT_CLOUD_TEXELS - 2.0)) - 0.5;
    let f = fract(at);
    let g = 1.0 - f;
    let first = g * g * g / 6.0;
    let last = f * f * f / 6.0;
    let near = first + (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
    let far = 1.0 - near;
    let scale = clouds.place.w / SUN_SOFT_CLOUD_TEXELS;
    let low = (floor(at) + 0.5 - first / near) * scale;
    let high = (floor(at) + 1.5 + last / far) * scale;
    return near.y * (near.x * sun_soft_cloud_map(low) + far.x * sun_soft_cloud_map(vec2f(high.x, low.y))) +
        far.y * (near.x * sun_soft_cloud_map(vec2f(low.x, high.y)) + far.x * sun_soft_cloud_map(high));
}

/// The mean light that each layer lets through, over many clouds round the camera, which the map
/// holds in a block of its first corner. Each sample blends four of the block's texels.
fn sun_soft_cloud_mean() -> vec4f {
    let texel = shadows.clouds.place.w / SUN_SOFT_CLOUD_TEXELS;
    return 0.25 * (sun_soft_cloud_map(vec2f(1.0) * texel) + sun_soft_cloud_map(vec2f(3.0) * texel) +
        sun_soft_cloud_map(vec2f(1.0, 3.0) * texel) + sun_soft_cloud_map(vec2f(3.0, 1.0) * texel));
}

/// The share of the sun's light that the sky's clouds let through to the point at `relative`: all of
/// it above the clouds. Past the shadows' reach each layer gives its mean, so far land under much
/// cloud is as dark as the land near the camera.
fn sun_soft_clouds(relative: vec3f) -> f32 {
    let clouds = shadows.clouds;
    if clouds.along.w <= 0.0 {
        return 1.0;
    }
    let past = smoothstep(0.75, 1.0, length(relative) * clouds.down.w);
    var through = vec4f(1.0);
    if past > 0.0 {
        through = sun_soft_cloud_mean();
    }
    if past < 1.0 {
        through = mix(sun_soft_cloud_layers(relative), through, past);
    }
    return sun_soft_cloud_open(through, relative);
}

/// The share of the sun's light left at the point at `relative` where each layer of clouds lets
/// `through` pass along a whole ray. A point inside a layer takes the shadow of the part of the
/// layer above it.
fn sun_soft_cloud_open(through: vec4f, relative: vec3f) -> f32 {
    let clouds = shadows.clouds;
    let above = clamp(clouds.above - clouds.climb * relative.y, vec4f(0.0), vec4f(1.0));
    let open = mix(vec4f(1.0), through, above);
    return 1.0 - clouds.along.w * (1.0 - open.x * open.y * open.z * open.w);
}

/// How far past the last cascade the height map's far shadow has taken over: 0 inside the
/// cascades and without a map, rising to 1 over the last cascade's fade band. `relative` is that
/// of `sun_shadow`. Before any height fetch, it lets a pixel inside the cascades skip the trace.
fn sun_soft_land_weight(relative: vec3f) -> f32 {
    if shadows.land.camera.w <= 0.0 {
        return 0.0;
    }
    let count = u32(shadows.cascades.forward.w);
    if count == 0u {
        return 0.0;
    }
    let seen = relative + shadows.cascades.origin.xyz;
    let along = dot(seen, shadows.cascades.forward.xyz);
    let end = shadows.cascades.ends[count - 1u];
    return smoothstep(end * (1.0 - FADE_SHARE), end, along);
}

/// The most meters of gap between a caster and a receiver that widen an edge, and the widest radius
/// of an edge in meters. The search for casters covers the edge of that gap, so larger values would
/// spread its reads thinner.
const SUN_SOFT_GAP: f32 = 100.0;
const SUN_SOFT_RADIUS: f32 = 0.5;

/// The soft edges' values: the tangent of half the light's angular size, the taps of the disc that
/// blends an edge, then the widest radius of an edge in meters, which the last cascade's texels can
/// still hold.
fn sun_soft_settings() -> vec4f {
    let packed = shadows.cascades.origin.w;
    let taps = floor(packed);
    let slope = packed - taps;
    let last = max(u32(shadows.cascades.forward.w), 1u) - 1u;
    let widest = min(min(slope * SUN_SOFT_GAP, SUN_SOFT_RADIUS), 0.5 * taps * shadows.cascades.texels[last]);
    return vec4f(slope, taps, widest, 0.0);
}

/// The clip position in cascade `cascade` of a receiver (`sun_clip`).
fn sun_soft_clip(cascade: u32, receiver: SunSoftReceiver) -> vec4f {
    return sun_clip(cascade, receiver.relative, receiver.mesh_normal, receiver.face_normal, receiver.to_light);
}

/// A point that the main directional light's shadow falls on.
struct SunSoftReceiver {
    /// The point's position relative to the main camera: in another view, its position relative to
    /// that view's camera plus the frame's `shadow_origin`.
    relative: vec3f,
    /// The surface's unit normal before a normal map bends it.
    mesh_normal: vec3f,
    /// The unit normal of the triangle's plane, turned toward the camera, or toward the light for a
    /// material that casts both faces.
    face_normal: vec3f,
    /// The unit direction toward the light.
    to_light: vec3f,
}

/// The smallest radius of a soft edge, in texels of its cascade: the blend that hides the steps
/// between the map's texels, about as wide as the square of 3 texels blends.
const SUN_SOFT_LEAST_TEXELS: f32 = 1.7;
/// The radius in texels from which on an edge draws with the disc alone. From the least radius up to
/// it, the narrowest edge (`sun_soft_narrow`) gives way to the disc.
const SUN_SOFT_DISC_TEXELS: f32 = 2.2;
/// The widest radius of an edge, in texels of a cascade, under which the cascade draws the narrowest
/// edge everywhere and searches for no caster. No eye tells an edge of this width from that one.
const SUN_SOFT_COARSE_TEXELS: f32 = 2.0;
/// The taps from which on each edge draws with the disc after a whole search, however narrow it is.
const SUN_SOFT_WHOLE_TAPS: f32 = 32.0;
/// The share of the gap to the casters, times a tap's place from the disc's center to its rim,
/// under which a caster is low for the tap. A low caster hides only the middle of the light, so a
/// tap toward the disc's rim cannot tell whether the light passes it.
const SUN_SOFT_RISE: f32 = 0.5;
/// The weight in a soft edge of a texel that holds a low caster, which counts as dark. The map holds
/// the foot of a box that stands on the ground, so a low caster may reach far up toward the light.
/// The other texels decide the edge, and a receiver with none of them lies in the dark. The weight
/// is more than 0, so a single open texel cannot light a receiver among low casters.
const SUN_SOFT_LOW_WEIGHT: f32 = 0.1;
/// The gap in texels under which a caster at the rim of the narrowest edge is low. The disc takes it
/// from the gap to its casters, which a receiver without a search does not know. This covers a surface
/// that lies in the map itself, and no leaf or stone that stands clear of the receiver.
const SUN_SOFT_LOW_RISE: f32 = 0.5;
/// The turn from one tap of the disc to the next, a golden angle, as its cosine and sine. The taps
/// then lie evenly over the disc at any count.
const SUN_SOFT_TURN: vec2f = vec2f(-0.737368878, 0.675490294);
/// The places that the search next to the receiver reads.
const SUN_SOFT_NEAR_TAPS: u32 = 4u;
/// The reach of the widest search, in texels of the cascade that it reads: the first one whose
/// texels are at least this coarse for it.
const SUN_SOFT_WIDE_TEXELS: f32 = 5.0;
/// The least gap to a caster, in meters, that the mean gap counts, so a caster that touches the
/// receiver does not outweigh every other.
const SUN_SOFT_LEAST_GAP: f32 = 0.01;
/// The places of the search that must meet a caster before its edge draws in full.
const SUN_SOFT_SURE_PLACES: f32 = 1.5;
/// The texels of the shadow map along each side of a square whose highest caster the map of the
/// `sun_reach` shader holds, and the texels along each side of a layer that holds that map.
const SUN_SOFT_BLOCK: f32 = 32.0;
const SUN_SOFT_MAP: f32 = 256.0;
/// The radius that `sun_soft_edge` gives a receiver that every texel around it shadows.
const SUN_SOFT_UMBRA: f32 = -1.0;

/// The receiver's place in the texels of a cascade's layer, from the map's corner.
fn sun_soft_texel_place(clip: vec4f, size: f32) -> vec2f {
    var uv = clip.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    uv.y = 1.0 - uv.y;
#endif
    return uv * size;
}

/// The plane of a receiver in cascade `cascade` (`receiver_plane`), or none where its triangle faces
/// away from the light.
fn sun_soft_plane(cascade: u32, receiver: SunSoftReceiver) -> ReceiverPlane {
    if dot(receiver.face_normal, receiver.to_light) < 0.0 {
        return no_plane();
    }
    let m = shadows.cascades.view_proj[cascade];
    return receiver_plane(m, receiver.relative, receiver.face_normal, receiver.to_light, shadows.cascades.kernel.x);
}

/// The change in depth of cascade `cascade` over one meter along the light: the length of the
/// matrix's third row.
fn sun_soft_depth_per_meter(cascade: u32) -> f32 {
    let m = shadows.cascades.view_proj[cascade];
    return length(vec3f(m[0].z, m[1].z, m[2].z));
}

/// The next direction of a disc's taps after `turn`, a golden angle on.
fn sun_soft_turn(turn: vec2f) -> vec2f {
    return vec2f(
        turn.x * SUN_SOFT_TURN.x - turn.y * SUN_SOFT_TURN.y,
        turn.x * SUN_SOFT_TURN.y + turn.y * SUN_SOFT_TURN.x,
    );
}

/// The depths that the four texels from `first` on (`sun_soft_stored`) compare with, as `sun_texels` gives them. Each texel compares
/// with the receiver's `plane` at the texel's center, or with the receiver's own `depth` where that
/// lies nearer the light. A caster such as a pavement slab holds its own bottom face under its lit
/// top. That face rises toward the light across the texels as the top does, so it stays below the
/// plane at every texel, and the top stays lit however coarse the texels are. A caster on the plane
/// or in front of it, such as a box standing on it, shadows it, so the shadow meets the box's base.
fn sun_soft_references(first: vec2f, depth: f32, plane: ReceiverPlane) -> vec4f {
    let slope = plane.slope;
    let at_first = plane.depth + dot(first + 0.5 - plane.at, slope);
    return max(vec4f(depth), at_first + vec4f(0.0, slope.x, slope.y, slope.x + slope.y));
}

/// What a search for casters found: the sum of the casters' weights times the root of their gaps to
/// the receiver, the sum of those weights over the root, and the share of the texels that hold no
/// caster. The first over the second is a mean gap that leans toward the nearer casters, so a
/// tall caster behind a low one does not blur the low one's foot.
struct SunSoftSearch {
    gaps: f32,
    hidden: f32,
    open: f32,
    /// The casters' weights alone: 1 for each place whose texels all hold one.
    found: f32,
}

/// The gaps in meters from a receiver at `clip` in cascade `cascade` to what the 2 x 2 texels from
/// `first` on hold: above 0 for a caster, and 0 or less for a texel that the receiver sees past.
fn sun_soft_gaps(cascade: u32, clip: vec4f, plane: ReceiverPlane, first: vec2f) -> vec4f {
    let stored = sun_soft_stored(first, cascade, shadows.cascades.kernel.x);
    return (stored - sun_soft_references(first, clip.z, plane)) / sun_soft_depth_per_meter(cascade);
}

/// The distances across the light from a receiver at `at` to the middles of the 2 x 2 texels from
/// `first` on, in texels.
fn sun_soft_across(at: vec2f, first: vec2f) -> vec4f {
    let x = first.x + 0.5 - at.x + vec4f(0.0, 1.0, 0.0, 1.0);
    let y = first.y + 0.5 - at.y + vec4f(0.0, 0.0, 1.0, 1.0);
    return sqrt(x * x + y * y);
}

/// Adds to `found` the casters in 2 x 2 texels of `texel` meters, whose weights are `part`, at `gaps`
/// (`sun_soft_gaps`) and `across` (`sun_soft_across`). A caster at a gap from the receiver hides light
/// only inside the cone that the light's angular size opens from the receiver, so it counts only where
/// the cone at its gap holds it, with `slack` meters to spare.
fn sun_soft_casters(
    found: SunSoftSearch,
    gaps: vec4f,
    across: vec4f,
    part: vec4f,
    texel: f32,
    slack: f32,
) -> SunSoftSearch {
    let cone = sun_soft_settings().x * max(gaps, vec4f(0.0)) + slack;
    let inside = saturate((cone - across * texel) / texel + 0.5);
    let root = sqrt(max(gaps, vec4f(SUN_SOFT_LEAST_GAP)));
    let casters = part * inside * step(vec4f(1e-6), gaps);
    return SunSoftSearch(
        found.gaps + dot(casters, root),
        found.hidden + dot(casters, 1.0 / root),
        found.open + dot(part, step(gaps, vec4f(0.0))),
        found.found + dot(casters, vec4f(1.0)),
    );
}

/// Adds to `found` the casters in the 2 x 2 texels around a place `out` meters from the receiver in
/// the direction `turn` (`sun_soft_casters`). The texels take the weights of a linear blend at the
/// place, so the result changes smoothly as the receiver moves over the texels.
fn sun_soft_probe(
    found: SunSoftSearch,
    cascade: u32,
    clip: vec4f,
    plane: ReceiverPlane,
    turn: vec2f,
    out: f32,
    slack: f32,
) -> SunSoftSearch {
    let at = sun_soft_texel_place(clip, shadows.cascades.kernel.x);
    let texel = shadows.cascades.texels[cascade];
    let block = at + turn * (out / texel) - 0.5;
    let first = floor(block);
    let s = block - first;
    let part = vec4f((1.0 - s.x) * (1.0 - s.y), s.x * (1.0 - s.y), (1.0 - s.x) * s.y, s.x * s.y);
    let gaps = sun_soft_gaps(cascade, clip, plane, first);
    return sun_soft_casters(found, gaps, sun_soft_across(at, first), part, texel, slack);
}

/// The first texel of block `k` of the four blocks of 2 x 2 texels around the place `at`, in whole
/// texels from the map's corner. The four hold the 4 x 4 texels that the narrowest edge blends.
fn sun_soft_narrow_first(at: vec2f, k: u32) -> vec2f {
    return floor(at + 0.5) - 2.0 + 2.0 * vec2f(f32(k & 1u), f32(k >> 1u));
}

/// The shares of the four texels of block `k` (`sun_soft_narrow_first`) in the narrowest edge: those of
/// the filter of 3 texels (`sun_filtered`), whose edge is as wide as that of a disc of
/// `SUN_SOFT_LEAST_TEXELS`. The shares of all four blocks add up to 1.
fn sun_soft_narrow_part(at: vec2f, k: u32) -> vec4f {
    let s = at + 0.5 - floor(at + 0.5);
    let x = select(vec2f(1.0 - s.x, 2.0 - s.x), vec2f(1.0 + s.x, s.x), (k & 1u) == 1u);
    let y = select(vec2f(1.0 - s.y, 2.0 - s.y), vec2f(1.0 + s.y, s.y), k > 1u);
    return x.xyxy * y.xxyy / 16.0;
}

/// The shares of 2 x 2 texels of `texel` meters, whose weights are `part`, that hold no caster, and
/// that hold none or a low one, in the narrowest edge. A caster is low there when its gap is under a
/// rise of `SUN_SOFT_LOW_RISE` texels at the edge's rim, and less closer to the receiver.
fn sun_soft_seen(gaps: vec4f, across: vec4f, part: vec4f, texel: f32) -> vec2f {
    let rise = SUN_SOFT_LOW_RISE * texel * min(across / SUN_SOFT_LEAST_TEXELS, vec4f(1.0));
    return vec2f(dot(part, step(gaps, vec4f(0.0))), dot(part, step(gaps, rise)));
}

/// The light at a receiver at `clip` in cascade `cascade` whose edge is as narrow as the cascade draws
/// one. It takes four reads. As in the disc, a texel that holds a low caster takes little weight, so
/// a surface that lies in the map itself does not draw stripes on itself.
fn sun_soft_narrow(cascade: u32, clip: vec4f, plane: ReceiverPlane) -> f32 {
    let texel = shadows.cascades.texels[cascade];
    let at = sun_soft_texel_place(clip, shadows.cascades.kernel.x);
    var seen = vec2f(0.0);
    for (var k = 0u; k < SUN_SOFT_NEAR_TAPS; k++) {
        let first = sun_soft_narrow_first(at, k);
        let gaps = sun_soft_gaps(cascade, clip, plane, first);
        seen += sun_soft_seen(gaps, sun_soft_across(at, first), sun_soft_narrow_part(at, k), texel);
    }
    return seen.x / sun_soft_weight(seen.x, seen.y);
}

/// The search next to the receiver, from the reads of `sun_soft_narrow`. Its `open` is that function's
/// light, so a receiver whose edge turns out narrow needs no more reads.
fn sun_soft_near(cascade: u32, clip: vec4f, plane: ReceiverPlane, slack: f32) -> SunSoftSearch {
    let texel = shadows.cascades.texels[cascade];
    let at = sun_soft_texel_place(clip, shadows.cascades.kernel.x);
    var found = SunSoftSearch(0.0, 0.0, 0.0, 0.0);
    var seen = vec2f(0.0);
    for (var k = 0u; k < SUN_SOFT_NEAR_TAPS; k++) {
        let first = sun_soft_narrow_first(at, k);
        let gaps = sun_soft_gaps(cascade, clip, plane, first);
        let across = sun_soft_across(at, first);
        let part = sun_soft_narrow_part(at, k);
        found = sun_soft_casters(found, gaps, across, part, texel, slack);
        seen += sun_soft_seen(gaps, across, part, texel);
    }
    let light = seen.x / sun_soft_weight(seen.x, seen.y);
    // The shares add up to 1, where the places of the other searches count 1 each.
    return SunSoftSearch(found.gaps, found.hidden, light, found.found * f32(SUN_SOFT_NEAR_TAPS));
}

#ifndef WEBGL2
/// The depth of the caster nearest to the light, in cascade `cascade`, among the texels within half a
/// `SUN_SOFT_BLOCK` of a receiver at `clip`, or a little more. 0 where the map does not hold it yet.
fn sun_soft_nearest(cascade: u32, clip: vec4f) -> f32 {
    let size = f32(textureDimensions(light_tables).x);
    if size < SUN_SOFT_MAP {
        return 0.0;
    }
    // The four squares around the corner nearest to the receiver. Each cascade has a part of layer 1
    // or 2 of the light tables, whose first 64 texels hold the area lights' tables.
    let count = shadows.cascades.kernel.x / SUN_SOFT_BLOCK;
    let corner = clamp(round(sun_soft_texel_place(clip, count)), vec2f(1.0), vec2f(count - 1.0));
    let first = vec2f(select(128.0, 0.0, cascade == 1u), select(0.0, 128.0, cascade == 1u || cascade == 2u));
    let found = textureGather(0, light_tables, environment_sampler, (first + corner) / size, select(1u, 2u, cascade == 3u));
    if min(min(found.x, found.y), min(found.z, found.w)) <= 0.0 {
        return 0.0;
    }
    return max(max(found.x, found.y), max(found.z, found.w));
}
#endif

/// True when the soft edges of a receiver in cascade `cascade` leave out the places where no caster
/// can matter. The core picks the cascades where that saves enough reads, and draws the map of the
/// highest casters for those alone, so the others must not read it.
fn sun_soft_short(cascade: u32) -> bool {
    return ((u32(shadows.cascades.forward.w * 16.0) >> cascade) & 1u) == 1u;
}

/// How far from a receiver at `clip` a search of `reach` meters in cascade `cascade` can meet a caster
/// that hides light, in meters: the radius of the light's cone at the gap to the highest caster
/// around the receiver, with `slack` meters to spare and the width of the texels that a place blends.
/// It is `reach` where the map of the highest casters is not there, does not cover the reach, or can
/// leave out no place.
fn sun_soft_limit(cascade: u32, clip: vec4f, reach: f32, slack: f32) -> f32 {
#ifdef WEBGL2
    return reach;
#else
    let texel = shadows.cascades.texels[cascade];
    // Texels too coarse for the reach leave out no place, even with no caster around, so the read
    // could save nothing.
    if slack + 2.0 * texel >= reach || reach + 2.0 * texel > 0.5 * SUN_SOFT_BLOCK * texel {
        return reach;
    }
    let nearest = sun_soft_nearest(cascade, clip);
    if nearest <= 0.0 {
        return reach;
    }
    let gap = max(nearest - clip.z, 0.0) / sun_soft_depth_per_meter(cascade);
    return sun_soft_settings().x * gap + slack + 2.0 * texel;
#endif
}

/// True for a cascade whose texels are so wide that no edge there passes `SUN_SOFT_COARSE_TEXELS`.
fn sun_soft_coarse(cascade: u32) -> bool {
    return sun_soft_settings().z <= SUN_SOFT_COARSE_TEXELS * shadows.cascades.texels[cascade];
}

/// True where the edge at a receiver, which lies at `clip` in cascade `cascade`, can only be the
/// narrowest one, so that `sun_soft_narrow` gives the light that the search would come to. An edge
/// grows with the gap to its caster, so that holds under low casters, whose heights the map of the
/// highest casters tells (`sun_soft_nearest`), and in every coarse cascade. The hero's tile holds finer
/// texels, which need the edge's own width, so with a hero the search always runs.
fn sun_soft_only_narrow(cascade: u32, clip: vec4f, receiver: SunSoftReceiver) -> bool {
    let soft = sun_soft_settings();
    if soft.y >= SUN_SOFT_WHOLE_TAPS || shadows.hero.params.w >= 0.5 {
        return false;
    }
    if sun_soft_coarse(cascade) {
        return true;
    }
#ifdef WEBGL2
    return false;
#else
    if !sun_soft_short(cascade) {
        return false;
    }
    let texel = shadows.cascades.texels[cascade];
    let least = SUN_SOFT_LEAST_TEXELS * texel;
    let nearest = sun_soft_nearest(cascade, clip);
    let gap = (nearest - clip.z) / sun_soft_depth_per_meter(cascade);
    if nearest <= 0.0 || soft.x * gap > least {
        return false;
    }
    // The four squares reach half a square past the receiver at the least, less the texels that a
    // read blends. Every caster of the search lies inside that where the texels are wide enough.
    let held = (0.5 * SUN_SOFT_BLOCK - 2.0) * texel;
    if soft.z + least <= held {
        return true;
    }
    // Else a high caster past the squares can still hide light here. The next cascade whose squares
    // hold the whole search tells whether one stands there.
    let count = u32(shadows.cascades.forward.w);
    var wide = cascade + 1u;
    for (var k = 1u; k < count; k++) {
        if k == wide && soft.z + least > (0.5 * SUN_SOFT_BLOCK - 2.0) * shadows.cascades.texels[k] {
            wide = k + 1u;
        }
    }
    if wide >= count {
        return false;
    }
    let at = sun_soft_clip(wide, receiver);
    if !sun_holds(at) {
        return false;
    }
    let highest = sun_soft_nearest(wide, at);
    return highest > 0.0
        && soft.x * (highest - at.z) / sun_soft_depth_per_meter(wide) + least <= held;
#endif
}

/// Searches for casters at `taps` places on a disc of `reach` meters around the
/// receiver, in cascade `cascade` (`sun_soft_probe`). A `spread` of 0.5 lays them evenly over the disc,
/// and one of 1 evenly along its radius, so more of them lie near the receiver. It reads no place
/// farther out than `limit` meters, where no caster can hide light (`sun_soft_limit`).
fn sun_soft_search(
    cascade: u32,
    clip: vec4f,
    plane: ReceiverPlane,
    reach: f32,
    slack: f32,
    limit: f32,
    taps: u32,
    spread: f32,
) -> SunSoftSearch {
    var turn = vec2f(1.0, 0.0);
    var found = SunSoftSearch(0.0, 0.0, 0.0, 0.0);
    for (var k = 0u; k < taps; k++) {
        let out = reach * pow((f32(k) + 0.5) / f32(taps), spread);
        if out <= limit {
            found = sun_soft_probe(found, cascade, clip, plane, turn, out, slack);
        }
        turn = sun_soft_turn(turn);
    }
    let share = 1.0 / f32(taps);
    return SunSoftSearch(found.gaps * share, found.hidden * share, found.open, found.found);
}

/// The soft edge at a receiver.
struct SunSoftEdge {
    /// The edge's radius in meters, 0 where no caster hides any of the light, or `SUN_SOFT_UMBRA` where
    /// casters hide all of it.
    radius: f32,
    /// How sure the search is of the edge, from 0 to 1. It rises from 0 as the first place of the
    /// search meets a caster, so the shadow fades in where the search's reach ends.
    sure: f32,
    /// The light of the narrowest edge there (`sun_soft_narrow`), or 1 with `SUN_SOFT_WHOLE_TAPS`.
    narrow: f32,
}

/// Finds the soft edge at a receiver in cascade `cascade`. Three searches cover the texels next
/// to the receiver, the widest edge, and the reach halfway between them in scale, so both a low
/// caster's narrow edge and a high one's wide edge find their caster. The widest one reads the
/// first cascade whose texels are not too fine for its reach. It leaves a texel of that cascade to
/// spare around the cone, so it finds each caster before the edge that the caster draws begins.
/// The wider two leave out the places that no caster around the receiver is high enough to matter at.
fn sun_soft_edge(cascade: u32, clip: vec4f, receiver: SunSoftReceiver) -> SunSoftEdge {
    let soft = sun_soft_settings();
    let count = u32(shadows.cascades.forward.w);
    let slack = SUN_SOFT_LEAST_TEXELS * shadows.cascades.texels[cascade];
    let widest = max(soft.z, slack);
    let own = sun_soft_plane(cascade, receiver);
    var near = SunSoftSearch(0.0, 0.0, 0.0, 0.0);
    var narrow = 1.0;
    if soft.y < SUN_SOFT_WHOLE_TAPS {
        near = sun_soft_near(cascade, clip, own, slack);
        narrow = near.open;
    } else {
        near = sun_soft_search(cascade, clip, own, slack, slack, slack, SUN_SOFT_NEAR_TAPS, 0.5);
    }
    let between = sqrt(slack * widest);
    let short = sun_soft_short(cascade);
    var close = between;
    if short {
        close = sun_soft_limit(cascade, clip, between, slack);
    }
    let middle = sun_soft_search(cascade, clip, own, between, slack, close, u32(soft.y) / 3u, 0.5);
    var wide = cascade;
    for (var k = 1u; k < count; k++) {
        if k == wide + 1u && k > cascade && shadows.cascades.texels[wide] * SUN_SOFT_WIDE_TEXELS < widest {
            wide = k;
        }
    }
    var at = clip;
    var plane = own;
    if wide != cascade {
        at = sun_soft_clip(wide, receiver);
        if sun_holds(at) {
            plane = sun_soft_plane(wide, receiver);
        } else {
            wide = cascade;
            at = clip;
        }
    }
    let spare = max(slack, SUN_SOFT_LEAST_TEXELS * shadows.cascades.texels[wide]);
    var limit = widest + spare;
    if short {
        limit = sun_soft_limit(wide, at, widest + spare, spare);
    }
    let far = sun_soft_search(wide, at, plane, widest + spare, spare, limit, u32(soft.y) * 2u / 3u, 1.0);
    let hidden = near.hidden + middle.hidden + far.hidden;
    if hidden < 1e-4 {
        return SunSoftEdge(0.0, 0.0, narrow);
    }
    if near.open + middle.open + far.open < 1e-4 {
        return SunSoftEdge(SUN_SOFT_UMBRA, 1.0, narrow);
    }
    let radius = clamp(soft.x * (near.gaps + middle.gaps + far.gaps) / hidden, 1e-4, soft.z);
    let sure = saturate((near.found + middle.found + far.found) / SUN_SOFT_SURE_PLACES);
    return SunSoftEdge(radius, sure, narrow);
}

/// The share of the main directional light that reaches a receiver through cascade `cascade`, where
/// it lies at `clip`, blended over a disc of the radius of the soft edge `edge` across the light. The
/// taps lie evenly over the disc in the map's axes, and each blends four texels. A texel that holds a
/// low caster takes little weight (`SUN_SOFT_LOW_WEIGHT`). An edge that is narrow in the cascade draws
/// no disc: below `SUN_SOFT_WHOLE_TAPS`, it takes the light of the narrowest edge, which `edge` holds
/// when `own` says that the cascade is the search's own.
fn sun_soft_disc(
    cascade: u32,
    clip: vec4f,
    receiver: SunSoftReceiver,
    edge: SunSoftEdge,
    own: bool,
) -> f32 {
    let size = shadows.cascades.kernel.x;
    let soft = sun_soft_settings();
    let taps = u32(soft.y);
    let radius = edge.radius;
    let width = radius / shadows.cascades.texels[cascade];
    let texels = max(width, SUN_SOFT_LEAST_TEXELS);
    let at = sun_soft_texel_place(clip, size);
    let plane = sun_soft_plane(cascade, receiver);
    var narrow = edge.narrow;
    var share = 1.0;
    if soft.y < SUN_SOFT_WHOLE_TAPS {
        share = smoothstep(SUN_SOFT_LEAST_TEXELS, SUN_SOFT_DISC_TEXELS, width);
        if sun_soft_coarse(cascade) {
            share = 0.0;
        }
        if !own && share < 1.0 {
            narrow = sun_soft_narrow(cascade, clip, plane);
        }
        if share <= 0.0 {
            return narrow;
        }
    }
    let rise = SUN_SOFT_RISE * radius / soft.x * sun_soft_depth_per_meter(cascade);
    var turn = vec2f(1.0, 0.0);
    var sum = vec2f(0.0);
    for (var k = 0u; k < taps; k++) {
        let out = sqrt((f32(k) + 0.5) / soft.y);
        let tap = at + turn * (out * texels) - 0.5;
        turn = sun_soft_turn(turn);
        let first = floor(tap);
        let s = tap - first;
        let part = vec4f((1.0 - s.x) * (1.0 - s.y), s.x * (1.0 - s.y), (1.0 - s.x) * s.y, s.x * s.y);
        let stored = sun_soft_stored(first, cascade, size);
        let references = sun_soft_references(first, clip.z, plane);
        let open = dot(part, step(stored, references));
        sum += vec2f(open, sun_soft_weight(open, dot(part, step(stored, references + rise * out))));
    }
    return mix(narrow, mix(1.0, sum.x / sum.y, edge.sure), share);
}

/// The weight of a tap where `open` of its texels hold no caster, and `above` of them hold none or a
/// low one.
fn sun_soft_weight(open: f32, above: f32) -> f32 {
    return mix(1.0, SUN_SOFT_LOW_WEIGHT, above - open);
}

/// The widest radius of a soft edge that the taps fill evenly, in texels of a cascade.
fn sun_soft_reach() -> f32 {
    return 0.33 * sun_soft_settings().y;
}

/// The lookup of `sun_shadow_unmixed` for a light with an angular size: 1 in full light, 0 in full
/// shadow, and a soft edge between them whose width follows the gap to the caster.
fn sun_soft_light(receiver: SunSoftReceiver) -> f32 {
    let place = sun_soft_place(receiver);
    if place.cascade == MAX_CASCADES {
        let far_hero = sun_soft_hero(receiver, 0.0);
        return select(far_hero, 1.0, far_hero < 0.0);
    }
    let clip = sun_soft_clip(place.cascade, receiver);
    if sun_soft_only_narrow(place.cascade, clip, receiver) {
        return mix(sun_soft_plain(place, clip, receiver), 1.0, place.fade);
    }
    let found = sun_soft_edge(place.cascade, clip, receiver);
    let edge = found.radius;
    if edge == SUN_SOFT_UMBRA {
        return place.fade;
    }
    // The hero's tile holds its object in the finest texels, so it draws the edges that its taps
    // can fill, and the cascades draw the wider ones.
    let hero_reach = sun_soft_reach() * shadows.hero.params.x;
    let hero_share = 1.0 - smoothstep(0.75 * hero_reach, hero_reach, edge);
    var hero = -1.0;
    if hero_share > 0.0 {
        hero = sun_soft_hero(receiver, edge);
        if hero >= 0.0 && hero_share >= 1.0 {
            return hero;
        }
    }
    // Without the whole search, a receiver under no caster takes the narrowest edge too, so its light
    // is the same as that of a neighbor that did not search.
    var lit = 1.0;
    if edge > 0.0 || sun_soft_settings().y < SUN_SOFT_WHOLE_TAPS {
        lit = sun_soft_blend(place, clip, receiver, found);
    }
    lit = mix(lit, 1.0, place.fade);
    return select(lit, mix(lit, hero, hero_share), hero >= 0.0);
}

/// The light at a receiver at `clip` in its own cascade whose edge can only be the narrowest one, there
/// and in the next cascade, whose share the band between the two gives.
fn sun_soft_plain(place: SunSoftPlace, clip: vec4f, receiver: SunSoftReceiver) -> f32 {
    let lit = sun_soft_narrow(place.cascade, clip, sun_soft_plane(place.cascade, receiver));
    let next = place.cascade + 1u;
    if place.band <= 0.0 || next >= u32(shadows.cascades.forward.w) {
        return lit;
    }
    let at = sun_soft_clip(next, receiver);
    if !sun_holds(at) {
        return lit;
    }
    return mix(lit, sun_soft_narrow(next, at, sun_soft_plane(next, receiver)), place.band);
}

/// The share of the light at a receiver with the soft edge `found`, which lies at `own_clip` in its own
/// cascade: from that cascade while the taps fill the edge there, and from a coarser one past that. The
/// two blend over the widths just before the change, and over the band between two cascades.
fn sun_soft_blend(
    place: SunSoftPlace,
    own_clip: vec4f,
    receiver: SunSoftReceiver,
    found: SunSoftEdge,
) -> f32 {
    let edge = found.radius;
    let count = u32(shadows.cascades.forward.w);
    let reach = sun_soft_reach();
    var cascade = place.cascade;
    for (var k = 1u; k < count; k++) {
        if k == cascade + 1u && edge >= reach * shadows.cascades.texels[cascade] {
            cascade = k;
        }
    }
    var clip = own_clip;
    if cascade != place.cascade {
        clip = sun_soft_clip(cascade, receiver);
        if !sun_holds(clip) {
            cascade = place.cascade;
            clip = own_clip;
        }
    }
    let lit = sun_soft_disc(cascade, clip, receiver, found, cascade == place.cascade);
    let widest = reach * shadows.cascades.texels[cascade];
    var share = smoothstep(0.75 * widest, widest, edge);
    if cascade == place.cascade {
        share = max(share, place.band);
    }
    let next = cascade + 1u;
    if share <= 0.0 || next >= count {
        return lit;
    }
    let at = sun_soft_clip(next, receiver);
    if !sun_holds(at) {
        return lit;
    }
    return mix(lit, sun_soft_disc(next, at, receiver, found, false), share);
}

/// Where a receiver reads the cascades. Its place in the cascade's clip space stays out of the struct:
/// some Adreno drivers keep a struct's floats at half precision, which rounds the place by a texel.
struct SunSoftPlace {
    /// The nearest cascade that holds the receiver, or `MAX_CASCADES` where none does, which leaves
    /// it in full light.
    cascade: u32,
    /// The share of the next cascade's shadow in the receiver's, from 0 to 1: above 0 in the band
    /// where one cascade blends into the next.
    band: f32,
    /// The share of full light, which rises from 0 to 1 toward the end of the shadow distance.
    fade: f32,
}

/// The cascade that a receiver reads, with the arguments of `sun_shadow_unmixed`.
fn sun_soft_place(receiver: SunSoftReceiver) -> SunSoftPlace {
    let count = u32(shadows.cascades.forward.w);
    let seen = receiver.relative + shadows.cascades.origin.xyz;
    let along = dot(seen, shadows.cascades.forward.xyz);
    let end = shadows.cascades.ends[max(count, 1u) - 1u];
    if count == 0u || along >= end {
        return SunSoftPlace(MAX_CASCADES, 0.0, 1.0);
    }
    // Behind a perspective camera, a receiver's cascade comes from its distance from the camera,
    // which turning the camera leaves alone, so its shadow stays the same as the view turns. Behind
    // an orthographic camera, whose cascades have texels of one size, it comes from its distance
    // along the view.
    let distance = mix(along, length(seen) * length(shadows.cascades.forward.xyz), shadows.cascades.biases.z);
    // Both loops below run one pass per cascade at every pixel, and the pixel's distance only
    // chooses the passes that do work. Adreno 830's driver ran a loop the wrong number of times
    // when its pass count differed between the pixels of a work group, as the fractal noise in
    // null3d::noise found. The cascade count comes from the uniforms, so every pixel of a draw runs
    // the same passes. A fixed MAX_CASCADES passes slowed the scene pass on Apple's GPUs, most of
    // all at Low, whose light has fewer cascades than that. The cascades end farther out one after
    // another, so the cascade that holds the distance comes after each cascade whose end the
    // distance passed.
    var first = 0u;
    for (var k = 0u; k < count; k++) {
        if k + 1u < count && distance >= shadows.cascades.ends[k] {
            first = k + 1u;
        }
    }
    // A box that kept its place while the camera turned can miss the point; the next cascade's
    // box is larger.
    var cascade = MAX_CASCADES;
    for (var k = 0u; k < count; k++) {
        if cascade == MAX_CASCADES && k >= first {
            if sun_holds(sun_soft_clip(k, receiver)) {
                cascade = k;
            }
        }
    }
    // In the band at the cascade's far end, the shadow fades linearly into the next cascade's, which
    // the next box holds there.
    var weight = 0.0;
    if cascade == first && cascade + 1u < count {
        let band = shadows.cascades.bands[cascade];
        weight = saturate((distance - band) / max(shadows.cascades.ends[cascade] - band, 1e-6));
    }
    return SunSoftPlace(cascade, weight, smoothstep(end * (1.0 - FADE_SHARE), end, along));
}

/// How much of the main directional light reaches a point through the light's hero tile, or -1
/// where the hero's box does not reach the point, which the cascades then shadow. The box holds
/// the object's own shadow alone, so a point outside it in the light's view sees no caster of the
/// tile's. `edge` is the radius in meters of the soft edge at the point, or 0 for the
/// filter's fixed square.
fn sun_soft_hero(
    receiver: SunSoftReceiver,
    edge: f32,
) -> f32 {
    let params = shadows.hero.params;
    if params.w < 0.5 {
        return -1.0;
    }
    let view_proj = shadows.hero.view_proj;
    let taps = shadows.tiles.kernel.z;
    let texel = params.x;
    let offset = receiver_offset(
        receiver.mesh_normal,
        receiver.face_normal,
        receiver.to_light,
        params.yz,
        vec2f(texel),
        texel,
        0.0,
        view_proj,
        taps,
    );
    let clip = view_proj * vec4f(receiver.relative + offset, 1.0);
    if clip.z < 0.0 || clip.z > 1.0 || max(abs(clip.x), abs(clip.y)) > 1.0 {
        return -1.0;
    }
    var uv = clip.xy * vec2f(0.5, -0.5) + 0.5;
#ifdef WEBGL2
    // WebGL2 keeps the rows of a drawn texture bottom first.
    uv.y = 1.0 - uv.y;
#endif
    let layer = u32(params.w) - 1u;
    if edge <= 0.0 {
        return filtered(shadows.tiles.kernel, uv, layer, clip.z);
    }
    // The disc of `sun_soft_disc`, through the comparison sampler, which blends four texels at each
    // tap. A second comparison finds the low casters.
    let soft = sun_soft_settings();
    let taps_in_disc = u32(soft.y);
    let radius = max(edge / texel, SUN_SOFT_LEAST_TEXELS) * shadows.tiles.kernel.y;
    let row = vec3f(view_proj[0].z, view_proj[1].z, view_proj[2].z);
    let rise = SUN_SOFT_RISE * edge / soft.x * length(row);
    var turn = vec2f(1.0, 0.0);
    var sum = vec2f(0.0);
    let size = shadows.tiles.kernel.x;
    for (var k = 0u; k < taps_in_disc; k++) {
        let out = sqrt((f32(k) + 0.5) / soft.y);
        let at = uv + turn * (out * radius);
        turn = sun_soft_turn(turn);
        let open = tile_lit(at, layer, clip.z, size);
        let above = tile_lit(at, layer, clip.z + rise * out, size);
        sum += vec2f(open, sun_soft_weight(open, above));
    }
    return sum.x / sum.y;
}
#endif
