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
// with it (see null3d::cloud_volume): the same per-pixel starts that move each frame, the same
// places in the pixel, the same history read by direction, and the same noise filtered to the
// pixel's footprint, with the edge widened by the detail that the footprint leaves out. The
// physical sky's uniform block carries the layers.
#import null3d::fog
#import null3d::globals::Frame
#import null3d::tonemap
#import null3d::noise::{pcg3d, to_unit}
#import null3d::backdrop::box_corner
#import null3d::atmosphere::{cloud_body, hg_phase}
#import null3d::sky_scattering::{SkyValues, medium_at, sky_view_uv, transmittance_uv, PI}
#import null3d::fullscreen::{triangle}
#import null3d::cloud_volume::{cloud_noise_at, cloud_lost_variance, cloud_start, cloud_values}
#import null3d::cloud_volume::{cloud_accumulate, cloud_ray, cloud_stored}
#import null3d::cloud_volume::{cloud_kept, cloud_marches}
#import null3d::sky_cloud_planes::{cloud_plane, WEATHER_SCALE}
#import null3d::sky_cloud_planes::{GRAZE_NEAR, GRAZE_FAR, GRAZE_COVER}

@group(0) @binding(0) var<uniform> frame: Frame;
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

/// The march's steps against the setting's: a layered sky spans more air than the flat keys'
/// slab.
const STEP_FACTOR: f32 = 1.5;

/// The farthest that the march reaches along a ray, in kilometres, and the share of that reach
/// over which it hands the layers over to their planes. Beyond it each layer draws as the plane
/// that the tiers without a march draw: a far cloud spans few pixels, and the march's steps stay
/// short enough to find thin clouds.
const MARCH_FARTHEST: f32 = 60.0;
const MARCH_HANDOVER: f32 = 0.25;

/// The light march toward the sun: its steps, and the first step's length in kilometres. Each
/// step is twice as long as the one before, so six reach about five kilometres.
const LIGHT_STEPS: u32 = 6u;
const LIGHT_FIRST: f32 = 0.08;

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

/// How far the coverage field slides along its vertical axis in one tower lifetime.
const WEATHER_AGE: f32 = 20.0;

/// How far the detail's texture drifts apart from the mass in one tower lifetime, in texels.
const DETAIL_DRIFT: f32 = 3.0;


/// The two lobes of scattering, toward the light and away from it, and the forward lobe's weight.
const FORWARD_G: f32 = 0.8;
const BACKWARD_G: f32 = -0.2;
const FORWARD_WEIGHT: f32 = 0.75;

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

/// The heights, as sines, of the sky reads that light a cloud after sunset: just above the
/// horizon on the sun's side, and higher on the moon's, whose glow is broader.
const SUN_GLOW_HEIGHT: f32 = 0.04;
const MOON_GLOW_HEIGHT: f32 = 0.12;

/// The sun's heights, as sines, over which the horizon's glow takes over the sky's upward light.
const DUSK_GLOW_FROM: f32 = -0.12;
const DUSK_GLOW_TO: f32 = -0.03;

/// The shares of the upward light and the horizon's glow in a cloud's sky light after sunset.
const GLOW_UP: f32 = 0.35;
const GLOW_ACROSS: f32 = 0.5;

