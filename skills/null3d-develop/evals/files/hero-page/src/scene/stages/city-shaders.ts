// The city stage's own surfaces: the ground with its roads, parks and suburbs, the spire's climbing
// light, the small lamps on masts and bridges, and the searchlights' glow. Each WGSL stands in its
// own literal, so the Vite plugin compiles it and types its uniforms. The pulse rings repeat the
// facades add-on's, since a literal cannot share a function.

/**
 * The ground: city blocks, plazas, parks and roads inside the city, and low-rise suburbs beyond it,
 * with street lamps that burn at night and the pulses of light that roll across the city.
 */
export const GROUND_WGSL = /* wgsl */ `
#import null3d::noise::{fbm2, random2, value2}

struct Uniforms {
    // How much of the city's own light burns: 0 by day, 1 by night.
    night: f32,
    // How strongly the pulses show, from 0 for none.
    pulse: f32,
    // How fast a pulse crosses the ground, in metres a second.
    waveSpeed: f32,
    // The cool pulse's start time and origin.
    waveStart: f32,
    waveX: f32,
    waveZ: f32,
    // The warm pulse's start time and origin.
    tapStart: f32,
    tapX: f32,
    tapZ: f32,
    // How far from the middle real houses stand, in metres; painted roofs carry on beyond it.
    reach: f32,
}

var cells: texture_2d<f32>;

// The kind of the city cell under a point: 0 blocks, 1 a park, 2 a plaza, 3 the street district.
fn cell_kind(p: vec2f) -> f32 {
    let c = floor((p + vec2f(550.0)) / 50.0);
    if (c.x < 0.0 || c.y < 0.0 || c.x > 21.0 || c.y > 21.0) {
        return 0.0;
    }
    return round(textureLoad(cells, vec2i(c), 0).r * 255.0);
}

fn plaza(p: vec2f) -> f32 {
    return select(0.0, 1.0, cell_kind(p) == 2.0);
}

// A park in the suburbs, one cell of 160 m in about seven. The same integer hash places the houses
// on the sketch's side, so no house stands in a park.
fn suburb_park(p: vec2f) -> f32 {
    let c = vec2i(floor(p / 160.0));
    let h = (c.x * 73856093) ^ (c.y * 19349663);
    return select(0.0, 1.0, (h & 1023) > 880);
}

fn pulse_ring(place: vec2f, origin: vec2f, start: f32, speed: f32) -> f32 {
    let age = frame.time - start;
    if (age < 0.0 || age > 6.0) {
        return 0.0;
    }
    let r = length(place - origin);
    let front = (r - age * speed) / 40.0;
    let behind = (r - age * speed + 70.0) / 70.0;
    return (0.7 * exp(-front * front) + 0.25 * exp(-behind * behind)) * (1.0 - smoothstep(3.5, 6.0, age));
}

fn pulse_light(place: vec2f) -> vec3f {
    if (material.pulse <= 0.0) {
        return vec3f(0.0);
    }
    let cool = pulse_ring(place, vec2f(material.waveX, material.waveZ), material.waveStart, material.waveSpeed);
    let warm = pulse_ring(place, vec2f(material.tapX, material.tapZ), material.tapStart, material.waveSpeed);
    return (vec3f(0.62, 0.55, 1.0) * cool + vec3f(1.0, 0.62, 0.25) * warm * 1.6) * material.pulse;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    // How many metres one pixel covers: fine paint fades before it would shimmer.
    let w = fwidth(p.x) + fwidth(p.y);
    let detail = 1.0 - smoothstep(2.0, 6.0, w);
    let fine = 1.0 - smoothstep(0.1, 0.4, w);
    let n = fbm2(p * 0.08, 2u) * 0.5 + 0.5;
    let city = step(abs(p.x), 550.0) * step(abs(p.y), 550.0);
    let kind = cell_kind(p);

    // The suburbs: streets every 40 m, lots of 10 m, and a park now and then. Real houses stand on
    // the lots near the city, so their lots are gardens; beyond them painted roofs carry the town
    // on into the haze, and far away it melts into its average colour.
    let sq = abs(fract((p + vec2f(20.0)) / 40.0) * 40.0 - vec2f(20.0));
    let s_road = 1.0 - step(3.0, min(sq.x, sq.y));
    let lot = floor(p / 10.0);
    let lh = random2(lot);
    let park = suburb_park(p);
    var roof = select(select(vec3f(0.44, 0.43, 0.41), vec3f(0.28, 0.28, 0.3), lh < 0.7), vec3f(0.34, 0.19, 0.14), lh < 0.35);
    roof *= 0.8 + 0.4 * random2(lot + vec2f(7.0));
    let garden = mix(vec3f(0.09, 0.13, 0.05), vec3f(0.2, 0.19, 0.17), step(0.62, lh));
    let painted = smoothstep(material.reach - 300.0, material.reach + 200.0, length(p));
    var suburb = mix(mix(mix(garden, roof, painted), vec3f(0.09, 0.15, 0.06), park), vec3f(0.07, 0.07, 0.08), s_road);
    suburb = mix(mix(vec3f(0.2, 0.18, 0.16), vec3f(0.1, 0.14, 0.06), park), suburb * 0.85, detail);
    let glow_lot = step(0.9, random2(lot + floor(frame.time * 0.04 + lh * 5.0))) * (1.0 - s_road) * (1.0 - park);
    let diag = fract((p.x + p.y) / 20.0) * 20.0 - 10.0;
    let lamp_dot = exp(-diag * diag / 6.0) * s_road;
    let suburb_lamps = mix(vec3f(1.0, 0.6, 0.3) * 0.012, vec3f(1.0, 0.62, 0.3) * (glow_lot * 0.12 + lamp_dot * 0.25), detail);

    // The city's own ground: pavement between the blocks, parks, plazas and roads.
    var base = vec3f(0.22, 0.21, 0.2) * (0.75 + 0.5 * n);
    var rough = 0.85;
    var lamps = vec3f(0.0);
    if (kind > 0.5 && kind < 1.5) {
        base = vec3f(0.08, 0.15, 0.05) * (0.6 + n);
    }
    if (kind > 1.5 && kind < 2.5) {
        let g = fract(p / 4.0);
        let joint = step(0.94, max(g.x, g.y)) * fine;
        base = vec3f(0.36, 0.35, 0.36) - joint * 0.05;
        rough = 0.6;
    }
    let q = abs(fract((p + vec2f(25.0)) / 50.0) * 50.0 - vec2f(25.0));
    let road_x = step(q.x, 6.0) * (1.0 - plaza(p - vec2f(7.0, 0.0)) * plaza(p + vec2f(7.0, 0.0)));
    let road_z = step(q.y, 6.0) * (1.0 - plaza(p - vec2f(0.0, 7.0)) * plaza(p + vec2f(0.0, 7.0)));
    if (max(road_x, road_z) * city > 0.5) {
        let along = select(p.x, p.y, road_x > 0.5);
        let across = select(q.y, q.x, road_x > 0.5);
        let mark = step(across, 0.18) * step(0.5, fract(along / 6.0)) * fine;
        // The rain has just passed: puddles lie on the tarmac and mirror the sky.
        let wet = 0.35 + 0.65 * smoothstep(0.45, 0.75, value2(p * 0.12));
        base = vec3f(0.05, 0.05, 0.055) + vec3f(0.5, 0.48, 0.4) * mark;
        rough = mix(0.62, 0.12, wet);
        let a = fract(along / 25.0) * 25.0 - 12.5;
        let b = across - 5.5;
        let pool = exp(-(a * a + b * b) / 18.0);
        lamps = vec3f(1.0, 0.55, 0.2) * mix(0.06, pool * 0.55, detail);
    }
    s.baseColor = mix(suburb, base, city);
    s.roughness = mix(0.9, rough, city);
    s.metalness = 0.0;
    s.emissive = mix(suburb_lamps, lamps, city) * material.night + pulse_light(p) * 0.15;
    return s;
}
`;

