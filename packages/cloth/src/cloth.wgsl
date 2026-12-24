// The cloth's material. The vertex function moves a far piece by the wind bend, whose formula is the
// solver's own (`crates/null3d-cloth-wasm/src/bend.rs`), and a near piece by the offsets that the
// solver wrote. A piece's row values pick the way: the lean across and along, each with its change
// over a step, then the ripples' phase and the air's speed, or a negative number for a solved or a
// hidden piece.
var cloth: texture_2d<f32>;
// The threads: the slope of the weave across and down, then how light each thread is.
var weave: texture_2d<f32>;

struct Uniforms {
    // The fixed steps from the solved shape to this frame and to the frame before.
    alpha: vec2f,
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
}

const RATE: f32 = 30.0;
const RIPPLE_HALF: f32 = 6.0;
const RIPPLE_TURNS: f32 = 0.45;
const STEP_SCALE: f32 = 1.0;
const CURVE_SCALE: f32 = 0.3;
const LEAN_SCALE: f32 = 0.25;
/// The width of a hem, in meters.
const HEM: f32 = 0.022;
/// How much brighter thin cloth glows than a plain sheet that passes the same share of light: the
/// light comes through the gaps between its threads too, which lose none of it.
const GLOW: f32 = 1.7;
/// The width of cloth that one repeat of the weave covers, in meters.
const WEAVE: f32 = 0.04;
/// How far toward the sun the shadow lookup reads, in meters, and its growth for each meter from the
/// camera, where the shadow map's texels are larger.
const CLEAR: f32 = 0.022;
const CLEAR_AWAY: f32 = 0.0012;

// The functions from here to `sway_at` name each number apart: the add-on's unit test runs this text
// against the solver's own bend.
fn hang(x: f32, z: f32, r: f32) -> vec3f {
    let up = 1.0 - sqrt(1.0 - min(x * x + z * z, 1.0));
    return vec3f(x * r, up * r, z * r);
}

/// The bend's offset at a point of the cloth: how far across it lies, how far below its hinge, how
/// far it swings with its rope, and its share of the ripples.
fn bend(sway: vec4f, ahead: f32, a: f32, d: f32, g: f32, r: f32) -> vec3f {
    let height = r * material.span * material.ripple * sway.w / (sway.w + RIPPLE_HALF);
    let phase = sway.z + 6.2831853 * RIPPLE_TURNS * sway.w / material.span * ahead / RATE;
    if (material.flies > 0.5) {
        let e2 = min(sway.x * sway.x + sway.y * sway.y, 1.0);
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
    let cloth_at = hang(sway.x, sway.y, d);
    let rope_at = hang(0.8 * sway.x, 0.8 * sway.y, g);
    return vec3f(cloth_at.x + rope_at.x, cloth_at.y + rope_at.y, cloth_at.z + rope_at.z + wave);
}

/// The two shares from -1 to 1 that one number holds.
fn unpair(x: f32) -> vec2f {
    let first = floor(x / 4096.0);
    return vec2f((first - 2048.0) / 2047.0, (x - first * 4096.0 - 2048.0) / 2047.0);
}

/// A far piece's lean, phase and air speed at a share of the step. The solved shapes lie half a step
/// behind their newest point, so the bend does too.
fn sway_at(row: vec4f, ahead: f32) -> vec4f {
    let x = unpair(row.x);
    let z = unpair(row.y);
    let on = LEAN_SCALE * (ahead - 1.5);
    return vec4f(x.x + x.y * on, z.x + z.y * on, row.z, row.w);
}

fn vertexOffset(input: VertexInput) -> vec3f {
    let row = object.values;
    if (row.w < -1.5) {
        // Every vertex of a hidden piece meets in one point, so it covers no pixel.
        return -input.position;
    }
    let ahead = select(material.alpha.x, material.alpha.y, frame.lastFrame);
    if (row.w < 0.0) {
        let curve = vec3f(unpair(input.vertexRecord.w), input.tangent.w) * CURVE_SCALE;
        return input.vertexRecord.xyz
            + ahead * (input.tangent.xyz * STEP_SCALE + 0.5 * ahead * curve);
    }
    return bend(sway_at(row, ahead), ahead - 1.5, input.uv1.x, input.uv1.y, input.colors.g * material.swing, input.colors.r);
}

/// The normal of a bent piece whose cloth has the normal `rest` before the bend. The bend moves the
/// cloth's two directions at the pixel, and the normal stands on both.
fn bent_normal(values: vec4f, at: vec2f, rest: vec3f) -> vec3f {
    let e = 0.01 * material.span;
    let row = sway_at(values, material.alpha.x);
    let ahead = material.alpha.x - 1.5;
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
    // The slope of the cloth's own folds. The limit keeps a fold's steepest side finite.
    let slope = rest.xy / (select(-1.0, 1.0, rest.z >= 0.0) * max(abs(rest.z), 0.1));
    let x = vec3f(e, 0.0, -slope.x * e) + across - here;
    let y = vec3f(0.0, e, -slope.y * e) - down + here;
    return normalize(cross(x, y));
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
        let rest = normalize(s.normal * object.normalMatrix);
        s.normal = normalize(object.normalMatrix * bent_normal(row, input.uv1, rest));
    }
    // The smooth surface picks the side that the camera sees. A flat triangle at a fold's edge can
    // face the other way from the cloth around it, and would show as a patch of the other side.
    let to_camera = camera.position - input.worldPosition;
    s.normal *= select(-1.0, 1.0, dot(s.normal, to_camera) >= 0.0);
    s.diffuseTransmissionColor *= ink.rgb * GLOW;
    if (material.rope > 0.5) {
        // The strands of a rope wind around it.
        let strand = fract(input.uv.x * 3.0 + input.uv.y * 0.5) - 0.5;
        s.baseColor *= 1.0 - 1.6 * strand * strand;
    } else if (material.size.x > 0.0) {
        let pixel = max(abs(across.x) + abs(down.x), abs(across.y) + abs(down.y));
        // The hem and the threads fade out where a pixel covers them.
        let tilt = (threads.xy - 0.5) * 0.5;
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
