enable draw_index;

// Meshes drawn by instance with the standard material: glTF's metallic-roughness model, shaded
// with the formulas of three.js's MeshStandardMaterial. null3d::mesh finds each instance on both
// GPU paths, and null3d::lighting holds the formulas. `light_surface` gathers the scene's lights,
// so the rest of the shader does not change with where the lights come from. null3d::lights finds
// the point and spot lights of each surface's cluster, and null3d::ibl reads the scene's
// environment, which every build reads when the frame's values say the scene has one.
//
// The fragment shader works in two steps. First a surface function fills a `Surface` from a
// `SurfaceInput`: `defaultSurface` reads the material's own values and maps, and a custom
// material's surface function starts from it. Then `shade` lights the surface with the scene's
// lights. Code that reads the material's options belongs in `defaultSurface`, and code that
// lights, shadows, fogs or blends the surface belongs in `shade`, so custom materials get all of
// it. The ALPHA_MASK builds draw nothing where the surface's alpha falls below the material's
// cutoff, the ALPHA_COVERAGE builds fade it there for alpha to coverage, and the ALPHA_HASH builds
// test it against the alpha hash (null3d::cutout). The PREPASS_COVERAGE builds, and the mask entry
// of a build that drops fragments, draw no light: they keep a fragment only where the mask keeps
// every sample of it, and write that fragment's depth for all of them, so the opaque pass drops a
// fragment hidden behind one of them before it pays for the surface's light, and a partly covered
// edge draws as it does without a prepass. A material that blends writes premultiplied color. The RECEIVE_SHADOWS builds dim the sun's light where the main
// directional light's shadows fall. The SKIN builds skin each vertex by its joints (null3d::mesh),
// before the instance's world matrix places it, and the MORPH builds of WebGL2 add its morph
// targets' deltas before that.
//
// The TRANSMISSION builds let light through the surface, as three.js's MeshPhysicalMaterial does
// (null3d::refraction): the light from behind it takes the share of its diffuse light that the
// material's transmission gives. Such materials draw in the transparent pass, after the camera's
// view copied the color of its opaque objects, which they sample. On the 8-bit path, where the copy
// holds display color, the light from behind joins the surface's own light after the tone mapping.
// Custom materials' surfaces have the transmission and the thickness in every build, and the
// builds that let light through only where their WGSL sets the surface's transmission.
//
// The TRANSLUCENCY builds let light through a thin surface, as glTF's diffuse transmission does
// (null3d::translucency): the light that reaches the surface's back shows on its front through the
// material's transmission color, and the front keeps the rest of its diffuse light. In such
// materials the specular maps' slots hold the diffuse transmission maps, which read the same
// channels. Custom materials' surfaces have the diffuse transmission and its color in every build,
// and the builds that let light through a thin surface only where their WGSL names them.
//
// The COAT_SHEEN builds light a clear coat and a sheen above the base, as three.js's
// MeshPhysicalMaterial does (null3d::coat_sheen). In them the map slots of the light map and the
// specular maps hold the coat map, the coat normal map and the sheen map, since a layered material
// has neither, and the row's flags say which channels of the coat and sheen maps apply. A
// transmission or thickness map keeps a row slot of its own, sampling a specular slot's texture
// array at a layer of its own, so it draws beside the specular map of that slot. Custom materials'
// surfaces have the layers' values in every build, and the COAT_SHEEN builds only where their WGSL
// names them.
//
// The SUBSURFACE builds, of the templates of the skin pass, light the surface as the others do and
// write only the diffuse light that scatters under it, after the fog, as the camera's opaque pass
// added it to the scene color, with the material's scatter distances and the view distance
// (null3d::subsurface). The subsurface blur then spreads that light over the skin around each
// pixel. Emitted light and the specular layer stay sharp.
//
// The ROW_VALUES builds draw the rows of instance batches with row values (null3d::mesh): the row's
// color multiplies the vertex color, so it tints the base color and the alpha as three.js's
// instance colors do. It also tints the light through a thin surface. Custom materials read the
// row's own values as `object.values` in both stages. Every shading build hands its fragment stage
// a vertex color, a row's color and, in custom materials, a row's values: white and zeros where it
// has none.
// So the builds with and without them share a fragment stage, which a browser then compiles once.
// The CASTER builds, which only custom materials with a vertex offset, a coverage function or a
// surface alpha have, draw a shadow caster's depth: the vertex shader moves each vertex by the
// offset, then places it as the shadow depth template places a caster's, flattened onto the near
// face of the light's box. A material whose WGSL declares `fn coverage` tests it here, and a
// material whose WGSL sets or reads the surface's alpha runs that alpha here, against the
// material's cutoff, so a card cuts its own shape out of its shadow. Their other pipelines have no
// fragment stage on WebGPU, and on WebGL2 their fragment shader writes nothing that the pass keeps.
// The PICK builds, which also only custom materials with a vertex offset have, draw such an object
// into GPU picking's id target: the vertex shader moves and places each vertex as the shading
// builds do, and the fragment shader writes the instance's ids as the pick template does
// (pick.wgsl). Without them, the pick template would test the scene's depth at the object's place
// before the offset moved it.
//
// The MOTION builds, which only custom materials with a vertex offset have, draw the motion of a
// moving object for the motion pass (decision record D-140, null3d::motion): the vertex shader
// moves each vertex by the offset with this frame's built-in values, and again with the last
// frame's time and `frame.lastFrame` set, places the second with the last frame's matrix, and the
// fragment shader writes the difference on the screen. Like the casters, they test the material's
// alpha only where its WGSL sets or reads the surface's alpha, and cut the mask's holes at the
// cutoff.
//
// The LOD_FADE builds draw a level of detail inside the band where it hands over to the next
// (null3d::mesh): the vertex shader passes on the instance's fade value, and the fragment shader
// keeps the pixels of its side of a 4 × 4 ordered dither, with the alpha test, after every
// derivative.
//
// The MAPS builds sample the material's texture maps: base color, metal-rough, normal, occlusion,
// emissive, light, specular intensity and specular color maps, each a layer of a texture array with
// a sampler, and a material that lets light through reads its transmission and thickness maps
// through the two specular slots' arrays at layers of their own. A map reads
// the first texture coordinates, or the second where the material's flags say so, through the
// material's texture coordinate transform. A map whose image is not on the GPU yet has no layer,
// and the material draws as without it. The normal map bends the normal in a frame from the mesh's
// tangents with VERTEX_TANGENT, and otherwise from how the position and the texture coordinates
// change between pixels, as three.js's getTangentFrame makes it. On WebGPU each map has a texture
// array and a sampler of its own. WebGL2 gives a stage only 16 texture units, so there the maps
// share a few units: maps whose texture arrays and samplers are the same share one, and each map's
// layer in the row also names its unit.
//
// The DECAL builds draw decals: a material projected onto every surface inside an object's box,
// in a pass of their own after the camera's opaque pass. Each draws the back faces of the box's
// mesh, a cube from -0.5 to 0.5 on each axis, through the instance's world matrix. Each pixel
// reads the scene's depth there and at its four neighbors, and finds the surface that the pixel
// shows and the surface's normal, from the neighbor on each axis whose depth lies closer. A pixel
// whose surface lies outside the box draws nothing. The box's x and y axes give the texture
// coordinates, as three.js's DecalGeometry gives them, and the frame of the normal map. The
// material's values then fill the surface as for any mesh, and `shade` lights it. The decal fades
// where the surface turns away from the box's z axis, and near the box's two ends along it. It
// writes its color times its alpha, beside the alpha, which blends over the scene's color. The
// DECAL_TINT builds replace that color with the decal's unlit base color and map, premultiplied by
// the same alpha, for the multiply blend that darkens or tints the lit surface below it. The
// DECAL_GLOSS builds keep the surface's color and add only the decal's specular reflection, with
// an additive blend. A stain draws once with each build (decision record D-543).
// The normal map's slot may hold a height map instead, as the row's flags say. With BUMP_MAP, it is
// a bump map: the BUMP builds bend the normal as three.js's bump mapping does, by the height's
// change from one pixel to the next, against the screen's directions normalized. With HEIGHT_NORMALS, it is the
// displacement map, which bends the normal by its slope in world units, so the light follows the
// vertices that the DISPLACEMENT builds move. Those builds move each vertex along its normal by the
// displacement map, after skinning and morph targets, in the mesh's own space, as three.js's
// displacementMap does. The vertex stage reads the map from a binding of its own in the maps
// group, and its layer, scale, bias and coordinate transform from the material's custom values.
//
// Custom materials build this template with their WGSL added after its last line, and with the
// shader defs CUSTOM and UV0, which reads the first texture coordinates. CUSTOM_SURFACE makes the
// fragment shader call their `fn surface`, and CUSTOM_VERTEX_OFFSET makes the vertex shader move
// each vertex by their `fn vertexOffset`. Their WGSL reads the built-in values `frame`, `camera` and
// `object` of null3d::builtins, which each stage fills under CUSTOM; the frame's uniform block is
// `engine_frame` here. When their WGSL declares `struct Uniforms`, the build adds
// `load_material_uniforms` after it, and CUSTOM_UNIFORMS makes each stage fill `material` with the
// uniforms. When their WGSL declares textures, the build binds them in the maps' bind group and
// adds `load_custom_texture_layers`, which CUSTOM_TEXTURES makes each stage call. Inputs that cost
// something come only to WGSL that reads them: CUSTOM_UV1 reads the second texture coordinates,
// CUSTOM_VERTEX_COLOR reads the mesh's vertex color, which a vertex offset takes as data,
// OBJECT_IDS finds the instance's index and the object's id (null3d::mesh), and OBJECT_MATRICES
// passes the world matrix's rows to the fragment shader, at the locations that only the MAPS and
// ALPHA_HASH builds use otherwise, which moves the alpha hash's place elsewhere. Their WGSL
// shares this file's names, so the template imports library items by name and keeps its own names
// few. It never imports a module whole, which would reserve the module's name
// in their WGSL too. Names that only the MAPS builds declare stay free for custom materials, which
// build without maps.
#import null3d::lighting::{PbrMaterial, dfg_lut, multiscatter_compensation, pbr_material}
#import null3d::lighting::{crack_light, rough_diffuse, specular_aa_kernel, with_specular}
#ifdef HALF
#import null3d::half::{direct_light, indirect_diffuse}
#else
#import null3d::lighting::{direct_light, indirect_diffuse}
#endif
#import null3d::builtins::{camera, fill_builtins, frame, object}
#import null3d::color::srgb_to_linear
#import null3d::globals::{FILL_LIGHT_SLOTS, Material}
#import null3d::surface_term::{diffuse_share}
#ifdef SCENE_DEPTH
#import null3d::depth::{linear_depth, orthographic_depth_to_view_z}
#endif
#import null3d::gtao::{screen_occlusion, screen_read}
#import null3d::ibl::{environment_irradiance, environment_radiance, has_environment}
#ifdef PROBE_GRID
#import null3d::probe_grid::{has_probe_grid, probe_grid_light}
#ifdef TRANSLUCENCY
#import null3d::probe_grid::{probe_grid_behind}
#endif
#endif
#import null3d::ibl::{reflected_direction}
#import null3d::lighting::{bounced_occlusion, horizon_occlusion, indirect_specular, specular_occlusion}
#ifndef CUSTOM_LOBE
#import null3d::lights::{clustered_light}
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#import null3d::lights::{set_cluster_scatter}
#endif
#endif
#endif
#ifndef PARALLAX
#import null3d::ssr::{screen_reflection}
#endif
#ifdef SKIN
#import null3d::mesh::{skin_of, skinned_direction, skinned_point}
#endif
#ifdef MORPH
#import null3d::mesh::{Morphed, morph_vertex}
#endif
#import null3d::mesh::{Instance, InstanceIn, clip_of, find_instance, finish, finish_exposed_material, finish_material, fogged, fragment_color}
#import null3d::mesh::{BLEND_FLAG, NO_PROBES_FLAG, ambient_light, custom_value, frame as engine_frame, keeps_display_color, material_of}
#import null3d::mesh::{material_wetness}
#import null3d::noise::{value3}
#import null3d::mesh::{relative_position, world_normal}
#ifdef CARDS
#import null3d::mesh::{thinned}
#endif
#ifndef DECAL
#import null3d::probes::{has_probes, probe_light}
#endif
#ifdef OBJECT_IDS
#import null3d::mesh::{object_ids}
#endif
#ifdef PICK
/// The key of an instance's source, which GPU picking writes: its slot for an object of the
/// scene, or its row of the data texture that the object ranges name, marked for a streamed row.
fn pick_key(found: Instance) -> u32 {
#ifdef WEBGL2
    // The bit above every resident row marks a row of the streamed data texture.
    return found.source | select(0u, 1u << 31u, found.streamed);
#else
    return found.source;
#endif
}

/// The color that GPU picking's id target holds for a source key: its four bytes, the lowest in
/// red, each as the fraction an 8-bit target stores. A little-endian read of the copy's first four
/// bytes then gives the key itself, as the pick template's copy does.
fn pick_color(key: u32) -> vec4f {
    let bytes = vec4u(
        key & 0xffu,
        (key >> 8u) & 0xffu,
        (key >> 16u) & 0xffu,
        (key >> 24u) & 0xffu,
    );
    return vec4f(bytes) / 255.0;
}
#endif
#ifdef OBJECT_MATRICES
#import null3d::vertex::{affine_matrix, affine_normal_matrix}
#endif
#import null3d::mesh::{RowValues}
#ifdef ROW_VALUES
#import null3d::mesh::{row_values_of}
#endif
#ifdef LOD_FADE
#import null3d::mesh::{instance_lod, lod_kept}
#endif
#ifdef CASTER
#import null3d::mesh::{caster_clip}
#endif
#ifdef TINT
#import null3d::mesh::{material_shadow_attenuation, material_shadow_thickness, material_shadow_transmission}
#endif
#ifdef MOTION
#import null3d::motion::{last_places, last_transform, motion_block}
#import null3d::motion_math::surface_motion
#import null3d::vertex::{transform_point}
#ifndef WEBGL2
#import null3d::motion::{LastIn}
#endif
#endif
#import null3d::vertex::{mesh_position, mesh_second_uv, mesh_uv}
#ifdef MAPS
#import null3d::mesh::{map_layer, map_ready, map_unit, straight_texel, world_direction}
#import null3d::mesh::{material_light_map_direction, material_light_map_uv}
#import null3d::mesh::{MapUvRows, material_map_uv, material_occlusion_direct, material_surface_masks}
#import null3d::material_maps::{NORMAL_SLOT, map_change, map_place}
#ifdef WEBGL2
#import null3d::material_maps::{unit_texel, unit_0_map, unit_1_map, unit_2_map, unit_3_map}
#import null3d::material_maps::{unit_4_map, unit_5_map, unit_0_sampler, unit_1_sampler}
#import null3d::material_maps::{unit_2_sampler, unit_3_sampler, unit_4_sampler, unit_5_sampler}
#endif
#ifdef DISPLACEMENT
#import null3d::material_maps::{height_map, height_sampler, relief_heights}
#endif
#ifdef PARALLAX
#import null3d::material_maps::{parallax_moves}
#endif
#else ifdef TRANSMISSION
#import null3d::mesh::{world_direction}
#else ifdef DECAL
#import null3d::mesh::{world_direction}
#endif
#ifdef TRANSMISSION
#import null3d::mesh::{axis_scales}
#else ifdef TRANSLUCENCY
#import null3d::mesh::{axis_scales}
#endif
#ifdef DECAL
#import null3d::mesh::{clear_share, decal_values}
#ifdef TONE_MAP
#import null3d::tonemap::{encode}
#endif
#endif
#ifdef TRANSMISSION
#import null3d::globals::{MaterialTransmission}
#import null3d::mesh::{NO_FOG, layer_maps_kind_of, material_dispersion, material_transmission, material_volume_layers}
#import null3d::refraction::{transmitted_light}
#ifdef TONE_MAP
#import null3d::fog::{fog_factor}
#import null3d::tonemap::{encode, tone_map, vignette, vignette_place}
#endif
#endif
#ifdef TRANSLUCENCY
#import null3d::globals::{MaterialTransmission}
#import null3d::lighting::{multiscattering}
#import null3d::mesh::{material_translucency, material_transmission}
#import null3d::translucency::{gather_back_light, lit_side, transmitted_diffuse}
#endif
#ifdef SUBSURFACE
#import null3d::fog::{fog_factor}
#import null3d::mesh::{NO_FOG, material_subsurface}
#import null3d::subsurface::{skin_texel}
#endif
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
#import null3d::lighting::brdf_lambert
#import null3d::mesh::{material_subsurface}
#import null3d::subsurface::{scatter_direct_diffuse}
#endif
#endif
#endif
#endif
#ifdef RECEIVE_SHADOWS
#ifdef SHADOW_TINT
#ifndef TRANSMISSION
#ifndef PARALLAX
#import null3d::shadows::{sun_shadow, sun_shadow_factor}
#else
#import null3d::shadows::{sun_shadow}
#endif
#else
#import null3d::shadows::{sun_shadow}
#endif
#else
#import null3d::shadows::{sun_shadow}
#endif
#ifdef CUSTOM_FACE_SHADE
#import null3d::lights::{face_light, face_shade}
#import null3d::shadows::{shadows}
#endif
#ifdef CUSTOM_SUNLIGHT
#import null3d::shadows::{shadows}
#endif
#ifdef PARALLAX
#import null3d::shadows::{shadows}
#endif
#endif
#ifdef COAT_SHEEN
#import null3d::globals::{MaterialCoatSheen}
#import null3d::coat_sheen::{Layers, begin_layers, coat_environment, coat_facing, coat_transmittance}
#import null3d::coat_sheen::{finish_layers, layered_ambient, layered_environment, layered_light}
#import null3d::mesh::{material_anisotropy, material_coat_sheen, material_iridescence}
#import null3d::iridescence::{eval_iridescence, schlick_to_reflectance}
#import null3d::math::{rotate_2d}
#endif
#ifdef CUSTOM_LOBE
#import null3d::lighting::{Reflected}
#import null3d::lights::{cluster_lights, cluster_sample, grid_word, light_of, light_reaches}
#import null3d::lights::{KIND_RECT, area_light}
#import null3d::math::{half_vector}
#import null3d::tables::{AreaTerms, area_terms}
#endif
#ifdef CUSTOM_DIFFUSE_NORMAL
#import null3d::lighting::{brdf_lambert, f_schlick}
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
#ifdef WEIGHTED
#import null3d::weighted::{WeightedFragment, weighted_fragment}
#endif
#ifdef MOMENT
#import null3d::moment::{moment_fragment}
#endif
#ifdef MOMENT_COLOUR
#import null3d::moment::{moment_colour_fragment}

/// The moment store that the colour pass reads at each fragment's own pixel (decision record
/// D-261): the four moments that the moment pass summed there, read with `textureLoad` as plain
/// floats. It takes the light probe grid's binding, which the layer's own frame layout leaves out
/// because no moment build reads the grid.
@group(0) @binding(10) var moment_store: texture_2d<f32>;
#endif

/// The bit of a material's flags that lights each triangle with its face's normal.
const FLAT_SHADING: u32 = 1u;

/// The bit of a material's flags that draws only the shadows that fall on the surface, as three.js's
/// `ShadowMaterial` (`flag::SHADOW_CATCHER` in the core).
const SHADOW_CATCHER_FLAG: u32 = 128u;
/// The bit of a material's flags that leaves the surface out of the sun's contact shadows
/// (`flag::NO_CONTACT_SHADOWS` in the core).
const NO_CONTACT_SHADOWS_FLAG: u32 = 1048576u;
/// The bit of a material's flags that draws both faces of each triangle, which both cast shadows
/// (`flag::DOUBLE_SIDED` in the core).
const DOUBLE_SIDED_FLAG: u32 = 524288u;
#ifdef MAPS
/// The bit of a material's flags that says its normal map's slot holds a bump map.
const BUMP_MAP: u32 = 32u;
/// The bit of a material's flags that says its normal map's slot holds its displacement map, whose
/// slope bends the normal.
const HEIGHT_NORMALS: u32 = 64u;
#endif

/// The bit of a material's flags that says its light map holds RGBM texels.
const LIGHT_MAP_RGBM: u32 = 65536u;
/// The bit of a material's flags that drops the diffuse light of the environment, the reflection
/// probes and the probe grid, and keeps their reflection (`flag::NO_ENVIRONMENT_DIFFUSE` in the
/// core), for a surface whose light map holds that light.
const NO_ENVIRONMENT_DIFFUSE_FLAG: u32 = 262144u;
/// The length under which a light map's stored direction leans to the mesh's normal: a quarter of
/// a unit direction. A well-formed bake's directions lie far above it.
const SHORT_DIRECTION: f32 = 0.25;

/// How far from white a blended vertex color still counts as white: 2^-16, which is 0.004 of one
/// level of an 8-bit screen color. The rounding of a constant white in 32-bit interpolation is a
/// few units in its last place, inside this width. It was checked in Chrome on an Apple GPU on
/// WebGPU, compatibility mode and WebGL2. A device that interpolates in lower precision can round
/// further. A wider step, 2^-12, would still be under 0.1 of an 8-bit level.
const WHITE_STEP: f32 = 0.0000152587890625;

/// The base of the row's light map direction that shares the light map's own texture: add the mip
/// level. A map's layer value stays below it, because it is a shared unit times the layer count
/// plus a layer.
const LIGHT_MAP_DIRECTION_SAME: f32 = 4096.0;

/// The row of the material that the pixel shows, which the fragment shader reads once.
var<private> material_row: Material;

/// The id of the material that the pixel shows, which the wetness reads.
var<private> wet_material: u32;

#ifdef DEBUG_CHANNEL
/// The light map's direction weight at the current fragment, which the `lightmap-weight` lit
/// channel draws over two. One without a light map's direction.
var<private> debug_weight: f32 = 1.0;
/// True when the material's directional light map weights the surface at the current fragment.
var<private> debug_has_direction: bool = false;
/// The light that the environment and the reflection probes give the current surface, and the
/// light that the channel's own shading drew, which the `environment-share` lit channel compares.
var<private> debug_environment_light: vec3f = vec3f(0.0);
var<private> debug_total_light: vec3f = vec3f(0.0);
/// The weight view's mark for a surface with no directional light map, as sRGB.
const NOTHING_SHOWN_SRGB: vec3f = vec3f(0.05, 0.1, 0.4);
#endif

#ifdef MAPS
/// The material that the pixel shows, which names the transforms that its row keeps for its maps.
var<private> map_material: u32;
/// True when the pixel's material has hex tiling and a ready displacement map. Its layer lives in
/// the material's custom values; a normal map in its own slot leaves no row flag for it.
var<private> map_displaces: bool;
/// The scale of the light map's texture coordinates along u and v, then their offset along u and
/// v, which the fragment shader reads once.
var<private> light_map_uv: vec4f;
/// The layer of the light map's direction map, a sentinel plus the mip level for a direction in
/// the light map's own texture, or a negative value without one.
var<private> light_map_direction: f32;
#endif

#ifdef ALPHA_HASH
/// The pixel's position in the mesh's own space, where the alpha hash finds its pattern.
var<private> hash_place: vec3f;
#endif

#ifdef LOD_FADE
/// The fade value of the instance's level of detail, which picks the pixels it draws, and the
/// phase of its dither.
var<private> lod: vec2f;
#endif

#ifdef CUSTOM_UNIFORMS
/// The custom material's uniforms, which each stage reads once.
var<private> material: Uniforms;
#endif

#ifdef CUSTOM_SUNLIGHT
#ifdef RECEIVE_SHADOWS
/// How much of the sun's light the surface itself lets reach the pixel, from 0 to 1: a relief's own
/// shade.
var<private> own_sunlight: f32 = 1.0;

