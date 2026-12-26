#define_import_path null3d::lighting
#import null3d::color::{HDR_LIMIT, limit_hdr}
#import null3d::math
#import null3d::tables::{DFG_SIZE, dfg_entry}

// Lighting in linear color: the Lambert model, and the physically based model of glTF's
// metallic-roughness materials, with rough diffuse light and a GGX highlight. Directions
// are unit vectors that point away from the surface: `to_light` toward the light and `to_view`
// toward the camera. Light colors include the intensity.

/// The lowest perceptual roughness of a surface, as Filament has it. Even a
/// mirror shows a highlight of this width, and reads a prefiltered level of the environment.
const ROUGHNESS_FLOOR: f32 = 0.045;
/// The openness of a gap about one and a half times as deep as it is wide. Its floor hardly ever sees
/// the sun's disc.
const CRACK_HIDDEN: f32 = 0.3;
/// The openness of a gap a little under half as deep as it is wide. Its floor sees the whole disc.
const CRACK_OPEN: f32 = 0.75;
/// The share of the light that reaches a hidden floor by one bounce off the gap's walls.
const CRACK_BOUNCE: f32 = 0.3;
/// The angle in radians that the facets of the roughest surface tilt from its normal: the arc
/// tangent of the slope's deviation, one over the square root of 2, of a GGX surface of alpha 1.
const FACET_TILT: f32 = 0.6155;
/// How much the change of the normal across a pixel widens the highlight, Filament's variance of
/// its specular anti-aliasing kernel.
const SPECULAR_AA_VARIANCE: f32 = 0.15;
/// The most that the specular anti-aliasing kernel adds to the squared GGX alpha, so silhouettes
/// do not turn matte: half of Filament's threshold, squared as Filament squares it. The lower limit
/// flickers less on small glossy shapes (D-79).
const SPECULAR_AA_LIMIT: f32 = 0.01;

/// The light a Lambert surface reflects under one directional light and ambient light. It is the
/// albedo over pi times the irradiance. The direction `to_light` points from the surface toward the
/// light. The colors `light` and `ambient` include their intensities.
fn lambert(albedo: vec3f, normal: vec3f, to_light: vec3f, light: vec3f, ambient: vec3f) -> vec3f {
    let n_dot_l = max(dot(normal, to_light), 0.0);
    return albedo / null3d::math::PI * (n_dot_l * light + ambient);
}

/// The Lambert diffuse reflectance: the diffuse color over pi.
fn brdf_lambert(diffuse: vec3f) -> vec3f {
    return null3d::math::INV_PI * diffuse;
}

/// How bright a rough surface's diffuse light is beside a Lambert surface's, for one direct light.
/// Small facets shade each other, so plaster, clay and dry stone look flat: brighter where the
/// light comes from behind the camera, and darker against the light. The form is Fujii's of the
/// Oren-Nayar model, with facets that tilt as far as the highlight's do at the perceptual
/// `roughness`. The last term gives back the light that bounces between the facets, after
/// Portsmouth, Kutz and Hill, so the surface sends out as much light in all as a Lambert surface
/// of its color.
fn rough_diffuse(roughness: f32, n_dot_l: f32, n_dot_v: f32, l_dot_v: f32) -> f32 {
    let tilt = FACET_TILT * roughness * roughness;
    let aligned = l_dot_v - n_dot_l * n_dot_v;
    let toward = select(aligned, aligned / max(max(n_dot_l, n_dot_v), 1e-3), aligned > 0.0);
    let cosines = vec2f(n_dot_l, n_dot_v);
    // The light that each direction loses between the facets, fitted to its integral.
    let lost = cosines * (1.41 - 0.41 * cosines);
    return (1.0 + tilt * (toward + 0.3847 * lost.x * lost.y)) / (1.0 + 0.2878 * tilt);
}

