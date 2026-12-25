// The waterfall's column: glassy water that rolls over the lip as a smooth tongue, then turns white
// and falls as a column of broken, frothy water, its ropes about a meter apart with shade between
// them. The column's section is an ellipse, so it reads as a solid body from the side as well as
// from the front, and its outline is soft and torn wherever the view grazes it. Over the lower half
// of its drop it gives way to the mist that the particles draw. Every pattern moves with the water:
// a point's noise reads the place across the lip where its water crossed it and the time it
// crossed, so each clump rides down at the water's own speed and stretches as the water speeds up.
// The animation needs the time alone, so the CPU does nothing in a frame. The scene's light lights
// the column, and its depth softens the column near a wall.
#import null3d::noise::{lattice, to_unit, value2}

struct Uniforms {
    // The glassy water's own color at the lip, a linear color.
    glass: vec3f,
    // How far the fall drops below the lip, in meters.
    drop: f32,
    // The meters below the lip over which the water turns from glassy to white.
    clear: f32,
    // The gap to the surface behind the sheet, in meters, over which the sheet fades as it nears it.
    softness: f32,
    // The seconds that the apron's water takes to reach the lip, over which the apron fades in.
    apron: f32,
    // Half the water's width at the lip, in meters.
    halfWidth: f32,
    // How far the falling water draws in from the lip's ends: 1 gathers it into a stream, and 0 keeps
    // it a sheet whose sides stay whole.
    gather: f32,
    // The world height below which the fall vanishes, as into a cloud sea that draws before it.
    fadeBelow: f32,
    // The meters below `fadeBelow` over which the fall vanishes.
    sinkDepth: f32,
    // The lip's direction across the water, to its right, as a unit vector in the world.
    across: vec3f,
    // The stones on the lip that part the water: each one's place across the water and its half
    // width, in meters, two to a vector. A half width of 0 stands for no stone.
    stonesA: vec4f,
    stonesB: vec4f,
    // The light of the air round the fall, which its white water scatters as the mist does.
    glow: vec3f,
    // The share of the lip's width that the water draws in over its first meters, and how far each
    // side widens for each meter that it falls lower down.
    narrow: f32,
    spread: f32,
    // The current's speed at the lip, in meters a second.
    speed: f32,
}

/// The share of the air's light that the white water gives back, as the mist round it does.
const GLOW: f32 = 0.32;

/// The meters above `fadeBelow` where the fall starts to thin.
const SINK_LEAD: f32 = 0.5;

/// The ropes that the white water parts into, for each meter round the column.
const ROPES_PER_METER: f32 = 0.9;
/// The width of the froth's clumps across the fall, and their length down it, in meters.
const CLUMP: f32 = 0.35;
const CLUMP_LENGTH: f32 = 0.9;
/// The steady speed that falling water nears, and the time that the air takes to slow it, as the
/// path of falling water gives them.
const FALL_SPEED: f32 = 15.0;
const DRAG_TIME: f32 = 1.5290520;
/// The meters that the water falls before it spreads at its full rate, and before the column nears
/// its full depth; that depth as a share of the lip's half width; and the water's thickness as it
/// leaves the lip, in meters. The mesh of the fall takes the same.
const VEIL_START: f32 = 4.0;
const DEPTH_GROWTH: f32 = 3.0;
const COLUMN_DEPTH: f32 = 0.6;
const TONGUE: f32 = 0.12;

/// How fast the water falls after `t` seconds, near enough for the length of a pattern on it.
fn fall_speed(t: f32) -> f32 {
    return max(1.2, FALL_SPEED * tanh(t / DRAG_TIME));
}

/// How fast the water moves along its path `t` seconds after the lip, or on the apron before it, in
/// meters a second: out from the lip and down at once.
fn path_speed(t: f32) -> f32 {
    let out = material.speed * exp(-max(t, 0.0) / DRAG_TIME);
    return max(length(vec2f(out, FALL_SPEED * tanh(max(t, 0.0) / DRAG_TIME))), 0.1);
}

