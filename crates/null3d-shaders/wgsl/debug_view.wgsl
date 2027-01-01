enable draw_index;

// The debug views of development builds: meshes drawn by instance with one debug shading in place
// of their material's. The debug view bits pick the view:
//
// - none, normals: the world-space normal as a color, each axis from -1 to 1 as 0 to 1;
// - DEBUG_VIEW_LOW, depth: a gray, white at the camera's near plane and black at its far plane.
//   A perspective camera's distance takes a logarithmic scale, so near and far objects both show.
//   An orthographic camera's depth is linear already. The gray comes from the clip position that
//   the vertex shader passes on, the same in every depth mode, since compatibility mode cannot
//   read the depth target with textureLoad;
// - DEBUG_VIEW_HIGH, overdraw: a little warm light for each fragment, which the pipeline adds
//   without a depth test, so the pixels that many surfaces cover glow;
// - both bits, wireframe: lines in the material's base color, from each mesh's edge list;
// - DEBUG_VIEW_LEVELS and LOD_FADE, levels: one color for each level of detail, and a dither of
//   two colors where two levels hand over in a fading band. A source that the size rule or a draw
//   range hid draws at its base level in a striped marker color, so the view shows what the
//   culling dropped;
// - RECEIVE_SHADOWS, shadows: the main directional light's shadow factor as a gray, black in full
//   shadow and white in full light, so a pixel's value is the factor that lit shading multiplies
//   the sun's light by. A surface that faces away from the sun is black. With the low bit too, the surface shows no shadows and shows white: it
//   receives none, or with the high bit as well, its material takes no light.
// - RECEIVE_SHADOWS and DEBUG_VIEW_HIGH without the low bit, local shadows: the least shadow
//   factor of the spot and point lights that reach the surface and light the side it shows, as a
//   gray from black in full shadow to white in full light. A surface that no local light lights
//   shows white.
//
// With LIGHT_MAP_VIEW, the light-map views show what a material's light map gives each surface,
// before the direction weights it. The MAPS builds bind the material's maps, as the standard
// material's maps template does, and the debug view bits pick the view:
//
// - none, light map: the light map's radiance times the material's intensity, as linear color;
// - DEBUG_VIEW_LOW, light map direction: the stored direction as a color, 0.5 + 0.5 d, as the
//   texel holds it, so a zero direction shows mid-gray;
// - DEBUG_VIEW_HIGH, light map zero: the radiance of the texel under the pixel, times the
//   intensity, as a gray, magenta where the texel's stored radiance is exactly zero, and red where
//   its largest decoded channel lies below the black threshold, so a near-black texel that draws
//   black shows too;
// - both bits: orange, for a mesh whose light map reads the second texture coordinates, which the
//   mesh lacks, so the light map reads the first set in their place.
//
// Dark blue marks a surface with nothing to show: the build without MAPS draws it for a material
// that draws no light map, and the MAPS builds for a light map that is not ready, or in the
// direction view for a light map without a direction.
//
// The PARALLAX builds draw a material with parallax. They draw the mesh where it lies, without the
// displacement map's move of its vertices, and move the texture coordinates by parallax's march
// from that surface, as the standard material moves them (null3d::material_maps). So the views
// read the light map where the lit surface reads it.
//
// The engine draws debug views without tone mapping or exposure, so each color reaches the canvas
// as an sRGB color here gives it. null3d::mesh finds each instance on both GPU paths.
#import null3d::color::{srgb_to_linear}
#import null3d::mesh::{InstanceIn, clip_of, find_instance, finish, frame, instance_material, material_of, mesh_outside}
#import null3d::mesh::{relative_position, world_normal}
#import null3d::vertex::{mesh_position}
#ifdef MAPS
#import null3d::color::{luminance}
#import null3d::globals::{Material}
#import null3d::mesh::{map_layer, map_ready, material_light_map_direction, material_light_map_uv}
#import null3d::mesh::{material_light_map_bake_scale, material_light_map_min_radiance, material_map_uv}
#import null3d::material_maps::{map_place}
#import null3d::vertex::{mesh_second_uv, mesh_uv}
#ifdef WEBGL2
#import null3d::mesh::{map_unit}
#import null3d::material_maps::{unit_0_map, unit_1_map, unit_2_map, unit_3_map, unit_4_map}
#import null3d::material_maps::{unit_5_map, unit_0_sampler, unit_1_sampler, unit_2_sampler}
#import null3d::material_maps::{unit_3_sampler, unit_4_sampler, unit_5_sampler}
#endif
#ifdef PARALLAX
#import null3d::material_maps::{NORMAL_SLOT, parallax_moves, relief_heights}
#import null3d::mesh::{custom_value, world_direction}
#endif
#endif
#ifdef SKIN
#import null3d::mesh::{skin_of, skinned_direction, skinned_point}
#endif
#ifdef MORPH
#import null3d::mesh::{Morphed, morph_vertex}
#endif
#ifdef RECEIVE_SHADOWS
#import null3d::shadows::{sun_shadow}
#ifdef DEBUG_VIEW_HIGH
#import null3d::lights::{KIND_RECT, cluster_lights, grid_word, light_of}
#import null3d::shadows::{light_shadow}
#endif
#endif
#ifdef LOD_FADE
#import null3d::mesh::{lod_hash, lod_kept}
#ifdef WEBGL2
#import null3d::mesh::{INDEX_ROW_SHIFT, draw_record, visible}
#endif
#endif

