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
| Controls | The replay program on this computer, a Mac with an Apple GPU, which drew the record while the tool was built, and the Android emulator on the computer's GPU |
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

Chrome on this computer is the first control and Chrome on the Pixel 9 is the second. The run is void by the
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
GPU. On this computer, 0.265% of Creek's pixels move by more than 16 levels. This computer's rewritten pictures are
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

## Second run: valid, and the fault is confirmed

The run of 19 December 2026 is not void. Every Pixel 9 row at anisotropy 1 blends evenly, this computer and
the emulator blend every linear row evenly, and the control row takes one level on every GPU. Both
phones had 0 validation errors and equal calls. Chrome gives the same answer under the same rule.

| Galaxy S24 rows | Result |
| --- | --- |
| Every format, linear and sRGB, color and alpha, 2D and cube, at any anisotropy | Take one level: the change runs from 0.46 to 0.55 of the way |
| Anisotropy 4 and 16, a level bias, two level clamps, nearest filters, a plain 2D view, a texture that can be drawn into | The same. No setting turns the short blend off |
| The shader's blend, in all five kinds of read | Blends evenly |
| Chrome with WebGL2, all 28 linear rows | Take one level, 0.46 to 0.55 |

By the table above, the driver shortens the blend of every texture, and the engine can correct it with a
second read. The driver is Samsung's 24.0.545 (git hash `1fc295b0d2`) for the Xclipse 940, on Android
16.0. Chrome 152 reaches it through ANGLE on Vulkan, so the web build has the same fault on this phone.
The sessions are `2335d51f` (Galaxy S24) and `e20f6b92` (Pixel 9) for the app, and `8fe999d0` (Galaxy
S24) for Chrome. The evidence is `results/mip-blend-2-*`.

## The old frames with the shader's blend: result

| Frame and pair | Past the threshold | Mean | Tiles past the old limits |
| --- | ---: | ---: | ---: |
| Creek, Galaxy S24 against Pixel 9, as they are | 0.393% | 1.017 | 132 |
| Creek, the same pair, both rewritten | 0.007% | 0.281 | 19 |
| Creek, Mac against Pixel 9, both rewritten | 0.023% | 0.240 | 3 |
| Creek, Galaxy S24 rewritten against Pixel 9 as it is | 0.013% | 0.366 | 19 |
| Vegetation-wind, Galaxy S24 against Pixel 9, as they are | 0.062% | 0.426 | 28 |
| Vegetation-wind, the same pair, both rewritten | 0.032% | 0.213 | 1 |
| Vegetation-wind, Mac against Pixel 9, both rewritten | 0.058% | 0.294 | 6 |

**Creek: the short blend is the main cause.** The share falls to less than a fiftieth. The whole picture is then
inside the old limits. Of the 19 tiles that are left, 15 lie low in the picture, where the mist meets the foot
of the cliffs, and 4 lie at the left waterfall (96-128, 256-352). No tile on a tree is left. Dark dots in the
mist are a second fault, which has its own study. This
computer's rewritten picture is also refused, for 3 tiles, so the rewrite itself adds a little.

**Vegetation-wind: not clear.** The statement gave a wrong old share. Its 0.084% is the Galaxy S24
against the emulator, and the share against the Pixel 9 is 0.062%. The wrong figure was found after the
Galaxy S24 had run, by the reviewer and then again here. It changes the answer. Half of 0.062% is
0.031%, and the new share is 0.032%, so the stated rule says that the short blend is not the main cause.
The wrong figure would have said that it is. That frame was never refused for its share, which is inside
the old limit of 0.1%. It was refused for 28 tiles, and 27 of them pass when both phones blend in the
shader. The rule did not look at tiles, so it cannot settle this frame. The last tile is at 448,224, the
worst one of the old run as well.

Part of that gain can come from the Pixel 9. At an anisotropy above 1 it blends only from 0.26 to 0.75 of the
way, this scene uses anisotropy 8, and the rewrite makes both phones blend evenly. With the Pixel 9 as it is
and only the Galaxy S24 rewritten, 112 tiles fail. On a Mac with an Apple GPU the short blend brings the
picture no nearer to the Galaxy S24's, as a section below shows. So the tiles and the share disagree, and the
two tests disagree too.

