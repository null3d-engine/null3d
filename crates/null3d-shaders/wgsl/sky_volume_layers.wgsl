// The physical sky's layered clouds: up to four layers at real heights above the ground, marched
// from the camera's own place and height in kilometres, over a round planet. The camera can stand
// under a layer, inside it or over it, so a deck of cloud can lie below it. Past the march's reach,
// and for a sheet of no thickness, each layer draws as the plane that the tiers without a march
// draw.
//
// Each layer has a body between its base and its top, shaped by its kind's profile and by the
// noise field. Towers rise from it: each cell of a grid over the ground may hold one, which grows,
// stands and decays on a clock of its own, and an old storm tower spreads into an anvil. A tower is a
// heap of bubbles, whose distances the renderer draws once (see cloud_bubbles.wgsl). A layer of no
// thickness is a sheet, as cirrus is.
//
// The light that reaches each point of a cloud is the sun's through the air at that point's own
// height, so the earth's shadow climbs the towers after sunset, and through the cloud toward the
// sun. A few reads close to the point find the cloud there, and a stored map holds the rest of the
// way, with the shares of the sky's and the ground's light that reach the point (see `fs_light`).
// Two lobes of scattering give a bright rim toward the sun and a glow away from it, and the light
// scattered many times lights the inside. The air between the camera and the clouds hazes them
// toward the sky's own color.
//
// The draw is the physical sky's volumetric cloud draw's, and it shares the camera's history
// with it (see null3d::cloud_volume): the same history read by direction, and the same noise
// filtered to the pixel's footprint, with the edge widened by the detail that the footprint leaves
// out. The physical sky's uniform block carries the layers.
#import null3d::cloud_blend::{cloud_over_sky, frame}
#import null3d::noise::{pcg3d, to_unit}
#import null3d::backdrop::box_corner
#import null3d::atmosphere::{cloud_body, cloud_glow, cloud_glow_kept, cloud_glow_left, cloud_slant, hg_phase}
#import null3d::atmosphere::{CLOUD_GLOW_NEAR, SOLID_GLOW_ENDS}
#import null3d::sky_scattering::{SkyValues, medium_at, sky_view_uv, transmittance_uv, PI}
#import null3d::fullscreen::{triangle}
#import null3d::cloud_volume::{cloud_noise_at, cloud_lost_variance, cloud_values}
#import null3d::cloud_volume::{cloud_accumulate, cloud_ray, cloud_stored}
#import null3d::cloud_volume::{cloud_kept, cloud_marches, cloud_nears_light}
#import null3d::cloud_volume::{cloud_march_corner, cloud_pixel_direction}
#ifdef SHADOW_MAP
#import null3d::atmosphere::{cloud_cover}
#import null3d::cloud_volume::{CloudField, cloud_depth_along}
#import null3d::cloud_volume::{CLOUD_PATTERN_TEXELS, CLOUD_DRIFT_TEXELS}
#endif
#import null3d::cloud_store::{BUBBLE_TILE, BUBBLE_COLUMNS, BUBBLE_SLICES, BUBBLE_KINDS}
#import null3d::cloud_store::{BUBBLE_SIDE, BUBBLE_OVER, BUBBLE_UNDER, BUBBLE_ROWS, STORE_WIDTH}
#import null3d::cloud_store::{LIGHT_TILE, LIGHT_COLUMNS, LIGHT_SLICES, LIGHT_ROWS}
#import null3d::sky_cloud_planes::{cloud_plane, WEATHER_SCALE}
#import null3d::sky_cloud_planes::{GRAZE_NEAR, GRAZE_FAR, GRAZE_COVER}

#ifdef SHADOW_MAP
/// The values of the map of the clouds' shadows, which its own draw binds in the frame's place.
@group(0) @binding(0) var<uniform> shadow_map: CloudShadowMap;
#endif
@group(1) @binding(0) var<uniform> values: SkyValues;
@group(1) @binding(1) var transmittance_table: texture_2d<f32>;
/// The bubbles of the towers, and under them the stored light of the clouds round the camera. The map
/// of the shadows and the draw of the light bind a texture that holds the bubbles alone.
@group(1) @binding(2) var cloud_store: texture_2d<f32>;
@group(1) @binding(3) var sky_view_table: texture_2d<f32>;
@group(1) @binding(4) var clamped: sampler;
@group(1) @binding(5) var wrapped: sampler;

/// The height of the texture that the draw binds, in texels.
#ifdef BUBBLES_ALONE
const STORE_HEIGHT: f32 = BUBBLE_ROWS * BUBBLE_TILE;
#else
const STORE_HEIGHT: f32 = BUBBLE_ROWS * BUBBLE_TILE + LIGHT_ROWS * LIGHT_TILE;
#endif

/// The detail's scale against a layer's shape, as the renderer's `cloud_layers` module scales its
/// places, and the levels of the field's mip chain that the scale moves a read by: its base 2
/// logarithm.
const DETAIL_SCALE: f32 = 6.0;
const DETAIL_LEVELS: f32 = 2.585;

/// The scale of the finest lumps against the detail's, which is a whole number so they wrap where
/// the detail does, and the levels that it moves a read by.
const FINE_SCALE: f32 = 5.0;
const FINE_LEVELS: f32 = 2.322;

/// The levels of the field's mip chain over which the finest lumps fade out as a pixel grows wider
/// than they are. The march reads them no more past the second, which spares most far samples a read.
const FINE_FADES: f32 = 0.5;
const FINE_GONE: f32 = 2.5;

/// The means of the field's small lumps and of its billows, as the renderer's `cloud_noise` module
/// makes them. The lumps move a cloud's edge out and in about these, so its cover holds.
const DETAIL_MEAN: f32 = 0.5;
const BILLOW_MEAN: f32 = 0.668;

/// How far each size of lump moves a cloud's edge at the full erosion of its kind, in the noise's units:
/// the heaps, the billows on them, the small lumps on those, and the finest.
const HEAPS: f32 = 0.95;
const BILLOWS: f32 = 0.62;
const LUMPS: f32 = 0.3;
const FINE: f32 = 0.32;

/// How far the detail eats into a cloud's edge on the whole, as a share of its erosion.
const EATEN: f32 = 0.18;

/// How far under the coverage's threshold the body's noise lies where no heap swells out any more.
const LOOSE: f32 = -0.12;
/// The same for the smaller lumps, which reach past the heaps that they stand on.
const SMALL_LOOSE: f32 = -0.2;

/// The share of its lumps that a cloud keeps at its base, which is calmer than its heaped top.
const CALM_BASE: f32 = 0.65;

/// How much denser than its layer's setting a cloud's body stands in the march, so that its lit and
/// its shaded sides part within a few tens of metres and its edge reads as a surface. The planes and
/// the map of the clouds' shadows count the setting's own depth, which they were fitted to.
#ifdef SHADOW_MAP
const SOLID: f32 = 1.0;
#else
const SOLID: f32 = 5.0;
#endif

/// The tower cells across a side of the grid that their pattern repeats over, as the renderer's
/// `cloud_layers` module wraps them.
const CELL_PERIOD: i32 = 4096;

/// The march's steps against the setting's. A layered sky spans more air than the flat keys' slab,
/// and its steps alone must find the thin sheets and the lit gaps between lobes, as no start moves
/// from frame to frame. So it takes three times the flat keys' share.
const STEP_FACTOR: f32 = 3.0;

/// The most even steps that a march counts on, which the finest reference spends: more only repeats
/// the same air for a cost no preset reaches. A long ray through many clouds may take eight times as
/// many, as [`march_layers`] says.
const MOST_STEPS: u32 = 384;
/// The fewest, which a setting of 8 gives: longer steps would jump over whole clouds of a thin layer.
const FEWEST_STEPS: u32 = 24;

/// The farthest that the march reaches along a ray, in kilometres, and the share of that reach
/// over which it hands the layers over to their planes. Beyond it each layer draws as the plane
/// that the tiers without a march draw: a far cloud spans few pixels, and the march's steps stay
/// short enough to find thin clouds.
const MARCH_FARTHEST: f32 = 60.0;
const MARCH_HANDOVER: f32 = 0.25;

/// The shares of red, green and blue in the brightness of a linear color.
const LUMINANCE = vec3f(0.2126, 0.7152, 0.0722);

