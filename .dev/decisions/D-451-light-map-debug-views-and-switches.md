# D-451: Light-map debug views, switches and the pixel probe

Status: decided. The three light-map views, the two lit channels, the three switches, the debug
start option and the pixel probe are built, in development builds only.
Task: none.

Summary: Three development views, `lightmap`, `lightmap-direction` and `lightmap-zero`, draw with
two templates of their own that share the debug view's shader. One template binds the material
maps, and one marks a draw that has no light map. The light-map switches force values in the
material rows that the core uploads, never in the core's own rows. So they reach materials made
later, and a production page never calls them. Two more views draw the lit shader's own shading
with one value in place of the color, and `debug.probePixel` reads those channels and the frame's
pixel back to name why a surface draws dark.

## Question

A light-mapped surface can draw black for several causes. The bake can hold zero texels, or the
direction can point away. The map can read a set of texture coordinates that the mesh lacks, or a
metal can lack an environment. How does a developer see each cause in the frame, with no change to
what a production page draws?

## Rule

- No production shader and no production pipeline changes. The views and the switches work in
  development builds only, as the other debug views do.
- The zero view marks each zero texel exactly, with no blending into its neighbors, on WebGPU,
  compatibility mode and WebGL2.
- A permutation value names one feature in each template (AGENTS.md, hard rule 27).
- A switch acts on what the GPU reads. A value that the sketch sets later, a light map that
  finishes loading and a material made later all draw with the switch. The sketch's own values do
  not change, so turning a switch off draws them again.

## Data

The light-map debug page draws one quad that fills an 800 x 600 canvas. Its 40 x 30 light map
gives each texel 20 x 20 pixels. The radiance holds a block of 8 x 7 zero texels in a ring of
texels one step above zero. The same views then draw five more light maps over the same texels:

- half floats;
- a radiance and a direction in textures of the sketch's own;
- a material with parallax;
- the second set, over a quad that has one;
- RGBM bytes.

The image test `tests/image/lightmap-debug.spec.ts` reads the frames back on each GPU path:

| Measure | WebGPU | Compatibility | WebGL2 |
| --- | --- | --- | --- |
| Magenta pixels in the 160 x 140 zero block | 22,400 | 22,400 | 22,400 |
| Magenta pixels outside it | 0 | 0 | 0 |
| Largest gap between channels of a pixel that is not magenta | 1 | 1 | 0 |
| Plain view on the patch, for 146, 116, 86 | 144-146, 115-117, 85-87 | 144-146, 115-117, 85-87 | 145-147, 115-117, 85-87 |
| Zero direction in the direction view, each channel | 127-129 | 127-129 | 127-129 |
| Direction along x in the direction view | 254-255, 127-129, 127-129 | 254-255, 127-129, 127-129 | 254-255, 127-129, 127-129 |
| Magenta in and outside the block, for each of the five other light maps | 22,400 and 0 | 22,400 and 0 | 22,400 and 0 |
| Patch of half floats, parallax and the second set, for 146, 116, 86 | 144-146, 115-117, 85-87 | 144-146, 115-117, 85-87 | 145-147, 115-117, 85-87 |
| Patch of the sketch's own textures, for 168, 152, 133 | 167-169, 151-153, 132-134 | 167-169, 151-153, 132-134 | 167-169, 151-153, 132-134 |
| Patch of RGBM, for 147, 117, 87 | 145-147, 115-117, 85-87 | 145-147, 115-117, 85-87 | 146-148, 116-118, 86-88 |
| Zero direction of half floats, each channel | 126-128 | 126-128 | 126-128 |
| Share of the lit frame that `lightMaps(false)` moves | 93.6% | 93.6% | 93.6% |
| Share that `lightMapDirections(false)` moves | 40.4% | 40.4% | 40.2% |
| Share that `metalEnvironment('off')` moves on a metal | 100.0% | 100.0% | 100.0% |
| Share that `metalEnvironment('on')` moves on a metal | 100.0% | 100.0% | 100.0% |

Each switch, given back, moves no pixel of the frame.