/// The light that each fragment adds in the overdraw view, as linear color.
const OVERDRAW_STEP: vec3f = vec3f(0.05, 0.025, 0.01);

/// The levels view's color for a level of detail, from the base mesh down, as sRGB. The levels
/// past the last one take the last color.
fn level_color(level: u32) -> vec3f {
    switch level {
        case 0u: { return vec3f(0.20, 0.45, 0.95); }
        case 1u: { return vec3f(0.20, 0.80, 0.35); }
        case 2u: { return vec3f(0.95, 0.85, 0.20); }
        case 3u: { return vec3f(0.95, 0.50, 0.15); }
        case 4u: { return vec3f(0.90, 0.20, 0.20); }
        case 5u: { return vec3f(0.85, 0.30, 0.80); }
        case 6u: { return vec3f(0.20, 0.85, 0.85); }
        default: { return vec3f(0.70, 0.70, 0.70); }
    }
}
/// The two sRGB colors of the levels view's marker for a source that the size rule or a draw
/// range hid. The marker alternates them in squares, so it reads as a mark rather than a level.
const HIDDEN_DARK: vec3f = vec3f(0.22, 0.0, 0.28);
const HIDDEN_LIGHT: vec3f = vec3f(1.0, 0.05, 0.85);

#ifdef LIGHT_MAP_VIEW
/// The light-map views' marker for a surface with nothing to show in the view, as sRGB.
const NOTHING_SHOWN: vec3f = vec3f(0.05, 0.1, 0.4);
/// The zero view's mark for a texel whose stored radiance is exactly zero, as sRGB.
const ZERO_TEXEL: vec3f = vec3f(1.0, 0.0, 1.0);
/// The zero view's mark for a texel whose radiance draws as black without being exactly zero, as
/// sRGB.
const NEAR_BLACK_TEXEL: vec3f = vec3f(1.0, 0.0, 0.0);
/// The least linear radiance that a texel can hold and still draw as light, at scale 1: the decode
/// of sRGB byte 8.
const NEAR_BLACK: f32 = 0.0024282;
/// The zero view's color for a mesh whose light map fell back from the second texture
/// coordinates, as sRGB.
const FELL_BACK: vec3f = vec3f(1.0, 0.5, 0.0);
#endif

#ifdef MAPS
// The maps' bind group comes after the frame's group, as the standard material's maps template
// binds it. On WebGPU the light map has a binding of its own. On WebGL2 the maps share the units
// of null3d::material_maps, and the light map's layer, as the row holds it, names its unit.
#ifndef WEBGL2
@group(1) @binding(5) var light_map: texture_2d_array<f32>;
@group(1) @binding(13) var light_sampler: sampler;
#endif

