# D-517: Leaves that settle, moved on the processor

Status: decided and built.

Summary: `createLeaves` of `@null3d/particles` makes leaves that keep their place. They land on ground and water, gather, float down a stream and over its falls, and blow away again. A small WebAssembly module moves only the leaves in motion. A leaf at rest is one row of a static batch.

## Question

The particles of [D-131](D-131-particles.md) follow from their birth and age, so none can lie where it landed. How do leaves settle and move on, with one look on every GPU path?

## Rule

- The same leaves on WebGPU, compatibility mode and WebGL2, and at every frame rate. A held frame shows the leaves of its time.
- A leaf that comes to rest or sets off does not jump in place, turn or light.
- The start takes at most one second, on a worker.
- A page without leaves downloads none of the code that moves them.

## Options

| Option | Verdict |
| --- | --- |
| A: the state on the processor, in fixed steps, for the leaves in motion alone | Chosen |
| B: the state on the GPU, in compute on WebGPU and in passes with saved state on WebGL2 | Rejected: two versions to keep alike, GPUs round differently, and every leaf at rest costs the same as one that flies |
| C: closed-form particles that stop at the ground, as D-131 has | Kept for leaves that only fall. They cannot gather, float or leave again |

Few leaves move at once, so the processor's work stays small whatever the count of leaves is.

## Data

The built module ran in Bun on a busy M5 Max, over a stream with nine crowns.

| Leaves | Start | A step, median | The rows, median | Leaves in motion |
| --- | --- | --- | --- | --- |
| 3,000 | 182 to 297 ms | 0.12 to 0.13 ms | 0.04 ms | 340 |
| 8,000 | 320 to 511 ms | 0.13 to 0.14 ms | 0.05 to 0.06 ms | 351 |

A step runs 30 times a second. Two or three leaves in a step come to rest or set off, and each one uploads a row.

## Decision

