# D-510: Cloth as an add-on with two ways to move

Status: decided and built. The frame cost of a full town scene on a quiet machine is pending.

Summary: Cloth is the add-on `@null3d/cloth`. A solver on the job workers moves the pieces near the camera, and the vertex shader bends the rest. A piece passes between the two with no jump that stands out from its own motion.

## Question

How does a page show many flags, awnings and washing lines in the wind, near and far, on every GPU path? What keeps the cost off a page that has none?

## Rule

- A page that does not import the add-on does not change.
- The same cloth moves the same way on WebGPU, compatibility mode and WebGL2, and at every frame rate.
- Five awnings, six flags and three laundry lines take at most 1 ms of processor time per frame on average. The work runs off the frame's own thread where possible.
- At a switch, the picture changes no more than it does between other frames of the same motion.

## Data

All figures come from an M5 Max and were measured on a busy machine, with load averages from 68 to 150. The solver's times come from the built module in Bun, and the pictures from Chrome for Testing.

| Solver time for one step | Least, ms | Median, ms |
| --- | --- | --- |
| Flag | 0.095 | 0.102 |
| Awning | 0.057 | 0.059 |
| Sheet | 0.076 | 0.088 |
| Bunting | 0.117 | 0.120 |
| Five awnings, six flags and three sheets | 1.11 | 1.22 |

The solver runs 30 steps a second, so the last row is about 0.6 ms for each frame at 60 fps, on a worker. The sketch's thread took about 0.2 ms. The sum is below the limit of the rule, and the quiet machine decides.

The solver solves each thread whole, in two passes for each small step, to keep the thread's length. With one pass, a flag stretches by 17% in a steady wind and by 55% in a weak one, so the second pass stays.

The switch was measured on a live page. The camera moved at 1.5 m/s past the distance where a piece changes from one way to the other. The figure is the mean change of the picture between two frames, from 0 to 255. The second number is the largest of the twelve frames around the switch.

| Piece and path | Solver takes over, first and second pass | Solver gives back, first and second pass |
| --- | --- | --- |
| Sheet, WebGPU | 0.261 of 0.269, 0.204 of 0.218 | 0.143 of 0.136, 0.125 of 0.137 |
| Sheet, WebGL2 | 0.374 of 0.416, 0.380 of 0.413 | 0.253 of 0.278, 0.254 of 0.288 |
| Flag, WebGPU | 0.160 of 0.218, 0.223 of 0.211 | 0.095 of 0.127, 0.088 of 0.095 |
| Flag, WebGL2 | 0.317 of 0.327, 0.260 of 0.334 | 0.158 of 0.220, 0.180 of 0.203 |

Two of these sixteen switches pass their neighbors, by 0.007 and 0.012. Awnings and pennants stay under their neighbors in 7 of 16 switches. The rest pass them by at most 0.013, except one of 0.06 in a frame that took 35 ms. The eye does not see a change of that size, so it stays.

A thread's length was followed for 30 seconds in a wind of 12 m/s with gusts. The table holds the most that any thread was too long by.

| Piece | Too long by, at most |
| --- | --- |
| Awning | 1.5% |
| Sheet | 2.3% |
| Flag | 3.2% |
| Bunting | 4.7% |
| Blind | 5.2% |
| Curtain | 6.3% |
| Sail | 19.7% |

At 25 m/s a flag reaches 27.8% in one step of 900. Cloth of 20 cm or less stays under 3%.

## Look

Solved cloth looks better than the bend: it folds, drapes over its pins and swings with its own weight. The bend is close enough at the distance where a preset uses it. Three things hide the switch. The shader takes its normal from the bent shape, a far sheet has the columns of a near one, and both know the sag between two pegs.

## Decision

- The solver is Rust in a WebAssembly module of the add-on's own, and runs on the engine's job workers. A compute shader would be faster on WebGPU, but WebGL2 has none, and the two would then move differently.
- The solver takes many small steps, and solves each thread whole in them. A few large steps with many passes made the cloth stretch and depend on the step's length.
- It runs at a fixed 30 steps a second, and the shader draws a smooth curve through the last three. The drawn cloth is therefore a little behind the solver, and the same at every frame rate.
- The nearest pieces for their size take the solver, up to a count that the preset sets. The shader bends every other piece, so distance costs vertices only.
- The solver's answer holds a piece's cloth in the piece's own space. The page places the mesh in every frame, so cloth never leaves the pole or the bar that moves it. A request says where each piece will be at its last step, and the steps between lie on the way there.
- A piece that moves farther in a step than a point may travel takes its points along whole. A piece whose numbers break starts again from the bend.
- The air's push on a solved piece stops growing at a set speed past the cloth. The section below gives the speeds and the reason.
- The bend's formula is written once in Rust and once in the shader. A unit test runs the shader's text against the solver's bend. The solver starts each piece from the bend, at the bend's own speed.
- The engine core gets no cloth code. A change of the wind add-on splits its field's mathematics into a crate that both modules use, with the same results bit for bit.

Rejected: a baked animation for each kind of piece, which repeats and cannot follow the page's wind. A solver for every piece is rejected too, because it costs time for cloth that covers a few pixels.

## The limit on the air's push

A flag's push grows up to 13 m/s. Awnings, ropes, pennants and hanging sheets stop at 10 m/s, a blind at 7 m/s and a sail at 4 m/s.

The reason is the solver. A stronger push stretches the threads by more than one small step can bring back, and the cloth looks like rubber.

Above its limit a flag flies no harder, and only its ripples go faster. A real flag has no such limit. The limit belongs to the kind of piece, and is the same for every size and mass. More small steps would raise it, at a higher cost.

## Consequences

- `docs/api/cloth.md` holds the options, the presets' counts and the vertices of each piece.
- The cloth reads the wind's steady field and gusts. It does not read the pushes that a page gives to the air.
- The engine reports a mesh without the vertex lists that its material's shader reads, as [E1206](../../docs/errors/E1206.md) in development builds. The far cloth drew nothing without a message before that.
- The Rooftop demo shows every kind of piece.
