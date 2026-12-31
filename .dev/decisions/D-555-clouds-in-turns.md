# D-555: The sky's clouds march in turns while the camera moves

Status: proposed. Built: the turns, the height that the history follows, the cuts, the light's bound and the camera among the clouds. A GPU has timed the turns and drawn a flight. It also timed a rule by the nearest face, which kept itself slow and is gone. The rules for the edge, the cuts, the light, the camera among the clouds and the count by the second wait for the same look.

Summary: While the clouds drift or the camera moves, each frame marches one block of pixels in sixteen, and moves the last frame's clouds in the others. The history follows the camera's climb, and the height near the clouds' bases that a viewer sees. In a CPU model of a flight the picture then stands as close to a fine one as a fresh march of each frame does, and keeps less fine detail. The form before this one marched every pixel and averaged four marches: its error is half as large, and it keeps more detail. A camera among the clouds, and a light that changes fast, still march every pixel.

## Question

At High, a full march of the sky's clouds takes 42 to 122 ms of GPU time in most parts of a long flight over a landscape. That is on an M5 Max, at 1512 by 860 points and 2 pixels each. A whole frame may take 16.7 ms ([D-554](D-554-sixty-is-a-floor.md)). How can the march run in flight at that rate, with the same look and at full resolution?

## Rule

- The picture keeps the full resolution, the march's steps and every technique. A difference that nobody sees in motion may stay.
- After a cut the old sky is gone in the first frame, also when cuts follow each other or a setting changes too.
- A march that makes the frames slow never asks for more of itself.

## Data

The figures come from a CPU model, not from a GPU. The model holds the layered march with its noise field, its towers and its light march, along that flight's real route at 3024 by 1720 pixels. It then runs the history as the shader does. It has one channel of light and a plain haze in place of the sky's tables. It takes 64 steps in place of 32, so that the march's own bands do not hide the history's error.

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
- **A still view.** The same model with the camera held, in a light wind, in up to three of the views:

  | Marched in a frame | Marches in a pixel's average | Error (root mean square) | Detail kept |
  | --- | --- | --- | --- |
  | Every pixel | 4 | 0.17 | 0.98 |
  | 1 block in 4 | 4 | 0.29 | 0.95 |
  | 1 block in 16 | 4 | 0.72 | 0.87 |
  | **1 block in 16** | **1** | **0.49** | **0.98** |

- **A light that moves.** The history's rules, run by a program for a still camera, a sun that sinks through a day of 80 seconds, and 60 frames a second. The figure is how far the oldest light in a pixel's average stands from the true one, for blue light:

  | Sun at | The flat keys' 16 marches, not bounded | The flat keys, built | Layered clouds, built |
  | --- | --- | --- | --- |
  | 40 degrees | 7.8% | 0.7% | 0.4% |
  | 20 degrees | 20.8% | 1.6% | 1.7% |
  | 10 degrees | 30.6% | 1.5% | 0.8% |
  | 5 degrees | 38.3% | 2.1% | 0% |

- **The middle of the pixel.** The march took another place in its pixel each time, so that an average covers the pixel. With one march there is no average, and the place moves by 0.6 of a pixel in the mean. The same model in three of the views, with each march at the middle in place of that: with one block in sixteen the error falls from 0.38 to 0.32 and the detail kept grows from 0.93 to 0.95. With every pixel marched the error falls from 0.42 to 0.20.
- **Close to a layer.** The history follows a height inside the layer, and nearer clouds move past faster. By a layer's settings its tops can stand far over the followed height: 205 meters under the camera for towers up to 2,600 meters, on a body from 1,000 to 1,500. No cloud shows there. The density thins toward a layer's faces, and a tower's more. In the model, over 576 places and cover from 0.2 to 1, the height at which the visible clouds stand:

  | Layer, seen from above | Half stand under | 99% | 99.9% |
  | --- | --- | --- | --- |
  | Cover 0.45, towers in half of the cells | 1.15 km | 1.46 km | 1.62 km |
  | Cover 0.45, a tower in every cell | 1.16 km | 1.54 km | 1.67 km |
  | Cover 0.45, no towers | 1.15 km | 1.26 km | 1.30 km |
  | Cover 1, a tower in every cell | 1.34 km | 1.93 km | 2.15 km |

  A few towers stand higher. In the same model at cover 1 the highest cloud that shows stands at 2.38 to 2.39 km, 86% of the way from the base to the highest top. With a body up to 1.7 km and tops up to 4.5 km the share is 82%, and 99.9% stand under 3.40 km. The model has no storm's anvil, whose flat top spreads at the tower's own height.

  So the nearest tops run ahead by a third to a half of the followed height's own step, not by six times it. The error of the picture, against a march of each pixel in the last frame, in a window of about 250 to 380 pixels on near clouds, with 16 turns:

  | Camera | Speed, frames a second | Mean error, levels | 99 of 100 pixels under |
  | --- | --- | --- | --- |
  | 205 meters over the towers' highest top | 10 m/s, 60 | 0.11 | 0.7 |
  | The same | 40 m/s, 60 | 0.10 | 0.8 |
  | The same | 10 m/s, 20 | 0.32 | 2.2 |
  | The same, a tower in every cell | 40 m/s, 60 | 1.02 | 8.9 |
  | The same, a tower in every cell | 40 m/s, 20 | 4.63 | 39.1 |
  | 20 meters over a layer without towers | 40 m/s, 60 | 0.26 | 1.1 |
  | 20 meters under a layer | 40 m/s, 60 | 0.04 | 0.2 |
  | 100 meters under a layer | 40 m/s, 60 | 0.12 | 0.5 |
