// The physical sky behind every object (see null3d::sky_scattering): the sky view table in each
// pixel's direction, the sun's disc through the air, the moon lit from the sun's side so that it
// shows its phase, the stars, and the clouds. It draws as the analytic sky does, as a box around
// the camera at the far plane (null3d::backdrop), and writes linear color as the mesh shaders
// write theirs: into the HDR scene color, or tone mapped and encoded on the 8-bit path.
#import null3d::fog
#import null3d::globals::Frame
#import null3d::noise::{lattice, to_unit}
#import null3d::tonemap
#import null3d::backdrop::{box_corner}
#import null3d::atmosphere::{cloud_noise}
#import null3d::sky_scattering::{SkyValues, sky_view_uv, transmittance_uv, ground_hit, disc_radius, disc_drawn, small_angle, disc_cover, disc_over, PI}
#import null3d::sky_clouds::{clouds}
#import null3d::sky_cloud_planes::{cloud_planes}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> values: SkyValues;
@group(1) @binding(1) var transmittance_table: texture_2d<f32>;
@group(1) @binding(2) var multiscatter_table: texture_2d<f32>;
@group(1) @binding(3) var sky_view_table: texture_2d<f32>;
@group(1) @binding(4) var clamped: sampler;
@group(1) @binding(5) var wrapped: sampler;

struct SkyOut {
    @builtin(position) clip: vec4f,
    @location(0) direction: vec3f,
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> SkyOut {
    let corner = box_corner(vertex, frame.view_proj, frame.camera_position);
    var out: SkyOut;
    out.clip = corner.clip;
    out.direction = corner.direction;
    return out;
}

/// The air's transmittance from the camera toward a direction whose height is `mu`.
fn through_air(mu: f32) -> vec3f {
    let uv = transmittance_uv(values.air.ground.w, values.view.y, values.view.x, mu);
    return textureSampleLevel(transmittance_table, clamped, uv, 0.0).rgb;
}

/// The sky view table's light in the unit direction `d`.
fn sky_view(d: vec3f) -> vec3f {
    let uv = sky_view_uv(values.air.ground.w, values.view.x, d);
    return textureSampleLevel(sky_view_table, wrapped, uv, 0.0).rgb;
}

/// The light at the camera of a light toward `toward` of `light` above the air, none below the
/// horizon.
fn light_at_camera(toward: vec3f, light: f32) -> vec3f {
    return through_air(toward.y) * (light * smoothstep(-0.01, 0.01, toward.y));
}

/// The three numbers from 0 to 1 of a cell of the sky, from an integer hash of its coordinates,
/// so every GPU places the same stars (hard rule 29).
fn cell_hash(cell: vec3i) -> vec3f {
    let h = lattice(cell);
    return vec3f(to_unit(h.x), to_unit(h.y), to_unit(h.z));
}

/// The stars' light in the unit direction `d`, for pixels `pixel` radians wide. Each cell of a
/// grid on the faces of a cube may hold one star, at a place, brightness and color of its hash.
/// A star spreads over at least a pixel, with the same total light at any resolution.
fn stars(d: vec3f, pixel: f32, time: f32) -> vec3f {
    let a = abs(d);
    var uv: vec2f;
    var face: f32;
    if a.x >= a.y && a.x >= a.z {
        uv = d.yz / a.x;
        face = select(0.0, 1.0, d.x < 0.0);
    } else if a.y >= a.z {
        uv = d.xz / a.y;
        face = select(2.0, 3.0, d.y < 0.0);
    } else {
        uv = d.xy / a.z;
        face = select(4.0, 5.0, d.z < 0.0);
    }
    const CELLS = 160.0;
    let cell = floor((uv * 0.5 + 0.5) * CELLS);
    let h = cell_hash(vec3i(vec2i(cell), i32(face)));
    if h.x > 0.14 {
        return vec3f(0.0);
    }
    let center = (cell + 0.2 + 0.6 * h.yz) / CELLS * 2.0 - 1.0;
    var star: vec3f;
    if face < 2.0 {
        star = vec3f(select(1.0, -1.0, face > 0.5), center.x, center.y);
    } else if face < 4.0 {
        star = vec3f(center.x, select(1.0, -1.0, face > 2.5), center.y);
    } else {
        star = vec3f(center.x, center.y, select(1.0, -1.0, face > 4.5));
    }
    star = normalize(star);
    let distance = length(d - star);
    let size = max(pixel, 0.0003);
    // Few bright stars and many faint ones, most of them white to blue and a few orange.
    let rank = h.x / 0.14;
    let flux = 2.5e-6 * pow(1.0 - rank, 6.0) + 1.5e-7;
    let tint = mix(vec3f(1.0, 0.8, 0.64), vec3f(0.8, 0.88, 1.0), sqrt(fract(h.y * 7.31 + h.z)));
    // Stars low in the sky twinkle more, through more air.
    let twinkle = 1.0 + 0.45 * (1.0 - clamp(d.y * 3.0, 0.0, 1.0)) * sin(time * (5.0 + 9.0 * h.z) + h.y * 60.0);
    return tint * (flux * twinkle * exp(-(distance * distance) / (size * size)) / (PI * size * size));
}

/// The moon's light in the unit direction `d`, and its coverage there in `w`: its disc lit from
/// the sun's side, with darker seas, and a faint glow on its dark side from the earth. `width` is
/// the pixel's in radians.
fn moon_disc(d: vec3f, through: vec3f, width: f32) -> vec4f {
    let moon = values.moon.xyz;
    let radius = disc_drawn(disc_radius(values.discs.y), width);
    let coverage = disc_cover(small_angle(d, moon), radius, width);
    if values.moon.w <= 0.0 || coverage <= 0.0 {
        return vec4f(0.0);
    }
    let reference = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(moon.y) > 0.99);
    let t = normalize(cross(moon, reference));
    let b = cross(t, moon);
    let offset = d - moon;
    let xy = vec2f(dot(offset, t), dot(offset, b)) / radius;
    let rr = dot(xy, xy);
    let z = sqrt(max(1.0 - rr, 0.0));
    let normal = t * xy.x + b * xy.y - moon * z;
    let lit = max(dot(normal, values.sun.xyz), 0.0);
    let seas = smoothstep(0.05, 0.45, cloud_noise(xy * 2.3 + 7.0) * 0.5 + 0.5);
    let albedo = 1.0 - 0.35 * seas;
    let light = values.moon.w / (PI * radius * radius) * (1.5 * lit + 0.01) * albedo;
    return vec4f(through * light, coverage);
}