/// The map slot of the light map in a material's row.
const LIGHT_SLOT: u32 = 5u;
/// The bit of a material's flags for a map on the second texture coordinates, which a map slot
/// shifts up by its number.
const SECOND_UV: u32 = 256u;
/// The bit of a material's flags for a light map whose texels hold RGBM.
const LIGHT_MAP_RGBM: u32 = 65536u;
/// The value from which a light map's direction, as the row holds it, names a mip level of the
/// light map's own layer: the level is the value less this.
const LIGHT_MAP_DIRECTION_SAME: f32 = 4096.0;
#ifdef PARALLAX
/// The bit of a material's flags for flat shading.
const FLAT_SHADING: u32 = 1u;
#endif

/// The texel of the texture that holds a map whose layer, as the row holds it, is `layer`, at
/// `uv`, from mip `level`.
fn map_texel(layer: f32, uv: vec2f, level: f32) -> vec4f {
    let l = map_layer(layer);
#ifdef WEBGL2
    // GLSL ES 3.00 picks a sampler only with a constant, so a switch picks the unit.
    switch map_unit(layer) {
        case 0u: { return textureSampleLevel(unit_0_map, unit_0_sampler, uv, l, level); }
        case 1u: { return textureSampleLevel(unit_1_map, unit_1_sampler, uv, l, level); }
        case 2u: { return textureSampleLevel(unit_2_map, unit_2_sampler, uv, l, level); }
        case 3u: { return textureSampleLevel(unit_3_map, unit_3_sampler, uv, l, level); }
        case 4u: { return textureSampleLevel(unit_4_map, unit_4_sampler, uv, l, level); }
        default: { return textureSampleLevel(unit_5_map, unit_5_sampler, uv, l, level); }
    }
#else
    return textureSampleLevel(light_map, light_sampler, uv, l, level);
#endif
}

/// The size in texels of the top level of the texture that holds the map whose layer, as the row
/// holds it, is `layer`.
fn map_size(layer: f32) -> vec2f {
#ifdef WEBGL2
    switch map_unit(layer) {
        case 0u: { return vec2f(textureDimensions(unit_0_map)); }
        case 1u: { return vec2f(textureDimensions(unit_1_map)); }
        case 2u: { return vec2f(textureDimensions(unit_2_map)); }
        case 3u: { return vec2f(textureDimensions(unit_3_map)); }
        case 4u: { return vec2f(textureDimensions(unit_4_map)); }
        default: { return vec2f(textureDimensions(unit_5_map)); }
    }
#else
    return vec2f(textureDimensions(light_map));
#endif
}

/// Where material `id`, whose values are `m`, reads its light map at the fragment whose first and
/// second texture coordinates are `uv`: the light slot's set through its own transform, then
/// through the light map's scale and offset, as the standard material reads it.
fn light_map_place(m: Material, id: u32, uv: vec4f) -> vec2f {
    let second = (u32(m.strengths.z) & (SECOND_UV << LIGHT_SLOT)) != 0u;
    let rows = material_map_uv(id, LIGHT_SLOT);
    let at = map_place(rows.u, rows.v, select(uv.xy, uv.zw, second));
    let place = material_light_map_uv(id);
    return at * place.xy + place.zw;
}

/// The radiance of light map texel `texel` of a material whose values are `m`, decoded from RGBM
/// where the material says so, as the standard material decodes it.
fn radiance_of(m: Material, texel: vec4f) -> vec3f {
    if (u32(m.strengths.z) & LIGHT_MAP_RGBM) != 0u {
        return srgb_to_linear(texel.rgb * texel.a * 8.0);
    }
    return texel.rgb;
}

