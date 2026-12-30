# D-274: The far vegetation impostors

Status: decided. The owner ruled the record stands, on the auditor's reading that its split of
responsibility is the right one. Built for this record: the cards' three-view blend and
their relight from stored normals (`3a75764e5`), the two atlases and `encodeImpostorSurface`, the
per-copy turn with the card's upright frame, and the bake helper that fills both atlases. Built by
the far-tree task beside it: the hand-over band, `handOverToCards`, in the impostors add-on.
Built with this record's shadow method: a custom material's caster tests the coverage that its WGSL
names, a masked card cuts its crown out of its shadow, and a card that receives shadows reads them
at the surface that its stored depth shows. Task: M3-L4, M3-V9.

Summary: A far tree draws as a card from two octahedral atlases: color, and a linear surface of
normal, depth and distance from the outline. The card stands upright, turns to the eye, blends the three cells
nearest the direction and lights from the stored normal. This record keeps that layout and lights
in the object's local frame, so a turned copy lights correctly. The impostors add-on owns
the card, the bake helper and the hand-over, and the code that makes a tree bakes it with the
helper. The card's shadow is cut to its crown and holds still while the light does.

## Question

What should the far-vegetation impostors be, and which package owns them? What do the three-view
blend and the relight still need?

## Rule

- The card must match the mesh it replaces at the hand-over. That is the look bar, and it decides
  between options that differ in the picture (hard rule 40).
- The card's blend costs texture reads for every far tree's pixels. The blend stays only because the
  owner ruled it in and the look needs it.
- Each feature lives in one place. The card, its atlases, its blend, the bake helper and the
  hand-over are the impostors add-on. The code that makes a tree chooses what the helper bakes.
- Both GPU paths draw the same card.
- The far band draws past the shadow's reach, as the demo's cards do.

## Data

| Measure | Value | Source |
| --- | --- | --- |
| The card's texture reads | 6 a fragment: the color and surface atlases at each of three cells, or 2 when one view draws | `cards.wgsl` |
| The card's normal decodes | 3, one for each cell, or 1 when one view draws | `cards.wgsl` |
| The caster's reads | 3 color texels a shadow texel, at the three cells nearest the light | `cards.wgsl` |
| The test atlas | 4 by 4 cells of 32 texels, 128 by 128 texels each, two textures | `impostors-sketch.ts` |
| The demo atlas | 4 by 4 cells of 64 texels, 256 by 256 texels each | `forest.ts` |
| The demo atlas's bytes | 262,144 bytes a texture in RGBA8, 524,288 for the two | the size above, four bytes a texel |
| The preset atlases | 5 by 5 at 800 KiB, 7 by 7 at 1,568 KiB, 9 by 9 at 2,592 KiB, and 12 by 12 at 4,608 KiB, both atlases in RGBA8, the same on every device | the bake page at every grid, runs `20261030-071918-impostor-bake`, `20261030-071952-impostor-bake` and `20261030-072140-impostor-bake`. The bake packs four bytes a texel, an sRGB color and three surface codes, so the far-tree task's estimate of about 1.6 MB and 9 MB counted eight bytes a texel (RGBA16F) and is twice the atlas that a preset builds |
| The card against the mesh at the switch | not measured | the image test `impostor-turn` |
| The hand-over's dithers | one visible: the mesh's range edge. A custom material fades at its band edges too, so the cards start a fifth of the switch early and finish their own fade-in before the mesh's fade-out begins | `fades_its_way` in `levels.rs`, `FADE_BAND` in `null3d-core`, and `handOverToCards` |
| The bake at each preset on a MacBook Pro M3 Max | conifer, birch and oak: Low 177, 44 and 60 ms; Medium 313, 84 and 118; High 518, 138 and 195; Ultra 924, 241 and 342. The page took 3.16 s for all twelve bakes | `impostor-bake` plan, run `20261030-071918-impostor-bake`, Chrome 156 on WebGPU |
| The bake at each preset on the iPad Pro 13 | Low 112, 39 and 41 ms; Medium 221, 54 and 77; High 303, 87 and 124; Ultra 535, 155 and 217. The page took 1.96 s | `impostor-bake` plan, run `20261030-071952-impostor-bake`, Safari 26.6.1 on WebGPU |
| The bake at each preset on the Galaxy S25 | Low 150, 36 and 50 ms; Medium 245, 66 and 94; High 411, 111 and 157; Ultra 740, 200 and 283. The page took 2.54 s | the same run, Chrome 152 on WebGPU |
| The bake at each preset on the Galaxy S24 | Low 293, 54 and 72 ms; Medium 384, 99 and 141; High 643, 164 and 234; Ultra 1,158, 297 and 426. The page took 3.97 s | `impostor-bake` plan, run `20261030-072140-impostor-bake`, Chrome 152 on WebGL2 |
| The first use of a scene of three tree kinds at Ultra | 1.51 s on a Mac, 0.91 s on the iPad Pro 13, 1.22 s on the Galaxy S25 and 1.88 s on the Galaxy S24, in one blocked main thread: one synchronous block a tree kind, and nothing hides it | the four rows above, summed. The bake runs on the CPU, so the display rate and any GPU timer do not touch these figures |
| A turned copy's light | matches its mesh within the atlas's resolution | `impostor-turn`, `impostor-turn-sun-back` |
| The card field's GPU cost, 152 cards at 1600 x 900 on a Mac, preset High | WebGPU 1.02 ms, compatibility mode 1.02 ms, WebGL2 1.34 ms a frame | `NULL3D_IMPOSTOR_COST=1 bun run test:browser -- impostor-cost.spec.ts` through the heavy queue, from the driver's own timestamps |
| The whole frame with the cards, the same run | 1.22 to 2.51 ms of GPU time with the cards against 0.20 to 1.17 ms with them hidden; 16.67 ms interval, 0.12 to 0.16 ms CPU. The interval is the headless display's cap, so it is not a figure | the same |
| The card field on the iPad Pro 13 at Medium, 152 cards, 1032 x 1264 at 2x | WebGPU 7.38 ms, compatibility mode 9.43 ms a frame. A second run measured 6.96 and 9.24 ms. That is close to half of a 60 Hz frame's 16.67 ms. WebGL2 gives no GPU timer, and its 15.5 ms interval is the display's cap | `impostor-cost` plan, run `20261030-065625-impostor-cost` |
| The card field on the Galaxy S25 at Low, 152 cards, 360 x 621 at 3x | WebGPU 4.39 ms, compatibility mode 4.26 ms a frame. A second run measured 4.33 and 4.33 ms. The GPU timer gives the figures. The display ran at 30 Hz, so the 33.3 ms interval is its cap. WebGL2 gives no GPU timer | the same run |
| The cards on a phone and a tablet | the five tests passed on the iPad Pro 13 on WebGPU, compatibility mode and WebGL2, and on the Galaxy S24 on WebGL2; the S24 has no WebGPU or compatibility mode | the checks plan, 2026-10-29, runs `20261029-073419-checks` and `20261029-073908-checks` |
| The card field on the Galaxy S24 | this device gives no usable figure: its WebGL2 path has no GPU timer, and its display runs at 30 Hz, so the 33.3 ms interval is the display's cap and says nothing about the cards | `impostor-cost` plan, run `20261029-091347-impostor-cost` |
| The blend's cost against one view | Mac: 0.15 ms on WebGPU, 0.16 ms in compatibility mode and 0.20 ms on WebGL2. iPad at Medium: 0.00 ms on WebGPU, inside the round-to-round spread, and 0.47 ms in compatibility mode. Galaxy S25 at Low: 0.53 ms on both WebGPU paths | the same runs |
| The impostors demo's frame time, MacBook Pro M3 Max at 120 Hz | the display's rate held at every preset. GPU time per frame on WebGPU is 4.19, 5.24, 5.96 and 6.62 ms from Low to Ultra, in compatibility mode 4.39 and 4.19 ms, and on WebGL2 4.59 and 10.15 ms. D-241 has no Mac row | `impostor-frame` plan, run `20261030-063236-impostor-frame` |
| The impostors demo against D-241's forest ceilings, iPad Pro 13 at 60 Hz | holds every forest row the tablet has: Low WebGPU 15.62 against 15.6, Low compatibility 15.68 against 15.6, Low WebGL2 15.52 against 15.5, Medium WebGPU 40.43 against 54.8, Medium WebGL2 15.56 against 46.6, High WebGPU 48.67 against 67.1, and Ultra WebGPU 50.19 against 71.1. The three Low readings sit at the display's cap, at 60.0 frames a second | `impostor-frame` plan, run `20261030-070320-impostor-frame` |
| The impostors demo on the Galaxy S25 at 30 Hz | holds the display at every preset, with a frame interval of 33.32 or 33.33 ms. D-241 has an S24-class forest row only on WebGL2, where Low and Medium hold its 33.3 ms. The WebGPU GPU time is 19.73, 22.58, 24.58 and 28.05 ms from Low to Ultra, and compatibility mode 19.66 and 21.30 ms | the same run |

