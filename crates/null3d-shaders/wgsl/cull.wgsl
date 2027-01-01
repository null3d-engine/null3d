// GPU culling. One thread per instance tests the instance's bounding sphere against the six
// frustum planes and appends each survivor to its bucket's slice of the compacted instance buffer,
// raising the instance count of the bucket's indirect draws with atomic adds. A bucket has one
// draw per part of its mesh, and each part's draw reads the same slice, so every draw of the
// bucket counts each survivor. The sphere comes from the bucket's local sphere and the world
// matrix: the matrix moves the local center, which is the origin for most buckets, and the radius
// is the local radius times the largest axis scale.
//
// World matrices are relative to the centers of their grid cells, and the planes to the camera. An
// instance's entry in the bucket table holds its cell index above its bucket, and the thread moves
// the instance by its cell's offset from the camera before it tests it. The compacted instance
// buffer then holds matrices relative to the camera, which the vertex shader draws as they are.
// Each copy also holds its instance's index, where the vertex shaders of rows with row values find
// them.
//
// The offsets come from a data texture, one row per view and one texel per cell, which each thread
// reads at its own cell. A table in the uniform parameters, read at each thread's own index, gave
// every thread of a group the same thread's entry on the Galaxy S25 (Adreno 830). A texture keeps
// the culling group within the eight storage buffers that every device allows a shader stage.
//
// A bucket whose vertex shaders read their instances by index (the INSTANCE_INDEX builds, which a
// test switch asks for) takes no copy: its slice gets each survivor's index, and the vertex shader
// reads the matrix, the material and the cell's offset itself (decision record D-23). Those slices
// follow the copies in the same buffer, so culling binds no storage buffer more. Each index fills a
// whole 16-byte entry. WGSL may write one part of a vector in storage as a read and a write of the
// whole vector, so two threads that write parts of one entry make a data race, which can lose a
// write on any GPU. The buffer is an array of `vec4u`, and the copies' floats go into it bit for
// bit.
//
// Each instance also has a layer mask, and the view one of its own. The thread skips an instance
// whose mask shares no bit with the view's.
//
// Skinned objects whose vertex shaders skin them share a bucket by mesh and material, as a crowd
// of one model draws in one instanced draw per part. Their bucket's first joint is
// PER_SOURCE_JOINT, and each copy takes the first joint of its own object's skin from the skin
// firsts texture, at the object's source, laid out as the index textures are. The texture keeps
// the culling group within the eight storage buffers that every device allows a shader stage.
//
// A bucket of a mesh with levels of detail links to the bucket of its next coarser level, and each
// level's bucket holds the level's switch measure: its error in the units of the base mesh, a
// distance in meters at scale 1, or a share of the render's height that the bounds cover. A level
// that lies flat to the sun switches by its error in the views of cameras and lamps, and the sun's
// views draw it at every distance. An
// instance's entry names its base level's bucket. The thread walks the links while the next
// level's switch distance stays under its distance from the main camera: for a level given by its
// error, to the center of its bounding sphere less half its radius, but no more than twice the
// nearest point, and for one given by a distance or by coverage, to the sphere's nearest point in
// every view, an orthographic camera included. An orthographic camera compares an error at the
// distance 1, since its pixels do not shrink with distance. It appends the instance to the last level that
// passes. Every view places its instances relative to the main camera, shadow views
// too, so they all pick by its distance. Past each switch distance lies a band in which the level
// before still draws: there, the instance goes to both levels' fade buckets, whose pipelines dither
// each pixel to one of them, and the copy's fourth id holds the fade value, positive for the new
// level and negative for the old. A link of 0 means none, so a bucket record without levels holds
// zeros there, and a view whose level factor is 0 draws every instance's base level.
//
// An instance of a mesh with levels whose bounding sphere covers fewer pixels than the threshold
// draws nothing: the last level holds no geometry. The sphere's world diameter times the level
// factor measures the pixels it covers, so it hides while that product stays under its distance,
// the same comparison that picks the levels. A mesh without levels has no such last level, so it
// draws at every distance. Past the hide distance a band thins the coarsest level out with the
// same dither, where a fading build exists, so the instance does not pop away.
//
// An instance tests the local sphere of its bucket, scaled by its own matrix, unless its source
// gives a radius of its own: a batch whose vertex shader carries rows away from their origins sets
// one, and every row then tests a sphere of that radius around its origin. The ranges texture holds
// it beside the row's distance range.
//
// An instance also draws only inside its distance range, which the ranges texture holds for each
// source as a start distance and an end distance. Both edges lie inside the range and fade over
// the same band, through the fading build of the level that the instance would draw.
//
// When the CPU culls whole grid cells first, the parameters list runs of the cell order: the
// instances of the cells in view, and the instances that move. The dispatch covers only those
// runs. Each workgroup finds its run, and each thread reads its instance from the cell order.
// With no runs listed, thread i culls instance i.
//
// Two-phase occlusion culling splits a camera view's culling in two, with the view's history: one
// word per instance after the view's indirect draws, 1 when the instance drew in the view's last
// frame. It shares their buffer, which frames reset only up to the draws, so that the culling
// group stays within the eight storage buffers that every device allows a shader stage. `early`
// keeps the instances in view that may hide others, whose history is 1, and that cover at least
// the occluders' span of the screen, in the first set of indirect draws, and the view's occluders'
// pass draws their depth. Every opaque instance whose bucket draws depth may hide others, unless
// the page opts it out, so the entry's occluder bit marks it. `early` counts the occluders in the
// pyramid's first word. In a frame without occluders, the pyramid skips its work and `late` tests
// nothing against it, so an open scene of small objects pays for little more than a second
// culling dispatch. The GPU then builds the depth pyramid from that depth (pyramid.wgsl): each
// level holds the farthest depth of each square of the level below it. `late` tests every
// instance in view against the pyramid, writes its history, and keeps the visible ones in the
// second set of indirect draws, after the first, which the view's opaque pass draws. It writes
// over the bucket slices that the occluders' pass has finished reading.
//
// `late` also counts, for the engine's check of what the culling saves, the instances in view
// that would draw and those that the pyramid hides. Each workgroup sums its own in workgroup
// memory and adds them with one atomic each to the two words after the history, which the frame
// reads back.
//
// An instance hides when its bounding sphere lies behind the farthest depth of the pyramid's
// texels under it. The sphere's bounds on the screen and its nearest depth come from interval
// arithmetic on the view-projection matrix's rows, which holds for perspective and orthographic
// lenses alike and can only make the bounds larger. The level is the first whose texels are at
// least as wide as the bounds, so at most two texels each way cover them. Depth is reversed: 1 at
// the near plane and 0 at the far plane, so the pyramid keeps the smallest value.
//
// The OCCLUSION build holds the two phases, `early` and `late`, and the build without it holds
// `main` alone, so a page that never culls against a pyramid downloads none of the phases.
//
// A bucket whose mesh has pieces (runs of its triangles that each face about one way and lie close
// together) draws no copy of its own: each piece has a bucket, with a slice and draws of its own.
// The thread queues the copy in its workgroup, and once every thread has culled its own copy, the
// workgroup's threads share the queued (copy, piece) pairs and append each copy to the slice of
// each piece that shows. A piece shows unless its
// sphere, moved by the copy's matrix, lies outside the frustum, or, in a view whose positions start
// at its eye, every triangle of the piece faces away from the eye: the piece's sphere, at `c` from
// the eye with radius `r`, meets `dot(c, axis) >= cutoff * |c| + r` for the cone of its facings
// turned by the copy's matrix. The cone test needs a matrix that keeps angles, a perspective lens
// and a pipeline that drops back faces; the layout gives a piece of a pipeline that draws back
// faces a cutoff of 1, which never culls. In the late occlusion phase each piece also tests its
// own sphere against the pyramid. A piece's record holds its sphere where a bucket's holds the
// local sphere, and its cone where a level's holds its switch and links. The pieced bucket's own
// draw, which no pass draws, counts the copies that waited for their pieces' tests, so the engine
// can weigh what the pieces left out.
//
// The MOTION build culls the motion view: the camera's view of the motion layout, whose buckets
// draw each moving object's motion (decision record D-140). It reads the last frame's matrices
// where the pyramid sits, and keeps an instance in view only when its matrix changed since the
// last frame, or when its bucket moves by itself, as skinned meshes and swaying materials do. Each
// copy holds the last frame's matrix after the ids, both moved by the cell's offset, 112 bytes in
// all. An instance that changed grid cells keeps a last matrix relative to the old cell's center:
// the move of whole cells that brings it nearest to the new matrix puts it right. An instance draws
// its motion with the level of detail that the camera's view picks, without the fading band.

