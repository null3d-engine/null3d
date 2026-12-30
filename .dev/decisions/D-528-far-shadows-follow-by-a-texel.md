# D-528: A far shadow map follows its casters by the texel

Status: decided and built.

Summary: a far cascade draws before its turn once a caster in its box may have moved by more than a texel since the cascade last drew, whether the caster travels or sways. In the Creek demo's opening view the far map draws in 262 of 960 frames at Low, before in all 960, and the shadow triangles fall from 1.27 to 0.52 million a frame. The Island demo keeps its far maps to their turns with `followMovingCasters: false`, so they draw in half of the frames whatever moves in them.

## Question

[D-16](D-16-moving-casters-and-bias.md) draws a far cascade in every frame while a moving caster touches its box. Every plant that sways counts as one, so in a scene with plants the far cascades never kept their layers. Which casters need a draw before the cascade's turn, and when?

## Rule

- No shadow trails its caster by more than the map can show, which is one texel.
- One rule for all that moves, with no option for the author.
- It counts real time, so a low frame rate does not let shadows trail further.
- The nearest cascade draws in every frame, and the far ones keep their separate turns.

## Data

Creek and Island in Chrome on a Mac, WebGPU, the opening view in a window of 617 by 1,130 points, the wind blowing. Draws of each far map in 960 frames at about 60 frames a second, and the shadow triangles of all maps in a mean frame:

| Scene and preset | Far map draws before | After | Triangles a frame before | After |
| --- | --- | --- | --- | --- |
| Creek, Low | 960 | 262 | 1.27 million | 0.52 million |
| Creek, Medium | 960 | 442 | 1.89 million | 1.05 million |
| Island, Low | 960 | 960 | 1.20 million | 1.21 million |
| Island, Medium | 960 in each of two far maps | 960 in each of two far maps | 4.09 million | 3.72 million |

The table's Island followed its movers. That build did not have the scene's own `followMovingCasters: false` and `farCascadeInterval: 2` yet, so its 960 draws say nothing about the Island of today. The rule changes only when a map draws, not what it draws, so it does not account for the lower triangle count at Medium.

With those two settings, each far map draws in every second frame:

- **The whole camera route**, all 14,756 frames of it at 60 a second, went through the engine's code for cascades and turns, without a picture. The settings were those of Low, of Medium's three maps and of High's four maps of 4,096 texels. Each far map drew in 7,379 to 7,395 frames, which is half. The camera left a stored box early at most 17 times at Low, 6 at Medium and 4 at High.
- **The running scene** at Low on a software GPU drew its far map only on its turns, with the Auto camera and with a still one. A counter for each reason stood at zero for a camera that left the box, a turned sun, a moved caster and a still view. The software GPU drew few frames in that time, so this shows the reasons and not a rate.

In a test with a driving box, the shadow in a kept layer strayed from its place by about 3 pixels more than one that draws in every frame, where a texel covers 4.4 pixels. That test runs on WebGPU and WebGL2, and one with a swaying box runs in compatibility mode too.

Two causes kept Creek's far map busy, measured at Low on the build before this one:

| Left out | Draws in 960 frames |
| --- | --- |
| Nothing | 960 |
| Following moving casters | 834 |
| Drawing every cascade in a still view | 960 |
| Both | 240, the cascade's turns |

A still view then drew every cascade in each frame so that its list of draws settles ([D-312](D-312-the-far-cascades-interval-against-a-still-view.md)). Two frames of one parity must hold the same list for that, so on WebGPU a far cascade there now draws in every second frame, or in each frame where its interval is 1. That halves the cost of the far maps while such a view settles. High and Ultra have an interval of 2, so a view at rest costs them what a moving one does. On WebGL2 each cascade still draws in each frame there, because that path keeps a view's index list only from one frame to the next. No one has timed it on a device yet. The engine did not count wind in a shader as motion, so it took a view of swaying plants for a still one.

## Look

A shadow that trails by less than a texel is the shadow that the map can show. A caster that moves faster gets its draws, as before. No one has compared the shadows of plants in a gust side by side in motion yet.

## Decision

