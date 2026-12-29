#define_import_path null3d::cover

// Snow, sand, ash and dust that settle on the upper faces of things. The share of a point that the
// cover hides follows how far the surface faces up, with an uneven edge, and it fills the surface's
// own hollows first. A material then blends the cover's color and roughness over its own by that
// share. Marks that feet and wheels press into the cover come from a map of depths, which bends the
// cover's normal.

#import null3d::noise::{value3}

/// How much of a point the cover hides, from 0 to 1. `normal` is the unit normal, with +y up.
/// `place` is the point in the world in meters, which varies the edge. `amount` is how much has
/// fallen: at 0 nothing lies, a thin fall holds on level faces alone, and at 1 it holds up to about
/// 70 degrees. `low` is how low the point lies in the surface's own relief, from 0 on a ridge to 1
/// in a crack, and 0.5 for a surface with no relief.
fn cover_share(normal: vec3f, place: vec3f, amount: f32, low: f32) -> f32 {
    if (amount <= 0.0) { return 0.0; }
    let edge = 0.65 * value3(place * 0.9) + 0.35 * value3(place * 3.7);
    let steepest = mix(0.97, 0.24, clamp(amount, 0.0, 1.0));
    let held = normal.y + 0.24 * (edge - 0.5) + 0.2 * (clamp(low, 0.0, 1.0) - 0.5);
    // The first tenth of the fall lets the cover in evenly, so a fall that grows never jumps.
    return smoothstep(steepest, steepest + 0.14, held) * smoothstep(0.0, 0.1, amount);
}

/// The normal of a covered point. The cover lies smoothly over the relief under it, so `relief`, the
/// normal with the surface's own maps, turns to `mesh`, the mesh's normal, by the cover's `share`.
fn cover_normal(relief: vec3f, mesh: vec3f, share: f32) -> vec3f {
    return normalize(mix(relief, mesh, 0.85 * clamp(share, 0.0, 1.0)));
}

/// The normal of a cover that marks are pressed into. `beside` holds the depths of the marks in
/// meters at the four places `reach` meters away: toward +x, -x, +z and -z. A mark's wall leans
/// away from its rim, so a low sun draws each print.
fn cover_marked(normal: vec3f, beside: vec4f, reach: f32) -> vec3f {
    let slope = vec2f(beside.x - beside.y, beside.z - beside.w) / (2.0 * max(reach, 1e-4));
    return normalize(normal + vec3f(slope.x, 0.0, slope.y));
}