/// Schlick's Fresnel term, in the form with `exp2` that Epic gave.
/// It is the reflectance at a half vector whose cosine with the view is `v_dot_h`. It runs from
/// `f0` at normal incidence to `f90` at grazing angles.
fn f_schlick(f0: vec3f, f90: f32, v_dot_h: f32) -> vec3f {
    let fresnel = exp2((-5.55473 * v_dot_h - 6.98316) * v_dot_h);
    return f0 * (1.0 - fresnel) + f90 * fresnel;
}

/// The GGX normal distribution. `alpha` is the square of the perceptual roughness.
fn d_ggx(alpha: f32, n_dot_h: f32) -> f32 {
    let a2 = alpha * alpha;
    let denom = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
    return null3d::math::INV_PI * a2 / (denom * denom);
}

/// The height-correlated Smith visibility term of GGX. It includes the 1 / (4 n.l n.v) of the
/// microfacet model.
fn v_ggx_smith_correlated(alpha: f32, n_dot_l: f32, n_dot_v: f32) -> f32 {
    let a2 = alpha * alpha;
    let lambda_v = n_dot_l * sqrt(a2 + (1.0 - a2) * n_dot_v * n_dot_v);
    let lambda_l = n_dot_v * sqrt(a2 + (1.0 - a2) * n_dot_l * n_dot_l);
    return 0.5 / max(lambda_v + lambda_l, null3d::math::EPSILON);
}

/// The GGX specular reflectance for one light: the GGX distribution, Schlick's Fresnel term and
/// the correlated Smith visibility term. `roughness` is perceptual.
/// Where the light and the view cancel there is no half vector, and the result is zero.
fn brdf_ggx(
    to_light: vec3f,
    to_view: vec3f,
    normal: vec3f,
    f0: vec3f,
    f90: f32,
    roughness: f32,
) -> vec3f {
    let alpha = roughness * roughness;
    let half_dir = null3d::math::half_vector(to_light, to_view);
    // Where the light and the view cancel there is no bisector, so the lobe has no value.
    if dot(half_dir, half_dir) == 0.0 {
        return vec3f(0.0);
    }
    let n_dot_l = saturate(dot(normal, to_light));
    let n_dot_v = saturate(dot(normal, to_view));
    let n_dot_h = saturate(dot(normal, half_dir));
    let v_dot_h = saturate(dot(to_view, half_dir));
    let fresnel = f_schlick(f0, f90, v_dot_h);
    return fresnel * (v_ggx_smith_correlated(alpha, n_dot_l, n_dot_v) * d_ggx(alpha, n_dot_h));
}

/// The height-correlated Smith visibility term of a lobe whose GGX alpha is `alpha_t` along the
/// tangent and `alpha_b` along the bitangent. The cosines `t_dot_v`, `b_dot_v`, `t_dot_l` and
/// `b_dot_l` are of the view and the light with those two axes.
fn v_ggx_smith_correlated_anisotropic(
    alpha_t: f32,
    alpha_b: f32,
    t_dot_v: f32,
    b_dot_v: f32,
    t_dot_l: f32,
    b_dot_l: f32,
    n_dot_v: f32,
    n_dot_l: f32,
) -> f32 {
    let gv = n_dot_l * length(vec3f(alpha_t * t_dot_v, alpha_b * b_dot_v, n_dot_v));
    let gl = n_dot_v * length(vec3f(alpha_t * t_dot_l, alpha_b * b_dot_l, n_dot_l));
    return 0.5 / max(gv + gl, null3d::math::EPSILON);
}

/// The GGX distribution of a lobe that stretches along the tangent, after Filament. The cosines
/// `t_dot_h` and `b_dot_h` are of the half vector with the tangent and the bitangent.
fn d_ggx_anisotropic(
    alpha_t: f32,
    alpha_b: f32,
    n_dot_h: f32,
    t_dot_h: f32,
    b_dot_h: f32,
) -> f32 {
    let a2 = alpha_t * alpha_b;
    let v = vec3f(alpha_b * t_dot_h, alpha_t * b_dot_h, a2 * n_dot_h);
    let w2 = a2 / dot(v, v);
    return null3d::math::INV_PI * a2 * w2 * w2;
}