/// The share of the sun's light that a pixel gets where the sun's shadows leave `shadow` of it. The
/// surface's own shade joins by the smaller of the two, so a shadow that falls on a joint darkens it
/// once. It follows the strength of the sun's shadow, and a sun without shadows has none.
fn own_share(shadow: f32) -> f32 {
    let strength = select(0.0, shadows.cascades.biases.w, shadows.cascades.forward.w > 0.0);
    return min(shadow, mix(1.0, own_sunlight, strength));
}
#endif
#endif

#ifdef DISPLACEMENT
/// The pixel's displacement per unit of the displacement map, in world units.
var<private> height_scale: f32;
#endif

#ifdef PARALLAX
#ifdef RECEIVE_SHADOWS
/// How much of the sun's light the surface itself lets reach the pixel, from 0 to 1: a relief's own
/// shade.
var<private> own_sunlight: f32 = 1.0;

/// The share of the sun's light that a pixel gets where the sun's shadows leave `shadow` of it. The
/// surface's own shade joins by the smaller of the two, so a shadow that falls on a joint darkens it
/// once. It follows the strength of the sun's shadow, and a sun without shadows has none.
fn own_share(shadow: f32) -> f32 {
    let strength = select(0.0, shadows.cascades.biases.w, shadows.cascades.forward.w > 0.0);
    return min(shadow, mix(1.0, own_sunlight, strength));
}
#endif
/// How far the displacement moved the surface at the pixel, past the bias, in world units.
var<private> surface_height: f32;
/// The material that the pixel shows, whose custom values hold the displacement map's.
var<private> pixel_material: u32;
#endif

#ifdef TRANSMISSION
/// The values of the material that lets light through, which the fragment shader reads once.
var<private> transmission_row: MaterialTransmission;

/// Which family of maps the material keeps in each group of shared slots, two bits each: the light
/// map's, the specular intensity map's and the specular color map's. Bits 6 and 7 say that the
/// transmission and thickness maps read the second texture coordinates.
var<private> layer_maps_kinds: u32;

/// The layers of the material's transmission and thickness maps in the specular slots' texture
/// arrays, which the shader samples through those slots' bindings: the transmission map's layer,
/// then the thickness map's, each negative where the map draws nothing.
var<private> volume_layers: vec2f;

/// The strength of the volume's dispersion, which spreads the light through it over three rays,
/// one per color.
var<private> volume_dispersion: f32;

/// The diffuse light that `light_surface` gathers, of which the light through the surface takes
/// the transmission's share.
var<private> diffuse_light: vec3f;

/// The object's scale along each of its axes.
var<private> object_scale: vec3f;
#else ifdef SUBSURFACE
/// The diffuse light that `light_surface` gathers, which the skin pass writes.
var<private> diffuse_light: vec3f;
#endif

#ifdef SUBSURFACE
/// The material's scatter distances, which the fragment shader reads once.
var<private> subsurface_row: vec4f;
#endif
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
/// Each channel's scatter distance in world units (subsurfaceRadius times its share) and the
/// surface's curvature, one over its radius in world units, all zero while the lookup draws nothing.
var<private> scatter_row: vec4f = vec4f(0.0);
#endif
#endif

#ifdef TRANSLUCENCY
/// The diffuse transmission's color and share, and the volume's values, of the material that lets
/// light through a thin surface, which the fragment shader reads once.
var<private> translucency_row: vec4f;
var<private> volume_row: MaterialTransmission;

/// The ambient, hemisphere and environment light that reaches the surface's back, after
/// occlusion, which `light_surface` gathers.
var<private> back_indirect: vec3f;

/// The object's scale along each of its axes, which turns the volume's thickness into world
/// units.
var<private> object_scale: vec3f;
#endif

#ifdef COAT_SHEEN
/// The values of the layered material's clear coat and sheen, which the fragment shader reads once.
var<private> coat_sheen_row: MaterialCoatSheen;

/// The values of the material's thin film and of its anisotropy, which the fragment shader reads
/// once. A material without either keeps their values at nothing.
var<private> film_row: vec4f;
var<private> anisotropy_row: vec4f;

/// The bit of a material's flags that says it has a thin film above it, whose maps take the light
/// map's and the specular intensity map's slots.
const IRIDESCENCE_FLAG: u32 = 4194304u;
/// The bit of a material's flags that says its specular lobe stretches along its tangent, whose
/// map takes the specular color map's slot.
const ANISOTROPY_FLAG: u32 = 8388608u;
#endif

#ifdef DECAL
/// How much of the decal shows at the pixel, from its fades, which multiplies its alpha.
var<private> decal_fade: f32;

/// How the decal's texture coordinates change across a pixel and up a row, from the surface
/// under the neighboring pixels. Derivatives of the coordinates themselves would jump at the
/// edges of objects, where the surface under the box's face jumps.
var<private> decal_uv_dx: vec2f;
var<private> decal_uv_dy: vec2f;
#endif


#ifdef MAPS
/// The bit of a material's flags for the map of slot 0 on the second texture coordinates; the
/// next slots take the bits above it.
const SECOND_UV: u32 = 256u;

#ifdef TRANSMISSION
/// The row slots of the transmission and thickness maps, after the eight slots that have a binding
/// of their own. Each samples the specular slot's texture array at a layer of its own.
const TRANSMISSION_SLOT: u32 = 8u;
const THICKNESS_SLOT: u32 = 9u;
/// The bits of the layer maps' kinds that say the transmission and thickness maps read the second
/// texture coordinates.
const TRANSMISSION_SECOND_UV: u32 = 64u;
const THICKNESS_SECOND_UV: u32 = 128u;
#endif

#ifdef COAT_SHEEN
/// The bits of a layered material's layer map kinds that say which channels of its coat and
/// sheen maps apply: the coat map's red and green, and the sheen map's color and alpha.
const COAT_MAP: u32 = 256u;
const COAT_ROUGHNESS_MAP: u32 = 512u;
const SHEEN_COLOR_MAP: u32 = 1024u;
const SHEEN_ROUGHNESS_MAP: u32 = 2048u;
/// The bits at which a layered material's layer map kinds name the family of each group of shared
/// slots, in two bits: the light slot's, the specular intensity slot's and the specular color
/// slot's.
const LIGHT_FAMILY_SHIFT: u32 = 0u;
const INTENSITY_FAMILY_SHIFT: u32 = 2u;
const COLOR_FAMILY_SHIFT: u32 = 4u;
#endif

/// The specular maps' factors at the pixel: the specular color map's color, and the specular
/// intensity map's alpha. `with_maps` sets them, and `shade` multiplies the material's specular
/// values by them. They live outside the surface record, which holds no specular values.
var<private> specular_texel: vec4f;
/// How much the occlusion map also shades direct light: zero where no occlusion map draws.
var<private> occlusion_direct: f32;

// The maps' bind group comes after the frame's group. On WebGPU it holds each slot's texture
// array, then each slot's sampler. null3d::material_maps declares the WebGL2 path's shared units
// and the displacement map of both paths.
#ifndef WEBGL2
@group(1) @binding(0) var base_color_map: texture_2d_array<f32>;
@group(1) @binding(1) var metal_rough_map: texture_2d_array<f32>;
@group(1) @binding(2) var normal_map: texture_2d_array<f32>;
@group(1) @binding(3) var occlusion_map: texture_2d_array<f32>;
@group(1) @binding(4) var emissive_map: texture_2d_array<f32>;
@group(1) @binding(5) var light_map: texture_2d_array<f32>;
@group(1) @binding(6) var specular_intensity_map: texture_2d_array<f32>;
@group(1) @binding(7) var specular_color_map: texture_2d_array<f32>;
@group(1) @binding(8) var base_color_sampler: sampler;
@group(1) @binding(9) var metal_rough_sampler: sampler;
@group(1) @binding(10) var normal_sampler: sampler;
@group(1) @binding(11) var occlusion_sampler: sampler;
@group(1) @binding(12) var emissive_sampler: sampler;
@group(1) @binding(13) var light_sampler: sampler;
@group(1) @binding(14) var specular_intensity_sampler: sampler;
@group(1) @binding(15) var specular_color_sampler: sampler;
#endif

/// Pixel rows count upward on WebGL2 and downward on WebGPU, so derivatives along y take this
/// sign to follow three.js, which counts them upward.
#ifdef WEBGL2
const ROWS_UP: f32 = 1.0;
#else
const ROWS_UP: f32 = -1.0;
#endif

/// Where a map reads: texture coordinates, and how they change across a pixel and up a row.
struct MapUv {
    uv: vec2f,
    dx: vec2f,
    dy: vec2f,
}

/// A surface's two texture coordinate sets before any map's own transform, and how each changes
/// across a pixel and up a row. The derivatives come from uniform control flow, so each map
/// transforms them through its own matrix rather than taking derivatives of its own coordinates.
#ifdef MAPS
struct RawUv {
    uv: vec2f,
    uv1: vec2f,
    dx: vec2f,
    dy: vec2f,
    dx1: vec2f,
    dy1: vec2f,
}

/// The transform of the map that the pixel shows in `slot`: the base color map's two rows, which
/// the values that every shader reads hold, or the two rows that the row keeps for another slot.
fn slot_uv_rows(slot: u32) -> MapUvRows {
    if slot == 0u {
        return MapUvRows(material_row.uv_u, material_row.uv_v);
    }
    return material_map_uv(map_material, slot);
}

/// Texture coordinates through a map's transform, with their derivatives.
fn transform_uv(rows: MapUvRows, uv: vec2f, dx: vec2f, dy: vec2f) -> MapUv {
    let at = map_place(rows.u, rows.v, uv);
    return MapUv(at, map_change(rows.u, rows.v, dx), map_change(rows.u, rows.v, dy));
}

/// True when the map of `slot` reads the second texture coordinates. A slot below the volume maps'
/// names its bit in the flags; a volume map's bit sits in the layer maps' kinds. Only a build with
/// transmission has the volume maps' slots, and it returns for them before the flags, whose bits
/// past the last slot below them belong to other flags.
fn reads_second_uv(flags: u32, slot: u32) -> bool {
#ifdef TRANSMISSION
    if (slot == TRANSMISSION_SLOT) {
        return (layer_maps_kinds & TRANSMISSION_SECOND_UV) != 0u;
    }
    if (slot == THICKNESS_SLOT) {
        return (layer_maps_kinds & THICKNESS_SECOND_UV) != 0u;
    }
#endif
    return (flags & (SECOND_UV << slot)) != 0u;
}

/// The coordinates of the map of `slot` through that map's own transform, with their derivatives:
/// the second set where the flags say so, else the first.
fn map_uv(flags: u32, slot: u32, raw: RawUv) -> MapUv {
    let rows = slot_uv_rows(slot);
    if reads_second_uv(flags, slot) {
        return transform_uv(rows, raw.uv1, raw.dx1, raw.dy1);
    }
    return transform_uv(rows, raw.uv, raw.dx, raw.dy);
}
#endif

#ifdef WEBGL2
/// The texel of a map whose layer, as the row holds it, is `layer`, at `at`. The layer also names
/// the shared unit that holds the map.
fn map_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return unit_texel(map_unit(layer), l, at.uv, at.dx, at.dy);
}

// Each map reads through the shared unit that its layer names.
fn base_color_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }
fn metal_rough_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }
fn normal_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }

/// The texel of a map whose layer, as the row holds it, is `layer`, at `at`, read from mip `level`.
fn map_texel_level(layer: f32, at: MapUv, level: f32) -> vec4f {
    let l = map_layer(layer);
    switch map_unit(layer) {
        case 0u: { return textureSampleLevel(unit_0_map, unit_0_sampler, at.uv, l, level); }
        case 1u: { return textureSampleLevel(unit_1_map, unit_1_sampler, at.uv, l, level); }
        case 2u: { return textureSampleLevel(unit_2_map, unit_2_sampler, at.uv, l, level); }
        case 3u: { return textureSampleLevel(unit_3_map, unit_3_sampler, at.uv, l, level); }
        case 4u: { return textureSampleLevel(unit_4_map, unit_4_sampler, at.uv, l, level); }
        default: { return textureSampleLevel(unit_5_map, unit_5_sampler, at.uv, l, level); }
    }
}

/// The size in texels of the top level of the normal map's slot, whose layer is `layer`.
fn normal_size(layer: f32) -> vec2f {
    switch map_unit(layer) {
        case 0u: { return vec2f(textureDimensions(unit_0_map)); }
        case 1u: { return vec2f(textureDimensions(unit_1_map)); }
        case 2u: { return vec2f(textureDimensions(unit_2_map)); }
        case 3u: { return vec2f(textureDimensions(unit_3_map)); }
        case 4u: { return vec2f(textureDimensions(unit_4_map)); }
        default: { return vec2f(textureDimensions(unit_5_map)); }
    }
}
fn occlusion_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }
fn emissive_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }
/// The light map's texel of its top level, which is the radiance: an explicit level 0 keeps
/// minification from reading the direction in its second level.
fn light_texel(layer: f32, at: MapUv) -> vec4f { return map_texel_level(layer, at, 0.0); }
/// The light map's texel of mip `level`, whose layer is `layer`.
fn light_level_texel(layer: f32, at: MapUv, level: f32) -> vec4f {
    return map_texel_level(layer, at, level);
}
fn specular_intensity_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }
fn specular_color_texel(layer: f32, at: MapUv) -> vec4f { return map_texel(layer, at); }
#else
// Each map samples its own texture directly. A switch on the map's slot, though the slot is a
// constant at each call, made every textured draw many times slower in Chrome on Apple GPUs with a
// multisampled target (decision record D-89).
fn base_color_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(base_color_map, base_color_sampler, at.uv, l, at.dx, at.dy);
}
fn metal_rough_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(metal_rough_map, metal_rough_sampler, at.uv, l, at.dx, at.dy);
}
fn normal_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(normal_map, normal_sampler, at.uv, l, at.dx, at.dy);
}
fn normal_size(layer: f32) -> vec2f {
    return vec2f(textureDimensions(normal_map));
}
fn occlusion_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(occlusion_map, occlusion_sampler, at.uv, l, at.dx, at.dy);
}
fn emissive_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(emissive_map, emissive_sampler, at.uv, l, at.dx, at.dy);
}
fn light_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleLevel(light_map, light_sampler, at.uv, l, 0.0);
}
fn light_level_texel(layer: f32, at: MapUv, level: f32) -> vec4f {
    let l = map_layer(layer);
    return textureSampleLevel(light_map, light_sampler, at.uv, l, level);
}
fn specular_intensity_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(specular_intensity_map, specular_intensity_sampler, at.uv, l, at.dx, at.dy);
}
fn specular_color_texel(layer: f32, at: MapUv) -> vec4f {
    let l = map_layer(layer);
    return textureSampleGrad(specular_color_map, specular_color_sampler, at.uv, l, at.dx, at.dy);
}
#endif

/// One copy that a hex-tiled map reads, and the turn that its cell gave the map's coordinates.
struct HexTap {
    at: MapUv,
    cs: f32,
    sn: f32,
}

/// The three copies that a hex-tiled map reads, the first coordinates and their weights. When `on`
/// is false the first copy is the ordinary single read and the weights are unused.
struct HexTaps {
    base: MapUv,
    a: HexTap,
    b: HexTap,
    c: HexTap,
    weight: vec3f,
    on: bool,
}

/// The hash of a hex cell, as three numbers from 0 up to 1, the same bits on every GPU.
fn hex_hash(cell: vec2i) -> vec3f {
    let seed = vec3u(bitcast<u32>(cell.x), bitcast<u32>(cell.y), 0u);
    var p = seed * 1664525u + 1013904223u;
    p.x += p.y * p.z;
    p.y += p.z * p.x;
    p.z += p.x * p.y;
    p ^= p >> vec3u(16u);
    p.x += p.y * p.z;
    p.y += p.z * p.x;
    p.z += p.x * p.y;
    return vec3f(f32(p.x >> 8u), f32(p.y >> 8u), f32(p.z >> 8u)) / 16777216.0;
}

/// The center in map coordinates of triangular-lattice cell `(i, j)`, whose basis vectors are
/// `(1, 0)` and `(1/2, sqrt(3)/2)` scaled by `inv_scale`.
fn hex_center(cell: vec2i, inv_scale: f32) -> vec2f {
    let at = vec2f(f32(cell.x) + 0.5 * f32(cell.y), f32(cell.y) * 0.8660254037844386);
    return at * inv_scale;
}

/// One cell's rotated and shifted read of `base`, around `center`: its coordinates, their changes
/// across the pixel and up the row, and the cell's turn.
fn hex_tap(base: MapUv, center: vec2f, cell: vec2i, strength: f32) -> HexTap {
    let r = hex_hash(cell);
    let angle = r.x * 6.283185307179586 * strength;
    let cs = cos(angle);
    let sn = sin(angle);
    let rel = base.uv - center;
    let offset = (vec2f(r.y, r.z) - 0.5) * strength;
    let uv = vec2f(cs * rel.x - sn * rel.y, sn * rel.x + cs * rel.y) + center + offset;
    let dx = vec2f(cs * base.dx.x - sn * base.dx.y, sn * base.dx.x + cs * base.dx.y);
    let dy = vec2f(cs * base.dy.x - sn * base.dy.y, sn * base.dy.x + cs * base.dy.y);
    return HexTap(MapUv(uv, dx, dy), cs, sn);
}

/// The three hex-tiled reads of `base`: the three lattice centers of the Delaunay triangle that
/// holds the pixel, and their barycentric weights. The weights are continuous across the triangle
/// edges and add up to one. A strength of zero, or a bad scale, reads the map once.
fn hex_taps(base: MapUv, strength: f32, scale: f32) -> HexTaps {
    let flat = HexTap(base, 1.0, 0.0);
    let off = HexTaps(base, flat, flat, flat, vec3f(1.0, 0.0, 0.0), false);
    if !(strength > 0.0) || !(scale > 0.0) {
        return off;
    }
    let inv_scale = 1.0 / scale;
    let q = base.uv * scale;
    let v = q.y * 1.1547005383792517;
    let u = q.x - 0.5 * v;
    let cell = vec2i(floor(vec2f(u, v)));
    let f = vec2f(u, v) - vec2f(f32(cell.x), f32(cell.y));
    var i0 = cell;
    var i1 = cell + vec2i(1, 0);
    var i2 = cell + vec2i(0, 1);
    var weight = vec3f(1.0 - f.x - f.y, f.x, f.y);
    if f.x + f.y > 1.0 {
        i0 = cell + vec2i(1, 0);
        i1 = cell + vec2i(0, 1);
        i2 = cell + vec2i(1, 1);
        weight = vec3f(1.0 - f.y, 1.0 - f.x, f.x + f.y - 1.0);
    }
    return HexTaps(
        base,
        hex_tap(base, hex_center(i0, inv_scale), i0, strength),
        hex_tap(base, hex_center(i1, inv_scale), i1, strength),
        hex_tap(base, hex_center(i2, inv_scale), i2, strength),
        weight,
        true,
    );
}

/// True when the material's maps can turn in hex cells. A height map in the normal map's slot
/// drives vertex displacement or relief on the mesh's own grid; a displacement map moves vertices
/// and relief even beside a normal map, where no row flag marks it; and a baked light map holds
/// world-space light. None can turn with the color pattern, so those materials keep the plain
/// read. A decal projects its maps over a box rather than tiling them, so its maps keep the plain
/// read too. So does a material that cuts holes by its alpha: its shadow and its motion read the
/// map once (shadow_depth.wgsl and motion.wgsl), and turned copies would cut other holes here.
fn hex_material_ok(flags: u32) -> bool {
#ifdef DECAL
    return false;
#else ifdef ALPHA_MASK
    return false;
#else
    if (flags & (BUMP_MAP | HEIGHT_NORMALS)) != 0u {
        return false;
    }
    if map_displaces {
        return false;
    }
#ifndef COAT_SHEEN
    if map_ready(material_row.more_maps.y) {
        return false;
    }
#endif
    return true;
#endif
}

/// True when the material's hex tiling is on, the scale can place cells, and its maps can turn.
fn hex_active(flags: u32) -> bool {
    return material_row.hex_strength > 0.0 && material_row.hex_scale > 0.0 && hex_material_ok(flags);
}

/// The hex taps of the map in `slot`.
fn hex_map_taps(flags: u32, slot: u32, raw: RawUv) -> HexTaps {
    let strength = select(0.0, material_row.hex_strength, hex_active(flags));
    return hex_taps(map_uv(flags, slot, raw), strength, material_row.hex_scale);
}

/// A map sampled at `taps`, weighted, when hex tiling is on; otherwise the first tap alone.
fn mix_hex(a: vec4f, b: vec4f, c: vec4f, weight: vec3f) -> vec4f {
    return a * weight.x + b * weight.y + c * weight.z;
}

fn hex_metal_rough(flags: u32, raw: RawUv) -> vec4f {
    let t = hex_map_taps(flags, 1u, raw);
    let layer = material_row.maps.y;
    if !t.on {
        return metal_rough_texel(layer, t.a.at);
    }
    return mix_hex(
        metal_rough_texel(layer, t.a.at),
        metal_rough_texel(layer, t.b.at),
        metal_rough_texel(layer, t.c.at),
        t.weight,
    );
}

/// The occlusion map's texel. `once` reads it without hex cells: a surface mask is baked for one
/// model's own shape, so a turned copy of it would put its moss and wear in the wrong places.
fn hex_occlusion(flags: u32, raw: RawUv, once: bool) -> vec4f {
    let strength = select(0.0, material_row.hex_strength, !once && hex_active(flags));
    let t = hex_taps(map_uv(flags, 3u, raw), strength, material_row.hex_scale);
    let layer = material_row.maps.w;
    if !t.on {
        return occlusion_texel(layer, t.a.at);
    }
    return mix_hex(
        occlusion_texel(layer, t.a.at),
        occlusion_texel(layer, t.b.at),
        occlusion_texel(layer, t.c.at),
        t.weight,
    );
}

fn hex_emissive(flags: u32, raw: RawUv) -> vec4f {
    let t = hex_map_taps(flags, 4u, raw);
    let layer = material_row.more_maps.x;
    if !t.on {
        return emissive_texel(layer, t.a.at);
    }
    return mix_hex(
        emissive_texel(layer, t.a.at),
        emissive_texel(layer, t.b.at),
        emissive_texel(layer, t.c.at),
        t.weight,
    );
}

fn hex_light(flags: u32, raw: RawUv) -> vec4f {
    let t = hex_map_taps(flags, 5u, raw);
    let layer = material_row.more_maps.y;
    if !t.on {
        return light_texel(layer, t.a.at);
    }
    return mix_hex(
        light_texel(layer, t.a.at),
        light_texel(layer, t.b.at),
        light_texel(layer, t.c.at),
        t.weight,
    );
}

fn hex_specular_intensity(layer: f32, flags: u32, slot: u32, raw: RawUv) -> vec4f {
    let t = hex_map_taps(flags, slot, raw);
    if !t.on {
        return specular_intensity_texel(layer, t.a.at);
    }
    return mix_hex(
        specular_intensity_texel(layer, t.a.at),
        specular_intensity_texel(layer, t.b.at),
        specular_intensity_texel(layer, t.c.at),
        t.weight,
    );
}

fn hex_specular_color(layer: f32, flags: u32, slot: u32, raw: RawUv) -> vec4f {
    let t = hex_map_taps(flags, slot, raw);
    if !t.on {
        return specular_color_texel(layer, t.a.at);
    }
    return mix_hex(
        specular_color_texel(layer, t.a.at),
        specular_color_texel(layer, t.b.at),
        specular_color_texel(layer, t.c.at),
        t.weight,
    );
}

