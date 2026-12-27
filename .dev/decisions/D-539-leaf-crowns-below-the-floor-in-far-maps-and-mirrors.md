# D-539: Leaf crowns below the floor in far shadow maps and mirrors

Status: decided and built. Task: #931.

Summary: A far cascade of the sun's shadows and a mirror may keep fewer than a mesh's fixed share of its leaf cards, by their own texels or pixels, down to the crown's width floor. The cards that stay grow so their outer edge moves by about one of those texels or pixels more. In Creek's opening view at Low the far cascade falls from 846,000 to 735,000 triangles a frame and the mirror from 418,000 to 370,000, while the camera and the near cascade keep their counts and the camera's picture of the crown keeps its geometry.

## Question

A crown never draws under a fixed share of its cards, and a far cascade of the sun's shadows and a mirror take the share that the camera picked. Which lower share may they keep, how may their cards grow, and what card levels hold them?

## Rule

- The camera, the near cascade of the sun's shadows, the lens views that follow the camera, and the tiles of spot and point lights keep the camera's share and the mesh's fixed floor.
- A far cascade thins by its own world texels; a mirror thins by its own pixels. Each may keep fewer cards than the camera's share and never fewer than the crown's width floor.
- The cards that stay grow so the card's outer edge moves by about one of the view's own texels or pixels more: one outline unit is `sqrt(2) / 0.6 = 2.357` units of grown card width. The share that growth gives is the lower share.
- The camera's card geometry does not change: its chosen level and keep share are unchanged, including its stop at the mesh's fixed floor.
- The ground shade keeps its darkness and its outline within about a texel, and a crown lit by the far map does not shade itself in patches.
- Mesh bounds cover the grown cards in the far map's and mirror's culling tests on both GPU and CPU culling, while their level and card measures keep the camera's bounds.

## Data

The pass triangle counts are from a dev build with the culled draws' indirect arguments read back on the GPU, in the Creek opening view at Low, 617 by 1,130 at render scale 0.5, WebGPU in Chrome on a Mac, after the scene settled. Before is the base at `273023ead3`; after is the worktree of this change.

| Pass in Creek's opening view | Before | After | Change |
|---|---|---|---|
| Camera opaque | 604,143 | 605,609 | +0.2% |
| Mirror opaque (view 1) | 417,580 | 369,739 | -11.5% |
| Near cascade (cascade 0) | 169,802 | 169,856 | +0.0% |
| Far cascade (cascade 1) | 846,207 | 734,721 | -13.2% |

The camera and near cascade stay within the frame-to-frame difference of the scene. The far cascade and mirror drop 111,486 and 47,841 triangles a frame. The capture's draw count rose from 1,420 to 1,532 a frame, because each extra card level adds an empty draw.

The crown sizes below are the stored card meshes' widths and median cards in the far map's texels or the mirror's pixels. The far map's Low texel is 0.104 m in Creek and 0.267 m in Island; the camera's share is at 50 m in Creek and 150 m in Island. The mirror is Creek's, 142 px tall, at a pixel of 0.2917 m at 50 m. Keep shares come from the rule in `levels.rs`; a level is the next stored share whose switch threshold is above that keep.

**Creek far cascade, Low, texel 0.104 m, camera at 50 m**

| Crown | Width (texels) | Card (texels) | Width floor | Keep before → after | Grown card (texels) before → after | Level before → after |
|---|---|---|---|---|---|---|
| azalea-tufts | 17.4 | 1.54 | 0.0386 | 0.0625 → 0.0386 | 5.7 → 7.3 | 0.125 → 0.070 |
| clipped-shrub-tufts | 18.0 | 1.90 | 0.0554 | 0.0625 → 0.0554 | 7.1 → 7.5 | 0.125 → 0.090 |
| autumn-clump-tufts | 18.4 | 1.15 | 0.0195 | 0.0625 → 0.0260 | 4.3 → 6.6 | 0.125 → 0.042 |
| pine-low-leaves | 29.3 | 4.06 | 0.0945 | 0.2301 → 0.1362 | 7.9 → 10.2 | 0.350 → 0.250 |
| rim-conifer-tufts | 29.4 | 4.34 | 0.1073 | 0.2628 → 0.1555 | 7.9 → 10.2 | 0.500 → 0.250 |
| pine-narrow-leaves | 56.2 | 5.18 | 0.0419 | 0.3740 → 0.2213 | 7.9 → 10.2 | 0.700 → 0.350 |
| pine-tall-leaves | 59.6 | 5.24 | 0.0382 | 0.3838 → 0.2271 | 7.9 → 10.2 | 0.700 → 0.350 |
| maple-leaves | 69.2 | 3.09 | 0.0098 | 0.1331 → 0.0788 | 7.9 → 10.2 | 0.250 → 0.125 |
| beech-leaves | 71.9 | 4.34 | 0.0180 | 0.2628 → 0.1555 | 7.9 → 10.2 | 0.500 → 0.250 |
| birch-leaves | 72.9 | 3.00 | 0.0084 | 0.1258 → 0.0744 | 7.9 → 10.2 | 0.250 → 0.125 |
| oak-leaves | 76.1 | 4.63 | 0.0183 | 0.2989 → 0.1769 | 7.9 → 10.2 | 0.500 → 0.350 |

