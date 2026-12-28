// The creek's cloud sea for the lowest quality tier: one sheet of cloud, met by each pixel's view ray
// in two steps, in place of the march through the cloud's depth. A weak GPU spends most of a frame
// on the march. The sheet reads the same maps, has the same billows, heaps and towers, and takes the
// same light, so the sea keeps its look. It leaves out the mist's wisps and the spray round the
// falls' feet, and the rock sinks into it by its height alone.

/** The sheet's WGSL. It keeps the marched cloud's copy of the cloud's light, as the dome does. */
export const cloudSheetWgsl = /* wgsl */ `
struct Uniforms {
    air: vec3f,
    top: f32,
    toward: vec3f,
    depth: f32,
    sun: vec3f,
    heap: f32,
    tint: vec3f,
    tower: f32,
    drift: vec2f,
    reach: f32,
    texels: f32,
    clock: f32,
    rim: f32,
    rims: f32,
}

var billows: texture_2d<f32>;
var walls: texture_2d<f32>;

// light {
/// The cloud's own tone of the air: the air's color, greyed toward its brightness and cast a faint
/// lilac, since a cloud is never as blue as the sky at the horizon. A colored main light, as the low
/// sun's is, turns the whole cloud toward its own hue, so golden hour keeps its warmth; the soft
/// white light of the day leaves it lilac.
fn cloud_air() -> vec3f {
    let weights = vec3f(0.2126, 0.7152, 0.0722);
    let grey = dot(material.air, weights);
    let base = mix(vec3f(grey), material.air, 0.15) * material.tint;
    let peak = max(max(material.sun.r, material.sun.g), material.sun.b);
    let hue = material.sun / max(peak, 1e-4);
    // No main light, as in the studio, leaves the tone as it is.
    let colored = (1.0 - min(min(hue.r, hue.g), hue.b)) * smoothstep(0.0, 0.05, peak);
    return base * mix(vec3f(1.0), hue / max(dot(hue, weights), 1e-3), 0.3 * colored);
}

/// The cloud's color, from the lilac grey of a billow's shaded hollow at form 0 to its sky-lit top
/// at form 1, with the main light's own color where it falls on the cloud, so the low sun warms
/// the tops and leaves the hollows lilac.
fn cloud_color(form: f32, lit: f32) -> vec3f {
    let shade = mix(0.7, 6.4, form * form);
    let warm = material.sun * material.tint * 0.5 * lit;
    return cloud_air() * shade + warm;
}

/// The air between the camera and a point: the cloud keeps its light and shade over the first few
/// hundred meters, then fades fast into the air's own color, so the horizon is one soft haze.
fn aerial(color: vec3f, distance: f32) -> vec3f {
    let far = distance / 700.0;
    return mix(color, cloud_air() * 5.4, 1.0 - exp(-far * far));
}
// } light

/// The billow map's tile, in meters, as the marched cloud's.
const TILE: f32 = 160.0;
/// The radius of the disc round the cliff where the sea's tops stand; the towers rise past it.
const NEAR: f32 = 180.0;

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
    let forward = max(-(camera.view * vec4f(dir, 0.0)).z, 1e-3);
    let behind = sceneDistance(input.fragCoord.xy / frame.resolution) / forward;
    let solid = behind > 0.0;
    // The garden and the walls stand clear of the cloud above its highest heap and its mist, and they
    // fill most of the near views.
    let at = eye.y + dir.y * behind;
    if solid && at > material.top + material.heap + 5.5 {
        return vec4f(0.0);
    }
    let clock = cloud_clock();
    // The far towers: the largest billows' heights at one distance, as a soft outline over the
    // horizon.
    let flat_dir = normalize(dir.xz + vec2f(1e-5, 0.0));
    if !solid && dir.y > -0.02 {
        let far = eye.xz + flat_dir * 620.0;
        let big = heaps_at(far + material.drift * clock, clock, 0.0);
        let rise = smoothstep(0.3, 1.0, big);
        let tall = material.top + material.tower * rise * rise * (0.55 + 0.45 * sin(clock * 0.22 + big * 6.2831853));
        let line = eye.y + dir.y / max(length(dir.xz), 1e-3) * 620.0;
        let cover = smoothstep(4.0, -4.0, line - tall);
        return vec4f(aerial(cloud_color(0.72, 0.2 * max(material.toward.y, 0.0)), 620.0), cover);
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
    let cover = sunk * smoothstep(material.reach, material.reach * 0.7, t);
    if cover < 0.002 {
        return vec4f(0.0);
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
    let lambert = clamp(dot(normal, sun) * 0.5 + 0.5, 0.0, 1.0);
    let open = clamp(0.15 + 0.9 * lift, 0.0, 1.0);
    let cleft = smoothstep(0.12, 0.75, sheet.y);
    let sea = 0.1 * normal.y + 0.25 * lambert + 0.45 * open + 0.1 * cleft + 0.2 * lift;
    let form = clamp(sea + 0.4 * (heaps - 0.5), 0.0, 1.0);
    let sunlit = max(dot(normal, sun), 0.0) * (0.5 + 0.5 * cleft);
    return vec4f(aerial(cloud_color(form, sunlit), t), cover);
}
`;
