# D-534: Capsule shadows over the screen texture's occlusion

Status: decided and built, on WebGPU, compatibility mode and WebGL2. No timing on a real GPU exists: the pages of the GPU check draw no capsules.

Summary: A scene gives capsules for its people. One instanced pass after ambient occlusion's denoise step darkens the first channel of the screen texture wherever a capsule hides the sky. It keeps the darker of its own value and the target's, so a shade that ambient occlusion finds too counts once. It draws on every preset, and adds no pass, pipeline or shader variant to a scene without capsules.

## Question

A person in shade stands on ground that only ambient occlusion and contact shadows darken, so the person seems to float. How does the engine draw the soft dark patch under a person? It must change no material shader and darken the sun's light no second time. It must cost a scene without people nothing.

## Rule

- The patch darkens the ambient and bounce light alone. The shadow map handles the sun's direct light, so a scene in the sun alone matches the picture without a capsule.
- The patch is darkest beside the capsule and fades to nothing at its reach, with no hard edge.
- The pass is screen-space and tests no occluder. A wall's face takes no patch. A capsule behind a wall can faintly darken the floor on the camera's side within its reach.
- Where ambient occlusion darkens the same surface, the shade counts once: the factor is the smaller of the two, not their product.
- A person does not darken their own body. The hidden share fades in from nothing over 8 cm from the capsule's surface.
- A scene without capsules adds no pass, no pipeline and no shader variant. The shader loads on first use.

## Data

### The picture

The manifest's `capsule-shadows` pictures draw a plain floor in ambient light with one upright capsule of radius 0.25 m that rests on it, at 480 x 270. The figures compare each picture with the one without the capsule, from the committed `chromium-swiftshader` reference pictures. They are levels of 255 in the mean channel, and the floor itself draws at 94.

| Path and preset | Darkest pixel | Pixels darker by more than one level | Largest step between neighbors |
| --- | --- | --- | --- |
| WebGPU, Low | 9.3 | 3,070 | 3.3 |
| Compatibility mode, Low | 9.3 | 3,369 | 3.3 |
| WebGL2, High | 8.0 | 2,238 | 3.0 |
| WebGL2, Low | 8.3 | 2,266 | 3.0 |

A floor past the reach, and a scene in the sun alone with contact shadows, match the picture without the capsule. The manifest compares them at a threshold of zero levels, with at most 0.05% of pixels allowed to differ. It does not compare bytes.

### The bounce light

`capsule-shadows-bounce-off` and `capsule-shadows-bounce` draw a room of coloured walls around the capsule, in the screen-space bounce light that the walls and the floor send. At 480 x 270 on a Mac's GPU (WebGPU, High), the bounce light moves 83,042 pixels by up to 16 levels. On 1,462 floor pixels with a patch of 3 levels or more on the red channel and at least 2 levels of bounce light, the patch grows from a mean 4.86 levels without bounce light to 5.76 with it, and some pixels move up to 11 levels. The pass darkens the bounce light as well as the sky's light, because the opaque pass and the bounce light both read the occlusion channel that it writes.

### Through a wall

The pass is screen-space and tests no occluder. It reads only the visible surface's depth and normal. A wall's face faces the camera, away from a capsule behind it, so the wall takes no patch. The floor on the camera's side of the wall, within the capsule's reach, takes a faint patch.

A probe on WebGL2 at 480 x 270 counted each pixel of the floor in front of the wall whose largest channel moved, with the capsule's axis behind the wall's back face. At 0.10 m behind, the floor moved by up to 5 levels over 4,385 pixels, 776 of them by 2 levels or more. At 0.15 m behind, up to 4 levels over 3,893 pixels, 514 by 2 levels or more. At 0.30 m behind, up to 2 levels. At 0.60 m behind, up to 1 level. At 0.90 m behind, the sketch's default, up to 1 level over 367 pixels.

`capsule-shadows-wall` compares the wall with the capsule behind it against the wall alone. Its tolerance of 0.004 ignores moves of one level in any number of pixels, and it allows up to 0.05% of pixels (65) to move by two levels or more. On a Mac's GPU at WebGPU High, 3 pixels differ at that tolerance, and none do on compatibility mode or WebGL2.

### The blend

Take a surface where ambient occlusion leaves a share a of the ambient light and a capsule hides h of it. The capsule writes 1 - h. A product gives a * (1 - h), so a = 0.5 and h = 0.3 give 0.35 and count the shade at the feet twice. The smaller of the two keeps 0.5. `tests/image/capsule-shadows.spec.ts` measures this at the foot of a wall, and fails with a product.

### The cost

No timing of the pass exists. What it adds follows from the passes that the frame graph declares:

| Preset | Passes that a scene with capsules adds |
| --- | --- |
| Ultra and High | One half-size pass. The sun's contact shadows, bounce light and ambient occlusion need the depth prepass, the depth copy and the normals already |
| Medium | On WebGL2, one half-size pass, beside contact shadows and bounce light. On WebGPU and in compatibility mode, what Low adds |
| Low | The half-size pass, the three half-size steps before it without their search for occlusion, and on WebGPU the depth prepass |

A pixel of the pass reads two textures and works out one capsule. A box draws only its far sides, so each of its pixels runs once, also while the camera stands in it. The sides past the camera's far plane stand on that plane, so a surface just before it keeps its patch. Drawing every side runs them twice.

Island gives a capsule for each person within 60 m of the camera, 18 at most. Its automatic camera route seldom comes that near. These figures come from the demo's own plan, with no GPU: the camera by `routePosition` and the people by `personAt`, twice a second over eight laps, for a picture of 1512 x 860. A capsule stands within reach in 1.8% of the samples, never more than two at once, and their boxes cover at most 0.9% of the picture. The opening view stands 621 m from the nearest person. So the route costs and shows almost nothing at any preset. The patches show to a visitor who walks the streets with the camera in Manual. Creek has no people.

### Coming and going

People walk into reach and out of it. The first capsule asks for the pipelines of the steps, and the frame draws without the patch until they are built. After that, a capsule that comes back builds no pipeline, which `crates/null3d-render/tests/capsules.rs` holds. Where nothing else asks for the steps, each change makes textures again. A capsule that comes back makes the steps' three half-size targets and the scene's depth target, and the last one that leaves makes the depth target.

### Size

| Core file, after Brotli | Size | Budget |
| --- | --- | --- |
| Threaded, WebGPU | 582,443 bytes (568.8 KB) | 570 KB |
| Threaded, WebGL2 | 569,727 bytes (556.4 KB) | 558 KB |
| Single-threaded, WebGPU | 580,936 bytes (567.3 KB) | 570 KB |
| Single-threaded, WebGL2 | 568,477 bytes (555.2 KB) | 558 KB |

The figures are the shipped files of the merged branch, from `bun run build:check-size --base 15e3249265`; [D-510](D-510-core-budget-503-kb.md) holds the growth against main and the budgets. The shader's builds load on first use: 1,826 bytes for WebGPU and 2,060 for WebGL2.

## Look

One capsule for each person, with a radius of 0.25 m, a reach of 1.5 m and a strength of 0.6, softens the ground and the walls near the person without turning the floor black. A person hides part of the sky, never all of it. The smaller-of-two blend looks better than a product, which leaves a black spot at the feet. The soft margin looks better than a hard one, which draws a ring where the capsule meets the floor.

## Decision

1. **Capsules darken the screen texture after the denoise.** The opaque pass reads ambient occlusion's result already, so the first channel of its last target reaches every material with no shader change. The write mask keeps the depth, the reflection length and the contact shadows in the other three.
2. **The pass keeps the smaller value.** The state flag `BLEND_MIN` sets it, and `COLOR_RED_ONLY` sets the mask.
3. **It runs on every preset, with or without ambient occlusion.** The steps run for the capsules alone where nothing else asks for them, as they do for contact shadows.
4. **One box for each capsule.** Its fragment rebuilds the surface from the depth copy and takes the normal from the horizon step. It treats the capsule's nearest point as a ball, and writes the share of the sky that the ball hides.
5. **Ambient occlusion's intensity scales the channel as a whole**, and so the capsules' shade in it. With ambient occlusion off, the channel counts in full.
6. **The core keeps the capsules.** `scene.setCapsuleShadows(capsules, count)` copies them into engine memory until the next call, so a moving scene allocates nothing. They upload relative to the camera, worked out in 64-bit floats, as the debug lines do.
7. **Off without float render targets on WebGL2, and where the page leaves out `'screen_light'`.** Development builds warn once of the first. The second is E1449, as for ambient occlusion, and capsules count as a use of that lighting.

Rejected:

- **A change of the material shaders.** It touches every lit build, and custom materials need the code too.
- **A product blend.** It counts the shade at the feet twice.
- **A hard margin around the capsule.** The patch steps where the capsule meets the floor.
- **A target of its own.** It adds a texture and a read to every lit pixel.
- **Every side of the box.** Each pixel then runs twice, for the same picture.

## Consequences

- `scene.setCapsuleShadows` and `scene.setCapsuleShadowStrength` join the Scene API. [Post-processing](../../docs/concepts/post-processing.md#capsule-shadows) and [Scene](../../docs/api/scene.md#capsule-shadows) describe them.
- On WebGL2, the smaller-of-two mode changes GL's blend equation. The backend puts it back when a draw leaves the mode, also for a draw without blending.
- The patch of a standing person is weaker than a real person's shade, since only the capsule's nearest point counts. The strength setting raises it.