**Island far cascade, Low, texel 0.267 m, camera at 150 m**

| Crown | Width (texels) | Card (texels) | Width floor | Keep before → after | Grown card (texels) before → after | Level before → after |
|---|---|---|---|---|---|---|
| cypress-leaves | 9.1 | 2.64 | 0.4134 | 0.4131 → 0.4131 | 3.8 → 3.8 | 0.700 → 0.700 |
| oleander-leaves | 10.7 | 0.66 | 0.0189 | 0.0625 → 0.0189 | 2.5 → 4.5 | 0.125 → 0.032 |
| olive-leaves | 28.7 | 3.19 | 0.0608 | 0.1040 → 0.0658 | 9.2 → 11.5 | 0.180 → 0.125 |
| holm-oak-leaves | 37.0 | 2.34 | 0.0199 | 0.0625 → 0.0387 | 8.7 → 11.1 | 0.125 → 0.070 |
| stone-pine-leaves | 47.4 | 3.66 | 0.0294 | 0.1368 → 0.0866 | 9.2 → 11.5 | 0.250 → 0.180 |

**Creek mirror, Low, 142 px tall, pixel 0.2917 m at 50 m**

| Crown | Width (pixels) | Card (pixels) | Width floor | Keep before → after | Grown card (pixels) before → after | Level before → after |
|---|---|---|---|---|---|---|
| azalea-tufts | 6.2 | 0.55 | 0.0386 | 0.0625 → 0.0386 | 2.0 → 2.6 | 0.125 → 0.070 |
| clipped-shrub-tufts | 6.4 | 0.68 | 0.0554 | 0.0625 → 0.0554 | 2.5 → 2.7 | 0.125 → 0.090 |
| autumn-clump-tufts | 6.5 | 0.41 | 0.0195 | 0.0625 → 0.0195 | 1.5 → 2.7 | 0.125 → 0.032 |
| pine-low-leaves | 10.5 | 1.45 | 0.0945 | 0.0949 → 0.0945 | 4.4 → 4.4 | 0.180 → 0.180 |
| rim-conifer-tufts | 10.5 | 1.55 | 0.1073 | 0.1075 → 0.1073 | 4.4 → 4.4 | 0.180 → 0.180 |
| pine-narrow-leaves | 20.0 | 1.84 | 0.0419 | 0.0625 → 0.0419 | 6.9 → 8.4 | 0.125 → 0.070 |
| pine-tall-leaves | 21.3 | 1.87 | 0.0382 | 0.0625 → 0.0382 | 6.9 → 8.9 | 0.125 → 0.070 |
| maple-leaves | 24.6 | 1.10 | 0.0098 | 0.0625 → 0.0251 | 4.1 → 6.4 | 0.125 → 0.042 |
| beech-leaves | 25.6 | 1.55 | 0.0180 | 0.0625 → 0.0314 | 5.7 → 8.1 | 0.125 → 0.054 |
| birch-leaves | 26.0 | 1.07 | 0.0084 | 0.0625 → 0.0246 | 4.0 → 6.3 | 0.125 → 0.042 |
| oak-leaves | 27.1 | 1.65 | 0.0183 | 0.0625 → 0.0326 | 6.1 → 8.5 | 0.125 → 0.054 |

