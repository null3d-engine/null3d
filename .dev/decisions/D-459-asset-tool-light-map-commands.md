# D-459: The asset tool's light-map commands

Status: decided and built. `assets lightmap-report`, `assets lightmap-diff` and the light maps'
share of `assets budget` are in the command-line tool. They share the reader, figures and memory
module that the engine's loader uses. Task: none.

Summary: The tool reads a light map through the same modules as the engine's loader, and it
refuses what the page refuses. The report command samples a map as the GPU does, names near-black
and non-finite texels, and names the holes that a mesh samples. The diff command compares two
bakes in steps of the sRGB curve at the larger of their scales. The budget command takes each
map's bytes from the shared memory figure that W1445 reads.

## Question

A venue's re-bakes and black props need review without a renderer. The review asks which map
texels a mesh samples dark, and which holes it samples. It also asks what a re-bake changed, and
what a load costs. The tool could not import the engine's TypeScript reader, and a second reader
would answer differently from the page.

## Rule

- One code. A fault, a count, a level and a memory figure that the page and the tool both give
  come from `@null3d/engine/light-map-stats`. That module is plain JavaScript, and it imports only
  its own folder.
- The tool refuses a file that the engine refuses, with the engine's reason. A test runs each
  refusal through both readers.
- A radiance sample is the texel under a place in texels, so a center reads its own texel alone.
  A center on a shared edge counts once, by the GPU's top-left rule.
- A texel is near-black when its largest channel, in linear light after the file's scale, is below
  the line. The line is midway between the decodes of sRGB bytes 7 and 8.
- A texel with a channel that is not finite does not compare in a diff. Each map's count is given,
  and `lightmap-report` fails the map for it.
- The diff's steps are steps of the curve at the larger of the two maps' scales. So one byte of
  the coarser map is one step at every scale.
- A light map's bytes come from `lightMapMemory`, the figure that W1445 reads.
- A page name is read as an address from the metadata's address, as a download reads it. An
  inline `data:` page and a page that another site serves follow that rule.

## Data

| Measure | Figure | How it was measured |
| --- | --- | --- |
| Padded levels, the engine's reader before and after the move to the shared module | 0 of 400 maps differ; 1,095,519 level bytes compared | A probe over random maps of both encodings, with and without a direction, at padding 0, 1, 2, 8 and 30 |
| Metadata, the engine's reader and the tool's | 0 differences in accept or refuse, and in the message, over 4,000 mutated files | A probe that changed one to three members of each file to 27 kinds of value, and cut 3% short |
| The near-black count, 4,096-texel maps | A development load's W1440 step: rgb8 23 ms, rgba16float 17 ms; a report's count: half float 50 ms | A queue run of the loader's check before and after the count moved to a per-encoding table |
| The hole list, a 4,096-texel page | The count alone 123 ms, the list 325 ms | A probe of the one walk that W1440 and the report share |
| A diff of two 4,096 x 4,096 maps with 2,048 x 2,048 directions | rgb8 8.3 s; rgba16float 18.9 s; peak memory 1.1 GB | A queue run of the command |
| The four light-map browser specs | 13 of 13 pass | The inspector, direction, padding and swap pages on the branch's own port |
| The engine JavaScript after Brotli | reader 5,565 bytes; the two checks files 2,960 and 2,986, both new; assets 8,554; the start 241,263 of 262,144 | `bun run build:check-size` against main e9846813 |

The near-black costs come from the load's own check. The diff times come from the command. No
figure is compared with one that another method measured.

## Look

The commands print text for a terminal, so there is no picture to choose between. The diff names
a darker page with a negative mean, which reads without a renderer.

## Decision

One shared module, and three commands:

- `assets lightmap-report` prints the load's figures and samples a map at each node of each model.
  It exits 1 on a refusal, a W1441 or W1442 fault, a non-finite radiance texel, or a model that
  cannot be read. It also fails a mesh without the requested set, and a node over `--threshold`.
  A run in which no node reads the map while the models name other indexes fails too.
- `assets lightmap-diff` compares two maps as the engine draws them, on the old map's grid. It
  exits 1 only when a map cannot be read.
- `assets budget` counts each map's GPU and engine bytes in the scene's totals. It also gives the
  light maps' totals and the heap that each load makes. Its figures assume a production load
  without a report, at the default padding. It cannot know the core's floor, its reserve or its
  other use.

Rejected: a second reader in the tool. It would refuse files that a page loads, and print
different counts for one map.

Rejected: the diff's steps at scale 1 for both maps. Below scale 1 a byte change is then a
fraction of a step, and it is missed. Above it, a re-encode between encodings counts a change that
is only rounding.

Rejected: a per-page threshold in the diff. The two maps' sizes and scales differ, so one map's
byte is not the other's step.

## Consequences

The engine's public light-map modules gain `payloadAddress`, `readLightMap`, the padded-level
reader, the diff functions, the near-black compare and the non-finite count. The quality-presets
module shares the phone texture cap, and the budget's texture warnings read it. The command
reference, the baked-light guide, the develop skill and the two API snapshots name the commands,
the options and the new figures.
