# D-527: Row and vertex colors in every lit surface

Status: Built: every shading build of the lit shader hands its pixel stage a vertex color and a flat row color. Custom materials also get the row's values. Missing ones are white and zeros.

Summary: A mesh with vertex colors, or a batch with row colors or row values, no longer makes another pixel stage of a lit surface. Island needs 93 distinct pixel stages instead of 105. Its stage counts match the first form of the change. WebKit on an M3 Max built that form in 38 s instead of 44 s.

## Question

Safari compiles each new pixel stage of a scene in turn ([D-526](D-526-a-shader-module-for-each-stage.md)). Which options of the lit shader need no pixel stage of their own?

## Rule

- The pictures stay equal to the byte, or differ in a few pixels by one or two levels on one path.
- No pixel reads another texture or buffer.
- No program passes more values between its stages than the largest one did.

## Data

Distinct pixel texts of the generated shader set for the example word list (`examples/shader-permutations.txt`, 408 words). Each build is cut at its entry points.

| Shader | Before | After |
| --- | --- | --- |
| Lit | 758 | 312 |
| Standard maps | 1,474 | 672 |
| Lit, moment shadows | 84 | 32 |
| Standard maps, moment shadows | 100 | 40 |
| Subsurface | 36 | 20 |
| Subsurface with maps | 58 | 32 |

At Low, Island draws with 154 render programs in both cases. They keep their 82 vertex texts.

| Island's 154 programs in WebKit on an M3 Max | Before | After |
| --- | --- | --- |
| Distinct pixel texts, and the large ones among them | 105, 63 | 93, 51 |
| All programs, first form of the change | 44.5 and 44.1 s | 38.4 and 38.2 s |

How the data was produced: a page took the programs that Chrome built for the demo. It built each one alone through `createRenderPipelineAsync`, in the order before, after, after, before. Each run changed every decimal number in the texts by a tiny amount, so no program came from an earlier run. A Mac with an Apple GPU had a load of 3 to 9.

The stage counts of the final form come from the programs Chrome built for Island at Low on this commit. They are 154 render programs, 93 distinct pixel texts, 51 large ones and 82 vertex texts, as in the first form. Its texts together are 3.8 per cent larger. No compile time was measured again for the final form: a Mac with an Apple GPU had a load of 20 to 30.

## Look

On WebGPU, compatibility mode and WebGL2, every leaf-sketch picture is equal to the byte before and after. That is 24 raw frames, across row colors, row values, custom materials, volume, masked leaves, maps and their mixes.

Of the 26 review scenes, 25 draw and give 75 frames. Then 74 are equal to the byte. One WebGPU frame of a custom material differs in one pixel by one level of 255. The 26th scene draws on neither side: its sketch passes an option its surface function does not use (E1217).

On compatibility mode and WebGL2, 245 of the engine's 248 pictures are equal to the byte. Two of the other three change between two runs of one side: contact shadows and the translucency demo on compatibility mode. The third, the subsurface demo on compatibility mode, differs in two pixels by two levels. No picture lacks a draw.

The final round redraws all pictures, and includes the subsurface demo on compatibility mode.

## Decision

The vertex stage writes white for a missing vertex color or row color, and zeros for missing row values. The pixel stage reads them in every build. An object without colors passes two more values between its stages, and a custom material's object three.

The largest build of the generated set passes ten values, spanning locations 0 to 12 with gaps. Custom-material builds, which that set does not hold, pass more. The largest program of Island's Chrome-built programs passes 13 values, locations 0 to 12, in both old and final code; the first form passed 12. A custom build can reach 14, and every measured program stays within the limit of 15 in compatibility mode.

The two colors stay apart. The light through a thin surface takes the row's color alone. The row's color is also flat, so a row's alpha that equals a material's cutoff passes it.

A blended color can miss 1 by a rounding step. The pixel stage therefore takes a vertex color within 2^-16 of white as white. That costs it a few instructions and changes no 8-bit color by 0.004 of a level.

The cutoff case was measured in Chrome on one Mac's Apple GPU, on all three paths. The scene drew five panels, each 1.2 units across, at 640 x 360 from 6 units away. A device that interpolates at lower precision can miss by more: fp16 spacing is 2^-11. A step of 2^-12 would still be under 0.1 of a level, if a phone shows a hole.

- The unlit surfaces and the decals keep their options, because they have few pixel stages. On the example word list those are 68 and 70 for the unlit shaders, and 28 each for the decal shaders.
- The fade between levels of detail stays an option in cut-out materials. No cut-out program of the recorded list has a fading twin. A fade in all of them would remove no program and would cost every pixel.

## Consequences

- A mesh with vertex colors still has a vertex stage of its own, and so has a batch with colors or values. Such a stage takes about 0.12 to 0.17 s in that WebKit, a pixel stage about 0.42 s.
- WebGL2 links a program from both stages, so it links as many programs as before.
- `tests/lib/shader-set.test.ts` checks that the builds with and without colors and row values have one pixel text.
