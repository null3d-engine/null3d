enable draw_index;
#define_import_path null3d::mesh
#import null3d::color::{linear_to_srgb, srgb_to_linear}
#import null3d::fog::{fog_color, fog_factor}
#import null3d::globals::{Frame, Material, MaterialCoatSheen, MaterialRow, MaterialTransmission, clip_with_jitter}
#import null3d::lighting::{ambient_irradiance}
#import null3d::sky_scattering::{aerial_perspective, aerial_transmittance, fog_color_sky}
#import null3d::tonemap
#import null3d::vertex::{OUTSIDE_CLIP, Transform, to_clip, transform_direction}
#import null3d::vertex::{transform_mirrored, transform_normal, transform_point}
#ifdef CARDS
#import null3d::vertex::{card_place, mesh_record}
#endif
#ifdef LOD_FADE
#import null3d::noise::{pcg}
#endif
#ifdef WEBGL2
#import null3d::tables::{materials}
#else
#import null3d::tables::{custom_values}
#endif

// What every template for meshes drawn by instance shares: the frame's bindings, where each
// instance's world matrix and material come from, and positions in clip space. A template's vertex
// entry point takes an `InstanceIn` beside its vertex attributes, and `find_instance` turns it into
// the instance's matrix rows and material.
//
// The frame's bindings include the material table, one row per material. A row holds the texture
// array layer of each of the material's maps. A map whose image is not on the GPU yet has no layer.
// On WebGPU the table is a storage buffer that fragment shaders read. On WebGL2 it is a data
// texture with one row of texels per material, as a uniform block of 1,024 rows would pass the
// 16 KiB that every WebGL2 device allows.
//
// Vertex attributes take the fixed locations of the engine's vertex formats (drawlist.rs, module
// `vertex`): the position at 0, the normal at 1 and the first texture coordinates at 2. Each
// pipeline reads only the attributes that its template's vertex entry point declares, wherever the
// mesh's format puts them.
//
// Positions are relative to the camera: the frame's view-projection matrix puts the camera at the
// origin, and each instance's world matrix is moved by the offset from the camera to its grid cell.
//
// On WebGPU each instance brings three rows of its world matrix, its material id and its source as
// instance-rate vertex attributes, after the vertex attributes' locations, never through a storage
// buffer, so the same vertex stage runs in WebGPU's compatibility mode. The culling shader has
// already moved each matrix by its cell's offset.
//
// The INSTANCE_INDEX builds, which only WebGPU's test switch for index-only instance data draws
// with (decision record D-23), read storage buffers in the vertex stage, which compatibility mode
// may lack. Each instance brings only its source's index as an instance-rate attribute, which the
// culling shader wrote. The vertex shader reads the source's world matrix, its entry in the bucket
// table and its bucket's record, and adds its cell's offset from the view's row of the cell offsets
// texture, as the culling shader does for the copies. These five bindings form the group after the
// template's own groups: after the frame's, the maps' and the joint texture's, where it has them.
//
// On WebGL2 (the WEBGL2 builds) the vertex shader
// finds its instance in the frame's index list, directly or through a cluster of rows, reads the
// matrix rows from a data texture, and adds the offset of the cell that the list entry names. It
// takes the material from its draw's record. The DRAW_INDEX builds draw many buckets in one
// multi-draw call and read each draw's record by `gl_DrawID`, from a texture copy of the call's
// records; the other builds get one record per draw.
//
// The SKIN builds skin each vertex in the vertex shader: `skin_of` blends the skinning matrices of
// the vertex's four joints by their weights, from the joint texture, which holds each animated
// instance's matrices, three texels per joint and JOINTS_PER_ROW joints per row. On WebGPU each
// instance brings the first joint of its skin beside its material, and the texture is the bind
// group after the maps' in the builds that sample maps (JOINTS_AFTER_MAPS), and the group after the
// frame's in the others. On WebGL2 the texture follows the data textures in their group, and a
// texture of indices beside it gives each source row its first joint, laid out as the index list is.
// The SKINNED_INSTANCE builds, which the full shaders of sketches have on WebGL2, take the joints and
// weights in `InstanceIn`, and `find_instance` gives the instance's matrix with the vertex's skin in it.
//
// The MORPH builds, which only WebGL2 has, add each vertex's morph target deltas times their
// weights before skinning (`morph_vertex`), its color's too. The vertex's morph attribute names its entries in the
// texture of deltas, which follows the joint texture in the data textures' group, beside the
// texture of weights. The second half of the rows of the texture of indices gives each source row
// the first texel of its morph weights. WebGPU morphs in its skinning pass instead.
//
// The ROW_VALUES builds draw the rows of instance batches with row values: a color and four values
// of the sketch's own for each row, two texels of the row values texture. On WebGPU the texture
// has a texel row for each 1,024 sources, and the culling shader writes each copy's source beside
// its material, so the vertex shader finds the row's texels. It is part of the frame's group, for
// the vertex stage alone. On WebGL2 each data texture of matrix rows has a texture of row values
// beside it in the group of data textures, laid out by the same source rows. A source without row
// values never draws with these builds, so its texels hold anything.
//
// The OBJECT_IDS builds, which only custom materials whose WGSL reads an instance's index or an
// object's id have, find both in the table of object ranges, a uniform block in the frame's group:
// at binding 17 on WebGPU, where the depth template's group has it too, and at binding 8 on WebGL2.
// Sources below the scene's rows are the scene's slots, so an object's id is its slot. Each batch's
// rows follow in one range, which the table lists by its first source, with the batch's id. On
// WebGL2 a key of a row of the streamed data texture has its top bit set. `object_ids` finds the
// range of a key by halving the table, so a page that reads no ids pays nothing.
//
// The fragment shaders write linear color into the HDR scene color, which the final pass tone maps.
// On the 8-bit path (the TONE_MAP builds) `finish` applies the frame's exposure and tone mapping,
// and encodes sRGB, into a target that resolves straight into the canvas.

@group(0) @binding(0) var<uniform> frame: Frame;

/// The depth along the view of a position relative to the camera: the clip position's w for a
/// perspective camera, and the distance from the camera's plane for an orthographic one, whose
/// `camera_position` holds the unit direction toward it.
fn view_depth(relative: vec3f) -> f32 {
    let eye = frame.camera_position;
    if eye.w == 0.0 {
        return -dot(relative, eye.xyz);
    }
    return (frame.view_proj * vec4f(relative, 1.0)).w;
}

/// An index list entry, or an entry of the bucket table, holds its row, cluster or bucket in the
/// bits below CELL_SHIFT, and the index of the row's grid cell above them.
const CELL_SHIFT: u32 = 23u;
/// Grid cells in use at most: the length of the table of offsets from the camera to each cell.
const MAX_CELLS: u32 = 512u;

