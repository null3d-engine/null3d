// The physical sky's layered clouds: up to four layers at real heights above the ground, marched
// from the camera's own place and height in kilometres, over a round planet. The camera can stand
// under a layer, inside it or over it, so a deck of cloud can lie below it. Past the march's reach,
// and for a sheet of no thickness, each layer draws as the plane that the tiers without a march
// draw.
//
// Each layer has a body between its base and its top, shaped by its kind's profile and by the
// noise field. Towers rise from it: each cell of a grid over the ground may hold one, which grows,
// stands and decays on a clock of its own, and an old storm tower spreads into an anvil. A layer of
// no thickness is a sheet, as cirrus is.
//
// The light that reaches each point of a cloud is the sun's through the air at that point's own
// height, so the earth's shadow climbs the towers after sunset, and through the cloud toward the
// sun, from a short march toward it. Two lobes of scattering give a bright rim toward the sun and
// a glow away from it, and the light scattered many times lights the inside. The air between the
// camera and the clouds hazes them toward the sky's own color.
//
// The draw is the physical sky's volumetric cloud draw's, and it shares the camera's history
// with it (see null3d::cloud_volume): the same history read by direction, and the same noise
// filtered to the pixel's footprint, with the edge widened by the detail that the footprint leaves
// out. The physical sky's uniform block carries the layers.
#import null3d::fog
#import null3d::globals::Frame
#import null3d::tonemap
#import null3d::noise::{pcg3d, to_unit}
#import null3d::backdrop::box_corner
#import null3d::atmosphere::{cloud_body, cloud_glow, cloud_slant, hg_phase}
#import null3d::atmosphere::{CLOUD_GLOW_ENDS, CLOUD_GLOW_NEAR}
#import null3d::sky_scattering::{SkyValues, medium_at, sky_view_uv, transmittance_uv, PI}
#import null3d::fullscreen::{triangle}
#import null3d::cloud_volume::{cloud_noise_at, cloud_lost_variance, cloud_values}
#import null3d::cloud_volume::{cloud_accumulate, cloud_ray, cloud_stored}
#import null3d::cloud_volume::{cloud_kept, cloud_marches, cloud_nears_light}
#ifdef SHADOW_MAP
#import null3d::atmosphere::{cloud_cover}
#import null3d::cloud_volume::{CloudField, cloud_depth_along}
#import null3d::cloud_volume::{CLOUD_PATTERN_TEXELS, CLOUD_DRIFT_TEXELS}
#endif
#import null3d::sky_cloud_planes::{cloud_plane, WEATHER_SCALE}
#import null3d::sky_cloud_planes::{GRAZE_NEAR, GRAZE_FAR, GRAZE_COVER}

#ifdef SHADOW_MAP
/// The values of the map of the clouds' shadows, which its own draw binds in the frame's place.
@group(0) @binding(0) var<uniform> shadow_map: CloudShadowMap;
#else
@group(0) @binding(0) var<uniform> frame: Frame;
#endif
@group(1) @binding(0) var<uniform> values: SkyValues;
@group(1) @binding(1) var transmittance_table: texture_2d<f32>;
@group(1) @binding(2) var multiscatter_table: texture_2d<f32>;
@group(1) @binding(3) var sky_view_table: texture_2d<f32>;
@group(1) @binding(4) var clamped: sampler;
@group(1) @binding(5) var wrapped: sampler;

/// The detail's scale against a layer's shape, as the renderer's `cloud_layers` module scales its
/// places, and the levels of the field's mip chain that the scale moves a read by: its base 2
/// logarithm.
const DETAIL_SCALE: f32 = 6.0;
const DETAIL_LEVELS: f32 = 2.585;

/// The tower cells across a side of the grid that their pattern repeats over, as the renderer's
/// `cloud_layers` module wraps them.
const CELL_PERIOD: i32 = 4096;

/// The march's steps against the setting's. A layered sky spans more air than the flat keys' slab,
/// and its steps alone must find the thin sheets and the lit gaps between lobes that a per-frame
/// start used to average in, so it takes twice the flat keys' share.
const STEP_FACTOR: f32 = 3.0;

/// The most steps that a march takes, which the finest reference spends: more only repeats the
/// same air for a cost no preset reaches.
const MOST_STEPS: u32 = 384;

/// The farthest that the march reaches along a ray, in kilometres, and the share of that reach
/// over which it hands the layers over to their planes. Beyond it each layer draws as the plane
/// that the tiers without a march draw: a far cloud spans few pixels, and the march's steps stay
/// short enough to find thin clouds.
const MARCH_FARTHEST: f32 = 60.0;
const MARCH_HANDOVER: f32 = 0.25;

/// The shares of red, green and blue in the brightness of a linear color.
const LUMINANCE = vec3f(0.2126, 0.7152, 0.0722);

/// The light march toward the sun or the moon: its steps, and how far they reach in kilometres for a
/// point near the camera and for a far one, whose light takes half of the steps.
const LIGHT_STEPS: u32 = 6u;
const LIGHT_REACH: f32 = 5.04;
const LIGHT_REACH_FAR: f32 = 0.56;
/// The length in kilometres of an even step up to which all steps stay even, and how much longer
/// each step is than the one before it where the march spans its whole reach. Steps that grow
/// faster end in one that is longer than a tower is wide, and one read cannot stand for it.
const LIGHT_EVEN: f32 = 0.08;
const LIGHT_GROWTH: f32 = 1.6;
/// The optical depth at which the light march stops, and the most that it counts: past it, almost no
/// light survives, also of the light that scatters many times.
const LIGHT_DEPTH_LIMIT: f32 = 12.0;

/// How often the march halves the step in which a view ray enters a cloud, to find the entry.
const ENTRY_HALVINGS: u32 = 8u;

/// The share of the light that scatters many times inside a cloud, as a multiple of the light
/// that scatters once at a sphere's average: a thick cloud's lit side then stands as bright as a
/// white surface in the same light.
const MANY_SCATTERING: f32 = 4.0;

/// The share of the sky's light straight up that a cloud sends on, at the base of its body and at
/// its top, as the flat layer lights its shaded and its lit sides, and the share of the light from
/// below, which reaches the base.
const SKY_BASE: f32 = 0.8;
const SKY_TOP: f32 = 1.4;
const SKY_BELOW: f32 = 0.3;

/// How full a tower holds its column at its middle, as a coverage: the noise still erodes it, so
/// its sides and top billow.
const TOWER_COVER: f32 = 0.6;

/// The billow's scale against the detail read, which sets a head's width: about half a cell per
/// 1600 metres.
const HEAD_SCALE: f32 = 0.8333;

/// How strongly the rectified billow adds its islands to a tower's surface, in the noise's units.
const ISLAND_GAIN: f32 = 0.40;

/// The island's mean, and how much of it the light reads as a smooth offset. The heads thicken
/// their own light without making it as sharp as the geometry.
const ISLAND_MEAN: f32 = 0.72;
const LIGHT_ISLAND_SCALE: f32 = 0.15;

/// How strongly the coarser billow shapes the light the heads scatter.
const LIGHT_HEAD: f32 = 0.25;

/// The distance within which a first body takes the larger bubble budget.

/// The billow values at which a lobe starts and reaches full height.
const ISLAND_LOW: f32 = 0.38;
const ISLAND_HIGH: f32 = 0.72;

/// The surface crest and flank shading at a pixel's first body entry.
const SUN_TILT: f32 = 0.0;
const CREST_LO: f32 = 0.96;
const CREST_HI: f32 = 1.03;
const SHADE_SCALE: f32 = 5.0;
const SHADE_LOG_SCALE: f32 = 2.322;

/// The surface layer's opacity at full density, and the pre-body range over which it fades in.
const SURFACE_ALPHA: f32 = 0.97;
const SOLID_LO: f32 = 0.35;
const SOLID_HI: f32 = 0.70;

/// How far the coverage field slides along its vertical axis in one tower lifetime.
const WEATHER_AGE: f32 = 8.0;

/// The share of the sky's clock that the towers' own lives turn at. The fine detail churns with
/// the whole clock, as a time-lapse shows, while a mass swells over a longer share of the clip;
/// at the full clock a tower's birth, stand and fray all fall inside a few seconds of it.
const TOWER_CLOCK: f32 = 0.5;



/// The two lobes of scattering, toward the light and away from it, and the forward lobe's weight.
const FORWARD_G: f32 = 0.8;
const BACKWARD_G: f32 = -0.2;
const FORWARD_WEIGHT: f32 = 0.75;

