// URL switches that let one device exercise every engine path: ?gpu=, ?threads=off, ?render=main,
// ?sketch-thread=main, ?latency=, ?uploads=copy, ?multidraw=off, ?float-readback=off, ?depth=,
// ?compile=wait, ?shaders=fresh, ?check=fresh, ?wake=message, ?hdr=off, ?scene-format=, ?half=,
// ?compression=, ?leave-out= and ?load-frames=on or off. Twelve more set what the benchmarks vary:
// ?fps= for a fixed frame rate, ?jobs= for the job worker count,
// ?memory= for the shared memory's maximum, ?queue= for the frames that may wait on the GPU,
// ?cells=off for culling without grid cells, ?unseen=off for the earlier WebGPU draw lists, every
// bucket in the bundles and the direct path's level-only skip of count 0, to compare,
// ?prepass=on or off for the depth prepass,
// ?moments=on or off for moment transparency, ?prepass-color= for how a prepass that a screen
// step splits from the opaque pass starts the stand-in color that it never draws,
// ?mirror-prepass=on for a depth prepass in mirrors too,
// ?occlusion=on or off for occlusion culling, ?occlusion-buffer= for the size of software occlusion
// culling's buffer, such as 384x216, ?occlusion-check=off for GPU occlusion culling's passes in
// every frame, without the check that turns them off, ?skinning= for how WebGPU skins (compute
// for the skinning pass, or full, skip or narrow for the pass with fewer of its savings),
// ?instances=index for vertex shaders that read instance data by index on core WebGPU,
// ?shadowdepth=32 for shadow cascades in 32-bit float depth instead of 16-bit depth,
// ?derived-cache=off for a load with no cache of derived data across visits, as on a first visit,
// and ?join=off for custom effects
// in a pass each, none joined, for pages that measure what joining saves. ?replay-delay= makes the
// thread that draws wait before it replays each frame's list, for a test of memory that the sketch
// thread frees while the list may still point at it. ?digest=on publishes, with hold mode's frame,
// digests of what the engine handed the GPU, and ?digest=fault first changes one upload's byte, for
// the image tests' check of thread modes. ?hold starts hold mode for image tests, ?preset= fixes the quality preset,
// ?aa= fixes the anti-aliasing mode, ?min-ratio= sets the fewest device pixels per CSS pixel,
// ?tier=lowest starts in the lowest quality tier, ?target-fps= sets the frame rate that the
// engine defends, ?bench publishes the running engine
// for benchmark tools, ?gl-timing times each WebGL call for benchmark pages, ?stats shows the
// stats overlay, and ?view picks a debug view, one of the engine's own or one that an add-on's
// feature registers. ?lightmaps=off, ?lightmap-direction=off and ?metal-env=off or on start the
// development build's debug switches of the material rows, as the sketch's `debug` calls do, and
// win over `createEngine`'s `debug` option, as does ?view.

import type { StatsOverlayOptions, StatsRequest } from '../debug/stats-options';
import {
	type DebugMetalEnvironment,
	type DebugStartOptions,
	METAL_ENVIRONMENT_LIST,
	METAL_ENVIRONMENT_MODES,
} from '../debug/view-names';
import { EngineError } from '../errors/engine-error';
import {
	QUALITY_PRESETS,
	QUALITY_SETTINGS,
	type QualityPreset,
	type QualitySettings,
} from '../quality/presets';
import type { TargetFps } from '../quality/target';
import { DEV } from '../shared/dev';
import { LEFT_OUT_PARTS, type LeftOutPart } from '../shared/left-out';
import { UPSCALE_FINER, UPSCALE_PLAIN, UPSCALE_SMALL } from '../shared/upscale-word';

export type GpuSwitch = 'auto' | 'webgpu' | 'compat' | 'webgl2';
/**
 * How a depth prepass that a screen step splits from the opaque pass starts the stand-in color
 * that it never draws, which ?prepass-color= picks: `load` starts it from what the texture holds
 * and then invalidates it, `clear` clears it first, and `none` attaches no color at all. All three
 * draw the same image. `none` is the engine's default, and the other two serve measurements.
 */
export type PrepassColor = 'load' | 'clear' | 'none';
/**
 * How the WebGL2 path times its calls for benchmarks: each call alone, or each call followed by a
 * call that waits for the browser's GPU process, so a wait there counts toward the call that
 * caused it.
 */
export type GlTimingMode = 'calls' | 'sync' | 'programs';
/**
 * How the engine trades latency for speed. In `pipelined` mode, the render worker draws each frame
 * while the sketch computes the next one. In `low` mode, the sketch worker draws each frame right after
 * its update.
 *
 * @category api/engine
 */
export type LatencyMode = 'pipelined' | 'low';