/// An entry holds its bucket in the bits below OCCLUDER, the mark of an instance that may hide
/// others at OCCLUDER, and the instance's cell index from CELL_SHIFT up.
const CELL_SHIFT: u32 = 23u;
const OCCLUDER: u32 = 1u << 22u;
/// Runs of the cell order that one dispatch covers at most.
const MAX_RANGES: u32 = 257u;
/// Threads per workgroup.
const WORKGROUP_SIZE: u32 = 128u;
/// Levels of the depth pyramid at most.
const MAX_LEVELS: u32 = 16u;
/// The words after a two-phase view's history that count, in a frame, the instances in view that
/// would draw, then those that the pyramid hides.
const TESTED_WORD: u32 = 0u;
const HIDDEN_WORD: u32 = 1u;
/// The smallest distance that the level rule compares, in meters. A camera inside an instance's
/// bounds measures this distance, so the instance keeps its base level.
const LEAST_DISTANCE: f32 = 1.0e-3;
/// The least keep share of any mesh in the camera's picture (`CARD_FLOOR` in `levels.rs`).
const CARD_FLOOR: f32 = 0.0625;
/// How much a kept card grows for its share's cover (`CARD_GROW` in `levels.rs`).
const CARD_GROW: f32 = 0.9288;
/// How much wider a far map's or mirror's grown card may get, in its own texels or pixels, while
/// its outer edge moves by one (`CARD_OUTLINE_STEP` in `levels.rs`).
const CARD_OUTLINE_STEP: f32 = 2.357;
/// The share of a bounding sphere's radius that the camera's level distance takes off the distance
/// to its center (`LEVEL_RADIUS_SHARE` in `levels.rs`).
const LEVEL_RADIUS_SHARE: f32 = 0.5;
/// The multiple of the distance to a bounding sphere's nearest point that caps the level distance
/// for an error, so a camera beside a large mesh measures the surface below it (`LEVEL_NEAREST_SHARE`
/// in `levels.rs`).
const LEVEL_NEAREST_SHARE: f32 = 2.0;
/// The bit of a bucket's `indices` word that marks a bucket that draws pieces in its place.
const PIECED: u32 = 1u << 31u;
/// Where the count of a bucket's pieces sits in its `indices` word, above its first piece's bucket.
const PIECE_COUNT_SHIFT: u32 = 24u;
/// How much wider than its cutoff a piece's cone counts, as a share of the distance to the piece,
/// so that rounding never culls a triangle that the GPU draws.
const CONE_MARGIN: f32 = 1.0e-3;
/// How far a copy's matrix may stretch, or bend its axes from square, as a share of its scale, for
/// its pieces to take the cone test.
const SIMILAR_TOLERANCE: f32 = 1.0e-4;
/// The most copies with pieces that one workgroup queues: a thread queues at most two, one for
/// each level of a fading band.
const PIECE_QUEUE: u32 = 256u;
/// The marks of a queued copy's bucket word: a copy that the levels view marks as hidden, and a
/// copy that the late occlusion phase queued, whose pieces test the pyramid.
const QUEUED_HIDDEN: u32 = 1u << 31u;
const QUEUED_OCCLUSION: u32 = 1u << 30u;
/// The workgroup's queued copies with pieces: each copy's instance, its bucket with its marks, the
/// draws before its set of draws, and its fade value's bits.
var<workgroup> piece_queue: array<vec4u, PIECE_QUEUE>;
/// Where each queued copy's (copy, piece) pairs start among the workgroup's pairs.
var<workgroup> piece_starts: array<u32, PIECE_QUEUE>;
/// The queued copies in the bits from 16 up, and their (copy, piece) pairs below.
var<workgroup> piece_tally: atomic<u32>;
/// True while the late occlusion phase appends, so that each piece tests its own sphere against
/// the depth pyramid too.
var<private> piece_occlusion: bool = false;

/// What the occlusion phases read: the view-projection matrix for positions relative to the
/// camera, the render size, and the depth pyramid's levels. The levels' shapes follow from the
/// render size (see `level_shape`), so no thread reads a table of this uniform block at an index of
/// its own: the Galaxy S25's driver can give every thread one thread's entry of such a table.
struct Occlusion {
    view_proj: mat4x4f,
    /// The render size in pixels, wide and high, and two spares.
    size: vec4f,
    /// The pyramid's levels, the indirect draws of the first set, which come before the second
    /// set's, the word where the history starts in the indirect draws' buffer, and the pixels that
    /// an occluder's bounds span at least, wide or high.
    info: vec4u,
}

struct CullParams {
    planes: array<vec4f, 6>,
    instance_count: u32,
    /// The view's layer mask.
    layers: u32,
    /// The runs of the cell order to cull, or 0 to cull every instance in place.
    range_count: u32,
    /// The view's row of the cell offsets texture.
    offsets_row: u32,
    /// What the level choice reads: the level factor (0 for none), 1 for an orthographic camera,
    /// whose distance counts as 1, the share of a switch distance that a fading band covers, and
    /// the camera's projection's P[1][1].
    levels: vec4f,
    /// Where the view measures errors and the size of a bound that hides: 0 in the last word for
    /// the camera's distance, 1 for a light's orthographic view, which measures 1 at every
    /// distance, and 2 for a light's perspective view, which measures from the light at the
    /// first three words, relative to the camera. Distance ranges, and levels given by a distance
    /// or by coverage, read the camera's distance in every view.
    measure: vec4f,
    /// The first word is 1 while the levels debug view draws, whose copies carry each source's
    /// level code in place of the fade value. The second is 1 for a view whose positions start at
    /// its eye, where pieces take the cone test. The third holds the bits of the view's card
    /// factor, which thins leaf cards in every view, 0 where cards never thin. The last holds the
    /// bits of the factor that small bounds hide by, which is the camera's in a mirror.
    debug: vec4u,
    /// Leaf-card thinning besides the view's card factor: the first word holds the bits of the
    /// camera's card factor while the view's own factor is a far map's texels, the second is 1
    /// when that factor counts world texels directly, the third is 1 when the view may keep fewer
    /// cards than a mesh's fixed floor, and the fourth holds the bits of the card size in pixels
    /// or texels at which thinning starts.
    card_extra: vec4u,
    /// The word of the indirect draws' buffer where the view's list of large buckets starts, in a
    /// view that orders its copies while its layout has large buckets, or 0 (see `large_entry`).
    order_list: u32,
    /// Each run: its first position in the cell order, its end, and its first workgroup.
    ranges: array<vec4u, MAX_RANGES>,
    /// What the occlusion phases read. Other views leave it unset.
    occlusion: Occlusion,
}

/// A bucket: one pipeline, mesh and material, with its slice of the compacted instance buffer and
/// its indirect draws, one per part of the mesh, from `first_draw` on. Its instances are culled
/// with the local sphere of `radius` around `center_x`, `center_y` and `center_z`. A bucket of
/// skinned objects names the first joint of their skin, which the vertex shaders that skin read
/// beside the material, or PER_SOURCE_JOINT, which sends each copy to its own. A bucket with
/// `indices` 1 writes each survivor's index instead, one entry each, from entry `base` on. In the
/// motion layout, whose buckets never read by index, `indices` 1 marks a bucket whose instances
/// move by themselves. A bucket whose `indices` holds the PIECED bit draws pieces in its place: the
/// bucket of its first piece sits in the bits below PIECE_COUNT_SHIFT, and the count of its pieces
/// above them. Such a bucket never reads by index, and the vertex shaders never read its record.
struct Bucket {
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
    /// The switch value of the bucket's level of detail: its error, its distance or its screen
    /// coverage, as `level_switch` says. 0 for a base level.
    value: f32,
    /// The bucket of the next coarser level plus one, or 0 for none.
    next: u32,
    /// The fade bucket of the bucket's level plus one, or 0 for none.
    fade: u32,
    /// The threshold bias that picks the bucket's levels: 1 for the quality settings' threshold,
    /// above 1 for a coarser level, and below 1 for a finer one. A record that holds no level
    /// keeps 0, which counts as 1.
    bias: f32,
    /// What the switch value measures: the level's error, a distance, or a share of the screen's
    /// height, with the bit `SWITCH_AT_ONCE` for a level that takes over without a band.
    level_switch: u32,
    /// The level of detail that the bucket draws, from 0, which the levels debug view writes
    /// beside each copy.
    level: u32,
    /// The size of a median leaf card of the bucket's mesh, in its units, 0 for a mesh without
    /// cards, the least share of its cards that draws, and the least share that its crown's width
    /// asks for.
    card_size: f32,
    card_floor: f32,
    card_width_floor: f32,
    /// The copies that the bucket's slice holds. A copy past it stays out, since it would land in
    /// the next bucket's slice and draw that bucket's mesh with this copy's matrix.
    capacity: u32,
}

