#define_import_path null3d::probe_grid
#import null3d::globals::{ProbeGrid}
#import null3d::tables::{environment_sampler}

// The scene's light probe grid (D-146): a grid of irradiance probes, each holding L1 spherical
// harmonics of the light that its surroundings bounce back. The probes' four RGB coefficients and
// two masks sit in one RGBA16F 3D texture at binding 10 of the frame's group: four sub-volumes
// along z, one per `vec4f` of a probe, each with one padding slice at either end, so a filtered
// read never blends across sub-volumes. A surface reads four texels, one per sub-volume, and
// hardware trilinear filtering blends the eight probes around it. The sample point moves half a
// probe spacing along the surface's normal, which stops the leaks of a flat wall; the fourth
// sub-volume stops the rest, because a probe that geometry encloses holds no validity.
//
// The coefficients leave the sky out. The fourth sub-volume's second number holds the share of the
// sky that each probe sees, which the live environment's light multiplies here, so an hour that
// moves the sky needs no new bake. A grid with a live bounce holds that sky by direction, in all four
// numbers of the sub-volume, and its enclosed probes hold the light of the open ones around them.
// A live grid whose bake counted lamps or glowing surfaces keeps their fixed bounce in a second
// block of three sub-volumes, across x or y with a one-texel gap, or after the fourth sub-volume
// along z. The texture's size tells the layout, and the frame gives the fixed block's factor
// separately, so the hour never scales it.
//
// Few scenes set a grid, so the functions that a surface calls have a short form that leaves the
// light alone. The full forms join the shaders on first use (OBJECT_PARTS, object_parts.wgsl).
//
// The frame gives the factor of the coefficients: the grid's own intensity where they hold the
// bounce itself, or the live light of the sky and the sun where a white sky lit the bake. The sun's
// part depends on which way a surface faces, so the factor is linear in the normal.

/// The least share, or length, that a number here divides by.
const LEAST_SHARE: f32 = 1e-4;
/// How far the edge of the open sky's cone spreads to either side, in the cosine of the angle.
const CONE_SOFTNESS: f32 = 0.7;
/// The roughness up to which a level surface reads that cone whole, and the one from which it reads
/// the probes' soft sky alone.
const CONE_WHOLE: f32 = 0.4;
const CONE_GONE: f32 = 0.8;

@group(0) @binding(10) var probe_grid_map: texture_3d<f32>;

/// True while the scene sets a light probe grid. An intensity of 0 keeps the grid in place, so the
/// grid's light fades to nothing instead of the environment returning.
fn has_probe_grid(grid: ProbeGrid) -> bool {
    return grid.origin.w > 0.5;
}

/// True for a grid whose coefficients the live sky and sun light. `origin.w` is even there.
fn is_live(grid: ProbeGrid) -> bool {
    return fract(grid.origin.w * 0.5) < 0.25;
}

/// 1 for a grid that holds the light of later bounces, and 0 for one that holds a single bounce.
fn holds_later_bounces(grid: ProbeGrid) -> f32 {
    return step(2.5, grid.origin.w);
}

/// What the probe grid gives a surface: its irradiance, and for its reflection the share of the sky
/// that is open around the reflected direction, and the light that the surroundings send from there.
/// `weight` is the share of the environment's light that the grid takes over at the surface, and
/// `whole` is the share of the surface's light that holds every bounce already. That share takes the
/// ambient occlusion as it is, and the rest takes it with the light that pale corners send back.
struct GridLight {
    irradiance: vec3f,
    open: f32,
    around: vec3f,
    weight: f32,
    whole: f32,
}

#ifdef OBJECT_PARTS
/// The blended coefficients and masks of the probes around a surface. The first coefficient is the
/// same in each direction, and the others follow the y, z and x axes. The fixed fields hold the
/// separate lamp and emissive bounce of a live grid, or zero when the grid has none.
struct GridSample {
    even: vec3f,
    upward: vec3f,
    forward: vec3f,
    sideways: vec3f,
    fixed_even: vec3f,
    fixed_upward: vec3f,
    fixed_forward: vec3f,
    fixed_sideways: vec3f,
    mask: vec4f,
}

