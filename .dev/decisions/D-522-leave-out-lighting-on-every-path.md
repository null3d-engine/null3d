# D-522: Leave out lighting on every GPU path, in kinds that each mean one thing

Status: decided and built. The leave-out list works on WebGPU and WebGL2, in seven kinds that do not overlap, and the Creek demo names the kinds that it never uses. Sharing one shader module across a material's variants is rejected. The cold Creek visits on phones, main against this build, are in: the Pixel 9 builds its first frame's pipelines 35 per cent sooner, and the iPhone 17 and the Galaxy S24 show no change beyond their visits' spread. With its earlier list of five kinds, Creek's 13 picture tests passed against the committed Mac references on all three paths, and on WebGL2 21 pixels still differed by up to 2 levels of 255. With today's list of three, Creek draws as it does with none.

Summary: Replacing the body of each function that left-out lighting would run cuts a fresh lit shader's compile by 12 to 17% on an iPhone 17 and by about 36% on a Pixel 9, as much as removing the functions does. The engine now does it on WebGL2 too, and the list's kinds were split so that each names one kind of light. One module shared by a material's variants gave no gain on a Mac, and an override value given to a stage that never reads it makes iPhone Safari refuse the pipeline.

## Question

How far can the leave-out list of [D-500](D-500-first-visit-on-a-phone.md) cut a phone's compile, on which GPU paths, and does a shader module shared by a material's variants cut it further?

## Rule

- The picture stays as it is wherever the scene uses none of the kinds it leaves out.
- A cut ships when a phone shows its gain on a compile that no cache can serve.
- Each kind names one kind of light, so a list never removes light that the scene still uses.
- No rule depends on the GPU's name or maker.

## Data

Every timed text carries a fresh random number in its code on each visit, so no stored compile can serve it. A control builds the same text twice, each with its own number: both builds took the same time in every session, so the number defeats the browsers' caches.

### One lit shader, built fresh

The plain variant of Creek's ground material, whole, with the left-out functions' bodies replaced (stubs), and with those functions removed too (cut). The cut leaves the same functions out as Creek's list.

| Device and path | Whole | Stubs | Cut | Sessions |
| --- | --- | --- | --- | --- |
| iPhone 17, Safari 26.2, WebGPU | 809 to 904 ms | 673 to 779 ms | 685 to 793 ms | 6, TestMu |
| Pixel 9, Chrome 152, WebGL2 program, linked | 576 to 608 ms | 369 to 390 ms | 365 to 384 ms | 4, BrowserStack |
| The same, a slower device | 892 ms | 565 ms | 556 ms | 1 |

The Pixel 9's program held 129,352 bytes of GLSL whole, 119,088 with stubs and 99,945 cut. The time follows the code that the compiler must keep, not the length of the text, so the engine replaces bodies and removes nothing.

### One module shared by a material's variants

- On a Mac in WebKit, one shared module built each of 5 variants in the time that 5 separate modules took. No gain.
- On the iPhone 17, 5 separate variants took 3,860 to 4,400 ms, about 800 ms each.
- iPhone Safari 26.2 refuses a pipeline whose stage gets a value for an override that the stage's entry point never reads, with "Vertex library failed creation" or "Fragment library could not be created", in about 7 ms. The type of the override does not matter. A value given only to the stage that reads it builds.

### Creek's list

Creek leaves out `'local_lights'`, `'area_lights'`, `'probes'`, `'screen_reflections'` and `'shadow_catcher'`. Its fireflies are particles, its water mirrors the sky in a pass of its own, and every control and preset keeps to the sun, the sky's light, the environment and ambient occlusion.

That is the list of the Creek that the phones below drew. Since then its stone lanterns hold point lights and a baked grid of light probes gives its bounce light, so its list names `'area_lights'`, `'screen_reflections'` and `'shadow_catcher'` alone. With fewer kinds left out, its shaders keep more code than in the figures below, and no phone has timed the shorter list.