How the data was produced: the shader's texture reads and normal decodes are read from its code, and
the atlas sizes from the code that makes them. The bake's times and memory were measured with the
bake page on a Mac, the iPad Pro 13, the Galaxy S25 and the Galaxy S24. The card field's cost was
measured on a Mac's GPU in a quiet window, in the heavy queue,
and on the iPad and the Galaxy S25 with the cost page. The demo's frame time was measured with the
demo page at each preset that a GPU path draws, on a Mac, the iPad and the Galaxy S25. The pictures
are the image tests that this record names.

## Look

The image reference `impostors` shows 21 cards over a plane, with three merged panels in front. Each
cell's color follows the direction its view was drawn from. The cards therefore show a smooth ramp
from one side of the grid to the other. Neighboring cards differ continuously, which is what the
three-cell blend gives. A single-view card would show the ramp as bands. The test does not show the
old hop, because the atlas has no flat cell colors.

The demo reference `demo-impostors` shows a pine forest at sunset, with the far band drawn as cards.
The far trees read as trees, and no seam between the middle band and the cards shows at 320 by 180
pixels. The picture is a still, so it cannot show a hop, a shimmer or a change of light.

`impostor-handover` puts each card beside the mesh it replaces, inside the hand-over band, so the
pair can be compared at the switch. `impostor-turn` puts the two side by side at one camera, and
`impostor-turn-azimuth` does at a camera 65 degrees around the row. Every card there sees the eye
far from the world's forward, so a card that turned its stored normal by the card's own frame would
light a different side of its crown than its mesh does. The stored normal turns with the tree's turn
alone, so the pair matches at every camera.

The image reference `impostor-handover` shows a row of pines at the hand-over distance: each draws
as its mesh and as its card at one place, the mesh's pixels dither out over the card's full crown,
and no background shows through a crown. A card that faded at the same time as its mesh would drop
the pixels that its mesh's dither drops too, and the picture would hold dots of the background. The
cards start early enough that their own fade finishes behind the full mesh, so the reference holds
only the mesh's dither.

The demo's cards stand past its sun's 120 m reach, which is decision 7's rule and the reason its
picture has no card shadow: the cards begin at 420 m. The picture test below shows the method at a
reach that covers its cards.

The image reference `impostor-shadow` shows a row of cards over a ground plane, with a second batch
of the same cards that only the sun draws. Each card's shadow holds the crown's shape, so a card
cuts its own shadow at the coverage that the bake stored. Each shadow tapers from the trunk to the
crown's tip and carries the branch tips' ragged edge, where a whole quad would cast a straight-edged
parallelogram. Every card stays lit where the sun reaches
it, because its shadow lookup reads the surface that its stored depth shows rather than its own
plane. A regression to either fault changes the picture: a solid rectangle of a shadow, or a card
that darkens itself.

## Decision

1. The layout is two textures on one grid of views. D-151's add-on form stands, and decision 11
   places its views. Its open item, the three-view blend, is built. The card now draws with the package's own material in
   place of the sprite batch that picked one frame. The color atlas is sRGB, and its alpha holds
   the normal's part toward the viewer. The surface atlas is linear. Red and green hold the normal's
   parts across and up the picture (decision 17). Blue
   holds the point's depth from the view's front to its back. Alpha holds the distance from the
   view's outline (decision 16). Both carry mip levels, and decision 20 sets how far down a card
   reads them. No texel holds a roughness. The bake gives the cards one roughness: the parts'
   roughness, each weighted by the share of the views that it covers. A crown of glossy leaves then
   keeps the share of the sun that its highlights take, where a fully matte card is darker in the
   sun than its mesh.
