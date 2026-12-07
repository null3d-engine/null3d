# D-452: The optimizer keeps light UVs; UV and gutter audits

Status: decided. The optimizer keeps a set of texture coordinates as floats where 16-bit steps
would collapse a triangle, and its option `--check-light-uvs` measures one set. The command
`assets uv-audit` measures a model's set mesh by mesh, and `assets texture-audit` names the islands
at risk of seams in each texture. Task: none.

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
  ring. A gutter that another tool padded by copying the islands' edges has none either.
- An atlas with black beside its islands has each such island at risk, in PNG, JPEG, ETC1S and
  UASTC. So does a gutter of another color, and black or white between islands of pure red, green
  and blue. Black beside a dark island is no seam, and is not at risk.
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
  whose centers it does not cover, take the covered texels' colors. That step grows rings only
  until those texels have values. Then the space between islands fills from both.
- Dark has one limit for each format, which the fill, the texture audit and the reports'
  near-black shares read from one table. Each limit is at most the format's encode noise, and the
  code refuses to load otherwise.
- The audit's noise is one figure for each format and map kind. A normal map's UASTC figure is 64,
  where a color or data map's is 24: the audit compares a decoded page with a fresh fill, and the
  fill renormalizes a normal map's gutter, which moves its recomputed block means further. The
  other formats keep their figure for every kind.
- A fill of its own output changes no texel. Each choice of the fill reads only texels whose
  values the fill keeps. So the bright inside texel that keeps a dark edge texel out of the fill
  has its center covered too. On the reviewer's 10 real models, a second `assets pad` keeps the
  bytes of every image.
- Every command that reads a model without rewriting it reads every model that `assets pad`
  reads. A file that requires `KHR_meshopt_compression` gives the same result as its copy under
  `EXT_meshopt_compression`.
- The pad and the optimizer write a lossy page again only when a fill would move a dark texel that
  a mip level shows beside an island, and that is not the islands' own dark. A bright texel of
  another color is a seam to the audit, but not one that a second encode repairs, so it does not
  trigger the encode. A page with no such dark texel keeps its bytes, since a second encode loses
  detail. A KTX2 file's padding mark records the ring that a tool wrote. The mark never decides.
- The black gate counts the gutter texels that are dark, within the padding's reach, and not the
  islands' own dark. It is a share of the gutter. `assets pad --fail-black-share` fails an image
  that the pad keeps above the limit. `assets audit --fail-black-share` fails any image above it.
  A KTX2 image that carries the padding mark fails by default above 1 per cent of the gutter.
  The mark promises a fill.
- The painted-in shading share is the share of a base color map's island texels whose brightest
  stored channel is below 90 of 255. Every texel that the material hides is left out. Above
  0.2 the output notes it, and `--fail-dark-share` gates it.
- The optimizer names each extension that it drops, in the console and in the report. It keeps
  the extras of every object that survives: the scene, asset, nodes, meshes, materials, textures
  and images. A texture entry whose extras have no output entry is named too.
- The optimizer warns about a model under its output folder that the run did not write. It warns
  when that model reads an image of the same pixels as one the run wrote, and holds black within
  reach of its islands on it. The warning names the model, the image, the models that share it
  and `assets pad`.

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
| PNG | seat, back, arm | 2,970 texels | 3,732 texels | 52.698% | 52.698% |
| JPEG at quality 95 | seat, back, arm | 3,000 | 3,732 | 39.568% | 52.698% |
| `optimize --texture-padding 0`, ETC1S | seat, back, arm | 3,050 | 3,758 | 52.698% | 52.698% |
| `optimize --texture-padding 0`, UASTC | seat, back, arm | 3,026 | 3,758 | 50.600% | 52.698% |
| `optimize`, ETC1S or UASTC, ring 8 | none | 3,796 | 3,796 | 0% | 0% |
| `optimize --texture-padding 1`, audited at 1 | none | 2,809 | 2,809 | 0% | 0% |
| `optimize --texture-padding 2`, audited at 2 | none | 3,010 | 3,010 | 0% | 0% |
| `optimize --texture-padding 1`, audited at 8 | seat, back | 3,764 | 3,796 | 0% | 0% |
| `optimize --texture-padding 2`, audited at 8 | seat, back, arm | 3,780 | 3,796 | 0% | 0% |
| `assets pad`, PNG or JPEG | none | 3,732 | 3,732 | 0% | 0% |

