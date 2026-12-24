// The sea around the island: small waves bend its normal, and so the place where it reads the
// reflection.
export const water = /* wgsl */ `
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz + vec2f(0.3, 0.4) * frame.time;
    let slope = 0.04 * vec2f(cos(p.x * 2.1 + p.y * 0.7), cos(p.y * 2.7 - p.x * 0.5));
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        s.normal,
        vec3f(0.0, 1.0, 0.0),
        2.0,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
`;
