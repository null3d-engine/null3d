# D-597: The particles demo's lighter glade and its 60 fps reading

Status: decided and built. The three `chrome-real-gpu` `demo-particles` pictures and the docs
picture `api/particles/campfire` are redrawn; the three `chromium-swiftshader` pictures are owed to
the next drawn run. The owner approved the look pairs. Task: #977.

Summary: The particles campfire demo holds 60 fps at its default Low preset on a Mac's GPU by
scattering the distant wood, ferns and rocks more thinly, taking coarser foliage levels with
earlier leaf-card thinning, and dropping bloom and ambient occlusion from its finishing chain. Its
default Low scene draws 851,708 triangles in 225 draws where it drew 3.78 million in 313. The look
change is large: the autumn wood and ferns are visibly thinner, and the bloom halo around the fire
is gone, while the campfire, logs and ground light stay.

## Question

How much of the campfire glade can the demo leave out, and how coarse can its foliage levels be,
while its default Low preset holds 60 fps on this computer and the scene still shows the campfire,
fireflies, embers and fallen leaves that it teaches?

## Rule

- The default Low preset holds 60 fps on this computer (M3 Max, 1512x860 at DPR 2), measured on a quiet
  machine.
- The scene keeps what it teaches: the campfire with its logs and ground light, the fireflies, the
  embers, the autumn wood, the ferns, the strewn rocks and the near birches.
- The look is judged by the owner from full-size before and after pictures at the default Low
  preset and at High, since the cut applies at every preset. The pictures sit in the coordinator's
  pairs folder outside the repository: `particles-low-before.png`, `particles-low-after.png`,
  `particles-high-before.png` and `particles-high-after.png`.
- On 2027-01-02 the owner looked at those full-size pairs and said "Same goes for particles",
  approving the thinner wood and the dropped bloom halo. <!-- outside date -->
- Local exposure and the vignette stay in the finishing chain.

## Data

### What changed in this cut

| Part | Before | Now |
| --- | --- | --- |
| Distant wood scatter | 1,500 tries, room 3.6 m | 900 tries, room 7 m |
| Ferns | 1,500 tries, room 0.7 m, reach 40 m | 1,000 tries, room 1.0 m, reach 28 m |
| Strewn rocks | 160 tries, room 1.6 m | 100 tries, room 2.0 m |
| Foliage levels | preset defaults (1/2 px) | `lodThreshold: 4`, `cardThinning: 24` |
| Finishing chain | bloom, ambient occlusion, local exposure, vignette | local exposure, vignette |

The near birches, the autumn clumps, the shrubs, the fire ring, the logs, the terrain and the
ground layers are unchanged. The scene has no `?grass=thick` switch or other variant.

### Frame cost at the default Low preset

| Measure | Before | Now |
| --- | --- | --- |
| Presented fps | 34.2 (load 3.2) | 60.0 (load 4.2-5.5) |
| GPU median ms | 48.2 | 9.9 |
| GPU p95 ms | 58.7 | 14.8 |
| Triangles drawn | 3,784,420 | 851,708 |
| Draw calls | 313 | 225 |

The before figures are from the #933 sweep on a quiet machine and from the cut's first readings
(about 48 fps at GPU median 22.2 ms at load 12); the now figures are from the final quiet reading
after the last scenery trim. With bloom and ambient occlusion dropped but before the last trim the
scene drew 1.32M triangles and read 58.2 fps at GPU median 15.4 ms and p95 20.2 ms at load 39.

### The triangle reconciliation

The first readings after dropping bloom and ambient occlusion showed 1.32M triangles. That scene
stood before the last scenery trim: the hill scatter was cut in steps, from 1,200 tries at room
5 m to 1,100 at 6 m and finally 900 at 7 m, and the ferns and rocks were trimmed too. Dropping
bloom or ambient occlusion changes no triangle count. The final scene, with those trims, draws
851,708 triangles in 225 draws.

### The look change

Old against new `chrome-real-gpu` held pictures, 99.99 to 100 per cent of pixels differ at all,
98.7 to 99.2 per cent by more than 8 levels, and 30.1 to 32.3 per cent by 26 levels or more. The
mean difference is 23.6, 18.4 and 15.1 levels on compatibility mode and 26.4, 19.1 and 15.0 on
WebGL2 and WebGPU. The 1600x900 docs picture moves 38.6 per cent of pixels by 26 levels or more,
with a mean difference of 27.0, 20.5 and 16.6 levels.

## Look

The autumn wood and the ferns are visibly thinner, and the orange bloom halo round the fire and its
green fireflies is gone: the flames read crisper and the frame flatter. The campfire, the logs and
the ground light stay. Full-size Low and High before and after pictures are kept in the
coordinator's pairs folder outside the repository. The owner approved them.

## Decision

- Scatter the distant wood, ferns and rocks at the counts and rooms of the table above.
- Run foliage at `lodThreshold: 4` and `cardThinning: 24`.
- Drop bloom and ambient occlusion from the finishing chain; keep the hour's exposure, local
  exposure and the vignette.
- The three `chrome-real-gpu` `demo-particles` references and the docs picture
  `docs/images/api/particles/campfire.webp` are redrawn. The three `chromium-swiftshader` pictures
  are owed to the next drawn run.
- The demo draws its campfire without bloom; `docs/api/particles.md` says so.

## Consequences

- The demo holds 60 fps at Low on this computer.
- The gallery clip needs re-recording for the thinner wood and the dropped bloom halo.
- SwiftShader and device reference pictures of the demo are owed.

## Not measured

- The production build's frame rate; the reading is on the development server.
- The SwiftShader drawings and timings of the demo, and the device pictures.
- The frame rate in motion while the fire and fireflies move.