- **A march that keeps itself slow.** Two rules came before. The first marched every pixel within 200 meters of a layer. The second let the nearest face of a layer, by its settings, run at most 5 pixels ahead by the end of a round. An M3 Max timed the second at High and 3024 by 1720 pixels, 205 meters over towers: 133 ms a frame with the camera held and 123 to 126 in a flight at 10 meters a second. Without the rule, both take 16.7. The pass takes about 4 ms of its own and 131 ms for all pixels. Four turns therefore take longer than a frame of 16.7 ms, the clouds cross more pixels in the longer frame, and the rule asks for fewer turns again, down to one. From nearly every start that state held. Fewer turns could not have met the bound either: a round never takes less time than one march of every pixel.
  Along the whole flight of the first table, at 10 to 60 frames a second, the built rules take 16 turns in every frame, in the sky and in its mirror.
  The history's rules with that time fed back, for displays of 60, 30 and 10 frames a second, from a whole picture and after one frame of 150, 250 or 600 ms. The turns are the same in all of them, at most two rounds later:

  | Camera and layer | Turns by the face | Turns, built | Share marched |
  | --- | --- | --- | --- |
  | 205 or 250 meters over the towers, held or at 10 m/s | 1 to 2 | 16 | 6.3% |
  | 205 or 250 meters over the towers, 40 m/s | 1 | 16 | 6.3% |
  | 500 meters over them, held or at 10 m/s | 2 to 16 | 16 | 6.3% |
  | 500 meters over them, 40 m/s | 1 | 16 | 6.3% |
  | On the ground, base 200 meters, 200 deep, wind of 6 m/s | 4 to 8 | 16 | 6.3% |
  | On the ground, base 100 meters, 60 deep, the same wind | not run | 8 | 12.5% |
  | 100 meters under a layer, held or at 10 m/s | not run | 16 | 6.3% |
  | 20 meters under a layer, held | not run | 8 | 12.5% |
  | 20 to 100 meters from a layer, or on the ground under a base at 200, 40 m/s | not run | 4 | 25% |
  | 10 meters under a layer 200 deep, 100 m/s | not run | 1 | 100% |
  | Among the clouds, held in a wind or flying | 1 | 1 | 100% |

- **A fast day and a fast climb.** The same machine, with the leap of the light, the climb and the camera's place counted by the frame. One slow frame turns the sun of a 16 second day by more than 3 degrees, or carries a camera that climbs 500 meters a second past two steps of the sky's tables. The history starts again, which marches every pixel, and the next frame is slow for it. The tables take the camera's height one frame late, so the long step of a slow frame arrives in the short frame after it. Counted by the second, with the longer of the two frames for the tables, both keep their turns from every start: four for that day with layered clouds and the sun low, two with the flat keys, and sixteen for the climb.