#ifndef SHADOW_MAP
struct CloudOut {
    @builtin(position) clip: vec4f,
    @location(0) direction: vec3f,
    @location(1) @interpolate(flat, either) steps: u32,
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> CloudOut {
    let corner = box_corner(vertex, frame.view_proj, frame.camera_position);
    var out: CloudOut;
    out.clip = corner.clip;
    out.direction = corner.direction;
    out.steps = u32(values.view.w);
    return out;
}
#endif

/// The air's transmittance from a point `r` kilometres from the planet's center toward a height
/// of `mu`, the cosine of its angle from straight up there.
fn through_air(r: f32, mu: f32) -> vec3f {
    let uv = transmittance_uv(values.air.ground.w, values.view.y, r, mu);
    return textureSampleLevel(transmittance_table, clamped, uv, 0.0).rgb;
}

/// The sky view table's light in the unit direction `d`.
fn sky_view(d: vec3f) -> vec3f {
    let uv = sky_view_uv(values.air.ground.w, values.view.x, d);
    return textureSampleLevel(sky_view_table, wrapped, uv, 0.0).rgb;
}

/// The height, as a sine, of the sky read on the moon's side that lights a cloud at night: above the
/// horizon, since that glow is broad.
const MOON_GLOW_HEIGHT: f32 = 0.12;

/// The sun's heights, as sines, over which the glow of the moon's side takes over the sky's upward
/// light. The sunset has left the clouds by then.
const NIGHT_GLOW_FROM: f32 = -0.12;
const NIGHT_GLOW_TO: f32 = -0.03;

/// The shares of the upward light and the horizon's glow in a cloud's sky light at night.
const GLOW_UP: f32 = 0.35;
const GLOW_ACROSS: f32 = 0.5;

/// The sky's light on a cloud's upper side, from the light straight up `zenith`.
///
/// By day and in the twilight the sky above the clouds is the light that reaches them, so they turn
/// gray where the sunset has left them. The glow of the sunset's side stays out: it would turn dark
/// clouds red a second time. As night falls, the glow that remains lies along the horizon on the
/// side of the moon. The clouds then take that glow, so they stand in the moon's light, where a
/// single upward read would leave them black. The horizon read costs little beside the march.
fn cloud_sky_light(zenith: vec3f) -> vec3f {
    let moon_across = normalize(vec3f(values.moon.x, MOON_GLOW_HEIGHT, values.moon.z));
    let night = 1.0 - smoothstep(NIGHT_GLOW_FROM, NIGHT_GLOW_TO, values.sun.y);
    return mix(zenith, zenith * GLOW_UP + sky_view(moon_across) * GLOW_ACROSS, night);
}

/// The light of a light of `light` above the air, toward the unit direction `toward`, at a point
/// `r` kilometres from the planet's center whose unit up is `up`: dimmed by the air above the
/// point, and none where the planet hides the light, over the width of the sun's disc.
fn light_at(toward: vec3f, light: f32, r: f32, up: vec3f) -> vec3f {
    let mu = dot(up, toward);
    let ratio = values.air.ground.w / r;
    let horizon = -sqrt(max(1.0 - ratio * ratio, 0.0));
    let seen = smoothstep(horizon - 0.005, horizon + 0.005, mu);
    return through_air(r, max(mu, horizon)) * (light * seen);
}

/// The share of the light toward `cos_theta` from the view that scatters to the camera: a sharp
/// lobe toward the light, which rims a cloud that stands before it, and a broad one away.
fn cloud_phase(cos_theta: f32) -> f32 {
    return mix(hg_phase(cos_theta, BACKWARD_G), hg_phase(cos_theta, FORWARD_G), FORWARD_WEIGHT);
}

/// The distances along the unit ray `d` from `origin` to the sphere of `radius` about the
/// planet's center, near then far, or both below 0 where it misses.
fn sphere_hits(origin: vec3f, d: vec3f, radius: f32) -> vec2f {
    let b = dot(origin, d);
    let c = dot(origin, origin) - radius * radius;
    let discriminant = b * b - c;
    if discriminant < 0.0 {
        return vec2f(-1.0);
    }
    let root = sqrt(discriminant);
    return vec2f(-b - root, -b + root);
}

/// How far the tower of layer `i` raises its top above the body at `across`, a place across the
/// ground relative to the camera in kilometres, at height `h`: in `x` the tower's height there in
/// kilometres, 0 outside it, in `y` how far inside its footprint the place stands, from 0 at its
/// edge to 1 at its middle, and in `z` the life's phase, which the lobes pulse on.
fn tower_at(i: u32, across: vec2f, h: f32) -> vec3f {
    let towers = values.cloud_layers[i].shape.w;
    if towers <= 0.0 {
        return vec3f(0.0);
    }
    let heights = values.cloud_layers[i].heights;
    let cells = values.cloud_layers[i].cells;
    let place = across * values.cloud_layers[i].shape.z + cells.zw;
    let whole = floor(place);
    let inside = place - whole;
    // The renderer keeps the cells' numbers within a period that is a power of two.
    let cell = vec2u(vec2i(cells.xy + whole) & vec2i(CELL_PERIOD - 1));
    let seed = u32(values.layered.w) * 4u + i;
    let hash = pcg3d(vec3u(cell, seed));
    if to_unit(hash.x) >= towers {
        return vec3f(0.0);
    }
    let more = pcg3d(hash);
    let anvil = values.cloud_layers[i].profile.w;
    // Neighbouring cells grow together into one heaped mass: a cluster of cells shares a clock,
    // and its middle tower stands tallest while the towers around it rise to a share of its
    // height. The variety sets how far towers differ and how often a cell joins its cluster, so
    // some masses rise as one and others stand alone.
    let variety = clamp(values.layered_motion.w, 0.0, 1.0);
    let cluster = pcg3d(vec3u(cell / 3u, seed ^ 0x7f4a7c15u));
    let join = to_unit(hash.y) < variety * 0.75;
    let block = length(vec2f(cell % 3u) - vec2f(1.0));
    let pull = select(1.0, 1.0 - 0.3 * block, join);
    // Each tower lives on its own clock: it grows over 45% of its life, stands, then thins and
    // decays over the last 20%. A joined tower keeps its cluster's beat.
    let rate = select(
        0.75 + 0.5 * to_unit(more.y),
        0.75 + 0.5 * to_unit(cluster.z),
        join,
    );
    let turns =
        values.cloud_layers[i].weather.w * TOWER_CLOCK * rate +
        select(to_unit(more.z), to_unit(cluster.y), join);
    let life = fract(turns);
    let cycle = u32(floor(turns));
    // Each life brings a different tower to the cell: its place, width and height come from the
    // cycle, so a dead tower is replaced instead of regrowing in place.
    let birth = pcg3d(vec3u(cell, seed ^ (cycle * 0x9e3779b9u)));
    let center = vec2f(0.5) + (vec2f(to_unit(birth.x), to_unit(birth.y)) - 0.5) * 0.6;
    let edge = min(min(center.x, 1.0 - center.x), min(center.y, 1.0 - center.y));
    // The tower fills its cell, and a storm tower's column is narrower so its anvil stays inside.
    let radius = min(
        (0.3 + 0.12 * mix(0.5, to_unit(birth.z), variety)) / (1.0 + anvil),
        edge * 0.95,
    );
    let grown = smoothstep(0.0, 0.45, life) * (1.0 - smoothstep(0.8, 1.0, life));
    let tall =
        (heights.z - heights.y) *
        grown *
        pull *
        (0.55 + 0.45 * mix(0.5, to_unit(birth.x ^ birth.y), variety));
    if tall <= 0.0 {
        return vec3f(0.0);
    }
    // An old storm tower's top spreads into an anvil with a flat top.
    let up = clamp((h - heights.y) / tall, 0.0, 1.0);
    let old = smoothstep(0.35, 0.7, life);
    let spread = 1.0 + 1.5 * anvil * old * smoothstep(0.6, 0.9, up);
    let off = length(inside - center) / (radius * spread);
    let dome = sqrt(max(1.0 - off * off, 0.0));
    // The trunk carries the mass, and three thermals swell its surface into crowns above it, so
    // the crowns grow out of one body instead of floating beside it.
    let trunk = 1.0 - smoothstep(0.62, 1.0, off);
    var bumps = 0.0;
    var crown = dome;
    for (var k = 0u; k < 3u; k++) {
        var shift = vec2f(0.0);
        var base = 0.0;
        var phase = 0.0;
        if (k == 0u) {
            shift = vec2f(to_unit(birth.x), to_unit(birth.y)) - vec2f(0.5);
            base = 0.12;
            phase = to_unit(more.z);
        } else if (k == 1u) {
            shift = vec2f(to_unit(more.x), to_unit(more.y)) - vec2f(0.5);
            base = 0.42;
            phase = to_unit(birth.z);
        } else {
            base = 0.68;
            phase = to_unit(hash.y);
        }
        let place = center + shift * radius * 0.5;
        let turn = fract(life + phase);
        let swell = 0.5 + 0.5 * sin(3.14159265 * turn);
        let lift = 0.1 * sin(6.283185 * turn);
        let centre_h = heights.y + (base + lift) * tall;
        let across_off = length(inside - place) / (radius * (0.5 + 0.2 * swell) * spread);
        let up_off = abs(h - centre_h) / (tall * 0.45);
        let blob = 1.0 - sqrt(across_off * across_off + up_off * up_off);
        bumps += smoothstep(0.0, 0.5, blob) * 0.35 * swell;
        let near = 1.0 - smoothstep(0.7, 1.0, across_off);
        crown = max(crown, (base + lift + 0.35 * max(blob, 0.0)) * near);
    }
    let strength = clamp(trunk + bumps, 0.0, 1.0);
    let top = select(clamp(crown, 0.0, 1.0), 1.0, spread > 1.01 && off < 1.0);
    // The footprint fades in at birth and out as the life ends, so a new tower swells from nothing
    // and an old one frays instead of popping. The phase carries the cell's own beat for the lobes,
    // and it stays continuous through the life's wrap.
    let born = smoothstep(0.0, 0.22, life) * (1.0 - smoothstep(0.72, 1.0, life));
    return vec3f(tall * top, strength * born, life + to_unit(hash.z));
}

/// The coverage field of layer `i` at `across`, from 0 to 1, read where its texels match
/// `footprint` kilometres.
fn weather_at(i: u32, across: vec2f, footprint: f32) -> f32 {
    let texels = values.cloud_layers[i].shape.y * WEATHER_SCALE;
    let weather = values.cloud_layers[i].weather;
    // The coverage field slides along its own vertical axis as the towers' clock runs, so banks
    // are born, merge and thin over time instead of only drifting.
    let age = weather.w * WEATHER_AGE;
    let q = vec3f(across.x * texels + weather.x, 32.0 + age, across.y * texels + weather.y);
    return cloud_noise_at(q, max(log2(max(footprint * texels, 1e-6)), 0.0)).a;
}

/// The share of the open light that a crease keeps, the deepest. The sun and sky floors are the
/// shares that reach the deepest crease.
const AO_DEPTH: f32 = 0.70;
const AO_SUN_FLOOR: f32 = 0.60;
const AO_SKY_FLOOR: f32 = 0.45;

/// One place's field: its density, its height in the body, its place in the body's edge, the
/// extinction that the light reads, the share of the open light that it keeps, and the island's
/// gate, which is zero on the open sea and on a deck below the towers.
struct FieldSample {
    density: f32,
    up: f32,
    ramp: f32,
    smooth_ramp: f32,
    light: f32,
    occlusion: f32,
    gate: f32,
}

/// The density of layer `i`, its extinction per kilometre, at `across` relative to the camera and
/// height `h` above the ground, where a pixel spans `footprint` kilometres: the field reads
/// the level whose texels match it. `distance` is how far along the view the point stands, which
/// widens the coverage of a deck seen at a grazing angle. `detailed` adds the detail that erodes
/// the edge, which the light march leaves out.
fn layer_density(
    i: u32,
    ground: vec2f,
    h: f32,
    footprint: f32,
    distance: f32,
    detailed: bool,
) -> FieldSample {
    let heights = values.cloud_layers[i].heights;
    if h < heights.x || h > heights.z || heights.y <= heights.x || heights.w <= 0.0 {
        return FieldSample(0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0);
    }
    let across = ground;
    // How solid the clouds look: 0 keeps a soft, spraying edge, 1 a crisp one.
    let definition = clamp(values.cloud_place.z, 0.0, 1.0);
    let tower = tower_at(i, across, h);
    let top = heights.y + tower.x;
    if h > top {
        return FieldSample(0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0);
    }
    let shape = values.cloud_layers[i].shape;
    let place = values.cloud_layers[i].place;
    let profile = values.cloud_layers[i].profile;
    let up = (h - heights.x) / max(top - heights.x, 1e-3);
    let fill = smoothstep(0.0, profile.x, up) * (1.0 - smoothstep(profile.y, 1.0, up));
    let texels = shape.y;
    let footprint_level = log2(max(footprint * texels, 1e-6));
    let level = max(footprint_level, 0.0);
    let q = vec3f(ground.x * texels + place.x, h * texels + place.z, ground.y * texels + place.y);
    let n = cloud_noise_at(q, level);
    // A tower fills most of its column, whatever the coverage around it. A deck seen far along a
    // grazing view passes many cells, and the heaps that stand in the gaps of one cell lie behind
    // another's cloud, so the deck's share of the view rises with the distance.
    let weather = weather_at(i, ground, footprint);
    let graze = smoothstep(GRAZE_NEAR, GRAZE_FAR, distance);
    // The billow channel carves a tower's surface into rounded medium lobes, and the tower's life
    // pulses that carving three times, so each lobe swells and frays over a few seconds rather
    // than only drifting with the wind.
    let pulse = 0.5 + 0.5 * sin(6.283185 * 3.0 * tower.z);
    let lobes = 0.5 + 0.5 * smoothstep(0.3, 0.7, n.b * 0.7 + n.g * 0.3 + 0.18 * (pulse - 0.5));
    let cover = max(
        max(clamp(heights.w + (weather - 0.5) * 0.7, 0.0, 1.0), tower.y * TOWER_COVER * lobes),
        min(heights.w * (1.0 + GRAZE_COVER * graze), 1.0),
    );
    var excess = n.r * 0.65 + n.g * 0.35 + n.b * 0.12 - (1.0 - cover) - (1.0 - fill) * 0.6;
    var lost = cloud_lost_variance(level);
    var smooth_excess = excess;
    var light_add = 0.0;
    var occlusion = 1.0;
    var gate = 0.0;
    // The island and its light act on a tower's body above the deck. The deck itself keeps the
    // baseline's surface and light.
    let height_gate = smoothstep(heights.y, heights.y + 0.15, h);
    if detailed && excess > -0.35 {
        let detail_level = max(footprint_level + DETAIL_LEVELS, 0.0);
        let rise = values.cloud_layers[i].weather.z;
        let qd = vec3f(q.x * DETAIL_SCALE, q.y * DETAIL_SCALE + rise, q.z * DETAIL_SCALE);
        let e = cloud_noise_at(qd, detail_level);
        // The billow at the head scale, rectified to rounded islands: the cell interiors stand as
        // heads and their boundaries lie between them as creases. Only a tower's surface takes
        // them, so the sea keeps the baseline's light.
        let billow = cloud_noise_at(qd * HEAD_SCALE, detail_level).b;
        let island = smoothstep(ISLAND_LOW, ISLAND_HIGH, billow);
        let shell = smoothstep(-0.30, 0.25, excess);
        let in_tower = smoothstep(0.0, 0.2, tower.x) * height_gate;
        gate = in_tower;
        let erosion = profile.z * mix(0.6, 1.0, up);
        excess -= (e.g * 0.7 + (1.0 - e.b) * 0.3 - 0.35) * erosion * mix(1.0, 0.6, definition);
        // The committed medium heaps stay part of the smooth field, so the deck and the sea keep
        // the baseline's surface where the island does not act.
        let heap = cloud_noise_at(qd * 0.5, detail_level - 1.0);
        excess -= (heap.b - 0.5) * 0.6 * erosion;
        // The light reads the surface before the island adds its heads, so a head does not
        // sharpen the extinction that the light's own density terms use.
        smooth_excess = excess;
        // The light reads the island's local mean, never its variation. The term is in extinction
        // units, so the heads thicken their own light smoothly.
        light_add = LIGHT_ISLAND_SCALE * ISLAND_GAIN * ISLAND_MEAN * shape.x * in_tower;
        excess += ISLAND_GAIN * shell * (island - 0.15) * in_tower;
        // The base frays where the deck meets the dry air beneath it.
        let fray = profile.z * 0.25 * (1.0 - smoothstep(0.0, 0.3, up));
        excess -= fray;
        smooth_excess -= fray;
        lost += erosion * erosion * cloud_lost_variance(detail_level);
    }
    let ramp = cloud_body(excess, lost);
    let band = edge_ramp(definition);
    let body = smoothstep(band.x, band.y, ramp);
    let smooth_ramp = cloud_body(smooth_excess, lost);
    let smooth_body = smoothstep(band.x, band.y, smooth_ramp);
    // The integrated volume is the pre-island body, so the head field cannot comb the interior.
    // The island still places the ramp's crossing, and its mean stays in the light.
    let pre_density = smooth_body * shape.x * mix(0.5, 1.0, smoothstep(0.0, 0.3, smooth_excess));
    return FieldSample(
        pre_density,
        up,
        ramp,
        smooth_ramp,
        pre_density + light_add,
        occlusion,
        gate,
    );
}

/// The crest and flank factors of a tower's surface at a pixel's first body entry, from the
/// rectified island and four world-space offsets. Returns `(crest, face)`.
fn surface_shade(ground: vec2f, h: f32, footprint: f32, d: vec3f, sun: vec3f) -> vec2f {
    let shape = values.cloud_layers[0].shape;
    let place = values.cloud_layers[0].place;
    let texels = shape.y;
    let base_level = log2(max(footprint * texels, 1e-6));
    let level = max(base_level, 0.0);
    let q = vec3f(ground.x * texels + place.x, h * texels + place.z, ground.y * texels + place.y);
    let n = cloud_noise_at(q, level);
    let warp = (vec3f(n.g, n.b, n.r) - vec3f(0.5)) * 0.35;
    let isl_level = max(base_level + SHADE_LOG_SCALE, 0.0);
    let here = smoothstep(0.50, 0.72, cloud_noise_at((q + warp) * SHADE_SCALE, isl_level).b);
    var t1 = cross(d, vec3f(0.0, 1.0, 0.0));
    if (length(t1) < 1e-3) {
        t1 = cross(d, vec3f(1.0, 0.0, 0.0));
    }
    t1 = normalize(t1);
    let t2 = cross(d, t1);
    let off = clamp(2.0 * footprint, 0.04, 0.12);
    let sx =
        smoothstep(
            0.50,
            0.72,
            cloud_noise_at((q + warp + t1 * off * texels) * SHADE_SCALE, isl_level).b,
        ) -
        smoothstep(
            0.50,
            0.72,
            cloud_noise_at((q + warp - t1 * off * texels) * SHADE_SCALE, isl_level).b,
        );
    let sy =
        smoothstep(
            0.50,
            0.72,
            cloud_noise_at((q + warp + t2 * off * texels) * SHADE_SCALE, isl_level).b,
        ) -
        smoothstep(
            0.50,
            0.72,
            cloud_noise_at((q + warp - t2 * off * texels) * SHADE_SCALE, isl_level).b,
        );
    let tilt = -0.5 * vec2f(sx, sy);
    let sun_lat = vec2f(dot(sun, t1), dot(sun, t2));
    let face = clamp(1.0 + SUN_TILT * dot(tilt, sun_lat), 0.70, 1.30);
    let crest = mix(CREST_LO, CREST_HI, smoothstep(0.15, 0.55, here));
    return vec2f(crest, face);
}

/// Where a body's density ramp starts and ends, in the noise's units above the coverage's
/// threshold, from the cloud style: a crisp style ramps over a narrower band than a soft one.
fn edge_ramp(definition: f32) -> vec2f {
    return vec2f(mix(0.08, 0.14, definition), mix(0.42, 0.3, definition));
}

/// The field of every volumetric layer at a point, as [`layer_density`] gives them. The density
/// sums; the edge and the occlusion take the strongest layer that carries density; the light's
/// extinction sums.
fn density_at(across: vec2f, h: f32, footprint: f32, distance: f32, detailed: bool) -> FieldSample {
    var sum = FieldSample(0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0);
    let count = u32(values.layered.y);
    for (var i = 0u; i < count; i++) {
        let one = layer_density(i, across, h, footprint, distance, detailed);
        sum.density += one.density;
        sum.up = select(sum.up, one.up, one.density > 0.0);
        sum.ramp = max(sum.ramp, one.ramp);
        sum.smooth_ramp = max(sum.smooth_ramp, one.smooth_ramp);
        sum.light += one.light;
        sum.gate = max(sum.gate, one.gate);
        if one.density > 0.0 {
            sum.occlusion = min(sum.occlusion, one.occlusion);
        }
    }
    return sum;
}

/// How far a ray climbs or falls to a height `rise` kilometres above its start, `r` kilometres from
/// the planet's center, where `slope` is the cosine of its angle from straight up. Negative where it
/// never gets there.
fn reach_height(rise: f32, r: f32, slope: f32) -> f32 {
    let root = slope * slope + 2.0 * rise / r;
    if root < 0.0 {
        return -1.0;
    }
    return 2.0 * rise / (slope + select(-1.0, 1.0, rise >= 0.0) * sqrt(root));
}

/// The top of layer `i`: that of its tallest towers where it has some, else that of its body.
fn layer_top(i: u32) -> f32 {
    return select(values.cloud_layers[i].heights.y, values.cloud_layers[i].heights.z, values.cloud_layers[i].shape.w > 0.0);
}

/// The stretch of the light's way that the light march has to read, from height `h`: in `x` the way
/// to the side of the layers around it, in `y` the way to the next layer above, 0 for none near, and
/// in `z` the way through that layer. A point outside every layer starts at the next one, `w` away.
fn light_slab(h: f32, r: f32, slope: f32) -> vec4f {
    let count = u32(values.layered.y);
    var low = h;
    var high = h;
    var inside = false;
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        if heights.w > 0.0 && heights.x <= high && layer_top(i) >= low {
            inside = true;
            low = min(low, heights.x);
            high = max(high, layer_top(i));
        }
    }
    let longest = LIGHT_REACH;
    var own = longest;
    if !inside && slope <= 0.0 {
        return vec4f(own, 0.0, 0.0, 0.0);
    }
    let up = reach_height(max(high - h, 1e-4), r, slope);
    if up > 0.0 {
        own = min(own, up);
    }
    // A light from below leaves through the base. A ray that only grazes the base comes back into
    // the cloud within the reach, so it counts as one that stays.
    if slope * -2.0 * r > longest {
        let down = reach_height(min(low - h, -1e-4), r, slope);
        if down > 0.0 {
            own = min(own, down);
        }
        return vec4f(own, 0.0, 0.0, 0.0);
    }
    var base = 1e9;
    var top = 0.0;
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        if heights.w > 0.0 && heights.x > high && heights.x < base {
            base = heights.x;
            top = layer_top(i);
        }
    }
    if top <= base {
        return vec4f(own, 0.0, 0.0, 0.0);
    }
    let start = reach_height(base - h, r, slope);
    if start <= 0.0 || start > longest {
        return vec4f(own, 0.0, 0.0, 0.0);
    }
    let end = reach_height(top - h, r, slope);
    if !inside {
        return vec4f(min(end - start, longest), 0.0, 0.0, start);
    }
    return vec4f(own, start, min(end, longest) - start, 0.0);
}