#ifdef PARALLAX
/// The texture coordinates of the fragment `in`, first then second, with the set that the
/// displacement map reads moved by parallax's march, as the standard material moves them. The
/// march runs along the normal that the standard material shades with: the face's for flat
/// shading, else the interpolated one, turned to the side that the pixel shows by `front`. The
/// march reads derivatives, so the caller runs it in uniform control flow.
fn parallax_uv(in: VertexOut, front: bool) -> vec4f {
    let eye = frame.camera_eye;
    let to_view = normalize(eye.xyz - in.relative * eye.w);
    let along_x = dpdx(in.relative);
    let along_y = dpdy(in.relative);
    let face = normalize(cross(along_x, along_y));
    let face_normal = select(-face, face, dot(face, to_view) >= 0.0);
    let outside = mesh_outside(in.material, front);
    let smooth_normal = normalize(in.normal) * select(-1.0, 1.0, outside);
    let flat_shading = (u32(material_of(in.material).strengths.z) & FLAT_SHADING) != 0u;
    let normal = select(smooth_normal, face_normal, flat_shading);
    let rows = material_map_uv(in.material, NORMAL_SLOT);
    let relief = parallax_moves(
        in.material, rows.u, rows.v, in.uv.xy, dpdx(in.uv.xy), dpdy(in.uv.xy), in.uv.zw,
        dpdx(in.uv.zw), dpdy(in.uv.zw), normal, to_view, along_x, along_y, in.heights,
        vec3f(0.0),
    );
    return in.uv + relief[0];
}
#endif

/// The light-map view's linear color at the fragment `in` of a material that draws its light map,
/// whose first and second texture coordinates are `uv`.
fn light_map_color(in: VertexOut, uv: vec4f) -> vec3f {
    let m = material_of(in.material);
    let layer = m.more_maps.y;
    if !map_ready(layer) {
        return srgb_to_linear(NOTHING_SHOWN);
    }
    let at = light_map_place(m, in.material, uv);
#ifdef DEBUG_VIEW_LOW
    let direction = material_light_map_direction(in.material);
    if direction < 0.0 {
        return srgb_to_linear(NOTHING_SHOWN);
    }
    // A direction in the light map's own texture lies in a mip level of its layer.
    var texel: vec4f;
    if direction >= LIGHT_MAP_DIRECTION_SAME {
        texel = map_texel(layer, at, direction - LIGHT_MAP_DIRECTION_SAME);
    } else {
        texel = map_texel(direction, at, 0.0);
    }
    return srgb_to_linear(texel.rgb);
#else
#ifdef DEBUG_VIEW_HIGH
    // The sample at the center of the texel under the pixel reads that texel alone through the
    // linear filter, so the marked pixels cover each zero texel exactly.
    let size = map_size(layer);
    let cell = clamp(floor(at * size), vec2f(0.0), size - 1.0);
    let stored = radiance_of(m, map_texel(layer, (cell + 0.5) / size, 0.0));
    if all(stored == vec3f(0.0)) {
        return srgb_to_linear(ZERO_TEXEL);
    }
    // The threshold is the decoded radiance after the file's scale, as the pixel probe reads it.
    let scale = material_light_map_bake_scale(in.material);
    let lit = stored * scale;
    // A texel below the black threshold draws black even though it is not zero, so the view marks
    // it apart from the zero texels.
    if max(max(lit.r, lit.g), lit.b) < NEAR_BLACK {
        return srgb_to_linear(NEAR_BLACK_TEXEL);
    }
    return vec3f(luminance(stored * m.strengths.y));
#else
    // The view shows the radiance that the lit shader reads, so the material's least radiance
    // floors it here as it does there.
    let radiance = radiance_of(m, map_texel(layer, at, 0.0));
    let least = material_light_map_min_radiance(in.material);
    return select(radiance, max(radiance, vec3f(least)), least > 0.0) * m.strengths.y;
#endif
#endif
}
#endif

#ifdef LOD_FADE
/// The level code that the culling wrote beside the instance that this vertex shader invocation
/// draws: its level, a mark for a hidden source, the share of a fading band that it keeps and the
/// band's side. WebGPU carries it in the copy's fourth id, and WebGL2 in the word after the
/// instance's entry in the index list.
fn instance_level_code(i: InstanceIn) -> u32 {
#ifdef WEBGL2
    let record = draw_record(i);
    let index_row = (1u << INDEX_ROW_SHIFT) - 1u;
    let slot = record.x + i.instance * 2u + 1u;
    return textureLoad(visible, vec2u(slot & index_row, slot >> INDEX_ROW_SHIFT), 0).x;
#else
    return i.ids.w;
#endif
}
#endif

/// The vertex attributes that the template reads: every vertex format has both.
struct VertexIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
#ifdef MAPS
    @location(2) uv0: vec2f,
    /// The second texture coordinates, or the first on a mesh without a second set.
    @location(3) uv1: vec2f,
