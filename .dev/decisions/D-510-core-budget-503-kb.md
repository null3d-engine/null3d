# D-510: the core WebAssembly budgets after Brotli

Status: decided, the WebGL2 cores' budget raised to 528 KB and the WebGPU cores' to 535 KB at the end of the Creek and Island work, then to working figures of 550 KB and 560 KB, and those to 561 KB and 574 KB for the #935 and #946 work, then to 563 KB and 578 KB for the merged #931 techniques, the WebGL2 cores to 564 KB after the #944 clouds joined, to 566 KB and 579 KB for the stored clouds, and to 569 KB and 584 KB on the merged Skyway branch with the stored clouds. The WebGPU cores' budget was first raised to 510 KB by [D-499](D-499-every-preset-on-every-path.md#the-webgpu-cores-budget). Task: the island scene's memory limit and its ray stalls.

Summary: Each WebGL2 core WebAssembly file may take 569 KB after Brotli, 582,656 bytes, and each WebGPU core file 584 KB, 598,016 bytes. The owner first raised the budget from 500 KB to 503 KB in writing, and D-499 raised the WebGPU cores to 510 KB. With the island fix, the scene draws its whole camera route at 320 MB, and no ray stalls a frame. At the end of the Creek and Island work, the owner raised both budgets by the growth measured against main. The owner then raised both again, to working figures for the rendering features in progress.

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

## Growth with the lighting work

The lighting, cloud and motion work for the Creek and Island scenes takes the core files over 503 KB. `bun tools/build-wasm.ts --sizes-only` gives the figures below, on a Mac with an M5 Max, in KB after Brotli.

| Core | Main at 91b4d792f | The shared branch at 21d178445 | At 9fbc10ae3 | At 9fbc10ae3, with the savings below |
| --- | --- | --- | --- | --- |
| Several threads, WebGPU | 501.3 | 517.6 | 521.0 | 518.5 |
| One thread, WebGPU | 500.8 | 516.6 | 520.5 | 517.8 |
| Several threads, WebGL2 | 496.8 | 512.5 | 514.3 | 512.1 |
| One thread, WebGL2 | 495.9 | 511.7 | 513.1 | 510.6 |

Two later changes are measured each on its own, in KB after Brotli. Steps of a few hundred bytes are noise from the layout of the file.

| Core | Room for textures in frames of their own, 26cc09971 to 7fa81a607 | Objects that keep drawing while new shaders load, 5b8b210da to 53f372e02 |
| --- | --- | --- |
| Several threads, WebGPU | 4.0 | 0.9 to 1.2 |
| One thread, WebGPU | 3.7 | 0.9 to 1.2 |
| Several threads, WebGL2 | 3.3 | 3.0 to 4.2 |
| One thread, WebGL2 | 2.9 | 3.0 to 4.2 |

The next table shows which parts grew, in KB before compression. It compares another pair of commits than the first table: main at 810af0d1d and the shared branch at eb7f866c9. The sizes are those of the functions in a build that keeps their names. The parts listed are the largest, so they do not add up to the whole file: 4.5 KB of the WebGPU growth and 6.9 KB of the WebGL2 growth are in small parts that the table leaves out.

| Part | WebGPU | WebGL2 |
| --- | --- | --- |
| The function that records a frame's draws, with every pass built into it | 29.2 | 30.7 |
| Rust's own library, mostly the sort and the exact square root | 5.9 | 4.1 |
| The physical sky | 3.5 | 3.5 |
| The clouds' shadows | 2.9 | 2.9 |
| The frame graph | 1.8 | 1.8 |
| The frame's own work | 1.6 | 2.3 |
| The light under clouds | 0.8 | 0.8 |
| Temporal anti-aliasing | 0.6 | 0.6 |
| The motion pass | 0.5 | 0.5 |
| The whole file | 51.3 | 54.1 |

Two savings are in the code. The sort's times come from a release build on the same Mac, for one sort:

