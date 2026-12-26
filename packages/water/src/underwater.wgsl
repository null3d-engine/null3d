// The view from under the water. Each pixel whose line of sight starts under the waving surface
// reads as seen through flowing water: the current bends the light in a slow wobble that runs
// downstream, caustics play over the bed and the stones under the surface, and the water swallows the
// light with distance, into its own color. The test is per pixel, from the point where the pixel's
// line of sight leaves the camera's near plane, so a camera half under the water splits the picture
// at the waterline, as a real one does.
#import null3d::noise::{value2}

// Each scalar fills the slot that a vector leaves free, so the block holds all that an effect may.
struct Uniforms {
    // The water's color, as the air's color at the horizon times the water's own share.
    tint: vec3f,
    // How much of the red light the water swallows for each meter along the view. Green and blue
    // follow below.
    red: f32,
    // The light of the caustics, a linear color whose brightness is its strength.
    caustics: vec3f,
    // The height of the water's surface, in meters.
    level: f32,
    // The surface's waves at the camera: the height of the long waves, as a factor of their base
    // height, and the height in meters and the phase of the wave that the wind lifts.
    waves: vec3f,
    green: f32,
    // The camera's lens shift, as twice its fractions of the view's width and height: where the
    // middle of the view lies, in the view's half sizes.
    shift: vec2f,
    // The current at the camera, in meters a second.
    current: vec2f,
    // The camera's position, and the world directions of its right, up and back axes.
    eye: vec3f,
    blue: f32,
    up: vec3f,
    // The camera's near plane, in meters.
    near: f32,
    back: vec3f,
    // How strongly the underside of the surface mirrors the bed outside the window overhead, from 0.
    mirror: f32,
    right: vec3f,
    // The tangent of half the camera's field of view.
    lens: f32,
}

/// How sharp the caustics' ridges are seen from under the water, as the surface draws them close up.
const CAUSTIC_RIDGE: f32 = 14.0;

/// How far under the surface the caustics start, in meters, and the meters of height by which a place
/// that the depth buffer gives may miss, for each meter away.
const CAUSTIC_START: f32 = 0.03;
const DEPTH_ERROR: f32 = 0.002;
/// How far aside the light runs for each meter that it falls through the water.
const LIGHT_SLANT: vec2f = vec2f(0.6, 0.5);
/// The depth of the deepest trough that the long waves make together at their base height, in meters.
const WAVE_DEPTH: f32 = 0.0437;

// The caustics of the water's surface shader, the same ridges drifting with the current, and the
// waves' two carried copies. Each WGSL string compiles on its own, so this one holds its own copy.
/// The seconds over which a pattern rides the current before it fades into a fresh copy.
const CARRY_CYCLE: f32 = 2.0;

/// Two copies of a pattern that the current carries, half a cycle apart: in x and y the seconds that
/// each has ridden the current, and in z and w their weights, each nothing at the moment its copy
/// starts afresh. A pattern that slid by the current times the clock would stretch further every
/// second wherever the current changes from point to point, into even lines across the view. A copy
/// that rides for one cycle at most cannot.
fn carried(t: f32) -> vec4f {
    let first = fract(t / CARRY_CYCLE);
    let second = fract(t / CARRY_CYCLE + 0.5);
    let weight = 1.0 - abs(2.0 * first - 1.0);
    return vec4f(first * CARRY_CYCLE, second * CARRY_CYCLE, weight, 1.0 - weight);
}

/// A number from 0 to 1 that changes each time a copy starts afresh: `which` is 0 for the first copy
/// and 0.5 for the second. A fresh copy starts somewhere new, so the pattern never loops.
fn cycle_seed(t: f32, which: f32) -> f32 {
    return fract(floor(t / CARRY_CYCLE + which) * 0.618034 + which);
}

/// The net of caustic ridges at a place `q` in the pattern's own units. `ridge` sets how thin they
/// are: 14 draws ridges about 7 mm wide, and a lower power broadens them.
fn caustic_net(q: vec2f, t: f32, ridge: f32) -> f32 {
    let a = sin(q.x * 3.1 + t * 1.3 + sin(q.y * 2.3 - t));
    let b = sin(q.y * 3.7 - t * 1.1 + sin(q.x * 1.9 + t * 0.7));
    let c = sin((q.x + q.y) * 2.6 + t * 0.9 + sin(q.x * 1.3 - q.y * 0.7));
    let v = (a + b + c) / 3.0;
    return pow(1.0 - abs(v), ridge);
}