/// The anisotropy direction map at `raw` through hex tiling. Each tap's direction is turned back
/// into the first coordinates before the directions are weighted, so the map's flow follows its
/// texture. Where the turned directions cancel, the lobe fades with the summed length and the
/// first tap keeps a unit fallback direction, so no zero direction reaches the shading. With hex
/// tiling off, the single read is unchanged.
fn hex_anisotropy(layer: f32, flags: u32, raw: RawUv) -> vec4f {
    let t = hex_map_taps(flags, 7u, raw);
    let a = specular_color_texel(layer, t.a.at);
    if !t.on {
        return a;
    }
    let b = specular_color_texel(layer, t.b.at);
    let c = specular_color_texel(layer, t.c.at);
    let da = vec2f(a.rg * 2.0 - 1.0);
    let db = vec2f(b.rg * 2.0 - 1.0);
    let dc = vec2f(c.rg * 2.0 - 1.0);
    let turned_a = vec2f(t.a.cs * da.x + t.a.sn * da.y, -t.a.sn * da.x + t.a.cs * da.y);
    let first_size = length(turned_a);
    let first = select(vec2f(1.0, 0.0), turned_a / max(first_size, 1e-6), first_size > 1e-6);
    let turned = turned_a * t.weight.x
        + vec2f(t.b.cs * db.x + t.b.sn * db.y, -t.b.sn * db.x + t.b.cs * db.y) * t.weight.y
        + vec2f(t.c.cs * dc.x + t.c.sn * dc.y, -t.c.sn * dc.x + t.c.cs * dc.y) * t.weight.z;
    let size = length(turned);
    let direction = select(first, turned / max(size, 1e-6), size > 1e-3);
    let mixed = mix_hex(a, b, c, t.weight);
    return vec4f(direction * 0.5 + 0.5, mixed.b * size, mixed.a);
}
#endif

// The copy of the camera's opaque depth, which a surface function reads with `sceneDepth`. The
// template binds it outside its maps' builds, since a material that reads it takes no maps.
#ifdef SCENE_DEPTH
// The group after the frame's on WebGPU, or after the maps' on a material that has them, and the
// group after the draw records and the data textures on WebGL2.
#ifdef WEBGL2
@group(4) @binding(0) var scene_depth_copy: texture_2d<f32>;
#else ifdef CUSTOM_TEXTURES
@group(2) @binding(0) var scene_depth_copy: texture_2d<f32>;
#else
@group(1) @binding(0) var scene_depth_copy: texture_2d<f32>;
#endif

/// The texel of the copy of the scene's depth at `place`, a place on the image counted from the top
/// left, where the image covers `image_size` pixels of the copy's corner at this render scale. The
/// copy keeps the canvas's size, and below the whole render scale the image draws into a corner of
/// it, so a place on the image lands at the image size's texel within the copy, not at the copy
/// size's. A place outside the image, or a copy of one texel, reads the nearest texel it holds.
fn scene_depth_texel(place: vec2f, image_size: vec2u) -> vec2u {
    let copy = vec2u(textureDimensions(scene_depth_copy));
    let held = min(image_size, copy);
    let pixel = vec2u(clamp(place * vec2f(held), vec2f(0.0), vec2f(held) - 1.0));
#ifdef WEBGL2
    return vec2u(pixel.x, copy.y - 1u - pixel.y);
#else
    return pixel;
#endif
}

/// The scene's depth at `uv`, counted from the top left: 1 at the camera's near plane and 0 at its
/// far plane, as `null3d::depth` describes, and 0 where nothing drew or no copy exists yet.
fn sceneDepth(uv: vec2f) -> f32 {
    return textureLoad(
        scene_depth_copy,
        scene_depth_texel(uv, vec2u(engine_frame.target_size.xy)),
        0,
    ).x;
}

/// The distance in front of the camera of the surface that the scene's depth at `uv` shows, in
/// world units. A perspective camera's distance follows the depth's hyperbola, and an orthographic
/// camera's rises evenly from its near plane.
fn sceneDistance(uv: vec2f) -> f32 {
    let depth = sceneDepth(uv);
    let near = engine_frame.camera_range.x;
    let far = engine_frame.camera_range.y;
    if engine_frame.camera_position.w > 0.5 {
        return linear_depth(depth, near, far);
    }
    return -orthographic_depth_to_view_z(depth, near, far);
}
#else ifdef SCENE_DEPTH_STUB
// A custom material's functions join every build of this template. A masked caster and a motion
// build run a surface but bind no copy of the camera's depth, where the builds that shade one do,
// and a pick build carries the functions without running them. These stand-ins let such a surface
// build there; they give 0 and the far plane, so a surface whose alpha reads the depth cuts another
// shape in those passes than it does where it shades.
fn sceneDepth(uv: vec2f) -> f32 {
    return 0.0;
}

fn sceneDistance(uv: vec2f) -> f32 {
    return engine_frame.camera_range.y;
}
#endif

#ifdef MAPS
/// Where a height map in the normal map's slot reads. Rows count upward on both paths, so a bump
/// map compares the pixel with the one above it, as three.js's renderers both do.
fn height_uv(flags: u32, raw: RawUv) -> MapUv {
    let picked = map_uv(flags, NORMAL_SLOT, raw);
    return MapUv(picked.uv, picked.dx, picked.dy * ROWS_UP);
}

/// The change of a height map's red channel from the pixel to the next one across and to the next
/// one up the row, as three.js's `dHdxy_fwd` samples it, read through the normal map's slot.
fn height_change(layer: f32, at: MapUv) -> vec2f {
    let here = normal_texel(layer, at).r;
    let across = normal_texel(layer, MapUv(at.uv + at.dx, at.dx, at.dy)).r;
    let up = normal_texel(layer, MapUv(at.uv + at.dy, at.dx, at.dy)).r;
    return vec2f(across, up) - here;
}

#ifdef DISPLACEMENT
/// The change of a height map's red channel across the pixel and up the row, from the map's slope:
/// the difference between the heights one texel to either side, or a pixel's footprint to either
/// side where that is wider. Filtering blends that slope between texels, so the light changes
/// smoothly where one texel covers many pixels. The change from one pixel to the next, as bump
/// maps take it, stays the same across each texel there, and shades each texel as a flat facet.
fn height_slope_change(layer: f32, at: MapUv) -> vec2f {
    let reach = max(1.0 / normal_size(layer), abs(at.dx) + abs(at.dy));
    let du = vec2f(reach.x, 0.0);
    let dv = vec2f(0.0, reach.y);
    let east = normal_texel(layer, MapUv(at.uv + du, at.dx, at.dy)).r;
    let west = normal_texel(layer, MapUv(at.uv - du, at.dx, at.dy)).r;
    let north = normal_texel(layer, MapUv(at.uv + dv, at.dx, at.dy)).r;
    let south = normal_texel(layer, MapUv(at.uv - dv, at.dx, at.dy)).r;
    let slope = vec2f(east - west, north - south) / (2.0 * reach);
    return vec2f(dot(slope, at.dx), dot(slope, at.dy));
}
#endif

/// The normal bent by a height's change across the pixel, `change`, along the position's change
/// across it, `along_x`, and up the row, `along_y`: Mikkelsen's surface gradient, as three.js's
/// `perturbNormalArb` makes it. Normalized directions give three.js's bump mapping, whose bend
/// does not follow the surface's size on screen; the plain changes give the slope in world units.
fn bent_by_height(normal: vec3f, along_x: vec3f, along_y: vec3f, change: vec2f, facing: f32) -> vec3f {
    let r1 = cross(along_y, normal);
    let r2 = cross(normal, along_x);
    let det = dot(along_x, r1) * facing;
    let gradient = sign(det) * (change.x * r1 + change.y * r2);
    return normalize(abs(det) * normal - gradient);
}
#endif

#ifdef DISPLACEMENT
/// The displacement map's distance at texture coordinates `uv0` and `uv1` for material `id`, in
/// the mesh's units: its red channel times the scale, plus the bias, as three.js's
/// `displacementMap` reads it, at the map's top level. `values` are the map's layer, scale, bias
/// and coordinate set, from the material's custom values. A map whose image is not on the GPU yet
/// moves nothing.
fn displacement(id: u32, values: vec4f, uv0: vec2f, uv1: vec2f) -> f32 {
    if !map_ready(values.x) {
        return 0.0;
    }
    let uv = select(uv0, uv1, values.w != 0.0);
    let u = custom_value(id, 1u).xyz;
    let v = custom_value(id, 2u).xyz;
    let at = vec2f(dot(u, vec3f(uv, 1.0)), dot(v, vec3f(uv, 1.0)));
    let texel = textureSampleLevel(height_map, height_sampler, at, map_layer(values.x), 0.0);
    return texel.r * values.y + values.z;
}
#endif

#ifdef DECAL
// The scene's depth, which the decal builds read: the group after the maps' on WebGPU, or after
// the frame's without maps, and the group after the maps' on WebGL2, which reads a copy of one
// sample of a multisampled depth.
#ifdef WEBGL2
@group(4) @binding(0) var decal_depth: texture_2d<f32>;
#else ifdef DEPTH_MULTISAMPLED
#ifdef MAPS
@group(2) @binding(0) var decal_depth: texture_multisampled_2d<f32>;
#else
@group(1) @binding(0) var decal_depth: texture_multisampled_2d<f32>;
#endif
#else ifdef MAPS
@group(2) @binding(0) var decal_depth: texture_2d<f32>;
#else
@group(1) @binding(0) var decal_depth: texture_2d<f32>;
#endif

/// The vertex attributes that the decal builds read: the position of a corner of the box.
struct VertexIn {
    @location(0) position: vec3f,
}

struct VertexOut {
    @builtin(position) clip: vec4f,
    /// The point of the box's face, relative to the camera.
    @location(0) relative: vec3f,
    /// How far the point lies in front of the camera, along its view.
    @location(1) distance: f32,
    @location(2) @interpolate(flat, either) material: u32,
    /// The center of the box, relative to the camera.
    @location(3) @interpolate(flat, either) origin: vec3f,
    /// The rows of the inverse of the box's world matrix, which turn a point relative to its center
    /// into the box's own space. Each points along one of the box's axes.
    @location(4) @interpolate(flat, either) to_box_x: vec3f,
    @location(5) @interpolate(flat, either) to_box_y: vec3f,
    @location(6) @interpolate(flat, either) to_box_z: vec3f,
#ifdef ROW_VALUES
    /// The color of the instance's row.
    @location(10) @interpolate(flat, either) row_color: vec4f,
#endif
}
#else
/// The vertex attributes that the template reads.
struct VertexIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
#ifdef MAPS
    @location(2) uv0: vec2f,
    /// The second texture coordinates, or the first on a mesh without a second set.
    @location(3) uv1: vec2f,
#else ifdef UV0
    @location(2) uv0: vec2f,
#ifdef CUSTOM_UV1
    @location(3) uv1: vec2f,
#endif
#endif
#ifdef VERTEX_TANGENT
    @location(4) tangent: vec4f,
#else ifdef CUSTOM_TANGENT
    /// The mesh's tangent attribute, whose four bytes a foliage role packs a blade's keel in.
    @location(4) tangent: vec4f,
#endif
#ifdef VERTEX_COLOR
    @location(5) vertex_color: vec4f,
#else ifdef CUSTOM_VERTEX_COLOR
    /// The mesh's vertex color, which a vertex offset reads as wind data.
    @location(5) vertex_color: vec4f,
#endif
#ifdef SKIN
    @location(6) joints: vec4u,
    @location(7) weights: vec4f,
#endif
#ifdef MORPH
    @location(8) morph: vec2f,
#endif
#ifdef CUSTOM_TARGET
    /// The four-number record of a generated mesh, which a vertex offset reads.
    @location(8) vertex_record: vec4f,
#else ifdef CARDS
    /// The vertex record, which holds each leaf card's anchor and rank.
    @location(8) vertex_record: vec4f,
#endif
}

struct VertexOut {
    /// Invariant, so the depth prepass finds the same depth for each vertex as this template.
    @invariant @builtin(position) clip: vec4f,
    /// The position relative to the camera.
    @location(0) relative: vec3f,
    @location(1) normal: vec3f,
    @location(2) @interpolate(flat, either) material: u32,
    /// The mesh's vertex color, or white in a build without one. Every build has it and the row's
    /// color, so meshes with and without colors share a fragment stage.
    @location(3) vertex_color: vec4f,
    /// The color of the instance's row, or white in a build without them. It is flat, so an alpha
    /// that equals the material's cutoff still equals it.
    @location(10) @interpolate(flat, either) row_color: vec4f,
#ifdef MAPS
    /// The first texture coordinates, then the second.
    @location(4) uv: vec4f,
#else ifdef CUSTOM_UV1
    @location(4) uv: vec4f,
#else ifdef UV0
    /// The first texture coordinates.
    @location(4) uv: vec2f,
#endif
#ifdef VERTEX_TANGENT
    @location(5) tangent: vec3f,
    @location(6) bitangent: vec3f,
#endif
#ifdef ALPHA_HASH
    /// The position in the mesh's own space, where the alpha hash finds its pattern. A custom
    /// material's object matrices take the other slot, since no build carries both a mask by the
    /// hash and a pick key.
#ifdef OBJECT_MATRICES
    @location(13) mesh_place: vec3f,
#else
    @location(7) mesh_place: vec3f,
#endif
#endif
#ifdef CUSTOM
    /// The object's origin, relative to the camera.
    @location(8) @interpolate(flat, either) origin: vec3f,
#endif
#ifdef TRANSMISSION
    /// The object's scale along each of its axes, which turns the volume's thickness into world
    /// units.
    @location(9) @interpolate(flat, either) scale: vec3f,
#else ifdef TRANSLUCENCY
    @location(9) @interpolate(flat, either) scale: vec3f,
#endif
#ifdef DISPLACEMENT
    /// How far a unit of the displacement map's red channel moves the surface, in world units: the
    /// material's scale times the object's scale along the normal. Then how far the displacement
    /// moved the surface here, past the bias, in world units, as the vertices give it. Displaced
    /// levels of detail never fade, so it shares its slot with the fade value.
    @location(12) heights: vec2f,
#endif
#ifdef CUSTOM
    /// The values of the instance's row, or zeros in a build without them.
    @location(11) @interpolate(flat, either) row_values: vec4f,
#endif
#ifdef LOD_FADE
    /// The fade value of the instance's level of detail, and the phase of its dither. A custom
    /// material's object ids take the scale slot, which a build that fades leaves free, unless its
    /// diffuse transmission fills that slot: then the lod takes the hash's other slot, which a
    /// fading build leaves free.
#ifdef OBJECT_IDS
#ifdef TRANSLUCENCY
    @location(13) @interpolate(flat, either) lod: vec2f,
#else
    @location(9) @interpolate(flat, either) lod: vec2f,
#endif
#else
    @location(12) @interpolate(flat, either) lod: vec2f,
#endif
#endif
#ifdef OBJECT_MATRICES
    /// The rows of the object's world matrix that give x, y and z, relative to the camera.
    @location(5) @interpolate(flat, either) world_x: vec4f,
    @location(6) @interpolate(flat, either) world_y: vec4f,
    @location(7) @interpolate(flat, either) world_z: vec4f,
#endif
#ifdef OBJECT_IDS
    /// The instance's index in its batch, then the object's id.
    @location(12) @interpolate(flat, either) ids: vec2u,
#endif
#ifdef PICK
    /// The key of the instance's source, which the pick pass writes into its id target.
    @location(13) @interpolate(flat, either) key: u32,
#endif
}
#endif

#ifdef CUSTOM
/// What a vertex offset function knows of a vertex of the mesh, in the mesh's own space, before
/// the object's transform and instancing move it.
struct VertexInput {
    /// The vertex's position.
    position: vec3f,
    /// The vertex's unit normal.
    normal: vec3f,
    /// The vertex's first texture coordinates.
    uv: vec2f,
#ifdef CUSTOM_UV1
    /// The vertex's second texture coordinates, or the first on a mesh without a second set.
    uv1: vec2f,
#endif
#ifdef CUSTOM_VERTEX_COLOR
    /// The vertex's color, as the mesh stores it. It carries data that a vertex offset reads, such
    /// as a branch index and a phase for wind.
    colors: vec4f,
#endif
#ifdef OBJECT_IDS
    /// The instance's index in its batch: 0 for an object of the scene.
    instance: u32,
#endif
#ifdef CUSTOM_TARGET
    /// The mesh's four-number vertex record: a generated shape writes the position that the vertex
    /// takes at a coarser level of detail and that level's error, or whatever the shape needs.
    vertexRecord: vec4f,
#endif
#ifdef CUSTOM_TANGENT
    /// The mesh's tangent attribute, whose four bytes a foliage role packs a blade's keel in.
    tangent: vec4f,
#endif
}
#endif

/// What a surface function knows of the point of the surface that a pixel shows. Positions and
/// directions are in world space, relative to the camera.
struct SurfaceInput {
    /// The position relative to the camera, which stays precise far from the world's origin.
    relativePosition: vec3f,
#ifdef CUSTOM
    /// The position in the world. Far from the world's origin, it holds fewer digits than
    /// `relativePosition`.
    worldPosition: vec3f,
#endif
    /// The unit normal of the mesh, or of the triangle's face with flat shading, turned toward the
    /// camera on the back faces of double-sided materials.
    normal: vec3f,
    /// The unit direction from the surface toward the camera.
    viewDirection: vec3f,
    /// The mesh's vertex color when the material takes vertex colors and the mesh has them, else
    /// white, times the row's color for a row of an instance batch with row values.
    vertexColor: vec4f,
#ifdef MAPS
    /// The mesh's first texture coordinates.
    uv: vec2f,
    /// The mesh's second texture coordinates, or the first on a mesh without a second set.
    uv1: vec2f,
#else ifdef UV0
    /// The mesh's first texture coordinates.
    uv: vec2f,
#ifdef CUSTOM_UV1
    /// The mesh's second texture coordinates, or the first on a mesh without a second set.
    uv1: vec2f,
#endif
#endif
#ifdef VERTEX_TANGENT
    /// The mesh's tangent and bitangent in world space, as the vertices give them.
    tangent: vec3f,
    bitangent: vec3f,
#endif
    /// True on the front face of a triangle.
    frontFacing: bool,
#ifdef CUSTOM
    /// The pixel's position: x and y in pixels from the target's top left corner, at the pixel's
    /// center, and z the depth, 1 at the near plane and 0 at the far plane.
    fragCoord: vec3f,
#endif
#ifdef OBJECT_IDS
    /// The instance's index in its batch: 0 for an object of the scene.
    instance: u32,
#endif
}

/// A point of a surface, ready to light. Colors are linear.
struct Surface {
    /// The base color, which the surface reflects.
    baseColor: vec3f,
    /// The opacity, from 0 to 1.
    alpha: f32,
    /// How much the surface acts like a metal, from 0 to 1.
    metalness: f32,
    /// The perceptual roughness, from 0 (a mirror) to 1 (fully matte).
    roughness: f32,
    /// The unit normal that lights the surface, in world space.
    normal: vec3f,
    /// The light that the surface gives off, added after lighting.
    emissive: vec3f,
    /// How much light from all directions reaches the surface, from 0 (none) to 1 (all).
    occlusion: f32,
    /// Baked light that reaches the surface, such as a light map's, added to the ambient light.
    irradiance: vec3f,
#ifdef CUSTOM
    /// Light from the mirror direction, such as a reflection pass's color, in `rgb`, and how much
    /// of it takes the place of the environment's reflection, from 0 to 1, in `a`.
    reflection: vec4f,
    /// Four values for the material's own lobe function, which the engine passes to `fn lobe`.
    /// `defaultSurface` leaves them zero, and a material that declares no lobe reads none.
    lobe: vec4f,
    /// Where the sun's shadow lookup reads, relative to the surface and in world space: zero by
    /// default, so the lookup reads the surface itself. A stand-in card that shows a surface at a
    /// stored depth sets it to that depth along the view, so the card takes the shadow that falls
    /// on the surface it shows rather than on its own plane.
    shadowOffset: vec3f,
#ifdef CUSTOM_LAMP_OFFSET
    /// Where the point, spot and area lights light the surface, relative to it and in world space:
    /// their distance, their cone and their shadow all count from there. It is zero unless the
    /// function sets it. A surface that shows something beside it, such as grass on the foot of a
    /// stone, then takes the light and the shade of that place.
    lampOffset: vec3f,
#endif
#ifdef CUSTOM_FACE_SHADE
    /// How far each light that casts shadows fades, from 0 to 1, where the mesh's own normal turns
    /// away from it. A normal map can light a triangle that faces away from the light, and a material
    /// that casts both faces then shows the triangle's dark shape. On a smooth, even shape the
    /// fade reaches zero before the first such triangle. It is zero unless the function sets it.
    faceShade: f32,
#endif
#ifdef CUSTOM_SUNLIGHT
    /// How much of the sun's light the surface itself lets reach the pixel, from 0 to 1, such as the
    /// shade of a stone's own relief in its joints. The surface takes the smaller of this and the
    /// sun's shadow, so the two never darken it twice. It is one unless the function sets it, and it
    /// has no effect on a mesh that takes no shadows or under a sun that casts none.
    sunlight: f32,
#endif
    /// The unit normal that lights the surface's diffuse and ambient light, in world space, where a
    /// surface function names one of its own. It is the mesh's normal unless the function sets it,
    /// so a crown of leaves can light as the volume it stands for and keep each leaf's own normal
    /// for its gloss and the light through it. The specular keeps `normal`.
    diffuseNormal: vec3f,
#ifdef CUSTOM_AMBIENT_NORMAL
    /// The unit normal that lights the surface's ambient, hemisphere and environment light alone,
    /// in world space, where a surface function names one of its own: a bent normal toward the
    /// open sky, such as a crown's, lights a leaf by the sky that it sees and leaves the sun's
    /// light on the leaf's own normal. It is the mesh's normal unless the function sets it, and it
    /// takes the place of `diffuseNormal` for that light.
    ambientNormal: vec3f,
#endif
#ifdef CUSTOM_OCCLUSION_MINIMUM
    /// True where `occlusion` already holds the shade that screen-space ambient occlusion sees,
    /// such as a crown's baked occlusion: the two then join by the smaller of the two rather than
    /// their product, so the shade counts once. False by default.
    occlusionByMinimum: bool,
#endif
#ifdef CUSTOM_OCCLUSION_DIRECT
    /// How much `occlusion` also shades direct light, from 0 to 1, as the cracks and joints of a
    /// scanned surface do that are too small for a shadow map. It is zero unless the function sets
    /// it.
    occlusionDirect: f32,
#endif
    /// How much of the light behind the surface passes through it, from 0 to 1, in place of that
    /// share of its diffuse light, where the material lets light through.
    transmission: f32,
#ifdef CUSTOM_TRANSMISSION_COLOR
    /// The linear color that the light from behind takes as it passes through by `transmission`. It
    /// is the base color as `defaultSurface` gives it unless the function sets it. The light that the
    /// surface reflects then keeps a color of its own, as a pale film on stained glass does, or the
    /// deep of a sea over its bed.
    transmissionColor: vec3f,
#endif
    /// The thickness of the volume under the surface, in the mesh's own units, which bends the
    /// light that passes through: 0 for a thin wall. Over it, the volume's color tints the light
    /// that passes through a thin surface.
    thickness: f32,
    /// How much of the surface's diffuse light passes through it to its other side, from 0 to 1,
    /// so the light behind it shows on its front, where the material lets light through a thin
    /// surface.
    diffuseTransmission: f32,
    /// The linear color that tints the light that passes through to the other side.
    diffuseTransmissionColor: vec3f,
#else ifdef TRANSMISSION
    transmission: f32,
    thickness: f32,
#else ifdef TRANSLUCENCY
    thickness: f32,
    diffuseTransmission: f32,
    diffuseTransmissionColor: vec3f,
#endif
#ifdef CUSTOM
    /// How much of a clear coat covers the surface, from 0 (none) to 1, where the material has
    /// layers.
    clearcoat: f32,
    /// The clear coat's perceptual roughness, from 0 to 1.
    clearcoatRoughness: f32,
    /// The clear coat's unit normal in world space: the mesh's normal, before the normal map
    /// bends it, unless a coat normal map or the surface function bends it.
    clearcoatNormal: vec3f,
    /// The sheen's linear color, where the material has layers: black for none.
    sheenColor: vec3f,
    /// The sheen's perceptual roughness, from 0 to 1.
    sheenRoughness: f32,
    /// How much of the specular reflection a thin film above the surface tints, from 0 to 1.
    iridescence: f32,
    /// The film's index of refraction, 1 or more.
    iridescenceIor: f32,
    /// The film's thickness in nanometers.
    iridescenceThickness: f32,
#else ifdef COAT_SHEEN
    clearcoat: f32,
    clearcoatRoughness: f32,
    clearcoatNormal: vec3f,
    sheenColor: vec3f,
    sheenRoughness: f32,
    /// How much of the specular reflection a thin film above the surface tints, from 0 to 1.
    iridescence: f32,
    /// The film's index of refraction, 1 or more.
    iridescenceIor: f32,
    /// The film's thickness in nanometers: the thickness map's green channel mixes the material's
    /// least and greatest thickness.
    iridescenceThickness: f32,
    /// How far the specular lobe stretches along the tangent, from 0 (round) to 1.
    anisotropy: f32,
    /// The direction along which the lobe stretches, in radians from the tangent.
    anisotropyRotation: f32,
    /// The map's direction in the tangent plane, from 0 to 1 in each axis, and its strength.
    anisotropyDirection: vec2f,
    anisotropyMapStrength: f32,
    /// The surface's tangent and bitangent in world space: the frame that the anisotropy turns
    /// its direction in.
    anisotropyTangent: vec3f,
    anisotropyBitangent: vec3f,
#endif
}