/// The optical depth from `p`, relative to the planet's center, toward the unit direction
/// `toward`, through every volumetric layer, in `steps` reads of the field at `footprint` kilometres
/// and coarser along the way, up to [`LIGHT_DEPTH_LIMIT`]. The steps grow along the way and together
/// span the layer that the point stands in: longer steps would jump over a thin layer from some
/// points and hit it from others, which draws hard edges on its base. A march that stops early
/// counts no more than one that goes on, so no edge shows between the two. `camera` is the camera's
/// place relative to the planet's center, which the field's places count from.
fn depth_toward(p: vec3f, toward: vec3f, camera: vec3f, footprint: f32, steps: u32) -> f32 {
    let bottom = values.air.ground.w;
    let r = length(p);
    let slab = light_slab(r - bottom, r, dot(p, toward) / r);
    let near = steps == LIGHT_STEPS;
    let reads = steps - select(0u, 1u, near && slab.y > 0.0);
    // The steps grow by one ratio: the full growth for the whole reach, and 1 for a short one.
    let count = f32(reads);
    let longest = select(LIGHT_REACH_FAR, LIGHT_REACH, near);
    let reach = min(slab.x, longest);
    let even = LIGHT_EVEN * count;
    let ratio = pow(LIGHT_GROWTH, log2(max(reach / even, 1.0)) / log2(longest / even));
    let sum = select((pow(ratio, count) - 1.0) / (ratio - 1.0), count, ratio < 1.001);
    var depth = 0.0;
    var travelled = slab.w;
    var stride = reach / sum;
    for (var k = 0u; k < reads; k++) {
        let at = p + toward * (travelled + stride * 0.5);
        let h = length(at) - bottom;
        depth +=
            density_at((at - camera).xz, h, max(footprint, stride * 0.25), travelled, false).density *
            stride;
        if depth >= LIGHT_DEPTH_LIMIT {
            break;
        }
        travelled += stride;
        stride *= ratio;
    }
    // One read stands for the next layer up, over the stretch that the light crosses in it.
    if reads < steps && depth < LIGHT_DEPTH_LIMIT {
        let at = p + toward * (slab.y + 0.5 * slab.z);
        depth +=
            density_at((at - camera).xz, length(at) - bottom, max(footprint, slab.z * 0.25), slab.y, false).density *
            slab.z;
    }
    return min(depth, LIGHT_DEPTH_LIMIT);
}

