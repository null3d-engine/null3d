// A security monitor: a camera's live picture from a scene pass, graded as such cameras show it,
// with the screen's canvas drawn over it, and the LCD panel's structure of screen.wgsl on top. The
// canvas holds the camera's text, so its alpha lets the picture show through everywhere else.

#import null3d::math::{TAU}
#import null3d::noise::{random2}

var screen: texture_2d<f32>;
var feed: texture_2d<f32>;

struct Uniforms {
    // The canvas's size in texels.
    resolution: vec2f,
    // How brightly the panel glows.
    glow: f32,
    // The panel's power, from 0 for off to 1 for full.
    power: f32,
    // The sub-pixels' strength, from 0 for none to 1.
    subpixels: f32,
    // The scan band's strength, and the darkness between the texel rows.
    scan: f32,
    // The share of the texels that never light, from 0 for none.
    dead: f32,
    // How much the picture's gain lifts a dark scene, from 0 for none to 1.
    gain: f32,
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The texture coordinate in texels, and how many texels one pixel covers. A derivative belongs
    // to uniform control flow, so both come before any branch.
    let texel = input.uv * material.resolution;
    let footprint = max(fwidth(texel).x, fwidth(texel).y);
    let f = fract(texel);

    // The camera's picture: washed of most of its color, lifted by the gain in the dark, with soft
    // lines that roll down and a little grain that changes every frame.
    let raw = textureSampleLevel(feed, feedSampler, input.uv, 0.0).rgb;
    let light = dot(raw, vec3f(0.2126, 0.7152, 0.0722));
    var picture = mix(vec3f(light), raw, 0.35);
    picture = mix(picture, sqrt(picture * 0.6), material.gain);
    let lines = 0.9 + 0.1 * sin(input.uv.y * 380.0 + frame.time * 5.0);
    let grain = 0.94 + 0.12 * random2(floor(texel) + vec2f(floor(frame.time * 24.0)));
    picture *= lines * grain;
    let rim = 1.0 - pow(length(input.uv - vec2f(0.5)) * 1.15, 4.0);
    picture *= rim;

    // The camera's text over the picture.
    let text = textureSampleLevel(screen, screenSampler, input.uv, 0.0);
    var colour = mix(picture, text.rgb, text.a);

    // The panel's raster, the drifting band and the dead texels, as screen.wgsl draws them.
    let close = 1.0 - smoothstep(0.3, 0.6, footprint);
    let bar = f.x * 3.0;
    let lit = vec3f(
        1.0 - smoothstep(0.35, 0.5, abs(bar - 0.5)),
        1.0 - smoothstep(0.35, 0.5, abs(bar - 1.5)),
        1.0 - smoothstep(0.35, 0.5, abs(bar - 2.5)),
    );
    colour *= mix(vec3f(1.0), 0.3 + 0.7 * lit, material.subpixels * close);
    let sweep = pow(0.5 + 0.5 * sin((input.uv.y * 0.8 - frame.time * 0.06) * TAU), 6.0);
    colour *= 1.0 + material.scan * 0.18 * sweep;
    let gap = smoothstep(0.6, 0.95, f.y);
    colour *= 1.0 - material.scan * mix(0.08, 0.5, close) * gap;
    let dead = step(random2(floor(texel) + vec2f(0.5)), material.dead);
    colour *= 1.0 - 0.85 * dead * close;

    s.baseColor = vec3f(0.0);
    s.metalness = 0.0;
    s.roughness = 0.4;
    s.emissive = colour * material.glow * material.power;
    return s;
}