@fragment
fn fs(in: SkyOut) -> @location(0) vec4f {
    let d = normalize(in.direction);
    // The pixel's width in radians, found before any branch.
    let pixel = length(fwidth(d));
    // The pixel's longer side in radians, for the discs, whose edges fade over one pixel.
    let width = max(length(dpdx(d)), length(dpdy(d)));
    let scale = values.view.z * frame.output.exposure;
    let r = values.view.x;
    let air = sky_view(d);
    var color = air;
    // The share of the sky's light that shows through the clouds and the fog.
    var clear = 1.0 - null3d::fog::background_share(frame.fog, d, frame.camera_range.y);
    var moon = vec4f(0.0);
    var sun = vec3f(0.0);
    let sun_radius = disc_drawn(disc_radius(values.discs.x), width);
    let below = ground_hit(vec3f(0.0, r, 0.0), d, values.air.ground.w) >= 0.0;
    if !below {
        let through = through_air(d.y);
        moon = moon_disc(d, through, width);
        if values.discs.z > 0.0 {
            sun = through * (values.sun.w / (PI * sun_radius * sun_radius));
        }
        if values.discs.w > 0.0 {
            // Starlight is too faint for the eye to see the air's tint in it, so the air only
            // dims it.
            let dimmed = dot(through, vec3f(0.2126, 0.7152, 0.0722));
            color += stars(d, pixel, frame.clock.x) * (values.discs.w * (1.0 - moon.w) * dimmed);
        }
        // The volumetric tier draws its clouds in its own pass, so the flat layer stays out here.
        if d.y > 0.0 && values.clouds.z > 0.0 && values.view.w == 0.0 {
            let zenith = sky_view(vec3f(0.0, 1.0, 0.0));
            let sun_light = light_at_camera(values.sun.xyz, values.sun.w);
            let moon_light = light_at_camera(values.moon.xyz, values.moon.w);
            let over = clouds(
                d,
                color,
                air,
                zenith,
                sun_light,
                moon_light,
                through,
                values.clouds,
                values.cloud_place,
                values.sun.xyz,
                values.moon.xyz,
                pixel,
                1.0,
            );
            color = over.rgb;
            clear *= over.w;
        }
    }
    // Layered clouds that no march draws stand as planes at their heights, above the camera or
    // below it.
    if values.layered.x > 0.0 && values.view.w == 0.0 {
        let zenith = sky_view(vec3f(0.0, 1.0, 0.0));
        let sun_light = light_at_camera(values.sun.xyz, values.sun.w);
        let moon_light = light_at_camera(values.moon.xyz, values.moon.w);
        let over = cloud_planes(
            d,
            color,
            air,
            zenith,
            sun_light,
            moon_light,
            values.sun.xyz,
            values.moon.xyz,
            values.air,
            values.layered,
            values.layered_motion,
            values.cloud_layers[0],
            values.cloud_layers[1],
            values.cloud_layers[2],
            values.cloud_layers[3],
            pixel,
            1.0,
        );
        color = over.rgb;
        clear *= over.w;
    }
    // The sky takes the same fog as a surface at the camera's far plane, so the haze over the land
    // continues over the sky it meets.
    var shown = null3d::fog::fogged_background(
        frame.fog,
        color * scale,
        d,
        frame.camera_range.y,
        frame.sun_direction.xyz,
        frame.sun_color.xyz,
    );
    // The discs come last, with the light that the clouds and the fog let through, so their edges
    // fade into the sky that the picture shows around them.
    shown = disc_over(
        shown,
        moon.rgb * (scale * clear),
        moon.w,
        small_angle(d, values.moon.xyz),
        disc_drawn(disc_radius(values.discs.y), width),
        width,
        0.0,
    );
    if values.discs.z > 0.0 && !below {
        let angle = small_angle(d, values.sun.xyz);
        shown = disc_over(
            shown,
            sun * (scale * clear),
            disc_cover(angle, sun_radius, width),
            angle,
            sun_radius,
            width,
            1.0,
        );
    }
    return null3d::tonemap::finish(
        shown,
        in.clip.xy,
        frame.occlusion.y,
        frame.output,
        frame.target_size.xy,
        frame.vignette,
    );
}
