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

`tests/image/environment-data.spec.ts` draws four spheres and the background in the light of one image, once from pixels and once from a file. On the same Mac, the largest difference of any channel is 0 of 255 on WebGPU and WebGL2. Three and four numbers per pixel both give it.

The same image mirrored left to right differs by a mean of 60.9 on WebGPU and 55.2 on WebGL2, so the comparison sees the orientation. The page also gives 0 in WebGPU's compatibility mode and in each thread mode that it ran in: low latency, one thread, and drawing on the main thread. SwiftShader gives 0 too.

The code that the call adds, after Brotli, against a build of main (`bun run build:check-size`):

| File | Before | After |
| --- | --- | --- |
| The page's and the sketch worker's JavaScript at the start | 40,718 and 94,340 bytes | 40,721 and 94,363 bytes |
| The asset code, on the page or in the sketch worker | 8,554 or 8,367 bytes | 8,648 or 8,474 bytes |
| The panorama worker's loader, on the page or in the sketch worker | 940 or 973 bytes | 1,093 or 1,124 bytes |
| The panorama worker | 6,012 bytes | 6,194 bytes |

## Look

The options look the same where they hold the same light. Pixels as floats keep light that a Radiance file rounds.

## Decision

1. **One path.** `panoramaFromPixels` in `panorama-files.ts` hands the image's rows to `PanoramaBuilder`, as the Radiance and OpenEXR readers do. The panorama worker runs it. The GPU filters the panorama with the generator that HDR files use, into the same map of 256 texels and 6 levels.
2. **The layout is a file's.** The top row comes first, the middle column faces +X, and the column three quarters of the way across faces +Z. A fourth number per pixel is skipped, so RGBA data passes as it is.
3. **One copy, and the array stays the sketch's.** The loader copies the array with `slice`, and the copy's buffer moves to the worker. The sketch's `assets` object runs each call once the loader's code has arrived. In hold mode it also waits for the call before it. So the copy happens after the call returns. The docs ask the sketch to leave the numbers as they are until the promise resolves. `lutFromData` reads its numbers at the same point.
4. **A number that is negative or not finite counts as no light.** The builder treats a file's values so, and so does the asset tool. Nothing scans the numbers on the sketch's thread.
5. **Light past 65,408 keeps its share.** The panorama's power-of-two gain holds it for the rough levels, and the coefficients come from the sums before the panorama is packed, as for a file.
6. **Input that makes no image throws E1208 in every build.** The loader refuses a value that is not a `Float32Array`, and an empty array. An array whose buffer moved to another thread reads as empty too. The worker refuses a side that is not a whole number from 1 to 16,384, the limit of a file's image. It also refuses a count that is not three or four numbers per pixel. The worker's bundle holds the limit and the builder already, so these checks add nothing to the sketch's thread. E1412 stays the code of files that do not read.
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
- The worker's messages carry a source, a file's bytes or an image's pixels. The errors that name the reader say "panorama reader" for both.
- `tests/pages/lib/float-exr.ts` writes an OpenEXR file of 32-bit floats, which holds an image exactly. The unit tests and the browser test compare against it, so neither needs a reference picture.
