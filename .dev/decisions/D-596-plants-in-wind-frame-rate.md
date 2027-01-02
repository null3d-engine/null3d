# D-596: The plants in wind demo's lighter grove and its approved look

Status: decided and built. The demo's three `chrome-real-gpu` pictures and the two preset-mode
pictures are redrawn. The first cut's five `chromium-swiftshader` pictures, the demo's three and the
preset-mode test's WebGPU and WebGL2 pictures, were accepted from CI; the crown change came after
that acceptance, so those five pictures are stale and owed to the next drawn run. The preset-mode
compatibility variant shares the demo's compatibility picture. The owner approved the airier
crowns and the thinner grass from the updated pair. Task: #977.

Summary: The plants in wind demo reaches 60 fps at its default Low preset on a Mac's GPU by drawing
fewer, simpler grass blades, a thinner ring of hill trees and undergrowth, and finer foliage levels
with less leaf-card thinning than the first cut tried. Its default Low picture is much thinner
grass than before, with bare moss patches, and its crowns keep the airy branches and gaps of the
original look. The owner approved the look on 2027-01-02, asking for the left tree's crown to be
less solid; the finer foliage levels of this record answer that. <!-- outside date -->

## Question

How much of the grove, its undergrowth and its meadow grass can the demo leave out, and how coarse
can its foliage levels be, while its default Low preset holds 60 fps on this machine and the look
still shows the grove's structure?

## Rule

- The default Low preset holds 60 fps on this computer (M3 Max, 1512x860 at DPR 2), measured when other
  helpers are not building.
- The demo keeps what it teaches: trees of the kinds and places, the undergrowth, the clover-like
  meadow grass and the single wind field that bends them all, with the plant materials unchanged.
- The look is judged by the owner: the before and after pictures sit in the coordinator's pairs
  folder outside the repository. On 2027-01-02 the owner said the after images look great, except
  that the tree on the left looked too plain and solid; its legibility of structure matters more
  than a solid canopy. <!-- outside date -->
- On 2027-01-02 the owner looked at the updated full-size pairs `plants-wind-low-before.png`,
  `plants-wind-low-after.png`, `plants-wind-high-before.png` and `plants-wind-high-after.png` and
  said "Plants in the wind after pictures look fine". The airier crowns and the thinner grass are
  approved. <!-- outside date -->

## Data

### What changed in this cut

| Part | Before | First cut | This cut |
| --- | --- | --- | --- |
| Meadow grass count at High | 190,000 tufts | 80,000 | 60,000 |
| Meadow grass drawn at Low (0.35 of High) | 66,500 tufts | 28,000 | 21,000 |
| Blades per tuft, segments | 14, 3 | 9, 2 | 9, 2 |
| Hill tree scatter | 1,500 tries, room 11 m | 1,000 tries, room 22 m | 800 tries, room 30 m |
| Ferns | 5,200 tries, room 0.75 m, reach 80 m | 3,200, 1.0 m, 55 m | 2,500, 1.2 m, 45 m |
| Flowers | 6,000 tries, room 0.5 m, reach 60 m | 3,500, 0.7 m, 40 m | 2,800, 0.85 m, 32 m |
| Foliage levels | preset defaults (1/2 px) | `lodThreshold: 4`, `cardThinning: 24` | `lodThreshold: 3`, `cardThinning: 16` |
| Finishing chain | bloom, AO, local exposure, vignette, sharpen | local exposure, vignette | local exposure, vignette |

The `?grass=thick` address changes the meadow grass's count and blades only; the hill and
undergrowth scatter, the foliage settings and the finishing chain apply to it as they do to the
default meadow. The gallery clip should be re-recorded for the thinner grass and crowns.

### Frame cost at the default Low preset

| Measure | Before | First cut | This cut |
| --- | --- | --- | --- |
| Presented fps | 21.0-24.8 | 60.0 | 60.0 |
| GPU median ms | 82.7-86.5 (sweep) | 11.0-11.8 | 10.7-10.9 |
| GPU p95 ms | 87.2 | 12.2-13.8 | 12.0-14.6 |
| Triangles drawn | 9.59M | 2.28M | 2.12M |
| Draw calls | 359 | 277 | 315 |

The before figures are from the #933 sweep (load 14-44) and the first baseline run; the first cut
was read twice at load under 10; this cut was read twice at load 2.4-4.3 (60.0 fps both, the first
59.8, GPU median 10.7-10.9 ms). Other helpers' heavy load pushed some intermediate readings down;
those are not reported as clean.

### The foliage settings that restore the crowns

With all scenery cuts in place and the preset's own foliage levels, a low-polygon reading gave 55.8
and 57.2 fps at GPU median 13.2-16.1 ms, over the frame's budget. With the first cut's
`lodThreshold: 4` and `cardThinning: 24`, the left tree's crown read as one solid mass. The chosen
`lodThreshold: 3` and `cardThinning: 16` keep the left crown's branches and gaps visible, draw
2.12M triangles and hold 60 fps.

## Look

The owner approved the direction of the look and rejected only the solid, plain crown of the left
tree in the first cut; the finer foliage levels here answer that, and the owner approved the new
after pictures. The grass is thinner, with bare moss patches, and the finishing chain is flatter
because bloom, ambient occlusion and sharpening are gone; the airy branches and gaps of the before
crowns returned when the foliage levels went back toward the preset's own. Full-size Low and High
before and after pictures are kept in the coordinator's pairs folder outside the repository; the
before pictures are the pre-change build and the after pictures this cut.

## Decision

- Default grass is 60,000 tufts at High (21,000 drawn at Low), with 9 blades of 2 segments.
- Hill trees, ferns and flowers are scattered thinner and stop at shorter distances; their counts
  remain in the scene so the wind field bends the same kinds of plant.
- Foliage runs `lodThreshold: 3` and `cardThinning: 16`, which keeps the crowns airy.
- The finishing chain keeps local exposure and the vignette. Local exposure stays because without
  a full-screen exposure pass, compatibility mode's MSAA draw showed white speckle pixels over the
  canopy and grass.
- The three demo `chrome-real-gpu` references and the two preset-mode references are redrawn. The
  five `chromium-swiftshader` pictures accepted for the first cut, the demo's three and the
  preset-mode test's WebGPU and WebGL2 pictures, are stale since the crown change and owed to the
  next drawn run; the preset-mode compatibility variant shares the demo's compatibility picture.

## Consequences

- The demo holds 60 fps at Low on this computer; the first cut's finer thinning and coarser level do not
  return.
- The grass docs picture `docs/images/api/grass/grass-grove.webp` is redrawn at High.
- The gallery clip needs re-recording.