@group(0) @binding(0) var<uniform> params: CullParams;
// `main` reads none of the pyramid, which views that cull in one phase bind a placeholder for.
@group(0) @binding(1) var<storage, read> matrices: array<vec4f>;
@group(0) @binding(2) var<storage, read> instance_buckets: array<u32>;
@group(0) @binding(3) var<storage, read> buckets: array<Bucket>;
@group(0) @binding(4) var<storage, read_write> visible: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> indirect: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> instance_layers: array<u32>;
/// The instances in cell order: each cell's still instances, then the ones that move.
@group(0) @binding(7) var<storage, read> order: array<u32>;
#ifdef MOTION
/// The last frame's world matrices, three rows per instance, as `matrices` holds this frame's. The
/// binding is the pyramid's, which the motion view never reads.
@group(0) @binding(8) var<storage, read_write> previous: array<vec4f>;
#else
/// The view's depth pyramid, which only the occlusion phases bind: the count of the frame's
/// occluders, then the levels' depths as the bits of 32-bit floats.
@group(0) @binding(8) var<storage, read_write> pyramid: array<atomic<u32>>;
#endif
/// The offset from each view's camera to the center of each grid cell: texel x of row y holds
/// cell x's offset for the view whose row is y.
@group(0) @binding(9) var cell_offsets: texture_2d<f32>;

/// Each source's distance range and own radius: texel x of row y holds source y * a row's width
/// plus x's start distance and end distance, its own local radius, which scales by the instance's
/// matrix as its bounding sphere, and a word that nothing reads. A source without a range holds 0
/// and infinity, and a source without a radius of its own holds 0, which keeps its bucket's sphere.
@group(0) @binding(11) var instance_ranges: texture_2d<f32>;

/// What a level's switch value measures: its error in the mesh's units, a distance in meters for a
/// source of scale 1, or the share of the render's height that the source's bounds cover.
const SWITCH_ERROR: u32 = 0u;
const SWITCH_DISTANCE: u32 = 1u;
const SWITCH_COVERAGE: u32 = 2u;
/// A leading share of a leaf-card mesh's cards: a size in the mesh's units, which switches at the
/// camera's card factor and level distance in every view.
const SWITCH_CARDS: u32 = 3u;
/// An error in a camera's view and a lamp's. The sun's views draw the level at every distance, since
/// its shape there is the finer levels' own.
const SWITCH_ERROR_FLAT_TO_SUN: u32 = 4u;
/// The bits that name the measure, and the bit of a level that takes over from the one before it at
/// once. Such a level may still have a fade bucket, for the edges of a distance range.
const SWITCH_MEASURE: u32 = 7u;
const SWITCH_AT_ONCE: u32 = 8u;

/// The first joint of each source that a bucket of skinned objects shares: texel x of row y holds
/// source y << INDEX_ROW_SHIFT | x's.
@group(0) @binding(10) var skin_firsts: texture_2d<u32>;

/// The bucket of an instance that draws nowhere.
const HIDDEN: u32 = 0xffffffffu;

/// The bits of a level code, which the levels debug view reads in place of a copy's fade value:
/// the level in the lowest bits, a mark for a source that the size rule or a draw range hid, the
/// share of a fading band that the level keeps, and the sign that names the band's side. The
/// levels view's shader reads the same bits.
const LEVEL_CODE_LEVEL_MAX: u32 = 15u;
const LEVEL_CODE_HIDDEN: u32 = 1u << 4u;
const LEVEL_CODE_FADE_SHIFT: u32 = 5u;
const LEVEL_CODE_FADE_MAX: u32 = 63u;
const LEVEL_CODE_NEGATIVE: u32 = 1u << 11u;

/// The code of a draw at level `level`, of a source that `hidden` hides, at fade `fade`.
fn level_code(level: u32, hidden: bool, fade: f32) -> u32 {
    let share = u32(round(clamp(abs(fade), 0.0, 1.0) * f32(LEVEL_CODE_FADE_MAX)));
    return (level & LEVEL_CODE_LEVEL_MAX)
        | select(0u, LEVEL_CODE_HIDDEN, hidden)
        | (share << LEVEL_CODE_FADE_SHIFT)
        | select(0u, LEVEL_CODE_NEGATIVE, fade < 0.0);
}
/// A bucket's first joint that sends each copy to its source's own in `skin_firsts`.
const PER_SOURCE_JOINT: u32 = 0xffffffffu;
/// Sources per row of the skin firsts texture are 1 << INDEX_ROW_SHIFT.
const INDEX_ROW_SHIFT: u32 = 11u;
/// 32-bit words of one indexed indirect draw: index count, instance count, first index, base
/// vertex, first instance.
const INDIRECT_WORDS: u32 = 5u;
/// The thread of an instance past every run.
const NONE: u32 = 0xffffffffu;

/// The instance that a thread culls: its place in the cell order's run, or its own index when
/// the parameters list no runs. `NONE` past the end.
fn instance_of(group: u32, lane: u32) -> u32 {
    if params.range_count == 0u {
        let i = group * WORKGROUP_SIZE + lane;
        return select(NONE, i, i < params.instance_count);
    }
    // The last run whose first workgroup is at most this one.
    var low = 0u;
    var high = params.range_count;
    while high - low > 1u {
        let middle = (low + high) / 2u;
        if params.ranges[middle].z <= group {
            low = middle;
        } else {
            high = middle;
        }
    }
    let range = params.ranges[low];
    let position = range.x + (group - range.z) * WORKGROUP_SIZE + lane;
    if position >= range.y {
        return NONE;
    }
    return order[position];
}

/// The ranges texture's texel of the source `index`: its distance range's start and end in x and
/// y, its own local radius in z, and a word that nothing reads.
fn ranges_of(index: u32) -> vec4f {
    let row = (1u << 11u) - 1u;
    return textureLoad(instance_ranges, vec2u(index & row, index >> 11u), 0);
}

/// An instance in the view: its bucket and its own index, whether it may hide others in occlusion
/// culling, its matrix moved by its cell's offset, its bounding sphere relative to the camera, and
/// the texel that holds its distance range. The bucket is `HIDDEN` for an instance that draws
/// nowhere in the view: hidden, on none of the view's layers, or outside the frustum.
struct Survivor {
    bucket: u32,
    index: u32,
    occluder: bool,
    r0: vec4f,
    r1: vec4f,
    r2: vec4f,
    center: vec3f,
    radius: f32,
    /// The radius that the view's culling tests use: `radius`, grown for a far map or a mirror so
    /// the bounds hold the cards that thin below the mesh's floor.
    bound: f32,
    /// The largest axis scale of the instance's world matrix.
    scale: f32,
    /// The source's distance range and own local radius (see `ranges_of`).
    ranges: vec4f,
}

/// Instance `i`, tested against the view's layers and frustum.
fn survivor(i: u32) -> Survivor {
    var out: Survivor;
    out.bucket = HIDDEN;
    out.index = i;
    let entry = instance_buckets[i];
    if entry == HIDDEN || (instance_layers[i] & params.layers) == 0u {
        return out;
    }
    let b = entry & (OCCLUDER - 1u);
    let offset = textureLoad(cell_offsets, vec2u(entry >> CELL_SHIFT, params.offsets_row), 0);
    out.occluder = (entry & OCCLUDER) != 0u;
    out.r0 = matrices[i * 3u] + vec4f(0.0, 0.0, 0.0, offset.x);
    out.r1 = matrices[i * 3u + 1u] + vec4f(0.0, 0.0, 0.0, offset.y);
    out.r2 = matrices[i * 3u + 2u] + vec4f(0.0, 0.0, 0.0, offset.z);
    let bucket = buckets[b];
    let local_center = vec4f(bucket.center_x, bucket.center_y, bucket.center_z, 1.0);
    out.center = vec3f(dot(out.r0, local_center), dot(out.r1, local_center), dot(out.r2, local_center));
    let scale = max(
        length(vec3f(out.r0.x, out.r1.x, out.r2.x)),
        max(length(vec3f(out.r0.y, out.r1.y, out.r2.y)), length(vec3f(out.r0.z, out.r1.z, out.r2.z))),
    );
    // A row that carries a bound of its own, as a batch whose vertex shader moves its rows does,
    // tests that bound; a row without one tests its bucket's local sphere.
    out.ranges = ranges_of(i);
    let own = out.ranges.z;
    out.radius = select(bucket.radius * scale, own * scale, own > 0.0);
    out.scale = scale;
    // A far map or a mirror may grow its kept cards below the mesh's floor. Its bounding tests
    // take the growth that its own keep share asks for beyond the camera's bounds, while its
    // level and card rules keep measuring by the camera's bounds so the camera's picture stays
    // the same.
    out.bucket = b;
    var grow = 1.0;
    if params.card_extra.z != 0u && bucket.card_size > 0.0 {
        let keep = keep_share(out, b);
        grow = max(1.0, CARD_GROW * sqrt(bucket.card_floor / max(keep, 1e-4)));
    }
    out.bound = out.radius * grow;
    for (var p = 0u; p < 6u; p++) {
        let plane = params.planes[p];
        if dot(plane.xyz, out.center) + plane.w < -out.bound {
            out.bucket = HIDDEN;
            return out;
        }
    }
    return out;
}

