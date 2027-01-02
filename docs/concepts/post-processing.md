---
id: concepts/post-processing
title: The post-processing chain
summary: "The passes after the scene: ambient occlusion, capsule shadows, reflections, custom effects, depth of field, motion blur, bloom, exposure, outlines and the final pass's tone mapping."
---

# The post-processing chain

Each frame draws the scene into a linear HDR target, runs the effects that need that range, then turns the result into the canvas's colors in a final pass. The steps, in order:

<details>
<summary>Technical details: The post-processing chain at a glance</summary>

```mermaid
flowchart LR
    prepass["Depth prepass"] --> ao["Ambient occlusion:<br/>three steps at half size"]
    prepass --> ssr["Screen-space reflections:<br/>a depth pyramid and a trace<br/>at half size"]
    prepass --> bounce["Bounce light:<br/>a trace and two denoises<br/>at half size"]
    ao --> scene
    ssr --> scene
    bounce --> scene
    copy["The frame before's<br/>opaque colors"] --> scene
    scene["Scene passes:<br/>linear HDR color"] --> taa["Temporal anti-aliasing:<br/>blends in the frame before"]
    taa --> fog["Volumetric fog:<br/>adds the light in the fog"]
    fog --> custom["Custom effects:<br/>joined into few passes"]
    custom --> dof["Depth of field:<br/>three steps at half size,<br/>then a composite"]
    dof --> blur["Motion blur:<br/>four steps on streaks,<br/>then a gather"]
    blur --> down["Bloom's steps down:<br/>each level half the size<br/>of the one before"]
    down --> up["Bloom's steps up:<br/>each level blends in<br/>the one below"]
    blur --> meter["Exposure meter:<br/>a histogram or a downsample<br/>into one texel"]
    up --> meter
    meter --> local["Local exposure:<br/>three small steps measure<br/>how bright each place is"]
    local --> final["Final pass: applies the adapted exposure,<br/>smooths edges with FXAA<br/>in the FXAA mode,<br/>applies local exposure,<br/>blends in bloom, then<br/>the vignette and tone mapping"]
    blur --> final
    up --> final
    mask["Outline mask:<br/>outlined objects"] --> line
    final --> line["In the same pass:<br/>the outline's line,<br/>the color grading table,<br/>then dithering"]
    final -- "below the whole canvas,<br/>or while sharpening" --> scaled["A second step:<br/>sharpens the display color<br/>and scales it up, then<br/>the outline's line, the color<br/>grading table and dithering"]
    line --> overlays["Overlays, in the same pass:<br/>menus and text at<br/>the canvas's pixels"]
    scaled --> overlays
    overlays --> canvas["Canvas"]
```

</details>