/// The probes around a surface at world position `world`, read half a probe spacing along the unit
/// normal `normal`.
fn grid_sample(grid: ProbeGrid, world: vec3f, normal: vec3f) -> GridSample {
    let counts = grid.counts.xyz;
    // An axis one probe deep has an inverse spacing of 0, and its probe alone is what the clamp
    // keeps. Dividing by that 0 gives an infinity, which a normal component of 0 turns into NaN, so
    // the divisor holds 1 there. Every other axis divides by its own inverse spacing exactly.
    let inverse = grid.inverse_spacing.xyz;
    let divisor = select(vec3f(1.0), inverse, inverse > vec3f(0.0));
    let spacing = 1.0 / divisor;
    // The sample point moves half a spacing along the normal, then clamps into the grid.
    let at = clamp(
        (world + normal * (spacing * 0.5) - grid.origin.xyz) * inverse,
        vec3f(0.0),
        counts - 1.0,
    );
    // Each sub-volume holds the grid's z plus one padding slice at either end.
    let stride = grid.counts.w;
    let size = vec3f(textureDimensions(probe_grid_map, 0));
    let uv = vec3f((at.x + 0.5) / size.x, (at.y + 0.5) / size.y, (at.z + 1.5) / size.z);
    let step = vec3f(0.0, 0.0, stride / size.z);
    // One filtered read per sub-volume: stage 0 holds L0's rgb and L1y's r, stage 1 the rest of
    // L1y and L1z, stage 2 the rest of L1z and L1x, and stage 3 the probe's validity and sky
    // visibility, or the sky that it sees by direction.
    let s0 = textureSampleLevel(probe_grid_map, environment_sampler, uv, 0.0);
    let s1 = textureSampleLevel(probe_grid_map, environment_sampler, uv + step, 0.0);
    let s2 = textureSampleLevel(probe_grid_map, environment_sampler, uv + step * 2.0, 0.0);
    let mask = textureSampleLevel(probe_grid_map, environment_sampler, uv + step * 3.0, 0.0);
    // A live grid with a fixed bounce packs three more sub-volumes beside the probes: across x or
    // y with one texel between the blocks, or after the fourth sub-volume along z.
    let packed_x = size.x > counts.x + 0.5;
    let packed_y = size.y > counts.y + 0.5;
    let packed_z = size.z > 4.0 * stride + 0.5;
    var fixed = vec3f(0.0, 0.0, 0.0);
    var fixed_even = vec3f(0.0, 0.0, 0.0);
    var fixed_upward = vec3f(0.0, 0.0, 0.0);
    var fixed_forward = vec3f(0.0, 0.0, 0.0);
    var fixed_sideways = vec3f(0.0, 0.0, 0.0);
    if (packed_x) {
        fixed = vec3f((counts.x + 1.0) / size.x, 0.0, 0.0);
    } else if (packed_y) {
        fixed = vec3f(0.0, (counts.y + 1.0) / size.y, 0.0);
    } else if (packed_z) {
        fixed = vec3f(0.0, 0.0, 4.0 * stride / size.z);
    }
    // Lamps at a factor of 0 light nothing, so by day the grid reads no more than one without them.
    if ((packed_x || packed_y || packed_z) && grid.bounce_z.w > 0.0) {
        let f0 = textureSampleLevel(probe_grid_map, environment_sampler, uv + fixed, 0.0);
        let f1 = textureSampleLevel(probe_grid_map, environment_sampler, uv + fixed + step, 0.0);
        let f2 = textureSampleLevel(
            probe_grid_map,
            environment_sampler,
            uv + fixed + step * 2.0,
            0.0,
        );
        fixed_even = f0.xyz;
        fixed_upward = vec3f(f0.w, f1.x, f1.y);
        fixed_forward = vec3f(f1.z, f1.w, f2.x);
        fixed_sideways = vec3f(f2.y, f2.z, f2.w);
    }
    return GridSample(
        s0.xyz,
        vec3f(s0.w, s1.x, s1.y),
        vec3f(s1.z, s1.w, s2.x),
        vec3f(s2.y, s2.z, s2.w),
        fixed_even,
        fixed_upward,
        fixed_forward,
        fixed_sideways,
        mask,
    );
}