/// What the switch value of `bucket` measures.
fn measure_of(bucket: Bucket) -> u32 {
    return bucket.level_switch & SWITCH_MEASURE;
}

/// The distance at which a level with `bucket` switches in, for an instance of largest axis scale
/// `scale` and world radius `radius`, at the view's factor `factor` and threshold `bias`.
fn switch_distance(bucket: Bucket, scale: f32, radius: f32, factor: f32, bias: f32) -> f32 {
    if measure_of(bucket) == SWITCH_DISTANCE {
        return bucket.value * scale / bias;
    }
    if measure_of(bucket) == SWITCH_COVERAGE {
        // The bounds cover a share of the render's height while radius × P[1][1] / coverage
        // exceeds the distance from the camera.
        let p11 = params.levels.w;
        if bucket.value <= 0.0 || p11 <= 0.0 {
            return 1e38;
        }
        return radius * p11 / (bucket.value * bias);
    }
    if measure_of(bucket) == SWITCH_CARDS {
        let cards = bitcast<f32>(params.debug.z);
        if cards <= 0.0 {
            return 1e38;
        }
        return bucket.value * scale * cards / bias;
    }
    if measure_of(bucket) == SWITCH_ERROR_FLAT_TO_SUN && params.measure.w == 1.0 {
        return 0.0;
    }
    return bucket.value * scale * factor;
}

/// The camera's distance for leaf cards to a sphere whose nearest point lies `nearest` away: that
/// distance, or 1 for an orthographic camera, whose pixels do not shrink with distance
/// (`Distances::level` in `levels.rs`).
fn camera_card_distance(nearest: f32) -> f32 {
    return select(nearest, 1.0, params.levels.y > 0.5);
}

/// The view's distance for leaf cards: the camera's distance, or 1 for a far map whose own texels
/// count directly.
fn card_distance(nearest: f32) -> f32 {
    return select(camera_card_distance(nearest), 1.0, params.card_extra.y != 0u);
}


/// The share of its leaf cards that an instance in view draws through bucket `b`, as
/// `LevelRule::keep_share` gives it: the square of the distance at which a median card covers the
/// view's card size over the view's distance. A far map or a mirror may keep fewer cards than the
/// mesh's fixed floor: its grown cards then stay within about one of its own texels or pixels
/// wider than the camera's grown card, and never under the crown's width floor. No copy keeps
/// more than its bucket's level holds (`LevelLink::card_share`). 1 for a bucket without cards and
/// for a view whose cards never thin.
fn keep_share(s: Survivor, b: u32) -> f32 {
    let cards = bitcast<f32>(params.debug.z);
    let size = buckets[b].card_size;
    if size <= 0.0 || cards <= 0.0 {
        return 1.0;
    }
    let bias = select(1.0, buckets[s.bucket].bias, buckets[s.bucket].bias > 0.0);
    let nearest = max(length(s.center) - s.radius, LEAST_DISTANCE);
    let view = size * s.scale * cards / bias / card_distance(nearest);
    let view_keep = view * view;
    let camera_cards = bitcast<f32>(params.card_extra.x);
    var old_raw = view_keep;
    if camera_cards > 0.0 {
        let camera = size * s.scale * camera_cards / bias / camera_card_distance(nearest);
        old_raw = camera * camera;
    }
    let old_keep = clamp(old_raw, buckets[b].card_floor, 1.0);
    var keep = old_keep;
    if params.card_extra.z != 0u {
        let pixels = bitcast<f32>(params.card_extra.w);
        if pixels > 0.0 && view_keep > 0.0 {
            let units = pixels * sqrt(view_keep);
            let grown_old = CARD_GROW / sqrt(old_keep);
            let grown_new = grown_old + CARD_OUTLINE_STEP / units;
            let ratio = CARD_GROW / grown_new;
            let lower_keep = ratio * ratio;
            keep = clamp(lower_keep, min(buckets[b].card_width_floor, old_keep), old_keep);
        }
    }
    if (buckets[b].level_switch & SWITCH_MEASURE) == SWITCH_CARDS && buckets[b].value > 0.0 {
        let most = size / buckets[b].value;
        return min(keep, most * most);
    }
    return keep;
}

/// The level of detail that an instance in view draws: its bucket, the bucket of the level before
/// it, how far past the level's switch distance the instance lies, as a share of that distance,
/// how far past the hide distance it lies, as a share of the hide distance, whether its bounds
/// cover fewer pixels than the threshold or lie outside its distance range, where nothing draws,
/// and the distances the range reads.
struct Level {
    bucket: u32,
    before: u32,
    past: f32,
    hide_past: f32,
    hidden: bool,
    distance: f32,
    start: f32,
    end: f32,
}

/// The distance at which the view compares errors for a sphere at `center` relative to the camera
/// of radius `radius`, whose level distance from the camera is `camera`: that distance in the
/// camera's view, 1 in a light's orthographic view, or the distance from the light to the sphere's
/// nearest point in a perspective one.
fn error_distance(center: vec3f, radius: f32, camera: f32) -> f32 {
    if params.measure.w > 1.5 {
        return max(length(center - params.measure.xyz) - radius, LEAST_DISTANCE);
    }
    return select(camera, 1.0, params.measure.w > 0.5);
}

/// The distance that a level's switch compares with: the error distance for a level given by its
/// error, the camera's distance for leaf cards for a card level, and the camera's distance for
/// one given by a distance or by coverage.
fn distance_for(bucket: Bucket, camera: f32, error: f32, cards: f32) -> f32 {
    if measure_of(bucket) == SWITCH_CARDS {
        return cards;
    }
    let by_error = measure_of(bucket) == SWITCH_ERROR || measure_of(bucket) == SWITCH_ERROR_FLAT_TO_SUN;
    return select(camera, error, by_error);
}

/// The level of detail that an instance in view draws, its base level where the view picks none.
fn level_of(s: Survivor) -> Level {
    var out = Level(s.bucket, s.bucket, 0.0, 0.0, false, 0.0, s.ranges.x, s.ranges.y);
    let whole = params.levels.x;
    let bias = select(1.0, buckets[s.bucket].bias, buckets[s.bucket].bias > 0.0);
    let factor = whole / bias;
    let nearest = max(length(s.center) - s.radius, LEAST_DISTANCE);
    // A distance level, a coverage level and a distance band measure to the sphere's nearest point
    // in every view, an orthographic camera included.
    let distance = nearest;
    // A level given by its error, and the rule that hides a small bound, measure the camera's
    // level distance: to the sphere's center, less a share of its radius, capped by the nearest
    // point so that a camera beside a large mesh measures the surface below it (`levels.rs`).
    let half = max(length(s.center) - LEVEL_RADIUS_SHARE * s.radius, LEAST_DISTANCE);
    let toward = min(half, LEVEL_NEAREST_SHARE * nearest);
    let error = error_distance(s.center, s.radius, select(toward, 1.0, params.levels.y > 0.5));
    out.distance = distance;
    var next = buckets[s.bucket].next;
    if next != 0u && whole > 0.0 {
        let cards = card_distance(nearest);
        while next != 0u {
            let candidate = buckets[next - 1u];
            var passes = switch_distance(candidate, s.scale, s.radius, factor, bias) < distance_for(candidate, distance, error, cards);
            if measure_of(candidate) == SWITCH_CARDS {
                let size = buckets[s.bucket].card_size;
                let share = select(0.0, size / candidate.value, candidate.value > 0.0);
                passes = keep_share(s, s.bucket) < min(share * share, 1.0);
            }
            if !passes {
                break;
            }
            out.before = out.bucket;
            out.bucket = next - 1u;
            next = buckets[out.bucket].next;
        }
        if out.bucket != s.bucket {
            let level = buckets[out.bucket];
            out.past = distance_for(level, distance, error, cards) / switch_distance(level, s.scale, s.radius, factor, bias) - 1.0;
        }
    }
    // A bound that covers fewer pixels, or texels, than the threshold draws nothing: the last level
    // holds no geometry. Only a mesh with levels has that last level, so a bucket with no coarser
    // level keeps drawing at every distance. The factor also carries the render height, the render
    // scale and the threshold, so all of them move the hide distance.
    let hide = 2.0 * s.radius * (bitcast<f32>(params.debug.w) / bias);
    let small = buckets[s.bucket].next != 0u && hide > 0.0 && hide < error;
    out.hidden = small || distance < out.start || distance > out.end;
    if small {
        out.hide_past = error / hide - 1.0;
    }
    return out;
}

