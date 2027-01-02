// The engine's error table for the docs: each code's title, cause, example and first version, joined
// with its fix from fixes.ts. tools/gen-docs.ts writes each code's docs page from it (docs/errors/).
// The engine's runtime code never imports this file, because that would bundle the docs text of
// every code into the engine's JavaScript: it imports the fixes alone. The render graph's codes
// (15xx from 1502) are `GraphError` in crates/null3d-render/src/graph/error.rs, and a Rust test
// keeps their examples equal to the messages the graph prints.

import { ERROR_FIXES, type ErrorCode } from './fixes';

export interface ErrorEntry {
	/** A short name for the error. */
	title: string;
	/** What went wrong, in one or two sentences. It is the page summary and the index cell too. */
	cause: string;
	/** How to fix it. */
	fix: string;
	/** A message as the engine prints it. */
	example: string;
	/** One short line for each separate cause. */
	cases?: string[];
	/** Dense detail for implementers: limits, figures and how the engine checks. Docs only. */
	details?: string;
	/** What the details block holds, for its summary line. Docs only. */
	detailsSummary?: string;
	/** One line for each case's fix, such as "If <case>: <step>". Docs only. */
	fixCases?: string[];
	/** Dense detail of the fixes that apply to one case each. Docs only. */
	fixDetails?: string;
	/** What the fixes block holds, for its summary line. Docs only. */
	fixDetailsSummary?: string;
	/** How the error reaches the page's code, when it is not a call that throws it. Docs only. */
	reaches?: string;
	/** The docs pages that explain the feature, by page ID. Docs only. */
	see?: string[];
}