#ifdef CUSTOM_LOBE
/// What a custom material's own lobe function knows of one light that reaches the surface. The
/// surface function passes its own four values through `Surface.lobe`, and the engine adds the
/// lobe's return to that light's base specular. The engine calls the lobe for the sun and for each
/// point and spot light of the surface's cluster; area lights keep the base lobe.
struct LobeInput {
    /// The surface's unit normal in world space.
    normal: vec3f,
    /// The unit direction from the surface toward the camera.
    view: vec3f,
    /// The unit direction from the surface toward the light.
    light: vec3f,
    /// The unit half vector between the light and the camera, or zero where the two cancel, since
    /// no unit bisector exists there.
    half: vec3f,
    /// The surface's perceptual roughness, after the engine's filter.
    roughness: f32,
    /// The specular reflectance at normal incidence.
    f0: vec3f,
    /// The specular radiance that the base lobe reflects from the light, before the layers.
    specular: vec3f,
    /// The light's irradiance on the surface: the cosine, the color, the shadow and
    /// the shade of cracks.
    irradiance: vec3f,
    /// The four values that the surface function wrote to `Surface.lobe`.
    values: vec4f,
}
#endif

#ifdef MAPS
/// The light map's coordinates through the material's light map transform, with their
/// derivatives: a bake places a light map on a mesh with its own scale and offset, apart from the
/// other maps'.
fn light_map_at(at: MapUv) -> MapUv {
    let scale = light_map_uv.xy;
    return MapUv(at.uv * scale + light_map_uv.zw, at.dx * scale, at.dy * scale);
}

/// The light map's texel of layer `layer` at `at`, decoded from RGBM where the material says so:
/// each color is multiplied by the texel's alpha times 8, and the sRGB transfer turns it linear.
fn light_map_texel(layer: f32, at: MapUv) -> vec4f {
    let texel = light_texel(layer, at);
    if (u32(material_row.strengths.z) & LIGHT_MAP_RGBM) != 0u {
        return vec4f(srgb_to_linear(texel.rgb * texel.a * 8.0), 1.0);
    }
    return texel;
}

/// The light map's direction texel at `at`. A direction in the light map's own texture carries the
/// sentinel plus its mip level in the material's row, and reads that level of the light map's own
/// layer. A distinct direction texture reads its own layer at level 0.
fn light_direction_texel(at: MapUv) -> vec4f {
    if light_map_direction >= LIGHT_MAP_DIRECTION_SAME {
        return light_level_texel(
            material_row.more_maps.y,
            at,
            light_map_direction - LIGHT_MAP_DIRECTION_SAME,
        );
    }
    return light_texel(light_map_direction, at);
}

/// The coordinates of the material's maps at the pixel and their changes between pixels. With
/// parallax, they shift where the view ray meets the relief: the shading and the depth prepass's
/// cut read every map through them, so the two find the same texels.
fn map_coordinates(input: SurfaceInput) -> RawUv {
#ifdef DECAL
    var raw = RawUv(input.uv, input.uv1, decal_uv_dx, decal_uv_dy, decal_uv_dx, decal_uv_dy);
#else
    var raw = RawUv(
        input.uv, input.uv1,
        dpdx(input.uv), dpdy(input.uv), dpdx(input.uv1), dpdy(input.uv1),
    );
#endif
#ifdef PARALLAX
    // Parallax shifts the coordinates of the set that the displacement map reads, where the view
    // ray meets its relief. The march works in that map's own coordinates, so its shift comes back
    // through the map's scale and turn, and each map then takes it through its own transform. On a
    // surface that takes the sun's shadow, a second march finds the relief's own shade.
    let position_dy = dpdy(input.relativePosition) * ROWS_UP;
    let position_dx = dpdx(input.relativePosition);
#ifdef RECEIVE_SHADOWS
    let relief_sun = select(
        vec3f(0.0), -engine_frame.sun_direction.xyz, shadows.cascades.forward.w > 0.0,
    );
#else
    let relief_sun = vec3f(0.0);
#endif
    let relief_rows = slot_uv_rows(NORMAL_SLOT);
    let relief = parallax_moves(
        pixel_material, relief_rows.u, relief_rows.v, raw.uv, raw.dx, raw.dy, raw.uv1, raw.dx1,
        raw.dy1, input.normal, input.viewDirection, position_dx, position_dy * ROWS_UP,
        vec2f(height_scale, surface_height), relief_sun,
    );
    raw.uv += relief[0].xy;
    raw.uv1 += relief[0].zw;
#ifdef RECEIVE_SHADOWS
    own_sunlight = relief[1].x;
#endif
#endif
    return raw;
}

/// The pixel's material's base color texel at the coordinates `raw`, with straight alpha: the
/// color and the alpha that the surface takes from the map.
fn base_color_of(raw: RawUv) -> vec4f {
    let m = material_row;
    let t = hex_map_taps(u32(m.strengths.z), 0u, raw);
    if !t.on {
        return straight_texel(m, base_color_texel(m.maps.x, t.a.at));
    }
    return mix_hex(
        straight_texel(m, base_color_texel(m.maps.x, t.a.at)),
        straight_texel(m, base_color_texel(m.maps.x, t.b.at)),
        straight_texel(m, base_color_texel(m.maps.x, t.c.at)),
        t.weight,
    );
}

#ifdef MAPS
/// The weights of the surface mask rules at a point, from the mask texel's channels: red holds
/// ambient occlusion, green signed curvature (0.5 flat, above convex, below cavity), blue porosity
/// and alpha lowness from the mesh's top to its bottom. `packed` holds the four rule amounts, six
/// bits each, above the 1 that marks a mask (`material_surface_masks`). `world` and `normal` are the point and the unit normal in world space, whose up is
/// +y, so moss gathers on top, dirt low in cavities and rust streaks down porous vertical faces,
/// while wear follows convex curvature.
struct SurfaceMaskWeights {
    moss: f32,
    dirt: f32,
    rust: f32,
    wear: f32,
}

fn surface_mask_rules(texture: vec4f, packed: u32, world: vec3f, normal: vec3f) -> SurfaceMaskWeights {
    let bits = packed - 1u;
    let amount_moss = f32(bits & 63u) / 63.0;
    let amount_dirt = f32((bits >> 6u) & 63u) / 63.0;
    let amount_rust = f32((bits >> 12u) & 63u) / 63.0;
    let amount_wear = f32(bits >> 18u) / 63.0;
    let curvature = texture.g * 2.0 - 1.0;
    let convex = smoothstep(0.12, 0.55, curvature);
    let cavity = smoothstep(0.12, 0.55, -curvature);
    let porosity = texture.b;
    let lowness = texture.a;
    let vertical = 1.0 - abs(normal.y);
    let broad = value3(world * 0.42 + vec3f(3.1, 7.7, 1.3));
    let fine = value3(world * 2.7 + vec3f(11.3, 5.2, 9.1));
    let streak = value3(vec3f(world.x * 1.1 + world.z * 0.35, world.y * 0.16, world.z * 1.0 - world.x * 0.35));
    let streak_flow = smoothstep(0.38, 0.8, streak * (0.35 + 1.05 * vertical));
    let top = smoothstep(0.38, 0.82, normal.y * (0.55 + 0.45 * broad) * (1.0 - 0.25 * texture.r));
    let low = smoothstep(0.38, 0.92, lowness * (0.58 + 0.42 * broad));
    let moss = amount_moss * top;
    let dirt = amount_dirt * clamp(low + cavity * smoothstep(0.2, 0.7, lowness + 0.18) * 0.6, 0.0, 1.0);
    let rust = amount_rust * smoothstep(0.22, 0.75, porosity) * smoothstep(0.25, 0.55, vertical) * streak_flow * (0.65 + 0.35 * fine);
    let wear = amount_wear * convex * (0.55 + 0.45 * fine);
    return SurfaceMaskWeights(clamp(moss, 0.0, 1.0), clamp(dirt, 0.0, 1.0), clamp(rust, 0.0, 1.0), clamp(wear, 0.0, 1.0));
}
#endif

/// The surface with the material's texture maps: each map that has an image multiplies or
/// replaces the values that it holds, and the normal map bends the normal last.
fn with_maps(surface: Surface, input: SurfaceInput) -> Surface {
    let m = material_row;
    let flags = u32(m.strengths.z);
    var s = surface;
    // The coordinates and their changes come first, where every pixel of the quad runs them; each
    // map then takes them through its own transform inside its branch.
    let raw = map_coordinates(input);
    let position_dy = dpdy(input.relativePosition) * ROWS_UP;
    let position_dx = dpdx(input.relativePosition);
    if map_ready(m.maps.x) {
        let texel = base_color_of(raw);
        s.baseColor *= texel.rgb;
        s.alpha *= texel.a;
    }
    if map_ready(m.maps.y) {
        let texel = hex_metal_rough(flags, raw);
        s.roughness *= texel.g;
        s.metalness *= texel.b;
    }
    // The occlusion map is a surface mask where the material's row says so: red is its occlusion,
    // and green, blue and alpha hold curvature, porosity and lowness.
    var masks = 0u;
    var mask_texel = vec4f(1.0);
    if map_ready(m.maps.w) {
        masks = material_surface_masks(map_material);
        let texel = hex_occlusion(flags, raw, masks != 0u);
        mask_texel = texel;
        s.occlusion = (texel.r - 1.0) * m.strengths.x + 1.0;
        occlusion_direct = material_occlusion_direct(map_material);
    }
    if map_ready(m.more_maps.x) {
        s.emissive *= hex_emissive(flags, raw).rgb;
    }
    specular_texel = vec4f(1.0);
#ifdef COAT_SHEEN
    // A material with layers keeps one family's maps in slots 5 to 7. The row names each group's
    // family apart: the clear coat's or iridescence's for the light slot, and either of those for
    // a specular slot. A material that lets light through keeps its transmission and thickness
    // maps in row slots of their own, which `volume_layers` names.
    let kinds = u32(anisotropy_row.z);
    let layer_kind = (kinds >> LIGHT_FAMILY_SHIFT) & 3u;
    let intensity_kind = (kinds >> INTENSITY_FAMILY_SHIFT) & 3u;
    let color_kind = (kinds >> COLOR_FAMILY_SHIFT) & 3u;
    if map_ready(m.more_maps.y) {
        let texel = hex_light(flags, raw);
        if layer_kind == 1u {
            s.iridescence *= texel.r;
        } else {
            s.clearcoat *= select(1.0, texel.r, (kinds & COAT_MAP) != 0u);
            s.clearcoatRoughness *= select(1.0, texel.g, (kinds & COAT_ROUGHNESS_MAP) != 0u);
        }
    }
    if map_ready(m.more_maps.z) {
        let t = hex_map_taps(flags, 6u, raw);
        let layer = m.more_maps.z;
        let a = specular_intensity_texel(layer, t.a.at);
        if intensity_kind == 1u {
            var texel = a;
            if t.on {
                texel = mix_hex(
                    a,
                    specular_intensity_texel(layer, t.b.at),
                    specular_intensity_texel(layer, t.c.at),
                    t.weight,
                );
            }
            s.iridescenceThickness = mix(film_row.z, film_row.w, texel.g);
        } else {
            let scale = coat_sheen_row.coat.zw;
            if t.on {
                let frame = tangent_frame(input, t.base, position_dx, position_dy);
                let n = hex_bent_normal(a, scale, frame, t.a.cs, t.a.sn) * t.weight.x
                    + hex_bent_normal(specular_intensity_texel(layer, t.b.at), scale, frame, t.b.cs, t.b.sn) * t.weight.y
                    + hex_bent_normal(specular_intensity_texel(layer, t.c.at), scale, frame, t.c.cs, t.c.sn) * t.weight.z;
                s.clearcoatNormal = normalize(n);
            } else {
                s.clearcoatNormal = bent_normal(a, scale, t.a.at, input, position_dx, position_dy);
            }
        }
    }
    if color_kind == 0u && map_ready(m.more_maps.w) {
        let texel = hex_specular_color(m.more_maps.w, flags, 7u, raw);
        s.sheenColor *= select(vec3f(1.0), texel.rgb, (kinds & SHEEN_COLOR_MAP) != 0u);
        s.sheenRoughness *= select(1.0, texel.a, (kinds & SHEEN_ROUGHNESS_MAP) != 0u);
    }
#else
    if map_ready(m.more_maps.y) {
        let texel = light_map_texel(m.more_maps.y, light_map_at(map_uv(flags, 5u, raw)));
        // The least radiance applies per channel to the decoded sample after the file's scale, so
        // the row holds it divided by the scale. It is off at 0, where a half-float map keeps the
        // small negative texels that a filter leaves.
        let least = m.least_radiance;
        let radiance = select(texel.rgb, max(texel.rgb, vec3f(least)), least > 0.0);
        s.irradiance = radiance * m.strengths.y;
    }
    // A material that lets light through a thin surface keeps its diffuse transmission maps in
    // the specular maps' slots, which read the same channels.
    if map_ready(m.more_maps.z) {
        let texel = hex_specular_intensity(m.more_maps.z, flags, 6u, raw);
#ifdef TRANSLUCENCY
        s.diffuseTransmission *= texel.a;
#else
        specular_texel.a = texel.a;
#endif
    }
    if map_ready(m.more_maps.w) {
        let texel = hex_specular_color(m.more_maps.w, flags, 7u, raw);
#ifdef TRANSLUCENCY
        s.diffuseTransmissionColor *= texel.rgb;
#else
        specular_texel = vec4f(texel.rgb, specular_texel.a);
#endif
    }
#endif
#ifdef TRANSMISSION
    // The transmission and thickness maps keep row slots of their own beside the specular maps,
    // which sample the same texture arrays at layers of their own.
    if map_ready(volume_layers.x) {
        s.transmission *= hex_specular_intensity(volume_layers.x, flags, TRANSMISSION_SLOT, raw).r;
    }
    if map_ready(volume_layers.y) {
        s.thickness *= hex_specular_color(volume_layers.y, flags, THICKNESS_SLOT, raw).g;
    }
#endif
    // A height map in the normal map's slot bends the normal only in the builds that read it, so
    // the others draw such a material's normals unbent.
    let heights = flags & (BUMP_MAP | HEIGHT_NORMALS);
#ifdef BUMP
    if heights == BUMP_MAP && map_ready(m.maps.z) {
        let change = height_change(m.maps.z, height_uv(flags, raw)) * m.surface.z;
        let facing = select(-1.0, 1.0, input.frontFacing);
        s.normal = bent_by_height(input.normal, normalize(position_dx), normalize(position_dy), change, facing);
    }
#endif
#ifdef DISPLACEMENT
    if heights == HEIGHT_NORMALS && map_ready(m.maps.z) {
        let change = height_slope_change(m.maps.z, height_uv(flags, raw)) * height_scale;
        let facing = select(-1.0, 1.0, input.frontFacing);
        s.normal = bent_by_height(input.normal, position_dx, position_dy, change, facing);
    }
#endif
    if heights == 0u && map_ready(m.maps.z) {
        let t = hex_map_taps(flags, NORMAL_SLOT, raw);
        if t.on {
            let frame = tangent_frame(input, t.base, position_dx, position_dy);
            let n = hex_bent_normal(normal_texel(m.maps.z, t.a.at), m.surface.zw, frame, t.a.cs, t.a.sn) * t.weight.x
                + hex_bent_normal(normal_texel(m.maps.z, t.b.at), m.surface.zw, frame, t.b.cs, t.b.sn) * t.weight.y
                + hex_bent_normal(normal_texel(m.maps.z, t.c.at), m.surface.zw, frame, t.c.cs, t.c.sn) * t.weight.z;
            s.normal = normalize(n);
        } else {
            s.normal = bent_normal(normal_texel(m.maps.z, t.a.at), m.surface.zw, t.a.at, input, position_dx, position_dy);
        }
    }
#ifdef COAT_SHEEN
#ifndef CUSTOM
    if (u32(m.strengths.z) & ANISOTROPY_FLAG) != 0u {
        // The anisotropy's axes come from the surface's tangent frame, which three.js builds from
        // the normal map's coordinates where the material has a normal map, and from the first
        // coordinates otherwise.
        var frame_at = map_uv(flags, 0u, raw);
        if heights == 0u && map_ready(m.maps.z) {
            frame_at = map_uv(flags, NORMAL_SLOT, raw);
        }
        // The anisotropy direction map turns with its own coordinates, so hex tiling gives its
        // frame the map's first coordinates rather than a tap's.
        if hex_active(flags) && color_kind == 1u && map_ready(m.more_maps.w) {
            frame_at = map_uv(flags, 7u, raw);
        }
        let frame = tangent_frame(input, frame_at, position_dx, position_dy);
        s.anisotropyTangent = frame[0];
        s.anisotropyBitangent = frame[1];
        // Its map takes the specular color map's slot in the iridescence family, which the row
        // names by that slot's kind.
        if color_kind == 1u && map_ready(m.more_maps.w) {
            let texel = hex_anisotropy(m.more_maps.w, flags, raw);
            s.anisotropyDirection = texel.rg;
            s.anisotropyMapStrength = texel.b;
        }
    }
#endif
#endif
    // The surface mask's rules work in world space before lighting, so all three GPU paths draw the
    // same layers. A mask whose rules are all off holds 1.
    if masks > 1u {
        let world = input.relativePosition + engine_frame.camera_world.xyz;
        let weights = surface_mask_rules(mask_texel, masks, world, s.normal);
        let dirt_weight = weights.dirt * 0.82;
        let rust_weight = weights.rust * 0.85;
        let moss_weight = weights.moss * 0.86;
        let wear_weight = weights.wear * 0.7;
        let dirt_tone = s.baseColor * vec3f(0.52, 0.45, 0.34) + vec3f(0.018, 0.014, 0.009);
        s.baseColor = mix(s.baseColor, dirt_tone, dirt_weight);
        let rust_tone = s.baseColor * vec3f(1.45, 0.48, 0.2) + vec3f(0.16, 0.045, 0.012);
        s.baseColor = mix(s.baseColor, rust_tone, rust_weight);
        let moss_tone = s.baseColor * vec3f(0.42, 0.72, 0.28) + vec3f(0.028, 0.048, 0.012);
        s.baseColor = mix(s.baseColor, moss_tone, moss_weight);
        let wear_tone = min(s.baseColor * 1.35 + vec3f(0.04), vec3f(1.0));
        s.baseColor = mix(s.baseColor, wear_tone, wear_weight);
        s.roughness = clamp(mix(s.roughness, 0.96, moss_weight * 0.8), 0.0, 1.0);
        s.roughness = clamp(max(s.roughness, 0.86 * dirt_weight), 0.0, 1.0);
        s.roughness = clamp(max(s.roughness, 0.88 * rust_weight), 0.0, 1.0);
        s.roughness = mix(s.roughness, min(s.roughness, 0.55), wear_weight * 0.45);
        s.metalness *= 1.0 - max(moss_weight, rust_weight * 0.85);
        s.occlusion *= 1.0 - 0.25 * max(moss_weight, dirt_weight * 0.6);
    }
    // A light map that stores its light's direction weights its light by how far the shaded normal
    // turns toward that direction from the mesh's own normal, so a normal map's relief shows in
    // the baked light. A light map without a direction lights the surface evenly. The weight is
    // the surface's own half-Lambert term against the bake's, so a surface that faces as the bake
    // did keeps its light.
    if map_ready(light_map_direction) {
        let at = light_map_at(map_uv(flags, 5u, raw));
        let stored = light_direction_texel(at).rgb * 2.0 - 1.0;
        // A direction below the surface, which a stale bake or one of direct light alone leaves, is
        // mirrored into the surface's hemisphere, so it cannot delete the baked light. A short
        // vector, from a zero texel or from opposing texels that the filter blends, then leans to
        // the mesh's normal. The mirror comes first, so the lean never cancels the vector.
        let mirrored = stored - 2.0 * min(dot(input.normal, stored), 0.0) * input.normal;
        let leaned = mirrored + input.normal * max(SHORT_DIRECTION - length(stored), 0.0);
        let direction = normalize(leaned);
        let toward = dot(s.normal, direction);
        let baked = dot(input.normal, direction);
        // The bake's term is at least a half, so the weight lies between 0 and 2, and a surface
        // without a normal map keeps its light whatever the direction holds.
        let weight = (1.0 + toward) / (1.0 + baked);
        s.irradiance *= weight;
#ifdef DEBUG_CHANNEL
        debug_weight = weight;
        debug_has_direction = true;
#endif
    }
    return s;
}

/// The surface's tangent frame at the coordinates `at`, as three.js's `getTangentFrame`: the unit
/// tangent along u, the unit bitangent along v and the input's normal. The frame comes from the
/// mesh's tangents with VERTEX_TANGENT, and otherwise from how the position, whose changes across
/// a pixel and up a row are `position_dx` and `position_dy`, and the coordinates change between
/// pixels.
fn tangent_frame(
    input: SurfaceInput,
    at: MapUv,
    position_dx: vec3f,
    position_dy: vec3f,
) -> mat3x3f {
    let normal = input.normal;
    let facing = select(-1.0, 1.0, input.frontFacing);
#ifdef VERTEX_TANGENT
    return mat3x3f(
        normalize(input.tangent) * facing,
        normalize(input.bitangent) * facing,
        normal,
    );
#else
    // three.js's getTangentFrame, with rows counted upward.
    let q1perp = cross(position_dy, normal);
    let q0perp = cross(normal, position_dx);
    let st_dy = at.dy * ROWS_UP;
    var tangent = q1perp * at.dx.x + q0perp * st_dy.x;
    var bitangent = q1perp * at.dx.y + q0perp * st_dy.y;
    let det = max(dot(tangent, tangent), dot(bitangent, bitangent));
    let size = select(inverseSqrt(det), 0.0, det == 0.0);
    return mat3x3f(tangent * size * facing, bitangent * size * facing, normal);
#endif
}

