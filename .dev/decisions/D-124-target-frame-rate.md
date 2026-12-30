# D-124: The target frame rate on fast displays, in the stats overlay and as an option

Status: decided by the owner, and built. [D-554](D-554-sixty-is-a-floor.md) says what the target means: a minimum, and never a limit. Task: M2-EX2.

Summary: The target is the minimum frame rate that the engine defends: 60 frames per second, or the display's refresh rate where that is lower. The engine draws at the display's full rate in every case. The stats overlay shows the display's rate beside the target, with symbols, and a faint mark at the display's interval on each work bar. A page can defend the full rate with `createEngine({ targetFps: 'display' })`, or set another minimum with a number. The `?target-fps=` switch wins over the option, and stored preset checks never cross targets.

## Question

On a 120 Hz display, the stats overlay's header can show `120` while its card reads `Target 60 fps · 16.7 ms`. The engine draws at the display's rate, but the preset check and the quality governor defend only 60 ([D-415](D-415-preset-check-thresholds.md) set the 60). How should the overlay show the two rates, and should a page be able to defend more than 60?

## Rule

- The card stays short, with symbols, not words, by the owner's ruling. The full explanation goes into a tooltip.
- The default stays as [D-415](D-415-preset-check-thresholds.md) set it. A preset that holds 60 plays smoothly on a faster display, and a higher target would push 120 Hz tablets and laptops to lighter presets.
- A page that wants the full rate, such as a game on a 120 or 144 Hz display, asks for it in one place. The preset check, the governor and the overlay all follow it.
- A stored preset check applies only to a start that defends the same target ([D-17](D-17-stored-preset-check.md)).
- The overlay's code stays in its own file that loads on first use, out of the start ([D-14](D-14-js-budget.md)).

## Data

