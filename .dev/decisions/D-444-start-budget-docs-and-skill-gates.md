# D-444: The start budget, the loading levers and the skill's start gates

Status: decided, and built in the docs and the develop skill. The engine code and the public API are unchanged.

Summary: The start-time guide gives a budget model with the rates to plan it, and the develop skill adds start gates beside the frame gates. The quality presets page gives the hard limits on each device. The deploying guide gives HTTP/2, and the loading guide gives later groups and reduced first maps. A first view is chosen at the mock-up stage, before the final assets are made.

## Question

Where do the loading features' numbers and recipes live for a page's developer, and what gates does the skill teach before a scene is built?

## Rule

One source per fact. The docs page that owns a feature states its numbers, and the skill links to it. A gate is a hard line with a present limit, not an aim. Every figure names its basis, and a planning figure says that it is one.

## Data

The start's terms and the rates to plan them:

```text
T = t_engine + D / B + M / R_d + V / R_u + P * c + t_build + t_draw
```

| Rate | Value to plan with | Basis |
| --- | --- | --- |
| Link `B` | 2.4 MiB/s (20 Mbit/s), or 1.2 MiB/s (10 Mbit/s) | The engine's phone runs used 4 to 9 Mbit/s over a tunnel. `bench start`'s `phone-20` profile applies 20 Mbit/s with 100 ms round trips |
| Decode `R_d` | About 60 MiB/s for meshes and KTX2 files, about 12 MiB/s for PNG | Planning figures for the CPU decode, not measurements. A mesh's parse and a KTX2 decode both run on the CPU, and PNG is the slowest of the common image decodes |
| Upload `R_u` | About 100 MiB/s | Low uploads 2 MiB a frame, and upload-only frames run at about 50 per second |
| Pipeline `c` | About 0.12 s | A Pixel 9 built 45 to 63 pipelines in 3.1 to 6.7 s |
| Engine start `t_engine` | About 5 s | The engine's small demo drew its first frame at 4.0 s on a Pixel 9, and a page adds its own scripts and UI |
| Draw `t_draw` | About 0.3 s | One frame at the render scale that the first view pins |

The worked example: 20 MiB downloaded, 40 MiB of meshes, 80 MiB of textures, 24 pipelines and a 1.8 s build give `5.0 + 8.33 + 0.67 + 0.8 + 2.88 + 1.8 + 0.3 = 19.8 s`.

The first view's gates on a phone:

| Gate | Phone, Low |
| --- | --- |
| First frame from navigation | 20 s at 20 Mbit/s; 22 s at 10 Mbit/s when the first view downloads 10 MiB or less |
| First view's download | 20 MiB; 10 MiB at 10 Mbit/s |
| First view's textures on the GPU | 80 MiB; 64 MiB at 10 Mbit/s |
| First frame's pipelines | 24 |
| Placed triangles | 750,000 |
| Draw calls | 200 at most |

The first-view gates come from the game's request to the engine and from its loading plan. It allows 20 MiB downloaded and 80 MiB resident for the first view, and at most 24 pipelines. The first frame comes within 20 s at 20 Mbit/s, and within 22 s at 10 Mbit/s. It also allows 800,000 placed triangles and at most 200 draws.

The start gate takes the 750,000-triangle phone budget of the `3d-objects-textures-aaa` skill, which is the stricter triangle count. A tablet starts at Medium and keeps the 1,008 MiB cap. The engine has no separate tablet measurement, so the phone's gates apply to it.

The hard limits on each device:

| Limit | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| Texture memory | 256 MiB | 512 MiB | 1,024 MiB | 2,048 MiB |
| Texel bytes that one frame uploads | 2 MiB | 4 MiB | 8 MiB | 16 MiB |
| Engine memory maximum | 1,024 MiB | 1,024 MiB | 1,024 MiB | 1,024 MiB |
| Places in the material table | 1,024 | 1,024 | 1,024 | 1,024 |

Phones and tablets cap the texture memory at 1,008 MiB on any preset, unless the page's `textureMemoryMiB` option gives a value. The cap is half the 2,016 MiB at which an iPad Pro's tab closed.

A phone or a tablet keeps a recovery copy of each image and data texture. The copy costs about the texture's size in engine memory again. The memory maximum is 1,024 MiB on every preset ([D-12](D-12-memory-budgets.md), [D-69](D-69-texture-budget.md)).

How the data was produced: the preset values are in `packages/engine/src/quality/presets.ts`, the cap in `packages/engine/src/quality/chooser.ts`, and the memory maximum in `packages/engine/quality/settings.js`. The pipeline build rate comes from the demo figures in `docs/guides/start-time.md` and the device benchmark runs. The engine start rate comes from `bun run bench:startup` runs `20261003-062311-startup` and `20261003-062605-startup`.

The demo starts are the medians of three loads over a simulated 10 Mbit/s link and on real phones, in the same guide. The decode rates are planning figures. `bench start` and the readiness marks replace them with a page's own figures.

## Look

No option changes a picture. This record settles pages and text.

## Decision

- The budget model, its rates and its worked example live in `docs/guides/start-time.md`, under "Budget a start". The same section names the tools that measure it, `assets budget` and `bench start`.
- The host's HTTP/2 rule lives in `docs/guides/deploying.md`, which owns what the host does with the build.
- The hard limits on each device live in `docs/concepts/quality-presets.md`, which owns the presets and their memory.
- Later texture groups, reduced first maps and the loader's waits live in `docs/guides/loading-screens.md`, and the start-time guide links to them.
- The develop skill states the start gates and the mock-up rule in `skills/null3d-develop/references/performance.md`. `SKILL.md` points to them. The loader wait for a later group and for a reduced first map is in `skills/null3d-develop/references/recipes.md`.
- The API reference keeps its source in the doc comments. The loading options, `engine.resident`, `prefab.materialValues` and `material.setMaps` had their pages from the branches that built them.
- Rejected: putting the budget model only in the skill. The docs ship inside the engine package, and an agent that has the engine has them.
- Rejected: repeating the rates in the skill. Two copies drift, and one source per fact keeps the check honest.

## Consequences

A developer plans a start from one page, checks the assets with `assets budget`, and checks the built page with `bench start`. The skill gates a scene before its assets exist, so the first-view set is a plan from the start. The decode rates are planning figures until a page's own marks replace them.
