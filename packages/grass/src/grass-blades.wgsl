// The blade list that the grass draws and its near shadows read: one dispatch builds the rows of
// a preset's tufts into the draw's instance buffer and writes the count that the engine copies
// into the main view's indirect entry and every drawn shadow view's. The tuft data comes in a
// texture of its own, so the hill's placement stays the CPU's integer hash and both GPU paths
// place the same tufts.
//
// The pass culls by view, thins by distance and leaves out the tufts too small to see. A tuft
// whose 4 meter tile lies outside the camera's frustum is not listed, and a far tuft takes a share
// of the draws from its root's hash, the same share that widens its blades in the draw shader. So
// the camera's view and the far ground cost less, and the drawn hill looks as it does on WebGL2,
// where the vertex shader collapses the tufts that the share leaves out.
//
// One workgroup builds the whole list, so it can zero the count and add to it without a race, and
// the loop covers a hill of any size.

#import null3d::noise::{pcg}

struct ComputeBlock {
    size: vec4f,
    // w: the rows of the picture that the levels of detail count.
    clock: vec4f,
    inverseProjection: mat4x4f,
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    u7: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var<storage, read_write> counts: atomic<u32>;
@group(0) @binding(2) var<storage, read_write> instances: array<vec4f>;
@group(1) @binding(0) var tufts: texture_2d_array<f32>;

/// The invocations of the pass's one workgroup, which the loop strides by.
const WORKGROUP: u32 = 128u;
/// The vectors of one instance's row: its three matrix rows, then its ids.
const ROW_VECTORS: u32 = 4u;
/// The texels that hold one tuft in the tuft data.
const TUFT_TEXELS: u32 = 3u;
/// The side of a square of ground that the view cull tests as one tile, in meters.
const TILE: f32 = 4.0;
/// The radius about a tile's middle that covers the tile's ground and every tuft on it, in meters:
/// half the tile's diagonal and a tuft's reach.
const TILE_RADIUS: f32 = 4.2;

// <tuft-density>
/// The share of a tuft that the far ground draws, from all of it near the camera to this share far
/// from it, and the distances where the share falls. A tuft's place keeps one share, and its
/// blades widen toward the inverse, up to a limit by their distance, which keeps most of the
/// ground's cover.
const DENSITY_FAR: f32 = 0.25;
const DENSITY_START: f32 = 10.0;
const DENSITY_END: f32 = 25.59;

/// A value from 0 up to 1 from a tuft's root place, the same on every device.
fn tuft_hash(place: vec3f) -> f32 {
    let x = bitcast<u32>(i32(round(place.x * 8.0)));
    let z = bitcast<u32>(i32(round(place.z * 8.0)));
    return f32(pcg(x ^ pcg(z ^ 0x9e3779b9u))) / 4294967295.0;
}

/// The share of the tufts that draw at a root's place: all of them near the camera, and the far
/// share at the fade's end.
fn tuft_density(place: vec3f, eye: vec3f) -> f32 {
    return mix(1.0, DENSITY_FAR, smoothstep(DENSITY_START, DENSITY_END, length(place - eye)));
}

/// True when a tuft at `place` draws, from its hash against the share at its distance.
fn tuft_kept(place: vec3f, eye: vec3f) -> bool {
    return tuft_hash(place) < tuft_density(place, eye);
}

/// The height of a tuft's tall blades at a size and a clump height of 1, in meters.
const TUFT_GROWN: f32 = 0.45;
/// The height of a tuft in the picture, in pixels, at which it begins to shrink and at which it is
/// gone. A shadow map counts its own texels in the same way.
const PIXELS_WHOLE: f32 = 2.0;
const PIXELS_GONE: f32 = 1.0;
/// The share of a distance limit past which the tufts begin to shrink.
const LIMIT_FADE: f32 = 0.8;
/// The part of the fade that one tuft takes to shrink, so the tufts do not go all at once.
const SHRINK: f32 = 0.3;

/// How much of the grass stands for its height in the picture, from 0 to 1. `tall` is the tuft's
/// height scale, `depth` its distance along the view, and `scale` the pixels that one meter spans
/// at a depth of 1.
fn share_by_size(tall: f32, depth: f32, scale: f32) -> f32 {
    return smoothstep(PIXELS_GONE, PIXELS_WHOLE, TUFT_GROWN * tall * scale / max(depth, 1e-3));
}

/// How much of the grass stands inside a distance limit in meters, from 0 to 1. A limit of 0 is
/// none.
fn share_by_limit(away: f32, limit: f32) -> f32 {
    return 1.0 - select(0.0, smoothstep(limit * LIMIT_FADE, limit, away), limit > 0.0);
}

/// The height that a tuft keeps, from 0 to 1, where `share` of the grass stands. The tufts of high
/// hash shrink into the ground first, one after another. `density` is the share of the tufts that
/// draw at the place.
fn tuft_height_kept(place: vec3f, density: f32, share: f32) -> f32 {
    return saturate((share * (1.0 + SHRINK) - tuft_hash(place) / density) / SHRINK);
}
// </tuft-density>

/// The texel of the tuft data's `index`-th texel, with `columns` texels across.
fn tuft_texel(index: u32, columns: u32) -> vec2i {
    return vec2i(i32(index % columns), i32(index / columns));
}

/// True when the tile about `place` is in the camera's frustum: its near and far planes, and its
/// four sides through the camera's basis and its lens. `lens` holds the half angle's tangent, the
/// view's aspect, the near distance and the far distance. `view_middle` is where the middle of a
/// shifted view lies across and up, per unit along the view.
fn tile_in_view(
    place: vec3f,
    eye: vec3f,
    right: vec3f,
    up: vec3f,
    forward: vec3f,
    lens: vec4f,
    view_middle: vec2f,
) -> bool {
    let middle = vec3f(
        floor(place.x / TILE) * TILE + TILE * 0.5,
        place.y,
        floor(place.z / TILE) * TILE + TILE * 0.5,
    );
    let relative = middle - eye;
    let depth = dot(relative, forward);
    if (depth + TILE_RADIUS < lens.z || depth - TILE_RADIUS > lens.w) {
        return false;
    }
    let across = abs(dot(relative, right) - depth * view_middle.x) - depth * lens.x * lens.y;
    let above = abs(dot(relative, up) - depth * view_middle.y) - depth * lens.x;
    // A side of the view slants, so the radius measured level with it is longer.
    let sides = lens.x * lens.y + abs(view_middle.x);
    let ends = lens.x + abs(view_middle.y);
    return across <= TILE_RADIUS * sqrt(1.0 + sides * sides)
        && above <= TILE_RADIUS * sqrt(1.0 + ends * ends);
}

@compute @workgroup_size(128)
fn main(@builtin(local_invocation_index) lane: u32) {
    // The pass's values: the camera's place and the flag that turns the cull on, the camera's
    // right, up and forward with its lens, then the tufts that the preset draws, the draw
    // material's id and the data texture's width in texels, then the middle of a shifted view and
    // the distance limit.
    let eye = block.u0.xyz;
    let culling = block.u0.w > 0.5;
    let right = block.u1.xyz;
    let up = block.u2.xyz;
    let forward = block.u3.xyz;
    // The camera's half angle's tangent, the view's aspect, and its near and far distances, then
    // the middle of a shifted view.
    let lens = vec4f(block.u1.w, block.u2.w, block.u3.w, block.u4.w);
    let view_middle = block.u5.xy;
    let limit = block.u5.z;
    let capacity = u32(block.u4.x);
    let material = u32(block.u4.y);
    let columns = u32(block.u4.z);
    // Textures of one size share a texture array, so the tuft data can lie in any layer of it. The
    // engine writes that layer in the block's last value, and -1 while the data is not on the GPU.
    let layer = i32(block.u7.w);
    if (lane == 0u) {
        atomicStore(&counts, 0u);
    }
    workgroupBarrier();
    if (layer < 0) {
        return;
    }
    for (var k = lane; k < capacity; k += WORKGROUP) {
        // The first texel holds the place rounded to whole meters and the turn; the second holds
        // the rest of the place, which keeps a half float under a millimetre, and the size.
        let first = k * TUFT_TEXELS;
        let coarse = textureLoad(tufts, tuft_texel(first, columns), layer, 0);
        let fine = textureLoad(tufts, tuft_texel(first + 1u, columns), layer, 0);
        let x = coarse.x + fine.x;
        let y = coarse.y + fine.y;
        let z = coarse.z + fine.z;
        let root = vec3f(x, y, z);
        // A far tuft draws only its share, and a tile outside the camera's view draws nothing.
        if (culling
            && !(tuft_kept(root, eye) && tile_in_view(root, eye, right, up, forward, lens, view_middle))) {
            continue;
        }
        let turn = coarse.w;
        let size = fine.w;
        let c = cos(turn) * size;
        let s = sin(turn) * size;
        // The third texel holds the clump's height and lean. The lean turns the tuft's up
        // direction to the one that it names, by the shortest way.
        let clump = textureLoad(tufts, tuft_texel(first + 2u, columns), layer, 0);
        let tall = size * clump.x;
        // A tuft that the distance has shrunk to nothing takes no row, so it costs no vertex.
        if (culling) {
            let depth = dot(root - eye, forward);
            let share = share_by_limit(length(root - eye), limit)
                * share_by_size(tall, depth, block.clock.w * 0.5 / lens.x);
            if (tuft_height_kept(root, tuft_density(root, eye), share) <= 0.0) {
                continue;
            }
        }
        let lean = clump.yz;
        let up_y = sqrt(1.0 - dot(lean, lean));
        let bend = lean / (1.0 + up_y);
        let side_x = vec3f(1.0 - lean.x * bend.x, lean.x, -lean.x * bend.y);
        let side_z = vec3f(-lean.x * bend.y, lean.y, 1.0 - lean.y * bend.y);
        // A slot that only this lane can take, so the list is one row for each drawn tuft.
        let at = atomicAdd(&counts, 1u) * ROW_VECTORS;
        // The engine's instance row: the world matrix's three rows, with the tuft's turn, size and
        // lean, then the ids. The first id is the material that the vertex shader reads.
        instances[at] = vec4f(side_x.x * c - side_x.z * s, side_x.y * tall, side_x.x * s + side_x.z * c, x);
        instances[at + 1u] = vec4f(lean.y * s - lean.x * c, up_y * tall, -lean.x * s - lean.y * c, y);
        instances[at + 2u] = vec4f(side_z.x * c - side_z.z * s, side_z.y * tall, side_z.x * s + side_z.z * c, z);
        instances[at + 3u] = vec4f(bitcast<f32>(material), 0.0, 0.0, 0.0);
    }
}
