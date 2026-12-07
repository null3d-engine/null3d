# D-452: The optimizer keeps light UVs; UV and gutter audits

Status: decided. The optimizer keeps a set of texture coordinates as floats where 16-bit steps
would collapse a triangle, and its option `--check-light-uvs` measures one set. The command
`assets uv-audit` measures a model's set mesh by mesh, and `assets texture-audit` names the UV
islands of each texture that black between them would give dark seams. Task: none.

Summary: The quantize step collapsed 5,816 of 23,328 light map triangles of a venue-like model at
16 texels a meter, and 11,692 at 8. Keeping the floats of such a set leaves none collapsed, for
28,072 more bytes on a 78,648-byte file. Of 70 sample models, two change: Knight grows by 12,312
bytes, and ToyCar keeps one more set as floats. The texture audit names the islands beside black
in a test chair's atlas, and none once the padding fills that space.

## Question

A bake lays a light map's charts out at its texel density. A thin cable then takes a chart one
texel wide, whose columns are narrower than one 16-bit step of `assets optimize`. Which step of the
optimizer collapses such a chart, and how does the optimizer keep it? How does an author check a
model's light map coordinates before a bake and after the optimizer?

A color atlas that packs its islands close, with black between them, shows dark seams. Texture
filtering and mip levels blend the black into each island's edge. The captain's chairs of a game
drew such seams until the texture padding filled that space.

How does an author find the islands at risk before a frame shows a seam? The answer must hold for
a source model and an optimized one, and say how much the padding would cover.

## Rule

- A light map triangle that has area in the input has area in the output, by the engine's test
  ([D-447](D-447-light-map-padding-and-uv-check.md)). That test calls a triangle collapsed when
  the cross product of two edges is at most 1e-5 of its longest edge, squared.
- No corner of a light map set moves by more than one 16-bit step, 1/65,535.
- The step that would collapse a triangle keeps it. No repair pass runs after the steps.
- A model whose sets lose nothing writes the bytes it wrote before.
- The check adds nothing to the output, and the audit costs about one pass over the triangles.
- The optimizer cannot know which set a light map reads. A material's light map reads set 0
  unless its texture names another, and bakes usually write set 1. A rule for one set holds for
  both.
- The texture audit finds the islands that the padding finds, with the padding's own code. It
  reads the triangles of every slot that reads a texture, through the slot's set, transform and
  wrap modes. It uses the padding's island and fill masks, its black rule for lossless and lossy
  files, and the fill itself.
- The output of `assets optimize` and `assets pad` has no island at risk, for every codec and
  ring. An atlas with black beside its islands has each such island at risk, in PNG, JPEG, ETC1S
  and UASTC. Black beside a dark island is no seam, and is not at risk.
- The audit's cost grows with the texels, not with the pairs of islands.
- The padding reads each texture's triangles before simplification, so a model optimized alone
  pads as it does in a run.
- The output stores most sets rounded to 16 bits. A texel is then an island texel only when the
  triangles cover its center both at the source's values and at the rounded ones. Rounding can
  move an edge across a texel's center either way. A dark texel that it moves takes the island's
  colors first, like any dark texel that a triangle touches without covering its center.
- The read decides which sets round before simplification, and the quantize step decides again
  after it. With `--simplify 0.5`, one set of Knight and one of SheenChair differ. Two meshes that
  share one position stream differ too, and none of 279 sample models has them. Such a set's
  island edges can lie up to half a 16-bit step from the stored ones.
- The padding is one fill in a fixed order. First, the dark texels that a triangle touches, but
  whose centers it does not cover, take the covered texels' colors. Then the space between islands
  fills from both.
- A fill of its own output changes no texel. On the reviewer's 10 real models, a second
  `assets pad` keeps the bytes of every image.
- Every command that reads a model without rewriting it reads every model that `assets pad`
  reads. A file that requires `KHR_meshopt_compression` gives the same result as its copy under
  `EXT_meshopt_compression`.