/// The air between the camera at `camera_height` kilometres up and a cloud `t` kilometres along the
/// unit ray `d` at `cloud_height` kilometres up: in `a` the share of the cloud's light that it lets
/// through, and in `rgb` the sky's own light that it adds for an opaque cloud, at the factor of the
/// air.
fn haze_over(d: vec3f, t: f32, camera_height: f32, cloud_height: f32) -> vec4f {
    let strength = values.layered_motion.z;
    let medium = medium_at(values.air, max((camera_height + cloud_height) * 0.5, 0.0));
    let through = exp(-medium.extinction * (t * strength));
    let seen = dot(through, LUMINANCE);
    // The air between the camera and a cloud scatters the sky's light down onto it. Its color is
    // therefore the sky just above the horizon, not the sky in the view's own direction, which
    // looks at the dark ground when the view is turned down onto a sea of cloud.
    let above = normalize(vec3f(d.x, 0.12, d.z));
    return vec4f(sky_view(above) * (1.0 - seen), seen);
}

/// The light that a cloud scatters toward the camera at `t` kilometres along the view, where its
/// extinction per kilometre is `extinction`, it sits `body_up` up its body, and it keeps `ao` of
/// the open light: direct sunlight and moonlight, scattered once through the cloud and many times,
/// and the sky's light above and below. A crease keeps less of both.
fn cloud_light(
    d: vec3f,
    camera: vec3f,
    t: f32,
    footprint: f32,
    extinction: f32,
    body_up: f32,
    crest: f32,
    face: f32,
    fade: f32,
    ao: f32,
    sun: vec3f,
    moon: vec3f,
    sun_phase: f32,
    moon_phase: f32,
    zenith: vec3f,
    under: vec3f,
) -> vec3f {
    let p = camera + d * t;
    let r = length(p);
    let up = p / r;
    let light_steps = select(LIGHT_STEPS, LIGHT_STEPS / 2u, t > 40.0);
    let sun_light = light_at(sun, values.sun.w, r, up);
    let moon_light = light_at(moon, values.moon.w, r, up);
    // One march toward the light that lights the cloud more shades both: the sun is down before the
    // moon's light counts, so the weaker one adds next to nothing.
    let sunlit = dot(sun_light - moon_light, LUMINANCE) >= 0.0;
    let depth = depth_toward(p, select(moon, sun, sunlit), camera, footprint, light_steps);
    // Light scattered once, through the cloud toward the light, and light scattered many times,
    // which the cloud lets through more readily and spreads evenly. Little of the light scattered
    // many times leaves the thin edge that faces the light.
    let once = exp(-depth);
    let powder = 1.0 - exp(-extinction * 0.06);
    let many = exp(-depth * 0.25) * powder * (MANY_SCATTERING / (4.0 * PI));
    let sun_shade = mix(AO_SUN_FLOOR, 1.0, ao) * mix(1.0, crest * face, fade);
    let sky_shade = mix(AO_SKY_FLOOR, 1.0, ao) * mix(1.0, crest, fade);
    let direct =
        (sun_light * (sun_phase * once + many) + moon_light * (moon_phase * once + many)) * sun_shade;
    let sky = (zenith * mix(SKY_BASE, SKY_TOP, body_up) + under * SKY_BELOW) * sky_shade;
    return direct + sky;
}