#endif
#ifdef SKIN
    @location(6) joints: vec4u,
    @location(7) weights: vec4f,
#endif
#ifdef MORPH
    @location(8) morph: vec2f,
#endif
}

struct VertexOut {
    /// Invariant, so the depth prepass finds the same depth for each vertex as this template.
    @invariant @builtin(position) clip: vec4f,
    @location(0) normal: vec3f,
    /// The clip position's z and w, before any depth mode maps them.
    @location(1) depth: vec2f,
    @location(2) @interpolate(flat, either) material: u32,
    /// The position relative to the camera, which the shadows view looks up in the shadow map.
    @location(3) relative: vec3f,
#ifdef DEBUG_VIEW_LEVELS
#ifdef LOD_FADE
    /// The level code of the instance, and the phase of its dither in a fading band, which the
    /// levels view reads.
    @location(4) @interpolate(flat, either) level_code: u32,
    @location(5) @interpolate(flat, either) level_phase: u32,
#endif
#endif
#ifdef MAPS
    /// The first texture coordinates, then the second, which the light-map views read.
    @location(6) uv: vec4f,
#endif
#ifdef PARALLAX
    /// The displacement map's scale, and the height up its relief at which the drawn surface lies,
    /// in world units, which parallax's march starts from.
    @location(7) heights: vec2f,
#endif
}

@vertex
fn vs(v: VertexIn, i: InstanceIn) -> VertexOut {
    let found = find_instance(i);
    var out: VertexOut;
#ifdef MORPH
    let rest = morph_vertex(found, v.morph, Morphed(mesh_position(v.position), v.normal, vec3f(0.0), vec4f(1.0)));
    let rest_position = rest.position;
    let rest_normal = rest.normal;
#else
    let rest_position = mesh_position(v.position);
    let rest_normal = v.normal;
#endif
#ifdef SKIN
    let skin = skin_of(found, v.joints, v.weights);
    let position = skinned_point(skin, rest_position);
    let normal = skinned_direction(skin, rest_normal);
#else
    let position = rest_position;
    let normal = rest_normal;
#endif
    out.relative = relative_position(found, position);
    out.normal = world_normal(found, normal);
#ifdef PARALLAX
    // The view draws the mesh where it lies, which the displacement map moves by nothing.
    let direction = world_direction(found, normalize(normal));
    out.heights = relief_heights(direction, custom_value(found.material, 0u), 0.0);
#endif
    out.clip = clip_of(found, out.relative);
    out.depth = out.clip.zw;
    out.material = instance_material(found);
#ifdef MAPS
    out.uv = vec4f(mesh_uv(v.uv0), mesh_second_uv(v.uv1));
#endif
#ifdef DEBUG_VIEW_LEVELS
#ifdef LOD_FADE
    out.level_code = instance_level_code(i);
    out.level_phase = lod_hash(found.source);
#endif
#endif
    return out;
}

/// The depth view's gray: 1 at the near plane, 0 at the far plane.
fn depth_gray(depth: vec2f) -> f32 {
    let near = frame.camera_range.x;
    let far = frame.camera_range.y;
    // An orthographic camera's view rays are parallel, and its reversed depth is linear.
    if frame.camera_position.w == 0.0 {
        return clamp(depth.x / depth.y, 0.0, 1.0);
    }
    // A perspective camera's clip w is the distance along its view.
    let distance = max(depth.y, near);
    return clamp(1.0 - log(distance / near) / log(far / near), 0.0, 1.0);
}

