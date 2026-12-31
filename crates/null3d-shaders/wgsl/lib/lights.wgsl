#define_import_path null3d::lights
#ifdef AREA_LIGHTS
#import null3d::area_lights::{range_window, rectangle_light, tube_light}
#import null3d::tables::{AreaTerms, area_terms}
#endif
#import null3d::cubemap::{octahedral_point, octahedral_uv}
#import null3d::lighting::{PbrMaterial, Reflected, distance_attenuation, spot_attenuation}
#ifndef CUSTOM
#import null3d::lighting::brdf_lambert
#import null3d::object_parts::light_under_surface
#endif
#ifdef HALF
#import null3d::half::{direct_light}
#else
#import null3d::lighting::{direct_light}
#endif
#import null3d::mesh::{frame}
#import null3d::tables::{image_of, light_image}
#ifdef RECEIVE_SHADOWS
#import null3d::shadows::{light_shadow_color}
#endif
#ifdef TRANSLUCENCY
#import null3d::translucency::{gather_back_light, lit_side}
#endif
#ifdef COAT_SHEEN
#import null3d::coat_sheen::{layered_light}
#endif

// The point and spot lights of clustered forward shading. Each frame the engine cuts the camera's
// view into clusters: tiles across the view, in slices along it that grow with distance. For each
// cluster it lists the point and spot lights whose ranges reach it. A surface finds its cluster
// from its position and lights itself with that cluster's lights alone, so its loop stays short
// with hundreds of lights in view.
//
// Two bindings of the frame's group hold the lists. The light grid at binding 7 holds an eight-word
// header, one 32-bit word per cluster, then the light index list. A cluster's word holds where its
// lights start in the grid in its low START_BITS bits, and how many there are in the bits above.
// The light list at binding 8 holds the lights, five vectors each. On WebGPU both are storage
// buffers that fragment shaders read. On WebGL2 (the WEBGL2 builds) both share one data texture of
// 32-bit integers at binding 7, read with `textureLoad`, so they take one texture unit: the lights
// in the columns from its first, five texels each, and the grid in the columns after them, four
// words per texel. On WebGPU the header finds a position's slice, because the light clustering fits
// the slices on the GPU; on WebGL2 the frame's `cluster_depth` and `cluster_grid` do.

/// Bits of a cluster's word that hold where its lights start in the light grid.
const START_BITS: u32 = 23u;
/// The words of the light grid's header, before the clusters' words: the slicing that finds a
/// position's slice.
const HEADER_WORDS: u32 = 8u;

/// The kind of a rectangle light's record: the core's `RECT`. Kinds from it on are area lights.
const KIND_RECT: u32 = 6u;
/// The kind of a tube light's record: the core's `TUBE`.
const KIND_TUBE: u32 = 7u;

/// A point or spot light, as the light list holds it. Colors are linear and include the
/// intensity. A point light shines in every direction: its cone cosines let every direction
/// through. An area light's record keeps its shape where a point or spot light keeps its decay
/// and cone (see `area_across`).
struct PointLight {
    /// The position relative to the camera, and the range in meters where the light ends.
    position_range: vec4f,
    /// The color, and how fast the light fades with distance.
    color_decay: vec4f,
    /// The direction a spot light's light travels, or the way that a point light's pattern takes as
    /// straight down, and the cosine of the angle of the cone's edge.
    direction_cone: vec4f,
    /// The cosine of the angle where a spot light's penumbra starts, then the light's kind and row,
    /// which are for the engine, then its first tile in the shadow atlas plus one, or 0 when it
    /// has none.
    penumbra: vec4f,
    /// The up axis that a spot light's image reads with, or the way where the horizontal angles of a
    /// point light's pattern start, or zero for a light without either, then the
    /// image's place in the light tables: its layer plus one in the low bits, and the number of
    /// its size above them (see null3d::tables's image_of), or 0 when the light shows none.
    up_image: vec4f,
}

#ifdef WEBGL2
/// Lights per row of the light data texture are 1 << LIGHT_ROW_SHIFT, five texels each, from its
/// first column.
const LIGHT_ROW_SHIFT: u32 = 8u;
/// Texels of one light record: one per vector of four values.
const LIGHT_TEXELS: u32 = 5u;
/// Words of the light grid per row of the light data texture are 1 << WORD_ROW_SHIFT, four per
/// texel, from column GRID_COLUMN.
const WORD_ROW_SHIFT: u32 = 11u;
const GRID_COLUMN: u32 = 1280u;

