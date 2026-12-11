# Layered clouds: running notes

Worktree: scratchpad/wt-layered-clouds, branch hiddentao/layered-clouds, from 5dbadc956.
Design: scratchpad/sea-of-cloud-design.md (copy of the report branch's design.md).

## Plan

A. API: `atmosphere.clouds = { layers: [...], wind, windDirection, boil, growth, seed }`. Physical sky only
   (the analytic sky keeps today's tier, design 5.1). Per layer: kind, base, thickness, coverage, density,
   size, towers, top, lifetime, opacity. No `shafts` (not built; gaps guide).
B. Core values block: new places after STARS. TS resolves the kind defaults; Rust packs.
C. Rust: Atmosphere gets the layers; SkyUniform (SkyValues) grows with the layer block, so WebGL2 needs no
   new uniform binding (group 1 has eight slots, all used).
D. New shader sky_volume_layers.wgsl, own first-use family, three new templates reusing the
   CLOUDS_ATMOSPHERE and CLOUD_HISTORY layouts. Today's tier and its family stay byte-identical.
E. History: one new arm (march template). Camera place joins the cloud source while layers are on.
F. Low/Medium: each layer as a flat plane at its height (sky_physical + sky_tables panorama), uniform branch.
G. Sky maps: layered type uses the planes in the map.
H. CPU light: planes model.
I. Tests: TS unit, Rust unit, image tests (march + planes, 3 paths), grain figures, cost test.
J. Docs, skills, decision record, API snapshot, gaps.

## Phase

- [x] A/B/C plumbing (wasm, TS options and checks, uniform 576 bytes)
- [x] D shader + templates written (sky_volume_layers.wgsl); first full shader build running
- [x] E history: one arm in cloud_history.rs; CloudSource.at(camera eye) while layered
- [~] F/G/H: planes lib written (lib/sky_cloud_planes.wgsl), still to hook into sky_physical.wgsl and
      sky_tables.wgsl panorama and the march's sheets; maps march 0 steps while layered (planes);
      maps compare layers (CloudLayers::near); CPU planes in physical_sky_light; Low stand-in
      maps the most-hiding layer to the flat keys (CloudLayers::flat)
- [~] I tests: Rust unit (cloud_layers 6, physical_sky_light +2), TS unit (scene.test 2, preloads);
      image manifest entries clouds-layers, -sea, -planes, -planes-ground; grain/cost pages take ?layered
- [ ] J docs
- [ ] landing checks, gpu-check

## Figures

Baseline build (5dbadc956): core wasm 616.6 / 616.0 KB brotli (96.3%); start download gzip left:
pipelined WebGL2 1,221 B, main-thread WebGL2 2,401 B, low latency 6,792 B; gltf-worker 142 B left.
Today's clouds family: shaders-clouds-wgsl 8.2 KB br, -glsl 10.2 KB br.
A full shader build takes about 20 min after a change to lib/sky_scattering.wgsl.

## Session 2 (after the context summary)

- Fixed: shader build errors (reserved word `from`; Adreno 830 whole-block copies; Adreno 619 struct
  arrays in GLSL → planes return vec4, layers passed one by one).
- Fixed: detail mip level was always >= 2.585 (clamped before adding the detail's levels).
- Look: ambient raised to the flat layer's (SKY_BASE 0.8, SKY_TOP 1.4), MANY_SCATTERING 4 (1/pi),
  TOWER_COVER 0.6, anvil spread 2.5x with narrower stem.
- March reach cut to 60 km (MARCH_FARTHEST), handover over its last quarter to each layer's plane;
  plane_layers draws sheets and far bodies, front/behind by the march's distance.
- Planes filter at the footprint's mean width (sqrt(slant)), not its long axis.
- Build: core wasm 619.8 KB br (+3.2 KB, 96.8%); largest start 249,853 of 262,144 br (12,291 left);
  pipelined WebGL2 start gzip 714 B left.
- Grain (webgpu, layered): run 1 diff 4.73; after detail fix + handover 5.32; after plane mean width
  3.59 (edges fine detail 7.21 vs ref 7.25; grain 2.21; corr down 0.076 across 0.292). Bias in the
  far band (rows 150-359) and +1 level in the near band.
- Experiment: cloudSteps 96 in the grain sketch (temporary!) to test whether the bias is step length.
  REVERT the sketch's cloudSteps to 32 after.
