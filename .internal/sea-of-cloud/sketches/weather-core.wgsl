// Sea of cloud: the weather map, as a full-screen pass (an effect's WGSL) of 512 x 512.
// PROTOTYPE. NOT COMPILED OR RUN. It shows the shape of the growth field for the builder.
//
// For each place round the camera the map holds the cloud's cover, its top, its kind and its age.
// The deck is a lumpy sheet whose cover and tops drift and change slowly. Towers live in cells:
// each cell's tower is born, climbs, stands, thins away, and a new one is born at a new place in
// the cell. Storm cells live on a coarser grid, last longer, climb to the anvil's ceiling.
//
// Units are kilometres and simulated seconds. Values stay far inside half precision's range, as
// hard rule 23 asks for WebGL2: the clocks are wrapped by the sketch.

#import null3d::noise::{pcg3d, fbm2}

struct Uniforms {
    // The wind's offset of the field in x and z (km, wrapped), the growth clock (simulated seconds
    // times the growth speed, wrapped), and the seed.
    field: vec4f,
    // The deck's thickness (km), the deck's cover (0 to 1), the towers' highest top (km), the share
    // of tower cells that hold a tower (0 to 1).
    deck: vec4f,
    // The share of storm cells that hold a storm (0 to 1), the deck's own slow clock, two spares.
    storm: vec4f,
}

/// The distance in km at which the map's warp halves its texel density.
const WARP: f32 = 40.0;
const DECK_BASE: f32 = 1.2;
const CEILING: f32 = 12.0;

fn unit(h: u32) -> f32 {
    return f32(h >> 8u) / 16777216.0;
}

fn remap(v: f32, a: f32, b: f32, c: f32, d: f32) -> f32 {
    return c + (v - a) * (d - c) / max(b - a, 1e-4);
}

/// The place round the camera, in km, that the map's texel at `uv` holds. The middle is the
/// camera's foot, and the texels grow with distance, so the map's edge reaches the horizon. The
/// march reads the map at `0.5 + 0.5 * xz / (length(xz) + WARP)`, the inverse of this.
fn place(uv: vec2f) -> vec2f {
    let m = uv * 2.0 - 1.0;
    let r = min(length(m), 0.999);
    return m * WARP / (1.0 - r);
}

/// The strongest tower round `x` from a grid of cells `size` km wide: its cover, its top in km, its
/// kind and its age in its life, from 0 at birth to 1 at its end.
fn towers(
    x: vec2f,
    size: f32,
    life: vec2f,
    peak: vec2f,
    radius: vec2f,
    chance: f32,
    kind: f32,
    salt: u32,
) -> vec4f {
    let cell = vec2i(floor(x / size));
    var best = vec4f(0.0);
    for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
            let id = cell + vec2i(i, j);
            let h = pcg3d(vec3u(bitcast<u32>(id.x), bitcast<u32>(id.y), salt));
            // Each cell has a life of its own length, and starts at its own point in it.
            let span = mix(life.x, life.y, unit(h.x));
            let clock = uniforms.field.z + unit(h.y) * span;
            let round = floor(clock / span);
            let age = clock / span - round;
            // Each life of the cell draws a new place, size and height.
            let g = pcg3d(vec3u(h.z, bitcast<u32>(i32(round)), salt + 1u));
            if unit(g.x) > chance {
                continue;
            }
            let centre = (vec2f(id) + 0.15 + 0.7 * vec2f(unit(g.y), unit(g.z))) * size;
            // The crown climbs over the first part of the life, and the tower thins away at its end.
            let grow = smoothstep(0.0, 0.45, age);
            let decay = 1.0 - smoothstep(0.7, 1.0, age);
            let r = mix(radius.x, radius.y, unit(g.y ^ g.z)) * mix(0.45, 1.0, grow);
            let near = 1.0 - smoothstep(0.35 * r, r, length(x - centre));
            let height = mix(peak.x, peak.y, unit(g.z ^ h.x));
            let top = mix(DECK_BASE + uniforms.deck.x, height, grow);
            let cover = near * decay;
            if cover > best.x {
                best = vec4f(cover, top, kind, age);
            }
        }
    }
    return best;
}

fn effect(input: EffectInput) -> vec4f {
    // The wind carries the whole field, the towers' cells included.
    let x = place(input.uv) + uniforms.field.xy;
    // The deck: a lumpy sheet whose cover and tops change slowly with its own clock.
    let n = fbm2(x / 9.0 + vec2f(uniforms.storm.y * 2e-4, 0.0), 4u) * 0.5 + 0.5;
    let cover = clamp(remap(n, 1.0 - uniforms.deck.y, 1.0, 0.0, 1.0), 0.0, 1.0);
    let top = DECK_BASE + uniforms.deck.x * mix(0.55, 1.0, n);
    var w = vec4f(cover, top / CEILING, 0.0, 0.5);
    // Cumulus towers: cells 5 km wide, lives of 15 to 40 simulated minutes.
    let peak = uniforms.deck.z;
    let cu = towers(
        x, 5.0, vec2f(900.0, 2400.0), vec2f(0.6, 1.0) * peak, vec2f(0.8, 2.5),
        uniforms.deck.w, 0.5, bitcast<u32>(i32(uniforms.field.w)),
    );
    // Storm towers: cells 45 km wide, lives of 1 to 2.5 simulated hours, anvils at the ceiling.
    let cb = towers(
        x, 45.0, vec2f(3600.0, 9000.0), vec2f(9.0, CEILING), vec2f(4.0, 9.0),
        uniforms.storm.x, 1.0, bitcast<u32>(i32(uniforms.field.w)) + 977u,
    );
    for (var k = 0; k < 2; k++) {
        let t = select(cb, cu, k == 0);
        if t.x > 0.0 {
            // A tower rises out of the deck: its cover joins the deck's, and its top wins where it
            // stands, fading into the deck's at its edge.
            let joined = max(w.r, t.x);
            let crown = mix(w.g * CEILING, max(t.y, w.g * CEILING), smoothstep(0.0, 0.6, t.x));
            w = vec4f(joined, crown / CEILING, max(w.b, t.z * step(0.2, t.x)), t.w);
        }
    }
    return w;
}