@group(0) @binding(7) var light_data: texture_2d<u32>;
#else
@group(0) @binding(7) var<storage, read> light_grid: array<u32>;
@group(0) @binding(8) var<storage, read> light_list: array<PointLight>;
#endif

/// Word `i` of the light grid.
fn grid_word(i: u32) -> u32 {
#ifdef WEBGL2
    let within = i & ((1u << WORD_ROW_SHIFT) - 1u);
    let at = vec2u(GRID_COLUMN + (within >> 2u), i >> WORD_ROW_SHIFT);
    return textureLoad(light_data, at, 0)[within & 3u];
#else
    return light_grid[i];
#endif
}

/// The header's first four words: the row that gives a position's depth along the view, divided by
/// the depth that adds 1 to the slice depth, and the row's bias.
fn grid_header() -> vec4u {
#ifdef WEBGL2
    return textureLoad(light_data, vec2u(GRID_COLUMN, 0u), 0);
#else
    return vec4u(light_grid[0], light_grid[1], light_grid[2], light_grid[3]);
#endif
}

/// The header's next four words: the slices per doubling, 1 when the slicing is fitted to the
/// depth, the slice start and the depth that adds 1 to the slice depth.
fn grid_header_more() -> vec4u {
#ifdef WEBGL2
    return textureLoad(light_data, vec2u(GRID_COLUMN + 1u, 0u), 0);
#else
    return vec4u(light_grid[4], light_grid[5], light_grid[6], light_grid[7]);
#endif
}

/// Light `i` of the light list.
fn light_of(i: u32) -> PointLight {
#ifdef WEBGL2
    let row = (1u << LIGHT_ROW_SHIFT) - 1u;
    let at = vec2u((i & row) * LIGHT_TEXELS, i >> LIGHT_ROW_SHIFT);
    return PointLight(
        bitcast<vec4f>(textureLoad(light_data, at, 0)),
        bitcast<vec4f>(textureLoad(light_data, at + vec2u(1u, 0u), 0)),
        bitcast<vec4f>(textureLoad(light_data, at + vec2u(2u, 0u), 0)),
        bitcast<vec4f>(textureLoad(light_data, at + vec2u(3u, 0u), 0)),
        bitcast<vec4f>(textureLoad(light_data, at + vec2u(4u, 0u), 0)),
    );
#else
    return light_list[i];
#endif
}

/// True when the range of light `i` of the light list reaches a position relative to the camera. A
/// cluster is larger than a pixel, so it lists lights that miss many of its surfaces. This reads one
/// of the light's five vectors, so a light that misses costs little.
fn light_reaches(i: u32, relative: vec3f) -> bool {
#ifdef WEBGL2
    let row = (1u << LIGHT_ROW_SHIFT) - 1u;
    let at = vec2u((i & row) * LIGHT_TEXELS, i >> LIGHT_ROW_SHIFT);
    let place = bitcast<vec4f>(textureLoad(light_data, at, 0));
#else
    let place = light_list[i].position_range;
#endif
    let offset = place.xyz - relative;
    return dot(offset, offset) < place.w * place.w;
}

#ifdef AREA_LIGHTS
/// An area light's second vector: a rectangle's half side along its Y axis, or a tube's radius
/// and two zeros. Its record keeps it in the places of a spot light's decay and cone cosines,
/// and its first vector, half the rectangle's X side or half the tube's axis, in `direction_cone`.
fn area_across(light: PointLight) -> vec3f {
    return vec3f(light.color_decay.w, light.direction_cone.w, light.penumbra.x);
}

/// The light that a PBR surface reflects from one area light, with `terms` from the tables for the
/// surface's view and roughness.
fn area_light(
    m: PbrMaterial,
    terms: AreaTerms,
    light: PointLight,
    kind: u32,
    relative: vec3f,
    normal: vec3f,
    to_view: vec3f,
) -> Reflected {
    let toward = light.position_range.xyz - relative;
    let gap = length(toward);
    let color = light.color_decay.rgb * (range_window(gap, light.position_range.w) * m.openness);
    let along = light.direction_cone.xyz;
    let across = area_across(light);
    if kind == KIND_TUBE {
        return tube_light(m, terms, normal, to_view, toward, along, across.x, color);
    }
    // A rectangle light keeps its image's record in the place of a spot light's up axis and image.
    return rectangle_light(m, terms, normal, to_view, toward, along, across, color, light.up_image.w);
}
#endif