2. The card lights in the object's local frame. The card stands upright and
   turns to the eye about the world's up, so its quad's frame is the camera's frame kept level; the
   quad carries the world's up rather than the camera's, because a tree must stand as its mesh does,
   and `camera.view` alone would tilt it as the camera looked down. That display frame is not the
   frame that lights the card. The stored normal and the direction toward the eye are taken to the
   world by the tree's own turn alone, and the cell pick reads the eye in the tree's frame. The
   camera's azimuth enters neither, so a camera that moves around a tree leaves the tree's light
   where the sun puts it. Turning the normal by the card's own frame instead adds the camera's
   azimuth to the tree's turn, and a copy then lights a side that its mesh does not: the error
   grows with the camera's angle from the world's forward, and no cell resolution bounds it. The
   bake stores the mesh's own normal, in the frame that decision 17 gives. On the back face of
   a part that draws both sides, it turns that normal toward the eye, as the engine's materials
   turn it, so the card lights each leaf from the side that the eye sees.
3. The three-view blend stays. The shader weights the three cells of the square that holds the
   direction. The two triangles of that square agree on their shared edge. The color is therefore
   continuous across a cell boundary. A single view would hop, and the blend removes the hop. The
   sprite path that picked one frame is no longer the card's path.
4. `createImpostors` takes a turn for each card, through the batch's row values. The shader turns the
   direction before it picks the cells, and it turns the stored normal by the same value. The turn is
   this record's card work, with the light kept in step.
5. Ownership: the impostors add-on owns the card, the two atlases, the blend, the normal's frame, the
   depth's meaning, the turn, the bake helper that fills the two atlases, and the hand-over band.
   The code that makes a tree bakes each of its variants with the helper, which takes the variant's
   mesh parts and bounds.
6. The depth stays in the surface atlas. The far-tree task reads it for the receiver offset of its
   shadow method. This record does not read it for parallax. A parallax shift would move texels across
   cell edges, and no picture shows a parallax fault at the distances the cards draw.
7. The cards take no shadows unless a sketch asks. They draw past the shadow's reach, where the mesh
   they replace draws nothing either. A card inside the reach draws as the cast-only caster of
   decision 9, which faces the light and leaves the far cascades cached, and a card that receives
   shadows reads them at the surface that it shows.
8. The bake draws on the CPU, not with the engine's scene passes as the plan's design expects. The
   atlases must come out identical on WebGPU and WebGL2, because the same scene then draws the same
   card and one reference can hold both paths. A scene pass draws the scene's sun, fog and
   environment into the atlas, so each path would bake a different picture, and a bake that wants no
   light must undo them. This record stores the colour unlit and relights in the card's shader, so
   the bake needs no scene light at all. The work runs once at first use, which hard rule 42 leaves
   in TypeScript because it is not a frame loop. That first use is a stall a visitor meets: the bake
   is one synchronous block a tree kind on the main thread, and nothing in the impostors add-on
   hides it, with no progress line and no placeholder. At the Ultra grid the three kinds take 1.5 s
   on a Mac and 0.9 s on the iPad Pro 13. They take 1.2 s on the Galaxy S25 and 1.9 s on the
   Galaxy S24. A scene that cannot afford the S24's stall bakes one kind a frame, or holds its far
   band as meshes until the bake ends. The add-on offers no help for either.
9. The card's shadow method is built, as decisions 6 and 7 leave it to the far-tree task. A card
   that casts draws as a cast-only caster, inside the reach, and faces the light. The engine
   capability that the caster needed is built: a custom material may declare
   `fn coverage(input: SurfaceInput) -> f32`, the opacity that its shadow caster tests, and its
   caster builds then keep the material's mask bit and run a fragment stage that drops each shadow
   texel the cutoff leaves out. The build's rule that no caster holds the mask bit changes with
   this: the pair is allowed, and only a material's own choice asks for it. The table of pairs that
   no build holds together falls from 56 to 55. The freed combination is a custom material's caster
   build with the mask bit, which `material.rs` makes from the lit template's caster variant for a
   material whose WGSL declares both a mask and a coverage function, on the WebGPU path and on the
   WebGL2 path, whose caster variant takes the same targets. No engine template asks for both bits:
   the shadow depth template's casters name `CASTER` and never a mask, and the cut-out templates
   test the mask and name no `CASTER` bit. So no standard material's caster gains a coverage stage,
   and a WebGPU caster asks for a fragment stage only where its material declares a coverage
   function. A development build refuses a coverage function on a material that is not masked,
   since the caster would test no cutoff and cast the whole shape. A card draws both faces: the
   shadow pass culls the front faces of single-sided
   geometry, so a flat card drawn from one side would be culled whole and cast nothing, and the
   card's own material is double-sided to leave its back face to the caster. The flag is the
   material's, so both faces draw in every pass: the main pass costs the same, because a card that
   turns toward the eye has every triangle facing it, and the one behaviour that changes is a card
   seen from behind, which now draws instead of vanishing. Nothing meets that today, but an add-on
   that turned a card toward one eye and drew it from another would. A card inside the
   reach draws as a second batch with `castShadows: true` on a layer that the sun draws and no
   camera does, so the camera pays nothing for it. The card's material declares `castsStill: true`,
   so its vertex offset turns the caster toward the light without marking the batch a moving
   caster, and a far cascade keeps its layer while the sun stands still. A scene that turns its
   cards itself, frame after frame, moves the caster while the light stands still, and the far
   cascades then keep a stale shadow: the add-on's `castsStill` option, true by default, lets that
   scene withdraw the claim. The caster reads the coverage from the direction toward the light,
   from the same three cells that the card blends, so the shadow does not step as the sun turns. A
   card that receives shadows (`receiveShadows: true`) moves its sun lookup to the surface that the
   surface atlas's stored depth shows, along the view, scaled by the card's depth. Its own caster is
   one flat sheet through the picture's middle, square to the sun, which leans over the lower half of
   the crown under a high sun. So the lookup also moves along the sun's ray until it reads from in
   front of that sheet, by the object's half depth at the most. The ray keeps the lookup at its place
   in the shadow map, and it changes the depth alone. A caster in front of the sheet still shades
   the card, and one behind the sheet, inside the object's bounds, is missed. The move reads nothing
   more and holds no value of its own in the shader's group. It stays inside a cascade's depth range,
   whose box reaches toward the sun by at least the shadow distance. The card leaves the contact
   shadows' march out, as a leaf card does, because the march takes its flat quad for a solid wall.
   The vertex offset reads the frame's camera the way the lit
   template does, so an orthographic cascade turns the card toward the light and a perspective
   camera turns it toward the eye.