## The cost of the shader's blend, stated before the counted runs

`web/blend-cost.mjs` measures live Creek on the Galaxy S24. The app is the live app of the A2 frame-time
test, built from the clean commit `30c41fd26`, with a changed boot script. The engine's source does not
change. The app file's SHA-256 is `64fe8f7e…2131390ef14`.

The app makes every pipeline that reads a texture with mip levels twice: with the engine's shader, and
with the same shader rewritten by `web/blended-reads.mjs`. The engine keeps its pipelines in numbered
slots. While the app runs, the test changes what the slots hold. So both sets meet the same warm phone.

| Form | What it does | Failing tiles on Creek |
| --- | --- | ---: |
| Skip | Two reads, but one where the other level has at most a sixteenth of the share | 20 |
| Both | Two reads of whole levels, mixed in the shader | 19 |
| Mixed | One read in the short ramp where the sampler has anisotropy 1, two reads where it has more | 19 |

The forms with one read everywhere fail 86 and 48 tiles, so their cost is not measured.

| Item | Value |
| --- | --- |
| Conditions | 960 x 540 canvas at pixel ratio 1, WebGPU, indirect draws, governor off, render scale 1, camera held at the start of its route |
| Preset | Low |
| Order | 15 windows of 8 s in one start of the app: plain, form, plain, and so on, with half a second between them |
| Amount | Three sessions for each form, in turns: skip, both, mixed, and again |
| Figure | The mean GPU time of a frame. The engine times one frame in 11, so a window has about 22 |

A window of the form is divided by the mean of the two plain windows around it. A session has seven such
ratios, and its result is their median. The form's result is the median of its three sessions, with all
three beside it. In the same way, a plain window is divided by the mean of the plain windows on both
sides, which gives six ratios a session.

The noise is the largest distance from 1 among the medians of those plain ratios and the result of the
control below. A form counts as slower when all three of its sessions are above 1 by more than the noise.
Otherwise the run says only that its cost is below the noise. A session that the tool refuses is
reported, and run again. The test has no limit to pass. It gives the owner figures.

The display's limit stays in place. At Low the app waits for the GPU and then for the next tick of the
display, so a frame of 22 ms takes 33 ms. The frame rate is the same for every form, and the GPU is idle
for a third of the time. The app cannot read the GPU's clock. If the clock rises with the work, the
figure is smaller than the cost at a fixed clock.

**The control.** Session `d0fcb70c…` ran first, with a second set that is a copy of the engine's own
shaders. The right answer is 1. The median GPU time gave 0.976, and the mean gave 0.998. Frames come in
two kinds, whose last passes take about 0.5 ms and 12.5 ms, so a window's median jumps between them. For
this reason the mean is the figure. That choice was made from the control, before any form ran. The control also shows
that the swap reaches 26 pipelines in every window, and that no draw is left out.

### The first round, without the light maps: replaced

This round swapped only the scene's pipelines. The round with all pipelines, below, replaces it.

All nine sessions count, on 19 December from 21:44 to 22:12. No session was refused or run again. No draw
was left out, and every window had 26 swapped pipelines. The largest noise is 1.3%. The control gives 0.998.

| Form | Mean GPU time of a frame against plain, in each session | Result | Added time | By the rule |
| --- | --- | ---: | ---: | --- |
| Two reads | 1.028, 1.010, 1.042 | +2.8% | 0.6 ms | Below the noise, because the second session is |
| Mixed | 1.036, 1.040, 1.038 | +3.8% | 0.8 ms | Slower |
| Two reads with the skip | 1.086, 1.102, 1.093 | +9.3% | 2.0 ms | Slower |

The plain frame takes about 22 ms of GPU time. In the second session of "two reads", `78e34a4a…`, the phone
itself was slow. Its first window took 40.7 ms and the others about 29 ms, plain and rewritten alike. The
other two sessions of that form give 2.8% and 4.2%. The rule keeps all three, so the run does not prove a
cost for two reads. It shows that the cost is small.

The shadow passes take the same time in both sets, to within 3%. So no change of the GPU's clock shows between
the two.

