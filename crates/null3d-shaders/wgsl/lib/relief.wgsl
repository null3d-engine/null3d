#define_import_path null3d::relief

// Relief in a height texture, seen in parallax: a flat surface that shows deep joints, whose stones
// hide what lies behind them. The surface of the mesh is the top of the relief, at height 1, and the
// relief goes down from it to height 0. The functions take heights, never textures, so a shader reads
// its own texture in its own loop: `relief_start` begins the way, the loop hands `relief_step` the
// height at `relief_at` while `steps` is above 0, and `relief_uv` gives the place that shows.
//
// A second loop from `relief_shadow_start` finds how much of the sun's light reaches that place past
// the relief around it. Each read takes the coordinates' own changes across the pixel, because a loop
// knows none, and far texels then come from the small images of the texture.

/// The fewest and the most steps down through the relief: few where the view meets the surface head
/// on, where the relief shifts little, and more toward grazing views.
const RELIEF_STEPS: vec2f = vec2f(8.0, 32.0);
/// The fewest and the most steps up toward the light, by the light's angle in the same way.
const RELIEF_SHADOW_STEPS: vec2f = vec2f(4.0, 8.0);
/// The least share of a ray that points out of the surface. A ray nearer to the surface counts as
/// this steep, so its way across the texture stays short enough for the steps. The shadows fade out
/// as the light sinks from there to the surface's plane.
const RELIEF_GRAZE: f32 = 0.1;
/// The relief's depth in pixels at which it is flat, and at which it is whole.
const RELIEF_PIXELS: vec2f = vec2f(0.5, 2.0);
/// How far the relief must stand over the light's ray to take all of it, as the rise of its angle: a
/// ray that the relief blocks by less gets a part, so the shadows have soft edges.
const RELIEF_SOFT: f32 = 0.35;

/// A view ray on its way down through the relief.
struct Relief {
    /// The coordinates where the ray meets the top of the relief.
    start: vec2f,
    /// How far the coordinates move over the relief's whole depth.
    across: vec2f,
    /// How deep the ray is, from 0 at the top to 1 at the bottom.
    deep: f32,
    /// How much deeper each step goes.
    stride: f32,
    /// How far the ray was over the relief at the step before.
    over: f32,
    /// The heights still to read, or 0 once the ray has met the relief.
    steps: u32,
    /// The gradient of the first coordinate along the surface, in world space.
    grad_u: vec3f,
    /// The gradient of the second.
    grad_v: vec3f,
    /// The surface's unit normal.
    normal: vec3f,
    /// The depth of the relief in world units.
    depth: f32,
    /// How much of the relief shows, from 0 where it is finer than a pixel to 1.
    near: f32,
}

/// Starts the view ray at the texture coordinates `uv` of a surface, whose changes across the pixel
/// are `dx` and `dy`, as `dpdx` and `dpdy` give them. `normal` is the mesh's unit normal and `view`
/// the unit direction toward the camera. `position_dx` and `position_dy` are the changes of the world
/// position across the pixel, from the same two functions, and `depth` is the relief's depth in world
/// units. The coordinates may be mirrored, turned or stretched. The relief flattens as it becomes
/// finer than two pixels, in fewer steps, and at half a pixel, or a depth of zero, it takes none.
fn relief_start(
    uv: vec2f,
    dx: vec2f,
    dy: vec2f,
    normal: vec3f,
    view: vec3f,
    position_dx: vec3f,
    position_dy: vec3f,
    depth: f32,
) -> Relief {
    var relief: Relief;
    relief.start = uv;
    relief.normal = normal;
    // The gradients along the surface (the surface gradient of Mikkelsen's paper).
    let side_u = cross(position_dy, normal);
    let side_v = cross(normal, position_dx);
    let area = dot(position_dx, side_u);
    relief.near = relief_near(depth, position_dx, position_dy);
    if abs(area) < 1e-20 || relief.near <= 0.0 {
        return relief;
    }
    relief.grad_u = (side_u * dx.x + side_v * dy.x) / area;
    relief.grad_v = (side_u * dx.y + side_v * dy.y) / area;
    relief.depth = depth * relief.near;
    let facing = max(dot(view, normal), RELIEF_GRAZE);
    relief.across = relief_across(relief.grad_u, relief.grad_v, view, facing) * -relief.depth;
    let steps = relief_steps(facing, relief.near);
    relief.stride = 1.0 / steps;
    // One height at the top, and one after each step.
    relief.steps = u32(steps) + 1u;
    return relief;
}