- **A coverage that eases.** These figures count a change of the coverage 16 times, and the engine now counts it 32 times, so it marches more. The history's rules, run for a day of 80 seconds whose weather takes the coverage from 0.3 to 0.12 and back. The coverage changes in 37% of the frames, by 0.0005 at most. At 60, 30 and 10 frames a second every pixel marches in 21% of the frames, and the mean share of the pixels is 41%. Where each change brings new clouds, it is 46% of the frames at 60, 55% at 30 and all at 10. While a step counted by the frame, every pixel marched in 39% of the frames at 30 and in all at 10. A block's coverage then lags the true one by about as much as the light does.
- **What the model leaves out.** A moving sun, a mirror, a second layer, a camera in the clouds and the flat keys' picture. The rules for them come from the history's program and from reading, not from a picture.
- **The cost.** One block in sixteen is 6.25% of the pixels. A camera that turns also marches the strip that comes into view, about 1% of the picture in the route's fastest turns. By that share alone the pass would take 3 to 9 ms in place of 42 to 122.
  The read of the kept pixels adds to it. A timing on an M3 Max, before the two draws, fits 4 ms for the whole picture and 131 ms for a march of every pixel.
- **On a GPU.** An M3 Max at High and 3024 by 1720 pixels, one view of the route. A mirror and its clouds fell from 40.4 to 22.5 ms, and the flight's frames from about 112 to 96 ms. The camera's own march in the held view stayed at 17 to 18 ms in a frame: a still camera under drifting clouds already took sixteen turns before.

How the data was produced: a program outside the repository that copies the shader's march and history to the processor. `CloudHistoryState` ran through its unit tests.

## Look

Every pixel at a quarter share is the closest by a quarter of a level, and it is the form that misses the frame. All forms stand within a level of the reference in most views, and the largest difference of a single pixel is 7 levels in the four views of the table. The chosen form is as close as a full march of each frame.

## Decision

