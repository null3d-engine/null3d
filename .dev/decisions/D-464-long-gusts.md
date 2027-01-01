# D-464: Long gusts and a spring-back worked out from their times

Status: decided and built. The wind add-on has long gusts (`setSurges`), and every reader of the field adds them. Plant readers swing back after each gust with `wind_surge_spring`. The creek scene and the plants-in-wind demo use them; the island scene does not. Task: none.

Summary: A long gust blows the same at every place for a few seconds, from a heading of its own. Integer hashes of the seed and the time set its schedule, and readers add it over the grid's air. A plant's swing back is a damped spring's answer to the gust's straight-line rise and fall, worked out at each vertex with no state kept between frames.

## Question

How does the wind blow hard in one direction for several seconds, then calm and turn? Plants must lean into each gust and spring back as it dies, at a cost that every preset can carry.

## Rule

- Every reader of the field shows the same gust at the same time. The readers are the grid's sampling, the steady field past the box, the worker's `read`, `sample`, the grass, the water, the particles and the demos' plants.
- A held frame at one time shows the same gust on every device, from integer hashes (hard rule 29).
- The air keeps its volume: the field's tests hold its divergence near zero, and the grid's pressure step removes any part that does not.
- The spring-back keeps no per-instance or per-vertex state, because [D-420](D-420-wind-on-custom-materials.md) measured and set aside stored branch poses for their cost.

## Data

The reader's added work, counted from the shader source:

| Work at each vertex, at most | Gusts off | Gusts on, no swing | Gusts on, with swing |
| --- | --- | --- | --- |
| Integer hashes | 0 | 5 | 11 |
| Exponentials | 0 | 0 | 8 |
| Sines and cosines | 0 | 2 | 14 |
| Texture reads | 0 | 0 | 0 |

The swing's terms for a corner of the envelope that has not yet come return at once, so a vertex between gusts runs fewer of them. The demos' plant material takes one more hash for its cell's spring rate.

The fifth vector of the readers' settings texture is one more texel of a 5-texel row, read once at each vertex. No grid uniform, pass or texture is added.

How the data was produced: by counting calls in `wind_surge` and `wind_surge_spring`. The unit tests in `packages/wind/src/analytic.test.ts` check the schedule's timing, its headings, its zero divergence and that it repeats for one seed. `packages/wind/src/field.test.ts` checks the worker's gusts against the TypeScript form at every time of the schedule. The tests of `crates/null3d-wind-wasm` and `crates/null3d-render` check that the worker's and the particle core's gusts blow the same everywhere and calm between gusts. The shaders share one form of the gusts, `null3d::air`, and the shader library's GPU test holds it to a TypeScript reference.

## Look

The options differ in look. A gust that blows the same everywhere bends the whole grove at once, and each plant overshoots and swings back past rest. A traveling front would bend the upwind trees first, which looks better for one gust over a wide field. But the grid's pressure step removes the front inside the box, so the near plants would not show it. The uniform gust shows at every distance, so it is the better look of the options that hold the rule.

## Decision

The long gust is uniform in space, set by a stateless schedule, and added on the reader side.

- **The schedule.** Time splits into slots of `every` seconds, stretched to fit the longest gust and its calm. Hashes of the slot number and the seed give each slot's start, hold and heading. A gust rises and falls over 1.2 s each. Between them it holds for `hold` seconds, up to 30% longer or shorter, with a pulse from 0.8 to 1.2 of its strength. At least two calm seconds follow. The gusts turn to the two sides of the wind in turn, by 0.35 to 1 of `turn`, so two gusts in a row differ by at least 0.7 of it.
- **The fall's length.** A damped spring at 0.4 Hz with a damping of 0.2, stepped by numbers over a gust of 4.5 s, swings past rest by 0.21 of its lean after a fall of 1.8 s, 0.35 after 1.2 s and 0.41 after 0.9 s. At 0.55 Hz the figures are 0.08, 0.23 and 0.34. A fall as quick as the rise makes the swing back plain, and the rise and the fall then match.
- **On the reader side.** The grid's 32 uniforms are all in use. A uniform gust has no divergence and no curl, so the grid's steps would only carry it unchanged. Each reader adds it over the grid's air or the steady field instead.
- **The spring-back.** The gust's strength is piecewise linear, so a damped spring's answer to it has a closed form: one impulse answer at each corner of the envelope. A reader works it out for the current slot and the one before. It needs only the time and the plant's own frequency and damping. Against a spring stepped by numbers, the jump at a slot's start is 1.5e-4 of a gust's strength for a tree at 0.4 Hz with a damping of 0.2 and the default timing, 2.6e-3 with the shortest slots, and 0.12 at a damping of 0.05 with the shortest slots. A plant's rate varies a little from cell to cell, so a grove does not swing in step.

Rejected:

- **A gust front that travels across the scene.** A front with a delay along its heading changes the air's speed from place to place, so the air piles up and the field's divergence grows. The grid's pressure step then removes most of it.
- **Gusts in the grid's uniforms.** No uniform is free, and a uniform gust gains nothing from the grid's steps.
- **A call that sends one long gust by hand.** A start time sent as data would lose its precision in the readers' half-float settings texture after a few minutes. The schedule needs only its settings, which stay small.
- **Particles carried by the gust blowing now over their whole age.** A particle's closed-form flight multiplies the air by its age. As a gust rises, every old leaf would leap downwind and slide back as the gust falls. The particle shader instead adds the air that each gust has moved since the particle's birth, from the area under the gust's rise, hold and fall. The core places a sub-emitter's births the same way.
- **Stored branch poses that a spring steps from frame to frame.** [D-420](D-420-wind-on-custom-materials.md) measured that path and set it aside for its cost. The closed form needs no state.

## Consequences

- `@null3d/wind` exports `WindSurges` and `Wind.setSurges`. The field rounds the gusts' settings and the seed to half precision, so the readers of the half-float settings texture keep the same schedule as the worker and the particles. `null3d::air` holds `wind_surge` and `wind_surge_spring`.
- `wind_reading` takes a fifth vector, `surge`, and every reader's settings texture grows from 4 to 5 texels. The particle core's emitter block grows by one vector.
- The grass, the water and the demos' plant material read the fifth vector. The grass and the plants add the swing. The water and the particles take the gust without a swing.
- The plant material and the water upload their settings whenever any of them changes. A reader past the box therefore sees each change of the base wind.
- The creek scene runs long gusts over a light breeze. Its wind sound follows a rising wind faster than a falling one.
- The plants-in-wind demo has a Wind type choice between Gusts and Sway. The island scene keeps its wind.
- `docs/api/wind.md` describes long gusts, and the null3d-develop skill's recipe and quick reference show them.