/// One slab of the cloud march, from `t0` to `t1` kilometres along the view, where the cloud's
/// extinction per kilometre is `sigma0` and `sigma1` at its ends and `light` is the light that
/// reaches it, blended across it by the march: adds the light that the slab scatters to
/// `scattered`, weighted at its entry, and reduces the transmittance by the slab's optical depth.
/// A long slab takes a middle read as well, so a thin sheet inside it is not lost, and the three
/// reads integrate by Simpson's rule. `footprint` is the pixel's width at the entry, in kilometres.
fn cloud_slab(
    d: vec3f,
    camera: vec3f,
    footprint: f32,
    t0: f32,
    t1: f32,
    sigma0: f32,
    sigma1: f32,
    light: vec3f,
    scattered: ptr<function, vec3f>,
    weighted: ptr<function, f32>,
    transmittance: ptr<function, f32>,
) {
    let length_km = t1 - t0;
    if length_km <= 0.0 {
        return;
    }
    // A long slab reads its middle too. A thin sheet can lie wholly inside it, with clear air at
    // both ends, and only the middle read finds it. The three reads give the slab's optical depth
    // by Simpson's rule, which is fourth-order in the slab's length.
    var extinction = 0.5 * (sigma0 + sigma1);
    if length_km > 0.25 {
        let middle = 0.5 * (t0 + t1);
        let mid_footprint = footprint * middle / max(t0, 1e-4);
        let at = density_at(
            (d * middle).xz,
            length(camera + d * middle) - values.air.ground.w,
            mid_footprint,
            middle,
            true,
        );
        let sigma_middle = at.density * (1.0 - handover_at(middle));
        extinction = (sigma0 + 4.0 * sigma_middle + sigma1) / 6.0;
    }
    if extinction <= 1e-5 {
        return;
    }
    // The slab's light, summed over its length as the transmittance falls across it, so a slab
    // never adds more light than its length can hold.
    let absorbed = exp(-extinction * length_km);
    let share = *transmittance * (1.0 - absorbed);
    *scattered += light * share;
    *weighted += t0 * share;
    *transmittance *= absorbed;
}