/// The lights of the cluster that holds a position relative to the camera: where they start in
/// the light grid, and how many there are. A position past the last slice, or in a view whose
/// grid lists no light, has none.
fn cluster_lights(relative: vec3f) -> vec2u {
    let grid = frame.cluster_grid;
    if grid.z == 0.0 {
        return vec2u(0u);
    }
    let clip = frame.view_proj * vec4f(relative, 1.0);
    let tile = clamp(floor((clip.xy / clip.w * 0.5 + 0.5) * grid.xy), vec2f(0.0), grid.xy - 1.0);
#ifdef WEBGL2
    // WebGL2's slicing is the CPU's, in the frame uniform, and its grid lists no fitted slices.
    let slice_depth = max(dot(frame.cluster_depth, vec4f(relative, 1.0)), 1.0);
    let slice = floor(log2(slice_depth) * grid.w);
    if slice >= grid.z {
        return vec2u(0u);
    }
#else
    var slice: f32;
    if frame.cluster_fit.x > 0.5 {
        // The header holds the CPU's slicing, or the slicing that the GPU fitted to the measured
        // depth. A fitted slicing clamps a position past its last slice to the last slice, which
        // stays open, so the position still gets every light that reaches it.
        let row = bitcast<vec4f>(grid_header());
        let more = bitcast<vec4f>(grid_header_more());
        let slice_depth = max(dot(row, vec4f(relative, 1.0)), 1.0);
        slice = max(floor(log2(slice_depth) * more.x), 0.0);
        if more.y > 0.5 {
            slice = min(slice, grid.z - 1.0);
        } else if slice >= grid.z {
            return vec2u(0u);
        }
    } else {
        // The CPU's slicing, in the frame uniform, with no read of the grid's header.
        let slice_depth = max(dot(frame.cluster_depth, vec4f(relative, 1.0)), 1.0);
        slice = floor(log2(slice_depth) * grid.w);
        if slice >= grid.z {
            return vec2u(0u);
        }
    }
#endif
    let tiles = vec2u(grid.xy);
    let cluster = (u32(slice) * tiles.y + u32(tile.y)) * tiles.x + u32(tile.x);
    let word = grid_word(HEADER_WORDS + cluster);
    return vec2u(word & ((1u << START_BITS) - 1u), word >> START_BITS);
}

/// The pattern of a real lamp in one direction: the share of the light's color that it throws along
/// `ray`, the way from the light to the lit place, of any length. `record` names the pattern (see
/// null3d::tables's image_of), `down` is the unit way that the pattern takes as straight down, and
/// `ahead` the unit way where its horizontal angles start. The pattern is an octahedral map of every
/// direction whose middle is `down`. Its folds meet at the largest level alone, and a pattern is
/// smooth, so this reads no other level. `patternToward` in scene/light-pattern.ts gives the same
/// value on the CPU, for code that works out a lamp's light there.
fn lamp_pattern(record: f32, down: vec3f, ahead: vec3f, ray: vec3f) -> vec3f {
    let toward = vec3f(dot(ray, ahead), dot(ray, down), dot(ray, cross(down, ahead)));
    return light_image(record, octahedral_uv(octahedral_point(toward), image_of(record).y), 0.0);
}

