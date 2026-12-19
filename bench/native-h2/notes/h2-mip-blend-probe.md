# How a phone blends the levels of a texture

The Galaxy S24 draws Creek's leaves with other edges than three other GPUs do
([the Creek note](h2-creek-frame.md#the-galaxy-s24-app-run)). Replays on a Mac show why this may be.
When only the leaves' sampler takes the nearest mip level, a replay gives 86.6% of the pixels that
the Galaxy S24 alone draws. The engine asks for a blend of two levels. This probe asks each GPU what
it does.

## The test, stated before the first phone run

The record is `web/level-probe.mjs --out <folder>`, and the replay app of the Creek note draws it.
Every level of its textures has one color, black or white in turn. Each row of the picture samples
one texture in one way, over 6 levels, with 80 steps from one level to the next. A pixel therefore
gives the share of the second level in the blend. The app reads the canvas texture back and saves
its bytes. The figures come from those bytes, not from the phone's screen.

| Item | Value |
| --- | --- |
| Record | 29 rows, 352 calls, trace SHA-256 `43ce11a7…4f68d8` |
| Formats | RGBA8, ETC2 RGBA8, ETC2 RGB8 and ASTC 4x4, each in linear and sRGB form, at anisotropy 1 and 2. The alpha channel of ETC2 RGBA8 has rows of its own |
| Ways to read | The shader's own level choice for every format; a level or derivatives that the shader names; a blend that the shader makes from two reads |
| Phones | Galaxy S24 with Android 16.0, Pixel 9 with Android 17.0 |
| Controls | The Mac program, which drew the record while the tool was built, and the Android emulator on the computer's GPU |
| App | Built from a clean checkout of `c0d25a0ef`, whose app code is that of the accepted A0 runs |

A row gets one of three results. "Apart" is its largest distance from an even blend, where 1 is the
whole way from one level to the other.

- **Blends evenly**: apart by 0.05 or less. This is what WebGPU's linear mip filter asks for.
- **Takes one level**: the change from 2% to 98% fits in a tenth of the way or less.
- **Blends in part**: anything between.

The run is void when a control machine or the Pixel 9 has a row that does not blend evenly, or when
the last row, which asks for the nearest level, does not take one level. With a run that is not void,
the Galaxy S24's rows mean:

| Galaxy S24 result | Meaning |
| --- | --- |
| Only ETC2 rows fail | Its driver does not blend the levels of ETC2 textures. The engine must correct it |
| ETC2, ASTC and RGBA8 rows fail | Its driver shortens the blend of every texture |
| Only rows with one anisotropy, one color form or one way to read fail | That choice causes it, and the rows that blend show a way round it |
| Every row blends evenly | The idea is wrong. The difference on the leaves has another cause, which stays open |

## The same test in a browser, stated before the first phone run

The web build of null3D draws with WebGL2 on the Galaxy S24, because Chrome offers no WebGPU there.
`web/level-probe-webgl2.mjs` draws the same black and white levels with WebGL2, and reads the pixels
back with `readPixels`. It has 29 rows: the same eight formats, by the shader's own level choice at
anisotropy 1 and 2, and by a level that the shader names. The formats with ETC2 or RGBA8 alpha have a
row for that channel. One control row asks for the nearest level. `web/level-blend.mjs` judges the
rows of both probes by the same limits.

Chrome on the Mac is the first control and Chrome on the Pixel 9 is the second. The run is void by the
same two rules. With a run that is not void, a format that fails on the Galaxy S24 in the app and in
the browser has a fault in the phone's GPU or in the part of the driver that both use, and the web
build needs the same correction. A format that fails only in the app has a fault in the Vulkan path,
and the web build stays as it is. A format that Chrome does not offer on the phone cannot fail there.

## First run: void, and what it showed

The run of 19 December 2026 is void by its own rule. Every Pixel 9 row at anisotropy 1 blends evenly,
but every Pixel 9 row at anisotropy 2 blends only from 0.26 to 0.75 of the way, in the app and in
Chrome. The rule did not expect this of the Pixel 9's Mali GPU.

| Device | Rows at anisotropy 1 | Rows at anisotropy 2 | Nearest filter | Shader blend |
| --- | --- | --- | --- | --- |
| Mac, emulator | Blend evenly | Blend evenly | Takes one level | Blends evenly |
| Pixel 9, app and Chrome | Blend evenly | Blend in part, 0.26 to 0.75 | Takes one level | Blends evenly, app only |
| Galaxy S24, app and Chrome | Take one level, 0.46 to 0.55 | Take one level, 0.46 to 0.55 | Takes one level | Blends evenly, app only |

Both phones' apps had 0 validation errors and made the recorded calls. The Galaxy S24 does the same for
RGBA8, RGBA16F, ETC2 and ASTC, so this run gives no support to the idea that ETC2 is the cause. The
evidence is `results/mip-blend-1-*`. Commit `5725a0ed6` holds the tools that drew and judged it.

## The second test, stated before its first phone run

The only change to the rule: rows that ask for an anisotropy above 1 cannot void a run. They are
reported for each GPU. The void run showed the need for this change, so the second run repeats every
row rather than reading the first one again. The run is void when a control machine or the Pixel 9 has
a row **at anisotropy 1** that does not blend evenly, or when the last row does not take one level. The
browser probe repeats under the same rule.

The record now has 44 rows and 512 calls, with the trace SHA-256 `ae7cb260…2d30d05`. The 15 new rows
ask two more questions:

- **Does a sampler setting or a texture setting turn the short blend off?** Anisotropy 4 and 16, a level
  bias of 0.01, two other level clamps, a nearest magnify filter, nearest texel filters, a plain 2D
  view, and a texture that can be drawn into.
- **Does the shader's own blend work for each kind of read?** A cube map at a named level, and 2D reads
  with derivatives at anisotropy 1, 2 and 16. `web/blended-reads.mjs` makes these shaders. It asks the
  sampler for whole levels alone and mixes two reads.

| Galaxy S24 result | Meaning |
| --- | --- |
| Every row of one format fails and the other formats blend | The driver shortens the blend of that format |
| The rows of every format fail | The driver shortens the blend of every texture |
| One of the setting rows blends evenly | That setting is a way round the fault that needs no second read |
| The shader's blend is even in all its rows | The engine can correct the fault with a second read |
| Every row blends evenly | The first run misled, and the fault is not proved |
| Any other pattern | Nothing is proved. The pattern is recorded and studied before a change is made |

## The old frames with the shader's blend, stated before the run

This is a diagnostic. It cannot pass a frame, and it changes no limit. `web/blended-reads.mjs` rewrites
the old recorded Creek frame (`low`) and the old vegetation-wind record (`vegetation-wind-pinned`), so
that the shader blends the levels of every 2D and cube map with mip levels that the GPU would blend. The
Pixel 9 and the Galaxy S24 draw both rewritten records in the app of the probe.

One app file with every record was 226 MB, and its upload failed on both phones, so it never ran. The
same source now makes two files, stated before their first run. `levels2-a.apk` (60 MB) holds the probe
and the rewritten vegetation-wind record. `levels2-b.apk` (108 MB) holds the rewritten Creek record. The
records and the rules are those stated in `d80b48e98`. The unchanged Creek record is left out, because
the accepted app runs have already drawn it on both phones.

A shader cannot repeat the level formula of each GPU exactly, so the rewrite moves the picture on every
GPU. On the Mac, 0.265% of Creek's pixels move by more than 16 levels. The Mac's rewritten pictures are
themselves a little past the old limits against the old references: 10 tiles for Creek and 136 for
vegetation-wind. The fair comparison is therefore rewritten against rewritten:

| Compared | Read as |
| --- | --- |
| Galaxy S24 rewritten against Pixel 9 rewritten, under the old limits: passes | The short blend causes the whole refusal of that frame |
| The same, refused, but with less than half of the old share past the threshold | The short blend is the main cause, and the rest stays open |
| The same, refused, with half or more of the old share | The short blend is not the main cause in that frame |
| Mac rewritten against Pixel 9 rewritten, under the old limits: refused | The rewrite itself spreads the GPUs, so a refusal of the Galaxy S24 says less |

The old shares past the threshold are 0.393% for Creek and 0.084% for vegetation-wind. The figures
against the old references are reported as well, and decide nothing.

## The cost of the shader's blend, stated before the phone run

`web/blend-cost.mjs` measures live Creek on the Galaxy S24. The app is the live app of the A2 frame-time
test, built from the clean commit `30c41fd26`, with one change to its boot script. A start that asks for
an odd number of seconds rewrites every engine shader with `web/blended-reads.mjs`. An even number leaves
the shaders alone. So one app file holds both versions, and the engine's source does not change.

| Item | Value |
| --- | --- |
| Conditions | Low preset, 960 x 540 canvas at pixel ratio 1, WebGPU, indirect draws, governor off, render scale 1, camera held at the start of its route |
| Window | 20 s after the scene settles |
| Order | Plain, blended, blended, plain, then the same again, with a new app process each time |
| Amount | Two sessions of four pairs |
| Figures | Frame time, as the measured time over the frames drawn, and the median GPU time of a frame |

The ratio of a pair is blended over plain. The result is the median of the eight ratios, with the least
and the most. The blend counts as slower when at least seven of the eight ratios are above 1. With
fewer, the run says only that the cost is below the phone's own noise. When the plain frame time is
within 5% of the display's period, the display hides the cost, and the GPU time alone is the answer.
The test has no limit to pass. It gives the owner a figure.

The rewrite is a first version, not the engine's fix. It works out the level of detail in the shader
for every read, and it names the samplers that have anisotropy 2 in the recorded frame. A real fix could
cost less.

## A plain floor, stated before the phone run

`web/floor-record.mjs` writes a floor of stone tiles that runs to the horizon. It has one RGBA8 texture
of 512 x 512 texels with its ten levels, at anisotropy 1. Each level is the mean light of the level
before it. The phone draws the floor as it is and with the shader's blend, in the replay app.

This is for the eye and has no verdict. The owner sees full-size crops of the reference, the Galaxy S24
as it is, and the Galaxy S24 with the shader's blend, for this floor and for Creek. The reference is the
Pixel 9's picture. The crops of Creek are chosen by a rule and not by taste: the three tiles of
160 x 160 pixels that hold the most pixels more than 16 levels from the Pixel 9, without overlap. The
floor is shown whole, with one crop at the place where the two Galaxy S24 pictures differ most.

## How much of the old difference a short blend explains

`web/blended-reads.mjs --ramp 0.4555,0.5443` gives a record the Galaxy S24's short blend on a GPU that
does not have it. The ramp comes from the probe's curve. On the Mac, against the Galaxy S24's
pictures:

| Mac picture | Creek, pixels more than 16 levels apart | Vegetation-wind |
| --- | ---: | ---: |
| Hardware blend | 1.214% | 0.501% |
| Shader blend, even | 1.256% | 0.743% |
| Shader blend, short | 0.497% | 0.849% |

In Creek the short blend brings the Mac's shader picture 60% nearer to the Galaxy S24's. In
vegetation-wind it brings the picture no nearer. This says little by itself, because the rewrite also
moves the Mac's picture. The phones' rewritten pictures answer the question, by the table above.
