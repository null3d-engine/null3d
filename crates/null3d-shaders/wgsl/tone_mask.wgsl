enable draw_index;

// The tone mask: the objects whose material keeps its color as the display shows it, drawn from the
// camera's view into the mask's blue channel, where the scene's depth leaves them. The final pass
// reads the mask to skip the tone curve for those pixels. Only the objects of this layout draw, so
// every fragment that reaches the target marks its pixel.
//
// null3d::mesh finds each instance as it does for the templates that shade, and the position is
// invariant, so an object stands exactly where the scene passes drew it. The pass tests depth and
// writes none, so a part that another surface hides marks nothing.
//
// The SKIN builds skin each vertex with the joint texture, where the engine skins in the vertex
// shader rather than in the skinning pass. The MORPH builds, which only WebGL2 has, move it by the
// mesh's morph targets before that.
#import null3d::mesh::{InstanceIn, clip_of, find_instance, relative_position}
#ifdef CARDS
#import null3d::mesh::{thinned}
#endif
#import null3d::vertex::{mesh_position}
#ifdef SKIN
#import null3d::mesh::{skin_of, skinned_point}
#endif
#ifdef MORPH
#import null3d::mesh::{Morphed, morph_vertex}
#endif

/// The vertex attributes that the template reads: every vertex format has the first two.
struct VertexIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
#ifdef SKIN
    @location(6) joints: vec4u,
    @location(7) weights: vec4f,
#endif
#ifdef MORPH
    @location(8) morph: vec2f,
#else ifdef CARDS
    /// The vertex record, which holds each leaf card's anchor and rank.
    @location(8) vertex_record: vec4f,
#endif
}

@vertex
fn vs(v: VertexIn, i: InstanceIn) -> @invariant @builtin(position) vec4f {
    let found = find_instance(i);
#ifdef MORPH
    let source = Morphed(mesh_position(v.position), v.normal, vec3f(0.0), vec4f(1.0));
    let rest = morph_vertex(found, v.morph, source).position;
#else ifdef CARDS
    let rest = thinned(i, mesh_position(v.position), v.vertex_record);
#else
    let rest = mesh_position(v.position);
#endif
#ifdef SKIN
    let position = skinned_point(skin_of(found, v.joints, v.weights), rest);
#else
    let position = rest;
#endif
    return clip_of(found, relative_position(found, position));
}

@fragment
fn fs() -> @location(0) vec4f {
    return vec4f(0.0, 0.0, 1.0, 0.0);
}
