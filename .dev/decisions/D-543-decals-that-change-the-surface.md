# D-543: Decals that change the surface under them

Status: decided and built.

Summary: A decal draws after the opaque pass with the scene's depth and lit color alone, so it can
darken or gloss what is already lit but cannot light the surface again. `materials.decal` takes a
`mode` when it is created. `'replace'` is the default and draws as before. `'multiply'` scales the
lit color by an unlit tint, `'gloss'` adds only a specular film, and `'stain'` draws both from one
material, with a second pass of its bucket. In pixel probes on all three GPU paths, without fog, no
pixel outside the decal changed. A multiply decal darkened its samples to within 2 percent of its
color and kept the wall's contrast within 0.3 percent.

## Question

Which decals that change one property or make a stain sink in can the decal pass draw honestly
without a G-buffer or a decal lookup in the lit pass, and how does the API expose them?

## Rule

- The default decal keeps its pipeline and its picture.
- A property decal keeps the surface's own texture and changes only its property. A multiply tint
  scales the lit surface in linear light and keeps the wall's contrast. A gloss film leaves the
  surface's color and contrast as they were and adds light only where its reflection falls. A
  stain does both.
- No new sampled texture, uniform, target or pass: the decal maps builds stay within WebGPU's 16
  sampled textures in a fragment stage, and a stain costs a second draw of its sorted run.
- A property decal does not tilt the surface's normal or remove the surface's own highlight.

## Data

| Check | Result |
| --- | --- |
| Rust pipeline and draw tests, for the GPU-driven and the CPU-culled builder | A multiply or gloss decal builds and draws one pipeline. A stain builds both and draws its tint before its gloss. A replace decal keeps the normal blend and neither build. Overlapping decals keep each run's passes in scene order, and a stain batch with row colors draws both passes with the row builds |
| Fault probes | With the mode never written, the picture's checker contrast fell to 0.998 against the wall's 2.965. With the gloss pass left out of the sorted bucket, the Rust tests failed |
| First-use module of the decals, WebGPU tone mapped | 21,598 bytes after Brotli, 7.9 percent more than without the new builds, against a budget of 128 KB |
| Pixel probes, 640 × 360, no tone curve, no anti-aliasing, no fog | Bare checker contrast 2.958 to 2.965. Multiply: contrast 2.964, and the light sample falls from 0.4849 to 0.2088, 0.0782 and 0.0381 in linear light, against the tint 0.4342, 0.1620 and 0.0802. Gloss: the light sample stays within 0.0018, the contrast at 2.944 to 2.965, and the center gains 0.838. Stain: contrast 2.901 to 2.908, and the center rises from the multiply's 0.068 to 0.999 |

The probes ran on a Mac with an Apple GPU, before the modes took the fog into account. The module
sizes come from a build with a narrowed list of shader builds, and also from before that change. The
GPU time of the new modes was not measured. A tint is unlit, a gloss lights each pixel once more as a
replace decal does, and a stain does both.

## Look

The new modes keep the wall's checker pattern and its light where a replace decal with a similar
color hid them (contrast 0.998 against the bare wall's 2.965 in the fault probe), and the gloss
and stain add a sharp reflection at the center while the surface keeps its own color and texture.
The pixel probes measure that difference: the gloss leaves the wall's samples and contrast as they
were and adds 0.838 linear luminance at the center; the multiply and stain darken the samples by
the tint and keep the contrast. A replace decal keeps the
pipeline and the shader path that it had.

## Decision

The API adds `mode` to `materials.decal`, fixed at creation: `'replace'` (the default), `'multiply'`,
`'gloss'` or `'stain'`. The mode is written once into the decal row's alpha-coverage-shift float,
which no decal feature reads.

- **Multiply** writes the decal's unlit base color and map, premultiplied by its mask, and draws
  with the multiply blend. The blend multiplies the scene color by the tint, so the surface's
  texture, light and shadows stay. On the HDR path the tint is linear light; on the 8-bit path
  it is the encoded color, as the multiply blend works on the display-encoded scene.
- **Gloss** draws a build of the decal shader that sets the surface's base color, metalness and
  emissive light to zero before the shared lighting, so only the dielectric specular lobe of the
  lights, environment and screen remains, shaped by the decal's roughness, normal, specular and
  occlusion values and maps. The additive blend adds it over the surface, which keeps its color
  and texture. It is a film over the surface, physically the wet or polished layer, and the
  surface's own highlight stays under it.
- **Stain** is a multiply decal and a gloss decal in one material. Its sorted bucket holds the
  tint pipeline, and `SortedBucket::gloss` holds the gloss pipeline drawn after it from the same
  instances, in both the GPU-driven and CPU-culled builders. The two passes stay consecutive per
  sorted run, so overlapping decals keep their order.
- The two shader builds use two new permutation names, `DECAL_TINT` and `DECAL_GLOSS`, sharing the
  bits of `AREA_LIGHTS` (`FXAA`) and `UPSCALE` (`CASTER_OFFSET`). No template lists both names of
  a shared value, neither bit is kept apart from any bit that the decal templates list, and the
  two are already kept apart from each other. A decal builds neither name
  for replace, one for multiply or gloss, and a stain uses both pipelines.
- **Fog and haze.** The scene color under a decal already holds the light that the fog and the sky's
  haze add. So the gloss build multiplies its reflection by the share of light that they let
  through, and adds none of their own light. The tint build moves its tint toward white by the same
  share, so a surface that the fog hides shows no tint. That is exact without fog, and right where
  the fog is as bright as the surface. The exact result would need the fog's light apart from the
  scene color. The picture test `decal-modes` draws the three modes on a wall in light fog.

Options rejected:

- A decal lookup inside the opaque lit pass (D-144 option A): rejected because the lit builds have
  no spare sampled texture for a decal atlas and would need a per-pixel decal list and projection.
  It could re-light a surface at a new normal or roughness, which the chosen way cannot.
- A G-buffer (D-144 option B): rejected by D-144 for its memory and forward-rendering cost.
- A copy of the opaque scene color read by the decal shader: rejected because a decal with maps
  already reads 16 of 16 sampled textures in its fragment stage, so it would need to drop the
  screen-space reflection binding or a map slot, and the copy pass would cost a full-screen copy
  in every frame that draws such a decal. The blend states give multiply and additive without it.

Left out, with the reason: changing only the normal, or lowering the surface's own roughness and
removing its highlight, needs the surface's material inputs at lighting time: the decal pass sees
only depth and lit color. Those need option A or B, or a surface function on the surface's own
material. The 8-bit path approximates the two blends: the tint multiplies the display-encoded
color and the gloss is tone mapped on its own before it adds; without fog, the HDR path is
exact in exposed linear light.

## Consequences

- `materials.decal` takes `mode`; `DecalMode` is exported and the API snapshot holds it. The mode
  is set once at creation and `set` does not change it.
- `frame.rs` picks the decal pipeline's blend and build from the mode; `sorted.rs` gives a stain a
  second pipeline; `cpu_culled/transparent.rs` records it after the tint; `lit.wgsl` adds the tint
  and gloss fragment paths.
- `docs/api/materials.md` documents the modes, what each uses and what it cannot do; the look guide
  and the skill move the row from missing to built with the setting to write. The README names
  that decals can tint or add a gloss film while keeping the surface's texture.
- Each decal template builds a tint build and a gloss build beside its replace build, so the
  first-use `decals` module grows by 8.3 percent after Brotli against the example word list's
  base, and 7.9 percent against the base built with the same local word list. A stain draws its
  box twice.