#ifdef WEBGL2
/// World matrices per row of a data texture are 1 << MATRIX_ROW_SHIFT, three texels each.
const MATRIX_ROW_SHIFT: u32 = 9u;
/// Indices per row of the index list and cluster textures are 1 << INDEX_ROW_SHIFT.
const INDEX_ROW_SHIFT: u32 = 11u;
/// A cluster texture entry that names no row: a place past the end of a batch's last cluster.
const NO_ROW: u32 = 0xffffffffu;
/// One draw each: the start of its slice of the index list, its material, the data texture its
/// instances come from (0 for the resident one, 1 for the streamed one), and its instances per
/// list entry as a shift: 0 when each entry names a row of the data texture, more when each
/// names a cluster of rows, which the cluster texture lists.
struct DrawTable {
    items: array<vec4u, 1>,
}

/// The offset from the camera to the center of each grid cell, by cell index.
struct CellOffsets {
    items: array<vec4f, MAX_CELLS>,
}

@group(0) @binding(2) var<uniform> cell_offsets: CellOffsets;
#ifdef DRAW_INDEX
/// The draw records of a multi-draw call, one texel each, read at the draw index. The renderer
/// binds the call's block of records here as a uniform buffer, as it binds one record in the other
/// builds, and the WebGL2 backend copies the block into a texture. Some Adreno drivers fail to link
/// a program whose vertex shader reads a uniform array at the draw index.
@group(1) @binding(0) var draws: texture_2d<u32>;
#else
@group(1) @binding(0) var<uniform> draws: DrawTable;
#endif
@group(2) @binding(0) var resident_rows: texture_2d<f32>;
@group(2) @binding(1) var streamed_rows: texture_2d<f32>;
@group(2) @binding(2) var visible: texture_2d<u32>;
@group(2) @binding(3) var cluster_rows: texture_2d<u32>;
#ifdef SKIN
/// The first joint of the instance that skins each source row, then the first texel of the morph
/// weights of each source row.
@group(2) @binding(5) var first_joints: texture_2d<u32>;
#else ifdef MORPH
@group(2) @binding(5) var first_joints: texture_2d<u32>;
#endif
#ifdef MORPH
/// Every morphed mesh's deltas, in half floats.
@group(2) @binding(6) var morph_texels: texture_2d<f32>;
/// Every morphed object's weights.
@group(2) @binding(7) var morph_weights: texture_2d<f32>;
#endif
#ifdef ROW_VALUES
/// The row values of the sources of the resident data texture, then of the streamed one.
@group(2) @binding(8) var resident_values: texture_2d<f32>;
@group(2) @binding(9) var streamed_values: texture_2d<f32>;
#endif
#else
@group(0) @binding(1) var<storage, read> materials: array<MaterialRow>;
#ifdef ROW_VALUES
/// The row values of every source, two texels each, which the vertex stage reads.
@group(0) @binding(16) var row_values: texture_2d<f32>;
#endif
#ifdef INSTANCE_INDEX
/// The bit of a bucket table entry that marks an occluder, above the entry's bucket and below its
/// cell index.
const OCCLUDER: u32 = 1u << 22u;

/// The start of the view's culling parameters: its planes, then its counts, whose last names the
/// view's row of the cell offsets texture.
struct InstanceCells {
    planes: array<vec4f, 6>,
    counts: vec4u,
}

/// A bucket record, as the culling shader reads it: of its words, the vertex shader reads the
/// material and the first joint of a skin that it skins.
struct InstanceBucket {
    base: u32,
    material: u32,
    radius: f32,
    first_draw: u32,
    draws: u32,
    center_x: f32,
    center_y: f32,
    center_z: f32,
    first_joint: u32,
    indices: u32,
    /// The switch value of the bucket's level, the bucket of the next coarser level plus one, the
    /// level's fade bucket plus one, the threshold bias that picks the levels, and the measure that
    /// the switch value names. The vertex shader reads none of them, but the record's stride holds
    /// every word that the culling shader reads.
    level_error: f32,
    next_level: u32,
    fade_bucket: u32,
    bias: f32,
    level_switch: u32,
    /// The level of detail that the bucket draws. The vertex shader reads none of it, but the
    /// record's stride holds it.
    level: u32,
    /// The size of a median leaf card of the bucket's mesh, 0 for none, the least share of its
    /// cards that draws, and the least share that the crown's width asks for. The vertex shader
    /// reads none of them, but the record's stride holds them.
    card_size: f32,
    card_floor: f32,
    card_width_floor: f32,
    /// The copies that the bucket's slice holds. The vertex shader reads none of it, but the
    /// record's stride holds it.
    capacity: u32,
}

// The group after the template's own: the frame's, then the maps' in the builds that sample maps
// (JOINTS_AFTER_MAPS), then the joint texture's in the SKIN builds.
#ifdef JOINTS_AFTER_MAPS
#ifdef SKIN
@group(3) @binding(0) var<uniform> instance_cells: InstanceCells;
@group(3) @binding(1) var<storage, read> instance_matrices: array<vec4f>;
@group(3) @binding(2) var<storage, read> instance_entries: array<u32>;
@group(3) @binding(3) var<storage, read> instance_buckets: array<InstanceBucket>;
@group(3) @binding(4) var instance_offsets: texture_2d<f32>;
#else
@group(2) @binding(0) var<uniform> instance_cells: InstanceCells;
@group(2) @binding(1) var<storage, read> instance_matrices: array<vec4f>;
@group(2) @binding(2) var<storage, read> instance_entries: array<u32>;
@group(2) @binding(3) var<storage, read> instance_buckets: array<InstanceBucket>;
@group(2) @binding(4) var instance_offsets: texture_2d<f32>;
#endif
#else ifdef SKIN
@group(2) @binding(0) var<uniform> instance_cells: InstanceCells;
@group(2) @binding(1) var<storage, read> instance_matrices: array<vec4f>;
@group(2) @binding(2) var<storage, read> instance_entries: array<u32>;
@group(2) @binding(3) var<storage, read> instance_buckets: array<InstanceBucket>;
@group(2) @binding(4) var instance_offsets: texture_2d<f32>;
#else
@group(1) @binding(0) var<uniform> instance_cells: InstanceCells;
@group(1) @binding(1) var<storage, read> instance_matrices: array<vec4f>;
@group(1) @binding(2) var<storage, read> instance_entries: array<u32>;
@group(1) @binding(3) var<storage, read> instance_buckets: array<InstanceBucket>;
@group(1) @binding(4) var instance_offsets: texture_2d<f32>;
#endif
#endif
#endif

/// What a vertex shader invocation learns of its instance. On WebGPU: the three rows of the
/// instance's world matrix that give x, y and z, then its ids, or in the INSTANCE_INDEX builds its
/// source's index. On WebGL2: the instance's number in its draw, and with DRAW_INDEX, the draw's
/// number in its multi-draw call.
struct InstanceIn {
#ifdef WEBGL2
    @builtin(instance_index) instance: u32,
#ifdef DRAW_INDEX
    @builtin(draw_index) draw: u32,
#endif
#ifdef SKINNED_INSTANCE
    @location(6) joints: vec4u,
    @location(7) weights: vec4f,
#endif
#else ifdef INSTANCE_INDEX
    @location(9) source: u32,
#else
    @location(9) row_x: vec4f,
    @location(10) row_y: vec4f,
    @location(11) row_z: vec4f,
    @location(12) ids: vec4u,
#endif
}

