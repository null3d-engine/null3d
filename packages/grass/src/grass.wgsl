// The grass's blades and their bend: a tuft's blades are strips that lean out and curve over, lit
// by the ground's light, and the air of the wind add-on's one field bends them. The field's steady
// settings come from a small data texture, as the field's other readers take them, and the picture
// that a still field draws stands still.

#import null3d::air::{WIND_FULL_HEIGHT, WindAir, wind_reading, wind_steady, wind_surge, wind_surge_spring}
#import null3d::noise::{pcg}

struct Uniforms {
    // The world point of the box's near corner, x and z, which a page sets each frame.
    windOrigin: vec2f,
    // The field's box across the ground, in meters, and how strong the air is: 1 for a field, 0
    // for a material that names none.
    windBox: f32,
    windStrength: f32,
    // The layer of the field's texture that holds the newest state, which a page sets each frame.
    windLayer: f32,
    // How far the air's speed bends a blade at its tip, in meters a second.
    sway: f32,
    // The distance from the camera out to which the blades sway, in meters: 0 for every distance.
    swayDistance: f32,
    // 1 draws the far share and widens its blades, as the compute path does; 0 draws every tuft.
    cull: f32,
    // The share of the tufts that raise their seed stem.
    stems: f32,
    // The slope by which each half of a blade tilts from its middle fold, and the part of it that
    // the mesh's own normals hold at the blade's edges.
    fold: f32,
    keel: f32,
    // The light that a blade's tip lets through from behind, as a share of the light that it sends
    // back.
    translucency: f32,
    // The distances from the camera past which no grass draws and none casts a shadow, in meters: 0
    // for no limit.
    drawDistance: f32,
    shadowDistance: f32,
}

var wind: texture_2d_array<f32>;
var airSettings: texture_2d<f32>;

// <wind-sample>
/// The air at a world place: the wind across the ground in red and blue, the wind's rise in green,
/// and its speed in alpha, at the height the field's texture holds it. Inside the box the grid's
/// state gives it, with one read, and the long gusts, which the grid does not hold, add to it.
/// Outside the box, and on a device that keeps no grid, the steady field gives it, so the air
/// carries on past the box instead of holding the box's edge.
fn wind_sample(world: vec3f, origin: vec2f, size: f32, layer: i32, air: WindAir) -> vec4f {
    if (size > 0.0) {
        let uv = (vec2f(world.x, world.z) - origin) / size;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            // The grid keeps the air across the ground in red and green, the pressure in blue and
            // the step of its cycle in alpha.
            let state = textureSampleLevel(wind, windSampler, uv, layer, 0.0);
            let across = state.rg + wind_surge(air);
            return vec4f(across.x, 0.0, across.y, length(across));
        }
    }
    let v = wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z));
    return vec4f(v, length(v));
}
// </wind-sample>

// <tuft-density>
/// The share of a tuft that the far ground draws, from all of it near the camera to this share far
/// from it, and the distances where the share falls. A tuft's place keeps one share, and its
/// blades widen toward the inverse, up to a limit by their distance, which keeps most of the
/// ground's cover.
const DENSITY_FAR: f32 = 0.25;
const DENSITY_START: f32 = 10.0;
const DENSITY_END: f32 = 25.59;

/// A value from 0 up to 1 from a tuft's root place, the same on every device.
fn tuft_hash(place: vec3f) -> f32 {
    let x = bitcast<u32>(i32(round(place.x * 8.0)));
    let z = bitcast<u32>(i32(round(place.z * 8.0)));
    return f32(pcg(x ^ pcg(z ^ 0x9e3779b9u))) / 4294967295.0;
}

/// The share of the tufts that draw at a root's place: all of them near the camera, and the far
/// share at the fade's end.
fn tuft_density(place: vec3f, eye: vec3f) -> f32 {
    return mix(1.0, DENSITY_FAR, smoothstep(DENSITY_START, DENSITY_END, length(place - eye)));
}

/// True when a tuft at `place` draws, from its hash against the share at its distance.
fn tuft_kept(place: vec3f, eye: vec3f) -> bool {
    return tuft_hash(place) < tuft_density(place, eye);
}

/// The height of a tuft's tall blades at a size and a clump height of 1, in meters.
const TUFT_GROWN: f32 = 0.45;
/// The height of a tuft in the picture, in pixels, at which it begins to shrink and at which it is
/// gone. A shadow map counts its own texels in the same way.
const PIXELS_WHOLE: f32 = 2.0;
const PIXELS_GONE: f32 = 1.0;
/// The share of a distance limit past which the tufts begin to shrink.
const LIMIT_FADE: f32 = 0.8;
/// The part of the fade that one tuft takes to shrink, so the tufts do not go all at once.
const SHRINK: f32 = 0.3;

