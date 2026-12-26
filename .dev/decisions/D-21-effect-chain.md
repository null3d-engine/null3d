# D-21: The effect chain: bloom's method, effects on the 8-bit path, and where ambient occlusion applies

Status: decided and built. Bloom draws a mip chain, the only bloom in the core ([D-53](D-53-technique-defaults.md) ruling 1, after prototype P2). Low's base of 64 is the owner's decision, with the Pixel 11 as a known exception to the rule on bloom's GPU time. On the 8-bit path, turning bloom on moves the engine to HDR color with FXAA. Ambient occlusion darkens the ambient light in the opaque pass. Its prepass takes 1.6% of the owner's iPad's GPU time, under the rule's 10%. Tasks: M2-F1, M2-F2, M2-F7.

Summary: Bloom draws a mip chain with bases of 64 on Low and 512 elsewhere, and misses its cost rule only on the Pixel 11. Its first step takes no more light from a pixel than 128 times the larger of white and the threshold's upper edge, so a sun's or a moon's disc glows round instead of as a white block. The final pass reads Low's coarse base with a B-spline, where the glow is rounded. On the 8-bit path, turning bloom on moves the engine to HDR color with FXAA. Ambient occlusion runs `GTAOPass`'s steps at half size on the ambient light alone, within 0.04% of its pixels at 46% of its GPU time.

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
| Texture reads per pixel of the canvas, over all passes | 7.6 at 1920 x 1080 with a base of 512; 3.8 on the iPad's 2388 x 1668 at 512; 2.7 on a phone's 540 x 932 at a base of 128 | About 10.8 at any size: 5.5 in the blurs, 0.25 in the bright pass, and 5 in the final pass |
| Reads in the final pass | 1 | 5, one per level |
| Glow's size | A share of the canvas's shorter side, the same at any pixel ratio, render scale, base and orientation | A number of pixels, so it shrinks as the pixel ratio grows and grows at a lower render scale |
| Glow's measures across sizes (P2, bloom scene, strong) | Mean distance 0.437 of the height at 640 x 360, at 1280 x 720 and at render scale 0.5 | 0.467, 0.413 and 0.466 |
| Flicker of small bright points | A Karis average on the first step | None |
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

The engine cannot tell PowerVR apart (hard rule 14), so the preset and the governor set the passes.

### The base for each preset

The rule: the base is about half the render's shorter side at the preset's lowest render scale, on the devices that run the preset. A larger base adds cost and no detail that the scene has.

| Preset | Devices | Shorter side of the canvas | Lowest render scale | Half of it at that scale | Base |
| --- | --- | --- | --- | --- | --- |
| Low | Phones, at a pixel ratio of 1.5 | 540 to 620 | 0.5 | 135 to 155 | 64, by the owner's decision; the rule gives 128 |
| Medium | Tablets, at 2 | The iPad's 1668 | 0.6 | 500 | 512 |
| High | Desktops, at 2 | 1080 to 1440 | 0.75 | 405 to 540 | 512 |
| Ultra | Desktops | 1080 and up | 1 | 540 and up | 512 |