1. **A sum for each far cascade.** Each frame adds the largest move of any caster in the box that the layer holds. The cascade draws once the sum passes one texel, and the sum starts again. The sum is never less than the way of any one caster.
2. **Casters that travel** count by their matrices of two frames: the way of the bounding sphere's middle, and the turn and growth about it. A batch with more rows than are worth measuring counts as moving by any distance.
3. **Casters that sway** count by the most that their material moves a vertex in a second. A material gives it with `setSwaySpeed`. The grass and cloth add-ons give their own. One that gives none makes the cascades draw in every frame, so no shadow trails unnoticed.
4. **Figures with a skeleton or morph targets** count by the way of their body plus a limb that moves at 3 m/s. This bound is a choice. The engine keeps one pose, so it cannot measure the limbs, and keeping a second one costs memory for every figure. A faster limb may trail by more than a texel until the turn.
5. **Small casters** of up to four texels across do not count. Their shadow in that map is a faint spot.
6. **A caster that appears or disappears** makes the cascade draw at once. A travelling caster that passes into another cell of 1,024 meters counts as one that jumped, because its two places are relative to two cells, and are the same after a move by whole cells. A batch row counts where it stood in each cell that rows of its batch left. The scene does not keep the cell that an object left, so an object that changes cells draws every far cascade once, wherever it is, unless it is too small there.
7. **A light that turns** makes a cascade draw once the turn would move a shadow by a texel. Before, a kept layer waited for its turn.
8. **A view that holds swaying casters is not still**, so its cascades keep their turns.

Rejected:

- **Follow every caster that travels in every frame**, as D-16 did. A person who walks far away moves less than a texel between two turns.
- **An option for the author.** The texel gives the answer in every scene.
- **A second pose for each figure**, to measure its limbs.

## Consequences

