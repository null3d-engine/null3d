#define_import_path null3d::local_exposure
#import null3d::color::{limit_hdr, luminance}

// Local exposure's brightness store, which its steps write (see `local_exposure.wgsl`) and the final
// pass reads.
//
// Brightness counts in stops over middle gray. A bilateral grid holds it by place and by
// brightness: a few cells across the picture, times a stack of slices, one stop apart. A cell of a
// slice holds the sum of the brightness of the pixels near that place and that slice, and the sum of
// their weights. A pixel reads the slices next to its own brightness, so a dark wall reads other
// dark places around it and not the bright sky behind it. That keeps edges.
//
// One texture, the atlas, holds the slices as four by four tiles, and beside them a wide, soft blur
// of the brightness, which knows no edges. A wide picture has its tiles above and the soft blur
// below. A tall one has the tiles left and the soft blur right.

/// The settings that the steps read, which the frame builder writes.
struct Settings {
    /// xy: the color's texture coordinates per texel of the brightness image. zw: those of its
    /// first texel's corner.
    map: vec4f,
    /// xy: the lowest texture coordinates of the color's drawn corner. zw: the highest.
    bounds: vec4f,
    /// xy: the grid's cells across and down. zw: the distance between two taps of the soft blur, as
    /// a share of the picture's width and height.
    grid: vec4f,
    /// x: 1 to multiply the color by the automatic exposure's texel first. yzw: unused.
    exposure: vec4f,
}

/// Middle gray, the brightness of 0 stops.
const MIDDLE: f32 = 0.18;
/// The tiles along each side of the grid's part of the atlas.
const TILES: f32 = 4.0;
/// The stops of the first slice. Each next slice lies one stop higher.
const LOWEST: f32 = -9.0;
/// The last slice's index.
const LAST_SLICE: f32 = TILES * TILES - 1.0;
/// The texels of the soft blur for each cell of the grid, along each side.
const SOFT_TEXELS: f32 = 2.0;
/// How much of the brightness around a pixel comes from the grid, which keeps edges. The soft blur
/// gives the rest: alone, the grid turns the light and the dark side of an edge the same gray, and
/// the soft blur alone draws a glow along the edge.
const EDGE_SHARE: f32 = 0.95;
/// The lowest weight that a sum divides by.
const LEAST_WEIGHT: f32 = 0.0001;
/// The weight in the grid from which a pixel trusts it whole. Below it, few pixels nearby have the
/// pixel's brightness, and the soft blur takes over.
const TRUSTED_WEIGHT: f32 = 0.02;

/// The stops over middle gray of linear color `c`, within the slices' range.
fn stops_of(c: vec3f) -> f32 {
    let l = luminance(limit_hdr(max(c, vec3f(0.0))));
    return clamp(log2(max(l, 1e-6) / MIDDLE), LOWEST, LOWEST + LAST_SLICE);
}

/// The corner of slice `slice`'s tile in the atlas, in texels, with `cells` cells a tile.
fn tile_corner(slice: f32, cells: vec2f) -> vec2f {
    let row = floor(slice / TILES);
    return vec2f(slice - row * TILES, row) * cells;
}

/// The corner of the soft blur in the atlas, in texels: below the tiles of a wide picture, and
/// right of a tall one's.
fn soft_corner(cells: vec2f) -> vec2f {
    return select(vec2f(cells.x * TILES, 0.0), vec2f(0.0, cells.y * TILES), cells.x >= cells.y);
}

/// The grid's cells in an atlas of `size` texels.
fn cells_of(size: vec2f) -> vec2f {
    let wide = size.x > size.y;
    return select(vec2f(size.x / (TILES + SOFT_TEXELS), size.y / TILES),
        vec2f(size.x / TILES, size.y / (TILES + SOFT_TEXELS)), wide);
}