/// The picture that a light shows at a surface. A spot light projects it over its cone: the
/// picture's color where the cone's square covers the surface, and white outside the square, where
/// the light shows one color. A point light throws it in every direction, from an octahedral map
/// whose middle lies straight below the light. `relative` is the surface's position relative to the
/// camera, `normal` its unit normal, `to_view` the unit direction toward the camera, and `offset`
/// the way from the surface to the light in meters, whose length sets how large the picture's
/// texels lie there. The light's record holds the picture's layer in the light tables plus one, the
/// number of its size above that, and the axes that it reads with (see null3d::tables's image_of).
fn light_picture(
    light: PointLight,
    relative: vec3f,
    normal: vec3f,
    to_view: vec3f,
    offset: vec3f,
) -> vec3f {
    let forward = light.direction_cone.xyz;
    let up = light.up_image.xyz;
    let ray = -offset;
    let cone_cos = light.direction_cone.w;
    // Every direction lies inside a point light's cone, whose cosine is below -1.
    if (cone_cos < -1.0) {
        return lamp_pattern(light.up_image.w, forward, up, ray);
    }
    let right = cross(forward, up);
    let depth = dot(ray, forward);
    // The half extent of the cone's square, where the map's edge lies, over the depth along the
    // light: the tangent of the cone's half angle.
    let stretch = sqrt(max(1.0 - cone_cos * cone_cos, 0.0)) / max(cone_cos, 1e-4);
    let uv = 0.5 + 0.5 * vec2f(dot(ray, right), dot(ray, up)) / (max(depth, 1e-4) * stretch);
    if (any(abs(uv * 2.0 - 1.0) >= vec2f(1.0))) {
        return vec3f(1.0);
    }
    // The map's texel at the surface covers a share of the cone's square. The level follows the
    // fragment's footprint on the surface against it: farther from the camera, and at a slant,
    // the footprint covers more texels, and the map blurs. A larger map has more texels, so its
    // pictures stay sharp close up.
    let texel = 2.0 * depth * stretch / image_of(light.up_image.w).y;
    let eye = frame.camera_position;
    let camera_distance = mix(1.0, length(eye.xyz - relative), eye.w);
    let pixel = 2.0 * camera_distance / (frame.projection[0][0] * frame.target_size.x);
    let footprint = pixel / max(abs(dot(normal, to_view)), 0.1);
    let level = log2(max(footprint / texel, 1e-6));
    return light_image(light.up_image.w, uv, level);
}

#ifdef CUSTOM_FACE_SHADE
/// The dot product of the mesh's normal and the way to a light at which the fade ends. On a
/// smooth, even shape with a few dozen parts around it, the triangles turn away from the light below
/// this value. A sculpted shape of few triangles can keep some that turn away above it.
const FACE_FADE: f32 = 0.2;

/// The mesh's unit normal, and the share by which a light fades where it turns away, which the
/// fragment shader sets before it gathers the lights.
var<private> face_shade: vec4f;

/// How much of a light that casts shadows reaches the surface, for the unit direction `to_light`:
/// all of it where the mesh's normal clearly faces the light, and none of the fading share where it
/// looks away.
fn face_light(to_light: vec3f) -> f32 {
    return 1.0 - face_shade.w * (1.0 - smoothstep(0.0, FACE_FADE, dot(face_shade.xyz, to_light)));
}
#endif

/// One point or spot light of a cluster, ready for a surface to shade: the unit direction from the
/// surface toward the light, and the light's color after its distance and cone attenuation, its
/// shadow, its picture and the layers. `relative` is the surface's position relative to the
/// camera, `normal` its unit normal, `mesh_normal` that normal before a normal map bends it, which
/// moves a shadow lookup off the surface, `face_normal` the unit normal of the mesh's triangle,
/// turned toward the camera, which moves the lookup off the triangle where it faces away from the
/// light, or zero for a material that casts both faces, and `to_view` the unit direction toward
/// the camera.
struct ClusterSample {
    /// The unit direction from the surface toward the light.
    to_light: vec3f,
    /// The light's color, with its intensity, after the attenuation and shadows that reach the
    /// surface, and after the clear coat and sheen take their share.
    incoming: vec3f,
}

/// The light of one point or spot light of a cluster, in the form that a surface shades it with.
/// In the TRANSLUCENCY builds the light that reaches the surface's back gathers here too, shadowed
/// from the side that it falls on (null3d::translucency), and COAT_SHEEN builds light the clear
/// coat and sheen here (null3d::coat_sheen).
fn cluster_sample(
    light: PointLight,
    relative: vec3f,
    normal: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_view: vec3f,
    tint_shadow: bool,
) -> ClusterSample {
    let offset = light.position_range.xyz - relative;
    let gap = length(offset);
    let to_light = offset / max(gap, 1e-6);
    let fade = distance_attenuation(gap, light.position_range.w, light.color_decay.w);
    let cone = spot_attenuation(
        light.direction_cone.w,
        light.penumbra.x,
        dot(-to_light, light.direction_cone.xyz),
    );
    var strength = fade * cone;
    var shadow = vec3f(1.0);
#ifdef RECEIVE_SHADOWS
    let tile = light.penumbra.w;
    if tile > 0.5 && strength > 0.0 {
        let seen = relative + frame.shadow_origin.xyz;
#ifdef TRANSLUCENCY
        let side = lit_side(mesh_normal, to_light);
#else
        let side = mesh_normal;
#endif
        shadow = light_shadow_color(u32(tile) - 1u, seen, side, face_normal, to_light, gap, tint_shadow);
#ifdef CUSTOM_FACE_SHADE
        strength *= face_light(to_light);
#endif
    }
#endif
    var incoming = light.color_decay.rgb * strength * shadow;
    if (light.up_image.w > 0.5) {
        incoming *= light_picture(light, relative, normal, to_view, offset);
    }
#ifdef COAT_SHEEN
    // The layers gather their light first, and the sheen keeps part of it from the base.
    incoming *= layered_light(normal, to_view, to_light, incoming);
#endif
#ifdef TRANSLUCENCY
    gather_back_light(normal, to_light, incoming);
#endif
    return ClusterSample(to_light, incoming);
}

