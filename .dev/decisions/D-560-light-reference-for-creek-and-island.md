# D-560: A light reference for Creek and Island

Status: decided and built.

Summary: `bun tools/light-reference.ts` compares the engine's light in Creek and Island with light that a slow tracer follows through every bounce. The engine casts the tracer's rays at the running scene. It also draws the color and the glow of each surface, so no material needs a reader of its own. White cards on walls and ground give the figures.

## Question

The two test rooms of [D-547](D-547-area-lights-rough-diffuse-and-light-reference.md) show how much light the probe grid loses after its first bounce. How can a test-only tracer show the same in Creek and Island? Their surfaces take their colors from maps, vertex colors and shaders of their own. Sun, sky, lamps and lit windows light them.

## Rule

- The tracer follows light through every bounce. The light comes from the sky, the sun or moon, the lamps and the glowing surfaces.
- It uses the engine's own rules for a surface: the rough diffuse shape and the shine. The shine also takes its share of the diffuse light.
- It costs no page anything. It lives under `tests/` and `tools/`.
- A new house, prop or material in a scene needs no change in it.
- On the cards of a test court, the engine's exact lights and the tracer agree. The limits below say where the two can differ with no fault in the engine.

## Design

`tests/pages/light-reference.ts` runs the scene's own sketch inside `light-reference-sketch.ts`. The sketch lets the scene settle, stops its updates and its time, and then works in four steps. Plants sway in their shaders by `frame.time`, and the steps divide one picture by another. Every picture therefore must show the same moment. The page stops with a message when the time went on.

1. **The engine's light.** White, matte cards stand flat against walls and ground. Such a card shows the light itself. The figure is the mean over the middle half of the card, each pixel by the area that it covers there. The engine draws them with its shadows, ambient occlusion, probe grid and screen-space bounce light. The tone curve, bloom, fog and cloud shade are off. The step repeats with the screen-space bounce light off, where a preset has it on. The brightest exposure is 64 times white, so the light of a night still has steps of a few percent.
2. **The sky.** The engine draws a white ball far above the scene, under the environment and the lights with no place. A fit to the ball gives the light from each direction as nine harmonics, as many as the engine's diffuse light holds. The sky then counts in the engine's units, with every factor of the hour in it.
3. **The surfaces.** The engine draws the scene around the eye three times: under one even white light, in an even white surround, and with every light off. The last picture is each surface's glow. The first, less the glow and over the share that the shine leaves, is its diffuse color. A mirror sends back the surround and not the even light, so the second less the first is the mirror. Each pixel's ray finds its surface, and what the pictures show goes into a store by object, side and place. Each mean weighs the pixels by the area that they show, and no area counts twice.
4. **The tracer.** `tests/lib/light-tracer.ts` follows paths from each card. They start at even places over the same middle half as the engine's figure. A shadow's edge on a card then shows in both. `scene.raycastBatchFaces` casts them against the scene's triangles. Each surface looks up its color, mirror and glow in the store, and takes its roughness from its material's row in the engine's memory.

A lookup tries the surface's own quarter meter first, then the quarter meters around it. Both are what the pictures show there. Then come the mean of its object on that side, and the mean of all surfaces that face the same way. Those two are guesses, and a guess never gives a glow, since a lit window would then light its whole house. The report gives, for each card, the share of its light that met a guess, and it counts how often each step answered.

The tracer sums the light in 16 parts: four sources by the surfaces met, which are none, one, two, or three and more. Each path ends by chance once it is faint, and the paths that stay carry its share, so the mean does not move. A path meets 64 surfaces at most, and the result counts the paths that the limit cuts. The report prints that count and the standard error for each card. The standard error is the noise of the paths alone. It holds no wrong color, missing surface or other limit below.

### Rules of the scenes