## Data

The venue-like model is a wall of 40 cells, 6 cables 2 cm across and 3 m long, 6 bolts and a pipe:
23,328 triangles. Its `TEXCOORD_1` packs each part into one atlas of a 4,096 map at a fixed
texel density. The counts are triangles whose `TEXCOORD_1` has no area by the engine's test, after
each step of `optimizeModel`, of 23,328.

| Texel density | Input | Merged | Reordered | Quantized, base | Written, base | Written, branch |
| --- | --- | --- | --- | --- | --- | --- |
| 32 a meter | 0 | 0 | 0 | 0 | 0 | 0 |
| 24 a meter | 0 | 0 | 0 | 0 | 0 | 0 |
| 16 a meter | 0 | 0 | 0 | 5,816 | 5,816 | 0 |
| 8 a meter | 0 | 0 | 0 | 11,692 | 11,692 | 0 |

At 16 texels a meter each cable loses 960 of its 2,880 triangles, and each bolt 8 to 12 of 48. At
8, each cable loses 1,920. The level planning step and the meshopt write add none: meshopt's
`QUANTIZE` method stores the integers losslessly. With `--simplify 0.5` at 16 texels a meter, the
branch writes 11,676 triangles and none collapsed.

| Model | Base file | Branch file | Sets kept as floats on the branch |
| --- | --- | --- | --- |
| Venue, 16 texels a meter | 78,648 bytes | 106,720 bytes | `TEXCOORD_1` of the 6 cables and 6 bolts; the wall and pipe keep 16 bits |
| Venue, 8 texels a meter | 74,508 bytes | 105,992 bytes | The same |
| Knight | 2,409,872 bytes | 2,422,184 bytes | `TEXCOORD_0` of 9 of its 14 triangle lists |
| ToyCar | Not written | Not written | `TEXCOORD_0` of one more triangle list |

ToyCar's file holds a PNG that the tool's PNG reader misread when this table was made, so neither
tool wrote it. The reader now inflates the image data itself, as "Reading PNG files" says. The
quantize count comes from the survey below.

A survey of 70 sample models counts collapsed triangles after merging and after quantizing. On
the base, quantizing collapses 37 more set 0 triangles. Knight gains 31 (914 to 945 of 6,652), and
ToyCar 6 (0 to 6 of 108,936).

The base collapses no set 1 triangle in any model. On the branch, no model gains a collapsed
triangle, and the other 68 keep the forms they had.

| `assets uv-audit` on | Triangles | Overlapping | Audit time | Without the crossing search |
| --- | --- | --- | --- | --- |
| A grid of one chart | 1,002,528 | 0 | 1,176 to 1,457 ms | 930 to 962 ms |
| 100,000 quads, each mapped to the whole square | 200,000 | 200,000 | 44 to 54 ms | 45 to 48 ms |
| A fan of slivers around one vertex | 50,000 | 0 | 449 to 489 ms | 303 to 348 ms |
| The venue, 16 texels a meter | 23,328 | 0 | 29 to 44 ms | 27 to 30 ms |
| A pile of triangles with one corner at one point | 100,000 | 100,000 | 1,428 to 1,543 ms | 1,312 to 1,465 ms |
| A star of slivers that cross at its middle | 25,000 | 25,000 | 125 to 155 ms | 177 to 193 ms, 0 found |
| A grid in a square 0.05 wide, and one far triangle | 50,563 | 0 | 137 to 181 ms | 70 to 86 ms |
| The same grid in a square 0.0004 wide | 50,563 | 0 | 21 to 22 ms | 24 to 30 ms |

The last column is the audit before it tested crossings, which counts the same overlaps in every
model but the star. A first build, whose search was a grid alone, took 20.6 to 29.3 s on the pile.
Each cell listed the triangles that reach it, and each corner was tested against every triangle in
its cell. The pile puts 100,000 corners in one cell of a grid that its large triangles keep coarse.