- **The turns.** A frame marches the blocks of its turn among sixteen, and each pixel that the last frame did not see. Blocks that march together stand evenly apart at every number of turns.
- **Two draws.** A small shader first moves the history at every pixel. The march then draws over the blocks of its turn alone, and over the whole of each square of 32 pixels that holds a pixel which marches out of its turn: at the picture's edge, and in the ring about a light. A graphics card gives every pixel of a shader the memory of its largest branch, so a kept pixel that runs in the march's shader can be dear. The picture is the same bit for bit. In a sample of flights at 3024 by 1720 pixels the march's shader runs at 9 to 12% of the pixels, of which 7 to 8% march. No GPU has timed the two draws yet.
- **One march under layered clouds.** While the clouds drift or the camera moves, each pixel keeps its newest march alone. The layered march starts each ray at the same place in its first step, so one march shows no grain. A march that stands alone passes through the middle of its pixel. Each read of the history softens it a little, and an older march stands where the clouds were. A younger history is therefore sharper and follows sooner. A flight and a still view keep the same count, so the clouds do not go soft when the camera stops.
- **More under the flat keys.** Their march spreads its starts at random, so a moving camera keeps two of them, and a still view up to 16.
- **The height.** From below, the history follows the layer's base plus a fifth of its body. From above it follows the middle, as before. The camera's climb moves it as its flight does.
- **By the second, not by the frame.** The clouds may cross 16 pixels in a round at 60 frames a second. Faster clouds halve the turns, down to four. A slower frame counts as the many frames of 60 a second that it lasts, up to a quarter of a second, which is the longest step of a sketch's clock. So the turns follow from the speed of the clouds alone. A bound by the frame's own pixels took fewer turns on a slow machine, which made each frame march more: the machine grew slower, and a march that alone made the frames slow kept them slow. A display of more than 60 frames a second counts its own frames, so its rounds can only be longer. The same holds for the light, for the coverage that eases, for the 40 pixels of a cut, for the 3 degrees of a leap of the light, for a climb and for the camera's place. A view whose speed stands right at a bound may take the turns of either side. The seconds are those of the sketch's clock. A page that moves the sky by a clock of its own while that one stands makes the bounds count by the frame.
- **A cut.** Clouds that would cross more than 40 pixels in a frame of a sixtieth of a second, and a camera that moves farther than a kilometer in that time, start the history again. So does a climb past two steps of the sky's tables in that time, since the tables light the clouds. That frame marches every pixel. Every cut does so, whatever the frames before it did: the history stands in other places, and the frame costs the same either way. Clouds that cross 12 to 40 pixels keep nothing past the pixel's turn in a round of four. Where such a step comes inside a round, the blocks that had their turn wait for the next round, which keeps nothing either. Clouds that stop before every block marched again, as on a page that pauses, start the history again at the stop. Where a light that changes faster cuts such a round short, the next round keeps nothing either.
- **The light.** A day that passes keeps the turns, and the light may change by 3% in a round at 60 frames a second. The marches in a pixel's average may change it by about as much together, so the average follows the sun. With a day of 80 seconds at 60 frames a second, layered clouds take sixteen turns with the sun above 42 degrees, eight above 20, four above 12, two above 7, and one below. The flat keys keep two marches at least, so while the light moves their rounds are half as long, and in that day they never take sixteen.
- **A leap of the light.** A sun or a moon that turns more than 3 degrees in a sixtieth of a second starts the history again. A slow frame allows as many times more as it lasts longer. A turn over 3 degrees in one slow frame can be a fast day or another hour. While the clouds move, it keeps the turns that its speed allows, and nothing of a pixel past its turn. Blocks that wait for that turn hold the light before the step for the rest of the round. When such a step comes inside a round, the next round keeps nothing either. Once the light goes on slowly, that round takes no more turns than the one before it. The old light goes with the rest of the first round and that second one. After a sun that moves by such steps and stops, it is gone in the next frame from 20 frames a second up. Below that it takes up to 0.7 seconds at 10 frames a second where the clouds move fast, 0.1 where they do not. At worst it takes 1 second at 7.4 and 1.75 seconds at 4. A wind of 40 m/s keeps the old light for 0.47 seconds at 15. A light or clouds whose speed makes such a step in a frame of a quarter of a second count as fast, however short the frame is. There the speed alone sets the turns. A limit by the last round would hold a slow machine in its short rounds, and by the frame's own step it would hold one whose long and short frames alternate. Under clouds that stand still every pixel marches at each change of the light, so there more than 3 degrees in one frame starts the history again at every frame rate. A page that sets another hour by day turns the sun by about 15 degrees or more, which marches every pixel at every frame rate.
- **New settings.** A changed setting marches every pixel in its frame, whether that frame keeps the old picture or not. A share kept there would stay in the blocks for whole rounds, about a quarter of a second each. Layered clouds therefore start the history again at every change: one march of them shows no grain. The flat keys do so where they kept their settings for more than four frames before it, which holds for the first step of a setting that eases. The steps after it keep a few frames, since one march of the flat keys is grain.
- **A coverage that eases.** A weather that changes with the hour moves the flat keys' coverage a little in most frames. While the sky's time runs, a step of up to 0.001 in a sixtieth of a second keeps the turns. It counts as a change of the light by 32 times its size, which is what a cloud's edge shows of it, so the same 3% bounds a round. It counted 16 times until the clouds of [D-585](D-585-heaped-clouds.md), whose edges are harder. The thinnest edges show more than 32 times, so there a round may hold 4 to 6%. Every other setting, and a larger step, brings new clouds.
- **Among the clouds.** The history follows one height. A camera inside a drawn layer, its towers too, or with one layer over it and another under it, sees clouds that move at many speeds and both ways. While it moves there, or the clouds do, each frame marches every pixel and keeps nothing. A camera that only turns while the clouds stand still keeps its turns. The towers count up to the `top` that the layer allows, whatever height the clouds that show reach.
- **Close to the clouds.** From outside a layer no rule asks how near its faces stand. The clouds that show stand far inside them, and a rule by the settings' height marched every pixel for tops that are not there.
- **Mirrors.** Each mirror with a history follows the same rules, from one of its own pictures to the next. A mirror that draws once in three frames sees the clouds cross three frames' pixels in one step, so its rounds are shorter and it finds a cut sooner. The time counts for each of the three frames. The camera may cut while the mirror waits: the mirror's first picture after the cut then marches every pixel.
- **The mirror's climb.** The march of every view starts at the camera's own height, not at the height of the mirrored camera. The camera's climb therefore moves the clouds of a mirror with the same sign as those of the sky.
- **The picture's edge.** Every pixel that the last frame did not see marches at once. The last frame saw a place only between the centers of its outermost pixels. A read past them repeats the edge. Where clouds come in by less than half a pixel in a frame, that edge would feed on itself until the block's turn: at the top of the model's picture it cut notches up to 14 pixels deep, with errors up to 43 levels. Where they come in by a few pixels, one column in each frame repeated its neighbour, which left a comb of thin lines up to 400 pixels into the picture, with errors up to 10 levels. Both showed on the GPU too. With the rule, the largest error at the top is 7 levels, as it is elsewhere in that view, and the comb is gone. It marches half a percent more of the pixels in a window at the top edge.

