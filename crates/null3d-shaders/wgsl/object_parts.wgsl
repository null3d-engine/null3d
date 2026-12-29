// The parts of the shaders of a scene's objects that few scenes draw, as text that the engine joins
// into those shaders. No pass draws with this shader. Its build holds the full form of each function
// that the shaders hold in a short one: colored shadows (null3d::shadows), wetness, surface masks
// and the cheap light under the surface (null3d::object_parts), the fog that takes the sky's color
// (null3d::mesh), the light probe grid (null3d::probe_grid), and hexagon tiling, below. When a scene first asks for a part, the engine loads
// this file and puts the part's functions into each shader that has the short ones
// (`packages/engine/src/gpu/part-joiner.ts`).
#import null3d::globals::{Material}
#import null3d::mesh::{fog_light, frame, material_surface_masks}
#import null3d::object_parts::{masked_look, note_scatter, light_under_surface, wet_look}
#import null3d::probe_grid::{probe_grid_behind, probe_grid_light}
#import null3d::shadows::{light_shadow_factor, sun_shadow_factor}

// Hexagon tiling: a map reads three turned and shifted copies of itself around the centers of a
// hexagon grid and blends them, so a small texture covers wide ground without a repeat that shows.
// It changes how a shader reads each map, so its functions take the names of the shader's own
// functions that read one texel. The join keeps each of those under its name with `_once` after it.
// The functions with that ending here only stand for them.

/// Where a map reads: texture coordinates, and how they change across a pixel and up a row.
struct MapUv {
    uv: vec2f,
    dx: vec2f,
    dy: vec2f,
}

/// The values of the material that the pixel shows, and its id. The shaders set both.
var<private> material_row: Material;
var<private> map_material: u32;

fn base_color_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 0.0);
}
fn metal_rough_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 1.0);
}
fn normal_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 2.0);
}
fn occlusion_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 3.0);
}
fn emissive_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 4.0);
}
fn light_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 5.0);
}
fn specular_intensity_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 6.0);
}
fn specular_color_texel_once(layer: f32, at: MapUv) -> vec4f {
    return vec4f(at.uv, at.dx) + vec4f(at.dy, layer, 7.0);
}

/// One copy that a tiled map reads, and the turn that its cell gave the map's coordinates.
struct HexTap {
    at: MapUv,
    turn: vec2f,
}

/// The three copies that a tiled map reads, and their weights, which add up to one.
struct HexTaps {
    a: HexTap,
    b: HexTap,
    c: HexTap,
    weight: vec3f,
}

/// The hash of a hexagon cell, as three numbers from 0 up to 1, the same bits on every GPU.
fn hex_hash(cell: vec2i) -> vec3f {
    let seed = vec3u(bitcast<u32>(cell.x), bitcast<u32>(cell.y), 0u);
    var p = seed * 1664525u + 1013904223u;
    p.x += p.y * p.z;
    p.y += p.z * p.x;
    p.z += p.x * p.y;
    p ^= p >> vec3u(16u);
    p.x += p.y * p.z;
    p.y += p.z * p.x;
    p.z += p.x * p.y;
    return vec3f(f32(p.x >> 8u), f32(p.y >> 8u), f32(p.z >> 8u)) / 16777216.0;
}

/// `v` turned by the angle whose cosine and sine are `turn`.
fn hex_turned(v: vec2f, turn: vec2f) -> vec2f {
    return vec2f(turn.x * v.x - turn.y * v.y, turn.y * v.x + turn.x * v.y);
}

/// The read of a map at `base` in the cell `cell` of the triangular lattice whose basis vectors are
/// `(1, 0)` and `(1/2, sqrt(3)/2)` over `scale`: turned around the cell's center and moved.
fn hex_tap(base: MapUv, cell: vec2i, strength: f32, scale: f32) -> HexTap {
    let r = hex_hash(cell);
    let angle = r.x * 6.283185307179586 * strength;
    let turn = vec2f(cos(angle), sin(angle));
    let place = vec2f(cell);
    let center = vec2f(place.x + 0.5 * place.y, place.y * 0.8660254037844386) / scale;
    let uv = hex_turned(base.uv - center, turn) + center + (r.yz - 0.5) * strength;
    return HexTap(MapUv(uv, hex_turned(base.dx, turn), hex_turned(base.dy, turn)), turn);
}

