# D-21: The effect chain: bloom's method, effects on the 8-bit path, and where ambient occlusion applies

Status: decided and built. Bloom draws a mip chain, the only bloom in the core ([D-53](D-53-technique-defaults.md) ruling 1, after prototype P2). Low's base of 64 is the owner's decision, with the Pixel 11 as a known exception to the rule on bloom's GPU time. On the 8-bit path, turning bloom on moves the engine to HDR color with FXAA. Ambient occlusion darkens the ambient light in the opaque pass. Its prepass takes 1.6% of the owner's iPad's GPU time, under the rule's 10%. Tasks: M2-F1, M2-F2, M2-F7.

Summary: Bloom draws a mip chain with bases of 64 on Low and 512 elsewhere, and misses its cost rule only on the Pixel 11. Its first step reads every pixel once, so a small light glows the same wherever it lies and does not blink as it moves. The step also holds back small lights far above white, so a sun's or a moon's disc glows round instead of as a white block. Wide bright areas keep their light. The final pass reads Low's coarse base with a B-spline, where the glow is rounded. On the 8-bit path, turning bloom on moves the engine to HDR color with FXAA. Ambient occlusion runs `GTAOPass`'s steps at half size on the ambient light alone, within 0.04% of its pixels at 46% of its GPU time.

## Question

1. How does bloom spread light: the chain of mip levels that most engines draw, or the steps of three.js's `UnrealBloomPass`? With the chain, which base size does each preset take, and in which format? Which side of the canvas sets the size, and how do ports keep their look?
2. Bloom needs the scene's HDR color. On the 8-bit path, the scene shaders tone map their own output. What happens there? The path serves WebGPU's compatibility mode with MSAA, and WebGL2 devices whose float targets fail.
3. Where does ambient occlusion apply (M2-F2)?

## Rule

- Every effect draws on every tier, or the docs name the tier where it is off.
- Bloom uses the best technique as its default ([D-52](D-52-intent-parity.md) part 2). A port maps `UnrealBloomPass`'s, the `bloom()` node's and pmndrs `BloomEffect`'s settings onto it. A sanity comparison with three.js checks that the glow falls in the same places with about the same light; the images keep null3D's own references.
- Bloom adds as little memory traffic as it can. A new render scale and the governor's step make no GPU object.
- On the phones that run a preset, its bloom costs no more GPU time than `UnrealBloomPass`'s steps on the same phone. That holds at render scale 1 and at the preset's lowest scale.
- The glow keeps its size as a share of the screen at any pixel ratio, render scale, base size and orientation.
- By the owner's answer, where a GPU's mode has no HDR target, bloom and AO may move it to HDR color with FXAA.
- Ambient occlusion draws on every tier, with the best image that its cost allows. Its placement costs at most a set share of the GPU time on the presets that turn it on. [D-52](D-52-intent-parity.md) asks a looser sanity comparison of an improved technique. With `GTAOPass`, it checks that the shade falls in the same places and is of the same size.

## Data

### Bloom's method

| Measure | Mip chain (built) | `UnrealBloomPass`'s steps |
| --- | --- | --- |
| Passes before the final pass | 15 with the default weights: 8 steps down and 7 up. 11 at a base of 128, and 9 at Low's base of 64 | 11: the bright pass, then a blur across and a blur down for each of 5 levels |
| Texture reads per pixel of the canvas, over all passes | 9.1 at 1600 x 900, 8.7 at 1920 x 1080, 7.1 at 2560 x 1440 and 2.9 at 3840 x 2160, all with a base of 512; 5.2 on a phone's 540 x 932 at Low's 64 | About 10.8 at any size: 5.5 in the blurs, 0.25 in the bright pass, and 5 in the final pass |
| Reads in the final pass | 1 | 5, one per level |
| Glow's size | A share of the canvas's shorter side, the same at any pixel ratio, render scale, base and orientation | A number of pixels, so it shrinks as the pixel ratio grows and grows at a lower render scale |
| Glow's measures across sizes (P2, bloom scene, strong) | Mean distance 0.437 of the height at 640 x 360, at 1280 x 720 and at render scale 0.5 | 0.467, 0.413 and 0.466 |
| Glow of a lamp of one pixel, by where it lies | Within 2.4% of its mean | Not measured |
| Memory | About 5 MB at a base of 512, whatever the canvas's size; 0.3 MB at 128 on a phone | 0.66 of the scene color's pixels, in its format |

The counts come from `texels_per_pixel` in `crates/null3d-render/src/bloom.rs`. Every engine that the technique review read draws a mip chain, apart from three.js and Babylon.js ([D-53](D-53-technique-defaults.md)).

### The prototype's device timings

Prototype P2 drew the chain beside `UnrealBloomPass`'s steps (branch `proto/p2-bloom`). Its `bloom-p2` plan ran on BrowserStack Automate, runs `20261004-192853-bloom-p2` and `20261004-194005-bloom-p2`. Each figure is the GPU time with bloom on less the time with it off, the median of three rounds, on WebGPU. WebGL2 has no GPU timer on these phones. The prototype sized its base on the canvas's height, with 8 levels, so each row has 15 passes.

| Bloom | Galaxy S25 (Adreno) | Pixel 9 (Mali) | Pixel 11 (PowerVR) |
| --- | --- | --- | --- |
| `UnrealBloomPass`'s steps, scale 1 | 1.41 ms | 1.11 ms | 3.21 ms |
| `UnrealBloomPass`'s steps, scale 0.5 | 1.18 ms | 0.92 ms | 2.95 ms |
| Chain, 512 rows, scale 1 | 1.47 ms | 0.98 ms | 4.19 ms |
| Chain, 512 rows, scale 0.5 | 1.57 ms | 1.64 ms | 4.00 ms |
| Chain, 384 rows, scale 1 | 1.38 ms | 0.85 ms | 4.39 ms |
| Chain, 256 rows, scale 1 | 1.31 ms | 0.79 ms | 4.06 ms |

On the S25 the page drew a window of 360 x 621 CSS pixels at a pixel ratio of 3. On the Pixels it drew 411 x 753 at 2.625. At Low's cap of 1.5 the canvases are 540 x 932 and 617 x 1130, in portrait. So the 512-row base held 236 x 512 texels. That is nearly the scene's own size at scale 1, and more than the scene at scale 0.5. three.js's steps' work follows the render scale, and the chain's does not, so the 512-row chain cost more at scale 0.5. The S25's display ran at 30 Hz through these runs, so its rounds were slower and noisier.