/// The march toward the sun or the moon that the stored light takes: its steps, and how far they reach
/// in kilometres.
const LIGHT_STEPS: u32 = 8u;
const LIGHT_REACH: f32 = 5.04;
/// The length in kilometres of an even step up to which all steps stay even, and how much longer
/// each step is than the one before it where the march spans its whole reach. Steps that grow
/// faster end in one that is longer than a tower is wide, and one read cannot stand for it.
const LIGHT_EVEN: f32 = 0.08;
const LIGHT_GROWTH: f32 = 1.6;
/// How far from a point toward the light its own reads go before the stored light takes over, in
/// kilometres and in cells of the store, whose light is blurred over a cell. The reads, each longer
/// than the one before it by the factor.
const STORED_FROM: f32 = 0.25;
const STORED_CELLS: f32 = 0.7;
const NEAR_READS: u32 = 2u;
const NEAR_GROWTH: f32 = 1.6;
/// How far a point's reads look for the shade of the smallest lumps, in kilometres, and how far
/// along the view, in kilometres, that shade starts to fade and is gone.
const LUMP_SHADE: f32 = 0.05;
const LUMPS_FADE: f32 = 30.0;
const LUMPS_GONE: f32 = 40.0;
/// How far the stored light reaches from the camera to each side, in kilometres, a little past the
/// march. Its cells grow with the distance: `LIGHT_BEND` is how far they go into the hyperbolic
/// sine, and `LIGHT_NEAR` the reach over the sine there.
const LIGHT_BEND: f32 = 3.5;
const LIGHT_NEAR: f32 = 62.0 / 16.542627;
/// The directions that the store takes the sky's light from, by their lengths upward and aside, the
/// reads along each and how far in kilometres they go, and the share of a cloud's depth that hides
/// the sky: light that scatters in the cloud goes on.
const SKY_WAYS: u32 = 4u;
const SKY_UP: f32 = 0.66;
const SKY_ASIDE: f32 = 0.7513;
const SKY_READS: u32 = 3u;
const SKY_REACH: f32 = 0.56;
const SKY_THROUGH: f32 = 0.12;
/// The share of the sky's and of the ground's light that a point keeps where the clouds hide all of it.
const SKY_LEAST: f32 = 0.3;
const GROUND_LEAST: f32 = 0.4;
/// The optical depth at which the light march stops, and the most that it counts: past it, almost no
/// light survives, also of the light that scatters many times.
const LIGHT_DEPTH_LIMIT: f32 = 60.0;

/// How often the march halves the step in which a view ray enters a cloud, to find its surface.
const ENTRY_HALVINGS: u32 = 5u;
/// The most that the noise changes over one of its texels, as the march's steps outside the clouds
/// count on. The steepest folds change faster, and the shortest step bounds what they hide.
const NOISE_SLOPE: f32 = 0.35;
/// The noise above the threshold at a cloud's surface.
const EDGE_EXCESS: f32 = 0.06;
/// The shortest step outside the clouds: its length at the camera in kilometres, and what it gains
/// with the distance as a share of that. It is never longer than the way over `SHORTEST_TEXELS` of the
/// noise of the smallest layer, or it passes over whole clouds far away. Then the longest one and the
/// share of the first steps, as shares of an even step.
const SHORTEST: f32 = 0.01;
const SHORTEST_SHARE: f32 = 0.008;
const SHORTEST_TEXELS: f32 = 0.5;
/// The share of the shortest step that a step takes where a tower's lumps can stand. A longer one
/// passes over the small heads at a tower's rim from some pixels and hits them from others, which cuts
/// them into stripes.
const TOWER_SHORTEST: f32 = 0.4;
const LONGEST: f32 = 2.5;
const LEAST_SHARE: f32 = 0.15;
/// How far inside a layer a step to its floor or its top ends, in kilometres, which is more than the
/// rounding of a height, and the most of a body's depth that one step outside the clouds climbs.
const PAST_EDGE: f32 = 0.004;
const MOST_CLIMB: f32 = 0.2;
/// How near in height, in kilometres, a point counts as at an edge. It is more than the rounding of a
/// height over a planet's center, so no ray stops twice at one edge, and less than [`PAST_EDGE`], so no
/// step passes over a thin layer.
const AT_EDGE: f32 = 0.002;
/// The depth of cloud that the first step behind a surface takes, and how much more each next one. A
/// longer first step passes over the thin rim of a lump, which then ends on a cut line.
const FIRST_DEPTH: f32 = 0.1;
const DEPTH_GROWTH: f32 = 1.35;
/// The share of a body's full density that a step just behind its surface counts on.
const SURFACE_DENSITY: f32 = 1.0;
/// The share of a pixel's light that the slabs of one cloud gather before they read their shade, which
/// costs far more than a read of the field. Thin slabs so share one read.
const LEAST_SHADED: f32 = 0.1;

/// The share of the light that scatters many times inside a cloud, as a multiple of the light
/// that scatters once at a sphere's average: a thick cloud's lit side then stands as bright as a
/// white surface in the same light.
const MANY_SCATTERING: f32 = 6.0;

/// The share of the sky's light straight up that a cloud sends on at its top, and of the light from
/// below, where no cloud hides them. The planes send on less at their base.
const SKY_BASE: f32 = 0.8;
const SKY_TOP: f32 = 1.4;
const SKY_BELOW: f32 = 0.3;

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

#ifndef BUBBLES_ALONE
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

