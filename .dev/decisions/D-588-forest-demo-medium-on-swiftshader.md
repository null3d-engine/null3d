# D-588: The forest demo draws Medium without MSAA on SwiftShader

Status: decided and built. The lighter load's time and pictures await a CI run.

Summary: `demo-forest` draws at Medium without MSAA on SwiftShader alone, as the `ocean` demo takes Low there. Its SwiftShader picture test took 492 s on WebGPU in CI run 53083181915, which put that one test past the shard plan's 20-minute job limit on a slow machine. The trees, their levels, the understory, the wind, the sky, the sun's shadows and the fog stay; FXAA replaces the four samples of MSAA, the bounce light and WebGPU's GPU occlusion culling stop, contact shadows drop to none on WebGPU and four steps on WebGL2, the fog slices halve from 64 to 32 and the anisotropy cap falls from 8 to 4. The real GPU, other browsers and the devices draw High as before.

## Question

Commit 8742d0c6f4 refreshed `tests/shard-times.json` from CI run 53083181915. It recorded `demo-forest on webgpu` at 492 s, against 242 s in the record before, and `bun tools/shard-plan.ts` then threw: one test alone would hold a CI job 20.8 minutes on a slow machine, past the 20-minute limit. What real reduction brings it under the limit without raising the limit, and without changing what the real GPU draws?

## Rule

Keep the 20-minute shard limit and every CI limit as they are. The demo keeps its purpose on SwiftShader: the 56,000 trees, their levels of detail, the understory, the wind and the sky. The full High picture stays what the real GPU, other browsers and the devices draw. A software-GPU reference comes from CI's own drawing alone, and a shard time comes from a CI run.

## Data

| CI run 53083181915, from the refreshed `tests/shard-times.json` | Recorded seconds |
| --- | --- |
| `demo-forest` on compat (SwiftShader) | 115 |
| `demo-forest` on webgl2 (SwiftShader) | 240 |
| `demo-forest` on webgpu (SwiftShader) | 492 (242 before the refresh) |

How the plan's figure is made (`tools/lib/shard-times.ts`): `slowJobMinutes(seconds) = ((seconds + 49) / 60) * 2.07 + 2.1`, where 49 s is the shard start, 2.07 is the slowest machine against the median, and 2.1 minutes is the setup. At 492 s that gives 20.8 minutes; a test under 469.8 s gives under 20 minutes. With the old 242 s it gave 12.1 minutes.

What the image test draws at High, and what Medium removes in this demo: the image page asks for MSAA on every sketch at a preset below Ultra (D-556), so the held frame shades every tree's fragments four times over. The demo's sun casts shadows, so High's contact shadows (8 steps) and, on the HDR paths, its bounce light (4 rays) draw; the fog that the sketch sets takes 64 slices a frame; the anisotropy cap is 8; and on WebGPU the GPU occlusion culling runs. With `antialias=preset` Medium draws FXAA, turns the bounce light off, drops contact shadows to 0 steps on WebGPU and 4 on WebGL2, halves the fog slices to 32 and the anisotropy cap to 4, and turns WebGPU's GPU occlusion culling off; the far cascades also refresh less often. The same trees, levels, understory, wind, sky and sun's shadows draw. Ambient occlusion and screen-space reflections draw at no preset here, because the forest's `post.set` names neither and both start off; no forest material scatters light, so the subsurface blur is off; and the demo has one directional sun with no angular size and no point or spot lights, so the shadow atlas's tiles and the soft shadow taps draw nothing. The shared `cloudSteps=0` switch draws the flat cloud layer at both presets. WebGL2 ran the same High preset in 240 s and compatibility mode in 115 s against WebGPU's 492 s, so the fall from 492 s also includes whatever WebGPU's own High path costs, GPU occlusion culling among it; the split between those and MSAA was not measured.

## Decision

`demo-forest` takes `swiftShaderSwitches: ['preset=medium', 'antialias=preset']` in `examples/demos.ts`. The harness applies them only in the `chromium-swiftshader` environment; every other run keeps the High picture. The demo's sketch and assets do not change.

The lighter picture must be drawn by CI. The three `chromium-swiftshader` references of `demo-forest` (webgpu, compat and webgl2) now differ from what SwiftShader draws, so they are owed to a CI run started with `-f drawn-images=true`, accepted with `bun run images:review --ci <run> --accept demo-forest`. The real-GPU references do not change.

The shard time must be measured by CI too. `1b61a0b9f4` removes the stale `demo-forest on webgpu` entry from `tests/shard-times.json`, keeping the compat and webgl2 entries, so the plan counts the test as 60 s and `bun run test:browser-plan` passes: 187 shards and a slowest job of 19.9 minutes on a slow machine. The entry returns from the next CI run's own median with `bun run test:browser-times --write --add --run <id>`.

## Consequences

- The next drawn CI run draws `demo-forest`'s three SwiftShader pictures at Medium without MSAA, and its browser jobs record the new time. Refresh the times from that run with `bun run test:browser-times --write --add --run <id>`, then `bun run test:browser-plan` must pass with the recorded time under 470 s.
- If the recorded time still exceeds 470 s, the next lever is the Low preset (the phone path: 8,000 near trees in full and the rest as cards), or a split of the test's group; the 20-minute limit stays.
- The real GPU, other browsers and the devices keep High as the demo draws it: MSAA, contact shadows, bounce light on the HDR paths, 64 fog slices and the full anisotropy cap.