/// Caustics: bright ridges where the ripples focus the light, which drift with the current in two
/// copies that take turns.
fn caustics(p: vec2f, t: f32, current: vec2f, ridge: f32) -> f32 {
    let copies = carried(t);
    let q = p * 4.6;
    let first = caustic_net(q - current * (copies.x * 4.0) + vec2f(cycle_seed(t, 0.0) * 37.0, 0.0), t, ridge);
    let second = caustic_net(q - current * (copies.y * 4.0) + vec2f(0.0, cycle_seed(t, 0.5) * 41.0), t, ridge);
    // Patches of brighter and fainter light keep the net from looking even.
    return (first * copies.z + second * copies.w) * (0.35 + 0.65 * value2(p * 0.8 + vec2f(t * 0.1, 0.0)));
}

/// The height of the water's surface at a point near the camera, from the long waves and the wind's
/// wave that move its vertices. The water's surface shader holds the same three waves first in its
/// list and carries the set with the current in the same way, and it holds the same wave of the wind.
fn surface_height(p: vec2f, t: f32) -> f32 {
    let list = array<vec4f, 3>(
        vec4f(1.0, 0.15, 2.3, 0.9),
        vec4f(0.8, -0.6, 3.7, 0.7),
        vec4f(0.6, 0.8, 5.9, 0.5),
    );
    var h = uniforms.level + uniforms.waves.y * sin(dot(p, vec2f(0.7, 0.3)) * 0.5 + t * 2.0 + uniforms.waves.z);
    let speed = length(uniforms.current);
    let moving = speed > 1e-5;
    let carry = select(vec2f(0.0), uniforms.current / max(speed, 1e-5), moving);
    let copies = carried(t);
    for (var k = 0u; k < 3u; k++) {
        let w = list[k];
        let own = normalize(w.xy);
        let dir = select(own, vec2f(carry.x * own.x - carry.y * own.y, carry.y * own.x + carry.x * own.y), moving);
        let amplitude = uniforms.waves.x * 0.05 / w.z;
        if moving {
            let run = w.z * speed * dot(carry, dir);
            let base = w.z * dot(dir, p);
            let turn = 6.2831853 * f32(k + 1u);
            let first = base - run * copies.x + cycle_seed(t, 0.0) * turn;
            let second = base - run * copies.y + cycle_seed(t, 0.5) * turn;
            h += amplitude * (copies.z * sin(first) + copies.w * sin(second));
        } else {
            h += amplitude * sin(w.z * dot(own, p) - w.w * t);
        }
    }
    return h;
}

/// How far under the still level the surface itself may show at a distance, in meters: the depth of
/// its deepest trough, and the error of the depth buffer.
fn surface_slack(away: f32) -> f32 {
    return uniforms.waves.x * WAVE_DEPTH + uniforms.waves.y + DEPTH_ERROR * away;
}

/// The direction in the world of the line of sight through a place uv, and its share along the view.
fn sight(uv: vec2f, aspect: f32) -> vec4f {
    let across = (uv.x * 2.0 - 1.0 + uniforms.shift.x) * uniforms.lens * aspect;
    let upward = (1.0 - uv.y * 2.0 + uniforms.shift.y) * uniforms.lens;
    let ahead = normalize(vec3f(across, upward, -1.0));
    return vec4f(uniforms.right * ahead.x + uniforms.up * ahead.y + uniforms.back * ahead.z, -ahead.z);
}

/// The upward share of a line of sight at the edge of the window overhead. A flatter line meets the
/// surface from below at too low an angle to leave the water, so the surface mirrors the bed there.
const WINDOW: f32 = 0.66;
/// The steps of the search along a mirrored line of sight, how much longer each is than the last, and
/// the meters that they reach together.
const MIRROR_STEPS: i32 = 12;
const MIRROR_GROWTH: f32 = 1.6;
const MIRROR_REACH: f32 = 22.0;
/// How far along the view the surface mirrors things, in meters. Further off, a pixel covers so much
/// of the mirrored line that the search would hit and miss from one pixel to the next.
const MIRROR_FAR: f32 = 40.0;
/// The least rise of a line of sight that meets the mirror. Lines that fall a little still meet the
/// troughs of far waves from below.
const MIRROR_DIP: f32 = -0.05;

/// The slope of the surface's small ripples at a point, for the light that they bend from below.
fn ripple_slope(p: vec2f, t: f32) -> vec2f {
    let q = p - uniforms.current * t * 0.5;
    let a = vec2f(value2(q * 5.0 + vec2f(t * 0.7, 0.0)), value2(q * 5.0 + vec2f(17.3, t * 0.6)));
    let b = vec2f(value2(q * 13.0 - vec2f(t * 0.9, 4.0)), value2(q * 13.0 + vec2f(3.7, 9.1 - t)));
    return (a - 0.5) * 0.1 + (b - 0.5) * 0.05;
}