/// One instance: the rows of its world matrix that give x, y and z, its material, the first joint
/// of its skin in the joint texture, the first texel of its morph weights in the morph texture,
/// whether it draws at all, and the source that its row values belong to: on WebGL2 its row of
/// the data texture that `streamed` names. (Library modules keep names that
/// end in a digit out of their structs, because the shader composer cannot keep them.)
struct Instance {
    row_x: vec4f,
    row_y: vec4f,
    row_z: vec4f,
    material: u32,
    first_joint: u32,
    morph_weights: u32,
    drawn: bool,
    source: u32,
    streamed: bool,
}

/// What a row of an instance batch brings of its own: a linear color, and four values of the
/// sketch's.
struct RowValues {
    color: vec4f,
    values: vec4f,
}

/// Sources per texel row of the row values texture are 1 << VALUES_ROW_SHIFT, two texels each.
const VALUES_ROW_SHIFT: u32 = 10u;

#ifdef OBJECT_IDS
/// Vectors of the table of object ranges: its header, then two ranges in each.
const OBJECT_RANGE_VECTORS: u32 = 1024u;
/// The bit of a key that marks a row of WebGL2's streamed data texture.
const STREAMED_KEY: u32 = 1u << 31u;
/// The id of a range whose rows read no index and no id: the place past the last range that the
/// table holds.
const NO_OBJECT: u32 = 0xffffffffu;
/// Steps that halve the table's ranges down to one.
const OBJECT_RANGE_STEPS: u32 = 11u;

/// The table of object ranges: in the first vector, the scene's rows and the count of ranges, then
/// each range's first key and id, two ranges to a vector, by first key.
struct ObjectRanges {
    items: array<vec4u, OBJECT_RANGE_VECTORS>,
}

#ifdef WEBGL2
@group(0) @binding(8) var<uniform> object_ranges: ObjectRanges;
#else
@group(0) @binding(17) var<uniform> object_ranges: ObjectRanges;
#endif

/// The first key and the id of range `k` of the table.
fn object_range(k: u32) -> vec2u {
    let pair = object_ranges.items[1u + k / 2u];
    return select(pair.xy, pair.zw, (k & 1u) != 0u);
}

/// An instance's index in its batch and its object's id: 0 and the slot for an object of the
/// scene, the row's place and the batch's id for a row of a batch.
fn object_ids(found: Instance) -> vec2u {
    let key = found.source | select(0u, STREAMED_KEY, found.streamed);
    let head = object_ranges.items[0];
    if key < head.x {
        return vec2u(0u, key);
    }
    var low = 0u;
    var high = head.y;
    for (var step = 0u; step < OBJECT_RANGE_STEPS; step++) {
        if high - low <= 1u {
            break;
        }
        let middle = (low + high) / 2u;
        if object_range(middle).x <= key {
            low = middle;
        } else {
            high = middle;
        }
    }
    let range = object_range(low);
    if high == 0u || range.x > key || range.y == NO_OBJECT {
        return vec2u(0u);
    }
    return vec2u(key - range.x, range.y);
}
#endif

#ifdef ROW_VALUES
/// The row values of an instance's source.
fn row_values_of(found: Instance) -> RowValues {
    let row = (1u << VALUES_ROW_SHIFT) - 1u;
    let at = vec2u((found.source & row) * 2u, found.source >> VALUES_ROW_SHIFT);
#ifdef WEBGL2
    if found.streamed {
        return RowValues(
            textureLoad(streamed_values, at, 0),
            textureLoad(streamed_values, at + vec2u(1u, 0u), 0),
        );
    }
    return RowValues(
        textureLoad(resident_values, at, 0),
        textureLoad(resident_values, at + vec2u(1u, 0u), 0),
    );
#else
    return RowValues(textureLoad(row_values, at, 0), textureLoad(row_values, at + vec2u(1u, 0u), 0));
#endif
}
#endif

/// The bit of a material value carried from a vertex stage that marks a mesh whose transform
/// mirrors it. A negative determinant turns each triangle's winding on the screen over, so the GPU
/// calls the outside of such a mesh its back.
const MIRRORED_MATERIAL: u32 = 0x80000000u;

/// The material's id in the material table, from a material value that a vertex stage carried.
fn material_id(id: u32) -> u32 {
    return id & ~MIRRORED_MATERIAL;
}

/// The material value that a vertex stage carries for `found`: its material's id, with the mark
/// that its transform mirrors it when the transform has a negative determinant.
fn instance_material(found: Instance) -> u32 {
    let id = material_id(found.material);
    return select(id, id | MIRRORED_MATERIAL, transform_mirrored(transform_of(found)));
}

/// True when a pixel whose triangle faces the camera when `front` shows the outside of its mesh,
/// the side the mesh's own normals face. A mesh whose transform mirrors it has its winding
/// reversed, so the GPU calls its outside its back. `carried` is the pixel's material value. (No
/// function here names a parameter `material`: the built shader would then rename the uniforms that
/// a custom material reads by that name.)
fn mesh_outside(carried: u32, front: bool) -> bool {
    return front != ((carried & MIRRORED_MATERIAL) != 0u);
}

/// The sign of a mesh's transform, from a material value that its vertex stage carries: -1 for a
/// transform that mirrors the mesh, and 1 for any other. The cross product of two directions that
/// moved through the transform needs it, since a mirror turns the product over.
fn mesh_handedness(carried: u32) -> f32 {
    return select(1.0, -1.0, (carried & MIRRORED_MATERIAL) != 0u);
}

/// A material's parameters, by its id in the material table. (A shader that imports it by name
/// cannot also read a field called `material`, since the composer reads that name as this
/// function.)
fn material_of(raw: u32) -> Material {
    let id = material_id(raw);
#ifdef WEBGL2
    var m: Material;
    m.color = textureLoad(materials, vec2u(0u, id), 0);
    m.emissive = textureLoad(materials, vec2u(1u, id), 0);
    m.surface = textureLoad(materials, vec2u(2u, id), 0);
    m.strengths = textureLoad(materials, vec2u(3u, id), 0);
    m.uv_u = textureLoad(materials, vec2u(4u, id), 0);
    m.uv_v = textureLoad(materials, vec2u(5u, id), 0);
    m.maps = textureLoad(materials, vec2u(6u, id), 0);
    m.more_maps = textureLoad(materials, vec2u(7u, id), 0);
    m.specular = textureLoad(materials, vec2u(8u, id), 0);
    let volume = textureLoad(materials, vec2u(18u, id), 0);
    m.least_radiance = volume.z;
    m.coverage_shift = volume.w;
#ifdef MAPS
    let light_bake = textureLoad(materials, vec2u(19u, id), 0);
    m.hex_strength = light_bake.z;
    m.hex_scale = light_bake.w;
#endif
    return m;
#else
#ifdef MAPS
    return Material(
        materials[id].color,
        materials[id].emissive,
        materials[id].surface,
        materials[id].strengths,
        materials[id].uv_u,
        materials[id].uv_v,
        materials[id].maps,
        materials[id].more_maps,
        materials[id].specular,
        materials[id].volume.z,
        materials[id].volume.w,
        materials[id].light_map_bake.z,
        materials[id].light_map_bake.w,
    );
#else
    return Material(
        materials[id].color,
        materials[id].emissive,
        materials[id].surface,
        materials[id].strengths,
        materials[id].uv_u,
        materials[id].uv_v,
        materials[id].maps,
        materials[id].more_maps,
        materials[id].specular,
        materials[id].volume.z,
        materials[id].volume.w,
    );
#endif
#endif
}