- **Steps.** The module runs 30 steps for each second of the sketch's time, and draws each leaf between its last two steps. Its random numbers come from whole numbers, so the same page gives the same bits. The step count starts again after about ten hours, because a 32-bit float stops counting whole steps after 155 hours.
- **Batches.** The leaves at rest have static batches, and those in motion have small dynamic ones. Both draw one mesh with one material, so a leaf looks the same in each. A leaf reaches its pose at rest one step before it changes batch.
- **Laid leaves.** A sketch can lay leaves itself, hundreds of meters apart. One map of the ground cannot hold such a scene, so the module sorts them into places, each with its own square of the ground. The rules of the motion read one map, so the module swaps a place's map in before it works on the place. A place out of the draw distance has no rows and runs no steps. A place that comes back is laid afresh, so a far place needs no state. Its rows go into the first free run of the batch and stay there: a row that moved would streak.
- **Maps for the wind alone.** A laid leaf has its place and slope from the page, and the start works out its height in a pile. So it lies, shows and trembles without a map, and a camera cut shows every leaf at once. Only a leaf that the wind lifts needs the ground's map. The block has a pool of 32 maps, as large as the widest place needs, and the places nearest to the camera hold them. A map for every place took 429 MB for 16,384 leaves over one kilometer, and a 32-bit float cannot hold the addresses past 67 MB. With the pool the block takes 8.6 MB. The setup fills the maps around the camera. After that a frame reads about 500 samples of the ground for the next map, so no frame waits. A place whose leaves move keeps its map, and in a full pool a nearer place takes the map of the farthest still one.
- **Rest.** A frame looks only at the leaves in motion and at those that moved in the frame before. A place looks at its lying leaves only while the wind there could lift the loosest one.
- **Shadows.** Every shadow map that a caster touches draws it again, so the leaves that show cast nothing. Each batch has a twin that writes no color and no depth. It casts the shape with its lobes and without its teeth, because from close by the light draws that outline on the ground. The twin of the leaves at rest draws only close to the camera, because their shadows lie close under them. The leaves in motion cast farther out.
- **No streaks.** Motion blur compares a row with the frame before. A row that takes on another leaf stands at its new place for one frame before it shows. The leaf keeps its old row for that frame.
- **The land.** The page's ground becomes a map of heights with a sample about every 30 cm. From it and the stones, the module works out how sheltered each place is.
- **Gathering.** A leaf slides while the wind at the ground beats its own grip, so leaves collect where the wind drops. Hollows, stones and banks shelter a place. So does a slow random pattern, which stands for the twigs and roots that the map is too coarse to hold. The start puts most leaves in the more sheltered of a few places.
- **Lifting.** As a leaf comes to rest, it keeps the strength of the ordinary wind there, long gusts included. Ordinary wind lifts it only when it blows harder than that by the leaf's own hold, so just the loosest leaves stir. A gust that the page sends counts by its own strength, so it lifts leaves in a lull too. A leaf that kept the wind of its birth would never rest again in a wind that grew and stayed. One fixed grip for all scenes did not work either: a grip that let a gust lift leaves also let the ordinary wind strip the ground.
- **Places for a gust.** Leaves that fall take at most half of the places for leaves in motion. Without that limit, falling and floating leaves filled them all, and a gust lifted nothing.
- **Heaps.** Each cell lists the leaves that lie in it. A leaf that lands among others takes the lowest height that the leaves it touches leave free, up to seven leaves deep. A full cell or a full pile sends it on to the next cell. After 45 steps without a place it shrinks away in the pile and falls again, so no two leaves lie at one height in one place.
- **Creases.** A leaf slides down any slope steeper than 0.8. Between two such sides it slides from side to side, so a leaf that gets no lower for 45 steps stays where it is.
- **Stones.** A stone is an upright cylinder that the leaves go around. A stone that gives the height of its surface gets a small map of it, and leaves lie on its top where it is not steep.
- **Slack water.** The current drops behind a stone and along a bank, and the water draws the floating leaves in there.
- **Triangles.** The engine picks a row's level by its largest scale. So the mesh has the driest leaf's full height, and the other leaves draw at a share of it. A scale above 1 in height would keep the finest shape two to three times too far out. In test views 1,080 pixels high, the shadows of 3,000 leaves cost about 3,700 triangles from afar and 7,300 close to the ground. A place without a leaf stands far below the world, so no view and no shadow map draws it.
- **Shapes.** A shape is an outline, and all else follows from it: the bent and pleated blade, the simpler shapes and the ribs. The simpler shapes keep the area of the first one, so litter looks as dense from far away. About two fifths of the leaves lie on their faces, which shows the undersides and makes one mesh look like many.
- **Trembling.** The vertex shader shakes lying leaves by one number for each set and frame: the wind near the ground at the camera. Only close leaves show it, so one place is enough, and a leaf at rest stays free for the processor.
- **Look.** A third of the leaves are dry: tan to umber, and curled the most. Three in ten have spots. Light shines through all of them, so a leaf against the sky is not black. A small shader of the add-on tints that light with each leaf's own color, and draws the ribs and side veins from the shape's texture coordinates, so the leaves need no picture. A vein thinner than a pixel fades by as much, so far leaves do not shimmer. A mesh of the page's own may have no coordinates, so it draws with a standard material and one color for that light, unless the page asks for veins.
- **Water.** A floating leaf rides on the waves as the water add-on draws them: `crates/null3d-wave` holds their one formula. Past the lip a leaf falls a little faster and farther out than the sheet, so it stays in front of it.
- **Supply.** Wind and water carry leaves off the map, so the crowns' rate grows with the share of the leaves that is missing. A fixed rate left the ground bare after a few minutes of strong wind. When few leaves are free, one that lies under others in a full cell goes first, and then the oldest. The choice does not read the camera, so a replay stays exact.
- **The start.** A worker scatters the leaves around their crowns, blows on them, and then runs 20 seconds of ordinary life. It hands the compiled module to the sketch's thread, so the page fetches one file once.

## Consequences

- `crates/null3d-leaves-wasm` holds the motion, and `packages/particles/dist/leaves.wasm` ships it. It shares the wind's formula with the wind and cloth add-ons.
- `@null3d/particles` claims the add-on name `particles` and the error codes 2700 to 2799.
- The add-on takes the water, the wind and the ground by their shape, so it imports none of those packages.
- `docs/api/particles.md` holds the options. Nothing that walks through the leaves moves them. A gust after a camera cut lifts leaves only where the maps are ready, so there the leaves depend on the frames since the cut.
