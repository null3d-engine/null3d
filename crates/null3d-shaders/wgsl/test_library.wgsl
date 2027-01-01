// A test shader for the shader library. The library test page draws one triangle over a target of
// rgba32uint texels, four texels wide and one row per case. Each case runs one library function,
// which the case's first input texel names, on the inputs in the rest of its row of the input
// texture. The fragment writes the bits of up to sixteen results, four per texel, and the page
// compares them with its own references. Inputs and results travel as bits, so no conversion on
// the way changes a value.
//
// Each case below calls its function by its full path, and the page's table of references names
// the same functions in the same order; a unit test checks that the two agree.
//
// Each variant holds the cases of one library module, which the def of the module's name in
// capitals selects, and the page draws each variant over the rows of its module's cases. The
// whole library in one shader is about four times the largest engine shader, and the PowerVR
// driver of the Pixel 11 could not build a pipeline from it.
#ifdef AIR
#import null3d::air
#endif
#ifdef ATMOSPHERE
#import null3d::atmosphere
#endif
#ifdef BEND
#import null3d::bend
#endif
#ifdef COLOR
#import null3d::color
#endif
#ifdef COVER
#import null3d::cover
#endif
#ifdef DEPTH
#import null3d::depth
#endif
#ifdef FOG
#import null3d::fog
#endif
#ifdef GROUND
#import null3d::ground
#endif
#ifdef LIGHTING
#import null3d::lighting
#endif
#ifdef MATH
#import null3d::math
#endif
#ifdef MOTION_MATH
#import null3d::motion_math
#endif
#ifdef NOISE
#import null3d::noise
#endif
#ifdef REFLECTION
#import null3d::reflection
#endif
#ifdef RELIEF
#import null3d::relief
#endif
#ifdef SDF
#import null3d::sdf
#endif
#ifdef SKY_SCATTERING
#import null3d::sky_scattering
#endif
#ifdef TEMPORAL
#import null3d::temporal
#endif
#ifdef VERTEX
#import null3d::vertex
#endif
#ifdef WRAP
#import null3d::wrap
#endif

/// Each case's function number, then its inputs, one row per case.
@group(0) @binding(0) var cases: texture_2d<u32>;

/// Input texels per case after the function number.
const INPUTS: i32 = 8;

/// The bits of up to sixteen results, four per output texel.
struct Results {
    a: vec4u,
    b: vec4u,
    c: vec4u,
    d: vec4u,
}

fn floats(a: vec4f, b: vec4f, c: vec4f, d: vec4f) -> Results {
    return Results(bitcast<vec4u>(a), bitcast<vec4u>(b), bitcast<vec4u>(c), bitcast<vec4u>(d));
}