/// How much of the grass stands for its height in the picture, from 0 to 1. `tall` is the tuft's
/// height scale, `depth` its distance along the view, and `scale` the pixels that one meter spans
/// at a depth of 1.
fn share_by_size(tall: f32, depth: f32, scale: f32) -> f32 {
    return smoothstep(PIXELS_GONE, PIXELS_WHOLE, TUFT_GROWN * tall * scale / max(depth, 1e-3));
}

/// How much of the grass stands inside a distance limit in meters, from 0 to 1. A limit of 0 is
/// none.
fn share_by_limit(away: f32, limit: f32) -> f32 {
    return 1.0 - select(0.0, smoothstep(limit * LIMIT_FADE, limit, away), limit > 0.0);
}

/// The height that a tuft keeps, from 0 to 1, where `share` of the grass stands. The tufts of high
/// hash shrink into the ground first, one after another. `density` is the share of the tufts that
/// draw at the place.
fn tuft_height_kept(place: vec3f, density: f32, share: f32) -> f32 {
    return saturate((share * (1.0 + SHRINK) - tuft_hash(place) / density) / SHRINK);
}
// </tuft-density>

/// A tuft's reach from its root, in meters: the farthest that a blade of the biggest tuft lies from
/// the root, which a view's edge test keeps wholly.
const TUFT_REACH: f32 = 1.3;
/// How far a tuft spreads out from its root for each whole width that its blades gain.
const TUFT_SPREAD: f32 = 0.17;
/// The most that a far blade gains in width, as a share of its distance from the camera. It is about
/// one and a half pixels of a usual picture.
const WIDEN_MOST: f32 = 0.0012;
/// The share of its height that a stem loses in the tufts that do not raise it, so that it stands
/// among the blades there.
const STEM_LOWERED: f32 = 0.5;
/// The heights of the shortest and the tallest clump, as `placeTufts` gives them.
const CLUMP_SHORT: f32 = 0.35;
const CLUMP_TALL: f32 = 1.65;
/// The fine ribs across a blade, and how far one tilts the light, as a slope.
const RIBS: f32 = 6.0;
const RIB_DEPTH: f32 = 0.22;
/// The color of dead grass, as a scale of the green's own brightness.
const STRAW: vec3f = vec3f(1.65, 1.12, 0.42);
/// A blade's own swing after a long gust, in hertz: grass is light and springs back quickly.
const GRASS_SPRING: f32 = 1.4;
/// A blade's share of the damping that would stop its swing at once.
const GRASS_DAMPING: f32 = 0.3;

