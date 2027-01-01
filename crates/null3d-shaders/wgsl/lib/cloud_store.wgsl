#define_import_path null3d::cloud_store

// The layout of the texture that the layered clouds store their shapes and their light in, as the
// renderer's `cloud_stores` module sizes it. A volume lies in it as its slices, side by side in rows
// of square tiles, so WebGL2 draws it as WebGPU does. The bubbles of the towers come first, and the
// light of the clouds round the camera under them.

/// The width of the texture in texels.
const STORE_WIDTH: f32 = 1024.0;

/// The bubbles' tiles: texels along a side, tiles in a row, and rows.
const BUBBLE_TILE: f32 = 48.0;
const BUBBLE_COLUMNS: f32 = 21.0;
const BUBBLE_ROWS: f32 = 10.0;
/// The kinds of towers, and the slices of each, from its head down.
const BUBBLE_KINDS: f32 = 4.0;
const BUBBLE_SLICES: f32 = 48.0;
/// The space around a tower that its slices hold, in its radii: to each side of its middle, over its
/// head, and under it.
const BUBBLE_SIDE: f32 = 1.2;
const BUBBLE_OVER: f32 = 0.15;
const BUBBLE_UNDER: f32 = 2.6;

/// The light's tiles: texels along a side, tiles in a row, and rows. Each tile is one height.
const LIGHT_TILE: f32 = 128.0;
const LIGHT_COLUMNS: f32 = 8.0;
const LIGHT_ROWS: f32 = 4.0;
const LIGHT_SLICES: f32 = LIGHT_COLUMNS * LIGHT_ROWS;