/// The clouds of every volumetric layer along the unit ray `d`, as light premultiplied by their
/// opacity in `rgb` and their opacity in `w`, before the air's haze, for a march of `steps` through
/// a pixel `pixel` radians wide. The march reads the field at both ends of each step and enters a
/// body through short steps that place its soft edge where the field puts it, rather than where a
/// step boundary falls. `distance` receives the clouds' distance, weighted by the light that each
/// step adds.
fn march_layers(d: vec3f, steps: u32, pixel: f32, distance: ptr<function, f32>) -> vec4f {
    let bottom = values.air.ground.w;
    let height = values.layered.z;
    let count = u32(values.layered.y);
    var low = 1e9;
    var high = -1e9;
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        if heights.y > heights.x && heights.w > 0.0 {
            low = min(low, heights.x);
            high = max(high, heights.z);
        }
    }
    if steps == 0u || high <= low {
        return vec4f(0.0);
    }
    let camera = vec3f(0.0, bottom + height, 0.0);
    // The stretch of the ray inside the shell that holds the layers, up to the ground.
    let inner = sphere_hits(camera, d, bottom + low);
    let outer = sphere_hits(camera, d, bottom + high);
    let ground = sphere_hits(camera, d, bottom);
    var near = 0.0;
    var far = 0.0;
    if height > high {
        if outer.x < 0.0 {
            return vec4f(0.0);
        }
        near = outer.x;
        far = select(outer.y, inner.x, inner.x > 0.0);
    } else if height < low {
        if ground.x > 0.0 || inner.y < 0.0 {
            return vec4f(0.0);
        }
        near = inner.y;
        far = outer.y;
    } else {
        far = select(outer.y, inner.x, inner.x > 0.0);
    }
    far = min(far, MARCH_FARTHEST);
    if far <= near {
        return vec4f(0.0);
    }
    let span = far - near;
    // Long stretches take more steps, up to twice the setting, and their steps lengthen with
    // distance as a pixel's footprint grows.
    let count_steps = steps + u32(f32(steps) * clamp((span - 5.0) / 35.0, 0.0, 1.0));
    let bend = clamp((span - 10.0) / 40.0, 0.0, 1.0);
    let sun = values.sun.xyz;
    let moon = values.moon.xyz;
    let sun_phase = cloud_phase(dot(d, sun));
    let moon_phase = cloud_phase(dot(d, moon));
    let zenith = cloud_sky_light(sky_view(vec3f(0.0, 1.0, 0.0)));
    let under = sky_view(vec3f(0.0, -1.0, 0.0));
    // Where a body's density ramp starts and ends, from the cloud style.
    let band = edge_ramp(clamp(values.cloud_place.z, 0.0, 1.0));
    let edge_start = band.x;
    let edge_end = band.y;
    // Toward a light the march goes on through a cloud that the light still shines through.
    let toward = max(dot(d, sun), dot(d, moon)) > CLOUD_GLOW_NEAR;
    let opaque = select(0.01, CLOUD_GLOW_ENDS, toward);
    var transmittance = 1.0;
    var scattered = vec3f(0.0);
    var weighted = 0.0;
    var t0 = near;
    var here = density_at((d * t0).xz, length(camera + d * t0) - bottom, pixel * t0, t0, true);
    var sigma0 = here.density * (1.0 - handover_at(t0));
    // The light reads the smooth surface's extinction, so the island's sharp heads and creases
    // reach the alpha and the silhouette but not the light's own density terms.
    var smooth0 = here.light * (1.0 - handover_at(t0));
    var refined = false;
    var entry_hit = -1e9;
    var shade_crest = 1.0;
    var shade_face = 1.0;
    var surface_solid = 0.0;
    var bubbles = 0u;
    // The coarse bracket's own first entry, which is stable from frame to frame in a fixed preset.
    // The fine walk may jump to a neighbouring lobe between frames; it is accepted only near it.
    var coarse_hit = -1.0;
    if (values.cloud_layers[0].shape.w > 0.0) {
        var p0 = near;
        var s0 = density_at((d * p0).xz, length(camera + d * p0) - bottom, pixel * p0, p0, true);
        for (var k = 1u; k <= count_steps; k++) {
            let u = f32(k) / f32(count_steps);
            let p1 = near + span * mix(u, u * u, bend);
            let s1 = density_at((d * p1).xz, length(camera + d * p1) - bottom, pixel * p1, p1, true);
            if (s0.smooth_ramp < edge_start && s1.smooth_ramp >= edge_start) {
                var lo = p0;
                var hi = p1;
                let lo_f = s0.smooth_ramp - edge_start;
                let hi_f = s1.smooth_ramp - edge_start;
                var c = lo - lo_f * (hi - lo) / max(hi_f - lo_f, 1e-6);
                c = clamp(c, lo, hi);
                for (var b = 0u; b < 2u; b++) {
                    let at = density_at(
                        (d * c).xz,
                        length(camera + d * c) - bottom,
                        pixel * c,
                        c,
                        true,
                    );
                    if (at.smooth_ramp >= edge_start) {
                        hi = c;
                    } else {
                        lo = c;
                    }
                    c = 0.5 * (lo + hi);
                }
                coarse_hit = c;
                break;
            }
            p0 = p1;
            s0 = s1;
        }
    }
    // The first body crossing, found by a fixed-step walk from the near end, so a coarse step
    // cannot skip a narrow island lobe and take the surface on a grid-dependent band.
    if (values.cloud_layers[0].shape.w > 0.0) {
        let walk = 0.016;
        var lo = near;
        var lo_sample = density_at((d * lo).xz, length(camera + d * lo) - bottom, pixel * lo, lo, true);
        var hi = lo;
        var found = false;
        for (var w = 0u; w < 1024u; w++) {
            hi = lo + walk;
            if (hi >= far) {
                break;
            }
            let at = density_at((d * hi).xz, length(camera + d * hi) - bottom, pixel * hi, hi, true);
            if (lo_sample.ramp < edge_start && at.ramp >= edge_start) {
                found = true;
                break;
            }
            lo = hi;
            lo_sample = at;
        }
        if (found) {
            for (var b = 0u; b < 8u && (hi - lo) > 0.006; b++) {
                let mid = 0.5 * (lo + hi);
                let at = density_at(
                    (d * mid).xz,
                    length(camera + d * mid) - bottom,
                    pixel * mid,
                    mid,
                    true,
                );
                if (at.ramp >= edge_start) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            var hit = 0.5 * (lo + hi);
            if (coarse_hit >= 0.0 && abs(hit - coarse_hit) > 0.045) {
                hit = coarse_hit;
            }
            let entry = density_at(
                (d * hit).xz,
                length(camera + d * hit) - bottom,
                pixel * hit,
                hit,
                true,
            );
            // Only a tower's body takes the surface; a deck crossing keeps the volumetric path.
            if (entry.gate > 0.05
                && length(camera + d * hit) - bottom > values.cloud_layers[0].heights.y + 0.30) {
                let sh = surface_shade(
                    (d * hit).xz,
                    length(camera + d * hit) - bottom,
                    pixel * hit,
                    d,
                    sun,
                );
                shade_crest = sh.x;
                shade_face = sh.y;
                let pre_body = clamp(
                    entry.density / max(values.cloud_layers[0].shape.x, 1e-4),
                    0.0,
                    1.0,
                );
                surface_solid = smoothstep(SOLID_LO, SOLID_HI, pre_body);
                let smooth_hit = entry.light * (1.0 - handover_at(hit));
                let surface_light = cloud_light(
                    d,
                    camera,
                    hit,
                    pixel * hit,
                    smooth_hit,
                    entry.up,
                    shade_crest,
                    shade_face,
                    1.0,
                    1.0,
                    sun,
                    moon,
                    sun_phase,
                    moon_phase,
                    zenith,
                    under,
                );
                if (surface_solid > 0.0) {
                    let alpha = SURFACE_ALPHA * surface_solid;
                    scattered += surface_light * alpha;
                    weighted += hit * alpha;
                    transmittance = 1.0 - alpha;
                    entry_hit = hit;
                    refined = true;
                    t0 = hit;
                    here = entry;
                    sigma0 = entry.density * (1.0 - surface_solid) * (1.0 - handover_at(hit));
                    smooth0 = smooth_hit;
                }
            }
        }
    }
    // Start the coarse march at the first step that ends past the surface.
    var start_k = 1u;
    if (refined) {
        while (start_k < count_steps) {
            let uu = f32(start_k) / f32(count_steps);
            if (near + span * mix(uu, uu * uu, bend) > t0 + 1e-4) {
                break;
            }
            start_k++;
        }
    }
    for (var k = start_k; k <= count_steps; k++) {
        let u = f32(k) / f32(count_steps);
        let t1 = near + span * mix(u, u * u, bend);
        let next = density_at((d * t1).xz, length(camera + d * t1) - bottom, pixel * t1, t1, true);
        let vol = select(1.0, 1.0 - surface_solid, refined);
        var sigma1 = next.density * vol * (1.0 - handover_at(t1));
        let smooth1 = next.light * (1.0 - handover_at(t1));
        let c0 = t0;
        // Once per ray, where the view first enters a body, a coarse step can straddle the whole
        // soft edge. Place the edge by a secant and a few bisections, then walk it in short steps.
        // A low sun lights only the lowest metres of a base, so an edge placed roughly shows there as
        // ragged specks of light.
        if (!refined && here.smooth_ramp < edge_start && next.smooth_ramp >= edge_start) {
            refined = true;
            // The crossing of the density ramp that starts the body.
            var lo_t = t0;
            var lo_f = here.smooth_ramp - edge_start;
            var hi_t = t1;
            var hi_f = next.smooth_ramp - edge_start;
            var hit = lo_t - lo_f * (hi_t - lo_t) / max(hi_f - lo_f, 1e-6);
            hit = clamp(hit, lo_t, hi_t);
            for (var b = 0u; b < ENTRY_HALVINGS; b++) {
                let at = density_at(
                    (d * hit).xz,
                    length(camera + d * hit) - bottom,
                    pixel * hit,
                    hit,
                    true,
                );
                let f = at.smooth_ramp - edge_start;
                if (f >= 0.0) {
                    hi_t = hit;
                    hi_f = f;
                } else {
                    lo_t = hit;
                    lo_f = f;
                }
                hit = 0.5 * (lo_t + hi_t);
            }
            let entry = density_at(
                (d * hit).xz,
                length(camera + d * hit) - bottom,
                pixel * hit,
                hit,
                true,
            );
            let sigma_hit = entry.density * (1.0 - handover_at(hit));
            let smooth_hit = entry.light * (1.0 - handover_at(hit));
            entry_hit = hit;
            // The surface is taken only by the fixed-step walk above; every crossing here keeps
            // the pre-entry slab and the volumetric interior.
            if (surface_solid <= 0.0) {
                let before = cloud_light(
                    d,
                    camera,
                    c0,
                    pixel * c0,
                    smooth0,
                    here.up,
                    shade_crest,
                    shade_face,
                    0.0,
                    0.5 * (here.occlusion + entry.occlusion),
                    sun,
                    moon,
                    sun_phase,
                    moon_phase,
                    zenith,
                    under,
                );
                cloud_slab(
                    d,
                    camera,
                    pixel * c0,
                    c0,
                    hit,
                    sigma0,
                    sigma_hit,
                    before,
                    &scattered,
                    &weighted,
                    &transmittance,
                );
            }
            if (surface_solid > 0.0) {
                let surface_light = cloud_light(
                    d,
                    camera,
                    hit,
                    pixel * hit,
                    smooth_hit,
                    entry.up,
                    shade_crest,
                    shade_face,
                    1.0,
                    1.0,
                    sun,
                    moon,
                    sun_phase,
                    moon_phase,
                    zenith,
                    under,
                );
                let alpha = SURFACE_ALPHA * surface_solid;
                let share = transmittance * alpha;
                scattered += surface_light * share;
                weighted += hit * share;
                transmittance *= 1.0 - alpha;
            }
            // The edge's own reach: how far the ramp takes to climb its width at the local slope.
            let slope = max(abs(next.smooth_ramp - here.smooth_ramp) / max(t1 - t0, 1e-4), 1e-4);
            let reach = min(max((edge_end - edge_start) / slope, 1e-4), max(t1 - hit, 0.0));
            var fine = hit;
            var fine_sigma = sigma_hit;
            var fine_smooth = smooth_hit;
            var fine_up = entry.up;
            var fine_ramp = entry.smooth_ramp;
            var fine_ao = entry.occlusion;
            var fine_gate = entry.gate;
            var fine_here = entry;
            for (var j = 0u; j < 4u && fine < hit + reach; j++) {
                let t_fine = min(fine + max(reach * 0.5, 1e-3), hit + reach);
                let at = density_at(
                    (d * t_fine).xz,
                    length(camera + d * t_fine) - bottom,
                    pixel * t_fine,
                    t_fine,
                    true,
                );
                let sigma_fine = at.density * (1.0 - surface_solid) * (1.0 - handover_at(t_fine));
                let smooth_fine = at.light * (1.0 - handover_at(t_fine));
                let step_light = cloud_light(
                    d,
                    camera,
                    fine,
                    pixel * fine,
                    fine_smooth,
                    fine_up,
                    shade_crest,
                    shade_face,
                    1.0 - smoothstep(0.0, 0.25, fine - entry_hit),
                    0.5 * (fine_ao + at.occlusion),
                    sun,
                    moon,
                    sun_phase,
                    moon_phase,
                    zenith,
                    under,
                );
                cloud_slab(
                    d,
                    camera,
                    pixel * fine,
                    fine,
                    t_fine,
                    fine_sigma,
                    sigma_fine,

                    step_light,
                    &scattered,
                    &weighted,
                    &transmittance,
                );
                fine = t_fine;
                fine_sigma = sigma_fine;
                fine_smooth = smooth_fine;
                fine_up = at.up;
                fine_ramp = at.smooth_ramp;
                fine_ao = at.occlusion;
                fine_gate = at.gate;
                fine_here = at;
                if (transmittance < 0.3) {
                    break;
                }
            }
            // Resume the coarse grid where the short steps ended.
            t0 = fine;
            sigma0 = fine_sigma;
            smooth0 = fine_smooth;
            here = fine_here;
            sigma1 *= 1.0 - surface_solid;
        }
        // A slab in a body's soft edge is cloud seen nearly edge-on: its light changes across its
        // own length, so read it in shorter pieces or the view bands along the step boundaries.
        // Sheets wholly inside a body keep their coarse slab. The budget bounds the work.
        let tau = 0.5 * (sigma0 + sigma1) * (t1 - t0);
        let in_edge = min(here.smooth_ramp, next.smooth_ramp) < edge_end;
        if (bubbles < 12u && in_edge && tau > 0.0 && exp(-tau) > 0.3 && max(sigma0, sigma1) > 1e-4) {
            bubbles += 1u;
            let step = (t1 - t0) / 4.0;
            var fine = t0;
            var fine_sigma = sigma0;
            var fine_ramp = here.smooth_ramp;
            var fine_light = smooth0;
            var fine_up = here.up;
            var fine_ao = here.occlusion;
            for (var j = 0u; j < 4u; j++) {
                let t_fine = select(t1, fine + step, j < 3u);
                let at = density_at(
                    (d * t_fine).xz,
                    length(camera + d * t_fine) - bottom,
                    pixel * t_fine,
                    t_fine,
                    true,
                );
                let sigma_fine = at.density * (1.0 - surface_solid) * (1.0 - handover_at(t_fine));
                let piece_light = cloud_light(
                    d,
                    camera,
                    fine,
                    pixel * fine,
                    fine_light,
                    fine_up,
                    shade_crest,
                    shade_face,
                    1.0 - smoothstep(0.0, 0.25, fine - entry_hit),
                    0.5 * (fine_ao + at.occlusion),
                    sun,
                    moon,
                    sun_phase,
                    moon_phase,
                    zenith,
                    under,
                );
                cloud_slab(
                    d,
                    camera,
                    pixel * fine,
                    fine,
                    t_fine,
                    fine_sigma,
                    sigma_fine,

                    piece_light,
                    &scattered,
                    &weighted,
                    &transmittance,
                );
                fine = t_fine;
                fine_sigma = sigma_fine;
                fine_ramp = at.smooth_ramp;
                fine_light = at.light * (1.0 - handover_at(t_fine));
                fine_up = at.up;
                fine_ao = at.occlusion;
            }
        } else if (0.5 * (sigma0 + sigma1) > 1e-5) {
            cloud_slab(
                d,
                camera,
                pixel * t0,
                t0,
                t1,
                sigma0,
                sigma1,
                cloud_light(
                    d,
                    camera,
                    t0,
                    pixel * t0,
                    smooth0,
                    here.up,
                    shade_crest,
                    shade_face,
                    1.0 - smoothstep(0.0, 0.25, t0 - entry_hit),
                    0.5 * (here.occlusion + next.occlusion),
                    sun,
                    moon,
                    sun_phase,
                    moon_phase,
                    zenith,
                    under,
                ),
                &scattered,
                &weighted,
                &transmittance,
            );
        }
        t0 = t1;
        sigma0 = sigma1;
        smooth0 = smooth1;
        here = next;
        if (transmittance < opaque) {
            break;
        }
    }
    let alpha = 1.0 - transmittance;
    *distance = select(0.0, weighted / max(alpha, 1e-6), alpha > 0.0);
    return vec4f(scattered, alpha);
}

