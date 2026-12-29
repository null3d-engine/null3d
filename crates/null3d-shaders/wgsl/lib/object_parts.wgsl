#define_import_path null3d::object_parts

#ifdef OBJECT_PARTS
#import null3d::mesh::{BLEND_FLAG, frame, material_subsurface, material_surface_masks, material_wetness}
#import null3d::noise::{value3}
#import null3d::subsurface::{scatter_direct_diffuse}
#endif

// The parts of a surface's shading that few scenes draw: wetness, the rules of a surface mask and
// the cheap form of light under the surface. Every build of a scene's objects holds the short form
// of each function here, which gives what a surface without the part shows, so a scene that never
// asks for a part downloads no code of it and runs no test for it. The OBJECT_PARTS build of
// `object_parts.wgsl` holds the full forms. When a scene first asks for a part, the engine loads
// that build and puts the full forms into the shaders in place of the short ones, as text
// (`packages/engine/src/gpu/part-joiner.ts`).
//
// Colored shadows (null3d::shadows), the fog that takes the sky's color (null3d::mesh) and hexagon
// tiling (null3d::hex_tiling) are parts too, whose functions stand beside what they read.
//
// A function here takes plain numbers and vectors alone. A struct's members can differ from build
// to build, and the same text must fit them all.

#ifdef OBJECT_PARTS
/// Each channel's scatter distance in world units (subsurfaceRadius times its share) and the
/// surface's curvature, one over its radius in world units, all zero while the material scatters
/// no light here.
var<private> scatter_row: vec4f = vec4f(0.0);
#endif

/// Notes how the material `id`, whose flags are `flags`, scatters light under a surface whose
/// normal and place change by `normal_dx`, `normal_dy`, `position_dx` and `position_dy` between
/// pixels, for the calls of `light_under_surface` that follow. Where the blur of the subsurface light
/// runs, the frame says so and nothing scatters here. A blended surface scatters nothing, as the
/// blur leaves it alone.
fn note_scatter(
    id: u32,
    flags: u32,
    normal_dx: vec3f,
    normal_dy: vec3f,
    position_dx: vec3f,
    position_dy: vec3f,
) {
#ifdef OBJECT_PARTS
    if frame.reflection_corner.w <= 0.5 || (flags & BLEND_FLAG) != 0u {
        return;
    }
    // The curvature comes from the change of the mesh's normal across the screen.
    let curvature = 0.5 * (
        length(normal_dx) / max(length(position_dx), 1e-6)
        + length(normal_dy) / max(length(position_dy), 1e-6)
    );
    let row = material_subsurface(id);
    if curvature > 1e-4 && row.w > 0.0 {
        scatter_row = vec4f(max(row.rgb, vec3f(0.0)) * row.w, curvature);
    }
#endif
}

/// The diffuse light that a surface reflects from one direct light, `plain` as `direct_light` gives
/// it, after the scattering that `note_scatter` noted. `light` is the light times the surface's
/// openness and Lambert diffuse factor.
fn light_under_surface(
    plain: vec3f,
    light: vec3f,
    specular: vec3f,
    specular_grazing: f32,
    roughness: f32,
    normal: vec3f,
    to_view: vec3f,
    to_light: vec3f,
) -> vec3f {
#ifdef OBJECT_PARTS
    if scatter_row.x + scatter_row.y + scatter_row.z > 0.0 {
        return scatter_direct_diffuse(
            light,
            specular,
            specular_grazing,
            roughness,
            normal,
            to_view,
            to_light,
            scatter_row.xyz,
            scatter_row.w,
        );
    }
#endif
    return plain;
}

/// The base color of a surface of the material `id` with the material's wetness, then its
/// roughness. `relative` is the point relative to the camera.
///
/// Water in the pores sends light through the surface more times before it leaves, so a dark porous
/// body darkens more than a pale or glazed one and its hue deepens, while a water surface soaks
/// every part at or below its height and damps the band above it. The texture and normal stay, and
/// the film lowers the roughness toward the material's soaked roughness and never raises it.
fn wet_look(id: u32, relative: vec3f, color: vec3f, roughness: f32, metalness: f32) -> vec4f {
#ifdef OBJECT_PARTS
    let dry = vec4f(color, roughness);
    let wetness = material_wetness(id);
    if wetness.x <= 0.0 && wetness.z <= 0.0 {
        return dry;
    }
    let packed = u32(wetness.w);
    let porous = select(
        f32(packed & 255u) / 255.0,
        saturate(roughness * (1.0 - metalness)),
        ((packed >> 16u) & 255u) != 0u,
    );
    let wet_roughness = f32((packed >> 8u) & 255u) / 255.0;
    var wet = clamp(wetness.x, 0.0, 1.0);
    if wetness.z > 0.0 {
        // The world position, whose height above the water surface decides the band. The noise
        // moves the band's upper edge and leaves the water line alone, as the terrain's does.
        let world = relative + frame.camera_world.xyz;
        let above = (world.y - wetness.y) * wetness.z;
        let edge = above * (1.0 + value3(world * 1.7 + vec3f(3.1, 5.2, 7.7)) * 0.6);
        wet = max(wet, 1.0 - smoothstep(0.0, 1.0, edge));
    }
    if wet <= 0.0 {
        return dry;
    }
    let bright = dot(color, vec3f(0.2126, 0.7152, 0.0722));
    let body = max(mix(vec3f(bright), color, 0.3), vec3f(0.0001));
    // The film can only lower roughness: a surface smoother than the soaked roughness keeps its
    // polish.
    return vec4f(
        color * pow(body, vec3f(0.6 * wet * porous)),
        mix(roughness, min(roughness, wet_roughness), wet),
    );
#else
    return vec4f(color, roughness);
#endif
}