- The motion blur sorts the areas of a frame's views with a short insertion sort. A frame has at most 31 areas, one for each extra view. A sort of 3 mixed areas takes 18 to 19 ns, against 18 to 21 ns with the library's sort. 31 areas in reverse order take 1,004 ns, against 61 ns. So a frame with many extra views and motion blur spends up to about a microsecond more, and other frames spend the same time.
- Three distances use a plain square root. Two of them have sides of at most 1, so their squares cannot overflow. The third turns infinite where it would overflow, and the code already reads that as too far.

Two larger savings were weighed and not taken:

| Way | What it saves | What it costs |
| --- | --- | --- |
| Split the function that records the draws, so each pass is a function of its own | Under 1 KB for the passes that are easy to move. More needs a new design of the function | More calls in a function that runs in every frame, which may cost CPU time in every scene |
| Load the code of rare passes when a scene first asks for them | Up to the size of those passes: the clouds' shadows, the light under clouds and the physical sky take about 7 KB before compression | The first frame that asks waits for a download, and the core becomes more than one file |

One shared function for the draw lists' growth was tried. The compiler made the same bytes, so it saves nothing.

## Growth at the end of the Creek and Island work

The lighting, cloud, motion and terrain work for the Creek and Island scenes takes the core files past their budgets. The owner ruled that the core limits rise once at the end of the work, by the growth measured against main. The size check built main at de29dda02f and the branch at 02bbd90a61 with `bun tools/build-wasm.ts --check-size --base de29dda02f` on a Mac with an Apple GPU, with every shader built. Each figure is the file's exact byte count after Brotli at quality 11.

| Core | Main at de29dda02f | Branch at 02bbd90a61 | Growth | New budget | Room |
| --- | --- | --- | --- | --- | --- |
| Several threads, WebGPU | 517,314 | 542,140 | 24,826 | 535 KB, 547,840 | 5,700 |
| One thread, WebGPU | 516,551 | 541,355 | 24,804 | 535 KB, 547,840 | 6,485 |
| Several threads, WebGL2 | 508,881 | 533,355 | 24,474 | 528 KB, 540,672 | 7,317 |
| One thread, WebGL2 | 507,641 | 533,210 | 25,569 | 528 KB, 540,672 | 7,462 |

Each new limit is the old one plus the largest growth among the files that it governs, in whole KB. The WebGL2 limit rises from 503 KB (515,072 bytes) by 25,569 bytes (24.97 KB), which gives 527.97 KB: the constant is 528 KB (540,672 bytes). The WebGPU limit rises from 510 KB (522,240 bytes) by 24,826 bytes (24.24 KB), which gives 534.24 KB: the constant is 535 KB (547,840 bytes). The rule is the same for both thread modes of a GPU path, and the old limits already held about 5 to 7 KB of room over main's files. CI's Linux build reads about 1 KB larger than a local build of the same tree (D-499).

## Growth with the presets' fixed limits

The fixed limits of Low, Medium and High ([D-553](D-553-fixed-limits.md)) add code to every core. It drops and returns the levels of detail of meshes, sizes shadow maps and mesh buffers to a limit, and counts what each limit holds. `bun tools/build-wasm.ts --sizes-only` built the cores on a Linux computer with 4 cores and a short list of shader builds. Each figure is an exact byte count after Brotli at quality 11. The growth compares files without their custom sections, which only the shipped file keeps. The room counts the shipped file.

| Core | Main at fc8311ca8 | With the limits | Growth | Shipped file | Budget | Room |
| --- | --- | --- | --- | --- | --- | --- |
| Several threads, WebGPU | not measured | 548,878 | not measured | 548,955 | 537 KB, 549,888 | 933 |
| One thread, WebGPU | 541,609 | 547,670 | 6,061 | 547,839 | 537 KB, 549,888 | 2,049 |
| Several threads, WebGL2 | not measured | 539,877 | not measured | 539,444 | 528 KB, 540,672 | 1,228 |
| One thread, WebGL2 | 531,810 | 538,855 | 7,045 | 539,148 | 528 KB, 540,672 | 1,524 |