/// The meters of the pattern in each real meter round the column. The pattern keeps the lip's
/// measure all the way down, while the column draws in, widens and deepens as the mesh does.
fn drawn_together(around: f32, fallen: f32) -> f32 {
    let drawn = material.narrow * (1.0 - exp(-fallen));
    let half = material.halfWidth * (1.0 - drawn) + material.spread * fallen * fallen / (fallen + VEIL_START);
    let grown = 1.0 - exp(-fallen / DEPTH_GROWTH);
    let deep = select(0.0, mix(TONGUE, COLUMN_DEPTH * material.halfWidth, grown), fallen > 0.0);
    let turn = around * 6.2831853;
    let round_it = length(vec2f(half * cos(turn), deep * sin(turn)));
    return 5.7 * material.halfWidth / (6.2831853 * max(round_it, 0.02 * material.halfWidth));
}

/// How far the fall's pattern moves from one pixel to the next: in x the meters across the lip, and
/// in y the seconds since the water crossed it. It comes from the camera, the distance and the
/// surface's normal, which are smooth over the whole sheet. The GPU's own difference between two
/// pixels jumps at each edge of a triangle in WebGL2, which would draw the mesh's grid on the water.
fn pattern_pixel(relative: vec3f, normal: vec3f, view: vec3f, t: f32, around: f32, fallen: f32) -> vec2f {
    // The surface's two directions: round the column, and down it.
    let level = cross(vec3f(0.0, 1.0, 0.0), normal);
    let along = select(-material.across, material.across, dot(level, material.across) >= 0.0);
    let ring = normalize(mix(along, level, smoothstep(0.1, 0.4, length(level))));
    let down = normalize(cross(normal, ring));
    // The meters that a pixel covers at the point, to the picture's right and up it.
    let across = vec3f(camera.viewProjection[0].x, camera.viewProjection[1].x, camera.viewProjection[2].x);
    let upward = vec3f(camera.viewProjection[0].y, camera.viewProjection[1].y, camera.viewProjection[2].y);
    let away = (camera.viewProjection * vec4f(relative, 1.0)).w * 2.0;
    let right = across * (away / (dot(across, across) * frame.resolution.x));
    let up = upward * (away / (dot(upward, upward) * frame.resolution.y));
    // Each pixel's step slides along the view until it lies on the surface.
    let facing = dot(view, normal);
    let slide = 1.0 / select(min(facing, -0.05), max(facing, 0.05), facing >= 0.0);
    let on_right = right - view * (dot(right, normal) * slide);
    let on_up = up - view * (dot(up, normal) * slide);
    return vec2f(
        (abs(dot(on_right, ring)) + abs(dot(on_up, ring))) * drawn_together(around, fallen),
        (abs(dot(on_right, down)) + abs(dot(on_up, down))) / path_speed(t),
    );
}

/// One layer of streaks, from 0 to 1: value noise across the lip and along the time that the water
/// crossed it, so a streak rides with the water. `cells` gives the cells per meter across and per
/// second along, and `pixel` how far `lip` and `crossed` move from one pixel to the next. Where one
/// pixel covers more than a cell, the layer gives way to its mean, so a far fall does not shimmer.
fn streak_layer(lip: f32, crossed: f32, pixel: vec2f, cells: vec2f, seed: f32) -> f32 {
    // Each layer's grid leans by an amount of its own, so the cells of no two layers line up in rows
    // and columns. The water's slopes would show those as squares that face to and from the sun.
    let straight = vec2f(lip * cells.x + seed * 17.0, crossed * cells.y + seed * 5.3);
    let lean = mix(0.35, 0.75, fract(seed * 7.31)) * select(-1.0, 1.0, fract(seed * 3.17) > 0.5);
    let p = straight + vec2f(0.0, lean) * straight.x;
    let footprint = max(pixel.x * cells.x, pixel.y * cells.y);
    let resolved = 1.0 - smoothstep(0.6, 1.6, footprint);
    return mix(0.5, value2(p), resolved);
}

/// The normal bent by the slopes of a height `h` over the surface, in meters, from the screen's
/// derivatives of the place and the height.
fn bent_normal(n: vec3f, p: vec3f, h: f32) -> vec3f {
    let dpx = dpdx(p);
    let dpy = dpdy(p);
    let r1 = cross(dpy, n);
    let r2 = cross(n, dpx);
    let det = dot(dpx, r1);
    let grad = sign(det) * (dpdx(h) * r1 + dpdy(h) * r2);
    let bent = abs(det) * n - grad;
    return select(n, normalize(bent), dot(bent, bent) > 1e-12);
}

/// The distance in front of the camera of a depth value, as sceneDistance converts the copy's.
fn distance_of(depth: f32) -> f32 {
    let near = engine_frame.camera_range.x;
    let far = engine_frame.camera_range.y;
    if engine_frame.camera_position.w > 0.5 {
        return near * far / (near + depth * (far - near));
    }
    return far - depth * (far - near);
}