The skip was meant to save time, and it costs the most. Most of its time is in the pass that draws the
opaque objects: 1.6 ms more there, against 0.5 ms for two reads. The likely reason is the branch in the shader,
which costs this GPU more than the read that it saves. No test has shown that reason.

The figures of every window are in `creek-frame/results/mip-blend-cost-galaxys24-pairs.json`.

### Whether the rewritten shaders draw the whole scene, stated before the check

The reviewer asked for this check before the counted runs, and the builder read the request after them. The
nine sessions show that all 33 second pipelines were built, because a failed one stops the test. They also
show that the engine skipped no draw. That is not a count: each log has one record of draw calls, and it belongs
to the last window, a plain one. So the nine logs give no count for the rewritten windows.

The first version of this section, in `eaf56190e`, said that the engine does not listen for GPU errors. That
was wrong. The engine listens and logs the first error of each kind. The first check session, `b872f3d4…`,
showed it. The tool had set a listener of its own, which the engine replaced, so the tool refused the session. But the
error that the app made on purpose was in the log 0.1 s later, as the engine's report. The same log has no
error before it, and the draw calls of both sets lie in the same range, 528 to 776. A second session,
`1ecbbef0…`, was stopped because of the wrong listener.

The logs of the control and of the nine counted sessions hold no error line at all. So no GPU error was
reported in them.

The tool now reads the engine's report. It refuses a session with an error line before the planned error, or
with none after it. It also records the draw calls of each window. Each form runs once more on the Galaxy S24
with the same shaders and windows. The app file's SHA-256 is `c71d9b10…8def6d3704`.

A session passes when the log has the planned error and no other, and when every window of the form has the
draw calls of the plain windows: inside their smallest and largest count, with a mean within 1% of theirs. A
form that fails loses its three counted sessions. The cost that a check session prints is reported, and it
does not change the results above.

**Result of the check.** Two sessions pass: `29df6700…` (two reads, 1.031) and `a69cbf2f…` (mixed,
1.040). The log of the second was read from its file, because the connection broke when the session
closed. The session of the skip, `4a0ac9bd…`, ran into its time limit after 2 windows, so the skip is not
checked yet. Each of the two logs holds the planned error and no other, and every window has 528 to 776 draw
calls. The rule of this check was written after the results of the nine sessions were known.

### The cost with the sky's light maps, stated before its runs

The nine sessions leave a part out, as the reviewer suspected. The app makes 33 rewritten pipelines, and the
swap reached the 26 in the engine's numbered slots, which draw the scene. The other 7 build the sky's light
maps. The short session `5b7876db…` named them: trace, blur, half, prefilter, panorama, sky and blend. The
short session `5a1c8629…` counted their uses. Sky, prefilter and blend also run during play, when the sky
changes: 45 to 89 small passes in a window of 240 frames. Only the prefilter reads between two levels, 13 to
26 times in a window, and an engine that corrects the blend would correct that read too. The other two read
no texture or only whole levels. The tool rewrites a read of whole levels as well, so its figure can be a
little too high. The nine sessions show the cost of the scene's pipelines alone. The counts of passes in this
paragraph were corrected after the runs, and the rule below was not changed.

The tool now swaps all 33, and every session has the checks above. The conditions, the windows, the figure
and the rule for "slower" stay the same. The control runs first, once. Then "two reads" and "mixed" run in
turns, three sessions each. These sessions replace the nine as the result for the two forms, whatever they
show. The skip runs once, as its check, because it already costs far more. A session that its time limit cuts
off is reported, and run again. Two forms differ in cost only when their medians differ by more
than the noise and the ranges of their three sessions do not overlap. The app file's SHA-256 is
`7bdc24bb…270d40a990`.

### What the blend costs

The control and the seven sessions ran on 19 December from 22:51 to 23:16. No session was refused or run
again. Every log holds the planned GPU error and no other. Every window has 528 to 776 draw calls, and 26
pipelines swapped in the slots. The control gives 0.997, and the plain frame takes about 22 ms of GPU time.

| Form | Mean GPU time of a frame against plain, in each session | Result | Added time | By the rule |
| --- | --- | ---: | ---: | --- |
| Two reads | 1.031, 1.032, 1.039 | +3.2% | 0.7 ms | Slower |
| Mixed | 1.040, 1.039, 1.023 | +3.9% | 0.9 ms | Slower |
| Two reads with the skip | 1.098 | +9.8% | 2.2 ms | One session only, as its check |