Low takes 64 for its cost on the phones ([Low's base and the Pixel 11](#lows-base-and-the-pixel-11)). The base never takes more than half the canvas's shorter side, whatever the preset, so a small canvas drops its finest levels too.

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

The glow's size is set by its widest levels, as a share of the screen. A chain whose base is half as large and which has one level fewer ends at the same widest level. Its finest level folds into the base, with the share of the light that the finest levels had. So the reference chain has 10 levels, from 512 texels on the shorter side down to 1. A base of 256 is reference level 1, and so on.

The governor's step uses the same rule. Every level draws into a corner of half its target, so level k takes the size of level k + 1. The passes of the last level do not run. That makes no GPU object. A new `bloomSize` makes the targets again, as a new shadow map size does.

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

### The first step's ceiling

The physical sky draws the moon's disc as its light over its solid angle, about 6.4e-5 steradians. At a night exposure the disc is thousands of times brighter than white, over about 85 pixels at 1080 rows. The sun's disc reaches the HDR limit of 65,472.

The first step's Karis average tames one bright pixel among dark ones. On the disc every tap of a group is as bright, so the average changes nothing. Without a ceiling, every level of the chain stays far past white. The tone curve then clips the tent of each coarse texel to a flat, hard-edged square of white.

The first step scales each tap, in its own hue, until its brightest channel is at most a ceiling. The ceiling is 128 times the larger of white and the threshold's upper edge, both in exposed color. The ceiling follows the threshold, so a high threshold never cuts off its own brightest lights.

The ceiling applies to the brightest channel. Luminance weighs blue at 0.07, so a ceiling on luminance would let a pure blue light keep 14 times the ceiling in its blue channel.

The figures come from held frames of a scratch scene at 1920 x 1080. Chrome for Testing 156 drew them on WebGPU, on a MacBook Pro M5 Max. The command-line tool's runner drew one page at a time through the engine's hold mode.

No other browser ran on the machine. Each pair drew the same tree twice: with the ceiling, and with the first step of its parent, e98468131.

The scene is the website's night: `timeOfDay(22.5, { model: 'physical' })`, `moonIntensity` 0.8, the moon 30 degrees up, cloud coverage 0.16 and haze 0.15. Bloom has intensity 0.26, threshold 1.2 and knee 0.6. A white pixel has every channel at 250 or more.

| Measure, within 150 pixels of the disc | No ceiling | Ceiling of 128 |
| --- | --- | --- |
| White pixels, Medium | 324 | 90, the disc itself |
| White pixels, Ultra | 324 | 90 |
| White pixels, Medium with automatic exposure | 1,144 | 136 |
| White pixels, the afternoon sun's disc in view, Medium | 1,660 | 98 |
| Light in a ring of 12 to 200 pixels, its spread over 13 frames that move the moon by 0.01 degrees each | 4.44% | 4.89% |

The ceiling keeps the disc's own pixels: only bloom reads the limited light.

The same scene drew ceilings of 32, 64, 128 and 256. Its threshold's upper edge is 1.98 in exposed color, so they limit a pixel to 63, 127, 253 and 507. At 32 and 64 the moon's glow shrinks to a few pixels around the disc. At 256 a slightly square core shows again.

The demos' glowing objects give off at most 40 times white before the exposure. Windows give off 6, lanterns 12, neon 20 and the subsurface demo 40, which its exposure of 0.25 brings to 10. At the demos' exposures they stay below the ceiling, so their glow does not change.

On a Mac with an Apple GPU, `bun run test:images` drew the 139 tests whose scenes turn bloom on: 387 pictures on three GPU paths. 375 matched their references.

`hdr-limit-bloom` and `hdr-limit-nan-bloom` moved on all three paths, since their sphere gives off 100,000. Six pictures of the Creek demo differ from their references by 0.11% to 0.43% of their pixels. They differ by the same amounts with and without the ceiling, so the ceiling does not move them.

`tests/image/hdr-limit.spec.ts` guards the ceiling. Within 20 pixels of the sphere, at most 300 pixels may draw white. The ceiling draws 53 to 68 there. The chain without it draws 472 to 511 with the same settings.

### Low's smooth read

On Low the ceiling leaves a light-gray square around the moon, the same as without it. Low's base of 64 makes one texel about 17 pixels wide at 1080 rows, wider than the disc.

The disc's light gathers in a block of one to four base texels. The final pass's linear read spreads that block over a square with straight ramps for sides. The tone curve flattens its top.

Lower ceilings do not fix it. With ceilings of 32 and 8, the square barely changes, since the Karis average already limits a texel that the disc covers in part. Only near 2 does it soften, and that would dim Low's lanterns and neon.

So the final pass reads a coarse base with a cubic B-spline in four linear taps, as Unity's URP reads bloom in its high-quality filtering. It does so when the base has at most 128 texels on its short side and each of its rows spans more than 4 rows of the canvas. Low's base of 64 meets both on a canvas whose short side passes 256 pixels, in portrait or landscape. Any base of 128 texels or fewer would meet them too.

The canvas decides, not the render size. The square shows after the upscale, at the canvas's size, so Low keeps the read when dynamic resolution lowers the render scale. Every other base keeps the single linear read, so Medium, High and Ultra draw the same pixels.

The B-spline turns the block into a soft, rounded glow, and the disc stays sharp. The glow is not round: 9 to 30 pixels out, the axes read 15 to 25 of 255 above the diagonals. The hard edge is gone, though. Along the row through the disc the linear read fell by 56 levels within 3 pixels, and with the B-spline no 3-pixel step passes 25.

`hdr-limit-bloom-low` guards the read. It draws the HDR limit's sphere on Low at 640 x 360, where a base texel spans 5.6 pixels, more than the sphere. From 5 to 20 pixels from the sphere's center, the darkest channel may change by at most 60 of 255 between neighboring pixels. The B-spline read draws 35 there on a Mac's GPU, and the linear read 103 to 104, at the block's edge. The test also draws the scene at half the render scale, where the B-spline read draws 50 to 51 and the linear read 82.

The four taps cost little. On a phone's canvas of 540 x 932, Low's chain and final pass read 4.41 texels per pixel, against 1.41 with one linear read and about 10.8 for `UnrealBloomPass`'s steps. So Low's bloom still reads fewer texels than three.js's (`texels_per_pixel` in `crates/null3d-render/src/bloom.rs`). No phone has timed the four taps in this change.

`bench/run.ts --compare` timed S1 with bloom on Low, 5 rounds against the merge base on a MacBook Pro M5 Max. The GPU time per frame went from 2.758 to 2.796 ms, 0.8% more, with 0.3% noise. The passes after bloom, the final pass among them, took 0.03 ms of it. `bun run bench:gpu-check` times S4 and S6 without bloom, so it cannot see the read.

Ordinary bloom on Low keeps its light and size. The halo of a lit window loses its blocky corners and becomes rounded too. Below the scene's horizon, pixels change by 0.6 of 255 levels on average. 3.8% of them change by more than 8 levels.

### Mapping three.js's settings

The porting skill's `scripts/map-bloom.mjs` holds the mapping, after the prototype's. It runs each source's steps on one row of texels, the response to a bright line one pixel wide. It uses three.js's sizes, taps, weights and bilinear reads. It runs the chain's steps the same way, one response per level. Then it picks each level's share of the glow, by least squares on the light summed outward from the line. A small penalty on uneven shares smooths them, as long as the fit's gap grows by at most half a point. Levels at the wide end with under 1% of the light drop, to save their passes. The source's total weight becomes the intensity: about 8.8 x `strength` for `UnrealBloomPass`.

| Source, at the canvas's shorter side | Largest gap | Half the light within, chain / source | 90% within, chain / source |
| --- | --- | --- | --- |
| `UnrealBloomPass` soft, 360 | 1.4% | 12 / 12 px | 134 / 136 px |
| `UnrealBloomPass` strong, 360 | 0.7% | 35 / 35 px | 237 / 240 px |
| `UnrealBloomPass` soft, 1080 | 0.7% | 12 / 12 px | 136 / 136 px |
| `UnrealBloomPass` strong, 1080 | 0.7% | 35 / 35 px | 238 / 241 px |
| pmndrs `BloomEffect` defaults, 1080 | 0.6% | 19 / 19 px | 326 / 337 px |

Soft is a strength of 0.5, a radius of 0.2 and a threshold of 1; strong 1, 0.8 and 0.8. The smoothed and the plain fits drew the same images. In the test scene they differ by at most 5 of 255, and both lie equally close to three.js. The skill holds tables by radius at 1080, and the script fits any canvas size. The match holds at one canvas size, because three.js's glow spans pixels.

### The sanity comparison with three.js

`bun run parity -- --scene bloom-soft,bloom-strong --tier webgpu,webgl2`, with the mapped settings at 640 x 360:

| Test bloom | WebGPU | WebGL2 |
| --- | --- | --- |
| Soft, pixels that differ by three.js's rule | 0.014% | 0.044% |
| Strong, pixels that differ by three.js's rule | 16.8% | 17.1% |

The strong bloom's differences all lie in the faint haze near the frame's edges. three.js's haze fades toward the corners, and the chain keeps light there, as engines that clamp at the edge do. Near the lights the two match. The prototype saw the same, with 3.7% at 1280 x 720, where less of the haze reaches the edges.

The chain keeps that haze by design. Each step up blends the level below into its own level by a mix, and the mixes come from weights that sum to 1. So the steps up keep the glow's light: what the wide levels spread toward the edges stays in the frame. Fading it as three.js does would need a three.js-look step in the core, which [D-52](D-52-intent-parity.md) part 3 rules out. A port that wants less haze lowers `strength` or `radius` before the mapping, or the chain's `intensity` or its widest `weights`.

The owner accepted the strong bloom's look beside three.js's. So the parity scene `bloom-strong` takes a sanity limit of 20% of the pixels (`BLOOM_STRONG_MAX_DIFFERENT_PERCENT` in `bench/lib/parity.ts`), against about 17% measured. `bloom-soft` keeps three.js's own 0.1%.

### Bloom's cost on a Mac

The bloom page of the effect cost test ran in Chrome on a MacBook Pro M5 Max. It drew with WebGPU at 1920 x 1080 CSS pixels, a pixel ratio of 1 and the governor off. Each figure is bloom's GPU time, on less off, the median of three rounds, in two runs. The timer counts in steps of about 0.066 ms, and other helpers used a Mac.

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

Its preset rows. The quality setting `aoScale` sets its targets' share of the render size. It is half on High and Ultra, which desktops run, and 0, off, on Low and Medium. A sketch turns it on with `post.set({ ao })`, as three.js adds `GTAOPass`. On Low and Medium it draws only after `quality.set({ aoScale })`. The governor's last step halves the scale to a quarter while it draws.

## Look

For the first step's ceiling, the options differ in look, and the ceiling of 128 looks best. Without a ceiling, a sun's or a moon's disc sits in a flat square of white.

At 32 or 64 times the threshold's edge, the glow shrinks to a few pixels, and the disc reads as a bare point. At 256 a square core shows again. At 128 the glow is soft and round, and the disc stays sharp. On Low the B-spline read turns the remaining square into a rounded glow.

## Decision

1. Bloom draws a mip chain, and it is the only bloom in the core. The first step down limits the scene color to 65,472 and keeps what passes the threshold and its soft knee. It takes a 13-tap filter with a normalized Karis average. Later steps take the 13-tap filter alone. Each step up blends a 3 x 3 tent of the level below into its own level by a mix, through premultiplied blending. The final pass reads the base once, with a cubic B-spline in four taps on Low's coarse base, and mixes, adds or screens it in.
   - The first step scales the light it keeps, in its own hue, until no channel passes a ceiling. The ceiling is 128 times the larger of white and the threshold's upper edge, in exposed color.
   - Public settings: `intensity` (0.15), `threshold` (0), `knee` (0.1), `blend` (`'mix'`, energy-conserving), and `weights`, each of 10 reference levels' share of the glow. The default weights are the shares of Bevy's natural preset over 8 levels. The mixes of the steps up come from the weights, so no extra uniform layout or binding is needed.
   - The levels have the canvas's shape and a fixed number of texels on its shorter side, at most half of it. The quality setting `bloomSize` sets the base: 64 on Low, 512 on Medium, High and Ultra. Low's 64 is the owner's decision, with the Pixel 11 as a known exception to the cost rule. The governor's step halves a larger base once, by corners, with no GPU object. On Low it has no bloom step.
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
- A base of 384 on Low. It is no power of two, so the glow's widest level would grow by a third. It also cost more than 256 rows on all three phones.
- Filament's mobile kernels on Low. The Pixel 11's cost is in its passes, not its reads. On Adreno and Mali the chain at Low's size already costs less than three.js's steps. Fewer passes, through a smaller base, do more.
- A base that follows the render scale during play. It would make targets at each new scale, or need a second set of corners, for a glow whose cost hardly follows the scale.
- A three.js `UnrealBloomPass` halo in the `three-compat` add-on. The mapped chain stays within the sanity comparison on the test scenes.
- Bloom on the 8-bit path's display color. The scene shaders clip color at white before bloom could see it, so an emissive light at 12 glows as one at 1. Its levels would also be 8-bit, which bands in the dark tails of a glow.
- Bloom off in compatibility mode with MSAA, with the docs naming the tier. The owner allowed the move, and the image tests' presets use MSAA there, so no test would draw bloom in that mode.
- An option of `createEngine` that names the effects a page will use, so the engine starts on HDR color. A page rarely knows its sketch's effects, and the move costs two frames once.
- A Karis average on every step down, in place of the first step's ceiling. On the coarse levels a sun's or a moon's disc is one bright texel among dark ones, so the average would tame it. But it would tame every bright light's wide glow too, so ordinary bloom would lose most of its reach.
- A limit on the brightness of the sky's discs alone, in the sky shaders. It fixes only the sky: an emissive or a sun's highlight far past white still draws a block. Reflections of the moon on water would dim, and the analytic sky's sun would need its own limit.
- A ceiling on luminance. Luminance weighs blue at 0.07, so a saturated blue light would keep 14 times the ceiling in its blue channel and draw a block.
- A ceiling in fixed units, with no regard for the threshold. A threshold above the ceiling would then cut off every light, and the brightest first.
- A smooth roll-off below the ceiling. It would tame lights below the ceiling too, and move pictures of ordinary bloom, for no change in the disc's look.
- A ceiling that falls with the base on Low. Ceilings of 32 and 8 leave Low's square as it is, as the Karis average limits the moon's texels already. Only a ceiling near 2 softens it, and with the default threshold that limits Low's lights at 2 times white, so lanterns and neon would lose most of their glow on phones.
- A finer base on Low, which would round the glow by itself. It would undo the owner's ruling on Low's cost on the phones.
- The B-spline read on every base. A base of 512 has texels of 2 to 4 pixels, which show no square, so the extra taps would buy nothing on Medium and up.
- Ceilings of 32, 64 and 256 times the threshold's upper edge. 32 and 64 shrink the moon's glow to a few pixels; 256 shows a square core again.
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
- Tests: the bloom image tests with null3D's own references, `bloom-switch.spec.ts` and the render scale test with bloom. Also the parity scenes `bloom-soft` and `bloom-strong` as sanity comparisons, and `bench:allocation --bloom`. Also the mapping's tests in `tools/lib/bloom-mapping.test.ts`, and the `bloom` and `bloom-sizes` device plans.
- Bloom's steps and the final pass's BLOOM builds load on first use ([D-56](D-56-first-use-shader-files.md)). The frames keep the final pass without bloom until those pipelines are built, so turning bloom on skips no draw.
- Docs: `concepts/post-processing`, `api/post`, `api/quality`, `concepts/quality-presets`, `concepts/color-management`, `concepts/backends`, the mapping's composer and bloom entries, and both skills. The porting skill's `references/post-processing.md` holds the bloom tables, and its `scripts/map-bloom.mjs` the mapping.