10. The hand-over moves a tree with one visible dither. `handOverToCards` ends the mesh batch's
    range at the switch distance and starts the card batch a fifth of the switch before it. The
    engine gives a draw range's edges a dithered fade over the last 8 per cent of each edge's distance.
    A custom material takes that fade as the engine's own templates do, because a custom material's
    levels fade too. The mesh and the card are different sources, and the dither's phase is a hash of
    each copy's source, so their phases differ. Were the two bands to overlap, each would drop part
    of the pixels that the other drops too, and about a third of the crown would show the background.
    The card's lead therefore ends the card's own fade-in at 0.864 of the switch, before the mesh's
    fade-out begins at 0.926. From there the card stands at full coverage behind the mesh. The
    mesh's dither alone thins the tree out, and each pixel that the mesh drops shows its card. The
    lead also covers the difference between the two batches' bounding spheres, since a card's corner
    lies farther from its origin than the plant's own vertices do. The demo that draws the cards
    keeps its held picture within its reference's 0.1 per cent line, so the added far shell changes
    fewer than one pixel in a thousand of it, and the frame figures that this record lists keep
    their headroom.
11. The views cover the upper half of the sphere about the vertical axis. Straight up folds to the
    square's middle and the horizon to its edge. The views stand on the grid's lines, so the outer
    ring of cells looks along the horizon. A five by five grid holds 16 level views, 18 to 27
    degrees apart. It also holds 8 views 45 to 55 degrees up and one from straight above. A far
    tree is seen from about level and from every side, and a camera below the horizon sees the
    level views. D-151's fold of the whole sphere about the front axis gave level views to the
    front half of the horizon alone. From behind, a card showed views 18 degrees up, and their
    canopy top made a flat crown look like a dome.
12. The card turns the picture of the view from straight above by the eye's heading before it
    reads it. That view has no upright, so the bake lays its picture with the object's +x up.
    Unturned, the picture lined up with its mesh from one side alone. On five by five it enters
    the blend from 55 degrees up and carries most of it from 82.
13. The card does not cut the blended coverage of its three views. Such a cut shows the heavier
    view's outline: the stone pine's cover steps 43 to 56% between 24 and 26 degrees. A random pick
    of one view for each pixel steps 8.9% there, but leaves dots about the tree. Decision 16 gives
    the rule that the card uses. A seven by seven grid at the same atlas size moves the wobble
    between cameras without lowering it, so the grid stays five by five and keeps the sharper
    picture. The staged
    check judges a card's step against the narrow-lens target's own step for the same plant, turn
    and height, because the target itself moves 9.1% at one stone pine step: the 5% absolute bar
    is below what a 2-degree check resolves on that plant, and two renders of one pose are
    byte-identical, so the wobble is fixed sampling error rather than flicker.
14. The bake centers every view on the middle of the object's bounds, not on the vertical axis
    halfway up to its top, and the card file stores that middle as an offset from the origin. The
    card turns the offset by its own turn and scales it with its own scale, so the picture sits
    over the crown that it replaces: a plant that reaches below its origin no longer stands too
    high, and the stone pine's leaning crown no longer sits beside its trunk. Centering the picture
    on the crown also keeps the crown's texels: the axis bake grew the picture to hold the space
    between the axis and the crown's far side, and 79 to 98% of its texels lay on the crown. The
    picture's width holds the bounds' widest reach from the middle's vertical axis, its height the
    sphere about the middle that holds the bounds, and `size` and `depth` keep their meanings. The
    file format is version 4, and every file of it carries the offset: a file without one is
    refused, so a stale bake cannot pass as a current one. The previously published versions are
    refused as they were. The batch's culling sphere adds the offset's own length to the picture's
    reach, since a picture centered off the origin stands farther from it.

15. The card keeps its five by five view grid at 128 texels a view, and the staged check's two
    height limits are accepted as they stand. The check draws the card and a narrow-lens render of
    the same plant at camera heights from 0 to 60 degrees. The step rule, which measures the cover
    change between neighbouring heights, passes for every plant: no step passes 5%, or the plant's
    own largest target step, apart from one isolated oleander cell at 5.1%, whose pictures show
    only pixel dither and a 2.2% change of the plant's mask. The cover against the target misses
    the 5% mean and 10% single-turn bars at some heights: the stone pine reaches +11.0% mean at 15
    degrees and +14.4% at one turn, the cypress +21.9% at one turn at 60 degrees, and the lit gap
    at 60 degrees reaches +40.2% for the oleander. A seven by seven grid at 128 texels a view, in
    an 896-square atlas, did not lower the 15 and 20 degree misses (the stone pine grew to +13.1%
    and +13.2%), made the stone pine's lit gap worse, and doubled the card's download, so it was
    reverted. The owner accepted these limits as the cost of 25 views at this size.
    The step rule stays the gate for the hand-over, because it measures the change that a person
    sees as the camera moves; the height figures record the density and brightness differences
    that remain at single angles.