/// The light that the probes' surroundings send to a surface of unit normal `normal`.
fn probe_sent(grid: ProbeGrid, probes: GridSample, normal: vec3f, live: bool) -> vec3f {
    var bounce = probes.even * 0.886227;
    bounce += probes.upward * (1.023328 * normal.y);
    bounce += probes.forward * (1.023328 * normal.z);
    bounce += probes.sideways * (1.023328 * normal.x);
    let light = grid.bounce.xyz + grid.bounce_x.xyz * normal.x + grid.bounce_z.xyz * normal.z;
    var fixed = probes.fixed_even * 0.886227;
    fixed += probes.fixed_upward * (1.023328 * normal.y);
    fixed += probes.fixed_forward * (1.023328 * normal.z);
    fixed += probes.fixed_sideways * (1.023328 * normal.x);
    let sent = bounce * light + fixed * grid.bounce_z.w;
    // A probe's few coefficients can send a surface that faces away from the light less than none,
    // which would take light from the lamps around it.
    return select(sent, max(sent, vec3f(0.0)), live);
}

/// The share of the sky that a surface of unit normal `normal` sees, before its limits. A grid
/// with a live bounce holds the sky by direction, so the share is linear in the normal. In any
/// other, the tilt fades the sky's share as it wraps around the probe.
fn probe_sky_seen(mask: vec4f, normal: vec3f, live: bool) -> f32 {
    let tilt = min(1.0, 2.0 * (1.0 - mask.y));
    let guess = mask.y * (1.0 + normal.y * tilt);
    return select(guess, mask.x + dot(mask.yzw, normal.yzx), live);
}

/// The share of the grid's light that a surface at world position `world` takes. It is 1 among
/// the probes and up to one spacing past the last of them, and falls smoothly to 0 over the next
/// spacing. A bake places as many probes as fit its box, so the box can reach almost a spacing past
/// them, and the walls around it stand there. An axis one probe deep counts in meters.
///
/// A grid whose probes see none of the sky gives 1 everywhere, because the environment beyond it
/// would light a closed room as if it stood outdoors.
fn probe_grid_share(grid: ProbeGrid, world: vec3f) -> f32 {
    if grid.inverse_spacing.w < 0.5 {
        return 1.0;
    }
    let inverse = select(vec3f(1.0), grid.inverse_spacing.xyz, grid.inverse_spacing.xyz > vec3f(0.0));
    let at = (world - grid.origin.xyz) * inverse;
    let past = saturate(max(-at, at - (grid.counts.xyz - 1.0)) - 1.0);
    let left = 1.0 - past * past * (3.0 - 2.0 * past);
    return left.x * left.y * left.z;
}

#endif