#ifdef TRANSLUCENCY
/// The diffuse transmission's values of material `id`: the linear color that tints the light that
/// passes through a thin surface, then how much of its diffuse light passes. Only the builds that
/// let light through a thin surface read them.
fn material_translucency(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(13u, id), 0);
#else
    return materials[id].translucency;
#endif
}
#endif

/// The scatter distances of material `id`: each channel's share of the scatter radius, then the
/// radius. Only the skin pass's builds and the parts read them, and
/// the build drops this from the others.
fn material_subsurface(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(14u, id), 0);
#else
    return materials[id].subsurface;
#endif
}
/// The values of material `id` that let light through, and its volume's: only the builds that let
/// light through, or through a thin surface, call it, and the build drops it from the others.
fn material_transmission(raw: u32) -> MaterialTransmission {
    let id = material_id(raw);
#ifdef WEBGL2
    return MaterialTransmission(
        textureLoad(materials, vec2u(9u, id), 0),
        textureLoad(materials, vec2u(10u, id), 0),
    );
#else
    return MaterialTransmission(materials[id].transmission, materials[id].attenuation);
#endif
}

#ifdef COAT_SHEEN
/// The values of material `id`'s clear coat and sheen, which only the builds of layered
/// materials read.
fn material_coat_sheen(raw: u32) -> MaterialCoatSheen {
    let id = material_id(raw);
#ifdef WEBGL2
    return MaterialCoatSheen(
        textureLoad(materials, vec2u(11u, id), 0),
        textureLoad(materials, vec2u(12u, id), 0),
    );
#else
    return MaterialCoatSheen(materials[id].coat, materials[id].sheen);
#endif
}

/// The thin film's values of material `id`: how much of its specular reflection the film tints,
/// the film's index of refraction, and its thickness where its map is 0 and where it is 1.
fn material_iridescence(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(15u, id), 0);
#else
    return materials[id].iridescence;
#endif
}

/// The anisotropy's values of material `id`: the strength of the stretched lobe, and its rotation
/// from the tangent in radians.
fn material_anisotropy(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(16u, id), 0);
#else
    return materials[id].anisotropy;
#endif
}
#endif

#ifdef TRANSMISSION
/// The strength of material `id`'s dispersion: 20 divided by the Abbe number, as glTF's
/// `KHR_materials_dispersion` gives it. The anisotropy row keeps it in the float after the layer
/// map families, which no other build reads.
fn material_dispersion(raw: u32) -> f32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(16u, id), 0).w;
#else
    return materials[id].anisotropy.w;
#endif
}

/// Which family of maps material `id` keeps in each group of shared slots, two bits each: bits 0
/// and 1 for the light map's slot, bits 2 and 3 for the specular intensity map's, and bits 4 and 5
/// for the specular color map's. 0 is a clear coat's and a sheen's, and 1 is iridescence's and the
/// anisotropy's. Bits 6 and 7 say that the transmission and thickness maps read the second texture
/// coordinates.
fn layer_maps_kind_of(raw: u32) -> u32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return u32(textureLoad(materials, vec2u(16u, id), 0).z);
#else
    return u32(materials[id].anisotropy.z);
#endif
}
#endif

#ifdef DECAL
/// The values of decal material `id`: the cosines of the angles from the decal's direction at
/// which it starts and stops fading, and the share of the box's depth over which it fades at each
/// end. They take the place of the values that let light through, which a decal material never
/// has.
fn decal_values(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(9u, id), 0);
#else
    return materials[id].transmission;
#endif
}
#endif

/// Value `k` of a material's custom values: the `k`-th `vec4f` of its row of custom values, which
/// holds a custom material's uniforms. Vertex and fragment shaders can both read it. On WebGL2 the
/// material table's data texture holds a row of custom values for each material after every
/// material's row, so it has twice as many rows as materials.
fn custom_value(raw: u32, k: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(k, textureDimensions(materials).y / 2u + id), 0);
#else
    return textureLoad(custom_values, vec2u(k, id), 0);
#endif
}

/// The scale of material `id`'s light map coordinates along u and v, then their offset along u
/// and v.
fn material_light_map_uv(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(17u, id), 0);
#else
    return materials[id].light_map_uv;
#endif
}

/// The scale that material `id`'s light map file carries its light at, apart from the material's
/// intensity, which the black threshold of the debug views applies.
fn material_light_map_bake_scale(raw: u32) -> f32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(19u, id), 0).x;
#else
    return materials[id].light_map_bake.x;
#endif
}

/// How much material `id`'s occlusion map also shades direct light, from 0 to 1.
fn material_occlusion_direct(raw: u32) -> f32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(19u, id), 0).y;
#else
    return materials[id].light_map_bake.y;
#endif
}

#ifdef TINT
/// The linear color that tints the light a shadow caster lets through, from material `id`.
fn material_shadow_transmission(raw: u32) -> vec3f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(20u, id), 0).rgb;
#else
    return materials[id].shadow_transmission.rgb;
#endif
}

/// The thickness of material `id`'s volume in the mesh's own units.
fn material_shadow_thickness(raw: u32) -> f32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(9u, id), 0).y;
#else
    return materials[id].transmission.y;
#endif
}

/// The color white light takes after it travels the attenuation distance through material `id`'s
/// volume, then that distance, 0 for a volume that absorbs nothing.
fn material_shadow_attenuation(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(10u, id), 0);
#else
    return materials[id].attenuation;
#endif
}
#endif

/// The texel of a material's row where the transforms of the maps of the row slots from the second
/// up start, two texels for each.
const MATERIAL_MAP_UV_TEXEL: u32 = 21u;

/// The packed amounts of material `id`'s surface mask rules: 0 without a mask, and otherwise 1 plus
/// the amounts of moss, dirt, rust and wear, six bits each from the lowest bits up. The value takes the
/// spare fourth float of the row that gives u to the occlusion map, whose slot is 3.
fn material_surface_masks(raw: u32) -> u32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return u32(textureLoad(materials, vec2u(MATERIAL_MAP_UV_TEXEL + 4u, id), 0).w);
#else
    return u32(materials[id].map_uv[4].w);
#endif
}

/// The texel of a material's row that holds its wetness values.
const MATERIAL_WETNESS_TEXEL: u32 = 39u;

/// The two rows of a 2 x 3 matrix that places a map on the texture coordinates: the row that gives
/// u, then the row that gives v. Each row's fourth float is a spare, except the one that holds the
/// amounts of the surface mask rules (`material_surface_masks`).
struct MapUvRows {
    u: vec4f,
    v: vec4f,
}