16. The card blends the outlines of its three views as distances. A random pick of a view leaves a
    thin cloud of dots about a tree wherever the three outlines differ, and it stands for as long
    as the camera rests. Two changes cure it. First, each view is stretched up or down to the
    height that the tree has from the eye, from the bake's size and room, since a tall tree is
    shorter in a view from above. Second, the surface atlas's alpha holds each texel's distance
    from its view's outline, in place of a second copy of the coverage. The card blends the three
    distances by the views' weights and cuts once. The colour, the normal and the depth blend by
    the same products, so a view that is empty at a point gives it nothing.
    A calculation with the Island's baked cards, all with the stretch, compared the rules. The
    first figure is the lone dots as a share of the tree, the mean over the angles. The second is
    the most cover that changes in one degree of climb:

    | Rule | Cypress | Stone pine | Olive |
    |---|---|---|---|
    | Pick at random | 6.9%, 2.3% | 54.9%, 2.8% | 23.6% |
    | Pick over a narrow band | 3.3% | 26.1%, 6.8% | 9.8% |
    | Cut of the blended coverage | 1.4% | 12.8%, 84.0% | 3.4%, 16% |
    | Nearest view alone | 1.5% | jumps by 115.7% | |
    | Blended distance | 0.9%, 2.4% | 8.3%, 5.6% | 1.6%, 1.5% |

    The plain distance had two faults that these figures do not show. It cut the foot off a thin
    trunk, so a far pine floated over the ground: a trunk three texels wide lies at most a texel
    and a half inside its outline, and far outside in the next view, so the blend lost it. And a
    wide flat crown changed by a fifth of its cover in one degree of climb. Two changes to the
    stored distance cure both. Inside the outline it counts against the thickness of the part
    there, so a trunk's middle weighs as much as a crown's. And it runs an eighth of the view's
    side in place of a sixteenth. A calculation gave, at the worst angle, the part of the tree
    that is missing at the foot, up to 40 degrees, and the most cover that changes in one degree:

    | Rule | Flat test tree | Stone pine | Olive | Oleander |
    |---|---|---|---|---|
    | Plain distance, a sixteenth | 14.8%, 22.4% | 14.9%, 5.5% | 11.4%, 1.8% | 7.7%, 3.4% |
    | Plain distance, an eighth | 14.8%, 3.6% | 14.9%, 5.6% | 11.4%, 2.0% | 7.7%, 3.3% |
    | By thickness, a sixteenth | 10.3%, 23.6% | 7.9%, 4.9% | 6.9%, 2.1% | 6.9%, 2.6% |
    | By thickness, an eighth (chosen) | 5.3%, 3.3% | 3.5%, 4.4% | 0.5%, 1.9% | 6.9%, 2.1% |
    | By thickness, a quarter | 0.4%, 2.6% | none, 4.7% | none, 2.3% | 6.9%, 1.9% |

    A quarter widens a flat crown, whose outline then lies further from its mesh's. The price of
    the thickness is a few more lone dots on the olive, 2.3% in place of 1.4%, since thin twigs
    last too. A stretch that lines up the trunk's foot apart from the crown gave a better foot,
    but a flat crown then changed by up to 40% in one degree. One limit remains: halfway between two
    views, a wide flat crown lies up to 26% of its cover off its mesh's outline, against 29% with
    the random pick. More views, or a mesh kept for longer, lower it. Block compression moves texels
    across the outline, 2.5% to 9.2% as many as the tree covers. The card reads six texels a point, as before. Its caster
    reads three in place of one. The file format is version 6, and every older file is refused
    with a message that says to bake it again, so the package holds one way to draw.
17. The atlases store each normal in its own picture's frame, as three separate parts: across it and
    up it in the surface atlas, and toward the viewer in the color atlas's alpha. Each part is
    linear, so a filtered read or a smaller mip level gives the true mean of the normals that it
    covers. The mean is shorter the more they differ, and the shader dims the
    sun by its length. The bake keeps that length from a texel's own samples too. The shader knows each
    cell's direction, so it turns the normal back into the object's frame with no more reads, and
    decision 2 holds from there on.

    Leaves that face apart take less of the sun together than one flat surface does. So the sun's
    diffuse light takes a normal that leans away from the sun until its light is that of the mean.
    The sky's light, the lamps and the gloss keep the mean's direction.

18. The bake matches the card's cover to the object's, and each plant sets its own number of views.
    Two things made a crown of loose leaves too full. A blended distance keeps a leaf that only one
    of three views shows. And the stored distance rises faster inside an outline than it falls
    outside, so the edge's fade over a pixel leans outward. The bake draws cards from its own
    views, with the material's fade, at about the size of the hand-over: at the views and halfway
    between them. It lets the distances outside the outlines fall off faster until the mean cover
    agrees with the object's. A solid crown keeps most of the wide fall-off, which it needs to move
    smoothly. The shader reads nothing more. A calculation with raw Island plants compared the
    cards, cut hard, with pictures of the plants from 289 directions. It gave the cover against the
    plant's own, and the pixels off its outline at 20 to 30 degrees as a share of the plant:

    | Views and rule | Stone pine | Olive | Holm oak | Cypress |
    |---|---|---|---|---|
    | 25 | 135%, 69% | 185%, 120% | 108%, 17% | 105%, 8% |
    | 25, matched | 95%, 55% | 99%, 89% | 101%, 15% | 101%, 6% |
    | 49 | 144%, 60% | 189%, 110% | 107%, 11% | 104%, 6% |
    | 49, matched | 103%, 49% | 107%, 78% | 101%, 10% | 101%, 5% |

    On 25 views, the matched cards of the pine and the olive end their trunks up to 6 and 7 pixels
    too high at the hand-over's size, and up to 3 and 2 on 49. So these two take 49 views, for 3 MB
    more memory each. The others look the same on 25. The price is more change as the eye moves: up
    to 6.6% of the pine's cover in one degree of turn and 8.4% of the olive's, against 5.2% and 4.8%.

    The matching has a price at the foot of a thin trunk, because the trunks of neighbouring views
    then overlap less. The flat test tree with 25 views shows it. Its crown covers up to 18% too
    much without the matching and up to 8% with it, by calculation. In the browser its trunk ends 9
    pixels too high without the matching, 5% of the tree's height, and 14 to 15 pixels with it, 8%.
    So the browser test allows 17 pixels on 25 views: the worst measured value and two pixels for the
    rounding of another GPU. Without the matching, 12 is enough. On 49 views the trunk ends within 3%,
    and that test allows 6 pixels. A tree with a bare trunk under a flat crown takes 49 views.
