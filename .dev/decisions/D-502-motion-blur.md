# D-502: Motion blur

Status: decided and built. The setting, its passes, their shaders, the motion blur demo and the tests are in place on all three GPU paths. The owner ruled for a small demo of its own and no motion blur in the Creek or the Island, and approved the demo's look. The GPU figures are provisional, and WebGL2 and phones have no figure. Technique 26 of the technique review.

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
2. **Two reductions**: two streaks of each tile, the longest and the one that reaches farthest across it. A tile is as wide as a streak can reach.
3. **Spread**: the same two of a tile and its eight neighbors.
4. **Gather**, at the render size: pairs of samples along the tile's longest streak, and along the pixel's own or the tile's second.

The gather differs from the papers in three ways, each for a fault that long streaks show:

- **A sample counts only along its surface's own direction.** The papers' weights take the part of a streak that lies along the sampled line. A ball next to a faster lamp then smears in the lamp's direction. Here a streak more than 20 degrees off the line adds nothing, and the tile's second streak gives such a surface a line of its own.
- **A sample counts for its share of the shutter's time.** A short streak among long ones meets few samples of the line, so each counts for more, up to three times. Without this, an object's soft edge is too faint outside its outline and too solid inside, and the outline shows.
- **What stands in front takes its share first.** The surfaces behind share the rest, and the pixel's own color fills what no sample covers. So a still background behind a moving object stays sharp.

The color behind a moving object is not in the picture. Its soft edge fills in with the background beside the object, so an outline can show faintly over a busy background at a long shutter.

- **Cuts.** A frame draws no streaks after a new active camera, a new shape of the canvas, or a jump, a turn or a zoom that is much faster than the frame before. `post.cut()` tells the engine of a smaller jump, and also starts the history of temporal anti-aliasing again.
- **Objects that jump.** An object whose origin crosses a quarter of the image's height in 1/60 of a second drops its own streak. The motion pass's vertex shader judges it, from the origin in this frame's view and in the last. It writes a mark into the motion target in place of a motion, and only while motion blur draws. The origin must also move as far as it would at one meter from the camera, because the origin of a first-person weapon may lie at the eye, where a hair's sway turns it all the way around. A test of each pixel's motion cannot do this: it takes the tips of a fast rotor for a jump, and the motion of an object that the camera follows. While both run, temporal anti-aliasing reads the mark as a history off the screen, so an object that jumped starts its history again.
- **Other views.** A split screen and a picture in picture draw over the camera's image and leave no depth or motion of their own. The setup leaves out their rectangles, whose texels then count as a still surface in front of everything. So those views stay sharp, and no streak crosses their edges.
- **Pause.** A frame in which no time passes has a closed shutter. A stopped engine keeps its last picture on the screen.
- **Without the motion target.** Some WebGL2 devices cannot draw it. The setup then reads a blank texture, so the camera's motion blurs and an object's own motion does not.
- **Presets.** The samples scale, and the length of the streaks does not, so each preset shows the same picture with a different grain. Low draws 6 samples.
- **Held pictures.** Hold mode draws the frame before the held one first, so that the held frame has motion to show. The thread that draws keeps two frames' lists, so such a session draws no settle frame.

## Data

The GPU cost comes from the `blur` plan of the device tests and `?effect=blur` of `tests/pages/effect-cost.ts`.

The figures below are provisional. They come from a production build of that page on a Mac with an Apple GPU, in Chrome 156, on WebGPU at 1920x1080 with the camera turning. Other work shared the GPU, so the times of single rounds jumped widely. Each figure is the time with the blur on less the time with it off, over 20 rounds of each in turns.

| Preset | From the fastest rounds | From the middle rounds |
| --- | --- | --- |
| Low | 0.5 to 0.6 ms | not usable |
| Medium | 0.5 ms | not usable |
| High | 0.9 to 1.0 ms | 1.5 ms, from the calmer of two series |

A later single round gave Low about as much added time as High. So these figures do not yet prove that Low costs less. WebGL2 and phones have no figure yet.

## Look

The test scene `tests/pages/sketches/motion-blur-sketch.ts` holds a flying ball, a small bright lamp and a turning bar behind a still post. Its pictures at 1600x900, on WebGPU at High and on WebGL2 at Medium, show:

- The post stays sharp beside and in front of the streaks. A scene with nothing in motion draws the same pixels with the blur on and off.
- A turning, a driving and a following camera streak the scene along their own directions. The ball that the camera follows stays sharp.
- A new active camera, a resize, a camera cut, `post.cut()` and an object that jumps leave no streak.
- The ball and the lamp streak alike at 30, 60, 120 and 240 frames per second. The turning bar differs a little. The motion of one frame is a straight line, so its direction lags the bar by half of the frame's turn: 15 degrees at 30 frames per second, and 2 at 240. Its length changes by about 1%.
- In front of a wall of one color, the bar and the ball fade smoothly at up to four times the default shutter. No tile shows, and no outline.

Three limits stay visible:

- Over a striped wall, a streak shows the stripes through it, and the object's old outline shows faintly. The picture holds nothing of the wall behind the object. The outline is faint at twice the default shutter and plain at four times.
- Medium's samples leave a fine dot pattern along streaked edges, on WebGPU and WebGL2 alike. High's do not at the default shutter.
- A very bright lamp in front of a wall that moves another way keeps a few bright specks at its edge.

## The demo's shutter

The motion blur demo turns its chair swing at 2.7 radians per second. A near chair crosses the view at about 10 meters per second, and the bulbs move at about 7.5. Its Shutter choice runs from 1/120 s to 1/15 s and starts at 1/30 s. At 1/30 s a near chair streaks about 6 per cent of the image's height, and the bulbs draw short arcs.

Shutters above 1 are past the range that looks smooth on High. High shows a faint dot pattern in long streaks. Low and Medium show a fine dot pattern also at the default shutter. A 5× crop at 1/15 s shows faint ghosted chair edges.

The default takes 1/30 s for streaks that read at a glance, and 1/60 s stays one choice away.

On 2027-01-02 the owner looked at the demo's held frames before the change, at the new default and at 1/15 s. The pictures, in the coordinator's pairs folder (`coord/pairs`, kept outside the repository), are `motion-blur-before.png`, `motion-blur-after.png` and `motion-blur-after-1-15s.png`. The owner said the after images look great. <!-- outside date -->

## Consequences

- `post.set({ motionBlur })`, `post.cut()` and the quality setting `motionBlurSamples` are public.
- The engine does not turn the blur off for a visitor who prefers reduced motion. A sketch reads `preferences.reducedMotion`, and the documentation shows how.
- An object that jumps by its joints or by a turn alone, with its origin in place, gets a streak in that frame, up to `maxBlur`. So does one that grows from nothing, that jumps straight toward the camera or a short way close to it, or whose origin is far from the part that shows.
- A rotor of separate blade meshes turns sharp at very high speed, because each blade's origin crosses the view as fast as a jump does.
- An object that a sketch moves in fixed steps, with no interpolation, gets a streak only in the frames that move it.