In every run the leg's nearest black lies 16 texels out, which mip level 4 reads first. The
optimizer stores the coordinates as 16-bit integers, so its triangles touch 26 more texels of the
leg's paint, which the fill copies outward too. The JPEG and UASTC encodes lift part of the black
off 0, and a rule of exact zeros would miss it. Each stays at most 16 of 255, within the dark limit
of its format.

| `assets texture-audit` on | Islands | Audit time | Peak memory | `assets pad` time |
| --- | --- | --- | --- | --- |
| A 2,048 PNG atlas of squares 28 texels wide, 4 apart | 4,096 | 1.29 to 1.52 s | 0.39 GB | 0.85 to 1.03 s |
| A 4,096 PNG atlas of squares 60 texels wide, 4 apart, clamped | 4,096 | 3.90 to 7.42 s | 1.53 to 1.95 GB | 2.71 to 7.69 s |

A scratch script filled 141 images of real models, fixtures and optimizer outputs, in PNG, JPEG,
ETC1S and UASTC. On each, the first step that stops early gives the bytes of the whole first
step, and a second fill changes no byte. Before the bright inside texel had to have its center
covered, a second fill moved 2 texels of one statue map. There a texel whose corners the
triangles cover, but not its center, turned bright, and the dark edge texels beside it left the
sources.

Within the ring of SheenChair's occlusion map, beside bright islands, the fill of the commit
before left 54 pure-black and 1,141 near-black texels. It now leaves 56 and 160.

A trace follows the fill's averages back to the texels they read. The ring average takes its
weight from the filled neighbours: the center-covered island texels, and the partly covered
island-edge texels that the fill gave the island's colors. Of the 216, 174 take all their weight
from center-covered island texels. The other 42 take up to a third of it from partly covered
texels at 17 to 209 of 255, which can only lift them. None takes any weight from a texel of the
space between islands.

A second trace takes each dark ring texel's nearest island texel by the distance transform. 125
are nearest a texel of the island around them, and 91 another island's texel. Both definitions
agree on the color's source: it is an island's own, never the gap's black. The ring average can
reach a neighbour island when two lie within two texels, which is why the second trace counts
another island's texel for 91.

A probe counts the texels whose centers only one of the float and the rounded outlines covers.
Of those, it counts the ones that end dark beside a bright island, at the fill's own dark limit.
It finds 3 at the commit before and 1 now.

That one, on BoomBox, is a partly covered texel at 12 that the first step sets to 14. It averages
four covered texels of its island, at 10 to 21 of 255. So its dark is the island's own, and 1 is
the probe's figure.

How the texture audit's data was produced: the chair is the fixture of `texture-audit.test.ts`,
which counts the PNG's figures by hand. A scratch script ran each command on it and read the JSON
reports. Another wrote the two atlases, each island a square of its own color with black between.

The 2,048 row is whole runs of each command on Node 24.22, three each, on the machine above. They
ran in the CPU lane of its job queue, at a load of 17 to 21. The 4,096 row is Bun 1.4.4, the
runtime behind the documented `bunx @null3d/cli`, two runs each on the clamped atlas in the same
lane at a load of 27 to 34. Bun's peak is about a third more than Node's on the same atlas. A
repeating copy of the 4,096 atlas takes 4.97 to 5.70 s at 1.58 to 1.68 GB, and a sparse atlas that
repeats on both axes 9.79 to 14.85 s at 2.29 to 2.30 GB. The audit's median time is 1.4 to 1.6
times the pad's at 2,048 on Node.

The commit before the near-black fill ran in turns with them, and wrote the same reports and
padded files. On the two atlases, its audit took 1.29 to 1.69 s and 3.98 to 4.49 s. Its pad took
0.74 to 0.83 s and 2.89 to 3.66 s.

The fill reads its texels through typed readers. On 25 images of real models and the two atlases,
the fill alone takes 10.62 s on Node and 11.06 s on Bun 1.4.4. With one shared reader it takes
12.07 s and 14.85 s, and gives the same bytes.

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

A seam shows when the GPU blends texels from outside an island into its edge. A triangle's samples
reach up to the next texel center past its island's last covered center.