The first shape of the code took 550,417 bytes on WebGPU and 541,363 on WebGL2 with one thread, without custom sections. Two ways made each more than 2,000 bytes smaller: less logic for the drops, and a build for size of the functions that run only at a change. The WebGL2 cores then fit their budget. The shipped threaded WebGPU core stays 1,115 bytes over 535 KB. 536 KB is 91 bytes too small for it, so the budget is the next whole KB.

The code cannot load on its first use. The limits hold from the first mesh of a scene, and the core is one file.

## Functions with one caller move into it

wasm-opt moves each function with a single caller into that caller by default, however large it is. The long functions that result compress badly. The option `--one-caller-inline-max-function-size` sets the largest size that still moves. A limit makes each core about 7 to 12 KB smaller, but the engine's own work on the processor then takes longer on most pages of the speed comparison. So the cores keep plain `-O3`.

One compile of the threaded cores at `5fc684edfa`, on a Linux computer with 4 cores, went through wasm-opt 132 with each set of options. Each figure is the file's exact byte count after Brotli at quality 11.

| Options of wasm-opt | WebGL2 | WebGPU |
| --- | --- | --- |
| `-O3`, as shipped | 581,951 | 595,135 |
| `-O3` and a limit of 0 | 570,385 | 583,813 |
| `-O3` and a limit of 15 | 570,682 | 584,339 |
| `-O3` and a limit of 50 | 570,647 | 584,474 |
| `-O3` and a limit of 100 | 571,096 | 585,320 |
| `-O3` and a limit of 200 | 572,879 | 587,295 |
| `-O3` and a limit of 400 | 575,201 | not measured |
| `-Os` and a limit of 0 | 571,641 | not measured |
| `-Os` | 581,505 | not measured |
| `-Oz` | 582,852 | not measured |
| `-O3` twice | 580,811 | not measured |
| `-O3`, then `-Os` | 581,447 | not measured |
| `-O3` and `--merge-similar-functions` | 581,856 | not measured |
| `-O3` and `--reorder-functions` | 582,384 | not measured |
| `-O3` and `--gufa` | 582,946 | not measured |

The Benchmarks workflow compared three of the limits with main at `5fc684edfa`, on GitHub's Macs (Apple M1, virtual, 3 cores) in Chrome 156. Each page ran 10 times in each build. The figures are the median change of the engine's own work over the nine pages of each GPU path. The first row compares two commits with the same engine code, so it shows the noise.

| Comparison | Measured seconds of a run | WebGL2 | WebGPU | CI run |
| --- | --- | --- | --- | --- |
| The same engine code | 5 | 0.0% | +1.1% | 53244056144 |
| A limit of 0 | 5 | +7.2% | +6.3% | 53240890091 |
| A limit of 100 | 5 | +0.3% | +7.6% | 53244273190 |
| A limit of 100 | 15 | +3.1% | +5.8% | 53247213358 |
| A limit of 400 | 5 | +6.8% | +2.3% | 53247203822 |

The median change is at most about 0.05 ms in a frame. The comparison failed on two pages with a limit of 0 and on one page with a limit of 100 and the longer runs. No phone was measured. The smaller file saves a part of one download, and the slower code costs time in every frame, so the owner chose the speed.

## Look

No look changes. This is a download-size gate, and the same bytes draw the same picture.

## Decision

The budget is 569 KB after Brotli for each WebGL2 core file and 584 KB for each WebGPU core file. The owner's words: "Don't worry about staying under limits, just raise the limits for now." Two pieces of work in progress passed the former figures. The clouds drawn in turns measured 548,502 bytes on WebGPU, 662 over. The joined rendering features measured 542.8 KB on WebGPU and 530.2 KB on WebGL2. So the owner set working figures of 550 KB and 560 KB, which left room for both.