1. Before the opaque objects shade, the depth prepass draws depth. Ambient occlusion and screen-space reflections read it.
2. The scene passes draw linear color with no upper limit into a float target, the scene color. The exposure scales each light and color as it enters, so the scene color holds exposed color. The opaque pass darkens its ambient light with the occlusion and reflects the frame before's colors where the reflections' rays hit. With temporal anti-aliasing on, its resolve blends the frame into the one before, before the HDR effects.
3. The HDR effects read the scene color in this order: the volumetric fog's light ([Sky, fog and environment light](environment.md#volumetric-fog)), custom effects, depth of field, motion blur, then bloom. The [light shafts demo](https://github.com/null3d-engine/null3d/tree/main/examples/light-shafts) shows that stage at golden hour, with sun rays between the trunks.
4. In the FXAA mode, which every preset below Ultra uses, the final pass smooths edges with FXAA. It applies local exposure, adds bloom's glow, darkens the edges with the vignette and applies the tone curve: AgX with a punchy look by default, which keeps the hues of bright colors ([Color management](color-management.md#exposure-and-tone-mapping)). Then it encodes sRGB.
5. In the same pass, it draws the outline's line, applies the color grading table when the sketch sets one, and dithers last.
6. In the same pass again, the scene's [overlays](../api/overlays.md) draw over the finished picture at the canvas's own pixels. None of the steps before changes their colors. [Overlays after the final pass](#overlays-after-the-final-pass) says more.

Steps 4 to 6 run as one pass only while the render scale cannot drop below the whole canvas. It can drop while the governor runs, as on phones and tablets by default, and then the work splits in two ([Below the whole canvas's render scale](#below-the-whole-canvass-render-scale)).

Every full-screen pass reads and writes the whole screen once more. On a phone at its full resolution that is tens of megabytes per frame, so the engine keeps such passes few. Bloom's passes draw small levels of a fixed size. The outline draws only a mask of the outlined meshes. The final pass reads their results without a pass of its own.

![Crates in a neon alley at night, with glowing neon, reflections in the wet ground and a yellow outline round one crate.](../images/concepts/post-processing/post-effects-alley.webp)

The post effects demo: built-in bloom, reflections and outline, and the lens kit's custom effect.

Turn effects on with `post.set` in the sketch:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, post }) => {
  post.set({ bloom: { intensity: 0.2, threshold: 1 } });
  scene.setBackground('#06080c');
  const camera = scene.createPerspectiveCamera({ position: [0, 1, 6], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  // Emissive light above 1 is brighter than white, so it passes the threshold and glows.
  const lamp = materials.standard({ color: '#000000', emissive: '#ffd080', emissiveIntensity: 8 });
  scene.createMesh({ mesh: geometry.sphere({ radius: 0.5 }), material: lamp });
  return {};
});
```

The [`post.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/post.ts) module holds `post.set` and `post.addEffect`.

## Overlays after the final pass

An overlay draws last, inside the render pass that writes the canvas. So it needs no target of its own, and a phone's GPU stores the canvas once. It draws display colors and blends them on the display's sRGB values, as a browser blends HTML over a canvas. At a lower render scale, it draws after the upscale.

Three kinds of frames end in another way:

- On the 8-bit path with MSAA, a frame can end with the resolve of its samples. The overlays then draw in one more pass, which loads the canvas.
- While the camera rests, the engine collects more samples of the scene and then stops drawing. A change of an overlay alone draws a frame from the collected colors, and the collected samples stay. [Still-camera accumulation](#still-camera-accumulation) describes them.
- On an HDR display, the scene's highlights go above white. White of an overlay is the screen's normal white.

## Below the whole canvas's render scale

The engine can draw the scene at a lower scale than the canvas, then scale the image up, to hold a frame rate on a slow GPU ([Dynamic resolution](quality-presets.md#dynamic-resolution)). While the render scale can drop below 1, the final pass runs in two steps. It can drop while the [governor](quality-presets.md#the-frame-budget-governor) runs, as on phones and tablets by default, and when a sketch sets a `maxRenderScale` below 1.

The first step tone maps the image at the render size into an 8-bit target. The second step scales that target up to the canvas with an upscaler that keeps edges sharp, then draws the outline's line, applies the color grading table and dithers. While the scale cannot drop below 1, one pass does all of this work. The [`final_pass.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/final_pass.rs) module records both steps, and [`final.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/final.wgsl) draws them.

<details>
<summary>Technical details: the two steps and the upscaler</summary>

1. The first step draws at the render size, one pixel for each render pixel. It adds bloom's light and darkens the edges with the vignette. It runs the output transform, which is the tone curve and the sRGB encode. In the FXAA mode it smooths edges with FXAA too.

   It writes an 8-bit target the size of the canvas, with the image in its corner at the render scale. The second step reads that target as display color. The first step leaves the dither to the second step: that step draws canvas pixels, so the noise lands at the canvas's size.
2. The second step is the plain final pass. It reads the 8-bit target and scales it up to the whole canvas with GSR 1, Qualcomm's spatial upscaler, which keeps edges sharper than a bilinear filter. The pass blends the four nearest texels as a bilinear filter does, then votes on their green channel to find an edge.

   Where an edge passes, it weighs twelve texels around the pixel and adds a bounded correction to the blend. A flat area keeps the blend alone. The work runs only where a pixel reads a smaller corner on the canvas, so an image at the whole canvas's scale pays nothing for it. Then the pass sharpens the display color while the sketch asks for it ([Sharpening](#sharpening)). It draws the outline's line, applies the color grading table when the sketch sets one, and dithers.

</details>

The two steps also draw at the whole canvas's scale while the sketch sets `sharpen`, since the sharpening reads display color. Without it, one pass does the work there, as the sections below describe.

Two costs come with the split. Both go away while the render scale cannot drop, as on desktops by default. `quality.set({ minRenderScale: 1 })` keeps it there on phones and tablets, and so does a [`minPixelRatio`](quality-presets.md#a-floor-in-css-pixels) as high as the canvas's pixel ratio:

- While the scale can drop, the frame holds an extra 8-bit target the size of the canvas: 4 bytes for each canvas pixel, about 33 MB at 3840 x 2160. A frame at the whole canvas's scale does not draw into it.
- While the scale can drop, the last pass of custom effects does not fold into the final pass. The engine still joins effects into fewer passes at every scale.

The first step rounds to 8 bits before the second step blends. A frame below the whole canvas's scale can therefore differ from the same frame at scale 1 by one step of that target.

## Bloom

Bloom spreads light from the bright parts of the scene into their surroundings, as a camera lens does. It draws a chain of levels, each half the size of the one before. Steps down keep the light above the threshold and blur it, and steps up blend those levels back into the base. The final pass adds the glow before the tone mapping.

![The same scene without bloom, with soft bloom and with strong bloom.](../images/concepts/post-processing/bloom.webp)

Bloom off, soft and strong.

The [post-processing API](../api/post.md#bloom) lists the settings and their defaults. The [`bloom.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/bloom.rs) module draws the chain, and [`bloom.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/bloom.wgsl) holds the filters.

Bloom works before the tone mapping, so it never clips at white on its own. On a transparent canvas it also adds coverage, so the glow shows over the page. The lowest quality tier turns bloom off. The engine keeps the glow off while the tier applies, even when `post.set` turns it on, and draws it again when the tier leaves ([Quality presets](quality-presets.md#the-lowest-quality-tier)).

<details>
<summary>Technical details: how bloom draws</summary>

1. Steps down. The first step reads the scene color into the largest level, the base. It keeps the light that passes `threshold`, and limits each color to what a 16-bit float holds. A color that is not a number (NaN) becomes black there, so one bad pixel cannot spread over the picture.
2. The first step reads every pixel of the scene once, or blocks of 2 x 2 pixels where one texel of the base spans 4 pixels or more. Each read counts for the texels around it by its distance to them, and its shares add up to one. So a small bright point adds the same light wherever it lies, and its glow does not flicker as it moves.
3. The first step also holds back a small, very bright light, in its own hue. Above the larger of white and the threshold's upper edge the hold is gentle: a lone lamp 60 times brighter than white and one pixel in radius loses 30% of its glow, and one of 5 pixels 7%. From 50 times that value it is strong: ten times more light gives about 1.3 times the glow. A wide bright area is not held back, such as the sky around the sun behind thin cloud. It gives its whole light, up to 64 times that value. Between the two, the step goes by how even the light is over one texel of the base. A sun's or a moon's disc can be thousands of times brighter than white. Without the hold and the limit, its coarse levels would show as a flat, square block. With one sample per pixel, a very bright light smaller than a few pixels glows less than with MSAA, because fewer of the pixels that it touches hold its light.
4. Each later step reads the level above into the next level, with 13 texels around each texel and the weights of Call of Duty: Advanced Warfare's bloom. At the picture's edges the steps read the picture as if a mirror stood there, so a light near an edge keeps its glow.
5. Steps up. From the smallest level back to the base, each step blurs the level below with a 3 x 3 tent filter. It blends the result into its own level. The base then holds the light of every level, each with its share of the glow.
6. The final pass reads the base for each pixel, and blends it into the scene color before the tone mapping. It takes one linear read of the base. On Low the base is coarse, and on a canvas whose short side passes 256 pixels one of its texels spans more than 4 pixels. There the pass takes four taps of a smooth cubic filter instead, so a small, bright light such as the moon glows rounded, not square.

</details>

### The size of the base

The quality setting `bloomSize` sets the base's texels on the canvas's shorter side. It is 512 on the Medium, High and Ultra presets, and 64 on Low, which phones run. A smaller base has fewer levels. Its finest levels fold into the base with their shares, so the glow keeps its size, with a softer core. The base never takes more than half the shorter side of the drawn image. There its levels fall between the sizes that the weights stand for, so each weight goes to the two levels around its size. The glow then has the same width at any canvas size.

```ts
quality.set({ bloomSize: 256 });
```

A new `bloomSize` makes bloom's targets again. When frames take too long and bloom is on, the frame-budget governor halves the base once, after its shadow steps. Each level then draws into a corner of its target, so that step makes no target. [Quality presets](quality-presets.md) lists the governor's steps.

### What bloom costs

With the default weights, bloom draws 15 small passes: 8 steps down and 7 steps up. The final pass reads one texture for it, once a pixel, or four times on Low when the canvas's short side passes 256 pixels. Phone GPUs pay a fixed cost for each pass, so a smaller base, with fewer levels, saves the most there. Each halving of the base removes two passes. The targets exist only while bloom is on.

<details>
<summary>Technical details: what bloom costs</summary>

- A lower render scale makes the chain's work smaller only where half the drawn image has fewer rows than the base. A new scale makes no new target: each level draws into a corner of the target that it has.
- At 1920 x 1080, with a base of 512, bloom reads about 8.7 texels for each pixel of the canvas, over all its passes. At 2560 x 1440 it reads about 7.1, and at 3840 x 2160 about 2.9. On a phone's canvas of 540 x 932 at Low's base of 64, it reads about 5.2.
- Its levels hold 16-bit floats, whatever the scene color's format. In a smaller float format the rounding of the chain's many steps adds up, and the glow loses light. At 1920 x 1080 with a base of 512, the levels take about 5 MB.

</details>

## Depth of field

Depth of field blurs what lies in front of and behind the focus distance, as a camera lens does. Each pixel's blur is the circle of confusion of a thin lens, from the pixel's depth, the focal length, the aperture and the focus distance. The near field, what lies in front of the focus, and the far field, what lies behind it, blur apart.

![A low view across a chess board: the far king is sharp, and the near pawns and the string lights are blurred.](../images/concepts/post-processing/depth-of-field.webp)

Depth of field in the camera lens demo.

[The post-processing API](../api/post.md#depth-of-field) lists the settings, and [Cameras](../api/cameras.md#focal-length) the focal length. The [`dof.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/dof.rs) module draws the passes, and [`dof.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/dof.wgsl) gathers the blur.

```ts
camera.setFocalLength(85);
post.set({ dof: { aperture: 1.8, focusPoint: [0, 1, 0] } });
```

<details>
<summary>Technical details: how depth of field draws</summary>

1. The setup step reads four pixels of the scene's color and depth for each texel of a target at half the render size. It finds each pixel's blur, and writes their color with the smallest blur. In-focus color counts less in the average, so sharp detail does not bleed into the blur.
2. The gather reads a spiral of taps over a disk around each texel, or over a polygon when the aperture has blades. A tap adds to the far field only where both its own blur and the texel's reach it. It adds to the near field wherever its own blur reaches the texel. Both fields grow in as the blur does, so a floor that comes toward the camera blurs with no line across it.
3. A small tent filter smooths the gather.
4. The composite mixes the blur into each pixel of the scene's color at the render size. The pixel's own blur, read from the full-size depth, decides how much, and so does how much of it the near field covers.

</details>

- A sharp object in front of a blurred background keeps its edges, and its color never spreads into the background as a halo. A blurred object in front spreads over a sharp one behind it, as a lens shows it.
- With MSAA, the composite reads each pixel's nearest depth sample. An edge pixel's color is mostly the object in front, so where that object is sharp, its smoothed edge stays.
- Out-of-focus highlights draw as disks, or as polygons with `blades`. A round aperture turns its taps by a different angle at each texel. A small highlight then fills its disk with a fine grain, which more taps smooth.
- It runs after the custom effects and before bloom. Bloom then glows from the blurred image, and the final pass tone maps it. The outline's line stays sharp, as it draws in the final pass. While an effect reads bloom's chain with `effectBloom`, the chain reads the scene color before the custom effects and depth of field. Bloom then does not glow from the blurred image.
- Custom effects that would fold into the final pass draw in passes of their own while it is on, as while bloom is on.

### Where depth of field draws

The quality setting `dofSamples` sets the taps of the gather. Low sets it to 0, so depth of field draws nothing there even when the sketch turns it on. The engine keeps it off there because 16 taps take about 13% of a 60 Hz frame on an iPad at full render scale, and no Android phone could time it. A sketch that wants it on every device sets the taps too:

```ts
quality.set({ dofSamples: 16 });
post.set({ dof: { aperture: 2 } });
```

WebGPU's compatibility mode runs Medium at most, so it draws 22 taps, the most that path runs. More taps cost more and fill a wide blur more smoothly. A new tap count changes only the gather's settings, so it makes no GPU object.

### What depth of field costs

Depth of field adds three passes at half the render size and one at the render size. While it is off, it costs nothing: none of its passes run, and its shaders do not download until the first `post.set({ dof })`.

<details>
<summary>Technical details: what depth of field costs</summary>

The engine's effect cost test timed its scene on a MacBook Pro in Chrome, at 1920 x 1080. With WebGL2, depth of field added about 0.6 ms of GPU time per frame at 22 taps, and 0.9 ms at 43. With WebGPU and MSAA it added about 0.85 ms at 22 taps, and 1.3 ms at 43. Bloom costs about 0.8 ms on the same Mac.

- The gather reaches only as far as the frame's largest blur. A lens closed down to an aperture of 16 reads a smaller disk than one wide open.
- The scene's render pass keeps its depth for the setup and the composite, where it could be thrown away before.
- Its half-size targets take 8 bytes per texel. The setup's and the tent's share one texture, so the three take about 4 bytes per pixel of the canvas. The composite's target takes 8 bytes per pixel. They exist only while it draws.

</details>

## Motion blur

Motion blur draws the streaks that things leave on film while the shutter is open. It reads how far each pixel moved since the last frame, from the camera's move and the object's own, and blurs the picture along that line. It suits fast scenes only. A calm scene looks better sharp.

[The post-processing API](../api/post.md#motion-blur) lists the settings, and shows how a page honors a visitor's wish for reduced motion. The [`motion_blur.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/motion_blur.rs) module draws the passes, and [`motion_blur.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/motion_blur.wgsl) gathers the blur.

```ts
post.set({ motionBlur: { shutter: 0.5, maxBlur: 0.05 } });
```

<details>
<summary>Technical details: how motion blur draws</summary>

1. The setup step finds each pixel's streak. It takes the camera's part from the depth and the last view, and adds the object's part from the [motion target](render-graph.md#motion-vectors). It scales the sum to the time that the shutter is open, and caps its length.
2. Two steps reduce the streaks to tiles as wide as a streak can reach. Each tile keeps two streaks: its longest, and the one that reaches farthest across it.
3. A step joins each tile's streaks with those of its neighbors, so a tile next to a fast object knows that the object can reach into it.
4. The gather reads the color in pairs of samples at the render size. Half of them lie along the tile's longest streak. The other half lie along the pixel's own, or along the tile's second streak where the pixel's own adds nothing new. A sample behind the pixel counts as far as the pixel's own streak reaches. A sample in front of it counts as far as the sample's streak reaches.
5. Each sample counts for the share of the shutter's time that its surface covers the pixel, and only along its own direction. So two objects that cross each keep their own streak.

</details>

- A still object in front of a moving background keeps its edges. A moving object spreads over the still background behind it.
- An object that jumps to a new place draws no streak of its own. The motion pass judges the whole object by its origin, as the camera sees it. So an object that the camera follows stays sharp, and the tips of a fast rotor blur as its hub does.
- A pixel whose neighborhood does not move reads its color once and keeps it exactly.
- The samples start at a different offset in each pixel, so a few samples draw a fine grain and not separate ghosts. More samples make the grain finer.
- It runs after depth of field and before bloom, on linear HDR color. A bright light therefore draws a bright streak, and bloom glows from the streak.
- It works with MSAA, with FXAA and with [temporal anti-aliasing](#temporal-anti-aliasing), whose resolve runs before it on the sharp picture.
- An object that the sketch moves in fixed steps, with no movement in some frames, gets a streak in some frames only. Move it in every frame, or interpolate between the steps.
- The picture holds no color for what a moving object hides. Inside the object's soft edge, the blur fills in with the background from beside the object. Over a busy background and at a long shutter, the old outline can show faintly.
- Where three or more things cross in one small area, the blur follows two of their directions.
- Volumetric fog, particles and other blended surfaces write no motion of their own. They blur with the surface behind them.
- Custom effects that would fold into the final pass draw in passes of their own while it is on, as while bloom is on.

### Where motion blur draws

The quality setting `motionBlurSamples` sets the samples of the gather: 6 on Low, 10 on Medium, 16 on High and 24 on Ultra. Each preset draws streaks of the same length. A new count changes only the gather's settings, so it makes no GPU object. At 0, motion blur draws nothing:

```ts
quality.set({ motionBlurSamples: 0 });
```

Some WebGL2 devices cannot draw the motion target, for the reasons in [Temporal anti-aliasing](#temporal-anti-aliasing). Motion blur still draws there, from the depth and the camera's last view. The camera's moves then blur the still scene, and an object's own motion adds no streak.

### What motion blur costs

Motion blur adds two passes at the render size and three on small targets. The motion pass also draws the objects that moved. While it is off, it costs nothing: none of its passes run, and its shaders do not download until the first `post.set({ motionBlur })`.

## Automatic exposure

Automatic exposure adapts the picture to the scene's brightness, as an eye or a camera does. A meter on the GPU reads the color that the final pass reads, in the same frame. It writes the adapted exposure into one texel, and the final pass multiplies the color by it before FXAA, the vignette and the tone curve. The [`exposure.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/exposure.rs) module meters the image, with [`exposure_histogram.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/exposure_histogram.wgsl) and [`exposure.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/exposure.wgsl).

![A stone hall and a pool under a blue sky, lit after automatic exposure adapted to the scene.](../images/concepts/post-processing/auto-exposure.webp)

The stone hall with automatic exposure on.

```ts
post.set({ autoExposure: { minEv: -6, speedDown: 0.7 } });
```

[The post-processing API](../api/post.md#automatic-exposure) lists the settings. The meter works in four steps:

1. It reads the brightness of each sample of the image in stops: the base-2 logarithm of its luminance over middle gray, 0.18. Each sample counts with its center weight.
2. It adds the samples to 128 bins of a quarter stop each, from -16 to +16 stops.
3. It takes the weighted mean of the bins, or with `metering: 'percentile'` the mean between two shares of the total weight. So a bright window or a black corner moves the exposure less.
4. It moves the stored exposure toward that result, within `minEv` to `maxEv`, at `speedUp` stops per second while the scene grows brighter, and `speedDown` while it grows darker. Within one stop it slows down, so it settles without a jump.

- The scene draws at the camera's exposure, and the eye adapts from there. The adapted exposure multiplies the scene's color, bloom's glow and the effects that fold into the final pass. Custom effects, depth of field and bloom's threshold see the camera's exposure.
- The first frame that meters takes its result at once. So a scene starts adapted, and hold mode's one frame shows the adapted image, the same in every run.
- The scene color holds the camera's exposure, a 16-bit float with its full precision from about 2^-14 to 2^15. The default range of 4 stops either way loses nothing that shows. A scene that adapts much further does best with the camera's exposure near the middle of its range.

### Where the meter runs

The quality setting `exposureMeter` picks one of two meters:

| Meter | How it meters | Where |
| --- | --- | --- |
| `'histogram'` | A compute step reads a grid of 128 samples on the render size's short side, one filtered tap each, and bins them in workgroup memory. A second step meters the bins and stores the exposure. | WebGPU, core and compatibility mode, on Medium and above |
| `'downsample'` | A full-screen step draws 16 x 16 cells, each the mean of 16 filtered taps. A second step draws one texel: its one fragment bins the 256 cells and meters them, and a copy stores the result. | WebGL2, which has no compute shaders, and the Low preset on every path |

Both meters take the same settings and meter the same way. The downsample's cells average their part of the image first, so its percentiles are coarser.

It needs HDR color, as bloom does. In WebGPU's compatibility mode with MSAA, turning it on moves the engine to HDR color with FXAA. On a device with no HDR target it stays off, and development builds warn once.

### What automatic exposure costs

The meter adds two small steps and reads only a grid of the image, so its cost hardly follows the canvas's size. While automatic exposure is off, it costs nothing: none of its steps run, the final pass skips its texel, and its shaders do not download until the first `post.set({ autoExposure })`.

## Local exposure

Local exposure brings the dark and the bright places of one picture closer together, so a shaded lane and the sky above it both show detail. It works on the brightness around each pixel, not on the pixel alone. A tone curve that lifts dark pixels also lowers the contrast between them. Local exposure lifts a dark place as a whole, so the texture of a wall inside it keeps its contrast. [The post-processing API](../api/post.md#local-exposure) lists the settings.

```ts
post.set({ localExposure: { shadows: 0.7, highlights: 0.85 } });
```

Three small steps run each frame, after automatic exposure's meter and before the final pass. The [`local_exposure.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/local_exposure.wgsl) shader holds them:

1. **Light.** An image of 240 x 140 texels takes the mean brightness of the picture, in stops from middle gray, after the automatic exposure's factor.
2. **Grid.** The values go into a bilateral grid: 24 x 14 cells across the picture, times 16 slices, one for each stop of brightness. A cell of a slice holds only the pixels near that place that are about that bright.
3. **Atlas.** One texture takes the grid, blurred over neighboring cells and slices, and beside it a wide blur of the light image that knows no edges.

The final pass then finds the brightness around each pixel. It reads the grid at the pixel's place and at the pixel's own brightness, so a dark wall reads other dark places near it and not the sky behind it. It takes 95% of that and 5% of the wide blur. A larger part of the wide blur would draw a dark ring on a wall around a bright window. The pass moves that brightness toward middle gray by the settings' shares, and the pixel keeps its own difference from it.

A picture taller than it is wide takes the same sizes turned by a quarter.

### Where local exposure runs

- **Custom effects, depth of field, motion blur and temporal anti-aliasing** draw before it. It measures the picture that they leave.
- **Automatic exposure** meters the same picture, without local exposure. So the two cannot drive each other up and down.
- **MSAA** resolves before it, and **FXAA** compares the light that the scene drew. So neither sees an edge that local exposure changed.
- **Bloom** reads the scene without local exposure. The final pass adds the glow after it.
- **The vignette, the tone curve, the outline, the color grading table and the dithering** come after it.
- **Below the whole canvas's render scale**, the first of the final pass's two steps applies it, and the second scales up the result.
- **A material with `toneMapped: false`** keeps its display color ([Materials that keep their display color](color-management.md#materials-that-keep-their-display-color)).
- **Several views on one canvas** count as one picture. The wide blur reaches over the edge between two views, by about a quarter of the canvas's shorter side.
- **A frame** depends on nothing from the frame before. So a camera cut needs no reset, and hold mode draws the same picture in every run.

It needs HDR color, as bloom does. In WebGPU's compatibility mode with MSAA, turning it on moves the engine to HDR color with FXAA. On a device with no HDR target it stays off, and development builds warn once.

### What local exposure costs

The three steps have a fixed size, whatever the canvas and the preset. Together they read about 1.65 million texels a frame, which is 1.1 for each pixel at 1600 x 900 and 0.8 at 1920 x 1080. The final pass reads 3 more texels for each pixel. The three textures take 0.4 MB. While local exposure is off, none of its steps run and the final pass skips its reads. Its shaders download and its textures are made at the first `post.set({ localExposure })`. The textures stay after that, so it turns on again without a pause.

## Custom effects and tone curves

A sketch adds effects of its own with `post.addEffect`. Each is a WGSL function that the engine calls for each pixel, in a full-screen pass of its own. [Custom passes](../guides/custom-passes.md) shows how to write one. The [`effects.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/effects.rs) module draws the passes, and [`effect.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/effect.wgsl) holds the function's entry.

```ts
const warm = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    return vec4f(input.color.rgb * vec3f(1.1, 1.0, 0.9), input.color.a);
}
`;

post.addEffect({ wgsl: warm });
```

- Effects run after the scene passes and before depth of field and bloom, on linear HDR color after the exposure. Light that an effect adds can glow, and the tone curve maps it with the rest.
- Each effect reads the color that the effect before it wrote. It can read any pixel, and the scene's depth on every GPU path.
- Effects run from the lowest `order` to the highest, at most 8 at once.
- An effect that calls `effectBloom(input.uv)` reads a level of bloom's chain, and `bloomLevel` names which level, from 0 for the narrowest glow. A level's width is the same share of the picture's shorter side at any canvas size and render scale: where the chain draws no level of that size, the effect gets a mix of the two around it. The chain then draws before the effects, from the scene color rather than from their output, and the final pass still blends its glow into the picture after them.

  A streak, a glare or a halo reads the level that suits its width instead of blurring the picture again. Such an effect draws in a pass of its own, as an effect with textures does, and a level that the chain does not draw reads black.
- Two targets of the render size serve all the effects. The render graph lets them share memory, because each effect's target lives only until the next effect has read it.
- A full-screen pass reads and writes 8 bytes per pixel. The engine joins an effect that reads only its own pixel into the pass of the effect before it, at every render scale. The last of these passes folds into the final pass only while bloom, depth of field and FXAA are off. A render scale that can drop below the whole canvas also stops the fold ([below the whole canvas's render scale](#below-the-whole-canvass-render-scale), [Custom passes](../guides/custom-passes.md#cost)).

A custom tone curve replaces the built-in curves. Its WGSL declares `fn toneCurve(color: vec3f) -> vec3f`, and `post.set({ toneMapping })` takes it. The final pass calls it in place of the built-in curve, after FXAA and bloom, and before the sRGB encoding, the grading and the dither.

## Ambient occlusion

Ambient occlusion darkens the light that comes from all around where nearby surfaces hide a surface from it. That happens in corners, in creases and under objects that rest on the ground. It counts the sectors of the sky that the depth samples around each point hide, at half the render size.

![A scene without and with ambient occlusion: dark creases under the spheres and behind the boxes.](../images/concepts/post-processing/ambient-occlusion.webp)

Ambient occlusion with a wider radius than the default (radius 0.8, scale 1.5).

```ts
post.set({ ao: { radius: 0.5, intensity: 1 } });
```

The [post-processing API](../api/post.md#ambient-occlusion) lists the settings and their defaults. The [`ao.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/ao.rs) module draws the targets, [`ao.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/ao.wgsl) holds the search over the depth, and [`gtao.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/gtao.wgsl) reads the result in the opaque pass.

<details>
<summary>Technical details: how ambient occlusion draws</summary>

1. The depth prepass draws the opaque objects' depth. Ambient occlusion turns the prepass on while it draws.
2. A first step copies the depth of one pixel under each texel.
3. The horizon step rebuilds each surface's normal from the depth around it. Then it searches a few slices around the view for the surfaces that hide the sky. Each sample's depth follows the surface's slope from the one depth that its texel holds. It treats each sample as a slab as deep behind its surface as `ao.thickness`, cuts the sky over the point into 32 sectors of equal light in each slice, and counts the sectors that no slab hides. A sector counts in full near the point and not at all at the radius, with a fade that follows the slab's depth where a span is wide. Three samples in a row on one straight surface count as one surface, so a floor seen at a low angle leaves no gaps of sky between its samples. A hash picks part of a sector's share at each texel, so the denoise below averages it.
4. A blur over the 5 x 5 texels around each texel smooths the result along each surface, and keeps it apart from other surfaces. The search turns its slices by a different angle at each texel of a repeating 5 x 5 pattern, so on an even surface the blur takes each angle once and the noise averages out, and the hash of a partial sector spreads its share over the same texels. A texel counts only when it lies near the surface's plane, within a share of the surface's distance from the camera, so the front of a box keeps its own shade before the wall behind it, at any scale of scene.
5. The opaque pass reads the four texels around each pixel, and darkens its ambient light. The texels whose depth lies near the pixel's own get the most weight.

</details>

- It darkens only the ambient light, and the light that light maps add. Direct light and highlights keep their strength, so a surface in the sun keeps its sunlight in a corner, as in the real world.
- Blended objects draw over the surfaces that ambient occlusion saw, so they take none.
- A thin object far away, such as a blade of grass, covers only a texel or two. The horizon step cannot know which way that surface faces, so the texel takes the mean occlusion of the surfaces around it where that is brighter. Without this, short grass on open ground stands in dark dots. The floor of a narrow gap lies below the surfaces around it, so it keeps its shade.
- On every GPU path, the depth prepass holds the masked surfaces of the standard and basic materials, with their relief. It holds their levels of detail while they fade too, so ambient occlusion sees them. A masked custom material whose shader does not name its mask stays out.
- Where the prepass leaves a surface out, ambient occlusion may see only what lies behind it. Such a surface takes the occlusion only where ambient occlusion saw a surface at its own depth, such as a leaf on the ground. A petal in front of grass takes none of the grass's occlusion.

### Where ambient occlusion draws

The quality setting `aoScale` sets the size of ambient occlusion's targets, as a share of the render size each way. The High and Ultra presets, which desktops start with, draw at half size. Low and Medium, which phones and tablets start with, set 0, so ambient occlusion draws nothing there even when the sketch turns it on. Half-size ambient occlusion measured 7.5 to 14.4 ms on a Pixel 7 Pro, a large share of a 60 Hz frame, so phone and tablet presets keep it off until a cheaper technique fits. A sketch that wants it on every device sets the scale too:

```ts
quality.set({ aoScale: 0.5 });
post.set({ ao: {} });
```

Ambient occlusion needs no HDR color, so it draws on the 8-bit path too. Its targets hold floats, which WebGL2 draws into only with the `EXT_color_buffer_float` extension. On a WebGL2 device without it, ambient occlusion stays off, and development builds warn once in the console.

### What ambient occlusion costs

Ambient occlusion adds the depth prepass and three small passes at half the render size. It also adds four texture reads to each pixel that the opaque pass shades. Its targets follow the render scale, so a lower scale costs less. `aoScale: 0.25` draws at a quarter of the render size each way, with softer occlusion, and its steps then find a quarter as many texels. When frames take too long, the frame-budget governor takes that step, and draws no occlusion at all if the frames still run long.

<details>
<summary>Technical details: what ambient occlusion costs</summary>

The engine's ambient occlusion scene ran on a MacBook Pro in Chrome, at 3,024 x 1,518 pixels. There the earlier three.js-style search added 2.42 ms of GPU time per frame, and 1.18 ms at a render scale of 0.5. three.js's `GTAOPass` added about 5.3 ms to the same scene and canvas, more than twice as much. On the S6 benchmark page at High, the bitmask search raises the frame's GPU time by about 1.4 ms over that search, from 11.00 to 12.37 ms.

- Its targets take 20 bytes per texel at half size, 5 bytes per pixel of the canvas. They exist only while ambient occlusion draws.
- The depth prepass costs a second pass over the opaque objects' vertices. In a scene with many vertices it adds time of its own. [Quality presets](quality-presets.md#the-depth-prepass) says when the prepass pays.

</details>

- Turning ambient occlusion on or off adds or removes passes. The scene keeps drawing without the new pass until its pipelines are built, so the occlusion shows a few frames later.

## Capsule shadows

Capsule shadows draw a soft dark patch on the ground and on walls near a person, or near another upright object, that the scene gives as a capsule. Without the patch, a person in shade seems to float. The shadow map draws the sun's shadow already, so the patch darkens the sky's light and the bounce light alone.

```ts
scene.setCapsuleShadows(capsules, count);
scene.setCapsuleShadowStrength(0.6);
```

The array holds seven numbers for each capsule: the two ends of its segment, then its radius. One upright capsule with a radius of about 0.25 m is enough for a person some meters away. Two legs and a body read better near the camera. [The Scene API](../api/scene.md#capsule-shadows) describes both calls.

The patch is darkest beside the capsule and fades to nothing about 1.5 m from its surface. A scene that gives no capsules adds no pass, no pipeline and no shader variant. The shader downloads when the sketch first gives capsules, or when it raises the strength above 0.

<details>
<summary>Technical details: how capsule shadows draw</summary>

1. Ambient occlusion's steps copy the scene's depth at half the render size, rebuild each surface's normal from the depth around it, and blur the occlusion. Capsule shadows draw after the blur, into the first channel of the same target.
2. Each capsule draws the far sides of one box around its segment, grown by its radius and the reach. They cover each pixel of the box once, also while the camera stands in the box or its far plane cuts it. Each pixel rebuilds the surface's position from the depth copy and takes its normal from the horizon step.
3. The pixel finds the point of the capsule's segment nearest to the surface, and treats it as the center of a sphere of the capsule's radius. The hidden share of the light is the cosine between the normal and the direction to the center, times the sphere's share of the sky. It fades to nothing at the reach.
4. The pass blends with the smaller of its value and the target's, and writes only the first channel. Where ambient occlusion already darkened a surface, the darker of the two counts, so one shade is never counted twice. The depth, the reflection length and the contact shadows stay as the blur wrote them.
5. A surface on or near the capsule's own surface keeps its light, and its normal faces away from the segment, so a person does not darken their own body. The hidden share fades in from nothing over about 8 cm from the capsule's surface, so a capsule that touches a surface leaves no hard ring.

</details>

- It draws on every quality preset, with or without ambient occlusion. Where ambient occlusion is off, its steps still draw the depth copy and the normals at half size, without the search for occlusion.
- It needs float render targets, as ambient occlusion does. On a WebGL2 device without `EXT_color_buffer_float`, the shadows stay off and development builds warn once in the console. They stay off too on a page whose `leaveOut` names `'screen_light'`, where a development build throws [E1449](../errors/E1449.md).
- What it costs: a pixel inside a capsule's box reads the depth copy and the normal once at half size, and does the arithmetic of one capsule. Pixels outside every box cost nothing.
- Where ambient occlusion, the sun's contact shadows or bounce light draws already, as on High and Ultra, the capsules add only that pass. Elsewhere, as on Low, the first capsule also adds the three half-size steps, and on WebGPU the depth prepass. They leave with the last capsule.
- The first capsule's pipelines build while the scene keeps drawing without the patch. People who walk out of the sketch's list and back build none again.
- The pass is screen-space and tests no occluder. A wall in front of a capsule takes no patch, because the wall's face looks away from the capsule. The floor on the camera's side of the wall takes a faint patch when the capsule is within its reach. A probe on WebGL2 at 480 x 270 measured up to 5 levels of 255 with the capsule 0.10 m behind the wall, 2 levels at 0.30 m and 1 level at 0.60 m.
- Give capsules only for the people near the camera. A patch 60 m away covers a few pixels, and its box still draws.

## Screen-space reflections

Screen-space reflections make shiny opaque surfaces reflect what the screen shows along their mirror direction. A wet street shows the lamps and windows above it, a polished floor the furniture on it, and a metal pipe the wall beside it.

![Puddles that mirror lit windows and neon signs.](../images/concepts/post-processing/ssr-wet-street.webp)

Screen-space reflections in the wet street demo.

```ts
quality.set({ ssrScale: 0.5 });
post.set({ ssr: { maxDistance: 50, thickness: 0.5 } });
```

The [post-processing API](../api/post.md#screen-space-reflections) lists the settings and their defaults. The [`ssr.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/ssr.rs) module builds the pyramid and the trace, and [`ssr.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/ssr.wgsl) and [`lib/ssr.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/ssr.wgsl) march the ray.

A reflection takes the place of the environment's reflection where its ray hits the screen. It fades into the environment's reflection where the ray leaves the screen, hits nothing, turns back toward the camera or nears `maxDistance`. Rough surfaces blur through the copy's mip levels with no noise, so the reflections stay steady from frame to frame.

<details>
<summary>Technical details: how screen-space reflections draw</summary>

1. The depth prepass draws the opaque objects' depth, and a first step copies the depth of one pixel under each texel, as for ambient occlusion.
2. Six small steps build a depth pyramid. Each texel of a level keeps the nearest depth of the four texels under it, so a level shows where nothing stands in front of a ray.
3. The trace rebuilds each surface's normal from the depth, and marches its mirror ray through the pyramid. Where a cell holds nothing nearer than the ray, the ray crosses the whole cell and climbs to a larger one. Where it does, the ray drops to a smaller cell, until it meets a surface. A hit counts only where the ray passes no further behind that surface than `thickness`. The trace keeps the ray's length.
4. The opaque pass casts each pixel's own reflected ray, along its shading normal, for the length of the hits around it. So a normal map's ripples bend the reflection. It reads the frame before's colors where the ray ends, from the copy of the opaque colors that transmission samples too. The rougher the surface and the longer the ray, the blurrier the mip level it reads.

</details>

### Where screen-space reflections draw

The quality setting `ssrScale` sets the size of the trace's grid, as a share of the render size each way. High and Ultra draw at half size, and Medium at a quarter. Low, which phones start with, sets 0, so phones keep the environment's light even when the sketch turns the reflections on. `ssrSteps` sets the most steps of each ray's march: 24 on Medium, 48 on High and 64 on Ultra. Rays that cross much of the screen need more steps.

Screen-space reflections and ambient occlusion share one grid, at the larger of their scales. The trace keeps its own scale on that grid: at a quarter beside half-size ambient occlusion, contact shadows or bounce light, it casts one ray for each block of 2 x 2 texels, so it costs what a quarter costs. Like ambient occlusion, the reflections need float targets, which WebGL2 draws into only with the `EXT_color_buffer_float` extension. On the 8-bit path the copy holds display color, so the reflections look a little grayer there.

### What screen-space reflections cost

The reflections add the depth prepass, the depth copy, six small steps for the pyramid, the trace and the copy of the opaque colors with its mip levels. Transmission shares that copy. While the reflections are off, the frame has none of these passes or targets, and the shaders download only when a sketch first turns them on. When frames take too long, the frame-budget governor lowers `ssrScale` to a quarter, in the step after ambient occlusion's.

<details>
<summary>Technical details: what screen-space reflections cost</summary>

The opaque pass reads four texels of the screen texture at each pixel, the same reads that ambient occlusion and contact shadows use. It adds one filtered read to each pixel of a smooth enough surface.

The engine's benchmark scene of 100,000 boxes over a polished floor ran on a MacBook Pro in Chrome. With WebGPU, the reflections added about 0.7 ms of GPU time per frame on Medium, at a quarter of the render size. On High, at half the size, they added about 1.8 ms. On WebGL2 they added between 0.25 and 1.24 ms. They added no CPU time beyond the noise.

- The trace's targets follow the render scale, and a new scale makes no new target. The pyramid takes about 5 bytes per texel of the grid, and the trace 8.

</details>

## Screen-space bounce light

Screen-space bounce light adds one bounce of the indirect light that the camera's view shows. A red wall throws red light onto the floor beside it. A green wall throws green light onto the other side. The environment's light is one color for every direction, so it cannot show that.

![A room without and with bounce light: with it, the floor turns red and green near the walls.](../images/concepts/post-processing/bounce-light.webp)

Bounce light off and on.

Bounce light needs no `post.set` call. The High and Ultra presets draw it on WebGPU and WebGL2. While it draws, the depth prepass runs too. `quality.set({ bounceRays: 0 })` turns it off.

A surface's screen color holds its specular light too: the sky that a metal reflects, or a glossy floor's reflection of the room. The gather takes only the light that a surface sends every way. The depth prepass writes each lit surface's diffuse share into a one-byte target at the render size, in the same pass that writes its depth, so it matches the depth the gather reads. The share is one minus the metalness, times the roughness: a metal sends none of its color as diffuse light, and a smooth surface concentrates its color into a specular reflection. The gather weights each sample by that share and by the sample's Fresnel. A metal's or a glossy floor's reflection is therefore not bounced as diffuse light. A mirror's color holds what it shows this view alone, so the gather still leaves out what lies on the plane of a mirror view: the first two mirrors of a scene, and water's reflection among them.

The light draws on ambient occlusion's grid, at half the render size, and it reuses that feature's depth copy and normals. The [`bounce.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/bounce.rs) module draws the pass, and [`bounce.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/bounce.wgsl) traces the light:

1. The trace samples a disk of screen texels around each surface, almost half the grid wide. A wall beside a floor then shows its upper part. A sample whose surface lies above or beside it takes the color that the frame before showed there, weighted by the cosine of the sample's direction and by the sampled surface's diffuse share. The surface must lie in the hemisphere and within reach. The trace reads that color from the copy that screen-space reflections read too, and the share from the depth prepass's one-byte target.
2. A denoise blurs the traced light in two passes, the second over texels that lie farther apart. Each texel takes light only from its own surface, by the distance from its plane and by its normal, as ambient occlusion's denoise does. Light therefore does not bend around a corner. A very bright texel counts less in the blur, so a small lamp leaves no bright dots on the surfaces around it. It also throws a little less light onto them than it would in full. Light that only a few samples found fades, so it leaves no faint patches.
3. The opaque pass adds the light to the ambient light. The light takes the place of the environment's diffuse light by its share. Where the rays left the screen or hit nothing, the environment keeps that share.

```ts
quality.set({ bounceRays: 8 });
```

- The quality setting `bounceRays` is the number of rays each texel casts: 0 draws none. High sets 4 and Ultra 8. Low and Medium set 0. A change takes effect during play and makes no GPU object.
- The light is one frame behind the scene, as screen-space reflections are. The first frame after it turns on shows none.
- The light rests while it shows nowhere, as over an open floor or in a scene of gray objects that stand far apart. After about 150 frames in which it changes almost no pixel, it fades out over 24 frames, and the engine then draws none of its passes. Every 30 frames, the engine looks at the light again for two frames. When it shows, it fades in over 24 frames, so at 60 frames a second a new red wall lights the floor within a second. The settings and the shaders stay as they are, and a rest makes no GPU object. A view in which nothing moves draws the light too, until the engine stops drawing it. Held frames and replays never rest, so a test picture always holds the light.
- The light draws nothing on the 8-bit path, whose copy holds display color. Compatibility mode with MSAA draws that path until a feature moves it to HDR color.
- A scene with a plain [light probe grid](environment.md#light-probe-grid) draws no bounce light. The grid already holds that bounce, with the validity and sky-occlusion terms that the screen cannot supply. Beside a grid with a live bounce, the light draws. It takes the place of the grid's own bounce first, and of the grid's sky light only past that.
- The cost follows the render scale, because the grid does. On WebGL2 the surface term's one-byte target adds a resolve at the canvas size, which the render scale does not shrink. The light is part of the preset table, so a page pays only where the preset asks for it.

### What screen-space bounce light costs

The light costs three passes at half the render size and a few texture reads in the opaque pass. At 1920 x 1080 on a Mac it added 2.5 ms at High and 1.3 ms at Ultra on WebGPU. At half the render scale it adds about a millisecond. Ultra's eight rays measured a little less than High's four. The gap is within the spread between runs, so expect about the same cost on both.

A scene where the light shows nowhere pays this for the first few seconds alone. While the light rests, its passes and the color copy that it reads cost nothing, except in the two frames of 30 that look at it. The copy stays while glass or screen-space reflections draw. The depth prepass and ambient occlusion's depth and normals stay too.

## Outlines

Outlines draw a crisp line around the meshes that `setOutlined(true)` marks. The [`outline.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/outline.rs) module draws the line, and [`outline_mask.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/outline_mask.wgsl) draws the mask:

1. The mask pass draws the outlined meshes from the camera into a mask of the render size. Its depth test reads the depth that the scene passes drew, so it knows which parts other objects hide. Each mesh draws twice: once to mark all of it, and once to mark the parts that nothing hides.
2. The final pass reads the mask at each pixel and at 8 places on a circle of the line's width around it. Outside the outlined meshes, a pixel near a marked part is on the line. The line takes `color` beside a part that nothing hides, and `hiddenColor` where every part beside it is hidden.
3. The final pass paints the line after the tone mapping and before the color grading, so the line shows its colors exactly.

![A box and a half-hidden ball outlined in white, then in orange with a blue line over the hidden part.](../images/concepts/post-processing/outline.webp)

An outline, and an outline with a second color where the object is hidden.

[The post-processing API](../api/post.md#outlines) lists the settings.

- The line has no blur, so it ends as sharply as the meshes' own edges. FXAA does not smooth it, because the final pass draws the line after FXAA. So its edges show small steps on every preset below Ultra, and MSAA smooths them. Its width counts pixels of the canvas, so it stays sharp at every pixel ratio and render scale.
- The mask pass culls the outlined meshes with the camera's view on its own, so outlined meshes out of view cost nothing.
- The mask pass finds the hidden parts from the depth that the scene passes drew, so it draws no other object again.
- The 8-bit path draws the same line as the HDR path.
- While nothing is outlined, the mask pass and the mask are off, so turning outlines on costs nothing until a mesh is outlined.

### What outlines cost

Outlines draw the outlined meshes twice into the mask. The mask takes 4 bytes per sample of the render size, and a resolved copy with MSAA. The final pass then reads the mask once at each pixel, and 8 more times outside the outlined meshes. No other pass runs, apart from a culling pass for the outlined meshes on WebGPU. The scene's depth stays in memory after the scene's render pass, where it could be thrown away before. On a phone's GPU, which keeps the depth on chip, that costs a write of the depth to memory.

## Color grading and the vignette

A color grading table, from a `.cube` or a `.3dl` file through `assets.loadLut` or from numbers through `assets.lutFromData`, maps each display color to a graded color. The vignette darkens the picture toward its edges. The [`grading.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/grading.rs) module bakes the grading table, and the final pass applies both. [The post-processing API](../api/post.md#color-grading) lists their settings.

![The grading test scene with a grading table, and with a vignette.](../images/concepts/post-processing/vignette-and-grade.webp)

A grading table and a vignette on the same scene.

- The vignette multiplies HDR color before the tone mapping, as Filament, Unity's URP, Bevy and Babylon.js do. Bright corners then darken as dark corners do, and never turn gray.
- The grading controls work on display color, after the tone mapping, as most grading tools do. A `.cube` or `.3dl` table works there too: grading tools make tables for display color, so they look as their authors made them.
- Both draw on every GPU path, with HDR color or without it, as [Post-processing API](../api/post.md#vignette) says.
- They are settings of the final pass, not passes of their own. Turning one on builds no pipeline, so the picture changes in the next frame with no pause.
- Each table is a 3D texture, read with one filtered texture read per pixel. The vignette costs a few operations per pixel.
- The grading controls' table holds 32 texels a side, and the final pass takes the square root of a color before it reads the table, which places the texels closer together toward black where a grade's curve is steepest.

  A job worker computes the table's texels, so a value that changes stalls no frame. The frame that lands a bake uploads the table, 256 KB. The table keeps the worker's whole range, past white, and the canvas clips it, so a color that crosses white inside a texel's cell still matches the grade.

## Sharpening

Sharpening makes edges and fine detail crisper, as a lens that is stopped down does. `post.set({ sharpen: 0.5 })` turns it on with half its strength, and it is off by default. The [`final_pass.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/final_pass.rs) module records the pass, and [`final.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/final.wgsl) sharpens the display color. [The post-processing API](../api/post.md#sharpening) lists its setting.

![A small patch of fine detail before and after sharpening, enlarged.](../images/concepts/post-processing/sharpen.webp)

Sharpening, enlarged 4 times.

- It works on display color, after the tone mapping and the sRGB encoding, as FSR 1's RCAS does at the end of its chain. Sharpening light before the tone curve lets a bright edge gain colored rings, so the engine sharpens what the canvas shows.
- RCAS is robust contrast-adaptive sharpening. Each pixel reads the four neighbors that cross it. The pass takes a share of them that grows where they form an edge, and shrinks it where the ring around the pixel is noise. Flat areas and grain therefore stay as they are. It also limits the result to the colors' own range, so no channel clips and no dark or bright halo appears.
- It draws at the whole canvas's render scale. A render scale below 1 sharpens its own upscale, so the value adds nothing there.
- While it is on, the frame draws the two steps that a lower render scale draws. The first step tone maps into the 8-bit target. The second reads that target, sharpens it, and draws the canvas. The sharpening therefore adds one full-screen pass.
- A still view keeps drawing while the sharpening is on. The sharpening draws in the moving frame's second step, so the history that a still view keeps is not sharpened.

## Dithering

An 8-bit canvas holds 256 steps of each color, and a smooth gradient between two close colors shows as bands. The final pass adds noise of up to one step to each pixel, so the bands break up into fine grain. This is dithering. It runs last, after the table and the vignette. [`final.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/final.wgsl) holds the noise.

- The noise has the shape of a triangle: values near 0 come most often. Its strength is then the same at every brightness. Noise of even spread still shows bands at some brightness levels, as Mikkel Gjoel showed in "Banding in Games" (2016). Filament and Unity's URP dither with triangle noise too.
- The noise is the same in every frame, so a still picture does not shimmer.
- The dither comes after every other step, so no later step shrinks it. In the dark corners of a vignette, where bands show first, it keeps its full step.
- On the 8-bit path the scene's shaders dither as they draw. The final pass then dithers again only where it changes the color, with a table.

## Still-camera accumulation

A still view goes through these steps:

1. Each frame draws the scene with the camera moved by a fraction of a pixel, and blends it into a kept 16-bit history.
2. After 63 blended frames, about a second at 60 frames per second, the history holds their average. Its edges and fine detail are smoother than any one frame's.
3. The thread that draws then takes frames without drawing them, so the GPU rests, and the canvas keeps the sharp picture.
4. The first frame that changes draws at once, as a moving view does, and the blending starts again.

![An edge without anti-aliasing and the same edge after a still camera blends its frames, enlarged.](../images/concepts/post-processing/still-accumulation.webp)

Still-camera accumulation, enlarged 4 times.

The engine finds a still view by comparing each frame's draw commands and uploaded values with those of the frame two frames before. It leaves out only the values that change on their own in every frame: the clock, the sub-pixel offset and the blend's weight. Anything else that changes counts as a change, so the picture never freezes while something moves. The sketch keeps running while the view rests, so `onUpdate` sees input and time as before. The [`still.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/still.rs) module decides when a view rests, and [`accumulate.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/accumulate.rs) blends the history.

- While the view blends, the final pass skips FXAA: the blended frames smooth the edges instead. With MSAA, each blended frame keeps its 4 samples.
- Meshes and sprites move by the sub-pixel offset. Lines, points and particles draw without it.
- A view starts to blend only once every pipeline is built, a compute pass's too. An object shown without a warm-up can skip its draws while its pipeline builds, and the blend would leave it faint until the view moved. On WebGL2 without `KHR_parallel_shader_compile`, new objects during play make a still view wait until the whole compile queue is empty, hidden objects' programs included: on Creek on a Pixel 9 that took up to about 100 seconds. The view draws full frames meanwhile.
- When a new version of a pipeline takes over in play, such as the one with the soft edges of the sun's shadow, the view starts to blend again. The blended picture then holds no frame of the old version.
- Some views never blend. Their picture can change on the GPU alone, or with the clock alone, or the blend would mix what it cannot average. Those views draw every frame as before. Views with bloom, outlines, automatic or local exposure, screen-space reflections, temporal anti-aliasing, volumetric fog, particles or custom effects never blend. Nor do views with custom materials, a material with `toneMapped: false` on the HDR path, the physical sky or sharpening. A canvas that keeps its alpha, and the 8-bit color path, never blend either.
- The history is one 16-bit target the size of the canvas: 8 bytes per pixel, about 17 MB at 1920 × 1080.
- A change of an [overlay](../api/overlays.md) alone keeps the collected samples. Four things collect them again: an object that joins or leaves the overlay's layers, an overlay that comes or goes, new vertices of a mesh, and a texture or a material that the overlay shares with the scene.
- Hold mode, and so the image tests, draws without it. The option `createEngine({ still: false })` and the page switch `?still-camera=off` turn it off.

## Temporal anti-aliasing

The still-camera accumulation smooths a view that rests. A moving camera gets no such help, so fine detail can shimmer as the camera turns. Temporal anti-aliasing reprojects the frame before with the camera's motion and each surface's own motion, then blends it into a history. The resolve clamps that history to the colors around each pixel, and drops it where a surface uncovers. `post.set({ taa: {} })` turns it on, and `taa: false` turns it off. The [`taa.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/taa.rs) module draws the resolve, [`taa.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/taa.wgsl) blends it, and [`motion.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/motion.rs) writes the vectors it reads.

```ts
post.set({ taa: { feedback: 0.9 } });
```

- It is off by default, and no quality preset turns it on. At rest, the still-camera accumulation and MSAA draw the sharper, cleaner picture. It suits a moving camera, which the still-camera accumulation cannot help. The engine's test also measured it softer than the presets, and smearing thin lines and grass that move. At High on WebGPU it keeps about 85% of the preset's sharpness on thin lines and 78% on grass under a still camera, and 81% and 69% as the camera turns slowly.
- It draws only with HDR color. On WebGL2 it also needs the motion target, which needs 32-bit float render targets and two-channel 16-bit float targets. Without them it stays off, with no warning. Some WebGL2 devices cannot draw the motion target, so temporal anti-aliasing stays off there.
- Its offsets come from the frame number, not the clock, so a replay, a held frame and a capture draw the same picture on every run.
- It turns the still-camera accumulation off while it runs. A debug view also turns it off.
- It trades sharpness for calm. Thin geometry that moves can smear, and a fast camera turn leaves a short trail. A lower `feedback` shortens the trail and smooths less.
- It spends GPU time on an opaque-only copy, a full-screen resolve and a copy into the history each frame. The phone path, `phone: true`, takes one depth sample from each of nine pixels, the pixel's own and its eight neighbors, and four history taps. Its test measured 1.4 to 2.0 ms on WebGPU in its thin scene, and 5.1 to 5.8 ms at WebGL2's Medium. Those times leave out the motion pass, which draws each surface that moves by itself.

<details>
<summary>Technical details: TAA on each GPU path</summary>

Each frame it adds three passes. The first copies the scene color after the opaque pass. The second resolves the blend into its own target. The third copies the resolve into the history that the next frame reads. It keeps four `rgba16float` targets of the render size: the opaque-only copy, the resolve's target and two histories. The motion pass adds an `rg16float` target, and a culling pass on WebGPU.

On WebGPU the resolve reads the motion target with MSAA. On WebGL2 it reads a copy of one depth sample. Where a device cannot draw the motion target, temporal anti-aliasing stays off.

</details>

## Effects on devices without HDR color

Bloom, depth of field, motion blur, automatic exposure, temporal anti-aliasing, custom effects and custom tone curves need the scene's linear color. So do the subsurface blur taps that the page or the sketch gives. Two kinds of device draw it with no float target at first, on the 8-bit path that [color management](color-management.md#the-8-bit-path) describes:

- WebGPU in compatibility mode with MSAA: this mode cannot multisample a float target. These features need HDR color: bloom, depth of field, motion blur, automatic exposure, temporal anti-aliasing, a custom effect, a custom tone curve and a reflection pass. So do volumetric fog with `fogSlices` above 0, and the subsurface blur taps that the page or the sketch gives. The first of them moves the engine to HDR color with FXAA, for the rest of its life. Meanwhile the last image stays on screen until the new pipelines are built. On a desktop that takes two or three frames. `engine.capabilities.hdr` reports the path that the engine started on.
- WebGL2 devices whose float targets fail the engine's test. Where only MSAA kept the device on the 8-bit path, a feature moves it to HDR color with FXAA, as compatibility mode does. Where no float target draws at all, they stay off, and the built-in tone curve stays. Development builds warn once in the console.

The devices that the engine was tested on all draw HDR color with WebGL2, and with core WebGPU.

## Related pages

- [The AAA look](../guides/aaa-look.md): every technique for the look of the best games, and the setting for each.
- [Post-processing API](../api/post.md): `post.set` and its settings, and `post.addEffect`.
- [Custom passes](../guides/custom-passes.md): how to write custom effects and tone curves.
- [Lens kit](../guides/lens-kit.md): one camera look, with grain, color fringes, an anamorphic
  streak and a speed blur in one effect, and the core's grade, sharpening and vignette.
- [Objects and transforms](../api/objects.md#mesh-calls): `setOutlined`.
- [Color management](color-management.md): HDR color, the final pass and the 8-bit path.
- [The render graph](render-graph.md): how the passes of a frame are declared and ordered.
- [Quality presets](quality-presets.md): `bloomSize`, `aoScale`, `dofSamples`, the depth prepass and the frame-budget governor.
- [The whole chain](https://github.com/null3d-engine/null3d/tree/main/examples/post-effects): bloom, ambient occlusion, an outline, depth of field, a vignette, sharpening and color grading in one neon alley.
- [Depth of field](https://github.com/null3d-engine/null3d/tree/main/examples/camera-lens): the focus racks across a chess board during a dolly zoom.
- [Motion blur](https://github.com/null3d-engine/null3d/tree/main/examples/motion-blur): a chair swing turns behind a lamp post that stays sharp.
- [Automatic exposure](https://github.com/null3d-engine/null3d/tree/main/examples/auto-exposure): a walk from a sunny courtyard into a dark hall.
- [Screen-space reflections](https://github.com/null3d-engine/null3d/tree/main/examples/wet-street): puddles that mirror the lit windows, the neon signs and a passing taxi.
- [Screen-space bounce light](https://github.com/null3d-engine/null3d/tree/main/examples/bounce-light): red and green walls that tint a gray floor and back wall.
- [Outlines](https://github.com/null3d-engine/null3d/tree/main/examples/picking): a click outlines the selected piece, and the hidden parts keep their own line.
- [Color grading tables](https://github.com/null3d-engine/null3d/tree/main/examples/compare/night-town): a city block whose color grade comes from a table, in both engines.