/// The transform of material `id`'s map in `slot`, for a slot from 1 up. The base color map's
/// transform sits in the values that every shader reads, as `Material::uv_u` and `Material::uv_v`.
fn material_map_uv(raw: u32, slot: u32) -> MapUvRows {
    let id = material_id(raw);
#ifdef WEBGL2
    let at = vec2u(MATERIAL_MAP_UV_TEXEL + (slot - 1u) * 2u, id);
    return MapUvRows(textureLoad(materials, at, 0), textureLoad(materials, at + vec2u(1u, 0u), 0));
#else
    let at = (slot - 1u) * 2u;
    return MapUvRows(materials[id].map_uv[at], materials[id].map_uv[at + 1u]);
#endif
}

/// The wetness of material `id`: the wet amount away from a water level, the world height of a
/// water surface, the inverse of the band above it over which the surface dries, and the packed
/// porosity and soaked roughness. A material that never asked for wetness reads zeroes.
fn material_wetness(raw: u32) -> vec4f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(MATERIAL_WETNESS_TEXEL, id), 0);
#else
    return materials[id].wetness;
#endif
}

/// The layer of material `id`'s light map direction map, or a negative value without one. A
/// direction in the light map's own texture carries the sentinel plus its mip level instead.
fn material_light_map_direction(raw: u32) -> f32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(9u, id), 0).w;
#else
    return materials[id].transmission.w;
#endif
}

/// The layers of material `id`'s transmission and thickness maps in the specular slots' texture
/// arrays: the transmission map's layer, then the thickness map's, each negative where the map
/// draws nothing. A shader reads each through the slot's binding at that layer.
fn material_volume_layers(raw: u32) -> vec2f {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(18u, id), 0).xy;
#else
    return materials[id].volume.xy;
#endif
}

/// The least radiance that material `id`'s light map texel draws, divided by the bake's scale, or
/// 0 for no floor.
fn material_light_map_min_radiance(raw: u32) -> f32 {
    let id = material_id(raw);
#ifdef WEBGL2
    return textureLoad(materials, vec2u(18u, id), 0).z;
#else
    return materials[id].volume.z;
#endif
}

/// The bit of a material's flags that keeps the scene's fog off its color.
const NO_FOG: u32 = 4u;

/// The bit of a material's flags that keeps the output transform's tone curve off its color: the
/// color reaches the display as the material gives it.
const NO_TONE_MAP: u32 = 2097152u;

/// True when material `m` keeps its color as the display shows it. A probe's capture view on the
/// 8-bit path stores the light of every material alike, as the HDR path's capture does.
fn keeps_display_color(m: Material) -> bool {
    return (u32(m.strengths.z) & NO_TONE_MAP) != 0u
        && frame.output.tone_mapping != null3d::tonemap::RADIANCE;
}

/// Exposed linear color `c` of a fragment at `relative`, its position relative to the camera, seen
/// through the scene's fog, whose color the core exposes and the sun may light. A material with fog
/// off keeps its color, and so does every surface of an overlay (the OVERLAY builds).
fn fogged(c: vec3f, relative: vec3f, m: Material) -> vec3f {
#ifdef OVERLAY
    return c;
#else
    if ((u32(m.strengths.z) & NO_FOG) != 0u) {
        return c;
    }
    let hazed = aerial_perspective(frame.aerial, c, relative, frame.fog.mirror);
    let factor = fog_factor(frame.fog, relative);
    if (factor == 0.0) {
        return hazed;
    }
    return mix(hazed, fog_light(relative, factor), factor);
#endif
}

/// The exposed light that the fog sends toward the camera in front of a point at `relative`, whose
/// fog hides `factor` of it. It is a part of the shaders (null3d::object_parts): until a scene's
/// fog takes the sky's color, it gives the fog's own color with the sun's glow.
fn fog_light(relative: vec3f, factor: f32) -> vec3f {
#ifdef OBJECT_PARTS
    return fog_color_sky(
        frame.fog,
        relative,
        frame.sun_direction.xyz,
        frame.sun_color.xyz,
        frame.aerial,
        factor,
    );
#else
    return fog_color(frame.fog, relative, frame.sun_direction.xyz, frame.sun_color.xyz);
#endif
}

/// The share of a surface's light that `fogged` lets through the haze and the fog, in each channel,
/// without the light that the air adds. A decal that changes the light of the surface under it
/// takes this share, as that surface already holds the air's own light.
fn clear_share(relative: vec3f, m: Material) -> vec3f {
    if ((u32(m.strengths.z) & NO_FOG) != 0u) {
        return vec3f(1.0);
    }
    let hazed = aerial_transmittance(frame.aerial, relative, frame.fog.mirror);
    return hazed * (1.0 - fog_factor(frame.fog, relative));
}

/// True when a map's layer, as a material's row holds it, draws: its image is on the GPU.
fn map_ready(layer: f32) -> bool {
    return layer >= 0.0;
}

/// Layers of one unit in a map's layer as a row holds it: the most layers of a texture array. On
/// WebGL2 a standard material's maps share a few units, and the row holds the unit of each map
/// times this, plus its layer. Elsewhere the unit is 0.
const UNIT_LAYERS: u32 = 256u;

/// The texture array layer to sample for a map's layer as a row holds it: the layer, or 0 for a
/// map that draws nothing, which the caller then ignores.
fn map_layer(layer: f32) -> u32 {
    return u32(max(layer, 0.0)) % UNIT_LAYERS;
}

/// The shared unit that a map's layer, as a row holds it, samples: 0 for a map that draws nothing.
fn map_unit(layer: f32) -> u32 {
    return u32(max(layer, 0.0)) / UNIT_LAYERS;
}

/// The bit of a material's flags that makes its fragments write premultiplied color, for the
/// transparent pass's blending.
const BLEND_FLAG: u32 = 2u;
/// The bit of a material's flags that says its base color map holds premultiplied colors.
const MAP_PREMULTIPLIED_FLAG: u32 = 8u;
/// The bit of a material's flags that says a premultiplied base color map holds linear colors.
const MAP_LINEAR_FLAG: u32 = 16u;
/// The bit of a material's flags that leaves the surface the environment's light, without the
/// scene's reflection probes.
const NO_PROBES_FLAG: u32 = 131072u;

/// A texel of a blended material's base color map with straight colors. A premultiplied sRGB
/// map's image had its colors multiplied by their alpha while encoded, before sampling decoded
/// them, so this divides the encoded colors by the alpha again; a linear map's colors divide as
/// they are. The map then lights, fogs, tone maps and blends as the same image with straight
/// colors does, on both output paths. A material that does not blend shows a premultiplied map's
/// colors as they are. A decal always blends. A texel with no alpha stays as it is.
fn straight_texel(m: Material, texel: vec4f) -> vec4f {
    let flags = u32(m.strengths.z);
#ifdef DECAL
    let blended_map = MAP_PREMULTIPLIED_FLAG;
#else
    let blended_map = MAP_PREMULTIPLIED_FLAG | BLEND_FLAG;
#endif
    if (flags & blended_map) != blended_map || texel.a <= 0.0 {
        return texel;
    }
    if (flags & MAP_LINEAR_FLAG) != 0u {
        return vec4f(min(texel.rgb / texel.a, vec3f(1.0)), texel.a);
    }
    let encoded = min(linear_to_srgb(texel.rgb) / texel.a, vec3f(1.0));
    return vec4f(srgb_to_linear(encoded), texel.a);
}