The triangles of the smaller square grid are too thin to hold a point by one step, so neither
search reads them. The far triangle stretches the bounds, so the first grid puts the chart in a
few cells, which halve.

With `--check-light-uvs=error`, the optimizer takes 1.2 to 1.4 s on the million-triangle grid.
Without it, the run takes 1.4 to 1.5 s, in two runs each. The two files match byte for byte.

How the data was produced: an Apple M3 Max with 14 cores and 36 GB, and Bun 1.4.4. The runs took
the CPU lane of the machine's job queue, beside other builds and tests (load 26 to 42).

Scripts that call the tool's own steps give the step counts. They ran at the branch's commit and
at the base commit e98468131. The file sizes come from `assets optimize` of each commit, with
four encoding jobs.

The survey reads the sample set pinned at 83a7462: its `.glb` files less Kenney's city kit, 70 in
all. Each audit time is the least of three runs after the model is read. A range gives two such
figures, run in turns with the other build.

The mesh reader moved code out of the impostor bake and the texture padding. Six fixtures cover
lists, strips, fans, points and lines, a mirroring node, a texture transform that names another
set, and instanced copies. For all six, the padding command writes the same bytes at the base and
on the branch.

The bake writes the same bytes for triangle lists under a mirroring node. It differs for strips
and fans, the texture transform and instanced copies, which it now draws. It also leaves out the
nodes that `KHR_node_visibility` hides, as the engine does.

The reader decodes packed integers at full precision and rounds once, as the bake did before. On
the optimized card tree of the page tests, the bake reads the same 2,432 values as at the base.

The texture audit's test chair is a 64 x 64 atlas of four islands. The seat and the back lie 2
texels apart, and the arm lies 10 texels below the seat. The leg's author painted its color 15
texels out by hand, and pure black fills the rest. The test counts the PNG figures by hand; the
others come from the same chair after each command.

| Chair | Islands at risk | Covered now | Covered after padding | Pure black between islands | Near black |
| --- | --- | --- | --- | --- | --- |
| PNG | seat, back, arm | 3,035 texels | 3,732 texels | 52.698% | 52.698% |
| JPEG at quality 95 | seat, back, arm | 3,035 | 3,732 | 39.568% | 52.698% |
| `optimize --texture-padding 0`, ETC1S | seat, back, arm | 3,061 | 3,758 | 52.698% | 52.698% |
| `optimize --texture-padding 0`, UASTC | seat, back, arm | 3,061 | 3,758 | 50.600% | 52.698% |
| `optimize`, ETC1S or UASTC, ring 8 | none | 3,796 | 3,796 | 0% | 0% |
| `optimize --texture-padding 1` or `2` | none | 3,796 | 3,796 | 0% | 0% |
| `assets pad`, PNG or JPEG | none | 3,732 | 3,732 | 0% | 0% |

In every run the leg's nearest black lies 16 texels out, which mip level 4 reads first. The
optimizer stores the coordinates as 16-bit integers, so its triangles touch 26 more texels of the
leg's paint, which the fill copies outward too. The JPEG and UASTC encodes lift part of the black
off 0, and a rule of exact zeros would miss it. Each stays at most 32 of 255, which the lossy rule
counts.

| `assets texture-audit` on | Islands | Audit time | Peak memory | `assets pad` time |
| --- | --- | --- | --- | --- |
| A 2,048 PNG atlas of squares 28 texels wide, 4 apart | 4,096 | 1.12 to 1.22 s | 0.38 GB | 1.19 to 1.28 s |
| A 4,096 PNG atlas of squares 60 texels wide, 4 apart | 4,096 | 3.96 to 4.76 s | 0.96 GB | 2.87 to 3.17 s |

How the texture audit's data was produced: the chair is the fixture of `texture-audit.test.ts`,
which counts the PNG's figures by hand. A scratch script ran each command on it and read the JSON
reports. Another wrote the two atlases, each island a square of its own color with black between.