/// The input's normal bent by a normal map's `texel`, read at `at`, whose bends along u and v
/// take `scale`. The frame comes from the mesh's tangents with VERTEX_TANGENT, and otherwise from
/// how the position, whose changes across a pixel and up a row are `position_dx` and
/// `position_dy`, and the map's coordinates change between pixels.
fn bent_normal(
    texel: vec4f,
    scale: vec2f,
    at: MapUv,
    input: SurfaceInput,
    position_dx: vec3f,
    position_dy: vec3f,
) -> vec3f {
    let bent = vec3f((texel.xy * 2.0 - 1.0) * scale, texel.z * 2.0 - 1.0);
    let frame = tangent_frame(input, at, position_dx, position_dy);
    return normalize(frame[0] * bent.x + frame[1] * bent.y + frame[2] * bent.z);
}
/// One hex tap's world normal, bent by a normal-map texel in its cell's turned frame. `frame` is
/// the map's frame at its first coordinates; the cell's turn turns the normal's tangent components
/// back into that frame, so a mesh's own tangents and a map's own direction both stay true.
fn hex_bent_normal(
    texel: vec4f,
    scale: vec2f,
    frame: mat3x3f,
    cs: f32,
    sn: f32,
) -> vec3f {
    let bent = vec3f((texel.xy * 2.0 - 1.0) * scale, texel.z * 2.0 - 1.0);
    let along = cs * bent.x + sn * bent.y;
    let across = -sn * bent.x + cs * bent.y;
    return normalize(frame[0] * along + frame[1] * across + frame[2] * bent.z);
}
#endif

#ifdef COAT_SHEEN
#ifndef MAPS
#ifndef CUSTOM
/// The frame that the anisotropy turns its direction in where the material draws without maps:
/// any frame square to the normal, since a surface without texture coordinates gives the lobe no
/// direction of its own. A material with a map takes the frame from the mesh's tangents or from
/// the map's coordinates, in the builds that read maps.
fn normal_frame(input: SurfaceInput) -> mat3x3f {
    let normal = input.normal;
    let facing = select(-1.0, 1.0, input.frontFacing);
    // The helper axis stays away from the normal's own direction, so the cross product keeps its
    // length.
    let helper = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(normal.z) > 0.999);
    let tangent = normalize(cross(helper, normal));
    return mat3x3f(tangent * facing, cross(normal, tangent) * facing, normal);
}
#endif
#endif
#endif

#ifdef CUSTOM
/// The surface input of a pixel whose point relative to the camera is `relative`, whose mesh
/// normal is `normal`, and whose triangle faces the camera when `front` is true: the values that a
/// mask's test reads, without its texture coordinates, its vertex color or its pixel position. The
/// masked builds of a custom material's shadow and motion call it.
fn surface_place(relative: vec3f, normal: vec3f, front: bool) -> SurfaceInput {
    var input: SurfaceInput;
    input.relativePosition = relative;
    // Toward the camera: from the point for a perspective camera, and one direction for an
    // orthographic camera, whose view rays are parallel. A light's view holds the camera's place
    // here, since its own is the light's.
    let eye = engine_frame.camera_eye;
    input.viewDirection = normalize(eye.xyz - relative * eye.w);
    // A face's normal comes from how the position changes between pixels. The two GPU paths count
    // pixel rows in opposite directions, so the normal is turned to face the camera, as three.js's
    // flat normals face it.
    let face = normalize(cross(dpdx(relative), dpdy(relative)));
    let face_normal = select(-face, face, dot(face, input.viewDirection) >= 0.0);
    // Back faces draw only for double-sided materials, and light as front faces do.
    let smooth_normal = normalize(normal) * select(-1.0, 1.0, front);
    let flat_shading = (u32(material_row.strengths.z) & FLAT_SHADING) != 0u;
    input.normal = select(smooth_normal, face_normal, flat_shading);
    input.vertexColor = vec4f(1.0);
    input.frontFacing = front;
    return input;
}
#endif

/// The pixel's material's opacity times the vertex color's alpha `vertex_alpha`: the surface's
/// alpha before its maps.
fn opacity_of(vertex_alpha: f32) -> f32 {
    return material_row.color.a * vertex_alpha;
}

/// Drops the fragment where `cut` holds. A build that cuts a surface out and fades its level drops
/// through this one command in its shading and in its depth prepass's mask entry, so its text holds
/// a single drop command, as Adreno 619 and 642L drivers need (see the one-drop shader def).
fn drop_where(cut: bool) {
    if cut {
        discard;
    }
}

/// The vertex color that the material's surface sees: the mesh's color times the row's. Blending a
/// white triangle's corners can miss white by a rounding step, so a component that close to 1
/// counts as 1. A mask whose alpha equals its cutoff then passes. Checked in Chrome on an Apple
/// GPU on WebGPU, compatibility mode and WebGL2; a device with lower precision in its
/// interpolators can miss by more.
fn colors_of(blended: vec4f, row: vec4f) -> vec4f {
    let white = abs(blended - vec4f(1.0)) < vec4f(WHITE_STEP);
    return select(blended, vec4f(1.0), white) * row;
}

/// The surface with the material's wetness. Water in the pores sends light through the surface
/// more times before it leaves, so a dark porous body darkens more than a pale or glazed one and
/// its hue deepens, while a water surface soaks every part at or below its height and damps the
/// band above it. The texture and normal stay, and the film lowers the roughness toward the
/// material's soaked roughness and never raises it.
fn apply_material_wetness(state: Surface, input: SurfaceInput) -> Surface {
    var s = state;
    let wetness = material_wetness(wet_material);
    if wetness.x <= 0.0 && wetness.z <= 0.0 {
        return s;
    }
    let packed = u32(wetness.w);
    let porous = select(
        f32(packed & 255u) / 255.0,
        saturate(s.roughness * (1.0 - s.metalness)),
        ((packed >> 16u) & 255u) != 0u,
    );
    let wet_roughness = f32((packed >> 8u) & 255u) / 255.0;
    var wet = clamp(wetness.x, 0.0, 1.0);
    if wetness.z > 0.0 {
        // The world position, whose height above the water surface decides the band. The noise
        // moves the band's upper edge and leaves the water line alone, as the terrain's does.
        let world = input.relativePosition + engine_frame.camera_world.xyz;
        let above = (world.y - wetness.y) * wetness.z;
        let edge = above * (1.0 + value3(world * 1.7 + vec3f(3.1, 5.2, 7.7)) * 0.6);
        wet = max(wet, 1.0 - smoothstep(0.0, 1.0, edge));
    }
    if wet <= 0.0 {
        return s;
    }
    let bright = dot(s.baseColor, vec3f(0.2126, 0.7152, 0.0722));
    let body = max(mix(vec3f(bright), s.baseColor, 0.3), vec3f(0.0001));
    s.baseColor *= pow(body, vec3f(0.6 * wet * porous));
    // The film can only lower roughness: a surface smoother than the soaked roughness keeps its
    // polish.
    s.roughness = mix(s.roughness, min(s.roughness, wet_roughness), wet);
    return s;
}

/// The surface as the material's own values make it: its base color times the vertex color, its
/// metalness, roughness and emissive light, and the normal of the input, with the material's
/// texture maps in the builds that have them.
fn defaultSurface(input: SurfaceInput) -> Surface {
    let m = material_row;
    var s: Surface;
    s.baseColor = m.color.rgb * input.vertexColor.rgb;
    s.alpha = opacity_of(input.vertexColor.a);
    s.metalness = m.surface.x;
    s.roughness = m.surface.y;
    s.normal = input.normal;
    s.emissive = m.emissive.rgb * m.strengths.w;
    s.occlusion = 1.0;
    s.irradiance = vec3f(0.0);
#ifdef CUSTOM
    s.reflection = vec4f(0.0);
    s.lobe = vec4f(0.0);
    s.shadowOffset = vec3f(0.0);
#ifdef CUSTOM_LAMP_OFFSET
    s.lampOffset = vec3f(0.0);
#endif
#ifdef CUSTOM_FACE_SHADE
    s.faceShade = 0.0;
#endif
#ifdef CUSTOM_SUNLIGHT
    s.sunlight = 1.0;
#endif
    // The diffuse light takes the surface's own normal unless the function names another.
    s.diffuseNormal = input.normal;
#ifdef CUSTOM_AMBIENT_NORMAL
    // So does the sky's light, in the builds of a function that names a normal for it.
    s.ambientNormal = input.normal;
#endif
#ifdef CUSTOM_OCCLUSION_MINIMUM
    // The surface's occlusion multiplies screen-space occlusion unless the function says it
    // already holds that shade.
    s.occlusionByMinimum = false;
#endif
#ifdef CUSTOM_OCCLUSION_DIRECT
    // The surface's occlusion leaves direct light whole unless the function says otherwise.
    s.occlusionDirect = 0.0;
#endif
#ifdef CUSTOM_TRANSMISSION_COLOR
    // The light from behind takes the base color unless the function names another.
    s.transmissionColor = s.baseColor;
#endif
#endif
#ifdef TRANSMISSION
    s.transmission = transmission_row.values.x;
    s.thickness = transmission_row.values.y;
#else ifdef TRANSLUCENCY
    s.thickness = volume_row.values.y;
#else ifdef CUSTOM
    s.transmission = 0.0;
    s.thickness = 0.0;
#endif
#ifdef TRANSLUCENCY
#ifdef CUSTOM
    s.transmission = 0.0;
#endif
    s.diffuseTransmission = translucency_row.w;
    s.diffuseTransmissionColor = translucency_row.rgb;
#else ifdef CUSTOM
    s.diffuseTransmission = 0.0;
    s.diffuseTransmissionColor = vec3f(1.0);
#endif
#ifdef COAT_SHEEN
    s.clearcoat = coat_sheen_row.coat.x;
    s.clearcoatRoughness = coat_sheen_row.coat.y;
    s.clearcoatNormal = input.normal;
    s.sheenColor = coat_sheen_row.sheen.rgb;
    s.sheenRoughness = coat_sheen_row.sheen.w;
    s.iridescence = film_row.x;
    s.iridescenceIor = film_row.y;
    s.iridescenceThickness = film_row.w;
#ifndef CUSTOM
    s.anisotropy = anisotropy_row.x;
    s.anisotropyRotation = anisotropy_row.y;
    s.anisotropyDirection = vec2f(1.0, 0.5);
    s.anisotropyMapStrength = 1.0;
    s.anisotropyTangent = vec3f(0.0);
    s.anisotropyBitangent = vec3f(0.0);
#endif
#else ifdef CUSTOM
    s.clearcoat = 0.0;
    s.clearcoatRoughness = 0.0;
    s.clearcoatNormal = input.normal;
    s.sheenColor = vec3f(0.0);
    s.sheenRoughness = 1.0;
    s.iridescence = 0.0;
    s.iridescenceIor = 1.0;
    s.iridescenceThickness = 0.0;
#endif
#ifdef MAPS
    s = with_maps(s, input);
#else
#ifdef COAT_SHEEN
#ifndef CUSTOM
    // A surface without maps gives the stretch no direction of its own, so the lobe takes any
    // frame square to the normal.
    if (u32(m.strengths.z) & ANISOTROPY_FLAG) != 0u {
        let frame = normal_frame(input);
        s.anisotropyTangent = frame[0];
        s.anisotropyBitangent = frame[1];
    }
#endif
#endif
#endif
    return s;
}

/// The alpha of the pixel's surface, as the shading's surface takes it: a custom material's from
/// its own function. The standard material's is the material's opacity times the vertex color's
/// alpha, times the base color map's alpha in the builds with maps, read at the coordinates that
/// the relief shifts, as `defaultSurface` finds it. The depth prepass's cut reads it without the
/// rest of the surface.
fn surface_alpha(input: SurfaceInput) -> f32 {
#ifdef CUSTOM_UNLIT
    return unlit(input).a;
#else ifdef CUSTOM_SURFACE
    return surface(input).alpha;
#else
    var alpha = opacity_of(input.vertexColor.a);
#ifdef MAPS
    let raw = map_coordinates(input);
    if map_ready(material_row.maps.x) {
        alpha *= base_color_of(raw).a;
    }
#endif
    return alpha;
#endif
}

#ifdef CUSTOM
/// Fills the object's id and matrices for a custom material that reads them, and returns the
/// instance's index in its batch and the object's id, or zeros when the material reads neither.
fn fill_object(found: Instance) -> vec2u {
    var ids = vec2u(0u);
#ifdef OBJECT_IDS
    ids = object_ids(found);
    object.id = ids.y;
#endif
#ifdef OBJECT_MATRICES
    object.worldMatrix = affine_matrix(found.row_x, found.row_y, found.row_z);
    object.normalMatrix = affine_normal_matrix(found.row_x, found.row_y, found.row_z);
#endif
    return ids;
}
#endif

#ifdef CUSTOM_VERTEX_OFFSET
/// What the vertex offset function reads of a vertex at `position` with `normal`, with the
/// instance's index from `ids` when the material reads it.
fn vertex_input(v: VertexIn, position: vec3f, normal: vec3f, ids: vec2u) -> VertexInput {
    var input: VertexInput;
    input.position = position;
    input.normal = normal;
#ifdef UV0
    input.uv = mesh_uv(v.uv0);
#endif
#ifdef CUSTOM_UV1
    input.uv1 = mesh_second_uv(v.uv1);
#endif
#ifdef CUSTOM_VERTEX_COLOR
    input.colors = v.vertex_color;
#endif
#ifdef OBJECT_IDS
    input.instance = ids.x;
#endif
#ifdef CUSTOM_TARGET
    input.vertexRecord = v.vertex_record;
#endif
#ifdef CUSTOM_TANGENT
    input.tangent = v.tangent;
#endif
    return input;
}
#endif

#ifdef MOTION
/// What a motion build's vertex shader passes on: this frame's clip position, where this frame's
/// point would have shown in the last frame, and where the moved point showed in it. A masked
/// build passes the surface's own values too, which its mask's test reads.
struct MotionOut {
    @invariant @builtin(position) clip: vec4f,
    @location(0) still: vec4f,
    @location(1) last: vec4f,
#ifdef ALPHA_MASK
    @location(2) @interpolate(flat, either) material: u32,
    /// The position relative to the camera.
    @location(3) relative: vec3f,
    @location(4) normal: vec3f,
#ifdef CUSTOM_UV1
    /// The first texture coordinates, then the second.
    @location(5) uv: vec4f,
#else
    @location(5) uv: vec2f,
#endif
#ifdef VERTEX_COLOR
    @location(6) vertex_color: vec4f,
#endif
#ifdef ROW_VALUES
    @location(7) @interpolate(flat, either) row_color: vec4f,
    @location(8) @interpolate(flat, either) row_values: vec4f,
#endif
#ifdef ALPHA_HASH
    /// The position in the mesh's own space, where the alpha hash finds its pattern.
    @location(9) mesh_place: vec3f,
#endif
    /// The object's origin, relative to the camera.
    @location(10) @interpolate(flat, either) origin: vec3f,
#ifdef OBJECT_IDS
    /// The instance's index in its batch, then the object's id.
    @location(11) @interpolate(flat, either) ids: vec2u,
#endif
#ifdef OBJECT_MATRICES
    /// The rows of the object's world matrix that give x, y and z, relative to the camera.
    @location(12) @interpolate(flat, either) world_x: vec4f,
    @location(13) @interpolate(flat, either) world_y: vec4f,
    @location(14) @interpolate(flat, either) world_z: vec4f,
#endif
#endif
}

@vertex
#ifdef WEBGL2
fn vs(v: VertexIn, i: InstanceIn) -> MotionOut {
#else
fn vs(v: VertexIn, i: InstanceIn, l: LastIn) -> MotionOut {
#endif
    let found = find_instance(i);
#ifdef ROW_VALUES
    let row = row_values_of(found);
#endif
    let origin = relative_position(found, vec3f(0.0));
    fill_builtins(origin);
#ifdef ROW_VALUES
    object.values = row.values;
#endif
    let ids = fill_object(found);
#ifdef CUSTOM_UNIFORMS
    material = load_material_uniforms(found.material);
#endif
#ifdef CUSTOM_TEXTURES
    load_custom_texture_layers(found.material);
#endif
#ifdef CARDS
    let position = thinned(i, mesh_position(v.position), v.vertex_record);
#else
    let position = mesh_position(v.position);
#endif
    let input = vertex_input(v, position, v.normal, ids);
    let now = relative_position(found, position + vertexOffset(input));
    frame.time = motion_block.last_clock.x;
    frame.deltaTime = motion_block.last_clock.y;
    frame.index = bitcast<u32>(motion_block.last_clock.z);
    // The second call moves the vertex as the frame before did, so a vertex offset that reads
    // data a pass wrote for both frames takes that frame's part.
    frame.lastFrame = true;
#ifdef WEBGL2
    let last = last_transform(found);
#else
    let last = last_transform(found, l);
#endif
    let places = last_places(found, last, now, position + vertexOffset(input));
    var out: MotionOut;
    out.clip = clip_of(found, now);
    out.still = places.still;
    out.last = places.last;
#ifdef ALPHA_MASK
    out.material = found.material;
    out.relative = now;
    // The surface function reads a normal in the world's space, as it does where it shades.
    out.normal = world_normal(found, v.normal);
#ifdef CUSTOM_UV1
    out.uv = vec4f(mesh_uv(v.uv0), mesh_second_uv(v.uv1));
#else
    out.uv = mesh_uv(v.uv0);
#endif
#ifdef VERTEX_COLOR
    out.vertex_color = v.vertex_color;
#endif
#ifdef ROW_VALUES
    out.row_color = row.color;
    out.row_values = row.values;
#endif
#ifdef ALPHA_HASH
    out.mesh_place = position;
#endif
    out.origin = origin;
#ifdef OBJECT_IDS
    out.ids = ids;
#endif
#ifdef OBJECT_MATRICES
    out.world_x = found.row_x;
    out.world_y = found.row_y;
    out.world_z = found.row_z;
#endif
#endif
    return out;
}

@fragment
fn fs(in: MotionOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#ifdef ALPHA_MASK
    // A masked surface cuts the holes of its mask into its motion, at the cutoff, as its caster
    // does.
    material_row = material_of(in.material);
    fill_builtins(in.origin);
#ifdef ROW_VALUES
    object.values = in.row_values;
#endif
#ifdef OBJECT_IDS
    object.id = in.ids.y;
#endif
#ifdef OBJECT_MATRICES
    object.worldMatrix = affine_matrix(in.world_x, in.world_y, in.world_z);
    object.normalMatrix = affine_normal_matrix(in.world_x, in.world_y, in.world_z);
#endif
#ifdef CUSTOM_UNIFORMS
    material = load_material_uniforms(in.material);
#endif
#ifdef CUSTOM_TEXTURES
    load_custom_texture_layers(in.material);
#endif
#ifdef ALPHA_HASH
    hash_place = in.mesh_place;
#endif
    var input: SurfaceInput;
    input.relativePosition = in.relative;
    // Toward the camera: from the point for a perspective camera, and one direction for an
    // orthographic camera, whose view rays are parallel. A light's view holds the camera's place
    // here, since its own is the light's.
    let eye = engine_frame.camera_eye;
    input.viewDirection = normalize(eye.xyz - in.relative * eye.w);
    // A face's normal comes from how the position changes between pixels. The two GPU paths count
    // pixel rows in opposite directions, so the normal is turned to face the camera, as three.js's
    // flat normals face it.
    let face = normalize(cross(dpdx(in.relative), dpdy(in.relative)));
    let face_normal = select(-face, face, dot(face, input.viewDirection) >= 0.0);
    // Back faces draw only for double-sided materials, and light as front faces do.
    let smooth_normal = normalize(in.normal) * select(-1.0, 1.0, front);
    let flat_shading = (u32(material_row.strengths.z) & FLAT_SHADING) != 0u;
    input.normal = select(smooth_normal, face_normal, flat_shading);
    input.frontFacing = front;
    input.vertexColor = vec4f(1.0);
#ifdef VERTEX_COLOR
    input.vertexColor = in.vertex_color;
#endif
#ifdef ROW_VALUES
    input.vertexColor *= in.row_color;
#endif
    input.worldPosition = in.relative + engine_frame.camera_world.xyz;
#ifdef CUSTOM_UV1
    input.uv = in.uv.xy;
    input.uv1 = in.uv.zw;
#else
    input.uv = in.uv;
#endif
    var coord = in.clip.xyz;
#ifdef WEBGL2
    coord.y = engine_frame.target_size.y - coord.y;
#endif
    input.fragCoord = coord;
#ifdef OBJECT_IDS
    input.instance = in.ids.x;
#endif
#ifdef CUSTOM_UNLIT
    let alpha = unlit(input).a;
#else ifdef CUSTOM_SURFACE
    let alpha = surface(input).alpha;
#else
    let alpha = defaultSurface(input).alpha;
#endif
#ifdef ALPHA_HASH
    if alpha < alpha_hash_threshold(in.mesh_place) {
        discard;
    }
#else
    if alpha < material_row.emissive.w {
        discard;
    }
#endif
#endif
    return surface_motion(in.still, in.last);
}
#else
#ifndef DECAL
@vertex
fn vs(v: VertexIn, i: InstanceIn) -> VertexOut {
    let found = find_instance(i);
#ifdef ROW_VALUES
    let row = row_values_of(found);
#else
    let row = RowValues(vec4f(1.0), vec4f(0.0));
#endif
#ifdef CUSTOM
    let origin = relative_position(found, vec3f(0.0));
    fill_builtins(origin);
    object.values = row.values;
    let ids = fill_object(found);
#endif
#ifdef CUSTOM_UNIFORMS
    material = load_material_uniforms(found.material);
#endif
#ifdef CUSTOM_TEXTURES
    load_custom_texture_layers(found.material);
#endif
    var out: VertexOut;
#ifdef VERTEX_TANGENT
    let source_tangent = v.tangent.xyz;
#else
    let source_tangent = vec3f(0.0);
#endif
#ifdef MORPH
    var source = Morphed(mesh_position(v.position), v.normal, source_tangent, vec4f(1.0));
#ifdef VERTEX_COLOR
    source.color = v.vertex_color;
#endif
    let rest = morph_vertex(found, v.morph, source);
    let rest_position = rest.position;
    let rest_normal = rest.normal;
    let rest_tangent = rest.tangent;
#else
#ifdef CARDS
    let rest_position = thinned(i, mesh_position(v.position), v.vertex_record);
#else
    let rest_position = mesh_position(v.position);
#endif
    let rest_normal = v.normal;
    let rest_tangent = source_tangent;
#endif
#ifdef SKIN
    let skin = skin_of(found, v.joints, v.weights);
    let position = skinned_point(skin, rest_position);
    let normal = skinned_direction(skin, rest_normal);
#else
    let position = rest_position;
    let normal = rest_normal;
#endif
#ifdef CUSTOM_VERTEX_OFFSET
    let offset = vertexOffset(vertex_input(v, position, normal, ids));
    out.relative = relative_position(found, position + offset);
#else ifdef DISPLACEMENT
    let unit_normal = normalize(normal);
    let values = custom_value(found.material, 0u);
    let moved = displacement(found.material, values, mesh_uv(v.uv0), mesh_second_uv(v.uv1));
    out.relative = relative_position(found, position + unit_normal * moved);
    out.heights = relief_heights(world_direction(found, unit_normal), values, moved);
#else
    out.relative = relative_position(found, position);
#endif
#ifdef CASTER
    var clip = caster_clip(found, out.relative, normal);
    clip.z = min(clip.z, clip.w);
    out.clip = clip;
#else
    out.clip = clip_of(found, out.relative);
#endif
    out.normal = world_normal(found, normal);
    out.material = found.material;
    out.row_color = row.color;
    out.vertex_color = vec4f(1.0);
#ifdef VERTEX_COLOR
#ifdef MORPH
    out.vertex_color = rest.color;
#else
    out.vertex_color = v.vertex_color;
#endif
#endif
#ifdef MAPS
    out.uv = vec4f(mesh_uv(v.uv0), mesh_second_uv(v.uv1));
#else ifdef CUSTOM_UV1
    out.uv = vec4f(mesh_uv(v.uv0), mesh_second_uv(v.uv1));
#else ifdef UV0
    out.uv = mesh_uv(v.uv0);
#endif
#ifdef VERTEX_TANGENT
    // As three.js does: the tangent through the world matrix, and the bitangent at right angles
    // to the normal and the tangent, on the side that the tangent's w gives.
#ifdef SKIN
    let mesh_tangent = skinned_direction(skin, rest_tangent);
#else
    let mesh_tangent = rest_tangent;
#endif
    let tangent = normalize(world_direction(found, mesh_tangent));
    out.tangent = tangent;
    out.bitangent = normalize(cross(out.normal, tangent) * v.tangent.w);
#endif
#ifdef ALPHA_HASH
    out.mesh_place = mesh_position(v.position);
#endif
#ifdef CUSTOM
    out.origin = origin;
#endif
#ifdef CUSTOM
    out.row_values = row.values;
#endif
#ifdef LOD_FADE
    out.lod = instance_lod(i, found.source);
#endif
#ifdef OBJECT_MATRICES
    out.world_x = found.row_x;
    out.world_y = found.row_y;
    out.world_z = found.row_z;
#endif
#ifdef OBJECT_IDS
    out.ids = ids;
#endif
#ifdef PICK
    out.key = pick_key(found);
#endif
#ifdef TRANSMISSION
    out.scale = axis_scales(found);
#else ifdef TRANSLUCENCY
    out.scale = axis_scales(found);
#endif
    return out;
}
#endif

/// The light around a surface, from the scene's reflection probes and its environment, times the
/// material's factor of it: the light that it reflects along its view's reflection, and its
/// irradiance. Probes light the surfaces inside their boxes, and the environment the share that
/// they leave (null3d::probes).
struct Surrounding {
    radiance: vec3f,
    irradiance: vec3f,
    // The environment's part of the radiance, and the share of the reflection that it answers for.
    sky: vec3f,
    sky_share: f32,
#ifdef TRANSLUCENCY
    // The irradiance on the back of a surface that lets light through.
    behind: vec3f,
#endif
}

/// The normal along which the surface reflects the light around it. An anisotropic lobe reflects
/// about a direction bent away from the normal across its stretched axis, as three.js's
/// `getIBLAnisotropyRadiance` bends it. Other surfaces reflect about their own normal.
fn reflection_normal(m: PbrMaterial, normal: vec3f, to_view: vec3f) -> vec3f {
#ifdef COAT_SHEEN
    if m.anisotropy > 0.0 {
        let bitangent = m.anisotropy_b;
        let across = normalize(cross(cross(bitangent, to_view), bitangent));
        let weight = pow(1.0 - m.anisotropy * (1.0 - m.roughness), 4.0);
        return normalize(mix(across, normal, weight));
    }
#endif
    return normal;
}

fn probe_surrounding(
    relative: vec3f,
    normal: vec3f,
    radiance_normal: vec3f,
    to_view: vec3f,
    roughness: f32,
) -> Surrounding {
    let env = engine_frame.environment;
    var radiance = vec3f(0.0);
    var irradiance = vec3f(0.0);
    if has_environment(env) {
        radiance = environment_radiance(env, to_view, radiance_normal, roughness);
        irradiance = environment_irradiance(env, normal);
    }
    var sky = radiance;
    var sky_share = 1.0;
#ifdef TRANSLUCENCY
    // The light through the point keeps the surface's own normal, whatever normal the sky's light
    // takes.
    let back = -radiance_normal;
    var behind = vec3f(0.0);
    if has_environment(env) {
        behind = environment_irradiance(env, back);
    }
#endif
    // A decal modulates the surface under it, which reflects the probes already, so the decal
    // build reads none: that keeps its fragment stage within WebGL2's texture units.
#ifndef DECAL
    if has_probes() && (u32(material_row.strengths.z) & NO_PROBES_FLAG) == 0u {
        let reflected = reflected_direction(to_view, radiance_normal, roughness);
#ifdef CUSTOM_AMBIENT_NORMAL
        // The probes' irradiance takes the normal of the sky's light, as the environment's does,
        // and their reflection keeps the surface's own.
        let probe_normal = normal;
#else
        let probe_normal = radiance_normal;
#endif
#ifdef TRANSLUCENCY
        let local = probe_light(relative, reflected, probe_normal, roughness, back);
#else
        let local = probe_light(relative, reflected, probe_normal, roughness);
#endif
        sky_share = 1.0 - local.weight;
        sky = radiance * sky_share;
        radiance = local.radiance + sky;
        irradiance = local.irradiance + irradiance * (1.0 - local.weight);
#ifdef TRANSLUCENCY
        behind = local.behind + behind * (1.0 - local.weight);
#endif
    }
#endif
    let strength = material_row.uv_u.w;
#ifdef TRANSLUCENCY
    return Surrounding(radiance * strength, irradiance * strength, sky * strength, sky_share * strength, behind * strength);
#else
    return Surrounding(radiance * strength, irradiance * strength, sky * strength, sky_share * strength);
#endif
}

/// True when a surface has light around it to read: the environment's, the probes', or both. A
/// decal reads no probes, since it modulates the surface under it, which reflects them already.
fn has_surrounding() -> bool {
#ifdef DECAL
    return has_environment(engine_frame.environment);
#else
    return has_environment(engine_frame.environment) || has_probes();
#endif
}

#ifdef CUSTOM_LOBE
/// The light that a surface reflects toward the camera from the point and spot lights of its
/// cluster, with the material's own lobe added beside each light's base specular. It walks the
/// cluster itself rather than calling `null3d::lights`'s loop, because a library module cannot call
/// a function of the shader that declares it, and the material declares the lobe here. Area lights
/// keep the base lobe, and the per-light work beyond the lobe is the library's own `cluster_sample`.
/// The arguments are those that `light_surface` passes to its clustered lights, and `lobe_values`
/// holds the material's four values for its lobe.
fn clustered_lobed_light(
    m: PbrMaterial,
    relative: vec3f,
    normal: vec3f,
    mesh_normal: vec3f,
    face_normal: vec3f,
    to_view: vec3f,
    compensation: vec3f,
    lobe_values: vec4f,
) -> Reflected {
    var sum = Reflected(vec3f(0.0), vec3f(0.0));
    let found = cluster_lights(relative);
    let tint_shadow = (u32(material_row.strengths.z) & BLEND_FLAG) == 0u;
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
        if kind >= KIND_RECT {
            continue;
        }
#endif
        let sample = cluster_sample(light, relative, normal, mesh_normal, face_normal, to_view, tint_shadow);
        var reflected = direct_light(m, normal, to_view, sample.to_light, sample.incoming, compensation);
        // The material's own lobe adds its specular beside the base lobe's for this light. It
        // knows the light, the view and the half vector, which a surface function cannot see.
        reflected.specular += lobe(LobeInput(
            normal,
            to_view,
            sample.to_light,
            half_vector(sample.to_light, to_view),
            m.roughness,
            m.specular_blended,
            reflected.specular,
            saturate(dot(normal, sample.to_light)) * m.openness * sample.incoming,
            lobe_values,
        ));
        sum.diffuse += reflected.diffuse;
        sum.specular += reflected.specular;
    }
    return sum;
}
#endif