/// How much of a relief `depth` world units deep shows, from 0 where a pixel spans more than twice
/// the depth to 1 where the depth spans two pixels. The changes of the world position across the
/// pixel give the pixel's size.
fn relief_near(depth: f32, position_dx: vec3f, position_dy: vec3f) -> f32 {
    let pixel = sqrt(min(dot(position_dx, position_dx), dot(position_dy, position_dy)));
    return smoothstep(RELIEF_PIXELS.x, RELIEF_PIXELS.y, depth / max(pixel, 1e-20));
}

/// The number of steps down through the relief of a view ray, where `facing` is the share of the ray
/// that points out of the surface and `near`, above 0, how much of the relief shows: flatter relief
/// needs fewer. The last step ends on the relief's bottom.
fn relief_steps(facing: f32, near: f32) -> f32 {
    return max(floor(mix(RELIEF_STEPS.y, RELIEF_STEPS.x, facing) * near), 1.0);
}

/// The number of steps up to the relief's top of a ray to the light, in the same way.
fn relief_shadow_steps(facing: f32, near: f32) -> f32 {
    return max(floor(mix(RELIEF_SHADOW_STEPS.y, RELIEF_SHADOW_STEPS.x, facing) * near), 1.0);
}

/// How far the coordinates move for each world unit that a ray along `direction` rises over the
/// surface, where `facing` is the share of the ray that points out of the surface. `grad_u` and
/// `grad_v` are the gradients of the coordinates along the surface.
fn relief_across(grad_u: vec3f, grad_v: vec3f, direction: vec3f, facing: f32) -> vec2f {
    return vec2f(dot(grad_u, direction), dot(grad_v, direction)) / facing;
}

/// The height at which the way to the light starts, from the height `met` where the view ray met the
/// relief and the relief's `own` height there. The view ray's last steps only estimate where they
/// meet, and a start under the relief would lie in the shade of its own stone.
fn relief_foot(met: f32, own: f32) -> f32 {
    return max(met, own);
}

/// How much of the light a place on the relief takes that stands `over` the ray to the light where
/// the ray has risen by `rise`, both as shares of the depth, from 0 to 1.
fn relief_shade(over: f32, rise: f32, facing: f32) -> f32 {
    return saturate(over * facing / (rise * RELIEF_SOFT));
}

/// The coordinates at which the ray needs the height now.
fn relief_at(relief: Relief) -> vec2f {
    return relief.start + relief.across * relief.deep;
}

/// Takes the `height` at `relief_at`, from 0 to 1, and moves the ray one step deeper. True while the
/// ray needs another height, and false once it has met the relief or come to the bottom. The meeting
/// lies between the last two steps, where the lines through their heights cross.
fn relief_step(relief: ptr<function, Relief>, height: f32) -> bool {
    let over = 1.0 - (*relief).deep - height;
    if over <= 0.0 {
        if (*relief).deep > 0.0 {
            let share = (*relief).over / max((*relief).over - over, 1e-6);
            (*relief).deep -= (*relief).stride * (1.0 - share);
        }
        (*relief).steps = 0u;
        return false;
    }
    (*relief).steps -= 1u;
    if (*relief).steps == 0u {
        return false;
    }
    (*relief).over = over;
    (*relief).deep += (*relief).stride;
    return true;
}

