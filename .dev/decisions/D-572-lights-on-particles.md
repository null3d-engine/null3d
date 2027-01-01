# D-572: Point lights that ride on particles

Status: decided. Built: the `lights` option of `createParticles`.

Summary: A particle system owns up to 16 point lights, and the engine's core puts each one on a living particle in every frame, with the particle's color and fade. The particles of the ring are shared out between the lights by number, so a light never leaves a particle that lives.

## Question

How do sparks and embers light the things near them?

## Rule

- The lights reach every material, as any light does.
- No light jumps from one place to another while it shines.
- A held frame depends on its time alone, and the work of a frame runs in Rust (AGENTS.md, hard rule 42).

## Options

| Option | Verdict |
| --- | --- |
| Real point lights on a few particles, placed by the core | Chosen. The clustered lighting takes them as they are |
| A light for each particle, made on the GPU | Rejected. WebGL2 has no pass that writes the light list, and hundreds of lights fill the clusters |
| One light at the middle of the burst | Rejected. It does not move as sparks do, and it stays bright where no spark is |

## Which particle a light takes

The particles are numbered by birth. With a capacity of `C` and `n` lights, every `C / n`-th particle carries a light, and the lights take turns. The ring holds the last `C` particles, so at most `n` of them carry one, and each light has its own. A light moves on when its next particle is born, which is `C` births later. By then the ring has written over the old particle.

The choice reads the count of births and no earlier frame. A choice of the brightest particles was rejected: it changes with every birth, and the lights jump.

The core works out the particle's place with the closed form that sub-emitters use already, and its color from the curves that the shader reads.

## Consequences

- The share of the lights that shine is the share of the capacity that lives. The docs advise a capacity close to the count of living particles.
- A light costs what a point light costs, and casts no shadows.
