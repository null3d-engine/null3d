# D-495: The build names the files for a page's head

Status: decided and built. The owner approved the API.

Summary: `null3d-files.json` has a `head` list for each entry script that loads the core: the early core script, the entry, then its static imports. A site whose pages Vite does not build turns them into tags. On a simulated phone link, the tags start the core's download 0.74 s sooner. They bring the first frame of a one-box scene 0.6 s sooner.

## Question

A page of Gatsby, Next.js or a CMS loads the engine from a folder that Vite built. How does it get the early core script, and which files does its head name?

The plugin builds the early script whenever a module imports the engine, but Vite adds its tag only to HTML that Vite builds. With the setup of the guide to existing websites (a script entry and no HTML), the build holds the file and no page loads it. The script also holds the list of the start's renderer and shader files, so such a page loses those early downloads too.

A site can read Vite's manifest, find the script by its name and collect the entry's imports. It then depends on the plugin's file names. It must also tell the page's entry from the sketch's, which the manifest marks as an entry too.

## Rule

- The site needs no knowledge of the plugin's file names or of Vite's manifest.
- The list names no file that the page does not load at its start.
- Vite's own pages and the list follow one decision on which entries load the core.

## Data

The engine folder of `tests/fixtures/existing-website`, a scene of one box, with the guide's setup. Its `start` group names 565 files, and the entry's `head` list 12: the early script, `entry.js` and 10 static imports.

| Measure: median of 7 loads, and their range | With the tags | Without them |
| --- | --- | --- |
| The core's request, threaded | 331 ms (323 to 336) | 1,068 ms (1,062 to 1,085) |
| The first frame, threaded | 3,126 ms (3,115 to 3,136) | 3,712 ms (3,694 to 3,737) |
| The core's request, single-threaded | 331 ms (318 to 335) | 1,070 ms (1,061 to 1,080) |
| The first frame, single-threaded | 3,055 ms (3,039 to 3,076) | 3,648 ms (3,620 to 3,679) |

The ranges do not overlap. The tags brought the first frame 586 ms sooner on the threaded page and 593 ms sooner on the single-threaded one. No CI benchmark times this start, so the guide gives no figure.

How the data was produced: the page of `tests/image/existing-website.spec.ts` ran in headless Chrome, at cc7032ace with this change. The computer was a Mac with an Apple GPU. Chrome's network emulation gave the page's own requests 150 ms each and 10 Mbit/s, with an empty cache for each load. The server sent the files uncompressed over HTTP/1.1 and held nothing back.

The threaded page loaded the folder from its own origin, and the single-threaded page from another one. The two runs followed one another, at load averages between 11 and 33. The times count from the start of the page's load, as the page's `performance.now()` gives them.

## Look

The options draw the same picture.

## Decision

`head` is keyed by the entry's built file. Each list starts with the early core script, which the page adds as `<script type="module" async src>`. Each other file becomes a `<link rel="modulepreload" href>`, which downloads a module and does not run it.

The paths are relative to the build's folder, as in `start`, and the site puts the folder's address in front. The early script finds the core and the start's files from its own address. With a relative base, such as the guide's `base: './'`, the folder may then sit at a sub-path or on another origin. With `base: '/'`, Vite writes the core's address from the origin's root, so the folder must sit there.

- An entry that does not load the core with its static imports has no list. The first file of a list is always the early script, and such an entry has no use for it. The same holds for a whole build without the early script, whose `head` is empty.
- A page that Vite builds has no list. Vite writes the page's tags, the early script's among them, and a site that copies the page copies them. A list could not say which of the page's files must run, and a `modulepreload` link runs nothing.
- The sketch, the scripts that a worker imports and the modules that they share are entries to the bundler, but no page loads them. The plugin emits them itself, so it knows them and gives them no list.
- `version` takes nothing from `head`. Every file that `head` names is in `start`, and the version follows the bytes of every file there. So the fixed name `entry.js` still gives a new version when its code changes. A service worker caches nothing for `head`.

Rejected:

- Reading Vite's manifest in the site: the build must turn it on, and it marks the sketch as an entry. The early script has no mark there but its name.
- HTML tags in place of file names: the folder's address is the site's, and a React site needs elements, not text.
- An early script with a fixed name: a host that keeps it for a year would serve an old one. That one names a core that the new build lacks.
- A list of all of `start`: it holds both cores and both GPU paths' files.

## Consequences

- `headFiles` in `packages/vite-plugin/src/offline.ts` decides whether an entry loads the core and names its files. `earlyCoreTag` uses it for the pages that Vite builds.
- The guide to existing websites shows the tags for a site's own script, Gatsby and Next.js. The guides to offline play, deploying and a fast start, the plugin's README and the develop skill name the field.
- The guide's Gatsby and Next.js code ran as written in new projects: Gatsby 5.16.1 with React 18, and Next.js 16.5.3 with Turbopack and React 19. Each used an engine folder of this change. Each page's HTML held the tags once, in the list's order, and the home page held none. Those runs did not include the examples' check for a missing list, which is plain JavaScript.
- On both pages, the core's request started before the page imported the entry, each file downloaded once, and the box drew. Next.js drew single-threaded, and threaded with the isolation headers.
- In Next.js 16.5.3 with React 19, each `modulepreload` element of a server component reached the head twice. So the Next.js example calls `preinitModule` and `preloadModule`, which write each tag once.
- The guide's `import()` of the entry had its address in the call. TypeScript then looks for a module at that address, and `next build` stopped with TS2307. The guide now imports from a constant. Webpack and Turbopack both leave that import to the browser.
- The early script holds the start's files, so the plugin names it by the hash of its code once it wrote them ([D-102](D-102-offline-play.md)). A list therefore never sends a site to an old copy of it.
- The early script's start list names each table that a start device shader file imports, under the same shader bits. The file imports the table statically and cannot run without it, so the engine starts both downloads together and saves a round trip. No file downloads that the page would not fetch anyway, and the offline list's `start` holds the table too.
- `packages/vite-plugin/src/index.test.ts` builds such a file and checks both lists. The test fails when the start list leaves the table out, as it did before the version took in each file's bytes.
- `packages/vite-plugin/src/index.test.ts` builds the guide's setup, several entries and four bases, and pages that Vite builds, which get no list. It compares each list with the imports in the built files. `tests/image/existing-website.spec.ts` loads the folder from a page that the test writes. It reads the browser's resource timing: the core's request starts before the page imports the entry, and each file downloads once.
