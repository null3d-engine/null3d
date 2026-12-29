# D-555: The sky's clouds march in turns while the camera moves

Status: proposed. Built: the turns, the height that the history follows, the cuts and the light's bound. No GPU has drawn or timed them yet, so the speed and the look on a real screen are open.

Summary: While the clouds drift or the camera moves, each frame marches one block of pixels in sixteen, and moves the last frame's clouds in the others. The history follows the camera's climb, and the height near the clouds' bases that a viewer sees. In a CPU model the moving picture then stands as close to a fine one as a full march of each frame does.

## Question

At High, a full march of the sky's clouds takes 42 to 122 ms of GPU time in most parts of Island's route. That is on an M5 Max, at 1512 by 860 points and 2 pixels each. A whole frame may take 16.7 ms ([D-554](D-554-sixty-is-a-floor.md)). How can the march run in flight at that rate, with the same look and at full resolution?

## Rule

- The picture keeps the full resolution, the march's steps and every technique. A difference that nobody sees in motion may stay.
- After a cut the old sky is gone in the first frame.
- A slow machine shows no steps between blocks that a fast one does not show.

## Data

The figures come from a CPU model, not from a GPU. The model holds the layered march with its noise field, its towers and its light march, along Island's real route at 3024 by 1720 pixels. It then runs the history as the shader does. It has one channel of light and a plain haze in place of the sky's tables. It takes 64 steps in place of 32, so that the march's own bands do not hide the history's error.

Each figure compares the last of many frames with a picture of four rays in each pixel, in levels of 255. A view is a window of 336 by 216 pixels on a cloud, scored without its border. "Detail kept" is the share of the pattern of about 4 to 8 pixels that the frame still holds. Mean of the same four views (seconds 85, 99, 135.5 and 161) at 60 frames a second:

| Marched in a frame | Share of the new march | Height followed | Mean age of a pixel, frames | Error (root mean square) | Detail kept |
| --- | --- | --- | --- | --- | --- |
| Every pixel | all | none needed | 0 | 0.50 | 0.98 |
| Every pixel | a quarter | the middle | 3 | 0.24 | 0.96 |
| 1 block in 4 | half | near the base | 6 | 0.32 | 0.94 |
| 1 block in 8 | half | near the base | 12 | 0.40 | 0.91 |
| 1 block in 8, a wider read | all | near the base | 4 | 0.41 | 0.93 |
| 1 block in 16 | half | the middle | 24 | 0.52 | 0.87 |
| 1 block in 16 | half | near the base | 24 | 0.48 | 0.88 |
| 1 block in 16, a wider read | half | near the base | 24 | 0.44 | 0.87 |
| 1 block in 16, a wider read | all | near the base | 8 | 0.44 | 0.89 |
| **1 block in 16** | **all** | **near the base** | **8** | **0.47** | **0.90** |

- **The height.** In 14 views of the route the middle height of the clouds that show is 1.05 to 1.10 km. The layer's body stands from 1.0 to 1.5 km, and the history followed its middle, 1.25 km.
- **The climb.** At second 37 the camera flies fast under near clouds. The detail kept is 0.70 with the middle height, 0.74 near the base without the climb, and 0.81 with it. One march of each pixel lifts it to 0.86.
- **The blocks.** At 60 frames a second, the step across the blocks' borders stands at most 10% over the steps elsewhere, in an error of under a level. At 10 frames a second in the same view, sixteen turns leave an error of 1.09 levels and four turns 0.63.
- **The cost.** One block in sixteen is 6.25% of the pixels. A camera that turns also marches the strip that comes into view, about 1% of the picture in the route's fastest turns. By that share alone the pass would take 3 to 9 ms in place of 42 to 122.
  No GPU has measured it, and the read of the kept pixels adds to it.

How the data was produced: a program outside the repository that copies the shader's march and history to the processor. `CloudHistoryState` ran through its unit tests.

## Look

Every pixel at a quarter share is the closest by a quarter of a level, and it is the form that misses the frame. All forms stand within a level of the reference in most views, and the largest difference of a single pixel is 7 levels in the four views of the table. The chosen form is as close as a full march of each frame.

## Decision

- **The turns.** A frame marches the blocks of its turn among sixteen, and each pixel that the last frame did not see. Blocks that march together stand evenly apart at every number of turns.
- **One march in flight.** Under layered clouds a moving camera keeps one march of each pixel. Each frame reads the history again at a new place, and each read softens it a little. A younger history is therefore sharper and follows sooner.
- **Two under the flat keys.** The layered march starts each ray at the same place in its first step, so one march shows no grain. The flat keys' march spreads its starts at random, so a moving camera keeps two of them.
- **The height.** From below, the history follows the layer's base plus a fifth of its body. From above it follows the middle, as before. The camera's climb moves it as its flight does.
- **Time, not frames.** The clouds may cross 16 pixels in a round. The whole of Island's route keeps sixteen turns at 60 frames a second, and its faster parts take eight or four at 10. Longer frames or a faster flight halve the turns, down to four. With fewer, a slow machine would march more in each frame and grow slower still.
- **A cut.** Clouds that would cross more than 40 pixels in a frame, and a camera that moves farther than a kilometer, start the history again. That frame marches every pixel. Clouds that cross 12 to 40 pixels keep nothing past the pixel's turn in a round of four.
- **The light.** A day that passes keeps the turns, and the light may change by 3% in a round. With a day of 80 seconds the turns are sixteen with the sun above 42 degrees, eight above 20, four above 12, two above 7, and one below.
- **Mirrors.** Each mirror with a history follows the same rules, from one of its own pictures to the next. A mirror that draws once in three frames sees the clouds cross three frames' pixels in one step, so its rounds are shorter and it finds a cut sooner. The camera may cut while the mirror waits: the mirror's first picture after the cut then marches every pixel.
- **The mirror's climb.** The march of every view starts at the camera's own height, not at the height of the mirrored camera. The camera's climb therefore moves the clouds of a mirror with the same sign as those of the sky.
- **The picture's edge.** Every pixel that the last frame did not see marches at once. A slow turn used to stretch the edge into a strip until the block's turn came.

Rejected:

- **Four or eight turns in flight.** Four keep a little more detail for four times the march. By the share of the pixels alone that is 10 to 30 ms, which misses the frame on a fast Mac. Eight stand between. If a real screen shows clouds that go soft in motion, `TURNS` in `cloud_history.rs` is the one value to lower.
- **A wider read of the history**, through six by six texels in thirteen reads. It lowered the error by a tenth at most and kept no more detail, for more than twice the reads.
- **A height for each pixel.** It gained nothing over the one height in the model, and it needs one more history.
- **A blend of half a march**, as the first form had. It holds the old picture for three times as long.

[D-466](D-466-cloud-grain.md) rejects a history of more marches, since clouds off the followed height lag it. That reason holds, and it is why a round is bounded in pixels and a flight keeps one march.

## Consequences

- With a moving sun near the horizon every pixel marches in every frame, as before. The mood of a passing day is therefore no proof of the floor of D-554 at sunrise and sunset. An hour that stands still keeps sixteen turns.
- A near tower's top stands more than twice as high over the camera as the height that the history follows. It lags behind a fast flight past it.
- After a stop, clouds that drift average up to 16 marches again, one more in each round.
- The block of the step holds the climb in the value that was spare.