/// What a mesh's fragment writes, from its color in the target's encoding and its alpha. A
/// material that blends writes the color times the alpha, beside the alpha, as premultiplied
/// blending reads them. Other materials write the color with an alpha of 1.
fn fragment_color(m: Material, color: vec3f, alpha: f32) -> vec4f {
    let blended = (u32(m.strengths.z) & BLEND_FLAG) != 0u;
    return select(vec4f(color, 1.0), vec4f(color * alpha, alpha), blended);
}

#ifdef WEBGL2
/// The instance a draw with this record draws as its `instance`-th: the index list gives its
/// source, or the cluster whose rows the cluster texture lists, and its cell. The draw's data
/// texture holds the source's matrix rows, relative to the cell's center, which the cell's offset
/// moves to the camera. The places past the end of a batch's last cluster draw nothing.
fn instance_of(record: vec4u, instance: u32) -> Instance {
    let index_row = (1u << INDEX_ROW_SHIFT) - 1u;
    let shift = record.w;
#ifdef LOD_FADE
    // A fade bucket's entries come in pairs: the entry, then its fade value.
    let slot = record.x + instance * 2u;
#else ifdef CARDS
    // A bucket of leaf cards lists each entry with its card word.
    let slot = record.x + instance * 2u;
#else
    let slot = record.x + (instance >> shift);
#endif
    let entry = textureLoad(visible, vec2u(slot & index_row, slot >> INDEX_ROW_SHIFT), 0).x;
    var source = entry & ((1u << CELL_SHIFT) - 1u);
    if shift != 0u {
        let place = (source << shift) | (instance & ((1u << shift) - 1u));
        source = textureLoad(cluster_rows, vec2u(place & index_row, place >> INDEX_ROW_SHIFT), 0).x;
    }
    var out: Instance;
    out.drawn = source != NO_ROW;
    let row = select(0u, source, out.drawn);
    let matrix_row = (1u << MATRIX_ROW_SHIFT) - 1u;
    let at = vec2u((row & matrix_row) * 3u, row >> MATRIX_ROW_SHIFT);
    if record.z == 0u {
        out.row_x = textureLoad(resident_rows, at, 0);
        out.row_y = textureLoad(resident_rows, at + vec2u(1u, 0u), 0);
        out.row_z = textureLoad(resident_rows, at + vec2u(2u, 0u), 0);
    } else {
        out.row_x = textureLoad(streamed_rows, at, 0);
        out.row_y = textureLoad(streamed_rows, at + vec2u(1u, 0u), 0);
        out.row_z = textureLoad(streamed_rows, at + vec2u(2u, 0u), 0);
    }
    let offset = cell_offsets.items[entry >> CELL_SHIFT];
    out.row_x.w += offset.x;
    out.row_y.w += offset.y;
    out.row_z.w += offset.z;
    out.material = record.y;
    out.source = row;
    out.streamed = record.z != 0u;
#ifdef SKIN
    out.first_joint = textureLoad(first_joints, vec2u(row & index_row, row >> INDEX_ROW_SHIFT), 0).x;
#else
    out.first_joint = 0u;
#endif
#ifdef MORPH
    let half = textureDimensions(first_joints).y / 2u;
    let weights_at = vec2u(row & index_row, half + (row >> INDEX_ROW_SHIFT));
    out.morph_weights = textureLoad(first_joints, weights_at, 0).x;
#else
    out.morph_weights = 0u;
#endif
    return out;
}
#endif

#ifdef INSTANCE_INDEX
/// The instance of source `source`: its world matrix moved by its cell's offset from the camera,
/// and its bucket's material and first joint, as the culling shader would copy them.
fn instance_by_index(source: u32) -> Instance {
    let entry = instance_entries[source];
    let bucket = instance_buckets[entry & (OCCLUDER - 1u)];
    let offset = textureLoad(instance_offsets, vec2u(entry >> CELL_SHIFT, instance_cells.counts.w), 0);
    let row_x = instance_matrices[source * 3u] + vec4f(0.0, 0.0, 0.0, offset.x);
    let row_y = instance_matrices[source * 3u + 1u] + vec4f(0.0, 0.0, 0.0, offset.y);
    let row_z = instance_matrices[source * 3u + 2u] + vec4f(0.0, 0.0, 0.0, offset.z);
    return Instance(row_x, row_y, row_z, bucket.material, bucket.first_joint, 0u, true, source, false);
}
#endif

#ifdef WEBGL2
/// The record of the draw that a vertex shader invocation belongs to.
fn draw_record(i: InstanceIn) -> vec4u {
#ifdef DRAW_INDEX
    return textureLoad(draws, vec2u(i.draw, 0u), 0);
#else
    return draws.items[0];
#endif
}
#endif

/// The instance that a vertex shader invocation draws.
fn find_instance(i: InstanceIn) -> Instance {
#ifdef SKINNED_INSTANCE
    return skinned_instance(instance_of(draw_record(i), i.instance), i.joints, i.weights);
#else ifdef WEBGL2
    return instance_of(draw_record(i), i.instance);
#else ifdef INSTANCE_INDEX
    return instance_by_index(i.source);
#else
    return Instance(i.row_x, i.row_y, i.row_z, i.ids.x, i.ids.y, 0u, true, i.ids.z, false);
#endif
}

#ifdef WEBGL2
/// The word that follows the instance's entry in a bucket that lists pairs: a fade value's bits, a
/// level code, or a leaf card's word.
fn instance_word(i: InstanceIn) -> u32 {
    let record = draw_record(i);
    let index_row = (1u << INDEX_ROW_SHIFT) - 1u;
    let slot = record.x + i.instance * 2u + 1u;
    return textureLoad(visible, vec2u(slot & index_row, slot >> INDEX_ROW_SHIFT), 0).x;
}
#endif

#ifdef CARDS
/// Steps of a card word's fade value each way from 0, and of its keep share from 0 to 1
/// (`card_word` in levels.rs).
const CARD_WORD_FADE: f32 = 32767.0;
const CARD_WORD_KEEP: f32 = 65535.0;

/// The fade value that a card word holds in its low 16 bits, signed.
fn card_word_fade(word: u32) -> f32 {
    let steps = i32(word << 16u) >> 16u;
    return f32(steps) / CARD_WORD_FADE;
}

/// The share of its leaf cards that the instance draws. On WebGPU the culling writes it where a
/// skin's first joint goes, since a mesh of leaf cards never skins; on WebGL2 the high 16 bits of
/// the card word after the instance's entry hold it.
fn instance_keep(i: InstanceIn) -> f32 {
#ifdef WEBGL2
    return f32(instance_word(i) >> 16u) / CARD_WORD_KEEP;
#else
    return bitcast<f32>(i.ids.y);
#endif
}

/// A mesh's position as the instance draws it, at `position` with the vertex `record` that the
/// mesh holds at location 8: its leaf cards thinned to the instance's share of them.
fn thinned(i: InstanceIn, position: vec3f, record: vec4f) -> vec3f {
    return card_place(position, mesh_record(record), instance_keep(i));
}
#endif