The iPad ran the built chain, not prototype P2's plan ([The final chain on the owner's iPad](#the-final-chain-on-the-owners-ipad)).

### Why the Pixel 11 costs more

The cost on PowerVR does not follow the texels. The prototype's 512, 384 and 256-row chains read texels in a ratio of about 4 : 2.3 : 1. Yet they cost 4.19, 4.39 and 4.06 ms, all with 15 passes. three.js's steps, with 11 passes and more reads, cost 3.21 ms. Both fit a cost of 0.27 to 0.29 ms per render pass. A tile GPU finishes each pass before the next pass, which reads it, can start. Adreno and Mali show no such cost per pass: their chain times fall as the base shrinks.

Passes alone do not explain it, though. On the built chain, each halving of the base removes one level and two passes. Between bases of 256 and 64 it saves about 0.3 ms per pass. But the chain's 11 passes at a base of 128 cost about 1.1 ms more than three.js's 11 passes. So each of the chain's passes costs more on this GPU. Two causes are likely, and no run has measured them. One is the levels' `rgba16float` format. The other is each step up blending into its level, so a tile GPU must load the level's earlier contents.

The timings in this section and the next are of a first step with 13 taps. The first step that reads every pixel adds reads, not passes ([The first step](#the-first-step)). No device has timed it.

The engine cannot tell PowerVR apart (hard rule 14), so the preset and the governor set the passes.

### The base for each preset

The rule: the base is about half the render's shorter side at the preset's lowest render scale, on the devices that run the preset. A larger base adds cost and no detail that the scene has.

| Preset | Devices | Shorter side of the canvas | Lowest render scale | Half of it at that scale | Base |
| --- | --- | --- | --- | --- | --- |
| Low | Phones, at a pixel ratio of 1.5 | 540 to 620 | 0.5 | 135 to 155 | 64, by the owner's decision; the rule gives 128 |
| Medium | Tablets, at 2 | The iPad's 1668 | 0.6 | 500 | 512 |
| High | Desktops, at 2 | 1080 to 1440 | 0.75 | 405 to 540 | 512 |
| Ultra | Desktops | 1080 and up | 1 | 540 and up | 512 |

Low takes 64 for its cost on the phones ([Low's base and the Pixel 11](#lows-base-and-the-pixel-11)). The base never takes more than half the shorter side of the image that the frame draws, whatever the preset, so a small canvas drops its finest levels too.

### The built chain on the phones

The `bloom-sizes` plan timed the built chain at commit f854dd72d of main. `UnrealBloomPass`'s steps ran on the same phones in the same sittings. They came from the prototype's branch (`proto/p2-bloom`, its `bloom-p2` plan's `unreal` items). So both sides share a sitting, a browser and a phone's heat. Each figure is bloom's GPU time per frame, on less off, on WebGPU. Every phone ran Chrome 152 on BrowserStack Automate. Two figures in a cell come from two rounds of the same page.

| Bloom, render scale 1 / 0.5 | Galaxy S25 (Adreno 830) | Pixel 9 (Mali-G715) | Pixel 11 (PowerVR C-Series) |
| --- | --- | --- | --- |
| `UnrealBloomPass`'s steps, 11 passes | 1.44 / 1.11 ms | 1.64 / 0.98 ms | 2.88, 2.75 / 2.75, 2.75 ms |
| Chain, base 512, 15 passes | | | 4.39 / 4.46 ms |
| Chain, base 256, 13 passes | | | 4.52 / 4.52 ms |
| Chain, base 128, 11 passes | 1.25 / 1.25 ms | 0.79 / 1.05 ms | 3.93, 4.00 / 3.74, 3.74 ms |
| Chain, base 64 (Low), 9 passes | 0.98 / 1.05 ms | 0.72 / 0.85 ms | 3.28, 3.28 / 3.47, 3.47 ms |

The runs are `20261011-064442-bloom-sizes` and `20261011-065957-bloom-sizes` (Pixel 11), `20261011-070545-bloom-sizes` (S25 at 128, Pixel 9) and `20261011-071143-bloom-sizes` (S25 at 64). The runs of three.js's steps are `20261011-065037-bloom-p2` and `20261011-070326-bloom-p2` (Pixel 11) and `20261011-071313-bloom-p2` (S25, Pixel 9). The S25's screen ran at 30 Hz, so only its GPU times count. Chrome's timer on these phones counts in steps of about 0.066 ms.

What the figures show:

- A base of 64 costs less than three.js's steps at both scales on the S25 and the Pixel 9.
- A base of 128 costs less than three.js's steps at render scale 1 on those two phones. At scale 0.5 it costs 0.14 and 0.07 ms more, one or two steps of the timer. three.js's steps' work follows the scale, and the chain's does not.
- On the Pixel 11, a base of 64 costs 0.4 to 0.7 ms more than three.js's steps. A base of 128 costs 1.0 to 1.25 ms more. Runs that timed the two sides in different sittings, with Chrome 149, gave 0.6 to 0.85 ms more at 128.
- No base that the setting allows (64 and up) meets the rule on the Pixel 11. Even the 9 passes of 64 cost more there than three.js's 11.

The `bloom` plan draws each phone's own preset. At a base of 128, every WebGL2 page held the screen's rate with bloom on and off (runs `20261005-011315-bloom` and `20261005-011736-bloom`). WebGL2 has no GPU timer on these phones.

The look of a base of 64 against 128 was checked in Chrome on a Mac with WebGPU. It drew at Low, on canvases of 540 x 932 and 932 x 540. The glow keeps its size. The mean distance of its light from the bright shapes moved by at most 0.002 of the shorter side. So did the distances that hold half and 90% of it. The glow holds 1 to 3% less light, and its core around each shape is a little softer. Between the two bases, pixels differ by up to 30 of 255 levels, on at most 0.92% of the pixels. That is the soft test bloom on the landscape canvas.

The governor's bloom step halves the base only above the smallest base, 64. So Low has no bloom step. Its cheapest bloom is the same as with a base of 128, since the governor's step takes 128 down to 64.

### Low's base and the Pixel 11

A base of 64 keeps the look, but it does not meet the rule on the Pixel 11. So the owner decided that Low's base is 64, with the Pixel 11 as a known exception to the rule. On PowerVR C-Series GPUs, Low's bloom costs more GPU time than `UnrealBloomPass`'s steps: 0.4 to 0.7 ms more per frame. A base of 64 costs less than 128 on all three phones. It brings the S25 and the Pixel 9 within the rule at both scales.

### The final chain on the owner's iPad

The owner's iPad Pro 11 (2018, A12X, Safari 26.6.2) ran the `bloom-sizes` and `bloom` plans over the local network, on main at f854dd72d. The runs are `20261011-080443-bloom-sizes` and `20261011-081014-bloom`. Every page passed: 8 of 8 and 4 of 4. The iPad was on its charger, with Limit Frame Rate on, and the screen held 59 Hz before every page. The page drew a window of 1194 x 722 CSS pixels at a pixel ratio of 2. Each figure is the GPU time on WebGPU with bloom off and on, at render scale 1 / 0.5.

| Base on the shorter side, passes | Off, scale 1 | On, scale 1 | Off, scale 0.5 | On, scale 0.5 |
| --- | --- | --- | --- | --- |
| 512, 15: Medium's base | 7.11 ms | 6.41 ms | 7.17 ms | 7.30 ms |
| 256, 13 | 6.66 ms | 6.89 ms | 7.55 ms | 7.78 ms |
| 128, 11 | 5.86 ms | 7.22 ms | 6.93 ms | 7.96 ms |
| 64, 9 | 6.31 ms | 7.37 ms | 7.23 ms | 7.30 ms |

The `bloom` plan drew the iPad's own preset, Medium, with a base of 512. On WebGPU bloom took 6.81 ms off and 6.78 ms on at scale 1, and 7.45 and 7.21 ms at 0.5. WebGL2 has no GPU timer in Safari. Its frames held 15.6 ms, the screen's rate, with bloom off and on at both scales. Bloom raised the drawing thread's CPU time from 0.58 to 1.36 ms at scale 1, and from 0.66 to 1.02 ms at 0.5.

What the figures show:

- Bloom's cost lies inside the iPad's noise. The differences run from 0.70 ms less to 1.37 ms more, with no order by base. The times with bloom off alone range from 5.86 to 7.55 ms.
- The GPU time does not fall at render scale 0.5, with bloom off or on. So most of the iPad's GPU time in this scene does not follow the pixels.
- Every page held the screen's rate on both paths, with bloom off and on. Frames came every 15.4 to 15.6 ms.
- Medium's base of 512 costs nothing that the iPad's timer can show. The run gives no reason to change it.

### Keeping the glow's size

The weights stand for ten reference levels, from 512 texels on the shorter side down to 1. The glow's size is set by the widest of them, as a share of the screen. The levels that a frame draws often have other sizes: at 900 rows the base has 450 texels, and a render scale of 0.75 at 1080 rows gives it 405.

So each reference level's weight goes to the two drawn levels around its size. It is split by the squares of their widths, so the squared width of the whole glow stays. A reference level finer than the base folds into the base. With sizes in halves of the base and no split, the glow at 900 rows is 14% wider than at 1080. With the split, a unit test holds its width within 0.1% at eight heights from 300 to 2160.

A level's texels are exactly twice as wide as those of the level above it. Where they do not fit the image, the last ones reach past its edge. A read of a level turns back at that edge, as in a mirror. Levels that round to whole texels across the image instead change their width in jumps: a base that shrinks from 385 rows to 384 takes the widest level from 4 texels to 3. In the engine, one such step of the render scale moved a lamp's light by 4 points between near and far.

The mirror matters for a light near the right or the bottom edge. Without it, a last texel that hangs over the edge joins or leaves a level in one step of the scale, and brings light of its own. In the walk of the render scale below, one such step moved the light of a lamp at the right edge by 27%, and of one in the bottom right corner by 73%. With the mirror the largest steps are 3.6% and 7.6%. At 720, 800 and 900 rows, a lamp glows the same in all four corners within 1.6%. Without the mirror the strongest corner glowed 1.1 to 1.7 times the weakest.

A custom effect that reads a level takes it by the same split, from the two drawn levels around the reference level that it names. Its glow keeps its width on the screen at every scale, and its reads stop inside the picture. As the render scale goes from 1 to 0.5, the share of the third level's glow close to a lamp stays from 0.188 to 0.204, and its light within 3%. An effect that reads the drawn level alone gets 0.200 at the full scale and 0.116 at half.

The governor's step uses the same rule: it halves the base, and the split follows. Every level draws into a corner of half its target, and the passes of the last level do not run. A lower render scale works the same way. The targets keep their size, the drawn corner shrinks where half the drawn image has fewer rows than the base, and only numbers in the uniform block change. So neither makes a GPU object. A new `bloomSize` makes the targets again, as a new shadow map size does.

The adaptive render scale moves in small steps while a scene runs, so no step may show. A unit test walks 750 scales on six canvases, and no step moves the glow's width by 1%. `tests/image/bloom-steady.spec.ts` walks a live engine at 1080 rows through 101 scales from 1 to 0.5, a frame for each. On a Mac no step changes the glow's light by more than 1.0%, or its share within any distance by more than 0.4 points, and over the whole walk the light falls slowly by 4.5% in the middle and 5.6% in the corner. On SwiftShader the filtering rounds the half-float levels a little differently: its largest step is 2.1%, its share 0.34 points, and the whole walk falls 5.4% in the middle. The test allows 5% a step (8% at the edge), 1 point of share (3 at the edge), and 6% over the walk in the middle (10% at the edge). The walk makes no texture. While the adaptive scale may drop, the target of the pass that enlarges the picture is always there, so a change from the full scale makes none either. A sketch that fixes the scale by hand gets that target when its scale first leaves 1.

### The shorter side, not the height

Bevy and Filament size the base on the height. On a portrait phone that makes the glow twice as wide, as a share of the width, as on a landscape screen. Turning the phone would change it. three.js's glow spans pixels, the same in both orientations. Sizing on the shorter side keeps the glow the same when the phone turns, and keeps a port's mapping valid in both orientations. On a portrait phone, a base of 128 on the shorter side takes 128 x 221 texels. On the height it would take 74 x 128 for the same detail.

### Ten levels

With 8 levels, the widest spreads light over about a quarter of the shorter side. three.js's widest Gaussian spans about 256 pixels at any canvas size. So on a canvas of 360 pixels the mapped chain could not reach it. The fit's largest gap was 3.4% for the soft test bloom and 8.4% for the strong one. The gap is the largest difference in the share of light within any distance of a bright line. With levels of 2 and 1 texel added, it is 1.0% and 0.4%. A frame draws only the levels up to the last one with a weight. The default gives the two extra levels none, so they cost nothing there.

### The levels' format

On a Mac's GPU WebGPU draws the scene in `rg11b10ufloat`, with 6 bits of precision in red and green and 5 in blue. WebGL2 draws it in `rgba16float`. Each level is written twice in a row of dependent steps, and the rounding of those writes adds up. So levels in the scene color's format, as `UnrealBloomPass`'s steps keep them, draw differently on the two paths.

| Strong test bloom, 640 x 360, WebGL2 against WebGPU | Levels in the scene color's format | Levels in `rgba16float` (built) |
| --- | --- | --- |
| Mean difference in red, green and blue, in steps of 255 | +3.8, +4.1, +7.1 | -0.07, +0.24, +0.11 |
| Pixels that differ by more than 8 steps | 29% | 0.005% |
| Largest difference | 22 | 19, on a shape's edge |

`UnrealBloomPass`'s steps' references differ by 0.005% too. So the small format loses light, most in blue, and 16-bit levels avoid it. On a Mac they cost 0.07 to 0.13 ms more: one or two steps of the GPU timer. This likely explains the prototype's WebGL2 difference of up to 7 of 255 as well.

### The first step

The first step takes the scene color down to the base. It decides whether a small light glows the same as it moves.

A filter of 13 taps, laid out for a step of one half, skips pixels where the step is larger: 3.5 times at 900 rows with a base of 256, and 2.1 times at 1080 with 512. A lamp of one pixel that falls between the taps gives no glow, and one under a tap gives too much. Far lamps and the glitter on water then blink as the camera moves. The same gaps draw a square around the noon sun. A Karis average, which weighs a group of taps by its brightness, does not help, because no weight brings back a pixel that no tap reads.

So the first step reads every pixel once, under a tent that reaches one base texel to each side. The tents of neighboring texels add up to one everywhere. Where a base texel spans 4 pixels or more, the reads are blocks of 2 x 2 pixels, one bilinear read each, which costs a quarter.

`tests/image/bloom-steady.spec.ts` draws 36 lamps of one pixel, 20 times white, each at its own place between the texels. The figures are the weakest and the strongest glow as a share of the mean. The figures are of WebGPU. Compatibility mode and WebGL2 agree within 0.005.

| Rows, base | 13 taps with a Karis average | Every pixel (built) |
| --- | --- | --- |
| 900, 512 | 0.012 to 2.079 | 0.998 to 1.001 |
| 1080, 512 | 0.208 to 1.395 | 0.977 to 1.008 |
| 1440, 512 | 0.049 to 1.926 | 0.976 to 1.013 |
| 2160, 512 | 0.094 to 4.140 | 0.984 to 1.008 |
| 540, Low's 64 | 0.004 to 10.70 | 0.991 to 1.011 |
| 1080, Low's 64 | 0.014 to 23.64 | 0.998 to 1.003 |

The reads per pixel of the canvas, over all passes, by `texels_per_pixel`:

| Canvas, base | 13 taps with a Karis average | Every pixel (built) |
| --- | --- | --- |
| 1600 x 900, 512 | 3.4 | 9.1 |
| 1920 x 1080, 512 | 7.6 | 8.7 |
| 2560 x 1440, 512 | 4.7 | 7.1 |
| 3840 x 2160, 512 | 2.7 | 2.9 |
| 540 x 932, Low's 64 | 4.4 | 5.2 |

The old base was a power of two, 256 at 900 rows. The built one has 450 texels there, so below 1024 rows the chain draws one level and two passes more than the old one did: 15 instead of 13. All stay under the 10.8 of `UnrealBloomPass`'s steps. The GPU time is not measured: it needs a quiet machine and the phones.

### Holding back very bright light

The physical sky draws the moon's disc as its light over its solid angle, about 6.4e-5 steradians. At a night exposure the disc is thousands of times brighter than white, over about 85 pixels at 1080 rows. The sun's disc reaches the HDR limit of 65,472. With all that light in the chain, every level stays far past white. The tone curve then clips the tent of each coarse texel to a flat, hard-edged square of white.

A ceiling on each pixel's light cures the white square, but not the shape of a small sun's glow. A pixel that the disc covers by a hundredth is then as bright as one inside it, so the disc's stepped outline shows in the glow.

So the first step bends the light instead, in its own hue. It takes the brightest channel over the larger of white and the threshold's upper edge, both in exposed color. Above 1 it scales the light by that ratio to the power -0.08, and above 50 by a further power of -0.8. So a lamp at 10 times white keeps 83% of its light, and past the bend ten times more light gives 1.3 times the glow. The bend follows the threshold, so a high threshold never cuts off its own brightest lights.

It takes the brightest channel because luminance weighs blue at 0.07. A bend on luminance would let a pure blue light keep 14 times as much in its blue channel.

That hold is for small lights. A light that covers a few reads can reach each texel with more or less of them as it moves, and the strongest reads then decide the glow. A wide bright area, such as the sky around the sun behind thin cloud, has no such fault: its mean does not depend on where the grid falls. Held back like a lamp, it would keep 62% of its light at 60 times white.

So the first step also measures how even the reads of each base texel are: the square of their mean brightness over the mean of its square. The measure is 1 for even reads, and on black it is the share of the reads that a light covers. Up to 0.1 the hold acts in full. From there to 0.9 the step goes smoothly to the light itself. An even area gives at most the light of 64 times the threshold's upper edge or white, or what the hold leaves of it where that is more. The measure needs no more texture reads.

The ceiling matters for a small lamp far past white. The texels inside it are even and those on its rim are not, so a high ceiling makes its glow uneven as the lamp moves over the grid. In a model of a lamp 1,000 times white, 0.8 pixels in radius and with four samples per pixel, the glow lies from 0.63 to 1.37 times its mean at a ceiling of 128, and from 0.75 to 1.31 at 64. With the hold alone it lies from 0.79 to 1.29. The price is that a wide area brighter than 64 times white glows up to half as much as at 128.

The change is this wide because an evenness moves too: a lower render scale lays coarser texels over the same lamp. With a change from 0.5 to 1, a lone soft lamp 60 times white lost 7.4% of its light as the scale went from 1 to 0.5. With 0.1 to 0.9 it loses 4.5%, and the figures below are better as well.

| Light, at 1024 or 1080 rows | Glow |
| --- | --- |
| A disc 60 times white, against its glow with no hold | 70% at a radius of 1 pixel, 88% at 2.3, 93% at 5, 97% from 10 to 30 and 98% at 40. It never falls as the disc grows |
| A patch 40 pixels wide with a fine texture, up to 60 times white, at 36 places | Within 0.9% of its mean |
| The same patch, up to 100 times white | Within 5.9% of its mean. The ceiling limits each read by itself, so the glow follows how sharp the pixels draw the texture at each place |
| A lamp from 300 to 100,000 times white, 2.4 pixels in radius, for each pixel it lights | 0.978 to 1.025 of its mean |
| The same lamp, 1.2 pixels in radius | 0.935 to 1.054 |

The gentle power is there because the first step no longer loses light. Without it, a small lamp's glow would be stronger than the average glow of the 13 taps.

With 2 x 2 blocks, on Low and at 2160 rows, a lamp far past the bend and less than 2 pixels in radius still changes its glow as it moves. In a model with one sample per pixel it gives from 0.5 to 1.8 times its mean. A block's four pixels mix before the hold, so a block that such a lamp fills glows little more than one that it touches. A lamp 20 times white does not show it.

`tests/image/hdr-limit.spec.ts` guards the bend. Within 20 pixels of a sphere that gives off 100,000, at most 300 pixels may draw white. The glow at that distance must reach 85% of what the engine draws on a Mac: 48 of 255 on WebGPU and WebGL2, with four samples per pixel, and 39 in compatibility mode, with one. With one sample per pixel, a light smaller than a few pixels glows less, because the hold counts each pixel apart and fewer pixels hold the light.

### Low's smooth read

On Low the bend leaves a light-gray square around the moon. Low's base of 64 makes one texel about 17 pixels wide at 1080 rows, wider than the disc.

The disc's light gathers in a block of one to four base texels. The final pass's linear read spreads that block over a square with straight ramps for sides. The tone curve flattens its top.

Taking less light does not fix it. Only a limit near twice white softens the square, and that would dim Low's lanterns and neon.

So the final pass reads a coarse base with a cubic B-spline in four linear taps, as Unity's URP reads bloom in its high-quality filtering. It does so when the base has at most 128 texels on its short side and each of its rows spans more than 4 rows of the canvas. Low's base of 64 meets both on a canvas whose short side passes 256 pixels, in portrait or landscape. Any base of 128 texels or fewer would meet them too.

The canvas decides, not the render size. The square shows after the upscale, at the canvas's size, so Low keeps the read when dynamic resolution lowers the render scale. Every other base keeps the single linear read, so Medium, High and Ultra draw the same pixels.

The B-spline turns the block into a soft, rounded glow, and the disc stays sharp. The glow is not round: 9 to 30 pixels out, the axes read 15 to 25 of 255 above the diagonals. The hard edge is gone, though. Along the row through the disc the linear read fell by 56 levels within 3 pixels, and with the B-spline no 3-pixel step passes 25.

`hdr-limit-bloom-low` guards the read. It draws the HDR limit's sphere on Low at 640 x 360, where a base texel spans 5.6 pixels, more than the sphere. From 5 to 20 pixels from the sphere's center, the darkest channel may change by at most 60 of 255 between neighboring pixels. The B-spline read draws 35 there on a Mac's GPU, and the linear read 103 to 104, at the block's edge. The test also draws the scene at half the render scale, where the B-spline read draws 50 to 51 and the linear read 82.

The four taps cost little. On a phone's canvas of 540 x 932, Low's chain and final pass read 5.2 texels per pixel, against 2.2 with one linear read and about 10.8 for `UnrealBloomPass`'s steps. So Low's bloom still reads fewer texels than three.js's (`texels_per_pixel` in `crates/null3d-render/src/bloom.rs`). No phone has timed the four taps in this change.

`bench/run.ts --compare` timed S1 with bloom on Low, 5 rounds against the merge base on a MacBook Pro M5 Max. The GPU time per frame went from 2.758 to 2.796 ms, 0.8% more, with 0.3% noise. The passes after bloom, the final pass among them, took 0.03 ms of it. `bun run bench:gpu-check` times S4 and S6 without bloom, so it cannot see the read.

Ordinary bloom on Low keeps its light and size. The halo of a lit window loses its blocky corners and becomes rounded too. Below the scene's horizon, pixels change by 0.6 of 255 levels on average. 3.8% of them change by more than 8 levels.

### Mapping three.js's settings

The porting skill's `scripts/map-bloom.mjs` holds the mapping, after the prototype's. It runs each source's steps on one row of texels, the response to a bright line one pixel wide. It uses three.js's sizes, taps, weights and bilinear reads. It runs the chain's steps the same way, one response per level. Then it picks each level's share of the glow, by least squares on the light summed outward from the line. A small penalty on uneven shares smooths them, as long as the fit's gap grows by at most half a point. Levels at the wide end with under 1% of the light drop, to save their passes. The source's total weight becomes the intensity: about 8.8 x `strength` for `UnrealBloomPass`.

| Source, at the canvas's shorter side | Largest gap | Half the light within, chain / source | 90% within, chain / source |
| --- | --- | --- | --- |
| `UnrealBloomPass` soft, 360 | 1.0% | 12 / 12 px | 127 / 136 px |
| `UnrealBloomPass` strong, 360 | 0.6% | 34 / 35 px | 239 / 240 px |
| `UnrealBloomPass` soft, 1080 | 0.8% | 12 / 12 px | 136 / 136 px |
| `UnrealBloomPass` strong, 1080 | 0.6% | 35 / 35 px | 238 / 241 px |
| pmndrs `BloomEffect` defaults, 1080 | 1.4% | 19 / 19 px | 326 / 337 px |

Soft is a strength of 0.5, a radius of 0.2 and a threshold of 1; strong 1, 0.8 and 0.8. The smoothed and the plain fits drew the same images. In the test scene they differ by at most 5 of 255, and both lie equally close to three.js. The skill holds tables by radius at 1080, and the script fits any canvas size. The match holds at one canvas size, because three.js's glow spans pixels.

### The sanity comparison with three.js

`bun run parity -- --scene bloom-soft,bloom-strong --tier webgpu,compat,webgl2`, with the mapped settings at 640 x 360. Pixels that differ by three.js's rule, after the steadying of small bright lights (below):

| Test bloom | Mac WebGPU | Mac compat | Mac WebGL2 | SwiftShader WebGPU | SwiftShader compat | SwiftShader WebGL2 |
| --- | --- | --- | --- | --- | --- | --- |
| Soft | 4.691% | 4.691% | 4.672% | 4.742% | 4.742% | 4.760% |
| Strong | 24.830% | 24.830% | 24.831% | 24.913% | 24.913% | 24.931% |

The glow falls in the same places with about the same light. The pixels that differ lie around the bright shapes, where the hold keeps a small very bright light's glow from following its brightness alone, and at the frame's edges, where three.js's haze fades toward the corners and the chain mirrors the picture and keeps the light, as engines that clamp at an edge do. The hold and the evenness rule that spares wide bright areas (below) moved these shares from the earlier 0.014% for soft and 16.8 to 17.1% for strong, which were measured before that change. The mapping's weights still fit the chain's linear response to a bright line, and a light's brightness changes the hold slightly; that is the look the steadying chose.

The chain keeps its edge light by design. Each step up blends the level below into its own level by a mix, and the mixes come from weights that sum to 1. So the steps up keep the glow's light: what the wide levels spread toward the edges stays in the frame. Fading it as three.js does would need a three.js-look step in the core, which [D-52](D-52-intent-parity.md) part 3 rules out. A port that wants less haze lowers `strength` or `radius` before the mapping, or the chain's `intensity` or its widest `weights`.

The owner accepted the strong bloom's look beside three.js's before the steadying, and that change extends the same sanity comparison to the soft one. Both parity scenes therefore take limits of their own (`BLOOM_SOFT_MAX_DIFFERENT_PERCENT` 5.5 and `BLOOM_STRONG_MAX_DIFFERENT_PERCENT` 28 in `bench/lib/parity.ts`), against the figures above. Both keep null3D's own references, and the parity scenes check that the glow falls in the same places with about the same light.

### Bloom's cost on a Mac

These timings are of the first step with 13 taps too. The bloom page of the effect cost test ran in Chrome on a MacBook Pro M5 Max. It drew with WebGPU at 1920 x 1080 CSS pixels, a pixel ratio of 1 and the governor off. Each figure is bloom's GPU time, on less off, the median of three rounds, in two runs. The timer counts in steps of about 0.066 ms, and other helpers used a Mac.

| Base | Scale 1 | Scale 0.5 |
| --- | --- | --- |
| 512, the preset's | 0.79, 0.85 ms | 0.79, 0.79 ms |
| 256 | 0.72, 0.72 ms | 0.59, 0.59 ms |
| 128 | 0.66, 0.66 ms | 0.52, 0.52 ms |
| 64 | 0.59, 0.46 ms | 0.52, 0.46 ms |
| 512, levels in `rg11b10ufloat` | 1.38 (one slow round), 0.72 ms | 0.66, 0.72 ms |

The prototype measured `UnrealBloomPass`'s steps on the same Mac at about 0.6 to 0.7 ms, from 1.11 ms of GPU time with bloom on. WebGL2 has no GPU timer in Chrome.

### Allocation

`bun run bench:allocation --bloom` turns bloom on in S1 and changes its intensity every frame. So the core writes the chain's settings again in each frame. WebGL2 passes within every budget. On WebGPU the replay allocates 1,036 bytes per frame against 207 without bloom. The browser returns a render pass encoder for each of bloom's 15 passes, about 56 bytes each. The check gives `--bloom` a budget of 64 bytes for each of those passes. Nothing else allocates.

### The 8-bit path

| Measure | Bloom off on the 8-bit path | Move to HDR color with FXAA when bloom turns on (built) |
| --- | --- | --- |
| Bloom in compatibility mode with MSAA | None | Draws. The image matches the image of bloom turned on in the setup, pixel for pixel, on every tier |
| Frames until bloom's pipelines are built, live, on a Mac in Chrome | | 2 frames, 66 ms, in compatibility mode. 3 frames, 46 to 48 ms, on core WebGPU and WebGL2, where no switch happens |
| The 99th percentile of frame intervals across the move, live | | 21.0 ms in compatibility mode, against 16.7 ms before the move. 16.7 ms on core WebGPU and WebGL2 |
| GPU objects made by the move | | 27 in compatibility mode: bloom's textures, bind groups, buffer and sampler, the scene targets again and the new pipelines. 25 to 27 on the other tiers |
| GPU objects made in the half second after the move | | 0 on every tier |
| Target memory per pixel of the canvas, scene and bloom | 32 bytes: MSAA's 4 samples of 8-bit color and of 32-bit depth | 12 bytes in `rgba16float`: 8 of color and 4 of depth. 8 bytes in `rg11b10ufloat` where the device can draw it. Bloom's levels add about 5 MB at a base of 512, whatever the canvas's size |

The live figures come from `tests/image/bloom-switch.spec.ts`, which logs them; that run drew `UnrealBloomPass`'s steps. The memory figures are computed.

A WebGL2 device whose RGBA16F targets fail has no HDR target in any mode, so bloom cannot draw there. The `bloom-8-bit` image test stands in for such a device with the page's switch that turns HDR off. It draws the scene without bloom, within the 8-bit path's usual edge differences: 0.05% of the pixels on a Mac and on SwiftShader. No device in the engine's tests lacks the targets (T-11).

### Ambient occlusion

Where it applies. The plan's design reads the depth before the opaque pass, so the opaque pass multiplies only its ambient light by the occlusion. three.js's `GTAOPass` runs after the scene and multiplies the whole image, direct light included. The two give the same image where ambient light alone lights a surface. The engine's parity scene (`bench/scenes/ao.ts`) has ambient light alone, so the images compare like with like.

The occlusion is ready before the opaque pass only if the depth is. So the depth prepass runs while ambient occlusion is on, also on presets that leave the prepass off. Applying it after shading would need no prepass. The extra cost of this placement is therefore the prepass's.

| Measure | Applied to ambient light (built) | Applied after shading, as `GTAOPass` |
| --- | --- | --- |
| What darkens | The ambient light and light maps | The whole image, direct light and highlights included |
| Needs the depth prepass | Yes | No: it reads the opaque pass's depth |
| Draws on the 8-bit path | Yes: the opaque pass applies it, so it needs no HDR color | Only through the final pass, which the 8-bit path with MSAA does not run |
| GPU time on a Mac, WebGPU, 3,024 x 1,518, render scale 1 | 2.42 ms more than without it | About 2.42 ms less the prepass's cost: the steps are the same |
| The prepass's share of it in the parity scene | Close to 0: with the prepass on in both halves, ambient occlusion still adds 2.42 ms | |

The figures are medians of 4 to 5 runs of the `ao` plan in Chrome 154 on a MacBook Pro M5 Max. The runs are `20261004-030442-ao` to `20261004-031836-ao`. Each page plays 2 s with ambient occlusion off and 2 s with it on, three times each, with the governor off. At render scale 0.5 ambient occlusion adds 1.18 ms, and its passes alone about 1.0 ms. Chrome's GPU timer counts in steps of about 0.07 ms. Other helpers used a Mac during the runs, so single runs differed by up to 0.7 ms. WebGL2 has no GPU timer in Chrome; its frames kept the display's 120 Hz with ambient occlusion on.

The prepass's own cost grows with the scene's vertices: in S2 it made the GPU time per frame 0.12 ms longer on a Mac (D-43). The iPad's figures, which the rule asks for, follow.

The owner's iPad Pro 11 (2018, A12X, Safari 26.6.2) ran the `ao` plan over the local network, on main at f854dd72d (run `20261011-081430-ao`). Every page passed: 9 of 9. The iPad was on its charger, with Limit Frame Rate on, and the screen held 59 Hz before every page. The page drew a window of 1194 x 722 CSS pixels at a pixel ratio of 2. Each figure is the GPU time on WebGPU with ambient occlusion off and on, and the frame interval off and on.

| Render scale | Prepass | GPU time, off / on | Added | Frame interval, off / on |
| --- | --- | --- | --- | --- |
| 1 | Only with ambient occlusion | 6.84 / 12.13 ms | 5.29 ms | 15.5 / 18.4 ms |
| 1 | On in both halves | 6.97 / 12.07 ms | 5.10 ms | 15.5 / 18.4 ms |
| 0.5 | Only with ambient occlusion | 7.10 / 7.95 ms | 0.85 ms | 15.5 / 15.2 ms |
| 0.5 | On in both halves | 7.02 / 8.59 ms | 1.57 ms | 15.4 / 15.2 ms |

WebGL2 has no GPU timer in Safari. At render scale 1 its frames came every 15.6 ms without ambient occlusion. With it they came every 30.5 ms, half the screen's rate, with the prepass off or on. At 0.5 they held the screen's rate, at 15.8 ms. The drawing thread's CPU time rose from 0.70 ms to 0.98 to 1.14 ms. three.js's `GTAOPass` page times its frames by reading pixels back, so its figures do not compare with these. Its frames took 8.3 ms without `GTAOPass` and 26.7 ms with it.

What the figures show:

- The prepass's share, the first row's added time less the second's, is 0.19 ms at scale 1. That is 1.6% of the 12.13 ms GPU frame with ambient occlusion on, under the rule's 10%. At scale 0.5 the two rows differ by 0.72 ms the other way, inside the iPad's noise.
- Ambient occlusion's own passes cost about 5.1 ms at scale 1 and about 1 ms at 0.5. At scale 1 that is too much for this iPad: WebGPU's frames missed the screen's rate, and WebGL2's fell to half of it. At 0.5 both paths held the screen's rate.
- The iPad's preset, Medium, sets `aoScale` to 0, so it draws no ambient occlusion even when a sketch turns it on. These figures support that.

Against three.js. The `ao` plan also draws `GTAOPass` with its defaults on the same scene and canvas (`bench/pages/threejs/ao-cost.html`). It added 4.38, 5.79 and 5.27 ms in three runs, by WebGL2's timer queries. null3D's added 2.42 ms in each, so it costs about 46% of three.js's.

How it is found. The steps follow `GTAOPass` at half the render size each way:

| Step | What it does | Target |
| --- | --- | --- |
| Depth | Copies the prepass's depth of the pixel under each texel. With MSAA, sample 0 | `r32float` |
| Horizon | three.js's GTAO: the normal rebuilt from the depth around the texel, then the horizons along 3 slices of 6 steps each side for 16 samples. The 5 x 5 magic square turns the slices from texel to texel | `rgba16float`: the occlusion and the normal |
| Denoise | three.js's Poisson denoise: 16 taps in 2 rings, weighted by occlusion, distance from the texel's plane and normal | `rgba16float`: the occlusion and the depth |

The upsample has no pass of its own. The opaque pass reads the four half-size texels around each pixel, weighted by how near their depth lies to its own, within 3%. Where none lies near, as on a thin edge, the nearest one in depth gives the occlusion. So no full-size occlusion target is written or read: each shaded pixel adds four texture reads and their weights. Its cost is inside the figures above, which time ambient occlusion as a whole. No run has timed it apart. Blended materials draw over surfaces that the occlusion saw, so they take none. Masked surfaces and fading levels of detail, which the prepass leaves out, take none where no texel lies near their depth ([D-135](D-135-contact-shadows.md#masked-surfaces-and-the-screen-texture)).

| Parity with `GTAOPass`, pixels that differ by three.js's rule | WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| `GTAOPass`'s defaults (`ao-default`) | 0.036% | 0.036% | 0.040% |
| A wider search, gathered toward the surface, and darker (`ao-wide`) | 0.659% | 0.659% | 0.608% |

`bun run parity -- --scene ao-default,ao-wide --tier webgpu,compat,webgl2`, Chrome 154 on a Mac. Both sides draw without anti-aliasing, as the composer's targets have no MSAA. The defaults pass three.js's own limit of 0.1%. The wide search differs along the soft edges of the darkened areas. null3D rebuilds normals from the depth at half size, and three.js reads them from a normal pass at the whole size. The sanity comparison with three.js holds ambient occlusion to 1%. The `ao-*` image tests keep null3D's own references.

Each search sample keeps its own place on the screen and takes only the depth of the texel under it, as three.js does. A sample read at the center of the texel under it moves off the search's line on a flat floor. The floor then seems to hide itself, in grain and in bands.

Reading the depth on every tier. Compatibility mode refuses `textureLoad` on WebGPU's depth texture types (the proposal's restriction 16). It also refuses a depth texture with a non-comparison sampler (restriction 20) and copies of multisampled textures (restriction 12). No restriction covers a depth format bound as a plain float texture (`unfilterable-float`). A probe page read a depth target of 1 sample and of 4 samples that way, with `textureLoad`. It ran in Chrome 154 on a Mac's GPU and on SwiftShader, in core WebGPU and in compatibility mode. Each read the depth that the pass wrote. Safari 26.6.2 and Firefox 157 on a Mac passed the same 8 cases; both give a core adapter when asked for compatibility mode. So every WebGPU path binds the depth as unfilterable floats. Compatibility mode needs no copy and no move away from MSAA. WebGL2 has no multisampled textures. Its backend keeps a copy of one sample of a multisampled depth target that a shader reads. It blits into the copy at the end of each render pass that stores the depth.

Where it stays off. Its targets are float: one 32-bit float and two of four 16-bit floats. On WebGL2 they need `EXT_color_buffer_float`, so ambient occlusion draws where the device check's 32-bit float target passes. Elsewhere it stays off, and development builds warn once. It needs no HDR color, so the 8-bit path draws it.

Its preset rows. The quality setting `aoScale` sets its targets' share of the render size. It is half on High and Ultra, which desktops run, and 0, off, on Low and Medium. A sketch turns it on with `post.set({ ao })`, as three.js adds `GTAOPass`. On Low and Medium it draws only after `quality.set({ aoScale })`. The governor's last step halves the scale to a quarter while it draws. Creek and Island set a quarter in their own High scenes for issue #942, where the governor then turns occlusion off in one step; the preset and Ultra keep half. Contact shadows, capsule shadows and bounce light draw on the same grid, so they coarsen with occlusion at High in those scenes: Creek draws contact shadows and bounce light, and Island draws contact shadows and capsule shadows for people near the camera.

## Look

For very bright light, the options differ in look. With no hold, a sun's or a moon's disc sits in a flat square of white. With a ceiling, the glow is soft, but around a small sun it has corners. With the bend and the read of every pixel it is round. On Low the B-spline read turns the remaining square into a rounded glow.

The same views were drawn with the 13 taps and with every pixel, at 900 and 1440 rows: the noon sun, a harbor with lamps at night, moonlight and a golden evening on the sea, and lanterns by a creek at night. The pairs look alike in glow, glitter and lamps. The mean light of the settled pictures differs by at most 0.05 points in the harbor and on the moonlit sea, and by 0.1 points of 23.5% in the evening. These pictures came before the rule for even reads, when a lone soft lamp 60 times brighter than white glowed 18% less than with the 13 taps. With the rule it glows 6 to 7% more at 1080 rows and above, and 20% more at 900, where the 13 taps missed part of it.

## Decision

1. Bloom draws a mip chain, and it is the only bloom in the core. The first step down limits the scene color to 65,472 and keeps what passes the threshold and its soft knee. It reads every pixel, or every block of 2 x 2 where a base texel spans 4 pixels or more, under a tent. Later steps take the 13-tap filter. Each step up blends a 3 x 3 tent of the level below into its own level by a mix, through premultiplied blending. The final pass reads the base once, with a cubic B-spline in four taps on Low's coarse base, and mixes, adds or screens it in.
   - The first step holds back the light it keeps, in its own hue, by its brightest channel over the larger of white and the threshold's upper edge, in exposed color. The power is -0.08 above 1, and a further -0.8 above 50. Where a texel's reads are even, it takes their whole light instead, up to 64 or what the hold leaves, whichever is more.
   - Public settings: `intensity` (0.15), `threshold` (0), `knee` (0.1), `blend` (`'mix'`, energy-conserving), and `weights`, each of 10 reference levels' share of the glow. The default weights are the shares of Bevy's natural preset over 8 levels. A weight goes to the two drawn levels around its reference level's size. The mixes of the steps up come from those shares, so no extra uniform layout or binding is needed.
   - The levels have the canvas's shape and a fixed number of texels on its shorter side, at most half of the drawn image's. The quality setting `bloomSize` sets the base: 64 on Low, 512 on Medium, High and Ultra. Low's 64 is the owner's decision, with the Pixel 11 as a known exception to the cost rule. The governor's step halves a larger base once, by corners, with no GPU object. On Low it has no bloom step.
   - The levels are always `rgba16float`.
   - The frame writes the settings only when an input changes, and finds the textures by name once per compile of the graph.
   - It meets the rules. It reads fewer texels than `UnrealBloomPass`'s steps at every canvas size of the presets, and the final pass reads one texture, with four taps a pixel on Low's coarse base. A new render scale and the governor's step make no GPU object, and the glow keeps its size. On the Galaxy S25 and the Pixel 9, Low's chain costs less than three.js's steps at both render scales. On the Pixel 11 it costs 0.4 to 0.7 ms more, a known exception to the rule (the owner's ruling). The mapping reaches `UnrealBloomPass`'s and pmndrs's look within the sanity comparison, so the `three-compat` add-on needs no `UnrealBloomPass` halo.
2. On the 8-bit path that serves only MSAA, turning bloom on moves the engine to HDR color with FXAA. It stays there for the rest of its life. One place decides both outputs, `effectsOutput` in `page/limits.ts`, so the start and the move agree. Where the device has no HDR target in any mode, bloom stays off, and development builds warn once. The docs name that case.
3. Ambient occlusion darkens the ambient light in the opaque pass, as the plan drew it. That gives the better image. Occlusion measures how much of the light from around a point reaches it, so it belongs to the ambient light. Direct light and highlights stay bright in the shade, where `GTAOPass` darkens them too. The placement costs the depth prepass, which is close to nothing in the parity scene on a Mac. It draws on the 8-bit path with no HDR color. The method is GTAO at half size, with three.js's kernels and denoise: a horizon search whose authors built it to match ray-traced occlusion. It costs 46% of `GTAOPass`'s GPU time on the same scene. With `GTAOPass`'s defaults, 0.04% of the pixels differ, so the shade falls in the same places at the same strength. The upsample is the opaque pass's depth-weighted read of four texels, with no pass of its own. It has not been timed apart from the rest. The rule: the prepass takes at most 10% of the iPad's GPU time where ambient occlusion is on. On the owner's iPad it took 1.6% (0.19 ms of 12.13 ms at render scale 1), so the placement stays.

## How the move works

- The page computes the start's scene color and anti-aliasing mode and the effects' pair once, with the same function. A device that may move asks its WebGPU device for `rg11b10ufloat-renderable` at the start when the effects' format needs it.
- The sketch thread watches `post.set`'s bloom. When bloom first turns on there, it calls the core's `setCanvasOutput`. The core gives its frame graph the new format and samples. It declares the passes again and rebuilds the draw tables, whose pipelines take the new targets. The plan's textures that changed are made again under their ids, and the backends release the old ones.
- The new pipelines lack the tone mapping bit, whose builds the device's shader module does not hold. When a pipeline first asks for one, the thread that draws loads the module of those fixed bits (`gpu/device-shaders.ts`). It adds that module's builds to the shaders it holds. Until then the pipeline waits, as a custom material's pipeline waits for its shader.
- The frame of the move holds the screen as a preset change does (`Slot.PipelineHold`). The thread that draws keeps the frame before on screen until the new pipelines are built. Hold mode draws its frame once every pipeline is built, so the `bloom-later` image test matches `bloom-strong` exactly.
- The move is one way. Going back to MSAA when bloom turns off would build every pipeline a third time, for edges that FXAA already smooths.

## Options rejected

- `UnrealBloomPass`'s steps in the core, or as a mode, to keep a port's numbers and its look. Its glow follows the pixel ratio and the render scale, it reads more texels on every preset's canvas, and its final pass reads five textures. [D-52](D-52-intent-parity.md) asks for the best technique, and the mapping reaches three.js's look, so no mode stays (D-53 ruling 1).
- Levels in the scene color's format. On WebGPU's `rg11b10ufloat` the chain loses light, most in blue, and draws differently from WebGL2.
- A base sized on the height, as Bevy and Filament do. Turning a phone would change the glow's size.
- A base of 384 on Low. It cost more than 256 rows on all three phones.
- Filament's mobile kernels on Low. The Pixel 11's cost is in its passes, not its reads. On Adreno and Mali the chain at Low's size already costs less than three.js's steps. Fewer passes, through a smaller base, do more.
- A base of exactly 1/2 or 1/4 of the drawn image, so that a plain 2 x 2 or 4 x 4 block feeds each texel. It costs less at 1440 rows, but the glow's core changes where 1/2 becomes 1/4, near 1080 rows, and the adaptive render scale crosses that point while a scene runs.
- 13 taps with other weights, or with a weight per group for its brightness, on the first step. They still skip pixels, so a small light still blinks. Wider weights also make thin lines uneven along their length.
- Blocks of 2 x 2 pixels at every size. With a base texel of 2 pixels a tent then takes 4 reads, too few to weigh them evenly, so a small light's glow varies with its place.
- A round window in place of the tent. Neighboring windows do not add up to one, so the glow varies again.
- A three.js `UnrealBloomPass` halo in the `three-compat` add-on. The mapped chain stays within the sanity comparison on the test scenes.
- Bloom on the 8-bit path's display color. The scene shaders clip color at white before bloom could see it, so an emissive light at 12 glows as one at 1. Its levels would also be 8-bit, which bands in the dark tails of a glow.
- Bloom off in compatibility mode with MSAA, with the docs naming the tier. The owner allowed the move, and the image tests' presets use MSAA there, so no test would draw bloom in that mode.
- An option of `createEngine` that names the effects a page will use, so the engine starts on HDR color. A page rarely knows its sketch's effects, and the move costs two frames once.
- A Karis average on every step down, in place of the first step's hold on bright light. On the coarse levels a sun's or a moon's disc is one bright texel among dark ones, so the average would tame it. But it would tame every bright light's wide glow too, so ordinary bloom would lose most of its reach.
- A limit on the brightness of the sky's discs alone, in the sky shaders. It fixes only the sky: an emissive or a sun's highlight far past white still draws a block. Reflections of the moon on water would dim, and the analytic sky's sun would need its own limit.
- A bend in fixed units, with no regard for the threshold. A threshold above the bend would then hold back every light, and the brightest first.
- A weight of 1 / (1 + brightness) for each read, divided by the sum of the weights, in place of the hold. A wide area keeps its light, but in a model a lamp of 2.4 pixels' radius glows from 0.48 to 2.97 times its mean as it moves, against 0.98 to 1.02 with the built rule. A lamp of one pixel, 20 times white, loses 93% of its glow.
- A hard ceiling, at 32, 64, 128 or 256 times the threshold's upper edge. At 32 and 64 the moon's glow shrinks to a few pixels, and at 256 a square core shows. At 128 the moon's glow is soft, but a small sun's glow has corners. The built ceiling of 64 acts only where the reads are even, and the hold sets the glow's shape.
- A stronger hold on Low. Only a limit near 2 softens Low's square, and with the default threshold that limits Low's lights at 2 times white, so lanterns and neon would lose most of their glow on phones.
- A finer base on Low, which would round the glow by itself. It would undo the owner's ruling on Low's cost on the phones.
- The B-spline read on every base. A base of 512 has texels of 2 to 4 pixels, which show no square, so the extra taps would buy nothing on Medium and up.
- A composite pass at half size that sums the levels, as three.js draws. It writes and reads a half-size target once more per frame, to save four texture reads per pixel in the final pass.

## Notes for later effects

- Below a render scale of 1, WebGPU draws a corner of a target into its first rows. WebGL2 counts rows from the bottom and draws the corner into its last ones. Every effect step that reads another step's target must place the corner on each path. Bloom's blocks carry the corner's origin for that: its first step reads the scene's corner, and after the governor's step every level draws a corner.
- A draw never samples the target that it draws into. Bloom's step up blends into its level's target through the blend state and samples only the level below. The graph's reads "so far" let each step down read its source before the step up blends into it.
- The governor's step halves bloom's base once while bloom is on ([D-416](D-416-governor-thresholds.md)).

## Notes for ambient occlusion

- The steps' settings live in one uniform block of 208 bytes. A frame uploads it only when a setting, the camera's lens, the canvas, the render scale or the occlusion's scale changed. A new scale draws a corner of the same targets and makes no GPU object.
- While ambient occlusion is on, the camera's depth prepass draws in a render pass of its own. The pass has a stand-in color target of the scene color's format, which no pass reads. Its render pass drops that target, which shares a texture with the scene color, whose life starts later. So the prepass's pipelines need no second build for a pass without color. The render graph's reads "so far" (M2-I1) let the depth step read the depth between the prepass and the opaque pass.
- Turning ambient occlusion on or off adds or removes the prepass and the steps. The frame holds the screen while the pipelines build, as bloom's move does.
- Every opaque object must be in the prepass, or it has no depth for ambient occlusion. Sprites, and custom materials that move their vertices, draw their prepass depth with their own vertex shader on both paths. On WebGPU, an opaque custom material that keeps its vertices draws it with the depth template ([D-43](D-43-webgl2-prepass.md#custom-materials-and-sprites)). The `ao-custom` image test checks a custom material whose vertex offset swells a sphere.
- The horizon step rebuilds each surface's normal from the depth beside it, as three.js does. On each side it takes the neighbor whose depth continues the slope best. Reads clamp inside the steps' corner, so a neighbor outside the corner reads the edge texel's own depth. Its slope error would then be 0, and it would always win. At the right and bottom edges its position is the edge texel's own too. The scene pixel that a texel stands for clamps at the render size. The step between them is zero, and the normal is not a number. The image would show dark dots along its bottom row and right column. So a neighbor outside the corner never wins, and the edges take the inside neighbor, as the left and top edges do.
- A reference cannot catch a fault that it holds, and those dots stay under the image tests' tolerance. They darken 14 to 48 edge pixels per image more than the pixel one in on a Mac's GPU, and 54 to 116 on SwiftShader. So `tests/image/ao-shade.spec.ts` measures that darkening against the scene without occlusion. It fails on every tier without the guard.
- A custom effect that returns each pixel as it reads it must leave the occlusion's image as it was. The `ao-identity-effect` image test checks it on WebGPU and WebGL2, against `ao-wide`'s references. Compatibility mode leaves it out, since its first effect moves it from MSAA to FXAA.

## Consequences

- Code: `crates/null3d-render/src/bloom.rs`, `Size::ShortSide` in `graph.rs`, the frame graph's bloom passes and `setCanvasOutput`, `wgsl/bloom.wgsl` and the final pass's `BLOOM` build, the `bloomSize` quality setting and the governor's bloom step, `effectsOutput` in `page/limits.ts`, and `gpu/device-shaders.ts`.
- Ambient occlusion's code: `crates/null3d-render/src/ao.rs`, the frame graph's ambient occlusion passes, `wgsl/ao.wgsl` and `wgsl/lib/gtao.wgsl`. Also the frame uniform's `occlusion` values, the frame group's binding 11, the `aoScale` quality setting and the governor's step. Also `occlusionTargets` in `page/limits.ts`, and the WebGL2 backend's copy of a multisampled depth.
- Ambient occlusion's tests: the `ao-*` image tests, the parity scenes `ao-default` and `ao-wide`, `crates/null3d-render/tests/ambient_occlusion.rs`, and the `ao` device plan with its three.js page.
- Tests: the bloom image tests with null3D's own references, `bloom-steady.spec.ts`, `bloom-switch.spec.ts` and the render scale test with bloom. Also the parity scenes `bloom-soft` and `bloom-strong` as sanity comparisons, and `bench:allocation --bloom`. Also the mapping's tests in `tools/lib/bloom-mapping.test.ts`, and the `bloom` and `bloom-sizes` device plans.
- Bloom's steps and the final pass's BLOOM builds load on first use ([D-56](D-56-first-use-shader-files.md)). The frames keep the final pass without bloom until those pipelines are built, so turning bloom on skips no draw.
- Docs: `concepts/post-processing`, `api/post`, `api/quality`, `concepts/quality-presets`, `concepts/color-management`, `concepts/backends`, the mapping's composer and bloom entries, and both skills. The porting skill's `references/post-processing.md` holds the bloom tables, and its `scripts/map-bloom.mjs` the mapping.