The largest noise is 2.0%, from the last session of "mixed". The statement did not say whether the noise of
the first round counts too. The reviewer asked this before reading the results, but they had already been
seen here. It changes nothing, because the first round's largest noise is 1.3%.

Two reads and "mixed" do not differ in cost by the rule: 0.7% is less than the noise, and their ranges
overlap. Two reads has the better picture, with 258 pixels over 16 levels against 450, and 19 failing tiles
each. So two reads is the best form that was tested. The skip was meant to save time, and it costs the most.

All of this is at Low, with the display's limit in place and the camera held, on one model of phone in a
device cloud, with test shaders. The frame rate did not change with any form. The sky's work shows only in
the total, because most frames have none. The figures of every window are in
`creek-frame/results/mip-blend-cost-galaxys24-all.json`.

### Earlier statements and runs, which give no result

| Session | What ran | Why it does not count |
| --- | --- | --- |
| `fe2d64bb…` | Five forms, in blocks of ten starts (`4f42150e3`) | The app did not get its settings, because the tool used Appium's `intent` option and not `component`. The run also failed: the app logged an engine error. No figure comes from it |
| `caef2ba4…` | Low: plain, window, plain. GPU 20.91, 23.43 and 20.97 ms | One pair, under the first statement (`06ed5c99f`) |
| `18dbede3…` | High: plain, window, plain. GPU 35.06, 38.93 and 38.21 ms | The phone slowed by 9% between the two plain runs |
| `08622c86…` | Without the display's limit: plain and both | No figure. Every run gave 3,333 ms for a frame and no GPU time |
| `06927175…` | Without the display's limit: plain and window | No figure, for the same reason |
| `6aa623c1…` | Without the display's limit, repaired: plain alone | GPU times came back, at 22.1 ms, but a frame still took 33.2 ms |
| `fbe6e7cb…` | The control, on the app's JavaScript drawing path | About one frame a second. It ran into its time limit |

The figures of `caef2ba4…` and `18dbede3…` are in `creek-frame/results/mip-blend-cost-galaxys24-capped-*.json`.

The 3,333 ms came from the test and not from the phone. Its loop asked for the next frame with a timer of
no delay. The app's event loop runs every due timer before it looks for finished GPU work, so it never
found any. The engine then gave up each frame after one, two, four and eight seconds. The statement of
nine sessions without the display's limit (`82a48a297`) is withdrawn, because that mode does not measure
the app.

The rewrite is a first version, not the engine's fix. It works out the level of detail in the shader
for every read. It names the samplers that have anisotropy 2 in the recorded frame.

## The third test: one read in the window, stated before its run

The level probe has five new rows for the "window" form: a cube map at a named level, the alpha of an
ETC2 texture, and 2D reads at anisotropy 1, 2 and 16. Its record has 49 rows and 552 calls, with the
trace SHA-256 `dcb4b247…bdaebb74`. Only the Galaxy S24 draws it, because only its ramp has this shape. The run is
void when an old row differs from the second run in its verdict. A window row that blends evenly, by the
same limit of 0.05, shows that one read can correct the fault for that kind of read. A row that blends in
part shows that the ramp is too coarse or that the phone works out another level than the shader does.

The same sessions draw the old Creek frame in the forms "cutout", "skip" and "window", and the floor
below in "skip" and "window". Each Creek picture is compared with the Pixel 9's picture under the old
limits. The figures show how much of the correction each form keeps. They pass no frame.

### What the third test gave

The Galaxy S24 drew the probe in the session of 19 December at 20:17, with no validation error and equal
call counts. All 44 older rows keep their verdicts, so the run is valid. All five window rows blend
evenly, 0.037 to 0.047 from an even line, against the limit of 0.05.

The curve shows what the phone does. It rounds the level to 1/256 of a level. It then takes
`12 x (part - 0.5) + 0.5` as the share of the farther level, held between 0 and 1. This model fits the
window rows at a named level to within 0.002. An even blend has a slope of 1, so this one is 12 times as
steep. It runs from 0.4583 to 0.5417 of the way. The edges that this note gave, 0.4555 and 0.5443, are
where the probe's steps fall on each side of it.