A development build of the examples page checked this on a Mac's GPU, on WebGPU and on WebGL2. It opened Creek at Low at night, Medium at dusk, High at midday, Ultra at golden hour and High in the studio. On each page it pressed every enabled button of the controls twice: 13 at Low, 15 at Medium and 15 or 16 at High and Ultra. No page threw E1449 or showed any other problem. With `'environment'` added to the list, the first page threw E1449 from `scene.setEnvironment()`.

### Apple's compiler and the sun's shadow

Built on a Mac's GPU, one lit water build stopped Apple's shader compiler: its service broke the connection (`XPC_ERROR_CONNECTION_INTERRUPTED`) and the pipeline never built. The build came from an early trial cut, made before the kinds were final, that also fixed the checks for reflection probes and a probe grid to false. Variants of the water's build, each compiled alone, found that the crash needs all five of these together:

- two inlined copies of the sun's shadow filter: one where the lit surface takes the sun's light, and one where a shadow catcher darkens what lies under it;
- a constant surrounding light: `probe_surrounding` returns a fixed value (a zero and a value of 1 both crash);
- no local or area lights: `clustered_light` stubbed;
- no screen reflections: `screen_reflection` stubbed;
- `has_probes` and `has_probe_grid` fixed to false.

With any one of them gone, the build compiles. So do stubbing the filter's cascades or its close-up layer, and fixing the catcher's shadow at 1.

No list reaches this text. The `'probes'` kind stubs the probes' light and leaves both checks to read the frame. The water module that a page builds with every kind but the shadow catcher left out compiles on a Mac's GPU, and a browser test draws it there. Main's list has no kind for local lights or probes, and its widest list short of the catcher, `'area_lights'`, `'environment'` and `'screen_light'`, builds.

### Cold Creek visits on phones

Main at 810af0d1d, whose Creek has no list, against this build, whose Creek leaves out five kinds. Both sides are production builds, served from one Mac through the cloud's tunnel. Each visit opens a new address. The sides take turns in the order new, old, old, new, old, new, new, old, so a phone that warms over a set slows both sides alike. Each phone starts Creek at Low, its own preset.

Each phone ran two sets. The first loads the page as a visitor does. In the second, each shader carries a fresh comment, so that no cache keyed on its text can serve it. The figures are medians of 4 visits a side, in seconds, main first:

| Phone, path and set | First frame | First frame's pipeline builds | Settle after the first frame | Longest frame while loading |
| --- | --- | --- | --- | --- |
| Pixel 9, Chrome 152, WebGPU | 19.2 to 14.8 | 7.7 to 5.0 | 8.3 to 6.4 | 0.84 to 0.89 |
| Pixel 9, fresh shaders | 18.8 to 14.3 | 7.8 to 4.9 | 9.5 to 6.1 | 1.00 to 0.87 |
| iPhone 17, Safari 26.2, WebGPU | 2.94 to 3.05 | 0.10 to 0.12 | 1.90 to 2.13 | 0.53 to 0.63 |
| iPhone 17, fresh shaders | 2.92 to 2.90 | 0.14 to 0.10 | 2.24 to 2.38 | 0.67 to 0.77 |
| Galaxy S24, Chrome 152, WebGL2, fresh shaders | 4.38 to 4.94 | 0.14 to 0.14 | 3.86 to 4.01 | 0.42 to 0.60 |

- **Pixel 9.** In each of the 8 turns, this build's first frame's pipelines built 2.2 to 3.9 s sooner than main's in the same turn. A repeat of one address, 2 visits a side at the end of the first set, gave a first frame of 22.0 to 21.0 s, builds of 8.6 to 8.7 s and a settle of 10.7 to 7.9 s. So a repeat visit was no faster than a first one on either side.
- **iPhone 17.** The pipeline builds of the first frame take about 0.1 s on both sides, with fresh shaders too, so this figure holds no compile on Safari.
- **Galaxy S24.** Chrome on this phone takes WebGL2, where the programs compile in parallel, so the builds' figure holds no compile there either. The first set gave only 1 turn, before the cloud ended its session. This is BrowserStack's S24 (SM-S921B). Its earlier BrowserStack runs in the tested devices record name its GPU, the Xclipse 940 of the Exynos 2400, which the owner's S24+ (SM-S926B) has too.

