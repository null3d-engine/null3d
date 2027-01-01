# D-588: The forest demo draws Medium without MSAA on SwiftShader

Status: decided and built. The lighter load's time and pictures await a CI run.

Summary: `demo-forest` draws at Medium without MSAA on SwiftShader alone, as the `ocean` demo takes Low there. Its SwiftShader picture test took 492 s on WebGPU in CI run 53083181915, which put that one test past the shard plan's 20-minute job limit on a slow machine. The trees, their levels, the understory, the wind and the sky stay; the preset's ambient occlusion, contact shadows, bounce light, subsurface scattering, reflection and fog steps go, and FXAA replaces MSAA. The real GPU, other browsers and the devices draw High as before.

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

What the image test asks of SwiftShader at High: the image page asks for MSAA on every sketch at a preset below Ultra (D-556), so the held frame shades every tree four times over, with High's ambient occlusion (0.5 scale), contact shadows (8 steps), bounce light (4 rays), subsurface samples (17), 48-step reflections, 64 fog slices and 16 shadow tiles of 1024 texels. Medium turns off ambient occlusion, contact shadows, bounce light and subsurface scattering, lowers the reflection and fog steps and the soft shadow taps, and takes 512-texel tiles; with `antialias=preset` it draws FXAA. The shared SwiftShader switch already draws the flat cloud layer at both presets. WebGPU's GPU occlusion culling is on at High and off at Medium. Which of these doubles WebGPU's time against WebGL2's 240 s was not measured separately; the preset's passes that SwiftShader executes per fragment and per vertex account for several times the work.

## Decision

`demo-forest` takes `swiftShaderSwitches: ['preset=medium', 'antialias=preset']` in `examples/demos.ts`. The harness applies them only in the `chromium-swiftshader` environment; every other run keeps the High picture. The demo's sketch and assets do not change.

The lighter picture must be drawn by CI. The three `chromium-swiftshader` references of `demo-forest` (webgpu, compat and webgl2) now differ from what SwiftShader draws, so they are owed to a CI run started with `-f drawn-images=true`, accepted with `bun run images:review --ci <run> --accept demo-forest`. The real-GPU references do not change.

The shard time must be measured by CI too. The committed `tests/shard-times.json` keeps 492 s until the next CI run records the lighter load, and `bun run test:browser-plan` fails until then on the recorded figure. A temporary local figure was used only to check the plan and is not committed.

## Consequences

- The next drawn CI run draws `demo-forest`'s three SwiftShader pictures at Medium without MSAA, and its browser jobs record the new time. Refresh the times from that run with `bun run test:browser-times --write --add --run <id>`, then `bun run test:browser-plan` must pass with the recorded time under 470 s.
- If the recorded time still exceeds 470 s, the next lever is the Low preset (the phone path: 8,000 near trees in full and the rest as cards), or a split of the test's group; the 20-minute limit stays.
- The real GPU, other browsers and the devices keep High with MSAA, ambient occlusion, contact shadows, bounce light and subsurface scattering.