The times are whole runs of each command on Node 24.22, three each, on the machine above. They ran
in the CPU lane of its job queue, at a load of 14 to 17.

## Look

A collapsed light map triangle reads the texels of one line, which drew black spots in D-447's
venue. A kept set draws each triangle with the light that the bake gave it. No picture was drawn
for this record: the figures above are the triangles' areas, which decide the look.

## Decision

The quantize step keeps a set of texture coordinates as floats when 16-bit rounding would collapse
a triangle that has area as floats. The choice holds for every mesh of a volume group. It
tests every set, since a light map may read either.

The test skips a triangle that names one vertex twice, as the engine's test does. It compares the
rounded integers, so it does not depend on a chart's size. A set that rounds without loss keeps 16
bits, so the wall and the pipe of the venue stay small.

Options rejected:

- Quantize, then repair: move a collapsed triangle's corners by a step. It moves corners that the
  bake placed, can fold a neighbor, and needs a repair pass after the step that broke the triangle.
- Keep every `TEXCOORD_1` as floats. The optimizer cannot tell a light map set by its number, and
  sets that round without loss would pay 4 more bytes a vertex.
- A finer integer form. `KHR_mesh_quantization` stores texture coordinates in 8 or 16 bits or as
  floats. A range of its own for each mesh needs a texture transform, which a light map does not
  read.

The light UV check follows each vertex through the steps that renumber vertices. Before the mesh
steps, it gives each base primitive a float copy of the set's input values. The copy is an
attribute of its own, which every reorder moves with the other streams. After the last renumbering
of the base vertices, the check compares the set with the copy, vertex by vertex, and takes the
copy away.

Matching vertices by place instead would fail where two vertices share a place, at every chart
seam. The check leaves out levels of detail, whose triangles the simplifier joins, and says so.

For each mesh, the audit counts the triangles outside 0 to 1 and the triangles without area. It
also counts the triangles that overlap another triangle of the mesh by more than one 16-bit step.
A corner or a middle of one lies inside the other, or the two cross. A test of every pair of
triangles was rejected for its cost, as D-447 rejected an overlap test at load.

The audit and the check test area on the values as the file stores them, as the engine does.
Integers stay integers, so a triangle on the edge of the test gets the engine's answer. Read as
32-bit floats instead, one 16-bit triangle on that edge gives the other answer. The overlap search
reads the values at full precision.

Each triangle shrinks by one step from each edge, and the searches read the shrunk triangles. A
triangle whose inner circle is no wider than one step shrinks to nothing, so it holds no point.

The point search starts from a grid over the points, whose cells list the triangles whose bounds
reach them. It then halves each cell until few points or few triangles are left in a box. A
triangle that holds a whole box settles its points, and one that misses the box leaves its list.

A pile of corners at one place sits on the edges of the triangles around it, inside none of
them. The halving leaves those triangles behind within a few steps. Triangles with the same
corners overlap each other, and enter the search once. Corners that share a place are tested once.

The crossing search lists the triangles in a grid of their own, most crowded cell first. A cell
sorts its triangles' parts across the direction that they run along, and tests the pairs whose
parts reach past each other. A cell with too many such pairs halves instead.

So slivers side by side test only their neighbors. Slivers that cross at one place stop the
halving once a half lies inside two of them. The search starts with the triangles that the point search marked, and skips a
cell whose triangles are all marked.

### The texture audit

A seam goes dark when the GPU blends texels from outside an island into its edge. Bilinear
filtering at level 0 reads the texel beside the edge. A texel of mip level L averages a square of
2^L texels a side, and filtering blends the next square. So the samples of level L read texels up
to 2^(L+1) - 1 from the island.

Each level halves the padding's ring. So the audit checks the levels at which the ring is still one
texel wide. For the default ring of 8, those are levels 0 to 3, which read 15 texels out. A KTX2
file with fewer levels has fewer to check.