fn scalar(x: f32) -> Results {
    return floats(vec4f(x, 0.0, 0.0, 0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
}

fn pair(v: vec2f) -> Results {
    return floats(vec4f(v, 0.0, 0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
}

fn triple(v: vec3f) -> Results {
    return floats(vec4f(v, 0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
}

fn quad(v: vec4f) -> Results {
    return floats(v, vec4f(0.0), vec4f(0.0), vec4f(0.0));
}

fn triples(a: vec3f, b: vec3f) -> Results {
    return floats(vec4f(a, 0.0), vec4f(b, 0.0), vec4f(0.0), vec4f(0.0));
}

fn whole(v: vec4u) -> Results {
    return Results(v, vec4u(0u), vec4u(0u), vec4u(0u));
}

#ifdef VERTEX
fn transform(r: array<vec4f, 8>) -> null3d::vertex::Transform {
    return null3d::vertex::Transform(r[0], r[1], r[2]);
}
#endif

#ifdef AIR
/// The air's settings from the first five texels, as a reader holds them. The swirl leaves its last
/// value free, which holds the time.
fn test_air(r: array<vec4f, 8>) -> null3d::air::WindAir {
    return null3d::air::wind_reading(r[0], r[1], r[2], r[3], r[4], r[2].w);
}

/// Every value of the air's settings: the five groups of four, the last two in one texel, where the
/// long gusts' values stand in reverse so that two swapped values show.
fn air_values(held: null3d::air::WindAir) -> Results {
    return floats(
        vec4f(held.time, held.speed, held.heading, held.ground),
        vec4f(held.gustStrength, held.gustRadius, held.gustWave, held.gustSpeed),
        vec4f(held.swirl, held.swirlScale, held.swirlDrift, held.seed),
        vec4f(held.sentX, held.sentZ, held.sentStrength, held.sentBorn)
            + 2.0 * vec4f(held.surgeTurn, held.surgeHold, held.surgeEvery, held.surgeStrength),
    );
}
#endif

#ifdef FOG
/// A scene fog from the inputs: the color and density in the first texel, the curve in the second,
/// the shape in the third, the sun glow, its exponent and the background's share in the fourth, and
/// the place of the camera's mirror image in the eighth, for a function that leaves its last value 0.
fn test_fog(u: array<vec4u, 8>, r: array<vec4f, 8>) -> null3d::fog::Fog {
    return null3d::fog::Fog(r[0], r[2], r[3].x, r[3].y, r[3].z, u[1].x, r[7]);
}
#endif

#ifdef LIGHTING
fn material(r: array<vec4f, 8>) -> null3d::lighting::PbrMaterial {
    return null3d::lighting::pbr_material(r[0].xyz, r[0].w, r[1].x, r[1].y);
}
#endif

#ifdef RELIEF
/// The height at `at` of an even slope: its rise along each coordinate, then its height at zero.
fn slope_height(slope: vec4f, at: vec2f) -> f32 {
    return dot(slope.xy, at) + slope.z;
}

/// The view ray of a case, after it has met the slope.
fn seen_slope(f: array<vec4f, 8>) -> null3d::relief::Relief {
    var march = null3d::relief::relief_start(
        f[0].xy, f[1].xy, f[1].zw, f[2].xyz, f[3].xyz, f[4].xyz, f[5].xyz, f[0].z,
    );
    while march.steps > 0u {
        null3d::relief::relief_step(&march, slope_height(f[6], null3d::relief::relief_at(march)));
    }
    return march;
}

/// The light's ray of a case, from the place that its view ray met, after its last step.
fn shaded_slope(f: array<vec4f, 8>) -> null3d::relief::ReliefShadow {
    var shadow = null3d::relief::relief_shadow_start(seen_slope(f), f[7].xyz);
    while shadow.steps > 0u {
        let at = null3d::relief::relief_shadow_at(shadow);
        // The stone there may stand over the place that the view ray's steps found.
        null3d::relief::relief_shadow_step(&shadow, slope_height(f[6], at) + f[6].w);
    }
    return shadow;
}
#endif

/// Runs the function numbered `function` on the inputs, given both as bits and as floats.
fn run(function: u32, u: array<vec4u, 8>, f: array<vec4f, 8>) -> Results {
    switch function {
#ifdef MATH
        case 0u: { return scalar(null3d::math::square(f[0].x)); }
        case 1u: { return scalar(null3d::math::max_component(f[0].xyz)); }
        case 2u: { return scalar(null3d::math::min_component(f[0].xyz)); }
        case 3u: { return scalar(null3d::math::inverse_lerp(f[0].x, f[0].y, f[0].z)); }
        case 4u: { return scalar(null3d::math::remap(f[0].x, f[0].y, f[0].z, f[0].w, f[1].x)); }
        case 5u: { return scalar(null3d::math::modulo(f[0].x, f[0].y)); }
        case 6u: { return pair(null3d::math::rotate_2d(f[0].xy, f[0].z)); }
        case 7u: { return triple(null3d::math::rotate_axis(f[0].xyz, f[1].xyz, f[1].w)); }
        case 8u: { return triple(null3d::math::quat_rotate(f[0], f[1].xyz)); }
        case 9u: {
            let m = null3d::math::basis_from_normal(f[0].xyz);
            return floats(vec4f(m[0], 0.0), vec4f(m[1], 0.0), vec4f(m[2], 0.0), vec4f(0.0));
        }
        case 10u: {
            let turns = vec4f(null3d::math::PI, null3d::math::TAU, null3d::math::HALF_PI, null3d::math::INV_PI);
            return floats(turns, vec4f(null3d::math::EPSILON, 0.0, 0.0, 0.0), vec4f(0.0), vec4f(0.0));
        }
#endif
#ifdef NOISE
        case 11u: { return whole(vec4u(null3d::noise::pcg(u[0].x), 0u, 0u, 0u)); }
        case 12u: { return whole(vec4u(null3d::noise::pcg3d(u[0].xyz), 0u)); }
        case 13u: { return scalar(null3d::noise::to_unit(u[0].x)); }
        case 14u: { return scalar(null3d::noise::random(u[0].x)); }
        case 15u: { return scalar(null3d::noise::random2(f[0].xy)); }
        case 16u: { return scalar(null3d::noise::random3(f[0].xyz)); }
        case 17u: { return whole(vec4u(null3d::noise::lattice(bitcast<vec3i>(u[0].xyz)), 0u)); }
        case 18u: { return triple(null3d::noise::fade(f[0].xyz)); }
        case 19u: { return scalar(null3d::noise::value3(f[0].xyz)); }
        case 20u: { return scalar(null3d::noise::value2(f[0].xy)); }
        case 21u: { return scalar(null3d::noise::gradient(u[0].x, f[1].xyz)); }
        case 22u: { return scalar(null3d::noise::perlin3(f[0].xyz)); }
        case 23u: { return scalar(null3d::noise::perlin2(f[0].xy)); }
        case 24u: {
            return scalar(null3d::noise::simplex_corner(bitcast<vec3i>(u[0].xyz), f[1].xyz, f[1].w));
        }
        case 25u: { return scalar(null3d::noise::simplex3(f[0].xyz)); }
        case 26u: { return scalar(null3d::noise::simplex2(f[0].xy)); }
        case 27u: { return scalar(null3d::noise::worley3(f[0].xyz)); }
        case 28u: { return scalar(null3d::noise::worley2(f[0].xy)); }
        case 29u: { return scalar(null3d::noise::fbm3(f[0].xyz, u[1].x)); }
        case 30u: { return scalar(null3d::noise::fbm2(f[0].xy, u[1].x)); }
#endif
#ifdef COLOR
        case 31u: { return triple(null3d::color::linear_to_srgb(f[0].xyz)); }
        case 32u: { return triple(null3d::color::srgb_to_linear(f[0].xyz)); }
        case 33u: { return scalar(null3d::color::luminance(f[0].xyz)); }
        case 34u: { return triple(null3d::color::rgb_to_hsv(f[0].xyz)); }
        case 35u: { return triple(null3d::color::hsv_to_rgb(f[0].xyz)); }
        case 36u: { return triple(null3d::color::rrt_and_odt_fit(f[0].xyz)); }
        case 37u: { return triple(null3d::color::tone_map_aces(f[0].xyz)); }
        case 38u: { return triple(null3d::color::agx_contrast(f[0].xyz)); }
        case 39u: { return triple(null3d::color::tone_map_agx(f[0].xyz)); }
        case 40u: { return triple(null3d::color::tone_map_neutral(f[0].xyz)); }
#endif
#ifdef LIGHTING
        case 41u: {
            return triple(null3d::lighting::lambert(f[0].xyz, f[1].xyz, f[2].xyz, f[3].xyz, f[4].xyz));
        }
        case 42u: { return triple(null3d::lighting::brdf_lambert(f[0].xyz)); }
        case 43u: { return triple(null3d::lighting::f_schlick(f[0].xyz, f[0].w, f[1].x)); }
        case 44u: { return scalar(null3d::lighting::d_ggx(f[0].x, f[0].y)); }
        case 45u: { return scalar(null3d::lighting::v_ggx_smith_correlated(f[0].x, f[0].y, f[0].z)); }
        case 46u: {
            return triple(null3d::lighting::brdf_ggx(f[0].xyz, f[1].xyz, f[2].xyz, f[3].xyz, f[3].w, f[4].x));
        }
        case 47u: { return pair(null3d::lighting::dfg_lut(f[0].x, f[0].y)); }
        case 48u: { return triple(null3d::lighting::environment_brdf(f[0].xyz, f[0].w, f[1].xy)); }
        case 49u: {
            let s = null3d::lighting::multiscattering(f[0].xyz, f[0].w, f[1].xy);
            return triples(s.single, s.multi);
        }
        case 50u: { return triple(null3d::lighting::multiscatter_compensation(f[0].xyz, f[1].xy)); }
        case 51u: { return scalar(null3d::lighting::specular_occlusion(f[0].x, f[0].y, f[0].z)); }
        case 52u: { return scalar(null3d::lighting::distance_attenuation(f[0].x, f[0].y, f[0].z)); }
        case 53u: { return scalar(null3d::lighting::spot_attenuation(f[0].x, f[0].y, f[0].z)); }
        case 54u: {
            return triple(null3d::lighting::hemisphere_irradiance(f[0].xyz, f[1].xyz, f[2].xyz, f[3].xyz));
        }
        case 55u: {
            let sh = array<vec3f, 9>(
                f[1].xyz,
                vec3f(f[1].w, f[2].xy),
                vec3f(f[2].zw, f[3].x),
                f[3].yzw,
                f[4].xyz,
                vec3f(f[4].w, f[5].xy),
                vec3f(f[5].zw, f[6].x),
                f[6].yzw,
                f[7].xyz,
            );
            return triple(null3d::lighting::sh_irradiance(f[0].xyz, sh));
        }
        case 56u: {
            let m = null3d::lighting::pbr_material(f[0].xyz, f[0].w, f[1].x, f[1].y);
            return floats(
                vec4f(m.base_color, m.specular_grazing),
                vec4f(m.diffuse, m.roughness),
                vec4f(m.specular, m.metalness),
                vec4f(m.specular_blended, m.openness),
            );
        }
        case 57u: {
            var m = material(f);
            m.openness = f[6].w;
            let r = null3d::lighting::direct_light(m, f[2].xyz, f[3].xyz, f[4].xyz, f[5].xyz, f[6].xyz);
            return triples(r.diffuse, r.specular);
        }
        case 58u: { return triple(null3d::lighting::indirect_diffuse(material(f), f[2].xyz, f[3].xy)); }
        case 59u: {
            let r = null3d::lighting::indirect_specular(material(f), f[2].xyz, f[3].xyz, f[4].xy);
            return triples(r.diffuse, r.specular);
        }
#endif
#ifdef FOG
        case 60u: { return scalar(null3d::fog::fog_exponential(f[0].x, f[0].y)); }
        case 61u: { return scalar(null3d::fog::fog_linear(f[0].x, f[0].y, f[0].z)); }
        case 62u: { return scalar(null3d::fog::fog_exp2(f[0].x, f[0].y)); }
        case 63u: { return triple(null3d::fog::apply_fog(f[0].xyz, f[1].xyz, f[2].x)); }
#endif
#ifdef VERTEX
        case 64u: { return triple(null3d::vertex::transform_point(transform(f), f[3].xyz)); }
        case 65u: { return triple(null3d::vertex::transform_direction(transform(f), f[3].xyz)); }
        case 66u: { return triple(null3d::vertex::transform_normal(transform(f), f[3].xyz)); }
        case 67u: {
            let t = null3d::vertex::move_transform(transform(f), f[3].xyz);
            return floats(t.x, t.y, t.z, vec4f(0.0));
        }
        case 68u: { return quad(null3d::vertex::to_clip(mat4x4f(f[0], f[1], f[2], f[3]), f[4].xyz)); }
        case 69u: { return quad(null3d::vertex::OUTSIDE_CLIP); }
#endif
#ifdef DEPTH
        case 70u: { return scalar(null3d::depth::perspective_depth_to_view_z(f[0].x, f[0].y, f[0].z)); }
        case 71u: { return scalar(null3d::depth::view_z_to_perspective_depth(f[0].x, f[0].y, f[0].z)); }
        case 72u: { return scalar(null3d::depth::orthographic_depth_to_view_z(f[0].x, f[0].y, f[0].z)); }
        case 73u: { return scalar(null3d::depth::view_z_to_orthographic_depth(f[0].x, f[0].y, f[0].z)); }
        case 74u: { return scalar(null3d::depth::linear_depth(f[0].x, f[0].y, f[0].z)); }
        case 75u: {
            return triple(null3d::depth::view_position(f[0].xy, f[0].z, mat4x4f(f[1], f[2], f[3], f[4])));
        }
        case 76u: { return scalar(null3d::depth::distance_code(f[0].x)); }
#endif
#ifdef SDF
        case 77u: { return scalar(null3d::sdf::sphere(f[0].xyz, f[0].w)); }
        case 78u: { return scalar(null3d::sdf::box(f[0].xyz, f[1].xyz)); }
        case 79u: { return scalar(null3d::sdf::round_box(f[0].xyz, f[1].xyz, f[1].w)); }
        case 80u: { return scalar(null3d::sdf::torus(f[0].xyz, f[1].x, f[1].y)); }
        case 81u: { return scalar(null3d::sdf::capsule(f[0].xyz, f[1].xyz, f[2].xyz, f[2].w)); }
        case 82u: { return scalar(null3d::sdf::cylinder(f[0].xyz, f[1].x, f[1].y)); }
        case 83u: { return scalar(null3d::sdf::plane(f[0].xyz, f[1].xyz, f[1].w)); }
        case 84u: { return scalar(null3d::sdf::circle(f[0].xy, f[0].z)); }
        case 85u: { return scalar(null3d::sdf::rect(f[0].xy, f[0].zw)); }
        case 86u: { return scalar(null3d::sdf::segment(f[0].xy, f[0].zw, f[1].xy)); }
        case 87u: { return scalar(null3d::sdf::merge(f[0].x, f[0].y)); }
        case 88u: { return scalar(null3d::sdf::subtract(f[0].x, f[0].y)); }
        case 89u: { return scalar(null3d::sdf::intersect(f[0].x, f[0].y)); }
        case 90u: { return scalar(null3d::sdf::smooth_merge(f[0].x, f[0].y, f[0].z)); }
        case 91u: { return scalar(null3d::sdf::smooth_subtract(f[0].x, f[0].y, f[0].z)); }
        case 92u: { return scalar(null3d::sdf::smooth_intersect(f[0].x, f[0].y, f[0].z)); }
        case 93u: { return scalar(null3d::sdf::rounded(f[0].x, f[0].y)); }
        case 94u: { return scalar(null3d::sdf::onion(f[0].x, f[0].y)); }
#endif
#ifdef FOG
        case 95u: {
            return scalar(null3d::fog::fog_factor(test_fog(u, f), f[4].xyz));
        }
#endif
#ifdef VERTEX
        case 96u: { return triple(null3d::vertex::mesh_position(f[0].xyz)); }
        case 97u: { return pair(null3d::vertex::mesh_uv(f[0].xy)); }
        case 98u: { return pair(null3d::vertex::mesh_second_uv(f[0].xy)); }
#endif
#ifdef COLOR
        case 99u: { return triple(null3d::color::limit_hdr(f[0].xyz)); }
#endif
#ifdef LIGHTING
        case 100u: {
            let m = null3d::lighting::with_specular(material(f), f[2].x, f[2].yzw, f[3].x);
            return floats(
                vec4f(m.base_color, m.specular_grazing),
                vec4f(m.diffuse, m.roughness),
                vec4f(m.specular, m.metalness),
                vec4f(m.specular_blended, m.openness),
            );
        }
#endif
#ifdef FOG
        case 101u: { return scalar(null3d::fog::fog_height_ratio(f[0].x)); }
        case 102u: {
            return triple(null3d::fog::fog_color(test_fog(u, f), f[4].xyz, f[5].xyz, f[6].xyz));
        }
#endif
#ifdef REFLECTION
        case 103u: { return pair(null3d::reflection::reflection_uv(f[0], f[1].xy)); }
#endif
#ifdef LIGHTING
        case 104u: {
            return triple(null3d::lighting::ambient_irradiance(f[0].xyz, f[1].xyz, f[2].xyz, f[3].xyz, f[4].xyz));
        }
#endif
#ifdef VERTEX
        case 105u: {
            let m = null3d::vertex::affine_matrix(f[0], f[1], f[2]);
            return floats(m[0], m[1], m[2], m[3]);
        }
        case 106u: {
            let n = null3d::vertex::affine_normal_matrix(f[0], f[1], f[2]);
            return floats(vec4f(n[0], 0.0), vec4f(n[1], 0.0), vec4f(n[2], 0.0), vec4f(0.0));
        }
#endif
#ifdef ATMOSPHERE
        case 107u: {
            let w = null3d::atmosphere::sky_whole(f[0].xyz, f[1]);
            return floats(vec4f(w.sun_direction, 0.0), vec4f(w.beta_r, 0.0), vec4f(w.beta_m, 0.0), vec4f(w.sun, 0.0));
        }
#endif
#ifdef COLOR
        case 108u: { return triple(null3d::color::tone_map_agx_punchy(f[0].xyz)); }
#endif
#ifdef LIGHTING
        case 109u: { return scalar(null3d::lighting::horizon_occlusion(f[0].xyz, f[1].xyz, f[2].xyz)); }
        case 110u: { return scalar(null3d::lighting::specular_aa_kernel(f[0].xyz, f[1].xyz)); }
        case 111u: {
            return scalar(null3d::lighting::v_ggx_smith_correlated_anisotropic(
                f[0].x, f[0].y, f[0].z, f[0].w, f[1].x, f[1].y, f[1].z, f[1].w));
        }
        case 112u: {
            return scalar(null3d::lighting::d_ggx_anisotropic(f[0].x, f[0].y, f[0].z, f[0].w, f[1].x));
        }
        case 113u: {
            // The first two texels make a material, and the rest of the second holds the specular
            // tint's reflectance and intensity. The next four texels hold the normal, the view,
            // the tint's color and the light.
            let m = null3d::lighting::with_specular(material(f), f[1].z, f[4].xyz, f[1].w);
            return triple(null3d::lighting::brdf_ggx_physical(m, f[2].xyz, f[3].xyz, f[5].xyz));
        }
#endif
#ifdef MATH
        case 114u: { return triple(null3d::math::half_vector(f[0].xyz, f[1].xyz)); }
#endif
#ifdef MOTION_MATH
        case 115u: {
            // A still surface writes this frame's place less the same place of the last frame,
            // which is exactly zero bit for bit.
            return floats(null3d::motion_math::surface_motion(f[0], f[1]), vec4f(0.0), vec4f(0.0), vec4f(0.0));
        }
#endif
#ifdef TEMPORAL
        case 116u: { return triple(null3d::temporal::temporal_ycocg(f[0].xyz)); }
        case 117u: { return triple(null3d::temporal::temporal_rgb(f[0].xyz)); }
        case 118u: {
            let box = null3d::temporal::temporal_widen(
                null3d::temporal::TemporalBox(f[0].xyz, f[1].xyz),
                f[2].xyz,
            );
            return triples(box.low, box.high);
        }
        case 119u: {
            return scalar(null3d::temporal::temporal_weight(f[0].x, f[0].y, f[0].z));
        }
#endif
#ifdef DEPTH
        case 120u: {
            let projection = mat4x4f(f[0], f[1], f[2], f[3]);
            return scalar(select(0.0, 1.0, null3d::depth::is_orthographic(projection)));
        }
        case 121u: {
            return triple(null3d::depth::toward_camera(f[0].xyz, mat4x4f(f[1], f[2], f[3], f[4])));
        }
#endif
#ifdef FOG
        case 122u: {
            return scalar(null3d::fog::background_share(test_fog(u, f), f[4].xyz, f[5].x));
        }
        case 123u: {
            // The surface's color takes the far texel's spare values: texel 1 holds the fog's curve
            // as whole numbers, whose bits would otherwise be the color's.
            return triple(null3d::fog::fogged_background(
                test_fog(u, f), f[5].yzw, f[4].xyz, f[5].x, f[6].xyz, f[7].xyz));
        }
#endif
#ifdef WRAP
        case 124u: {
            return triple(null3d::wrap::wrap_relative(f[0].xyz, f[1].xyz));
        }
        case 125u: {
            return triple(null3d::wrap::wrap_around(f[0].xyz, f[1].xyz, f[2].xyz));
        }
#endif
#ifdef NOISE
        case 126u: { return whole(vec4u(null3d::noise::pixel_hash(u[0].xy), 0u, 0u, 0u)); }
#endif
#ifdef VERTEX
        case 127u: { return quad(null3d::vertex::mesh_record(f[0])); }
        case 128u: { return triple(null3d::vertex::card_place(f[0].xyz, f[1], f[2].x)); }
#endif
#ifdef FOG
        case 129u: {
            // The cloud's color, its opacity and the exposure take the spare values of the direction,
            // the far texel and the light's direction.
            return quad(null3d::fog::fogged_cloud(
                test_fog(u, f), vec4f(f[5].yzw, f[4].w), f[6].w, f[4].xyz, f[5].x, f[6].xyz, f[7].xyz));
        }
#endif
#ifdef GROUND
        case 130u: { return scalar(null3d::ground::ground_height(f[0], f[1].x)); }
        case 131u: { return quad(null3d::ground::ground_weights(f[0])); }
        case 132u: { return quad(null3d::ground::ground_tint(f[0])); }
        case 133u: { return triple(null3d::ground::ground_normal(f[0])); }
        case 134u: { return quad(null3d::ground::ground_strongest(f[0])); }
        case 135u: { return scalar(null3d::ground::ground_distance(f[0].w, f[0].xyz)); }
        case 136u: { return scalar(null3d::ground::ground_away(f[0].x, f[0].y)); }
        case 137u: { return scalar(null3d::ground::ground_reach(f[0].w, f[0].xyz, f[1].xyz)); }
        case 138u: { return triple(null3d::ground::ground_sides(f[0].xyz)); }
        case 139u: { return pair(null3d::ground::ground_fold(f[0].xyz, i32(u[1].x))); }
        case 140u: { return pair(null3d::ground::ground_place(f[0].xyz, f[0].w, f[1].xy)); }
        case 141u: { return triple(null3d::ground::ground_tilt(f[0].xy, f[1].xy)); }
        case 142u: { return scalar(null3d::ground::ground_share(f[0].x, f[0].y, f[0].z, f[0].w, f[1].x)); }
        case 143u: { return scalar(null3d::ground::ground_turn(f[0].xyz, f[0].w, f[1].x)); }
        case 144u: { return triple(null3d::ground::ground_beside(f[0].xyz, f[0].w, f[1].x, f[1].y)); }
        case 145u: { return scalar(null3d::ground::ground_wet(f[0].x, f[0].y)); }
        case 146u: { return triple(null3d::ground::ground_soak(f[0].xyz, f[0].w)); }
        case 147u: { return scalar(null3d::ground::ground_known(f[0].xy)); }
#endif
#ifdef REFLECTION
        case 148u: {
            let m = mat4x4f(f[0], f[1], f[2], f[3]);
            return triple(null3d::reflection::rippled_reflection(m, f[4].xyz, f[5].xyz, f[6].xyz, f[4].w));
        }
#endif
#ifdef RELIEF
        case 149u: { return pair(null3d::relief::relief_uv(seen_slope(f))); }
        case 150u: { return scalar(null3d::relief::relief_light(shaded_slope(f))); }
        case 151u: { return scalar(null3d::relief::relief_near(f[0].x, f[1].xyz, f[2].xyz)); }
        case 152u: { return scalar(null3d::relief::relief_steps(f[0].x, f[0].y)); }
        case 153u: { return scalar(null3d::relief::relief_shadow_steps(f[0].x, f[0].y)); }
        case 154u: { return pair(null3d::relief::relief_across(f[0].xyz, f[1].xyz, f[2].xyz, f[0].w)); }
        case 155u: { return scalar(null3d::relief::relief_shade(f[0].x, f[0].y, f[0].z)); }
        case 156u: { return scalar(null3d::relief::relief_foot(f[0].x, f[0].y)); }
#endif
#ifdef LIGHTING
        case 157u: { return scalar(null3d::lighting::crack_light(f[0].x)); }
        case 158u: { return scalar(null3d::lighting::rough_diffuse(f[0].x, f[0].y, f[0].z, f[0].w)); }
#endif
#ifdef SKY_SCATTERING
        case 159u: {
            // The light that every pixel near a disc adds to the sky, as a share of the disc's own,
            // on average over places of the disc between the pixels.
            let width = f[0].y;
            let radius = null3d::sky_scattering::disc_drawn(f[0].x, width);
            let whole = null3d::sky_scattering::PI * f[0].x * f[0].x;
            let light = f[1].x * f[0].x * f[0].x / (radius * radius);
            let reach = i32(ceil(radius / width)) + 2;
            var sum = 0.0;
            for (var place = 0; place < 9; place++) {
                let middle = f[0].zw + vec2f(f32(place % 3), f32(place / 3)) / 3.0;
                for (var y = -reach; y <= reach; y++) {
                    for (var x = -reach; x <= reach; x++) {
                        let angle = length(vec2f(f32(x), f32(y)) - middle) * width;
                        let cover = null3d::sky_scattering::disc_cover(angle, radius, width);
                        let drawn = null3d::sky_scattering::disc_over(
                            vec3f(f[1].y), vec3f(light), cover, angle, radius, width, f[1].z,
                        );
                        sum += (drawn.y - f[1].y) / 9.0;
                    }
                }
            }
            return scalar(sum * width * width / (whole * f[1].x));
        }
#endif
#ifdef FOG
        case 160u: {
            // The mirror's place fills the last texel, so the sun's light is gray: one spare value.
            return triple(null3d::fog::fogged_picture(
                test_fog(u, f), f[5].yzw, f[4].xyz, f[5].x, f[6].xyz, vec3f(f[3].w)));
        }
        case 161u: { return triple(null3d::fog::way_start(f[7], f[4].xyz)); }
        case 162u: { return scalar(null3d::fog::fog_path(test_fog(u, f), f[4].xyz, f[5].x)); }
        case 163u: { return scalar(null3d::fog::fog_behind(test_fog(u, f), f[5].x, f[5].y)); }
        case 164u: {
            return triple(null3d::fog::fog_color_along(
                test_fog(u, f), f[4].xyz, f[6].xyz, vec3f(f[3].w)));
        }
        case 165u: {
            return triple(null3d::fog::background_place(test_fog(u, f), f[4].xyz, f[5].x));
        }
#endif
#ifdef LIGHTING
        case 166u: { return triple(null3d::lighting::bounced_occlusion(f[0].xyz, f[0].w)); }
#endif
#ifdef BEND
        case 167u: { return pair(null3d::bend::bend_waves(f[0].xy, f[0].z)); }
#endif
#ifdef VERTEX
        case 168u: {
            return scalar(select(0.0, 1.0, null3d::vertex::transform_mirrored(transform(f))));
        }
#endif
#ifdef AIR
        case 169u: { return air_values(null3d::air::wind_air(f[0], f[1], f[2])); }
        case 170u: {
            return air_values(null3d::air::wind_reading(f[0], f[1], f[2], f[3], f[4], f[5].x));
        }
        case 171u: { return scalar(null3d::air::wind_profile(test_air(f), f[5].y)); }
        case 172u: { return scalar(null3d::air::wind_stream(test_air(f), f[5].xyz)); }
        case 173u: {
            return triple(null3d::air::wind_gust_wave(
                test_air(f), f[6].xy, f[6].z, f[5].xyz, f[6].w));
        }
        case 174u: { return scalar(null3d::air::wind_surge_longest(test_air(f))); }
        case 175u: { return scalar(null3d::air::wind_surge_cycle(test_air(f))); }
        case 176u: {
            let surge = null3d::air::wind_surge_of(test_air(f), f[5].x, i32(f[5].y));
            return triple(vec3f(surge.start, surge.hold, surge.heading));
        }
        case 177u: { return scalar(null3d::air::wind_surge_level(f[0].x, f[0].y)); }
        case 178u: { return scalar(null3d::air::wind_surge_flicker(test_air(f))); }
        case 179u: { return pair(null3d::air::wind_surge(test_air(f))); }
        case 180u: { return scalar(null3d::air::wind_spring_kick(f[0].x, f[0].y, f[0].z)); }
        case 181u: { return pair(null3d::air::wind_surge_spring(test_air(f), f[5].x, f[5].y)); }
        case 182u: { return triple(null3d::air::wind_steady(test_air(f), f[5].xyz)); }
#endif
#ifdef COVER
        case 183u: { return scalar(null3d::cover::cover_share(f[0].xyz, f[1].xyz, f[0].w, f[1].w)); }
        case 184u: { return triple(null3d::cover::cover_normal(f[0].xyz, f[1].xyz, f[0].w)); }
        case 185u: { return triple(null3d::cover::cover_marked(f[0].xyz, f[1], f[0].w)); }
#endif
        // Any other number gives back its first input texel. The page's probe draws such a row,
        // so whole numbers take the same way to the target as the library's results.
        default: { return whole(u[0]); }
    }
}

@vertex
fn vs(@builtin(vertex_index) corner: u32) -> @builtin(position) vec4f {
    // A triangle past the corners of clip space: (-1, -1), (3, -1) and (-1, 3).
    let x = f32((corner << 1u) & 2u) * 2.0 - 1.0;
    let y = f32(corner & 2u) * 2.0 - 1.0;
    return vec4f(x, y, 0.5, 1.0);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4u {
    let row = i32(position.y);
    var u: array<vec4u, 8>;
    var f: array<vec4f, 8>;
    for (var i = 0; i < INPUTS; i++) {
        u[i] = textureLoad(cases, vec2i(i + 1, row), 0);
        f[i] = bitcast<vec4f>(u[i]);
    }
    let results = run(textureLoad(cases, vec2i(0, row), 0).x, u, f);
    switch u32(position.x) {
        case 0u: { return results.a; }
        case 1u: { return results.b; }
        case 2u: { return results.c; }
        default: { return results.d; }
    }
}
