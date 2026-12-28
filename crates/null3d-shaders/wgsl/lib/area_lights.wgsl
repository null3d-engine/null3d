#define_import_path null3d::area_lights
#import null3d::lighting::{PbrMaterial, Reflected, rough_diffuse}
#import null3d::math::{square}
#import null3d::tables::{AreaTerms, image_of, light_image}

// Rectangle and tube lights, shaded with linearly transformed cosines (LTC), after Heitz, Dupuy,
// Hill and Neubelt, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines" (ACM
// SIGGRAPH 2016). The formulas follow three.js's `RE_Direct_RectArea_Physical`, so a rectangle
// light gives the same light as three.js's RectAreaLight.
//
// The light that a surface reflects from a polygon of uniform radiance is the integral of the BRDF
// over the polygon's solid angle. LTC fits the GGX BRDF, for each view angle and roughness, by a
// clamped cosine that a 3x3 matrix transforms. The integral of a clamped cosine over a polygon has
// a closed form: a sum over the polygon's edges. So the shader moves the polygon by the inverse
// matrix, which the engine's tables hold (null3d::tables), and sums its edges. The diffuse part is
// the same integral with no transform.
//
// A rectangle light may show an image, such as a shop window. Its light then varies over its
// area. As Heitz's paper shows, the shader reads the image where the point under the surface lies
// on the light's plane, in the frame that the LTC matrix makes for each lobe, and at a mip level
// that grows with the plane's distance over the light's size: rough lobes and far surfaces see the
// image blurred, and mirror-like ones sharp.
//
// A tube light is a cylinder. From any point it looks like a rectangle as long as the tube and as
// wide as its diameter, in the plane through the tube's axis that faces the point. The shader
// lights the surface with that rectangle, so a tube costs the same as a rectangle. Its round ends
// add no light, which a thin tube does not show.

/// The vector form factor of one edge of a polygon on the unit sphere, from `a` to `b`. A rational
/// polynomial approximates theta / sin(theta) / 2pi.
fn edge_form_factor(a: vec3f, b: vec3f) -> vec3f {
    let x = dot(a, b);
    let y = abs(x);
    let p = 0.8543985 + (0.4965155 + 0.0145206 * y) * y;
    let q = 3.4175940 + (4.1616724 + y) * y;
    let v = p / q;
    let theta_sin = select(0.5 * inverseSqrt(max(1.0 - x * x, 1e-7)) - v, v, x > 0.0);
    return cross(a, b) * theta_sin;
}

/// The integral of a clamped cosine around +Z over a quad, whose corners are relative to the
/// surface and given in counterclockwise order seen from the lit side. The quad's part below the
/// horizon is clipped by the approximation of a sphere, from the edges' summed vector f:
/// (|f|^2 + f.z) / (|f| + 1).
fn quad_form_factor(corners: array<vec3f, 4>) -> f32 {
    var on_sphere: array<vec3f, 4>;
    for (var i = 0u; i < 4u; i++) {
        on_sphere[i] = normalize(corners[i]);
    }
    var sum = vec3f(0.0);
    for (var i = 0u; i < 4u; i++) {
        sum += edge_form_factor(on_sphere[i], on_sphere[(i + 1u) & 3u]);
    }
    let size = length(sum);
    return max((size * size + sum.z) / (size + 1.0), 0.0);
}

/// A unit vector at right angles to the unit vector `v`.
fn any_perpendicular(v: vec3f) -> vec3f {
    let other = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(v.x) > 0.9);
    return normalize(cross(v, other));
}

/// The share of a rectangle's diffuse light that the rough-surface model gives against Lambert's.
/// `corners` are the rectangle's corners in the surface's frame, where the surface's normal is +Z
/// and `to_view` points toward the camera. The factor averages the rough diffuse response over
/// the rectangle, weighted by the surface's cosine and the light's own, so a small light gives
/// the directional rule's falloff and a wide light blends the directions that it covers.
fn area_rough_shape(roughness: f32, to_view: vec3f, corners: array<vec3f, 4>) -> f32 {
    let center = (corners[0] + corners[1] + corners[2] + corners[3]) * 0.25;
    let half_width = (corners[0] - corners[1] + corners[3] - corners[2]) * 0.25;
    let half_height = (corners[2] - corners[1] + corners[3] - corners[0]) * 0.25;
    let facing_raw = cross(corners[1] - corners[0], corners[3] - corners[0]);
    let facing2 = dot(facing_raw, facing_raw);
    if facing2 <= 1e-20 {
        return 1.0;
    }
    var facing = facing_raw * inverseSqrt(facing2);
    // The frame across the normal can turn the corners' winding over, so face the surface again.
    if dot(facing, center) > 0.0 {
        facing = -facing;
    }
    let node = 0.5773502691896257;
    let n_dot_v = saturate(to_view.z);
    var total = 0.0;
    var weight = 0.0;
    for (var i = 0u; i < 4u; i++) {
        let offset = vec2f(select(-node, node, (i & 1u) != 0u), select(-node, node, (i & 2u) != 0u));
        let point = center + half_width * offset.x + half_height * offset.y;
        let gap2 = max(dot(point, point), 1e-12);
        let to_light = point * inverseSqrt(gap2);
        let n_dot_l = max(to_light.z, 0.0);
        let light_cosine = max(dot(facing, -to_light), 0.0);
        let sample = n_dot_l * light_cosine / gap2;
        total += sample * rough_diffuse(roughness, n_dot_l, n_dot_v, dot(to_light, to_view));
        weight += sample;
    }
    return select(1.0, total / weight, weight > 0.0);
}