/// The light that a surface reflects from one direct light, as `direct_light` gives it, with the
/// light that scatters under a standard material's surface (`light_under_surface`).
fn surface_light(
    m: PbrMaterial,
    normal: vec3f,
    to_view: vec3f,
    to_light: vec3f,
    light: vec3f,
    compensation: vec3f,
) -> Reflected {
    var reflected = direct_light(m, normal, to_view, to_light, light, compensation);
#ifndef CUSTOM
    reflected.diffuse = light_under_surface(
        reflected.diffuse,
        m.openness * brdf_lambert(m.diffuse) * light,
        m.specular,
        m.specular_grazing,
        m.roughness,
        normal,
        to_view,
        to_light,
    );
#endif
    return reflected;
}

/// The light that a PBR surface reflects toward the camera from the point, spot and area lights of
/// its cluster, as `direct_light` gives it for each point and spot light, and `area_light` for each
/// area light. `relative` is the surface's position relative to the camera, `normal` its unit
/// normal, `mesh_normal` that normal before a normal map bends it, which moves a shadow lookup off
/// the surface, `face_normal` the unit normal of the mesh's triangle, turned toward the camera, or
/// zero for a material that casts both faces, and `to_view` the unit direction toward the camera.
/// `compensation` comes from `multiscatter_compensation`. In the TRANSLUCENCY builds each light
/// also adds the light that reaches the surface's back, shadowed from the side that it falls on
/// (null3d::translucency).
/// COAT_SHEEN builds each light lights the surface's clear coat and sheen too (null3d::coat_sheen).
/// A shader that adds a lobe of its own for each light walks the cluster itself, since this module
/// cannot call a function of the shader that declares it, and shades each light with
/// `cluster_sample`.
fn clustered_light(
    m: PbrMaterial,
    relative: vec3f,
    normal: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_view: vec3f,
    compensation: vec3f,
    tint_shadow: bool,
) -> Reflected {
    var sum = Reflected(vec3f(0.0), vec3f(0.0));
    let found = cluster_lights(relative);
#ifdef AREA_LIGHTS
    // The area lights' tables for the surface, read with the cluster's first area light.
    var terms = AreaTerms(vec4f(0.0), vec2f(0.0));
    var have_terms = false;
#endif
    for (var k = 0u; k < found.y; k++) {
        let row = grid_word(found.x + k);
        if !light_reaches(row, relative) {
            continue;
        }
        let light = light_of(row);
        let kind = bitcast<u32>(light.penumbra.y);
#ifdef AREA_LIGHTS
        if kind >= KIND_RECT {
            if !have_terms {
                terms = area_terms(dot(normal, to_view), m.roughness);
                have_terms = true;
            }
            let reflected = area_light(m, terms, light, kind, relative, normal, to_view);
            sum.diffuse += reflected.diffuse;
            sum.specular += reflected.specular;
            continue;
        }
#else
        // The light grid lists area lights while any pipeline that shades them draws, which the
        // lit templates do once the scene holds one. This build has no tables to shade them with,
        // and its record's fields hold a rectangle's shape and image layer where a point or spot
        // light keeps its decay, cone and shadow tile, so it leaves those lights out.
        if kind >= KIND_RECT {
            continue;
        }
#endif
        let sample = cluster_sample(light, relative, normal, mesh_normal, face_normal, to_view, tint_shadow);
        // A surface outside a spot light's cone, or in shadow, takes no light from it.
        if all(sample.incoming == vec3f(0.0)) {
            continue;
        }
        let reflected = surface_light(m, normal, to_view, sample.to_light, sample.incoming, compensation);
        sum.diffuse += reflected.diffuse;
        sum.specular += reflected.specular;
    }
    return sum;
}