The limits on memory passed those figures. With them, the joined work measured 577,524 bytes on WebGPU and 566,029 on WebGL2 with threads. The shadow and mirror repairs brought that to 579,626 and 567,637 bytes. Each time, each budget went up to the next whole KB, as the owner allowed for download sizes. When the rendering features have landed, the owner sets each figure again from the measured sizes.

Capsule shadows add code to every core. Main at 15e32492 measured 579,656 bytes after Brotli on the threaded WebGPU core and 567,635 on the threaded WebGL2 core, and 578,748 and 567,234 on the single-threaded ones. Capsule shadows bring the threaded WebGPU core to 582,443 bytes (+2,787), the single-threaded WebGPU core to 580,936 (+2,188), the threaded WebGL2 core to 569,727 (+2,092) and the single-threaded WebGL2 core to 568,477 (+1,243). Each budget rises by the largest growth among the files it governs to the next whole KB: WebGPU from 567 KB to 570 KB (583,680 bytes), and WebGL2 from 555 KB to 558 KB (571,392 bytes).

The owner's written permission in the coordinator's brief allows engine limits and download budgets to be raised where needed. The raise covers capsule shadows alone and takes no trim. A build for size of the capsule functions saved 730 bytes on the threaded WebGPU core and grew the threaded WebGL2 core by 505 bytes, so it was reverted.

Negative-scale objects also add code to every core. Against main at 15e32492, the threaded WebGPU core grew by 2,392 bytes, the single-threaded WebGPU core by 1,979, the threaded WebGL2 core by 2,441 and the single-threaded WebGL2 core by 2,136. The shipped files measure 582,048 and 580,727 bytes after Brotli on WebGPU, and 570,076 and 569,370 on WebGL2. Those figures were measured on the branch alone, against main at 15e32492.

After capsule shadows and negative-scale objects both landed, the merged tree measured against main at `492cdbb320`. The figures come from CI run 52889071153, attempt 2, at commit `49ac34850f`.

The threaded WebGPU core went from 582,181 to 584,252 bytes (+2,071). The single-threaded one went from 581,207 to 583,369 (+2,162). The threaded WebGL2 core went from 569,261 to 571,344 (+2,083), and the single-threaded one from 568,887 to 571,180 (+2,293). On that CI build the WebGPU budget of 570 KB (583,680 bytes) failed by 572 bytes. The WebGL2 budget of 558 KB (571,392 bytes) held, by 48 bytes on the threaded core.

Grass backlight then merged, at commit `2234fc2ab1` from main `636dc6c9bd`. CI run 52901313068 at that commit measured 584,252 and 583,369 bytes on WebGPU, and 571,344 and 571,180 on WebGL2, with and without threads. Those fit 571 KB and 558 KB on CI's Linux build.

On a MacBook Pro M3 Max, `bun run build` at `2234fc2ab1` measured 584,643 and 583,503 bytes on WebGPU, with and without threads, and 571,800 and 570,290 on WebGL2. Main at `636dc6c9bd` on the same computer measured 582,443, 580,936, 569,727 and 568,477 bytes, from its cached base files with `brotli -q 11`. The growth against main is +2,200 and +2,073 bytes on the threaded WebGPU and WebGL2 cores, and +2,567 and +1,813 on the single-threaded ones. Threaded cores of a MacBook Pro M3 Max run 391 to 456 bytes larger than CI's Linux ones.

So 571 KB (584,704 bytes) left only 61 bytes on a MacBook Pro M3 Max's threaded WebGPU core, inside the 64-byte machine margin. And 558 KB (571,392 bytes) failed by 408 bytes on its threaded WebGL2 core. Both budgets rise: WebGPU from 571 KB to 572 KB (585,728 bytes), and WebGL2 from 558 KB to 559 KB (572,416 bytes). The coordinator's brief allows engine limits and download-size budgets to be raised where needed.