/// The sky's light on a cloud's upper side, from the light straight up `zenith`.
///
/// While the sun stands high, the sky above the clouds is the light that reaches them. As the sun
/// sinks to the horizon and beyond, the glow that remains lies along the horizon, on the side of
/// the sun and, once the moon's sky has risen, on the side of the moon. The clouds there then take
/// that glow, so the sea keeps its color after sunset and stands in the moon's light at night,
/// where a single upward read would leave it black. The two horizon reads cost little beside the
/// march.
fn cloud_sky_light(zenith: vec3f) -> vec3f {
    let sun_across = normalize(vec3f(values.sun.x, SUN_GLOW_HEIGHT, values.sun.z));
    let moon_across = normalize(vec3f(values.moon.x, MOON_GLOW_HEIGHT, values.moon.z));
    let horizon = max(sky_view(sun_across), sky_view(moon_across));
    let low = 1.0 - smoothstep(DUSK_GLOW_FROM, DUSK_GLOW_TO, values.sun.y);
    return mix(zenith, zenith * GLOW_UP + horizon * GLOW_ACROSS, low);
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
        values.cloud_layers[i].weather.w * rate + select(to_unit(more.z), to_unit(cluster.y), join);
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
        crown = max(crown, (base + lift + 0.35 * max(blob, 0.0)) * smoothstep(1.0, 0.7, across_off));
    }
    let strength = clamp(trunk + bumps, 0.0, 1.0);
    let top = select(clamp(crown, 0.0, 1.0), 1.0, spread > 1.01 && off < 1.0);
    // The footprint fades in at birth and out as the life ends, so a new tower swells from nothing
    // and an old one frays instead of popping. The phase carries the cell's own beat for the lobes,
    // and it stays continuous through the life's wrap.
    let born = smoothstep(0.0, 0.12, life) * (1.0 - smoothstep(0.82, 1.0, life));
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