/// The light that a surface reflects toward the camera from the scene's lights: the sun, less
/// where its shadows fall, the fill directional lights, the point and spot lights of the
/// surface's cluster, the ambient and
/// hemisphere lights, `extra` irradiance such as a light map's, and the light around it, from the
/// reflection probes and the environment, times the material's factor of it. That light adds to
/// the ambient and hemisphere lights, as three.js adds the environment's, and neither its
/// intensity nor the material's factor scales them.
/// `occlusion` darkens the ambient and hemisphere lights and the environment's diffuse light, less
/// so in the corners of a pale surface, whose walls light each other in their own color. It darkens
/// the specular light as three.js's `computeSpecularOcclusion` does. The environment's specular
/// light also fades where the shading `normal` reflects the view below the mesh's own
/// `vertex_normal`. The sun and the clustered lights move their shadow lookups off the surface by
/// the mesh's own normal, `vertex_normal`, before a normal map bends it. `face_normal` is the
/// normal of the mesh's triangle, turned toward the camera. Where the triangle faces a light, the
/// sun compares each stored depth with its plane. Where it faces away, every light's lookup moves
/// off the triangle's own stored face.
/// `contact` is the share of the sun's light that the sun's contact shadows let through. `relative`
/// is the surface's position relative to the camera, and `shadow_offset` a distance from it that
/// the sun's shadow reads instead, which a surface names with `Surface.shadowOffset`. `lamp_offset`,
/// from `Surface.lampOffset`, moves the point that the clustered lights light. `to_view`
/// points from the surface toward the camera, and `dfg` holds the split-sum terms at the surface's
/// roughness and view angle.
/// `reflection` holds light from the mirror direction and its share, from screen-space
/// reflections and a custom material's planar reflection, which takes the place of that share of
/// the reflection probes' and the environment's reflection, with or without either. `lobe_values`
/// holds the material's own values for its lobe function, which the engine calls for the sun and
/// for each point and spot light. In the TRANSLUCENCY builds the lights also gather the light that
/// reaches the surface's back, and the ambient, hemisphere and environment light from behind goes
/// to `back_indirect`.
/// `diffuse_normal` lights the sun's diffuse light and the ambient and hemisphere lights. In the
/// builds of a surface that names a normal for the sky's light, `ambient_normal` lights the
/// ambient and hemisphere lights in its place, and the environment's, the probes' and the probe
/// grid's irradiance too. The specular light and the light from behind keep `normal`.
fn light_surface(
    m: PbrMaterial,
    relative: vec3f,
    shadow_offset: vec3f,
#ifdef CUSTOM_LAMP_OFFSET
    lamp_offset: vec3f,
#endif
    normal: vec3f,
    diffuse_normal: vec3f,
#ifdef CUSTOM_AMBIENT_NORMAL
    ambient_normal: vec3f,
#endif
    vertex_normal: vec3f,
    face_normal: vec3f,
    to_view: vec3f,
    dfg: vec2f,
    extra: vec3f,
    occlusion: f32,
    contact: f32,
    reflection: vec4f,
    bounce: vec4f,
    lobe_values: vec4f,
) -> vec3f {
    let compensation = multiscatter_compensation(m.specular_blended, dfg);
    let to_sun = -engine_frame.sun_direction.xyz;
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
    let scatter_on = scatter_row.x + scatter_row.y + scatter_row.z > 0.0;
    let diffuse_light = m.openness * brdf_lambert(m.diffuse);
#endif
#endif
#endif
#endif
    // A material that draws both faces casts both, so each shadow map holds the face of its mesh
    // that meets the light first. Behind a triangle that faces away from a light lies its mesh's
    // face toward the light, as on the far side of a closed shape, not the triangle itself, so the
    // lookups keep the light's biases: the sun's takes the triangle's normal turned toward the sun,
    // and the point and spot lights' take none.
    let both_faces = (u32(material_row.strengths.z) & DOUBLE_SIDED_FLAG) != 0u;
    let sun_side = select(face_normal, -face_normal, dot(face_normal, to_sun) < 0.0);
    let sun_face = select(face_normal, sun_side, both_faces);
    let own_face = select(face_normal, vec3f(0.0), both_faces);
    // The sun's shadow reads the point that the surface names, which a card moves to the surface
    // that it shows. The clustered lights read a point of their own where the surface names one, and
    // the other lights and the probes read the surface itself.
    let shadow_point = relative + shadow_offset;
    // A blended surface draws in the transparent pass, whose frame group holds the opaque copy
    // at the tint map's binding alone while a frame draws opaque shadows: its shadow stays scalar.
    let tint_shadow = (u32(material_row.strengths.z) & BLEND_FLAG) == 0u;
    var sun_color = engine_frame.sun_color.rgb;
#ifdef RECEIVE_SHADOWS
#ifdef TRANSLUCENCY
    // The sun lights a surface that lets light through on either side, so the lookup always
    // runs, from the side that the sun falls on. Contact shadows march from the side the camera
    // sees, so only a surface that faces the sun takes them: from the back, the march would find
    // the surface itself in its way.
    let seen = shadow_point + engine_frame.shadow_origin.xyz;
    let facing = dot(normal, to_sun) > 0.0;
#ifdef CUSTOM_SUNLIGHT
    sun_color *= own_share(sun_shadow(seen, lit_side(vertex_normal, to_sun), sun_face, to_sun) * select(1.0, contact, facing));
#else ifdef SHADOW_TINT
#ifndef PARALLAX
#ifndef TRANSMISSION
    sun_color *= sun_shadow_factor(seen, lit_side(vertex_normal, to_sun), sun_face, to_sun, tint_shadow) * select(1.0, contact, facing);
#else
    sun_color *= sun_shadow(seen, lit_side(vertex_normal, to_sun), sun_face, to_sun) * select(1.0, contact, facing);
#endif
#else
    sun_color *= sun_shadow(seen, lit_side(vertex_normal, to_sun), sun_face, to_sun) * select(1.0, contact, facing);
#endif
#else
    sun_color *= sun_shadow(seen, lit_side(vertex_normal, to_sun), sun_face, to_sun) * select(1.0, contact, facing);
#endif
#else
    // A surface that faces away from the sun gets none of its light whatever the shadow map
    // holds, so it skips the lookup and the filter's reads. A coat that faces the sun still
    // takes its shadow. Contact shadows add the short shadows that the map's texels are too
    // coarse to hold.
#ifdef COAT_SHEEN
    let facing = max(dot(normal, to_sun), coat_facing(to_sun));
#else
    let facing = dot(normal, to_sun);
#endif
    if facing > 0.0 {
#ifdef PARALLAX
        sun_color *= own_share(sun_shadow(shadow_point + engine_frame.shadow_origin.xyz, vertex_normal, sun_face, to_sun) * contact);
#else ifdef CUSTOM_SUNLIGHT
        sun_color *= own_share(sun_shadow(shadow_point + engine_frame.shadow_origin.xyz, vertex_normal, sun_face, to_sun) * contact);
#else ifdef SHADOW_TINT
#ifndef TRANSMISSION
        sun_color *= sun_shadow_factor(shadow_point + engine_frame.shadow_origin.xyz, vertex_normal, sun_face, to_sun, tint_shadow) * contact;
#else
        sun_color *= sun_shadow(shadow_point + engine_frame.shadow_origin.xyz, vertex_normal, sun_face, to_sun) * contact;
#endif
#else
        sun_color *= sun_shadow(shadow_point + engine_frame.shadow_origin.xyz, vertex_normal, sun_face, to_sun) * contact;
#endif
#ifdef CUSTOM_FACE_SHADE
        // The fade follows the strength of the sun's shadow, and a sun without shadows has none.
        if shadows.cascades.forward.w > 0.0 {
            sun_color *= mix(1.0, face_light(to_sun), shadows.cascades.biases.w);
        }
#endif
    }
#endif
#endif
#ifdef COAT_SHEEN
    // The layers gather their light first, and the sheen keeps part of it from the base.
    sun_color *= layered_light(normal, to_view, to_sun, sun_color);
#endif
    var sun = direct_light(m, normal, to_view, to_sun, sun_color, compensation);
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
    if (scatter_on) {
        sun.diffuse = scatter_direct_diffuse(
            diffuse_light * sun_color,
            m.specular,
            m.specular_grazing,
            m.roughness,
            normal,
            to_view,
            to_sun,
            scatter_row.xyz,
            scatter_row.w,
        );
    }
#endif
#endif
#endif
#endif
#ifdef CUSTOM_DIFFUSE_NORMAL
    // The diffuse light takes the surface's own normal, and the specular keeps the surface normal.
    // The sun's colour holds its shadow by now, so one lookup lights both.
    let v_dot_h = saturate(dot(to_view, null3d::math::half_vector(to_sun, to_view)));
    let fresnel = f_schlick(m.specular, m.specular_grazing, v_dot_h);
    let sun_cosine = saturate(dot(diffuse_normal, to_sun));
    let shape = rough_diffuse(
        m.roughness,
        sun_cosine,
        saturate(dot(diffuse_normal, to_view)),
        dot(to_sun, to_view),
    );
    sun.diffuse = sun_cosine * m.openness * sun_color
        * brdf_lambert(m.diffuse) * (shape * (1.0 - fresnel));
#endif

#ifdef CUSTOM_LOBE
    // The material's own lobe adds its specular beside the base lobe's for the sun. It knows the
    // light, the view and the half vector, which a surface function cannot see.
    sun.specular += lobe(LobeInput(
        normal,
        to_view,
        to_sun,
        half_vector(to_sun, to_view),
        m.roughness,
        m.specular_blended,
        sun.specular,
        saturate(dot(normal, to_sun)) * m.openness * sun_color,
        lobe_values,
    ));
#endif

    // The fill directional lights add their light beside the main light's, without its shadows.
    let fills = min(u32(engine_frame.sun_color.w), FILL_LIGHT_SLOTS);
    for (var k = 0u; k < fills; k++) {
        let direction = engine_frame.fill_dir[k];
        let color = engine_frame.fill_col[k];
        // The light enters the clear coat and sheen first, and the translucency builds add the
        // share that reaches the surface's back, as the sun's light does above.
        var incoming = color.rgb;
#ifdef COAT_SHEEN
        incoming *= layered_light(normal, to_view, -direction.xyz, incoming);
#endif
#ifdef TRANSLUCENCY
        gather_back_light(normal, -direction.xyz, incoming);
#endif
        var fill = direct_light(m, normal, to_view, -direction.xyz, incoming, compensation);
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
        if (scatter_on) {
            fill.diffuse = scatter_direct_diffuse(
                diffuse_light * incoming,
                m.specular,
                m.specular_grazing,
                m.roughness,
                normal,
                to_view,
                -direction.xyz,
                scatter_row.xyz,
                scatter_row.w,
            );
        }
#endif
#endif
#endif
#endif
        sun.diffuse += fill.diffuse;
        sun.specular += fill.specular;
    }
#ifdef TRANSLUCENCY
    gather_back_light(normal, to_sun, sun_color);
    back_indirect = ambient_light(-normal) * occlusion;
#endif
#ifdef CUSTOM_LAMP_OFFSET
    // The mesh's triangle does not lie at a moved point, so the shadow lookup there takes the
    // shading normal, which the surface function gives for that place.
    let lamp_moved = any(lamp_offset != vec3f(0.0));
    let cluster_point = relative + lamp_offset;
    let cluster_mesh = select(vertex_normal, normal, lamp_moved);
    let cluster_face = select(own_face, normal, lamp_moved);
#else
    let cluster_point = relative;
    let cluster_mesh = vertex_normal;
    let cluster_face = own_face;
#endif
#ifdef CUSTOM_LOBE
    // The material's own lobe answers each light, so the cluster's point and spot lights run
    // through the loop of this file.
    let clustered = clustered_lobed_light(
        m,
        cluster_point,
        normal,
        cluster_mesh,
        cluster_face,
        to_view,
        compensation,
        lobe_values,
    );
#else
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
    set_cluster_scatter(scatter_row);
#endif
#endif
#endif
#endif
    let clustered = clustered_light(
        m, cluster_point, normal, cluster_mesh, cluster_face, to_view, compensation, tint_shadow,
    );
#endif
    let n_dot_v = saturate(dot(normal, to_view));
    // Screen-space bounce light adds to the ambient and hemisphere lights. It takes the place of
    // the environment's diffuse light by its share, as a reflection probe's does, and the
    // environment keeps the rest where a ray left the screen.
    let bounce_share = bounce.a;
#ifdef CUSTOM_AMBIENT_NORMAL
    let surrounding_light = ambient_light(ambient_normal) + bounce.rgb * bounce_share + extra;
#else ifdef CUSTOM_DIFFUSE_NORMAL
    let surrounding_light = ambient_light(diffuse_normal) + bounce.rgb * bounce_share + extra;
#else
    let surrounding_light = ambient_light(normal) + bounce.rgb * bounce_share + extra;
#endif
#ifdef COAT_SHEEN
    let ambient = indirect_diffuse(m, surrounding_light, dfg)
        * layered_ambient(surrounding_light, n_dot_v, occlusion);
#else
    let ambient = indirect_diffuse(m, surrounding_light, dfg);
#endif
    let direct = sun.diffuse + sun.specular + clustered.diffuse + clustered.specular;
    // The light that bounces between the walls of a corner puts some of the shade's light back, in
    // the surface's color. Screen-space bounce light holds that light already, so its share keeps
    // the plain shade.
    let shade = mix(bounced_occlusion(m.diffuse, occlusion), vec3f(occlusion), bounce_share);
    var indirect = ambient * shade;
#ifdef TRANSMISSION
    diffuse_light = sun.diffuse + clustered.diffuse + indirect;
#else ifdef SUBSURFACE
    diffuse_light = sun.diffuse + clustered.diffuse + indirect;
#endif
    let env = engine_frame.environment;
    let mirrored = saturate(reflection.a);
#ifdef PROBE_GRID
    if has_surrounding() || mirrored > 0.0 || has_probe_grid(engine_frame.probe_grid) {
#else
    if has_surrounding() || mirrored > 0.0 {
#endif
        // The irradiance around the surface takes the normal of the sky's light, and the
        // reflection keeps the surface's own.
#ifdef CUSTOM_AMBIENT_NORMAL
        let sky_normal = ambient_normal;
#else
        let sky_normal = normal;
#endif
        let around = probe_surrounding(relative, sky_normal, reflection_normal(m, normal, to_view), to_view, m.roughness);
#ifdef TRANSLUCENCY
        var behind = around.behind;
#endif
        // The bounce light's share takes the environment's diffuse light with it, so the two do not
        // count the same light twice.
        var irradiance = around.irradiance * (1.0 - bounce_share);
        var surrounding_radiance = around.radiance;
        // The probe grid takes the environment's diffuse light over where the sketch sets one. It
        // knows how much sky the surface sees, so the bounce light's share takes the place of the
        // grid's own bounce first.
#ifdef PROBE_GRID
        if has_probe_grid(engine_frame.probe_grid) {
            // `relative` is from this view's own camera, so a reflection's view reads its own place.
            let world = engine_frame.camera_world.xyz + relative;
            let reflected = reflected_direction(to_view, reflection_normal(m, normal, to_view), m.roughness);
            let environment = environment_irradiance(env, sky_normal);
            let grid_light = probe_grid_light(engine_frame.probe_grid, world, sky_normal, reflected, vertex_normal.y, environment, bounce_share, m.roughness);
            irradiance = mix(irradiance, grid_light.irradiance, grid_light.weight);
#ifdef TRANSLUCENCY
            let grid_behind = probe_grid_behind(engine_frame.probe_grid, world, -normal, environment_irradiance(env, -normal));
            behind = mix(behind, grid_behind, grid_light.weight);
#endif
            // Where the sky is closed off, the light of the surroundings takes the place of its
            // reflection. The reflection probes keep their share.
            if grid_light.open < 1.0 {
                let closed = (1.0 - grid_light.open) * grid_light.weight;
                surrounding_radiance += closed * (grid_light.around * around.sky_share - around.sky);
            }
        }
#endif
        let radiance = mix(surrounding_radiance, reflection.rgb, mirrored);
        var image = indirect_specular(m, radiance, irradiance, dfg);
        // A surface whose light map holds the light around it takes only the reflection, and the
        // reflection's multiple scattering, which reads the irradiance, stays whole: the diffuse
        // light would count the map's light twice.
        let surrounding_diffuse = select(1.0, 0.0, (u32(material_row.strengths.z) & NO_ENVIRONMENT_DIFFUSE_FLAG) != 0u);
        image.diffuse *= surrounding_diffuse;
#ifdef DEBUG_CHANNEL
        // The environment's and the probes' light alone: their irradiance and their reflection,
        // without the bounce light's share, the grid's irradiance, the grid's dimming of the
        // reflection, or a screen-space or planar reflection that takes the reflection's place in
        // the frame.
        var environment_image = indirect_specular(
            m,
            around.radiance,
            around.irradiance * (1.0 - bounce_share),
            dfg,
        );
        environment_image.diffuse *= surrounding_diffuse;
#endif
#ifdef TRANSLUCENCY
        back_indirect += behind * occlusion * surrounding_diffuse;
#endif
#ifdef COAT_SHEEN
        // The sheen takes its share of the environment's light, and the coat reflects it at its
        // own normal and roughness.
        let share = layered_ambient(irradiance, n_dot_v, occlusion);
        image.diffuse *= share;
        image.specular *= share;
#ifdef DEBUG_CHANNEL
        environment_image.diffuse *= share;
        environment_image.specular *= share;
#endif
        let strength = select(0.0, material_row.uv_u.w, has_environment(env));
        let coat_radiance = mix(coat_environment(env, to_view, strength), reflection.rgb, mirrored);
        layered_environment(coat_radiance, to_view, occlusion);
#endif
        let fading = horizon_occlusion(to_view, normal, vertex_normal);
        let specular = image.specular * (specular_occlusion(n_dot_v, occlusion, m.roughness) * fading);
#ifdef DEBUG_CHANNEL
        // The environment's and the probes' whole share: their diffuse light and their reflection,
        // which holds the multiple scattering that reads their irradiance.
        debug_environment_light = environment_image.diffuse * shade
            + environment_image.specular * (specular_occlusion(n_dot_v, occlusion, m.roughness) * fading);
#endif
        indirect += image.diffuse * shade + specular;
#ifdef TRANSMISSION
        diffuse_light += image.diffuse * shade;
#else ifdef SUBSURFACE
        diffuse_light += image.diffuse * shade;
#endif
    }
    return direct + indirect;
}

/// The color a shadow-catcher surface writes: its own color where the main directional light's
/// shadows fall, and nothing where the light reaches it, as three.js's `ShadowMaterial`. The alpha
/// is the material's opacity times the shadow. A lit part of the surface then draws nothing, and the
/// camera sees what lies behind it. The exposure and the tone mapping apply, and the scene's fog does
/// not, as three.js applies them to that material. Only the main directional light's shadows fall on
/// it. The mesh must receive shadows, so a build without `RECEIVE_SHADOWS` draws nothing.
/// `face_normal` is the unit normal of the triangle's plane, turned toward the camera, which the
/// sun's shadow lookup takes.
fn shadow_catcher(s: Surface, input: SurfaceInput, face_normal: vec3f, pixel: vec4f) -> vec4f {
    var shadow = 0.0;
#ifdef RECEIVE_SHADOWS
    shadow = 1.0 - sun_shadow(
        input.relativePosition + engine_frame.shadow_origin.xyz,
        input.normal,
        face_normal,
        -engine_frame.sun_direction.xyz,
    );
#endif
    let shown = finish_material(material_row, s.baseColor, pixel.xy);
    return fragment_color(material_row, shown.rgb, s.alpha * shadow);
}

/// The color of a pixel that shows the surface: the light it reflects and the light it gives off,
/// in the scene's fog, finished for the screen at the pixel's position, and premultiplied by its
/// alpha when the material blends. `pixel` is the fragment's position, whose depth places it in
/// the frame's screen texture. Its ambient occlusion darkens the indirect light, with the surface's
/// own occlusion, and its contact shadows darken the sun's light where the surface receives
/// shadows. A shadow-catcher material draws only the sun's shadows instead (`shadow_catcher`).
fn shade(s: Surface, input: SurfaceInput, pixel: vec4f, material: u32) -> vec4f {
    let normal = normalize(s.normal);
    // The normal that lights the diffuse and ambient light, which a surface function may name apart
    // from the surface's own: a crown of leaves lights as a volume, and each leaf keeps its own
    // normal for its gloss and the light through it.
#ifdef CUSTOM_DIFFUSE_NORMAL
    let diffuse_normal = normalize(s.diffuseNormal);
#else
    let diffuse_normal = normal;
#endif
#ifdef CUSTOM_AMBIENT_NORMAL
    // The normal that lights the sky's light alone, which a surface function names apart from
    // both: a bent normal toward the open sky shades a crown's inside without bending the sun.
    let ambient_normal = normalize(s.ambientNormal);
#endif
    // Where the mesh's normal changes fast between pixels, highlights widen, so they flicker less
    // as the surface moves. As in Filament, the normal is the mesh's own, before a map or a surface
    // function bends it.
#ifdef DECAL
    // A decal's normal comes from the depths around the pixel, whose changes say nothing of how
    // the mesh curves, so its highlights keep their own sharpness.
    let kernel = 0.0;
#else
    let normal_dx = dpdx(input.normal);
    let normal_dy = dpdy(input.normal);
    let kernel = specular_aa_kernel(normal_dx, normal_dy);
#endif
    // The face that the camera sees, which the contact shadows' march starts from: a decal's normal
    // comes from the depths around it, and other surfaces take it from how their position changes
    // between pixels.
#ifdef DECAL
    let face = input.normal;
#else
    let position_dx = dpdx(input.relativePosition);
    let position_dy = dpdy(input.relativePosition);
    let face = cross(position_dx, position_dy);
#endif
    // The normal of the mesh's triangle, turned toward the camera. The shadow maps hold the
    // triangles themselves, so the shadow lookups take it, and a normal map's tilt must not move
    // it: the sun's filter compares each stored depth with the triangle's plane, and a triangle
    // that faces away from a light moves off its own stored face.
    let seen_face = normalize(select(-face, face, dot(face, input.viewDirection) >= 0.0));
    // The alpha tests' derivatives come here too, before the shadow-catcher branch: a derivative
    // must run in uniform control flow, and everything after the branch depends on it.
#ifdef ALPHA_HASH
    let hash_threshold = alpha_hash_threshold(hash_place);
#endif
#ifdef ALPHA_COVERAGE
    let alpha_width = fwidth(s.alpha);
#endif
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
    // The curvature from the geometric normal's change across the screen. The frame's flag gates
    // it so a frame that draws no lookup pays no math and the derivatives end their lives here.
    var mesh_curvature = 0.0;
    if (engine_frame.reflection_corner.w > 0.5) {
        mesh_curvature = 0.5 * (
            length(normal_dx) / max(length(position_dx), 1e-6)
            + length(normal_dy) / max(length(position_dy), 1e-6)
        );
    }
#endif
#endif
#endif
#endif
    if (u32(material_row.strengths.z) & SHADOW_CATCHER_FLAG) != 0u {
        return shadow_catcher(s, input, seen_face, pixel);
    }
#ifdef SUBSURFACE_LOOKUP
#ifndef CUSTOM
#ifndef TRANSMISSION
#ifndef ROW_VALUES
    // The lookup form of light under the surface draws where the blur is off: it reads the
    // material's scatter distances and the mesh's curvature, and leaves blends and transmission
    // alone as the blur does.
    let lookup_draws = mesh_curvature > 1e-4
        && (u32(material_row.strengths.z) & BLEND_FLAG) == 0u;
    if (lookup_draws) {
        let row = material_subsurface(material);
        if (row.w > 0.0) {
            scatter_row = vec4f(max(row.rgb, vec3f(0.0)) * row.w, mesh_curvature);
        }
    }
#endif
#endif
#endif
#endif
    // The material's dielectric specular values, times its specular maps in the MAPS builds.
    var specular = material_row.specular;
#ifdef MAPS
    specular *= specular_texel;
#endif
    let plain = pbr_material(s.baseColor, s.metalness, s.roughness, kernel);
#ifdef TRANSLUCENCY
    // The diffuse transmission's share of the diffuse light passes through to the other side, and
    // the front keeps the rest.
    let through_share = saturate(s.diffuseTransmission);
    var pbr = with_specular(plain, material_row.uv_v.w, specular.rgb, specular.a);
    pbr.diffuse *= 1.0 - through_share;
#else
    var pbr = with_specular(plain, material_row.uv_v.w, specular.rgb, specular.a);
#endif
    // The cracks and joints that the shade map darkens lie too close together for a shadow map, so
    // the direct light can take their shade from the map too, by the material's own strength. At a
    // strength of zero the share is exactly one.
#ifdef CUSTOM_OCCLUSION_DIRECT
    pbr.openness = mix(1.0, crack_light(s.occlusion), saturate(s.occlusionDirect));
#else ifdef MAPS
    pbr.openness = mix(1.0, crack_light(s.occlusion), occlusion_direct);
#endif
    let n_dot_v = saturate(dot(normal, input.viewDirection));
    let dfg = dfg_lut(n_dot_v, pbr.roughness);
#ifdef COAT_SHEEN
    // The thin film's Fresnel term tints the specular reflection, and its reflectance at normal
    // incidence tints the light from all directions, as three.js's physical material sets them.
    let layer_flags = u32(material_row.strengths.z);
    if (layer_flags & IRIDESCENCE_FLAG) != 0u {
        var iridescence = saturate(s.iridescence);
        if (s.iridescenceThickness <= 0.0) {
            iridescence = 0.0;
        }
        if iridescence > 0.0 {
            let dielectric = eval_iridescence(
                1.0, s.iridescenceIor, n_dot_v, s.iridescenceThickness, pbr.specular,
            );
            let metallic = eval_iridescence(
                1.0, s.iridescenceIor, n_dot_v, s.iridescenceThickness, pbr.base_color,
            );
            pbr.iridescence = iridescence;
            pbr.iridescence_fresnel = mix(dielectric, metallic, pbr.metalness);
            pbr.iridescence_reflectance = schlick_to_reflectance(dielectric, 1.0, n_dot_v);
            pbr.iridescence_reflectance_metallic = schlick_to_reflectance(metallic, 1.0, n_dot_v);
        }
    }
#ifndef CUSTOM
    // The anisotropy stretches the specular lobe along a direction of the surface's tangent
    // frame, which the material's rotation turns and its map bends. three.js sets the same values.
    if (layer_flags & ANISOTROPY_FLAG) != 0u && length(s.anisotropyTangent) > 0.0 {
        let direction = normalize(2.0 * s.anisotropyDirection - vec2f(1.0));
        var stretched = rotate_2d(direction, s.anisotropyRotation)
            * (s.anisotropy * s.anisotropyMapStrength);
        var strength = length(stretched);
        if strength <= 0.0 {
            stretched = vec2f(1.0, 0.0);
        } else {
            stretched /= strength;
            strength = saturate(strength);
        }
        pbr.anisotropy = strength;
        pbr.alpha_t = mix(pbr.roughness * pbr.roughness, 1.0, strength * strength);
        pbr.anisotropy_t = s.anisotropyTangent * stretched.x + s.anisotropyBitangent * stretched.y;
        pbr.anisotropy_b = s.anisotropyBitangent * stretched.x - s.anisotropyTangent * stretched.y;
    }
#endif
#endif
#ifdef COAT_SHEEN
    // The coat's roughness takes the clearcoat floor and the geometry's roughness, as three.js's
    // physical material does.
    var coat_sheen: Layers;
    coat_sheen.coat = saturate(s.clearcoat);
    coat_sheen.coat_roughness = max(
        pbr_material(vec3f(0.0), 0.0, s.clearcoatRoughness, kernel).roughness,
        0.0525,
    );
    coat_sheen.coat_normal = normalize(s.clearcoatNormal);
    coat_sheen.sheen_color = max(s.sheenColor, vec3f(0.0));
    coat_sheen.sheen_roughness = clamp(s.sheenRoughness, 0.0001, 1.0);
    begin_layers(coat_sheen);
#endif
    // The frame's lights are exposed already. The surface's own light and its baked light take the
    // exposure here.
#ifdef TRANSMISSION
    // The surface draws over the surfaces that ambient occlusion saw, as a blended one does.
    let blended = true;
#else
    let blended = (u32(material_row.strengths.z) & BLEND_FLAG) != 0u;
#endif
    // The screen texture's values, then what the screen showed along the mirror direction, with a
    // planar reflection over it: the planar reflection's share wins on its plane.
    let screen = screen_read(pixel.xyz, blended);
    // A parallax build reads no screen reflection: the copy it samples is one texture more than
    // WebGPU's default count of sampled textures in a fragment shader allows beside the parallax
    // map. Such a surface reflects the environment, the probes and a planar reflection alone.
#ifdef PARALLAX
    let mirrored = vec4f(0.0);
#else
    let mirrored = screen_reflection(
        screen.hit,
        input.relativePosition,
        normal,
        input.viewDirection,
        pbr.roughness,
    );
#endif
#ifdef CUSTOM
    let planar = saturate(s.reflection.a);
    let screen_share = mirrored.a * (1.0 - planar);
    let mirror_share = planar + screen_share;
    let mirror = (s.reflection.rgb * planar + mirrored.rgb * screen_share) / max(mirror_share, 1e-6);
    let reflection = vec4f(mirror, mirror_share);
#else
    let reflection = mirrored;
#endif
    // The march toward the sun starts from the face that the camera sees. Where that face looks
    // away from the sun, the march runs through the surface itself and always finds it in the way,
    // as on grass that lights both faces as an upper face, seen against the light. Such a face, and
    // a material that leaves contact shadows out, keep all of the sun past them.
    let toward_sun = dot(seen_face, engine_frame.sun_direction.xyz) < 0.0;
    let takes_contact = (u32(material_row.strengths.z) & NO_CONTACT_SHADOWS_FLAG) == 0u;
    let contact = select(1.0, screen.values.w, toward_sun && takes_contact);
#ifdef CUSTOM
    // The material's own values for its lobe, or zeros where it has none, and the point that the
    // sun's shadow reads: a card moves it to the surface that it shows, so its own cast does not
    // fall on it.
    let lobe_values = s.lobe;
    let shadow_offset = s.shadowOffset;
#else
    let lobe_values = vec4f(0.0);
    let shadow_offset = vec3f(0.0);
#endif
#ifdef CUSTOM_OCCLUSION_MINIMUM
    // A surface whose own occlusion already holds the shade that screen-space occlusion sees takes
    // the smaller of the two, so the shade counts once. Other surfaces take their product.
    let screen_shade = screen_occlusion(screen.values);
    let joined_occlusion = select(
        s.occlusion * screen_shade,
        min(s.occlusion, screen_shade),
        s.occlusionByMinimum,
    );
#endif
#ifdef CUSTOM_FACE_SHADE
#ifdef RECEIVE_SHADOWS
    face_shade = vec4f(input.normal, saturate(s.faceShade));
#endif
#endif
#ifdef CUSTOM_SUNLIGHT
#ifdef RECEIVE_SHADOWS
    own_sunlight = saturate(s.sunlight);
#endif
#endif
    let reflected = light_surface(
        pbr,
        input.relativePosition,
        shadow_offset,
#ifdef CUSTOM_LAMP_OFFSET
        s.lampOffset,
#endif
        normal,
        diffuse_normal,
#ifdef CUSTOM_AMBIENT_NORMAL
        ambient_normal,
#endif
        input.normal,
        seen_face,
        input.viewDirection,
        dfg,
        s.irradiance * engine_frame.output.exposure,
#ifdef CUSTOM_OCCLUSION_MINIMUM
        joined_occlusion,
#else
        s.occlusion * screen_occlusion(screen.values),
#endif
        contact,
        reflection,
        screen.bounce,
        lobe_values,
    );
#ifdef TRANSMISSION
    // three.js's getIBLVolumeRefraction: the light from behind, through the diffuse color and less
    // what the specular layer reflects, takes the transmission's share of the diffuse light.
    let share = saturate(s.transmission);
    let fresnel = pbr.specular_blended * dfg.x + pbr.specular_grazing * dfg.y;
    let through = transmitted_light(
        pixel.xyz,
        input.relativePosition,
        normal,
        input.viewDirection,
        pbr.roughness,
        s.thickness,
        transmission_row.values.z,
        transmission_row.attenuation,
        object_scale,
        volume_dispersion,
#ifdef CUSTOM_TRANSMISSION_COLOR
    ) * (s.transmissionColor * (1.0 - pbr.metalness)) * (1.0 - fresnel);
#else
    ) * pbr.diffuse * (1.0 - fresnel);
#endif
#ifdef TONE_MAP
    let emitted = s.emissive * engine_frame.output.exposure;
    let outgoing = reflected - diffuse_light * share + emitted;
#else
    let emitted = s.emissive * engine_frame.output.exposure;
    let outgoing = reflected + (through - diffuse_light) * share + emitted;
#endif
#else ifdef TRANSLUCENCY
    // The light from behind passes the specular layer's share of the light from all directions as
    // the diffuse light does, and only the part that is not metal lets it through.
    let scattered = multiscattering(pbr.specular, pbr.specular_grazing, dfg);
    let energy = 1.0 - scattered.single - scattered.multi;
    let distance = s.thickness * (object_scale.x + object_scale.y + object_scale.z) / 3.0;
    let through = transmitted_diffuse(
        back_indirect,
        s.diffuseTransmissionColor * (1.0 - pbr.metalness),
        through_share,
        energy,
        distance,
        volume_row.attenuation,
    );
    let outgoing = reflected + through + s.emissive * engine_frame.output.exposure;
#else
    let outgoing = reflected + s.emissive * engine_frame.output.exposure;
#endif
#ifdef COAT_SHEEN
    // The sheen's light joins the base's, and the coat covers both.
    let layered = finish_layers(outgoing, input.viewDirection);
#else
    let layered = outgoing;
#endif
#ifdef DEBUG_CHANNEL
    // The light that the channel's own build drew: the reflected and transmitted light of the
    // sources its bits carry, without the surface's own emissive light.
    debug_total_light = layered - s.emissive * engine_frame.output.exposure;
#endif
    // The test comes last, after every derivative, which a discarded fragment still helps compute.
#ifdef ONE_DISCARD
#ifdef ALPHA_COVERAGE
    let coverage = alpha_coverage(s.alpha, alpha_width, material_row.emissive.w, material_row.coverage_shift);
    let cut_out = coverage <= 0.0;
#else
    let cut_out = s.alpha < material_row.emissive.w;
#endif
    drop_where(cut_out | !lod_kept(lod.x, pixel.xy, u32(lod.y)));
#else
#ifdef ALPHA_HASH
    if s.alpha < hash_threshold {
        discard;
    }
#else ifdef ALPHA_COVERAGE
    let coverage = alpha_coverage(s.alpha, alpha_width, material_row.emissive.w, material_row.coverage_shift);
    if coverage <= 0.0 {
        discard;
    }
#else ifdef ALPHA_MASK
    if s.alpha < material_row.emissive.w {
        discard;
    }
#endif
#ifdef LOD_FADE
    if !lod_kept(lod.x, pixel.xy, u32(lod.y)) {
        discard;
    }
#endif
#endif
#ifdef SUBSURFACE
    // The scene color holds this light as the fog left it, and the blur takes its share of it.
#ifdef TRANSLUCENCY
    let under = diffuse_light + through;
#else
    let under = diffuse_light;
#endif
    let unfogged = (u32(material_row.strengths.z) & NO_FOG) != 0u;
    let fog = select(fog_factor(engine_frame.fog, input.relativePosition), 0.0, unfogged);
    // The distance along the view: the clip's w for a perspective camera, and from the depth of
    // reversed depth's orthographic range for an orthographic one.
    let clip = engine_frame.view_proj * vec4f(input.relativePosition, 1.0);
    let range = engine_frame.camera_range;
    let orthographic = range.y - clip.z * (range.y - range.x);
    let along = select(orthographic, clip.w, engine_frame.camera_position.w > 0.0);
    return skin_texel(under * (1.0 - fog), subsurface_row.rgb * subsurface_row.w, along);
#else
#ifdef TRANSMISSION
#ifdef TONE_MAP
    // The copy holds display color, darkened by the vignette already, so the light from behind
    // joins after the tone mapping, as far as the fog lets it.
    let unfogged = (u32(material_row.strengths.z) & NO_FOG) != 0u;
    let fog = select(fog_factor(engine_frame.fog, input.relativePosition), 0.0, unfogged);
    let shade = vignette(
        vignette_place(pixel.xy, engine_frame.occlusion.y),
        engine_frame.target_size.xy,
        engine_frame.vignette,
    );
    let shaded = fogged(layered, input.relativePosition, material_row) * shade;
    let keeps = keeps_display_color(material_row);
    let toned = select(
        tone_map(shaded, engine_frame.output),
        saturate(shaded),
        keeps,
    );
#ifdef COAT_SHEEN
    let display = toned + through * share * (1.0 - fog) * coat_transmittance(input.viewDirection);
#else
    let display = toned + through * share * (1.0 - fog);
#endif
    let finished = vec4f(encode(saturate(display), pixel.xy), 1.0);
#else
    let finished = finish_exposed_material(
        material_row,
        fogged(layered, input.relativePosition, material_row),
        pixel.xy,
    );
#endif
#else ifdef DECAL_GLOSS
    // The surface below the film already holds the air's own light, so the film adds its reflection
    // alone, as far as the haze and the fog let it through.
    let finished = finish_exposed_material(
        material_row,
        layered * clear_share(input.relativePosition, material_row),
        pixel.xy,
    );
#else
    let finished = finish_exposed_material(
        material_row,
        fogged(layered, input.relativePosition, material_row),
        pixel.xy,
    );
#endif
#ifdef DECAL
    let shown = saturate(s.alpha) * decal_fade;
    return vec4f(finished.rgb * shown, shown);
#else ifdef ALPHA_COVERAGE
    return vec4f(finished.rgb, coverage);
#else
    return fragment_color(material_row, finished.rgb, s.alpha);
#endif
#endif
}