/// The place in the picture of a point in the world, and its distance along the view in z.
fn picture_place(at: vec3f, aspect: f32) -> vec3f {
    let from_eye = at - uniforms.eye;
    let ahead = max(-dot(from_eye, uniforms.back), 1e-3);
    let side = dot(from_eye, uniforms.right) / (uniforms.lens * aspect * ahead) - uniforms.shift.x;
    let height = dot(from_eye, uniforms.up) / (uniforms.lens * ahead) - uniforms.shift.y;
    return vec3f((side + 1.0) * 0.5, (1.0 - height) * 0.5, ahead);
}

/// How far under the surface's own waves a thing lies before the mirror shows it, in meters.
const MIRROR_CLEAR: f32 = 0.03;

/// Whether a place at a height, `away` from the eye, lies under the water and clear of its surface.
fn is_under(height: f32, away: f32) -> bool {
    return height < uniforms.level - MIRROR_CLEAR - surface_slack(away);
}

/// Whether what the picture shows at the place of `point`, `shown` meters off, lies under the water.
fn under_surface(point: vec3f, place: vec3f, shown: f32) -> bool {
    let away = min(shown, 1e4);
    return is_under(uniforms.eye.y + (point.y - uniforms.eye.y) * away / place.z, away);
}

/// Whether a place lies over or under the picture, or behind the camera. A place to its side does not
/// leave it: the column at that side stands in for what lies past it.
fn leaves_picture(place: vec3f) -> bool {
    return place.z < 0.02 || place.y != saturate(place.y);
}

/// Whether a mirrored line ends at a point: it leaves the picture there, or goes behind the bed or a
/// stone. The surface itself does not stop it.
fn stops_mirror(point: vec3f, place: vec3f) -> bool {
    if leaves_picture(place) {
        return true;
    }
    let shown = effectDistance(saturate(place.xy));
    return shown < place.z && under_surface(point, place, shown);
}

/// The bed and the stones that the surface's underside mirrors at a point `at`, along `ray`, and the
/// meters from the surface to them in alpha. A search along the mirrored line reads the picture's own
/// depth, so it finds only what the view shows. Past the picture's edge, the bed at that edge stands
/// in, half lost in the water's color.
fn mirrored(at: vec3f, ray: vec3f, aspect: f32) -> vec4f {
    var low = 0.0;
    var high = 0.08;
    for (var k = 0; k < MIRROR_STEPS; k++) {
        let point = at + ray * high;
        if stops_mirror(point, picture_place(point, aspect)) {
            break;
        }
        low = high;
        high *= MIRROR_GROWTH;
    }
    for (var k = 0; k < 5; k++) {
        let middle = 0.5 * (low + high);
        let point = at + ray * middle;
        if stops_mirror(point, picture_place(point, aspect)) {
            high = middle;
        } else {
            low = middle;
        }
    }
    // Where the line leaves the picture, its last place inside stands for it: past that, it can run
    // behind the camera, where it has no place.
    let left = leaves_picture(picture_place(at + ray * high, aspect));
    let place = picture_place(at + ray * select(high, low, left), aspect);
    let uv = clamp(place.xy, vec2f(0.01), vec2f(0.99));
    // The place at the picture's edge shows its own thing, which must lie under the water too.
    let line = sight(uv, aspect);
    let shown = min(effectDistance(uv), 1e4);
    if !is_under(uniforms.eye.y + line.y * shown / line.w, shown) {
        return vec4f(uniforms.tint, low);
    }
    // The picture holds only the near faces of things. Where the line passes far behind one, or
    // leaves the picture, a wide blur of what is there stands in, half lost in the water's color.
    // Toward the end of the search that color alone stands, so nothing breaks off there.
    let behind = smoothstep(0.1, 0.6, place.z - shown);
    let inside = min(uv, 1.0 - uv);
    let edge = 1.0 - smoothstep(0.0, 0.15, min(inside.x, inside.y));
    let lost = max(behind, edge);
    let kept = (1.0 - smoothstep(0.4, 0.9, low / MIRROR_REACH)) * (1.0 - 0.45 * lost);
    // The ripples blur what lies further below the surface.
    let spread = vec2f(1.0 / aspect, 1.0) * (clamp(0.012 * low / place.z, 0.0008, 0.008) + 0.035 * lost);
    var image = effectColor(uv).rgb * 2.0;
    image += effectColor(uv + spread).rgb + effectColor(uv - spread).rgb;
    image += effectColor(uv + vec2f(spread.x, -spread.y)).rgb + effectColor(uv + vec2f(-spread.x, spread.y)).rgb;
    return vec4f(mix(uniforms.tint, image / 6.0, kept), low);
}