/// Appends an instance in the view to the bucket of the level of detail it draws, and to the fade
/// buckets of two levels inside a fading band. An instance that hides draws nothing, apart from the
/// share of the pixels a fading level keeps as it thins the instance out. The draws start
/// `draws_before` draws into the indirect draws.
fn append(s: Survivor, level: Level, draws_before: u32) {
    let band = params.levels.z;
    let new_fade = buckets[level.bucket].fade;
    let old_fade = buckets[level.before].fade;
    let debug = params.debug.x != 0u;
    // A source outside its distance range draws nothing, apart from the mark that the levels
    // debug view draws at its base level.
    if level.distance < level.start || level.distance > level.end {
        if debug {
            append_to(s, s.bucket, draws_before, 0.0, true);
        }
        return;
    }
    // Inside each edge of it, the share of the pixels that the dither keeps grows to one, or falls
    // to none, through the fading build of the level that the source would draw.
    if band > 0.0 && new_fade != 0u {
        if level.start > 0.0 && level.distance < level.start * (1.0 + band) {
            let t = (level.distance / level.start - 1.0) / band;
            append_to(s, new_fade - 1u, draws_before, max(t, 1e-6), false);
            return;
        }
        if level.distance > level.end / (1.0 + band) {
            let inner = level.end / (1.0 + band);
            let t = (level.distance - inner) / (level.end - inner);
            append_to(s, new_fade - 1u, draws_before, -max(t, 0.0), false);
            return;
        }
    }
    // A level may take over at once, as its set asks. A card level switches where the shader has
    // already shrunk every card that it drops, so it needs no band either.
    let switch_word = buckets[level.bucket].level_switch;
    let at_once = (switch_word & SWITCH_AT_ONCE) != 0u || (switch_word & SWITCH_MEASURE) == SWITCH_CARDS;
    if level.bucket != s.bucket && band > 0.0 && new_fade != 0u && old_fade != 0u && !at_once {
        let t = level.past / band;
        if t < 1.0 {
            append_to(s, new_fade - 1u, draws_before, max(t, 1e-6), false);
            append_to(s, old_fade - 1u, draws_before, -max(t, 0.0), false);
            return;
        }
    }
    if level.hidden {
        // A level thins out where it or the one after it fades. Any other level disappears at once,
        // also where a distance range gives it a fading build.
        let next = buckets[level.bucket].next;
        let fades = (switch_word & SWITCH_AT_ONCE) == 0u || (next != 0u && (buckets[next - 1u].level_switch & SWITCH_AT_ONCE) == 0u);
        if band > 0.0 && new_fade != 0u && fades && level.hide_past < band {
            append_to(s, new_fade - 1u, draws_before, -max(level.hide_past / band, 0.0), false);
        } else if debug {
            // The size rule hides the source, or its bounds cover fewer pixels than the
            // threshold: the levels view draws its base level marked as hidden.
            append_to(s, s.bucket, draws_before, 0.0, true);
        }
        return;
    }
    append_to(s, level.bucket, draws_before, 0.0, false);
}

/// Appends an instance in the view to bucket `b`, or to the buckets of its pieces that show, with
/// the fade value `fade` (see `append_copy`).
fn append_to(s: Survivor, b: u32, draws_before: u32, fade: f32, hidden: bool) {
    let pieces = buckets[b].indices;
    if (pieces & PIECED) == 0u {
        append_copy(s, b, draws_before, fade, hidden);
        return;
    }
    // The bucket's own draw is a tally that no pass draws: its instance count counts the copies
    // that wait for their pieces' tests, for the engine's check of what pieces cull.
    atomicAdd(&indirect[(draws_before + buckets[b].first_draw) * INDIRECT_WORDS + 1u], 1u);
    // The copy waits in the workgroup's queue, whose (copy, piece) pairs every thread of the
    // workgroup then shares (see `place_pieces`).
    let count = (pieces & ~PIECED) >> PIECE_COUNT_SHIFT;
    let at = atomicAdd(&piece_tally, (1u << 16u) | count);
    let entry = at >> 16u;
    if entry < PIECE_QUEUE {
        let marks = select(0u, QUEUED_HIDDEN, hidden) | select(0u, QUEUED_OCCLUSION, piece_occlusion);
        piece_queue[entry] = vec4u(s.index, b | marks, draws_before, bitcast<u32>(fade));
        piece_starts[entry] = at & 0xffffu;
    }
}

/// Tests and places the pieces of the copies that the workgroup's threads queued, with every
/// thread of the workgroup: each takes the next (copy, piece) pairs in turn. A copy's pieces then
/// spread over many threads, where one thread would take a round trip to memory for each piece
/// in turn. Every thread of the workgroup calls it, after its own copy.
fn place_pieces(lane: u32) {
    workgroupBarrier();
    let tally = atomicLoad(&piece_tally);
    let copies = min(tally >> 16u, PIECE_QUEUE);
    let pairs = tally & 0xffffu;
    for (var w = lane; w < pairs; w += WORKGROUP_SIZE) {
        // The queued copy that holds pair w: the last whose first pair is at most w.
        var low = 0u;
        var high = copies;
        while high - low > 1u {
            let middle = (low + high) / 2u;
            if piece_starts[middle] <= w {
                low = middle;
            } else {
                high = middle;
            }
        }
        let queued = piece_queue[low];
        let b = queued.y & (OCCLUDER - 1u);
        let p = (buckets[b].indices & ((1u << PIECE_COUNT_SHIFT) - 1u)) + w - piece_starts[low];
        let s = survivor(queued.x);
        let cone = params.debug.y != 0u && params.levels.y < 0.5 && keeps_angles(s);
        piece_occlusion = (queued.y & QUEUED_OCCLUSION) != 0u;
        if piece_shows(s, p, cone) {
            append_copy(s, p, queued.z, bitcast<f32>(queued.w), (queued.y & QUEUED_HIDDEN) != 0u);
        }
    }
}

/// True when the instance's matrix keeps angles: a turn and the same positive scale on each axis,
/// within SIMILAR_TOLERANCE, so that it turns its pieces' cones as it turns their facings.
fn keeps_angles(s: Survivor) -> bool {
    let c0 = vec3f(s.r0.x, s.r1.x, s.r2.x);
    let c1 = vec3f(s.r0.y, s.r1.y, s.r2.y);
    let c2 = vec3f(s.r0.z, s.r1.z, s.r2.z);
    let lengths = vec3f(length(c0), length(c1), length(c2));
    let least = min(lengths.x, min(lengths.y, lengths.z));
    let square = SIMILAR_TOLERANCE * s.scale * s.scale;
    return least > 0.0
        && s.scale - least <= SIMILAR_TOLERANCE * s.scale
        && abs(dot(c0, c1)) <= square
        && abs(dot(c0, c2)) <= square
        && abs(dot(c1, c2)) <= square
        && dot(cross(c0, c1), c2) > 0.0;
}

/// True when the instance's piece in bucket `p` may draw in the view: its sphere reaches into the
/// frustum, where `cone` allows the cone test some triangle may face the eye, and in the late
/// occlusion phase the pyramid does not hide its sphere. It reads only the words of the piece's
/// record that it needs.
fn piece_shows(s: Survivor, p: u32, cone: bool) -> bool {
    let local = vec4f(buckets[p].center_x, buckets[p].center_y, buckets[p].center_z, 1.0);
    let center = vec3f(dot(s.r0, local), dot(s.r1, local), dot(s.r2, local));
    let radius = buckets[p].radius * s.scale;
    for (var k = 0u; k < 6u; k++) {
        let plane = params.planes[k];
        if dot(plane.xyz, center) + plane.w < -radius {
            return false;
        }
    }
    // A piece's record holds its cone's axis and cutoff where a level's holds its switch value,
    // its links and its bias.
    let cutoff = buckets[p].bias;
    if cone && cutoff < 1.0 {
        let axis = vec3f(buckets[p].value, bitcast<f32>(buckets[p].next), bitcast<f32>(buckets[p].fade));
        let turned = vec3f(dot(s.r0.xyz, axis), dot(s.r1.xyz, axis), dot(s.r2.xyz, axis));
        let reach = length(turned);
        if reach > 0.0
            && dot(center, turned) / reach >= (cutoff + CONE_MARGIN) * length(center) + radius {
            return false;
        }
    }
#ifdef OCCLUSION
    if piece_occlusion && occluded(center, radius) {
        return false;
    }
#endif
    return true;
}