With only the target in the card, a Mac's 120 Hz display shows a header of 120 fps beside `Target 60 fps · 16.7 ms`. Every work bar's mark sits at 16.7 ms. [D-116](D-116-stats-overlay-figures.md#cost-and-size) records the same pages holding 120 frames a second in every run on a Mac.

Size after Brotli against main's build comes from `bun run build:check-size`. The overlay's own file, `page-stats-overlay.js`, grows from 6,385 to 6,883 bytes (+7.8%), within its 18 KB budget. `page.js` grows by 92 bytes (+0.3%) for the option's check, and `sketch-worker.js` by 27 bytes. The pipelined start on WebGPU takes 130.0 KB of its 140 KB.

Screenshots of the open card on a Mac's 120 Hz screen and on a 144 Hz screen show the result, with and without the option. On 120 Hz the card reads `120 Hz ≥60 fps · 16.7 ms`, with the faint marks at a quarter of each bar. With `?target-fps=display` it reads `120 fps · 8.3 ms`, and on the 144 Hz screen `144 fps · 6.9 ms`.

## Options

1. **Show the display's rate in the header pill.** Rejected: the pill shows what the page gets now, and the ring compares it with the target. A second rate there would crowd the one place that must read at a glance.
2. **Show both rates in the card, in words** (`Display 120 Hz · target 60 fps`). The owner ruled it too long.
3. **Show both rates in the card with symbols, and the words in a tooltip.** Chosen.
4. **Raise the default target to the display's rate.** Rejected, as [D-415](D-415-preset-check-thresholds.md) found: the iPad keeps a preset that holds 60 but not 120. A 120 Hz Mac would drop presets that play smoothly.
5. **An option on the sketch** (`defineSketch(setup, { targetFps })`). Rejected: the page decides whether a stored check applies before the sketch module loads, and the overlay runs on the page. Only a page option reaches every part in time.

## Decision

The owner ruled for both rates and the second mark in the card, with symbols in place of words, and for the opt-in setting.

### The card's figures

- A display symbol follows the thread mode's symbol. It is a button with a tooltip, built as the mode's symbol is: hover or keyboard focus shows it, and a tap toggles it.
- Where the display refreshes faster than the target, the display's rate follows in a muted color, then the target as a floor: `120 Hz ≥60 fps · 16.7 ms`.
- Where the target is the display's rate, it shows once: `60 fps · 16.7 ms` on a 60 Hz display, or `120 fps · 8.3 ms` with the opt-in on a 120 Hz display. Before the display's rate is measured, the target shows alone.
- The tooltip gives the words. It names the display's rate, which the engine draws up to, and the rate that the engine defends. It says what each mark is, and that the `targetFps` option sets the target.

### The second mark

Each work bar keeps its dark mark at the target's interval, in its middle. Where the display refreshes faster than the target, a faint mark (30% opacity) shows the display's interval. A bar spans twice the target's interval. So the faint mark sits at the target over twice the display's rate: a quarter of the bar at 60 fps on 120 Hz. The tooltip explains both marks, and the key is the same as without them.

### The option

- `createEngine({ targetFps })` takes `'display'` or a whole number from 1 up. Without it the minimum is 60. `'display'` makes the display's own rate the minimum. A number sets the minimum to that rate, which may be above or below 60. A display slower than the minimum lowers it to its own rate. Another value fails with E1213. The type `TargetFps` is public.
- The `?target-fps=display` or `?target-fps=<n>` switch wins over the option, as `?preset=` does. A value that the option would refuse counts as no switch.
- The target is never above the display's rate, nor above the `?fps=` cap, since no frames come faster than those. The option changes what the engine defends, and never how fast it draws. `?fps=` alone holds the drawing back.
- One rule computes the target everywhere (`checkTargetFps` in `quality/check.ts`). The page turns the setting and the `?fps=` cap into the highest target (`maxTargetFps`). It sends that number to the preset check, the governor and the overlay. `'display'` is infinity there.
- Before the display's rate is measured, the target is 60, or the highest target when that is lower. The preset check raises its target once the meter reads.

### Stored preset checks

- The highest target is one of the stored check's conditions, beside the `?fps=` cap. A result measured under one target setting never applies under another.
- The engine stores a result measured against at least the target that a check starts from: 60, or the highest target when that is lower. Under the default this is the rule of D-17. Under `'display'`, a check at 120 Hz stores its result, and a check on a display that saves power at 30 Hz does not. A result from a 60 Hz display can apply later at 120 Hz on the same device, if the browser reports the same screen. The governor then lowers the render scale as it would for any heavy scene.

## Consequences

- `quality/check.ts`: `TargetFps`, `maxTargetFps`, and `checkTargetFps(refreshHz, highest)`. `quality/presets.ts`: `targetFpsOption` checks the option.
- The governor loop takes the highest target in place of the `?fps=` rate. The sketch runner, the protocol and the sketch worker carry `maxTargetFps` in place of `fps`.
- `page/check-store.ts` adds the highest target to the conditions and saves by the rule above.
- The overlay reads the highest target in place of the `?fps=` cap. `debug/overlay-look.ts` has a `Note` class that both symbols use. It also has the target's figures (`display`, `target`, `target-note`) and the faint marks. `debug/frame-target.ts` keeps the color rules only.
- Unit tests cover the target rule, the option, the switch, the governor with the opt-in, the stored checks across targets and the tooltip's words. The stats browser test checks the display's rate, the floor sign, the faint marks and the tooltip with `?target-fps=30`, and the single figure with `?target-fps=display`.
- `docs/concepts/quality-presets.md` holds "The target frame rate". `docs/api/engine.md`, `docs/api/quality.md`, `docs/api/stats.md`, the testing and loading screen guides and the generated preset rules describe the option, the switch and the card. The develop skill's quick reference, performance and testing references name them.
- [D-415](D-415-preset-check-thresholds.md)'s open question on 120 Hz displays, the overlay's target rule in [D-116](D-116-stats-overlay-figures.md#the-rules) and D-17's storage rule point here.