fn vertexOffset(input: VertexInput) -> vec3f {
    let root = object.position;
    // A far tuft draws a share of the time. The tufts that the share leaves out collapse to their
    // root, so WebGL2's batch draws the same hill that the compute list builds.
    var width = 1.0;
    let away = length(root - camera.position);
    // The matrix of a light's view is its own, where the camera's view holds one matrix twice.
    let in_light = any(engine_frame.view_proj[0] != engine_frame.camera_view_proj[0])
        || any(engine_frame.view_proj[1] != engine_frame.camera_view_proj[1]);
    var share = share_by_limit(away, material.drawDistance);
    if (in_light) {
        share *= share_by_limit(away, material.shadowDistance);
    }
    var density = 1.0;
    if (material.cull > 0.5) {
        if (!tuft_kept(root, camera.position)) {
            return -input.position;
        }
        // A view draws only the tufts inside its own box: the camera's view its frustum, and a
        // light's view its cascade, whose box reaches toward the light over the casters. The root
        // and a point a tuft's reach away go through the view's matrix, so the margin that the
        // blades need comes from the view's own scale. The instance's row holds the root relative
        // to the camera, which is the space that the matrix takes.
        let relative = object.worldMatrix[3].xyz;
        let clip = engine_frame.view_proj * vec4f(relative, 1.0);
        let above = engine_frame.view_proj * vec4f(relative + vec3f(0.0, TUFT_REACH, 0.0), 1.0);
        let across = engine_frame.view_proj * vec4f(relative + vec3f(TUFT_REACH, 0.0, 0.0), 1.0);
        let reach = max(
            max(abs(above.x - clip.x), abs(above.y - clip.y)),
            max(abs(across.x - clip.x), abs(across.y - clip.y)),
        );
        if (clip.w <= 0.0
            || clip.x < -clip.w - reach || clip.x > clip.w + reach
            || clip.y < -clip.w - reach || clip.y > clip.w + reach) {
            return -input.position;
        }
        density = tuft_density(root, camera.position);
        width = 1.0 / density;
        // A tuft that is too small in the picture shrinks away, in the camera's view and in every
        // shadow map. One that is too small for a shadow map's own texels casts no shadow there.
        let tall = length(object.worldMatrix[1].xyz);
        let depth = (engine_frame.camera_view_proj * vec4f(relative, 1.0)).w;
        share *= share_by_size(
            tall, depth, abs(engine_frame.projection[1].y) * 0.5 / engine_frame.camera_target.w,
        );
        if (in_light) {
            let rows = transpose(engine_frame.view_proj);
            share *= share_by_size(tall, clip.w, length(rows[1].xyz) * engine_frame.target_size.y * 0.5);
        }
    }
    // A shrinking tuft sinks to its root as a whole, with its bend.
    let kept = tuft_height_kept(root, density, share);
    if (kept <= 0.0) {
        return -input.position;
    }
    var offset = vec3f(0.0);
    if (material.windStrength > 0.0) {
        // The air at the blade's root: the field's grid where it covers the root, and its steady
        // field beyond the box.
        let base = textureLoad(airSettings, vec2i(0, 0), 0);
        let gust = textureLoad(airSettings, vec2i(1, 0), 0);
        let swirl = textureLoad(airSettings, vec2i(2, 0), 0);
        // The rest of the time that the gust was sent rides in the swirl's free number.
        let sent = textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w);
        let surge = textureLoad(airSettings, vec2i(4, 0), 0);
        let reading = wind_reading(base, gust, swirl, sent, surge, frame.time);
        let place = (object.worldMatrix * vec4f(input.position, 1.0)).xyz + camera.position;
        let at = wind_sample(
            place,
            material.windOrigin,
            material.windBox,
            i32(material.windLayer),
            reading,
        );
        // A blade springs about the long gusts: it overshoots as one arrives and swings back past
        // rest as it dies.
        let across = vec2f(at.x, at.z) + wind_surge_spring(reading, GRASS_SPRING, GRASS_DAMPING);
        let speed = length(across);
        // The air's direction in the tuft's own space, so a turned tuft bends downwind.
        let local = vec3f(across.x, 0.0, across.y) * object.normalMatrix;
        let reach = length(local);
        if (speed > 0.0 && reach > 0.00001) {
            let downwind = local / reach;
            // The blade bends most at its tip, and the air's speed sets how far.
            var bend = input.uv.y * input.uv.y * material.sway * speed;
            // The tuft's whole crown fades with its origin's distance from the camera, so a tuft
            // past the sway distance stands still and its shadow keeps the layer that a far
            // cascade cached.
            if (material.swayDistance > 0.0) {
                bend *= 1.0 - smoothstep(material.swayDistance * 0.8, material.swayDistance, away);
            }
            if (bend > 0.0) {
                offset = downwind * bend - vec3f(0.0, 0.4 * bend * bend, 0.0);
            }
        }
    }
    // The far tufts that draw have low hashes, so the stems take a choice of their own from the hash.
    if (input.colors.b > 0.5 && fract(tuft_hash(root) * 61.7) >= material.stems) {
        offset.y -= STEM_LOWERED * max(input.position.y, 0.0);
    }
    // Widen the blade about its middle, so the far share covers the ground that the tufts it
    // leaves out would have covered. The mesh's color holds the way from the middle to the vertex.
    // Wide blades that stand close hide each other, so the tuft also spreads out from its root.
    let side = input.colors.rg - 0.5;
    let wide = 2.0 * length(side) * (width - 1.0);
    let most = WIDEN_MOST * away;
    let gain = (width - 1.0) * min(1.0, most / max(wide, 1e-6));
    let wider = side * gain + (input.position.xz - side) * (TUFT_SPREAD * (width - 1.0));
    offset.x += wider.x;
    offset.z += wider.y;
    return offset * kept - input.position * (1.0 - kept);
}

