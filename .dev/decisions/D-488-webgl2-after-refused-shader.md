# D-488: WebGL2 for the next start after the GPU refused a shader of the engine

Status: decided and built. The note and its rules are in `packages/engine/src/page/path-store.ts`.

Summary: The GPU may refuse a shader of the engine on a WebGPU path that the engine chose by itself. The engine then keeps a note in the page's storage. The next start of the sketch then draws with WebGL2. Where the browser quotes the driver's compiler, one failed start writes the note. Without that text it takes two failed starts in a row. The note ends with a new major version of the browser or a new build of the engine.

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

The first start still shows no picture, because a canvas that gave out a WebGPU context gives no WebGL2 context. The page gets E1404 with the compiler's reason, and it must show a message.

## Decision

The engine writes the note under these rules:

- The engine chose WebGPU by itself, and the device can draw with WebGL2.
- The pipeline draws with a shader of the engine.
- The browser quotes the text of the driver's compiler or linker. A text that names a full memory or a lost GPU does not count.
- Where the browser gives the reason `validation` without that text, the failed start leaves a suspicion. The next start tries WebGPU again. When it fails so too, the engine writes the note, which lasts one week. When it draws its first frame without such a failure, the suspicion goes.
- A refused shader of the engine replaces an earlier failure of another pipeline, so a failing material of the game does not hide it.
- The device is not lost. The engine waits a moment for a loss that comes late.
- The engine was not stopping, and the caller had not given up the start.
- The build is no development build, so an author who repairs a shader gets the next try on the same path.

The note holds the engine's version, the address of its core file, the browser's version and what WebGPU reports of the GPU. Another value of any of them removes it. A bundler and the CDN give each build of the core its own address, so the note ends with the next build. A site that keeps one address for every build relies on the week's end. The browser's version is the major one in Chrome, whose user agent holds no more. The page cannot read the GPU driver's version, so a new driver alone does not end the note. `engine.mode.webgpuRefusal` gives the reason, and the console names it at each start that the note moves.

Rejected:

- **A note after every pipeline that the driver refused twice (E1307).** A driver that gives no compiler text may have run out of memory. The frames go on without those objects, and the next start tries WebGPU again.
- **A note after one failure with the reason `validation`.** In Safari it would move healthy devices, and so would a site that mixes two builds for an hour. Newer versions of Chrome would never write it.
- **No note without the compiler's text.** Safari never gives that text, so a real refusal there would end every visit in a black canvas.
- **A note after a refused shader of the sketch.** The author must see that fault. The error names the pipeline. A lit material of the sketch holds the engine's lighting too, and the compiler's text gives a line of the translated shader only, so the engine cannot tell whose code failed. A scene with no lit material of the engine gets no note. The docs say how such a page changes the path itself.
- **A change of path within the same start.** It needs a new canvas, and the engine does not own the page's canvas.
- **A list of GPU models that get WebGL2.** The fault follows the driver and the browser's choice of its graphics library, so a list would age.
