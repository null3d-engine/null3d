# D-502: Motion blur

Status: proposed. Built: the setting, its passes and their shaders, on both GPU paths. The look and the GPU cost are being measured, and the owner's ruling is pending. Technique 26 of the technique review.

Summary: `post.set({ motionBlur })` blurs the camera's moves and moving objects along their streaks, with a tile-based reconstruction filter on linear HDR color, after depth of field and before bloom. The shutter is a fixed time in sixtieths of a second, so a streak keeps its length at every frame rate, and `maxBlur` caps it as a share of the image's height. It is off by default, and draws 6, 10, 16 and 24 samples on Low, Medium, High and Ultra.

## Question

The motion target holds each surface's own movement ([D-140](D-140-motion-vectors.md)), and nothing but temporal anti-aliasing and a debug view reads it. Which filter turns it into motion blur, where does it run in the chain, what does the setting mean, and what happens on a cut, on a pause and on a device without the motion target?

## Rule

- The better look wins ([hard rule 40](../../AGENTS.md#hard-rules)), within the frame budget of each preset.
- A still object in front of a moving one keeps its edge.
- A streak has one length at every frame rate, and never grows when the frame rate drops.
- A camera cut, a teleport, a paused engine and a frame without time draw no streak.
- Off, it adds no pass, no texture and no shader download.

## Options

### The filter

| Option | What it does | Verdict |
| --- | --- | --- |
| A: a radial blur toward the middle, as the lens kit's speed blur | A few samples along the line to the image's middle | Rejected. It fakes a forward drive only. A turning camera and a moving object do not blur |
| B: the average of several frames | Blends the last frames, as `AfterimagePass` does | Rejected. It leaves ghosts in place of streaks, and their distance follows the frame rate |
| C: samples along each pixel's own motion | One full-size pass | Rejected. A moving object keeps a hard edge, because the still pixels next to it do not know that it reaches them |
| D: a reconstruction filter over tiles (McGuire and others, 2012) | Tiles keep the longest streak near each pixel, and each sample counts by its depth and its own streak | Chosen, with the mirrored sample pairs of Jimenez (2014) and the second direction of Guertin and others (2014) |

### The shutter

| Option | What it does | Verdict |
| --- | --- | --- |
| A: a share of the frame's time, as a film camera's shutter angle | The streak covers half of each frame's motion | Rejected. At 20 frames per second the streaks are three times as long as at 60, so a slow device gets the strongest blur |
| B: a fixed time | The streak covers the motion of 1/120 of a second by default | Chosen |

### The place in the chain

It runs after temporal anti-aliasing, the volumetric fog, custom effects and depth of field, and before bloom. Temporal anti-aliasing needs the sharp picture, since a blurred history would blur again in each frame. A lens blurs before the shutter closes, so depth of field runs first. Bloom comes last, because a bright streak glows along its whole length.

## Decision

Five full-screen steps, in `motion_blur.rs` and `motion_blur.wgsl`:

1. **Setup**, at the render size: each pixel's streak in pixels, from its depth, the last view and the motion target, scaled to the open shutter and capped. It also writes the distance from the camera.
2. **Two reductions**: the longest streak of each tile. A tile is as wide as a streak can reach.
3. **Spread**: the longest streak of a tile and its eight neighbors.
4. **Gather**, at the render size: pairs of samples along the tile's longest streak and the pixel's own.

- **Cuts.** A frame draws no streaks after a new active camera, or a jump, a turn or a zoom that is much faster than the frame before. An object that crosses a quarter of the image's height in 1/60 of a second drops its own streak. `post.cut()` tells the engine of a smaller jump, and also starts the history of temporal anti-aliasing again.
- **Pause.** A frame in which no time passes has a closed shutter. A stopped engine keeps its last picture on the screen.
- **Without the motion target.** Some WebGL2 devices cannot draw it. The setup then reads a blank texture, so the camera's motion blurs and an object's own motion does not.
- **Presets.** The samples scale, and the length of the streaks does not, so each preset shows the same picture with a different grain. Low draws 6 samples.
- **Held pictures.** Hold mode draws the frame before the held one first, so that the held frame has motion to show. The thread that draws keeps two frames' lists, so such a session draws no settle frame.

## Data

The GPU cost comes from the `blur` plan of the device tests and `?effect=blur` of `tests/pages/effect-cost.ts`. No figure is recorded here yet.

## Look

The test scene `tests/pages/sketches/motion-blur-sketch.ts` holds a flying ball, a small bright lamp and a turning bar behind a still post. No verdict is recorded here yet.

## Consequences

- `post.set({ motionBlur })`, `post.cut()` and the quality setting `motionBlurSamples` are public.
- The engine does not turn the blur off for a visitor who prefers reduced motion. A sketch reads `preferences.reducedMotion`, and the documentation shows how.
- An object that a sketch moves in fixed steps, with no interpolation, gets a streak only in the frames that move it.