/// The coordinates of the place on the relief that the pixel shows, after the last step.
fn relief_uv(relief: Relief) -> vec2f {
    return relief_at(relief);
}

/// A ray on its way up from the relief to the light.
struct ReliefShadow {
    /// The coordinates where the ray leaves the relief.
    start: vec2f,
    /// How far the coordinates move on the way to the top of the relief.
    across: vec2f,
    /// The height where the ray starts, from 0 to 1.
    height: f32,
    /// How far along its way the ray is, from 0 to 1.
    along: f32,
    /// How much further each step goes.
    stride: f32,
    /// The heights still to read, or 0 at the end of the way.
    steps: u32,
    /// The share of the ray that points out of the surface.
    facing: f32,
    /// How much of the light the relief takes at the most, from 0 to 1.
    near: f32,
    /// How much of the light the relief takes so far, from 0 to 1.
    shade: f32,
}

/// Starts the ray from the place that `relief` shows toward the light, whose unit direction is
/// `light`. It takes no steps, and the light is whole, at the top of the relief, where the relief is
/// finer than a pixel and where the surface faces away from the light. The shadow fades in as the
/// light rises over the surface's plane.
fn relief_shadow_start(relief: Relief, light: vec3f) -> ReliefShadow {
    var shadow: ReliefShadow;
    let facing = dot(light, relief.normal);
    shadow.near = relief.near * smoothstep(0.0, RELIEF_GRAZE, facing);
    if relief.deep <= 0.0 || shadow.near <= 0.0 {
        return shadow;
    }
    shadow.facing = max(facing, RELIEF_GRAZE);
    shadow.start = relief_uv(relief);
    shadow.across = relief_across(relief.grad_u, relief.grad_v, light, shadow.facing)
        * relief.depth * relief.deep;
    shadow.height = 1.0 - relief.deep;
    let steps = relief_shadow_steps(shadow.facing, relief.near);
    // The top of the relief lets every ray out, so the way ends one step before it. One height more
    // is the start's own.
    shadow.stride = 1.0 / (steps + 1.0);
    shadow.steps = u32(steps) + 1u;
    return shadow;
}

/// The coordinates at which the ray to the light needs the height now.
fn relief_shadow_at(shadow: ReliefShadow) -> vec2f {
    return shadow.start + shadow.across * shadow.along;
}

/// Takes the `height` at `relief_shadow_at`, from 0 to 1, and moves the ray one step on. The first
/// height is the one where the ray starts. True while the ray needs another height.
fn relief_shadow_step(shadow: ptr<function, ReliefShadow>, height: f32) -> bool {
    if (*shadow).along <= 0.0 {
        let lift = relief_foot((*shadow).height, height) - (*shadow).height;
        let below = 1.0 - (*shadow).height;
        (*shadow).height += lift;
        (*shadow).across *= saturate(1.0 - lift / max(below, 1e-6));
        (*shadow).along = (*shadow).stride;
        (*shadow).steps = select(0u, (*shadow).steps - 1u, (*shadow).height < 1.0);
        return (*shadow).steps > 0u;
    }
    // How far the relief stands over the ray, against how far the ray has come.
    let rise = (1.0 - (*shadow).height) * (*shadow).along;
    let over = height - (*shadow).height - rise;
    (*shadow).shade = max((*shadow).shade, relief_shade(over, rise, (*shadow).facing));
    (*shadow).along += (*shadow).stride;
    (*shadow).steps -= 1u;
    if (*shadow).shade >= 1.0 {
        (*shadow).steps = 0u;
    }
    return (*shadow).steps > 0u;
}

/// How much of the light passes the relief, from 0 to 1, after the last step. Set `sunlight` of a
/// surface to it: the surface then takes the smaller of this and the sun's shadow.
fn relief_light(shadow: ReliefShadow) -> f32 {
    return 1.0 - shadow.shade * shadow.near;
}