A texel of mip level L averages a square of 2^L texels a side. Bilinear filtering blends the square
that holds a sample with the next one. So the samples of level L read texels up to 1.5 × 2^L from
the island, rounded down. For levels 0 to 4, that is 1, 3, 6, 12 and 24 texels.

Each level halves the padding's ring. So the audit checks the levels at which the ring is still one
texel wide. For the default ring of 8, those are levels 0 to 3, which read 12 texels out. A KTX2
file with fewer levels has fewer to check.

The audit judges each gutter texel by the square that holds it at the first level that reads it.
In a JPEG or KTX2 file the square is at least the codec's 4 x 4 block. The texel is stray when two
things hold:

- The padding's fill would move the square's mean color by more than the encode noise.
- The mean lies outside the colors of the island texels in the nine squares of the next level
  around it, widened by the noise. Those are the island texels that the level can blend with it.
  The audit checks each channel, and the sum of the red, green and blue, which it widens by three
  times the noise. Noise in each of the three channels moves the sum by that much at most.

An island is at risk when its nearest stray texel lies within the reach. That texel's square must
also differ from the island texel's color by more than the noise. The square's mean is the color
that the level blends in, so the audit compares the mean, not the texel's own color. Paint of the
island's own color inside a black square still darkens the island.

The fill's own output passes, since a second fill does not move it. A gutter that another tool
padded by copying the islands' edges passes too, since its squares hold the islands' own colors.
Black beside a dark island is not stray: the island's colors include it.

The range alone would name islands beside the fill's own output, which can lie outside the
islands' colors. The fill of a normal map renormalizes the mean of the normals beside a gutter
texel, which can point out more than any of them. Past the ring, the fill blends islands farther
away than the nine squares.

A blend of the islands' colors is never darker than the darkest of them, or brighter than the
brightest. So black or white between islands of pure red, green and blue is stray, though each of
its channels lies within theirs. A texel counts whatever its alpha, as in `assets pad`. Colors in
glTF are not premultiplied, so filtering blends a transparent texel's color into the edge.

Darker and brighter use one measure, the sum of red, green and blue. A sum is linear, so a blend of
colors never lies past the darkest or the brightest of them. The largest channel fails that: an
even blend of (200, 60, 60) and (60, 200, 60) peaks at 130, below both. Noise in each channel moves
the sum by up to three times the noise, so the audit widens it by that much.

A square darker or brighter than an island texel by more than that differs from it by more than
the noise in some channel. So the at-risk rule, which compares each channel, names it too.

A texel is dark when its red, green and blue are each at most its format's dark limit. That is 16
of 255 in a PNG. In a lossy format it is the encode noise: 24 for JPEG and UASTC, and 40 for ETC1S.
The fill's first step, the audit and the reports' near-black shares all use that limit.

A PNG limit of 0 counted the near-black background of SheenChair's occlusion map as island
color where a triangle touched it. The fill then copied it beside bright islands.

Each dark limit is at most its format's noise. Two dark colors then differ by no more than the noise
in any channel. So black beside a dark island, which the fill keeps, is no other color to the
audit. A table holds both figures, and the code checks the inequality when it loads.

The fill blends a color map in linear light. The sRGB encoding is concave, so each channel of a
linear blend, read back in sRGB, is at least the plain blend of the bytes. The sum then stays at
or above the darkest island's.

The same bend can lift the sum past the brightest island's. An even linear blend of pure red and
pure green reads back as (188, 188, 0), whose sum is 121 above both. The move test passes it in
the fill's own output, since a second fill does not move it.

The reach holds for every place where an island's squares fall, but the verdicts use the squares
where they fall. So the audit can name an island whose own samples miss the stray square. The
test's post starts at column 51, 12 texels from a black square at columns 32 to 39. The audit names
it at level 3, though the squares that the post's samples read there start at column 40.

The pad fixes such an island too, so the audit errs on the side of the fix.

The audit does not check two cases:

- A stray texel past the reach. The levels below blend it in, but there the padding's ring is less
  than a texel wide anyway. The report gives no distance for it.
- Anisotropic filtering. Along a slanted surface, a sample of level L at N times reads up to
  (N/2 + 1.5) × 2^L texels. That is 76 at level 3 for 16 times. A reach that long would name most
  packed atlases, and the pad's ring of 8 does not cover it either.