/// The light that the scene's probe grid gives a surface at world position `world`, whose
/// unit normal is `normal`, times the grid's intensity: the light that the probes baked from their
/// surroundings times the frame's factor, and the live environment's light `environment` times the
/// sky each probe sees. `covered` is the share of the surface's directions that the screen's bounce
/// light answers, which the caller adds: the irradiance leaves that share out.
///
/// A grid with a live bounce also answers for the reflection along the unit direction `reflected`.
/// Its open share is the sky that the probes see that way, over the sky that open ground sees that
/// way, so a surface in the open keeps the whole sky. Any other grid leaves the reflection whole.
///
/// `level` is the upward part of the mesh's own unit normal. A smooth level surface, such as a
/// puddle, keeps more of the sky that it mirrors overhead. `roughness` is the surface's perceptual
/// roughness, which takes that extra sky away again: rough ground gathers light from far more than
/// the spot of sky overhead.
///
/// Past the grid's box, the weight falls to 0, and the environment lights the surface alone.
fn probe_grid_light(
    grid: ProbeGrid,
    world: vec3f,
    normal: vec3f,
    reflected: vec3f,
    level: f32,
    environment: vec3f,
    covered: f32,
    roughness: f32,
) -> GridLight {
#ifdef OBJECT_PARTS
    // The caller checks the grid is set, so this runs only where its light applies.
    let probes = grid_sample(grid, world, normal);
    let mask = probes.mask;
    // The live environment's light, times the sky that the probes see: the baked bounce takes the
    // grid's intensity and the sky its own. A probe that geometry encloses lends no light, so the
    // walls do not leak. The probes of a grid with a live bounce light at their full strength.
    let live = is_live(grid);
    let valid = select(saturate(mask.x), 1.0, live);
    let seen = probe_sky_seen(mask, normal, live);
    let sky = environment * saturate(seen);
    let sent = probe_sent(grid, probes, normal, live);
    // The screen's light first takes the place of the bounce, which comes from the directions where
    // the surface sees no sky. Only what it covers past those directions takes the sky's place. With
    // nothing covered, both stay whole.
    let open = saturate(seen);
    let keep_bounce = max(0.0, 1.0 - covered / max(1.0 - open, LEAST_SHARE));
    let keep_sky = min(1.0, (1.0 - covered) / max(open, LEAST_SHARE));
    let irradiance = valid * (sent * keep_bounce + sky * grid.bounce_x.w * keep_sky);
    // A reflection toward the ground takes the openness of the horizon under it. The direction keeps
    // its shorter length there, so the horizon's side fades out as the reflection turns straight
    // down, where it has no side.
    let up = max(reflected.y, 0.0);
    let toward = vec3f(reflected.x, up, reflected.z);
    let soft_open = saturate((mask.x + dot(mask.yzw, toward.yzx)) / (0.5 + 0.5 * up));
    // The probes' soft sky spreads a strip of open sky over the walls beside it, so a puddle that
    // mirrors the strip would turn dark. A level surface that mirrors the sky overhead therefore
    // reads the open sky as a cone around its middle, as wide as the open share, with a wide soft
    // edge. The part over open ground divides it, as it divides the soft share. The cone fades in
    // over the reflection's height and over how level the surface is, so no edge shows. It fades out
    // over the roughness: a rough surface reflects a wide lobe, which the soft sky describes.
    let edge = 1.0 - 2.0 * mask.x;
    let middle = mask.yzw / max(length(mask.yzw), LEAST_SHARE);
    let cone = smoothstep(edge - CONE_SOFTNESS, edge + CONE_SOFTNESS, dot(middle, toward.yzx))
        / smoothstep(-CONE_SOFTNESS, CONE_SOFTNESS, up);
    let overhead = smoothstep(0.3, 0.9, up) * smoothstep(0.8, 0.98, level)
        * (1.0 - smoothstep(CONE_WHOLE, CONE_GONE, roughness));
    let reflected_open = mix(soft_open, max(soft_open, min(cone, 1.0)), overhead);
    // The probes' light along the reflection, as the radiance of a wide lobe.
    var around = probes.even * 0.886227;
    around += 1.023328 * (probes.upward * reflected.y + probes.forward * reflected.z + probes.sideways * reflected.x);
    var around_fixed = probes.fixed_even * 0.886227;
    around_fixed += 1.023328 * (probes.fixed_upward * reflected.y + probes.fixed_forward * reflected.z + probes.fixed_sideways * reflected.x);
    let around_light = grid.bounce.xyz + grid.bounce_x.xyz * reflected.x + grid.bounce_z.xyz * reflected.z;
    let around_sent = max(around * around_light + around_fixed * grid.bounce_z.w, vec3f(0.0)) * 0.318310;
    let weight = grid.bounce.w * probe_grid_share(grid, world);
    return GridLight(irradiance, select(1.0, reflected_open, live), around_sent, weight, weight * holds_later_bounces(grid));
#else
    return GridLight(vec3f(0.0), 1.0, vec3f(0.0), 0.0, 0.0);
#endif
}

#ifdef OBJECT_PARTS
/// The light that the scene's probe grid sends to the back of a surface that lets light through, at
/// world position `world`. `back` is the back's unit normal, and `environment` is the live
/// environment's irradiance along it.
///
/// The back reads the grid on its own side. A curtain between a dark room and the day therefore
/// glows, though the probes in front of it see no light.
fn probe_grid_behind(grid: ProbeGrid, world: vec3f, back: vec3f, environment: vec3f) -> vec3f {
    let probes = grid_sample(grid, world, back);
    let live = is_live(grid);
    let valid = select(saturate(probes.mask.x), 1.0, live);
    let sky = environment * saturate(probe_sky_seen(probes.mask, back, live)) * grid.bounce_x.w;
    // A few coefficients can give the back less than none, which would take light from the lamps
    // behind the surface.
    return valid * (max(probe_sent(grid, probes, back, live), vec3f(0.0)) + sky);
}
#else ifdef TRANSLUCENCY
fn probe_grid_behind(grid: ProbeGrid, world: vec3f, back: vec3f, environment: vec3f) -> vec3f {
    return vec3f(0.0);
}
#endif