/** The spire: light that climbs its four ridges, brightest at night. */
export const SPIRE_WGSL = /* wgsl */ `
struct Uniforms {
    // How much of the city's own light burns: 0 by day, 1 by night.
    night: f32,
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // A thin film and a clear coat over the metal, so the low sun runs over it in colours.
    s.clearcoat = 0.5;
    s.clearcoatRoughness = 0.08;
    s.iridescence = 0.45;
    s.iridescenceIor = 1.5;
    s.iridescenceThickness = 420.0;
    // The mesh's texture coordinates hold each vertex's angle round the spire and its share of the
    // height, so the ridges stay on the lobes as the spire twists.
    let theta = input.uv.x * 6.2831853;
    let ridge = smoothstep(0.96, 1.0, cos(4.0 * theta));
    let climb = pow(fract(input.uv.y * 5.0 - frame.time * 0.18), 10.0);
    s.emissive += vec3f(0.62, 0.52, 1.0) * ridge * (0.6 + 5.0 * climb) * mix(0.1, 1.0, material.night);
    return s;
}
`;

/**
 * Small lamps, one row each: the red lights that blink at the tips of the masts, and the steady
 * lamps along the bridges. A row's colour tints its light; its first value is its blink's phase and
 * its second whether it blinks.
 */
export const LAMP_WGSL = /* wgsl */ `
struct Uniforms {
    // How much of the city's own light burns: 0 by day, 1 by night.
    night: f32,
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let wave = sin(frame.time * 1.6 + object.values.x * 6.28318) * 0.5 + 0.5;
    let blink = mix(1.0, smoothstep(0.55, 1.0, wave), object.values.y);
    s.baseColor = vec3f(0.02);
    s.roughness = 0.6;
    s.emissive = input.vertexColor.rgb * (0.3 + 5.0 * blink) * mix(0.08, 1.0, material.night);
    return s;
}
`;

/**
 * A searchlight's beam as a glowing cone. It glows most where the eye looks across it and fades
 * along its length.
 */
export const BEAM_WGSL = /* wgsl */ `
struct Uniforms {
    tint: vec3f,
    // How much of the beam shows, from 0 for none.
    on: f32,
    // The beam's source in the world, and its length in metres.
    source: vec3f,
    length: f32,
}

fn unlit(input: SurfaceInput) -> vec4f {
    let edge = pow(abs(dot(normalize(input.normal), input.viewDirection)), 1.6);
    // How far along the beam the point lies, from 0 at its source to 1 at its far end.
    let along = clamp(length(input.worldPosition - material.source) / material.length, 0.0, 1.0);
    let a = edge * pow(1.0 - along, 1.2) * smoothstep(0.0, 0.03, along) * 1.2 * material.on;
    return vec4f(material.tint * a, a);
}
`;
