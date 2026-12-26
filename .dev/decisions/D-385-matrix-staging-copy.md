# D-385: a frame's matrix uploads read the rows in place

Status: decided and built on the WebGPU path. The WebGL2 path writes its matrices to data textures
and was never part of this choice. Task: engine memory for Island.

Summary: A WebGPU frame uploads world matrices from the rows where the core keeps them, without a
copy in the frame's upload memory. That is safe because the core writes the same rows again only two
frames later, and keeps the rows of a destroyed batch and of a grown scene for as long. The copy cost
48 bytes for each uploaded row, so a frame that uploads every row held its matrices twice.

## Question

Does a frame upload its matrices from the core's own rows, or from a copy of every row that it
uploads?

## Rule

A frame draws only the matrices that it recorded. The thread that draws reads them after the sketch
thread went on, so the memory that a list names must stay as it was until the list has been
replayed. Saving memory may not change what a frame draws.

## Data

The core holds two world buffers, one for even frames and one for odd frames. Frame N + 2 writes the
buffer of frame N again, and it records only once the thread that draws took frame N + 1, which
comes after its replay of frame N. So live rows never change under a frame in flight.

The copy came from a real fault: on Island's second frame, 4,069 of 4,070 matrix rows read zero, and
the culling shader dropped 119 to 163 copies of objects. The copy hid the fault. Its cause, by
reading the code, was the memory of a destroyed batch: the core freed it at once, and new data took
the room while the frame before still had to upload from it. The core now keeps that memory for two
frames.

| Check of the uploads in place | Result |
| --- | --- |
| Batches and objects that are added, moved and destroyed in every frame while the replay runs late, on WebGPU, compatibility mode and WebGL2, in all three threading modes, with and without a lost GPU | Every captured frame shows the picture from before |
| The same memory freed at once, or one frame early, as a planted fault | A Rust test fails |
| Island started live five times on WebGPU without direct draws, at High | No copy dropped in any start, where the fault dropped 119 to 163 |

How the data was produced: `bun run --cwd tests test image/mesh-churn.spec.ts` with the real GPU of
an Apple silicon Mac, in Chrome for Testing 156. The planted faults ran with the tests of
`null3d-core` and `null3d-render`. The five starts
played 20 seconds each at `?demo=island&preset=high&gpu=webgpu&direct=off&bench`, and the run read
the console of the page and of its 19 workers. Other builds ran beside these runs, which measure no
time. The browser tests and the starts ran on f7b7c3a52's renderer, merged with the shared showcase
branch at 9e232af5a.

## Look

The options look the same: both draw the matrices that the frame recorded.

## Decision

Upload in place. The core's rule of two frames covers the whole life of a list, and it already holds
for every other table that a list reads in place.

Rejected: a copy of each uploaded row in the frame's upload memory. It takes 48 bytes for each row,
and a scene that an object joins needs it in the frame that has the least room. It also hides memory
that is freed too early instead of keeping it.

## Consequences

Code that frees or moves a world buffer must keep it for two frames, as the batch table and the
scene do. `mesh-churn.spec.ts` guards this in the browser. The culling shader still counts each copy
of an object that it has no room for, and the console names the count.