The differences in each turn, this build minus main, in seconds:

| Phone and set | First frame | Settle after the first frame | Longest frame while loading |
| --- | --- | --- | --- |
| iPhone 17 | -0.06, +0.20, +0.02, +0.07 | +0.14, +0.31, +0.15, +0.29 | +0.02, +0.11, +0.09, +0.11 |
| iPhone 17, fresh shaders | +0.05, -0.04, -0.00, -0.25 | +0.17, +0.46, -0.20, +0.14 | +0.16, +0.27, -0.10, +0.28 |
| iPhone 17, fresh shaders, traced | -0.04, -0.01, -0.15, -0.01 | -0.23, +0.02, -0.18, -0.15 | -0.09, +0.01, -0.06, -0.07 |
| Galaxy S24 | -0.31 | -0.39 | -0.20 |
| Galaxy S24, fresh shaders | -0.16, -0.02, +1.45, -0.46 | -0.89, +0.10, +1.05, +0.68 | +0.03, -0.03, +0.33, -0.03 |

Each side's range over the 12 iPhone turns: first frame 2.81 to 3.18 s on main and 2.73 to 3.13 s on this build; settle 1.75 to 2.62 s and 1.80 to 2.72 s; longest frame 0.45 to 0.91 s and 0.39 to 1.09 s. Over the 5 S24 turns: first frame 3.99 to 6.22 s and 3.83 to 6.07 s; longest frame 0.40 to 0.77 s and 0.37 to 0.73 s.

- **The iPhone's settle and longest frame.** The first two sets came out longer on this build in 7 of 8 turns for both figures. The third set, traced, came out shorter in 3 of 4 for both. Over the 12 turns this build is longer in 8, by 0.08 s on average for the settle and 0.06 s for the longest frame. The third set recorded, in the thread that draws, each shader module and pipeline that it built, each queue submission and the time of each text edit. In every turn on both sides, the long frame is the gap between two submissions about 0.7 s after the first one. In it the thread asks for one pipeline, `mesh standard maps` (in two turns on main, `mesh shadow depth` too). That pipeline was ready 36 to 56 ms after the call on this build, and 48 to 104 ms on main. The stub and the override scan took 0.9 to 2.8 ms of that frame, and 15 to 34 ms over the whole load. So neither the text work nor the smaller module lengthens the frame. The rest of the gap holds no build that the thread asks for, on either side: the long frame is main's.
- **The text work on the iPhone.** Safari shows no compile gain in the page, so on this phone the stubs and the override scan are a small net cost of a list. The scan needs the text that the module compiles, and it used to stub the shader's source again for that. Each module's record now keeps its stubbed text until the module is released, and the scan reads it. A timed pair of cold Creek visits, with fresh shaders on the iPhone 17, gave these figures per load:
  - With the second stub: 57 stubs in 9.0 and 9.9 ms, and 11 scans in 9.5 and 8.5 ms, so 18.5 and 18.4 ms in all.
  - With one stub a module: 46 stubs in 6.4 to 6.9 ms (three visits), and 11 scans in 7.7 to 10.8 ms, so 14.1 to 17.4 ms in all.
  - Only 11 of the 57 stubs were repeats, so the change saves about 3 ms a load, not half. The rest is one stub a module and the scans, which a list needs.
- **The S24's first frame and longest frame.** This build is later to the first frame in 1 of the 5 turns and has the longer longest frame in 2 of them. The fresh set's medians, 4.38 to 4.94 s and 0.42 to 0.60 s, rest on its third and fourth turns, where both sides slowed. Paired by turn, only the third turn is worse on this build, by 1.45 s and 0.33 s. With at most 2 of 5 turns worse, no trace is needed.
- The page gives no total time of the compiles after the first frame. The settle time and the longest frame show that work.