#ifdef DEBUG_CHANNEL
/// The lit channel that the frame asks for, in place of the surface's color: the light map's
/// direction weight over two, the environment's share of the surface's light from zero to one, or
/// the shading normal as 0.5 + 0.5 n. Each is written as a display value, which the output's
/// encoding then puts on the canvas.
fn debug_channel(s: Surface, input: SurfaceInput, pixel: vec4f, material: u32) -> vec4f {
    // The surface's shading takes the screen's derivatives, which must run in control flow that
    // every pixel shares. Draw it before the channel decides what to show.
    _ = shade(s, input, pixel, material);
    let channel = engine_frame.clock.w;
    if channel == 1.0 {
        // A material without a directional light map has no weight to show.
        if !debug_has_direction {
            return finish(srgb_to_linear(NOTHING_SHOWN_SRGB), pixel.xy);
        }
        // A weight of one shows mid-gray, black removes the baked light and white doubles it.
        return finish(srgb_to_linear(vec3f(saturate(debug_weight * 0.5))), pixel.xy);
    }
    if channel == 3.0 {
        return finish(srgb_to_linear(normalize(s.normal) * 0.5 + 0.5), pixel.xy);
    }
    // The share takes the channel's own light: drawing the surface's shading writes the light that
    // the environment and the probes give it beside the light that the channel's build drew.
    let environment = dot(debug_environment_light, vec3f(0.2126, 0.7152, 0.0722));
    let total = dot(debug_total_light, vec3f(0.2126, 0.7152, 0.0722));
    let share = select(0.0, saturate(environment / total), total > 1e-6);
    return finish(srgb_to_linear(vec3f(share)), pixel.xy);
}
#endif

#ifdef CUSTOM_UNLIT
/// The color of a surface that shows its own color: its emissive light, fogged and finished as a
/// lit surface's light is, after the same tests of its alpha, with no lights, shadows or
/// reflections, so a pixel of it pays for none of them.
fn shade_unlit(s: Surface, input: SurfaceInput, pixel: vec4f) -> vec4f {
#ifdef ONE_DISCARD
#ifdef ALPHA_COVERAGE
    let coverage = alpha_coverage(s.alpha, fwidth(s.alpha), material_row.emissive.w, material_row.coverage_shift);
    let cut_out = coverage <= 0.0;
#else
    let cut_out = s.alpha < material_row.emissive.w;
#endif
    drop_where(cut_out | !lod_kept(lod.x, pixel.xy, u32(lod.y)));
#else
#ifdef ALPHA_HASH
    if s.alpha < alpha_hash_threshold(hash_place) {
        discard;
    }
#else ifdef ALPHA_COVERAGE
    let coverage = alpha_coverage(s.alpha, fwidth(s.alpha), material_row.emissive.w, material_row.coverage_shift);
    if coverage <= 0.0 {
        discard;
    }
#else ifdef ALPHA_MASK
    if s.alpha < material_row.emissive.w {
        discard;
    }
#endif
#ifdef LOD_FADE
    if !lod_kept(lod.x, pixel.xy, u32(lod.y)) {
        discard;
    }
#endif
#endif
    let finished = finish_exposed_material(
        material_row,
        fogged(s.emissive * engine_frame.output.exposure, input.relativePosition, material_row),
        pixel.xy,
    );
#ifdef ALPHA_COVERAGE
    return vec4f(finished.rgb, coverage);
#else
    return fragment_color(material_row, finished.rgb, s.alpha);
#endif
}
#endif

