// The pool's water: rings that spread from the middle and a slow swell tilt its normal, and the
// tilt bends the reflection that the water reads.
export const ripples = /* wgsl */ `
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let r = max(length(p), 0.01);
    let swell = vec2f(cos(p.x * 2.3 + frame.time), cos(p.y * 3.1 - frame.time * 1.3)) * 0.0075;
    let slope = swell + p / r * cos(r * 7.0 - frame.time * 3.0) * 0.01;
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        s.normal,
        vec3f(0.0, 1.0, 0.0),
        1.5,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
`;