The covered share is the share of the texture that the islands' colors cover. That is the island
texels, and the texels of the padding's ring that are not stray. The fill covers the whole ring,
so after padding the share is the islands and the ring. The difference is what
`--texture-padding` would add.

The fill runs on a copy of the decoded pixels, through `padIslands`, so the figure is what the
padding does and not a formula.

The audit's gutter, pure black and near black shares equal the before figures of the pad's report
for the same file. That holds in PNG, JPEG, ETC1S and UASTC.

The pad decides by its own test whether to write an image again. A KTX2 file that `assets optimize`
padded with a ring of 1 or 2 keeps its bytes. Past the narrow ring, the optimizer's fill left bright
averages of farther islands, which levels 2 and 3 blend in.

A second encode would move that color no closer. So the audit at the default ring names the islands
beside them, and at the file's own ring it names none. The pad writes only an image whose space still
holds dark texels within reach, as an image that the optimizer left with no ring does.

The encode noise of each type comes from a sweep of the audit at noise figures from 8 to 48. The
correctly padded textures are the outputs of `assets optimize` with its ring of 8, and of
`assets pad`. Outputs of a ring of 1 or 2 count too, audited at their own ring. The broken ones are
the raw sources, and the outputs of `assets optimize --texture-padding 0`.

The models are the creek showcase's lantern, statue, gate and dragon, and the Khronos SheenChair,
BoomBox, ClearcoatWicker, TextureTransformMultiTest and ToyCar. KayKit's knight, the reviewer's
edge atlas and the test chair complete them.

| Type | Correctly padded textures | With an island at risk at 8, 16, 24, 32 | Noise | Broken textures named |
| --- | --- | --- | --- | --- |
| PNG | 35 | 1, 1, 0, 0 | 32 | 21 of 35 |
| JPEG | 10 | 3, 0, 0, 0 | 24 | 9 of 10 |
| ETC1S | 16 | 7, 3, 1, 0 | 40 | 12 of 13 |
| UASTC | 19 | 8, 0, 0, 0 | 24 | 10 of 13 |

Each figure is the smallest step at which no correctly padded texture has an island at risk, plus
one step of 8. That is the most over all of them, with no percentile cut.

The sweep judges color and data maps. Khronos's ToyCar normal map, padded and encoded to UASTC,
has 13 islands at risk at 24, 6 at 32 to 40, 3 at 44 to 48, and none at 56. The UASTC encoder
moves the padded source's 4 x 4 block means by at most 5.31 per channel and 6.00 in the sum. So
the 13 come from the audit's fresh fill of the decoded page, which renormalizes the gutter: the
recomputed block means move by 24 to 56 steps, not by the encode's 6. A normal map takes 56 plus
the table's one step of 8, which is 64. The color and data maps keep 24.

The gate's figure is checked against the reviewer's standard. `assets pad` wrote 12 marked models
of 29 pages, and the audit passes every one of them, with the islands' own black left out.

On the 12 showcase models, all 12 outputs pass the audit. 19 of the 21 pages that the acceptance
list expects to keep their bytes do.

`garden-mats` and `bark-maple-color` each hold 12 dark stray texels, so the dark rule writes them
again. Their near-black shares fall from 1.603% to 0.634% and from 0.470% to 0.066%. The list's
"no black" meant pure black; near black is dark, and it governs.

A raw export fails it. The reviewer's edge atlas holds 91.2 per cent of its gutter black in a PNG,
and 84.6 in a JPEG. SheenChair's occlusion map holds 24.8. TextureTransformMultiTest's test map
passes: its gate figure is 0.006 per cent (0.00 printed), so `--fail-black-share 0.01` exits 0. Its
22.3 per cent is whole-gutter black, which the rule leaves out as the islands' own; 21.8 per cent
of its island texels are dark. A second encode may leave figures such as the dragon's 0.0005 per
cent of ETC1S block error. They lie below the 1 per cent that a marked image allows. A dark
material's painted-in shading passes the 0.2 note. It fails only the option's own limit.

A PNG keeps its texels, but one image of TextureTransformMultiTest serves color and data slots.
The pad fills it once, in linear light, and the audit fills the copy that the data slots read as
data. A block across the repeat border then moves by 23.

The islands are the runs of texels, joined by sides or corners, whose centers the triangles
cover. These are the texels that the padding keeps.

