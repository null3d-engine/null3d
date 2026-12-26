# D-527: Row and vertex colors in every lit surface

Status: Built: every build of the lit shader hands its pixel stage a vertex color, a row color and, in custom materials, the row's values: white and zeros where an object has none.

Summary: Whether a mesh has vertex colors, or its instances have row colors and row values, no longer makes another pixel stage of a lit surface. Island needs 93 distinct pixel stages instead of 105. Its programs have the same stage counts as the first form of the change, which WebKit on an M3 Max built in 38 s instead of 44 s.

## Question

Safari compiles each new pixel stage of a scene, one after another ([D-526](D-526-a-shader-module-for-each-stage.md)). Which options of the lit shader need no pixel stage of their own?

## Rule

- The pictures stay equal to the pixel on every GPU path.
- No pixel reads another texture or buffer.
- No program passes more values between its stages than the largest one did.

## Data

The distinct pixel texts of the generated shader set for the example word list (`examples/shader-permutations.txt`, 408 words), cut as the engine cuts them and counted at their entry points:

| Shader | Before | After |
| --- | --- | --- |
| Lit | 758 | 312 |
| Standard maps | 1,474 | 672 |
| Lit, moment shadows | 84 | 32 |
| Standard maps, moment shadows | 100 | 40 |
| Subsurface | 36 | 20 |
| Subsurface with maps | 58 | 32 |

Island at Low draws with 154 render programs in both cases, and they keep their 82 vertex texts.

| Island's 154 programs in WebKit on an M3 Max | Before | After |
| --- | --- | --- |
| Distinct pixel texts, and the large ones among them | 105, 63 | 93, 51 |
| All programs, first form of the change | 44.5 and 44.1 s | 38.4 and 38.2 s |

How the data was produced: a page took the programs that Chrome built for the demo and built each one alone, through `createRenderPipelineAsync`, in the order before, after, after, before. Each run changed every decimal number in the texts by a tiny amount, so no program came from an earlier run. The Mac had a load of 3 to 9. The stage counts of the final form come from the programs Chrome built for Island at Low on the commit of this record: 154 render programs, 93 distinct pixel texts, 51 large ones and 82 vertex texts, as in the first form. Its texts together are 3.8 per cent larger. No compile time was measured again for the final form: the Mac had a load of 20 to 30 when the record was finished.

## Look

On WebGPU, compatibility mode and WebGL2, every picture of the leaf sketch is equal before and after: 24 raw frames, across row colors, row values, custom materials, volume, masked leaves, maps and their mixes. Of the 26 review scenes, 25 draw: 74 of their 75 frames are equal to the byte, and one WebGPU frame of a custom material differs in one pixel by one level of 255. The 26th scene draws on neither side: its sketch passes an option that its surface function does not use (E1217).

On compatibility mode and WebGL2, 245 of the engine's 248 pictures are equal to the byte. Two of the other three change between two runs of one side, contact shadows and the translucency demo on compatibility mode. The third, the subsurface demo on compatibility mode, differs in two pixels by two levels. No picture lacks a draw.

## Decision

The vertex stage writes white for a vertex color or a row color that an object lacks, and zeros for missing row values. The pixel stage reads them in every build. An object without colors passes two more values between its stages, and a custom material's object three. The largest program passes ten values between its stages, as before; its highest location is 12, within the limit of 15 in compatibility mode.

The two colors stay apart. The light through a thin surface takes the row's color alone. The row's color is also flat, so a row's alpha that equals a material's cutoff passes it. A blended color can miss 1 by a rounding step. The pixel stage therefore takes a vertex color that close to white as white, which costs it a few instructions.

- The unlit surfaces and the decals keep their options, because their pixel stages are small.
- The fade between levels of detail stays an option in cut-out materials. No cut-out program of the recorded list has a fading twin, so a fade in all of them would remove no program and would cost every pixel.

## Consequences

- A mesh with vertex colors still has a vertex stage of its own, and so has a batch with colors or values. Such a stage takes about 0.12 to 0.17 s in that WebKit, a pixel stage about 0.42 s.
- WebGL2 links a program from both stages, so it links as many programs as before.
- `tests/lib/shader-set.test.ts` checks that the builds with and without colors and row values have one pixel text.