/** Each code's docs text besides its fix. */
const DOCS = {
	E1101: {
		title: 'Stale handle',
		cause:
			'A call used an object, instance batch or resource after you destroyed it, or after `engine.swapScene` freed a material, mesh, texture or loaded resource that an earlier setup made. The engine reuses the freed slot, but a call through the old handle never changes the object that takes it.',
		example:
			'E1101: setPosition() was called on "Crate" (slot 7), which was destroyed in frame 120.',
		cases: [
			'A call used an object, an instance batch or a resource after `destroy()`.',
			'A setup used a material, mesh, texture or loaded resource that an earlier setup made. `engine.swapScene` frees those, so the new setup makes its own.',
		],
		details:
			"Development builds check every call on a scene object. Release builds skip that check: a destroyed object's setters write to a row that no object uses, and a second `destroy()` frees nothing.\n\nThe engine core checks each change that waits for the next frame and logs E1101 for a change to a destroyed object, such as a destroyed parent. Meshes, textures, color tables, probes, environments and instance batches throw E1101 in every build. A batch's array getters do too. An array that you read from a batch before its destroy can point at memory that another batch now uses.\n\nA material that `engine.swapScene` freed throws E1101 in every build, and its message names the swap.",
		detailsSummary: 'which builds check',
		see: ['concepts/handles'],
	},
	E1102: {
		title: 'Too many objects',
		cause:
			'The scene, the table of instance batches, the morph weight table or the queue of changes for the next frame is full. The message names which one, and how many it holds.',
		example: 'E1102: createMesh() failed: the scene already holds 1048575 objects.',
	},
	E1103: {
		title: 'Object from another engine',
		cause: 'A call received an object that this engine did not create.',
		example: 'E1103: createInstances() got a mesh that is not from this engine.',
	},
	E1104: {
		title: 'Parent loop',
		cause:
			'A call would make an object its own ancestor: the new parent is the object itself or one of its descendants.',
		example:
			'E1104: a queued change on an object (slot 9) would put it under its own descendant (slot 12).',
	},
	E1105: {
		title: 'Unknown command',
		cause:
			"The engine core received a structural change it does not know, so the engine's JavaScript and its core come from different builds.",
		example: 'E1105: the engine core received command 42.',
	},
	E1106: {
		title: 'Object never created',
		cause:
			'A call such as `setVisible` or `setParent` queued a change for an object that the engine never created. The engine creates an object when the next frame starts. When that fails, for example because its parent was destroyed, the object never joins the scene.',
		example: 'E1106: a queued change named an object (slot 7), which the engine never created.',
	},
	E1107: {
		title: 'Object created twice',
		cause:
			"The engine core received a second create command for one object, so the engine's JavaScript and its core disagree about the scene. The core skips that command, and the scene keeps running.",
		example: 'E1107: the object in slot 7 was created twice.',
	},
	E1108: {
		title: 'Value out of range',
		cause:
			"A call received a number outside the range it takes. Examples are a row past the capacity of an instance batch, an opacity above 1, a negative radius, and a camera's far plane that does not lie beyond its near plane. `lamp.cone()` throws it in every build for an angle of 0 or below, or above 1.4 radians. Development builds also throw it for a light picture of the wrong kind, such as a flat picture on a point light's `map`.",
		example: 'E1108: setActiveCount() got 1200, above the limit of 1000.',
	},
	E1109: {
		title: 'Engine memory full',
		cause:
			'The engine could not create or grow its WebAssembly memory. A page with worker threads gives the engine 1 GiB by default, the supported maximum. The `memory` option of `createEngine()` takes up to 4 GiB, a measurement on each device. Many instance rows, a mesh of millions of vertices, or the first frame that copies every mesh can fill it. A full heap also stops the frames before they upload the textures that wait, and a stall of 10 seconds makes `engine.texturesResident` reject.',
		example:
			'E1109: createInstances() failed: the engine could not get 1282 MB more memory under its memory maximum of 1,024 MiB.',
		details:
			"Each instance row takes about 210 bytes, or about 300 with per-row colors or values. About 5 million rows fill 1 GiB, along with the rest of the scene. Building a mesh with normals to compute takes about 100 bytes per vertex for a moment.\n\nThe first frame copies every mesh of the scene. A scene with 84 MiB of meshes peaks at about 270 MiB on the direct path. It peaks at about 205 MiB on the indirect path.\n\nThe engine keeps the last 8 MiB under the limit for its own small requests. Once they reach it, each frame fails until the scene frees enough memory to give that room back. Then the frames draw again, and a stop after 30 frames in a row have drawn reports E1109 again.\n\nThe engine takes the room back in blocks of up to 4 MiB, each from one unbroken stretch of free memory. Memory freed only in smaller pieces does not end the stop.\n\nA texture that waits to upload while every frame fails for memory holds up the scene's materials. When this lasts for 10 seconds of the scene's time, the engine reports E1109 for the stall, and `engine.texturesResident` rejects. The engine keeps drawing, and the uploads finish when memory frees.\n\nWhen the browser refuses the engine's memory at its start, the engine tries again for about 45 seconds before it fails. It reports memory-wait through onProgress after 10 seconds.\n\nA browser can refuse memory sooner, as phones often do, or while an engine that stopped before still holds its memory.",
		detailsSummary: 'memory figures and the retry',
		fixCases: [
			'For a huge mesh: split it into smaller meshes, or simplify it.',
			'For a batch that draws no colors: give it colors only when it needs them.',
			'For several engines on one page: destroy the engines you no longer use, or keep one and detach and attach it. A smaller maximum leaves room for more engines.',
		],
		see: ['guides/performance'],
	},
	E1110: {
		title: 'Unmarked write to a static object',
		cause:
			"A static object's position, rotation, scale or bounding sphere changed without a setter. The engine updates a static object only in a frame where a setter marks it or its parent moves. A row of a static instance, sprite or point batch that changed without `markDirty()` raises it too.",
		example: 'E1110: the position of "Crate" (slot 7) changed without a setter.',
		details:
			'The change can show late, or never. Development builds check for these writes in every frame. Release builds leave the check out, so no error comes, and the picture can stay wrong.',
		detailsSummary: 'when the check runs',
		see: ['concepts/static-dynamic'],
	},
	E1111: {
		title: 'Mesh or model still in use',
		cause:
			'A call to destroy() named a mesh, or a model that assets.loadGltf loaded, while an object or an instance batch still uses it. For a model, that includes objects that use one of its meshes or materials, and objects that its animation clips move. The engine keeps the mesh or model, so nothing draws freed memory.',
		example:
			'E1111: mesh.destroy() was called on a mesh that "Crate" (slot 7) still uses. Destroy the objects and instance batches that use it first.',
	},
	E1112: {
		title: 'Unsupported cookie texture',
		cause:
			"A spot light's map copies its picture once, when the texture's texels reach the GPU. A video's texture and a render pass's texture change every frame, and a 3D or cube texture holds more than one image, so none of them fits the copy. A destroyed texture has no picture to copy, and neither does one whose largest levels the texture memory budget dropped.",
		example:
			"E1112: setMap() got a texture that changes every frame on a spot light, which a spot light's map copies once. Give a still texture, such as one that assets.loadTexture loaded.",
	},
	E1203: {
		title: 'Invalid number',
		cause: 'A call received a number that is not finite, such as NaN or Infinity.',
		example:
			'E1203: setPosition() got NaN for x on "Player" (slot 12). Check the value computed before this call.',
	},
	E1204: {
		title: 'Invalid color',
		cause:
			"A call received a color that is not a hex string, a number from 0 to 0xffffff, or three linear components in the call's range. Most colors take components from 0 to 1, such as a lit material's color, a light's color and an outline's color. A color that is light takes them from 0 to 65504. These are the fog and background colors, `emissive`, a pass's `clearColor`, and the color of unlit materials, sprites, points and unlit lines. A `specularColor` takes any number from 0 to the largest 32-bit float. Where the call holds components to a range, the message gives it.",
		example:
			'E1204: setBackground() got the color "blue-ish". Its linear components run from 0 to 65504.',
	},
	E1205: {
		title: 'Unknown input name',
		cause:
			'An input call received a name that no key, button or action has, or `input.actions.define()` received an action name that a key or button already has. `on()` and `off()` received an event type that objects do not have. Names are case-sensitive: `KeyW` is the W key, and `keyW` names nothing.',
		example: 'E1205: isDown() got "keyW", which names no key, button or action.',
	},
	E1206: {
		title: 'Invalid mesh arrays',
		cause:
			'A call that builds or updates a mesh, a line or a set of points got arrays that do not fit. An array can have the wrong length, an index can name no vertex, or a value can be NaN or Infinity. Or the mesh is valid, and a custom material needs a vertex list that it lacks.',
		cases: [
			'The arrays do not fit: the message names the call, the array and what it got.',
			"The mesh is valid, but the shader of its custom material reads a vertex list that the mesh lacks, such as `tangents`, `colors` or `targets`. The mesh does not draw with that material. A development build says so on the console, once for each mesh and material, with the names of the missing lists and the material's name. A production build does not check.",
		],
		example: 'E1206: geometry.fromArrays() got 9 numbers in normals for 4 vertices, not 12.',
		details:
			'| Call | Refuses |\n| --- | --- |\n| `geometry.fromArrays()` | an array of the wrong length, an index past the last vertex, a NaN or Infinity value, missing normals, normals both given and computed, both `targets` and `morphTargets`, no indices with a vertex count that is not a multiple of three, more than 255 targets that move one vertex, more deltas in all than the engine holds for the targets of every mesh, and `targets`, `morphTargets` or `joints` beside `levels: { cards: true }` |\n| `scene.createLines()` | fewer than 2 points, an odd count for segment pairs, and colors that do not match the points |\n| `scene.createPoints()` | no points, and colors that are not 3 or 4 numbers per point |\n| `mesh.updateVertices()` | an attribute that the mesh lacks or that takes no updates, another array type than the mesh keeps, an array that does not hold every vertex, vertices past the last one, a mesh with joints or morph targets, `targets` for a mesh of leaf cards, and a start or count that is not a whole number of 0 or more |',
		detailsSummary: 'what each call checks',
		fixCases: [
			'For a mesh that lacks a vertex list: give `geometry.fromArrays` the list that the message names. Or take the input out of the shader, or draw the mesh with another material.',
			'For `mesh.updateVertices()`: give values for every vertex, in the array type that the mesh keeps, for an attribute that the mesh has.',
		],
	},
	E1207: {
		title: 'Invalid layer mask',
		cause:
			'A call that sets layers received a number that is not a 32-bit layer mask: a fraction, NaN, or a number past 32 bits.',
		example: 'E1207: setLayers() got 2.5 on "Player" (slot 12), which is not a 32-bit layer mask.',
	},
	E1208: {
		title: 'Invalid argument',
		cause:
			"A call received an argument or option it cannot use. A texture call can get an option the engine does not know, an image without pixels or larger than the device takes, data that does not fit the texture's size and format, or numbers that make no color grading table or environment. A `remake` function of `fromData` can throw or return data that does not fit, after the browser took the GPU away. With a KTX2 file, it can be an option that the file cannot take, or an update of its texture. A glTF load can get a `decodedMemoryMiB` outside 64 to 16,384, or an `anisotropy` outside 1 to 16. `scene.createGroundCover` can get a size of 0, more than 512 cells along a side, or a list of heights that does not fit its cells.",
		example:
			'E1208: textures.fromData() got 12 numbers for 2 x 2 x 1 texels, not 16: give four per texel.',
		see: ['api/textures', 'api/assets'],
	},
	E1209: {
		title: 'Too many textures',
		cause:
			'A material whose shader reads more textures than a WebGL2 shader stage has units. The engine numbers the textures that a program reads, and WebGL2 gives every stage at least 16 units, as many as the device reports. The lit shader reads most of them, so a custom material or add-on draw reaches the limit with its own textures, beside the maps and the shadows.',
		example:
			'E1209: a WebGL2 program reads 18 textures in its fragment stage, and a stage has 16 units: give the material fewer textures.',
	},
	E1213: {
		title: 'Invalid setting',
		cause:
			'A call received a setting that it does not have, or a value that the setting does not take. A tone mapping that the engine does not know, or a grading control outside its range, are examples.',
		example: `E1213: post.set() got the tone mapping "filmic", which is not 'agx', 'agx-punchy', 'neutral', 'aces' or 'none'.`,
		details:
			'`post.set()` refuses a tone mapping that the engine does not know, a negative exposure, and a grading control outside its range.\n\n`assets.builtinEnvironment()` refuses a name that no built-in environment has.\n\n`assets.registerGltfExtension()` refuses a handler that names no extension, that another handler reads, or that returns a part without a mesh or a material.\n\n`createEngine()` refuses sketch data that is not plain JSON data, or that takes more than 64 KiB as JSON.\n\n`post.addEffect()` refuses a ninth effect, since at most 8 run at once, and a `bloomLevel` outside 0 to 9, or a level on WGSL that never calls `effectBloom`.\n\n`engine.registerVideo()` refuses a name that is empty or that another video holds, and a value that is not a video element. It refuses a `maxSize` outside 1 to 4,096, and a negative `frameRate`.\n\n`createDirectionalLight()` and the other light calls refuse an `intensityUnit` that their kind of light does not take, and `setHeroShadow()` refuses a value that is not an object.\n\n`engine.resident()`, on the page and in the sketch, refuses options that are not an object, and any option, since a wait for a residency group takes none.\n\n`debug.probePixel()` refuses in a release build, and on a held or paused page, where it cannot draw the channel frames it reads.',
		detailsSummary: 'some of the calls and settings that raise it',
		see: ['api/materials', 'guides/video-textures'],
	},
	E1214: {
		title: 'Invalid sketch option',
		cause:
			"defineSketch() received an option out of its range. fixedRate must be a number above 0, and maxFixedSteps a whole number of 1 or more. downloads must be an array of file addresses: an empty string, or a string that is not an address, fails. lightingCheck must be 'warn', 'error' or 'off'. The engine checks the options before it runs the setup function.",
		example: 'E1214: defineSketch() got 0 for fixedRate.',
	},
	E1215: {
		title: 'Invalid custom WGSL',
		cause:
			'`materials.shader()`, `post.addEffect()`, `post.set()`, `scene.setSkyLayer()` or `render.addPass()` received WGSL that it cannot draw with. The engine takes only WGSL that the null3D Vite plugin compiled, as a shader of the kind that the call takes.',
		example:
			'E1215: materials.shader() got WGSL as text, which the null3D Vite plugin did not compile.',
		fixDetails:
			'| Call | WGSL declares |\n| --- | --- |\n| `materials.shader()`, surface | `fn surface(input: SurfaceInput) -> Surface`, with no `@vertex` or `@fragment` entry |\n| `materials.shader()`, unlit | `fn unlit(input: SurfaceInput) -> vec4f`, in place of `surface` |\n| `materials.shader()`, vertex offset | `fn vertexOffset(input: VertexInput) -> vec3f` |\n| `materials.shader()`, lobe | `fn lobe(input: LobeInput) -> vec3f` |\n| `materials.shader()`, shadow coverage | `fn coverage(input: SurfaceInput) -> f32` |\n| `materials.shader()`, full shader | a `@vertex` entry that takes an `InstanceIn` from `null3d::mesh` |\n| `materials.shader()`, own vertices | a `@vertex` entry with `@builtin(vertex_index)` and `@builtin(instance_index)`, and no mesh attribute |\n| `render.addPass()`, full-screen | `fn effect(input: EffectInput) -> vec4f` |\n| `render.addPass()`, compute | a `@compute` entry point |\n| `post.addEffect()` | `fn effect(input: EffectInput) -> vec4f` |\n| `post.set({ toneMapping })` | `fn toneCurve(color: vec3f) -> vec3f` |\n| `scene.setSkyLayer()` | `fn skyLayer(input: SkyLayerInput) -> SkyLayer` |',
		fixDetailsSummary: 'the WGSL that each call declares',
		see: ['guides/custom-shaders'],
	},
	E1216: {
		title: 'Invalid uniform or texture',
		cause:
			"A custom material's or effect's uniforms or textures did not match its WGSL. The options take the names of the fields of `struct Uniforms` and of the WGSL's texture declarations. Give each one a value or texture of the type that its declaration takes, and leave standard values such as `color` to `set()`.",
		example:
			"E1216: materials.shader.set() got speeed, which is not a uniform of the material's WGSL.",
		fixDetails:
			'| WGSL type | Give |\n| --- | --- |\n| `f32` | a number from about -3.4e38 to 3.4e38, which stays finite as a 32-bit float |\n| `i32` | a whole number |\n| `u32` | a whole number |\n| `vec2f` | an array of 2 numbers from about -3.4e38 to 3.4e38 |\n| `vec3f` | a color, or an array of 3 numbers from about -3.4e38 to 3.4e38 |\n| `vec4f` | an array of 4 numbers from about -3.4e38 to 3.4e38 |\n| `texture_2d<f32>` | a texture of one layer |\n| `texture_2d_array<f32>` | a texture of one or more layers, from `textures.fromData()` with a depth or a KTX2 file of layers |',
		fixDetailsSummary: 'the value that each WGSL type takes',
		see: ['guides/custom-shaders'],
	},
	E1217: {
		title: 'Invalid material or draw option',
		cause:
			'A material factory, scene.createLines(), scene.createPoints(), scene.createVertexDraw() or scene.createParticleBuffer() got an option value that it does not take, or two options that cannot go together. The message names the option and the rule it breaks.',
		see: ['api/materials', 'api/lines', 'api/particles'],
		example: `E1217: materials.standard() got the alpha mode "cutout"; it takes 'opaque', 'mask', 'hash' or 'blend'.`,
		details:
			"A material factory or a draw call received an option value that it does not take, such as an unknown alpha mode, blending or line mode. Custom materials refuse the 'weighted' blending, and take alpha to coverage or the hash mode only where their WGSL sets or reads the surface's alpha. A material that lets light through refuses the hash alpha mode and the weighted blending.\n\nA particle draw that joins its particles into a strip draws one strip for each stretch, so it takes no `map`: `createParticleBuffer()` and `createParticles()` throw for a `map` with `joined`. A draw made by `scene.createVertexDraw()` blends in the transparent pass, so it takes the blend alpha mode alone and no weighted blending.\n\n`parallax` needs a displacement map, and takes an opaque or masked surface: it refuses the blend alpha mode, transmission and diffuse transmission. A light map direction needs a light map, and `lightMapDecode` takes 'srgb' or 'rgbm' alone.\n\n`material.setMaps` refuses a map that needs a feature that the material was created without. That is a layer's map without the layer, a transmission or thickness map without transmission, and the diffuse transmission maps without diffuse transmission. It also refuses a normal map on a material created with a bump map, and the bump map, the displacement map and `parallax`. The maps of an unlit material and a shadow catcher stay as they were created, and their `setMaps` throws.\n\nA material with `surfaceMasks` refuses `aoMap`, since the mask texture fills the occlusion map slot with occlusion in red, and `setMaps` refuses `aoMap` on it.\n\nA layered material, with a clear coat, a sheen, iridescence or anisotropy, refuses a light map, specular maps, and two textures for a pair of layer maps that glTF packs into one. It refuses a transmission or a thickness map only where one of its layer maps fills the array that the map samples: the clear coat's normal map and iridescence's thickness map fill the array that the transmission map samples, and the sheen's maps and the anisotropy map fill the array that the thickness map samples.\n\nA material with transmission refuses a thickness map beside a specular color map, whose sRGB texture never shares the thickness map's array, and other materials refuse those two maps.\n\nA material that lets light through to its other side refuses the specular maps, whose places its diffuse transmission maps take, a clear coat, a sheen and the weighted blending, and other materials refuse the diffuse transmission maps. A custom material refuses subsurfaceRadius, which only a standard material takes. A custom material whose WGSL declares a coverage function takes the mask mode, or the blend mode with the cutoff that its shadow caster tests.\n\nA custom material whose WGSL never names transmission, diffuse transmission or the layers refuses those options, since it has no builds that draw them. A custom material's scene inputs are 'sceneDepth' alone: it refuses an unknown or repeated input, and 'sceneColor', 'normals' and 'motionVectors'. It refuses a declared depth that its WGSL does not read, and WGSL that reads the depth without declaring it. It also refuses more than 6 textures beside the depth.",
		detailsSummary: 'the rules for each material, draw and particle option',
	},
	E1218: {
		title: 'Invalid animation call',
		cause:
			'An animation call, or animation data that the engine loads, named something that does not exist or gave a value out of range. The call can be an animator call, a morph-weight call or `animateProperty()`.',
		example: `E1218: play() got "rnu", which names no clip of "Hero" (slot 3). Its clips are idle, run and walk.`,
		cases: [
			'An unknown clip, layer or joint.',
			'An option out of range, such as a negative fade, a layer outside 0 to 3, or a weight outside 0 to 1.',
			'`animator()` on an object that has no animation clips.',
			'A morph target that the mesh does not have.',
			'Two clips with the same name, or a clip event named `loop` or `finished`.',
			'Animation data that the core refuses, such as a skeleton that lists a joint before its parent.',
			'A clip of more than 4,194,304 keys, which is its frames times its tracks.',
		],
	},
	E1219: {
		title: 'Invalid label',
		cause:
			"ui.trackLabel() or ui.untrackLabel() got an id that is not a string with at least one character. Or trackLabel() got a transform that is not 'screen', 'world' or 'billboard', or a rotation that is not a number for a label that faces the camera. Or the sketch tracked more labels at once than createEngine's maxLabels option allows: 4,096 by default. A label that is a plane of the scene counts against maxLabels3d instead, which holds 256 by default.",
		example:
			'E1219: trackLabel() could not track "hp-4097": the engine already tracks 4096 labels. Raise createEngine()\'s maxLabels option for more.',
	},
	E1220: {
		title: 'Invalid render pass',
		cause:
			'A render pass call got options that it does not take, or a pass of a kind that it does not work on. The message names the call and the rule that it breaks.',
		example:
			'E1220: render.addPass() got writes "minimap", which the pass "minimap" writes already. Give each pass a texture name of its own.',
		details:
			'`render.addPass()` refuses an unknown kind or option, no camera, and a size outside 1 to the largest texture. It refuses both a size and a scale, an unknown input image, and a workgroup size or dispatch that a device cannot run.\n\nIt refuses a format that a compute pass does not write, and a compute pass on WebGL2 with no fallback. It refuses a texture name or pass name that another pass has, and a 32nd live pass.\n\nA reflection pass refuses a box of `shownBy` without two corners in order, and `render.setPassShownBy()` a pass of another kind.\n\nPasses share 32 views with `scene.createView` views and reflection probes. The camera takes one, so at most 31 passes draw. Fewer passes draw with views or probes, because the captures of a probe take 6.\n\nA compute pass takes 1 to 256 layers, and 128 or fewer with history. A pass with history keeps two states. A pass without history refuses more than one step, and a pass with history refuses buffers. `buffers` takes the two handles of one instance draw.\n\nA pass with `buffers` has no storage texture, gives its workgroup counts through `dispatch`, takes no format, size, scale or fallback, and runs on WebGPU alone.\n\n`textures.fromPass()`, `render.setPassEnabled()` and `render.removePass()` take any render pass. `render.setPassUniform()` takes a full-screen pass. `render.setPassUniforms()` takes a compute pass and at most 32 numbers. `render.setPassSteps()` takes a compute pass and 0 to 65,535 steps. More than one step needs a pass with history. `render.resetPass()` takes a compute pass. `render.readPass()` takes a compute pass and a region of whole texels, with a width and height from 1 to 64. Give the layer as a whole number from 0, or leave it out. A read that waits more than 240 frames fails. `render.setPassEvery()` takes a whole cadence from 1.',
		detailsSummary: 'what each render call refuses',
	},
	E1221: {
		title: 'Invalid levels of detail',
		cause:
			"`mesh.setLevels()` received levels that the mesh cannot take, or a glTF file's MSFT_lod levels could not become them. Each level gives one of an error, a distance and a coverage, and the switch distances grow from level to level.",
		example:
			'E1221: mesh.setLevels() got an error of 0.02 for level 2, not above the 0.05 of level 1. Errors grow from level to level.',
		details:
			"A mesh takes at most 15 lower levels. Each level gives exactly one of an error, a distance and a coverage, as a finite number above 0. Its switch distance must lie farther than the level before it, and a coarser level covers more of the screen, so its coverage is smaller.\n\nEach level must be another live mesh of the same engine, with the same vertex attributes as the base mesh. A level's material, where it gives one, must be a live material of the same engine. The `fov` option sets the reference view, and lies between 0 and 180.\n\nA file's levels of a mesh of leaf cards each keep a share of its card area, each a smaller share than the one before.\n\n`mesh.buildLevels()` refuses a mesh with joints, morph targets or a vertex record, whose shape poses or moves, and `cards: true` for a mesh made without leaf cards.",
		detailsSummary: 'the rules for each level',
	},
	E1222: {
		title: 'Invalid light probe grid texture',
		cause:
			'scene.setLightProbeGrid() received a texture that is not a 3D texture. A probe grid sample reads a 3D texture, so the frame cannot bind a texture array in its place. setLightProbeGrid() also refuses a texture that is not live.',
		example:
			"E1222: setLightProbeGrid() got a texture that is not a 3D texture. Make the grid's texture with LightProbeGridData.toTexture().",
	},
	E1223: {
		title: 'Invalid feature description',
		cause:
			'A call that registers a feature, a feature draw, an instance draw, a full-screen effect, a sky layer or a compute pass got a description it cannot take. The message names the value and the rule that it breaks.',
		example:
			"E1223: FeatureRegistry.add() got the slot 'ao', which the feature 'ambient-occlusion' provides already. One feature provides each lighting slot.",
		details:
			"- Names: a name that is empty, longer than 64 characters, or holds a line break. A feature, output or debug view name that another feature has. An output name that names one of the engine's own resources.\n- Frame points, kinds and order: a frame point or kind that does not exist, or two that do not go together. A kind, read, write or view without a frame point. An order outside its band.\n- Resources, slots, views and outputs: an unknown resource, lighting slot or view, or the same one twice. An output without a neutral default. A read or a write that the adapter does not bind. A lighting slot that another feature provides. A debug view that names an engine view, or whose set is not a function.\n- Settings and budgets: an option that a description does not take. A setting whose presets are not four values from its range. A governor without a budget. A budget whose presets are not four times above 0, or whose minimum is outside 0 to 1.\n- The GPU scope: a pass that `render.addPass()` did not return.",
		detailsSummary: 'every description that the engine refuses',
		fixDetails:
			"| Kind | Frame point | Views | Rules |\n| --- | --- | --- | --- |\n| Draw | 'opaque', 'transparent' or 'resolve' | main | The alpha mode must match the frame. Reads or writes no scene resource: a blended draw reads the scene's depth through its material's sceneInputs. |\n| Instance draw | 'opaque' | main | Reads or writes no scene resource. |\n| Full-screen effect | 'resolve' | main | Reads 'sceneColor', and 'sceneDepth' when its WGSL reads the depth. Writes 'sceneColor' alone. |\n| Sky layer | 'background' | main, scenePass and reflection | Provides 'sky'. Reads or writes no scene resource. |\n| Compute pass | 'background', 'opaque', 'transparent', 'resolve' or 'post' | main | Reads or writes no scene resource. Publishes one output texture, or fills an instance draw's buffers. |\n\nA full-screen effect publishes no texture and provides no lighting slot. A compute pass that fills an instance draw publishes no output. A budget gives its time in ms at full quality on each preset: four numbers above 0.",
		fixDetailsSummary: 'what each kind of feature accepts',
	},
	E1224: {
		title: 'Material cannot draw a mesh',
		cause:
			'scene.overrideMaterial received a sprite, point or line material. Such a material draws the rows of its batch, or a sprite or line of its own, rather than the surface of a mesh, so it cannot stand in for every mesh of the pass.',
		example:
			'E1224: scene.overrideMaterial got a sprite material. It takes a material that draws meshes, from materials.standard(), materials.unlit(), materials.shader() or materials.decal().',
	},
	E1225: {
		title: 'Add-on name clash',
		cause:
			'An add-on registered a name that the engine or another add-on holds: its namespace, its shader library, an error-code range, a quality key, or the name of a feature, output or lighting slot. A namespace also names the package that owns it, so a second add-on that takes the name is refused even when its other fields match, while a reload of the same package keeps its namespace. Two add-ons cannot share a name, a range or a key, because the engine would have two answers for one of them.',
		example:
			"E1225: declareAddonNamespace() got the add-on name 'water' for the package '@ben/water', which the package '@ana/water' claims already. Give each add-on a name of its own.",
	},
	E1226: {
		title: 'Invalid residency group',
		cause:
			"A texture load, a texture made in code, or a wait for residency named a residency group that the engine cannot take: a name that is not a non-empty string, or a 31st group in one scene. A scene takes 30 groups, the first view's among them, in the order that its loads and textures name them.",
		example:
			"E1226: assets.loadTexture() got the group '', which names no group. Name a group with a non-empty string, or leave it out for 'first-view'.",
		cases: [
			'The `group` option, or the name that `resident()` waits for, is not a non-empty string.',
			"The scene already names 30 groups, the first view's among them, and a load or a texture names another. A wait names no group: it waits until a load names it.",
		],
		see: ['guides/loading-screens', 'api/assets'],
	},
	E1227: {
		title: 'Object cannot draw on an overlay',
		cause:
			'An object, an instance batch or another batch is on a layer of an overlay from scene.createOverlay(), and no overlay draws it. An overlay draws over the finished picture, where there is no light, so it draws nothing of a lit material. Development builds report each object once.',
		see: ['api/overlays'],
		example:
			'E1227: "Panel" (slot 12) is on a layer of an overlay, which draws nothing of it: its material takes light, or an overlay does not draw its kind.',
	},
	E1301: {
		title: 'No usable GPU path',
		cause: 'The browser offers neither WebGPU nor WebGL2 for the way the engine was asked to draw.',
		example: 'E1301: no usable GPU path for ?gpu=webgpu in this browser.',
	},
	E1302: {
		title: 'GPU lost',
		cause:
			'The browser took the GPU away while the engine drew, for example after a driver reset or a GPU crash, and the engine could not carry on. No new GPU device started, or the GPU was lost again and again, also at the lowest quality level. The engine stopped drawing. The message says when the scene is too heavy for the GPU, and the `gpu` field of the error holds the cause and the figures.',
		example: 'E1302: the render worker lost its GPU: the GPU device was lost.',
	},
	E1303: {
		title: 'WebAssembly SIMD missing',
		cause: "The browser runs WebAssembly without SIMD, which the engine's core needs.",
		example: 'E1303: this browser runs WebAssembly without SIMD.',
	},
	E1304: {
		title: 'GPU out of memory',
		cause:
			'The GPU had no room for a buffer or texture that the engine made after the start. The objects that use it draw wrong or not at all. The engine reports the first time this happens on each GPU device, and draws on.',
		example: "E1304: the render worker's GPU ran out of memory: Not enough memory left.",
	},
	E1305: {
		title: 'GPU rejected work',
		cause:
			'The GPU path refused a command that the engine gave it after the start, such as a buffer larger than the device allows. The objects that the command made or drew are missing, and the canvas can stay black. The engine reports the first time this happens on each GPU device, and draws on.',
		example:
			"E1305: the render worker's GPU rejected a command: Buffer size (377487360) exceeds the max buffer size limit (268435456).",
	},
	E1306: {
		title: 'Safari before 18',
		cause:
			'The browser runs the WebKit engine of a Safari before 18, which null3D does not support. Every browser on iPhone and iPad runs WebKit, so Chrome, Edge and Firefox there count too.',
		example:
			'E1306: this browser runs the WebKit engine of Safari 17, and the engine needs Safari 18 or later.',
	},
	E1307: {
		title: 'Pipeline not built',
		cause:
			"After the start, the GPU's driver could not build one pipeline that draws objects or particles of the scene. What draws with it is missing from the pass that the message names, and the engine draws on.",
		example:
			"E1307: the render worker's GPU driver could not build the pipeline of custom material 135, so the objects that draw with it are missing. It failed twice, the second time alone: CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN.",
		details:
			"The driver refused the pipeline among the other builds, and again when the engine built it alone. A driver does this when it runs short of memory as it compiles the shader, or when its compiler fails on the shader.\n\nThe pipeline may also be one that prepares the sky's light or the smaller copies of a texture. When the GPU refuses a shader of the engine again on a later visit, the engine draws with WebGL2, where it chose WebGPU by itself.\n\nOn WebGL2, a program that the driver refuses to link twice counts the same. The engine reports the first failure of each kind on each GPU device.",
		detailsSummary: 'how the engine builds the pipeline',
	},
	E1308: {
		title: 'GPU path not in this build',
		cause:
			"This page's build holds the shaders of one GPU path, and this device would draw with the other. The Vite plugin's shaders.gpuPaths option left the other path out, for a deployment whose browser always offers the shipped one, such as an Electron app whose Chromium draws with WebGPU.",
		example:
			"E1308: this build ships only the WebGPU shaders, and this device would draw with WebGL2. The Vite plugin's shaders.gpuPaths option left WebGL2 out.",
	},
	E1309: {
		title: 'GPU refused a shader',
		cause:
			"The GPU's driver, or the browser for it, refused a shader of the engine on WebGPU that the frames need. The engine draws no new frames, and engine.onFailure receives this error. During the start, createEngine() stops the engine and rejects with it.",
		example:
			"E1309: the GPU refused a shader of the engine, engine template mesh lit: Program compilation failed: 0:921: S0032: no default precision defined for variable 'vec3[9]'.",
		details:
			"The message names the pipeline and quotes the reason in one line. The console holds the browser's whole text.\n\nThe canvas can never draw with WebGL2 after this. Where the engine chose WebGPU by itself, the next start in the page draws with WebGL2 on a new canvas. A later visit does so too once the engine knows that the failure lasts. The console says when the path changes, and engine.mode.webgpuRefusal gives the reason.\n\nA lost GPU, a full memory and a shader of your own get other codes.",
		detailsSummary: 'what the next start does',
	},
	E1401: {
		title: 'Not a sketch module',
		cause:
			'The module passed to createEngine as the sketch does not export a sketch as its default export.',
		example: 'E1401: /sketch.ts must export default defineSketch(...).',
	},
	E1402: {
		title: 'Engine core out of date',
		cause:
			"The engine core's WebAssembly file lacks functions that the engine's JavaScript calls, so the two come from different builds. Development builds check this when the core loads. When null3D's own dev server serves the engine from a checkout of its repository, the check also compares the stamp of the Rust sources that the core was built from with the stamp of the checkout's sources. A core built before a merge or an edit of those sources then fails at once, before it can run with code that expects another core.",
		example: 'E1402: the threaded engine core lacks isThreadedBuild.',
	},
	E1403: {
		title: 'Engine core not ready',
		cause:
			'An engine call ran before the engine core started in this worker, or the core started twice.',
		example: 'E1403: createMesh() ran before the engine core started.',
	},
	E1404: {
		title: 'Engine thread failed',
		cause:
			'An engine thread, or the drawing on the page, hit an error it could not handle, such as a trap in the engine core. After the start, the thread stops its loop: the engine draws no new frames, and engine.onFailure receives this error. During the start, createEngine() stops the engine and rejects with this error.',
		example: 'E1404: the render worker failed: out of memory.',
		cases: [
			"The message may quote a failed import of a table of shared shader paragraphs. An older build's module names a fixed table file, so a deploy that mixes builds can pair it with a table from another build. The browser reports that the module does not provide an export that it imports, such as AREA_LIGHTS_SHARED_126.",
			'The message may name a bound texture that does not exist. The draw-list words and the binding table then come from two engine builds, and a dependency cache served an older build beside a newer one.',
			'The message may say that the engine could not download the shaders that a pipeline needs. The engine imports a shader file that did not load once more, after half a second, and the console notes it. Firefox and Safari download the file again then. Chrome keeps the failed download, so its second import fails at once. The error comes when both imports fail.',
		],
		fixCases: [
			"If an older build's page shows this, rebuild it with this version of the plugin. That version names each table after its content, so the page cannot ask for an old table. A cache purge also removes the old files.",
			'If the message names a bound texture, install every @null3d package at one version, delete node_modules/.vite and node_modules/.cache/null3d-shaders, and restart. The engine stops such a mix at the start with E1438.',
		],
	},
	E1405: {
		title: 'Engine thread did not start',
		cause:
			"An engine worker failed while the engine started. The worker's script, the engine core or the renderer did not start there, or the sketch's setup function threw an error without an engine code.",
		example: 'E1405: the render worker did not start: no WebGPU adapter.',
		see: ['getting-started/hosting'],
	},
	E1406: {
		title: 'Engine file not downloaded',
		cause:
			'A file of the engine core did not download whole, or a file that a call loads the first time it runs. The server answered with an error, sent another file in its place, such as a web page, or the connection broke off.',
		example:
			'E1406: the threaded engine core did not download from /assets/null3d_bg-webgpu-3f9c1a2b.wasm: HTTP 404.',
		details:
			'| First use | File |\n| --- | --- |\n| a KTX2 texture | the KTX2 transcoder |\n| a glTF model | the glTF loader and its worker |\n| a mesh that plans its levels of detail | the level planner and its simplifier |\n| a glTF file with meshopt compression | the meshopt decoder |\n| a glTF file with Draco compression | the Draco decoder |\n| a color grading table | its readers |\n| an environment map | its reader |\n| a baked light file | its reader |\n| a light map load that checks its payloads | the light map checks |\n| a sprite or point batch | the sprite code |\n| a line batch | the line code |\n| a feature draw, instance draw or full-screen effect | that adapter |\n| `scene.lightingReport()`, or the lighting check where it runs | the lighting rules |',
		detailsSummary: 'the files that load on first use',
	},
	E1407: {
		title: 'Invalid hold time',
		cause:
			'The ?hold= switch or the hold option of createEngine gave a hold time that is not a number of seconds from 0 to 600.',
		example: 'E1407: ?hold=1500ms is not a number of seconds from 0 to 600.',
	},
	E1408: {
		title: 'Hold failed',
		cause:
			'The sketch or the engine failed in hold mode, before the engine read the held frame back. Work that the sketch named with `ctx.engine.settleAfter` and that rejected stops it too. A live engine logs an error in the sketch and carries on. Hold mode stops at the first one, so a test fails at once.',
		example:
			'E1408: hold mode stopped at 0.75 seconds, in frame 46: TypeError: player is undefined.',
	},
	E1409: {
		title: 'Invalid memory maximum',
		cause:
			'The memory option of createEngine asked for a maximum that is not a whole number of MiB from 256 to 4096.',
		example:
			'E1409: the memory.maximumMiB option 8192 is not a whole number of MiB from 256 to 4096.',
	},
	E1410: {
		title: 'Sketch module not loaded',
		cause:
			'The sketch module that `createEngine()` got did not load: it did not download, or its code threw while the module loaded. The engine imports a module that does not load once more after a short wait, and notes that second import in the console. The error comes only when the second import fails too, and it gives the reason of the first. A module whose code threw is not downloaded again, since it would throw again.',
		example:
			'E1410: the sketch module https://example.com/assets/sketch-3f9c1a2b.js did not load: Failed to fetch dynamically imported module: https://example.com/assets/sketch-3f9c1a2b.js.',
	},
	E1411: {
		title: 'Asset not downloaded',
		cause:
			'A loading call could not download its file. The server answered with an error, such as 404 for a missing file, or the network failed.',
		example:
			'E1411: assets.loadTexture() could not download https://example.com/tex/brick.png: HTTP 404.',
	},
	E1412: {
		title: 'Asset not decoded',
		cause:
			'A loading call downloaded its file but could not read it. The message says what in the file the engine could not read, with its line where it has one.',
		example:
			'E1412: assets.loadTexture() could not decode https://example.com/tex/brick.tga as an image: The source image could not be decoded.',
		details:
			'- An image that the browser cannot decode, such as one in a format that it does not support.\n- A KTX2 file that the engine does not load.\n- A file that is not valid JSON.\n- A color grading table that the engine does not read, such as a 1D table or one with a texel missing.\n- A file that is not an environment map that `bunx @null3d/cli assets env` writes.\n\nA KTX2 file fails before it transcodes when it is wider or taller than `textures.maxSize`, or holds more than 256 layers. It also fails when it holds more mip levels than its size has, or texels of more than 256 MiB.\n\nA PNG, JPEG, WebP or AVIF file fails before it decodes when its header gives a side longer than `textures.maxSize`, or longer than 16,384 for `assets.loadImageBitmap()`.',
		detailsSummary: 'the files that the readers refuse and their limits',
	},
	E1413: {
		title: 'Asset from another origin blocked',
		cause:
			"A loading call could not read a file from another origin. The browser reads such a file only when its server allows the page's origin with an Access-Control-Allow-Origin header. The browser gives no reason, so the server may also have been unreachable.",
		example:
			'E1413: assets.loadTexture() could not read https://cdn.example.com/brick.png: its server did not allow this page to read it, or could not be reached (Failed to fetch).',
	},
	E1414: {
		title: 'Frame not captured',
		cause:
			'engine.capture() could not give an image of a frame. The engine had stopped, or the thread that draws could not read the frame back from the GPU or encode it. The thread that draws can also stop taking messages, as when a GPU call never returns: the engine then fails the request once its wait for the answer has taken longer than its limit, instead of leaving the call to wait with no end.',
		example: 'E1414: engine.capture() failed: the engine has stopped.',
	},
	E1415: {
		title: 'Page thread already runs a sketch',
		cause:
			"createEngine() was asked to run a sketch on the page's thread while another engine still runs its sketch there. The page's copy of the engine core serves one engine at a time. This happens with sketchThread: 'main', and in the single-threaded build, which runs every sketch on the page's thread.",
		example:
			'E1415: createEngine() found another engine that runs its sketch on this page, which has not stopped.',
	},
	E1416: {
		title: 'glTF file not read',
		cause:
			'assets.loadGltf() could not read a file as a glTF 2.0 model. The file is broken, it goes past a limit of the engine, the rewriteUrl option refused an address that it names, or the lightMapUvCheck option refused a model whose second texture coordinates collapse triangles. The message names the part that failed.',
		example:
			'E1416: assets.loadGltf() could not read https://example.com/ship.glb: accessor 3 reads 4800 bytes from bufferView 1, which holds 2400.',
		details:
			"- A broken file: a broken JSON or binary chunk, an offset or count past the data, a missing buffer or image, a node loop, a skin or clip that breaks glTF's rules, or Draco data that does not decode to the counts its accessors give.\n- Decoded data for one file: 64 MiB, plus 32 bytes for each byte of the file and its buffers, up to the `decodedMemoryMiB` budget, 1 GiB by default. A block of meshopt data counts too.\n- One array: 256 MiB.\n- Nodes moved by skins and clips: 1,024.\n- Keys in one clip, its frames times its tracks: 4,194,304.\n- Sides of one PNG, JPEG, WebP or AVIF image: 4,096. Decoded images: 1 GiB, or the `decodedMemoryMiB` option's budget, from 64 to 16,384 MiB.\n- Light map coordinates that the `lightMapUvCheck: 'error'` option refuses: a triangle whose second texture coordinates have no area.",
		detailsSummary: 'the limits for one model file',
		see: ['api/assets'],
	},
	E1417: {
		title: 'glTF feature not supported',
		cause:
			'A glTF file needs an extension that the engine does not read, as its extensionsRequired list says. When a foundation add-on reads that extension, the message names the package to import, such as "Import @null3d/splats, which reads it", and that add-on registers the handler that loads the file. Or a call asked a model for something it cannot give, such as instance batches of a model with no meshes.',
		example:
			'E1417: assets.loadGltf() cannot load https://example.com/ship.glb: it requires KHR_materials_variants, which the engine does not read.',
	},
	E1418: {
		title: 'WebAssembly blocked by the page',
		cause:
			"The page's Content-Security-Policy does not allow WebAssembly, so the engine core, the KTX2 transcoder, the meshopt decoder or the Draco decoder could not compile. A policy allows it only when its script-src, or its default-src without a script-src, holds 'wasm-unsafe-eval'.",
		example:
			"E1418: the page's Content-Security-Policy does not let the threaded engine core compile: WebAssembly.compileStreaming(): Refused to compile or instantiate WebAssembly module.",
		see: ['getting-started/hosting'],
	},
	E1419: {
		title: 'Canvas held by another engine',
		cause:
			'`createEngine()` got a canvas that another engine still draws on, or a canvas whose drawing thread ended, so no engine can draw on it again. That thread ends when it fails, when it does not answer a stop within 30 s, as on a GPU that hangs, when the canvas leaves the page, or when the browser refuses memory for a new engine. A canvas that drew with WebGPU can also never draw with WebGL2, which a start needs after the GPU refused a shader on WebGPU. Put a new canvas element in its place then. A canvas serves one engine at a time, but after `destroy()` a new engine can start on it.',
		example:
			'E1419: createEngine() got a canvas that another engine draws on, which has not stopped.',
	},
	E1420: {
		title: 'Engine stopped',
		cause:
			'Sketch code called the engine after the engine stopped, from a timer, a promise or an event handler that outlived destroy(). The call did nothing. engine.firstFrame rejects with it too when the page destroys the engine before its first frame.',
		example: 'E1420: a call reached the engine after it stopped.',
	},
	E1421: {
		title: 'Unknown feature to preload',
		cause:
			"createEngine()'s preload option names a feature whose shaders the engine does not have. The features are ao, background, bloom, coat_sheen, coverage, cutout, dof, effect_groups, hash, lines, local_exposure, lod_fade, morph, motion_blur, occlusion, row_values, skinning, sky, sprites, transmission and views, and instance_index and texcoords for the engine's own tests.",
		example:
			"E1421: createEngine() got 'skining' in preload. The features are ao, background, bloom, coat_sheen, coverage, cutout, dof, effect_groups, hash, instance_index, lines, local_exposure, lod_fade, morph, motion_blur, occlusion, row_values, skinning, sky, sprites, texcoords, transmission, views.",
	},
	E1422: {
		title: 'Engine file blocked by the page',
		cause:
			"The engine's files come from another origin than the page, such as a CDN, and the page's Content-Security-Policy blocks one of them. The engine starts each worker from a blob: address that imports the worker's script from that origin, and downloads its .wasm files from there. So the policy's worker-src must allow blob: and the other origin, and its script-src and connect-src must allow the other origin too. Firefox checks the modules that a worker imports against worker-src.",
		example:
			"E1422: the page's Content-Security-Policy blocks the job-0 worker: its worker-src does not allow blob:, which the engine starts its workers from when its files come from another origin.",
		see: ['getting-started/hosting'],
	},
	E1423: {
		title: 'Engine file without CORS',
		cause:
			"The engine's files come from another origin than the page, such as a CDN. One of them came without a CORS header, or did not download. A page loads a module or a .wasm file from another origin only when the response carries Access-Control-Allow-Origin.",
		example:
			'E1423: the KTX2 transcoder from https://cdn.example.com came without a CORS header, or did not download: Failed to fetch.',
		see: ['getting-started/hosting'],
	},
	E1424: {
		title: 'Custom shader builds not downloaded',
		cause:
			"A file that holds a custom shader's builds did not download, so the engine draws no new frames. The server answered with an error, sent another file in its place, such as a web page, or the connection broke off. The engine imports such a file once more, after half a second, before it reports this error.",
		example:
			'E1424: the builds of a custom shader did not load: Failed to fetch dynamically imported module: https://example.com/assets/material-glsl-3-4c1d2e9a5b6f7081-Bx3kQ9.js.',
		details:
			"The null3D Vite plugin builds each custom material, effect and tone curve for every GPU path. It puts the builds in files of their own beside the sketch's files.\n\nA material's files are named material-*.js: one for each GPU path and each set of builds that the device fixes. Those sets hold the builds that tone map or skin. An effect's and a tone curve's files are named effect-*.js and curve-*.js: one for each GPU path.\n\nA page downloads its device's file when the sketch first uses the shader. It downloads another material file when a pipeline needs one, such as the builds that skin for the first skinned mesh. The dev server has no material files: the page asks it for each build that a pipeline needs, and a request that fails gives this error too.",
		detailsSummary: 'the shader build files',
	},
	E1425: {
		title: 'Pointer lock refused',
		cause:
			'engine.requestPointerLock() asked the browser to lock the pointer to the canvas, and the browser refused or ended the lock before it began. Browsers lock the pointer only right after the user clicks or presses a key. They never lock it on phones or in some frames, and they refuse for a moment after the user pressed Esc.',
		example: 'E1425: the browser refused the pointer lock: NotAllowedError.',
	},
	E1426: {
		title: 'Pointer lock with input off',
		cause:
			"engine.requestPointerLock() asked for the pointer lock on an engine started with input: false. The lock is part of the engine's input: the sketch reads the mouse's movement through the engine's listeners, which that option turns off. So the engine takes no lock, and leaves the lock to the code that records the page's input.",
		example:
			'E1426: engine.requestPointerLock() was called on an engine started with input: false, which reads no pointer movement.',
	},
	E1427: {
		title: 'Scene swap refused',
		cause:
			"engine.swapScene() was called when the engine could not replace its scene: another swap of the engine still ran, the engine was paused, the calibration still measured the scene, or the engine ran hold mode, a replay or a recording, whose scene is the one it draws. A swap also fails when the new sketch's setup throws; the engine then draws an empty scene, and the call rejects with the setup's error.",
		example:
			'E1427: engine.swapScene() found another swap of this engine still running. Wait for the one before it to settle.',
	},
	E1430: {
		title: 'Too many reflection probes',
		cause:
			"scene.createReflectionProbe() would make a 17th reflection probe, and a scene has at most 16. Or the scene's first probe needs 6 views of the scene for its captures. The scene and its passes share 32 views, and its passes left fewer than 6.",
		example:
			'E1430: scene.createReflectionProbe() would make reflection probe 17; a scene has at most 16.',
	},
	E1431: {
		title: "Area lights' tables missing",
		cause:
			"The sketch made a rectangle or tube light, and the file of the area lights' fitted tables did not download. The engine's package ships the file, area-light-tables.bin, beside its code, and the engine downloads it with the first area light. Until the file arrives, area lights give no light. A server or a build that leaves out the file, or a Content-Security-Policy whose connect-src blocks its address, stops the download.",
		example:
			"E1431: the area lights' tables did not load from https://example.com/assets/area-light-tables-Zx8c_Vb1.bin: HTTP 404",
	},
	E1432: {
		title: 'Add-on for another engine version',
		cause:
			'An add-on package loaded beside an engine of another version. Each add-on ships in step with the engine and pins the engine version that it was built for, so a page may mix no two versions. The message names the add-on, its version and the engine version.',
		example:
			'E1432: @null3d/controls 0.1.0 was built for null3D 0.1.0, and this page runs null3D 0.2.0.',
	},
	E1433: {
		title: 'Add-on for another plugin interface',
		cause:
			"An add-on from another developer loaded against a plugin interface that its declared range does not include, or the add-on declares no range of whole versions. An outside add-on declares the plugin interface versions that it works with, because it ships on its own schedule. The engine's own add-ons pin the engine version instead. The message names the add-on, the range it declares and this engine's plugin interface version.",
		example:
			'E1433: @acme/splats was built for plugin interface 1 to 2, and this page has plugin interface 3 (null3D 0.3.0).',
	},
	E1434: {
		title: 'Baked light file not read',
		cause:
			"assets.loadLightProbeGrid() or assets.loadLightMap() downloaded a file that this engine cannot read as baked light data. The file may not be JSON, may have the wrong format marker, version or kind, or may have a field whose size does not match the counts or size that the file gives. A light map loaded with directionCheck: 'error' is also refused when its direction has a fault: zero-length texels where the file's radiance is lit, or a file of zero-length texels alone (W1441), or texels that are not unit vectors (W1442). The message names the fault, and for a direction fault its warning code.",
		example:
			'E1434: assets.loadLightProbeGrid() could not read https://example.com/light/grid.json: its version is 2, and a probe grid takes version 1.',
		see: ['guides/baked-light-data'],
	},
	E1435: {
		title: 'Recording not read',
		cause:
			'createEngine() could not read the recording that ?replay= names, or the recording does not match this page. The file may not be a null3D recording, may come from another version of the format, may be cut short, or may name keys or fixed steps that this engine does not have. The message names the fault.',
		example:
			'E1435: createEngine() could not read the recording https://example.com/bug.n3dr: the file is not a null3D recording: it does not start with the format marker. Save the recording again, or ask for a new one.',
	},
	E1436: {
		title: 'Pick lost with the GPU',
		cause:
			'A pick waited for the GPU to copy its pixel back when the browser took the GPU away. The engine started a new device, but the frame that recorded the pick drew on the lost device, so its read never lands. The pick is rejected rather than repeated on the new device.',
		example: 'E1436: pick() was waiting for its read when the GPU was lost.',
	},
	E1437: {
		title: 'Chrome for Testing refused',
		cause:
			"The null3D command-line tool did not install Chrome for Testing, the browser that draws on the computer's GPU. The archive does not have the SHA-256 hash that the tool records for the pinned version, or the tool has no build for this platform. The tool deletes a refused archive before it unpacks it, and the command then draws with the installed Google Chrome.",
		example:
			'E1437: the Chrome for Testing 156.0.8078.80 archive for mac-arm64 has the SHA-256 hash 5d41402abc4b2a76b9719d911017c592ae2f4d3c1a0d9b7e6c9a3f5b8e7d2c10, not 8bc590d1b1acac042a000234c768f31830f25a3983a83ed5e067114c87c4cad1, so the tool deleted it.',
	},
	E1438: {
		title: 'Engine versions mixed',
		cause:
			'Two engine builds ran in one thread, or a worker ran another build than the page. Each thread runs one engine build: its code, its core and its shaders come from one version. A dependency cache can serve an older package beside a newer one.',
		example: 'E1438: the render worker runs null3D 0.1.5, and this page runs null3D 0.1.6.',
		details:
			"The page compares each worker's ready reply with its own build. Every worker reports the version of its own script, and a worker that runs a copy of the core also reports the core's version. A script or a core of another version fails, and so does a worker that reports no script version, as an older worker does.\n\nWhen the sketch runs on the page, the page compares the version that its own core reports. Each thread's copy of the version module claims the thread's build under a symbol on the thread's global object. A second build in that thread throws as the module loads, so the module that imports it does not load. The sketch module loads by a dynamic import, so the engine reports that failure as the start's error. Two copies of one version are allowed. A build from before this claim writes none, so a page that pairs it with this build in one thread can pass the claim.",
		detailsSummary: 'where the engine compares versions',
		see: ['getting-started/install', 'guides/debugging'],
	},
	E1439: {
		title: 'Lighting check failed',
		cause:
			"The scene's lighting check, which `lightingCheck: 'error'` in the options of `defineSketch()` sets, found a lighting fault. Either no light path reaches a visible mesh, so it draws black (W1446), or a mesh's light map reads texture coordinates that the mesh lacks (W1443), or a shadow-casting spot or point light stands within 1 world unit of a large surface that receives shadows (W1447). A fault that the check finds when the setup ends fails the start. A later fault, after a change, reaches `onSketchError`. The message names the mesh or the light, the warning code and the cause.",
		example:
			'E1439: the scene\'s lighting check found W1446: the mesh "Lamp" (slot 12) with the material "Brass" draws black: no light reaches it. Its material is a metal, so it takes nothing from its light map, and no environment, probe or scene light reaches it. Give it an environment or a probe with an envIntensity above 0, a scene light that reaches it, a light map on a material with a diffuse color, or an emissive or unlit material.',
		see: ['api/scene', 'api/sketch'],
	},
	E1448: {
		title: 'Named work failed',
		cause:
			"Work that the sketch named with `ctx.engine.settleAfter(work)` rejected before the scene settled, such as a later model whose file did not load. The scene misses that part, so `engine.sceneBuilt` and `engine.settled` reject with this error, or only `engine.settled` when the scene was built already. The engine keeps drawing, and `onSketchError` receives the work's own error once. The calibration of a first run then gives no result, unless it has already switched the preset. `engine.sceneBuilt` rejects at once. A calibration that measures holds the rejection of `engine.settled` until it ends, and one that still waits for the scene to settle stops at the failure.",
		example:
			'E1448: work that the sketch named with ctx.engine.settleAfter() failed: the garden did not grow.',
		see: ['api/sketch', 'api/engine', 'guides/loading-screens'],
	},
	E1449: {
		title: 'Left-out lighting used',
		cause:
			"The sketch uses a kind of lighting that `createEngine()`'s `leaveOut` option names, so the materials' shaders hold no code for it. The message names the call and the kind. Development builds throw this error. Other builds report it once as a console error and draw the scene without that lighting.",
		example:
			"E1449: scene.setEnvironment() needs the lighting 'environment', which createEngine()'s leaveOut names.",
		see: ['api/engine', 'guides/start-time'],
	},
	E1451: {
		title: 'Debug shader not loaded',
		cause:
			"A debug view, or the first debug line, needs a shader file that did not load, or did not arrive in time. A development build downloads each of these files the first time that a sketch uses it. The engine keeps drawing. It stays in the view from before, normally 'lit', and the next `debug.view()` call for the view asks for the file again. That call starts a new download when the first one failed. When the first one only took too long, the call waits for that same download, which can need a reload of the page if the server never answers. When the file of the debug lines does not load, the lines stay missing until the page reloads. A production build has no debug drawing and never raises this error.",
		example:
			"E1451: the shader file of the debug drawing 'debug_view' did not load: Failed to fetch dynamically imported module: http://localhost:5173/src/generated/shaders-debug-view-wgsl.ts. The engine keeps the view from before.",
		reaches:
			"A view's error reaches `onSketchError` and the console. The lines' error is in the console alone.",
		see: ['api/debug'],
	},
	E1452: {
		title: 'Lamp file not read',
		cause:
			"`readLampFile` got a file that is not a whole photometric file after ANSI/IES LM-63, or whose angles are of photometric type A or B, which some floodlights and car lamps use. The message names the reason. The reader refuses a missing TILT line, a word where a number belongs, more or fewer numbers than the file's counts give, angles that do not rise, negative or infinite values, and a lamp that gives no light.",
		example:
			'E1452: readLampFile() could not read the lamp file: it goes on after the last value that its counts of angles give: 3 too many.',
		see: ['api/lights'],
	},
	E1501: {
		title: 'Render space full',
		cause:
			'The scene needs more room than the renderer has. The message names the full part, such as the material table, the texture table, the culling pass or the shadow atlas. A frame that fails draws nothing, and the canvas keeps the last whole frame.',
		example:
			'E1501: materials.standard() failed: the material table is full (1,024 of 1,024 places taken, 40 of them by destroyed materials that objects, batches, levels or the override material still use, or that the frame being recorded may still draw).',
		details:
			"| Full part | Limit |\n| --- | --- |\n| Material table | 1,024 materials on both GPU paths and on every device. No option of `createEngine` changes it, so the engine cannot size the table at its start. A destroyed material gives its place back at once when nothing uses it, and otherwise when the last object, batch, level or override material that uses it lets it go. `engine.capabilities.maxMaterials` gives the number, and `engine.measure()` reports `materials.used`. |\n| Draw list | The megabytes that its commands may take, which it reaches only when memory runs out. |\n| Culling pass | 2,097,152 objects and instance rows on WebGPU, and more on devices with larger GPU buffers. On WebGL2 the number follows the largest texture. `engine.capabilities.maxInstances` gives the device's number. |\n| Skinning on WebGPU | 8 GPU buffers, 1 GiB in all on most devices, and 32 mesh pages. |\n| Views | 32, the camera's included. |\n| Shadow atlas | 1,024 MB. |\n| Texture table | The message says it is full. |\n| Upload space | The room that the frame sets aside. |\n| One GPU buffer | The bytes that one GPU buffer may take on the device. |\n| Light pictures | 32 pictures at once. Spot light maps, rectangle light pictures and point light patterns share those places. A copy that `scene.clone` makes, and a light that shows the same lamp pattern, take no place of their own. |\n| Light image size | The texels a side that an image takes. |",
		detailsSummary: 'each full part and its limit',
		fixCases: [
			'For the material table: give objects that look alike one material, and load each model file once. Each material of a loaded file takes a place, and more where its parts differ in vertex colors, flat shading or light maps, or, for a material with a normal map or a coat normal map, in tangents. Give the objects of a destroyed material another material, or destroy them, because a destroyed material keeps its place while something uses it. Development builds warn when three quarters of the places are taken.',
			'For the culling pass: every row of a batch counts toward the limit, active or not, so size each batch for the rows it uses.',
			'For skinned characters on WebGPU: each copy skins its own vertices, even when copies share a mesh.',
			'For the shadow atlas: name a smaller `heroTileSize` or fewer `shadowTiles`.',
			'For the views: destroy views that no longer draw.',
			'For the texture table: use fewer textures, and share them.',
			'For the upload space, the draw list or one GPU buffer: make that part smaller. The message gives the megabytes or bytes that it may take.',
			'For the light pictures: show fewer different pictures at once. Give every lamp of one kind the same `pattern` object, and use `scene.clone` for more lights with one spot light map or rectangle picture: lights that share a picture take one place. For a light image size: use a smaller image.',
		],
	},
	E1502: {
		title: 'Pass input missing',
		cause:
			"A render pass uses a target or buffer that no pass creates, or reads one that no pass running in the frame writes. The render graph checks the sketch's passes when render.addPass() or render.removePass() changes them, and every pass before the frame draws.",
		example:
			'E1502: the pass "Final" reads "sceneColor", but no pass that runs this frame writes it.',
	},
	E1503: {
		title: 'Target created twice',
		cause:
			"Two render passes create the same target, or a pass creates a target that the render graph keeps between frames. A sketch's pass whose texture has the name of a target of the engine's own passes does this. Each target has one creator, which sets its format and size.",
		example: 'E1503: both "Opaque" and "Sky" create "sceneColor".',
	},
	E1504: {
		title: 'Render pass cycle',
		cause:
			"Render passes need each other in a loop, so no order runs each pass after the passes whose output it reads. A sketch's pass that reads its own texture makes such a loop.",
		example: 'E1504: the passes form a cycle: "Tint" runs after "Glow", and "Glow" after "Tint".',
	},
	E1505: {
		title: 'Pass targets do not match',
		cause:
			'A render pass draws into targets that one GPU render pass cannot hold together. A target can have another size or sample count than the pass, or the pass can name no target.',
		example: 'E1505: the pass "Blur" draws at half size into "sceneColor", which is full size.',
		cases: [
			'A target has another size than the pass.',
			'The targets have different sample counts.',
			'The pass draws into two depth targets.',
			'The pass draws into a whole texture array instead of one layer, or into a layer that the target does not have.',
			'The pass names no target.',
			'The pass draws into more than four color targets, or into color targets of more than 32 bytes per sample in all.',
			"A resolve pass cannot resolve its target into the canvas. The target is not multisampled, not in the canvas's format and size, or read by another running pass.",
		],
	},
} satisfies Record<ErrorCode, Omit<ErrorEntry, 'fix'>>;

/** Every code's docs text with its fix, in code order. */
export const ERRORS = Object.fromEntries(
	Object.entries(DOCS).map(([code, docs]) => [
		code,
		{ ...docs, fix: ERROR_FIXES[code as ErrorCode] },
	]),
) as Record<ErrorCode, ErrorEntry>;
