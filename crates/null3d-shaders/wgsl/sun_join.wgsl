// The soft edges of the main directional light's shadow, and the shadows of the sky's clouds, as text
// that the engine joins into the shaders of a scene's materials. No pass draws with this shader. Its
// builds hold every function that `null3d::shadows` declares in its SUN_JOIN form, as the shader build
// writes them for each target. When a scene first asks for either, the engine loads this file and puts
// those functions into each shader that receives shadows, in place of the functions of the same names
// there (`packages/engine/src/gpu/sun-join.ts`).
#import null3d::shadows::{light_shadow, sun_shadow}

@vertex
fn vs() -> @builtin(position) vec4f {
    return vec4f(0.0, 0.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) place: vec4f) -> @location(0) vec4f {
    let up = vec3f(0.0, 1.0, 0.0);
    return vec4f(sun_shadow(place.xyz, up, up, up), light_shadow(0u, place.xyz, up, up, up, 1.0), 0.0, 1.0);
}