/// The froth's clumps, from 0 to 1, about a third of a meter wide and a meter long wherever they
/// are on the fall.
/// Each layer rides with the water, so its clumps stretch as the water speeds up; the clumps fade
/// from a layer whose cells grow too long into one with more cells for each second.
fn clumps(lip: f32, crossed: f32, pixel: vec2f, t: f32, seed: f32) -> f32 {
    let k = clamp(log(fall_speed(t) / (CLUMP_LENGTH * 3.0)) / log(3.0), 0.0, 2.0);
    let wa = clamp(1.0 - k, 0.0, 1.0);
    let wc = clamp(k - 1.0, 0.0, 1.0);
    let wb = 1.0 - wa - wc;
    let a = streak_layer(lip, crossed, pixel, vec2f(1.0 / CLUMP, 3.0), seed);
    let b = streak_layer(lip, crossed, pixel, vec2f(1.0 / CLUMP, 9.0), seed + 0.37);
    let c = streak_layer(lip, crossed, pixel, vec2f(1.0 / CLUMP, 27.0), seed + 0.71);
    // Two noises blended halve the spread; this gives it back.
    let mixed = a * wa + b * wb + c * wc - 0.5;
    return clamp(0.5 + mixed / sqrt(wa * wa + wb * wb + wc * wc), 0.0, 1.0);
}

/// The cells of the falling water's drops: to the meter across the lip, and to the second along.
const DROPS: vec2f = vec2f(26.0, 22.0);
/// The share of a cell that its drop covers on average.
const DROPS_COVER: f32 = 0.056;

/// How a stone on the lip parts the water at a place across it and a depth below it, in meters: the
/// notch that it leaves, the white water down the notch's sides, and how close the notch's edge is,
/// which tells where drops come off it: a hand's width at the top, and further in lower down.
/// `reach` tells from 0 to 1 how far down the thread at this place starts, so the notch ends in a
/// ragged fringe and not in a point.
fn parting(place: f32, fallen: f32, before: f32, reach: f32, stone: vec2f) -> vec3f {
    if stone.y <= 0.0 {
        return vec3f(0.0);
    }
    // Each notch closes at a depth of its own: here and there a long one between short ones.
    let long = pow(0.5 + 0.5 * sin(stone.x * 1.9 + 0.22), 3.0);
    let depth = mix(1.2, 2.9, long) * mix(0.45, 1.35, reach) * stone.y;
    let left = 1.0 - fallen / depth;
    let away = abs(place - stone.x) / stone.y;
    let open = 0.8 * sqrt(max(left, 0.0)) + (reach - 0.5) * 0.3;
    // Over the edge of the bed the sheet stays whole: it only thins beside the stone, and it opens in
    // the stone's narrow lee. The full notch opens as the water falls clear of the rock.
    let clear_of = smoothstep(0.12, 0.7, fallen + (reach - 0.5) * 0.2);
    let wide = (1.0 - smoothstep(open - 0.12, open + 0.08, away)) * smoothstep(-0.02, 0.12, left);
    let lee = 1.0 - smoothstep(0.15, 0.35, away);
    let notch = wide * max(mix(0.18, 1.0, clear_of), 0.9 * lee);
    let side = (1.0 - smoothstep(open + 0.1, open + 0.65, away)) * smoothstep(-0.9, 0.1, left);
    let near = 1.0 - smoothstep(0.0, mix(0.2, 0.7, smoothstep(0.0, 1.5, fallen)), open - away);
    // The water closes round the stone's upstream side, `before` meters ahead of the lip.
    let past = 1.0 - smoothstep(0.4, 1.4, before / stone.y);
    return vec3f(notch, side, near * notch) * past;
}