/**
 * The thread that runs the sketch's code and the engine core. With `worker`, the default, the
 * sketch runs in a worker of its own. With `main`, it runs on the page's main thread, where it can
 * reach the DOM, while the render worker draws. The single-threaded build always runs it on the
 * page's thread.
 *
 * @category api/engine
 */
export type SketchThread = 'worker' | 'main';

/**
 * How the GPU path stores depth. In `reversed` depth, the near plane stores 1 and the far plane 0,
 * in a 32-bit float depth buffer. That keeps depth precise far from the camera.
 *
 * WebGPU always draws it. WebGL2 draws it where the browser has the `EXT_clip_control` extension, which gives
 * WebGL2 the depth range from 0 to 1 that WebGPU has. The `reversed-gl` mode keeps the same
 * order, but in WebGL2's own depth range from -1 to 1, which loses most of the precision. In
 * `standard` depth, the near plane stores 0 and the far plane 1.
 *
 * @category api/engine
 */
export type DepthMode = 'reversed' | 'reversed-gl' | 'standard';

/** A format of the HDR scene color that the ?scene-format= switch names. */
export type SceneFormat = 'rg11b10' | 'rgba16f';

const SCENE_FORMATS: readonly SceneFormat[] = ['rg11b10', 'rgba16f'];

/**
 * The quality tier that ?tier= names: `lowest` starts the page in the tier below the four presets,
 * with its start values; `off` keeps the governor out of the tier, so a test measures the presets
 * alone. Without the switch the governor enters the tier only when frames still miss at the
 * preset's floor (D-382).
 */
export type LowestTier = 'lowest' | 'off';

const LOWEST_TIERS: readonly LowestTier[] = ['lowest', 'off'];

/** The bits per texel of the shadow cascades' depth. */
export type ShadowDepthBits = 16 | 32;

/**
 * Which draw path WebGPU takes, which ?direct= picks: `auto`, the default, takes the start-up
 * probe's measured choice; `on` and `off` force the direct path or the indirect one, so a test
 * can compare the two on one device.
 */
export type DirectSwitch = 'auto' | 'on' | 'off';

/**
 * How WebGPU skins, which ?skinning= picks to measure the ways against each other: `vertex`, the
 * default, skins in the vertex shader of each pass that draws a character, as WebGL2 does.
 * `compute` skins in the skinning pass, once per frame, which skips characters whose pose held
 * still and writes normals and tangents in 8 bits. `full` skins every drawn character in the pass
 * every frame with 32-bit directions, `skip` only skips held poses, and `narrow` only writes 8-bit
 * directions.
 */
export type SkinningSwitch = 'vertex' | 'compute' | 'full' | 'skip' | 'narrow';

/** A family of compressed texture formats that KTX2 files can become. */
export type CompressionFamily = 'astc' | 'bc' | 'etc2';

const COMPRESSION_FAMILIES: readonly CompressionFamily[] = ['astc', 'bc', 'etc2'];

