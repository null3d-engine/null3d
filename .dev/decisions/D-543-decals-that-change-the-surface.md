# D-543: Decals that change the surface under them

Status: Built: `materials.decal` takes a creation-time `mode`, `'replace'` (the default, unchanged),
`'multiply'`, `'gloss'` or `'stain'`. The unit, shader, pixel and GPU checks and the docs hold at
this head. Nothing is pending.

Summary: A decal draws after the opaque pass with the scene's depth and lit colour alone, so it can
darken or gloss what is already lit but cannot re-light the surface. `'multiply'` scales the lit
colour by an unlit tint, `'gloss'` adds only a specular film, and `'stain'` draws both from one
material with a second pass of its bucket. In pixel probes on all three paths, pixels outside the
decal change by 0 levels, a multiply decal darkens its samples to within 2 per cent of its colour
and keeps the wall's contrast within 0.3 per cent, a gloss decal keeps the samples and adds 0.838
linear luminance at the centre, and a stain keeps the contrast within 2.2 per cent as its centre
rises from 0.068 to 0.999.

## Question

Which decals that change one property or make a stain sink in can the decal pass draw honestly
without a G-buffer or a decal lookup in the lit pass, and how does the API expose them?

## Rule

- The default decal keeps its pipeline and its picture.
- A property decal keeps the surface's own texture and changes only its property. A multiply tint
  scales the lit surface in linear light and keeps the wall's contrast. A gloss film leaves the
  surface's colour and contrast as they were and adds light only where its reflection falls. A
  stain does both.
- No new sampled texture, uniform, target or pass: the decal maps builds stay within WebGPU's 16
  sampled textures in a fragment stage, and a stain costs a second draw of its sorted run.
- A property decal does not tilt the surface's normal or remove the surface's own highlight.

## Data

| Check | Result |
| --- | --- |
| Rust decal pipeline and draw tests, WebGPU and WebGL2 (multi-draw on and off) | 10 of 10 pass; a multiply or gloss decal builds and draws one pipeline, a stain builds both and draws its tint before its gloss; a replace decal keeps the normal blend and neither build; overlapping decals keep each run's passes in scene order, and a stain batch with row colours draws both passes with the row-values builds |
| Fault probes | With the mode never written from `materials.decal`, the mode unit test fails and all three pixel tests fail at the checker contrast (0.998 against 2.965). With `decal_key` returning replace for every mode, both Rust mode tests fail at "a build of the decal's mode". With the gloss pass left out of the sorted bucket, both fail at "one pipeline per pass". Restored, all pass |
| Rust decal mode row test | reads 0, 1, 2 and 3 from the row; a non-decal material and a missing row read replace; a two-float write is refused |
| Permutation table test | 40 names, 10 shared pairs, 60 kept-apart pairs; pass |
| Shader build, 455 narrowed permutations | 9,176 builds pass the manifest checks and compile, including the decal tint and gloss builds |
| Decal first-use modules, WebGPU tone-mapped build | The tone-mapped decals module is 283,942 bytes raw and 21,598 after Brotli; the largest decal first-use module is 296,938 raw and 22,469 after Brotli. Against the example word list's 212,444 and 19,941 before, 8.3 per cent more Brotli; against the base built with the same local word list, 20,009 before, 7.9 per cent more. Within the 128 KB budget |
| GPU check against the branch start e82c571038, S4 and S6 on WebGPU at Medium and High | passed, all four same: s4 medium 3.23 to 3.21 ms (-0.2%, noise 0.6%); s6 medium 7.97 to 7.94 ms (-0.4%, noise 1.5%); s4 high 3.08 to 2.87 ms (-6.2%, noise 3.1%); s6 high 11.26 to 11.20 ms (+0.3%, noise 3.9%). The benchmark pages draw no decals, so this measures a general frame, not decal timing |
| Browser pixel probes, 640 x 360, tone mapping none, antialias none, webgpu, compat and webgl2 | outside the decal: 0 levels changed; bare checker contrast 2.958 to 2.965; multiply contrast 2.964 and the light sample 0.4849 becomes 0.2088, 0.0782, 0.0381 against the linear tint 0.4342, 0.1620, 0.0802 (ratios 0.431, 0.161, 0.079), with no centre highlight; gloss keeps the light sample 0.4849 within 0.0018 and the contrast 2.944 to 2.965, and adds 0.838 linear luminance at the centre; stain keeps the contrast 2.901 to 2.908 and the light sample 0.2088, 0.0787, 0.0388, and raises the centre from the multiply's 0.068 to 0.999 |

