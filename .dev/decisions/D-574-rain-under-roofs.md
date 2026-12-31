# D-574: Rain that stays out from under roofs

Status: decided. Built: the `roofs` option of the weather add-on's rain.

Summary: A scene gives its rain the roofs as flat rectangles with a height. The add-on hands the four nearest the middle of the 32 m square under the camera to the rain's shader, which draws no drop below them. A scene without roofs draws the shader without the test.

## Question

The rain is one mesh that follows the camera, and its shader drops the streaks from the clock. So it falls through every bridge and awning. How does it learn where the roofs are?

## Rule

- A scene without roofs pays nothing.
- The rain stays a function of the clock and the camera, so a held frame draws the same picture.
- The frame's work allocates nothing.

## Options

| Option | Verdict |
| --- | --- |
| The roofs as rectangles, the four nearest in the material | Chosen. A sharp edge at any size, five vectors, and no texture |
| A map of roof heights, drawn from above | Rejected for now. It takes any shape, but a city of 2 km needs a map of 1,024 texels to a side for cells of 2 m, and its edges show steps |
| A map of depth from above that follows the camera | Rejected. It costs a scene pass while the camera moves. It is the way to take when a scene has roofs of free shapes |
| Rays from each streak at the start | Rejected. The streaks follow the camera, so their places change |

## How it works

The rain falls within about 60 m of the camera. The four roofs are the nearest to the middle of the camera's square, not to the camera itself, so a fifth roof within reach of a camera that stands off its square's middle lets the rain through. A city whose roofs stand farther apart than that keeps out every drop. The start makes a table of the four nearest roofs to each square's middle, for squares of 32 m, so a frame looks them up with no loop over the roofs (AGENTS.md, hard rule 42), and writes the material when the camera enters another square.

The test runs for each pixel of a streak. A streak that crosses a roof's edge is then cut at the edge, where a test for each vertex would bend it.

The material's values hold 32 numbers at most. The rain's own take 12, and the roofs take 20, so there is no room for a fifth roof or a turn.

## Cost

Four comparisons of vectors for each pixel that a streak covers, on every preset, in a scene with roofs. The time on a real GPU is not measured.

## Checked by

`examples/addons/weather/roofs.test.ts` checks the pick, the places without a roof, and that the two rain shaders differ by the roofs' test alone. The picture test `rain-roof` draws a low roof and a high walkway.
