---
id: api/reference/time
title: "Time: API reference"
generated: true
summary: "Every export of the Time API, from the engine's doc comments."
---

# Time: API reference

> [Time](../time.md) explains these exports. The engine's doc comments make this page.

## `SketchTime`

Source: [packages/engine/src/sketch/define-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/define-sketch.ts).

Interface `SketchTime`.

The sketch's clock. The engine updates it at the start of each frame, before it calls `onFixedUpdate`.

| Member | Description |
| --- | --- |
| `readonly now: number` | Sketch time in seconds: the sum of every frame's step, so paused and hidden time do not count. It is 0 during the setup function. In hold mode, the last frame's time is the held time exactly. |
| `readonly dt: number` | The frame's step in seconds, which `onUpdate` and `onLateUpdate` also get. 0 during the setup function. |
| `readonly frame: number` | The frame number: 0 during the setup function, 1 in the first frame, and one more in each frame after it. |
| `readonly held: boolean` | True while hold mode steps to its held frame, so work on a cadence draws in every frame. |
| `readonly drawn: boolean` | False in a step of hold mode whose frame the GPU never draws, and true in every other frame. Hold mode draws only the frames at the end of its hold, so work that a frame's GPU passes pay for, such as a solver's runs for the time that passed, waits for a frame that draws. |
