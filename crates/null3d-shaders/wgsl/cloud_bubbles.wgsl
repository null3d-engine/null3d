// The shapes of the layered clouds' towers: a few heaps of bubbles, drawn once into the slices of a
// texture. A texel holds the distance from its place to the bubbles, in radii of the tower, below 0
// inside them.
//
// A tower is a column of large balls that widens from its head down. Smaller balls grow out of each
// one, and smaller ones again out of those. They meet in creases, as the heads of a cumulus do. Each
// small ball swells, rises and shrinks on a beat of its own. The four channels hold four moments of
// that beat, so a tower that reads between them boils, and no frame has to draw the bubbles again.
#import null3d::cloud_store::{BUBBLE_TILE, BUBBLE_COLUMNS, BUBBLE_SLICES, BUBBLE_KINDS}
#import null3d::cloud_store::{BUBBLE_SIDE, BUBBLE_OVER, BUBBLE_UNDER}
#import null3d::fullscreen::{triangle}
#import null3d::noise::{pcg3d, to_unit}

const PI: f32 = 3.14159265;

/// How many large balls a tower stacks, how many balls grow out of each, and out of each of those.
const TRUNK: u32 = 9u;
const HEADS: u32 = 14u;
const BUDS: u32 = 6u;

/// The place of the tower's first large ball under its head, and the way down to each next one.
const HEAD_DEPTH: f32 = 0.55;
const TRUNK_STEP: f32 = 0.3;

/// How softly the balls of each size join.
const TRUNK_JOIN: f32 = 0.06;
const HEAD_JOIN: f32 = 0.03;
const BUD_JOIN: f32 = 0.02;
/// The same for a ball that a point stands far from.
const FAR_JOIN: f32 = 0.04;

/// The distance to two shapes whose crease is rounded over `soft`, at each moment.
fn joined(a: vec4f, b: vec4f, soft: vec4f) -> vec4f {
    let near = max(soft - abs(a - b), vec4f(0.0)) / soft;
    return min(a, b) - near * near * soft * 0.25;
}

/// The size of a ball `beat` of the way through its beat, against its largest.
fn swell(beat: vec4f) -> vec4f {
    return sqrt(sin(PI * beat));
}

/// A unit direction from two random numbers, more often upward than downward, as warm air rises.
fn outward(random: vec3u) -> vec3f {
    let up = to_unit(random.x) * 1.5 - 0.5;
    let turn = 2.0 * PI * to_unit(random.y);
    let flat = sqrt(max(1.0 - up * up, 0.0));
    return vec3f(cos(turn) * flat, up, sin(turn) * flat);
}

/// The distance from `p` to the tower of kind `kind`, at each quarter of the bubbles' beat. A ball that
/// `p` stands far from counts by the space that its smaller balls stay in.
fn bubbles_at(p: vec3f, kind: u32) -> vec4f {
    let phase = vec4f(0.0, 0.25, 0.5, 0.75);
    var tower = vec4f(9.0);
    for (var k = 0u; k < TRUNK; k++) {
        let random = pcg3d(vec3u(k, kind, 77u));
        let more = pcg3d(random);
        let size = min(0.36 + 0.07 * f32(k), 0.62) * (0.75 + 0.4 * to_unit(more.x));
        let turn = 2.0 * PI * (to_unit(random.x) + f32(k) * 0.38);
        let aside = min(0.1 + 0.16 * f32(k), 0.5) * (0.5 + 0.5 * to_unit(random.y));
        let deep = HEAD_DEPTH + f32(k) * TRUNK_STEP;
        let q = p - vec3f(cos(turn) * aside, -deep, sin(turn) * aside);
        let off = length(q);
        if off > size * 1.9 + 0.3 {
            tower = min(tower, vec4f(off - size * 1.75));
            continue;
        }
        var ball = vec4f(off - size * 0.92);
        for (var j = 0u; j < HEADS; j++) {
            // A head rises out of its ball along one line, so a few products give its distance at
            // every moment.
            let head_random = pcg3d(vec3u(k * 16u + j, kind, 131u));
            let head_more = pcg3d(head_random);
            let way = outward(head_random);
            let beat = fract(phase + to_unit(head_more.x));
            let radius = size * (0.3 + 0.28 * to_unit(head_more.y)) * swell(beat);
            let rise = size * (0.62 + 0.35 * beat);
            let along = dot(q, way);
            let away_squared = max(off * off - 2.0 * rise * along + rise * rise, vec4f(0.0));
            let away = sqrt(away_squared);
            let far = away > radius * 1.8 + 0.2;
            var heap = away - radius * 0.93;
            for (var i = 0u; i < BUDS && !all(far); i++) {
                let bud_random = pcg3d(vec3u(k * 16u + j, i + 8u * kind, 977u));
                let bud_more = pcg3d(bud_random);
                let bud_way = outward(bud_random);
                let beats = fract(phase * 2.0 + to_unit(bud_more.x));
                let small = radius * (0.32 + 0.2 * to_unit(bud_more.y)) * swell(beats);
                let out = radius * (0.7 + 0.25 * beats);
                let beside = dot(q, bud_way) - rise * dot(way, bud_way);
                let to_bud = sqrt(max(away_squared - 2.0 * out * beside + out * out, vec4f(0.0)));
                heap = joined(heap, to_bud - small, vec4f(BUD_JOIN));
            }
            let soft = select(vec4f(HEAD_JOIN), vec4f(FAR_JOIN), far);
            ball = joined(ball, select(heap, away - radius * 1.6, far), soft);
        }
        tower = joined(tower, ball, vec4f(TRUNK_JOIN));
    }
    return tower;
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let tile = floor(position.xy / BUBBLE_TILE);
    let index = tile.y * BUBBLE_COLUMNS + tile.x;
    let kind = floor(index / BUBBLE_SLICES);
    if tile.x >= BUBBLE_COLUMNS || kind >= BUBBLE_KINDS {
        return vec4f(0.0);
    }
    // The first and the last texel of a tile stand on the sides of the space.
    let side = (position.xy - tile * BUBBLE_TILE - 0.5) / (BUBBLE_TILE - 1.0) * 2.0 - 1.0;
    let deep = (index - kind * BUBBLE_SLICES) / (BUBBLE_SLICES - 1.0);
    let height = mix(BUBBLE_OVER, -BUBBLE_UNDER, deep);
    let p = vec3f(side.x * BUBBLE_SIDE, height, side.y * BUBBLE_SIDE);
    return bubbles_at(p, u32(kind));
}