The Island opening view's far cascade measured 203,208 before and 203,380 after, a difference of 172 triangles from the wider culling bounds; the table gives the rule's picks for the listed crowns at the reference distance. The picture evidence covers Creek as before and the Island pairs unchanged: the Island pairs at Midday and Golden have no differing pixels in the paired run. A second capture of Golden differed by 1.97% of pixels, with a mean difference of 0.02 levels and a maximum of 23, which is the demo's own frame noise.

## Look

Creek and Island were drawn before and after at Midday and Golden, in a held frame at 0.5 s, 617 by 1,130 at render scale 0.5, Low, WebGPU. 

Against the base, Creek's Midday differs in 26.87% of pixels (16.25% by more than 2 levels, 6.56% by more than 8, mean 1.70, maximum 109) and Golden in 24.25% (11.54% by more than 2, 3.32% by more than 8, mean 1.03, maximum 63). The differing pixels lie on leaf cards, mostly the far and middle crowns whose shadows the far cascade casts; the crown silhouettes, the ground shade and the cliff faces show no visible change in the pair. The difference image shows leaf-scale shading changes, with no patch of a crown uniformly lighter or darker. Crops of the lower view, the top trees and the haystack show the same crown outline and cover. An intermediate build without the wider culling bounds showed bright patches on cliff leaves; with the bounds grown for the lower keep they match the base scene's shadow there.

The camera's own card draws are unchanged: its opaque triangle count stays about 604,000 to 606,000 a frame, and its card level picker stops at the mesh's floor. A test checks that a camera picks the floor's level, not the lower level that a far map may pick.

## Decision

The conservative outline-limited share is taken. The full own-texel rule, which took the keep to the view's card size without a bound, changed the crown's shadow edges by more than a texel and showed bright and dark patches on far-lit crowns; it is rejected. Keeping the mesh's fixed floor in far maps and mirrors gives almost no triangle fall, because a far cascade already draws its cards near the floor; it is rejected.

The rule is in `null3d_core::levels`: a far cascade sets its card factor to `1 / (texel * pixels)` and remembers the camera's factor to cap the old keep; a mirror uses its own pixel factor; both call the shared lower-share target. The LevelRule picks card levels by the keep share, clamped to the mesh's floor for the camera and at the lower share for these views. `cull.wgsl` repeats the rule and grows the far view's and mirror's bounding tests to the card growth that the keep asks for; the CPU culler (`null3d_core::culling`, used by WebGL2) grows its far-map and mirror bounds by the same factor, and both keep their level and card measures on the camera's bounds. The vertex shader's existing cover growth serves the lower shares without a change.

The card planner's shares run from 0.7 down to 0.011, and it builds levels down to the crown's width floor. A file's levels stop at the old fixed floor, so the glTF loader builds the lower levels from the stored card record and base indices: the fixed pieces and the leading ranked cards of each share, down to the width floor. The loader checks the share thresholds and stops at the crown's width floor. The planner builds the same levels for meshes made in code, and a caller's explicit `floor` also bounds them. A file's width floor is read from its card vertices' box (the stored record's rank above zero), leaving out fixed pieces, as D-470 gives.

Rejected:

- **Take the view's own card size as the share with no outline limit.** The lower keep would grow the cards far past the camera's outline and patches appear on self-shadowed crowns.
- **Keep the fixed floor in far maps and mirrors.** The far cascade's trees already sit at the floor or near it, so the level pick would rarely change; the measured far map fell by under 3,000 triangles.
- **Grow the mesh bounds that levels and cards measure from.** It changes the camera's card keep and level picks, so the camera picture changes.
- **Accept missing caster shadows at the far cascade's edge.** Tests showed bright patches where the old bounds cut the grown cards; the culling bounds are widened only for the bound tests instead.

## Consequences

