# D-449: The demos' loading card stays until the scene settles

Status: decided and built. It replaces the card's close at the first frame, which [D-445](D-445-demos-loading.md) and rule 43 set.

Summary: The engine gains `engine.settled`, which resolves once the first frame has drawn and every load, upload, pipeline build and piece of work that the sketch names with `ctx.engine.settleAfter` has ended. The demos' loading card closes there, not at the first frame, and its bar counts the work after the first frame. The render core learns which frames draw, so one-time work stays pending on load-only frames. That fault drew Island's sky black.

## Question

The demos' card closed at the first frame, and the scene filled in behind it: maps sharpened, Island's plants grew in and its ground appeared seconds late. Island's sky stayed black. How does a page know that the whole scene is in, and what made the sky black?

## Rule

- A demo's first frame still waits only for what it draws ([D-445](D-445-demos-loading.md)). The card covers the work after it too, and closes at `engine.settled`.
- `engine.settled` waits for the first frame, every residency group's full chains, no running load, no pipeline that builds, the end of the preset check, and every promise that the sketch gives `ctx.engine.settleAfter`. A promise that rejects rejects the signal ([D-494](D-494-named-work-failure-reaches-the-page.md)). All of these must hold for 300 ms of the sketch's clock. A held frame settles with the first frame. The canvas takes `data-null3d-settled`, and the page the `null3d-settled` mark.
- It does not wait for a model's levels that load as the camera comes close, or for a still camera's frames to blend. Those may never end.
- A sketch names its own work after the first frame: Island's and Creek's growth and later loads, the splats' streaming, the terrain's first ground (`terrain.ready`).
- The card's bar gives the start seven tenths and the work after the first frame the rest. It stays below 100% until the close. The stage takes `data-scene-ready` as the card closes, for tools that record a demo.
- The card stands on solid ground that hides the canvas. No demo shows any part of its scene before the scene has fully loaded. The owner set this rule.
- A showcase's camera tour stands at its first view under the card and starts as the card opens: the page sends the sketch one message then. The scene's own time runs under the card.
- The card has no time limit. A scene that has not settled 30 s after its first frame stays covered, and the page logs a warning that names what can still run. A texture that stalls for engine memory, or named work that fails, shows the drawn scene at once. A failure after the first frame brings the card back with its error.
- The render core takes a `draws` flag with each frame. A frame builder that records work once and marks it done keeps it pending on a frame that does not draw ([D-425](D-425-software-upload-frames.md)).

## Data

Island's sky: the physical sky drew its lookup tables on its first frame of play and marked them done. That frame was load-only, so the GPU dropped the draws and the tables stayed zero. The sky, the sun, the stars and the sky's light on the sea came out black. A held frame never makes load-only frames, so the image tests did not see it. The same fault held for the physical sky's panorama maps, shadow tiles, held skin poses, views drawn every few frames, the still camera's history, the sun's cascade schedule, the exposure meter, the temporal history and the occlusion counts.

Island's late ground had two causes. The terrain built its first blocks only after the first frame's camera update. The job workers also took a burst of about 17 mesh-planning tasks, all on the one worker that ran when the burst came, so the ground's tasks waited 6 to 10 s behind them. A job worker takes a second task only while every task that it holds is of a kind whose runs average under 4 ms, so a long task such as the mesh planning has a worker to itself ([D-126](D-126-lazy-job-workers.md)).

Measured on a MacBook Pro M5 Max in headless Chrome, at load averages 4 to 20, in ms from navigation:

| Demo | Path | First frame | Textures resident | Card closes |
| --- | --- | ---: | ---: | ---: |
| island | WebGPU | 1,911 | 3,148 | 3,980 |
| island | WebGL2 | 1,857 | 3,669 | 5,511 |
| creek | WebGPU | 1,741 | 2,895 | 3,962 |

A card that closes at the first frame leaves Island on WebGL2 filling in until 44.5 s. With the card on `engine.settled`, a page with `?shader-tools` read nothing loading or building at the close, and the bar never showed 100% before it.

## Decision

- `engine.settled` and `ctx.engine.settleAfter` in the engine, with the readiness mark.
- `examples/lib/run.ts` closes the card at `engine.settled`, and `examples/lib/progress.ts` counts the work after the first frame.
- `FrameInput::draws` in the render core, and the frame builders keep one-time work pending without it.
- `terrain.ready` for a terrain's first ground.

Rejected:

- A see-through card over the canvas. The half-built scene shows behind it.
- A time limit that opens the card. A slow device then shows a scene that still fills in.
- Closing the card at `engine.texturesResident`. It misses the sketch's own work, the pipelines that build after the first frame and the add-ons' streaming.
- A fixed delay after the first frame. It is too short on a phone and too long on a computer.
- Turning off load-only frames for scenes with a physical sky. It hides the fault for one pass and leaves the others.

## Consequences

- The card stays longer on a slow device, by the time that the later work takes. The first frame is unchanged.
- Tests that waited for the card to leave as a sign of the first frame wait for `data-null3d-first-frame` instead.
- A user's page chooses: reveal at the first frame, or hold its loader until `engine.settled` ([Loading screens](../../docs/guides/loading-screens.md#hold-the-loader-until-the-scene-settles)).