/// The density of layer `i`, its extinction per kilometre, at `across` relative to the camera and
/// height `h` above the ground, where half a pixel spans `footprint` kilometres: the field reads
/// the level whose texels match it. `distance` is how far along the view the point stands, which
/// widens the coverage of a deck seen at a grazing angle. `detailed` adds the detail that erodes
/// the edge, which the light march leaves out. In `y`, the place's height in its body, from 0 at
/// its base to 1 at its local top, which the light of the sky reads.
fn layer_density(
    i: u32,
    ground: vec2f,
    h: f32,
    footprint: f32,
    distance: f32,
    detailed: bool,
) -> vec2f {
    let heights = values.cloud_layers[i].heights;
    if h < heights.x || h > heights.z || heights.y <= heights.x || heights.w <= 0.0 {
        return vec2f(0.0);
    }
    let across = ground;
    let tower = tower_at(i, across, h);
    let top = heights.y + tower.x;
    if h > top {
        return vec2f(0.0);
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
    if detailed && excess > -0.35 {
        let detail_level = max(footprint_level + DETAIL_LEVELS, 0.0);
        let rise = values.cloud_layers[i].weather.z;
        // The detail drifts at its own speed apart from the mass, so the surface churns while the
        // mass holds its course.
        let drift = values.cloud_layers[i].weather.w * DETAIL_DRIFT;
        let qd = vec3f(
            q.x * DETAIL_SCALE + drift * values.layered_motion.x,
            q.y * DETAIL_SCALE + rise,
            q.z * DETAIL_SCALE + drift * values.layered_motion.y,
        );
        let e = cloud_noise_at(qd, detail_level);
        // A second read at half the detail's frequency carves medium heaps out of the surface, the
        // size of the reference's cauliflower lobes, without moving the light march's shadow.
        let heap = cloud_noise_at(qd * 0.5, detail_level - 1.0);
        let erosion = profile.z * mix(0.6, 1.0, up);
        excess -= (e.g * 0.7 + (1.0 - e.b) * 0.3 - 0.35) * erosion;
        excess -= (heap.b - 0.5) * 0.6 * erosion;
        // The base frays where the deck meets the dry air beneath it.
        excess -= profile.z * 0.25 * smoothstep(0.3, 0.0, up);
        lost += erosion * erosion * cloud_lost_variance(detail_level);
    }
    let body = smoothstep(0.08, 0.42, cloud_body(excess, lost));
    return vec2f(body * shape.x * mix(0.5, 1.0, smoothstep(0.0, 0.3, excess)), up);
}

/// The density of every volumetric layer at a point, and its height in its body, as
/// [`layer_density`] gives them.
fn density_at(across: vec2f, h: f32, footprint: f32, distance: f32, detailed: bool) -> vec2f {
    var sum = vec2f(0.0);
    let count = u32(values.layered.y);
    for (var i = 0u; i < count; i++) {
        let one = layer_density(i, across, h, footprint, distance, detailed);
        sum = vec2f(sum.x + one.x, select(sum.y, one.y, one.x > 0.0));
    }
    return sum;
}

/// The optical depth from `p`, relative to the planet's center, toward the unit direction
/// `toward`, through every volumetric layer, in `steps` steps that double in length, reading the
/// field at `footprint` kilometres and coarser along the way. `camera` is the camera's place
/// relative to the planet's center, which the field's places count from.
fn depth_toward(p: vec3f, toward: vec3f, camera: vec3f, footprint: f32, steps: u32) -> f32 {
    let bottom = values.air.ground.w;
    var depth = 0.0;
    var travelled = 0.0;
    var stride = LIGHT_FIRST;
    for (var k = 0u; k < steps; k++) {
        let at = p + toward * (travelled + stride * 0.5);
        let h = length(at) - bottom;
        depth += density_at((at - camera).xz, h, max(footprint, stride * 0.25), travelled, false).x * stride;
        travelled += stride;
        stride *= 2.0;
    }
    return depth;
}

/// The air between the camera at `camera_height` kilometres up and a cloud `t` kilometres along the
/// unit ray `d` at `cloud_height` kilometres up: in `a` the share of the cloud's light that it lets
/// through, and in `rgb` the sky's own light that it adds for an opaque cloud, at the factor of the
/// air.
fn haze_over(d: vec3f, t: f32, camera_height: f32, cloud_height: f32) -> vec4f {
    let strength = values.layered_motion.z;
    let medium = medium_at(values.air, max((camera_height + cloud_height) * 0.5, 0.0));
    let through = exp(-medium.extinction * (t * strength));
    let seen = dot(through, vec3f(0.2126, 0.7152, 0.0722));
    // The air between the camera and a cloud scatters the sky's light down onto it. Its color is
    // therefore the sky just above the horizon, not the sky in the view's own direction, which
    // looks at the dark ground when the view is turned down onto a sea of cloud.
    let above = normalize(vec3f(d.x, 0.12, d.z));
    return vec4f(sky_view(above) * (1.0 - seen), seen);
}

/// The clouds of every volumetric layer along the unit ray `d`, as light premultiplied by their
/// opacity in `rgb` and their opacity in `w`, before the air's haze, for a march of `steps` that
/// starts at `start` of a step, through a pixel `pixel` radians wide: 0 reads the field's full
/// detail. `distance` receives the clouds' distance, weighted by the light that each step adds.
fn march_layers(d: vec3f, steps: u32, start: f32, pixel: f32, distance: ptr<function, f32>) -> vec4f {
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
    let moon_phase = cloud_phase(dot(d, moon)) + MANY_SCATTERING / (4.0 * PI);
    let zenith = cloud_sky_light(sky_view(vec3f(0.0, 1.0, 0.0)));
    let under = sky_view(vec3f(0.0, -1.0, 0.0));
    var transmittance = 1.0;
    var scattered = vec3f(0.0);
    var weighted = 0.0;
    for (var k = 0u; k < count_steps; k++) {
        let u = (f32(k) + start) / f32(count_steps);
        let t = near + span * mix(u, u * u, bend);
        let dt = span * mix(1.0, 2.0 * u, bend) / f32(count_steps);
        let p = camera + d * t;
        let r = length(p);
        let h = r - bottom;
        // Half the pixel's footprint here: the frames' places in the pixel blend the rest.
        let footprint = pixel * t * 0.5;
        let here = density_at((d * t).xz, h, footprint, t, true);
        let extinction = here.x * (1.0 - handover_at(t));
        if extinction > 1e-3 {
            let up = p / r;
            let light_steps = select(LIGHT_STEPS, LIGHT_STEPS / 2u, t > 40.0);
            let depth = depth_toward(p, sun, camera, footprint * 2.0, light_steps);
            let sun_light = light_at(sun, values.sun.w, r, up);
            let moon_light = light_at(moon, values.moon.w, r, up);
            // Light scattered once, through the cloud toward the light, and light scattered many
            // times, which the cloud lets through more readily and spreads evenly. Little of the
            // light scattered many times leaves the thin edge that faces the light.
            let once = exp(-depth);
            let powder = 1.0 - exp(-extinction * 0.06);
            let many = exp(-depth * 0.25) * powder * (MANY_SCATTERING / (4.0 * PI));
            let direct = sun_light * (sun_phase * once + many) + moon_light * (moon_phase * once);
            let sky = zenith * mix(SKY_BASE, SKY_TOP, here.y) + under * SKY_BELOW;
            // The step's light, summed over its length as the transmittance falls across it, so
            // a step never adds more light than its length can hold.
            let absorbed = exp(-extinction * dt);
            let share = transmittance * (1.0 - absorbed);
            scattered += (direct + sky) * share;
            weighted += t * share;
            transmittance *= absorbed;
            if transmittance < 0.01 {
                break;
            }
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
        // Half the pixel's footprint, as the march reads: the frames' places in the pixel blend
        // the rest.
        let plane = cloud_plane(values.cloud_layers[i], height, bottom, d, pixel * 0.5, seed + i);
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
/// `rgb` and their opacity in `w`, for a march of `steps` that starts at `start` of a step,
/// through a pixel `pixel` radians wide.
fn layered_clouds(d: vec3f, steps: u32, start: f32, pixel: f32) -> vec4f {
    var distance = 0.0;
    var clouds = march_layers(d, steps, start, pixel, &distance);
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

/// The march's steps for the setting `steps`.
fn layered_steps(steps: u32) -> u32 {
    return u32(f32(steps) * STEP_FACTOR);
}

/// The width of the pixel about the unit direction `d`, in radians. Call it where every pixel of
/// the draw runs it, as screen-space derivatives need.
fn pixel_width(d: vec3f) -> f32 {
    return max(length(dpdx(d)), length(dpdy(d)));
}

/// The color that the draw blends over the sky at fragment position `position` for `clouds`, as
/// `layered_clouds` gives them, toward the unit `direction`.
fn blended(clouds: vec4f, direction: vec3f, position: vec2f) -> vec4f {
    let scale = values.view.z * frame.output.exposure;
    // The clouds sit in the fog that the sky behind them takes, so their light dims by the share
    // of the background's own light that the fog leaves.
    let left = null3d::fog::background_clear(frame.fog, direction, frame.camera_range.y);
    let color =
        null3d::tonemap::finish(
            clouds.rgb * (scale * left),
            position,
            frame.occlusion.y,
            frame.output,
            frame.target_size.xy,
            frame.vignette,
        );
    return vec4f(color.rgb * clouds.w, clouds.w);
}

/// A view that keeps no cloud history: the march in the draw itself, with each pixel's start held
/// still, so the steps show no moving pattern, and the noise filtered over the whole pixel.
@fragment
fn fs(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    let pixel = pixel_width(direction) * 2.0;
    let start = cloud_start(vec2u(in.clip.xy), 0u);
    let clouds = layered_clouds(direction, layered_steps(in.steps), start, pixel);
    return blended(clouds, direction, in.clip.xy);
}

@vertex
fn vs_accumulate(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// The camera's cloud step: this frame's march at the pixel, through this frame's place in it,
/// with this frame's start, blended into the history. The reference march reads the field's full
/// detail.
@fragment
fn fs_accumulate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let ray = cloud_ray(position.xy, frame.camera_position);
    let pixel = pixel_width(ray.center);
    if !cloud_marches(vec2u(position.xy)) {
        return cloud_kept(ray.center, position.xy);
    }
    let history = cloud_values();
    let detail = select(pixel, 0.0, history.blend.z >= 0.5);
    let start = cloud_start(vec2u(position.xy), history.sequence.x);
    let clouds = layered_clouds(ray.direction, layered_steps(u32(values.view.w)), start, detail);
    return cloud_accumulate(clouds, ray.center, position.xy);
}

/// The camera's draw over the sky: the clouds that the cloud step left at the pixel.
@fragment
fn fs_composite(in: CloudOut) -> @location(0) vec4f {
    return blended(cloud_stored(in.clip.xy), normalize(in.direction), in.clip.xy);
}