How the data was produced: `bun run test:browser lightmap-debug.spec.ts` at commit 005aeab44,
with the depth prepass on. It ran once with headless Chrome 156 on an Apple M3 Max and once with
`CI=1` on SwiftShader. Both runs printed the same figures, apart from one step of dither in the dark
blue on WebGL2, and every test passed.

The patch's expected color is the radiance's linear value times the intensity of 0.5, encoded as
sRGB. The sketch's own textures hold the radiance's bytes
as linear values. RGBM scales each byte by 32 over 255, times 8, before it decodes it as sRGB.

## Look

The views draw only in development builds, so no page's look changes. The switches change the lit
frame only while a developer turns them on.

## Decision

The views draw with two development-only templates, which `debug_view.wgsl` builds with the
`LIGHT_MAP_VIEW` definition. The maps template binds the material maps group and reads the second
set of texture coordinates. Its two debug view bits pick the view.

No bit draws the plain view, the low bit the direction and the high bit the zero view. Both bits
mark a mesh that fell back from the second set.

On WebGPU, a material with parallax binds its maps through a group of another layout. Its pairs
keep the `PARALLAX` bit in the light-map views, and the `DISPLACEMENT` bit that the parallax bit
needs, so the pipeline takes that layout. Two variants of the maps template always hold both bits.

Their builds move no vertex: the views draw a displaced mesh without its displacement, as the other
debug views do. So such a pair casts its shadow through the shadow depth template, as a pair in the
other debug views does.

The parallax builds move the texture coordinates as the standard material does. They run its march
from the surface that they draw, through one shared WGSL module, `null3d::material_maps`, which the
lit shader calls too. So a light map on the set that the displacement map reads shows its texels
where the lit view shows them.

On a slanted quad with a raised height map, the march moves the zero block's dark hole in the lit
view by about 2 texels. The zero view's magenta moves with it, and the two centers lie less than 1
pixel apart on all three GPU paths.

The marker template binds no map. It draws dark blue for a material without a light map, or a mesh
without texture coordinates. While a light-map view shows, the renderer picks the template for each
draw from the material's light slot and the mesh's vertex format.

The zero view samples the radiance at the center of the texel under the pixel through the linear
sampler, which reads that texel alone. So the magenta covers each zero texel's pixels exactly.

The switches are bits that the sketch's `debug` calls hand the core. The core applies them to a
copy of the material rows as it uploads them. The copy takes a light-map intensity of 0, no
direction, and an environment strength of 0, or at least 1, for each metal.

A change of the switches uploads every row again. The core's rows keep the sketch's values.

Options rejected:

- **A new permutation bit for the light-map views.** Every one of the 32 bits names a feature
  already.
- **The light-map views as unused combinations of the debug view's bits.** The debug view template
  gives its bits their own meanings, and hard rule 27 lets a value name one feature in a template.
- **One template for every draw.** A mesh without texture coordinates cannot bind the
  coordinates' vertex locations, so a draw with no light map needs a template that reads none.
- **`textureLoad` of the zero texel.** WebGL2 binds each texture with one sampler. The light map's
  unit already has the linear sampler, so a second read of the same texture fails. The
  sample at the texel's center reads the same texel.
- **Switches that rewrite the material values in TypeScript.** The core owns the direction's layer,
  the environment strength and the metalness in its rows. A sketch-thread rewrite would change the
  sketch's own values, miss a light map that loads later, and need a list of every material. The
  upload's copy reaches all of them, and costs nothing while every switch is off.
- **Parallax builds on WebGPU alone.** The core picks the same pipeline on both GPU paths, so
  WebGL2 needs the builds too, as it does the standard material's parallax caster builds. With the
  march, they grow the development shader module by about 670 KB, or 38 KB after gzip. A release
  page loads none of them.
- **The marker for a material with parallax.** It would hide that material's light map, which is
  what the views exist to show.
- **A copy of the march in the views.** Two copies drift apart. The shared module holds the march,
  the maps' transform and the bindings that the march reads, so both shaders run the same code.

## Consequences

