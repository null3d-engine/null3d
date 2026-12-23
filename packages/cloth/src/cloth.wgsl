// The cloth's material. The vertex function moves a far piece by the wind bend, whose formula is the
// solver's own (`crates/null3d-cloth-wasm/src/bend.rs`), and a near piece by the offsets that the
// solver wrote. A piece's row values pick the way: the lean across and along, the ripples' phase
// and the air's speed, or a negative number for a solved or a hidden piece.
var cloth: texture_2d<f32>;
// The threads: the slope of the weave across and down, then how light each thread is.
var weave: texture_2d<f32>;

struct Uniforms {
    // The fixed steps from the solved shape to this frame and to the frame before.
    alpha: f32,
    lastAlpha: f32,
    // 1 for a flag, which flies from its pole, and 0 for cloth that hangs.
    flies: f32,
    // The length that the ripples run along, their height for each meter of it, and their turns
    // across and along the cloth.
    along: f32,
    across: f32,
    span: f32,
    ripple: f32,
    // How far the rope that holds the cloth swings, in meters, at the largest vertex number.
    swing: f32,
    // 1 for a bare rope, and 0 for cloth.
    rope: f32,
    // The cloth's width and height in meters, or 0 for cloth with no hem.
    size: vec2f,
    // How strongly the small wrinkles show.
    wrinkle: f32,
}

const RATE: f32 = 60.0;
const RIPPLE_HALF: f32 = 6.0;
const RIPPLE_TURNS: f32 = 0.45;
const STEP_SCALE: f32 = 0.5;
/// The width of a hem, in meters.
const HEM: f32 = 0.022;
/// The width of cloth that one repeat of the weave covers, in meters.
const WEAVE: f32 = 0.04;
/// How far toward the sun the shadow lookup reads, in meters, and its growth for each meter from the
/// camera, where the shadow map's texels are larger.
const CLEAR: f32 = 0.022;
const CLEAR_AWAY: f32 = 0.0012;

fn hang(lean: vec2f, r: f32) -> vec3f {
    let up = 1.0 - sqrt(1.0 - min(dot(lean, lean), 1.0));
    return vec3f(lean.x, up, lean.y) * r;
}

/// The bend's offset at a point of the cloth: how far across it lies, how far below its hinge, how
/// far it swings with its rope, and its share of the ripples.
fn bend(sway: vec4f, ahead: f32, a: f32, d: f32, g: f32, r: f32) -> vec3f {
    let height = r * material.span * material.ripple * sway.w / (sway.w + RIPPLE_HALF);
    let phase = sway.z + 6.2831853 * RIPPLE_TURNS * sway.w / material.span * ahead / RATE;
    if (material.flies > 0.5) {
        let e2 = min(dot(sway.xy, sway.xy), 1.0);
        let e = max(sqrt(e2), 0.05);
        let turn = phase - a * material.along;
        let wave = height * (0.7 * sin(turn + d * material.across)
            + 0.3 * sin(1.7 * turn - d * 1.6 * material.across));
        return vec3f(
            a * (sway.x - 1.0) - sway.y / e * wave,
            -a * sqrt(1.0 - e2),
            a * sway.y + sway.x / e * wave,
        );
    }
    let turn = phase - d * material.along;
    let wave = height * (0.65 * sin(turn + a * material.across)
        + 0.35 * sin(1.7 * turn - a * 1.9 * material.across));
    return hang(sway.xy, d) + hang(0.8 * sway.xy, g) + vec3f(0.0, 0.0, wave);
}

fn vertexOffset(input: VertexInput) -> vec3f {
    let row = object.values;
    if (row.w < -1.5) {
        // Every vertex of a hidden piece meets in one point, so it covers no pixel.
        return -input.position;
    }
    let ahead = select(material.alpha, material.lastAlpha, frame.lastFrame);
    if (row.w < 0.0) {
        return input.vertexRecord.xyz + input.tangent.xyz * (ahead * STEP_SCALE);
    }
    return bend(row, ahead - 1.0, input.uv1.x, input.uv1.y, input.colors.g * material.swing, input.colors.r);
}

/// The normal of a bent piece, from the slope of the bend at the pixel's place on the cloth.
fn bent_normal(row: vec4f, at: vec2f) -> vec3f {
    let e = 0.01 * material.span;
    let ahead = material.alpha - 1.0;
    var here: vec3f;
    var across: vec3f;
    var down: vec3f;
    if (material.flies > 0.5) {
        let s = 1.0 / material.span;
        here = bend(row, ahead, at.x, at.y, 0.0, at.x * s);
        across = bend(row, ahead, at.x + e, at.y, 0.0, (at.x + e) * s);
        down = bend(row, ahead, at.x, at.y + e, 0.0, at.x * s);
    } else {
        let s = 1.0 / material.span;
        here = bend(row, ahead, at.x, at.y, 0.0, at.y * s);
        across = bend(row, ahead, at.x + e, at.y, 0.0, at.y * s);
        down = bend(row, ahead, at.x, at.y + e, 0.0, (at.y + e) * s);
    }
    let x = vec3f(e, 0.0, 0.0) + across - here;
    let y = vec3f(0.0, e, 0.0) - down + here;
    return normalize(cross(x, y));
}

