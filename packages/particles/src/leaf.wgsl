// The look of a settling leaf, drawn by rule from the leaf's texture coordinates and its age, with no
// picture: ribs and side veins, a color that runs from the veins to the withered tips, dark spots,
// and the light that shines through the leaf in its own color. The coordinates run across the leaf
// and from its tip to its stem. The alpha of the leaf's color holds its age, from 0 for the freshest
// to 1 for the driest, and also seeds the leaf's own pattern.

#import null3d::color::{luminance}

struct Uniforms {
    // Where the ribs meet, as the distance down the coordinates from the tip.
    joint: f32,
    // How strongly the veins show, from 0 to 1.
    veins: f32,
    // The ends of the two ribs beside the middle one, each across from the middle and down from the
    // tip. An end at the tip adds no rib.
    lobes: vec4f,
    // The distance from a rib, in the coordinates, that is halfway to the next one or to the edge.
    halfway: f32,
    // The color of the undersides, and 1 where the page gives one.
    under: vec3f,
    painted: f32,
    // How much the wind shakes the leaves, from 0 to 1, in the first place of a vector so that a
    // frame gives it as a list, which passes no fraction across a call.
    trembles: vec4f,
}

/// Half the width of a rib at the joint and of a side vein, as shares of the coordinates.
const RIB: f32 = 0.013;
const VEIN: f32 = 0.0045;
/// The distance between two side veins along their rib, and how far each runs along the rib for
/// each step away from it.
const SPACING: f32 = 0.085;
const SLANT: f32 = 0.8;
/// How strongly a side vein shows beside a rib.
const VEIN_SHARE: f32 = 0.6;
/// The light that the blade keeps halfway between two ribs.
const BETWEEN: f32 = 0.72;
/// How much brighter than its lit face a leaf glows with the light that shines through it.
const GLOW: f32 = 1.4;
/// The colors of a withered blade and of the last green beside the veins, in linear light.
const WITHERED: vec3f = vec3f(0.17, 0.095, 0.038);
const LAST_GREEN: vec3f = vec3f(0.62, 0.66, 0.12);
/// The steps of a leaf's age, as the module that moves the leaves rounds it.
const AGES: f32 = 4095.0;
/// How much of its color a leaf keeps beside its own gray.
const SATURATION: f32 = 0.8;
/// How many patches of color and of fine grain cross a leaf, and how many places for a spot.
const PATCHES: f32 = 5.0;
const GRAIN: f32 = 26.0;
const SPOTS: f32 = 17.0;
/// The share of the leaves that have spots.
const SPOTTED: f32 = 0.3;
/// What an underside keeps of its own color beside a tan as bright as it, and how much paler it is
/// than the upper side. The tan holds little blue, or the light of the sky would turn it gray.
const DULL: f32 = 0.88;
const PALER: f32 = 1.3;
const TAN: vec3f = vec3f(1.45, 0.94, 0.3);
/// How high a leaf's edge goes as it trembles, as a share of its own height, and how fast, in
/// radians a second: the least, and what differs from leaf to leaf.
const TREMBLE: f32 = 0.7;
const PACE: vec2f = vec2f(14.0, 9.0);

/// How much of a pixel a line covers, for a line of half the width `width` at the distance `away`
/// from the pixel's middle. `grain` is the pixel's width. A line thinner than a pixel fades by as
/// much, so far leaves do not shimmer.
fn line_cover(away: f32, width: f32, grain: f32) -> f32 {
    let wide = max(width, 0.5 * grain);
    return saturate(0.5 + (wide - away) / max(grain, width)) * width / wide;
}

/// Three numbers from 0 to 1 that look random, for a cell of the pattern of the leaf `seed`.
fn chances(cell: vec2f, seed: u32) -> vec3f {
    let at = vec2u(vec2i(cell) + vec2i(64));
    var v = vec3u(at.x, at.y, seed) * 1664525u + vec3u(1013904223u);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16u);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8u)) / 16777216.0;
}

/// Soft patches from 0 to 1 over the leaf.
fn patches(at: vec2f, seed: u32) -> f32 {
    let cell = floor(at);
    let inside = smoothstep(vec2f(0.0), vec2f(1.0), at - cell);
    let top = mix(chances(cell, seed).x, chances(cell + vec2f(1.0, 0.0), seed).x, inside.x);
    let low = mix(
        chances(cell + vec2f(0.0, 1.0), seed).x,
        chances(cell + vec2f(1.0, 1.0), seed).x,
        inside.x,
    );
    return mix(top, low, inside.y);
}

