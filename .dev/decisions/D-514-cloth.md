# D-514: Cloth as an add-on with two ways to move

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

A thread's length was followed for 30 seconds in a wind with gusts. The table holds how much too long the worst thread was in the worst step, and in the middle step. The masses are the makers' own unless the table names one.

| Piece | Its limit, m/s | Worst at 1.5 to 3 m/s | Worst at 12 to 30 m/s | Middle step |
| --- | --- | --- | --- | --- |
| Flag, 1.5 by 1 m | 13 | 28% | 34% | at most 7% |
| The same, 0.03 kg | 6.5 | 15% | 25% | at most 1% |
| The same, 0.45 kg | 25 | 36% | 31% | at most 10% |
| The same, 1.5 kg | 46 | 43% | 7% | at most 20% |
| Laundry, 1.3 by 1.2 m | 10 | 1% | 10% | at most 2% |
| The same, 0.05 kg | 3.7 | 2% | 7% | at most 1% |
| Awning, 3 by 1.5 m | 10 | 0% | 1% | 0% |
| Curtain, 2 by 3 m, 0.1 kg | 5.3 | 1% | 25% | at most 7% |
| Blind, 2 by 3 m | 7 | 0% | 6% | at most 2% |
| Blind, 0.5 by 0.7 m | 3.4 | 6% | 11% | at most 3% |
| Sail, 5 by 4 m | 4 | 11% | 21% | at most 3% |
| The same, 0.05 kg | 1.5 | 19% | 19% | at most 2% |
| Sail, 2 by 2 m | 2.5 | 27% | 32% | at most 3% |
| Sail, 1 by 1 m | 1.8 | 23% | 30% | at most 3% |

The worst thread sits at a corner that carries the cloth.

## Look

Solved cloth looks better than the bend: it folds, drapes over its pins and swings with its own weight. The bend is close enough at the distance where a preset uses it.

Three things hide the switch. The shader takes its normal from the bent shape. A far sheet has the columns of a near one. Both know the sag between two pegs.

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

A flag's push grows up to 13 m/s. Awnings, ropes, pennants and hanging sheets stop at 10 m/s, a blind at 7 m/s and a sail at 4 m/s. These speeds belong to the makers' own masses, to a blind of 3 m and to a sail of 5 m.

The reason is the solver. A stronger push stretches the threads by more than one small step can bring back, and the cloth looks like rubber.

The threads hold a pull for each kilogram. So the limit grows with the root of the mass, and for small sails and blinds with the root of the cell's size. One fixed speed let laundry of 0.05 kg stretch by 148% at 20 m/s. Pennants get no higher limit when they are heavy, because their cord is no heavier.

Above its limit a flag flies no harder, and only its ripples go faster. A real flag has no such limit. More small steps would raise it, at a higher cost.

## The small steps of a line

A long line of pennants shook without end in still air. The pull in a line grows with its length squared over its sag. The short cord between two pennants then moves too far in one small step.

- A line takes as many small steps as the root of that pull, times 0.3 m over the gap between pennants. A rope does the same with 0.1 m over the gap between its points. The preset's count is the least.
- At 0.08 m a rope of 8 m with 200 lanterns and no sag still moved 0.26 cm in a frame. An 8 m rope with no sag now takes 5 small steps and not 4, and with 40 lanterns 8 and not 6.
- One rule fits lines of 3 to 130 m, sags of 0.5% to 6%, and gaps of 0.05 to 1 m. All rest in still air, most of them with one small step to spare.
- A line takes at most 16 small steps, and hangs by at least 0.5% of its length. A tighter one hangs deeper than the page asks.

A tight rope that is steep, or that holds many lanterns, flew apart in still air. A straight chain between two pins has no single answer, so the solver divided by almost nothing. Each link of a cord now gives to its pull, as a real cord does:

- A bare rope takes the speed of sound of nylon, 2,000 m/s, which sets how far a pull stretches it. A 60 m rope with no sag grows by 0.05%.
- The cord of a line of pennants takes 16,000 m/s. The rope's value made lines of 40 m and more with no sag move by 1 cm in a frame.

Two other cures were tried. More rounds in each small step cost the same and failed at 60 m. A cord that its own pull makes stiffer shook more.

## Consequences

- `docs/api/cloth.md` holds the options, the presets' counts and the vertices of each piece.
- The cloth reads the wind's steady field and gusts. A gust that the page sent wanes over 8 seconds, by the same function as for the fallen leaves (`Slot::waned` in `crates/null3d-wind`). It does not read the pushes that a page gives to the air.
- The engine reports a mesh without the vertex lists that its material's shader reads, as [E1206](../../docs/errors/E1206.md) in development builds. The far cloth drew nothing without a message before that.
- The Rooftop demo shows every kind of piece.