Two facts follow for a single read:

- It can make only 23 shades between two levels. Two reads can make all that the target's format holds.
- With the true edges its worst error is 0.023, half of the error above.

| Creek on the Galaxy S24 against the Pixel 9, old limits | Past the threshold | Mean | Pixels over 16 levels | Failing tiles |
| --- | ---: | ---: | ---: | ---: |
| As it is | 0.3926% | 1.017 | 6,380 | 132 |
| Two reads | 0.0133% | 0.366 | 262 | 19 |
| Two reads, only where pixels are discarded | 0.0141% | 0.438 | 322 | 26 |
| One read in the window | 0.0345% | 0.631 | 674 | 85 |

All 85 tiles of the one-read form are past the limit of their mean, and one is also past the limit of
its share. The 19 tiles of the two-read form are all among them, and the level blend does not explain
those. The other 66 lie on the cliffs and their edges, where many pixels move by a few levels.

| Floor on the Galaxy S24 against the Pixel 9 | Mean | Largest difference | Pixels over 4 levels |
| --- | ---: | ---: | ---: |
| As it is | 1.014 | 46 | 4.802% |
| Two reads | 0.071 | 2 | 0% |
| Two reads with the skip | 0.084 | 10 | 0.032% |
| One read in the window | 0.114 | 8 | 0.033% |

The figures and pictures are in `creek-frame/results/` as `mip-blend-3-galaxys24*`, and the floor as it is
and with two reads as `mip-blend-galaxys24-floor*` and `mip-blend-pixel9-floor*`.

The form "skip" has not drawn Creek yet. Before any of them runs, these pictures are added on the
Galaxy S24: Creek and the floor with one read at the true edges, the same with the skip of "window-skip",
and Creek with two reads by the present tool. Each is judged as above. The test of the cost keeps the
first edges, because a constant in a shader does not change its cost. (The later statement of the cost, above,
uses the true edges.)

### One read at the true edges, and the next question

Session `ae969ce3…` drew these pictures on the Galaxy S24 with no validation error and equal call counts.

| Picture against the Pixel 9 | Mean | Pixels past the limit of size | Failing tiles |
| --- | ---: | ---: | ---: |
| Creek, one read at the first edges | 0.631 | 674 over 16 levels | 85 |
| Creek, one read at the true edges | 0.613 | 481 over 16 levels | 86 |
| Floor, one read at the first edges | 0.114 | 171 over 4 levels | 0 |
| Floor, one read at the true edges | 0.094 | 1 over 4 levels | 0 |
| Floor, one read at the true edges with the skip | 0.103 | 168 over 4 levels | 0 |

The true edges remove large differences and leave the failing tiles. The floor is almost right, so the 23
shades alone do not explain the cliffs. The floor names its level, but Creek's cliffs are read with
anisotropy 2, where the phone works out the level from the derivatives. One read multiplies any error of
that level by 12. Two reads of whole levels do not.

The form "mixed" tests this: one read at the true edges where the sampler has anisotropy 1, and two reads
where it has more. It was stated before its run. If its failing tiles come close to the 19 of the two-read form, the
level of an anisotropic read is the cause. If they stay near 86, it is not.

### The forms side by side

Four more sessions drew Creek with no validation error and equal call counts: `13d8eeb0…` (two reads by
the present tool), `4da2fb7b…` (skip), `4250ccf3…` (one read with the skip) and `c02c2711…` (mixed).

| Creek on the Galaxy S24 against the Pixel 9, old limits | Past the threshold | Mean | Pixels over 16 levels | Failing tiles |
| --- | ---: | ---: | ---: | ---: |
| As it is | 0.3926% | 1.017 | 6,380 | 132 |
| Two reads | 0.0131% | 0.365 | 258 | 19 |
| Mixed | 0.0245% | 0.512 | 450 | 19 |
| Two reads with the skip | 0.0183% | 0.379 | 352 | 20 |
| One read at the true edges with the skip | 0.0282% | 0.523 | 535 | 48 |
| One read at the true edges | 0.0245% | 0.613 | 481 | 86 |