An island is at risk when black that the fill would replace lies within that reach. Such black is
a texel outside the islands that is dark by the fill's rule. The fill must also move its color by
more than encode noise. Dark means red, green and blue 0 in a lossless file, and each at most 32 of
255 in a lossy one.

A black texel counts whatever its alpha, as in `assets pad`, so fully transparent black counts.
Colors in glTF are not premultiplied, so filtering blends its color into the edge. A dark
island's fill copies its own color, so the black beside it is not at risk. The report gives every
island's nearest black and the first level that reads it, past the reach too.

The covered share is the share of the texture that the islands' colors cover. That is the island
texels, and the texels of the padding's ring that hold no black that the fill would replace. The
fill covers the whole ring, so after padding the share is the islands and the ring.

The difference is what `--texture-padding` would add. The fill runs on a copy of the decoded
pixels, through `padIslands`, so the figure is what the padding does and not a formula.

The audit's gutter, pure black and near black shares equal the before figures of the pad's
report for the same file. That holds in PNG, JPEG, ETC1S and UASTC. When the covered share would rise,
`assets pad` writes the image again.

The converse does not hold. Take a KTX2 file that `assets optimize` padded with a ring of 1 or 2.
The pad writes it again, since its ring of 8 copies the islands' edges where the narrower pad left
averages. No black lies there, so the audit's share does not rise, and no island is at risk.

The islands are the runs of texels, joined by sides or corners, whose centers the triangles
cover. These are the texels that the padding keeps.

A transform from every island gives each texel its nearest island and the distance to it. Where two
neighbouring texels take different islands, the two islands lie at most the sum of their
distances, plus one step, apart. The least such sum for an island is its distance from the nearest
other island, in one pass over the texels.

Distances are Chebyshev distances, the larger of the steps across and down, as mip levels square
off. On an axis whose sampler repeats the texture, they cross the border, as the GPU's samples do.
The fill's rings stop at the border, so the covered shares do not cross it.

A model's meshes name the islands under the middles of their triangles. The audit reads a texture
for every slot that reads it, each through its own set and transform, as the padding reads it.

Options rejected for the texture audit:

- A reach of the ring alone, 8 texels. Level 3 blends the next square of 8 texels, so black 9 to 15
  texels out still darkens it.
- A rule of any color that the fill would move past encode noise. On a padded ETC1S atlas, the
  blocks where two islands' rings meet move by more than 32. That rule named 172 texels of the
  optimizer's own output, and black is what the seams showed.
- A rule of exact zeros. JPEG and UASTC lift black off 0: the chair's JPEG holds 39.568% exact
  black where the PNG holds 52.698%.
- The touched mask for the islands. A texel that two islands touch but neither covers is gutter,
  and its black is the seam of a tight atlas.
- Islands as charts of joined triangles. Two charts whose texels touch would report 0 texels
  apart, but labelling charts needs a second rasterizer. Texel runs are what the fill keeps, and
  no texel of space lies between charts that touch.
- An option named `--padding`. The ring is the one that `assets optimize` and `assets pad` take
  as `--texture-padding`.
- A walk of the distances texel by texel from a queue. It took 5.4 to 6.6 s on the 4,096 atlas,
  where the two-pass transform takes 4.0 to 4.8 s.

The audit decodes PNG and JPEG with the tool's decoders, and KTX2 through the engine's Basis
Universal transcoder, as the padding does. The CLI has no WebP decoder. For a WebP image it gives the islands
and their distances from the size in the header, and says why it gives no black figures.

### Reading PNG files

fast-png 8.0.0 inflates a PNG's image data with the streaming inflater of fflate 0.8.3. That
inflater checks its output room at the start of each deflate block and before each copy of earlier
bytes. It does not check before a literal byte. So a block with a long run of literal bytes loses
the bytes past that room.