/// Separate drops that fall `t` seconds after the lip, as the share of a pixel that they cover: a
/// drop in some of the `DROPS` cells, as many as `share` tells from 0 to 1. Each column of cells has
/// a start and a speed of its own, so the drops form no rows. The cells count seconds, so the drops
/// draw apart and grow longer as they fall faster. Their sizes and their strengths differ widely.
/// Where a pixel covers most of a drop, they give way to the faint veil that they make together.
fn drops(lip: f32, crossed: f32, t: f32, pixel: vec2f, share: f32) -> f32 {
    let column = lattice(vec3i(i32(floor(lip * DROPS.x)), 0, 29));
    let late = to_unit(column.x);
    let slow = 0.3 * to_unit(column.y);
    let p = vec2f(lip * DROPS.x, (crossed - slow * t) * DROPS.y + late * 9.0);
    let cell = floor(p);
    let seed = lattice(vec3i(vec2i(cell), 23));
    let size = to_unit(seed.x);
    let middle = 0.5 + (vec2f(to_unit(seed.y), to_unit(seed.z)) - 0.5) * 0.5;
    let off = (p - cell - middle) / (mix(0.09, 0.3, size * size) * vec2f(1.0, 1.5));
    let held = step(to_unit(lattice(vec3i(vec2i(cell), 31)).x), share);
    let one = held * (1.0 - smoothstep(0.0, 1.0, dot(off, off))) * mix(0.3, 1.0, size);
    let resolved = 1.0 - smoothstep(0.14, 0.34, max(pixel.x * DROPS.x, pixel.y * DROPS.y));
    return mix(DROPS_COVER * share, one, resolved);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let white_color = s.baseColor;
    // The place round the column's section: 0 at the front's middle, a half at the back's middle,
    // where the pattern's seam lies against the wall. Its cosine is 1 at the front.
    let around = fract(input.uv1.x + 0.5) - 0.5;
    let facing = cos(around * 6.2831853);
    let t = input.uv.y;
    let fallen = max(input.uv1.y, 0.0);
    let share = clamp(fallen / material.drop, 0.0, 1.0);
    let now = frame.time;
    let crossed = now - t;
    // The place round the column in meters, near enough: the oval's girth is about 5.7 times the
    // lip's half width.
    let lip = around * 5.7 * material.halfWidth;

    let pixel = pattern_pixel(input.relativePosition, input.normal, input.viewDirection, t, around, fallen);

    // Froth: clumps a third of a meter across that ride down with the water, and a finer grain.
    // They break the ropes' outlines and give the white water its rough, broken look. A grain finer
    // still roughens the froth and the outline seen close up, and gives way to its mean further off.
    let tuft = clumps(lip, crossed, pixel, t, 1.71);
    let grain = clumps(lip * 2.3, crossed * 2.3, pixel * 2.3, t, 1.83);
    let froth = smoothstep(0.15, 0.85, 0.65 * tuft + 0.35 * grain);
    let fine = clumps(lip * 6.0, crossed * 6.0, pixel * 6.0, t, 2.41);

    // Ropes: two sets of round bundles at different spacings, bent and widened by slow noise, so
    // they wander as the water falls and no two gaps are alike. Each rope is bright at its core
    // with soft shade at its sides, and the froth's clumps break the shade's outline. Where a
    // pixel covers more than half a rope, the ropes give way to their mean.
    let ropes = streak_layer(lip, crossed, pixel, vec2f(0.9, 0.2), 1.0);
    let warp = streak_layer(lip, crossed, pixel, vec2f(0.3, 0.1), 1.2);
    let bands = lip * ROPES_PER_METER + warp * 1.8;
    let inside = (2.0 * (fract(bands) - 0.5)) / mix(0.45, 0.9, ropes);
    let more = lip * ROPES_PER_METER * 1.7 + warp * 2.6 + 0.31;
    let beside = (2.0 * (fract(more) - 0.5)) / mix(0.4, 0.8, 1.0 - ropes);
    let core = max(clamp(1.0 - inside * inside, 0.0, 1.0), 0.5 * clamp(1.0 - beside * beside, 0.0, 1.0));
    let lumpy = smoothstep(0.05, 0.75, core + (froth - 0.5) * 0.4);
    let banded = 1.0 - smoothstep(0.3, 0.6, pixel.x * ROPES_PER_METER * 1.7);
    // The glassy tongue over the lip is one smooth body; the ropes part out of it as it turns white,
    // some sooner than others, so no line crosses the fall where it turns.
    let soon = streak_layer(lip, crossed, pixel, vec2f(1.6, 0.8), 2.9);
    let stream = smoothstep(0.1, 0.1 + material.clear, fallen * mix(0.4, 1.8, soon));
    // A sheet parts into many strands, and each turns white at a height of its own, from just under
    // the edge to well down the drop, and whitens on as it falls.
    let strand_place = 0.55 * soon + 0.45 * streak_layer(lip, crossed, pixel, vec2f(5.0, 0.6), 8.3);
    let turns_at = material.clear * mix(0.08, 1.15, smoothstep(0.22, 0.78, strand_place));
    let sheet = smoothstep(turns_at, turns_at + 0.9 * material.clear, fallen);
    let white = mix(sheet, stream, material.gather);
    // Seen from the side, the ropes stand one behind another with no gap between them, so the
    // column's sides show white froth rather than the shade between the ropes.
    let frontal = smoothstep(0.1, 0.7, abs(facing));
    let rope = mix(0.65, mix(0.8, mix(0.9, mix(0.72, 1.0, lumpy), frontal), white), banded);

    // Uneven white streak lines ride over the brink into the glassy tongue.
    let streaks = streak_layer(lip + warp * 2.0, crossed, pixel, vec2f(3.7, 0.6), 1.9);
    let patches = streak_layer(lip, crossed, pixel, vec2f(1.1, 0.3), 2.3);
    let lines = smoothstep(0.5, 0.8, streaks) * smoothstep(0.15, 0.6, patches);
    // On the apron the water breaks into froth before the brink, as white water piles up before an
    // edge. The froth there is small and loose, so the glassy water shows through it.
    let loose = smoothstep(0.3, 0.75, 0.55 * fine + 0.45 * streak_layer(lip, crossed, pixel, vec2f(14.0, 5.0), 7.9));
    let piled = smoothstep(-0.8 * material.apron, -0.5 * material.apron, t) * smoothstep(0.3, 0.7, froth) * loose;
    // The froth sinks as the water draws thin and fast over the brink, so the turn itself is clear.
    let turned = smoothstep(-0.45 * material.apron, -0.05 * material.apron, t);
    var foam = max(white, max(lines * 0.9, piled * 0.85) * mix(1.0, mix(0.4, 0.12, material.gather), turned) * (1.0 - white));
    // Broken sheets of water run down the fall, a hand or two wide and a meter or more long, with a
    // few finer strands between them. The clumps of froth tear them and wander across them, so they
    // read as falling water rather than as combed threads.
    let drift = (tuft - 0.5) * 0.16 + (grain - 0.5) * 0.08;
    let thick = streak_layer(lip + drift, crossed, pixel, vec2f(7.0, 1.8), 4.1);
    let thin = streak_layer(lip + drift, crossed, pixel, vec2f(17.0, 3.6), 5.3);
    let hair = streak_layer(lip + drift, crossed, pixel, vec2f(43.0, 7.0), 6.7);
    // The finest threads part the water where it is thin: in its first meter, and beside a stone.
    let threads = 0.5 + 1.5 * (0.55 * thin + 0.45 * hair - 0.5);
    let gaps = 1.0 - smoothstep(0.3, 0.52, threads);
    // The apron before the lip keeps its soft froth: the threads start where the water turns down.
    let over = smoothstep(0.0, 0.12, fallen);
    let first = over * (1.0 - smoothstep(0.5, 1.8, fallen));
    // Stones on the lip part the water: each leaves a notch with white threads down its sides.
    let reach = streak_layer(lip, crossed, pixel, vec2f(15.0, 0.9), 9.7);
    let before = max(-t, 0.0) * material.speed;
    let parted = max(
        max(parting(input.uv.x, fallen, before, reach, material.stonesA.xy), parting(input.uv.x, fallen, before, reach, material.stonesA.zw)),
        max(parting(input.uv.x, fallen, before, reach, material.stonesB.xy), parting(input.uv.x, fallen, before, reach, material.stonesB.zw)),
    );
    foam = max(foam, parted.y * mix(0.6 * smoothstep(0.2, 0.9, froth), 0.95 * smoothstep(0.35, 0.65, threads), over));
    // Drops are clear water: they take the light of their place, and only a part of the froth's white.
    foam = mix(foam, 0.45, parted.x);
    foam = max(foam, 0.7 * first * smoothstep(0.56, 0.78, threads));
    // Fine bright streaks run down the ropes, and the froth shades them only a little, so the
    // white reads as streaked rather than mottled.
    let streaked = streak_layer(lip * 1.6, crossed, pixel * vec2f(1.6, 1.0), vec2f(5.0, 1.4), 3.3);
    let strands = clamp(0.5 + 1.4 * (0.42 * thick + 0.34 * thin + 0.24 * hair - 0.5) + 0.5 * (froth - 0.5) + 0.3 * (fine - 0.5), 0.0, 1.0);
    let body = clamp(rope * mix(0.7, 1.16, froth) * mix(0.92, 1.08, streaked) * mix(mix(0.76, 0.5, first), 1.14, strands), 0.0, 1.0);
    s.baseColor = mix(material.glass, white_color * mix(0.25, 1.15, body), foam);
    s.roughness = mix(0.06, s.roughness, foam);
    s.diffuseTransmission = s.diffuseTransmission * white;
    s.diffuseTransmissionColor = s.baseColor;

    // The froth gives the surface a fine relief. White water scatters the light that reaches it
    // from all round: it takes the sky's light as a surface facing up does, the sun's much as one
    // does, and it gives back a share of the air's light round it, as the mist beside it does. So
    // a fall reads as the lightest thing in its corner.
    // The bumps shorter than a thread take the light only close up. From further off their slopes
    // change from pixel to pixel, and would cut each thread into dashes of sun and shade. The ropes and
    // the broad threads, which run on for a meter and more, keep their light.
    let close = 1.0 - smoothstep(0.002, 0.008, pixel.x);
    let long_ropes = smoothstep(0.05, 0.75, core + (froth - 0.5) * 0.4 * close);
    let long_threads = mix(thick, strands, close);
    let relief = (0.08 * long_ropes + (0.05 * froth + 0.035 * fine) * close + 0.02 * long_threads) * white;
    s.normal = bent_normal(input.normal, input.relativePosition, relief);
    s.diffuseNormal = normalize(mix(s.normal, vec3f(0.0, 1.0, 0.0), 0.6 * white));
    s.ambientNormal = normalize(mix(s.normal, vec3f(0.0, 1.0, 0.0), white));
    s.emissive += material.glow * (GLOW * white * body);

    // How much water there is. The glassy tongue and the white column are solid bodies; the ropes
    // show as shade, not as gaps. Lower down the column breaks up: long upright gaps open in the
    // shade between the ropes first, until only the ropes' cores are left, torn into clumps.
    // Between the strands the sheet is thin, and the wall behind it shows.
    // The glassy water before the turn is a thin film over the river, so only its froth shows there;
    // it gains body as it bends down.
    // Threads of it turn dark at different places before the brink, so the brink draws no line.
    let bends = 0.6 * smoothstep(-0.7, -0.05, t / material.apron + (reach - 0.5) * 0.5) + 0.4 * smoothstep(0.0, 0.35, fallen);
    let glassy = max(mix(mix(0.3, 0.12, material.gather), mix(0.9, 0.72, material.gather), bends), foam);
    var alpha = mix(glassy, mix(0.82, 1.0, smoothstep(0.12, 0.42, strands)), white);
    // Dark gaps show between the threads down a notch's sides. In the notch, drops that the threads
    // have shed ride down with the water.
    alpha *= 1.0 - 0.9 * parted.y * gaps * smoothstep(0.2, 0.7, fallen);
    // They come off the notch's edges in loose groups, so most of the notch shows only the rock.
    let group = smoothstep(0.45, 0.8, streak_layer(lip, crossed, pixel, vec2f(4.0, 2.4), 11.3));
    let shed = parted.z * group * smoothstep(0.05, 0.5, fallen);
    alpha = mix(alpha, drops(lip, crossed, t, pixel, shed), parted.x);
    // The pattern's two ends meet at the back's middle, where the sheet thins to nothing.
    alpha *= smoothstep(0.0, 0.07, 0.5 - abs(around));
    // A sheet holds together for longer than a stream.
    let breakup = smoothstep(mix(0.75, 0.55, material.gather), 1.0, share);
    let long = streak_layer(lip, crossed, pixel, vec2f(2.5, 1.2), 3.7);
    let solid = core + (long - 0.5) * 0.5 + (froth - 0.5) * 0.25;
    let threshold = mix(-0.6, 0.8, breakup);
    alpha *= smoothstep(threshold - 0.15, threshold + 0.15, solid);
    // The outline: where the view grazes the column, the water thins to nothing, torn by the froth
    // and by lobes that ride with the water, so no edge is clean, whichever way the column is seen.
    let grazing = abs(dot(input.normal, input.viewDirection));
    let lobes = value2(vec2f(around * 9.0 + 11.0, crossed * 2.2));
    // Close under the lip the sheet is still whole, so a steep view down it shows no holes.
    let whole = 0.45 * (1.0 - smoothstep(1.5, 4.0, fallen));
    alpha *= smoothstep(0.1, 0.5, grazing + whole + (froth - 0.5) * 1.1 + (lobes - 0.5) * 0.5 + (fine - 0.5) * 0.5);
    // Seen from the front, the column's sides break into separate ropes as it falls, with the rock
    // showing between them, so its edges are never two straight lines. A view along the lip, which
    // sees the ends of the oval face on, keeps them whole.
    // The pattern reads the place across the lip alone, so the column's front and back break
    // alike and the rock shows through both.
    let across_place = abs(input.uv.x) / material.halfWidth;
    let frontal_view = 1.0 - smoothstep(0.45, 0.85, abs(dot(input.viewDirection, material.across)));
    let side_lobes = value2(vec2f(sign(input.uv.x) * 7.0 + 2.0, crossed * 1.8));
    let sides = smoothstep(0.32, 0.66, across_place + (side_lobes - 0.5) * 0.35) * frontal_view;
    let breaking = sides * smoothstep(0.1, 1.2, fallen) * mix(0.35, 1.0, material.gather);
    let strand = value2(vec2f(input.uv.x * 2.4 + 3.0, crossed * 0.7));
    alpha *= mix(1.0, smoothstep(0.3, 0.62, strand + (froth - 0.5) * 0.7), breaking);
    // Its outermost water thins away as it falls, so the fall draws in from the rock on both sides.
    // Lower down the water spreads into a veil, so the edge widens again.
    let drawn_in = mix(1.05, 0.3, smoothstep(0.0, 1.4, fallen)) + 1.2 * smoothstep(1.0, 6.0, fallen);
    let edge = mix(1.05, drawn_in, material.gather)
        + (side_lobes - 0.5) * 0.2;
    alpha *= mix(1.0, 1.0 - smoothstep(edge - 0.06, edge + 0.04, across_place), frontal_view);
    // At the lip the outermost water runs thin over the rock, so its edge is ragged from every side.
    let torn = 0.86 + (value2(vec2f(sign(input.uv.x) * 3.0 + 5.0, crossed * 3.1)) - 0.5) * 0.3 + (fine - 0.5) * 0.2;
    let at_lip = 1.0 - smoothstep(0.3, 1.0, fallen);
    alpha *= mix(1.0, 1.0 - smoothstep(torn - 0.16, torn + 0.06, across_place), at_lip);
    // The water gives way to the mist over the lower half of the drop, so it never lands. Each
    // clump ends at its own height, so no line runs across the fall.
    let ending = share + (froth - 0.5) * 0.3 + (core - 0.5) * 0.12;
    alpha *= 1.0 - smoothstep(mix(0.66, 0.42, material.gather), mix(1.0, 0.75, material.gather), ending);
    // The apron fades in from its upstream end, over the river's own surface, sooner in some places
    // across than in others, so neither it nor the river's square end draws a line. The column's
    // back lies on its front at the lip, so it shows only once the column has some depth.
    let start = t + (patches - 0.5) * 0.5 * material.apron;
    alpha *= smoothstep(-material.apron, -0.4 * material.apron, start);
    let back = 1.0 - smoothstep(-0.3, 0.3, facing);
    alpha *= mix(1.0, smoothstep(0.05, 0.8, fallen), back);
    s.baseColor *= mix(1.0, 0.85, back);

    // Where the column nears a wall or a ledge behind it, it fades rather than cutting a line. The
    // apron and the first meter of the fall lie on the river and its brink by design, so they do
    // not fade there: a fade would draw the lip as a straight line where the water leaves it.
    let place = input.fragCoord.xy / frame.resolution;
    let gap = max(sceneDistance(place) - distance_of(input.fragCoord.z), 0.0);
    let on_brink = 1.0 - smoothstep(0.4, 1.5, fallen);
    alpha *= mix(smoothstep(0.0, material.softness * mix(0.25, 1.0, material.gather), gap), 1.0, on_brink);
    // A cloud that draws before the fall does not hide it, so the fall vanishes itself where it
    // sinks into the cloud, each clump at its own depth.
    let sink = input.worldPosition.y + (froth - 0.5) * 0.8;
    alpha *= smoothstep(material.fadeBelow - material.sinkDepth, material.fadeBelow + SINK_LEAD, sink);
    s.alpha = clamp(alpha, 0.0, 1.0);
    return s;
}