"Mixed" comes to 19 tiles, so by the question above the level of an anisotropic read causes the cliff
errors of the one-read form. No form passes the old limits, because the mist and the left waterfall fail
with every form. Those tiles are a second fault, which is not the blend of levels.

The skip leaves out the second read where it would change little. It gives one more failing tile, and the
test of the cost above shows that it saves no time.

Three sheets show the forms at full size, with the same places enlarged three times. Their columns are the
Pixel 9, the Galaxy S24 as it is, two reads, one read at the true edges, and one read with the skip. On the
floor, the Galaxy S24 as it is shows a sudden change of grain, and every form removes it. On Creek at full
size, no difference shows to the eye.

- `mip-blend-crops-floor.png` and `mip-blend-crops-floor-x3.png`, at 240, 368
- `mip-blend-crops-creek.png` and `mip-blend-crops-creek-x3.png`, at 688, 48; 448, 32; and 288, 64
- `mip-blend-crops-cliff-x3.png`, at 704, 112. Its columns are two reads, one read, the Pixel 9, and the
  Galaxy S24 as it is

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
does not have it. The ramp comes from the probe's curve. On this computer, against the Galaxy S24's
pictures:

| Mac picture | Creek, pixels more than 16 levels apart | Vegetation-wind |
| --- | ---: | ---: |
| Hardware blend | 1.214% | 0.501% |
| Shader blend, even | 1.256% | 0.743% |
| Shader blend, short | 0.497% | 0.849% |

In Creek the short blend brings this computer's shader picture 60% nearer to the Galaxy S24's. In
vegetation-wind it brings the picture no nearer. This says little by itself, because the rewrite also
moves this computer's picture. The phones' rewritten pictures answer the question, by the table above.

## What makes the last leaf pixels differ

With two reads on both phones, 56 pixels outside the mist and the left waterfall still differ by more than
16 levels. With the Pixel 9 as it is, there are 183. A leaf pixel is kept or dropped by one comparison of
its alpha with a limit, so a very small change of alpha can swap a leaf for what is behind it.

This was tested on a Mac with an Apple GPU. The two-read Creek record was drawn with every such limit moved
by 1 of 255 up and down, which is the smallest step of an 8-bit alpha. That moves 2,646 pixels by more than 8 levels,
0.51% of the picture. Of the 183 pixels, 149 are among them, which is 81%. Of the 56, 26 are, which is 46%.
Chance would give one or none. A limit moved by 4 of 255 explains no more: 152 and 31.

So most of these pixels lie on the edge between kept and dropped, and the last rounding of each GPU
decides them. The blend of levels does not. The other 34 of the 183 and 30 of the 56 have no cause shown.

## A reference with the same short blend, on paper

The other way to accept the Galaxy S24 is to compare it with a reference that has the fault too.
`web/blended-reads.mjs --way short` draws that reference on another GPU. No limit was changed for this
study, and no frame passes by it.

- It does not make the Galaxy S24's own Creek picture pass. Against the short-blend picture of a Mac with an Apple GPU,
  0.149% of pixels are past the threshold and 115 tiles fail. The old limit is 0.144%.
- It is weak against the fault it copies. A phone that does not blend levels at all would fail in one
  tile only, at 544,64.
- It could hide a driver update that changes the ramp, and an engine sampler that is made with a nearest
  mip filter by mistake. It could also hide an error in the rewrite tool, because the tool draws the
  reference.
- It accepts what a player sees on the phone today. The plain floor shows that as a line across the
  ground.

## The engine's repair: its cost, stated before its runs

The engine gets the repair itself. Its start check finds the fault, and the engine then edits each
shader text before the GPU compiles it. This is not the rewrite that the runs above measured. The edit
covers more reads, and each of its functions chooses at run time between one read and two. So the +3.2%
above does not stand for it, and the cost is measured again.

**The app.** The live Creek app, built from a pushed commit that holds the repair, this rule and the
tool. The app holds the record of its scene, so the build refuses an old scene. The note of the result
names the commit and the app file's SHA-256.

