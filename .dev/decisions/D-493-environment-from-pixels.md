# D-493: An environment from pixels that the sketch computes

Status: decided and built. The owner approved the call's shape.

Summary: `assets.environmentFromData({ width, height, data })` makes an `Environment` from an equirectangular image of linear light. It runs the file path of [D-19](D-19-environment-maps.md) with the decoding left out. So an image and an OpenEXR file that holds it give the same panorama and nine coefficients, bit for bit. The sketch's thread pays for one copy, 0.5 ms for 2,048 x 1,024 pixels.

## Question

A sketch can compute a sky or a room of its own. `assets.loadEnvironment` takes only a file's address. So such a sketch must write its pixels as a Radiance file, wrap the bytes in a `Blob` and load the object URL. The Radiance format also rounds each pixel to 8 bits with a shared exponent. How does a sketch hand its pixels over directly, and what does the call do with input that a file could not hold?

## Rule

- A file and its pixels make the same environment, so there is one path and one set of answers.
- The sketch's thread does the least work, and the sketch keeps its array.
- The start's JavaScript grows only by the call itself, as for `assets.lutFromData` ([D-33](D-33-color-grading.md#tables-from-numbers)).

## Data

The time of the copy on the sketch's thread, and of the panorama and the coefficients in the worker, for three numbers per pixel. Four numbers per pixel take the same build time within 4%, and a longer copy: 0.7 ms at 2,048 x 1,024.

| Image | Copy | Panorama and coefficients |
| --- | --- | --- |
| 512 x 256 | 0.1 ms | 6.6 ms |
| 1,024 x 512 | 0.1 ms | 26.6 ms |
| 2,048 x 1,024 | 0.5 ms | 107.1 ms |
| 4,096 x 2,048, averaged to 2,048 x 1,024 | 2.0 ms | 177.8 ms |

How the data was produced: `panoramaFromPixels` and `Float32Array.slice` ran in Node 22.19 on a Mac (Apple M5 Max). Each figure is the median of 15 calls, at a load average of 14 to 17. Node runs the JavaScript engine of Chrome. The figures rank the two steps against each other. They are not the time of a load in a browser, which also starts the worker and filters the map on the GPU.

`tests/image/environment-data.spec.ts` draws four spheres and the background in the light of one image, once from pixels and once from a file. It runs in every thread mode on WebGPU, and once each in WebGPU's compatibility mode and on WebGL2. Each run checks that the engine reports the mode that the page asked for. With one thread, and with the sketch on the main thread, the reader starts its own worker. In the other modes the page holds the worker.

On the same Mac's GPU, the largest difference of any channel is 0 of 255 in all 7 runs. SwiftShader, as CI runs it, gives 0 too. Three and four numbers per pixel both give it.

The same image mirrored left to right differs by a mean of 60.9 on WebGPU and 55.2 on WebGL2 (54.9 on SwiftShader), so the comparison sees the orientation.

The code that the call adds, after Brotli, against a build of main (`bun run build:check-size`):

| File | Before | After |
| --- | --- | --- |
| The page's and the sketch worker's JavaScript at the start | 40,718 and 94,340 bytes | 40,760 and 94,317 bytes |
| The asset code, on the page or in the sketch worker | 8,554 or 8,367 bytes | 8,878 or 8,701 bytes |
| The panorama worker's loader, on the page or in the sketch worker | 940 or 973 bytes | 1,065 or 1,103 bytes |
| The panorama worker | 6,012 bytes | 6,214 bytes |

The asset code holds the checks of decision 6 that run before the reader loads, with their messages, and the copy.

## Look

The options look the same where they hold the same light. Pixels as floats keep light that a Radiance file rounds.

The demo's dusk shows two faults that any computed sky can have, and its choices avoid both. The sun:

- Rejected: a hard disc of 300, about two texels of the 256-texel face. It draws as a white square with notched corners, and the floor mirrors it. In the background with no blur, each texel spans five to ten pixels at 1080p.
- Rejected: a white glare of 6 around the sun, which washes out the sky for some 15 to 20 degrees.
- Rejected: a larger map, since the call makes faces of 256 texels.
- Rejected: no disc, as the sky's map does, since the sun then has no bright center.
- Chosen, as the better look: a soft gold core with no edge, about 2 to 3 degrees wide, at a peak of 40. Its glare is gold and weaker. The core is round on WebGPU, compatibility mode and WebGL2. At 125 s and 1080p, the haze above the sun reads 251, 221, 187, against 246, 240, 236 with the white glare.

The sea:

- Rejected: a sea near black, which turns the lower half of every metal sphere black.
- Rejected: a Fresnel mirror alone, which stays near black more than 30 degrees down.
- Chosen, as the better look: a calm sea that mirrors 0.9 of the sky at the horizon and 0.55 straight down. A swell catches some of the horizon's amber, and a gold path of light lies under the sun. The metal spheres are then gold below, as in the demo's other steps.
- The swell takes one color in every column, so the point straight down shows no star.

