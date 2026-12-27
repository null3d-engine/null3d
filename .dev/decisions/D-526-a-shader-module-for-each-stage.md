# D-526: A shader module for each stage

Status: Built: the backend cuts each shader into one text for each entry point in the browser, and equal texts share a module.

Summary: Each stage of a WebGPU render pipeline gets a module that holds only what its entry point uses. Safari then compiles an equal stage once. WebKit on a Mac built Island's programs in 43.5 s instead of 52.7 s.

## Question

Safari compiles a scene's programs one after another, and a first visit to Island on an iPhone waits about two minutes for them. Many of those programs share a vertex or a pixel stage. How can Safari compile a shared stage only once?

## Rule

- The pictures do not change, and WebGL2 does not change.
- The number of requests does not grow, and the start download by less than 1 KB.
- A text that the engine cannot cut for sure goes to the browser whole.
- No frame in play pays for a cut, unless it makes a program.

## Data

WebKit translates and compiles the two stages of a program apart. It leaves out functions that no entry point reaches, renames everything, and Metal keeps what it compiled by the resulting code. The numbers that WebKit gives to what a module declares count through the whole module, though. So one more line in the vertex part makes a pixel stage new. A pixel part that stood alone in its module and differed from an earlier one only in names or spacing took 2 to 3 ms, against 447 to 508 ms for a new one.

Island at Low draws with 154 render programs from 99 texts. Cut by entry point, these are 82 vertex and 105 pixel texts. Of the 93 programs with a large pixel stage, that leaves 63 pixel texts.

| Island's 154 programs in WebKit on an M3 Max | Whole texts | One text a stage |
| --- | --- | --- |
| 93 programs with a large pixel stage | 43.0 and 46.3 s | 36.7 and 36.6 s |
| 61 smaller programs | 7.6 and 8.6 s | 7.1 and 6.8 s |
| Text to read | 7.0 million characters | 7.2 million characters |
| Cuts | none | 206, about 0.25 s in all |

Creek at Low has 76 programs from 46 texts. Its texts become 41 vertex and 55 pixel ones, so it gains less.

How the data was produced: a page took the programs that Chrome built for the demo and built each one alone, through `createRenderPipelineAsync`. The order of the runs was whole, cut, cut, whole. Each run changed every decimal number in the texts by a tiny amount, the same for the whole run, so no program came from an earlier run. A Mac with an Apple GPU had a load of 3 to 17. No phone has run this yet.

Other parts of a program cost little in the same test: other pipeline state took 0 to 4 ms and functions that nothing calls 0 to 5 ms.

## Look

The options draw the same picture.

## Decision

The backend cuts the text when it makes a module (`gpu/webgpu/entry-part.ts`). It keeps the entry point and every declaration that the entry point reaches, in their order. It numbers the names that the shader compiler numbered again, so the text of a part depends on that part alone. A text with a line that it does not know, or with a name that comes twice, stays whole.

- Two shipped files for each shader, one a stage, would double the requests of a start. The files also share their paragraphs, and the engine leaves lighting functions out and joins effects in the browser, so the final text exists only there.
- Fewer shader builds with more branches would make each pixel cost more, on every frame.

A compute pipeline keeps its whole text, because it has one stage.

## Consequences

- The start download is 0.3 KB larger.
- A browser's message about a faulty shader names a line of the cut text, and shows that line.
- A program holds two modules while it builds. Two shaders whose parts are equal share one.
- The cut runs on the thread that draws, once for each shader and entry point while the module lives.
- An add-on's or a sketch's own WGSL goes through the same cut.
- `tests/image/shader-parts.spec.ts` builds a program from the parts of the smallest and the largest build of each shader. `NULL3D_SHADER_PARTS_PAGES=16` builds every program of every shader, over that many pages.
- The words that the shader compiler writes at the start of a line are the ones that the cut knows. A new kind of line there makes that test fail, because no text of the engine may stay whole.
