// The light that the stream's ripples gather, which the bed and the stones under the water share.
#define_import_path creek::ripple_light
#import null3d::noise::{value2}

/// The share of its dry color that a surface seen through the water keeps.
const UNDER_WATER: f32 = 0.68;

/// How many of the light net's cells cross a meter of the bed.
const NET_CELLS: f32 = 5.0;
/// The net's mean in shallow water and in deep, which a bed too far off to show the lines keeps.
const NET_MEAN: vec2f = vec2f(0.044, 0.105);

/// How far the ripples have gathered the light at a depth, from 0 in shallow water to 1.
fn gathered(sunk: f32) -> f32 {
    return smoothstep(0.1, 0.5, sunk);
}

/// The light that the water's ripples focus on the bed, from 0 to 1: thin lines between cells whose
/// middles wander, bent by a slow noise, and broken where a second noise lets them fade.
fn light_net(at: vec2f, sunk: f32, t: f32) -> f32 {
    let slow = vec2f(value2(at * 2.3 + vec2f(t * 0.35, 0.0)), value2(at * 2.3 + vec2f(5.2, t * 0.3))) - 0.5;
    let quick = vec2f(value2(at * 8.1 + vec2f(1.7, t * 0.6)), value2(at * 8.1 - vec2f(t * 0.5, 6.4))) - 0.5;
    let q = at * NET_CELLS + slow * 1.8 + quick * 0.75;
    let cell = floor(q);
    var nearest = 9.0;
    var second = 9.0;
    for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
            let c = cell + vec2f(f32(i), f32(j));
            let turn = 6.2831853 * vec2f(value2(c + vec2f(0.5, 0.5)), value2(c + vec2f(31.5, 17.5)));
            let away = c + 0.5 + 0.42 * sin(turn * 2.0 + vec2f(t * 1.1, t * 0.9)) - q;
            let d = length(away);
            if (d < nearest) {
                second = nearest;
                nearest = d;
            } else {
                second = min(second, d);
            }
        }
    }
    // The lines swell and thin along their length, so none closes round a whole cell. In shallow water
    // the ripples have little room to gather the light, so the lines stay thin.
    let width = (0.06 + 0.34 * value2(at * 3.7 + vec2f(9.0, t * 0.22))) * mix(0.4, 1.0, gathered(sunk));
    let line = 1.0 - smoothstep(0.0, width, second - nearest);
    return line * line * smoothstep(0.25, 0.7, value2(at * 1.7 + vec2f(t * 0.12, 3.0 - t * 0.09)));
}

/// The way of the sun's light under the water, as a unit vector: bent at the surface, and straight
/// down where the sun stands at the horizon or under it. `sun` is the way that its light travels.
fn sunk_ray(sun: vec3f) -> vec3f {
    let up = vec3f(0.0, 1.0, 0.0);
    return select(-up, refract(sun, up, 0.75), sun.y < -0.05);
}

/// The factor that the ripples put on the color of a surface under the water, `depth` meters down at
/// `p`, which faces along `n`: the net in its full lines close by, and in its mean where `width`, the
/// meters that a pixel spans, is too wide to show them. The net gathers over the first half meter and
/// sinks away with the depth. It comes down with the sun's bent rays, so it crosses a steep side as it
/// crosses the flat bed, and a side takes only the share that falls on it.
fn ripple_light(p: vec3f, n: vec3f, depth: f32, width: f32, strength: f32, sun: vec3f, t: f32) -> f32 {
    let ray = sunk_ray(sun);
    let taken = saturate(dot(n, ray) / ray.y);
    let mean = mix(NET_MEAN.x, NET_MEAN.y, gathered(depth));
    let net = mix(light_net(p.xz + ray.xz / ray.y * depth, depth, t), mean, smoothstep(0.12, 0.45, width * NET_CELLS));
    let reach = smoothstep(0.02, 0.5, depth) * exp(-1.7 * depth);
    return 1.0 + strength * taken * reach * (2.6 * net - 0.35);
}