19. The bake shades the color, and each plant sets its own strength. No part of a card shades another,
    so a high sun lights the whole crown, where the mesh's top leaves shade the others. `occlusion`
    darkens the color in the bake, so the shader reads nothing more.

    A browser test drew the Island's plants and their cards under the Island's own sun and sky, with
    shadows, 80, 40 and 20 pixels tall. The sun stood 49 degrees up at Midday, 38 in the Afternoon
    and 5 at the Golden hour. The table gives the light of the card against its plant's, the mean of
    nine headings about the sun. The plant stands at the card's distance, and a longer lens draws it
    120 pixels tall, because a mesh of 20 pixels loses thin parts between its pixels:

    | Plant, occlusion | Midday | Afternoon | Golden |
    |---|---|---|---|
    | Olive, 0.85 | 1.09, 1.01, 0.98 | 1.14, 1.04, 1.00 | 1.03, 0.95, 0.90 |
    | Stone pine, 1 | 1.12, 1.11, 0.87 | 1.08, 1.07, 0.83 | 1.10, 1.08, 0.74 |
    | Holm oak, 0.8 | 1.05, 0.99, 0.69 | 1.03, 0.97, 0.67 | 0.97, 0.92, 0.59 |
    | Cypress, 1 | 1.07, 1.05, 0.70 | 1.11, 1.09, 0.67 | 1.06, 1.02, 0.67 |
    | Oleander, 0.85 | 1.04, 0.97, 0.90 | 1.15, 1.07, 0.97 | 1.05, 0.96, 0.87 |

    The values hold for the light of decision 22, and for trees whose leaves and cards both draw fully
    matte. At 80 and 40 pixels every mean lies within 15% of the plant's light.

    The olive's leaves shade each other from the sun more than the bake's shade of the open sky holds.
    A longer reach of that shade changes its leaves by 2%, and without more the card is up to 37% too
    bright. So the olive's bake also multiplies the leaves' color, and the light through them, by 0.7.
    The bake tool names this value `sunlit`, beside the plant's occlusion. The oleander's is 0.8.

    The oleander's narrow leaves average away on the small levels of its leaf map, and its broad
    flowers do not. At the level that its distance gives, its card kept few green leaves and 63% of
    the shrub's cover. So its card bakes from the map's fourth level at the smallest.

    A side is the mean of three headings, with the sun behind the viewer, at the side or behind the
    tree. The worst lies within 14% on the holm oak and 24% on the cypress and the pine. The olive's
    lies 32% above the tree with the sun behind the viewer. Against the Golden sun it lies 34% below:
    the tree has a thin bright edge there, which its card does not hold.

    At 20 pixels the plant's own mesh gets brighter, because it stands past the sun's shadows. The
    Island hands its plants over at 40 pixels or more, so no card stands beside such a mesh.

20. Both atlases carry mip levels, and a card reads no level where a cell is under 32 pixels. Without
    levels, a card 20 pixels tall read one texel in six from a cell of 128, so single leaves that
    catch a low sun drew as bright dots. The shader shortens the reads' gradients to keep the limit.
    It takes no more reads and no new value, and an atlas with no levels draws as before.

    The bake stores the outline as a distance, so an averaged level keeps its place. A calculation
    with the Island's plants gives the change of the area inside the outline at each level, the mean
    over the views:

    | Cell | Holm oak | Cypress | Olive | Stone pine |
    |---|---|---|---|---|
    | 64 pixels | +2.7% | +1.1% | +4.3% | +8.3% |
    | 32 pixels (the limit) | +0.4% | -2.0% | +0.5% | +3.0% |
    | 16 pixels | -8.3% | -8.6% | -10.4% | -20.2% |
    | 8 pixels | -27.9% | -18.4% | -31.4% | -53.8% |

    A browser test drew the Island at the Golden hour with the sun ahead, once with every tree as its
    mesh and once with every tree as its card. A dot is a pixel of a tree more than 25 levels above
    the middle value of the 5 by 5 pixels around it. The grain is the spread of a pixel from the mean
    around it, with the sun behind the viewer from a low camera:

    | Trees | Bright dots | Grain |
    |---|---|---|
    | Meshes | 3,512 | 9.0 |
    | Cards with no levels | 5,070 | 10.3 |
    | Cards, down to 32 pixels a cell | 3,291 | 8.5 |
    | Cards, every level | 3,108 | 8.2 |

    Filling every empty texel with its nearest covered one changes the dots by under 1%, so the bake
    stays as it is. The levels take a third more memory: 7 MB for the Island's five plants. The GPU
    makes them as the textures load, so no file changes and the download stays the same.

21. A card of 40 pixels or more is a sheet whose corners move to the crown's stored depth. A flat card
    cuts its neighbor along a straight plane, where two crowns cut each other along their shapes. So
    each corner reads the depth of its three views and moves along its own view ray. The picture
    stays where it is on the screen, and only the depth changes. The reads weigh each view by its
    outline distance, so a corner outside the crown stays on the picture's plane.

    The sheet has nine corners a side. A browser test drew the Island's 242 oaks from above, 700
    meters away, with the sun behind the viewer. It compared each card's brightness with its tree's,
    in levels of 255:

    | Card | Median size of the step | Oaks over 2 levels | Largest step |
    |---|---|---|---|
    | Flat | 4.8 | 83% | 33.3 |
    | Nine corners a side | 4.2 | 78% | 19.5 |

    The oaks' cards are 3.9 levels darker than their trees there, at a mean of 73, which is most of
    the step. The oak's occlusion fits the mean over all headings and hours (decision 19). A lower
    value lightens this view, and makes the oaks too light at 80 pixels. Five corners a side give
    a larger step than nine. With 17 or 65 corners the median changes by at most 0.2 levels.

    Under 40 pixels a card is the flat quad of two triangles, as the sheet's lower level. The
    triangles of the cards in three views of the Island at 1600 by 900 pixels:

    | View | Every card flat | Every card a sheet | Mixed, as built |
    |---|---|---|---|
    | Park | 2,788 | 178,432 | 27,484 |
    | Wide | 41,638 | 2,664,832 | 62,554 |
    | High hill | 36,216 | 2,317,824 | 112,950 |

    A mesh with levels draws nothing where its bounds cover less than the level threshold. The far
    slope of the Island, whose smallest card is half a pixel tall, keeps the same share of dark
    pixels as with flat cards.

    The depth pass, mirrors and probe faces take the same corners as the color pass, since all of them
    draw from a camera. A light's view keeps the flat sheet square to the light, which decision 9's
    shadow lookup needs. The sun sees such a sheet at one depth. So the quad and the sheet cast one
    shadow there but for single texels at the outlines, and the sun's views draw the quad for every
    card, whatever its size in texels. The level says so with a switch of its own
    (`Switch::ErrorFlatToSun`), which reads as an error in the views of cameras and lamps, and as the
    distance 0 in the sun's. Before, a card of 40 texels or more drew 128 triangles into each shadow
    map that it reached.

    A lamp keeps the sheet for a card of 40 texels or more. A card beside a lamp can reach past the
    near plane of the lamp's view, where the caster shader clamps each corner onto the plane. The
    clamp bends the depth of that corner's whole triangle, which is half of a quad. On a test page,
    a quad 4 m from a lamp stored its depth 1 m too far, and the sheet did not.

    A card that blends, and a painted picture with no depth, stay flat too. The corners stay inside
    the bounds of the flat picture, so the culling and the hand-over keep their distances. Larger
    bounds would start the cards after their meshes thin out.

