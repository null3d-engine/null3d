# Gaps

This guide lists what null3D lacks: missing features, and limits of the features that it has. The user docs and the skills state each limit as a present fact, with its workaround, and promise nothing ([D-395](decisions/D-395-limits-without-promises.md)). Each line is a present fact with no owner and no date, because tasks belong in pull requests and issues ([hard rule 48](../AGENTS.md#hard-rules)). A change that finds a gap adds it here, and a change that closes one removes its line.

Each line gives the feature, the pages that cover it, and the workaround, where one exists.

## Gaps on the docs pages

- A call that skins a mesh built in code (joints and weights do not move its vertices). docs/api/geometry.md. The mesh draws in the pose of its positions.
- Lines, points and sprites: no shadows cast or received, and overlap queries do not find them. docs/api/lines.md, points.md, sprites.md. No workaround.
- Particles: cast no shadows, lights do not light them, no back-to-front sort inside a system. docs/api/particles.md. No workaround.
- `materials.shader` and custom materials take no standard texture maps. docs/api/materials.md, docs/concepts/materials.md. They take up to 6 textures of their own.
- The presets do not apply the light caps `maxLights` and `maxLightsPerCluster`. docs/api/quality.md, docs/concepts/quality-presets.md, docs/concepts/lighting.md. The generated preset table leaves out the two rows.
- Ground blending takes one height for each place, so a cave's roof or a bridge does not take part, and the object brings two maps at most. With a lamp behind an object, a bright spot can stay on a round foot's outer edge. A sculpted stone of few triangles, with hollows in its shape, can show large dark triangles on its lit side, which the material's fade does not remove: give it `shadowSide: 'auto'`, which lights the foot again. The fade darkens a flat top in a very low sun, by 23% at 5 degrees. Under a high sun, a thin dark line can stay where the object meets the ground. In compatibility mode the sun can light small slivers of the shaded foot, and a thin line under a single open sheet, where the other paths show a few lit specks. Far from the origin the ground's maps on the object break into blocks: clean at 100 km, not at 1,000 km. docs/api/ground.md. Pack the normal, the roughness and the occlusion into one `surfaceMap`.
- Terrain has no collision. docs/api/terrain.md. Read `heightAt` and `normalAt` to place things on the ground.
- Materials cannot sample a cube map. docs/api/textures.md. A cube map can be a background (`assets.loadCubemap`).
- Direct array writes to a single object. docs/concepts/static-dynamic.md. Move a single object with its setters.
- Shader built-ins: light values. docs/shaders/builtins.md. No workaround.
- Shaders other than surface functions and full shaders. docs/shaders/wgsl-rules.md. No workaround.
- Command line tool: `docs`, `port`, `skills` and `doctor` commands; behavior tests in `test`. docs/cli/null3d.md. No workaround.
- Feature draws in a scene pass or a reflection pass. docs/api/feature-draws.md. Naming one throws E1223.
- Add-on effects after the tone curve, or in a scene or reflection pass; effect reads of normals, motion vectors, history and the shadow atlas. docs/api/feature-effects.md, docs/api/features.md. Other frame points throw E1223.
- Transparent instance draws for add-ons. docs/api/feature-instances.md.
- The first picture after a canvas resize differs a little from the ones after it on WebGPU and WebGL2 (by under one level of 255 on average), with motion blur on or off. No docs page. The cause is not known, and the next pictures are right.
- Motion blur takes one unit as one meter when it looks for jumps. In a scene built in centimeters, a weapon at the camera's eye can streak for a frame, and a quick start of the camera can draw a sharp frame. docs/api/post.md. Build the scene in meters.
- AgX, the default tone curve, cuts a strong teal or deep blue whose red falls below zero, which shows as an edge in a smooth gradient. docs/api/water.md. A softer limit would change every scene, so give the color a little more red.
- `'normals'` scene resource: no pass makes it. docs/api/features.md, docs/concepts/render-graph.md (table row removed).
- Registered feature outputs are bound to no texture; nothing reads a lighting slot's provider. docs/api/features.md. A compute pass publishes its texture and a material reads it with `textures.fromPass`.
- Feature callbacks: `ready` is not asked by the draw, compute and sky-layer adapters; nothing calls `resize` and `reset`. docs/api/features.md. The add-on keeps its own size and reset state.
- Hooks with no payload: baked-data formats, and scene inputs behind a material other than the scene's depth. docs/api/features.md.
- Scene inputs that custom materials do not read (E1217). docs/api/materials.md.
- Wind: layered and volume grids; High and Ultra use the flat 128 and 256 grids. docs/api/wind.md.
- Anisotropy in a surface function (needs the tangent frame). docs/shaders/surface-functions.md.
- A view's `screenToRay` uses the view camera of the last frame that ran, not the frame on screen at the pointer event. A click during a fast turn of a view's camera can land up to one frame of motion away. docs/guides/multiple-views.md.
- `assets impostor` reads base color factors, PNG and JPEG base color textures, the alpha mode and cutoff, and double-sidedness. A part that needs more, such as a leaf atlas's cells, bakes in the sketch. docs/api/impostors.md, docs/cli/null3d.md.
- A glTF light on a node that a clip moves is left out of the copy. docs/concepts/lighting.md. Keep the light on a node that no clip moves.
- The canvas is 8-bit sRGB, with no Display P3 or HDR display output. docs/concepts/color-management.md. No workaround.
- Layered clouds: no light shafts through their gaps, and no shade that a tower casts on a layer beside it. The history finds each pixel's last value by direction alone, so a camera that flies through a layer smears it for a few frames. The march runs at the full render size, and the sky's environment map draws each layer as a plane. A still camera whose clouds drift costs about the turning figure, because the kept pixels pay the layered shader's cost. docs/api/environment.md. No workaround.
- Depth of field draws a faint dark edge beside a blurred object in front, at most 5% darker on single pixels in a 480 x 270 image. The gather reads its taps filtered, and a tap between a near and a far texel mixes their colors and their blur sizes apart. docs/concepts/post-processing.md. No workaround.
- Depth of field draws a faint line where the edge of a sharp object passes behind the soft edge of a blurred object in front, before a blurred background. In a 480 x 270 image with a near-white post and edges at 20, 45 and 90 degrees, pixels are at most 7%, 9% and 7% of white too light on WebGPU, in compatibility mode and on WebGL2, and at most 14%, 15% and 14% too dark. That is up to 26 of 255 levels on WebGPU and 28 in compatibility mode. The blurred image has half the size and holds one mix of the near and the far color in each texel. A pixel on the blurred side needs all of the far color in it and a pixel on the sharp side none, so the gather takes half. A second half-size image, with the far color apart, would remove the line. docs/concepts/post-processing.md. No workaround.
- Depth of field spreads a thin object close to the camera too wide and too strong. A post 1 cm wide at 3 m, with the focus at 8 m, changes the image's light by about 3.5 times what it does when sharp: 3.4 times for a white post and 3.7 for a black one. A lens gives 1. The gather counts the near taps and multiplies their share by pi. docs/concepts/post-processing.md. No workaround.
- In WebGPU's compatibility mode, depth of field keeps 90% of the light of lamps a few pixels wide, against 98% on WebGPU and 99% on WebGL2. The likely cause, not tested, is FXAA, which takes MSAA's place there while depth of field is on. docs/concepts/post-processing.md. No workaround.
- Shadows of the clouds ([D-513](decisions/D-513-cloud-shadows.md)): the volumetric fog takes the clouds' mean shade, so no shafts stand between the clouds. The sky's light and the live bounce dim by one value for the whole view ([D-515](decisions/D-515-sky-light-under-clouds.md)), so the gaps between clouds dim too, and lights that a scene sets by hand stay as they are. Every view measures the shadows' reach from the main camera. Under a sun lower than 5 degrees, the whole view takes one mean shade, so no patches show. Cirrus shades the ground more than real cirrus does; a sky of cirrus alone wants a lower `intensity`. The clouds of the five flat keys follow the camera while their shadows stay on the ground, so the two match near the scene's origin alone. On Low, the sky draws layers as the analytic sky's flat layer, and the shadows follow the layers. docs/api/environment.md. No workaround.
- The sky's light under clouds, seen from above them ([D-515](decisions/D-515-sky-light-under-clouds.md)): one value of the sky's light serves the whole view. While the camera is above the clouds, that is the clear sky's light, so peaks are right and the ground under the clouds is not. By the engine's model, a closed cloud 700 m deep with a `density` of 0.4 passes 0.5 times the clear sky's light under a sun 5 degrees high and 3.9 times that light at 50 degrees. So this ground is about twice too bright at a low sun and too dark at a high one. A cure needs the sky's light by height.
- The live bounce under broken clouds follows a curve measured on one body of cloud ([D-515](decisions/D-515-sky-light-under-clouds.md)): one layer 700 m deep, two seeds, suns 20 and 50 degrees high (`ground_shaded` in crates/null3d-render/src/clouded_light.rs). Other depths, `size` values and kinds may shade more or less of the ground at the same `coverage`. The clouds of the five flat keys still count their cover itself as the part in shade. A probe grid takes one value for all of its probes, counted from its lowest ones, so the part of a grid that stands above a layer bounces too little sun. No workaround.
- The light of a sky map lags behind a sunset under clouds. The map fills over many frames, and until it fills again the engine scales its light by the change of a clear sky, which falls more slowly than a clouded one's. In a day of 80 seconds at 60 frames a second, just after sunset, the ground's light is 2.3 times that of a map filled at that hour under half plain cover, 3.3 times under half layered cover, and 6 to 7 times under nearly closed layers (8 to 9 times at 30 frames a second). The light never rises after sunset, so it reads as a late fade. A sunrise under clouds comes late in the same way. docs/api/environment.md. A slower day has less of it.
- A material's feature word is full, so the next material feature needs a wider word first. crates/null3d-render/src/materials.rs.
- Layered clouds: thin streaks along the horizon at the edges of far clouds. Each ray divides its own path into steps, so one row of pixels finds a thin cloud and the next row misses it. The Sea of Cloud demo shows it. At 960 x 540, with the clouds stopped, 575 pixels stand out from their neighbors along the rows and 376 along the columns on WebGPU, and 1,240 and 436 on WebGL2. No workaround. Distances that every ray shares remove the streaks but draw rings ([D-468](decisions/D-468-layered-clouds.md)).
- Layered clouds: the small error of the settled march runs along the horizon. The layered case of `tests/image/cloud-grain.spec.ts` fails for it, with 0.38 on WebGPU and 0.40 on WebGL2 against a limit of 0.15. Its other settled checks pass, and the difference from the reference march is 1.6 levels. The spec runs only with `NULL3D_CLOUD_COST=1`, so no CI run shows the failure. Its case of a drifting sea fails on WebGPU too, with 2.04 levels against a limit of 2, for the cirrus near the horizon. Both faults are older than the fix that blends the clouds once ([D-506](decisions/D-506-cloud-light-over-the-sky.md)): without it the sideways error is 0.37 and 0.40, and the sea reads 2.98 on WebGPU and 2.93 on WebGL2.
- Layered clouds: the lower body of a near tower is smooth, and its foot meets the deck on a clean line. The view of `tests/pages/sketches/clouds-near-tower-sketch.ts` shows a near tower. A body stacked from round heaps was tried in 13 settings. Near towers gained form, but farther ones grew thin stalks under a loose ball, and a storm turned into a slab. docs/api/environment.md. A lower `top` leaves shorter bare sides.
- Terrain takes up to four layers. docs/api/terrain.md. No workaround.
- Decals cannot change one property alone, such as roughness. docs/api/scene.md. No workaround.
- Light probe grid: one grid for each scene. `bakeProbes` counts no lamps. With `liveBounce`, the sun, the moon and the sky light its bounce, with the limits that [D-507](decisions/D-507-live-bounce-light.md) lists: a low sun in a street, upright rock with probes 2 m apart, closed rooms, and a street or a tower that goes on past the box and takes unblocked sky there. Its dimmed reflections ([D-512](decisions/D-512-reflections-dimmed-by-the-grid.md)) come from soft light in four numbers per color, so they cannot tell a dark wall from a bright road close by, and a puddle seen along a lane loses the strip of sky that it mirrors. Closer probes do not change that. A wet floor just inside a door comes out too dark, and probes 6 m apart leave a rough puddle too bright. A reflection probe gives the true image, and screen-space reflections do not bring the sky back. A clear coat and wet or glossy decals keep the whole reflection. docs/api/environment.md, docs/concepts/environment.md.
- Fog: one color and one height layer. Volumetric fog has no local volumes and no light from the probe grid. docs/api/environment.md. The physical sky's aerial perspective colors far land by direction.
- Directional lights take no light picture, and lamps take no IES profile. docs/api/lights.md. Draw the profile into a spot light's `map`.
- A shadow starts a little away from the foot of its caster. The gap grows with the shadow map's texel, and no bias setting removes it. docs/concepts/shadows.md. A shorter `distance` or a larger `mapSize` narrows it.
- Soft sun shadows pass a surface point's position through a struct, whose numbers some Adreno drivers on WebGL2 keep at half precision ([Driver bugs](driver-bugs.md)). An edge far from the camera could then show steps. Not seen on a device. docs/concepts/shadows.md. No workaround.
- Spot and point lights: no shadow edges that soften with distance. docs/concepts/shadows.md. No workaround.
- No shadows past the last cascade. docs/concepts/shadows.md. No workaround.
- Water: no ripples or wakes from objects, no foam memory and no shore waves, and foam trails only toward +x. docs/api/water.md. No workaround.
- Water: blended clouds, mist and particles behind the water do not show through it, since it reads a copy of the opaque scene. docs/api/water.md. Keep an opaque bed under the water, up to its edge.
- Water: a thing that hangs over the water, such as a bridge or a branch, can leave a little of its color on the water just behind it. On rough water, it can also leave faint streaks far behind it, up to the far shore, and a thing in the water leaves faint dashes and a few dark pixels. A near bank can draw a faint line to both sides of a thing. docs/api/water.md. No workaround.
- Water: a pale line can show along the water's edge under a bright sky, where the mirror's blur reads the sky past the bank. Only the gentle shore of a still lake is free of it. Water with waves or a current, a bed from the shape, a steep bank, a round thing at its waterline and the open sea keep it. .dev/decisions/D-257-water-addon.md. No workaround.
- Water: with waves, a shore some way off can still show white dashes of foam that change as the camera moves, most of all from about 30 to 45 m away. In a picture of 2560 x 1440 they stand in about a fifth of the columns of a far shore. .dev/decisions/D-257-water-addon.md. No workaround.
- Wind: only the three newest pushes last, for three seconds each. docs/api/wind.md. No workaround.
- Cloth: does not read the pushes that a page gives to the air, pieces do not touch each other, and cloth does not tear or drop from its pins. docs/api/cloth.md. For a body that passes, move a `cloth.collider` with it.
- Automatic exposure has no compensation curve and no metering mask. docs/api/post.md. Set narrow exposure limits.
- Local exposure lifts a night as it lifts a dark lane by day, because both hold the same light. docs/api/post.md. Give a scene whose black should stay black `shadows: 1`.
- Local exposure measures the whole canvas, so in a split screen a bright view changes a dark one near their shared edge. docs/api/post.md. No workaround.
- Mip levels of cut-out textures do not keep their cover, so far leaves thin out. docs/api/textures.md. No workaround.
- No false-color or histogram debug view for exposure. docs/api/debug.md. No workaround.
- Objects moved by fixed steps are not blended between steps. docs/api/time.md. Raise `fixedRate`.
- glTF points and lines: the loader leaves them out, and development builds warn. docs/guides/assets-pipeline.md. Read a PLY point cloud's positions and colors in code and pass them to `scene.createPoints`.

## Gaps in the skills

- No CLI command shows or searches the docs; null3d-develop/SKILL.md, references/testing-and-debugging.md, null3d-port-threejs/SKILL.md; read `node_modules/@null3d/engine/docs/<id>.md`
- No CLI `doctor` command; null3d-develop/references/testing-and-debugging.md (the symptom table); check `crossOriginIsolated`, `engine.capabilities.tier`, `engine.mode.preset` by hand
- No CLI `port compare` command; null3d-port-threejs/references/verification.md; `bunx @null3d/cli test` with the three.js images as references
- Physics add-on (and @null3d/rapier); null3d-develop/SKILL.md add-on table, evals/evals.json (eval 9); Rapier or cannon-es in the sketch worker
- MSDF text add-on (troika-three-text, drei `<Text>` and `<Text3D>`); null3d-develop/SKILL.md add-on table, null3d-port-threejs/references/api-mapping.md, architecture-and-loop.md, react-three-fiber.md; HTML labels (ui.trackLabel), a text texture, or a text mesh baked into glTF
- Shared poses between identical skinned characters; null3d-develop/references/performance.md; longer pose interval for far characters
- Post effects of @react-three/postprocessing beyond tone mapping, autoExposure, bloom, ao, dof, outline, lut, vignette; react-three-fiber.md; points to references/post-processing.md
- Blurred, distance-faded contact shadows of drei `<ContactShadows />`; react-three-fiber.md; `materials.shadowCatcher`
- Surface functions cannot read the scene's lights; null3d-port-threejs/references/materials.md; pass the light's direction as a uniform
- The presets do not apply the light caps maxLights and maxLightsPerCluster; null3d-develop/references/performance.md; none

## Gaps in the three.js mapping

- An add-on that draws text with MSDF fonts. The `geo-text` entry. DOM labels, a text texture or a text mesh in glTF.
- An official Rapier adapter, `@null3d/rapier`. The `physics` entry. Run the physics library in the sketch worker.

- Creek's near spray. The showcase cloud's bright mist at the west fall's foot draws up to 30 levels too dark, so the opening view's grain check reads 5.5 levels from its reference against a limit of 2. The error is that one bright patch; the far sea and the rest of the view match. The owner accepted it as an open gap with the cloud's grain work.

## Decided limits

The owner ruled that null3D does not build these. The docs state each one as a limit, with its workaround.

- WebXR. The `xr` mapping entry and the unsupported features page. Keep an XR app in three.js.
- Stereo cameras (`ArrayCamera`, `StereoCamera`). The `stereo-camera` mapping entry. Split screens use a view per camera.
- Trackball and Arcball controls. The `orbit-controls` mapping entry and the unsupported features page. Orbit controls cover most uses.
- An on-demand frame loop (React Three Fiber's `frameloop="demand"`). The React Three Fiber page. Pause the engine with `engine.setPaused(true)`.