## Look

The options look the same wherever the scene uses none of the kinds that its list names. This is the earlier Creek, drawn with its list of five kinds against none, at 320 by 180 (57,600 pixels):

| Path | Pixels that differ |
| --- | --- |
| WebGPU, a Mac's GPU | 0 |
| Compatibility mode, a Mac's GPU | about 210, as two runs with no list differ on main |
| WebGL2, a Mac's GPU | 21, each by at most 2 levels of 255 |
| WebGL2, SwiftShader | 0 |

Today's Creek, with its list of three against none, was compared in ten cases on a Mac's GPU: four presets, six moods and moments of the tour, over the three paths. Seven pictures match byte for byte. The other three, on WebGPU at Low and in compatibility mode, differ no more than two runs with no list do.

Compatibility mode's runs differ on main too: Creek's bloom puts the mode on HDR color with FXAA and no multisampling, and without a pass that fixes the order, the GPU culling writes each draw's copies in a new order each run. The change that brings every preset to every path adds that pass, and an exact check of this mode runs once it lands.

On WebGL2 the 21 pixels come from the compiler, not from a wrong stub. Two runs with no list match exactly. Any one kind gives the same picture byte for byte. With the stubs in every program but the waterfall's, no pixel differs. With them in the waterfall's alone, the same 21 differ. The waterfall's program, 145,666 characters of GLSL, differs with area lights left out in one stretch only: the body of `area_light`, where 23 lines become 2. The lighting calls that function in its loop over the clustered lights, behind a check of each light's kind at run time. Creek has no area lights, so the call never runs, but it stays in the code. The smaller branch lets Metal's compiler, through ANGLE, build the rest of the program in another way, and it rounds the waterfall's live code differently. SwiftShader draws the same two programs to the same picture. Both pictures are correct, so this is no fault in the output.

## Decision

- **Stubs on every path.** Each left-out function returns what it gives while the frame has none of that light: a zero value of its type, and on WebGL2 a zero for each member of the structure that it fills. The WebGL2 path edits the GLSL before each compile.
- **Seven kinds.** `'local_lights'` (point and spot lights, glTF files' among them), `'area_lights'`, `'environment'`, `'probes'` (reflection probes and light probe grids), `'screen_light'` (ambient occlusion, contact shadows, bounce light), `'screen_reflections'` and `'shadow_catcher'`. A function that serves two kinds goes only when both are left out.
- **Errors.** A development build throws E1449 where the sketch uses a kind that its list names. A production build reports E1449 once per kind as a console error and draws without that light. For a page that gives a list, even an empty one, a development build names, once the scene first settles, the kinds that the scene has not used and the list does not name. A page without a list hears nothing, so the note is not noise on every page.
- **Passes that only feed left-out code stay off.** Ambient occlusion stays off with `'screen_light'`, and screen-space reflections with `'screen_reflections'`. Light clustering keeps running: with no point, spot or area lights its grid lists nothing, and its cost is already none.
- **No cut fixes the probe checks.** `has_probes` and `has_probe_grid` keep reading the frame with every kind left out, on both paths, and a unit test fails if a kind stubs them. A cut that turns them into constants must build on an Apple GPU first, since that change completes the text that stopped Apple's compiler.
- **Override values go only to the stages that read them**, in the text that compiles after the cut.
- **Rejected: removing the functions too.** It saved nothing beyond the stubs on either phone.
- **Rejected: one module shared by a material's variants.** No gain on a Mac, and no phone measure that shows one.

## Consequences

- `createEngine`'s `leaveOut` and the `?leave-out=` switch take the seven kinds, on WebGPU and WebGL2.
- The start-time guide, the engine API page, the null3d-develop skill and the port skill name the new kinds.
- The Creek demo starts with its list, and its picture tests draw with it.