**The two sets.** On the Galaxy S24 the start check turns the repair on, so the engine's own pipelines
read two levels. `web/blend-cost.mjs --form repair` makes a second, plain pipeline for each of them at
the same layouts. Its shader is the text that the engine had before the edit, which the tool catches in
the app. Every edited pipeline changes sets, those that draw the sky's light maps included. Each window
logs how many slots of the app's draw replay changed. That number is the same in every window. The run
also names each pipeline that has a second one, in one of three lists: in a slot, drawn without a slot,
or made and never drawn. A pipeline of the third list is no fault: the app makes some pipelines before a
scene needs them, and one that draws nothing costs nothing in either set. The three lists of each
counted session must equal those of the control of its preset. Both sets bind the small uniform buffer
that the repair adds, so the ratio leaves its cost out. Only the long run holds that cost.

**The windows.** 15 windows of 8 s in one start of the app, with half a second between them. The first
and the last are plain: plain, repaired, plain, and so on. The other conditions and the figure, the mean
GPU time of a frame, are those of the runs above.

| Item | Value |
| --- | --- |
| Order | Low first, all its sessions. Then High |
| Control | One session for each preset, run first: both sets are plain. The right answer is 1 |
| Amount | Three counted sessions for each preset |
| Session's result | The median of its seven ratios, each a repaired window over the mean of the two plain windows around it |
| Preset's result | The median of its three sessions, with all three beside it |
| Noise | The largest distance from 1 among the medians of the plain ratios and the control, of that preset |
| Undecided | Noise above 2.5%. The preset then runs once more, all four sessions, and both rounds are reported. If the second round is also above 2.5%, the preset has no result |
| Slower | All three sessions are above 1 by more than the noise. This is a word for the report and not a condition of the limit |

**The limit.** It is the same at Low and at High. A preset's result above +5% stops the work, and the
owner decides. A preset without a result goes to the owner too. The report also names each single
session above +5%.

**Refusals.** A session is refused, reported and run again only for one of these reasons:

1. The log holds any failure that the shared log rule names (`runner/lib/app-log.mjs`), or the planned error is missing.
   The app waits three seconds after its last window before it makes the planned error. The engine reports
   only the first rejected command. Without the wait, a late error of the last window could stand in for
   the planned one. Any other error in its place also refuses the session.
2. A window is missing, or the log ends before the app does.
3. The start check did not answer `short`, or the tool did not catch the text of an edited shader.
4. The canvas, the GPU path, the preset, the start options or the camera are not those of the conditions.
5. A window changes no pipeline, or not as many as the first window. Or the session's three lists of pipelines
   differ from those of the control.
6. A window draws none of the sky's light maps, has no GPU time, skips a draw, or its draw calls differ from
   the plain windows'.

A cost, a ratio, a noise or a temperature is never a reason.

**The long run.** It shows what a warm phone does. Live Creek runs at High with a moving camera for ten
minutes, three times in one session on one phone: plain with `?level-blend=even`, repaired, and plain
again. The app rests for two minutes before each. The figure is the number of frames presented in the
last five minutes, and the report gives every minute. The repaired run is compared with the mean of the
two plain runs. Over 5% fewer frames stops the work, and the owner decides. If the two plain runs differ
by more than 5% of their mean, the run decides nothing and goes to the owner. `web/blend-long-run.mjs`
measures each minute by itself. It refuses a run for any failure in the log that the shared log rule names,
a missing minute, a skipped draw, or the wrong preset or repair, and for nothing else.

**The start check.** Each phone starts the app ten times, with `web/start-check.mjs`. Each start logs
the time of the check and the two values that it read. The figure is the median time, with the longest
beside it. The target is 5 ms. It is no time-out: a slow answer still counts, so the answer cannot
change from one start to the next. A median above 5 ms on any phone is reported to the lead before the
final commit, with what the time consists of. The check then gets faster, or the lead accepts the time.
Ten equal answers are needed on each phone. One that differs is a fault of the check, and stops the
work. A start counts under the same refusal 1 as a cost session: its log holds the planned error and no
other failure.

**The edit of the texts.** The same ten starts log how long the edit of all shader texts takes, at the
start at Low and in the change to High that follows. The figures are the medians of the ten. There is no
limit for them, because no plain start of this size has been compared yet. The lead gets both figures
before the final commit, beside the time that the app needs until its scene has loaded, and decides.

No part of this rule changes after a result.