- `packages/engine/levels/cards.js` exports the extended `CARD_SHARES` and `cardExtent` and builds lower levels to the width floor; `packages/engine/src/scene/gltf.ts` adds lower levels from a file's stored card record at load and reads the width floor from the card vertices; `packages/engine/src/scene/resources.ts` passes the crown width floor. The exported helper adds 4.1% after Brotli to `js/page-gltf.js` and `js/sketch-worker-gltf.js`, recorded in a `Size-Growth:` trailer.
- `crates/null3d-core/src/levels.rs` adds the lower-share target and the floor-aware card level pick; `crates/null3d-render/src/frame.rs` gives the far cascades and mirrors their own card factor and lower flag; `crates/null3d-shaders/wgsl/cull.wgsl` repeats the rule and widens only the culling bounds; `crates/null3d-core/src/culling.rs` widens the CPU culler's bounds by the same factor on WebGL2.
- `crates/null3d-render` passes the camera factor, the texel flag, the lower flag and the card size through the culling header; the bucket records and instance bucket add the crown width floor. `packages/engine/src/generated/gpu.ts` moves `SIZE_BUCKET_WORDS` to 20 and `SIZE_CULL_PARAMS_BYTES` to 4,400.
- A file's extra card levels add one draw per level and view; Creek's opening view measured 112 more draw calls a frame, against 111,000 fewer far-cascade triangles.
- `docs/concepts/lod.md` and [D-470](D-470-look-alike-leaf-card-levels.md) describe the lower rule and levels.

## References and screenshots

The changed held frames come from the wider far-map and mirror card bounds and the lower card levels: Creek opening at Low differs in 26.87% of pixels at Midday and 24.25% at Golden on WebGPU, and 24.34% at Midday on WebGL2. The shared head `75f38d8f00` was merged after `2c7d38f4ca` (as `f115736232` and then `9ac66a595a`), and the references were redrawn on that merge:

- **Mac GPU (`chrome-real-gpu`)**: eleven references were accepted in `e189c951a3`: `demo-creek` on webgpu; `creek-gust` on webgl2; `creek-render-scale-opening`, `creek-render-scale-route` and `creek-water-close` on webgpu, compat and webgl2. All thirteen Creek real-GPU tests pass against them; `demo-island`, `leaf-look-near`, `leaf-look-far` and 90 other foliage, terrain, impostor, wind-card and custom-cutout tests pass unchanged. `demo-creek` on compat and webgl2 still matches its old real-GPU reference.
- **CI SwiftShader (`chromium-swiftshader`)**: thirteen references were accepted from drawn run `52144949015` at `f115736232`: `demo-creek` on compat, webgl2 and webgpu (0.21%, 0.20% and 0.21% of pixels differ against the old references); `creek-gust` on webgl2 (0.80%); `creek-render-scale-opening` on compat, webgl2 and webgpu (0.38% on each); `creek-render-scale-route` on compat, webgl2 and webgpu (1.49%, 1.44% and 1.49%); and `creek-water-close` on compat, webgl2 and webgpu (0.76%, 0.68% and 0.76%). These were the only SwiftShader references that run moved beyond tolerance; `demo-island` and `leaf-look` candidates matched the references in every tier. The run's other non-Creek differences (`clouds-layers-sea`, `shadows-custom`, `transparency`, `vertex-types`) compared against references that `75f38d8f00` had already updated.
- **Linux WebGL2 (`linux`)**: the four shared Creek views were not redrawn. `demo-creek`, `creek-render-scale-opening`, `creek-render-scale-route` and `creek-water-close` each timed out in Firefox on Linux at the 600 s worker capture limit in run `52144949015`; `creek-gust` is skipped on Firefox. Those four Linux references remain owed.
- **Merged shared missing references**: the merge also completed the shared branch's missing SwiftShader set: `water-mirror` on compat and `grounded-low-sun` on webgpu came from drawn run `52141978961` at `75f38d8f00`; `cloud-shadows-layers` on compat, webgl2 and webgpu were drawn on this Mac's SwiftShader with `CI=1` because both CI runs timed out the 32-step layer at 600 s, and are recorded in `tests/image/local-references.json` until CI draws them.

Island's paired pictures are unchanged: the real-GPU pairs have no differing pixels, and the Island SwiftShader candidates match their references exactly. Neither `api/quality/presets-side-by-side` nor `concepts/quality-presets/presets-side-by-side` has a WebP in this tree or is shown on its page at this head; `docs:check` passes. When placed, the `api/quality` shot must be drawn from this head; the `concepts/quality-presets` shot uses Skyway and its sources hold.

## Record note

The first change `27eb96127a` carries a `Docs-Checked:` trailer that names this record as D-536. The record was renumbered D-539 in `3aa8e8997a` when soft lamp shadows took D-536. The earlier trailer was left as it was rather than rewrite history.