- `crates/null3d-render/src/debug_view.rs` gains the three views, the template choice and the row
  switches, and `frame.rs` applies the switches at upload. `debug_view.wgsl` gains the light-map
  views, and `shaders.toml` their two templates. A production build holds neither template.
- On WebGPU, the core tests' mock GPU takes the parallax layouts of the frame and maps groups
  exactly where a pipeline's permutation has parallax. Elsewhere it takes the plain layouts, as the
  page lays each pipeline out. It also judges the plain frame group, whose layout id it used to
  read as no group. Before, no core test drew a material with parallax, and the mock refused the
  groups that WebGPU binds for one.
- `lit.wgsl`'s parallax march moves to `lib/material_maps.wgsl`, with the maps' transform, the
  shared units of WebGL2 and their switch, and the displacement map's bindings and heights. The lit
  shader and the light-map views import it. Its functions take and return plain values with names
  of their own, so each lit build keeps the text that it shares with the others.
- With the shared march, the release shader files shrink by 2.7% after Brotli in all. 184 of them
  grow by 2% or more, as the shared tables keep other numbered copies of their paragraphs. The
  displacement tables grow by up to 2.0 KB, and every other file by up to 0.6 KB.
- A first material with parallax now makes each camera view's frame group of the parallax builds
  on WebGPU, even after the view first drew. Before, the renderer made that group only with the
  view. So a later material with parallax drew with a group that did not exist, and the frame loop
  stopped. The light-map page switches to its parallax material late, so it found this.
- The sketch's `ctx.debug` gains `lightMaps`, `lightMapDirections` and `metalEnvironment`. The
  page reads `?lightmaps=`, `?lightmap-direction=` and `?metal-env=`. The `debug` start option of
  `createEngine` sets the same switches, and the address wins over it. The pages
  `docs/api/debug.md` and `docs/guides/debugging.md` and the develop skill describe them.
- The pixel probe and the lit channels, which read the lit shader's own values, extend this record.

## Extension: the lit channels and the pixel probe

The debug view template binds no texture map, no environment and no reflection probe. So it cannot
draw the light map's weight or the environment's share. Those values come from the lit shader's own
shading. Two more views therefore draw with a development-only build of the lit shader. `lit.wgsl`
builds it with the `DEBUG_CHANNEL` definition:

- `lightmap-weight` draws the weight that the directional light map gives the surface, after the
  normal map and the guard, as the weight over two. The shader records the weight that
  `with_maps` computes. Mid-gray is a weight of 1, black removes the baked light and white doubles
  it.
- `environment-share` draws the share of the light that the environment and the reflection probes
  give the surface, diffuse and reflection together. It is the luminance of their light, over the
  luminance of the light that the channel's own build drew. The share is clamped to 0 to 1.
  `light_surface` records both sums
  after it adds the environment's light and before any exposure or tone mapping.

The frame's clock carries the channel in its spare fourth value, as a number. The value is 1 for
the weight, 2 for the environment's share and 3 for the shading normal. The probe sets the third
while it reads the shading normal, which is not a public view.

The shader branches on that value and writes the channel through `finish`, which applies the
output's encoding. A display value of the weight over two therefore reads as that value in the
frame's bytes.

The channels draw two templates, one that binds the material's maps and one that binds none. Both
are built from `lit.wgsl` in `shaders.ts`: only development builds import them, and a release page
loads neither. A pair that the standard material does not draw, such as an unlit, sprite, particle,
decal or custom pair, draws the light-map views' marker. It has no lit shading for the channel.

`debug.probePixel(x, y)` runs on the sketch thread in a development build. It picks the surface at
the point with the engine's pixel-exact pick. It casts the pick's ray for the hit triangle, the
point, and the mesh's own normal and texture coordinates. It samples the light map's payloads and
reads the lit channels' frames and the final frame back through the page's frame readback.

The probe names the first cause of a dark surface, in this order:

- near-black radiance, the decode of sRGB byte 8 at scale 1 (about 0.0024 linear), not only an
  exact zero;
- a stored direction that points below the mesh's normal;
- a metal with no environment or probe that reaches it;
- a light map on the second set of a mesh without one;
- no light regime.