How the data was produced: `cargo test -p null3d-render --test decals`, `cargo test -p null3d-render
--lib decal`, `cargo test -p null3d-gpu permutation`, `cargo test -p null3d-wasm --lib
the_generated_module_is_current`, `cargo test -p null3d-shaders --lib`, `bun tools/shaders.ts` with
the recorded example word list and the new decal words, and `bun run test:browser
image/decal-property.spec.ts` on a Mac with an Apple GPU. The full-repository shader build test was
not run; the manifest checks ran in the shader build. The decal first-use module sizes are for the
narrowed word list and use Brotli quality 11. The pixel probes ran on a Mac with an Apple GPU
through Playwright's Chrome for Testing at this head, with the page start calibrations at 1.29 ms
and other sessions on the machine. The GPU check ran `bun run bench:gpu-check --prepare --no-build`
and `--measure` against the prepared e82c571038 baseline, whose benchmark pages match this
branch's. Those pages draw no decals, so the GPU check measures a general frame, not decal timing.

## Look

The new modes keep the wall's checker pattern and its light where a replace decal with a similar
colour hid them (contrast 0.998 against the bare wall's 2.965 in the fault probe), and the gloss
and stain add a sharp reflection at the centre while the surface keeps its own colour and texture.
The pixel probes measure that difference: the gloss leaves the wall's samples and contrast as they
were and adds 0.838 linear luminance at the centre; the multiply and stain darken the samples by
the tint and keep the contrast. No reference picture
moves: a replace decal emits the same pipeline and reads the same shader path as before, so the
decals demo and the image tests hold.

## Decision

The API adds `mode` to `materials.decal`, fixed at creation: `'replace'` (the default), `'multiply'`,
`'gloss'` or `'stain'`. The mode is written once into the decal row's alpha-coverage-shift float,
which no decal feature reads.

- **Multiply** writes the decal's unlit base colour and map, premultiplied by its mask, and draws
  with the multiply blend. The blend multiplies the scene colour by the tint, so the surface's
  texture, light, shadows and fog stay. On the HDR path the tint is linear light; on the 8-bit path
  it is the encoded color, as the multiply blend works on the display-encoded scene.
- **Gloss** draws a build of the decal shader that sets the surface's base colour, metalness and
  emissive light to zero before the shared lighting, so only the dielectric specular lobe of the
  lights, environment and screen remains, shaped by the decal's roughness, normal, specular and
  occlusion values and maps. The additive blend adds it over the surface, which keeps its colour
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

Options rejected:

- A decal lookup inside the opaque lit pass (D-144 option A): rejected because the lit builds have
  no spare sampled texture for a decal atlas and would need a per-pixel decal list and projection.
  It could re-light a surface at a new normal or roughness, which the chosen way cannot.
- A G-buffer (D-144 option B): rejected by D-144 for its memory and forward-rendering cost.
- A copy of the opaque scene colour read by the decal shader: rejected because a decal with maps
  already reads 16 of 16 sampled textures in its fragment stage, so it would need to drop the
  screen-space reflection binding or a map slot, and the copy pass would cost a full-screen copy
  in every frame that draws such a decal. The blend states give multiply and additive without it.

Left out, with the reason: changing only the normal, or lowering the surface's own roughness and
removing its highlight, needs the surface's material inputs at lighting time: the decal pass sees
only depth and lit colour. Those need option A or B, or a surface function on the surface's own
material. The 8-bit path approximates the two blends: the tint multiplies the display-encoded
colour and the gloss is tone mapped on its own before it adds; the HDR path is exact in exposed
linear light.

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
  first-use `decals` module grows by 8.3 per cent after Brotli against the example word list's
  base, and 7.9 per cent against the base built with the same local word list. A stain draws its
  box twice.