Some Khronos samples hold such blocks: one PNG each in SheenChair, ToyCar and ClearcoatWicker. The
tool called them damaged. It split the image data into 64 KiB chunks first, which turned the wrong
rows of two of them into an error.

The tool's own PNG reader now decodes the image data, and fast-png only writes PNG files. The
reader inflates the data with Node's zlib, as it already did to check the size. It then undoes each
row's filter in place and packs the rows together, so a file that is not interlaced holds its image
once.

The result keeps fast-png's form. Samples of 8 bits are bytes and samples of 16 bits are 16-bit
integers. Samples of fewer bits stay packed, and each row starts on a new byte.

A first fix gave fast-png the rows as stored deflate blocks, which fast-png copies with the room
checked. It held the inflated rows, their stored copy, the new file and fast-png's own buffers at
once. The peak memory of a process that decodes one 4096 x 4096 PNG, the median of three runs:

| Reader | Smooth picture | Picture of noise |
| --- | --- | --- |
| fast-png alone | 442 MB | 673 MB |
| fast-png with stored blocks | 671 MB | 689 MB |
| The tool's reader | 163 MB | 334 MB |

The reader also decodes two kinds of file that fast-png 8.0.0 does not. An interlaced file of
fewer than 8 bits a sample failed with an unknown row filter. An RGB file that suggests a palette
failed in the step that turns texels into RGBA, which read its samples as palette indices.

The reader's test builds a block of literal bytes by hand. It also builds a file for each depth and
color type, interlaced or not, whose rows take every filter.

### Reading a model with Khronos meshopt

Every command that reads a model without rewriting it reads it through one shared step,
`readModelToInspect` in `pipeline.js`. These are `assets uv-audit`, `assets texture-audit`,
`assets impostor` and `assets budget`, and the island read of `assets pad` and `assets audit`.

The step renames `KHR_meshopt_compression` to `EXT_meshopt_compression` in the reader's copy of
the JSON. The two names share their data and fields, and glTF-Transform 4.5.1 knows the older
name only. The step also loads Draco's decoder for a model with Draco data.

Only a plain read of glTF-Transform fails on the Khronos name, with "Missing required extension"
([D-432](D-432-pad-keeps-model-bytes.md)). The tool can decode such a file. Each of the four
commands has a test that reads a model under each name and gets the same result.

A command that rewrites a model, such as `assets optimize`, still refuses a file that requires
the Khronos name, with a message that names it. The library would write the older name back.

## Consequences

- `packages/cli/src/assets/geometry.js` keeps such a set as floats; `light-uv-check.js` holds the
  check, `uv-audit.js` the audit, and both read meshes through `mesh-reader.js`.
- `assets optimize` takes `--check-light-uvs[=warn|error]` and `--light-uv-set <0|1>`, and its
  report and JSON gain `lightUvs`. The bare option warns, and never takes the next argument as
  its value. `assets uv-audit <model> [--set 0|1] [--strict] [--report]` is
  new.
- `pipeline.js` gains `readModelToInspect`, the read step of the commands that only read a
  model. `pad.js` reads its islands through it, in place of a rename of its own.
- `impostor.js` reads through it in place of the refusing read, and `budget.js` in place of a
  plain read.
- `tests/lib/meshopt-names.ts` writes a test model under both names of meshopt's extension.
- `docs/cli/null3d.md` gains "What assets optimize preserves" and `assets uv-audit`; the asset
  pipeline guide names the floats rule; the develop skill's quick reference names both checks.
- The command `assets texture-audit <model> [--texture-padding <texels>] [--report]` is new. It
  exits with 1 when an island is at risk.
- Its code is in `texture-audit.js`, and each texture is measured on a worker thread in
  `texture-audit-image.js`. It shares the decode step of `pad-image.js`, the dark rule and change
  test of `padding.js`, and the slot list of `textures.js`.
- `docs/cli/null3d.md` gains `assets texture-audit`; the asset pipeline guide names it beside
  `assets pad`; the develop skill and its quick reference name it.
