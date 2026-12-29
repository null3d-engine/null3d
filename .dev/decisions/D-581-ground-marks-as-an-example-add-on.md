# D-581: Marks in soft ground are an example add-on with a map of depths

Status: decided and built.

Summary: feet and wheels press into a map from above that one GPU pass keeps, and the scene's ground material shades by it. The code is an example add-on. The snow and sand that lie on upper faces are a module of the shader library.

## Question

Snow and sand need two things: a cover on upper faces that no model carries, and marks where something crossed. Where do they live, and how does a mark reach the ground?

## Rule

- A scene that uses neither pays nothing.
- Both draw the same on WebGPU, on compatibility mode and on WebGL2.
- No loop over marks or texels runs in the sketch's thread in a frame.

## Options for the marks

| Option | Cost | Limit |
| --- | --- | --- |
| Decals, one for each print | A box test for each print over each pixel | Old prints must go as new ones come, and no rim or wall catches the low sun |
| A render pass that draws shapes into a height map | A scene, a camera and meshes for the shapes | Every reader builds that scene |
| A compute pass that keeps its state, with a fragment form for WebGL2 | The map's texels, only in frames that press or heal | One level square of ground |

The third is chosen. A mark stays without a cost, and the pass sleeps when nothing moves.

## Decisions

- The map holds the depth and the rim apart, so a wheel that rolls over its own rim presses it flat.
- A footprint stays in the pass's values for four drawn frames, and a wheel's line spans its last four places. The deeper of two marks wins, so a repeat changes nothing, and a dropped frame loses no print and leaves no gap in a track. While all four wheels roll, a print borrows the place of one wheel, in turn. That wheel's next line covers the missed frames as one straight stretch, which only one frame presses.
- The marks heal in shares of a quarter of a millimeter. The map holds half floats, whose steps near 5 cm are 0.03 mm apart. At 60 frames a second, a slow healing in each frame rounds away, and the marks stay for good.
- `start` gives the marks that lie there when the scene opens. A held picture draws one frame alone, so it needs them too.
- The map shades the ground and does not move it. A print is a few centimeters deep, and a low sun on its walls shows it. Moving the ground would need a mesh with vertices as close as the map's texels.
- The cover is a library module and not a setting of the standard material. A setting would add a build of every material for a look that few scenes take, while three functions in a surface function cost only the scenes that call them.

## Data

`tests/image/ground-marks.spec.ts` checks the places, the rims, the ribs, the healing and the start on all three GPU paths. `marks.test.ts` checks the slow healing at 30, 60 and 144 frames a second, feet and four wheels at once, also with a full line of feet on a curve, and a fast wheel. The shader library test compares the cover's three functions with their TypeScript references on the same paths. The time of the pass on a real GPU is not measured.
