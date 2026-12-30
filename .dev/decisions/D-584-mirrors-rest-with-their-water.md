# D-584: A mirror rests while no camera sees its surface

Status: decided and built in the engine core, for WebGPU, compatibility mode and WebGL2. The GPU time that it saves on a route is not measured yet.

Summary: A reflection pass names the surfaces that show it, and draws only in frames whose cameras may see one of them. The test runs on the CPU before the frame culls, against the view and against the ground's lowest heights. So the first frame that shows the water has its mirror, and no frame waits for the GPU.

## Question

A planar mirror draws the scene a second time. How does it skip the frames whose cameras see no water, without an old or empty mirror in the first frame that shows the water again?

## Rule

1. A frame that shows any of the water draws its mirror in that same frame, also after a camera cut.
2. The test never stalls the CPU on the GPU.
3. It holds for every page, on every GPU path, and for more than one camera.
4. A mirror that rests records no work of its own: no culling, no clouds, no draws.

## Data

| Measure | Value | How |
| --- | --- | --- |
| Frame time of a held view with the sea hidden behind land, with the sea and without it | 66.7 ms and 50.8 ms | One reading each on an M3 Max at 3024 x 1720 on High; the display's refresh steps the times |
| The mirror's own pass in that view | 7.72 ms | The same run, GPU timestamps |
| Seconds of a 246 second flight in which land alone hides the sea | About 14 | Computed on the route from the height field by rays, no GPU |
| Of them, the seconds that the ground test finds | 10.1 | Computed, one degree sectors |
| Frames that the test called hidden and a ray showed | 0 | The same run |
| CPU time of one test where the camera sees water | 5 µs, the median | The engine's own code, built for speed, on a busy Linux server, over a flight across an island |
| CPU time of one test where land hides the sea | 0.23 ms, the median | The same run |
| CPU time of the longest test: a wide view in a bowl with a far rim | About 0.6 ms at the cap, and up to 0.9 ms while other work ran | The same server, a rim 400 m to 800 m out |
| Share of that flight's hidden frames that the cap gives up | None | The same run, with and without the cap |

The flight's place of the ground's cells is a guess in the last four rows, so its hidden seconds differ from the ones above. No phone has run the test yet.

How the data was produced: the two frame times come from the showcase page held at one second of its flight, once as it is and once with the sea's surface off. Taking the sea away also takes its own surface away, so the difference is an upper bound of what this change saves there. The three counts come from a script that runs the test's rules beside rays through the same height field, for each frame of the flight. The script and the engine's test share their rules, not their code.

## Look

The options look the same: a mirror that no camera sees changes no pixel. The rule for a camera cut keeps that true in the first frame.

## Decision

The core tests the named boxes against each view that shows the mirror. First it clips the faces of each box by the view's four sides and its near plane. Then it asks the ground, a pyramid of the lowest height in each cell of a height field.

The walk cuts the ground round the camera into sectors of one degree and walks each one outward in rings. The lowest ground of a ring gives a slope under which every ray meets the ground. The water stays hidden while its highest place in each ring lies under that slope.

One test walks at most 12,288 rings, over all its sectors. Then it ends, and the mirror draws. So the worst case is one capped walk for each mirror and each camera that shows it, in each frame. A ring is no thinner than one of the finest cells that the ground draws. Rings of two cells took a third less CPU time, but found too few hidden views in small scenes. At 8,192 rings, the cap gave up 0.8 of the flight's 5.3 hidden seconds.

The heights that draw differ from the height field where the ground draws wide cells. The walk therefore reads the ground two drawn cells further each way, and the terrain add-on tells the core which cells it draws.

Options rejected:

- **The last frame's depth or an occlusion query.** The answer comes late, so a cut shows an old mirror, and reading it back in the same frame stalls.
- **A GPU test in the same frame.** It has no late answer, but the CPU still culls and records the mirror. It also needs indirect dispatches for the clouds, which WebGL2 has not.
- **The view test in the water add-on.** It helped the river and the lake with one camera, and guessed a turn ahead. The core has the frame's own matrices, so it needs no guess, and serves every page. The add-on's test is gone.
- **Half degree sectors.** They found 10.7 seconds in place of 10.1, for about three times the CPU work.

## Consequences

- `shownBy` and `render.setPassShownBy` name a reflection's surfaces, and `scene.createGroundCover` gives the ground. Without `shownBy`, a reflection draws as before.
- The water add-on names the surfaces of its rivers, lakes and seas. The terrain add-on gives its ground.
- A mirror that another pass or a post effect reads never rests.
- What a building or a tree hides still draws its mirror.
- A reflection's boxes go through the core's staging words and stay there, so water that moves in every frame allocates nothing.
- The unit tests of `sight.rs` check the test against rays over random hills and boxes, and `hidden_mirrors.rs` checks the recorded commands on both frame builders.