/// Appends an instance in the view to bucket `b`'s slice with the fade value `fade`, and counts it
/// in each of the bucket's draws, which start `draws_before` draws into the indirect draws. A
/// source that `hidden` marks, and every source while the levels debug view draws, carries the
/// level code that the view's shader reads in place of the fade value.
fn append_copy(s: Survivor, b: u32, draws_before: u32, fade: f32, hidden: bool) {
    let bucket = buckets[b];
    let large = large_entry(b);
    let ordered = large.w != 0u;
    let k = s.index - large.y;
    let first = (draws_before + bucket.first_draw) * INDIRECT_WORDS + 1u;
    // A large bucket's table holds the sources that the layout may place in the bucket, so a
    // source past it, which the layout never places there, stays out as a slice's overflow does.
    if ordered && k >= large.z * ORDER_BLOCK {
        atomicAdd(&indirect[arrayLength(&indirect) - 1u], 1u);
        return;
    }
    let slot = atomicAdd(&indirect[first], 1u);
    if slot >= bucket.capacity {
        atomicSub(&indirect[first], 1u);
        // The buffer's last word counts the copies dropped here, for the readback that warns of them.
        atomicAdd(&indirect[arrayLength(&indirect) - 1u], 1u);
        return;
    }
    for (var d = 1u; d < bucket.draws; d++) {
        atomicAdd(&indirect[first + d * INDIRECT_WORDS], 1u);
    }
    var fourth = bitcast<u32>(fade);
    if bucket.indices == 0u && params.debug.x != 0u {
        fourth = level_code(bucket.level, hidden, fade);
    }
    // A large bucket of a view that orders its copies takes the copy's source in its table, and
    // the order pass writes the copy in its place.
    if ordered {
        let block = large.w + (k / ORDER_BLOCK) * ORDER_BLOCK_WORDS;
        atomicAdd(&indirect[block], 1u);
        atomicStore(&indirect[block + 1u + k % ORDER_BLOCK], fourth + 1u);
        return;
    }
    write_copy(s, b, slot, fourth);
}

/// Writes the copy of an instance in the view in place `slot` of bucket `b`'s slice, with the
/// word `fourth`: the fade value's bits, or the level code that the levels debug view reads.
fn write_copy(s: Survivor, b: u32, slot: u32, fourth: u32) {
    let bucket = buckets[b];
    if bucket.indices != 0u {
        visible[bucket.base + slot] = vec4u(s.index, fourth, 0u, 0u);
        return;
    }
    var first_joint = bucket.first_joint;
    if first_joint == PER_SOURCE_JOINT {
        let row = (1u << INDEX_ROW_SHIFT) - 1u;
        first_joint = textureLoad(skin_firsts, vec2u(s.index & row, s.index >> INDEX_ROW_SHIFT), 0).x;
    }
    // A bucket of leaf cards never skins: the copy carries its share of the cards in that word.
    if bucket.card_size > 0.0 {
        first_joint = bitcast<u32>(keep_share(s, b));
    }
    let dst = (bucket.base + slot) * 4u;
    visible[dst] = bitcast<vec4u>(s.r0);
    visible[dst + 1u] = bitcast<vec4u>(s.r1);
    visible[dst + 2u] = bitcast<vec4u>(s.r2);
    visible[dst + 3u] = vec4u(bucket.material, first_joint, s.index, fourth);
}

#ifdef MOTION
/// The width of a grid cell in meters.
const CELL_SIZE: f32 = 1024.0;

/// The last frame's row `k` of instance `i`, moved by whole cells to the cell of `now`, this
/// frame's row, and by the cell's `offset` from the camera.
fn previous_row(i: u32, k: u32, now: vec4f, offset: f32) -> vec4f {
    var row = previous[i * 3u + k];
    row.w += CELL_SIZE * round((now.w - row.w) / CELL_SIZE) + offset;
    return row;
}

/// Culls the motion view: keeps each instance in view that moved since the last frame, or whose
/// bucket moves by itself, with both its matrices.
@compute @workgroup_size(128)
fn main(
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let i = instance_of(group.x, lane);
    if i == NONE {
        return;
    }
    let s = survivor(i);
    if s.bucket == HIDDEN {
        return;
    }
    let level = level_of(s);
    // An instance that hides draws no pixels, so it draws no motion either.
    if level.hidden {
        return;
    }
    let bucket = buckets[level.bucket];
    let now = array<vec4f, 3>(matrices[i * 3u], matrices[i * 3u + 1u], matrices[i * 3u + 2u]);
    let last = array<vec4f, 3>(previous[i * 3u], previous[i * 3u + 1u], previous[i * 3u + 2u]);
    let still = all(now[0] == last[0]) && all(now[1] == last[1]) && all(now[2] == last[2]);
    if still && bucket.indices == 0u {
        return;
    }
    let offset = vec3f(s.r0.w - now[0].w, s.r1.w - now[1].w, s.r2.w - now[2].w);
    let first = bucket.first_draw * INDIRECT_WORDS + 1u;
    let slot = atomicAdd(&indirect[first], 1u);
    if slot >= bucket.capacity {
        atomicSub(&indirect[first], 1u);
        // The buffer's last word counts the copies dropped here, for the readback that warns of them.
        atomicAdd(&indirect[arrayLength(&indirect) - 1u], 1u);
        return;
    }
    for (var d = 1u; d < bucket.draws; d++) {
        atomicAdd(&indirect[first + d * INDIRECT_WORDS], 1u);
    }
    let dst = (bucket.base + slot) * 7u;
    visible[dst] = bitcast<vec4u>(s.r0);
    visible[dst + 1u] = bitcast<vec4u>(s.r1);
    visible[dst + 2u] = bitcast<vec4u>(s.r2);
    // A bucket of skinned copies sends each copy to its own skin in `skin_firsts`. The motion pass
    // reads the first joint from this record, as every other pass does.
    var first_joint = bucket.first_joint;
    if first_joint == PER_SOURCE_JOINT {
        let row = (1u << INDEX_ROW_SHIFT) - 1u;
        first_joint = textureLoad(skin_firsts, vec2u(s.index & row, s.index >> INDEX_ROW_SHIFT), 0).x;
    }
    if bucket.card_size > 0.0 {
        first_joint = bitcast<u32>(keep_share(s, level.bucket));
    }
    visible[dst + 3u] = vec4u(bucket.material, first_joint, s.index, 0u);
    visible[dst + 4u] = bitcast<vec4u>(previous_row(i, 0u, now[0], offset.x));
    visible[dst + 5u] = bitcast<vec4u>(previous_row(i, 1u, now[1], offset.y));
    visible[dst + 6u] = bitcast<vec4u>(previous_row(i, 2u, now[2], offset.z));
}

#else ifndef OCCLUSION
/// Culls once, against the frustum alone, into the first set of indirect draws, or for a camera
/// view that culls in two phases, in a frame that runs no occlusion phases, into its second set.
@compute @workgroup_size(128)
fn main(
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let i = instance_of(group.x, lane);
    if i != NONE {
        let s = survivor(i);
        if s.bucket != HIDDEN {
            append(s, level_of(s), params.occlusion.info.y);
        }
    }
    place_pieces(lane);
}

#else
/// The first occlusion phase: the occluders, the instances in view that may hide others, that drew
/// in the view's last frame, and that look large enough on the screen.
@compute @workgroup_size(128)
fn early(
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let i = instance_of(group.x, lane);
    if i != NONE {
        early_one(i);
    }
    place_pieces(lane);
}

/// The first occlusion phase's test of instance `i`.
fn early_one(i: u32) {
    if atomicLoad(&indirect[params.occlusion.info.z + i]) == 0u {
        return;
    }
    let s = survivor(i);
    if s.bucket == HIDDEN || !s.occluder {
        return;
    }
    let level = level_of(s);
    // A bound that covers fewer pixels than the threshold draws no depth, so it cannot hide others.
    if level.hidden {
        return;
    }
    // A sphere that reaches the camera's plane covers much of the screen.
    let bounds = screen_bounds(s.center, s.bound);
    let span = max(bounds.high.x - bounds.low.x, bounds.high.y - bounds.low.y);
    if bounds.valid && span < f32(params.occlusion.info.w) {
        return;
    }
    atomicAdd(&pyramid[0], 1u);
    append(s, level, 0u);
}

/// The workgroup's counts of the instances in view that would draw and of those that the pyramid
/// hides, which `late` adds to the counts after the history once per workgroup.
var<workgroup> tested_here: atomic<u32>;
var<workgroup> hidden_here: atomic<u32>;

