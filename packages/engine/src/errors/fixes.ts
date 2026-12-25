// Each error code's fix: the text that ends every EngineError message, and the only part of the
// error table that runtime code needs. A thread loads the table when it first reports an error, so
// the text does not weigh on a page's start. The rest of each code's docs text is in codes.ts,
// which only the docs generator and the tests import. Codes group by area: 11xx objects
// and handles, 12xx values, 13xx browsers and GPUs, 14xx setup and loading, 15xx rendering, 16xx
// saved values.

export const ERROR_FIXES = {
	E1101:
		'Stop using an object after you call destroy() on it. Look for places that still keep a reference, such as arrays of enemies or selection state. A material, mesh, texture or loaded resource that engine.swapScene() freed belongs to the previous setup: make it again in each setup, or keep its options and build a new one from them.',
	E1102:
		'Draw many copies of one mesh with scene.createInstances(): a batch takes none of the places for objects, however many rows it has. Destroy the objects and batches that you no longer need, and spread a very large number of changes over several frames.',
	E1103:
		'Pass objects created by this engine. Each engine has its own scene, and objects do not move between engines.',
	E1104:
		'Choose a parent outside the subtree of the object. To swap two objects in a hierarchy, move one of them to the root first.',
	E1105:
		'Reinstall the engine package so all of its parts come from one version. If you build the engine from source, run bun run build again.',
	E1106:
		'Fix the call that created the object. When the frame applied that call, the engine logged why it failed, such as E1101 for a parent that was already destroyed.',
	E1107: 'This is an engine bug. Report it with the code that created the object.',
	E1108:
		'Pass a value inside the range that the message gives. For an instance batch, keep counts and indices within the capacity you created it with, or create a larger batch.',
	E1109:
		'Measure how near the scene comes to its limit with `engine.measure()`. Compare its `memory.wasmBytes` with `engine.mode.memoryMaximumMiB`, and add `?direct=on` to read the path that needs the most. Use less: share meshes, draw fewer rows, size each batch for its rows, and destroy batches you no longer draw. A scene that still needs more can ask for a larger maximum with the `memory` option of `createEngine()`. When textures stay waiting to upload while the engine memory is full, free memory, lower `textureMemoryMiB` in `quality.set()`, or swap to a smaller scene. The engine keeps drawing, and the uploads finish when memory frees.',
	E1110:
		'Change a static object with setPosition(), setRotation(), setScale() or another setter: each one marks the object for the engine to update. Code that writes values straight into engine memory needs a dynamic object, which the engine updates in every frame. For a row of a static batch, call markDirty(start, count) on the batch after you write its arrays, or create the batch with dynamic: true. If your code writes no engine memory, this is an engine bug: report it with the message.',
	E1111:
		'Destroy the objects and instance batches that use the mesh or model first, with destroy() on each. Then destroy the mesh or model, in the same frame or later. Destroying the group that scene.instantiate() returned takes the whole copy of a model. To keep an object and drop its mesh, give it another mesh with setMesh() first.',
	E1112:
		"Give a still 2D texture, such as one that assets.loadTexture, textures.fromImageBitmap or textures.fromData makes. A texture that changes every frame needs a cookie of its own, copied in each frame. Keep a spot light's texture until the copies that scene.clone makes show their pictures, or give a copy a map with setMap().",
	E1203:
		'Check the value computed before this call: NaN often comes from dividing zero by zero, or from normalizing a zero-length vector. Most calls check their numbers only in development builds, and a release build leaves the check out. The bad value then reaches the scene, and the frame draws wrong, or not at all, with no error. Scene queries such as raycasts check in every build.',
	E1204:
		"Pass a hex string such as '#4a8cff', a number such as 0x4a8cff, or three linear components such as [0.07, 0.26, 1], within the range that the message gives. To make a light brighter, raise its intensity. To make a lit surface brighter, light it more.",
	E1205:
		"Use a KeyboardEvent.code name such as 'KeyW' or 'ArrowLeft', or a mouse button from 'Mouse0' to 'Mouse4'. Gamepad names start with 'Gamepad', such as 'GamepadA' or 'GamepadLeftStickUp'. Define an action with input.actions.define() before you use it, and give it a name that no key or button has. Objects take the pointer events 'click', 'pointerdown', 'pointerup', 'pointermove', 'pointerenter' and 'pointerleave'.",
	E1206:
		'Give positions and normals three numbers per vertex, uvs and uvs1 two, colors three or four, and tangents four. Give three indices per triangle, each below the vertex count, or no indices and a vertex count that is a multiple of three. Pass normals or `computeNormals: true`, and pass uvs with `computeTangents: true`. Replace NaN and Infinity values.',
	E1207:
		'Pass a whole number whose bits name the layers: 1 << n is layer n. The operator | joins layers, so (1 << 0) | (1 << 3) is layers 0 and 3. Layers run from 0 to 31.',
	E1208:
		"Give options from the texture's docs page, such as wrap: 'repeat', filter: 'nearest' or anisotropy: 8. Give fromData four numbers per texel: a Uint8Array for rgba8unorm, and a Uint16Array of half floats or a Float32Array for rgba16float. Give environmentFromData whole numbers for its width and height, and a Float32Array of three or four numbers per pixel. Resize images larger than textures.maxSize, and decode a closed image again. Encode a KTX2 file flipped instead of passing flipY: true, and load it again instead of updating its texture. For loadGltf, give decodedMemoryMiB a whole number of MiB from 64 to 16,384, and anisotropy a whole number from 1 to 16.",
	E1209:
		"Give the material fewer textures. WebGL2 gives each shader stage at least 16 texture units, as many as the device reports, and the engine's lit shader reads most of them, so a custom material's own textures must fit in what is left. Use the standard material's own maps where they draw the effect.",
	E1213:
		"Pass only the settings that the call has, each with a value that it takes. The call's docs page lists them.",
	E1214:
		"Give fixedRate the fixed steps per second, a number above 0 such as 60 or 120. Give maxFixedSteps a whole number of 1 or more, such as 8. Give downloads an array of the files that the setup loads, each a URL or an address string such as 'models/ship.glb'. Give lightingCheck 'warn', 'error' or 'off'.",
	E1215:
		'Add the null3D Vite plugin to `vite.config.ts`. Write the WGSL in a template literal right after a `/* wgsl */` comment, or import it from a `.wgsl` file. Give each call the WGSL that its kind declares: the table on this page lists each declaration.',
	E1216:
		'Use the names of the fields of `struct Uniforms` in the WGSL, and the names of its texture declarations. Give each value the type that its declaration takes. Rename a field that has the name of a standard value, such as `color`. Give `post.setEffectUniform()` an effect that `post.addEffect()` returned.',
	E1217:
		"Give alphaMode 'opaque', 'mask', 'hash' or 'blend', and blending 'normal', 'additive', 'multiply' or 'weighted'. three.js's transparent: true is alphaMode: 'blend', and its alphaTest is alphaMode: 'mask' with alphaCutoff. For a conflict between two options, follow the message, or read the rule for each kind of material on the E1217 docs page.",
	E1218:
		"Use the names in `animator.clips`, and the joint names of the model's skeleton. Call `animator()` only on an object that a glTF file with animations created, and name clip events anything but `loop` and `finished`. Give `setMorphWeight` a target number below its geometry's `morphTargets`, or a name in its `morphTargetNames`. Trim or split a clip that holds keys hours apart, and keep layers, weights and fades inside the range that the message gives.",
	E1219:
		"Give each label an id of its own, such as 'hp-12', and pass the same id to engine.labels.bind on the page. Give transform one of 'screen', 'world' or 'billboard', and a rotation only to a billboard label. Untrack labels that you no longer show with ui.untrackLabel. To track more labels at once, raise createEngine's maxLabels option, or maxLabels3d for labels that are planes of the scene.",
	E1220:
		"Give render.addPass the options of its kind, such as { kind: 'scene', camera, writes: 'minimap', size: [256, 256] }. Give a compute pass a workgroup size that the shader declares and that a device runs, and a fallback for WebGL2. Give each pass a name and a texture name of its own. Remove passes that no longer draw before you add more.",
	E1221:
		'List the levels from the most detailed down, each with a larger error, a farther distance or a smaller coverage than the one before, at most 15 of them. Make each level from the same kind of arrays as the base mesh, with the same attributes, such as the same texture coordinates and tangents. Give a mesh that poses or moves its levels with setLevels, not buildLevels.',
	E1222:
		"Make the grid's texture with LightProbeGridData.toTexture(), which a 3D texture alone holds, or with textures.fromVolumeData(). An image texture, or one made with textures.fromData() and a depth, is a texture array, which the probe grid cannot bind.",
	E1223:
		"Give each feature and output a name of its own. Give a frame point and a kind that go together, and keep the order inside its band. Name resources, lighting slots and views from the lists, and give every output a neutral default. Declare only the reads and writes that the adapter binds: a full-screen effect reads 'sceneColor' and 'sceneDepth' and writes 'sceneColor', and the other adapters read and write none. One feature provides each lighting slot, and a setting takes the values that its range allows.",
	E1224:
		'Give scene.overrideMaterial a material that draws meshes, from materials.standard(), materials.unlit(), materials.shader() or materials.decal(), or null to draw each mesh with its own material.',
	E1225:
		"Give each add-on a namespace of its own: one name at declareAddonNamespace(), claimed once where the add-on's module loads, with the package that owns it. Let its shader library default to that name, keep its error codes inside 2000 to 9999, and give its quality keys names that the engine's table lacks. Give each feature, output and lighting slot a name that no other add-on registers. Two add-ons that share a name cannot load together.",
	E1226:
		"Name a residency group with a non-empty string, such as 'detail', or leave the option out for 'first-view', the group that the first frame waits for. Give one group to the loads that arrive together, so a scene names at most 30 groups: name the groups by what the player sees, not by file.",
	E1301:
		'Remove a ?gpu= switch or createEngine gpu option that forces a path this browser lacks. Update the browser, or turn on hardware acceleration in its settings. In the native app, the device offers no usable hardware graphics adapter: update the system software, or use a device with a supported GPU.',
	E1302:
		'Listen with engine.onFailure, and tell the player. When error.gpu.cause is too-heavy, this device cannot draw the scene: say so, and offer a smaller scene. Otherwise, when they choose to try again, destroy the engine, put a new canvas element in place of the old one, and start the engine on it with a lower quality preset or a smaller scene. Do not start again by itself: Chrome can refuse a new GPU device to a site for two minutes after two losses. On an iPhone or iPad the GPU process has a small memory budget, so close other tabs of the same site before the new start.',
	E1303:
		'Update the browser. Chrome and Edge 91, Firefox 89, Safari 18 and later versions run the engine.',
	E1304:
		'Lower the quality preset, use smaller or compressed textures, and share meshes and textures between objects. Destroy objects and textures that the scene no longer shows.',
	E1305:
		"Read the message: it quotes the GPU path. A buffer or texture past the device's limits names the limit: make the scene smaller there. Otherwise this is an engine bug: report it with the message and the browser.",
	E1306:
		'Update Safari to version 18 or later. On iPhone and iPad, update iOS or iPadOS to 18 or later, which updates the engine of every browser there.',
	E1307:
		"Read the message: it names the pipeline and quotes the driver. If it names a custom material, shorten that material's WGSL, with fewer texture reads, loops and calls. On a device with little memory, use a lower quality preset, smaller textures and fewer objects. Update the browser and the device's system software, and report an engine template with the device.",
	E1308:
		"Add 'webgl2' to the Vite plugin's shaders.gpuPaths option and build the page again, for a deployment whose devices may lack WebGPU. A build that ships one GPU path must always offer it.",
	E1309:
		"Start through startWithFallback(), which draws with WebGL2 on a new canvas after this error. Or put a new canvas in the page and call createEngine() again. Then update the browser and the device's system software, and report the message with the device's name.",
	E1401:
		'End the sketch module with export default defineSketch(...), and pass that module to createEngine.',
	E1402:
		'Reinstall the engine package so all of its parts come from one version. If you build the engine from source, run bun run build again.',
	E1403:
		'Create objects in the setup function you pass to defineSketch, or later, never when the sketch module loads.',
	E1404:
		"When the message quotes a failed import of a shader table, rebuild the page with this version of the plugin. Or purge the host's cache. Otherwise this is an engine bug: report it with the message and the browser, then destroy the engine and start it again.",
	E1405:
		"Read the message: it names the worker that did not start, and why. The sketch worker also reports an error that your sketch's setup function threw: fix the setup function. Otherwise, check that the page is served with the isolation headers and that the engine files load. Allow the workers in the `worker-src` of a Content-Security-Policy, and report the error if it repeats.",
	E1406:
		"Check that the host serves every file that the build wrote, at the paths that the build gave them. The engine's .wasm files, the KTX2 transcoder's files, the glTF loader's files, the meshopt decoder and the level planner's simplifier are among them. If the page loads at other times, the network dropped: reload the page.",
	E1407:
		'Give the sketch time to hold at in seconds, such as ?hold=1.5 or hold: 1.5. A bare ?hold holds at the time of the hold option, or at 0 without one.',
	E1408:
		'Fix the error that the message quotes. When the message gives a sketch time, the sketch failed at that time, and the console shows the error with its stack.',
	E1409:
		'Give memory.maximumMiB a whole number of MiB from 256 to 4096, such as 2048, or leave the option out for the default of 1024.',
	E1410:
		"Pass the sketch as new URL('./sketch.ts', import.meta.url), so that the bundler ships the module and the engine finds it. When the download worked, the module's own code threw the error that the message quotes while the module loaded: fix that error.",
	E1411:
		"Check the file's address: a relative address resolves against the page's address, and new URL('./file.png', import.meta.url) resolves against the sketch module's. Check that the server sends the file, and handle the error where the file is optional.",
	E1412:
		'Give `loadTexture` and `loadImageBitmap` a PNG, JPEG or WebP file, or an AVIF file in a browser that decodes AVIF. Give `loadTexture` KTX2 files of 2D ETC1S or UASTC data, as basisu writes them. Give `loadJson` valid JSON, and check that the server sends the file itself, not an error page. Save KTX2 textures no larger than `textures.maxSize` on each side.',
	E1413:
		"Serve the file from the same origin as the page, or have its server send Access-Control-Allow-Origin with the page's origin or *. On a page with Cross-Origin-Embedder-Policy: require-corp, the file needs that header too.",
	E1414:
		'Call engine.capture() while the engine runs, before destroy(). When the message names a GPU failure, wait for the engine to recover from it and call capture() again. When it says that the worker did not answer, the thread that draws is stuck, often inside a GPU call that never returned: reload the page, or start another engine on another canvas.',
	E1415:
		"Stop the other engine with destroy() and wait for its promise before you start this one. To run both at once, leave out sketchThread: 'main' on one of them, so that its sketch runs in a worker.",
	E1416:
		"Check that the file is a glTF 2.0 model: a .glb file, or a .gltf file with its buffers and images beside it. For a broken file, open it in the Khronos glTF Validator and export it again. For a skeleton that is too large, export each character to its own file. For a file over a size limit, split it or simplify its meshes. For a scene of large textures, raise `decodedMemoryMiB` in the options of `assets.loadGltf()`, to the budget that its images need. For light map coordinates that the message says collapse triangles, re-bake or re-pack the model's light map UVs, or load it with `lightMapUvCheck: 'off'` when the second coordinates serve another map.",
	E1417:
		'Export the model again without the extension that the message names, or import the add-on that the message names and register its handler on assets. Call createInstances with a model that has meshes and no instancing of its own, or with one of its meshes and a material.',
	E1418:
		"Add 'wasm-unsafe-eval' to the script-src of the page's Content-Security-Policy, for example script-src 'self' 'wasm-unsafe-eval'. It allows WebAssembly and no JavaScript eval. The hosting page of the docs gives the whole policy that the engine needs.",
	E1419:
		"Wait for the other engine's destroy() promise before you start a new engine on its canvas. In React, call destroy() in the effect's cleanup. When the message says that no engine can draw on the canvas again, put a new canvas element in its place.",
	E1420:
		"Remove the sketch's timers, event listeners and message handlers in its onDestroy callback, which runs when the engine stops. A page that destroys an engine before its first frame stops waiting for engine.firstFrame, or catches its rejection.",
	E1421:
		'Name each feature as the message lists it. Leave a feature out to let its shaders download the first time the sketch uses it.',
	E1422:
		"Add what the message names to the page's Content-Security-Policy. Its worker-src needs blob: and the origin of the engine's files, and its script-src and connect-src need that origin. For example: worker-src 'self' blob: https://cdn.example.com; script-src 'self' https://cdn.example.com 'wasm-unsafe-eval'; connect-src 'self' https://cdn.example.com. Or serve the engine's files from the page's own origin.",
	E1423:
		"Have the server of the engine's files send Access-Control-Allow-Origin with the page's origin or *, on every file: the scripts, the workers and the .wasm files. If it does, check that the file exists at the address that the message names.",
	E1424:
		'Deploy every file that the build wrote, the material-*.js, effect-*.js and curve-*.js files among them, from one build, and serve them as JavaScript at the paths that the build gave them. A strict Content-Security-Policy must allow them in its script-src. On the dev server, reload the page. After a failure during play, destroy the engine: the fault is deterministic, so fix the deploy and reload rather than starting another engine.',
	E1425:
		'Call engine.requestPointerLock() from a click or key handler; browsers lock only after a user acts. An iframe needs allow-pointer-lock in its sandbox attribute. Phones and native hosts without pointer capture refuse; give touch screens other controls. Esc ends the lock, and Chrome refuses a new one for about a second.',
	E1426:
		"Lock the pointer through the code that records the page's input, which reads the mouse's movement: call canvas.requestPointerLock() there. Or start the engine without input: false, so that the sketch reads the movement through engine.requestPointerLock().",
	E1427:
		"Wait for the earlier swap to settle, for engine.presetChecked, or for engine.setPaused(false), before you call engine.swapScene() again. A swap needs a live engine, not hold mode, a replay or a recording. If the new sketch's setup threw, fix that error and swap again: the engine still runs, with an empty scene.",
	E1430:
		"Destroy a probe that you no longer need before you make another, or let one probe's box cover more of the scene. Probes blend where their boxes overlap, so a few large boxes with a blend distance often look as good as many small ones. For the views, remove a scene pass or a reflection pass before you make the first probe.",
	E1431:
		"Serve the engine's area-light-tables.bin file at the address that the message names. A build with the null3D Vite plugin copies it beside the engine's code: deploy it with the rest of the build. When the engine's files come from another origin, that server must send Access-Control-Allow-Origin, and the page's connect-src must allow the origin.",
	E1432:
		"Run bunx @null3d/cli upgrade in the project's folder, then bun install, so that every null3D package takes one version. An add-on that the project builds itself names the engine version that the project develops against.",
	E1433:
		"Install the release of the add-on that matches this engine's plugin interface, or run the project on an engine whose plugin interface the add-on declares. The engine's own add-ons need no range: run bunx @null3d/cli upgrade, then bun install, so that each one takes the engine's version.",
	E1434:
		"Read the fault that the message names in the baked light file. A probe grid is version 1 of the format, which https://github.com/null3d-engine/null3d/blob/main/docs/guides/baked-light-data.md describes: a JSON object with the marker null3d.baked-light, the version, the kind, and the base64 payloads that a probe grid needs. A light map is version 2: a small metadata file that names a binary radiance file and, for a direction, a binary direction file beside it. Make each payload's length match the counts or the size that the same file gives. Read the file to its end, since a file cut short has no complete JSON. For a direction that directionCheck: 'error' refused, bake the direction again for every lit texel, as a unit vector times 127, and write it at half the radiance's sides so the load does not resample it; the guide's table of warning codes gives each fault.",
	E1435:
		"Record the session again with the engine that recorded it, or update the engine that reads the file. When the message names a sketch, open the page with that sketch: a replay runs the file's frames on the scene that recorded them. When it names a key or a fixed step rate, the recording came from a sketch that this engine cannot run as it ran. A replay starts at the file's first frame, so a file must come from a session that started at the page's first frame.",
	E1436:
		'Ask for the pick again: the engine started a new GPU device, which answers a new pick. A pick that waits when the device is lost is rejected rather than repeated, because the frame that recorded it drew on the lost device.',
	E1437:
		"Run the command again: a download that broke off, or that something changed on the way, fails the check. If the check fails again, a proxy or a mirror between this computer and Google's storage changes the file, so download without it. A refused archive is a warning, and stops the command only when `NULL3D_CHROME=testing` asks for Chrome for Testing alone. A platform with no Chrome for Testing build draws with the installed Google Chrome, or with Playwright's Chromium when `CI=1` is set.",
	E1438:
		'Install every @null3d package at one version, with bunx @null3d/cli upgrade and bun install. Delete node_modules/.vite and node_modules/.cache/null3d-shaders, and restart the dev server. A production deploy needs a new build, and any host or service-worker cache of the old files needs a purge too.',
	E1439:
		"Give the mesh a light path: an environment from scene.setEnvironment() and an envIntensity above 0, a probe grid or a reflection probe, a scene light whose layers share a camera with the mesh, a light map on a material with a diffuse color, or an emissive or unlit material. A metal takes nothing from a light map, and a dielectric with environmentDiffuse: false takes nothing from the environment or the probe grid. For W1443, give the mesh the set of texture coordinates that the bake used, or load the light map with uvSet: 0 when its bake used the first set. For W1447, raise the light's bias and normalBias, or move the light further from the surface; ?view=shadows-local shows the surface's shadow. await scene.lightingReport() lists the paths of every mesh. Light the scene in the setup, or await the loads that light it. Use lightingCheck: 'warn' to warn and keep drawing.",
	E1448:
		"Fix the cause that the message names, such as a file's address. If the scene can do without the work, catch its rejection in the sketch: ctx.engine.settleAfter(work.catch(() => {})). On the page, catch the rejection of engine.settled and engine.sceneBuilt, then show the scene as it is or a message, and hide the loading screen.",
	E1449:
		"Take the name out of createEngine()'s leaveOut list, or remove the call that the message names.",
	E1501:
		'Share meshes, materials and textures between objects instead of creating them per object. Draw many copies of one mesh with an instance batch, and size each batch for the rows it uses. For a large crowd of skinned characters on WebGPU, use models with fewer vertices or fewer copies. The crowd draws again once it fits.',
	E1502:
		"Name in reads only the textures that your other passes write, as their writes option spells them. Add the pass that writes a texture before a pass that reads it, and remove a pass that reads a texture before the pass that writes it. If the message names only the engine's own passes, report it with the message, the browser and the quality preset.",
	E1503:
		"Give each pass's texture a name that no other pass writes. The engine's own passes write sceneColor, sceneDepth, outlineMask and the other names that render.dumpGraph() shows, so pick another name.",
	E1504:
		'Break the loop: a pass cannot read its own texture. To show a mirror in a mirror, add a pass for the inner mirror first, and let the outer pass read its texture.',
	E1505:
		"Draw into targets of one size and one sample count in each pass, and into at most four color targets. If the message names only the engine's own passes, report it with the message, the browser and the quality preset.",
	E1506:
		"Create the draw in the sketch's setup, and await addComputeInstances() there, before the first frame. A device that draws directly fixes that choice at its first frame, and cannot take a draw whose count the GPU writes after it. Destroy the draw to let the frames draw again.",
	E1601:
		'Name stores and values with 1 to 64 letters, digits, dots, dashes and underscores. Save text or bytes: turn an object into text with JSON.stringify() first. Cut text between whole characters, not inside an emoji.',
	E1602:
		'Tell the player that the game cannot save or load now, and try again later. Do not start a new game and save it: the old progress may still be there. A private window, a blocked third-party frame, a browser setting or a device without free space can refuse storage.',
	E1603:
		'Keep the damaged value until the player agrees to lose it. Then save a new value under the same name, or delete the name. To lose less, keep an earlier save under a second name.',
	E1604:
		'Save less: leave out what the game can work out again, delete old saves with delete(), and split a large value over several names. The value that was saved before is still there.',
	E1605:
		'Ask the player to free space on the device, and then save again. The value that was saved before is still there.',
} satisfies Record<string, string>;

/**
 * The code of an engine error. Each code has a docs page that gives its cause and its fix.
 *
 * @category api/engine
 */
export type ErrorCode = keyof typeof ERROR_FIXES;

/** Each code's fix, as a thread holds the table. */
export type ErrorFixes = Readonly<Record<ErrorCode, string>>;