export interface Switches {
	gpu: GpuSwitch;
	/** False when ?threads=off asks for the single-threaded build. */
	threads: boolean;
	/** True when ?render=main asks for rendering on the page's main thread. */
	renderOnMain: boolean;
	/** The thread that ?sketch-thread= asks to run the sketch on, which wins over the option. */
	sketchThread: SketchThread | undefined;
	latency: LatencyMode | undefined;
	/** True when ?uploads=copy makes the WebGL2 path copy uploads out of shared memory first. */
	copyUploads: boolean;
	/**
	 * False when ?multidraw=off hides `WEBGL_multi_draw` from the WebGL2 path, as a device without
	 * the extension is, so the path draws the whole levels of a cluster tree instead of its patches.
	 * The engine probes and draws as if the browser never offered it.
	 */
	multiDraw: boolean;
	/**
	 * False when ?float-readback=off reports the WebGL2 path's float targets as a device whose
	 * float framebuffers are complete but read nothing back, so the scene draws into 8-bit color
	 * while the passes that only need complete targets, such as the weighted layer's, still draw.
	 */
	floatReadback: boolean;
	/**
	 * The depth mode that ?depth= asks the WebGL2 path to draw with, or undefined for the device's
	 * own. A device without `EXT_clip_control` cannot draw `reversed`, and draws its own instead.
	 */
	depth: DepthMode | undefined;
	/**
	 * The compressed texture families that ?compression= lets KTX2 files become, of those the
	 * device has: a list such as ?compression=bc,etc2, or none with ?compression=none. Undefined
	 * for every family the device has.
	 */
	compression: readonly CompressionFamily[] | undefined;
	/**
	 * The lighting that ?leave-out= leaves out of the materials' shaders in place of
	 * `createEngine`'s `leaveOut`: a list such as ?leave-out=local_lights,probes. Undefined
	 * without the switch.
	 */
	leaveOut: readonly LeftOutPart[] | undefined;
	/**
	 * False when ?compile=wait makes the WebGL2 path compile its programs one at a time between
	 * frames, the drawn ones first, as it does in a browser without `KHR_parallel_shader_compile`.
	 */
	parallelCompile: boolean;
	/**
	 * True when ?shaders=fresh gives each shader's text a comment that no earlier start used, so the
	 * browser compiles every shader again instead of reusing what it compiled before, as on a first
	 * visit.
	 */
	freshShaders: boolean;
	/**
	 * True when ?check=fresh makes the engine calibrate its preset again, as on a first visit, instead
	 * of taking the stored result of an earlier start's calibration.
	 */
	freshCheck: boolean;
	/**
	 * True when ?builds=fresh makes the first frame start every pipeline build itself, as on a first
	 * visit, instead of building the stored list of an earlier start's first frame ahead of it.
	 */
	freshBuilds: boolean;
	/**
	 * True when ?two-step=report makes a development page log the two-step pass's answers once the
	 * first frame is on screen: whether the frame wanted the pass, declared it, had its second step
	 * built and drew it, the render scale, and whether the browser has
	 * `KHR_parallel_shader_compile`.
	 */
	twoStep: boolean;
	/**
	 * True when ?wake=message makes the engine's threads wake each other with messages, as they do
	 * in a browser without `Atomics.waitAsync`.
	 */
	wakeByMessage: boolean;
	/**
	 * False when ?display-check=off stops the checks of the display where the page's thread draws.
	 * The checks draw nothing at two callbacks now and then while the frames run slower than the
	 * display, and the switch lets a run measure what they cost.
	 */
	displayChecks: boolean;
	/**
	 * False when ?hdr=off makes the engine take the 8-bit path, where the scene shaders tone map
	 * themselves, on a device that draws HDR color.
	 */
	hdr: boolean;
	/**
	 * The HDR scene color's format that ?scene-format= asks for where the device draws it:
	 * `'rg11b10'`, the packed small float format of 4 bytes a pixel, or `'rgba16f'`, 16-bit floats
	 * of 8 bytes. Undefined for the GPU path's own choice. A transparent canvas always takes
	 * 16-bit floats, which hold its alpha.
	 */
	sceneFormat: SceneFormat | undefined;
	/**
	 * True when ?half=on makes the scene shaders do their color math at half precision, where the
	 * device can, false when ?half=off makes them use full precision, and undefined for the
	 * engine's own choice.
	 */
	half: boolean | undefined;
	/**
	 * False when ?cells=off makes the core cull every object and instance row, with no whole grid
	 * cells skipped first, for benchmarks that measure what cell culling saves.
	 */
	cells: boolean;
	/**
	 * False when ?unseen=off restores the earlier WebGPU draw lists: every bucket in each view's
	 * bundles, and the direct path's level-only skip of count 0. Pages compare what leaving the
	 * unseen buckets out saves.
	 */
	unseen: boolean;
	/**
	 * False when ?join=off keeps each custom effect in a pass of its own, with none joined into a
	 * group or folded into the final pass, for pages that measure what joining saves.
	 */
	join: boolean;
	/**
	 * True when ?prepass=on turns the depth prepass on, false when ?prepass=off turns it off, and
	 * undefined to leave it to the page's option and the quality preset.
	 */
	prepass: boolean | undefined;
	/**
	 * True when ?moments=on turns moment transparency on, false when ?moments=off turns it off, and
	 * undefined to leave it to the page's option and the quality preset.
	 */
	moments: boolean | undefined;
	/**
	 * How a depth prepass that a screen step splits from the opaque pass starts the stand-in color
	 * that it never draws, which ?prepass-color= picks: `load` starts it from what the texture
	 * holds and then invalidates it, `clear` clears it first, and `none` gives the prepass a
	 * depth-only framebuffer. Undefined takes the engine's default. Device runs measure the three
	 * against each other, as binding an unwritten color costs Safari's WebGL2 path time that
	 * follows the target's size (WebKit bug 328158).
	 */
	prepassColor: PrepassColor | undefined;
	/**
	 * True when ?mirror-prepass=on draws the depth prepass in the mirrors of planar reflections too.
	 * The engine leaves it out of them, and a timing run compares the two. Both draw the same image.
	 */
	mirrorPrepass: boolean;
	/**
	 * True when ?occlusion=on turns occlusion culling on, false when ?occlusion=off turns it off,
	 * and undefined to leave it to the page's options and the quality preset. It sets GPU occlusion
	 * culling on WebGPU and software occlusion culling on WebGL2.
	 */
	occlusion: boolean | undefined;
	/**
	 * The pixels that ?occlusion-buffer= asks software occlusion culling's buffer to hold, as a
	 * size such as 384x216: the buffer takes about that many pixels in the drawn target's shape.
	 * Undefined for the core's default of 256 x 144. Device runs measure the sizes against each
	 * other.
	 */
	occlusionBuffer: number | undefined;
	/**
	 * False when ?occlusion-check=off holds GPU occlusion culling's passes on in every frame,
	 * without the check that turns them off while they do not pay. A test that compares the image
	 * with culling and without it then compares frames that all ran the passes.
	 */
	occlusionCheck: boolean;
	/** How ?skinning= makes WebGPU skin, `vertex` without the switch. */
	skinning: SkinningSwitch;
	/**
	 * True when ?instances=index makes the vertex shaders on core WebGPU read each culled instance
	 * by index from storage buffers, instead of a copy of its matrix that the culling shader
	 * writes, to measure the two against each other. Compatibility mode and WebGL2 ignore it.
	 */
	indexInstances: boolean;
	/**
	 * True when ?vertex-textures=off reports that a vertex shader cannot read a texture, as
	 * Qualcomm Adreno's WebGPU driver does on the Galaxy S25. Tests force the flat card path with it
	 * on a GPU whose adapter reports the capability as true.
	 */
	noVertexTextures: boolean;
	/**
	 * Which WebGPU draw path to take: `?direct=on` forces the direct path and `?direct=off` the
	 * indirect one, and `auto` takes the start-up probe's measured choice. WebGL2 always draws
	 * directly.
	 */
	direct: DirectSwitch;
	/**
	 * True when ?memory-maximum=hidden keeps the memory's maximum from the core, so that its heap meets a
	 * refused growth as it would from a browser that refuses growth before the maximum.
	 */
	hideMemoryMaximum: boolean;
	/**
	 * The bits per texel of the shadow cascades' depth: 32 when ?shadowdepth=32 asks for 32-bit
	 * floats, to measure them against the 16-bit depth that the engine stores otherwise.
	 */
	shadowDepthBits: ShadowDepthBits;
	/**
	 * False when ?derived-cache=off turns the cache of derived data off, so every load makes its
	 * data again, as on a first visit, and nothing is stored, to time the cache against it.
	 */
	derivedCache: boolean;
	/**
	 * The frame rate from ?fps= that the thread that draws holds, up to the display's rate, or
	 * undefined to draw at the display's rate.
	 */
	fps: number | undefined;
	/**
	 * The target frame rate setting from ?target-fps=: `display` or a whole number, which wins over
	 * the page's `targetFps` option, or undefined without the switch or with another value.
	 */
	targetFps: TargetFps | undefined;
	/**
	 * The most job workers that ?jobs= lets the engine start, or undefined for the count from the
	 * device's cores. The engine starts them as the work grows, and no more than the device has
	 * logical cores (`jobWorkerCount`).
	 */
	jobs: number | undefined;
	/**
	 * The most frames that ?queue= lets wait unfinished on the GPU: a whole number, or infinity
	 * for ?queue=off, which leaves the queue to the browser. Undefined for the engine's own limit.
	 */
	queue: number | undefined;
	/**
	 * The shared memory's declared maximum in MiB from ?memory=, which wins over the page's option,
	 * or undefined to use the option or the default. A value outside the range that the option
	 * takes counts as no switch.
	 */
	memoryMiB: number | undefined;
	/**
	 * The quality preset that ?preset= fixes, which wins over the page's option and over the
	 * crash marker, or undefined without the switch or with a name that is no preset.
	 */
	preset: QualityPreset | undefined;
	/**
	 * The anti-aliasing mode that ?aa= names, which wins over the page's `antialias` option, or
	 * undefined without the switch or with another name.
	 */
	antialias: QualitySettings['antialias'] | undefined;
	/**
	 * The fewest device pixels per CSS pixel that ?min-ratio= sets, a number from 0 up, which wins
	 * over the page's `minPixelRatio` option. Undefined without the switch or with another value.
	 */
	minPixelRatio: number | undefined;
	/**
	 * `'lowest'` when ?tier=lowest starts the page in the lowest quality tier: the render scale at
	 * a third, bloom off, and WebGL2's depth prepass off. The tier exists for tests, devices and a
	 * known weak class, while the governor is the default path to it. Undefined for any other name,
	 * or without the switch.
	 */
	lowestTier: LowestTier | undefined;
	/**
	 * The text of ?hold=, an empty text for a bare ?hold, or undefined without the switch. The
	 * engine checks it when it starts, so a bad time fails at once instead of starting a live engine.
	 */
	hold: string | undefined;
	/**
	 * The address of the recording that ?replay= names, which the engine runs frame by frame, or
	 * undefined without the switch. A relative address resolves against the page's.
	 */
	replay: string | undefined;
	/** True when ?record asks the page to record the session's frames and input for a bug report. */
	record: boolean;
	/**
	 * True while ?still-camera lets a still view accumulate its frames, which is the default, and
	 * false with ?still-camera=off. The image tests and hold mode draw the frame the sketch drew
	 * once, without the accumulation. A sketch may take `?still` itself, as the crowd benchmark
	 * does, to hold an animation still.
	 */
	still: boolean;
	/**
	 * True with ?cloud-reference in a development build: the sky's volumetric clouds draw with the
	 * reference march, far more steps averaged over far more frames than any preset spends, to
	 * measure the tier's own clouds against. A release build reads it as false.
	 */
	cloudReference: boolean;
	/** True when ?bench asks the engine to publish itself on the page for a benchmark tool. */
	bench: boolean;
	/**
	 * True when ?shader-tools asks the engine to write its live loading state on the canvas, so
	 * `bunx @null3d/cli shaders verify` follows a page's residency groups and pipeline builds. The
	 * record command turns the same state on with its own ?permutations=record switch.
	 */
	shaderTools: boolean;
	/**
	 * True when ?inspect opens the development build's in-page inspector, which lists the scene,
	 * selects an object and edits its transform, material and visibility.
	 */
	inspect: boolean;
	/**
	 * The debug view that ?view= asks for, by the name that `debug.view` takes: one of the engine's
	 * own views, or a view that an add-on's feature registers. Undefined without the switch.
	 */
	view: string | undefined;
	/**
	 * False when ?lightmaps=off makes a development build draw every material without its light
	 * map, as `debug.lightMaps(false)` does, true for ?lightmaps=on, and undefined without the
	 * switch.
	 */
	lightMaps: boolean | undefined;
	/**
	 * False when ?lightmap-direction=off makes a development build draw every light map without its
	 * direction, as `debug.lightMapDirections(false)` does, true for ?lightmap-direction=on, and
	 * undefined without the switch.
	 */
	lightMapDirections: boolean | undefined;
	/**
	 * What ?metal-env=off, on or material gives every metal's share of the environment's light in a
	 * development build, as `debug.metalEnvironment` does, or undefined without the switch.
	 */
	metalEnvironment: DebugMetalEnvironment | undefined;
	/**
	 * True when a bare ?stats or ?stats=on shows the stats overlay, false when ?stats=off hides it,
	 * and undefined without the switch. Options when the switch names a start state, `collapsed` or
	 * `open`, a corner, `top-right` or `bottom-right`, or one of each with a comma between, such as
	 * ?stats=collapsed,bottom-right. It wins over the page's option.
	 */
	stats: StatsRequest | undefined;
	/**
	 * How ?gl-timing asks the WebGL2 path to time each WebGL call on the thread that draws, for a
	 * benchmark page to read: `calls` for a bare ?gl-timing, `sync` for ?gl-timing=sync, or
	 * undefined to time none. `programs`, for ?gl-timing=programs, times each program's compile,
	 * first use and first draw instead.
	 */
	glTiming: GlTimingMode | undefined;
	/**
	 * `every` for `?gpu-samples=every`, which times every drawn frame rather than one in eleven, so
	 * a page that hunts a single long frame can read its parts. It costs the draw's own time.
	 * `turns` moves the passes that are timed one by one along the frame from frame to frame, so a
	 * measurement holds the time that each pass of a long frame adds to it.
	 */
	gpuSamples: 'every' | 'turns' | undefined;
	/**
	 * `record` for `?permutations=record`, which collects the permutation words that the scene's
	 * pipelines ask for, and those that the governor would add, and publishes them on
	 * `window.__null3dPermutations` once the drawing thread answers. The words found so far grow on
	 * `window.__null3dPermutationsHeard`, so a tool can wait for the set to stop growing without
	 * taking a partial set for the answer.
	 */
	permutations: 'record' | undefined;
	/**
	 * The milliseconds that ?replay-delay= makes the thread that draws wait before it replays each
	 * frame's list, or undefined for no wait. The sketch thread then steps the next frame first.
	 */
	replayDelay: number | undefined;
	/**
	 * `on` when ?digest=on asks the thread that draws for the digests of the lists that it replays,
	 * which hold mode publishes with its frame, so an image test can check that every thread mode
	 * hands the GPU the same commands and bytes. `fault` does the same, and first changes one byte
	 * of the first drawn frame's first buffer upload, for the test that shows the check fails then.
	 */
	digest: 'on' | 'fault' | undefined;
	/**
	 * True when ?bounce-counts=on, in a development build, has a held frame whose bounce light the
	 * verdict measures in HDR color count the 8-bit path's estimate of it too, and publish both
	 * counts with the held frame's facts, for the test that checks the estimate against the measure.
	 */
	bounceCounts: boolean;
	/**
	 * True when ?load-frames=on lets a frame run its resource commands without drawing while the
	 * setup's textures still upload, false when ?load-frames=off stops it, and undefined for the
	 * engine's own choice: on for every device, so the first drawn frame holds every map.
	 */
	loadFrames: boolean | undefined;
	/**
	 * The temporal upscale of ?upscale=, a trial on WebGPU, as the `Upscale` slot holds it, or 0
	 * without it. The value is the canvas's size over the drawn picture's, each way, from 1 to 3.
	 * ?upscale-maps=finer reads the materials' maps one level finer, and ?upscale-levels=small picks
	 * the levels of detail for the smaller picture. ?upscale-by=fxaa draws the same smaller picture
	 * with FXAA and the engine's own upscale, which keeps no history, to compare with.
	 */
	upscale: number;
}