## Decision

1. **One path.** `panoramaFromPixels` in `panorama-files.ts` hands the image's rows to `PanoramaBuilder`, as the Radiance and OpenEXR readers do. The panorama worker runs it. The GPU filters the panorama with the generator that HDR files use, into the same map of 256 texels and 6 levels.
2. **The layout is a file's.** The top row comes first, the middle column faces +X, and the column three quarters of the way across faces +Z. A fourth number per pixel is skipped, so RGBA data passes as it is.
3. **One copy, and the array stays the sketch's.** The asset code checks the image and copies the array with `slice` before it loads the panorama reader. The copy's buffer moves to the worker. Bad input gives E1208 without waiting for the panorama reader's download.

   The sketch's `assets` object runs each call once the asset code has arrived, and in hold mode after the call before it. With no network, that code never arrives, so a first asset call fails before any check runs.

   The copy can thus come after the call returns, but it never waits for the reader's download. `lutFromData` reads its numbers at the same point. The docs ask the sketch to leave the numbers as they are until the promise resolves.
4. **A number that is negative or not finite counts as no light.** The builder treats a file's values so, and so does the asset tool. Nothing scans the numbers on the sketch's thread.
5. **Light past 65,408 keeps its share.** The panorama's power-of-two gain holds it for the rough levels, and the coefficients come from the sums before the panorama is packed, as for a file.
6. **Input that makes no image throws E1208 in every build.** The asset code refuses a side that is not a number before anything goes to the worker. The browser cannot copy a function or a symbol to another thread. A string such as `'256'` would look like a good size in the message. The asset code also refuses a value that is not a `Float32Array`, and an empty array. An array whose buffer moved to another thread reads as empty too.

   The worker refuses a side that is not a whole number from 1 to 16,384, the limit of a file's image. It also refuses a count that is not three or four numbers per pixel. The worker's bundle holds the limit and the builder already, so only the type checks run on the sketch's thread. The reader sends each request on its own. A request that the browser cannot copy fails alone with E1208, and the requests queued after it still go. E1412 stays the code of files that do not read.
7. **It is a load of the group `'first-view'`.** The call takes no `group`, so it takes the group of a load that names none. A setup that does not await it still holds `engine.settled` and the group's progress, where its address is the call's name. The browser test starts its environments without waiting for them and asks for one only after `engine.settled`.
8. **Each call makes a new environment.** Nothing remembers the last one, so the sketch destroys the one that it replaces, as with two loads of one address.
9. **Hold mode, the single-threaded build and a stop need no code of their own.** Hold mode runs the sketch's loads one at a time, this one among them. A page that runs the sketch on its own thread starts the worker itself, as for a file. A stop fails the call with E1420.

Rejected:

- **Moving the sketch's array to the worker.** It saves the copy, and the sketch's array then reads as empty. A sketch that computes its sky again would have to allocate each time.
- **A copy as the sketch makes the call, before it returns.** The sketch could then change its array at once. The `assets` object would need a case of its own for this call in the start's JavaScript, and in hold mode each waiting call would hold a copy.
- **E1208 that names the first pixel that is negative or not finite.** The same pixels in a file would then load, so the two would differ.
- **Float64 arrays and lists of numbers, as `lutFromData` takes.** An image holds millions of numbers, and each list would need a conversion on the sketch's thread.
- **An `Environment` whose pixels update in place.** It would need a second way to fill a cube map that the scene reads. `skyEnvironment` covers a sky that changes every frame.

## Consequences

- `EnvironmentData` is a public type. `docs/api/assets.md` holds the call's section, and the develop skill, the porting skill and the three.js mapping show it. A `DataTexture` that code fills for `PMREMGenerator.fromEquirectangular` ports to it. Its rows turn over where the texture's `flipY` is false.
- The environment demo shows the call (hard rule 36). Its fourth step is a dusk sky that `examples/environment/dusk.ts` computes: a low sun, clouds lit from one side, and a calm sea that mirrors the sky. The background shows it with no blur. Each texel then spans five to ten pixels at 1080p, so the clouds show as soft streaks.
- The demo makes the dusk after the first frame, as it loads the studio, since both show only at later steps (hard rule 43). The sky takes about 10 ms to compute in Bun on a MacBook Pro, the median of 9 calls. The worker's read and the GPU's filter follow.
- In hold mode the setup waits for the dusk, so a held frame of its step shows it. The studio's held step shows the sunset.
- The dusk shows from 12 s on. The demo's picture test holds 1 s, and the docs screenshot comes from that picture. The website's gallery clip shows the demo's first 4 seconds, and the site builds against a release without this call. So the dusk is in neither picture nor clip (hard rule 36).
- The worker's messages carry a source, a file's bytes or an image's pixels. The errors that name the reader say "panorama reader" for both.
- `tests/pages/lib/float-exr.ts` writes an OpenEXR file of 32-bit floats, which holds an image exactly. The unit tests and the browser test compare against it, so neither needs a reference picture.