- `Material.setSwaySpeed` and the wind add-on's `field.pace` are new. The guide's page on shadows and the skill explain them.
- A scene with cars in its far cascade still draws it in most frames, unless it sets `followMovingCasters: false`.
- A pass that writes what gives a caster its shape draws each shadow map that holds the caster again in the next frame. That is the displacement map of a displaced caster, the base color map of a masked one, and any texture of a custom material that cuts its shadow and has no vertex offset. A custom material with `castsStill: true` is left out: it asks to keep its shadow. The engine asks whether the pass wrote its target in this frame, not whether its readers changed their layer. A pass with history and an even count of steps, or a pass without history, writes new heights and leaves its readers on the same layer. A pass that takes no step or rests between its turns draws nothing again, except in the frame that makes its target anew, as after a resize of the canvas: the new target is empty.
- Every other pass leaves the kept shadows alone: one that only colors a surface, and one whose readers cast no shadow, are hidden, share no layer with the light, or stand outside the map's box. Before, one displacement map anywhere in the scene made every cascade draw in each frame beside a pass whose newest state changed layers.
- The atlas keeps its cap of 12 redraws a frame for the tiles of spot and point lights. Where a pass shapes casters in more tiles than that, the rest wait and keep their last depth for a frame or two. The sun's hero tile and the cascades come on top.
- An image counts as a pass's write does. Before, a mask or a custom material's coverage texture whose image arrived late left the shadow of the whole shape in a tile that rests. A displacement map's late image was followed, but it drew every shadow map again. The frame after the upload now draws the maps that hold the caster once, however many images went up in it. A custom material that sways or declares `castsStill` still counts here, since an image comes once. The store notes the texture that got its texels, not only that some layer changed, so an image that no caster takes its shape from draws nothing again.
- In the test of a scene that loads, six images arrive in five of eight frames, and one of them only colors its surface. Three cascades and every tile, which all hold the casters, draw again in four of the frames, on both frame builders. No one has timed those frames on a device yet.
- A new value of a material counts by material: only the maps that hold a caster which takes its shape from the value draw again, in the next frame. For a masked surface these are the opacity, the cutoff (the hash takes its place in a hashed one) and the base color map's UV transform. For a displaced one they are the scale, the bias and the map's UV transform. For a custom material that cuts its shadow they are every uniform and every value of its row, because the engine does not know which of them its WGSL reads. Before, only the displacement scale counted, and it drew every map; the others left an old shadow in a tile that rests. The engine compares each value with the one it replaces, so a sketch that sets the same uniform in every frame draws nothing again.
- A custom material that sways is left out of that rule, since it draws its tiles in every frame. One with `castsStill: true` is not: the declaration says that the offset follows the view, and a value that the sketch changes is another cause. A pass stays left out there, because it may write in every frame.
- A row of a batch counts for the tiles by its matrix and not only by its bounding sphere, so a row that turns in place draws them. Its color and own values count where the batch's custom material casts with its own WGSL. New vertices of the mesh count for every row. A row that goes to another cell of the world counts where it stood too: the batch keeps which rows changed cells in an update, and up to 16 cells that they left. Such a row counts in each of those cells, as the batch does not keep which of them it left; rows out of a light's reach in all of them draw none of its tiles. Rows that leave more cells than that in one frame draw every tile of the lights on the batch's layers. A row that moves by whole cells has the same matrix as before, so its new cell counts by itself. All of these left an old shadow before.
- What the rows cost: a static batch at rest compares none. A dynamic batch at rest compares, in blocks of 64 rows, the 16 bytes of the sphere and the 48 of the matrix, and 32 more where values count. That is 640 KB for each of two frames at 10,000 rows, or 960 KB with values. A block that differs is compared row by row. The scan ends once every tile must draw, which it tests after each 64 changed rows, so 10,000 rows that all move in reach of every tile end it early. Where the rows move and some tile is out of their reach, the scan goes through all of them, as before. No one has timed this on a device yet.
- A tile may draw any level of a caster's mesh, so new vertices of each level count, and a level whose own material sways draws the tiles in every frame, even where the tile shows another level. Which level a tile draws is the GPU's choice on WebGPU, so the engine does not ask.
- A custom coverage that reads the time or the camera gives no sign, so its tile stays old. The compiled material does not say what its functions read. The guides name it, with a uniform as the way out.
- A caster that comes into its draw range or leaves it draws the tiles that hold it, also where only the camera moved. Before, a tile that rests kept the shadow of a caster that no longer drew, or had none for one that did, until something else drew the tile. The far cascades caught up at their turns, and still do. A row of a batch that takes a new range of its own counts too, but only where it draws after the change and did not before, or the other way round.
- No frame looks at every caster with a range. Each keeps the length of the camera's path at which it may cross an edge next, and each block of 64 keeps the least of its casters'. A frame compares the blocks and works out the few distances that are due; a camera at rest costs one test. In the unit test, 10,000 rows with ranges of 40 to 120 meters stand 4 meters apart on a square of 400 meters. A camera that walks 0.1 meters a frame there looks at 36 rows a frame. That took about 4 microseconds a frame on a busy server with 4 cores, compiled for speed outside the engine, and a camera at 1 meter a frame 16 microseconds. 10,000 rows that all move in each frame took about 45 microseconds more than before, and new draw tables look at every row once, which took 0.2 milliseconds. No one has timed it in a browser yet.
- A row takes 8 bytes for this, and 8 more in a batch whose rows have ranges of their own. A caster within a few millionths of its coordinates' size from an edge counts as neither inside nor outside, because the GPU rounds in another way. A tile that rests there draws once the caster is clearly past the edge.
- On WebGPU, a row's own range took effect only with new draw tables, while WebGL2 read it at once. A row that the page marks now takes it in the next frame on both.
- The level of detail that a caster draws in a tile may still be an older one: a level given by a distance or by coverage follows the camera, and a tile that rests does not draw again for it.
- A map keeps its old texels, and so does its shadow, while a rectangle of it uploads over several frames. Before, the surface drew without its map in those frames when something else changed a layer, such as a pass or another image.
- A caster that comes or goes draws the sun's hero tile too. Before, a new caster beside the hero drew the other tiles alone, so its shadow on the hero was missing.
- While nothing shapes a caster anew, the check costs a frame a few tests of masks and small bit sets. Otherwise it walks the materials that shape casters and tests the spheres of their casters against each map. The list of those casters is made once for each set of draw tables, and only when it is first needed. A batch of more than 4,096 rows gets no test for each row: it counts for every map of the lights on its layers. No one has timed that on a device yet.
- The suns of Creek and Island keep to their turns. In a test with each demo's count of cascades and interval, beside water that passes move and that casts no shadow, and beside swaying leaves, the far maps draw on their turns alone, on both frame builders. The demos themselves did not run.
- `followMovingCasters: false` keeps every far cascade to its turns beside casters that move or sway, as before. A caster whose shape a pass writes still draws the maps that hold it.