A development build keeps each loaded light map's radiance payload beside the direction payload
that it keeps anyway. The figure is width times height texels, of three bytes for an `rgb8` map and
eight for an `rgba16float` one, on top of the GPU texture. A release build keeps none of it, and
the probe refuses with [E1213].

Options rejected:

- **A debug template that reads the light map and the environment itself.** It would copy the lit
  shader's guard, its normal map's frame, its environment and its probes. Two copies drift apart,
  and the probe must report what the GPU drew, not a second implementation.
- **A permutation bit for each channel.** Every one of the 32 bits names a feature already, and
  the channels differ only in the value that the shader writes. The frame's clock spare names the
  value with no pipeline of its own.
- **A public `shading-normal` view.** It reports an internal value that the probe reads, and the
  plan names five channels, not six.
- **The probe sampling the normal map itself.** The shading normal depends on the tangent frame
  that the GPU derives from the pixel's derivatives, which the sketch thread does not have. The
  probe reads the shading normal from a lit channel instead.

### Round 2: the placement, the scale, the share's coverage and the split

The probe reads the texel that the frame draws. After the material's map transform it applies the
map's own `lightMapRepeat` and `lightMapOffset`, as the lit shader's `light_map_at` does, and then
the file's scale. A placed map therefore reports the radiance and direction that the lit surface
shows.

The near-black mark of the zero view and the probe's verdict share one unit: the decoded radiance
after the file's scale and before `lightMapIntensity`. The strength in a material's row is the
intensity times the scale, so the row now carries the scale alone in the float beside the map
transforms (`LIGHT_MAP_BAKE_SCALE`). The view multiplies the stored texel by it before the
threshold. The float grew the uploaded material row from 592 bytes to 608, which the material docs
record; the size and start budgets still pass.

The environment share counts the environment's and the reflection probes' light alone: their
diffuse irradiance and their reflection, with its multiple scattering. It leaves out the bounce
light and any screen-space or planar reflection. The total is the light that the channel's own
shading drew, without the surface's own emissive light. The channel carries the standard
material's skin, morph, index-read instance, tangent frame, displacement, parallax, bump and
received shadows only. A pair with a feature the channel does not carry (an area light, a coat
and sheen, a vertex colour, light through it, weighted blending, row values, an alpha test or a
light probe grid) draws the shading without that feature's light, so its share is of the shading
the channel drew, not of the frame's. The probe names every such feature of the picked pair that it
checks in the answer's `limits` list, so a reader does not take the share for the frame's pixel. It
does not check iridescence, anisotropy or an instance batch's row colours, which the channel also
leaves out. The skin pass's subsurface scatter is not part of it either. The docs, the probe's TSDoc and this record say which
light each side counts.

Covering every lit bit was measured and rejected for now. Copying the lit and standard-maps
permutation lists into the two channel entries, with two more entries for the probe grid, raises
the manifest from 66,996 GLSL and 25,906 WGSL builds to 136,436 and 52,966. Because the channels
must stay out of the device modules that a release page downloads, every build's composed text
lands in the one development module, about 4.3 GB, which no typecheck or page build can read. The
build count alone would be affordable; the module size is not. Lifting the limit needs the channel
builds to be a first-use shader family, loaded by the renderer before the first channel pipeline,
as the probe grid's and coat's families are. That is the next change after this work, with no
promise of when; it keeps the release start unchanged. The split also writes the baked-light
payload and the core constants that the channel's shading reads to files of their own in the
development build; the size report names them as parts.

A readback reads up to eight frames: the lit frame twice, the pick, and each channel twice. A
scene that moves during the call can mix frames, and the docs say to probe a still frame. A held or
paused page draws no new frame, so the probe refuses with E1213 rather than answer a channel that
it never drew.

The channels and the probe are development-only code, and the release bundles keep none of them.
The release runner test builds the sketch runner both ways and checks that the development build
holds the probe's verdict text and the release build does not. The release renderer test does the
same for the debug views' and the lit channels' shader text, so a future change cannot pull the
channels into a page that a release build serves.
