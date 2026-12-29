# D-571: Trails as strips between particle records

Status: decided. Built: the `joined` option of the particle buffer, on every GPU path.

Summary: A joined particle system draws one strip: each instance is the stretch between two records that follow each other in the system's ring. The vertex shader works out both ends in closed form, so a trail drifts in the wind, fades and takes light as particles do. No pass and no per-frame rebuild of a mesh is needed.

## Question

How does a trail behind a car, a blade or a jet draw as one smooth strip?

## Rule

- One look on WebGPU, compatibility mode and WebGL2, and a frame's work outside TypeScript (AGENTS.md, hard rule 42).
- A held frame at a given time looks the same whatever frames came before it.
- A scene without a strip pays nothing.

## Options

| Option | Verdict |
| --- | --- |
| A strip between the particle records that exist already | Chosen. A frame uploads its new births, the record that reaches the emitter and the copies at the ring's ends, and every option of the motion, the look and the light works |
| A mesh that the core rebuilds in each frame | Rejected. It uploads the whole trail each frame, and needs a second copy of the motion |
| Stretched quads that overlap | Rejected. Additive quads show a bright bead at each overlap, and a curve shows its corners |
| The wide lines of `createLines` | Rejected for this. They stand still, take one width, and do not fade along their length |

## How it works

The shader reads four records for each stretch: its two ends and the neighbor of each. An end turns across the line from one neighbor to the other. The next stretch finds the same line at that end, so the two share an edge exactly, with no gap and no overlap.

The records form a ring. A vertex buffer cannot wrap around, so the GPU's copy holds the last record again before the first, and the first two again after the last. WebGPU binds the buffer in four slots, one record apart, because an attribute must lie inside its slot's step. WebGL2 allows an attribute past the step, so one slot does.

A stretch draws when both ends live, the second was born after the first, and not more than `joinGap` seconds after it. The first two conditions leave the ring's seam open.

Births come at the emitter's rate, so the newest one lies behind a fast emitter. Each frame therefore writes one record more, a particle born now at the emitter, in the place of the next birth. It counts as no birth, and the next frame writes over it.

Turbulence moves each particle by noise at its birth place and its seed. A strip leaves the seed out, so neighbors wander together. With the seed, the strip tears into a zigzag.

## Look

The strip looks better than separate particles, which show gaps at speed. A strip seen end on narrows to a thread, as every flat strip does.

## Consequences

- Two templates, `particle_strip` and `particle_strip_lit`, load with the first joined system.
- A joined system takes no map: the strip has a soft profile across it.
- Each vertex works out three particles in place of one. A trail has tens of records, so this is small beside its pixels. No GPU time is measured here.
