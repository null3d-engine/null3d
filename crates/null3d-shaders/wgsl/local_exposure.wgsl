// Local exposure's three steps, each one triangle over a small target of a fixed size. Together they
// store how bright the picture is around each place (null3d::local_exposure), and the final pass
// then dims bright areas and lifts dark ones by it.
//
// `light` draws the brightness image: the mean stops of the color under each texel. Red holds the
// mean and green its weight, the color's coverage, so an empty part of a transparent canvas counts
// for nothing. Taps close together read the color of common canvas sizes without a gap, so a thin leaf
// that moves changes the mean smoothly. On a much larger canvas they skip some pixels.
//
// `grid` sorts the brightness image into the cells and slices of the bilateral grid. Each value
// counts in the two slices around it.
//
// `atlas` draws the texture that the final pass reads: the grid, blurred over neighboring cells and
// slices, and the soft blur of the brightness image. A cell keeps the sums of its values and of
// their weights apart, so the final pass can divide them after it filters both.
//
// The steps bind as a custom effect does. The brightness image covers the color's drawn corner, and
// every step after it keeps the color's own row order, so WebGL2's rows from the bottom change
// nothing but where that corner lies.

#import null3d::fullscreen::{triangle}
#import null3d::color::{limit_hdr}
#import null3d::local_exposure::{
    LAST_SLICE, LEAST_WEIGHT, LOWEST, SOFT_TEXELS, Settings, TILES, soft_corner, stops_of, tile_corner
}

@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var source_sampler: sampler;
@group(0) @binding(3) var second: texture_2d<f32>;

/// The taps of a texel of the brightness image, each way.
const TAPS: u32 = 4u;
/// The reach of the grid's blur over cells, and the fall of its weights.
const CELL_REACH: i32 = 2;
const CELL_FALL: f32 = 2.4;
/// The taps of the soft blur on each side of a texel, and the fall of its weights.
const SOFT_REACH: i32 = 7;
const SOFT_FALL: f32 = 18.0;

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

@fragment
fn light(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let corner = position.xy - 0.5;
    var eye = 1.0;
    if settings.exposure.x > 0.5 {
        eye = textureLoad(second, vec2i(0), 0).x;
    }
    var sum = vec2f(0.0);
    for (var y = 0u; y < TAPS; y++) {
        for (var x = 0u; x < TAPS; x++) {
            let texel = corner + (vec2f(f32(x), f32(y)) + 0.5) / f32(TAPS);
            let at = clamp(
                texel * settings.map.xy + settings.map.zw,
                settings.bounds.xy,
                settings.bounds.zw,
            );
            let color = textureSampleLevel(source, source_sampler, at, 0.0);
            let coverage = saturate(color.a);
            let stops = stops_of(limit_hdr(color.rgb) * eye / max(coverage, 1e-3));
            sum += vec2f(stops, 1.0) * coverage;
        }
    }
    return vec4f(sum.x / max(sum.y, 1e-3), sum.y / f32(TAPS * TAPS), 0.0, 1.0);
}

@fragment
fn grid(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let cells = settings.grid.xy;
    let place = floor(position.xy);
    let tile = floor(place / cells);
    let cell = place - tile * cells;
    let slice = LOWEST + tile.x + tile.y * TILES;
    let side = vec2i(textureDimensions(source)) / vec2i(cells);
    let first = vec2i(cell) * side;
    var sum = vec2f(0.0);
    for (var y = 0; y < side.y; y++) {
        for (var x = 0; x < side.x; x++) {
            let value = textureLoad(source, first + vec2i(x, y), 0).rg;
            let weight = max(1.0 - abs(value.r - slice), 0.0) * value.g;
            sum += vec2f(value.r, 1.0) * weight;
        }
    }
    return vec4f(sum / f32(side.x * side.y), 0.0, 1.0);
}

/// The grid's cell under texel `place` of the atlas, blurred over the cells and the slices around
/// it. Cells past the picture's edge and slices past the stack's ends count for nothing.
fn blurred_cell(place: vec2f, cells: vec2f) -> vec2f {
    let tile = floor(place / cells);
    let cell = place - tile * cells;
    let slice = tile.x + tile.y * TILES;
    var sum = vec3f(0.0);
    for (var z = -1; z <= 1; z++) {
        let other = slice + f32(z);
        if other < 0.0 || other > LAST_SLICE {
            continue;
        }
        let corner = tile_corner(other, cells);
        for (var y = -CELL_REACH; y <= CELL_REACH; y++) {
            for (var x = -CELL_REACH; x <= CELL_REACH; x++) {
                let offset = vec2f(f32(x), f32(y));
                let near = cell + offset;
                if any(near < vec2f(0.0)) || any(near >= cells) {
                    continue;
                }
                let weight = exp(-dot(offset, offset) / CELL_FALL) * select(0.5, 1.0, z == 0);
                sum += vec3f(textureLoad(second, vec2i(corner + near), 0).rg, 1.0) * weight;
            }
        }
    }
    return sum.xy / max(sum.z, LEAST_WEIGHT);
}

/// The brightness image around `uv`, blurred wide, with its weight.
fn soft(uv: vec2f) -> vec2f {
    var sum = vec3f(0.0);
    for (var y = -SOFT_REACH; y <= SOFT_REACH; y++) {
        for (var x = -SOFT_REACH; x <= SOFT_REACH; x++) {
            let step = vec2f(f32(x), f32(y));
            let at = uv + step * settings.grid.zw;
            if any(at < vec2f(0.0)) || any(at > vec2f(1.0)) {
                continue;
            }
            let value = textureSampleLevel(source, source_sampler, at, 0.0).rg;
            let weight = exp(-dot(step, step) / SOFT_FALL);
            sum += vec3f(value.r * value.g, value.g, 1.0) * weight;
        }
    }
    return sum.xy / max(sum.z, LEAST_WEIGHT);
}

@fragment
fn atlas(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let cells = settings.grid.xy;
    let place = floor(position.xy);
    if all(place < cells * TILES) {
        return vec4f(blurred_cell(place, cells), 0.0, 1.0);
    }
    let from_corner = position.xy - soft_corner(cells);
    return vec4f(soft(from_corner / (cells * SOFT_TEXELS)), 0.0, 1.0);
}