A transform from every island gives each texel its nearest island and the distance to it. Where two
neighbouring texels take different islands, the two islands lie at most the sum of their
distances, plus one step, apart. The least such sum for an island is its distance from the nearest
other island, in one pass over the texels. A second transform from the stray texels gives each
island texel its nearest stray texel.

Distances are Chebyshev distances, the larger of the steps across and down, as mip levels square
off. On an axis whose sampler repeats the texture, they cross the border, as the GPU's samples do.
The fill's rings stop at the border, so the covered shares do not cross it.

A model's meshes name the islands under the middles of their triangles. The audit reads a texture
for every slot that reads it, each through its own set and transform, as the padding reads it.

Options rejected for the texture audit:

- Ranges of each channel alone. Between islands of pure red, green and blue, every channel's range
  runs from 0 to 255, so black and white passed.
- The sum widened by the noise alone. The noise of three channels moves a sum by up to three
  times the noise. On the test chair, that rule named the leg, for a level 3 square of its paint
  and 3 columns of black. That square is 32.5 darker than the darkest island, and 11 texels from
  the leg.
- One reader for every kind of array. V8 reads through a function several times slower once it
  has seen many kinds. With one reader, in the same runs, the audit gave the same reports in 11.86
  to 13.18 s and 36.18 to 37.34 s. The audit reads each array through a reader of its kind.
- Near black by the sum of red, green and blue, at most 48. An island of (40, 4, 4) would then
  count as dark, so the fill would keep the black at its edge. The audit's channel test names that
  black, since its red differs by 40, more than the PNG's noise of 32.
- A range with no move test. Without it, the audit named islands in 23 of 28 correctly padded
  models, 916 of them in ToyCar's padded maps. A test pads a normal map whose fill points out more
  than its islands' normals, and fails without the move test.
- A rule of any color that the fill would move past the noise, with no range. The blocks where two
  islands' rings meet move by more than the noise in a padded ETC1S atlas. In its first form, the
  rule named 172 texels of the optimizer's own output there.
- A rule of black that the fill would replace, the audit's first rule. It named 19 islands of the
  dragon's optimized color map and 7 of BoomBox's. There, ETC1S block error left a few dark texels
  inside the ring. It also missed a seam of another color.
- Texels judged alone. When ETC1S encodes black, one texel moves by up to 99 of 255. A 4 x 4
  block's mean moves by 34 at most.
- A texel's own color for the seam. Paint of the island's color inside a black square hid the
  black past it. The audit keeps only the nearest stray texel of each island texel.
- A reach of 2^(L+1) - 1 texels, 15 at level 3. That counts the whole next square from the far
  side of the island's last square, which a sample never reads.
- A reach of the ring alone, 8 texels. Level 3 blends the next square, so a color 9 to 12 texels
  out still reaches it.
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
Universal transcoder, as the padding does. The CLI has no WebP decoder. For a WebP image it gives
the islands and their distances from the size in the header, and counts the texture as not read.
The command then exits with 1, since it cannot say that the texture is safe.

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
the Khronos name. Its message names the file and the reason: the library would write the older
name back. A test of `assets budget` reads a Draco model through the step, and fails without its
decoder.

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
- The command `assets texture-audit <model> [--texture-padding <texels>] [--fail-dark-share
  <share>] [--report]` is new. It exits with 1 when an island is at risk or a dark share passes
  the option's limit.
- Its code is in `texture-audit.js`, and each texture is measured on a worker thread in
  `texture-audit-image.js`. It shares the decode step of `pad-image.js`, the dark rule of
  `padding.js`, the stray rule of `seams.js`, and the slot list of `textures.js`.
- `assets pad` gains `--fail-black-share <share>`, and its report's images gain `gutterSeam`.
  `assets audit` gains `--fail-black-share`, `--fail-dark-share` and `--texture-padding`, and its
  images gain `seam`, `dark` and `marked`. A marked KTX2 image fails the audit above 1 per cent.
- `seams.js` holds the mip-block stray rule, the reach, the distance walk and the dark share of
  the stray texels, so the audit, the pad and the optimizer's decision read one computation.
- `assets optimize` names the extensions and texture extras it cannot keep, and warns about a
  model under its output folder that shares a source image and holds black beside its islands.
- `docs/cli/null3d.md` gains `assets texture-audit`; the asset pipeline guide names it beside
  `assets pad`; the develop skill and its quick reference name it.
