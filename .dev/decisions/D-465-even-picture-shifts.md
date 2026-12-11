# D-465: A picture also fails on an even shift of its colors

Status: decided and built. `packages/cli/src/compare.js` bounds each channel's mean difference,
and the image harness and `bunx @null3d/cli test` both judge by it. Task: the picture-shift fix.

Summary: A picture test failed only when more than a share of its pixels moved past pixelmatch's
threshold. A change that moved every pixel a little stayed under the threshold everywhere and
passed: the ambient occlusion pictures differed from their old references by 15 to 21 of 255
levels per pixel on average, and no pixel counted. A picture now also fails when red, green or
blue moves by more than one level per pixel on average. Two runs of one commit differ by at most
0.12 levels on CI's software GPU and by 0.17 levels on a Mac's GPU. The real-GPU set's moved references were drawn again; the software set follows
CI's drawings.

## Question

How does a picture test catch a change that moves the whole picture a little, and which bound
separates such a change from the GPU's own differences between runs?

## The cause

pixelmatch counts a pixel only when its color distance passes `35215 * threshold²`. At the default
threshold of 0.1 that is 352, and a grey shift of d levels gives `0.5053 * d²`. So a grey may move
by 26 levels at every pixel, and the test counts no pixel. The test then fails only on the share
of counted pixels, which stays at zero.

The proof is `ao-off` on WebGPU, drawn on a Mac's GPU at main `1adf082a8` against its reference of
4 October (`68263ef0d`):

| Place | Reference | Drawn | Pixel's distance / threshold |
| --- | --- | --- | --- |
| Background | 11, 14, 19 | 22, 28, 35 | 0.26 |
| Floor | 190, 187, 183 | 170, 168, 164 | 0.53 |
| Wall | 180, 185, 190 | 163, 168, 170 | 0.43 |
| Largest of any pixel | | | 0.82 |

0 pixels counted, and the test passed. The mean absolute difference was 14.94, 16.16 and 16.82
levels in red, green and blue.

## Rule

A picture test must fail on any change a person can see, and must not fail on two draws of one
commit. A bound comes from the measured spread of its figure, and a test sets its own bound only
with its reason beside it.

## Options

- **The mean absolute difference per channel, the largest of red, green and blue.** Chosen. It
  catches a shift that lightens one part and darkens another. Of the software pictures past one
  level, 101 move by one level or less in signed mean: `render-scale-75-fxaa` in compatibility
  mode moves by 5.96 levels, and its signed mean by 0.95.
- The mean signed difference per channel. Opposite shifts cancel in it, as above.
- The largest mean signed difference of any tile of an 8 by 8 grid. It catches regional shifts,
  but a moved edge inside a tile adds to it: it passed 0.5 levels in 1,193 of 1,836 software
  pictures, against 674 for the chosen figure, with no gain on the shifts below.
- A lower pixelmatch threshold. It counts noise and dither steps at every edge, and it still
  needs a share that a small even shift cannot reach.

## Data

The spread between two runs of one commit over the whole manifest:

| Set | Pictures | Pictures that differ at all | Largest mean difference |
| --- | --- | --- | --- |
| Software, CI runs 48221585221 and 48227267500 | 1,836 | 6 | 0.119 (`compare-factory-threejs`, WebGL2: three.js's own page) |
| Mac, two local runs | 1,826 | 30 | 0.172 (`compare-battle-threejs`, WebGPU: three.js's own page) |

The figure of null3D's own pages between the two software runs is at most 0.0003 levels
(`sprites-100k`). The other five pictures that differ are three.js's comparison pages. On a
Mac the thirty pictures that differ are the comparison pages too.

Both software runs ended in browser-shard timeouts, on the light-map channels pictures and the light-map debug pictures, which took their shards past the limit. Their drawn images are kept, and the figures come from those.

How the data was produced: the real-GPU set with `NULL3D_TAKE_IMAGES=1 bun run --cwd tests test
images.spec.ts` on a Mac's GPU in the pinned Chrome for Testing, with no other GPU run beside it
and a 5-minute load below 18 at the start; the software set from the two CI runs above, started
by hand with `drawn-images=true`. Each drawing was compared with the reference its facts name.

## Decision

The bound is one level, in `TOLERANCE.maxMeanDifference`. It sits eight times above the largest
difference between two software runs, and about where an even shift begins to show side by side.
A bound of half a level would redraw about 400 more references in each set whose shift no one can
see, and every change of a dither step would fail every picture.

- The harness and `bunx @null3d/cli test` judge with the same figure, from `compare.js`. The
  failure names the channel, its mean difference and the bound.
- A local software run off Linux widens the bound to the widened share's whole range, 2.55
  levels, as it widens the share: CI's Linux run judges that set.
- A picture that borrows another picture's reference takes a three-level mean bound: a copy, such
  as a custom material that keeps the standard look, and a picture whose reference was drawn on
  another tier. Their paths differ by 1.1 to 2.1 levels on a Mac's GPU, and their share still
  catches a real change.
- An 8-bit path takes four levels: its tone mapping and quantization move the picture by 2.2 to
  3.2 levels on a Mac's GPU. The optimized asset set takes four as well, at 2.7 levels. Each
  reason sits beside its bound in `tests/image/manifest.ts`.
- Other browsers and devices compare with the real-GPU references with no mean bound for now. No
  device run has measured their spread, and a run on a Mac's GPU catches a shift of the references
  they share. A device's own references take the spread that the test measured between the
  device's machines, through its `deviceReferenceTolerance`. The `linux` set that Firefox and
  Safari draw is one. A test that measured none keeps the device's unbounded mean.
- A reference that fails the bound is drawn again in the same change. Of the real-GPU set's 314 moved
  pictures, 290 now compare with a drawing again (239 reference files, and the copies that follow
  their owner's). The other 24 keep an earlier reference and pass under a bound this change raises
  for their measured paths. CI's Linux run draws the software set's.

## Consequences

- A change that moves a picture by more than one level on average needs new references, as a
  change that moves more than 0.1% of the pixels did.
- A picture's facts and the review show the mean difference beside the share.
- The parity tool keeps its share rule. It compares two engines' frames with each other rather
  than a picture with its reference, so its figure needs its own spread measurement before it
  takes a mean bound.