/// The slope of the small wrinkles at a place on the cloth in meters: creases that wander and cross,
/// smaller than the folds that the solver moves.
fn wrinkles(at: vec2f) -> vec2f {
    let bent = at + 0.05 * sin(at.yx * vec2f(9.0, 13.0) + vec2f(1.3, 4.1));
    let one = cos(dot(bent, vec2f(41.0, 17.0)) + 2.0 * sin(bent.y * 11.0));
    let two = cos(dot(bent, vec2f(-23.0, 53.0)) + 2.0 * sin(bent.x * 7.0 + 2.0));
    let three = cos(dot(bent, vec2f(97.0, -61.0)) + 1.5 * sin(bent.y * 19.0));
    return 0.05 * vec2f(41.0, 17.0) / 44.0 * one
        + 0.05 * vec2f(-23.0, 53.0) / 58.0 * two
        + 0.03 * vec2f(97.0, -61.0) / 115.0 * three;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let ink = textureSample(cloth, clothSampler, input.uv);
    let at = input.uv * material.size;
    let threads = textureSample(weave, weaveSampler, at / WEAVE);
    let across = dpdx(at);
    let down = dpdy(at);
    let right = dpdx(input.worldPosition);
    let below = dpdy(input.worldPosition);
    s.baseColor *= ink.rgb;
    let row = object.values;
    if (row.w >= 0.0 && (material.flies > 0.5 || input.uv1.y > 0.001)) {
        let local = bent_normal(row, input.uv1);
        // The bend tilts the normal that the cloth's own folds give it at rest.
        let world = object.normalMatrix * (local - vec3f(0.0, 0.0, 1.0));
        s.normal = normalize(s.normal + select(-world, world, input.frontFacing));
    }
    // The smooth surface picks the side that the camera sees. A flat triangle at a fold's edge can
    // face the other way from the cloth around it, and would show as a patch of the other side.
    let to_camera = camera.position - input.worldPosition;
    s.normal *= select(-1.0, 1.0, dot(s.normal, to_camera) >= 0.0);
    s.diffuseTransmissionColor *= ink.rgb;
    if (material.rope > 0.5) {
        // The strands of a rope wind around it.
        let strand = fract(input.uv.x * 3.0 + input.uv.y * 0.5) - 0.5;
        s.baseColor *= 1.0 - 1.6 * strand * strand;
    } else if (material.size.x > 0.0) {
        let pixel = max(abs(across.x) + abs(down.x), abs(across.y) + abs(down.y));
        // The hem and the threads fade out where a pixel covers them.
        let tilt = wrinkles(at) * material.wrinkle * saturate(0.03 / max(pixel, 1e-5))
            + (threads.xy - 0.5) * 0.5;
        // The change of the place on the cloth over the picture turns the slope to the world.
        let area = across.x * down.y - down.x * across.y;
        let along = (right * down.y - below * across.y) * tilt.x;
        let along_down = (below * across.x - right * down.x) * tilt.y;
        s.normal = normalize(s.normal - (along + along_down) * sign(area) / max(abs(area), 1e-12));
        // A hem is two layers of cloth, so it passes less light, with a line of stitches inside it.
        let edge = min(min(at.x, material.size.x - at.x), min(at.y, material.size.y - at.y));
        let hem = 1.0 - smoothstep(HEM - pixel, HEM + pixel, edge);
        let stitch = 1.0 - smoothstep(0.0012, 0.0012 + 1.5 * pixel, abs(edge - HEM));
        s.diffuseTransmissionColor *= (1.0 - 0.45 * hem) * (0.8 + 0.4 * threads.z);
        s.baseColor *= (0.86 + 0.28 * threads.z)
            * (1.0 - 0.16 * stitch * saturate(0.006 / max(pixel, 1e-5)));
    }
    s.diffuseNormal = s.normal;
    s.ambientNormal = s.normal;
    // A curved fold that faces the sun lies within the shadow filter's reach of its own slopes. The
    // lookup clears them, and stays closer than the next layer of a fold.
    s.shadowOffset = -engine_frame.sun_direction.xyz
        * (CLEAR + CLEAR_AWAY * distance(input.worldPosition, camera.position));
    return s;
}
