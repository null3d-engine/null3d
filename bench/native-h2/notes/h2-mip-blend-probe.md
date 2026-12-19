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
