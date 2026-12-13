# D-473: Creek's ground cover draws its tufts blended

Status: decided, and built: the sway material's `blended` option, the shadow choice for a blended part, and the Creek's ground-cover tufts that use them, with the examples guide. The Creek's pictures are owed a redraw. Task: the Creek leaf-card shimmer.

Summary: The garden's small shrubs stand where their cut-out leaf cards cover a few pixels, and a masked edge flickers as the camera moves. Drawn blended, their tufts change no more between frames than the shrubs' opaque bodies do under the same move, at about 6 per cent of the opening view's frame rate on High. The trees keep their masked cards and their card levels.

## Question

The Creek's auto camera passes the garden's ground cover at 10 to 40 metres. Its tuft meshes are cut-out leaf cards, drawn with an alpha mask. As the camera moves, their cut-out edges cover different pixels each frame, and the small shrubs shimmer. How should the ground cover's tufts draw so that they hold still, without a cost that High and Ultra cannot carry?

## Rule

- **The look:** the tufts' frame-to-frame change under a camera move is no more than the opaque body's change under the same move ([hard rule 40](../../AGENTS.md#hard-rules)).
- **The cost:** the opening view at High keeps at least 38 frames a second at 954 x 800, within a tenth of the masked scene's rate, and the low pass costs nothing measurable.
- **The cards:** a blended surface draws every card at every distance, so the ground cover keeps no card levels of its own ([D-470](D-470-look-alike-leaf-card-levels.md)). The trees keep theirs.

## Data

The Creek showcase at `http://localhost:6183/examples/?demo=creek&bench`, on a MacBook Pro M5 Max with 32 GB of memory and a metal-3 GPU on WebGPU, in Orca's embedded Chromium, at High with the frame-budget governor off and a render scale of 1, at 954 x 800 pixels. Each run held the camera through the auto route's seek to the pass, switched it to Manual, and stepped it 0.05 m five times. Every frame was read with the inspector's `capture`, with the engine paused and unpaused for one frame a step so that the wind advanced a frame, not a capture's wait. The runs shared the machine with other work at a one-minute load average of 3 to 8.

Per-frame PSNR of the 10 to 15 metre pass, in decibels. The sprig crop is 110 x 80 pixels of the back shrub's cut-out leaves; the body crop is 90 x 70 pixels of an opaque shrub's body.

| Measure | Masked cutoff | Blended | Device and browser |
| --- | --- | --- | --- |
| Sprig crop, each step | 24.64, 24.74, 24.71, 24.67, 24.64 | 31.67, 31.83, 32.40, 31.93, 31.96 | as above |
| Body crop, each step | 31.34, 31.04, 31.32, 31.10, 31.32 | 32.55, 32.34, 33.19, 32.97, 32.61 | as above |
| Frame at the pass | 103.9 fps, 11.7 ms GPU median | 120 fps, 4.9 ms GPU median | as above |
| Frame at the opening view | 42.7 fps, 37.0 ms GPU median | 40.3 fps, 42.7 ms GPU median | as above |

The mask leaves the tufts changing about 7.5 decibels more than the body under the same move; the blend brings them within a decibel of it. The blend costs about 6 per cent of the opening view's frame rate on High, where the ground cover fills the garden, and nothing measurable at the pass, where the tufts cover little of the frame. The GPU medians come from the engine's `measure` and move with the view; the frame rates are its presented rate.

Other options, measured the same way at the pass. The thinning, coverage, hash and mip rows use a 340 x 220 crop of the shrub, whose masked baseline is 27.24 to 27.27 decibels; the last row uses the sprig crop, whose masked baseline is 24.64 to 24.74.

| Option | Each step | Why it is not the choice |
| --- | --- | --- |
| The card thinning off | 27.50, 27.60, 27.54, 27.65, 27.48 | The thinning does not cause the change: with it off the tufts change as much. |
| The card thinning nearer, at 6 and 3 pixels | 24.4 to 24.8 | Thinning more cards at the pass moves it no more than a tenth of a decibel. |
| The filtered alpha as coverage, in the engine's mask builds | 27.27, 27.30, 27.29, 27.32, 27.22 | It keeps a far card's cover, but the cut edge still flips its pixels; it is not this change, and it redraws every leaf-card scene. |
| The alpha hash | 25.13, 25.13, 25.14, 25.24, 25.22 | The stipple is grainy at the pass and changes more. |
| A mip bias of one level on the cut-out's map | 27.50, 27.46, 27.54, 27.43, 26.30 | It blurs the leaves and changes the flicker no more. |
| Shadows off, and the wind off | 24.83 and 24.59 | Neither the shadows nor the sway causes the change. |

## Look

The blended tufts keep the shrubs' density and colour, and soften a leaf's edge rather than cutting it whole. The mask's edges read harder, which is why the blend was not taken for the trees: their cards cover many pixels, where the mask holds well and a blended crown would cost order-independent transparency over every leaf. The blended tufts cast no shadow of their own: a blended caster would draw each card's whole quad, and its square shadow reads worse than none. The bodies keep their shadows.

## Decision

The sway material takes a `blended` option for a cut-out part, and `standPart` takes whether a batch casts shadows. The Creek's ground-cover tufts use both: blended, and casting no shadows. Their bodies stay opaque and the trees keep the mask, the card thinning and the levels.

Options rejected:

- **An engine rule that blends every mesh of leaf cards.** It draws every tree's cards blended at every distance, which costs far more than the ground cover's, and needs order-independent blending for a crown that the mask holds well.
- **Blending the cards with their thinning.** The transparent pass sorts and culls its rows on the job workers, which carry no card share, so a blended card mesh draws every card ([D-470](D-470-look-alike-leaf-card-levels.md)).
- **Temporal anti-aliasing.** It cuts the change most, but no preset or demo turns it on ([D-206](D-206-temporal-resolve.md), [D-408](D-408-opt-in-temporal-resolve.md)).
- **A change to the card thinning or the cut-out's alpha filter.** Each was measured above; none moves the change.

## Consequences

- `examples/lib/sway.ts` holds the option; `examples/lib/blender-models.ts` passes it and the shadow choice, and `examples/showcase/creek/plants.ts` gives them to the garden's tuft parts. The trees, the ferns and the hostas keep the mask.
- `.dev/examples.md` states the choice and its cost.
- The Creek's pictures are redrawn: `demo-creek`, `creek-gust`, `creek-render-scale-opening`, `creek-render-scale-route` and `creek-water-close`, and the Creek screenshots in the docs.
