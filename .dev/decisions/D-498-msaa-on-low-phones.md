# D-498: Low draws with MSAA on phones that keep the samples in tile memory

Status: decided and built. Open: older and weaker phones, tablets, and MSAA's cost on a phone's WebGL2, which no phone tested could time.

Summary: A phone or tablet with full WebGPU and transient attachments takes MSAA at Low, where other devices take FXAA. On a Galaxy S25, a Pixel 9 and a Pixel 10, MSAA changed a frame's GPU time by -0.3 to +0.6 ms in the phone town. In a scene that is all edges, it added 0.7 to 1.8 ms. It keeps thin lines that FXAA breaks into dots.

## Question

Low is the preset that phones start at, and it smooths with FXAA. FXAA has one sample per pixel, so it cannot restore a line that the sample missed. Stair treads, railings and wires broke on phones even at the whole render scale. Can a phone whose GPU keeps MSAA's samples in tile memory afford MSAA at Low?

## Rule

Low takes MSAA on a kind of device where it looks better and its GPU cost in S4, the phone town, is small. S1 fills the picture with the edges of small boxes, so it shows a high cost. Where no run can time the cost, the device keeps FXAA.

The plan named no limit for a small cost before the runs. The largest S4 cost, 0.56 ms, is 3% of a frame at 60 fps.

## Data

GPU time per frame in ms, the median of the rounds, on WebGPU at Low with the governor off:

| Phone | Scene | FXAA | MSAA | Difference | Spread between rounds, FXAA and MSAA |
| --- | --- | ---: | ---: | ---: | --- |
| Galaxy S25, Adreno 830 | S4 at a pixel ratio of 1 | 9.83 | 9.50 | -0.33 | 0.13 and 0.07 |
| | S4 at 1.5 | 15.07 | 15.63 | +0.56 | 0.13 and 0.52 |
| | S1 | 20.77 | 22.22 | +1.44 | 0.07 and 0.07 |
| Pixel 9, Mali-G715 | S4 at 1 | 5.70 | 5.77 | +0.07 | 0.46 and 0.39 |
| | S4 at 1.5 | 8.52 | 8.59 | +0.07 | 0.33 and 0.20 |
| | S1 | 13.86 | 15.66 | +1.80 | 0.85 and 0.66 |
| Pixel 10, PowerVR D-Series | S4 at 1 | 9.57 | 9.63 | +0.07 | 0.13 and 0.13 |
| | S4 at 1.5 | 15.99 | 16.45 | +0.46 | 0.00 and 0.13 |
| | S1 | 26.98 | 27.72 | +0.74 | 0.29 and 0.13 |

How the data was produced: `bun run devices:cloud --plan antialias` at commit 04433561e, on BrowserStack Automate with Chrome 152.0.7977.54. The bench harness also reported each page's mode and device report, which changed no drawing.

Each page warmed up for 10 s and measured 10 s. The S25 ran 4 rounds, and the Pixels ran 2. A later session added a third round for both S4 sizes on the Pixel 9, and for S4 at 1 on the Pixel 10.

The runs are `20261222-094650`, `-102506`, `-104000`, `-105019` and `-105348-antialias`. All 84 pages passed, and all reported transient attachments.

What the figures do not show:

- The S4 differences on the Pixel 9, and at a ratio of 1 on the Pixel 10, are smaller than the spread between rounds.
- The S25's screen ran at 30 Hz, so its GPU may have run at a lowered clock. Its times compare the modes, and do not give the phone's best.
- WebGL2 gave no GPU time on the S25 and the Pixel 9, and did not run on the Pixel 10. MSAA held the frame rate of FXAA in each WebGL2 page.
- The counter of GPU texture sizes grew by 28 bytes per pixel with MSAA. It does not tell whether transient targets took real memory.

## Look

MSAA looks better. In S4 at a ratio of 1, a street lamp's post is about a pixel wide. FXAA breaks it into dots, and on the S25 the bright lamp head is gone. MSAA draws a more joined line and keeps the head.

FXAA also smears small windows on the roofs into streaks. Large edges look smooth in both.

## Decision

- **A phone or tablet on full WebGPU with transient attachments takes MSAA at every preset.** The presets from Medium up have it already, so only Low changes. The lowest quality tier keeps the mode of its preset.
- **Every other device keeps the preset's mode.** Phones on WebGL2 and in compatibility mode draw Low with FXAA. A phone without transient attachments draws with FXAA at every preset ([D-450](D-450-mobile-fxaa-without-transient-attachments.md)).
- **The page's `antialias` option and the `?aa=` switch win** over this choice.
- **A shader recording runs Low with MSAA too, on WebGPU.** A desktop draws Low with FXAA. Without that run, a narrowed build could lack the shader that a masked material's cut edge takes on a phone.

Rejected:

- **MSAA at Low on every phone.** WebGL2 gives no way to ask for tile memory and no GPU time on these phones, and compatibility mode with MSAA loses HDR color.
- **FXAA with a guide to `antialias: 'msaa'`.** Every page with thin geometry would show the breaks first, for a saving under 1 ms in the town.

## Consequences

- `packages/engine/src/quality/chooser.ts` makes the choice in `antialiasChoice`, and `packages/engine/src/page/engine.ts` passes it with the page's settings.
- `packages/cli/src/shader-record.js` lists the runs of a recording in `recordSwitches`, which the demos' own list uses too.
- `tests/image/quality.spec.ts` starts a page as a phone and reads the mode that it draws with.