22. A card lets light through its leaves by the engine's own law for thin surfaces. The bake takes each
    part's `diffuseTransmission` and its color, and gives the card one share and one color. Without
    this light a card seen against the sun was up to half as bright as its plant.

    The trunk lets no light through, and no channel of the atlases is free for a mask. The bake knows
    the part of every texel, so it finds the vector that best tells the leaves' colors from the
    wood's: Fisher's linear discriminant over the red and green shares of the linear color. The card
    takes the vector's product with the color that it reads anyway. This costs no read and no texture.
    The shares leave the brightness out, so the baked shade does not move a leaf toward the wood.
    Where the two mean colors lie closer than the color bytes' rounding, the whole card is leaf: a
    vector from rounding alone would put dark speckles on the crown.

    The sun's light from behind fades from the crown's side toward the sun to nothing at its middle, by
    the stored depth. The length of the mean normal dims it too, as it dims the light on the front.
    The sky's light from behind passes everywhere. The fade acts through the light that the shadows
    leave, so a card that receives no shadows passes the sun's light everywhere, as its mesh does.

    The eye stands up to 19 degrees off the nearest view of a five by five grid. A stored normal can
    then face away from the eye. A leaf shows its other side there, so its normal turns about, as the
    engine turns the back of a two-sided leaf. Without the turn, leaves at the crown's rim shone
    against a low sun, as a pale patch much wider than the plant's thin bright edge.

    A solid surface has no other side to show, and a full turn drew a seam at the rim of a smooth tree.
    The card mirrors such a normal across the plane that stands square to the view. The mask of the
    leaves' colors picks the way, and a card with no light through its leaves mirrors every normal.

## Ruled out

- The stored depth in the shader, to move each view's points to the eye's angle. It takes three more
  reads a point. On 25 views it lowered the pine's error, raised the oak's from 17% to 21%, and the
  outline changed by up to 10% in one degree. One depth read shared by the three views made the
  pine jump by 54 to 67% in one degree.
- A short fall-off for every plant. The solid flat test crown then changed by 14.6% in one degree of
  climb.
- A steeper edge in the shader, after the blend. It took 1 to 5% off the cover, and up to 12% off the
  pine's, but left the leaves that one view alone shows.
- The baked occlusion in the color atlas's alpha, to dim the sun on leaves deep in the crown. It was
  judged by its stored values alone, and no picture was drawn. 45% of the lowest quarter of the
  olive's side views, mostly its trunk, fell in the range that dims, so the trunk would darken again.
  A weight by leaf needs a second value, and no channel is free for it: the alpha holds a part of
  the normal (decision 17).
- A share taken off the stored normals toward the viewer and along the vertical axis, set by hand for
  each plant. It corrected the light of a normal of length 1. The mean normal's own length does that
  for every plant, so no plant needs the shares.
- The leaves' spread about their mean normal as a term of the sun's light. It lets leaves catch the sun
  on the side that faces away from it. In the browser test it changes the worst light of a card by
  at most 7%.
- An octahedral code for the normal in two channels. The mean of two codes is not the code of the mean
  normal, and it holds no length. A calculation at 32 pixels a cell gave the cards 0.43 to 0.65 of
  their sunlight with the sun 30 degrees off straight ahead, and 1.08 to 1.18 with it behind.
- A shadow caster with the moved corners. With no shadow from any tree or card, the step at the
  hand-over stays the same, so the flat caster does not make it.
- A normal turned toward the viewer at the crown's rim, and a stronger weight for the nearest view from
  above. Each makes the step at the hand-over larger. In one browser test 68% and 62% of the Island's
  oaks changed by more than 2 levels, against 57% with neither.
- One texture for both atlases. The color needs sRGB and the surface needs linear, and the surface
  needs four channels. Packing them loses a color space or a channel.
- Mip levels below 32 pixels a cell. Decision 20 gives the figures.
- A normal that the card lights in the cell's view without turning it back. It is off by up to half
  a cell's angle, and it cannot follow a copy's turn.
- A single view for each card. It hops, and the owner ruled the blend in.
- The whole sphere of views about the vertical axis. On five by five it holds 8 level views, 45
  degrees apart. It spends 12 of the 25 views below the horizon, where no far tree is seen from.
- A separate card material in the code that makes the trees. It would copy the octahedral fold
  and the blend.
- Parallax from the stored depth in this task.
- Cards that receive the sun's shadows at their own plane. Their world position is the plane, not
  the tree's surface, so the lookup reads the card's own cast: part of the card darkens, by a line
  that moves as the sun does. The stored depth is what places the lookup at the surface that the
  card shows.
- A still card that stops being a caster. A card that does not cast leaves its own ground unshaded,
  and the mesh it replaced did cast. The card casts, cut to its crown, and the engine holds its
  casters still while the light does.