- **Leaf cards** have holes that a ray cannot see. The engine draws the plants' layer alone before black and before white, and what the white adds came through holes. The tracer lets the same share of rays pass each card, by kind of plant. The leaves' color and glow come from pictures of that layer alone, divided by the share of the pixel that is leaves. So nothing behind a hole tints a leaf, and the holes count once. A pixel with leaves of two kinds behind it is left out. The report counts those pixels, and names each kind that got no color or no cover of its own and takes a mean. Views where no ray meets a leaf need no pictures of leaves.
- **Edges.** A pixel on a leaf's edge must be the mean of the light in it. FXAA blends an edge by its contrast, which made the test's leaves 6% too dark. MSAA averages light in HDR color alone. So Low draws here with no edge smoothing. So does every device where the started engine draws with FXAA, or with MSAA in 8-bit color, such as WebGPU's compatibility mode.
- **Draw ranges.** `setDrawRange` works where the engine culls, and its rays do not read it. Island's trees stand as a mesh and as a far card at one place, and only one of them draws. So the page hides from the rays every mesh and row that its range hides from the eye. It uses the engine's own distance: to the nearest point of the bounding sphere. A far card has a larger sphere than its quad, from `setBoundingRadius`, and the page takes that one. The engine draws its own light before that. This costs a ray nothing.
- **A lamp's flame** is black and glows. The lamp's light already stands for it, so a pixel that is black and glows counts as dark. Surfaces within half a meter of a point or spot lamp do not shade it, because they are its own glass and frame.
- **Lights with no place**, such as hemisphere lights, count as part of the sky. A ray that leaves the scene takes them. The engine adds them everywhere, also in a closed corner, so a part of the engine's surplus in deep shade is theirs.
- **Mist, fireflies and other things in the air** are in no picture, and no ray meets them.
- **A card must be in plain view.** The page checks each card under the even white light and stops with the card's name when something stands before it.

## Look

No page draws differently. The reference only measures.

## Options rejected

- **A reader of each material in TypeScript.** Island's surfaces come from many shaders with maps, and a second copy of each would drift from the first without a failing test.
- **The bake's `albedo` callback.** It gives three mean colors for a whole town. The reference would then share the bake's error and could not show it.
- **Metal from the material's own value.** Scanned models set a metalness of 1 and let a map take it out. Creek's stone gate then counted as stone and mirror at once, and sent back 1.3 times the light that reached it.
- **A tracer in a compute shader.** The engine's rays run on the job workers already, and WebGL2 has no compute shaders.
- **The sky from its picture.** The visible sky and the light that a scene takes from it differ by a factor for each hour (`environmentAt`), which the ball includes.

## Limits