/// The second occlusion phase: tests every instance in view against the depth pyramid, keeps
/// whether it is visible as its history, and appends the visible ones to the second set of draws.
@compute @workgroup_size(128)
fn late(
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let i = instance_of(group.x, lane);
    if i != NONE {
        let s = survivor(i);
        if s.bucket == HIDDEN {
            atomicStore(&indirect[params.occlusion.info.z + i], 0u);
        } else {
            let level = level_of(s);
            // A hidden instance draws nothing, so its history says it did not draw.
            let shown = !level.hidden;
            let seen = shown && !occluded(s.center, s.bound);
            atomicStore(&indirect[params.occlusion.info.z + i], select(0u, 1u, seen));
            if seen {
                piece_occlusion = true;
                append(s, level, params.occlusion.info.y);
            }
            if shown {
                atomicAdd(&tested_here, 1u);
            }
            if shown && !seen {
                atomicAdd(&hidden_here, 1u);
            }
        }
    }
    place_pieces(lane);
    workgroupBarrier();
    if lane == 0u {
        let counts = params.occlusion.info.z + params.instance_count;
        let tested = atomicLoad(&tested_here);
        let hidden = atomicLoad(&hidden_here);
        if tested != 0u {
            atomicAdd(&indirect[counts + TESTED_WORD], tested);
        }
        if hidden != 0u {
            atomicAdd(&indirect[counts + HIDDEN_WORD], hidden);
        }
    }
}

/// The lowest and highest values of `a / b` for `a` from `a0` to `a1` and `b` from `b0` to `b1`,
/// where `b0` is above 0.
fn quotient_bounds(a0: f32, a1: f32, b0: f32, b1: f32) -> vec2f {
    let q = vec4f(a0 / b0, a0 / b1, a1 / b0, a1 / b1);
    return vec2f(min(min(q.x, q.y), min(q.z, q.w)), max(max(q.x, q.y), max(q.z, q.w)));
}

/// The width and height in texels of the pyramid's `level`, and where it starts in the pyramid.
/// Level 0 halves the render size each way, rounding up, and each later level halves the one
/// before it, so level L is the render size over 2^(L + 1), rounded up. The levels follow the
/// word that counts the occluders. The loop runs the same passes in every thread.
fn level_shape(level: u32) -> vec3u {
    let size = vec2u(params.occlusion.size.xy);
    var start = 1u;
    for (var l = 0u; l < MAX_LEVELS; l++) {
        if l < level {
            let below = (size + vec2u((2u << l) - 1u)) >> vec2u(l + 1u);
            start += below.x * below.y;
        }
    }
    return vec3u((size + vec2u((2u << level) - 1u)) >> vec2u(level + 1u), start);
}

/// The farthest depth that the level of `shape` holds over texels `t0` to `t1`, which lie at most
/// one texel apart each way.
fn farthest(shape: vec3u, t0: vec2u, t1: vec2u) -> f32 {
    let row0 = shape.z + t0.y * shape.x;
    let row1 = shape.z + t1.y * shape.x;
    return min(
        min(depth_at(row0 + t0.x), depth_at(row0 + t1.x)),
        min(depth_at(row1 + t0.x), depth_at(row1 + t1.x)),
    );
}

/// A depth that the pyramid holds.
fn depth_at(word: u32) -> f32 {
    return bitcast<f32>(atomicLoad(&pyramid[word]));
}

/// A sphere's bounds on the screen in pixels, rows from the top, inside the render size, and its
/// nearest depth. Not valid for a sphere that reaches the camera's plane, whose bounds are
/// unbounded.
struct ScreenBounds {
    valid: bool,
    low: vec2f,
    high: vec2f,
    nearest: f32,
}

/// The bounds on the screen of the sphere around `center`, relative to the camera, of `radius`.
fn screen_bounds(center: vec3f, radius: f32) -> ScreenBounds {
    var out: ScreenBounds;
    let o = params.occlusion;
    let m = o.view_proj;
    let clip = m * vec4f(center, 1.0);
    // How far each clip coordinate moves over the sphere: the radius times its row's length.
    let reach = radius * vec4f(
        length(vec3f(m[0].x, m[1].x, m[2].x)),
        length(vec3f(m[0].y, m[1].y, m[2].y)),
        length(vec3f(m[0].z, m[1].z, m[2].z)),
        length(vec3f(m[0].w, m[1].w, m[2].w)),
    );
    let w0 = clip.w - reach.w;
    let w1 = clip.w + reach.w;
    out.valid = w0 > 1e-6;
    if !out.valid {
        return out;
    }
    let x = quotient_bounds(clip.x - reach.x, clip.x + reach.x, w0, w1);
    let y = quotient_bounds(clip.y - reach.y, clip.y + reach.y, w0, w1);
    out.nearest = quotient_bounds(clip.z - reach.z, clip.z + reach.z, w0, w1).y;
    let size = o.size.xy;
    out.low = clamp(vec2f(x.x * 0.5 + 0.5, 0.5 - y.y * 0.5) * size, vec2f(0.0), size);
    out.high = clamp(vec2f(x.y * 0.5 + 0.5, 0.5 - y.x * 0.5) * size, vec2f(0.0), size);
    return out;
}

/// True when the sphere around `center`, relative to the camera, of `radius` lies wholly behind
/// the depth that the pyramid holds where it covers the screen. A sphere that reaches the camera's
/// plane or the near plane never hides, and nothing hides in a frame without occluders.
fn occluded(center: vec3f, radius: f32) -> bool {
    let o = params.occlusion;
    if o.info.x == 0u || atomicLoad(&pyramid[0]) == 0u {
        return false;
    }
    let bounds = screen_bounds(center, radius);
    if !bounds.valid || bounds.nearest >= 1.0 {
        return false;
    }
    // A texel of level L is 2^(L + 1) pixels wide: the first level whose texels are at least as
    // wide as the bounds.
    let span = u32(ceil(max(bounds.high.x - bounds.low.x, bounds.high.y - bounds.low.y)));
    var level = 0u;
    if span > 2u {
        level = u32(firstLeadingBit(span - 1u));
    }
    level = min(level, o.info.x - 1u);
    let shape = level_shape(level);
    let texel = f32(2u << level);
    let last = shape.xy - vec2u(1u);
    let t0 = min(vec2u(bounds.low / texel), last);
    let t1 = min(min(vec2u(bounds.high / texel), last), t0 + vec2u(1u));
    return bounds.nearest < farthest(shape, t0, t1);
}
#endif

/// Copies of one bucket's slice that one workgroup puts in order: the workgroup holds their keys.
/// The software GPU builds the pass in a time that grows with the workgroup's memory, so the tile
/// stays small, and a larger bucket goes through its table.
const ORDER_TILE: u32 = 256u;
/// Copies of the tile that each thread of the order pass moves.
const ORDER_PER_THREAD: u32 = ORDER_TILE / WORKGROUP_SIZE;
/// A key past every copy's, which the tile's unused entries hold so that they sort last.
const ORDER_PAST: vec2u = vec2u(0xffffffffu, 0xffffffffu);
/// Each entry's key, its source and the word after it that breaks ties, each in an array of its
/// own, which the software GPU builds faster than one array of pairs, and the slot it came from.
var<workgroup> order_sources: array<u32, ORDER_TILE>;
var<workgroup> order_ties: array<u32, ORDER_TILE>;
var<workgroup> order_slots: array<u32, ORDER_TILE>;
/// The copies that the workgroup's bucket holds, which every thread then reads as one value.
var<workgroup> order_count: u32;

/// Vector words of one copy of the build's compacted instances, and the word that holds its ids.
const ORDER_STRIDE: u32 = 4u;
const ORDER_IDS: u32 = 3u;

/// True when key `a` sorts before key `b`: by source, then by the word after it.
fn order_before(a: vec2u, b: vec2u) -> bool {
    return a.x < b.x || (a.x == b.x && a.y < b.y);
}