#ifdef LOD_FADE
/// The phase of the dither of a fading level, from 0 to 15, for the copy whose source is `source`:
/// a hash of the source, so that neighboring copies dither in different places rather than in one
/// grid. Both levels of a band name the same copy, so they keep the same phase.
fn lod_hash(source: u32) -> u32 {
    return pcg(source) & 15u;
}

/// The fade value of the instance that a vertex shader invocation draws, from a fade bucket of a
/// level of detail: positive for the level that a band hands over to, negative for the level it
/// hands over from. Then the phase of its dither, from the copy that `source` names. On WebGPU the
/// culling shader writes the fade value into the copy's fourth id, and on WebGL2 it follows the
/// instance's entry in the index list.
fn instance_lod(i: InstanceIn, source: u32) -> vec2f {
#ifdef WEBGL2
#ifdef CARDS
    let fade = card_word_fade(instance_word(i));
#else
    let fade = bitcast<f32>(instance_word(i));
#endif
    return vec2f(fade, f32(lod_hash(source)));
#else
    return vec2f(bitcast<f32>(i.ids.w), f32(lod_hash(source)));
#endif
}

/// True when the pixel at `pixel` belongs to a fading level of detail with fade value `fade` and
/// dither phase `phase`: the pixel's value in a 4 × 4 ordered dither, from 1/32 to 31/32, lies
/// under a positive fade value, or at or over the size of a negative one. The phase moves the
/// pattern by whole pixels within its 4 × 4 tile. The two levels of a band take the fade value
/// with opposite signs and the same phase, so each pixel draws one of them, and a fade value of 0
/// keeps every pixel.
fn lod_kept(fade: f32, pixel: vec2f, phase: u32) -> bool {
    let p = (vec2u(pixel) + vec2u(phase & 3u, phase >> 2u)) & vec2u(3u);
    let low = p & vec2u(1u);
    let high = p >> vec2u(1u);
    // The 2 × 2 dither is 0, 2 on its first row and 3, 1 on its second.
    let cell = 4u * (2u * (low.x ^ low.y) + low.y) + 2u * (high.x ^ high.y) + high.y;
    let value = (f32(cell) + 0.5) / 16.0;
    let new_side = fade > 0.0;
    let kept_new = value < fade;
    return select(value >= -fade, kept_new, new_side);
}
#endif

/// The instance's world matrix, relative to the camera.
fn transform_of(found: Instance) -> Transform {
    return Transform(found.row_x, found.row_y, found.row_z);
}

/// A position in clip space: the instance's world matrix, then the camera. An instance that draws
/// nothing lands outside the clip volume on every axis, so the whole triangle is clipped away.
fn clip_position(found: Instance, position: vec3f) -> vec4f {
    return clip_of(found, relative_position(found, position));
}

/// A position relative to the camera in clip space, for the instance that it belongs to, as
/// `clip_position` gives it.
fn clip_of(found: Instance, relative: vec3f) -> vec4f {
    if !found.drawn {
        return OUTSIDE_CLIP;
    }
    return clip_with_jitter(frame.view_proj, frame.jitter.xy, relative);
}

/// A position from the mesh into the world, relative to the camera.
fn relative_position(found: Instance, position: vec3f) -> vec3f {
    return transform_point(transform_of(found), position);
}

/// A unit normal from the mesh into the world, turned by the inverse transpose of the mesh's
/// transform, so it stays at right angles to its surface under uneven scale.
fn world_normal(found: Instance, normal: vec3f) -> vec3f {
    return transform_normal(transform_of(found), normal);
}

/// The unit direction toward the main directional light, whose light is zero in a scene without one.
fn to_sun() -> vec3f {
    return -frame.sun_direction.xyz;
}

/// The exposed light that reaches a surface with unit `normal` from the frame's ambient and
/// hemisphere lights.
fn ambient_light(normal: vec3f) -> vec3f {
    return ambient_irradiance(
        normal,
        frame.ambient.rgb,
        frame.hemisphere_x.xyz,
        frame.hemisphere_y.xyz,
        frame.hemisphere_z.xyz,
    );
}

/// Linear color in the scene's units, such as an unlit material's color or its emissive light,
/// times the frame's exposure: the exposed color that the frame's lights give already.
fn exposed(c: vec3f) -> vec3f {
    return c * frame.output.exposure;
}

/// The color a fragment writes for linear color `c` in the scene's units at framebuffer position
/// `pixel`: `c` times the exposure, itself for the final pass, or on the 8-bit path, tone mapped
/// and encoded for the canvas.
fn finish(c: vec3f, pixel: vec2f) -> vec4f {
    return finish_exposed(exposed(c), pixel);
}

/// The color a fragment writes for exposed linear color `c`, such as light from the frame's lights,
/// at framebuffer position `pixel`, as `finish` writes it.
fn finish_exposed(c: vec3f, pixel: vec2f) -> vec4f {
    return null3d::tonemap::finish(
        c,
        pixel,
        frame.occlusion.y,
        frame.output,
        frame.target_size.xy,
        frame.vignette,
    );
}

/// The color a fragment of material `m` writes for linear color `c` in the scene's units at
/// framebuffer position `pixel`: `finish`, apart from the tone curve for a material whose color
/// is the display's already.
fn finish_material(m: Material, c: vec3f, pixel: vec2f) -> vec4f {
    return finish_exposed_material(m, exposed(c), pixel);
}

/// The color a fragment of material `m` writes for exposed linear color `c` at framebuffer
/// position `pixel`: `finish_exposed`, apart from the tone curve for a material whose color is the
/// display's already, which the vignette still darkens. The OVERLAY builds write the color that the
/// display shows, encoded and nothing else.
fn finish_exposed_material(m: Material, c: vec3f, pixel: vec2f) -> vec4f {
#ifdef OVERLAY
    return null3d::tonemap::finish_overlay(c);
#else
#ifdef TONE_MAP
    if (keeps_display_color(m)) {
        return null3d::tonemap::finish_unmapped(
            c,
            pixel,
            frame.occlusion.y,
            frame.target_size.xy,
            frame.vignette,
        );
    }
#endif
    return finish_exposed(c, pixel);
#endif
}

/// A direction from the mesh into the world: the instance's world matrix without its translation.
fn world_direction(found: Instance, direction: vec3f) -> vec3f {
    return transform_direction(transform_of(found), direction);
}

/// The instance's scale along each of its object's axes: the length that its world matrix gives
/// each unit axis.
fn axis_scales(found: Instance) -> vec3f {
    return vec3f(
        length(world_direction(found, vec3f(1.0, 0.0, 0.0))),
        length(world_direction(found, vec3f(0.0, 1.0, 0.0))),
        length(world_direction(found, vec3f(0.0, 0.0, 1.0))),
    );
}

/// How far a caster's back face that faces straight away from the light moves toward it, in
/// texels of the map where it stands.
const CASTER_OFFSET_TEXELS: f32 = 1.0;
/// The most that a caster's back face moves, in meters. A floor that casts shadows compares its
/// lit top with its own bottom, so a larger offset in a far cascade's coarse texels would shadow
/// the top of a floor 20 cm thick.
const CASTER_OFFSET_MAX: f32 = 0.05;

