// The project's own full-screen effect, in a file of its own: it turns the picture warmer.
struct Uniforms { warmth: f32 }

fn effect(input: EffectInput) -> vec4f {
    let gain = vec3f(1.0 + uniforms.warmth, 1.0, 1.0 - uniforms.warmth);
    return vec4f(input.color.rgb * gain, input.color.a);
}
