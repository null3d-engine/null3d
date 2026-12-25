# D-522: Leave out lighting on every GPU path, in kinds that each mean one thing

Status: decided and built. The leave-out list works on WebGPU and WebGL2, in seven kinds that do not overlap, and the Creek demo names five of them. Sharing one shader module across a material's variants is rejected. The cold Creek visits on phones, main against this build, are in: the Pixel 9 builds its first frame's pipelines 35 per cent sooner, and the iPhone 17 and the Galaxy S24 show no change beyond their visits' spread. The Creek pictures with its list on a Mac are pending.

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
- **iPhone 17.** The pipeline builds of the first frame take about 0.1 s on both sides, with fresh shaders too, so this figure holds no compile on Safari, and the first frame and the settle time change less than the visits spread. The longest frame, one frame about a second after the first, is longer on this build in 7 of the 8 turns, by 0.1 s at the median. The cause is not known. The stubs' text work takes about 2 ms a module on a Mac, so it is not that.
- **Galaxy S24.** Chrome on this phone takes WebGL2, where the programs compile in parallel, so the builds' figure holds no compile there either. Nothing changes beyond the visits' spread. The first set gave only 1 visit a side, 4.15 to 3.84 s to the first frame, before the cloud ended its session. This is BrowserStack's S24, not the S24+, and the page does not report its GPU.
- The page gives no total time of the compiles after the first frame. The settle time and the longest frame show that work.

## Look

The options look the same wherever the scene uses none of the kinds that its list names. Creek drawn with its list against Creek with none, at 320 by 180 (57,600 pixels):

| Path | Pixels that differ |
| --- | --- |
| WebGPU, a Mac's GPU | 0 |
| Compatibility mode, a Mac's GPU | about 210, as two runs with no list differ on main |
| WebGL2, a Mac's GPU | 21, each by at most 2 levels of 255 |
| WebGL2, SwiftShader | 0 |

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