/// The clip position of a shadow caster's vertex at `relative`, with `normal` in the mesh's own
/// space, drawn from the frame's light. The CASTER_OFFSET builds move the caster's back faces
/// toward the light by up to a texel of the map they draw into, so a face that lies on a receiver
/// stays in front of it. A face that lies on a receiver faces away from the light as squarely as
/// the receiver faces it, and the share squared moves it. A face seen nearly edge-on from the
/// light moves little, so the caster's lit faces beside it keep their light up to the edge.
fn caster_clip(found: Instance, relative: vec3f, normal: vec3f) -> vec4f {
    var clip = clip_of(found, relative);
#ifdef CASTER_OFFSET
    // A texel spans two clip units over the map's texels across. The first row of the matrix
    // turns that into meters, at the caster's distance from a spot or point light.
    let m = frame.view_proj;
    let texel = 2.0 * clip.w * frame.target_size.z / length(vec3f(m[0].x, m[1].x, m[2].x));
    let light = frame.camera_position;
    let toward = normalize(light.xyz - relative * light.w);
    let away = clamp(-dot(world_normal(found, normal), toward), 0.0, 1.0);
    let offset = min(CASTER_OFFSET_TEXELS * away * away * texel, CASTER_OFFSET_MAX);
    clip = clip_of(found, relative + toward * offset);
#endif
    return clip;
}

#ifdef SKIN
/// Joints per row of the joint texture.
const JOINTS_PER_ROW: u32 = 512u;

#ifdef WEBGL2
@group(2) @binding(4) var joint_matrices: texture_2d<f32>;
#else ifdef JOINTS_AFTER_SCENE
@group(3) @binding(0) var joint_matrices: texture_2d<f32>;
#else ifdef JOINTS_AFTER_MAPS
@group(2) @binding(0) var joint_matrices: texture_2d<f32>;
#else
@group(1) @binding(0) var joint_matrices: texture_2d<f32>;
#endif

/// A vertex's skinning matrix: the rows that give x, y and z.
struct Skin {
    row_x: vec4f,
    row_y: vec4f,
    row_z: vec4f,
}

/// Row `row` of joint `joint`'s skinning matrix.
fn joint_row(joint: u32, row: u32) -> vec4f {
    let x = (joint % JOINTS_PER_ROW) * 3u + row;
    return textureLoad(joint_matrices, vec2u(x, joint / JOINTS_PER_ROW), 0);
}

/// The skinning matrix of a vertex of the instance's mesh: its joints' matrices, each times its
/// weight, added up. The weights are used as they are, even when their sum is not 1. A joint
/// without weight is not read, as the skinning pass skips it, so it may name any joint.
fn skin_of(found: Instance, joints: vec4u, weights: vec4f) -> Skin {
    var s = Skin(vec4f(0.0), vec4f(0.0), vec4f(0.0));
    for (var k = 0u; k < 4u; k++) {
        let w = weights[k];
        if w == 0.0 {
            continue;
        }
        let joint = found.first_joint + joints[k];
        s.row_x += w * joint_row(joint, 0u);
        s.row_y += w * joint_row(joint, 1u);
        s.row_z += w * joint_row(joint, 2u);
    }
    return s;
}

#ifdef SKINNED_INSTANCE
/// The instance with its world matrix times the skinning matrix of a vertex, so whatever places the
/// vertex by its instance skins it too.
fn skinned_instance(found: Instance, joints: vec4u, weights: vec4f) -> Instance {
    let s = skin_of(found, joints, weights);
    var skinned = found;
    skinned.row_x = skinned_row(s, found.row_x);
    skinned.row_y = skinned_row(s, found.row_y);
    skinned.row_z = skinned_row(s, found.row_z);
    return skinned;
}

/// A row of a world matrix times a skinning matrix.
fn skinned_row(s: Skin, row: vec4f) -> vec4f {
    return row.x * s.row_x + row.y * s.row_y + row.z * s.row_z + vec4f(0.0, 0.0, 0.0, row.w);
}
#endif

/// A position of the mesh in its skeleton's space, skinned.
fn skinned_point(s: Skin, p: vec3f) -> vec3f {
    let h = vec4f(p, 1.0);
    return vec3f(dot(s.row_x, h), dot(s.row_y, h), dot(s.row_z, h));
}

/// A direction of the mesh, such as a normal or a tangent, turned by the skinning matrix without
/// its translation, and not by the matrix's inverse transpose.
fn skinned_direction(s: Skin, d: vec3f) -> vec3f {
    return vec3f(dot(s.row_x.xyz, d), dot(s.row_y.xyz, d), dot(s.row_z.xyz, d));
}
#endif

#ifdef MORPH
/// Texels per row of the morph texture.
const MORPH_TEXELS_PER_ROW: u32 = 2048u;

/// A vertex of the mesh before skinning: its position, normal, tangent direction and color.
struct Morphed {
    position: vec3f,
    normal: vec3f,
    tangent: vec3f,
    color: vec4f,
}

/// Texel `k` of the texture of deltas.
fn morph_texel(k: u32) -> vec4f {
    return textureLoad(morph_texels, vec2u(k % MORPH_TEXELS_PER_ROW, k / MORPH_TEXELS_PER_ROW), 0);
}

/// Texel `k` of the texture of weights.
fn morph_weight_texel(k: u32) -> vec4f {
    return textureLoad(morph_weights, vec2u(k % MORPH_TEXELS_PER_ROW, k / MORPH_TEXELS_PER_ROW), 0);
}

/// A vertex moved by its morph targets: each entry that the vertex's morph attribute `range` names
/// adds its deltas times its target's weight, from the instance's weights.
/// The attribute holds the first entry's texel, then the entry count times eight plus 1 when the
/// entries hold a normal's delta, 2 when they hold a tangent's and 4 when they hold a color's. A
/// morphed color is clamped to the range 0 to 1, as the glTF specification asks. The skinning pass
/// on WebGPU morphs the same way.
fn morph_vertex(found: Instance, range: vec2f, rest: Morphed) -> Morphed {
    var out = rest;
    let first = u32(range.x);
    let word = u32(range.y);
    let stride = 1u + (word & 1u) + ((word >> 1u) & 1u) + ((word >> 2u) & 1u);
    let count = word >> 3u;
    for (var k = 0u; k < count; k++) {
        let at = first + k * stride;
        let entry = morph_texel(at);
        let t = u32(entry.w);
        let w = morph_weight_texel(found.morph_weights + t / 4u)[t % 4u];
        if w == 0.0 {
            continue;
        }
        out.position += w * entry.xyz;
        var next = at + 1u;
        if (word & 1u) != 0u {
            out.normal += w * morph_texel(next).xyz;
            next += 1u;
        }
        if (word & 2u) != 0u {
            out.tangent += w * morph_texel(next).xyz;
            next += 1u;
        }
        if (word & 4u) != 0u {
            out.color += w * morph_texel(next);
        }
    }
    if (word & 4u) != 0u {
        out.color = saturate(out.color);
    }
    return out;
}
#endif