/// The share of a volumetric layer that its plane draws at `t` kilometres along a ray, from 0
/// inside the march's reach to 1 past it.
fn handover_at(t: f32) -> f32 {
    return smoothstep(MARCH_FARTHEST * (1.0 - MARCH_HANDOVER), MARCH_FARTHEST, t);
}

/// The planes along the unit ray `d`, as premultiplied light and opacity after the air's haze,
/// through a pixel `pixel` radians wide: each sheet, a layer of no thickness, and each volumetric
/// layer past the march's reach, as the plane that the tiers without a march draw, lit by the
/// light at its own height. The result holds the planes nearer than `marched`, the distance of the
/// march's clouds, and `behind` those beyond it.
fn plane_layers(d: vec3f, pixel: f32, marched: f32, behind: ptr<function, vec4f>) -> vec4f {
    let bottom = values.air.ground.w;
    let height = values.layered.z;
    let camera = vec3f(0.0, bottom + height, 0.0);
    let count = u32(values.layered.y);
    let seed = u32(values.layered.w) * 4u;
    let sun_phase = cloud_phase(dot(d, values.sun.xyz));
    let moon_phase = cloud_phase(dot(d, values.moon.xyz));
    let zenith = cloud_sky_light(sky_view(vec3f(0.0, 1.0, 0.0)));
    let many = MANY_SCATTERING / (4.0 * PI);
    var front = vec4f(0.0);
    var back = vec4f(0.0);
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        let body = heights.y > heights.x;
        // The pixel's footprint, as the march reads it.
        let plane = cloud_plane(values.cloud_layers[i], height, bottom, d, pixel, seed + i);
        let opacity = plane.y * select(1.0, handover_at(plane.x), body);
        if opacity <= 0.0 {
            continue;
        }
        let p = camera + d * plane.x;
        let r = length(p);
        let up = p / r;
        let sun = light_at(values.sun.xyz, values.sun.w, r, up);
        let moon = light_at(values.moon.xyz, values.moon.w, r, up);
        // A sheet scatters the light once and evenly. A body scatters it many times, more on the
        // side that faces the light, and only its thin edge lets the light through toward the
        // camera, as the march lights it.
        let above = height > (heights.x + heights.y) * 0.5;
        let shade = select(mix(1.0, 0.4, plane.z), mix(0.85, 1.0, plane.z), above);
        let through = select(1.0, 1.0 - plane.z, body);
        let even = select(0.6 / (4.0 * PI), many * shade, body);
        let lit = sun * (sun_phase * through + even)
            + moon * (moon_phase * through + even)
            + zenith * select(SKY_TOP, mix(SKY_BASE, SKY_TOP, shade), body);
        let haze = haze_over(d, plane.x, height, (heights.x + heights.y) * 0.5);
        let color = vec4f(lit * haze.a + haze.rgb, 1.0) * opacity;
        if marched > 0.0 && plane.x < marched {
            front += color * (1.0 - front.a);
        } else {
            back += color * (1.0 - back.a);
        }
    }
    *behind = back;
    return front;
}

/// The layered clouds toward the unit direction `d`, as light premultiplied by their opacity in
/// `rgb` and their opacity in `w`, for a march of `steps` through a pixel `pixel` radians wide.
fn layered_clouds(d: vec3f, steps: u32, pixel: f32) -> vec4f {
    var distance = 0.0;
    var clouds = march_layers(d, steps, pixel, &distance);
    if clouds.a > 0.0 {
        let bottom = values.air.ground.w;
        let height = values.layered.z;
        let at = length(vec3f(0.0, bottom + height, 0.0) + d * distance) - bottom;
        let haze = haze_over(d, distance, height, at);
        clouds = vec4f(clouds.rgb * haze.a + haze.rgb * clouds.a, clouds.a);
    }
    var behind = vec4f(0.0);
    let front = plane_layers(d, pixel, select(0.0, distance, clouds.a > 0.0), &behind);
    clouds += behind * (1.0 - clouds.a);
    return front + clouds * (1.0 - front.a);
}

/// The march's steps for the setting `steps`, up to the count that the finest reference spends.
fn layered_steps(steps: u32) -> u32 {
    return min(u32(f32(steps) * STEP_FACTOR), MOST_STEPS);
}

/// The width of the pixel about the unit direction `d`, in radians. Call it where every pixel of
/// the draw runs it, as screen-space derivatives need.
fn pixel_width(d: vec3f) -> f32 {
    return max(length(dpdx(d)), length(dpdy(d)));
}

#ifndef SHADOW_MAP
/// `clouds` as [`layered_clouds`] gives them toward the unit direction `d`, with the glow of the sun
/// and the moon behind them. The glow stays with its light while the clouds drift, so the draw adds
/// it, and the history holds the clouds alone. The clouds' own light already holds the wide light that
/// one turn in a drop sends to the camera. The glow stays under the share of that light that the
/// cloud lets through, so it is gone in a thick one.
fn with_glow(clouds: vec4f, d: vec3f) -> vec4f {
    let sun_cos = dot(d, values.sun.xyz);
    let moon_cos = dot(d, values.moon.xyz);
    if max(sun_cos, moon_cos) <= CLOUD_GLOW_NEAR {
        return clouds;
    }
    let up = vec3f(0.0, 1.0, 0.0);
    let r = values.air.ground.w + values.layered.z;
    let left = 1.0 - clouds.a;
    let once = -left * log(max(left, CLOUD_GLOW_ENDS));
    let sun_wide = cloud_phase(sun_cos) * once;
    let moon_wide = cloud_phase(moon_cos) * once;
    let sun_glow =
        min(cloud_glow(sun_cos, clouds.a, sun_wide, cloud_slant(d.y, values.sun.y)), sun_wide);
    let moon_glow =
        min(cloud_glow(moon_cos, clouds.a, moon_wide, cloud_slant(d.y, values.moon.y)), moon_wide);
    let through = light_at(values.sun.xyz, values.sun.w, r, up) * sun_glow
        + light_at(values.moon.xyz, values.moon.w, r, up) * moon_glow;
    return vec4f(clouds.rgb + through, clouds.a);
}

/// The color that the draw blends over the sky at fragment position `position` for `clouds`, as
/// `layered_clouds` gives them, toward the unit `direction`.
fn blended(clouds: vec4f, direction: vec3f, position: vec2f) -> vec4f {
    let scale = values.view.z * frame.output.exposure;
    // The clouds take the fog that the sky behind them takes, so they fade into the same haze.
    let cloud = null3d::fog::fogged_cloud(
        frame.fog,
        clouds,
        scale,
        direction,
        frame.camera_range.y,
        frame.sun_direction.xyz,
        frame.sun_color.xyz,
    );
    let color =
        null3d::tonemap::finish(
            cloud.rgb,
            position,
            frame.occlusion.y,
            frame.output,
            frame.target_size.xy,
            frame.vignette,
        );
    // Blending adds the premultiplied light over the sky and keeps the rest of the sky.
    return vec4f(color.rgb * cloud.a, cloud.a);
}

/// A view that keeps no cloud history: the march in the draw itself, with each pixel's start held
/// still, so the steps show no moving pattern, and the noise filtered over the whole pixel.
@fragment
fn fs(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    let pixel = pixel_width(direction);
    let clouds = layered_clouds(direction, layered_steps(in.steps), pixel);
    return blended(with_glow(clouds, direction), direction, in.clip.xy);
}
#endif

@vertex
fn vs_accumulate(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

#ifndef SHADOW_MAP
/// The camera's cloud step: this frame's march at the pixel, blended into the history. Clouds that
/// come near a light march in every frame. The reference march reads the field's full detail.
@fragment
fn fs_accumulate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let ray = cloud_ray(position.xy, frame.camera_position);
    let pixel = pixel_width(ray.center);
    let nears = cloud_nears_light(ray.center, values.sun.xyz, values.moon.xyz);
    let turn = cloud_marches(vec2u(position.xy));
    if !turn && !nears {
        return cloud_kept(ray.center, position.xy);
    }
    let history = cloud_values();
    let detail = select(pixel, 0.0, history.blend.z >= 0.5);
    let clouds = layered_clouds(ray.direction, layered_steps(u32(values.view.w)), detail);
    return cloud_accumulate(clouds, ray.center, position.xy, turn, nears);
}

/// The camera's draw over the sky: the clouds that the cloud step left at the pixel.
@fragment
fn fs_composite(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    return blended(with_glow(cloud_stored(in.clip.xy), direction), direction, in.clip.xy);
}
#else
/// The values of the map of the clouds' shadows, as the renderer's `cloud_shadow` module writes them.
struct CloudShadowMap {
    /// Where the ray of the map's corner meets the scene's height 0, along x and z, from where the
    /// middle ray does, or from the scene's origin for clouds that the sky draws without a height,
    /// then the width of a texel, and that height above the ground, in kilometres.
    corner: vec4f,
    /// How far that place moves for each texel along the map's two sides.
    steps: vec4f,
    /// How far a sun ray runs along x and z for each unit it climbs, the length of its path, and the
    /// height, in kilometres, of the clouds that the sky draws without one.
    sun: vec4f,
    /// How much of the light that the clouds scatter each layer leaves out, from 0 to 1.
    scattered: vec4f,
}