/// The image of a rectangle light that `record` names, as seen from the origin of `corners`'
/// frame: the corners of the light, counterclockwise from its +X, -Y corner. The image's texture
/// coordinates run from its +X, -Y corner, so it reads the right way round from the lit side. The
/// image's size picks the level that a blurred image reads at.
fn image_seen(corners: array<vec3f, 4>, record: f32) -> vec3f {
    let across = corners[1] - corners[0];
    let up = corners[3] - corners[0];
    let normal = cross(across, up);
    let area2 = dot(normal, normal);
    let distance_area = dot(normal, corners[0]);
    // The origin's foot on the light's plane, from the first corner.
    let foot = distance_area * normal / area2 - corners[0];
    let across_up = dot(across, up);
    let inverse_across2 = 1.0 / dot(across, across);
    let upright = up - across * across_up * inverse_across2;
    let v = dot(upright, foot) / dot(upright, upright);
    let u = dot(across, foot) * inverse_across2 - across_up * inverse_across2 * v;
    // The plane's distance over the light's size picks how blurred the image looks.
    let ratio = abs(distance_area) / pow(area2, 0.75);
    return light_image(record, vec2f(u, v), log2(ratio * image_of(record).y));
}

/// How an area light fades to nothing at its range, measured from its middle at `gap`. It uses the
/// window of point and spot lights (null3d::lighting's `distance_attenuation`): the square of 1
/// less (gap / range)^4. The light inside the range keeps its physical falloff, which the integral
/// already holds.
fn range_window(gap: f32, range: f32) -> f32 {
    let ratio2 = square(gap / range);
    return square(saturate(1.0 - ratio2 * ratio2));
}

/// The light that a PBR surface reflects from a rectangle of uniform radiance `color`, which the
/// light gives out on the side that its corners wind counterclockwise toward. `toward` is the
/// rectangle's middle relative to the surface, and `half_width` and `half_height` its half sides.
/// `terms` come from `area_terms` for the surface's view and roughness. `record` names the light's
/// image, or 0 for a light of one color.
fn rectangle_light(
    m: PbrMaterial,
    terms: AreaTerms,
    normal: vec3f,
    to_view: vec3f,
    toward: vec3f,
    half_width: vec3f,
    half_height: vec3f,
    color: vec3f,
    record: f32,
) -> Reflected {
    let has_image = image_of(record).x > 0.5;
    var corners = array<vec3f, 4>(
        toward + half_width - half_height,
        toward - half_width - half_height,
        toward - half_width + half_height,
        toward + half_width + half_height,
    );
    // A surface behind the rectangle's plane gets none of its light.
    let facing = cross(corners[1] - corners[0], corners[3] - corners[0]);
    if dot(facing, corners[0]) > 0.0 {
        return Reflected(vec3f(0.0), vec3f(0.0));
    }
    // A frame around the normal, with its first axis toward the view, as the tables assume.
    let along = to_view - normal * dot(to_view, normal);
    let length2 = dot(along, along);
    let first = select(any_perpendicular(normal), along * inverseSqrt(length2), length2 > 1e-12);
    let second = -cross(normal, first);
    for (var i = 0u; i < 4u; i++) {
        let c = corners[i];
        corners[i] = vec3f(dot(first, c), dot(second, c), dot(normal, c));
    }
    let diffuse = quad_form_factor(corners);
    let to_view_frame = vec3f(dot(first, to_view), dot(second, to_view), dot(normal, to_view));
    let rough_shape = area_rough_shape(m.roughness, to_view_frame, corners);
    var diffuse_color = color;
    if has_image {
        diffuse_color *= image_seen(corners, record);
    }
    let inverse = mat3x3f(
        vec3f(terms.inverse.x, 0.0, terms.inverse.y),
        vec3f(0.0, 1.0, 0.0),
        vec3f(terms.inverse.z, 0.0, terms.inverse.w),
    );
    for (var i = 0u; i < 4u; i++) {
        corners[i] = inverse * corners[i];
    }
    let specular = quad_form_factor(corners);
    var specular_color = color;
    if has_image {
        specular_color *= image_seen(corners, record);
    }
    // Stephen Hill's Fresnel term for LTC, as three.js gives it.
    let fresnel = m.specular_blended * terms.fresnel.x
        + (m.specular_grazing - m.specular_blended) * terms.fresnel.y;
    let unreflected = saturate(vec3f(1.0) - fresnel);
    return Reflected(diffuse_color * m.diffuse * diffuse * rough_shape * unreflected, specular_color * fresnel * specular);
}

/// The light that a PBR surface reflects from a tube of uniform radiance `color`. `toward` is the
/// tube's middle relative to the surface, `half_axis` half its axis, and `radius` its radius. The
/// tube shades as the rectangle through its axis that faces the surface (see the module notes).
fn tube_light(
    m: PbrMaterial,
    terms: AreaTerms,
    normal: vec3f,
    to_view: vec3f,
    toward: vec3f,
    half_axis: vec3f,
    radius: f32,
    color: vec3f,
) -> Reflected {
    // The side points across the tube, at right angles to the axis and to the way to the surface,
    // with the winding that makes the rectangle face the surface.
    let across = cross(toward, half_axis);
    let length2 = dot(across, across);
    let side = select(any_perpendicular(normalize(half_axis)), across * inverseSqrt(length2), length2 > 1e-12);
    return rectangle_light(m, terms, normal, to_view, toward, half_axis, side * radius, color, 0.0);
}
