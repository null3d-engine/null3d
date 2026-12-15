# D-478: A phone Creek run accepts only the canvas/screen picture class

Status: decided on 2026-12-14 by the coordinator and reviewer for the A0 trial. Built: the note and
this rule; the runner and app need no change. The rule keeps the unchanged tile limits and the
single canvas/screen reference. The class-B root cause remains open. Three Pixel 9 app runs gave the
same class-A RGBA hash and app results; one was fully judged, and this meets repeatability for the
Pixel 9 requirement of A0. No class-B phone run has happened.
<!-- outside date -->

Summary: A correctly drawn Creek frame can differ from the reference by about 7.4% of pixels. It
can have a mean of 0.08, a max of 35-38, and fail two tile means at 1.09 and 1.03. The cause is open,
so a phone run that takes this read-back class is rejected and kept for investigation. Only a
canvas/screen class-A run can pass, the tile limits stay as they are, and the pinned record stays
diagnostic.

## Question

A correct replay can draw a second picture class and be refused by the tile limits. How should a
phone run judge that failure, and what evidence counts toward A0?

## Rule

One accepted picture class exists for each device: the canvas/screen class of its own reference.
Class B is rejected. The details are in the Creek note:
[../../bench/native-h2/notes/h2-creek-frame.md](../../bench/native-h2/notes/h2-creek-frame.md).

- **One reference.** Use only the canvas/screen reference for that device: the desktop screen
  screenshot or the phone canvas image. Do not use a two-reference A/B rule.
- **No limit change.** Do not raise the tile limits to admit class B.
- **Pinned is diagnostic.** `low-pinned` never counts as an acceptance record (T2).
- **Phone class-B result.** A phone run that takes class B is recorded as rejected and kept for
  investigation. It is an unresolved alternate class, not a driver failure and not a pass. Stop,
  keep the picture and log, and investigate. Report every run's class; a later class-A pass does
  not erase the failure.
- **A0 repeatability.** One class-A pass is evidence for that run only. Closing A0 needs repeatable
  class-A results, so require a second class-A run or record repeatability as open. A run whose
  logged RGBA hash equals a judged class-A picture counts as a class-A run for repeatability.
- **Galaxy S24 limits.** Never use a class-B picture to make the S24 limits file.

## Data

| Measure | Early class-A runs | Class-B runs | Device and method |
| --- | ---: | ---: | --- |
| Pixels that differ from screen reference | 0.107-0.280% | 7.408-7.410% | Emulator host GPU, plain record |
| Mean difference | 0.0015-0.0048 | 0.081 | Same pictures, levels of 255 |
| Largest difference | 22 max | 35 and 38 | Same pictures, levels of 255 |
| Tile means that fail the limit of 1 | None | 1.09 and 1.03 | Two 32 x 32 tiles, limit 1 |
| Validation errors and call counts | 0, equal | 0, equal | App log on the emulator |

The two class-B emulator runs happened on one emulator boot. One matches Chrome on this computer's
held read-back picture to 0.294% of channels. A pinned copy of the bad run's lists gave the ordinary
picture in the macOS program and in all 8 emulator runs. Permuting visible-instance order alone
changed only 0.001-0.30% of pixels. After an emulator restart, 46 stored normal runs pass the
reference.

Raw replay of one combined recording shows the same opaque-pass commands, bind groups, buffers,
uploads and sampled textures for both drawings. With the visible lists pinned, the second opaque
output still differs by 106,624 of its 2,073,600 bytes. The cause therefore lies below the recorded
API calls.

The Chrome read-back against screen reference differs by 7.434% of pixels, mean 0.081, max 35. Two
tiles with a mean of 1.09 refuse it.

How the data was produced: `bench/native-h2/creek-frame/web/prove.mjs`, `pin.mjs`,
`smallest-draw.mjs`, and emulator runs through `scripts/run-android.sh`. The figures are in the
Creek note and `bench/native-h2/creek-frame/results/`.

## Look

The two classes draw slightly different pictures, but this is not a look choice. The screen/canvas
class is the recorded frame that the page shows; class B is refused for acceptance, not preferred.

## Decision

Accept only the canvas/screen class. Reject class B with the unchanged limits and keep its evidence
for investigation. The options rejected are four. Raising the tile limits would hide real faults and
admit the class. A two-reference A/B rule weakens T17 repeatability and T2. Accepting class B as a
second valid picture has no cause and fails the tile limits. Using `low-pinned` as acceptance hides
culling faults and is diagnostic only.

## Consequences

The note `bench/native-h2/notes/h2-creek-frame.md` records this rule. The runner and the app keep
their checks and limits. A phone result that fails with the class-B signature is reported as
rejected and unresolved, with its picture and log kept.