/// How dark a spot lies on a place, for a leaf that has them in the share `share` of its cells.
/// `rough` bends the spot's edge, so that no spot is round. Small spots are the most common.
fn spot(at: vec2f, share: f32, rough: f32, seed: u32, grain: f32) -> f32 {
    let cell = floor(at);
    let chance = chances(cell, seed + 7u);
    if (chance.z > share) {
        return 0.0;
    }
    // A spot stays inside its cell, so no other cell needs a look.
    let pick = chance.z / share;
    let size = 0.1 + 0.2 * pick * pick * pick;
    let offset = at - cell - mix(vec2f(1.6 * size), vec2f(1.0 - 1.6 * size), chance.xy);
    let away = length(offset * vec2f(1.0, 0.85 + 0.5 * chance.x)) * (1.0 + 0.5 * rough);
    let fade = size / max(size, grain);
    return (0.4 + 0.6 * chance.y) * fade * fade * (1.0 - smoothstep(0.0, size + grain, away));
}

/// A lying leaf trembles in the wind: one end of it lifts and falls back, each leaf at a pace of its
/// own. A dry leaf, which is the tallest, moves the most.
fn vertexOffset(input: VertexInput) -> vec3f {
    let own = fract(f32(input.instance) * 0.618034);
    let phase = frame.time * (PACE.x + PACE.y * own) + own * 40.0;
    let shake = (0.5 + 0.5 * sin(phase)) * (0.5 + 0.5 * sin(phase * 0.23 + 2.0));
    let lifts = max(0.0, dot(input.position.xz, vec2f(cos(own * 50.0), sin(own * 50.0))));
    return vec3f(0.0, material.trembles.x * TREMBLE * shake * lifts, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let grain = max(length(dpdx(input.uv)), length(dpdy(input.uv)));
    let age = saturate(input.vertexColor.a);
    // The age is a whole count of steps, which stays the same count all over the leaf.
    let seed = u32(round(age * AGES)) + 1u;
    s.alpha = 1.0;

    // Both halves of the leaf are alike. Each place belongs to the rib that points closest to it.
    let place = vec2f(abs(input.uv.x - 0.5), input.uv.y - material.joint);
    let joint = vec2f(0.0, material.joint);
    let ribs = array<vec2f, 3>(-joint, material.lobes.xy - joint, material.lobes.zw - joint);
    var along = -1.0;
    var across = 0.0;
    var reach = 0.0;
    for (var k = 0; k < 3; k++) {
        let rib = ribs[k];
        let size = length(rib);
        let ahead = dot(place, rib) / size;
        if (ahead > along) {
            along = ahead;
            across = abs(place.x * rib.y - place.y * rib.x) / size;
            reach = saturate(ahead / size);
        }
    }

    let rib = line_cover(across, RIB * (1.0 - 0.75 * reach), grain);
    let turn = (along - across * SLANT) / SPACING;
    let beside = abs(fract(turn) - 0.5) * SPACING / length(vec2f(1.0, SLANT));
    let vein = material.veins * max(rib, VEIN_SHARE * line_cover(beside, VEIN, grain));
    let blade = mix(1.0, BETWEEN, material.veins * smoothstep(0.0, material.halfway, across));

    // A leaf withers from its tips and edges toward its veins, in patches, and further with its age.
    // A far leaf's shape also fills the gaps between the lobes, which wither no more than an edge.
    let patchy = patches(input.uv * PATCHES, seed) - 0.5;
    let rim = min(max(reach, across / material.halfway), 1.0);
    let front = mix(1.1, 0.35, age);
    let withered = 0.85 * smoothstep(front - 0.3, front + 0.3, rim + 0.55 * patchy);
    var color = mix(vec3f(luminance(s.baseColor)), s.baseColor, SATURATION);
    let bright = max(color.r, max(color.g, color.b));
    let green = 0.55 * (1.0 - age) * (1.0 - smoothstep(0.0, 0.6 * material.halfway, across + 0.6 * material.halfway * patchy));
    color = mix(color, bright * LAST_GREEN, green);
    color = mix(color, WITHERED * (1.0 + 0.7 * patchy), withered);
    // The fine grain fades out before it gets smaller than a pixel.
    let fine = (patches(input.uv * GRAIN, seed + 3u) - 0.5) * saturate(1.5 - 2.0 * grain * GRAIN);
    color *= 1.0 + 0.4 * fine;
    if (chances(vec2f(0.0), seed + 11u).x < SPOTTED) {
        color *= 1.0 - 0.7 * spot(input.uv * SPOTS, 0.02 + 0.08 * age, fine, seed, grain * SPOTS);
    }
    if (!input.frontFacing) {
        let plain = PALER * mix(luminance(color) * TAN, color, DULL);
        let painted = material.under * (1.0 - 0.45 * age) * (1.0 + 0.4 * patchy + 0.3 * fine);
        color = mix(plain, mix(painted, 1.5 * WITHERED, 0.5 * withered), material.painted);
    }

    // A vein is paler than the blade where the light falls on it, and stops more of the light that
    // shines through. So does a withered part.
    let pale = 1.2 * color + bright * vec3f(0.2, 0.18, 0.1);
    s.baseColor = mix(blade * color, pale, 0.7 * vein);
    s.diffuseTransmission *= (1.0 - 0.6 * vein) * (1.0 - 0.4 * withered);
    s.diffuseTransmissionColor = min(GLOW * blade * color, vec3f(1.0));
    return s;
}