After #953 and the heat shimmer merged, main is `4e9f47f8b2`. `bun run build` on a MacBook Pro M3 Max at the merged commit `fd41400037` measured 586,031 and 584,514 bytes on WebGPU, with and without threads, and 573,320 and 572,767 on WebGL2. Main at `4e9f47f8b2` on the same computer, from its cached baseline files measured with `brotli -q 11`, measured 583,473 and 582,521 bytes on WebGPU and 571,212 and 570,246 on WebGL2. So the growth is +2,558 and +1,993 bytes on the threaded and single-threaded WebGPU cores, and +2,108 and +2,521 on the WebGL2 cores. The CI figures for the merged tree come from the run at the landing tip `05b9f9f27b`. Before those merges, CI run 52927769196 at commit `a57a702c1a` (main `4f22d03a4a`) measured 585,850 and 584,832 bytes on WebGPU, and 573,201 and 572,901 on WebGL2. Those CI figures and the figures from a MacBook Pro M3 Max sit close: its threaded cores are larger by a few hundred bytes.

Both budgets rise again to cover those threaded cores with margin: WebGPU from 572 KB to 574 KB (587,776 bytes), and WebGL2 from 559 KB to 561 KB (574,464 bytes). That leaves 1,745 bytes on a MacBook Pro M3 Max's threaded WebGPU core and 1,144 on its threaded WebGL2 core, well above the 64-byte machine margin.

At the end of the Creek and Island work the budget was 528 KB after Brotli for each WebGL2 core WebAssembly file and 535 KB for each WebGPU core file, as measured above. Before that raise, the budget was 503 KB after Brotli for each core WebAssembly file. The owner's written instruction settles it. A 2 KB raise would leave 812 bytes, about two small changes' noise. Two other ways were not taken:

- Drop the look ahead and build the trees in the frame. This leaves stalls of 15 to 29 ms on the island route.
- Build the trees for the meshes within a sphere round the ray. This is about 1 KB smaller, but it reaches too short a way ahead, and frame 2,675 still stalls.

The joined #931 techniques then add code to every core beside main's #946, #935, #953, #955 and #954. `bun run build` on a MacBook Pro M3 Max measured 591,113 bytes after Brotli on the threaded WebGPU core, 590,114 on the single-threaded one, 576,011 on the threaded WebGL2 core and 575,526 on the single-threaded one. The budgets of 574 KB (587,776 bytes) and 561 KB (574,464 bytes) failed by 3,337 and 1,547 bytes. Both rise by the largest growth among the files each governs to the next whole KB: WebGPU from 574 KB to 578 KB (591,872 bytes), and WebGL2 from 561 KB to 563 KB (576,512 bytes). That leaves 759 bytes on the threaded WebGPU core and 501 on the threaded WebGL2 core, well above the 64-byte machine margin. The page start download fits its budget unchanged: 277.8 KB of 300 KB after Brotli in the largest thread mode.

After #944 (the heaped clouds) joined on `7a24e76664`, `bun run build` measured 590,131 bytes after Brotli on the threaded WebGPU core, 589,603 on the single-threaded one, 576,732 on the threaded WebGL2 core and 576,686 on the single-threaded one. Against the figures recorded at 4781e27757 (576,011 and 575,526 bytes; 0463c79c74, which changed only Rust control flow and generated constants, was not built on its own), the #944 merge added 721 bytes on the threaded WebGL2 core and 1,160 on the single-threaded one. The WebGL2 budget of 563 KB (576,512 bytes) failed by 220 and 174 bytes; the WebGPU budget of 578 KB (591,872 bytes) still held, leaving 1,741 bytes. The WebGL2 budget rises by the largest growth to the next whole KB, from 563 KB to 564 KB (577,536 bytes), leaving 804 bytes on the threaded core and 850 on the single-threaded one. The WebGPU budget stays at 578 KB. The page start download is unchanged at 277.8 KB of 300 KB after Brotli. With #956, #957 and the light-reference and late-code joins in the merged tree, the build measured 590,539 and 590,115 bytes on WebGPU and 576,995 and 576,015 on WebGL2, leaving 541 and 1,521 bytes on the WebGL2 budget and 1,333 and 1,757 on the WebGPU budget.