/// The tint that light takes on its way through a wild blade, over the blade's own color.
const THROUGH_TINT = vec3f(1.15, 1.1, 0.6);

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The tuft's matrix holds its clump's height, which says how well the clump grows. A tall clump
    // is a deep green, and a short one is pale and dries toward its tips. Each tuft differs a
    // little from its clump. A lawn's blades carry a mark, and keep the green of their material.
    let mown = saturate(input.uv1.y);
    let height = length(object.worldMatrix[1].xyz) / length(object.worldMatrix[0].xyz);
    let poor = saturate((CLUMP_TALL - height) / (CLUMP_TALL - CLUMP_SHORT));
    let own = tuft_hash(object.position);
    let tint = mix(poor, own, 0.35);
    // A smoothed outline reads past the blade's edges and its tip, so both places stop there.
    let across = saturate(input.uv.x);
    let up = saturate(input.uv.y);
    let dry = smoothstep(0.55, 1.0, tint) * up;
    let wild = mix(mix(vec3f(0.62, 0.78, 0.6), vec3f(1.3, 1.18, 0.95), tint), vec3f(1.7, 1.3, 0.45), dry);
    s.baseColor *= mix(wild, vec3f(0.9 + 0.2 * own), mown);
    let dry_root = 0.8 * (1.0 - smoothstep(0.0, 0.3, up)) * (1.0 - mown);
    // The roots of a wild tuft and its dead blades are straw.
    let brightness = dot(s.baseColor, vec3f(0.2126, 0.7152, 0.0722));
    s.baseColor = mix(s.baseColor, STRAW * brightness, max(input.uv1.x, dry_root));
    // A blade runs from a dark root, where its neighbors shade it, to a lighter tip, which is also
    // warmer in wild grass.
    let warm = vec3f(0.9 + 0.25 * up, 1.0, 0.85 - 0.2 * up);
    s.baseColor *= (0.18 + 0.82 * up) * mix(warm, vec3f(1.0), mown);
    // Both faces light as the upper face, since the blades' normals lean up.
    let face = select(input.normal, -input.normal, input.normal.y < 0.0);
    // A blade folds along its middle, and fine ribs run along it. Both tilt the light toward one
    // edge or the other, so they need the blade's direction across, which the screen's steps give.
    // They fade out where a pixel is too wide to show them. The steps count in pixels' widths, so
    // the direction keeps its length at every distance.
    let step = vec2f(dpdx(input.uv.x), dpdy(input.uv.x));
    let one = 1.0 / max(length(fwidth(input.relativePosition)), 1e-9);
    let right = dpdx(input.relativePosition) * one;
    let down = dpdy(input.relativePosition) * one;
    let out = cross(right, down);
    let edgeward = cross(down, out) * step.x + cross(out, right) * step.y;
    let wide = abs(step.x) + abs(step.y);
    let folded = 1.0 - smoothstep(0.2, 0.6, wide);
    let ribbed = 1.0 - smoothstep(0.3, 1.0, wide * RIBS);
    let rib = across * RIBS * 6.2831853;
    let half = clamp((across - 0.5) * 16.0, -1.0, 1.0);
    let keel = material.fold * half - material.keel * (2.0 * across - 1.0);
    let tilt = RIB_DEPTH * ribbed * sin(rib) - folded * keel;
    s.normal = normalize(face + edgeward * (tilt / max(length(edgeward), 1e-9)));
    // The light from behind needs the side of the blade that the camera sees, not the lean of the
    // lit normal, under which only a sun near the horizon counts as behind. A far blade is too
    // narrow for its own side to hold still, and the blades of a field turn every way, so there one
    // direction toward the camera stands for them all. It leans up a little, and down only for a
    // camera that looks up at the blade.
    let seen = input.viewDirection;
    let toward = normalize(vec3f(seen.x, min(0.15, 0.3 + seen.y), seen.z));
    // A blade that the camera sees exactly on its edge has no side. The `select` picks one even where
    // the view runs along the blade: `sign` gives 0 there, so a near blade's side would have no
    // length, and its direction would be no number.
    let width = length(out);
    let side = select(toward, out * (select(-1.0, 1.0, dot(out, seen) >= 0.0) / max(width, 1e-6)), width > 1e-6);
    s.diffuseTransmissionNormal = normalize(mix(toward, side, folded));
    // The middle rib is pale, and the ribs scatter the shine.
    let middle = folded * select(0.0, 1.0, material.fold > 0.0) * (1.0 - smoothstep(0.04, 0.12, abs(across - 0.5)));
    s.baseColor *= 1.0 + 0.25 * middle + 0.1 * ribbed * cos(rib);
    s.roughness = min(1.0, s.roughness + 0.12 + 0.05 * ribbed * cos(rib));
    // A blade is thick at its root and thin toward its tip, so the tip lets more light through. The
    // light takes the blade's own color: wild grass turns a little yellower, and a lawn keeps the
    // color that it is given. The front keeps its light.
    let through = material.translucency * up;
    s.baseColor *= 1.0 + through;
    s.diffuseTransmission = through / (1.0 + through);
    s.diffuseTransmissionColor = s.baseColor * mix(THROUGH_TINT, vec3f(1.0), mown);
    return s;
}
