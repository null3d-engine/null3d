# D-510: the core WebAssembly budget is 503 KB after Brotli

Status: decided, and the WebGPU cores' budget raised to 510 KB by [D-499](D-499-every-preset-on-every-path.md#the-webgpu-cores-budget). Task: the island scene's memory limit and its ray stalls.

Summary: Each core WebAssembly file may take 503 KB after Brotli, 515,072 bytes. The owner raised the budget from 500 KB in writing. With the island fix, the scene draws its whole camera route at 320 MB, and no ray stalls a frame. That fix puts the threaded WebGPU core 1,236 bytes over the old limit.

## Question

The island fix builds each mesh's ray tree on a job worker, ahead of the camera's ray, so that no frame builds one. Its code puts the WebGPU cores over 500 KB. Should the fix drop that work, or may the budget rise so the fix can land whole?

## Rule

Only the owner raises a budget, in writing (AGENTS.md, "Budgets"). A raise names the measured figures it answers. It also names the work it makes room for.

## Data

| Core | Main at bbc067294 | The fix | Over 500 KB | Under 503 KB | Device and browser |
| --- | --- | --- | --- | --- | --- |
| Several threads, WebGPU | 501,692 | 513,236 | 1,236 | 1,836 | A Mac, `bun tools/build-wasm.ts` |
| One thread, WebGPU | 500,661 | 512,499 | 499 | 2,573 | A Mac, `bun tools/build-wasm.ts` |
| Several threads, WebGL2 | 495,758 | 508,564 | none | 6,508 | A Mac, `bun tools/build-wasm.ts` |
| One thread, WebGL2 | 495,173 | 508,552 | none | 6,520 | A Mac, `bun tools/build-wasm.ts` |

| Shape of the fix, threaded WebGPU core | Bytes |
| --- | --- |
| Build the trees for meshes within a sphere round the ray | 512,095 to 512,182 |
| A longer ray, from a copy of each mesh's stored positions | 513,101 |
| The same, with one shared copy for all meshes of a look ahead | 513,517 |
| The same, with a single plain byte copy for every position format | 513,301 |
| The same, with one copy of the raycast and of the copied triangle's read | 513,236 |
| The same, with a tree build that reads every mesh through the trait | 513,745 |

How the data was produced: `bun tools/build-wasm.ts` built each shape in the branch's worktree, the last at de2dc3fdf. Each figure is the file's exact byte count at Brotli quality 11, as the build's size report counts it.

Main's figures come from the GPU check's prepared build of bbc067294. Each shape passed the same Rust tests and clippy. Small changes move the figure by about 350 bytes in either direction.

## Look

No look changes. This is a download-size gate, and the same bytes draw the same picture.

## Decision

The budget is 503 KB after Brotli for each core WebAssembly file. The owner's written instruction settles it. A 2 KB raise would leave 812 bytes, about two small changes' noise. Two other ways were not taken:

- Drop the look ahead and build the trees in the frame. This leaves stalls of 15 to 29 ms on the island route.
- Build the trees for the meshes within a sphere round the ray. This is about 1 KB smaller, but it reaches too short a way ahead, and frame 2,675 still stalls.

## Consequences

The build's budget constant and its messages read 503 KB. So do the README's download-size line, the benchmark gate's wording, the release checklist and AGENTS.md's budget line. The size-growth rule against main's build is unchanged.