/// Puts each bucket's slice of the compacted instances in the order of its copies' sources, so a
/// draw takes its instances in the same order in every frame and every run, whatever order the
/// culling's threads appended them in. One workgroup orders one bucket. The rasterizer may pack
/// the fragments of neighboring triangles into one 2x2 group, and does so in the order the
/// instances arrive, so the order moves the derivatives, and with them the mip levels that a
/// texture read picks.
@compute @workgroup_size(128)
fn order_copies(
    @builtin(workgroup_id) group: vec3u,
    @builtin(num_workgroups) dispatched: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let layers = dispatched.z;
    let bucket = buckets[group.x];
    if (bucket.indices & PIECED) != 0u {
        return;
    }
    // A dispatch two deep orders the early phase's first set of draws, in the workgroups of the
    // second layer, and leaves the first layer idle.
    let draws_before = select(params.occlusion.info.y, 0u, layers == 2u);
    if layers == 2u && group.z == 0u {
        return;
    }
    let indexed = bucket.indices != 0u;
    // One thread reads the count of copies, which every thread then shares: the GPU writes it, so
    // a branch on each thread's own read would not be uniform. A large bucket counts as empty here,
    // as its copies wait in its table for the passes that place them.
    if lane == 0u {
        var copies = 0u;
        if large_entry(group.x).w == 0u {
            let first = (draws_before + bucket.first_draw) * INDIRECT_WORDS + 1u;
            copies = min(atomicLoad(&indirect[first]), bucket.capacity);
        }
        order_count = copies;
    }
    let count = workgroupUniformLoad(&order_count);
    if count < 2u || count > ORDER_TILE {
        return;
    }
    var size = 2u;
    while size < count {
        size *= 2u;
    }
    for (var k = 0u; k < ORDER_PER_THREAD; k++) {
        let at = lane + k * WORKGROUP_SIZE;
        if at < size {
            var key = ORDER_PAST;
            if at < count {
                if indexed {
                    key = visible[bucket.base + at].xy;
                } else {
                    key = visible[(bucket.base + at) * ORDER_STRIDE + ORDER_IDS].zw;
                }
            }
            order_sources[at] = key.x;
            order_ties[at] = key.y;
            order_slots[at] = at;
        }
    }
    workgroupBarrier();
    // A bitonic sort of the tile's keys: each step compares and swaps pairs `step` apart, in runs
    // of `run` that sort up or down by turns.
    for (var run = 2u; run <= size; run *= 2u) {
        for (var step = run / 2u; step > 0u; step /= 2u) {
            for (var pair = lane; pair < size / 2u; pair += WORKGROUP_SIZE) {
                let low = (pair / step) * step * 2u + pair % step;
                let high = low + step;
                let up = (low & run) == 0u;
                let a = vec2u(order_sources[low], order_ties[low]);
                let b = vec2u(order_sources[high], order_ties[high]);
                if order_before(b, a) == up {
                    order_sources[low] = b.x;
                    order_ties[low] = b.y;
                    order_sources[high] = a.x;
                    order_ties[high] = a.y;
                    let slot = order_slots[low];
                    order_slots[low] = order_slots[high];
                    order_slots[high] = slot;
                }
            }
            workgroupBarrier();
        }
    }
    // Every thread reads the copies it moves before any thread writes one, so no copy is written
    // over before it is read.
    var held: array<array<vec4u, ORDER_STRIDE>, ORDER_PER_THREAD>;
    for (var k = 0u; k < ORDER_PER_THREAD; k++) {
        let at = lane + k * WORKGROUP_SIZE;
        if at < count {
            let source_slot = order_slots[at];
            if indexed {
                held[k][0] = visible[bucket.base + source_slot];
            } else {
                for (var w = 0u; w < ORDER_STRIDE; w++) {
                    held[k][w] = visible[(bucket.base + source_slot) * ORDER_STRIDE + w];
                }
            }
        }
    }
    storageBarrier();
    workgroupBarrier();
    for (var k = 0u; k < ORDER_PER_THREAD; k++) {
        let at = lane + k * WORKGROUP_SIZE;
        if at < count && order_slots[at] != at {
            if indexed {
                visible[bucket.base + at] = held[k][0];
            } else {
                for (var w = 0u; w < ORDER_STRIDE; w++) {
                    visible[(bucket.base + at) * ORDER_STRIDE + w] = held[k][w];
                }
            }
        }
    }
}

/// Sources that one block of a large bucket's table stands for: one workgroup places a block.
const ORDER_BLOCK: u32 = ORDER_TILE;
/// Words of one block of a table: the copies that the block holds, then a word for each source,
/// 0 for a source without a copy, or the copy's last word plus one.
const ORDER_BLOCK_WORDS: u32 = ORDER_BLOCK + 1u;
/// Each thread's sum, which the workgroup turns into the sums of every thread before it and its own.
var<workgroup> order_sums: array<u32, WORKGROUP_SIZE>;

/// Turns each thread's value `own` in `order_sums` into the sum of its own and every value before
/// it, in the order of the threads.
fn order_scan(lane: u32, own: u32) {
    order_sums[lane] = own;
    workgroupBarrier();
    for (var d = 1u; d < WORKGROUP_SIZE; d *= 2u) {
        var before = 0u;
        if lane >= d {
            before = order_sums[lane - d];
        }
        workgroupBarrier();
        order_sums[lane] += before;
        workgroupBarrier();
    }
}

/// The entry of the large bucket at place `k` in the view's list (see `large_entry`).
fn list_entry(k: u32) -> vec4u {
    let at = params.order_list + 2u + atomicLoad(&indirect[params.order_list]) + 4u * k;
    let words = vec4u(
        atomicLoad(&indirect[at]),
        atomicLoad(&indirect[at + 1u]),
        atomicLoad(&indirect[at + 2u]),
        atomicLoad(&indirect[at + 3u]),
    );
    return vec4u(words.xyz, params.order_list + words.w);
}

/// The entry of bucket `b` in the view's list of large buckets: the bucket, the source that its
/// table's first word stands for, the table's blocks, and the word where the table starts; or
/// zeros for a bucket that is not large, or in a view that keeps no list. The list starts with
/// the layout's count of buckets and the count of large ones, then a word for each bucket, its
/// place in the list plus one or 0, then four words for each large bucket, and then their tables.
fn large_entry(b: u32) -> vec4u {
    if params.order_list == 0u {
        return vec4u(0u);
    }
    let place = atomicLoad(&indirect[params.order_list + 2u + b]);
    if place == 0u {
        return vec4u(0u);
    }
    return list_entry(place - 1u);
}

/// Turns the count of copies in each block of a large bucket's table into the count in every block
/// before it, where the block's copies start in the bucket's slice. One workgroup takes one bucket
/// of the view's list.
@compute @workgroup_size(128)
fn order_prefix(
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let large = list_entry(group.x);
    // One thread reads the table's blocks, which every thread then shares: the GPU writes the
    // list, so a loop bound read by each thread would not be uniform.
    if lane == 0u {
        order_count = large.z;
    }
    let blocks = workgroupUniformLoad(&order_count);
    let table = large.w;
    let per = (blocks + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
    var own = 0u;
    for (var k = 0u; k < per; k++) {
        let block = lane * per + k;
        if block < blocks {
            own += atomicLoad(&indirect[table + block * ORDER_BLOCK_WORDS]);
        }
    }
    order_scan(lane, own);
    var running = order_sums[lane] - own;
    for (var k = 0u; k < per; k++) {
        let block = lane * per + k;
        if block < blocks {
            let at = table + block * ORDER_BLOCK_WORDS;
            let copies = atomicLoad(&indirect[at]);
            atomicStore(&indirect[at], running);
            running += copies;
        }
    }
}

/// Writes the copies of one block of a large bucket's table in the bucket's slice, in the order of
/// their sources: each copy goes after the copies of the blocks before its own and of the sources
/// before its own in the block. The copy is made again from its source, as the culling would make
/// it, with the last word that the table holds. A large slice would take more copies than one
/// workgroup orders in place, so its copies take no slice of their own while they wait. Each
/// workgroup then clears its block, so the table is clear for the next culling.
@compute @workgroup_size(128)
fn order_place(
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let large = list_entry(group.x);
    // One thread reads the table's blocks, which every thread then shares, as in `order_prefix`.
    if lane == 0u {
        order_count = large.z;
    }
    if group.y >= workgroupUniformLoad(&order_count) {
        return;
    }
    let b = large.x;
    let at = large.w + group.y * ORDER_BLOCK_WORDS;
    let first = at + 1u + lane * ORDER_PER_THREAD;
    var words: array<u32, ORDER_PER_THREAD>;
    var held = 0u;
    for (var k = 0u; k < ORDER_PER_THREAD; k++) {
        words[k] = atomicLoad(&indirect[first + k]);
        held += u32(words[k] != 0u);
    }
    let start = atomicLoad(&indirect[at]);
    order_scan(lane, held);
    var slot = start + order_sums[lane] - held;
    let source = large.y + group.y * ORDER_BLOCK + lane * ORDER_PER_THREAD;
    for (var k = 0u; k < ORDER_PER_THREAD; k++) {
        if words[k] != 0u {
            write_copy(survivor(source + k), b, slot, words[k] - 1u);
            atomicStore(&indirect[first + k], 0u);
            slot++;
        }
    }
    workgroupBarrier();
    if lane == 0u {
        atomicStore(&indirect[at], 0u);
    }
}