## What a machine run settles

- The image test `impostor-turn` draws three trees as a mesh and as a card beside it, at one camera.
  A turned copy's card shows the same side and the same light as its mesh. `impostor-turn-sun-back`
  moves the sun behind the row, and both sources turn dark. The pieces match within the atlas's
  resolution, which the cells' texels set. `impostor-turn-azimuth` draws the same pairs with the
  camera 65 degrees around the row, where the card's light must stay on its mesh's side.
- The image test `impostor-handover` draws a row of turned pines inside the hand-over band, where
  the mesh's dither and its card share the crown. The crown holds no pixel of the background, which
  settles that one dither moves the tree, and each card shows the turn that its tree has.
  `impostor-handover-strip.spec.ts` walks the camera through the band and compares each card with
  the crown of its mesh: the card that shows the tree's own turn sits closer to the mesh than a card
  turned 60 degrees further, and the two card pictures differ. The unit test
  `the cards' faded edge ends before the meshes' edge begins to thin` in
  `packages/impostors/src/hand-over.test.ts` holds the arithmetic of the lead against the engine's
  fade band. The Rust test `a_custom_material_fades_its_own_levels_and_a_handed_over_card_dithers`
  holds the fact that makes the lead necessary: a custom material's distance-band edge fades, so
  the card would dither at the same time as the mesh.
- The Rust tests `a_still_card_in_a_far_cascade_leaves_its_layer_cached` count the far cascade's
  draws over eight frames, on the WebGPU builder and on the WebGL2 one. A card that claims to be
  still draws it exactly as often as a caster that never moves, and a card that does not claim it
  draws it in every frame. The material test `passes a card's still-caster claim to the core, and
  its withdrawal` holds that the public `castsStill` option sets the core's still-caster flag.
- The `impostor-cost` page draws a full view of 152 cards with the whole batch hidden and shown in
  turns, so the difference is the card batch's frame cost, and then draws the three-view blend
  against one view. On a Mac's GPU at High the field costs 1.02 ms on WebGPU, 1.02 ms in
  compatibility mode and 1.34 ms on WebGL2 at 1600 x 900. On the iPad Pro 13 at Medium it costs
  7.38 ms on WebGPU and 9.43 ms in compatibility mode at 1032 x 1264 with 2x pixels. That is close
  to half of a 60 Hz frame's 16.67 ms, so a scene that draws a field of cards at this size spends
  almost half its budget on them on that tablet. On the Galaxy S25 at Low it costs 4.39 ms on WebGPU
  and 4.26 ms in compatibility mode at 360 x 621 with 3x pixels. WebGL2 gives no GPU timer on any of
  the three devices, so its interval is the display's cap and not the cards' cost. The three-view
  blend costs 0.15 to 0.20 ms on a Mac and up to 0.53 ms on the phone; on the iPad's WebGPU path
  its cost is inside the round-to-round spread. The `impostor-frame` plan then times the demo that
  draws the cards at each preset a path draws. The iPad Pro 13 holds every forest ceiling that D-241
  gives it. The Galaxy S25 holds the display at every preset, and D-241 has an S24-class forest row
  only on WebGL2, where Low and Medium hold its 33.3 ms. D-241 has no Mac row. The figures are in the
  table above.
- The filmstrip `impostor-handover-strip.spec.ts` walks the camera through the hand-over and moves
  the sun around a row of turned pairs, which a still cannot show, and compares the band's turned
  cards with their meshes. Its frames go to `target/filmstrip/` for the owner.

## Consequences

- Code: `packages/impostors/src/surface.ts` states the normal's frame.
  `packages/impostors/src/cards.wgsl` stands the card upright, reads the turn, turns the direction and
  turns the normal, dims the sun by the mean normal's length, tests the coverage that its caster draws, and
  moves its sun lookup to the surface that the stored depth shows. `packages/impostors/src/batch.ts`
  creates the batch with row values, takes the turns, and takes the depth that scales the stored one,
  the two shadow flags and the view count. `packages/impostors/src/bake.ts` fills the two atlases and
  returns the card's size and depth. `packages/impostors/src/hand-over.ts` sets the hand-over band.
  The engine's `crates/null3d-shaders/src/material.rs` builds a custom
  material's caster from its `coverage` function, and `crates/null3d-render/src/frame.rs` routes a
  masked caster through it and keeps a still caster out of the moving list.
- Docs: `docs/api/impostors.md` states the local frame, the turn, the bake, the depth's use and the
  two shadow flags. `docs/api/materials.md` and `docs/shaders/surface-functions.md` state the
  `coverage` function, `Surface.shadowOffset` and `castsStill`. `docs/concepts/lod.md` states that the card is lit by the scene's sun
  and casts its crown. The three.js mapping gains nothing, because three.js has no impostor
  counterpart.
- Skills: the develop skill's impostor and shader notes.
- Two things keep the split honest as it grows. The distance hand-over, `handOverToCards`, lives
  in the impostors add-on, so the impostors demo and any other caller use it with no plant package.
  And the bake helper's public shape stays plant-neutral: it takes mesh parts and bounds, so a
  caller passes no plant's own nouns through it.
- Tests: `impostor-turn` and `impostor-turn-sun-back` draw a turned tree beside its card,
  and `impostor-shadow` draws a row of cards
  beside their cut-out shadows. A Rust test holds a coverage material's caster to its own builds and
  a still caster out of the moving list, and the material build's test holds the coverage function's
  caster builds. The impostor, turn and hand-over pictures are redrawn for the upright frame,
  the bake, the shadow offset and the hand-over's turned trees. The `impostor-frame` plan times the
  demo that draws the cards at each preset a GPU path draws, so the frame check repeats on each
  device. The Rust test `a_still_card_in_a_far_cascade_leaves_its_layer_cached` counts the far
  cascade's draws on both builders, the material test holds the still-caster option's core flag, and
  the strip's turned-band test runs on a computer with a GPU of its own.
- The far-tree task builds the hand-over band and the shadow method. This
  record builds the card, the blend, the normal's frame, the turn and the bake helper, and the two
  tasks do not split the same work twice. The shadow method is M3-V9's, and this record's decision 9
  states the engine capability that it builds.