/** The longest wait that ?replay-delay= gives, in ms: longer would stall the frames for good. */
const MAX_REPLAY_DELAY_MS = 1000;
/** The most job workers the engine core runs. */
const MAX_JOB_WORKERS = 255;
/** Logical cores kept free of job workers: one for the sketch worker, one for the render worker. */
const RESERVED_CORES = 2;
/** The range of the shared memory's maximum in MiB that a page can ask for. */
const MEMORY_MIB = QUALITY_SETTINGS.memoryMaximumMiB.values;

/**
 * The most job workers of a threaded engine on a device with `cores` logical cores: the count that
 * ?jobs= asks for, up to `cores`, or else the cores that the sketch and render workers leave free,
 * and at least one. The engine starts them as the work grows.
 */
export function jobWorkerCount(fromSwitch: number | undefined, cores: number): number {
	return fromSwitch !== undefined
		? Math.min(fromSwitch, Math.max(1, cores))
		: Math.max(1, cores - RESERVED_CORES);
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | undefined {
	return value !== null && (allowed as readonly string[]).includes(value)
		? (value as T)
		: undefined;
}

/** True for `on`, false for `off`, and undefined for anything else. */
function onOff(value: string | null): boolean | undefined {
	return value === 'on' ? true : value === 'off' ? false : undefined;
}

/**
 * ?stats: on for a bare switch or `on`, off for `off`, or options from a comma-separated list of a
 * start state, `collapsed` or `open`, and a corner, `top-right` or `bottom-right`. A word that none
 * of these is leaves the switch out.
 */
function statsSwitch(value: string | null): StatsRequest | undefined {
	if (value === '') return true;
	const on = onOff(value);
	if (on !== undefined || value === null) return on;
	const options: StatsOverlayOptions = {};
	for (const word of value.split(',')) {
		if (word === 'collapsed' || word === 'open') options.collapsed = word === 'collapsed';
		else if (word === 'top-right' || word === 'bottom-right') options.corner = word;
		else return undefined;
	}
	return options;
}

/** A number above 0, or undefined for a missing or unusable value. */
function positive(value: string | null): number | undefined {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** A finite number from 0 up, or undefined for a missing or unusable value. */
function fromZero(value: string | null): number | undefined {
	return value?.trim() && Number(value) === 0 ? 0 : positive(value);
}

/** A whole number from 1 to `max`, or undefined for a missing or unusable value. */
function whole(value: string | null, max = Number.MAX_SAFE_INTEGER): number | undefined {
	const n = positive(value);
	return n !== undefined && Number.isInteger(n) && n <= max ? n : undefined;
}

/** The largest buffer that ?occlusion-buffer= asks for, in pixels: 1024 x 1024. */
const MAX_OCCLUSION_BUFFER_PIXELS = 1024 * 1024;

/** The pixels of a size such as `384x216`, or undefined for a missing or unusable value. */
function pixelsOf(value: string | null): number | undefined {
	const [width, height, ...rest] = value?.split('x') ?? [];
	const pixels = rest.length === 0 ? (whole(width ?? null) ?? 0) * (whole(height ?? null) ?? 0) : 0;
	return pixels > 0 && pixels <= MAX_OCCLUSION_BUFFER_PIXELS ? pixels : undefined;
}

/** `value` when it lies from `min` to `max`, else undefined. */
function within(value: number | undefined, min: number, max: number): number | undefined {
	return value !== undefined && value >= min && value <= max ? value : undefined;
}

/** The `Upscale` slot's value for a canvas `ratio` times as wide as the drawn picture. */
function upscaleWord(
	ratio: number | undefined,
	finer: boolean,
	small: boolean,
	plain: boolean,
): number {
	if (ratio === undefined) return 0;
	const settings =
		(finer ? UPSCALE_FINER : 0) + (small ? UPSCALE_SMALL : 0) + (plain ? UPSCALE_PLAIN : 0);
	return Math.round(ratio * 1000) + settings;
}

/** The values of a page address's query, as the switch reader asks for them by name. */
interface SwitchValues {
	get(name: string): string | null;
	has(name: string): boolean;
}

/**
 * What a development build's `debug` starts with: each debug switch of the page's address in
 * `switches`, or else the value of `createEngine`'s `debug` option, `option`. Undefined when
 * neither sets any. Throws E1213 for an option that is not an object of those values.
 */
export function debugStartOf(switches: Switches, option?: unknown): DebugStartOptions | undefined {
	const given = debugOption(option);
	const start: DebugStartOptions = {
		view: switches.view ?? given.view,
		lightMaps: switches.lightMaps ?? given.lightMaps,
		lightMapDirections: switches.lightMapDirections ?? given.lightMapDirections,
		metalEnvironment: switches.metalEnvironment ?? given.metalEnvironment,
	};
	return Object.values(start).every((value) => value === undefined) ? undefined : start;
}

/** `createEngine`'s `debug` option, checked. Throws E1213 for a value that it cannot start. */
function debugOption(option: unknown): DebugStartOptions {
	if (option === undefined) return {};
	const refuse = (what: string): never => {
		throw new EngineError('E1213', `createEngine() got ${what} for debug, ${REFUSED_DEBUG}`);
	};
	if (typeof option !== 'object' || option === null)
		refuse(JSON.stringify(option) ?? `a ${typeof option}`);
	const { view, lightMaps, lightMapDirections, metalEnvironment } = option as Record<
		string,
		unknown
	>;
	if (view !== undefined && typeof view !== 'string') refuse(`${JSON.stringify(view)} as view`);
	for (const [name, on] of [
		['lightMaps', lightMaps],
		['lightMapDirections', lightMapDirections],
	] as const)
		if (on !== undefined && typeof on !== 'boolean') refuse(`${JSON.stringify(on)} as ${name}`);
	if (
		metalEnvironment !== undefined &&
		!METAL_ENVIRONMENT_MODES.includes(metalEnvironment as DebugMetalEnvironment)
	)
		refuse(`${JSON.stringify(metalEnvironment)} as metalEnvironment`);
	return option as DebugStartOptions;
}

/** What the E1213 of `createEngine`'s `debug` option says the option must be. */
const REFUSED_DEBUG = `which takes an object with a view's name as view, true or false as lightMaps and lightMapDirections, and ${METAL_ENVIRONMENT_LIST} as metalEnvironment.`;

/** The engine's switches in `search`, the query of a page's address. */
export function parseSwitches(search: string): Switches {
	return readSwitches(new URLSearchParams(search));
}

/**
 * The names of the engine switches that `search` holds, in the order that the switch reader reads
 * them. The reader names them as it reads, so the list never names a word that it ignores.
 */
export function switchNames(search: string): string[] {
	const params = new URLSearchParams(search);
	const names: string[] = [];
	const note = (name: string) => {
		if (params.has(name) && !names.includes(name)) names.push(name);
	};
	readSwitches({
		get: (name) => {
			note(name);
			return params.get(name);
		},
		has: (name) => {
			note(name);
			return params.has(name);
		},
	});
	return names;
}

/**
 * The console line for a build that ignores the address's switches when `search` holds some, or
 * undefined when it holds none. A page's own setting can share a switch's name, so the line only
 * names them.
 */
export function ignoredSwitchesWarning(search: string): string | undefined {
	const names = switchNames(search);
	if (names.length === 0) return undefined;
	return `null3D: this build ignores the engine switches in the page's address (${names.join(', ')}). The Vite plugin's urlSwitches option set to true makes a production build read them; set to false, the build ignores them without this line.`;
}

/**
 * The switches that a start reads from `search`, and the console line that it writes, if any.
 * `urlSwitches` is the Vite plugin's option as the build gave it, undefined when the build left it
 * unset, and `dev` is true on the dev server. Without the option, a development build reads the
 * switches and a production build ignores them, and says so when the address holds some. An
 * explicit false ignores them in every build without the line, and true reads them.
 */
export function startSwitches(
	search: string,
	urlSwitches: boolean | undefined,
	dev: boolean,
): { switches: Switches; warning: string | undefined } {
	const reads = urlSwitches ?? dev;
	return {
		switches: parseSwitches(reads ? search : ''),
		warning: reads || urlSwitches === false ? undefined : ignoredSwitchesWarning(search),
	};
}

function readSwitches(params: SwitchValues): Switches {
	return {
		gpu: oneOf(params.get('gpu'), ['webgpu', 'compat', 'webgl2'] as const) ?? 'auto',
		threads: params.get('threads') !== 'off',
		renderOnMain: params.get('render') === 'main',
		sketchThread: oneOf(params.get('sketch-thread'), ['worker', 'main'] as const),
		latency: oneOf(params.get('latency'), ['pipelined', 'low'] as const),
		copyUploads: params.get('uploads') === 'copy',
		multiDraw: params.get('multidraw') !== 'off',
		floatReadback: params.get('float-readback') !== 'off',
		depth: oneOf(params.get('depth'), ['reversed', 'reversed-gl', 'standard'] as const),
		compression: params
			.get('compression')
			?.split(',')
			.flatMap((name) => oneOf(name, COMPRESSION_FAMILIES) ?? []),
		leaveOut: params
			.get('leave-out')
			?.split(',')
			.flatMap((name) => oneOf(name, LEFT_OUT_PARTS) ?? []),
		parallelCompile: params.get('compile') !== 'wait',
		freshShaders: params.get('shaders') === 'fresh',
		freshCheck: params.get('check') === 'fresh',
		freshBuilds: params.get('builds') === 'fresh',
		wakeByMessage: params.get('wake') === 'message',
		twoStep: params.get('two-step') === 'report',
		displayChecks: params.get('display-check') !== 'off',
		hdr: params.get('hdr') !== 'off',
		sceneFormat: oneOf(params.get('scene-format'), SCENE_FORMATS),
		half: onOff(params.get('half')),
		cells: params.get('cells') !== 'off',
		unseen: params.get('unseen') !== 'off',
		join: params.get('join') !== 'off',
		prepass: onOff(params.get('prepass')),
		moments: onOff(params.get('moments')),
		prepassColor: oneOf(params.get('prepass-color'), ['load', 'clear', 'none'] as const),
		mirrorPrepass: params.get('mirror-prepass') === 'on',
		occlusion: onOff(params.get('occlusion')),
		occlusionBuffer: pixelsOf(params.get('occlusion-buffer')),
		occlusionCheck: params.get('occlusion-check') !== 'off',
		skinning:
			oneOf(params.get('skinning'), ['compute', 'full', 'skip', 'narrow'] as const) ?? 'vertex',
		indexInstances: params.get('instances') === 'index',
		noVertexTextures: params.get('vertex-textures') === 'off',
		direct: oneOf(params.get('direct'), ['on', 'off'] as const) ?? 'auto',
		hideMemoryMaximum: params.get('memory-maximum') === 'hidden',
		shadowDepthBits: params.get('shadowdepth') === '32' ? 32 : 16,
		derivedCache: params.get('derived-cache') !== 'off',
		fps: positive(params.get('fps')),
		targetFps: params.get('target-fps') === 'display' ? 'display' : whole(params.get('target-fps')),
		jobs: whole(params.get('jobs'), MAX_JOB_WORKERS),
		queue: params.get('queue') === 'off' ? Number.POSITIVE_INFINITY : whole(params.get('queue')),
		memoryMiB: within(whole(params.get('memory')), MEMORY_MIB.min, MEMORY_MIB.max),
		preset: oneOf(params.get('preset'), QUALITY_PRESETS),
		antialias: oneOf(params.get('aa'), QUALITY_SETTINGS.antialias.values),
		minPixelRatio: fromZero(params.get('min-ratio')),
		lowestTier: oneOf(params.get('tier'), LOWEST_TIERS),
		hold: params.get('hold') ?? undefined,
		replay: params.get('replay') ?? undefined,
		record: params.has('record'),
		still: params.get('still-camera') !== 'off',
		cloudReference: DEV && params.has('cloud-reference'),
		bench: params.has('bench'),
		shaderTools: params.has('shader-tools'),
		inspect: params.has('inspect'),
		view: params.get('view') || undefined,
		// The light-map switches act in development builds alone, so a release build reads none.
		lightMaps: DEV ? onOff(params.get('lightmaps')) : undefined,
		lightMapDirections: DEV ? onOff(params.get('lightmap-direction')) : undefined,
		metalEnvironment: DEV ? oneOf(params.get('metal-env'), METAL_ENVIRONMENT_MODES) : undefined,
		stats: statsSwitch(params.get('stats')),
		permutations: params.get('permutations') === 'record' ? 'record' : undefined,
		gpuSamples: oneOf(params.get('gpu-samples'), ['every', 'turns'] as const),
		glTiming: !params.has('gl-timing')
			? undefined
			: params.get('gl-timing') === 'sync' || params.get('gl-timing') === 'programs'
				? (params.get('gl-timing') as GlTimingMode)
				: 'calls',
		replayDelay: whole(params.get('replay-delay'), MAX_REPLAY_DELAY_MS),
		digest: oneOf(params.get('digest'), ['on', 'fault'] as const),
		bounceCounts: DEV && params.get('bounce-counts') === 'on',
		loadFrames: onOff(params.get('load-frames')),
		upscale: upscaleWord(
			within(positive(params.get('upscale')), 1, 3),
			params.get('upscale-maps') === 'finer',
			params.get('upscale-levels') === 'small',
			params.get('upscale-by') === 'fxaa',
		),
	};
}