/// The unit direction of the sun or the moon, whichever lights a cloud more at a point `r` kilometres
/// from the planet's center whose unit up is `up`. One march toward it shades both lights: the sun is
/// down before the moon's light counts, so the weaker one adds next to nothing.
fn stronger_light(r: f32, up: vec3f) -> vec3f {
    let sun = light_at(values.sun.xyz, values.sun.w, r, up);
    let moon = light_at(values.moon.xyz, values.moon.w, r, up);
    return select(values.moon.xyz, values.sun.xyz, dot(sun - moon, LUMINANCE) >= 0.0);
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

/// The tower of one cell: its random numbers, its place in the cell, its radius in cells and its height
/// over the body in kilometres, 0 for a cell without one. `life` runs from 0 to 1 over its life.
struct Tower {
    hash: vec3u,
    more: vec3u,
    birth: vec3u,
    center: vec2f,
    radius: f32,
    tall: f32,
    life: f32,
}

/// The radius of the widest tower, in cells.
const WIDEST: f32 = 0.42;

/// The tower of layer `i` in the cell of the whole number `whole`, counted from the camera's cell.
fn tower_in(i: u32, whole: vec2f) -> Tower {
    let heights = values.cloud_layers[i].heights;
    // The renderer keeps the cells' numbers within a period that is a power of two.
    let cell = vec2u(vec2i(values.cloud_layers[i].cells.xy + whole) & vec2i(CELL_PERIOD - 1));
    let seed = u32(values.layered.w) * 4u + i;
    let hash = pcg3d(vec3u(cell, seed));
    if to_unit(hash.x) >= values.cloud_layers[i].shape.w {
        return Tower(hash, hash, hash, vec2f(0.5), 0.0, 0.0, 0.0);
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
        (WIDEST - 0.12 * (1.0 - mix(0.5, to_unit(birth.z), variety))) / (1.0 + anvil),
        edge * 0.95,
    );
    let grown = smoothstep(0.0, 0.45, life) * (1.0 - smoothstep(0.8, 1.0, life));
    let tall =
        (heights.z - heights.y) *
        grown *
        pull *
        (0.55 + 0.45 * mix(0.5, to_unit(birth.x ^ birth.y), variety));
    return Tower(hash, more, birth, center, radius, tall, life);
}

/// The anvil of an old storm tower, in the tower's radii: how far it spreads, how far under the
/// tower's head its flat top lies, its depth at its rim, how much deeper it is at its middle, and how
/// softly it joins the tower.
const ANVIL_SPREAD: f32 = 1.9;
const ANVIL_TOP: f32 = 0.05;
const ANVIL_RIM: f32 = 0.16;
const ANVIL_DEEP: f32 = 0.75;
const ANVIL_JOIN: f32 = 0.2;
/// How often the bubbles of a tower swell and shrink in its life.
const BUBBLE_BEATS: f32 = 6.0;
/// The share of a cell along its sides that no tower enters, and how softly a tower ends there, in its
/// radii. The next cell's tower takes over at the side.
const TOWER_WALL: f32 = 0.04;
const WALL_SOFT: f32 = 0.4;
/// How far the foot of a tower spreads over the body, and how high it does, in its radii.
const FOOT_SPREAD: f32 = 0.3;
const FOOT_HEIGHT: f32 = 0.8;
/// The share of the way to a tower that is clear in any direction, as the foot widens toward the body by
/// at most 1.5 times its spread over its height.
const FOOT_CLEAR: f32 = 1.0 / (1.0 + 1.5 * FOOT_SPREAD / FOOT_HEIGHT);
/// How far a tower shrinks at its birth and at its end, in its radii.
const TOWER_SHRINKS: f32 = 0.35;
/// The way of one texel of the noise into a tower's bubbles, in the noise's units above the threshold,
/// so the lumps on a tower grow with its layer's clouds, and the most of those units.
const BUBBLE_SLOPE: f32 = 0.45;
const BUBBLE_DEEP: f32 = 0.6;
/// How much the lumps move the surface of a tower against a body's, how far they reach out of it in
/// texels of the noise, and how far under the threshold a place is out of their reach.
const TOWER_LUMPS: f32 = 0.8;
const LUMPS_REACH: f32 = 0.28;
const LUMPS_MISS: f32 = -0.35;

/// The distance to two shapes whose crease is rounded over `soft`.
fn blended_way(a: f32, b: f32, soft: f32) -> f32 {
    let near = max(soft - abs(a - b), 0.0) / soft;
    return min(a, b) - near * near * soft * 0.25;
}

/// The distance to the anvil of a tower at `p`, from its head, in its radii, `old` of the way through
/// its growth: a flat top over a base that falls toward the middle.
fn anvil_way(p: vec3f, old: f32) -> f32 {
    let aside = length(p.xz);
    let wide = ANVIL_SPREAD * old;
    let deep = ANVIL_RIM + ANVIL_DEEP * max(1.0 - aside / max(wide, 1e-3), 0.0);
    let side = -blended_way(wide - aside, p.y + ANVIL_TOP + deep, ANVIL_JOIN);
    return max(side, p.y + ANVIL_TOP) + (1.0 - old) * 0.5;
}

/// The texel of slice `slice` of a volume whose tiles are `tile` texels wide, `columns` to a row, at the
/// place `texel` of the tile.
fn slice_texel(slice: f32, columns: f32, tile: f32, texel: vec2f) -> vec2f {
    let row = floor(slice / columns);
    return vec2f(slice - row * columns, row) * tile + texel;
}

/// The distance to the bubbles of a tower of kind `kind` at `p`, from its head, in its radii, `turn` of
/// the way through their beat.
fn bubble_way(p: vec3f, kind: f32, turn: f32) -> f32 {
    let side = clamp(p.xz / BUBBLE_SIDE * 0.5 + 0.5, vec2f(0.0), vec2f(1.0));
    let texel = side * (BUBBLE_TILE - 1.0) + 0.5;
    let deep = clamp((BUBBLE_OVER - p.y) / (BUBBLE_OVER + BUBBLE_UNDER), 0.0, 1.0);
    let slice = deep * (BUBBLE_SLICES - 1.0);
    let over = min(floor(slice), BUBBLE_SLICES - 2.0);
    let first = over + kind * BUBBLE_SLICES;
    let size = vec2f(STORE_WIDTH, STORE_HEIGHT);
    let a = slice_texel(first, BUBBLE_COLUMNS, BUBBLE_TILE, texel);
    let b = slice_texel(first + 1.0, BUBBLE_COLUMNS, BUBBLE_TILE, texel);
    let moments = mix(
        textureSampleLevel(cloud_store, clamped, a / size, 0.0),
        textureSampleLevel(cloud_store, clamped, b / size, 0.0),
        slice - over,
    );
    // Each channel is a quarter of the beat after the one before it, and the last leads to the first.
    let after = abs(vec4f(turn * 4.0) - vec4f(0.0, 1.0, 2.0, 3.0));
    let shares = max(vec4f(1.0) - min(after, vec4f(4.0) - after), vec4f(0.0));
    // A place outside the stored space is at the least as far as the two sides of a right angle at the
    // nearest place inside give. Their sum would let a ray step into the bubbles.
    let beyond = max(abs(p.xz) - vec2f(BUBBLE_SIDE), vec2f(0.0));
    let out = vec3f(beyond.x, max(p.y - BUBBLE_OVER, 0.0), beyond.y);
    let way = dot(moments, shares);
    return select(way, length(vec4f(out, max(way, 0.0))), any(out > vec3f(0.0)));
}

/// The distance in kilometres from height `h` at `across`, a place across the ground relative to the
/// camera in kilometres, to the tower in its cell of layer `i`, below 0 inside it, or [`NEVER`] in a cell
/// without one.
fn tower_way(i: u32, across: vec2f, h: f32) -> f32 {
    let shape = values.cloud_layers[i].shape;
    if shape.w <= 0.0 {
        return NEVER;
    }
    let place = across * shape.z + values.cloud_layers[i].cells.zw;
    let whole = floor(place);
    let inside = place - whole;
    let tower = tower_in(i, whole);
    if tower.tall <= 0.0 {
        return NEVER;
    }
    let body = values.cloud_layers[i].heights.y;
    let radius = tower.radius / shape.z;
    let off = (inside - tower.center) / tower.radius;
    let angle = 2.0 * PI * to_unit(tower.birth.z ^ tower.birth.x);
    let c = cos(angle);
    let s = sin(angle);
    // The head stands at the tower's height, so a tower that grows rises out of the body.
    let p = vec3f(
        off.x * c - off.y * s,
        (h - body - tower.tall) / radius,
        off.x * s + off.y * c,
    );
    let kind = min(floor(to_unit(tower.birth.y) * BUBBLE_KINDS), BUBBLE_KINDS - 1.0);
    let beat = fract(tower.life * BUBBLE_BEATS + to_unit(tower.hash.z));
    let foot = FOOT_SPREAD * (1.0 - smoothstep(0.0, FOOT_HEIGHT * radius, h - body));
    let gone = 1.0 - smoothstep(0.0, 0.2, tower.life) + smoothstep(0.75, 1.0, tower.life);
    var bubbles = bubble_way(p, kind, beat) - foot;
    // The top of an old storm tower spreads into an anvil.
    let old = smoothstep(0.35, 0.7, tower.life) * values.cloud_layers[i].profile.w;
    if old > 0.0 {
        bubbles = blended_way(bubbles, anvil_way(p, old), ANVIL_JOIN);
    }
    let way = (bubbles + TOWER_SHRINKS * gone) * radius;
    // The tower ends softly before the sides of its cell.
    let sides = min(min(inside.x, 1.0 - inside.x), min(inside.y, 1.0 - inside.y));
    let wall = (TOWER_WALL - sides) / shape.z;
    return -blended_way(-way, -wall, WALL_SOFT * radius);
}

/// A way along a ray that ends past every cloud, in kilometres.
const NEVER: f32 = 1e9;

/// How far a ray of any direction may go from a place that [`tower_way`] puts `way` kilometres from the
/// tower in its cell of layer `i`, before the tower or its lumps can stand there. Down from high over
/// the body, the foot can come nearer by its whole spread.
fn clear_way(i: u32, way: f32) -> f32 {
    let spread = FOOT_SPREAD * WIDEST / values.cloud_layers[i].shape.z;
    let clear = max(way * FOOT_CLEAR, way - spread);
    return max(clear - LUMPS_REACH / values.cloud_layers[i].shape.y, 0.0);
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

/// One place's field: its density, its place in the body's edge, the extinction that the light reads,
/// and the least ways in kilometres to a layer's body and to a tower, or [`NEVER`].
struct FieldSample {
    density: f32,
    ramp: f32,
    light: f32,
    body: f32,
    tower: f32,
}

/// The core of a body near full cover: the cover from which it starts to grow, how far above the
/// threshold its middle stands, how far it falls over the whole depth of the body, and the share of
/// that depth at which its middle lies.
const CLOSES_FROM: f32 = 0.85;
const CORE_DEPTH: f32 = 0.35;
const CORE_FALLS: f32 = 2.0;
const CORE_HEIGHT: f32 = 0.4;
/// Where the core stands before it starts to grow, too far under the threshold to show.
const CORE_GONE: f32 = -1.0;

/// What a place far from every tower has for its noise above the threshold, far under what the noise
/// can give.
const FAR_OUT: f32 = -9.0;

/// The density of layer `i`, its extinction per kilometre, at `ground` relative to the camera and
/// height `h` above the ground, where a pixel spans `footprint` kilometres: the field reads
/// the level whose texels match it. `distance` is how far along the view the point stands, which
/// widens the coverage of a deck seen at a grazing angle. `detail` is how much of the lumps on the
/// surface to read: 0 for none, 1 for the heaps alone and 2 for every size.
fn layer_density(
    i: u32,
    ground: vec2f,
    h: f32,
    footprint: f32,
    distance: f32,
    detail: u32,
) -> FieldSample {
    let heights = values.cloud_layers[i].heights;
    if h < heights.x || h > heights.z || heights.y <= heights.x || heights.w <= 0.0 {
        return FieldSample(0.0, 0.0, 0.0, NEVER, NEVER);
    }
    let way = tower_way(i, ground, h);
    let texels = values.cloud_layers[i].shape.y;
    let to_tower = clear_way(i, way);
    let risen = clamp(-way * texels * BUBBLE_SLOPE, FAR_OUT, BUBBLE_DEEP);
    let over = h > heights.y;
    if over && risen < LUMPS_MISS {
        return FieldSample(0.0, 0.0, 0.0, NEVER, to_tower);
    }
    let shape = values.cloud_layers[i].shape;
    let place = values.cloud_layers[i].place;
    let profile = values.cloud_layers[i].profile;
    let own = min((h - heights.x) / (heights.y - heights.x), 1.0);
    let footprint_level = log2(max(footprint * texels, 1e-6));
    let level = max(footprint_level, 0.0);
    let q = vec3f(ground.x * texels + place.x, h * texels + place.z, ground.y * texels + place.y);
    var excess = risen;
    var to_body = NEVER;
    var billow = 0.0;
    var lost = 0.0;
    if !over {
        let n = cloud_noise_at(q, level);
        billow = n.b;
        lost = cloud_lost_variance(level);
        // A deck seen far along a grazing view passes many cells, and the heaps that stand in the gaps
        // of one cell lie behind another's cloud, so the deck's share of the view rises with the
        // distance.
        let weather = weather_at(i, ground, footprint);
        let graze = smoothstep(GRAZE_NEAR, GRAZE_FAR, distance);
        let cover = max(
            clamp(heights.w + (weather - 0.5) * 0.7, 0.0, 1.0),
            min(heights.w * (1.0 + GRAZE_COVER * graze), 1.0),
        );
        let fill = smoothstep(0.0, profile.x, own) * (1.0 - smoothstep(profile.y, 1.0, own));
        let body = n.r * 0.65 + n.g * 0.35 + n.b * 0.12 - (1.0 - cover) - (1.0 - fill) * 0.6;
        to_body = max((EDGE_EXCESS - body) / (texels * NOISE_SLOPE), 0.0);
        excess = max(body, risen);
        // The bubbles hold no detail that a coarse read leaves out, nor does the body's thin top.
        lost *= smoothstep(-0.1, 0.1, body - risen) * (1.0 - smoothstep(0.7, 1.0, own));
    }
    if detail > 0u && excess > -0.3 {
        // Round lumps of falling size stand on the body, each on the one before it, so the surface
        // swells into heads with dark folds between them. They grow with the height in the body, and
        // they stand out most on the towers.
        let erosion = max(
            profile.z * mix(CALM_BASE, 1.0, smoothstep(0.0, 0.45, own)),
            TOWER_LUMPS * smoothstep(-0.4, 0.0, risen),
        );
        let detail_level = max(footprint_level + DETAIL_LEVELS, 0.0);
        let rise = values.cloud_layers[i].weather.z;
        let qd = vec3f(q.x * DETAIL_SCALE, q.y * DETAIL_SCALE + rise, q.z * DETAIL_SCALE);
        let heap = cloud_noise_at(qd * 0.5, max(detail_level - 1.0, 0.0));
        // A lump swells out only from the body itself, so none floats loose beside it.
        let held = smoothstep(LOOSE, 0.0, excess);
        let swell = (heap.b - BILLOW_MEAN) * HEAPS;
        excess += (swell * select(1.0, held, swell > 0.0) - EATEN * (2.0 - held)) * erosion;
        // The base frays where the deck meets the dry air beneath it.
        excess -= profile.z * 0.25 * (1.0 - smoothstep(0.0, 0.3, own));
        if detail > 1u && abs(excess - 0.15) < 0.45 {
            let e = cloud_noise_at(qd, detail_level);
            let small = (e.b - BILLOW_MEAN) * BILLOWS + (e.g - DETAIL_MEAN) * LUMPS;
            let keeps = smoothstep(SMALL_LOOSE, 0.0, excess);
            excess += small * select(1.0, keeps, small > 0.0) * erosion;
            let fine_level = max(footprint_level + DETAIL_LEVELS + FINE_LEVELS, 0.0);
            if fine_level < FINE_GONE {
                // The heap's own lumps push the place of the finest ones about, so their pattern
                // does not repeat in rows.
                let qf = qd * FINE_SCALE + (e.rgb - vec3f(0.5)) * 6.0;
                let f = cloud_noise_at(qf, fine_level);
                let near = 1.0 - smoothstep(FINE_FADES, FINE_GONE, fine_level);
                excess += (f.b * 0.65 + f.g * 0.35 - 0.61) * FINE * near * erosion;
            }
        }
        lost += erosion * erosion * cloud_lost_variance(detail_level);
    }
    // Near full cover a core that no lump can cut runs through the body, so a cover of 1 closes the sky
    // and leaves no sunny patch on the ground.
    let closed = smoothstep(CLOSES_FROM, 1.0, heights.w);
    if !over {
        let core = CORE_DEPTH - CORE_FALLS * abs(own - CORE_HEIGHT);
        excess = max(excess, mix(CORE_GONE, core, closed));
    }
    let ramp = cloud_body(excess, lost);
    // How solid the clouds look: 0 keeps a soft, spraying edge, 1 a crisp one.
    let band = edge_ramp(clamp(values.cloud_place.z, 0.0, 1.0));
    let density = smoothstep(band.x, band.y, ramp)
        * shape.x * SOLID
        * mix(0.5, 1.0, smoothstep(0.0, 0.3, excess))
        * base_share(h - heights.x, heights.y - heights.x, billow);
    return FieldSample(density, ramp, density, to_body, to_tower);
}

/// The share of a layer's depth over which a base grows to its full density, the most kilometres
/// that it takes, and the share of that height by which the billows lift the base.
#ifdef SHADOW_MAP
const BASE_SOFT: f32 = 0.14;
const BASE_SOFTEST: f32 = 0.1;
#else
// The denser body of the view hides what lies behind it sooner, so its base grows over a longer way.
const BASE_SOFT: f32 = 0.24;
const BASE_SOFTEST: f32 = 0.17;
#endif
const BASE_UNEVEN: f32 = 0.35;

/// The share of its density that a body keeps `rise` kilometres above the floor of a layer `depth`
/// kilometres deep. A full body, such as a tower's column, is dense down to the floor and would end
/// there on a cut line, so it thins to nothing over a short height that `billow` makes uneven.
fn base_share(rise: f32, depth: f32, billow: f32) -> f32 {
    return smoothstep(0.0, 1.0, rise / min(depth * BASE_SOFT, BASE_SOFTEST) - BASE_UNEVEN * billow);
}

/// Where a body's density ramp starts and ends, in the noise's units above the coverage's
/// threshold, from the cloud style: a crisp style ramps over a narrower band than a soft one.
fn edge_ramp(definition: f32) -> vec2f {
    return vec2f(mix(0.08, 0.14, definition), mix(0.42, 0.3, definition));
}

/// The field of every volumetric layer at a point, as [`layer_density`] gives them. The density
/// and the light's extinction sum, and the edge takes the strongest layer.
fn density_at(across: vec2f, h: f32, footprint: f32, distance: f32, detail: u32) -> FieldSample {
    var sum = FieldSample(0.0, 0.0, 0.0, NEVER, NEVER);
    let count = u32(values.layered.y);
    for (var i = 0u; i < count; i++) {
        let one = layer_density(i, across, h, footprint, distance, detail);
        sum.density += one.density;
        sum.ramp = max(sum.ramp, one.ramp);
        sum.light += one.light;
        sum.body = min(sum.body, one.body);
        sum.tower = min(sum.tower, one.tower);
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

/// The heights `span`, grown to hold every layer that meets it: the lowest base in `x` and the
/// highest top in `y`. Each round joins the layers that meet the span so far, so a chain of layers
/// that overlap joins in any order of the list.
fn joined(span: vec2f) -> vec2f {
    let count = u32(values.layered.y);
    var all = span;
    for (var round = 0u; round < count; round++) {
        let before = all;
        for (var i = 0u; i < count; i++) {
            let heights = values.cloud_layers[i].heights;
            let top = layer_top(i);
            if heights.w > 0.0 && heights.x <= all.y && top >= all.x {
                all = vec2f(min(all.x, heights.x), max(all.y, top));
            }
        }
        if all.x == before.x && all.y == before.y {
            break;
        }
    }
    return all;
}

/// The heights of the next layers over `height`: the lowest one that starts above it, with every
/// layer that meets that one. A sheet without thickness holds no way for the light, so it does not
/// count. Empty where there is none.
fn next_above(height: f32) -> vec2f {
    let count = u32(values.layered.y);
    var base = 1e9;
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        if heights.w > 0.0 && heights.x > height && layer_top(i) > heights.x {
            base = min(base, heights.x);
        }
    }
    if base >= 1e9 {
        return vec2f(0.0);
    }
    return joined(vec2f(base));
}

/// The part of a light's way within `longest` that lies between the heights `span`, from height `h`
/// under them: how far off it starts in `x`, and its length in `y`, 0 where the way never gets there.
fn way_through(span: vec2f, h: f32, r: f32, slope: f32, longest: f32) -> vec2f {
    let start = reach_height(span.x - h, r, slope);
    if span.y <= span.x || start <= 0.0 || start > longest {
        return vec2f(0.0);
    }
    return vec2f(start, min(reach_height(span.y - h, r, slope), longest) - start);
}

/// The stretches of the light's way that the light march reads, each as its start and its length.
struct LightWay {
    /// The way to the side of the layers around the point, or through the next ones above a point
    /// outside every layer.
    own: vec2f,
    /// The ways through the next two groups of layers above those, with a length of 0 for none near.
    next: vec2f,
    third: vec2f,
}

/// The light's way from height `h`, `r` kilometres from the planet's center, where `slope` is the
/// cosine of its angle from straight up.
fn light_way(h: f32, r: f32, slope: f32) -> LightWay {
    let longest = LIGHT_REACH;
    var way = LightWay(vec2f(0.0, longest), vec2f(0.0), vec2f(0.0));
    var span = joined(vec2f(h));
    if span.y > span.x {
        let up = reach_height(max(span.y - h, 1e-4), r, slope);
        if up > 0.0 {
            way.own.y = min(longest, up);
        }
        // A light from below leaves through the base. A ray that only grazes the base comes back into
        // the cloud within the reach, so it counts as one that stays.
        if slope * -2.0 * r > longest {
            let down = reach_height(min(span.x - h, -1e-4), r, slope);
            if down > 0.0 {
                way.own.y = min(way.own.y, down);
            }
            return way;
        }
    } else {
        if slope <= 0.0 {
            return way;
        }
        span = next_above(h);
        // From a point outside every layer the reach counts from the first one.
        let first = way_through(span, h, r, slope, longest);
        if first.y <= 0.0 {
            way.own.y = 0.0;
            return way;
        }
        way.own = vec2f(first.x, min(reach_height(span.y - h, r, slope) - first.x, longest));
    }
    let above = next_above(span.y);
    way.next = way_through(above, h, r, slope, longest);
    if way.next.y > 0.0 {
        way.third = way_through(next_above(above.y), h, r, slope, longest);
    }
    return way;
}

/// The optical depth of the stretch `part` of the way from `p` toward `toward`, from one read of the
/// field in its middle, as coarse as the stretch is long: a finer read would draw the outline of a
/// cloud there as a sharp edge. 0 for a stretch without length.
fn depth_through(part: vec2f, p: vec3f, toward: vec3f, camera: vec3f, footprint: f32) -> f32 {
    if part.y <= 0.0 {
        return 0.0;
    }
    let at = p + toward * (part.x + 0.5 * part.y);
    let h = length(at) - values.air.ground.w;
    return density_at((at - camera).xz, h, max(footprint, part.y), part.x, 0u).density * part.y;
}

/// The optical depth from `p`, relative to the planet's center, toward the unit direction
/// `toward`, through every volumetric layer, in `steps` reads of the field at `footprint` kilometres
/// and coarser along the way, up to [`LIGHT_DEPTH_LIMIT`]. The steps grow along the way and together
/// span the layer that the point stands in, up to `longest` kilometres: longer steps would jump over a
/// thin layer from some points and hit it from others, which draws hard edges on its base. A march
/// that stops early counts no more than one that goes on, so no edge shows between the two. With
/// `layers`, each group of layers above takes one of the reads. `camera` is the camera's place relative
/// to the planet's center, which the field's places count from.
fn depth_toward(
    p: vec3f,
    toward: vec3f,
    camera: vec3f,
    footprint: f32,
    steps: u32,
    longest: f32,
    layers: bool,
) -> f32 {
    let bottom = values.air.ground.w;
    let r = length(p);
    var way = light_way(r - bottom, r, dot(p, toward) / r);
    if !layers {
        way.next.y = 0.0;
        way.third.y = 0.0;
    }
    let reads = steps - select(0u, 1u, way.next.y > 0.0) - select(0u, 1u, way.third.y > 0.0);
    // The steps grow by one ratio: the full growth for the whole reach, and 1 for a short one.
    let count = f32(reads);
    let reach = min(way.own.y, longest);
    let even = LIGHT_EVEN * count;
    let ratio = pow(LIGHT_GROWTH, log2(max(reach / even, 1.0)) / log2(max(longest / even, 1.01)));
    let sum = select((pow(ratio, count) - 1.0) / (ratio - 1.0), count, ratio < 1.001);
    var depth = 0.0;
    var travelled = way.own.x;
    var stride = reach / sum;
    for (var k = 0u; k < reads; k++) {
        let at = p + toward * (travelled + stride * 0.5);
        let h = length(at) - bottom;
        let coarse = max(footprint, stride * 0.25);
        depth += density_at((at - camera).xz, h, coarse, travelled, 0u).density * stride;
        if depth >= LIGHT_DEPTH_LIMIT {
            return LIGHT_DEPTH_LIMIT;
        }
        travelled += stride;
        stride *= ratio;
    }
    depth += depth_through(way.next, p, toward, camera, footprint);
    depth += depth_through(way.third, p, toward, camera, footprint);
    return min(depth, LIGHT_DEPTH_LIMIT);
}

/// The place of height `h` among the slices of the stored light, from 0 to 1. The layers' bodies and
/// towers alone take slices, so none stands in clear air. Each takes a share by the square root of its
/// depth: a thin body then has slices closer together than the towers over it, but not so much closer
/// that the change shows as a line on a tower's side.
fn light_slice(h: f32) -> f32 {
    let count = u32(values.layered.y);
    var sum = 0.0;
    var all = 0.0;
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        if heights.y <= heights.x || heights.w <= 0.0 {
            continue;
        }
        let deep = heights.y - heights.x;
        let tall = max(layer_top(i) - heights.y, 0.0);
        let shares = sqrt(vec2f(deep, tall));
        sum += shares.x * clamp((h - heights.x) / deep, 0.0, 1.0)
            + shares.y * clamp((h - heights.y) / max(tall, PAST_EDGE), 0.0, 1.0);
        all += shares.x + shares.y;
    }
    return sum / max(all, 1e-3);
}

/// The width of a cell of the stored light at `x` kilometres from the camera along one axis.
fn light_cell(x: f32) -> f32 {
    return LIGHT_BEND * sqrt(LIGHT_NEAR * LIGHT_NEAR + x * x) * 2.0 / (LIGHT_TILE - 1.0);
}

#ifdef LIGHT_MAP
/// The height of the whole texture that the light draws into, whose bubbles it leaves alone.
const STORE_FULL: f32 = BUBBLE_ROWS * BUBBLE_TILE + LIGHT_ROWS * LIGHT_TILE;
/// The most height above the ground that the stored light looks for a slice's place in, in kilometres,
/// and the halvings that find it.
const HIGHEST: f32 = 30.0;
const HEIGHT_HALVINGS: u32 = 14u;

/// The height of the place `slice` among the slices, from 0 to 1: the inverse of [`light_slice`].
fn slice_height(slice: f32) -> f32 {
    var low = 0.0;
    var high = HIGHEST;
    for (var k = 0u; k < HEIGHT_HALVINGS; k++) {
        let middle = 0.5 * (low + high);
        if light_slice(middle) < slice {
            low = middle;
        } else {
            high = middle;
        }
    }
    return 0.5 * (low + high);
}

/// The rows of the stored light's tiles, under the bubbles: six vertices for each row, so a draw names
/// its rows by its first vertex and the count of them.
@vertex
fn vs_light(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    let corner = vertex % 6u;
    let right = corner == 1u || corner == 2u || corner == 4u;
    let under = corner == 2u || corner == 4u || corner == 5u;
    let row = f32(vertex / 6u) + select(0.0, 1.0, under);
    let y = (BUBBLE_ROWS * BUBBLE_TILE + row * LIGHT_TILE) / STORE_FULL * 2.0 - 1.0;
    // The first row of texels lies at the top of the target on WebGPU, and at its bottom on WebGL2.
#ifdef WEBGL2
    return vec4f(select(-1.0, 1.0, right), y, 0.5, 1.0);
#else
    return vec4f(select(-1.0, 1.0, right), -y, 0.5, 1.0);
#endif
}

/// The stored light: at each place round the camera, in `r` the logarithm of the optical depth
/// toward the stronger of the sun and the moon, and in `g` and `b` the shares of the sky's and of
/// the ground's light that come through the clouds.
@fragment
fn fs_light(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = position.xy - vec2f(0.0, BUBBLE_ROWS * BUBBLE_TILE);
    let tile = floor(at / LIGHT_TILE);
    // The first and the last texel of a tile stand on the sides of the store.
    let side = (at - tile * LIGHT_TILE - 0.5) / (LIGHT_TILE - 1.0) * 2.0 - 1.0;
    let across = sinh(side * LIGHT_BEND) * LIGHT_NEAR;
    let h = slice_height((tile.y * LIGHT_COLUMNS + tile.x) / (LIGHT_SLICES - 1.0));
    let bottom = values.air.ground.w;
    let r = bottom + h;
    let p = vec3f(across.x, sqrt(r * r - dot(across, across)), across.y);
    let camera = vec3f(0.0, bottom + values.layered.z, 0.0);
    let footprint = 0.5 * sqrt(light_cell(across.x) * light_cell(across.y));
    let toward = stronger_light(r, p / r);
    let depth = depth_toward(p, toward, camera, footprint, LIGHT_STEPS, LIGHT_REACH, true);
    var open = 0.0;
    var under = 0.0;
    for (var k = 0u; k < SKY_WAYS; k++) {
        let turn = 2.0 * PI * (f32(k) + 0.125) / f32(SKY_WAYS);
        let d = vec3f(cos(turn) * SKY_ASIDE, SKY_UP, sin(turn) * SKY_ASIDE);
        let up = depth_toward(p, d, camera, footprint, SKY_READS, SKY_REACH, false);
        let e = vec3f(d.x, -d.y, d.z);
        let down = depth_toward(p, e, camera, footprint, SKY_READS, SKY_REACH, false);
        open += exp(-up * SKY_THROUGH);
        under += exp(-down * SKY_THROUGH);
    }
    return vec4f(log2(1.0 + depth), vec2f(open, under) / f32(SKY_WAYS), 1.0);
}
#endif

#ifndef BUBBLES_ALONE
/// The stored light at `across` from the camera and height `h`, as [`fs_light`] writes it.
fn stored_light(across: vec2f, h: f32) -> vec4f {
    let side = asinh(across / LIGHT_NEAR) / LIGHT_BEND * 0.5 + 0.5;
    let texel = clamp(side, vec2f(0.0), vec2f(1.0)) * (LIGHT_TILE - 1.0) + 0.5;
    let slice = light_slice(h) * (LIGHT_SLICES - 1.0);
    let first = min(floor(slice), LIGHT_SLICES - 2.0);
    let rows = vec2f(0.0, BUBBLE_ROWS * BUBBLE_TILE);
    let size = vec2f(STORE_WIDTH, STORE_HEIGHT);
    let a = rows + slice_texel(first, LIGHT_COLUMNS, LIGHT_TILE, texel);
    let b = rows + slice_texel(first + 1.0, LIGHT_COLUMNS, LIGHT_TILE, texel);
    return mix(
        textureSampleLevel(cloud_store, clamped, a / size, 0.0),
        textureSampleLevel(cloud_store, clamped, b / size, 0.0),
        slice - first,
    );
}

/// The optical depth from `p`, relative to the planet's center, toward the unit direction `toward` of
/// the light that the store holds: a few reads find the cloud close to the point, which the store is
/// too coarse to hold, and the store gives the rest of the way. `camera` and `footprint` are as
/// [`depth_toward`] takes them, and `lumps` is the share of the lumps' shade to count.
fn depth_near(p: vec3f, toward: vec3f, camera: vec3f, footprint: f32, lumps: f32) -> f32 {
    let bottom = values.air.ground.w;
    let r = length(p);
    let way = light_way(r - bottom, r, dot(p, toward) / r);
    let q = p - camera;
    let cell = light_cell(max(abs(q.x), abs(q.z)));
    let reach = max(STORED_FROM, STORED_CELLS * cell);
    let end = min(reach, way.own.y);
    var depth = 0.0;
    if lumps > 0.0 {
        // One read close by sees every size of lump, so each lump shades the fold beside it. It adds to
        // the first stride over the same way, which makes the folds stand out.
        let at = p + toward * (LUMP_SHADE * 0.5);
        let close = density_at((at - camera).xz, length(at) - bottom, footprint, 0.0, 2u);
        depth += close.density * min(LUMP_SHADE, end) * lumps;
    }
    var travelled = 0.0;
    var stride = end * (NEAR_GROWTH - 1.0) / (pow(NEAR_GROWTH, f32(NEAR_READS)) - 1.0);
    for (var k = 0u; k < NEAR_READS; k++) {
        let at = p + toward * (travelled + stride * 0.5);
        let coarse = max(footprint, stride * 0.25);
        // These reads see the heaps, so each one shades the folds behind it.
        let read = density_at((at - camera).xz, length(at) - bottom, coarse, travelled, 1u);
        depth += read.density * stride;
        travelled += stride;
        stride *= NEAR_GROWTH;
    }
    let far = p + toward * reach;
    let rest = exp2(stored_light((far - camera).xz, length(far) - bottom).x) - 1.0;
    return min(depth + rest, LIGHT_DEPTH_LIMIT);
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

/// A view ray through the clouds: its unit direction, the camera's place relative to the planet's
/// center, and the width of a pixel in radians.
struct CloudRay {
    d: vec3f,
    camera: vec3f,
    pixel: f32,
}

/// What lights the clouds along a ray: the unit directions of the sun and the moon, the shares of
/// their light that scatter to the camera, and the sky's light from above and from below.
struct CloudLights {
    sun: vec3f,
    moon: vec3f,
    sun_phase: f32,
    moon_phase: f32,
    zenith: vec3f,
    under: vec3f,
}

/// What a march has gathered: the light that its slabs scatter, that light's distance weighted by
/// its share, and the share of the light behind that still comes through. `waiting` is the share of the
/// slabs that have yet to read their shade, and `waiting_at` their distance and the extinction that the light
/// reads, each weighted by its slab's share.
struct CloudSum {
    scattered: vec3f,
    weighted: f32,
    transmittance: f32,
    waiting: f32,
    waiting_at: vec2f,
}

/// The field at `t` kilometres along `ray`, less what the layers' planes draw there.
fn field_along(ray: CloudRay, t: f32) -> FieldSample {
    let p = ray.d * t;
    let h = length(ray.camera + p) - values.air.ground.w;
    var at = density_at(p.xz, h, ray.pixel * t, t, 2u);
    let kept = 1.0 - handover_at(t);
    at.density *= kept;
    at.light *= kept;
    return at;
}

/// The light that a cloud whose extinction for the light is `extinction` scatters to the camera, `t`
/// kilometres along `ray`: the stronger of the sun and the moon through the cloud toward it, and the
/// sky's and the ground's where the clouds let them through.
fn cloud_light(ray: CloudRay, lights: CloudLights, t: f32, extinction: f32) -> vec3f {
    let p = ray.camera + ray.d * t;
    let r = length(p);
    let up = p / r;
    let sun_light = light_at(lights.sun, values.sun.w, r, up);
    let moon_light = light_at(lights.moon, values.moon.w, r, up);
    let lumps = 1.0 - smoothstep(LUMPS_FADE, LUMPS_GONE, t);
    let depth = depth_near(p, stronger_light(r, up), ray.camera, ray.pixel * t, lumps);
    // Light scattered once, through the cloud toward the light, and light scattered many times,
    // which the cloud lets through more readily and spreads evenly. Little of the light scattered
    // many times leaves the thin edge that faces the light.
    let once = exp(-depth);
    let powder = 1.0 - exp(-extinction * 0.04);
    let many = (0.8 * exp(-depth * 0.18) + 0.2 * exp(-depth * 0.03)) * powder * (MANY_SCATTERING / (4.0 * PI));
    let direct = sun_light * (lights.sun_phase * once + many)
        + moon_light * (lights.moon_phase * once + many);
    let shares = stored_light(ray.d.xz * t, r - values.air.ground.w).yz;
    return direct
        + lights.zenith * (SKY_TOP * mix(SKY_LEAST, 1.0, shares.x))
        + lights.under * (SKY_BELOW * mix(GROUND_LEAST, 1.0, shares.y));
}
/// Adds the light of the slabs that wait in `sum`, from one read of the shade at their middle.
fn shade_waiting(ray: CloudRay, lights: CloudLights, sum: ptr<function, CloudSum>) {
    let share = (*sum).waiting;
    if share <= 0.0 {
        return;
    }
    let middle = (*sum).waiting_at / share;
    (*sum).scattered += cloud_light(ray, lights, middle.x, middle.y) * share;
    (*sum).waiting = 0.0;
    (*sum).waiting_at = vec2f(0.0);
}

/// One slab of the march, from `t0` to `t1` kilometres along `ray`, with the field `a` and `b` at
/// its ends: adds the light that the slab scatters to what waits in `sum`, weighted at its entry, and
/// dims what lies behind by the slab's optical depth.
fn cloud_slab(
    ray: CloudRay,
    lights: CloudLights,
    t0: f32,
    t1: f32,
    a: FieldSample,
    b: FieldSample,
    sum: ptr<function, CloudSum>,
) {
    let length_km = t1 - t0;
    if length_km <= 0.0 {
        return;
    }
    var extinction = 0.5 * (a.density + b.density);
    // Each read stands for the slab by the cloud that it holds, as one of them can lie outside it. A
    // choice of the densest alone would flip from one pixel to the next and draw a line there.
    var weight = a.density + b.density;
    var light = a.light * a.density + b.light * b.density;
    // A long slab reads its middle too, where a cloud can be thicker or thinner than at both ends.
    // The three reads give the slab's optical depth by Simpson's rule, which is fourth-order in the
    // slab's length.
    if length_km > 0.25 {
        let middle = field_along(ray, 0.5 * (t0 + t1));
        extinction = (a.density + 4.0 * middle.density + b.density) / 6.0;
        weight += 4.0 * middle.density;
        light += 4.0 * middle.light * middle.density;
    }
    if extinction <= 1e-5 {
        return;
    }
    // The slab's light, summed over its length as the transmittance falls across it, so a slab
    // never adds more light than its length can hold.
    let absorbed = exp(-extinction * length_km);
    let share = (*sum).transmittance * (1.0 - absorbed);
    let each = 1.0 / max(weight, 1e-6);
    (*sum).waiting += share;
    (*sum).waiting_at += vec2f(0.5 * (t0 + t1), light * each) * share;
    (*sum).weighted += t0 * share;
    (*sum).transmittance *= absorbed;
    if (*sum).waiting > LEAST_SHADED {
        shade_waiting(ray, lights, sum);
    }
}

/// How far a step from `t` kilometres along `ray` may go: in `x` to the next floor or top of a layer,
/// just inside it, and in `y` through a part of the thinnest body around the point. In `z`, the density
/// that a step just behind a surface there counts on, where the body has yet to thicken: that of the
/// densest layer at this height. A denser layer at another height would make the steps far too short.
/// In `w`, the way out of the tower cells around the point, as a point counts its own cell's tower alone:
/// it ends in the strip along the next cell's side that holds no tower.
fn step_way(ray: CloudRay, t: f32) -> vec4f {
    let p = ray.camera + ray.d * t;
    let r = length(p);
    let h = r - values.air.ground.w;
    let slope = dot(ray.d, p) / r;
    var next = 1e9;
    var climb = 1e9;
    var density = 1e-3;
    var out = NEVER;
    let count = u32(values.layered.y);
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        if heights.y <= heights.x || heights.w <= 0.0 {
            continue;
        }
        let edges = vec3f(heights.x + PAST_EDGE, heights.y - PAST_EDGE, heights.z - PAST_EDGE);
        for (var k = 0u; k < 3u; k++) {
            let way = reach_height(edges[k] - h, r, slope);
            if way > 0.0 && abs(edges[k] - h) > AT_EDGE {
                next = min(next, way);
            }
        }
        if values.cloud_layers[i].shape.w > 0.0 && h >= heights.x && h <= heights.z {
            let scale = values.cloud_layers[i].shape.z;
            let place = (ray.d.xz * t) * scale + values.cloud_layers[i].cells.zw;
            let v = ray.d.xz * scale;
            let inside = place - floor(place);
            let sides = select(inside, vec2f(1.0) - inside, v > vec2f(0.0)) + TOWER_WALL * 0.9;
            let ways = sides / max(abs(v), vec2f(1e-9));
            out = min(out, min(ways.x, ways.y));
        }
        if h >= heights.x && h <= heights.z {
            density = max(density, values.cloud_layers[i].shape.x * SOLID * SURFACE_DENSITY);
        }
        if h >= heights.x && h <= heights.y {
            climb = min(climb, (heights.y - heights.x) * MOST_CLIMB / max(abs(slope), 1e-3));
        }
    }
    return vec4f(next, climb, density, out);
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
    let ray = CloudRay(d, camera, pixel);
    let lights = CloudLights(
        sun,
        moon,
        cloud_phase(dot(d, sun)),
        cloud_phase(dot(d, moon)),
        cloud_sky_light(sky_view(vec3f(0.0, 1.0, 0.0))),
        sky_view(vec3f(0.0, -1.0, 0.0)),
    );
    // Where a body's density ramp starts and ends, from the cloud style.
    let band = edge_ramp(clamp(values.cloud_place.z, 0.0, 1.0));
    // Toward a light the march goes on through a cloud that the light still shines through.
    let toward = max(dot(d, sun), dot(d, moon)) > CLOUD_GLOW_NEAR;
    let opaque = select(0.01, SOLID_GLOW_ENDS, toward);
    var sum = CloudSum(vec3f(0.0), 0.0, 1.0, 0.0, vec2f(0.0));
    // The noise's texels over a kilometre of the layer whose clouds are the smallest.
    var finest = 0.0;
    for (var i = 0u; i < count; i++) {
        finest = max(finest, values.cloud_layers[i].shape.y);
    }
    var t0 = near;
    var here = field_along(ray, t0);
    var walked = 0u;
    // The short steps behind the surfaces need the room; only a ray through many clouds takes it all.
    let most = 4u * count_steps;
    for (var k = 0u; k < most && t0 < far && sum.transmittance >= opaque; k++) {
        // The even share of the way that this step may take, which grows with the distance.
        let u = (t0 - near) / span;
        let even = span / f32(count_steps) * mix(1.0, 2.0 * sqrt(u) + LEAST_SHARE, bend);
        if here.ramp < band.x {
            // The next cloud may stand far behind the one that the ray leaves, so the two share no read.
            shade_waiting(ray, lights, &sum);
            // Outside, the step goes to where the next body or tower can stand at the nearest. Near a
            // body it is no longer than a few even steps, nor does it climb through much of the body,
            // as the noise says only how far off its cloud is, not where.
            // The shortest step grows with the distance, as a pixel's footprint does, up to what the
            // smallest clouds allow. The later steps share out the way that is left, so a ray gets to
            // the end of its way. Only at a low setting do a few rays stop short of it.
            // No step jumps over the floor or the top of a layer.
            let left = (far - t0) / f32(most - k) * smoothstep(0.25, 0.75, f32(k) / f32(most));
            let shortest = min(t0 * SHORTEST_SHARE + SHORTEST, SHORTEST_TEXELS / finest);
            let way = step_way(ray, t0);
            let least = shortest * select(1.0, TOWER_SHORTEST, here.tower <= 0.0);
            var long = max(min(here.body, min(here.tower, way.w)), least);
            if here.body < NEVER {
                long = min(long, min(max(even * LONGEST, shortest), way.y));
            }
            let t1 = min(t0 + min(max(long, left), way.x), far);
            let next = field_along(ray, t1);
            if next.ramp < band.x {
                t0 = t1;
                here = next;
                continue;
            }
            // The step went into a cloud, so its surface lies inside the step.
            var outside = t0;
            var inside = t1;
            here = next;
            for (var b = 0u; b < ENTRY_HALVINGS; b++) {
                let hit = 0.5 * (outside + inside);
                let at = field_along(ray, hit);
                if at.ramp >= band.x {
                    inside = hit;
                    here = at;
                } else {
                    outside = hit;
                }
            }
            t0 = inside;
            walked = 0u;
        }
        // Inside, each step takes about the same depth of cloud, and later ones more. A step is at the
        // least as long as the pixel is wide, but it never passes the end of a layer, nor much of a
        // thin one, whose whole depth may be less than that.
        let depth = FIRST_DEPTH * pow(DEPTH_GROWTH, f32(min(walked, 8u)));
        let way = step_way(ray, t0);
        let short = min(ray.pixel * t0, way.y);
        let long = min(max(even, short), min(way.x, way.y));
        let t1 = min(t0 + clamp(depth / max(here.density, way.z), min(short, long), long), far);
        let next = field_along(ray, t1);
        cloud_slab(ray, lights, t0, t1, here, next, &sum);
        walked += 1u;
        t0 = t1;
        here = next;
    }
    shade_waiting(ray, lights, &sum);
    // A march that stops has not counted the last of the light behind, up to the share `opaque`. The
    // clouds hide it whole: through a dark tower, even that share of a bright sea of cloud shows its edge.
    let hidden = max(1.0 - sum.transmittance, 1e-6);
    let alpha = 1.0 - sum.transmittance * smoothstep(opaque, 2.0 * opaque, sum.transmittance);
    *distance = sum.weighted / hidden;
    return vec4f(sum.scattered * (alpha / hidden), alpha);
}

/// The share of a volumetric layer that its plane draws at `t` kilometres along a ray, from 0
/// inside the march's reach to 1 past it.
fn handover_at(t: f32) -> f32 {
    return smoothstep(MARCH_FARTHEST * (1.0 - MARCH_HANDOVER), MARCH_FARTHEST, t);
}

/// The most reads of a sheet over the height of a pixel, and the height of a ray's unit direction
/// under which a pixel takes a second one.
const SHEET_READS: f32 = 4.0;
const SHEET_GRAZED: f32 = 0.25;

/// The plane of layer `i` along the unit ray `d`, as [`cloud_plane`] gives it, for a pixel `pixel`
/// radians wide. Near the horizon a pixel covers a strip of a sheet many times longer than it is wide,
/// and one read finds one streak of it. The sheet therefore takes the mean of reads spread over the
/// pixel's height, so its streaks hold still while each pixel keeps its newest march alone.
fn plane_of(i: u32, height: f32, bottom: f32, d: vec3f, pixel: f32, seed: u32) -> vec4f {
    let heights = values.cloud_layers[i].heights;
    let grazed = clamp(ceil(SHEET_GRAZED / max(abs(d.y), 1e-3)), 1.0, SHEET_READS);
    let reads = select(grazed, 1.0, heights.y > heights.x);
    let rise = normalize(vec3f(0.0, 1.0, 0.0) - d * d.y) * pixel;
    var sum = vec4f(0.0);
    for (var k = 0.5; k < reads; k += 1.0) {
        let at = normalize(d + rise * (k / reads - 0.5));
        let one = cloud_plane(values.cloud_layers[i], height, bottom, at, pixel / sqrt(reads), seed);
        sum += vec4f(one.xz * one.y, one.y, 0.0);
    }
    let share = max(sum.z, 1e-6);
    return vec4f(sum.x / share, sum.z / reads, sum.y / share, 0.0);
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
        let plane = plane_of(i, height, bottom, d, pixel, seed + i);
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

/// The march's steps for the setting `steps`, up to the count that the finest reference spends, and 0
/// for a setting of 0.
fn layered_steps(steps: u32) -> u32 {
    let count = clamp(u32(f32(steps) * STEP_FACTOR), FEWEST_STEPS, MOST_STEPS);
    return select(0u, count, steps > 0u);
}

/// The width of the pixel about the unit direction `d`, in radians. Call it where every pixel of
/// the draw runs it, as screen-space derivatives need.
fn pixel_width(d: vec3f) -> f32 {
    return max(length(dpdx(d)), length(dpdy(d)));
}

/// The share of the light behind that the planes of [`plane_layers`] let through along the unit ray `d`,
/// through a pixel `pixel` radians wide.
fn planes_left(d: vec3f, pixel: f32) -> f32 {
    let count = u32(values.layered.y);
    let seed = u32(values.layered.w) * 4u;
    var left = 1.0;
    for (var i = 0u; i < count; i++) {
        let heights = values.cloud_layers[i].heights;
        let plane = plane_of(i, values.layered.z, values.air.ground.w, d, pixel, seed + i);
        left *= 1.0 - plane.y * select(1.0, handover_at(plane.x), heights.y > heights.x);
    }
    return left;
}

/// `clouds` as [`layered_clouds`] gives them toward the unit direction `d`, with the glow of the sun
/// and the moon behind them. The glow stays with its light while the clouds drift, so the draw adds
/// it, and the history holds the clouds alone. The clouds' own light already holds the wide light that
/// one turn in a drop sends to the camera. The glow stays under the share of that light that the
/// cloud lets through, so it is gone in a thick one. `pixel` is the pixel's width in radians.
fn with_glow(clouds: vec4f, d: vec3f, pixel: f32) -> vec4f {
    let sun_cos = dot(d, values.sun.xyz);
    let moon_cos = dot(d, values.moon.xyz);
    if max(sun_cos, moon_cos) <= CLOUD_GLOW_NEAR {
        return clouds;
    }
    let up = vec3f(0.0, 1.0, 0.0);
    let r = values.air.ground.w + values.layered.z;
    // The planes hide the light by the settings' own density, and the march's bodies by a denser one.
    let planes = planes_left(d, pixel);
    let marched = clamp(1.0 - (1.0 - clouds.a) / max(planes, 1e-6), 0.0, 1.0);
    let left = planes * cloud_glow_left(marched, SOLID);
    // A plane can hide all of the light, whose logarithm has no value.
    let once = -left * log(max(left, SOLID_GLOW_ENDS));
    let sun_wide = cloud_phase(sun_cos) * once;
    let moon_wide = cloud_phase(moon_cos) * once;
    let sun_glow =
        min(cloud_glow(sun_cos, 1.0 - left, sun_wide, cloud_slant(d.y, values.sun.y)), sun_wide);
    let moon_glow =
        min(cloud_glow(moon_cos, 1.0 - left, moon_wide, cloud_slant(d.y, values.moon.y)), moon_wide);
    let through = light_at(values.sun.xyz, values.sun.w, r, up) * sun_glow
        + light_at(values.moon.xyz, values.moon.w, r, up) * moon_glow;
    return vec4f(clouds.rgb + through * cloud_glow_kept(marched), clouds.a);
}

/// The color that the draw blends over the sky at fragment position `position` for `clouds`, as
/// `layered_clouds` gives them, toward the unit `direction`.
fn blended(clouds: vec4f, direction: vec3f, position: vec2f) -> vec4f {
    let scale = values.view.z * frame.output.exposure;
    return cloud_over_sky(clouds, sky_view(direction), scale, direction, position);
}

/// A view that keeps no cloud history: the march in the draw itself, with each pixel's start held
/// still, so the steps show no moving pattern, and the noise filtered over the whole pixel.
@fragment
fn fs(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    let pixel = pixel_width(direction);
    let clouds = layered_clouds(direction, layered_steps(in.steps), pixel);
    return blended(with_glow(clouds, direction, pixel), direction, in.clip.xy);
}
#endif

@vertex
fn vs_full(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

#ifndef BUBBLES_ALONE
/// The pixels that the camera's cloud step marches in the frame.
@vertex
fn vs_accumulate(
    @builtin(vertex_index) vertex: u32,
    @builtin(instance_index) instance: u32,
) -> @builtin(position) vec4f {
    return cloud_march_corner(vertex, instance, frame.camera_position, values.sun.xyz, values.moon.xyz);
}

/// The first draw of the camera's cloud step in a round of turns: the history at every pixel, moved
/// to where the clouds stand now. The march then draws over the pixels of its turn.
@fragment
fn fs_kept(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return cloud_kept(cloud_pixel_direction(position.xy, frame.camera_position), position.xy);
}

/// The camera's cloud step: this frame's march at the pixel, blended into the history. Clouds that
/// come near a light march in every frame. The reference march reads the field's full detail.
@fragment
fn fs_accumulate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let ray = cloud_ray(position.xy, frame.camera_position);
    let pixel = pixel_width(ray.center);
    let nears = cloud_nears_light(ray.center, values.sun.xyz, values.moon.xyz);
    let turn = cloud_marches(ray.center, position.xy);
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
    let pixel = pixel_width(direction);
    let clouds = with_glow(cloud_stored(in.clip.xy / frame.target_size.xy), direction, pixel);
    return blended(clouds, direction, in.clip.xy);
}
#endif

#ifdef SHADOW_MAP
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
        depth += layer_density(i, across, h, footprint, 0.0, 2u).density;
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
/// The settings give clouds less depth than real ones have, so the map's own copy of the sky's values
/// holds a factor of their depth in the place of the first of the discs' values.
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
