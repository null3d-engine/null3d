# D-520: A map of the real stars

Status: decided and built.

Summary: `atmosphere.starMap` draws real stars in place of the ones that the sky scatters. The map is a cube of cells with one star at most in each, so a pixel of the sky reads one texel. A second set of layers holds the glow between the stars, such as the Milky Way. The option has a shader build of its own, which loads with the first map.

## Question

The physical sky scatters its stars at random, so no constellation shows. How does the sky draw the real ones, so that they stay points at every resolution, and a scene without them pays nothing?

## Rule

- A scene without a map keeps its shaders and its picture.
- A star keeps its size in the sky and its whole light at any resolution, covers at least a pixel to each side, and does not flicker as the camera turns.
- The bright stars stand out from the faint ones, and the faintest still show, in the exposure of a night scene.
- The stars turn about the pole of the scene's own latitude, and the sun's path stays as it is.

## Data

| Way | Memory | Reads for each pixel of the sky | A star at 1080p and a view 50 degrees high |
| --- | --- | --- | --- |
| A picture of the sky, 4,096 by 2,048 | 33.6 MB, 8.4 MB compressed | 1, filtered | About 2 texels, 4 pixels wide, and wider in 4K |
| A cube of 128 by 128 cells a face | 393 KB | 1 | 3 pixels wide |
| Each star as a small quad | 79 KB for 4,921 stars | none, and one more draw | 3 pixels wide |

The memory is worked out from the sizes. The list of stars in the examples (`examples/lib/stars.bin`) holds 4,921 stars down to magnitude 6 in 29.5 KB, from Wikidata, whose data is in the public domain. Star databases with a share-alike license stay out of the repository.

## Look

Orion, the Plough and Cassiopeia read as themselves, with the red of Betelgeuse beside the blue of Rigel. The scattered stars show no figure that a visitor knows.

## Decision

1. **The cube of cells.** The shader finds the cell of a pixel's direction, reads the star's place, magnitude and color from it, and draws the star as a round spot. The spot reaches one and a third pixels to each side, and no less than that size at 1080p in a view 50 degrees high. So a star looks the same in 4K, and it still covers its pixels in a coarser picture. The same light spreads over it at every size, so a star in motion passes from pixel to pixel smoothly.
2. **One read.** Each star stands in the middle half of its cell, so its spot ends inside the cell. That moves a star by a third of a degree at most, which nobody sees. Two stars in one cell go to cells side by side, or shine as one.
3. **The glow in six more layers.** The Milky Way is soft, so cells 0.7 degrees wide hold it. The layers hold the square root of its light, which one filtered read takes. The outer texels lie on the sides of a face and hold the same light as the next face's, so no seam shows. The glow needs no texture or binding of its own, and a map without it keeps 6 layers. The shader skips the stars and the glow, with both reads, while the stars' brightness is 0, so they cost nothing by day. With it the map takes 786 KB.
4. **Real steps of brightness, and a gain for the eye.** Each magnitude takes off the same share of light as in the real sky. Only the light of a star of magnitude 1 is set by eye, since real starlight is too faint for a night scene's exposure. Three strengths were judged on Orion and on two night scenes. At four times the light, too many stars look alike, like snow over the town. At half of it the figures are nearly lost. A flatter curve fails in the same way as too much light.
5. **A template of its own.** The map needs a texture that the plain sky has no place for. It is a second build of the sky's shader with its own file, `star_map`, so the common builds keep their bytes.
6. **The latitude of the stars is an option apart.** The sun's path comes from its height at noon, which a scene picks for its look. `starLatitude` sets the pole for the stars alone, so a scene's sun and shadows stay.
7. **The stars' light is not in the sky's map for lighting.** The scattered stars are not in it either. They add too little to see, and points in it would flicker.

Rejected:

- **A picture of the sky for the stars.** Its stars are blurred spots that grow with the resolution, and it takes eighty times the memory.
- **Quads.** They need a draw of their own with its own order beside the moon, the clouds and the depth, and on a phone one more pipeline.
- **The Milky Way worked out from noise.** It would not lie where the real one lies among the stars, and its dark lanes are what a visitor knows it by.

## Consequences

- `assets.starMapFromData` takes any list of stars. The engine ships none, since a list has its own license and season.
- The examples' Milky Way (`examples/lib/milky-way.jpg`, 22 KB) is made from "Deep Star Maps" of NASA's Scientific Visualization Studio, which plots the Bright Star, Tycho-2 and UCAC3 catalogs. The repository does not hold NASA's map, only the glow between its stars.
- The analytic sky of the Low preset has no stars, with a map or without.
