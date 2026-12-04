// The cone of haze under a spot light, as a surface function for null3D. The three.js half builds
// the same function as nodes. Both fade the cone where the surface turns away from the camera, so the shell reads as a soft
// volume rather than a solid wedge. The cone mesh's vertex colors carry the light from the lens down
// to the floor, and one strength scales the whole cone with the power-on wave.
export const CONE_WGSL = /* wgsl */ `
struct Uniforms { strength: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let facing = abs(dot(normalize(input.normal), normalize(input.viewDirection)));
    s.baseColor = vec3f(0.0);
    s.emissive = input.vertexColor.rgb * (facing * facing * facing) * material.strength;
    s.alpha = 1.0;
    return s;
}
`;

/** The whole cone's light at full power, before the vertex colors darken it toward the floor. */
export const CONE_STRENGTH = 0.3;