#ifdef OBJECT_PARTS
/// The weights of the surface mask rules at a point, from the mask texel's channels: red holds
/// ambient occlusion, green signed curvature (0.5 flat, above convex, below cavity), blue porosity
/// and alpha lowness from the mesh's top to its bottom. `packed` holds the four rule amounts, six
/// bits each, above the 1 that marks a mask (`material_surface_masks`). `world` and `normal` are
/// the point and the unit normal in world space, whose up is +y, so moss gathers on top, dirt low
/// in cavities and rust streaks down porous vertical faces, while wear follows convex curvature.
/// The weights are those of moss, dirt, rust and wear, in that order.
fn surface_mask_rules(texture: vec4f, packed: u32, world: vec3f, normal: vec3f) -> vec4f {
    let bits = packed - 1u;
    let amount_moss = f32(bits & 63u) / 63.0;
    let amount_dirt = f32((bits >> 6u) & 63u) / 63.0;
    let amount_rust = f32((bits >> 12u) & 63u) / 63.0;
    let amount_wear = f32(bits >> 18u) / 63.0;
    let curvature = texture.g * 2.0 - 1.0;
    let convex = smoothstep(0.12, 0.55, curvature);
    let cavity = smoothstep(0.12, 0.55, -curvature);
    let porosity = texture.b;
    let lowness = texture.a;
    let vertical = 1.0 - abs(normal.y);
    let broad = value3(world * 0.42 + vec3f(3.1, 7.7, 1.3));
    let fine = value3(world * 2.7 + vec3f(11.3, 5.2, 9.1));
    let streak = value3(vec3f(world.x * 1.1 + world.z * 0.35, world.y * 0.16, world.z * 1.0 - world.x * 0.35));
    let streak_flow = smoothstep(0.38, 0.8, streak * (0.35 + 1.05 * vertical));
    let top = smoothstep(0.38, 0.82, normal.y * (0.55 + 0.45 * broad) * (1.0 - 0.25 * texture.r));
    let low = smoothstep(0.38, 0.92, lowness * (0.58 + 0.42 * broad));
    let moss = amount_moss * top;
    let dirt = amount_dirt * clamp(low + cavity * smoothstep(0.2, 0.7, lowness + 0.18) * 0.6, 0.0, 1.0);
    let rust = amount_rust * smoothstep(0.22, 0.75, porosity) * smoothstep(0.25, 0.55, vertical) * streak_flow * (0.65 + 0.35 * fine);
    let wear = amount_wear * convex * (0.55 + 0.45 * fine);
    return clamp(vec4f(moss, dirt, rust, wear), vec4f(0.0), vec4f(1.0));
}
#endif

/// The base color of a surface of the material `id` with what its surface mask lays over it, in the
/// first column, whose fourth value is the roughness. The second column holds the metalness, then
/// the occlusion. `texel` is the occlusion map's texel, `relative` the point relative to the camera
/// and `normal` the shaded normal.
///
/// The rules work in world space before lighting, so all three GPU paths draw the same layers. A
/// material without a mask, or whose rules are all off, keeps its look.
fn masked_look(
    id: u32,
    texel: vec4f,
    relative: vec3f,
    normal: vec3f,
    color: vec3f,
    roughness: f32,
    metalness: f32,
    occlusion: f32,
) -> mat2x4f {
    var top = vec4f(color, roughness);
    var rest = vec4f(metalness, occlusion, 0.0, 0.0);
#ifdef OBJECT_PARTS
    let masks = material_surface_masks(id);
    if masks > 1u {
        let weights = surface_mask_rules(texel, masks, relative + frame.camera_world.xyz, normal)
            * vec4f(0.86, 0.82, 0.85, 0.7);
        let moss = weights.x;
        let dirt = weights.y;
        let rust = weights.z;
        let wear = weights.w;
        var mixed = color;
        mixed = mix(mixed, mixed * vec3f(0.52, 0.45, 0.34) + vec3f(0.018, 0.014, 0.009), dirt);
        mixed = mix(mixed, mixed * vec3f(1.45, 0.48, 0.2) + vec3f(0.16, 0.045, 0.012), rust);
        mixed = mix(mixed, mixed * vec3f(0.42, 0.72, 0.28) + vec3f(0.028, 0.048, 0.012), moss);
        mixed = mix(mixed, min(mixed * 1.35 + vec3f(0.04), vec3f(1.0)), wear);
        var rough = clamp(mix(roughness, 0.96, moss * 0.8), 0.0, 1.0);
        rough = clamp(max(rough, 0.86 * dirt), 0.0, 1.0);
        rough = clamp(max(rough, 0.88 * rust), 0.0, 1.0);
        rough = mix(rough, min(rough, 0.55), wear * 0.45);
        top = vec4f(mixed, rough);
        rest.x = metalness * (1.0 - max(moss, rust * 0.85));
        rest.y = occlusion * (1.0 - 0.25 * max(moss, dirt * 0.6));
    }
#endif
    return mat2x4f(top, rest);
}
