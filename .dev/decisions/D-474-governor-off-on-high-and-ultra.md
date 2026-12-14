# D-474: The governor is off by default on High and Ultra

Status: decided by the owner and built. Low and Medium turn the frame-budget governor on, and High and Ultra leave it off. A sketch can turn it on or off on any preset. The tests, the docs and the skills follow.

Summary: The preset check settles a desktop's preset in the first seconds, and the picture then stays the same. A desktop that gets busy drops frames and keeps its graphics. Phones and tablets start at Low and Medium and slow down as they heat up, so those presets keep the governor.

## Question

The governor lowers the render scale, the detail, the shadows and the effects when frames take too long during play. A desktop that gets busy for a moment, for example with another program, then shows worse graphics in the middle of play. Should the governor run by default, when the preset check already picks the preset?

## Rule

The owner set it: once the preset is set, the picture does not change, unless the author asks for that. A device class keeps the governor where its speed falls during normal play, after the check has ended.

## Data

This record measures nothing new. It rests on figures that other records and guides hold:

- **Heat.** An 11-inch iPad Pro held 60 frames a second at Medium while cool, and about 45 after a few minutes of play. At Low it held 60 after 5 minutes of warm-up ([Phones and tablets](../../docs/guides/phones.md#heat)). The check ends in the first seconds, so it cannot see this.
- **No check on Low.** Phones start at Low, the lightest preset, and the check skips it. The governor is their only guard during play.
- **The lowest tier.** Only the governor enters it during play. On a Galaxy Tab S8 its cuts took one scene from about 5 to 18 frames a second ([D-382](D-382-lowest-quality-tier.md)).
- **The showroom's tablet rate.** It is held by dynamic resolution at Low ([D-345](D-345-showroom-dynamic-resolution.md)), which this choice keeps.

## Look

Off looks better on a desktop: the picture stays sharp and never changes during play. The cost is the frame rate. A scene that is too heavy for High after the check has ended runs below the target, and nothing lowers its work.

## Decision

Turn the governor on for Low and Medium, and off for High and Ultra.

Rejected:

- **Off on every preset.** A warm phone or tablet would fall below its target and stay there, and no device would reach the lowest tier during play.
- **On for every preset, as before.** A busy desktop shows a worse picture during play.
- **Choose by the kind of device and not by the preset.** Every other quality setting takes its value from the preset. A desktop that the check lowers to Medium has shown that it needs the guard. A page that names High for a tablet turns the governor on itself.

## Consequences

- A desktop that the check lowers from High to Medium runs the governor there.
- The choice that a sketch makes with `quality.set({ governor })` holds while the check changes the preset. `quality.setPreset` gives the new preset's value.
- On High and Ultra, the sketch's budgets and an add-on's governed settings stay at full quality by default.
- The render scale cannot drop on High by default. So the final pass runs in one step there, as on Ultra, and the frame holds no extra 8-bit target: 4 bytes for each canvas pixel.
- The Island showcase set the same rule for itself. It now takes the default.
- The benchmark scenes that run as an app does, S4, S5 and S6, keep the preset's choice. Their sustained runs at High or Ultra therefore show the rate without the governor, and do not compare with such runs from before this record. Comparisons of two builds turn the governor off, as before.