/// The GGX specular reflectance for one direct light of a physical material: the distribution,
/// the Fresnel term and the visibility term. The thin film's Fresnel term mixes in where the
/// material is iridescent, and the lobe stretches along the tangent where it is anisotropic. Where
/// the light and the view cancel there is no half vector, and the result is zero.
fn brdf_ggx_physical(
    m: PbrMaterial,
    normal: vec3f,
    to_view: vec3f,
    to_light: vec3f,
) -> vec3f {
    let alpha = m.roughness * m.roughness;
    let half_dir = null3d::math::half_vector(to_light, to_view);
    // Where the light and the view cancel there is no bisector, so the lobe has no value.
    if dot(half_dir, half_dir) == 0.0 {
        return vec3f(0.0);
    }
    let n_dot_l = saturate(dot(normal, to_light));
    let n_dot_v = saturate(dot(normal, to_view));
    let n_dot_h = saturate(dot(normal, half_dir));
    let v_dot_h = saturate(dot(to_view, half_dir));
    var fresnel = f_schlick(m.specular_blended, m.specular_grazing, v_dot_h);
    var visibility: f32;
    var distribution: f32;
#ifdef COAT_SHEEN
    fresnel = mix(fresnel, m.iridescence_fresnel, m.iridescence);
    if m.anisotropy > 0.0 {
        let tangent = m.anisotropy_t;
        let bitangent = m.anisotropy_b;
        visibility = v_ggx_smith_correlated_anisotropic(
            m.alpha_t,
            alpha,
            dot(tangent, to_view),
            dot(bitangent, to_view),
            dot(tangent, to_light),
            dot(bitangent, to_light),
            n_dot_v,
            n_dot_l,
        );
        distribution = d_ggx_anisotropic(
            m.alpha_t,
            alpha,
            n_dot_h,
            dot(tangent, half_dir),
            dot(bitangent, half_dir),
        );
    } else {
        visibility = v_ggx_smith_correlated(alpha, n_dot_l, n_dot_v);
        distribution = d_ggx(alpha, n_dot_h);
    }
#else
    visibility = v_ggx_smith_correlated(alpha, n_dot_l, n_dot_v);
    distribution = d_ggx(alpha, n_dot_h);
#endif
    return fresnel * (visibility * distribution);
}

// three.js's table of the split-sum terms of specular light from all directions has 16 x 16
// entries over the perceptual roughness (across) and the cosine of the view angle (down the rows),
// with the scale in red and the bias in green. null3d::tables reads it where each GPU path keeps it.

