# D-488: WebGL2 for the next start after the GPU refused a shader of the engine

Status: decided and built. The rules are in `packages/engine/src/page/path-store.ts`, and the second start is in `packages/engine/src/page/start-fallback.ts`.

Summary: The GPU may refuse a shader of the engine on a WebGPU path that the engine chose by itself. The start then ends with E1309, and the next start in the page draws with WebGL2 on a new canvas. `startWithFallback` does both starts for the page. For later visits the engine keeps one note for the site. A compiler's text that is known to last writes the note at once. Any other refusal needs a second one, in another page load and at least ten minutes later.

## Question

On a Galaxy M32 5G, a Galaxy S20 and a Galaxy S21, Chrome 152 offers WebGPU's compatibility mode alone. Arm's compiler there refuses a form in the engine's WGSL. The engine picked that path by itself, so every visit ended in a black canvas. On the M32 every WebGL2 test page passed ([run](../tested-devices/galaxy-m32-sm-m326b-chrome/20261013-100652-smoke.md)). Nobody has measured how fast a large game draws with WebGL2 on these phones. What should the engine do after a refused shader?

## Rule

A fault must not keep a visitor from a path that draws. A healthy device must not lose the faster path to a failure that can pass, because a note can last for months.

## Data

| Device | Android | WebGPU that Chrome gives | Wet street demo, release 0.3.2 |
| --- | --- | --- | --- |
| Galaxy S20 | 10 | compatibility mode | refused shader |
| Galaxy M32 5G, Galaxy S21 | 11 | compatibility mode | refused shader |
| Moto G71 5G, a Qualcomm GPU | 11 | compatibility mode | draws |
| Pixel 6 | 12 | core | draws |
| Pixel 7, Oppo Reno8 | 13 | core | draws |
| Pixel 8 | 14 | core | draws |
| Galaxy Tab S10 Plus | 15 | core | draws |
| Galaxy Tab S11 | 16 | core | draws |

Chrome 152 on a Galaxy S21 gives this refusal the reason `validation`. Chrome 159 on a Huawei P30, another Arm GPU with Android 10, gives it the reason `internal`, which a full memory has too. So the reason alone does not tell the two apart. Both put the compiler's own text after the words "Program compilation failed".

| Browser | What a failed build gives | What it proves |
| --- | --- | --- |
| Chrome, OpenGL ES driver | the compiler's text after "Program compilation failed" or "Program link failed" | a refused shader |
| Chrome 152, when the driver gives no text | the same words with nothing after them, reason `validation` | nothing |
| Safari | the reason `validation` for each failed build, also for a compiler that stopped | nothing |
| Any, on a site with files of two builds | the reason `validation`, such as "Binding type mismatch" | nothing about the device |

Safari's row comes from WebKit's source, `RenderPipeline.mm` of the branch safari-7622. Real refusals in Safari have no compiler text either, such as "Vertex module is not valid" ([implementation notes](../implementation-notes.md)).

How the data was produced: the released demo page, opened twice on each phone at BrowserStack or TestMu. The Oppo ran Chrome 149 and the others Chrome 152. No young phone with a Mali-G57 was at either service, so none was tested.

## Look

The player sees the loading screen for the length of a second start, and then the scene. A page that does not use `startWithFallback`, or a new canvas of its own, stays black and gets E1309 with the compiler's reason.

## Decision

A refusal counts under these rules:

- The engine chose WebGPU by itself, and the device can draw with WebGL2.
- The pipeline draws with a shader of the engine. The shaders that prepare the sky's light and the smaller copies of textures count too.
- The text names no full memory and no lost GPU. A compiler that ran out of registers, or that stopped by itself, counts.
- The device is not lost. The engine waits a moment for a loss that comes late.
- The engine was not stopping, and the caller had not given up the start.
- A refused shader of the engine replaces an earlier failure of another pipeline, so a failing material of the game does not hide it.

A start that ends so has its own code, E1309. A pipeline that only leaves some objects out keeps E1307, and the frames go on.

**In the page.** The page's own memory moves each later start to WebGL2, after one E1309 of any cause. It needs no storage, so it works where the browser blocks it. It ends with the page, so a cause that passes costs one visit at most. A canvas whose engine ended with E1309 gives E1419 at the next start, because it can draw with no path. A canvas that drew on after E1307 keeps WebGPU.

**On the site.** One key, `null3d.path`, holds a suspicion or a note:

- A text in a short list of known ones writes the note at once. The list holds the one refusal that was seen on real phones: "S0032: no default precision defined".
- Any other refusal leaves a suspicion. A second refusal makes it a note when it comes in another page load, at least ten minutes after the first. The note lasts one week, and then counts as a suspicion again.
- A start that draws removes the suspicion only when it runs the scene that failed. Another scene may never use the shader.
- The note holds the engine's version, the browser's version and what WebGPU reports of the GPU. Another value of any of them removes it. The browser's version is the major one in Chrome, whose user agent holds no more. The page cannot read the GPU driver's version, so a new driver alone does not end the note.
- A development build keeps no note, so an author who repairs a shader gets the next try on the same path.

`engine.mode.webgpuRefusal` gives the reason, and the console names it at each start that draws with WebGL2 for it.

**The second start.** `startWithFallback(canvas, start)` calls `start` and waits for the first frame. After E1309 it destroys the engine, puts a copy of the canvas in place, and calls `start` again. The starter projects and the demos use it, and a game adds one call. A page that does not import it downloads nothing for it. The sketch's setup runs twice then, so the docs say to keep what may happen only once out of `start`.

Rejected:

- **A test of one known shader at each start.** It finds the known form alone, and it costs each start in compatibility mode the time of one more build. The second start covers every cause.
- **A change of canvas inside `createEngine`.** The page owns its canvas, with its styles and listeners. A script that keeps the old element would draw labels and read input on a canvas that is gone.
- **A reload of the page.** It loses the rest of the page, such as a form. Without storage the page could reload without end.
- **A note after one refusal of any cause.** In Safari it would move healthy devices, and so would a site that mixes two builds for an hour. Two failures within one visit prove no more than one, because they can share a cause that passes.
- **No note without a known text.** Every visit would then start twice on such a phone.
- **A note for each scene.** The same shaders draw each scene, and a new build of the game changes the scene's address, so old notes would stay behind.
- **A note after a refused shader of the sketch.** The author must see that fault. The error names the pipeline. A lit material of the sketch holds the engine's lighting too, and the compiler's text gives a line of the translated shader only, so the engine cannot tell whose code failed. A scene with no lit material of the engine gets no note. The docs say how such a page changes the path itself.
- **A list of GPU models that get WebGL2.** The fault follows the driver and the browser's choice of its graphics library, so a list would age.
