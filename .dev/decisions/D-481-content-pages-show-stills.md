# D-481: Content pages show stills until the whole scene has built

Status: decided by the owner, and written into the content pages guide (`docs/guides/content-pages.md`), the develop skill's `references/content-pages.md`, its testing reference and its evaluation case 12. The rules come from the null3D homepage, whose website pull request 66 builds them.

Summary: A product or marketing page shows its text and stills of the scene from the first paint, with no loader. The canvas replaces the stills only once `engine.settled` resolves. A weak device must first pass a speed check: about 4 seconds at 12 frames a second or more.

## Question

A content page's scene builds in stages after its first frame. When does the canvas show, and what does the visitor see until then? The guidance revealed the canvas at the first frame, and moved through three loading states with a load deadline. A sketch of the scene filled in one part per loading step.

## Rule

The visitor came for the page, so its text shows at once and nothing blocks reading or scrolling. The scene never shows half-built, and never stalls once it shows. A device that cannot draw the scene well keeps a picture of it.

## Data

| Measure | Figure | Device and browser |
| --- | --- | --- |
| A canvas shown at the first frame | Half-built stops, and stalls while each later stage built | Weak phones on the WebGL2 path |
| A loader that stood alone for 5 s | Every visitor waited, though the first still was ready in under 1 s | Every device |
| A cached still drawn while the browser still read the page | `DOMContentLoaded`, and the engine's start, came 1.2 to 2.5 s later on a repeat visit | Galaxy S24 (Exynos 2400, Xclipse 940), Chrome, WebGL2 |
| An analytics script loaded with `defer` | The page's code started over 1 s later while the analytics server was slow | Galaxy S24, Chrome |
| The time to build every stage | 90 to 140 s or more, with warm-ups over 20 s | iPad 10, iPhone 16 on iOS 18, Moto G71 |
| The governor's lowest tier | 15 to 25 s to reach | Weak phones |
| The same page's build in two device-cloud runs | 30 s, then 23 s | BrowserStack's Galaxy S24 |

How the data was produced: the owner's device runs of the homepage while website pull request 66 was built. The page's code that this record reads is that pull request's branch at website commit 1f13100. Each run read the homepage's own timings: still shown, engine started, canvas shown and `DOMContentLoaded`. The runs used BrowserStack's real devices, and Chrome's network throttling against a production build, with two runs or more of each page.

## Look

Stills look better than a loader: the visitor sees the scene's picture at once, at the stop they are on. A crossfade from a still with the live framing shows no jump. A still that replaces a moving picture reads as a fault, so once the canvas shows it stays.

## Decision

The page shows stills, one for each scroll stop, color mode and screen shape, with the live view's framing. The first still is hidden until the page's code runs, and the engine starts once it has loaded, or after 3 s. The rest of the set loads one file at a time, nearest stop first.

The canvas shows once `engine.settled` resolves, and a weak device must first pass a speed check of about 4 seconds at 12 frames a second. Reasons known before the first paint give a static page. Failures after it keep the scroll story with the stills.

Rejected:

- The reveal at the first frame: weak devices showed half-built stops and stalled.
- A load deadline with waiting, late and ready states: the stills make the late state the normal one, so the states say nothing.
- A loader that stands alone for the first seconds: it made every visitor wait.
- A speed check that waits for the governor's lowest tier: it takes 15 to 25 s to reach.
- A speed check after the canvas shows: it cannot stop a slow scene from showing.

## Consequences

The content pages guide and the develop skill's content page rules describe the stills and the start after the first still. They also describe the reveal at `engine.settled`, the speed check, the two fallbacks and the backup video. The content page is the exception to the progress loader in the loading screens guide and the start time guide. It is also the exception in the skill's loader rule, its recipe and the repository's loader rule (AGENTS.md, docs and skills rule 9).

The testing reference gives the weak GPU on BrowserStack and the spread between its runs. The skill's evaluation case 12 expects a review to flag the reveal at the first frame and the late speed check in its homepage snapshot.