/// The three reads of a map at `base`: at the three lattice centers of the triangle that holds the
/// pixel, with their barycentric weights, which are continuous across the triangles' edges.
fn hex_taps(base: MapUv) -> HexTaps {
    let strength = material_row.hex_strength;
    let scale = material_row.hex_scale;
    let q = base.uv * scale;
    let v = q.y * 1.1547005383792517;
    let u = q.x - 0.5 * v;
    let corner = floor(vec2f(u, v));
    let cell = vec2i(corner);
    let f = vec2f(u, v) - corner;
    var first = cell;
    var second = cell + vec2i(1, 0);
    var third = cell + vec2i(0, 1);
    var weight = vec3f(1.0 - f.x - f.y, f.x, f.y);
    if f.x + f.y > 1.0 {
        first = cell + vec2i(1, 0);
        second = cell + vec2i(0, 1);
        third = cell + vec2i(1, 1);
        weight = vec3f(1.0 - f.y, 1.0 - f.x, f.x + f.y - 1.0);
    }
    return HexTaps(
        hex_tap(base, first, strength, scale),
        hex_tap(base, second, strength, scale),
        hex_tap(base, third, strength, scale),
        weight,
    );
}

/// True when the pixel's material tiles its maps in hexagons. The core gives a negative strength to
/// a material whose maps cannot turn (`MaterialTable`), and it stands for none.
fn hex_tiled() -> bool {
    return material_row.hex_strength > 0.0;
}

/// Three texels blended by `weight`.
fn hex_mix(a: vec4f, b: vec4f, c: vec4f, weight: vec3f) -> vec4f {
    return a * weight.x + b * weight.y + c * weight.z;
}

/// The normal map's texel `texel` with the slopes that it stores turned back by `turn`, so they
/// follow the map as the copy shows it.
fn hex_slopes(texel: vec4f, turn: vec2f) -> vec4f {
    let bent = hex_turned(texel.xy * 2.0 - 1.0, vec2f(turn.x, -turn.y));
    return vec4f(bent * 0.5 + 0.5, texel.zw);
}

fn base_color_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return base_color_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        base_color_texel_once(layer, t.a.at),
        base_color_texel_once(layer, t.b.at),
        base_color_texel_once(layer, t.c.at),
        t.weight,
    );
}

fn metal_rough_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return metal_rough_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        metal_rough_texel_once(layer, t.a.at),
        metal_rough_texel_once(layer, t.b.at),
        metal_rough_texel_once(layer, t.c.at),
        t.weight,
    );
}

/// The normal map's texel, whose blend `bent_normal` brings back to unit length.
fn normal_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return normal_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        hex_slopes(normal_texel_once(layer, t.a.at), t.a.turn),
        hex_slopes(normal_texel_once(layer, t.b.at), t.b.turn),
        hex_slopes(normal_texel_once(layer, t.c.at), t.c.turn),
        t.weight,
    );
}

/// The occlusion map's texel. A surface mask is baked for one model's own shape, so a turned copy
/// of it would put its moss and wear in the wrong places: it reads once.
fn occlusion_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() || material_surface_masks(map_material) != 0u {
        return occlusion_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        occlusion_texel_once(layer, t.a.at),
        occlusion_texel_once(layer, t.b.at),
        occlusion_texel_once(layer, t.c.at),
        t.weight,
    );
}

fn emissive_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return emissive_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        emissive_texel_once(layer, t.a.at),
        emissive_texel_once(layer, t.b.at),
        emissive_texel_once(layer, t.c.at),
        t.weight,
    );
}

/// The texel of the light map's slot, which holds a map of the clear coat or of the iridescence in
/// a material that tiles: one with a light map never does.
fn light_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return light_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        light_texel_once(layer, t.a.at),
        light_texel_once(layer, t.b.at),
        light_texel_once(layer, t.c.at),
        t.weight,
    );
}