#ifndef DECAL
/// What a surface function knows of the point that the fragment shows, from the values that the
/// vertex stage passed on and the materials that the fragment stage loaded.
fn surface_input(in: VertexOut, front: bool) -> SurfaceInput {
    var input: SurfaceInput;
    input.relativePosition = in.relative;
    // Toward the camera: from the point for a perspective camera, and one direction for an
    // orthographic camera, whose view rays are parallel.
    let eye = engine_frame.camera_position;
    input.viewDirection = normalize(eye.xyz - in.relative * eye.w);
    // A face's normal comes from how the position changes between pixels. The two GPU paths count
    // pixel rows in opposite directions, so the normal is turned to face the camera, as three.js's
    // flat normals face it.
    let face = normalize(cross(dpdx(in.relative), dpdy(in.relative)));
    let face_normal = select(-face, face, dot(face, input.viewDirection) >= 0.0);
    // Back faces draw only for double-sided materials, and light as front faces do.
    let smooth_normal = normalize(in.normal) * select(-1.0, 1.0, front);
    let flat_shading = (u32(material_row.strengths.z) & FLAT_SHADING) != 0u;
    input.normal = select(smooth_normal, face_normal, flat_shading);
    input.vertexColor = colors_of(in.vertex_color, in.row_color);
#ifdef CUSTOM
    input.worldPosition = in.relative + engine_frame.camera_world.xyz;
#endif
#ifdef MAPS
    input.uv = in.uv.xy;
    input.uv1 = in.uv.zw;
#else ifdef CUSTOM_UV1
    input.uv = in.uv.xy;
    input.uv1 = in.uv.zw;
#else ifdef UV0
    input.uv = in.uv;
#endif
#ifdef VERTEX_TANGENT
    input.tangent = in.tangent;
    input.bitangent = in.bitangent;
#endif
    input.frontFacing = front;
#ifdef CUSTOM
    // Pixel rows count upward on WebGL2, so its rows turn to count from the top, as on WebGPU.
    // The target keeps the canvas's height at every render scale, while the frame's render size
    // may be smaller, so the turn counts from the target's height rather than the render size's.
    var coord = in.clip.xyz;
#ifdef WEBGL2
    coord.y = engine_frame.occlusion.y - coord.y;
#endif
    input.fragCoord = coord;
#endif
#ifdef OBJECT_IDS
    input.instance = in.ids.x;
#endif
    return input;
}

#ifdef CASTER
#ifdef TINT
/// The color that material `id` lets through, after its volume absorbs part of it by Beer's law.
fn caster_transmitted_color(id: u32) -> vec3f {
    let through = material_shadow_transmission(id);
    let attenuation = material_shadow_attenuation(id);
    if attenuation.w <= 0.0 {
        return through;
    }
    let thickness = material_shadow_thickness(id);
    let coefficient = -log(max(attenuation.rgb, vec3f(1e-6))) / attenuation.w;
    return through * exp(-coefficient * thickness);
}
#endif
/// A caster writes no color in the shadow depth pass, or the transmitted color in the shadow tint
/// pass: a masked material's caster drops the pixels that its coverage or its surface alpha leaves
/// out, and the pass keeps the depth alone.
@fragment
#ifdef TINT
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#else
fn fs(in: VertexOut, @builtin(front_facing) front: bool) {
#endif
#ifdef CUSTOM_COVERAGE
#ifdef ALPHA_MASK
    // The caster tests the material's coverage of the light's view, as a masked surface cuts its
    // shadow: a card that shows a tree casts the tree's shape, not its whole quad.
    material_row = material_of(in.material);
#ifdef CUSTOM
    fill_builtins(in.origin);
    object.values = in.row_values;
#ifdef OBJECT_IDS
    object.id = in.ids.y;
#endif
#ifdef OBJECT_MATRICES
    object.worldMatrix = affine_matrix(in.world_x, in.world_y, in.world_z);
    object.normalMatrix = affine_normal_matrix(in.world_x, in.world_y, in.world_z);
#endif
#endif
#ifdef CUSTOM_UNIFORMS
    material = load_material_uniforms(in.material);
#endif
#ifdef CUSTOM_TEXTURES
    load_custom_texture_layers(in.material);
#endif
    if (coverage(surface_input(in, front)) < material_row.emissive.w) {
        discard;
    }
#endif
#else ifdef ALPHA_MASK
    // A masked caster runs the surface's alpha, so its shadow keeps the material's holes. It tests
    // the cutoff, since a shadow map holds one depth for each pixel.
    material_row = material_of(in.material);
#ifdef CUSTOM
    fill_builtins(in.origin);
    object.values = in.row_values;
#ifdef OBJECT_IDS
    object.id = in.ids.y;
#endif
#ifdef OBJECT_MATRICES
    object.worldMatrix = affine_matrix(in.world_x, in.world_y, in.world_z);
    object.normalMatrix = affine_normal_matrix(in.world_x, in.world_y, in.world_z);
#endif
#endif
#ifdef CUSTOM_UNIFORMS
    material = load_material_uniforms(in.material);
#endif
#ifdef CUSTOM_TEXTURES
    load_custom_texture_layers(in.material);
#endif
#ifdef ALPHA_HASH
    hash_place = in.mesh_place;
#endif
    var input = surface_place(in.relative, in.normal, front);
    input.vertexColor = colors_of(in.vertex_color, in.row_color);
    input.worldPosition = in.relative + engine_frame.camera_world.xyz;
#ifdef CUSTOM_UV1
    input.uv = in.uv.xy;
    input.uv1 = in.uv.zw;
#else
    input.uv = in.uv;
#endif
    // A surface sees the camera's pixel here, as it does where it shades. This pass draws from the
    // light, so the position that its fragment stage receives is a texel of the shadow map. The
    // frame's camera values place the point in the camera's view instead.
    let camera_clip = engine_frame.camera_view_proj * vec4f(in.relative, 1.0);
    let camera_ndc = camera_clip.xyz / camera_clip.w;
    input.fragCoord = vec3f(
        (camera_ndc.xy * vec2f(0.5, -0.5) + 0.5) * engine_frame.camera_target.xy,
        camera_ndc.z,
    );
#ifdef OBJECT_IDS
    input.instance = in.ids.x;
#endif
#ifdef CUSTOM_UNLIT
    var alpha = unlit(input).a;
#else ifdef CUSTOM_SURFACE
    var alpha = surface(input).alpha;
#else
    var alpha = defaultSurface(input).alpha;
#endif
#ifdef ALPHA_HASH
    if alpha < alpha_hash_threshold(in.mesh_place) {
        discard;
    }
#else
    if alpha < material_row.emissive.w {
        discard;
    }
#endif
#endif
#ifdef TINT
    return vec4f(caster_transmitted_color(in.material), 1.0);
#endif
}
#else
#ifndef PICK
/// Reads the pixel's material and the values that its cut reads: the alpha hash's place, the level
/// fade's dither and the relief's heights.
fn load_cut_values(in: VertexOut) {
    material_row = material_of(in.material);
    wet_material = in.material;
#ifdef MAPS
    map_material = in.material;
    // Only hex tiling asks, so a material without it reads no more values here.
    map_displaces = material_row.hex_strength > 0.0 && map_ready(custom_value(map_material, 0u).x);
#endif
#ifdef ALPHA_HASH
    hash_place = in.mesh_place;
#endif
#ifdef LOD_FADE
    lod = in.lod;
#endif
#ifdef DISPLACEMENT
    height_scale = in.heights.x;
#endif
#ifdef PARALLAX
    surface_height = in.heights.y;
    pixel_material = in.material;
#endif
}

/// Reads the pixel's material and every value that its surface function and shading read.
fn load_pixel_values(in: VertexOut) {
    load_cut_values(in);
#ifdef MAPS
    // Only a light-mapped material reads the light map's transform and direction layer.
    if map_ready(material_row.more_maps.y) {
        light_map_uv = material_light_map_uv(in.material);
        light_map_direction = material_light_map_direction(in.material);
    } else {
        light_map_uv = vec4f(1.0, 1.0, 0.0, 0.0);
        light_map_direction = -1.0;
    }
#endif
#ifdef TRANSMISSION
    transmission_row = material_transmission(in.material);
    layer_maps_kinds = layer_maps_kind_of(in.material);
    volume_layers = material_volume_layers(in.material);
    volume_dispersion = material_dispersion(in.material);
    object_scale = in.scale;
#else ifdef TRANSLUCENCY
    translucency_row = material_translucency(in.material);
    // Light that passes through an instance takes the instance's own color, as its front does.
    translucency_row = vec4f(translucency_row.rgb * in.row_color.rgb, translucency_row.w);
    volume_row = material_transmission(in.material);
    object_scale = in.scale;
#endif
#ifdef SUBSURFACE
    subsurface_row = material_subsurface(in.material);
#endif
#ifdef COAT_SHEEN
    coat_sheen_row = material_coat_sheen(in.material);
    film_row = material_iridescence(in.material);
    anisotropy_row = material_anisotropy(in.material);
#endif
#ifdef CUSTOM
    fill_builtins(in.origin);
    object.values = in.row_values;
#ifdef OBJECT_IDS
    object.id = in.ids.y;
#endif
#ifdef OBJECT_MATRICES
    object.worldMatrix = affine_matrix(in.world_x, in.world_y, in.world_z);
    object.normalMatrix = affine_normal_matrix(in.world_x, in.world_y, in.world_z);
#endif
#endif
#ifdef CUSTOM_UNIFORMS
    material = load_material_uniforms(in.material);
#endif
#ifdef CUSTOM_TEXTURES
    load_custom_texture_layers(in.material);
#endif
}

/// True when the shading drops at least one sample of the fragment: by the mask, the alpha hash,
/// alpha to coverage short of full cover, or the level fade's dither. The depth prepass keeps only
/// a fragment that the shading keeps whole, so the depth it writes never hides a surface that the
/// opaque pass draws.
fn cuts_a_sample(alpha: f32, clip: vec2f) -> bool {
#ifdef ALPHA_HASH
    var cut = alpha < alpha_hash_threshold(hash_place);
#else ifdef ALPHA_COVERAGE
    var cut = alpha_coverage(alpha, fwidth(alpha), material_row.emissive.w, material_row.coverage_shift) < 1.0;
#else ifdef ALPHA_MASK
    var cut = alpha < material_row.emissive.w;
#else
    var cut = false;
#endif
#ifdef LOD_FADE
    cut = cut | !lod_kept(lod.x, clip, u32(lod.y));
#endif
    return cut;
}

/// The depth prepass's fragment of a pair that drops fragments: it keeps a fragment only where the
/// shading keeps every sample of it, and writes its depth for all of them. A fragment behind one
/// that wrote pays no light in the opaque pass, and a partly covered edge writes its own depth in
/// that pass as it does without a prepass. It draws no light. Where the prepass keeps a color, the
/// fragment writes the surface term's diffuse share there; the hole that the cut leaves never
/// reaches it. The fragment drops with one command, after every derivative, as the shading does.
/// The cut reads only the surface's alpha. The standard material's cut reads only the values that
/// its alpha needs, and a custom material's cut reads every value that its function may read.
fn cut_out_share(in: VertexOut, front: bool) -> vec4f {
#ifdef CUSTOM
    load_pixel_values(in);
#else
    load_cut_values(in);
#endif
    drop_where(cuts_a_sample(surface_alpha(surface_input(in, front)), in.clip.xy));
    return vec4f(diffuse_share(material_row.surface));
}
#endif
@fragment
#ifdef SAMPLE_MASK
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> MaskedFragment {
#else ifdef WEIGHTED
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> WeightedFragment {
#else ifdef MOMENT_COLOUR
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#else ifdef PICK
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#else
fn fs(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#endif
#ifdef PICK
    return pick_color(in.key);
#else
#ifdef PREPASS_COVERAGE
    // A fragment has one return: the Metal backend declares the fragment's result once for each
    // return it finds, and refuses a program whose paths each declare it.
#ifdef SAMPLE_MASK
    // Every sample of the fragment, which the opaque pass covers alike where the mask keeps it whole.
    return MaskedFragment(cut_out_share(in, front), 0xfu);
#else
    return cut_out_share(in, front);
#endif
#else
    load_pixel_values(in);
    let input = surface_input(in, front);
#ifdef CUSTOM_UNLIT
    // The material's own color stands in for the surface's light, and its opacity for its alpha.
    let own = unlit(input);
    var s = defaultSurface(input);
    s.emissive = own.rgb;
    s.alpha = own.a;
#else ifdef CUSTOM_SURFACE
    let s = apply_material_wetness(surface(input), input);
#else
    let s = apply_material_wetness(defaultSurface(input), input);
#endif
#ifdef CUSTOM_UNLIT
#ifdef SAMPLE_MASK
    return masked_fragment(shade_unlit(s, input, in.clip));
#else ifdef WEIGHTED
    return weighted_fragment(shade_unlit(s, input, in.clip), in.relative);
#else ifdef MOMENT
    return moment_fragment(s.alpha, in.relative);
#else ifdef MOMENT_COLOUR
    return moment_colour_fragment(
        shade_unlit(s, input, in.clip),
        in.relative,
        textureLoad(moment_store, vec2u(in.clip.xy), 0),
    );
#else
    return shade_unlit(s, input, in.clip);
#endif
#else ifdef SAMPLE_MASK
    return masked_fragment(shade(s, input, in.clip, in.material));
#else ifdef WEIGHTED
    return weighted_fragment(shade(s, input, in.clip, in.material), in.relative);
#else ifdef MOMENT
    return moment_fragment(s.alpha, in.relative);
#else ifdef MOMENT_COLOUR
    return moment_colour_fragment(
        shade(s, input, in.clip, in.material),
        in.relative,
        textureLoad(moment_store, vec2u(in.clip.xy), 0),
    );
#else
#ifdef DEBUG_CHANNEL
    return debug_channel(s, input, in.clip, in.material);
#else
    return shade(s, input, in.clip, in.material);
#endif
#endif
#endif
#endif
}
#endif
#else
@vertex
fn vs(v: VertexIn, i: InstanceIn) -> VertexOut {
    let found = find_instance(i);
    var out: VertexOut;
    out.relative = relative_position(found, mesh_position(v.position));
    out.clip = clip_of(found, out.relative);
    // A perspective camera's clip w is the distance along its view. An orthographic camera's view
    // runs away from the direction toward it.
    let eye = engine_frame.camera_position;
    out.distance = select(dot(out.relative, -eye.xyz), out.clip.w, eye.w > 0.5);
    out.material = found.material;
    out.origin = relative_position(found, vec3f(0.0));
    let x = world_direction(found, vec3f(1.0, 0.0, 0.0));
    let y = world_direction(found, vec3f(0.0, 1.0, 0.0));
    let z = world_direction(found, vec3f(0.0, 0.0, 1.0));
    // The inverse of the matrix whose columns are the box's axes, by its cofactors. A flat box has
    // none, and marks nothing.
    let det = dot(x, cross(y, z));
    let scale = select(0.0, 1.0 / det, abs(det) > 1e-20);
    out.to_box_x = cross(y, z) * scale;
    out.to_box_y = cross(z, x) * scale;
    out.to_box_z = cross(x, y) * scale;
#ifdef ROW_VALUES
    out.row_color = row_values_of(found).color;
#endif
    return out;
}

/// The scene's depth value at a texel of its depth target, from 1 at the near plane to 0 at the far
/// plane, with the texel kept inside the target.
fn decal_depth_at(texel: vec2i) -> f32 {
    let last = vec2i(textureDimensions(decal_depth)) - 1;
    return textureLoad(decal_depth, clamp(texel, vec2i(0), last), 0).x;
}

/// How far in front of the camera, along its view, a surface with depth value `depth` lies.
fn decal_distance(depth: f32) -> f32 {
    let near = engine_frame.camera_range.x;
    let far = engine_frame.camera_range.y;
    if engine_frame.camera_position.w > 0.5 {
        let ratio = near / far;
        return near / max(ratio + depth * (1.0 - ratio), 1e-7);
    }
    return far - depth * (far - near);
}

/// The surface under a point of the box's face that lies `along` in front of the camera, where
/// the scene's depth is `depth`, relative to the camera: along the view ray through the point, at
/// the surface's distance.
fn decal_surface(relative: vec3f, along: f32, depth: f32) -> vec3f {
    let eye = engine_frame.camera_position;
    let to = decal_distance(depth);
    if eye.w > 0.5 {
        return relative * (to / max(along, 1e-7));
    }
    return relative - eye.xyz * (to - along);
}

/// A share that rises smoothly from 0 at `low` to 1 at `high`.
fn decal_ramp(low: f32, high: f32, x: f32) -> f32 {
    let t = saturate((x - low) / max(high - low, 1e-4));
    return t * t * (3.0 - 2.0 * t);
}

@fragment
fn fs(in: VertexOut) -> @location(0) vec4f {
    material_row = material_of(in.material);
    wet_material = in.material;
#ifdef MAPS
    map_material = in.material;
#endif
#ifdef MAPS
    // Only a light-mapped material reads the light map's transform and direction layer.
    if map_ready(material_row.more_maps.y) {
        light_map_uv = material_light_map_uv(in.material);
        light_map_direction = material_light_map_direction(in.material);
    } else {
        light_map_uv = vec4f(1.0, 1.0, 0.0, 0.0);
        light_map_direction = -1.0;
    }
#endif
    // The derivatives come first, while every pixel of the quad runs.
    let step_x = dpdx(in.relative);
    let step_y = dpdy(in.relative);
    let distance_x = dpdx(in.distance);
    let distance_y = dpdy(in.distance);
    let texel = vec2i(floor(in.clip.xy));
    let depth = decal_depth_at(texel);
    let right_depth = decal_depth_at(texel + vec2i(1, 0));
    let left_depth = decal_depth_at(texel - vec2i(1, 0));
    let next_depth = decal_depth_at(texel + vec2i(0, 1));
    let last_depth = decal_depth_at(texel - vec2i(0, 1));
    let center = decal_surface(in.relative, in.distance, depth);
    let right = decal_surface(in.relative + step_x, in.distance + distance_x, right_depth);
    let left = decal_surface(in.relative - step_x, in.distance - distance_x, left_depth);
    let next = decal_surface(in.relative + step_y, in.distance + distance_y, next_depth);
    let last = decal_surface(in.relative - step_y, in.distance - distance_y, last_depth);
    // On each axis, the neighbor whose depth lies closer belongs to the same surface, so the
    // normal holds at the edges of objects.
    let across = select(center - left, right - center, abs(right_depth - depth) < abs(depth - left_depth));
    let down = select(center - last, next - center, abs(next_depth - depth) < abs(depth - last_depth));
    let eye = engine_frame.camera_position;
    let to_view = normalize(eye.xyz - center * eye.w);
    let face = normalize(cross(across, down));
    let normal = select(-face, face, dot(face, to_view) >= 0.0);

    // The surface in the box's own space, from -0.5 to 0.5 on each axis inside it.
    let from_origin = center - in.origin;
    let local = vec3f(
        dot(in.to_box_x, from_origin),
        dot(in.to_box_y, from_origin),
        dot(in.to_box_z, from_origin),
    );
    let values = decal_values(in.material);
    // A box with a flat side has no inverse, so the axes the vertex stage carried are all zero and
    // it marks nothing. Its zero aim would make the facing cosine a NaN, which the surface would
    // carry, so a flat box takes a fixed aim and `inside` turns it away.
    let solid = dot(in.to_box_x, in.to_box_x) > 0.0;
    let aim = select(vec3f(0.0, 0.0, 1.0), in.to_box_z, solid);
    let facing = dot(normal, normalize(aim));
    let angle_fade = decal_ramp(values.y, values.x, facing);
    let edge_fade = saturate((1.0 - abs(local.z) * 2.0) / max(values.z, 1e-4));
    let inside = solid && all(abs(local) <= vec3f(0.5)) && depth > 0.0;
    decal_fade = select(0.0, angle_fade * edge_fade, inside);
    if decal_fade <= 0.0 {
        discard;
    }
    decal_uv_dx = vec2f(dot(in.to_box_x, across), dot(in.to_box_y, across));
    decal_uv_dy = vec2f(dot(in.to_box_x, down), dot(in.to_box_y, down));

    var input: SurfaceInput;
    input.relativePosition = center;
    input.viewDirection = to_view;
    input.normal = normal;
    input.vertexColor = vec4f(1.0);
#ifdef ROW_VALUES
    input.vertexColor = in.row_color;
#endif
#ifdef MAPS
    input.uv = local.xy + 0.5;
    input.uv1 = input.uv;
#endif
    // The normal map's frame: the box's x and y axes, laid onto the surface.
    input.tangent = in.to_box_x - normal * dot(in.to_box_x, normal);
    input.bitangent = in.to_box_y - normal * dot(in.to_box_y, normal);
    input.frontFacing = true;
    let s = apply_material_wetness(defaultSurface(input), input);
#ifdef DECAL_GLOSS
    // A gloss decal adds only its own specular reflection over the surface below it, which keeps
    // its color and texture: a black base color and no metalness leave the diffuse and metal light
    // out, and the dielectric specular reflection of the lights, the environment and the screen is
    // added over the surface. The material's roughness, normal and specular values and maps shape
    // that reflection.
    var gloss = s;
    gloss.baseColor = vec3f(0.0);
    gloss.metalness = 0.0;
    gloss.emissive = vec3f(0.0);
    return shade(gloss, input, vec4f(in.clip.xy, depth, 1.0), in.material);
#else ifdef DECAL_TINT
    // A tint decal multiplies the lit surface below it by its color and base color map, unlit, so
    // the surface keeps its own light, texture, shadows and fog, darkened or tinted. The blend
    // multiplies by the encoded color on the 8-bit path, where the scene color is display encoded,
    // and by the linear color on the HDR path, where it is exposed light. The scene color holds the
    // air's own light too, which a tint on the surface leaves alone, so the tint grows weaker with
    // the haze and the fog, and a surface that they hide shows none.
    let shown = saturate(s.alpha) * decal_fade;
#ifdef TONE_MAP
    let tint = encode(saturate(s.baseColor), in.clip.xy);
#else
    let tint = saturate(s.baseColor);
#endif
    let felt = mix(vec3f(1.0), tint, clear_share(center, material_row));
    return vec4f(felt * shown, shown);
#else
    return shade(s, input, vec4f(in.clip.xy, depth, 1.0), in.material);
#endif
}
#endif
#endif

/// Writes the surface's diffuse share, which the bounce light's gather weights each sampled surface
/// by. A metal sends all of its screen color as specular light, so it sends no diffuse light, and a
/// smooth surface concentrates its light into a specular reflection, so its screen color is mostly
/// specular too. The share is therefore one minus the metalness, times the roughness; the gather
/// makes it Fresnel-aware from the sample's own normal and view direction. The depth prepass draws
/// this build where the bounce light reads the depth, so the share matches the surface at the
/// sample. A pair that drops fragments, by its mask or by its level fade's dither, draws its depth
/// in the prepass with this entry of its own build, which drops the fragments that the shading
/// drops with the same surface, the same relief and the same vertices; such a build writes the
/// share only where it keeps the fragment.
@fragment
fn fs_mask(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#ifdef MOTION
    return vec4f(diffuse_share(material_of(in.material).surface));
#else ifdef DECAL
    return vec4f(diffuse_share(material_of(in.material).surface));
#else ifdef CASTER
    return vec4f(diffuse_share(material_of(in.material).surface));
#else ifdef PICK
    return vec4f(diffuse_share(material_of(in.material).surface));
#else ifdef ALPHA_MASK
    return cut_out_share(in, front);
#else ifdef LOD_FADE
    return cut_out_share(in, front);
#else
    return vec4f(diffuse_share(material_of(in.material).surface));
#endif
}