/// The fewest steps through a layer's shadow, and the most, which the rays of a low sun take.
const SHADOW_STEPS: f32 = 12.0;
const MOST_SHADOW_STEPS: f32 = 32.0;
/// The optical depth, at a density of 1, of a unit of the field that draws the clouds without a
/// height, by which the sky hides what lies behind them.
const PLAIN_DEPTH: f32 = 12.0;
/// The share of the light that a droplet scatters does not keep its way: one less the mean cosine of
/// the angle that a water cloud turns it by.
const TURNED_BACK: f32 = 0.135;

/// The optical depth straight up of the clouds that the sky draws without a height, along the ray
/// that meets the map's plane at `ground`. Such clouds follow the camera, as a picture on the sky
/// does. Their shadows stay with the scene in place of that: each lies as if the camera stood at the
/// origin. The tier that marches these clouds casts the shadows of the marched slab, and the other
/// tiers cast those of the flat layer.
fn plain_shade(ground: vec2f) -> f32 {
    if values.clouds.z <= 0.0 {
        return 0.0;
    }
    let height = max(shadow_map.sun.w, 0.01);
    if values.view.w > 0.0 {
        let texel = shadow_map.corner.z;
        let run = length(shadow_map.sun.xy) * height;
        let steps = clamp(ceil(run / max(texel, 0.05)), SHADOW_STEPS, MOST_SHADOW_STEPS);
        let foot = ground - shadow_map.sun.xy * shadow_map.corner.w;
        let field = CloudField(values.clouds, values.cloud_place.xy);
        return cloud_depth_along(foot / height, shadow_map.sun.xy, texel / height, field, steps);
    }
    let across = ground + shadow_map.sun.xy * (height - shadow_map.corner.w);
    let toward = normalize(vec3f(across.x, height, across.y));
    // The sky fades its clouds and their detail out toward the horizon, which no shadow has.
    let detail = shadow_map.corner.z / height * toward.y * toward.y;
    let cover = cloud_cover(toward, values.clouds, values.cloud_place, detail);
    let mask = cover.mask / max(cover.horizon_fade, 1e-4);
    return max(cover.density - cover.threshold, 0.0) * PLAIN_DEPTH * values.clouds.w * mask;
}

/// The optical depth of layer `i` straight up, taken along the ray that meets the map's
/// plane at `ground`, a place across it relative to the camera, in kilometres. A body that the sky
/// marches is marched here through the same field, with the detail that erodes its edge, so a shadow is
/// no wider than its cloud. A sheet, and a body that the sky draws as a plane, takes the
/// plane's own opacity where the ray crosses it.
fn layer_shade(i: u32, ground: vec2f) -> f32 {
    if values.layered.x <= 0.0 {
        return select(0.0, plain_shade(ground), i == 0u);
    }
    let heights = values.cloud_layers[i].heights;
    if heights.w <= 0.0 {
        return 0.0;
    }
    let slope = shadow_map.sun.xy;
    let texel = shadow_map.corner.z;
    if values.view.w <= 0.0 || heights.y <= heights.x {
        let middle = (heights.x + heights.y) * 0.5;
        let across = ground + slope * (middle - shadow_map.corner.w);
        var layer = values.cloud_layers[i];
        let texels = layer.shape.y;
        layer.place += vec4f(across * texels, 0.0, 0.0);
        layer.weather += vec4f(across * (texels * WEATHER_SCALE), 0.0, 0.0);
        let up = vec3f(0.0, 1.0, 0.0);
        let seed = u32(values.layered.w) * 4u + i;
        let opacity = cloud_plane(layer, 0.0, values.air.ground.w, up, texel / middle, seed).y;
        return -log(max(1.0 - opacity, 1e-3));
    }
    let top = select(heights.y, heights.z, values.cloud_layers[i].shape.w > 0.0);
    let run = length(slope) * (top - heights.x);
    let steps = clamp(ceil(run / max(texel, 0.05)), SHADOW_STEPS, MOST_SHADOW_STEPS);
    let climb = (top - heights.x) / steps;
    let footprint = max(texel, length(slope) * climb * 0.5);
    var depth = 0.0;
    for (var k = 0.5; k < steps; k += 1.0) {
        let h = heights.x + k * climb;
        let across = ground + slope * (h - shadow_map.corner.w);
        depth += layer_density(i, across, h, footprint, 0.0, true).density;
    }
    return depth * climb;
}

/// The light that a cloud of the optical depth `depth` straight up passes on to the ground, as a
/// share of the sun's: the sun's own rays, and the light that the cloud scatters down. A water cloud
/// scatters nearly all its light and most of it forward, so even a thick one passes a good part.
/// This is the two-stream solution of Eddington for a cloud that takes no light. The narrow peak of
/// the light scattered straight on counts as light that kept its way, so no cloud passes more than
/// falls on it. Where the light of the scene's sky holds the share `scattered` of what its clouds
/// scatter, that part is left out here, because it comes from the whole sky and casts no shadow.
fn cloud_passes(depth: f32, scattered: f32) -> f32 {
    let height = 1.0 / shadow_map.sun.z;
    let beam = exp(-depth * TURNED_BACK * (2.0 - TURNED_BACK) * shadow_map.sun.z);
    let passed = 2.0 / 3.0 + height + (2.0 / 3.0 - height) * beam;
    return mix(passed / (4.0 / 3.0 + TURNED_BACK * depth), beam, scattered);
}

/// Texels along each side of the map, and of the block in its first corner that holds the clouds'
/// mean light. No receiver within the shadows' reach reads that corner.
const MAP_TEXELS: f32 = 256.0;
const MEAN_TEXELS: f32 = 4.0;
/// The rays along each side of the square that the mean spans, and half of them, over which a ray's
/// weight falls to 0.
const MEAN_RAYS: f32 = 16.0;
const MEAN_REACH: f32 = 8.0;
/// The clouds' own texels between two rays of the mean: for the layers, a share of the period that
/// their pattern repeats over, so the rays keep their clouds as a layer's place wraps. The rays
/// stand at another place in each cell of the pattern. The clouds without a height
/// vary over wider banks for the size of a cloud, so their rays stand twice as far apart.
const MEAN_SPACING: f32 = 64.0 / 7.0;
/// Where the rays stand between the pattern's own cell borders.
const MEAN_PHASE: f32 = 0.37;

/// The place of layer `i`'s pattern: in `xy` its texels at the map's origin, in `z` its texels in each
/// kilometre, 0 for a layer without clouds, and in `w` the texels between two rays of the mean.
fn mean_pattern(i: u32) -> vec4f {
    if values.layered.x > 0.0 {
        let layer = values.cloud_layers[i];
        let texels = select(0.0, layer.shape.y, layer.heights.w > 0.0);
        return vec4f(layer.place.xy, texels, MEAN_SPACING);
    }
    if i > 0u || values.clouds.z <= 0.0 {
        return vec4f(0.0);
    }
    let elevation = mix(1.0, 0.1, values.cloud_place.x);
    let texels = values.clouds.x * CLOUD_PATTERN_TEXELS / (elevation * max(shadow_map.sun.w, 0.01));
    let speed = select(CLOUD_PATTERN_TEXELS, CLOUD_DRIFT_TEXELS, values.view.w > 0.0);
    let drift = values.cloud_place.y * values.clouds.y * speed;
    return vec4f(drift, drift, texels, MEAN_SPACING * 2.0);
}

/// The light that layer `i` lets through at the map's pixel `position`. In the map's first corner,
/// each texel holds a share of the layer's mean light, and the block's mean is that of all its
/// rays. They span many clouds round the camera and go through the same clouds as the map's own, so land
/// past the map is as dark as the land in it under any kind of cloud. Each ray keeps its place in
/// the clouds as they drift and as the camera moves, and its weight falls to 0 before it leaves, so the
/// mean changes slowly and without a step.
fn layer_light(i: u32, position: vec2f) -> f32 {
    let place = shadow_map.corner.xy
        + shadow_map.steps.xy * position.x
        + shadow_map.steps.zw * position.y;
    let mean = all(position < vec2f(MEAN_TEXELS));
    let pattern = mean_pattern(i);
    if mean && pattern.z <= 0.0 {
        return 1.0;
    }
    let middle = shadow_map.corner.xy
        + (shadow_map.steps.xy + shadow_map.steps.zw) * (MAP_TEXELS * 0.5);
    let start = (middle * pattern.z + pattern.xy) / max(pattern.w, 1.0) - MEAN_PHASE;
    let first = ceil(start) - MEAN_REACH + floor(position);
    let across = select(1.0, MEAN_RAYS / MEAN_TEXELS, mean);
    var light = 0.0;
    // One ray for a texel of the map, and an even share of the square's rays for a texel of the mean.
    for (var ray = 0.0; ray < across * across; ray += 1.0) {
        let row = floor(ray / across);
        let at = first + vec2f(ray - row * across, row) * MEAN_TEXELS;
        let near = 0.5 + 0.5 * cos((at - start) * (PI / MEAN_REACH));
        let spread = ((at + MEAN_PHASE) * pattern.w - pattern.xy) / max(pattern.z, 1e-6);
        let ground = select(place, spread, mean);
        // Along each side, the weights of a texel's rays add up to half their count.
        let weight = select(1.0, near.x * near.y * 4.0 / (across * across), mean);
        light += weight * cloud_passes(layer_shade(i, ground) * values.discs.x, shadow_map.scattered[i]);
    }
    return light;
}

/// The map of the clouds' shadows: the light that each layer lets through, in a channel of its own.
/// The sky draws its clouds thinner than real ones, so the map's own copy of the sky's values holds
/// a factor of their depth in the place of the first of the discs' values.
@fragment
fn fs_shadow(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return vec4f(
        layer_light(0u, position.xy),
        layer_light(1u, position.xy),
        layer_light(2u, position.xy),
        layer_light(3u, position.xy),
    );
}
#endif
