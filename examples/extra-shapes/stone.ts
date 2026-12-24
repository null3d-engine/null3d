// Polished stone for the floor: the reflection, bent a little by the floor's faint unevenness.
export const stone = /* wgsl */ `
#import null3d::reflection::{rippled_reflection}
var mirror: texture_2d<f32>;
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let slope = 0.004 * vec2f(sin(p.x * 3.1 + p.y * 1.7), sin(p.y * 2.9 - p.x * 1.3));
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        s.normal,
        vec3f(0.0, 1.0, 0.0),
        3.0,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
`;