- A thin wall, a post or a stone lantern's own roof within half a meter of a lamp does not shade it either. The tracer can then show more lamp light near it than the scene has. Creek's lantern spot stands at such a lamp.
- Each edge of a draw range fades over 8% of its distance. The engine draws only a part of a thing there, and the rays meet the whole. Where the ranges of a tree's mesh and its card overlap, the rays meet both.
- A model's parts take the distance of its first part's bounds, and the size rule that hides very small things is not in the rays.
- The rays meet a plant unbent, and the pictures show it bent by the wind. A leaf that sways past a ray counts for the ray's place.
- A gray of about 0.02 or less that glows brightly can count as a lamp's flame, because the pictures have 8 bits.
- A tree's far card turns to the camera in its shader. The rays meet it as it stands in its buffer, facing one way.
- The survey of Creek covers its solid layer and its plants. Pebbles, falls and settled leaves stand on layers of their own, which no ray meets. Their pixels give their color to the ground behind them.
- A window that the survey does not see gives no light. The panes of Island glow brighter with the distance from the eye past 60 m, and count with the glow that the eye sees.
- The sky's light is as smooth as the engine's own: nine harmonics, with no sharp horizon. They fall below zero in places, and the tracer keeps that, because the engine's own sum does. Cut off at zero, a sky that is white above and black below comes out about 2% too bright on a wall.
- Rays meet each mesh's own triangles. Vertex movement in a shader, a character's pose and skins do not show.
- A material whose map or shader changes its roughness counts with the value of its options. Its mirror keeps its share of even light, but it spreads that light too far or too little.
- An occlusion map darkens a surface's color and its mirror here, as it darkens the engine's own even light. By the engine's formula, a color of 0.6 with an occlusion of 0.6 counts as 0.48. Light that a crack swallows is lost in the real wall too, but the figure is the map's and not a measurement.
- Every lamp casts shadows in the tracer, including area lights, which cast none in the engine (D-145). A lamp with no shadows in the engine lights the far side of a wall there, as Island's street lamps do. The engine can then show more light than the tracer at night.
- The tracer blocks the sun and the moon out to the spot's reach, which is 400 m in Island and 200 m in Creek. The engine shades only within each sun's shadow distance. A caster past the last cascade therefore blocks the tracer and not the engine at a low sun. The tracer also blocks every directional light, and a light with `castShadows` off lights both sides of a wall in the engine alone.
- A lamp lights every surface in the tracer. The engine lights only surfaces that share the lamp's layers. The tracer leaves out lamps that share no layer with the camera.
- The engine's shadow maps draw only the casters within a cascade's reach. The rays meet every triangle on the solid and leaf layers.
- A figure holds for the preset that the engine reports, which the tool prints. It can differ from the preset that `--preset` names.
- A lamp that the scene leaves dark, because its pool of lights follows the eye, gives no light in either figure.
- Light through leaves, water and glass counts as light that a matte surface sends back.
- A surface that no picture shows takes a mean color, and the report says how much of a card's light met one. The survey looks in seven directions from the eye, so a spot covers its surroundings and not the next street.
- The figures hold for the diffuse light on a surface. Reflections in water and glass are not compared.

## Data

`tests/lib/light-reference-scenes.ts` names four spots in Creek and four in Island, with white cards at each spot. `bun tools/light-reference.ts` measures them on a machine with a GPU. The figures here are from one Mac's GPU, at Morning, on WebGPU at High, with 65,536 paths at each card and no edge smoothing.

The table gives the ratio of the engine's light to the traced light at each card. The earlier bake is the baked grid of one bounce. The later-bounce bake is the baked grid that includes the later bounces. A ratio above one means that the engine draws more light than the tracer finds.

| Scene, spot | Card | Earlier bake | Later-bounce bake |
| --- | --- | --- | --- |
| Creek bank | ground | 1.017 | 1.017 |
| Creek bank | rock | 0.980 | 0.979 |
| Creek gate | ground | 1.010 | 1.012 |
| Creek gate | left post | 1.022 | 1.024 |
| Creek gate | right post | 1.072 | 1.076 |
| Creek lantern | ground | 1.472 | 1.443 |
| Creek lantern | stone | 0.935 | 0.921 |
| Creek ridge | ground | 1.130 | 1.144 |
| Creek ridge | rock | 1.621 | 1.814 |
| Island lane | ground | 0.972 | 0.969 |
| Island lane | house | 1.587 | 1.533 |
| Island lane | west wall | 0.992 | 1.000 |
| Island side street | ground | 1.046 | 1.032 |
| Island side street | north | 2.382 | 2.416 |
| Island side street | south | 1.525 | 1.528 |
| Island quay | far wall | 0.649 | 0.747 |
| Island quay | ground | 0.986 | 0.977 |
| Island quay | near wall | 1.008 | 1.041 |
| Island church | front | 1.715 | 1.664 |
| Island church | ground | 0.936 | 0.908 |
| Island church | side | 0.872 | 0.911 |

Across all cards, the earlier bake gives ratios from 0.649 to 2.382. The later-bounce bake gives ratios from 0.747 to 2.416. It lifts the shaded quay far wall from 0.649 to 0.747 and the church side from 0.872 to 0.911. Most other cards move by less than 5% of their ratio; Creek ridge's rock moves from 1.621 to 1.814.

The tracer's standard error is at most 0.0026 for the lantern's stone card and under 0.0012 for every other card. No card cut a path at the 64-surface limit.