fn specular_intensity_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return specular_intensity_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        specular_intensity_texel_once(layer, t.a.at),
        specular_intensity_texel_once(layer, t.b.at),
        specular_intensity_texel_once(layer, t.c.at),
        t.weight,
    );
}

fn specular_color_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return specular_color_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        specular_color_texel_once(layer, t.a.at),
        specular_color_texel_once(layer, t.b.at),
        specular_color_texel_once(layer, t.c.at),
        t.weight,
    );
}

/// The texel of the clear coat's normal map, which turns as `normal_texel` does.
fn coat_normal_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return specular_intensity_texel_once(layer, at);
    }
    let t = hex_taps(at);
    return hex_mix(
        hex_slopes(specular_intensity_texel_once(layer, t.a.at), t.a.turn),
        hex_slopes(specular_intensity_texel_once(layer, t.b.at), t.b.turn),
        hex_slopes(specular_intensity_texel_once(layer, t.c.at), t.c.turn),
        t.weight,
    );
}

/// The texel of the anisotropy's direction map. Each copy's direction turns back before the blend.
/// Where the turned directions cancel, the lobe fades with the length of their sum, and the first
/// copy's own direction stands in, so no zero direction reaches the shading.
fn direction_texel(layer: f32, at: MapUv) -> vec4f {
    if !hex_tiled() {
        return specular_color_texel_once(layer, at);
    }
    let t = hex_taps(at);
    let first = hex_slopes(specular_color_texel_once(layer, t.a.at), t.a.turn);
    let mixed = hex_mix(
        first,
        hex_slopes(specular_color_texel_once(layer, t.b.at), t.b.turn),
        hex_slopes(specular_color_texel_once(layer, t.c.at), t.c.turn),
        t.weight,
    );
    let sum = mixed.xy * 2.0 - 1.0;
    let size = length(sum);
    let own = first.xy * 2.0 - 1.0;
    let own_size = length(own);
    let fallback = select(vec2f(1.0, 0.0), own / max(own_size, 1e-6), own_size > 1e-6);
    let direction = select(fallback, sum / max(size, 1e-6), size > 1e-3);
    return vec4f(direction * 0.5 + 0.5, mixed.z * size, mixed.w);
}

@vertex
fn vs() -> @builtin(position) vec4f {
    return vec4f(0.0, 0.0, 0.0, 1.0);
}

/// Calls every function that a part puts into a shader, so the build keeps each with all that it
/// calls. It runs nowhere.
@fragment
fn fs(@builtin(position) place: vec4f) -> @location(0) vec4f {
    let up = place.xyz;
    let id = u32(place.x);
    let at = MapUv(place.xy, place.yz, place.zw);
    let layer = place.x;
    note_scatter(id, id, up, up, up, up);
    var sum = vec4f(light_under_surface(up, up, up, layer, layer, up, up, up), 0.0);
    sum += wet_look(id, up, up, layer, layer);
    let masked = masked_look(id, place, up, up, up, layer, layer, layer);
    sum += masked[0] + masked[1];
    sum += vec4f(sun_shadow_factor(up, up, up, up, layer > 0.0), 0.0);
    sum += vec4f(light_shadow_factor(id, up, up, up, up, layer, layer > 0.0), 0.0);
    sum += vec4f(fog_light(up, layer), 0.0);
    let grid = frame.probe_grid;
    let around = probe_grid_light(grid, up, up, up, layer, up, layer, layer);
    sum += vec4f(around.irradiance * around.open, 0.0) + vec4f(around.around, around.weight);
    sum += vec4f(probe_grid_behind(grid, up, up, up), 0.0);
    sum += base_color_texel(layer, at) + metal_rough_texel(layer, at) + normal_texel(layer, at);
    sum += occlusion_texel(layer, at) + emissive_texel(layer, at) + light_texel(layer, at);
    sum += specular_intensity_texel(layer, at) + specular_color_texel(layer, at);
    return sum + coat_normal_texel(layer, at) + direction_texel(layer, at);
}