## Growth with the Skyway branch's particles and HDR output

The Skyway branch adds the lit particles, joined strips and the lights that particles carry to the Rust core, beside the HDR output path, its readback and its half-float conversion. Merged with main at `d5749b24aa`, `bun run build` at `8b507a76c9` on a MacBook Pro M3 Max (36 GB, load average 10.0 to 7.9 during the build) measured each core from one full build:

| Core | Measured, bytes | Budget | Room |
| --- | --- | --- | --- |
| Several threads, WebGPU | 594,247 | 581 KB, 594,944 | 697 |
| One thread, WebGPU | 593,602 | 581 KB, 594,944 | 1,342 |
| Several threads, WebGL2 | 580,613 | 568 KB, 581,632 | 1,019 |
| One thread, WebGL2 | 579,712 | 568 KB, 581,632 | 1,920 |

Each budget is the smallest whole KB over the largest measured figure of its path. WebGPU goes from 578 KB to 581 KB, since 594,247 bytes is 580.32 KB. WebGL2 goes from 564 KB to 568 KB, since 580,613 bytes is 567.005 KB and so 5 bytes over 567 KB. The owner's rule of 29 December allows engine limits to be raised where needed, once measured. The raise makes room for the Skyway branch's lit particles, joined strips, particle lights and HDR output in the core. A scene that uses none of them draws as before, and the lit particles' and strips' shaders load on their first use. The page start download stays at 274.4 KB after Brotli in its largest thread mode, within 300 KB.

The stored clouds ([D-586](D-586-stored-clouds.md)) then add 0.8 to 2.4 KB to each core, measured on main at `f17592ad` before #961. On the merged tree, a Linux build measures 592,021 and 591,328 bytes on WebGPU, with and without threads, and 578,481 and 577,149 on WebGL2. The budgets of 578 KB and 564 KB failed by 149 and 945 bytes. WebGPU rises to 579 KB (592,896 bytes), which leaves 875 bytes. WebGL2 rises to 566 KB (579,584 bytes), which leaves 1,103, since 565 KB would leave 79, close to the 64-byte machine margin. The cores of a MacBook Pro M3 Max ran 391 to 456 bytes larger than those of a Linux build. The owner asked for the stored clouds and told the agent that builds them to go on without waiting for approval. One compare for all the clouds' values in place of one for each saved about 200 bytes and stays. Two more trims, a compare of whole blocks by their bytes and one shared loop for the sky maps' compares, moved bytes from one core to another and were not kept.

With the stored clouds and the Skyway branch's particles and HDR output on the merged tree, main at `1d59825e7f`, `bun run build` on a MacBook Pro M3 Max (36 GB) measured each core from one full build:

| Core | Measured, bytes | Budget | Room |
| --- | --- | --- | --- |
| Several threads, WebGPU | 597,329 | 584 KB, 598,016 | 687 |
| One thread, WebGPU | 595,841 | 584 KB, 598,016 | 2,175 |
| Several threads, WebGL2 | 581,934 | 569 KB, 582,656 | 722 |
| One thread, WebGL2 | 581,528 | 569 KB, 582,656 | 1,128 |

Each budget is the smallest whole KB over the largest measured figure of its path. WebGPU goes from 579 KB to 584 KB, since 597,329 bytes is 583.33 KB. WebGL2 goes from 566 KB to 569 KB, since 581,934 bytes is 568.29 KB. The owner's rule of 29 December allows engine limits to be raised where needed, once measured. The raise makes room for both the stored clouds ([D-586](D-586-stored-clouds.md)) and the Skyway branch's lit particles, joined strips, particle lights and HDR output in the core. The page start download stays at 274.6 KB after Brotli in its largest thread mode, within 300 KB.

## Consequences

The build's budget constants and its messages read 569 KB on WebGL2 and 584 KB on WebGPU. So do the README's download-size line, the benchmark gate's wording, the release checklist and AGENTS.md's budget line. The size-growth rule against main's build is unchanged.