At most Creek cards, guessed colors hold no more than 1.4% of the light; Creek ridge reaches 8.8%. In Island they reach 44% at the quay far wall, 15% at the lane house and 14% at the side street north card. Read those ratios with the limits in mind.

Its report gives, for each card, the engine's light, the traced light and the tracer's standard error. It also gives the share of the light that met a guessed color, and the paths that the surface limit cut. [Light, shadow, sky and air](../aaa-light.md#measure-the-light-against-a-reference) describes the report.

## Tests

- `tests/lib/light-tracer.test.ts` holds the tracer against light known another way, and the light of a patch that a shadow's edge crosses. The box room's own tracer agrees bounce by bounce. A closed ball gives plain sums for a glowing wall, a sun and a lamp through every bounce. A white rough ball keeps all light. The engine's formula gives point, spot, rectangle and tube lights. The shader library's cases of `direct_light` give the rule of a surface, and every GPU path draws them.
- `tests/lib/light-survey.test.ts` and `tests/lib/light-scene.test.ts` hold the exposures, the areas, the fit of the sky and the store of surfaces. They also hold the holes and the color of leaf cards and the draw ranges with a far card's larger sphere. The rest are the held time, the flame rule, and the reading of lights, mirrors and gloss.
- `tests/image/scene-light-reference.spec.ts` runs the whole page on WebGL2. The tracer and the survey are JavaScript in the sketch worker. The shader rules hold on every path through the shader library's cases and `light-tracer.test.ts`. `bounce.spec.ts` draws the screen-space bounce light on WebGPU, compatibility mode and WebGL2.
- In the red and green room, the total light at three cards is within 3% of the box room's tracer, which knows the walls' colors. Two roofs over the court draw only from far off, and the sun shines through them in both figures.
- A court has a sun, a point light, a rectangle light and a hemisphere light. There the engine's direct light and the traced one agree within 5% at four cards. They agree within 15% at a fifth, where a wall's shadow ends on the card.
- Green leaf cards that sway before a white wall keep their own color within 5%. A glowing panel's light is within 12% of a sum over its face. Walls whose map takes their metal out give the light of plain walls within 3%. Walls whose map keeps it send their light back by the mirror.
- The browser test draws six pages in four tests. A page waits up to 110 s, and a test's limit is 120 s for one page or 240 s for two. A page draws 160 x 120 pixels with cards 0.6 m across.
- The room and court tests trace 16,384 paths at each card, and the mapped-wall tests trace 8,192. The tracer's standard error stays under each tolerance at these counts.
- Creek and Island have no test that draws them. The tool runs them by hand.

Fault probes: 120 faults planted one at a time in the tracer, the survey and the report each failed a unit test. The sets hold 40, 45 and 35 faults. The earlier set holds a tracer that stops after two bounces, and a sun or a lamp that lights only the first surface. Plain Lambert replaces the rough shape, and leaf cards let nothing through.

The later set holds a leaf with the color of what stands behind it, and paths that start at the middle of a card. It also holds means that count pixels, and a mesh and its far card in one ray's way. The third set holds time that goes on, a far card with its quad's sphere, and a leaf's glow or area without its cover. It also holds walls behind bent leaves.

The browser test also fails with paths from the middle of the card and the hidden mesh left in the rays' way. It fails too with leaves that sway on between two pictures. Two faults show only in the browser test: cards that take no shadow, and a hemisphere light that does not reach the ball. Metal read from the material's own value gave 3.68 there where 0.82 is right.

## Consequences

- `tools/light-reference.ts` measures a change to the engine's bounce light before and after. A new probe grid, a new bake or a new screen effect shows its gain in the same figures.
- [Light, shadow, sky and air](../aaa-light.md#measure-the-light-against-a-reference) says how to run it and read it.
- A new spot is one entry in `tests/lib/light-reference-scenes.ts`: an eye, a target and the directions of its cards.