fn effect(input: EffectInput) -> vec4f {
    let t = input.time;
    let aspect = input.size.x / input.size.y;
    // Where this pixel's line of sight leaves the near plane: above the waving surface there, the
    // pixel sees the world from the air and keeps its color.
    let own = sight(input.uv, aspect);
    let start = uniforms.eye + own.xyz * (uniforms.near / own.w);
    let gap = surface_height(start.xz, t) - start.y;
    if gap <= 0.0 {
        return input.color;
    }
    // The current bends the light: a slow wobble whose waves run downstream across the picture.
    let wobble = vec2f(
        sin(input.uv.y * 23.0 + t * 1.7) + 0.6 * sin(input.uv.y * 41.0 + input.uv.x * 9.0 - t * 2.3),
        cos(input.uv.x * 19.0 + t * 1.3) + 0.5 * sin(input.uv.x * 37.0 - input.uv.y * 7.0 + t * 2.9),
    ) * 0.0022;
    let uv = input.uv + wobble;
    var color = effectColor(uv);
    // The ray from the eye through the wobbled place, in the world.
    let line = sight(uv, aspect);
    let ray = line.xyz;
    // How far the ray runs to what it shows, which is infinite where it shows the sky.
    let depth = effectDistance(uv);
    let reach = select(1e6, depth / line.w, depth < 1e6);
    if reach < 1e6 {
        // Caustics on what lies under the surface, fading with depth below it.
        let world = uniforms.eye + ray * reach;
        let below = uniforms.level - world.y;
        // The light falls at a slant, so the net keeps its size on steep sides.
        let spot = world.xz + LIGHT_SLANT * below;
        // The surface itself takes none of the light that it focuses on what lies under it.
        let lit = smoothstep(CAUSTIC_START, 2.0 * CAUSTIC_START, below - surface_slack(reach));
        if lit > 0.0 {
            let light = lit * caustics(spot, t, uniforms.current, CAUSTIC_RIDGE) * exp(-below * 0.8);
            color = vec4f(color.rgb * (vec3f(1.0) + uniforms.caustics * light * 6.0), color.a);
        }
    }
    // The water swallows the light only along the part of the ray under the surface: what lies above
    // it, the trees, the banks and the sky, shows through as clear as the water between allows. A
    // camera just under a wave can stand above the still level, and its rays then run to the wave.
    let crest = surface_height(uniforms.eye.xz, t) - uniforms.eye.y;
    let surface = select(1e6, max(uniforms.level - uniforms.eye.y, crest) / ray.y, ray.y > 1e-4);
    var wet = min(reach, surface);
    // Seen from below, the surface lets the sky in through a window overhead alone. Flatter lines of
    // sight meet a mirror of the bed, bent by the ripples, so the window's edge breaks up in them.
    // What stands just under the surface fades into its own mirror image, so no edge cuts it.
    if uniforms.mirror > 0.0 && ray.y > MIRROR_DIP {
        // The line runs to the waving surface, found from the height over the eye and then once more
        // from the height at that place.
        let climb = max(ray.y, 1e-4);
        let close = crest / climb;
        let far = (surface_height(uniforms.eye.xz + ray.xz * clamp(close, 0.0, 4.0), t) - uniforms.eye.y) / climb;
        let away = select(close, far, far > 0.0);
        let hit = min(reach, 1e4);
        let under = uniforms.level - uniforms.eye.y - ray.y * hit - surface_slack(hit);
        let met = 1.0 - smoothstep(0.015, 0.06, under);
        // Far off a pixel covers many ripples, whose slopes even out.
        let at = uniforms.eye + ray * away;
        let slope = ripple_slope(at.xz, t) / (1.0 + away * 0.25);
        let normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
        let outside = 1.0 - smoothstep(WINDOW - 0.06, WINDOW + 0.06, dot(ray, normal));
        let share = select(0.0, uniforms.mirror * met * outside, away > 0.0);
        if share > 0.0 {
            var bed = vec4f(uniforms.tint, 0.0);
            if away < MIRROR_FAR {
                var down = reflect(ray, normal);
                down.y = min(down.y, -0.01);
                bed = mirrored(at, down, aspect);
                bed = vec4f(mix(bed.rgb, uniforms.tint, smoothstep(0.4, 1.0, away / MIRROR_FAR)), bed.a);
            }
            color = vec4f(mix(color.rgb, bed.rgb, share), color.a);
            wet += bed.a * share;
        }
    }
    let fade = 1.0 - exp(-min(wet, 1e4) * vec3f(uniforms.red, uniforms.green, uniforms.blue));
    let filtered = color.rgb * vec3f(0.86, 0.97, 0.95);
    // A thin dark line where the waterline crosses the lens.
    let meniscus = 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.004, gap));
    return vec4f(mix(filtered, uniforms.tint * color.a, fade) * meniscus, color.a);
}
