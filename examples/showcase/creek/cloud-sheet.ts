// The creek's cloud sea for the lowest quality tier: one sheet of cloud, met by each pixel's view ray
// in two steps, in place of the march through the cloud's depth. A weak GPU spends most of a frame
// on the march. The sheet reads the same maps, has the same billows, heaps and towers, and takes the
// same light, so the sea keeps its look. It leaves out the mist's wisps and the spray round the
// falls' feet, and the rock sinks into it by its height alone.

/**
 * The sheet's WGSL. It keeps the marched cloud's copy of the cloud's light, as the dome does, and the
 * dome's copy of the far sea's color.
 */
export const cloudSheetWgsl = /* wgsl */ `
struct Uniforms {
    tone: vec3f,
    top: f32,
    toward: vec3f,
    depth: f32,
    warm: vec3f,
    heap: f32,
    rest: vec3f,
    tower: f32,
    drift: vec2f,
    reach: f32,
    texels: f32,
    lit: f32,
    clock: f32,
    rim: f32,
    rims: f32,
}

var billows: texture_2d<f32>;
var walls: texture_2d<f32>;

// light {
/// The hue of the set sun's last light on the cloud, at a luminance of one: rose gold.
const REST: vec3f = vec3f(1.75, 0.84, 0.39);

/// The cloud's tone of the air toward a direction. After sunset the sky over the sun's place still
/// glows, so the cloud on that side holds a warm rest while the other side turns violet.
fn tone_at(dir: vec3f) -> vec3f {
    let side = saturate(dot(dir.xz, material.rest.xy) * 0.5 + 0.5);
    let level = dot(material.tone, vec3f(0.2126, 0.7152, 0.0722));
    return mix(material.tone, level * REST, material.rest.z * side * side);
}

/// The cloud's color, from the grey of a billow's shaded hollow at form 0 to its sky-lit top at form
/// 1, with the main light's own color where it falls on the cloud, so the low sun warms the tops and
/// leaves the hollows lilac.
fn cloud_color(tone: vec3f, form: f32, lit: f32) -> vec3f {
    return tone * mix(0.55, 2.3, form * form) + material.warm * lit;
}

/// The air between the camera and a point: the cloud keeps its light and shade over the first few
/// hundred meters, then fades fast into the air's own color, so the horizon is one soft haze.
fn aerial(tone: vec3f, color: vec3f, distance: f32) -> vec3f {
    let far = distance / 1000.0;
    return mix(color, tone * 1.75, 0.8 * (1.0 - exp(-far * far)));
}
// } light

// far sea {
/// The share of the rays' reach at which the marched cloud has melted into the dome, as its lost_at.
const MELTED: f32 = 0.9;

/// The mean color of the far sea before the air's haze, where the marched cloud has melted into the
/// dome. The higher the main light stands, the more of it the billows send back, and a view away from
/// the light sees a little more of it. \`down\` is how far under the horizon that place lies, as a
/// slope: a low camera looks along the bright tops, and a high one also into the hollows. A test
/// marches that sea and holds these numbers to it.
fn far_sea(tone: vec3f, dir: vec3f, down: f32) -> vec3f {
    let height = max(material.toward.y, 0.0);
    let lit = 0.0065 + 0.613 * height - 0.01 * dot(dir.xz, material.toward.xz);
    return tone * (1.21 - 7.8 * down + 0.115 * height) + material.warm * lit * (1.07 - 2.0 * down);
}

/// How far under the horizon the place lies where the sea has melted, as a slope, from a camera at the
/// height \`eye\`.
fn melted_down(eye: f32) -> f32 {
    return max(eye - material.top, 0.0) / (material.reach * MELTED);
}
// } far sea

/// The billow map's tile, in meters, as the marched cloud's.
const TILE: f32 = 160.0;
/// The radius of the disc round the cliff where the sea's tops stand; the towers rise past it.
const NEAR: f32 = 180.0;
/// How far under the highest tops a surface counts as the sea's hidden floor: a little over the floor
/// itself, so a rounded depth still does.
const FLOOR_UNDER: f32 = 4.8;

fn cloud_clock() -> f32 {
    return select(frame.time, material.clock, material.clock >= 0.0);
}

/// How large the billows stand at a place, and how much the calm sea between them gives way.
fn heaps_at(q: vec2f, clock: f32, lod: f32) -> f32 {
    return textureSampleLevel(billows, billowsSampler, (q * 0.97 + vec2f(13.0 - clock * 0.035, 71.0 + clock * 0.05)) / (TILE * 5.5), max(lod - 2.5, 0.0)).g;
}

/// The sheet's height at a place, in meters, and the small billows' own height there: the marched
/// cloud's two layers of billows, and near the cliff the domes that heap up against its walls.
/// \`heaps\` is \`heaps_at\` there, and \`wall\` the walls' map at its bearing.
fn sheet_at(p: vec2f, heaps: f32, wall: vec4f, lod: f32) -> vec2f {
    let clock = cloud_clock();
    let q = p + material.drift * clock;
    let a = textureSampleLevel(billows, billowsSampler, q / TILE, lod).r;
    let s = vec2f(q.x * 0.8 - q.y * 0.6, q.x * 0.6 + q.y * 0.8) * 0.92 + vec2f(37.0, 11.0) + vec2f(0.11, 0.07) * clock;
    let b = textureSampleLevel(billows, billowsSampler, s / (TILE * 2.6), max(lod - 1.4, 0.0)).g;
    let relief = material.depth * mix(0.5, 1.6, smoothstep(0.2, 0.8, heaps));
    var h = material.top - relief + relief * clamp((0.8 * b + 0.3 * a) / 1.02, 0.0, 1.0);
    let close = 1.0 - smoothstep(0.0, 17.0, length(p) - (material.rim + material.rims * wall.r));
    if close > 0.0 {
        let dome = textureSampleLevel(billows, billowsSampler, (q + vec2f(53.0, 29.0)) / (TILE * 0.35), lod + 1.5).r;
        h = max(h, material.top - 2.0 + (material.heap * wall.g + 2.0) * dome * close);
    }
    return vec2f(h, a);
}

/// The walls' map at a place's bearing round the cliff.
fn wall_at(p: vec2f) -> vec4f {
    let turn = atan2(p.y, p.x) / 6.283185307 + 0.5;
    return textureSampleLevel(walls, wallsSampler, vec2f(turn, 0.5), 0.0);
}

fn unlit(input: SurfaceInput) -> vec4f {
    let dir = normalize(input.relativePosition);
    let eye = camera.position;
    let air = tone_at(dir);
    let forward = max(-(camera.view * vec4f(dir, 0.0)).z, 1e-3);
    let behind = sceneDistance(input.fragCoord.xy / frame.resolution) / forward;
    let hit = behind > 0.0;
    // The garden and the walls stand clear of the cloud above its highest heap and its mist, and they
    // fill most of the near views. The sea's hidden floor counts as open air, so the cloud runs on
    // through it.
    let at = eye.y + dir.y * behind;
    if (hit && at > material.top + material.heap + 5.5) {
        return vec4f(0.0);
    }
    let solid = hit && at >= material.top - FLOOR_UNDER;
    let clock = cloud_clock();
    // The far towers: the largest billows' heights at one distance, as a soft outline over the
    // horizon. Their feet melt into the haze that the far sea melts into.
    let flat_dir = normalize(dir.xz + vec2f(1e-5, 0.0));
    let line = eye.y + dir.y / max(length(dir.xz), 1e-3) * 620.0;
    var tower = vec4f(0.0);
    if !solid && line > material.top {
        let far = eye.xz + flat_dir * 620.0;
        let big = heaps_at(far + material.drift * clock, clock, 0.0);
        let rise = smoothstep(0.3, 1.0, big);
        let tall = material.top + material.tower * rise * rise * (0.55 + 0.45 * sin(clock * 0.22 + big * 6.2831853));
        let cover = smoothstep(4.0, -4.0, line - tall) * smoothstep(0.0, 14.0, line - material.top);
        tower = vec4f(aerial(air, cloud_color(air, 0.72, 0.2 * max(material.toward.y, 0.0)), 620.0), cover);
    }
    if !solid && dir.y >= 0.0 {
        return tower;
    }
    // Where the ray meets the sheet: the plane at its middle height first, then a step to the
    // height that the map holds there. Far off a ray runs along the tops, and the plane serves.
    let middle = material.top - material.depth * 0.35;
    let down = max(-dir.y, 0.004);
    var t = clamp((eye.y - middle) / down, 0.0, material.reach);
    // A surface that ends the ray over the sheet takes the cloud's height under it.
    t = select(t, min(t, behind), solid);
    let pixel = 2.0 * material.texels / (TILE * camera.projection[1][1] * frame.resolution.y);
    var here = eye.xz + dir.xz * t;
    let lod = log2(max(t * pixel * 2.0, 1.0));
    let heaps = heaps_at(here + material.drift * clock, clock, lod);
    let wall = wall_at(here);
    var sheet = sheet_at(here, heaps, wall, lod);
    let steep = smoothstep(0.03, 0.2, down);
    let next = (eye.y - mix(middle, sheet.x, steep)) / down;
    t = clamp(mix(t, next, 0.8), 0.0, select(material.reach, behind, solid));
    here = eye.xz + dir.xz * t;
    sheet = sheet_at(here, heaps, wall, lod);
    // The rock sinks into the cloud by its height over the sheet: most of the way over a few meters,
    // and the rest higher up, as mist.
    let over = at - sheet.x;
    let sunk = select(1.0, 1.0 - 0.75 * smoothstep(-1.5, 3.0, over) - 0.25 * smoothstep(-0.5, 5.5, over), solid);
    // The far sheet melts into the dome behind it over the same distances as the marched cloud.
    let cover = sunk * (1.0 - smoothstep(0.25, 0.9, t / material.reach));
    if cover < 0.002 {
        return tower;
    }
    // The light of the marched cloud's first billow, with the slope read over a few meters and the
    // height over the billows round it in place of its shadow steps.
    let e = 2.5 + t * 0.02;
    let hx = sheet_at(here + vec2f(e, 0.0), heaps, wall, lod + 1.0).x;
    let hz = sheet_at(here + vec2f(0.0, e), heaps, wall, lod + 1.0).x;
    let normal = normalize(vec3f(sheet.x - hx, e, sheet.x - hz));
    let sun = material.toward;
    let relief = material.depth * 1.6;
    let lift = clamp((sheet.x - (material.top - relief)) / (relief + 5.0), 0.0, 1.0);
    let lambert = mix(0.5, clamp(dot(normal, sun) * 0.5 + 0.5, 0.0, 1.0), material.lit);
    let open = clamp(0.15 + 0.9 * lift, 0.0, 1.0);
    let cleft = smoothstep(0.12, 0.75, sheet.y);
    let sea = 0.1 * normal.y + 0.25 * lambert + 0.45 * open + 0.1 * cleft + 0.2 * lift;
    let form = clamp(sea + 0.4 * (heaps - 0.5), 0.0, 1.0);
    let sunlit = max(dot(normal, sun), 0.0) * (0.5 + 0.5 * cleft);
    // A tower stands before the sheet.
    let whole = tower.w + cover * (1.0 - tower.w);
    // The sheet has no shadows of its own, so it stays brighter than the marched sea that the dome's
    // color comes from. It turns into that color before it has melted, so the two meet.
    let melting = smoothstep(0.12, 0.6, t / material.reach);
    let near = aerial(air, cloud_color(air, form, sunlit), t);
    let far = aerial(air, far_sea(air, dir, melted_down(eye.y)), material.reach * MELTED);
    let color = mix(mix(near, far, melting), tower.rgb, tower.w / whole);
    return vec4f(color, whole);
}
`;
