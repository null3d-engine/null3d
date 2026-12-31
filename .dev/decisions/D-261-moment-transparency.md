# D-261: Moment transparency, and what it beats

Status: decided. The moment layer is nearer the exact image than the weighted blending on both test
scenes and both GPU paths, and it draws the same picture whatever order the surfaces add. A look
review approved the centered picture against the earlier one: the faint outline that remains at four
pane edges is 6 to 7 times smaller than the earlier picture's, and invisible at half size. The
picture references are in for this computer's GPU and for CI's software GPU, which drew them in run
41169424001, and the phone's cost figure is owed. Task: M3-F13.

Summary: Order-independent transparency from a store of four depth moments. It is nearer an exact
back-to-front blend than the weighted blending on both test scenes: about two and a half times where
the surfaces spread over some meters, and more than twice where five panes sit within one room. It
is built on both GPU paths, costs 0.58 ms of GPU time on the S1 benchmark at High on this computer,
and is off on every preset.

## Question

Does a store of depth moments give a better picture than the weighted blending that the engine
draws today, and at what cost? Task M3-F13 asks for order-independent transparency in which
overlapping glass, foliage and particles blend correctly whatever order they draw in.

## Rule

The better look decides between options (hard rule 40). The test is whether the new technique is
nearer the exact back-to-front result than the weighted blending is. The cost then decides how it
ships. A technique that a phone cannot afford becomes a documented limit or a preset choice. It is
never a dropped feature (hard rule 39).

## Data

The figures come from a model of the composite. Each stack holds two to six surfaces. Each surface
has a random depth from 1 to 30 meters, a random optical depth from 0.15 to 1.2 and a random color.
Each method's result is compared with the exact back-to-front composite of the same stack. The
measure is the largest difference in any color channel.

| Measure | Four moments | Weighted blending |
| --- | --- | --- |
| Mean error over 400 stacks | 0.050 | 0.086 |
| Median error | 0.042 | 0.077 |
| 90th percentile | 0.102 | 0.167 |
| Worst stack | 0.188 | 0.279 |
| Stacks that four moments draws nearer | 314 of 400 (78%) | 86 of 400 |
| Two panes 8 meters apart | 0.000 | 0.183 |

