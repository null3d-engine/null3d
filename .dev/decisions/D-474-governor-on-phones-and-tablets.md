# D-474: The governor runs by default on phones and tablets, and not on desktops

Status: decided by the owner and built. The engine turns the frame-budget governor on for phones and tablets, and leaves it off for desktops, at every preset. A sketch can turn it on or off on any device. The tests, the docs and the skills follow.

Summary: The preset check settles a desktop's preset in the first seconds, and the picture then stays the same. A desktop that gets busy drops frames and keeps its graphics. Phones and tablets slow down as they heat up, long after the check, so they keep the governor.

## Question

The governor lowers the render scale, the detail, the shadows and the effects when frames take too long during play. A desktop that gets busy for a moment, for example with another program, then shows worse graphics in the middle of play. Should the governor run by default, when the preset check already picks the preset?

## Rule

The owner set it: once the preset is set, the picture does not change, unless the author asks for that. A kind of device keeps the governor where its speed falls during normal play, after the check has ended.

## Data

This record measures no frame rate of its own. It rests on figures that other records and guides hold:

- **Heat.** An 11-inch iPad Pro held 60 frames a second at Medium while cool, and about 45 after a few minutes of play. At Low it held 60 after 5 minutes of warm-up ([Phones and tablets](../../docs/guides/phones.md#heat)). The check ends in the first seconds, so it cannot see this.
- **No check on Low.** Phones start at Low, the lightest preset, and the check skips it. The governor is their only guard during play.
- **The lowest tier.** Only the governor enters it during play. On a Galaxy Tab S8 its cuts took one scene from about 5 to 18 frames a second ([D-382](D-382-lowest-quality-tier.md)).
- **The showroom's tablet rate.** It is held by dynamic resolution at Low ([D-345](D-345-showroom-dynamic-resolution.md)), which this choice keeps.

## Look

Off looks better on a desktop: the picture stays sharp and never changes during play. The cost is the frame rate. A scene that gets too heavy after the check has ended runs below the target, and nothing lowers its work.

## Decision

Turn the governor on for phones and tablets, and off for desktops. `governorRuns` in the quality chooser holds the rule. It takes the same kind of device that picks the starting preset, the texture memory cap and GPU occlusion culling.

A start in the lowest tier runs the governor on every device. A tab that crashed twice starts there, at a third of the render scale, and only the governor can leave the tier. The governor then stays on until the page closes, also after it has left the tier.

Rejected:

- **Off on every device.** A warm phone or tablet would fall below its target and stay there. No device would reach the lowest tier during play.
- **On for every device, as before.** A busy desktop shows a worse picture during play.
- **On for Low and Medium, off for High and Ultra.** Heat belongs to the device and not to the preset. A desktop runs Medium where the check lowers it, or where its browser draws with WebGL2 or in compatibility mode. Its picture would still change during play. A tablet that a page starts at High would have no guard.

## Consequences

- The choice that a sketch makes with `quality.set({ governor })` holds while the check changes the preset. `quality.setPreset` gives the device's default again.
- On a desktop, the sketch's budgets and an add-on's governed settings stay at full quality by default.
- On a desktop, the render scale cannot drop by default. So the final pass runs in one step, and the frame holds no extra 8-bit target: 4 bytes for each canvas pixel. On the 8-bit GPU paths with MSAA, the scene can resolve straight into the canvas.
- A sketch that first lets the scale drop during play makes those objects then. Until the pipeline that scales the image up is built, the frame draws the whole canvas, and everything that the core and the shaders read follows that size (`drawn_scale` in the frame builders). `quality.renderScale` gives the new scale at once. Before this record, the governor made the pipeline at the start on every device, and shaders could read the lower size too early.
- A list recorded on a desktop must hold the shaders that a phone's governor needs, so a recording lists two kinds that its own frames may never draw with:
  - The build that scales the picture up. It is one word for every page, so the recording adds it.
  - The fading builds of measured levels, which the governor's first detail step turns on. The bit joins each material's own word, so the core asks for those pipelines while a page records, and draws nothing with them. The recorded pictures stay the same.
- The allocation check and the soak turn the governor on with `?governor=on`, so a Mac still runs its frame code.
- The Island showcase had its own rule by preset. It now takes the default.
- The benchmark scenes that run as an app does, S4, S5 and S6, keep the engine's choice. Their sustained runs on a desktop therefore show the rate without the governor, and do not compare with such runs from before this record. Comparisons of two builds turn the governor off, as before.
