# D-452: The optimizer keeps light UVs; UV and gutter audits

Status: decided. The optimizer keeps a set of texture coordinates as floats where 16-bit steps
would collapse a triangle, and its option `--check-light-uvs` measures one set. The command
`assets uv-audit` measures a model's set mesh by mesh; a pending audit of texture gutters extends
this record. Task: none.

Summary: The quantize step collapsed 5,816 of 23,328 light map triangles of a venue-like model at
16 texels a meter, and 11,692 at 8. Keeping the floats of such a set leaves none collapsed, for
28,072 more bytes on a 78,648-byte file. Of 70 sample models, two change: Knight grows by 12,312
bytes, and ToyCar keeps one more set as floats.

## Question

A bake lays a light map's charts out at its texel density. A thin cable then takes a chart one
texel wide, whose columns are narrower than one 16-bit step of `assets optimize`. Which step of the
optimizer collapses such a chart, and how does the optimizer keep it? How does an author check a
model's light map coordinates before a bake and after the optimizer?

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

ToyCar's file holds a PNG that the image decoder refuses, so neither tool writes it. The quantize
count comes from the survey below.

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

## Consequences

- `packages/cli/src/assets/geometry.js` keeps such a set as floats; `light-uv-check.js` holds the
  check, `uv-audit.js` the audit, and both read meshes through `mesh-reader.js`.
- `assets optimize` takes `--check-light-uvs[=warn|error]` and `--light-uv-set <0|1>`, and its
  report and JSON gain `lightUvs`. The bare option warns, and never takes the next argument as
  its value. `assets uv-audit <model> [--set 0|1] [--strict] [--report]` is
  new. A file that requires `KHR_meshopt_compression` is refused with a message that names it.
- `docs/cli/null3d.md` gains "What assets optimize preserves" and `assets uv-audit`; the asset
  pipeline guide names the floats rule; the develop skill's quick reference names both checks.