Rejected:

- **A lower ceiling for the towers.** Nearly all clouds that show stand far under a layer's `top`, so a camera held between them and it marches every pixel for little. A ceiling at the height of 99.9% of them would cut that cost. It would also put a camera beside the few tallest towers in turns, where the history moves them against their own way. The table holds one shape of layer and no anvil, so it gives no ceiling that holds for every sky.
- **A smear among the clouds.** The history could go on there at the cost of a flight. In a view between a sea of cloud and its towers, the history moves the towers against their own way.
- **Four or eight turns in flight.** Four keep a little more detail for four times the march. By the share of the pixels alone that is 10 to 30 ms, which misses the frame on a fast Mac. Eight stand between. If a real screen shows clouds that go soft in motion, `TURNS` in `cloud_history.rs` is the one value to lower.
- **A wider read of the history**, through six by six texels in thirteen reads. It lowered the error by a tenth at most and kept no more detail, for more than twice the reads.
- **A height for each pixel.** It gained nothing over the one height in the model, and it needs one more history.
- **A blend of half a march**, as the first form had. It holds the old picture for three times as long.

[D-466](D-466-cloud-grain.md) rejects a history of more marches, since clouds off the followed height lag it. That reason holds, and it is why a round is bounded in pixels and layered clouds keep one march.

## Consequences

- With a moving sun near the horizon every pixel marches in every frame, as before. The mood of a passing day is therefore no proof of the floor of D-554 at sunrise and sunset. An hour that stands still keeps sixteen turns.
- A near tower's top can stand twice as high over the camera as the height that the history follows. It lags behind a fast flight past it. Over a field with a tower in every cell, a flight at 40 meters a second leaves steps at the tops: 9 levels in one pixel of a hundred at 60 frames a second, and 39 at 20.
- **A slow machine.** Its rounds last as many frames as a fast one's, so they take longer. The blocks of a round then hold the light of a longer time: in a day of 80 seconds at 20 frames a second, up to 9% apart in place of 3%, and more at fewer. The clouds off the followed height lag by three times as many pixels. So a day of 80 seconds shows steps of light between blocks on a slow machine. A bound by the frame hid them there, and was the loop itself. A light that stands still or a longer day shows none, and fewer steps of the march make the frames shorter. No setting changes the turns.
- After a stop, the flat keys' drifting clouds average up to 16 marches again, one more in each round.
- A camera among the clouds pays the full march in every frame, up to the layer's `top`, also where no cloud shows at its height. A page lowers that ceiling with a lower `top`, or flies over it. Under a fixed hour a still one paid a share of it before, for a smeared picture.
- Layered clouds under a still camera hold their crisp edges, since each march of a pixel takes the same place in it. An edge has no smoothing of its own from the march.
- The closer a moving camera comes to a layer, the faster its clouds cross the picture, and the more pixels march. Down to four turns that is a quarter of them. A fast flight close under a layer goes past that: its clouds cross more than 40 pixels in a sixtieth of a second, which is a cut in every frame, and every pixel marches. The model sees it 2 to 20 meters under a base, at 40 meters a second under a layer 60 meters deep and at 100 under one of 200. The cost follows from the speed alone, so a slow frame adds nothing to it.
- **The flat keys under a setting that steps.** A coverage, a density or a sun that a page sets every 6 to 29 frames starts the flat keys' history again at each step, and one march is grain. The pixels marched are the same. The mean grain rises from about 0.7 to between 0.8 and 0.9 of one march's, which holds 1.1 to 1.3 levels. A page that sets the value in every frame, or eases it, sees less. A share kept at each step would leave the old sky in the blocks.
- **A sky whose time stands.** The turns of a changing light need clouds that move. While the sky's time stands, a sun, a moon or a coverage that changes in each frame marches every pixel in each frame, also where the camera turns. Only a camera that flies under or over layered clouds keeps the turns there. A light that stands still costs nothing of this: the camera then turns and flies in turns.
- The block of the step holds the climb in the value that was spare.