#ifdef RECEIVE_SHADOWS
#ifdef DEBUG_VIEW_HIGH
/// The least shadow factor of the spot and point lights that reach `relative` and light the side
/// `normal` shows, from 0 in full shadow to 1 in full light. A light that has no tile, that lies
/// out of reach or that the surface faces away from gives nothing, so a surface that no local
/// light lights is fully lit.
fn local_shadow(relative: vec3f, normal: vec3f) -> f32 {
    let seen = relative + frame.shadow_origin.xyz;
    let found = cluster_lights(relative);
    var least = 1.0;
    for (var k = 0u; k < found.y; k++) {
        let light = light_of(grid_word(found.x + k));
        if bitcast<u32>(light.penumbra.y) >= KIND_RECT {
            continue;
        }
        let tile = light.penumbra.w;
        if tile <= 0.5 {
            continue;
        }
        let offset = light.position_range.xyz - relative;
        let gap = length(offset);
        if gap > light.position_range.w {
            continue;
        }
        let to_light = offset / max(gap, 1e-6);
        if dot(normal, to_light) <= 0.0 {
            continue;
        }
        // A spot light's tile covers the square around its cone, so its corners hold surfaces that
        // the cone does not light. A point light's cone cosine lies below every direction's.
        if dot(-to_light, light.direction_cone.xyz) < light.direction_cone.w {
            continue;
        }
        least = min(least, light_shadow(u32(tile) - 1u, seen, normal, normal, to_light, gap));
    }
    return least;
}
#endif
#endif

/// The color of level `level`, or the striped marker of a source that the size rule or a draw
/// range hid, at `pixel`.
fn tint(level: u32, hidden: bool, pixel: vec2f) -> vec3f {
    if hidden {
        let cell = (u32(pixel.x) >> 2u) ^ (u32(pixel.y) >> 2u);
        return srgb_to_linear(select(HIDDEN_DARK, HIDDEN_LIGHT, (cell & 1u) == 0u));
    }
    return srgb_to_linear(level_color(level));
}

@fragment
#ifdef PARALLAX
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#else
fn fs(in: VertexOut) -> @location(0) vec4f {
#endif
#ifdef LIGHT_MAP_VIEW
#ifdef MAPS
#ifdef PARALLAX
    let uv = parallax_uv(in, front);
#else
    let uv = in.uv;
#endif
#ifdef DEBUG_VIEW_LOW
#ifdef DEBUG_VIEW_HIGH
    let linear = srgb_to_linear(FELL_BACK);
#else
    let linear = light_map_color(in, uv);
#endif
#else
    let linear = light_map_color(in, uv);
#endif
#else
    let linear = srgb_to_linear(NOTHING_SHOWN);
#endif
#else
#ifdef DEBUG_VIEW_LEVELS
#ifdef LOD_FADE
    // The code's low bits name the level, its next bit marks a hidden source, and its upper bits
    // carry the share of the fading band that the level keeps, with the band's side.
    let level = in.level_code & 15u;
    let hidden = (in.level_code & 16u) != 0u;
    let share = f32((in.level_code >> 5u) & 63u) / 63.0;
    let fade = select(-share, share, (in.level_code & (1u << 11u)) == 0u);
    if !lod_kept(fade, in.clip.xy, in.level_phase) {
        discard;
    }
    let linear = tint(level, hidden, in.clip.xy);
#else
    // The levels view's builds always read the level codes, so this build never draws.
    let linear = vec3f(0.0);
#endif
#else
#ifdef RECEIVE_SHADOWS
#ifdef DEBUG_VIEW_LOW
    let lit = 1.0;
#else
#ifdef DEBUG_VIEW_HIGH
    // The spot and point lights' coverage, over the surface's own normal.
    let lit = local_shadow(in.relative, normalize(in.normal));
#else
    // A surface that faces away from the sun gets none of its light, so it shows full shadow, as
    // lit shading darkens it, and the depth tests of its own back faces never show.
    let normal = normalize(in.normal);
    let to_light = -frame.sun_direction.xyz;
    let lit = select(0.0, sun_shadow(in.relative, normal, normal, to_light), dot(normal, to_light) > 0.0);
#endif
#endif
    let linear = srgb_to_linear(vec3f(lit));
#else
#ifdef DEBUG_VIEW_HIGH
#ifdef DEBUG_VIEW_LOW
    let linear = material_of(in.material).color.rgb;
#else
    let linear = OVERDRAW_STEP;
#endif
#else
#ifdef DEBUG_VIEW_LOW
    let linear = srgb_to_linear(vec3f(depth_gray(in.depth)));
#else
    let linear = srgb_to_linear(normalize(in.normal) * 0.5 + 0.5);
#endif
#endif
#endif
#endif
#endif
    return finish(linear, in.clip.xy);
}