/// The scale and bias of the split-sum approximation of specular light from all directions, for a
/// view at `n_dot_v` and a perceptual `roughness`. It reads the engine's 16 x 16 table of these
/// terms, with the roughness across and the cosine down, filtered between the nearest four
/// entries. A shader that calls this function binds the texture of its path where the table lies.
///
/// Technical details: where each GPU path keeps the table
///
/// The table sits in the materials' custom values, group 0 at binding 2, and on WebGL2 in the
/// material table's texture, group 0 at binding 1. The function reads the table with
/// `textureLoad`, so the table needs no sampler and no filterable format.
fn dfg_lut(n_dot_v: f32, roughness: f32) -> vec2f {
    let size = f32(DFG_SIZE);
    let at = clamp(vec2f(roughness, n_dot_v) * size - 0.5, vec2f(0.0), vec2f(size - 1.0));
    let low = vec2u(floor(at));
    let high = min(low + 1u, vec2u(DFG_SIZE - 1u));
    let t = fract(at);
    let a = dfg_entry(low);
    let b = dfg_entry(vec2u(high.x, low.y));
    let c = dfg_entry(vec2u(low.x, high.y));
    let d = dfg_entry(high);
    return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

/// The specular reflectance of light from the environment, from the split-sum terms `dfg`: `f0`
/// times the scale plus `f90` times the bias.
fn environment_brdf(f0: vec3f, f90: f32, dfg: vec2f) -> vec3f {
    return f0 * dfg.x + f90 * dfg.y;
}

/// Light that a surface's microfacets reflect once, and light that they reflect more than once.
struct Scattering {
    /// The share of the light that leaves after one bounce.
    single: vec3f,
    /// The share of the light that leaves after more than one bounce.
    multi: vec3f,
}

/// The single and multiple scattering of light from all directions, after Fdez-Agüera's
/// "Multiple-Scattering Microfacet Model for Real-Time Image Based Lighting". `dfg` holds the
/// split-sum terms.
fn multiscattering(f0: vec3f, f90: f32, dfg: vec2f) -> Scattering {
    let single = f0 * dfg.x + f90 * dfg.y;
    let ess = dfg.x + dfg.y;
    let ems = 1.0 - ess;
    let average = f0 + (1.0 - f0) * 0.047619;
    let multi = single * average / (1.0 - ems * average);
    return Scattering(single, multi * ems);
}

/// The factor that gives direct specular light back the energy that single scattering loses on
/// rough surfaces, after Turquin. Its input `f0` is the reflectance at normal incidence, blended
/// toward the base color by metalness.
fn multiscatter_compensation(f0: vec3f, dfg: vec2f) -> vec3f {
    return 1.0 + f0 * (1.0 / (dfg.x + dfg.y) - 1.0);
}

/// How much of the light from all directions reaches a surface of diffuse color `albedo` whose
/// ambient `occlusion` counts only the light that comes straight in. The walls of a pale corner
/// light each other, and each bounce takes their color, so the corner stays light and warm. A dark
/// surface keeps its occlusion. The fit is Jimenez, Wu, Pesce and Jarabo's.
fn bounced_occlusion(albedo: vec3f, occlusion: f32) -> vec3f {
    let a = 2.0404 * albedo - 0.3324;
    let b = 0.6417 - 4.7951 * albedo;
    let c = 2.7552 * albedo + 0.6903;
    return max(vec3f(occlusion), saturate(((occlusion * a + b) * occlusion + c) * occlusion));
}

/// How much of the environment's specular light ambient occlusion lets through, after Lagarde and
/// de Rousiers.
fn specular_occlusion(n_dot_v: f32, occlusion: f32, roughness: f32) -> f32 {
    return saturate(pow(n_dot_v + occlusion, exp2(-16.0 * roughness - 1.0)) - 1.0 + occlusion);
}

/// How much of the environment's specular light reaches a point, after Russell's horizon fading
/// in Unity's form. A normal map can bend the shading `normal` away from the mesh's
/// `vertex_normal`. A reflection that it sends below the mesh's surface would come from inside the
/// object, so it fades out. Where the two normals agree, the reflection stays whole.
fn horizon_occlusion(to_view: vec3f, normal: vec3f, vertex_normal: vec3f) -> f32 {
    let reflected = reflect(-to_view, normal);
    return null3d::math::square(saturate(1.0 + dot(reflected, vertex_normal)));
}

/// The amount that specular anti-aliasing adds to the squared GGX alpha: Filament's kernel, after
/// Kaplanyan and Tokuyoshi. The unit normal changes by `du` across a pixel and by `dv` up a row.
/// A highlight narrower than a pixel would flicker as the surface moves. So the kernel widens it
/// by the spread of the normals within the pixel, up to a limit that keeps edges glossy. Flat
/// surfaces get nothing.
fn specular_aa_kernel(du: vec3f, dv: vec3f) -> f32 {
    let variance = SPECULAR_AA_VARIANCE * (dot(du, du) + dot(dv, dv));
    return min(2.0 * variance, SPECULAR_AA_LIMIT);
}

/// How a point or spot light fades with `distance`: one over the distance to the power `decay`,
/// at most 100. When `cutoff` is more than 0, the light also fades smoothly to nothing at that
/// distance, by the square of 1 less (distance / cutoff)^4.
fn distance_attenuation(distance: f32, cutoff: f32, decay: f32) -> f32 {
    var falloff = 1.0 / max(pow(distance, decay), 0.01);
    if cutoff > 0.0 {
        let ratio2 = null3d::math::square(distance / cutoff);
        falloff *= null3d::math::square(saturate(1.0 - ratio2 * ratio2));
    }
    return falloff;
}

/// How a spot light fades toward the edge of its cone: a smooth step from 0 at the edge to 1 where
/// the penumbra starts. The arguments are cosines: of the cone's half angle, of the angle
/// where the penumbra starts, and of the angle to the point.
fn spot_attenuation(cone_cos: f32, penumbra_cos: f32, angle_cos: f32) -> f32 {
    return smoothstep(cone_cos, penumbra_cos, angle_cos);
}

/// The irradiance of a hemisphere light. It blends from the ground color to the sky color as the
/// normal turns toward `up`. The sky color's weight is half of 1 plus the cosine between the
/// normal and `up`.
fn hemisphere_irradiance(normal: vec3f, up: vec3f, sky: vec3f, ground: vec3f) -> vec3f {
    let weight = 0.5 * dot(normal, up) + 0.5;
    return mix(ground, sky, weight);
}

/// The irradiance at a unit `normal` from ambient and hemisphere lights, summed as the frame holds
/// them. `ambient` reaches the surface from every direction. `x`, `y` and `z` are the light that
/// the hemisphere lights add along each world axis. A hemisphere light's blend is half the sum of
/// its colors plus `dot(normal, up)` times half their difference, so any number of them sum to a
/// constant, which `ambient` holds, and one color per axis. The result equals the ambient light
/// plus `hemisphere_irradiance` of each light.
fn ambient_irradiance(normal: vec3f, ambient: vec3f, x: vec3f, y: vec3f, z: vec3f) -> vec3f {
    return ambient + normal.x * x + normal.y * y + normal.z * z;
}

/// The irradiance at a unit `normal` from nine spherical harmonics coefficients, with Ramamoorthi
/// and Hanrahan's constants. The coefficients are in band order: the constant term, then y, z and
/// x, then xy, yz, 3z^2 - 1, xz and x^2 - y^2.
fn sh_irradiance(normal: vec3f, sh: array<vec3f, 9>) -> vec3f {
    let x = normal.x;
    let y = normal.y;
    let z = normal.z;
    var result = sh[0] * 0.886227;
    result += sh[1] * (2.0 * 0.511664 * y);
    result += sh[2] * (2.0 * 0.511664 * z);
    result += sh[3] * (2.0 * 0.511664 * x);
    result += sh[4] * (2.0 * 0.429043 * x * y);
    result += sh[5] * (2.0 * 0.429043 * y * z);
    result += sh[6] * (0.743125 * z * z - 0.247708);
    result += sh[7] * (2.0 * 0.429043 * x * z);
    result += sh[8] * (0.429043 * (x * x - y * y));
    return result;
}

/// A surface of glTF's metallic-roughness model at one point, set up for lighting. The fields
/// under `COAT_SHEEN` exist only in builds that light clear coat, sheen, iridescence or anisotropy.
struct PbrMaterial {
    /// The base color, which metals reflect.
    base_color: vec3f,
    /// The color of diffuse light: the base color without its metallic part.
    diffuse: vec3f,
    /// The dielectric reflectance at normal incidence: 0.04, unless `with_specular` changes it.
    specular: vec3f,
    /// The reflectance at normal incidence, blended from `specular` toward the base color by
    /// metalness.
    specular_blended: vec3f,
    /// The reflectance at grazing angles: 1, unless `with_specular` changes it.
    specular_grazing: f32,
    /// The perceptual roughness after specular anti-aliasing, from ROUGHNESS_FLOOR to 1.
    roughness: f32,
    /// The metalness, from 0 to 1.
    metalness: f32,
    /// The share of direct light that gets into cracks and joints too small for a shadow map, from
    /// `crack_light`: 1 for a surface without them.
    openness: f32,
#ifdef COAT_SHEEN
    /// How much a thin film above the surface tints the specular reflection, from 0 to 1: 0 for a
    /// surface without iridescence.
    iridescence: f32,
    /// The film's Fresnel term at the view angle, which takes the place of the surface's own where
    /// the iridescence applies.
    iridescence_fresnel: vec3f,
    /// The film's reflectance at normal incidence over a dielectric surface. The surface reflects
    /// light from all directions with it where the iridescence applies.
    iridescence_reflectance: vec3f,
    /// The film's reflectance at normal incidence over a metal's base color.
    iridescence_reflectance_metallic: vec3f,
    /// How far the specular lobe stretches along the tangent, from 0 to 1: 0 for a surface without
    /// anisotropy.
    anisotropy: f32,
    /// The squared GGX alpha of the lobe along the tangent, which grows with the anisotropy.
    alpha_t: f32,
    /// The direction in the tangent plane along which the anisotropy stretches the lobe.
    anisotropy_t: vec3f,
    /// The direction at right angles to it.
    anisotropy_b: vec3f,
#endif
}

/// Sets up a PbrMaterial from glTF's base color, metalness and perceptual roughness, with
/// Filament's specular anti-aliasing. It adds `kernel`, from `specular_aa_kernel`, to the squared
/// GGX alpha of `roughness`, then keeps the result from ROUGHNESS_FLOOR to 1. Pass a kernel of 0 to
/// leave the anti-aliasing out.
fn pbr_material(base_color: vec3f, metalness: f32, roughness: f32, kernel: f32) -> PbrMaterial {
    var m: PbrMaterial;
    m.base_color = base_color;
    m.diffuse = base_color * (1.0 - metalness);
    m.specular = vec3f(0.04);
    m.specular_blended = mix(m.specular, base_color, metalness);
    m.specular_grazing = 1.0;
    let alpha = null3d::math::square(roughness);
    let filtered = sqrt(sqrt(saturate(alpha * alpha + kernel)));
    m.roughness = clamp(filtered, ROUGHNESS_FLOOR, 1.0);
    m.metalness = metalness;
    m.openness = 1.0;
    return m;
}

/// A PbrMaterial with the dielectric specular values of glTF's KHR_materials_ior and
/// KHR_materials_specular. `reflectance` is `((ior - 1) / (ior + 1))^2`, which the color tints up
/// to a reflectance of 1, and `intensity` scales. Metals keep their base color, and their grazing
/// reflectance stays 1. A reflectance of 0.04 with a white color at full intensity gives `m` back
/// unchanged.
fn with_specular(m: PbrMaterial, reflectance: f32, color: vec3f, intensity: f32) -> PbrMaterial {
    var out = m;
    out.specular = min(reflectance * color, vec3f(1.0)) * intensity;
    out.specular_blended = mix(out.specular, m.base_color, m.metalness);
    out.specular_grazing = intensity + (1.0 - intensity) * m.metalness;
    return out;
}

/// Light that a surface reflects toward the camera, in its diffuse and specular parts.
struct Reflected {
    /// The diffuse part.
    diffuse: vec3f,
    /// The specular part.
    specular: vec3f,
}

/// The share of direct light that a surface takes where its shade map has small cracks and joints.
/// `openness` is that map's value: the share of the sky that the point sees, from 0 to 1.
///
/// Read the value as a long gap. A gap half as deep as it is wide sees about seven tenths of the
/// sky from its floor, and one nearly as deep as it is wide sees half. The floor of a shallower gap
/// sees the sun's whole disc for most of the day, and its sides already turn from the sun by their
/// normals, so it takes no shade here. A deeper gap hides the disc for more of the day, and the ramp
/// is wide because the map gives a depth and no edge: a steep one cuts broad shade into patches.
/// What still arrives in the deepest gap has bounced once off its lit upper walls, so the share ends
/// at about the part that stone or mortar sends back, and not at zero. The map says nothing of the
/// gap's direction, so the light's own angle plays no part: a rule by that angle takes a low sun
/// from open, flat stone.
fn crack_light(openness: f32) -> f32 {
    return mix(CRACK_BOUNCE, 1.0, smoothstep(CRACK_HIDDEN, CRACK_OPEN, openness));
}

/// The light that a PBR surface reflects from one direct light. `light` is the light's color after
/// attenuation and shadows. `compensation` comes from `multiscatter_compensation`. The diffuse
/// part leaves out the light that the specular layer reflects.
fn direct_light(
    m: PbrMaterial,
    normal: vec3f,
    to_view: vec3f,
    to_light: vec3f,
    light: vec3f,
    compensation: vec3f,
) -> Reflected {
    let n_dot_l = saturate(dot(normal, to_light));
    let irradiance = n_dot_l * m.openness * light;
    let brdf = brdf_ggx_physical(m, normal, to_view, to_light);
    let v_dot_h = saturate(dot(to_view, null3d::math::half_vector(to_light, to_view)));
    let fresnel = f_schlick(m.specular, m.specular_grazing, v_dot_h);
    let shape = rough_diffuse(
        m.roughness,
        n_dot_l,
        saturate(dot(normal, to_view)),
        dot(to_light, to_view),
    );
    return Reflected(
        irradiance * brdf_lambert(m.diffuse) * (shape * (1.0 - fresnel)),
        irradiance * brdf * compensation,
    );
}

/// The diffuse light that a PBR surface reflects from ambient, hemisphere and probe light. It
/// leaves out the light that the specular layer reflects. `dfg` holds the split-sum terms.
fn indirect_diffuse(m: PbrMaterial, irradiance: vec3f, dfg: vec2f) -> vec3f {
#ifdef COAT_SHEEN
    let f0 = mix(m.specular, m.iridescence_reflectance, m.iridescence);
#else
    let f0 = m.specular;
#endif
    let s = multiscattering(f0, m.specular_grazing, dfg);
    // A surface whose diffuse color is zero reflects no light from around it, and an infinite or
    // NaN irradiance would multiply that zero into a NaN. The limit on both sides keeps the product
    // finite, as a light map's negative texel times a large strength gives negative infinity.
    let limited = max(limit_hdr(irradiance), vec3f(-HDR_LIMIT));
    return limited * brdf_lambert(m.diffuse) * (1.0 - s.single - s.multi);
}

/// The light that a PBR surface reflects from an environment map. The prefiltered reflection is
/// `radiance`, and the environment's diffuse light is `irradiance`. The split-sum terms are in
/// `dfg`.
fn indirect_specular(m: PbrMaterial, radiance: vec3f, irradiance: vec3f, dfg: vec2f) -> Reflected {
#ifdef COAT_SHEEN
    // The film's reflectance at normal incidence takes the place of each path's where the
    // iridescence applies, as three.js's `computeMultiscatteringIridescence` mixes it in.
    let dielectric_f0 = mix(m.specular, m.iridescence_reflectance, m.iridescence);
    let metallic_f0 = mix(m.base_color, m.iridescence_reflectance_metallic, m.iridescence);
#else
    let dielectric_f0 = m.specular;
    let metallic_f0 = m.base_color;
#endif
    let dielectric = multiscattering(dielectric_f0, m.specular_grazing, dfg);
    let metallic = multiscattering(metallic_f0, m.specular_grazing, dfg);
    let single = mix(dielectric.single, metallic.single, m.metalness);
    let multi = mix(dielectric.multi, metallic.multi, m.metalness);
    let cosine_weighted = irradiance * null3d::math::INV_PI;
    let diffuse = m.diffuse * (1.0 - (dielectric.single + dielectric.multi));
    return Reflected(diffuse * cosine_weighted, radiance * single + multi * cosine_weighted);
}