The model evaluates the four-moment reconstruction as the shader does. It fits two atoms in the
warped depth. The weighted blending uses the engine's own weight: `alpha * clamp(0.03 / (1e-5 +
z^4), 1e-2, 3e3)`, where `z` is the depth over 200 meters.

Weighted blending loses because of that weight. It reaches its ceiling of 3e3 at every depth below
about 11 meters. Within a room it therefore weighs every surface alike. What is left is a plain
average of the surfaces' colors, with no term for which one is in front.

The image test that settles the choice draws five panes of glass at different depths, and compares
each approximation with the exact sorted image. On the close-pane scene its mean channel error is
0.60 for the moment layer and 1.43 for the weighted blending, and on the spread scene it is 1.57
against 3.98. The model's fit gives both results once the store keeps its moments about the middle of
the depth range. Taken about the eye, the rounding of the store's 16-bit floats doubles the close
scene's error and puts the layer behind the blend (1.68 against 1.43), because five panes at a
similar depth lose their variance to the rounding.

A first attempt fitted the moments with a two-point Gaussian. It placed the atoms at the mean plus
and minus one standard deviation. It did not beat weighted blending. That is why the store holds
four power moments, and why the fit is the orthogonal-polynomial one and not a moment-matching
approximation. The fit is exact for one and for two surfaces. That is why the two-pane case shows
no error at all.

## The reconstruction

The record keeps the formula here because it is the part that takes work to derive. The moments
`b` are `(b0, b1, b2, b3)`, where `b0` is the total optical depth. The depth `u` is warped into 0 to
1 by a logarithm between the camera's planes, and the store takes its moments of `v = u - 0.5`
rather than of `u`. A 16-bit float keeps about a thousandth of its value, and the variance of five
panes within a room is a ten-thousandth of the squared depth: taken about the eye, that variance is
a difference of two larger numbers and rounds away, and the fitted atoms then move by more than the
panes' spacing. Taken about the middle of the range, the same moments keep the variance within the
floats' precision. This gives the transmittance from the eye to `v`:

```wgsl
let mean = b.y / b.x;
let second = b.z / b.x;
let third = b.w / b.x;
let spread = second - mean * mean;          // the variance of the depth
let a0 = (mean * third - second * second) / spread;
let a1 = (mean * second - third) / spread;
let root = sqrt(max(a1 * a1 - 4.0 * a0, 0.0));
let low = clamp((-a1 - root) * 0.5, -0.5, 0.5);
let high = clamp((-a1 + root) * 0.5, -0.5, 0.5);
let near_share = clamp((high - mean) / (high - low), 0.0, 1.0);
let far_share = 1.0 - near_share;
let absorbed = select(0.0, near_share, v > low) + select(0.0, far_share, v > high);
let shown = exp(-b.x * absorbed);
```

A spread of nearly zero puts all the optical depth at the mean depth. A span of nearly zero does
the same. This form is exact for one surface and for two, and close for more.

## Decision

Build the layer with the four-moment store. The layer draws the transparent surfaces twice:

1. a moment pass, which adds four power moments of each fragment's optical depth into one target;
2. a color pass, which draws the same surfaces again. Each color is weighted by the transmittance
   that the moments give at that fragment's depth;
3. a composite, which reads both and blends the result over the scene.

The second draw cannot be avoided in this shape. A fragment's share of the picture depends on every
surface in front of it. No single draw knows its own transmittance. The one-pass alternative stores
color moments as well. That takes four color targets of 16-bit floats. No backend supports more
than two targets today, so that form is out of reach.

## Anti-aliasing

The scene color keeps MSAA's samples for opaque geometry. The layer's own targets have one sample,
so its surfaces get none. The moment store and the color sum are 16-bit float targets, which
compatibility mode cannot multisample. Four samples of the two would take 32 bytes per pixel.

A post-process anti-alias replaces those samples on the layer's surfaces. SMAA 1x, the subpixel
morphological method, runs in three steps: it marks the layer's edges, finds their ends and areas
from two lookup tables, and mixes each pixel with the neighbour that its weights name.

- **SMAA, not FXAA.** FXAA smooths the whole image, so it would soften the opaque edges that MSAA
  already smoothed and blur fine detail across the picture. SMAA runs under the share that the
  moment store covers, so it smooths the layer's edges alone and leaves the rest of the image as
  MSAA left it. It also reads the color's edges rather than the whole picture's contrast, which
  keeps thin glass and foliage sharper than FXAA does at the same cost.
- **SMAA, not more MSAA.** The layer cannot be multisampled on compatibility mode or on WebGL2
  devices without multisampled 16-bit float targets, and four samples of its two targets cost four
  times the bytes.

The share comes from the moment store's total optical depth, so no separate mask target is needed.
A pixel that the layer does not cover marks no edge. The three steps take 8 bytes per pixel for
their two 8-bit targets, plus the final color target they write.

## Faults that only a drawn picture found

The color builds read the moment store in the frame's bind group. The frame group already carries
the view's copy of the opaque color at binding 15, and every lit build declares that binding,
because the lit shader imports the screen-space reflection module, which reads the copy: the chain
`lit` to `ssr` to the copy is not conditional on a material. The moment store therefore takes
binding 10, the light probe grid's binding: no moment build reads the grid, so the layout leaves
that entry out and the layout has to be one entry smaller somewhere else to stay within WebGPU's
16 sampled textures in the fragment stage. The binding is not 19, the first free number after the
frame's own: WebGL2 maps a group's binding to a slot by adding the group's base, and the
background group's six bindings take the slots that the frame group's last numbers reach. The
store's slot would have been the background group's third table's.

The first attempt removed binding 15 and gave it to the store. WebGPU refused the first draw with
E1408: a layout may not leave out a binding that its shader declares, read or not. WebGL2 binds by
name and drew, so only the WebGPU picture tests saw it.

The copy therefore stays, and the moment frame layout drops the light probe grid instead, which no
moment build declares. The colour build's fragment stage then counts 16 sampled textures: the seven
of the frame layout, the eight of a material's maps, and the store. The build's bind group and both
backends' recorders omit the probe grid, and the pipeline test that sums each stage's textures
guards it.

Four more faults followed, and each was invisible until a picture drew:

1. The moment frame group replaced binding 15 with the store instead of adding the store, so its
   entry count was one short of the layout's. WebGPU refused the group.
2. The anti-aliasing's two bind groups named binding 1 for every entry. WebGPU refused the repeated
   binding; the blend group binds 0, 1, 2 and 3, and the resolve group binds 0, 1 and 2.
3. The anti-aliasing's lookup tables were created for sampling alone and then written, which WebGPU
   refuses: their usage includes `COPY_DST`.
4. The groups were recorded before the `CreateTexture` of the tables they bind, so the backend met
   the ids before the textures existed. The tables are made first.

One fault came from the fix itself: the WebGL2 frame group copied the environment's entries into
the words that remained after the other entries, which once the probe grid was present was longer
than the environment's ten words. The copy panicked, and the wasm trapped at the first frame. It now
copies exactly the environment's words. The WebGL2 builder's tests catch it.

## Cost

The moment store and the color sum take 8 bytes per pixel each. Each pass writes its own target
once a frame, so the layer writes 16 bytes per pixel, or 33 MB at 1920 by 1080. The color pass also
reads the store, so the traffic is about 50 MB a frame. The weighted blending writes 10 bytes a
pixel. The composite writes the scene color, and SMAA's two 8-bit steps take 8 bytes per pixel more.

The S1 benchmark page with its smoke switch measured the layer against the weighted blending in
Chrome 156 on this computer's GPU, at High, on the tree of `e1fbc77f9`. Its `moments=on` switch
draws the smoke in the camera's moment layer instead, so the page measures the same surfaces drawn
by each layer. The reading came from two runs taken back to
back under the same load (7.25 to 4.52 for the weighted side, 4.52 to 4.21 for the moment side;
medians of three runs of ten seconds):

| Path | Weighted, CPU | Moments, CPU | Weighted, GPU | Moments, GPU |
| --- | ---: | ---: | ---: | ---: |
| WebGPU | 3.16 ms | 3.21 ms | 3.61 ms | 4.19 ms |
| WebGL2 | 3.34 ms | 3.34 ms | 5.63 ms | 6.75 ms |

The layer is free on the processor: five hundredths of a millisecond on WebGPU and nothing on
WebGL2. Its cost is GPU time: 0.58 ms more on WebGPU, about sixteen per cent of that scene's GPU
frame, and 1.12 ms more on WebGL2, about twenty per cent. The WebGL2 figure is the frame total from
its timer extension rather than a per-pass figure.

That is a desktop GPU with a fraction of a phone's fill rate. The phone's figure decides the
preset, and it is owed. The desktop figure does not settle Ultra.

The layer also copies its two SMAA lookup tables, 362,496 bytes, into the upload arena at its first
frame. No other frame copies them, and no frame without the setting copies anything.

## Look

The layer keeps a near pane's color where the weighted blending washes it toward what lies behind,
and on both test scenes it is nearer the exact image: more than twice nearer on the close-pane
scene, and about two and a half times on the spread scene.

The fit's two atoms hold the transmittance constant between their depths, so where several panes
overlap the layer's weights step at those atoms. A store taken about the eye lost the variance of
five close panes to the rounding of its 16-bit floats, and the steps then fell in the wrong places:
the overlaps drew as rectangular patches of the wrong color, about a tenth of the picture's width.
Taken about the middle of the depth range, the fit's atoms land where the model puts them, and that
patchwork is gone.

The steps that remain fall at the panes' own edges, and a pane behind several other panes draws its
edge more strongly than the exact image does. A look review of the 1280 by 720 plates approved the
change. Outside the deep overlap the picture matches the exact one byte for byte, and the deep
overlap sits within 15 color levels of it (+14 red, -5 green and blue) against the weighted
blending's 37. Four inner pane edges step 10 to 22 color levels, or 3 to 6 in luminance, where the
exact image steps 0.5 to 0.7. That outline is invisible at half size and faint at full size, and the
earlier picture drew the same edges 6 to 7 times stronger. The steps are the two-atom fit's price: a
fit of three atoms puts the far panes' weights much nearer the exact ones and would take more than
half of them away. It needs the depth's fourth and fifth moments, and a store of 16-bit floats does
not keep those moments where several surfaces sit close together: the higher moments round away and
the fit falls back to two atoms. A store of 32-bit floats would keep them, with `float32-blendable`
on WebGPU and `EXT_float_blend` on WebGL2, and twice the moment traffic a frame. Which look ships is
the owner's ruling (hard rule 40), and the mean error favors the moments.

## Consequences

- The setting is one flag on the quality settings, and `createEngine`'s `momentTransparency` option
  or the `?moments=` switch sets it. It is fixed at the start. The owner ruled that every preset
  leaves it off, so the layer is a per-scene opt-in that a page turns on for itself. The quality
  presets page gives its row and its cost, so a page sees what it pays.
- The setting covers every blended surface that a moment build covers, whether its material blends
  normally or with `'weighted'`, so only one layered pass draws. A material with a feature that the
  moment builds lack, such as a clear coat, transmission, parallax or a mask, keeps the transparent
  pass's sort. The moment builds carry vertex colors, skins, morph targets, row values, shadows,
  area lights, light through a thin surface, displacement and the device's bits.
- Both paths fall back to today's sort where the device cannot draw into 16-bit float targets.
- A page without the setting draws exactly as it does today. The frame graph declares and records
  none of the layer's passes, and the sorted layout asks for none of its pipelines. A unit test
  compares the frame's steps with and without the setting.
- The permutation word is full. The moment pass takes the value of the outline view's bit. No mesh
  template lists that bit, so no other mesh build moves. The outline mask's own builds would move
  with it, because a first-use bit takes the builds of every template that lists its name. The
  manifest's first-use table therefore names the six mesh templates that the bit serves, and the
  outline mask's builds keep their device modules.
- The color pass cannot share a second value. The shader build names a build's first-use file by
  the names of its bits. A shared value would pull another template's builds into the moment file.
  The color pass becomes six shader entries instead, one for each mesh template with a moment
  build.
- The two lookup tables port the SMAA reference implementation, under its MIT notice.

## Acceptance and tests

The image test draws the scene twice, with moment transparency on and with today's sort. It draws
the same scene a third time with the weighted blending. The test measures each image's distance
from the sorted one, as the mean of every color channel over the whole picture. It passes when the
moment image is nearer than the weighted image.

On this computer, with two scenes drawn at 480 by 270:

| Scene | Path | Weighted | Moments |
| --- | --- | ---: | ---: |
| five panes within about five meters | WebGPU | 1.427 | 0.597 |
| five panes within about five meters | WebGL2 | 1.385 | 0.617 |
| five panes spread over one to thirty meters | WebGPU | 4.007 | 1.585 |
| five panes spread over one to thirty meters | WebGL2 | 3.949 | 1.552 |

The spread scene is the model's range, and there the moment layer is nearer by about two and a half
times. The close scene is the hard case for a two-atom fit: five panes put its two atoms close
together. The centered moments keep that scene's variance, and the layer is more than twice nearer
there too. Both scenes stay in the manifest and the spec.

Two more tests guard the property that gives the feature its name. The same panes added in the
opposite order draw the same picture, and both draw nearer the exact image than the weighted
blending does.

The same property holds on real hardware. The four image pages ran on a Galaxy S25 (SM-S931B) in
Chrome 152 on Android 15 and on an iPad Pro 13 in Safari 26.6.1 on iOS 26. Each ran on both tiers,
WebGPU and WebGL2, with the panes in the forward order and in the reverse order:

| Device | Tier | Forward and reverse |
| --- | --- | --- |
| Galaxy S25, Chrome 152, Android 15 | WebGPU | drawn, byte-identical |
| Galaxy S25, Chrome 152, Android 15 | WebGL2 | drawn, byte-identical |
| iPad Pro 13, Safari 26.6.1, iOS 26 | WebGPU | drawn, byte-identical |
| iPad Pro 13, Safari 26.6.1, iOS 26 | WebGL2 | drawn, byte-identical |

Every picture shows each pane in its true color through the ones in front of it. On each tier the
two orders hash the same, so the phone and the tablet prove the order independence that the two
tests prove on this computer. The runner marked all four checks failed only because they have no
reference image yet. A red run therefore does not mean that the layer refused; the pictures are in
`target/runs/20261029-085721-checks`, and the records under `.dev/tested-devices/` name the
sessions.

The frame graph's test holds the passes, their order, their bind groups and the tables' first use.
It also holds that an unused layer declares and records nothing.

## Remaining work

1. The run on an S24-class phone, which gives the cost figure that a preset would pay. The cloud
   runner reached the session three times and measured nothing. It refused first while another
   BrowserStack session was in use. It refused next because the port it serves on belonged to
   another checkout, and because a worktree has no development certificate of its own: the run
   needs ports of its own and the machine's certificate copied into the checkout. It refused last
   because the engine's core was built from other Rust sources than the merged tree holds, so the
   checkout needs its build run before the pages load. The command is `bun run devices:cloud
   --only bsgalaxys24-chrome --plan bench -- --only bench-s1-null3d-webgl2-1 --allow-no-webgpu`,
   once with `--switches weighted=on` and once with `--switches weighted=on&moments=on`.
2. The steps at the far panes' edges, if the owner wants them gone: a fit of three atoms takes more
   than half of them away, and it needs a store of 32-bit floats where the surfaces sit close
   together. That store costs twice the moment traffic a frame and needs a device feature that is
   not on every GPU.

## Addendum: the moment layer's frame group follows a new light table array

The camera's frame group holds the shared array of the reflection probes' maps and the light tables' layers. The moment layer draws with a frame group of its own. It has the same entries without the light probe grid and the copy of the opaque color, beside the moment store.

The GPU-driven builder made that group again only when the graph's textures changed or its store changed. A light image that widens the shared array moves it to another texture. The moment group stayed on the old array, which the next frame destroyed. A blended surface that drew in the moment layer then reported E1404: a bound texture that the frame destroyed no longer exists.

The GPU-driven builder now makes the moment frame group again wherever it makes the camera's frame group again. A new array thus reaches it in the same frame. The test `a_light_image_makes_the_array_again_and_the_frame_groups_bind_it` in `crates/null3d-render/tests/lights.rs` turns moment transparency on and holds the moment frame group to the new array. It fails when the remake is left out.
