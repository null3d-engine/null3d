# D-491: Colors that are light go above 1

Status: decided and built. The owner approved the API.

Summary: The linear components of the fog's color, a background color, an unlit material's `color`, a material's `emissive`, a pass's `clearColor` and a `vec3f` uniform run from 0 to 65504, the largest 16-bit float. Reflectance colors and light colors stay at 0 to 1. Outside its range a color throws E1204, whose text gives the range of that input.

## Question

The engine lights in HDR color, and its tone curve maps values above 1. One check held every color input to 0 to 1. A foggy scene at an exposure of 0.5 could not have fog as bright as [0.5, 1, 1.6], and a neon sign needed a black lit material with an `emissiveIntensity`. Which colors may go above 1, how far, and through which call?

## Rule

- Above 1 only where the value is light. A reflectance above 1 gives off more light than it gets, and a light has `intensity` for its strength, so a second way to make it brighter breaks design principle 10.
- The largest value must survive half precision on every path (hard rule 23). The scene's color target is `rgba16float`, and WebGL2 drivers may keep a struct's floats at half precision.
- The per-frame setters allocate nothing (hard rule 1).

## Data

| Input | Range | Why |
| --- | --- | --- |
| `scene.setFog({ color })`, `scene.setBackground(color)`, `clearColor` | 0 to 65504 | Light that reaches the camera |
| `emissive`; an unlit material's `color`, sprites' and unlit lines' too | 0 to 65504 | Light that the surface gives off |
| A `vec3f` uniform as a color array | 0 to 65504 stated; an array takes any finite numbers | The shader decides what the numbers mean |
| A lit material's `color`, sheen, attenuation, diffuse transmission, decal and custom base colors | 0 to 1 | A share of the light |
| Light colors, outline colors, debug colors | 0 to 1 | `intensity` scales a light; the others are display colors |

The shaders limit each color that they write to 65,472 (`HDR_LIMIT` in `color.wgsl`), because some GPUs store a larger one as infinity and the tone curve draws infinity black. The background clears on the CPU, so `SceneColor::clear_color` applies the same limit after the exposure. Without it, a background of 65504 at an exposure of 4 asks for 262,016.

How the data was produced: a read of each place that takes these colors, and `tests/image/bright-colors.spec.ts`. The spec draws one scene of fog, background, unlit, emissive, uniform, sprite, line and cleared pass twice: with colors above 1 at an exposure of 0.5, and with half the colors at an exposure of 1. The two frames match within one step of 255 on WebGPU, compatibility mode, WebGL2 and both 8-bit paths.

## Look

The options draw the same light where each can express it. The range decides only whether a scene can ask for it without a lower exposure or a stand-in material.

## Decision

The inputs in the table's first three rows take components from 0 to 65504. An unlit material shares `color` with the lit ones, so the material's kind picks the range, at creation, in `set`, in `setUniform` and in an animation's track. Hex strings and numbers keep their meaning and reach 1 at most.

Rejected:

- **An intensity beside each color**, such as `fogIntensity`. It adds an option for each call, and the linear components already say the same.
- **Every color above 1.** A wrong reflectance, such as a color given from 0 to 255, would then draw a white scene instead of throwing E1204.
- **No upper limit.** A value above the largest half float turns into infinity on some devices alone, so a scene would look right on one device and black on another.
- **Clamping to the range.** The call would hide a wrong value, and the other color inputs throw.

## Consequences

- `writeLinearColor` and `linearColor` in `packages/engine/src/scene/color.ts` take the largest component, 1 unless the caller gives another. `mostOf` in `resources.ts` gives it for a material's value.
- E1204's message states the range of the input that threw.
- A property track holds an `emissive` or unlit `color` to its range and a reflectance or light color to 1.
- The inspector's color fields show the nearest hex color of a color above 1.
- `docs/concepts/color-management.md` holds the table of ranges that the API pages link to.
