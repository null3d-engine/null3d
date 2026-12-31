// createEngine: the page side of the engine. It probes the device, picks the build, the GPU tier
// and the quality preset, starts the workers, and hands the canvas to the thread that draws. The
// page loads the renderer only when it draws itself, and the sketch runner and the scene API only
// when it runs the sketch itself: in the single-threaded build, and with sketchThread: 'main'.

import type { DebugStartOptions } from '../debug/debug';
import type { StatsOverlayOptions, StatsRequest } from '../debug/stats-options';
import { DEV } from '../errors/checks';
import { EngineError, errorFixesReady, errorOfMessage } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import { messageOf } from '../errors/message';
import { FORMAT_CANVAS, PERMUTATION_HALF, SIZE_MAX_MATERIALS } from '../generated/gpu';
import { SHADER_FEATURES, type ShaderFeature } from '../generated/shader-features';
import { SHIPPED_GPU_PATHS } from '../generated/shader-permutations';
import type { PipelineList } from '../gpu/early-builds';
import {
	missingVariantWarning,
	receiveMissingVariants,
	receiveUnavailableShaders,
	recordPermutations,
	refusedCallsError,
	reportPermutations,
	stopRecordingPermutations,
} from '../gpu/variants';
import type { DrawPathReason } from '../gpu/webgpu/draw-path-probe';
import { EXTENDED_FORMAT } from '../gpu/webgpu/extended-canvas';
import type { PresetCheck } from '../quality/check';
import {
	afterCrashes,
	calibrationCeiling,
	choosePreset,
	crashLowest,
	crashTier,
	deviceKind,
	governorRuns,
	gpuOcclusionChoice,
	memoryPreset,
	type PresetRequest,
	slowLowest,
	smallTablet,
	startsUnmeasured,
	textureMemoryCap,
	uncheckedPreset,
	visitorPreset,
	withinTier,
} from '../quality/chooser';
import { readDeviceHints } from '../quality/device-hints';
import {
	checkedSettings,
	checkSettings,
	lowestTierSettings,
	presetOption,
	presetValue,
	type QualityPreset,
	type RaisedLimits,
	targetFpsOption,
} from '../quality/presets';
import { maxTargetFps, type TargetFps } from '../quality/target';
import type { DrawingSetup } from '../render/draw';
import { type DrawModule, loadDrawModule, preloadDrawing } from '../render/load-draw';
import type { GpuErrorKind } from '../render/loss';
import type { Drawing } from '../render/recovery';
import type { DrawingPreload, EarlyStart, Renderer, Tier } from '../render/renderer';
import type { FeatureStats } from '../scene/features';
import { awaitLater } from '../shared/await-later';
import {
	controlViews,
	createControlBuffer,
	DIGEST_FAULT,
	DIGEST_ON,
	Slot,
} from '../shared/control';
import { type Build, type CoreGlue, coreUrls, loadGlue, startCore } from '../shared/core';
import { URL_SWITCHES_OPTION } from '../shared/dev';
import { FEATURE_STATS_MESSAGE, mergeFeatureStats } from '../shared/feature-stats';
import { encodeFrame } from '../shared/frame-image';
import { type GpuLoss, type GpuState, GpuWatch, type LossFacts } from '../shared/gpu-state';
import { drawingSenders, ImageTable } from '../shared/images';
import { KEY_CODES } from '../shared/key-codes';
import { LEFT_OUT_PARTS, type LeftOutPart } from '../shared/left-out';
import { memoryBytes } from '../shared/memory-views';
import { createMetricsBuffer, MetricsReader, threadRoles } from '../shared/metrics';
import { addMeasurementRelease } from '../shared/page-measurement';
import { GPU_PATH_EVENT, PERMUTATION_WORD_EVENT } from '../shared/permutation-words';
import { RAISE_LIMITS_MESSAGE } from '../shared/raise-limits';
import type { ReplayProgram, ReplayResult } from '../shared/recording';
import { sketchDataText } from '../shared/sketch-data';
import {
	clearJobTasks,
	hearJobWorkers,
	type JobTaskHost,
	jobAsker,
	setJobTasks,
} from '../shared/task-host';
import {
	checkResidentOptions,
	groupName,
	RESIDENT_WAIT,
	SETUP_STARTED,
	type TextureProgressCurrent,
	type TextureProgressFigures,
	type TextureWaitReason,
} from '../shared/texture-progress';
import { type GpuPath, pathOfTier } from '../shared/tier';
import {
	checkEngineVersion,
	checkWorkerVersions,
	hearAddonsEarly,
	onAddonChecked,
} from '../shared/version';
import { VIDEO_FOLLOW, type VideoFollowMessage } from '../shared/videos';
import { notifySlot, setWakeByMessage } from '../shared/wake';
import { WGSL_UPDATE_EVENT, type WgslUpdate } from '../shared/wgsl-updates';
import {
	heardBytes,
	lostToSlowLine,
	RETRY_REPLY_MS,
	spawnWorker,
	startedWorkerScript,
	watchSilence,
	watchWorkerError,
	workerScriptOf,
} from '../shared/worker-start';
import { loadSketch, type ResidentOptions } from '../sketch/define-sketch';
import type { QualityStart, QualityUpdate } from '../sketch/quality';
import type { ListedFiles, SceneSwapStage, SketchRunner } from '../sketch/runner';
import type { LabelSlotSender } from '../sketch/ui';
import type {
	CapturedFrame,
	CapturedImage,
	CoreHandoff,
	RendererRequest,
	RendererSetup,
	ShaderPreload,
	SketchWorkerInit,
	SketchWorkerMessage,
	WorkerReply,
} from '../workers/protocol';
import { abortable } from './abortable';
import { checkBrowser } from './browser-check';
import type { CalibrationProgress } from './calibration-progress';
import type { CalibrationStore } from './calibration-store';
import { type CanvasWatch, watchCanvas } from './canvas-watch';
import {
	type CapabilityReport,
	forgetWorkerProbe,
	type PowerPreference,
	probeCapabilities,
	type WorkerProbeFailure,
} from './capabilities';
import { expectedPath } from './core-path';
import { watchDisplay } from './display';
import {
	FirstFrame,
	ResidentGroups,
	SceneBuilt,
	SceneSettled,
	TexturesResident,
} from './first-frame';
import type { FrameMetrics, MeasureOptions } from './frame-stats';
import type { HdrDisplayOptions } from './hdr-display';
import {
	type HoldScript,
	type HoldScriptResult,
	holdFailure,
	holdSeconds,
	publishHold,
	holdScript as readHoldScript,
} from './hold';
import { captureInput } from './input';
import { lostIsolationWarning, pageIsolation } from './isolation-check';
import { type EngineLabels, labelCapacity, labelCapacity3d, PageLabels } from './labels';
import {
	antialiasMode,
	coreDevice,
	drawPath,
	keepTextureCopiesOption,
	maxCanvasSize,
	maxInstances,
	readsVertexTextures,
} from './limits';
import { LiveLoading, writesLiveLoading } from './live-loading';
import { expectedObjectCount, type LoadedCore, loadCore, memoryMaximumMiB } from './loader';
import { MainThreadWatch } from './main-thread';
import { keepMemory, type MemoryKey, releaseMemories } from './memory-pool';
import { optionSettings } from './option-settings';
import {
	type CanvasHold,
	canvasHold,
	type DrawingRole,
	Holder,
	parkWorker,
	takeParkedWorker,
	takeWhenFree,
} from './ownership';
import { PathStore, pathConditions, refusedBefore, refusedInPage } from './path-store';
import { PermutationRecording } from './permutation-recording';
import { PipelineProgress } from './pipeline-progress';
import {
	BuildOrderNote,
	BuildStallNote,
	PipelineStore,
	pipelineConditions,
	shippedConditions,
	shippedPipelineList,
} from './pipeline-store';
import type { PlayNote } from './play-note';
import { type PointerLockOptions, requestPointerLock } from './pointer-lock';
import { watchPreferences } from './preferences';
import { checkedPreset, readPresetChoice, savePresetChoice } from './preset-store';
import { raisedLimits } from './raised-limits';
import { ReadinessMarks } from './readiness-marks';
import {
	materialFilesFor,
	prefetchStartFiles,
	type StartFileRole,
	sketchAddresses,
	sketchKey,
	sketchName,
	startFilesFor,
} from './start-files';
import { NO_HISTORY, StartMarker } from './start-marker';
import { StatsSwitch } from './stats-switch';
import {
	DRAWING_STOP_LIMIT_MS,
	STOP_TIMEOUT_MS,
	settleWithin,
	stopJobWorkers,
	waitForJobWorkersToLeave,
	yieldJobWorkers,
} from './stop-jobs';
import {
	type DepthMode,
	debugStartOf,
	type GpuSwitch,
	jobWorkerCount,
	type LatencyMode,
	type SketchThread,
	type Switches,
	startSwitches,
} from './switches';
import { textureWarning } from './texture-warning';
import { TextureLoadWatch } from './texture-watch';
// The video support loads at the first call that needs it, so a page that shows no video downloads
// none of its code.
import type { PageVideos, VideoOptions } from './videos';

/**
 * Options for `createEngine`.
 *
 * @category api/engine
 */
export interface EngineOptions {
	/**
	 * The canvas to draw into, sized by CSS. On a canvas that no CSS sizes, the engine sets the CSS
	 * width and height that it shows when the engine starts. One engine draws on a canvas at a time:
	 * a start on the canvas of an engine that is stopping, or still starting and then destroyed,
	 * waits for that engine to stop. A canvas whose engine runs on fails with E1419. The engine
	 * writes the start's readiness marks on it as `data-null3d-` attributes, which a timing tool
	 * reads ([Testing your sketch](../../guides/testing.md#readiness-marks)).
	 */
	canvas: HTMLCanvasElement;
	/** The sketch module, which runs in the sketch worker; `new URL('./sketch.ts', import.meta.url)`. */
	sketch: URL | string;
	/**
	 * Start data for the sketch, which its setup reads as `ctx.data`: the state that the page knows
	 * before the scene starts, such as the section that the address names, a saved color mode or a
	 * level number. It reaches the setup before the first frame, also in hold mode, where no message
	 * can. It takes plain JSON data: objects, arrays, strings, finite numbers, booleans and null, up
	 * to 64 KiB as JSON. Another value fails with E1213. A recording keeps it, and a replay gives
	 * the sketch the recorded data.
	 */
	sketchData?: unknown;
	/**
	 * The quality preset: `auto`, the default, lets the engine choose one for the device, and
	 * `low`, `medium`, `high` or `ultra` names one. WebGPU and WebGL2 run every preset; WebGPU's
	 * compatibility mode, a reduced GPU, runs `medium` at most. After a start that crashed the tab,
	 * the engine starts a preset lower. Another value fails with E1213. The `?preset=` switch wins
	 * over it.
	 */
	preset?: 'auto' | QualityPreset;
	/**
	 * The minimum frame rate that the engine defends: the calibration, and the quality governor
	 * where it runs, lower the quality when frames fall below it. It never limits the frame rate:
	 * the engine draws up to the display's rate in every case. Without it, the minimum is 60, or
	 * the display's refresh rate where that is lower. `display` makes the display's full rate the
	 * minimum, such as 120 or 144 for a game on a fast display. A whole number from 1 up sets the
	 * minimum to that rate, or to the display's where that is lower. The `?target-fps=` switch wins
	 * over it. Another value fails with E1213.
	 */
	targetFps?: TargetFps;
	/**
	 * False when the game shows a screen of its own while the engine calibrates, from the
	 * `calibration` stage of `onProgress`, or when the scene is a page's background, which a still
	 * picture covers until the calibration ends. By default the engine shows a small card with a bar
	 * over the canvas.
	 */
	calibrationScreen?: boolean;
	/**
	 * The name under which the engine keeps what belongs to the game and its player in this browser:
	 * the preset that the player picked and the result of the calibration. Without it,
	 * the engine takes the page's address without its query and its fragment, or the sketch's
	 * address where the page has none. Give a fixed name, such as `my-game`, to keep both at every
	 * address. A page that shows several games at one address, such as a gallery that names each
	 * game in its query, gives each game a name of its own, or every game shares one result.
	 */
	storageKey?: string;
	/**
	 * Cap for the device pixel ratio, a number from 0.5 up. Without it, the quality preset sets the
	 * cap. `ctx.quality.set` changes it during play.
	 */
	maxPixelRatio?: number;
	/**
	 * The fewest device pixels per CSS pixel that the scene draws at, a number from 0 up. The render
	 * scale stops there, in the lowest quality tier too, and the engine follows the canvas's pixel
	 * ratio as it changes. 1 keeps thin lines whole, such as stair treads and railings. 0 sets no
	 * floor. Without it, a page that caps `maxPixelRatio` below the preset's cap gets 1, or that cap
	 * where the cap is below 1, and any other page gets no floor. `ctx.quality.set` changes it
	 * during play. Another value fails with E1213.
	 */
	minPixelRatio?: number;
	/** Forces a GPU tier, for testing only. */
	gpu?: 'auto' | 'webgpu' | 'webgl2';
	/**
	 * Which GPU to draw with on a device that has two, such as a laptop with a separate graphics
	 * chip: `high-performance`, the default, for the faster one, or `low-power` to save battery.
	 * The browser treats it as a request. A device with one GPU ignores it.
	 */
	powerPreference?: 'high-performance' | 'low-power';
	/**
	 * The latency mode. The default is `pipelined`. Low latency needs a worker that draws: where
	 * no worker can draw, the engine runs in pipelined mode, and `engine.mode` says so.
	 */
	latency?: LatencyMode;
	/**
	 * How the engine smooths the edges of what it draws: `msaa` draws 4 samples per pixel, `fxaa`
	 * smooths edges in the final pass, and `none` leaves them sharp. Without it, the quality preset
	 * sets the mode: FXAA on Low, Medium and High, and MSAA on Ultra. Ask for `msaa` where the scene
	 * shows lines thinner than a pixel, such as wires, railings or text, which FXAA breaks into dots.
	 * A phone or tablet whose GPU would keep MSAA's samples in memory takes FXAA on WebGPU in its
	 * place. A mode that the page gives stays fixed while the engine runs. Another value fails with
	 * E1213.
	 */
	antialias?: 'msaa' | 'fxaa' | 'none';
	/**
	 * The cascades of a directional light's shadows, a whole number from 1 to 4, for each light
	 * whose `shadow` options name none. Without it, the quality preset sets it. Another value fails
	 * with E1213.
	 */
	shadowCascades?: number;
	/**
	 * Texels on each side of each cascade's shadow map, for each directional light whose `shadow`
	 * options name no `mapSize`: 512, 1,024, 2,048 or 4,096. Without it, the quality preset sets
	 * it. Another value fails with E1213.
	 */
	shadowMapSize?: number;
	/**
	 * The most tiles of the shadow atlas that spot and point lights cast their shadows into, a
	 * whole number from 0 to 24. Without it, the quality preset sets it. 0 turns the shadows of
	 * spot and point lights off. Another value fails with E1213.
	 */
	shadowTiles?: number;
	/**
	 * Texels on each side of each tile of the shadow atlas: 256, 512, 1,024 or 2,048. Without it,
	 * the quality preset sets it. Another value fails with E1213.
	 */
	shadowTileSize?: number;
	/**
	 * Texels on each side of the tile that holds a directional light's hero shadow, for each light
	 * whose `shadow` options name no `heroTileSize`: 1,024, 2,048 or 4,096. Without it, the quality
	 * preset sets it. Another value fails with E1213.
	 */
	heroTileSize?: number;
	/**
	 * True makes point lights cast shadows, false keeps them from it. Without it, the quality
	 * preset decides: High and Ultra turn them on. Another value fails with E1213.
	 */
	pointLightShadows?: boolean;
	/**
	 * True to draw the depth of the opaque objects before the engine shades them, so each pixel is
	 * shaded once, for its nearest surface. It saves GPU time in scenes where objects hide many
	 * others and shading costs much, and costs a second pass over the objects' vertices. Without
	 * it, the quality preset decides: every preset draws the prepass on WebGL2, and none on WebGPU.
	 * A sketch can change it during play with `quality.set`, and the `?prepass=on` or
	 * `?prepass=off` switch wins over this option. Another value fails with E1213.
	 */
	depthPrepass?: boolean;
	/**
	 * True to blend the camera's blended surfaces in the moment transparency layer. It needs no
	 * sort and is nearer an exact back-to-front blend than `blending: 'weighted'` is, and it draws
	 * those surfaces twice. Every preset leaves it off, and the `?moments=on` or `?moments=off`
	 * switch wins over this option. It stays fixed while the engine runs. Another value fails with
	 * E1213.
	 */
	momentTransparency?: boolean;
	/**
	 * True to run GPU occlusion culling on WebGPU: large opaque objects hide the objects that lie
	 * wholly behind them, so the GPU skips those. Each camera view draws the depth of the opaque
	 * objects that it showed in the last frame and that look large on the screen, and tests every
	 * object against it. `setOccluder(false)` keeps an object out of them. A check during play turns
	 * the extra passes off while they hide too little or make the GPU's frame longer, and on again
	 * when they pay. Without the option, the High and Ultra presets turn it on for desktops, and
	 * phones and tablets leave it off. It stays fixed while the engine runs, and the
	 * `?occlusion=on` or `?occlusion=off` switch wins over this option. WebGL2 and the depth prepass
	 * draw without it. Another value fails with E1213.
	 */
	gpuOcclusion?: boolean;
	/**
	 * The most morph target weights of each object that a WebGL2 device draws, a whole number from
	 * 1 to 256. Each object keeps the weights farthest from 0. Without it, the quality preset sets
	 * it. WebGPU draws every weight. Another value fails with E1213.
	 */
	morphTargets?: number;
	/**
	 * The steps of each ray of the sky's volumetric cloud tier when the engine starts, a whole
	 * number from 0 to 64. Above 0 the sky draws volumetric clouds in place of the flat layer, from
	 * the same cloud settings; 0 draws the flat layer. Without it, the quality preset sets it: 0 on
	 * Low and Medium, 32 on High and 48 on Ultra. It lets a page at a lighter preset draw the tier.
	 * The sky's environment map marches at most 16 steps, and draws them only when this option is
	 * above 0, because the map picks its tier's shaders at the page's start. A sketch can change the
	 * sky's count during play with `quality.set`. Another value fails with E1213.
	 */
	cloudSteps?: number;
	/**
	 * True to run software occlusion culling on WebGL2: objects that `setOccluder(true)` marks hide
	 * the objects that lie wholly behind them, so the GPU skips those. False turns it off. Without
	 * it, the quality preset decides, and a sketch can change it during play with `quality.set`.
	 * The `?occlusion=on` or `?occlusion=off` switch wins over this option. WebGPU ignores it.
	 * Another value fails with E1213.
	 */
	softwareOcclusion?: boolean;
	/**
	 * The GPU memory in MiB that textures may take, a whole number from 64 up or `Infinity`. Past it,
	 * the engine drops the largest mip levels of textures from files, and loads them again once room
	 * returns. Without it, the quality preset sets it: 256, 512 or 1,024 on Low, Medium and High, and
	 * no limit on Ultra. The option can only lower the preset's limit: a larger value counts as the
	 * limit, and a development build warns. `raiseLimits` raises that limit. Phones and tablets take
	 * at most 1,008 on every preset. A sketch can change it during play with `quality.set`. Another
	 * value fails with E1213.
	 */
	textureMemoryMiB?: number;
	/**
	 * The GPU memory in MiB that meshes may take, a whole number from 16 up or `Infinity`. Past it,
	 * models with levels of detail draw from a coarser level. Without it, the quality preset sets it:
	 * 128, 256 or 512 on Low, Medium and High, and no limit on Ultra. The option can only lower the
	 * preset's limit: a larger value counts as the limit, and a development build warns. `raiseLimits`
	 * raises that limit. A sketch can change it during play with `quality.set`. Another value fails
	 * with E1213.
	 */
	geometryMemoryMiB?: number;
	/**
	 * The GPU memory in MiB that shadow maps may take, a whole number from 1 up or `Infinity`. Past
	 * it, shadow maps draw at half their side or less. Without it, the quality preset sets it: 16, 72
	 * or 256 on Low, Medium and High, and no limit on Ultra. The option can only lower the preset's
	 * limit: a larger value counts as the limit, and a development build warns. `raiseLimits` raises
	 * that limit. A sketch can change it during play with `quality.set`. Another value fails with
	 * E1213.
	 */
	shadowMemoryMiB?: number;
	/**
	 * The most pixels that the canvas holds, a whole number from 65,536 up or `Infinity`. A larger
	 * canvas keeps its shape and draws at a lower pixel ratio. Without it, the quality preset sets it:
	 * 3,686,400, 8,294,400 or 20,358,144 on Low, Medium and High, and no limit on Ultra. The option
	 * can only lower the preset's limit: a larger value counts as the limit, and a development build
	 * warns. `raiseLimits` raises that limit. A sketch can change it during play with `quality.set`.
	 * Another value fails with E1213.
	 */
	maxPixels?: number;
	/**
	 * Raises the fixed limits of the quality presets on purpose: the most GPU memory of textures,
	 * meshes and shadow maps, and the most pixels of the canvas. Without it, no limit rises, whatever
	 * the other options and `quality.set` ask for. Each number holds on every preset whose own limit
	 * is lower. A page's or a sketch's lower value of the setting still wins. Phones and tablets keep
	 * their 1,008 MiB of texture memory, and take the other three. Past the presets' own limits, a
	 * preset promises no speed and no memory, so measure the scene first. A development build warns
	 * once for each page. `engine.raiseLimits` changes it during play. Another name or value fails
	 * with E1213.
	 */
	raiseLimits?: RaisedLimits;
	/**
	 * True keeps the engine's copy of each texture's texels after their upload, so a texture that
	 * maps an image draws with its map again after the browser takes the GPU away. It costs about
	 * one more copy of each image in memory. False frees each copy once no frame reads it, and such
	 * a texture draws with its color alone until the sketch gives it texels again. Without this
	 * option, a phone and a tablet keep copies and a desktop does not, because a phone or a tablet
	 * is likeliest to lose its GPU. With copies, the engine also gives its GPU back while the browser
	 * keeps the page in its back/forward cache, and starts a new device when the page shows again.
	 */
	keepTextureCopies?: boolean;
	/**
	 * True for a see-through canvas: the page shows through wherever no object draws, until the
	 * sketch sets a background color. The canvas holds premultiplied alpha, as a browser composites
	 * it. The default is false, an opaque canvas.
	 */
	transparent?: boolean;
	/**
	 * False draws the scene into 8-bit color, where each material's shader applies the output
	 * transform, instead of HDR color, which the final pass tone maps. Both paths honor a
	 * material's `toneMapped: false`, and the 8-bit path also honors it on a blended surface. The
	 * default lets the engine pick the path from the device, which draws HDR color wherever it
	 * can. The `?hdr=off` switch takes the 8-bit path too.
	 */
	hdr?: boolean;
	/**
	 * True shows light brighter than white on an HDR screen, such as glints, lamps and the sun, and
	 * `{ brightest }` sets how bright it goes: 4 times white by default, from 1 to 16. Everything up
	 * to white draws as on every other screen. It works with WebGPU on an HDR screen in a browser
	 * whose canvas shows such light. Elsewhere the page draws its usual picture and pays nothing, and
	 * `engine.capabilities.hdrDisplay` says which it is. The engine looks at the screen once, as it
	 * starts. The default is false. The `?hdr-display=` switch wins over this option.
	 */
	hdrDisplay?: boolean | HdrDisplayOptions;
	/**
	 * True for scenes that reach far beyond a city, such as a planet. Object positions then keep the
	 * precision of JavaScript's numbers at any distance from the origin: 0.03 mm or better. Without
	 * it, positions are 32-bit floats, which move in steps of 6 cm at 1,000 km from the origin and
	 * 0.5 m at the Earth's radius. It costs 12 bytes of memory per object and a little work in each
	 * position setter. The default is false. Instance batches need no mode: give each one an
	 * `origin` near its rows.
	 */
	largeWorld?: boolean;
	/**
	 * The thread that runs the sketch's code and the engine core: `worker`, the default, or `main`
	 * for the page's main thread, where the sketch can reach the DOM. Use `main` for apps that work
	 * mostly with the DOM, and for debugging. The render worker still draws in pipelined mode, and
	 * the page draws in low-latency mode. The sketch's frames then share the page's thread with the
	 * page's own work, so each can slow the other. The single-threaded build always runs the sketch
	 * on the page's thread. The `?sketch-thread=` switch wins over this option.
	 */
	sketchThread?: SketchThread;
	/**
	 * The engine's memory. `maximumMiB` sets the most memory that the engine's threads share, in
	 * MiB: a whole number from 256 to 4096, 1024 by default. Another value fails with E1409. The
	 * browser reserves address space for the whole maximum when the engine starts. So a larger
	 * maximum leaves less room for other engines and WebAssembly modules on the page. Ask for more
	 * only when a scene needs it. The single-threaded build's memory is not shared, so this option
	 * does not change it. The `?memory=<MiB>` switch wins over it.
	 */
	memory?: { maximumMiB: number };
	/**
	 * The most HTML labels that the sketch can track at once with `ui.trackLabel`: a whole number
	 * from 1 to 65,536, 4,096 by default. Another value fails with E1213. The engine keeps three
	 * tables of 16 bytes per label in memory that its threads share, so 4,096 labels take 192 KB.
	 */
	maxLabels?: number;
	/**
	 * The most labels that the sketch can track at once with `ui.trackLabel` whose `transform` is
	 * `'world'` or `'billboard'`: a whole number from 0 to 65,536, 256 by default. Another value
	 * fails with E1213. Each of them is a plane of the scene, which takes three tables of 52 bytes
	 * per label, so 256 of them take 40 KB. A sketch that tracks one more fails with E1219.
	 */
	maxLabels3d?: number;
	/**
	 * The number of objects that the scene will hold at most, when the sketch knows it: a whole
	 * number from 1 to 1,048,575. Another value fails with E1213. The scene then starts with room
	 * for that many, so it never grows during play. Without it, the scene starts with room for
	 * 1,023 objects. A scene grows on its own when it needs more: it doubles its room at the start
	 * of a frame once it is three quarters full. A create call that finds it full doubles it at once.
	 * Each growth copies the scene's tables, about 267 bytes per object, in one short pause. Set
	 * this option for a scene that creates many objects during play, so they never wait for one.
	 */
	expectedObjects?: number;
	/**
	 * Called as the start reaches each stage: `core-download` as the engine core's file
	 * downloads, with the bytes that have arrived; `core` once the engine core is compiled and
	 * the GPU paths are tested; `sketch` once the sketch's setup has run; and `first-frame` once the
	 * GPU has finished the first frame after the setup. A calibration that runs before play reports
	 * `calibration` with its progress, and `sketch` comes after it. Before `core`, `core-download`
	 * reports the core file's bytes, and `memory-wait` comes when the browser has refused the
	 * engine's memory for 10 seconds. The engine then tries for about 35 seconds more before it fails with E1109. `progress` gives a
	 * stage's figures while it has some: the bytes of a download, measured against the length that
	 * the server announced, and for `first-frame` the GPU pipelines that the first frame built.
	 *
	 * While the start loads textures, each residency group reports two stages that count
	 * textures. `texture-decode` reports how many of the group's texture loads have decoded or
	 * failed, and `texture-upload` how many first maps the GPU holds, both out of the textures that
	 * the group's loads started. A decode can come before `sketch`, and an upload after it, because
	 * uploads finish over the frames that follow the setup. A total grows only when a load starts or
	 * a model names its images, and a load that fails still counts as done. The first view's group
	 * counts the loads that start until `engine.texturesResident` resolves, and a later group counts
	 * its loads at any time.
	 *
	 * A texture stage also gives its speed and estimate, the upload stage's texel bytes, the group's
	 * `fraction` of done work, and the item that it waits for with the reason. The fraction never
	 * falls, follows texel bytes through each full chain, and is 1 only once the group has settled.
	 * A group reports once a second while any of its work remains. A stage that makes no progress
	 * for 30 seconds marks its wait as stalled, unless the item waits by design for its turn or for
	 * the first frame.
	 *
	 * `pipelines` reports, from `core` until the scene has settled, how many of the pipelines that
	 * started to build are built: the setup's warm-up and the first frame build most of them.
	 *
	 * `calibration` reports the calibration of a game's first run on the device: the ms that have
	 * passed out of the most that it takes, and the `preset` that it tests. It can end sooner than its total, and its last report is always full.
	 */
	onProgress?: (stage: StartupStage, progress?: StartupProgress) => void;
	/**
	 * Receives the messages the sketch sends with `ctx.page.post`, from the start of the sketch's setup.
	 * Use it for progress that the sketch reports while it loads. `engine.onSketchMessage` adds more
	 * handlers once the engine has started.
	 */
	onSketchMessage?: (name: string, data: unknown) => void;
	/**
	 * Receives each distinct error that the sketch's own code, or a core call in a frame, threw
	 * while the engine runs. The error's message holds the failure, such as `E1102: ...`. The engine
	 * keeps drawing and presenting frames, so the error alone does not stop it: a frame whose update
	 * failed is counted in `measure().updateErrors` and left out of `measure().updatedFps`. A
	 * frame's failure that comes back after 30 frames in a row recorded, such as E1109 after the
	 * scene freed memory, arrives again. It also receives the failure of work that the sketch named
	 * with `ctx.engine.settleAfter`. `engine.onSketchError` adds more handlers once the engine
	 * has started. Without a handler, the error also reaches the console. A handler that throws
	 * reaches the console, and the other handlers, the start and the engine go on.
	 */
	onSketchError?: (error: Error) => void;
	/**
	 * The debug view and switches that a development build starts with, before the sketch's setup,
	 * so a page can map its own address names to them. Each address switch wins over the value
	 * that it sets: `?view=`, `?lightmaps=`, `?lightmap-direction=` and `?metal-env=`. A release
	 * build ignores it. A switch that is not true or false, a view that is not a name, or a metal
	 * mode other than `'material'`, `'off'` or `'on'` fails with E1213.
	 */
	debug?: DebugStartOptions;
	/**
	 * Called when a worker's script did not load before the worker's first message, and the engine
	 * started a second copy of it. The fault comes and goes, so the engine recovers on its own: the
	 * call names the worker, such as `render` or `job 2`, and the address of its script. The engine
	 * also warns in the console. A copy that a slow line lost gets a further one, without another
	 * call. When no copy loads, the start fails with E1405, which names the worker and its script.
	 */
	onWorkerRetry?: (worker: string, script: string) => void;
	/**
	 * Cancels a start in progress, for example when the user leaves the page. `createEngine` then
	 * stops the engine's threads and rejects with the signal's reason. It also ends the wait for an
	 * engine that holds the canvas and is stopping, whose stop goes on.
	 */
	signal?: AbortSignal;
	/**
	 * Starts the engine in hold mode for image tests, held at this many seconds of sketch time. The
	 * engine steps the sketch from 0 to the time in fixed steps of 1/60 second, with no frame loop.
	 * `math.random` and `Math.random` in the sketch's thread give the same numbers on every run, and
	 * the sketch gets no input: every key and button stays up. The engine then draws that one frame
	 * and reads it back, and `createEngine` resolves. The `?hold=<seconds>`
	 * switch overrides this time, and a bare `?hold` holds at it, or at 0 without it.
	 */
	hold?: number;
	/**
	 * False keeps the engine from listening for input, for a page whose input another library
	 * records, such as a game whose simulation replays a log of it. The engine's input then adds no
	 * listener: none for pointers, keys, the wheel, focus, page visibility, the pointer lock or
	 * gamepads. It captures no pointer on the canvas, and leaves the canvas's context menu to the
	 * browser. The engine keeps its listeners that take no input, such as the canvas watch's
	 * `visibilitychange`, after which the sketch's next step counts no hidden time. The sketch's `ctx.input`
	 * stays at rest: every key, button and action is up, `value` gives 0, `input.touches` is empty,
	 * and the pointer stays at the canvas's top-left corner with no movement, wheel or buttons.
	 * Objects get no pointer events, and `requestPointerLock` fails with E1426. A development build
	 * warns in the console, once for each kind, when the sketch reads `ctx.input`, gives an object a
	 * pointer event handler or imports `@null3d/controls`. The warning about the controls comes as
	 * they load in the sketch's thread, so it misses controls that another sketch in that thread
	 * loaded first. Two engines on the page's thread both hear a load by either one's sketch. The
	 * default is true.
	 */
	input?: boolean;
	/**
	 * Features whose shaders load before the first frame, for a game that must fetch nothing while
	 * it plays. Each feature's shaders otherwise download the first time the sketch uses it:
	 * `'skinning'` with the first skinned mesh, `'morph'` with the first morphed mesh,
	 * `'bloom'` and `'ao'` when `post.set` turns them on, `'sprites'` and `'lines'` with the first
	 * batch, `'background'` with a texture, environment or cube map background, `'sky'` with the
	 * sky, `'coverage'` with the first masked material that MSAA smooths, `'hash'` with the first
	 * hashed material, `'cutout'` with the first masked object that casts shadows, which casts none
	 * until its shaders are built, `'transmission'` with the first material that lets light
	 * through, `'color_copy'` with the first step that reads the color of the frame before, which
	 * the preset's bounce light draws at its start, `'translucency'` with the first material that
	 * lets light through to its other side,
	 * `'subsurface'` with the first material with a `subsurfaceRadius` while the subsurface blur has
	 * taps, `'coat_sheen'` with the first material with a clear coat or a sheen, `'weighted'` with
	 * the first material of the `weighted` blending, and `'occlusion'` with the first opaque
	 * material while GPU occlusion culling runs on WebGPU. WebGPU morphs in the skinning pass, so there
	 * `'morph'` loads the skinning shaders, and WebGL2 has no `'occlusion'` shaders to load. Listed
	 * features download beside the engine's own
	 * shaders, so the start waits only for the largest. The shaders that two or more listed features
	 * need together, such as a skinned mesh's with the alpha hash, download with them. Loading a glTF file with skins or morph
	 * targets, or making a batch, also starts its feature's download at once, before the objects
	 * draw. Throws E1421 for a name it does not know.
	 */
	preload?: readonly ShaderFeature[];
	/**
	 * The lighting that the scene never uses, whose code the materials' shaders then leave out, so
	 * they compile sooner on a visitor's first visit: `'local_lights'` for point and spot lights,
	 * glTF files' among them, `'area_lights'` for rectangle and tube lights, `'environment'` for
	 * the environment's light, `'probes'` for reflection probes and light probe grids,
	 * `'screen_light'` for ambient occlusion, contact shadows, capsule shadows and screen-space
	 * bounce light, `'screen_reflections'` for screen-space reflections, and `'shadow_catcher'` for
	 * `materials.shadowCatcher`. It holds for the engine's whole life, on every GPU path, so no
	 * shader builds again while the scene plays. The preset then draws no contact shadows and no
	 * bounce light of its own when it lists `'screen_light'`. Development builds throw E1449 where
	 * the sketch uses lighting that this list names, and other builds report E1449 once as a
	 * console error and draw without it. For a page that gives a list, even an empty one, a
	 * development build names in the console, once the scene first settles, the kinds that the
	 * scene has not used and the list does not name. The default leaves nothing out.
	 */
	leaveOut?: readonly LeftOutPart[];
	/**
	 * True or options show the stats overlay over the canvas from the first frame, as
	 * `engine.stats` does with the same value. The default is false. The `?stats` or `?stats=on`
	 * switch shows it too, with these options when they are given, and `?stats=off` hides it,
	 * whatever this option says. A held engine for image tests shows no overlay.
	 */
	stats?: boolean | StatsOverlayOptions;
	/**
	 * False draws every frame of a view that holds still. By default such a view blends its frames
	 * into a sharper picture and then stops drawing until something changes. The
	 * `?still-camera=off` switch turns it off too, and hold mode draws without it.
	 */
	still?: boolean;
}

/**
 * A stage of the engine's start, as `onProgress` reports it.
 *
 * @category api/engine
 */
export type StartupStage =
	| 'core-download'
	| 'memory-wait'
	| 'core'
	| 'sketch'
	| 'texture-decode'
	| 'texture-upload'
	| 'pipelines'
	| 'calibration'
	| 'first-frame';

/**
 * What a start stage has done, as `onProgress` reports it.
 *
 * @category api/engine
 */
export interface StartupProgress {
	/** How much of the stage's work is done, in `unit`s. */
	done: number;
	/**
	 * How much the stage expects, in `unit`s, or 0 when it knows no total: a response that
	 * announced no length, or a stage whose work is not counted. A page shows no fraction for it.
	 */
	total: number;
	/**
	 * What `done` and `total` count. `pipelines` counts the pipelines that are built out of those
	 * that started to build. `first-frame` counts the pipelines that the first frame built, as
	 * `load.firstFramePipelines` gives them, with `done` equal to `total`. `calibration` counts
	 * milliseconds.
	 */
	unit: 'bytes' | 'textures' | 'pipelines' | 'ms';
	/**
	 * The quality preset that the `calibration` stage tests now. Absent on other stages. While
	 * `done` is 0, the calibration can still wait for the scene to settle.
	 */
	preset?: QualityPreset;
	/**
	 * Textures that a texture stage finished each second, measured over its recent reports. Absent
	 * while the stage has too few reports to measure a rate.
	 */
	perSecond?: number;
	/**
	 * Seconds that a texture stage needs to finish its known work at `perSecond`. Absent while the
	 * stage has no rate, moves at no rate, or has finished.
	 */
	etaSeconds?: number;
	/**
	 * The texel bytes that the upload stage has put on the GPU, for `texture-upload`: a texture's
	 * full-level bytes once its full chain is up, or once it was destroyed, and its reduced chain's
	 * bytes while a reduced first map waits for its full chain. It reaches the total once the group
	 * has settled. Absent on other stages.
	 */
	texelBytesDone?: number;
	/** The full-level texel bytes of the textures that decoded so far, for `texture-upload`. */
	texelBytesTotal?: number;
	/**
	 * The share of the residency group's texture work that is done, from 0 to 1, for the texture
	 * stages. Each texture weighs its texel bytes, and a texture that has not decoded or a load that
	 * runs weighs the mean of those that decoded. It never falls while the group loads, and it is 1
	 * only once no load of the group runs and every texture of it holds its full chain. A bar that
	 * follows it never reaches its end while a texture uploads or a load waits. Absent on other
	 * stages.
	 */
	fraction?: number;
	/**
	 * The item that a texture stage waits for now, with the reason. Absent when the stage waits for
	 * none.
	 */
	current?: TextureProgressCurrent;
	/**
	 * The residency group whose textures a texture stage counts: `'first-view'` for the textures
	 * that the setup loaded with no group, which the first frame waits for, or the name that a load
	 * gave. Each group counts its own loads. Absent on other stages.
	 */
	group?: string;
}

export type { TextureProgressCurrent, TextureWaitReason };

/**
 * A stage of a scene swap, as `engine.swapScene`'s `onProgress` reports it. `prepare` loads the new
 * sketch module while the old scene still runs; `dispose` frees the old scene; `setup` runs the new
 * sketch's setup; `texture-decode` and `texture-upload` count the new setup's textures; and
 * `first-frame` marks the frame that the swap waits for.
 *
 * @category api/engine
 */
export type SwapStage =
	| 'prepare'
	| 'dispose'
	| 'setup'
	| 'texture-decode'
	| 'texture-upload'
	| 'first-frame';

/**
 * What `engine.swapScene` replaces the scene with, and how the page follows it.
 *
 * @category api/engine
 */
export interface SceneSwapOptions {
	/**
	 * The sketch module of the new scene, as `createEngine`'s `sketch` option takes it: a URL or a
	 * string relative to the page. Its setup builds the new scene, and its draw functions replace
	 * the old sketch's from the swap on.
	 */
	sketch: URL | string;
	/**
	 * The new scene's start data, which its setup reads as `ctx.data`, with the same forms and limit
	 * as `createEngine`'s `sketchData` option. Without it, `ctx.data` is undefined.
	 */
	sketchData?: unknown;
	/**
	 * Called as the swap reaches each stage. `progress` gives the texture counts of
	 * `texture-decode` and `texture-upload`, in textures: how many of the new setup's loads have
	 * decoded or failed, and how many of those textures the GPU holds. It gives the same speed,
	 * estimate, texel-byte and waiting-texture figures that `createEngine`'s `onProgress` gives. The
	 * upload stage can report after `swapScene` resolves, because textures upload over the frames
	 * that follow. A handler that throws reaches the console, and the swap goes on.
	 */
	onProgress?: (stage: SwapStage, progress?: StartupProgress) => void;
	/**
	 * Cancels the swap until it frees the old scene. An abort before that leaves the old scene
	 * running, and the call rejects with the signal's reason. An abort after the old scene went is
	 * ignored: the new scene finishes, and the call resolves as usual.
	 */
	signal?: AbortSignal;
}

/**
 * The GPU path the engine chose, and what it offers.
 *
 * @category api/engine
 */
export interface EngineCapabilities {
	/** The GPU path the engine draws with. */
	tier: Tier;
	/**
	 * How the device writes the packed small float scene color, where it draws HDR color into it:
	 * `toward-zero` where it truncates, or `nearest`. Null where the format is not drawn into, or
	 * the start-up probe could not tell. The scene shaders dither each write by this answer.
	 */
	sceneColorRounding: 'toward-zero' | 'nearest' | null;
	/** True when the engine runs the threaded build. */
	threaded: boolean;
	/** The optional features of the GPU path: WebGPU features, or the WebGL2 extensions present. */
	features: string[];
	/** The WebGPU limits, or an empty object on WebGL2. */
	limits: Record<string, number | null>;
	/**
	 * True when the scene draws high dynamic range color, which the final pass tone maps into the
	 * canvas. False on the 8-bit path, where each shader tone maps its own output: in WebGPU's
	 * compatibility mode with MSAA, and on WebGL2 devices whose float targets fail the engine's
	 * test. Both paths show the same colors. Edges differ a little with MSAA, because the 8-bit path
	 * averages the samples after the tone mapping. It reports the path that the engine started on:
	 * in compatibility mode, bloom moves the engine to HDR color with FXAA when a sketch turns it on,
	 * and so do High's and Ultra's bounce light and skin blur once they will draw.
	 */
	hdr: boolean;
	/**
	 * True when the canvas shows light brighter than white, on an HDR screen: the page asked for it
	 * with `hdrDisplay`, and the GPU path, the browser and the screen have it.
	 */
	hdrDisplay: boolean;
	/**
	 * True when the scene shaders do their color math at half precision: lighting, tone mapping and
	 * sRGB encoding. On WebGPU it needs the device feature `shader-f16`, and WebGL2 runs that math at
	 * `mediump`. Positions, depth and shadow lookups keep full precision either way.
	 */
	halfPrecision: boolean;
	/**
	 * The most objects and instance rows, counted together, that a scene can draw on this device.
	 * On WebGPU every device draws at least 2,097,152, and a device with larger GPU buffers draws
	 * more, up to 8,388,480. On WebGL2 the number follows the largest texture the device allows:
	 * 2,097,152 at 4,096 pixels, and 1,048,576 at the 2,048 that every WebGL2 device allows. Engine
	 * memory can run out first: see E1109.
	 */
	maxInstances: number;
	/**
	 * The most materials that the engine holds at once: 1,024 on both GPU paths and on every device.
	 * No option changes it. A destroyed material holds its place only while an object, a batch, a
	 * mesh's level or the override material still uses it. A new material past the limit fails with
	 * E1501, and `engine.measure()` reports the places in use as `materials.used`.
	 */
	maxMaterials: number;
	/**
	 * The widest and tallest drawing buffer, in device pixels, that the GPU path draws into: 8,192
	 * on WebGPU, 4,096 in its compatibility mode, and on WebGL2 the smallest of the device's texture,
	 * renderbuffer and viewport limits. A canvas larger than that at the screen's pixel ratio draws
	 * at a lower ratio, which `engine.viewport.pixelRatio` in the sketch reports.
	 */
	maxCanvasSize: number;
	/**
	 * How the GPU path stores depth. WebGPU, and WebGL2 in browsers with `EXT_clip_control`, draw
	 * `reversed` depth, which stays precise far from the camera.
	 */
	depth: DepthMode;
	/**
	 * True when the engine culls buckets on the CPU and draws each one directly. The start-up probe
	 * picks this path only on an Apple GPU in Safari, or in any browser on iPhone and iPad, and only
	 * when it measures direct draws to be clearly faster there. Every other device draws indirectly.
	 * False on WebGL2, which always draws directly.
	 */
	directDraws: boolean;
	/**
	 * Why the engine takes its draw path, such as `not-apple-gpu-in-webkit` where the probe did not
	 * run. A benchmark records it beside its figures.
	 */
	drawPath: DrawPathReason;
	/**
	 * True when a vertex shader may read a texture on this device, as a custom material's vertex
	 * stage reads its own textures. False on Qualcomm Adreno's WebGPU driver, which loses the device
	 * compiling a pipeline whose vertex stage reads a texture in the measured cases.
	 */
	vertexTextures: boolean;
}

/**
 * How the engine runs on this device: its build, its latency mode and its threads.
 *
 * @category api/engine
 */
export interface EngineMode {
	/**
	 * With `threaded`, the sketch and the render step run in workers, helped by job workers. With
	 * `single`, everything runs on the page's thread, for pages without shared memory.
	 */
	build: 'threaded' | 'single';
	/**
	 * The latency mode in use, or `single` for the single-thread build. A page that runs the sketch
	 * and draws steps the sketch right before each draw, which is `low`.
	 */
	latency: LatencyMode | 'single';
	/** The thread that runs the sketch and the engine core. */
	sketchThread: SketchThread;
	/** The thread that owns the canvas and draws. */
	renderThread: 'render-worker' | 'sketch-worker' | 'main';
	/**
	 * The most job workers that share the engine's parallel work. The engine starts none at first,
	 * and starts them as the work grows.
	 */
	jobWorkers: number;
	/** The sketch time in seconds that hold mode holds the sketch at, or null for a live engine. */
	hold: number | null;
	/**
	 * The quality preset that the engine runs now. The calibration moves it while it runs.
	 * `ctx.quality.setPreset` in the sketch changes it later. Once `engine.presetChecked` has
	 * resolved, it holds the preset that the calibration chose.
	 */
	preset: QualityPreset;
	/**
	 * What the calibration measured, or null while it runs, and when none ran or the sketch chose its
	 * own preset first. The engine calibrates the preset when it chose it from the device, at the
	 * game's first run on the device: it measures the frame rate of the scene, goes up one preset at
	 * a time while each holds the target, and down while the device's own preset misses. A later
	 * start of the game in the same browser on the same device takes the stored result instead, and
	 * starts at its preset. `reused` is then true. After play showed lasting headroom, or once the
	 * result is old, a start calibrates again from the stored preset.
	 */
	presetCheck: PresetCheck | null;
	/**
	 * True when this start calibrates its preset, the first time or again after lasting headroom or
	 * age, and false where it measures nothing, as with a stored result that is not due, a preset
	 * that the page, a switch or the player names, hold mode or a replay. It
	 * keeps its value once the calibration ends. A loading screen that gives up on a scene after a
	 * fixed time reads it, because a calibration holds the settled signal until it ends.
	 */
	calibrates: boolean;
	/**
	 * The starts of this sketch before this one that crashed the tab, one after another, as the
	 * engine's note in `localStorage` records them. After one, the engine starts a preset lower, and
	 * after two at `low`.
	 */
	crashedStarts: number;
	/**
	 * Why this start draws with WebGL2 in place of WebGPU, or null. In an earlier start the GPU
	 * refused a shader of the engine on the WebGPU path that the engine chose, and this is that
	 * failure's message. The page remembers it until it goes away. For later visits the engine keeps a
	 * note in `localStorage`, for a week or until the browser or the engine has a new version.
	 */
	webgpuRefusal: string | null;
	/**
	 * The shared memory's maximum in MiB, or null for the single-threaded build, whose memory is not
	 * shared.
	 */
	memoryMaximumMiB: number | null;
	/**
	 * Why the page draws when a worker was meant to, or null when the thread that draws is the one
	 * that the options asked for. `report.worker` holds the probe's answer.
	 */
	renderFallback: RenderFallback | null;
	/**
	 * True when the engine keeps its copy of each texture's texels after their upload, so a map
	 * comes back after the GPU is lost. It is on for a phone and a tablet, and the page's
	 * `keepTextureCopies` option can name either value.
	 */
	keepTextureCopies: boolean;
}

/**
 * How the engine draws now, as `engine.quality` reads it for the page: a plain object that does not
 * change after the read. It holds what the newest frame drew with, so a page or a test can tell why
 * a picture looks as it does. The sketch changes these through `ctx.quality`.
 *
 * @category api/engine
 */
export interface EngineQuality {
	/** The quality preset that the engine runs, as `mode.preset`. */
	readonly preset: QualityPreset;
	/**
	 * The anti-aliasing mode that the frames draw with. It can differ from the mode that the page
	 * asked for: a phone or tablet that would keep MSAA's targets in memory draws FXAA on WebGPU,
	 * and an effect that needs HDR color can move a device that cannot multisample it to FXAA.
	 */
	readonly antialias: 'none' | 'fxaa' | 'msaa';
	/**
	 * False while the anti-aliasing mode may still change for the scene as it stands. In
	 * compatibility mode, the engine measures whether the screen-space bounce light shows before it
	 * trades FXAA for MSAA, and it measures again after the lighting, the scene or the view changed
	 * as a whole. Until that measure answers, edges may still change their look, so a test that
	 * compares frames waits for this.
	 */
	readonly antialiasSettled: boolean;
	/**
	 * Device pixels per CSS pixel of the canvas, after the `maxPixelRatio` setting. Times
	 * `renderScale`, it gives the device pixels per CSS pixel that the scene draws at.
	 */
	readonly pixelRatio: number;
	/** The part of the canvas's width and height that the scene draws at, up to 1. */
	readonly renderScale: number;
	/** True while the lowest quality tier applies. */
	readonly lowestTier: boolean;
}

/**
 * Why the engine draws on the page's thread when its options asked a worker to draw:
 * - `no-answer`: the probe worker, and a second one after it, gave no answer within their time
 *   limits. A stalled GPU call or a very busy machine causes this.
 * - `failed-to-start`: the probe worker's script failed to load or run.
 * - `no-surface`: a worker cannot draw with the GPU path here, as the browser offers no context of
 *   it for an `OffscreenCanvas` in a worker.
 *
 * @category api/engine
 */
export type RenderFallback = WorkerProbeFailure['failure'] | 'no-surface';

/** Why a worker cannot draw, in words, for the warning in development builds. */
function fallbackText(report: CapabilityReport): string {
	return 'failure' in report.worker
		? report.worker.error
		: 'this browser cannot draw with the chosen GPU path in a worker';
}

/** True once an engine on the page has warned that the page draws instead of a worker. */
let warnedFallback = false;

/** True once an engine on the page has warned that a service worker's page lost its isolation. */
let warnedIsolation = false;

/** True once an engine on the page has warned that the build ignores the address's switches. */
let warnedSwitches = false;

/** The words that the loaded shader set lacks on this page, for a production build's check. */
const missingWords = new Set<number>();

/** What the page has warned of already: a missing word, or the shader that must change. */
const missingCauses = new Set<number | string>();

/**
 * Publishes a word that the loaded shader set lacks, and warns: once per word, or once for each
 * shader that takes the joints itself, as each needs a change of its own. A production build's
 * check reads `window.__null3dMissingWords`, which also holds the words in a release.
 */
function publishMissingWord(pipeline: string, word: number, joints: boolean): void {
	if (!missingWords.has(word)) {
		missingWords.add(word);
		(globalThis as { __null3dMissingWords?: number[] }).__null3dMissingWords = [
			...missingWords,
		].sort((a, b) => a - b);
	}
	const cause = joints ? pipeline : word;
	if (missingCauses.has(cause)) return;
	missingCauses.add(cause);
	console.warn(missingVariantWarning(pipeline, word, joints));
}

/** The shader files that did not load on this page, by the pipeline that needed one. */
const unavailableShaders = new Set<string>();

/**
 * Warns about a pipeline or pass whose shader file did not load, once for each cause. The engine
 * draws without it, so the rest of the scene stays.
 */
function publishUnavailableShader(pipeline: string, reason: string): void {
	const key = `${pipeline}\n${reason}`;
	if (unavailableShaders.has(key)) return;
	unavailableShaders.add(key);
	// The file of the debug lines' shader brings an error of its own.
	const error = DEV ? errorOfMessage(reason) : undefined;
	if (error) {
		console.error(error);
		return;
	}
	console.warn(
		`null3D: ${pipeline} needs a shader file that did not load, so the engine draws without it: ${reason}`,
	);
}

/** Starts a new engine's record of missing words, and publishes an empty list for its check. */
export function resetMissingWords(): void {
	missingWords.clear();
	missingCauses.clear();
	unavailableShaders.clear();
	(globalThis as { __null3dMissingWords?: number[] }).__null3dMissingWords = [];
}

/**
 * The page's video calls. The video support's code loads at the first call, and the calls that come
 * before it lands run in their order once it does.
 */
interface PageVideoCalls {
	register(video: HTMLVideoElement, options: VideoOptions): () => void;
	follow(name: string, follow: boolean): void;
	dispose(): void;
}

/**
 * A running engine, as `createEngine` returns it.
 *
 * @category api/engine
 */
export interface Engine {
	/** The GPU path the engine chose, and what it offers. */
	readonly capabilities: EngineCapabilities;
	/** The full capability report, as plain JSON. */
	readonly report: CapabilityReport;
	/** How the engine runs on this device. */
	readonly mode: EngineMode;
	/**
	 * How the engine draws now: the preset, the anti-aliasing mode, the canvas's pixel ratio, the
	 * render scale and whether the lowest quality tier applies. Each read gives a new snapshot, so a
	 * page that shows the values reads them again.
	 */
	readonly quality: EngineQuality;
	/**
	 * Resolves once the GPU has finished the first frame after the setup, so it is on screen: the
	 * moment to remove a loading screen. Where the browser's pipeline builds stall the frames, the
	 * first frame also waits for the work that the sketch marked with `settleAfter(work,
	 * { beforeFirstFrame: true })` and the builds that it starts, for 45 seconds at most. It rejects
	 * when the engine stops drawing first, with the
	 * failure that ended its frames, such as E1404 when the thread that draws fails at its first
	 * frame. A destroy before the first frame rejects it with E1420. A page that never waits for it
	 * gets no unhandled rejection.
	 */
	readonly firstFrame: Promise<void>;
	/**
	 * Resolves once every texture of the scene holds its full mip chain on the GPU, so a
	 * progressive first map has swapped for the full chain and every material draws with every
	 * level it holds. A scene without progressive textures reaches it with the last upload. It
	 * resolves no later than the frame after the last full chain uploads. With upload-only frames,
	 * which run by default, this can be just before the first frame; with `?load-frames=off`, or a
	 * frame that must draw, a large compressed texture can still upload over the frames that
	 * follow. A start with no texture resolves with the first frame. It rejects when the engine
	 * stops drawing first, with the failure that ended its frames. It also rejects with E1109 when
	 * a texture waits to upload while every frame fails for engine memory for 10 seconds: the
	 * engine keeps running, and the uploads finish when memory frees. Await it together with
	 * `firstFrame` before a page reports the scene fully detailed. It covers every texture load
	 * that the setup calls, in every residency group, whether the setup awaits it or not, so it
	 * waits for the later groups too. A load that starts after the setup counts if it starts
	 * before the promise resolves; a later one does not reopen it. It describes the start: a scene
	 * that `swapScene` brings in waits in its sketch, with `ctx.engine.resident(group, { full:
	 * true })`.
	 */
	readonly texturesResident: Promise<void>;
	/**
	 * Resolves once the scene is built after its first frame: the moment to remove a loading screen
	 * when a calibration may still run. It waits for the first frame, for every texture of every
	 * residency group to hold its full chain on the GPU, for every load to end, for every pipeline to
	 * finish building, and for the work that the sketch names with `ctx.engine.settleAfter`, such as
	 * plants that it grows or a later group that it loads after the first frame. All of that must
	 * hold for a short quiet time, so a scene whose next load starts just as one ends does not
	 * settle between them. It does not wait for a calibration to end. A held frame is built with
	 * the first frame, and a replay with its last frame. The canvas then takes the
	 * `data-null3d-scene-built` readiness mark. It resolves once per start: a load after it, or a
	 * scene that `swapScene` brings in, does not reopen it. If a calibration later moves the
	 * preset, pipelines or the render scale can change after it resolves, so a page that waits for
	 * final picture waits for `settled`. It rejects for the same failures as `settled`: when the
	 * engine stops drawing first, with E1448 when work that the sketch named fails, and with E1109
	 * when a texture waits to upload while every frame fails for engine memory. It does not wait for
	 * a calibration to reject.
	 */
	readonly sceneBuilt: Promise<void>;
	/**
	 * Resolves once the scene has finished loading after its first frame: the moment to remove a
	 * loading screen that covers the whole load. It waits for the first frame, for every texture of
	 * every residency group to hold its full chain on the GPU, for every load to end, for every
	 * pipeline to finish building, for a calibration to end, and for the work that the sketch
	 * names with `ctx.engine.settleAfter`, such as plants that it grows or a later group that it
	 * loads after the first frame. All of that must hold for a short quiet time, so a scene whose
	 * next load starts just as one ends does not settle between them. A held frame settles
	 * with the first frame, and a replay with its last frame. The canvas then takes the
	 * `data-null3d-settled` readiness mark. It does not wait for the levels of a model that load
	 * as the camera comes close, which may never load, or for a still camera's frames to blend. It resolves once per start: a load after it, or a
	 * scene that `swapScene` brings in, does not reopen it. It rejects as `texturesResident` does:
	 * when the engine stops drawing first, and with E1109 when a texture waits to upload while
	 * every frame fails for engine memory. It also rejects with E1448 when work that the sketch
	 * named with `ctx.engine.settleAfter` before the scene settled fails, such as a file that does
	 * not load. The scene then misses a part, and the engine keeps drawing. A page that awaits it
	 * must catch the rejection. While a calibration measures, those two failures reject it when that
	 * ends. Thus, a loading screen that leaves at the rejection does not show a preset change. A
	 * calibration that still waits for the scene to settle stops at the
	 * failure, with no result, and the rejection comes at once.
	 */
	readonly settled: Promise<void>;
	/**
	 * Resolves the first time that every texture of a residency group holds its first map on the
	 * GPU: no load that names the group runs, and none of its textures waits to upload its first
	 * map. A progressive texture's hidden full chain does not hold the wait. `group` defaults to
	 * `'first-view'`, the group of every load that names none, which the first frame and its
	 * upload-only frames wait for. With `{ full: true }`, it waits instead for every full chain of
	 * the group: no texture of it still draws a reduced first map. A later group's downloads start
	 * behind the first view's, and its textures upload after the first view's, over frames that
	 * draw. The promise covers every load of the group that the setup calls, awaited or not. A
	 * group that no load has named yet waits until a load names it and its textures arrive, so a
	 * group whose loads start after the first frame resolves too. A development build warns of a
	 * wait whose group no load has named for 30 seconds of the scene's time, counted from the first
	 * frame or from the wait when it comes later, since a misspelled name would wait for ever. Each
	 * group resolves once for each kind of wait, and a load of the group after that does not reopen
	 * it: the sketch's `ctx.engine.resident(group)` waits for such loads. It describes the start,
	 * as `texturesResident` does. It rejects as `texturesResident` does: when the engine stops
	 * drawing first, and with E1109 when a texture waits to upload while every frame fails for
	 * engine memory. Throws E1226 for a name that is not a non-empty string, and in a development
	 * build E1213 for an option that it does not take.
	 */
	resident(group?: string, options?: ResidentOptions): Promise<void>;
	/**
	 * Resolves once the calibration has ended, so `mode.preset` holds the preset that it chose and
	 * `mode.presetCheck` what it measured. It has resolved when `createEngine` resolves where no
	 * calibration runs: for a preset that the page names, a stored result, the player's pick, hold
	 * mode and a replay. A calibration of a scene that the setup loads itself ends before
	 * `createEngine` resolves too. When the engine stops drawing first, it resolves then, and
	 * `mode.presetCheck` stays null. A setup that names later work with `engine.settleAfter` has its
	 * calibration after that work, so this promise waits for it, as `settled` does. When such work
	 * fails, no calibration runs, and it resolves then. A texture stall, or named work that fails,
	 * also ends a calibration that still waits for the scene to settle: it resolves then, and
	 * `mode.presetCheck` stays null. It never resolves for a scene that never settles.
	 */
	readonly presetChecked: Promise<void>;
	/** The HTML elements that follow the labels the sketch tracks with `ui.trackLabel`. */
	readonly labels: EngineLabels;
	/**
	 * Shows a video element on the page as a texture in the sketch, which makes it with
	 * `textures.fromVideo(name)`. The page sends the image of each frame that the video presents,
	 * as an `ImageBitmap` of the size that the options allow, and the sketch uploads it in its
	 * turn, within the frame's upload budget. The sketch asks for the frames when its texture
	 * follows the video, so a video that no texture shows sends none, and a paused video presents
	 * no frame, so it costs nothing. Returns a function that stops the frames, which the video's
	 * texture then keeps the last frame of. Throws E1213 for a name that another video holds, or
	 * an option out of range.
	 */
	registerVideo(video: HTMLVideoElement, options: VideoOptions): () => void;
	/** Sends a message to the sketch, which receives it through `ctx.page.onMessage`. */
	postToSketch(name: string, data?: unknown, transfer?: Transferable[]): void;
	/**
	 * Receives the messages the sketch sends with `ctx.page.post`. When no handler listened from the
	 * start, the first handler also receives the messages sent before it was registered. Returns a
	 * function that removes the handler.
	 */
	onSketchMessage(handler: (name: string, data: unknown) => void): () => void;
	/**
	 * Receives a failure after the engine started: the browser took the GPU away and the engine could
	 * not carry on with a new device (E1302, whose `error.gpu` says whether the scene is too heavy for
	 * the GPU), an engine thread failed (E1404), or a worker's script,
	 * or the core that it runs, came from another engine build (E1438). A custom shader's builds that
	 * a pipeline needs and that did not download fail the thread that draws with E1424. After E1404,
	 * E1424 or E1438 the engine draws no new frames: destroy it and start a new one. A page may start
	 * again once after E1404, whose cause can pass; E1438 and E1424 stay until the engine's caches
	 * are purged and the page reloads, so a retry meets them again. On WebGPU, the GPU can also run
	 * out of memory (E1304) or reject the engine's work (E1305). On either GPU path, its driver can
	 * refuse to build a pipeline that draws objects of the scene twice (E1307). After these three
	 * the engine draws on without the objects that failed. The engine reports each failure once. A
	 * failure that no handler listened for when the engine reported it reaches the first handler
	 * that listens, so a failure that the app could not hear yet still arrives, and the engine also
	 * logs it to the console. A failure that ends the frames reaches these handlers before
	 * `onStop`'s. Returns a function that removes the handler.
	 */
	onFailure(handler: (error: EngineError) => void): () => void;
	/**
	 * Calls `handler` once, when the engine stops drawing for good: as `destroy()` begins, or at a
	 * failure after which it draws no new frames (E1302, E1404, E1424 or E1438). At such a failure,
	 * the `onFailure` handlers hear it first. A handler added after that runs at once. A handler that
	 * throws reaches the console, and the other handlers and the stop go on. Use it to end the page's
	 * own work for the engine, such as a frame loop that sends the sketch messages. Returns a
	 * function that removes the handler.
	 */
	onStop(handler: () => void): () => void;
	/**
	 * Calls `handler` with `'lost'` as soon as the engine learns that the GPU went away, as after a
	 * driver reset, and with `'ready'` once the GPU has finished the first frame after it. Between
	 * the two the canvas shows nothing new, which can take many seconds on a phone, so show a panel
	 * of the page's own there. The sketch's `onUpdate` waits with the frames, and the first step
	 * after the wait counts a quarter of a second at most. `'ready'` never comes when the GPU is
	 * gone for good: `onFailure` then hears E1302, and `onStop`'s handlers run. A handler added
	 * while the GPU is away hears `'lost'` soon after this call. A handler that throws reaches the
	 * console, and the engine goes on. Hold mode, a page that the browser keeps in its back/forward
	 * cache, and `destroy()` call no handler. `ctx.engine.onGpuChange` is the same for the sketch.
	 * Returns a function that removes the handler.
	 */
	onGpuChange(handler: (state: GpuState) => void): () => void;
	/**
	 * Receives each distinct error that the sketch's own code, or a core call in a frame, threw
	 * while the engine runs. The engine keeps drawing, so this error alone does not stop it: a frame
	 * whose update failed is counted in `measure().updateErrors` and left out of
	 * `measure().updatedFps`. A frame's failure that comes back after 30 frames in a row recorded
	 * arrives again. It also receives the failure of work that the sketch named with
	 * `ctx.engine.settleAfter`. The handler receives the errors reported after it was added. Returns
	 * a function that removes the handler. Without a handler, the error also reaches the console. A
	 * handler that throws reaches the console, and the other handlers and the engine go on.
	 */
	onSketchError(handler: (error: Error) => void): () => void;
	/**
	 * Raises the fixed limits of the quality presets from the next frame on, as the `raiseLimits`
	 * option does at the start. The limits given here replace all that the page raised before, so a
	 * call without them takes each limit back to the preset's own. Only the page can call it: a
	 * sketch asks for it with a message of its own. Throws E1213 for a name that is no limit, or a
	 * value that the limit does not take.
	 */
	raiseLimits(limits?: RaisedLimits): void;
	/**
	 * Pauses or resumes the sketch's frames. A pause also stops input: the sketch sees every key and
	 * button that was down come up, and input that comes during the pause never reaches it.
	 */
	setPaused(paused: boolean): void;
	/**
	 * Takes the canvas off the page and pauses the engine. The engine keeps its threads, its GPU
	 * resources and the scene, and stops reading input. Use it when a single-page app leaves the
	 * view that shows the canvas, and `attach` when the view comes back.
	 */
	detach(): void;
	/**
	 * Puts the canvas at the end of `container` and resumes the engine where it stopped, unless
	 * `setPaused(true)` paused it.
	 */
	attach(container: Element): void;
	/**
	 * Measures the running engine for a number of seconds, then returns CPU time per frame by thread
	 * and phase, GPU time, frame intervals, uploads, draw calls, memory and load time. The first call
	 * downloads the code that turns the frame records into these figures. `slowMs` adds the frames
	 * whose interval broke that many milliseconds, each with the frame's own GPU parts.
	 */
	measure(seconds: number, options?: MeasureOptions): Promise<FrameMetrics>;
	/**
	 * Runs an inspection call against the live scene, for the in-page inspector and the MCP server:
	 * `objects`, `object`, `setObject`, `setMaterial`, `stats`, `errors`, `graph`, `setQuality`,
	 * `highlight` and `info`, with the arguments that [Debugging](../../guides/debugging.md#the-in-page-inspector)
	 * lists. The call runs between frames, in the thread that runs the sketch, and its value is
	 * JSON-safe. The page answers `capture` itself, with `{ png, bytes }`: the PNG image of the next
	 * frame as base64 text, and its size in bytes. The method exists only in a development build, which is the build that carries the channel; a
	 * release build leaves it out, so code that uses it must check for it first.
	 */
	inspect?(call: string, args?: unknown): Promise<unknown>;
	/**
	 * Shows an overlay of figures over a right-hand corner of the canvas, or hides it with
	 * `false`: the GPU path, the frame rates, CPU time per frame of each thread, GPU time, draw
	 * calls, triangles and objects drawn, memory, and the page thread's long tasks and input delay.
	 * Its header is a button with the frame rate, which shows and hides the other figures. Options
	 * pick whether the overlay starts collapsed to its header, and its corner: the top right by
	 * default, or the bottom right. A call on a shown overlay changes the options it names. The page draws the overlay and updates it a few times a second, and its
	 * code downloads at the first call. While the other figures show, the engine times one frame in
	 * eleven on the GPU and reads back the counts of the objects that the GPU culls, which costs a
	 * little GPU time. The sketch's `debug.stats` shows and hides the same overlay, and the last
	 * call wins.
	 */
	stats(show?: boolean | StatsOverlayOptions): void;
	/**
	 * Resolves with an image of the next frame that the engine draws, as a PNG file. The thread
	 * that draws reads the frame back and encodes it, so the page's thread does no work for it when
	 * a worker draws. In hold mode it is an image of the held frame, whose pixels the page keeps, so
	 * the GPU draws nothing for it. While the engine is paused, the image shows the frame on the
	 * canvas. A hidden page draws no frames, so its image comes once the page shows again. When no
	 * new frame comes within a second or two, as after a sketch error, the image shows the frame
	 * drawn last. Fails with E1414 once the engine has stopped, when the thread that draws gives no
	 * answer within the engine's wait, or when that thread could not read the frame back, with the
	 * cause that the GPU gave, such as a lost device or too little memory. It fails the same way
	 * while every frame stops before it draws, as while engine memory stays full.
	 */
	capture(): Promise<Blob>;
	/**
	 * Resolves with the pixels of the next frame that the engine draws, as RGBA8 rows, top row
	 * first, for tests. The thread that draws waits until its frame loop has taken a new frame, then
	 * draws that frame again offscreen and reads it back, so captures back to back give newer frames
	 * even where each readback holds that thread up. `frame` is the sketch frame that the capture
	 * drew: a capture that follows a scene change can hold the frame recorded before it, and a test
	 * that measures frames aligns them by this number. In hold mode, and while the engine is paused,
	 * it returns the frame on the canvas. A hidden page draws no frames, so its pixels come once the
	 * page shows again. When no new frame comes within a second or two, as after a
	 * sketch error, it returns the frame drawn last. It fails when the engine stops, also during the
	 * wait, and when the thread that draws gives no answer within the engine's wait, rather than
	 * waiting with no end. While every frame stops before it draws, as with E1109 while engine memory
	 * stays full, it fails with that error.
	 */
	captureFrame(): Promise<{ width: number; height: number; pixels: Uint8Array; frame: number }>;
	/**
	 * Resolves with the recording of the session so far, or undefined when the page does not record
	 * one. In a development build, a page records with the `?record` switch, which also puts a save
	 * button on the page. The file holds each frame's step and the input that the sketch read in it,
	 * from the session's first frame, so a `?replay` of it draws the same frames. Its format is the
	 * engine's own; save it to a file and open `?replay=<file>` to run it. Recording seeds the
	 * sketch thread's random numbers, so a recorded session draws the same frames when it replays.
	 */
	saveRecording(): Promise<Uint8Array | undefined>;
	/**
	 * Acts out a loss of the GPU, as a driver reset causes. The engine starts a new GPU device and
	 * draws the whole scene again, as it does after a real loss. Use it to test how your page
	 * handles one.
	 */
	simulateGpuLoss(): void;
	/**
	 * Locks the pointer to the canvas, for first-person controls and games that turn with the mouse.
	 * The browser hides the pointer, and the sketch's `input.pointer.dx` and `dy` give the mouse's
	 * movement, with no edge to stop it. Call it in a click or key handler: browsers lock the pointer
	 * only right after the user acts. Resolves once the lock begins. Fails with E1425 when the browser
	 * refuses it, and with E1426 on an engine started with `input: false`, which reads no movement.
	 * The user ends the lock with Esc, and the page with `document.exitPointerLock()`. Stopping the
	 * engine ends a lock that it took or that its input read.
	 */
	requestPointerLock(options?: PointerLockOptions): Promise<void>;
	/**
	 * Replaces the scene in place, without starting the engine again: the engine's workers, its
	 * WebAssembly core, its GPU device, its texture decoder, its canvas and the pipelines that the
	 * new scene's shaders share stay as they are. The old sketch's `onDestroy` runs, its scene's
	 * objects, geometry, materials, textures, render targets, shadow casters and models are freed,
	 * and then the new sketch's setup builds its scene over the same engine. A setup's materials,
	 * meshes, textures and loaded resources belong to that setup: the swap frees every one that an
	 * earlier setup made, so the new setup makes its own, even when the same sketch module ran
	 * before. `swapScene` resolves once the new scene's first frame has drawn with every pipeline
	 * that it needs.
	 *
	 * The old scene stays if the new sketch's module does not load, or if `signal` aborts before
	 * the swap frees it. A setup that throws leaves no scene: the engine draws an empty scene, and
	 * the call rejects with the setup's engine error, or with E1405 whose message holds any other
	 * error. The old sketch's code is not unloaded: its module-level timers and listeners end only
	 * if its `onDestroy` ends them, and a custom shader's module stays on the drawing thread, so a
	 * page that swaps through many sketches with custom shaders pays a
	 * little memory for each. A page that must unload a sketch's code, or change the engine's
	 * options such as the preset, the canvas, the antialias or the memory, destroys the engine and
	 * starts a new one instead.
	 *
	 * The call runs swaps one at a time: a second call waits for the first. It fails with E1427
	 * while the engine is paused, while the calibration measures the scene, in hold mode, a replay
	 * or a recording, or if a swap already runs. Texture progress can arrive after the call
	 * resolves. The returned promise rejects if the engine stops during the swap.
	 */
	swapScene(options: SceneSwapOptions): Promise<void>;
	/**
	 * Stops the engine and its workers. The engine cannot start again. The sketch's `onDestroy` runs
	 * first, and later calls from the sketch's code fail with E1420. The thread that draws destroys
	 * the engine's GPU textures and buffers and its GPU device, so the GPU's memory comes back at
	 * once. It also leaves the canvas blank, at its size, because Safari keeps the GPU memory of a
	 * canvas's last frame until the canvas shows another. The promise resolves once every worker has
	 * stopped. Wait for it before you start another engine on the same page: an iPad has room for
	 * only a few engines' memory. A new engine can start on the same canvas, with the same thread
	 * options; `createEngine` waits for this stop.
	 *
	 * The page keeps the memory that the engine's threads shared for about 30 seconds, and the next
	 * engine with the same memory maximum takes it. A page that destroys and creates the engine
	 * again, as React's strict mode, a route change or a hot reload does, then asks the browser for
	 * no new memory. Safari can refuse new memory for some seconds after a page drops some. The page
	 * keeps at most 2 memories, and the RAM that they hold stays taken until a new engine takes one
	 * or their time ends. `{ release: true }` lets the browser free them at once: use it when the
	 * page will not start the engine again soon.
	 */
	destroy(options?: { release?: boolean }): Promise<void>;
}

/** The global where the `?bench` switch publishes the running engine. */
const BENCH_GLOBAL = '__null3dEngine';
/** The global where a development build publishes its inspection bridge, for the MCP server. */
const INSPECTOR_GLOBAL = '__null3dInspector';
/** The GPU the engine asks for on a device with two: the faster one. */
const DEFAULT_POWER_PREFERENCE: PowerPreference = 'high-performance';
/** How often the page reads the frame records while it measures. */
const DRAIN_INTERVAL_MS = 250;
/**
 * The failures after which the engine draws no new frames, as `onFailure`'s docs say: a GPU that
 * did not come back, a failed engine thread, builds that a pipeline needed and did not get, and
 * two engine builds that met. `onStop`'s handlers hear each of them.
 */
const FAILURES_THAT_END_DRAWING: ReadonlySet<string> = new Set([
	'E1302',
	'E1309',
	'E1404',
	'E1424',
	'E1438',
]);
/** How many sketch messages the page keeps while no handler listens. */
const MAX_EARLY_MESSAGES = 256;
/**
 * The longest that a request may wait for a worker's answer, in milliseconds. The slowest answer is
 * a capture: the thread that draws waits for a frame's pipelines for up to `BUILD_WAIT_LIMIT_MS`
 * before it draws, reads the frame back and encodes it. On a software renderer that work costs
 * minutes, and the forest demo's held frame takes more than a minute on CI's SwiftShader, so this
 * figure sits well above the slowest frame that was measured. The heaviest pictures now set their
 * own limit of twenty minutes: CI's Linux Firefox took 651 s to reach its held frame of Creek in
 * run 52129157875 and missed the old ten-minute reply limit. This figure takes the same twenty
 * minutes: a thread that stops taking messages then fails the request with a named error instead
 * of leaving the page to wait with no end.
 */
export const WORKER_REPLY_LIMIT_MS = 1_200_000;

/**
 * How long an inspection call waits for the sketch worker's answer. A call runs between frames, but
 * a quality change waits for the pipelines that it needs, so this is longer than a frame and far
 * shorter than the limit that a start or a capture gets.
 */
const INSPECT_REPLY_LIMIT_MS = 30_000;

interface TierChoice {
	tier: Tier;
	forceCompat: boolean;
}

/** The GPU paths whose shaders this build ships, or null for both, as the plugin's build wrote it. */
const SHIPPED_PATHS: ReadonlySet<GpuPath> | null =
	SHIPPED_GPU_PATHS === null ? null : new Set(SHIPPED_GPU_PATHS);

/** True when this build holds the shaders of `path`. */
export function shipsPath(path: GpuPath): boolean {
	return SHIPPED_PATHS === null || SHIPPED_PATHS.has(path);
}

/** The path that a page's GPU switch draws with, or undefined for the engine's own choice. */
function pathOfSwitch(wanted: GpuSwitch): GpuPath | undefined {
	return wanted === 'auto' ? undefined : pathOfTier(wanted === 'webgl2' ? 'webgl2' : 'webgpu');
}

/**
 * Picks the GPU tier from feature tests, never from browser or GPU names. A path whose shaders this
 * build does not ship counts as unavailable, whether or not the browser offers it.
 */
export function chooseTier(
	report: CapabilityReport,
	wanted: GpuSwitch,
	inWorker: boolean,
	ships: (path: GpuPath) => boolean = shipsPath,
): TierChoice | null {
	const worker = 'failure' in report.worker ? undefined : report.worker;
	const webgpu =
		ships('webgpu') &&
		report.webgpu.compatibilityAdapter &&
		(!inWorker || worker?.offscreenWebGPU === true);
	const webgl2 =
		ships('webgl2') && (inWorker ? worker?.offscreenWebGL2 === true : report.webgl2.available);
	if (wanted === 'webgl2') return webgl2 ? { tier: 'webgl2', forceCompat: false } : null;
	if (wanted === 'compat') return webgpu ? { tier: 'webgpu-compat', forceCompat: true } : null;
	if (wanted === 'webgpu')
		return webgpu && report.webgpu.coreFeaturesAndLimits
			? { tier: 'webgpu', forceCompat: false }
			: null;
	if (webgpu)
		return {
			tier: report.webgpu.coreFeaturesAndLimits ? 'webgpu' : 'webgpu-compat',
			forceCompat: false,
		};
	return webgl2 ? { tier: 'webgl2', forceCompat: false } : null;
}

/** The name of a GPU path, as the error messages carry it. */
function pathName(path: GpuPath): string {
	return path === 'webgl2' ? 'WebGL2' : 'WebGPU';
}

/** The GPU paths that this build ships, as the error messages carry them. */
function shippedNames(ships: (path: GpuPath) => boolean): string {
	if (ships('webgpu') && ships('webgl2')) return 'WebGPU and WebGL2';
	return ships('webgpu') ? 'WebGPU' : 'WebGL2';
}

/**
 * The error for a start that found no usable GPU tier. When the build holds the shaders of one path
 * and this start would draw with the other, it names the build's choice (E1308), because no browser
 * or setting can fix that page. Otherwise the browser offers no path the engine can draw with, or
 * none that the page asked for (E1301).
 */
export function noTierError(
	report: CapabilityReport,
	requested: GpuSwitch,
	inWorker: boolean,
	ships: (path: GpuPath) => boolean = shipsPath,
): EngineError {
	const named = pathOfSwitch(requested);
	if (named !== undefined && !ships(named))
		return new EngineError(
			'E1308',
			`this build ships only the ${shippedNames(ships)} shaders, and ?gpu=${requested} asks for ${pathName(named)}. Build the project with both GPU paths, or remove the switch.`,
		);
	if (named !== undefined)
		return new EngineError('E1301', `no usable GPU path for ?gpu=${requested} in this browser.`);
	const worker = 'failure' in report.worker ? undefined : report.worker;
	const offered: GpuPath | undefined = report.webgpu.compatibilityAdapter
		? 'webgpu'
		: (inWorker ? worker?.offscreenWebGL2 === true : report.webgl2.available)
			? 'webgl2'
			: undefined;
	if (offered !== undefined && !ships(offered))
		return new EngineError(
			'E1308',
			`this build ships only the ${shippedNames(ships)} shaders, and this device would draw with ${pathName(offered)}. The Vite plugin's shaders.gpuPaths option left ${pathName(offered)} out. Build the project with both GPU paths, or run the page in a browser that offers ${pathName(ships('webgpu') ? 'webgpu' : 'webgl2')}.`,
		);
	return new EngineError('E1301', `no usable GPU path for ?gpu=${requested} in this browser.`);
}

type Pending = {
	/** The id of a capture, which its answer repeats, or undefined for the start. */
	id?: number;
	resolve: (reply: WorkerReply) => void;
	reject: (error: Error) => void;
};

/**
 * The id of the page's newest capture. A worker that keeps its canvas serves one engine after
 * another, so the ids go on over every engine of the page.
 */
let captureId = 0;

/**
 * True while this page is hidden. A hidden page draws no frames, so a capture's answer comes once
 * the page shows again, however long that takes, and the answer's limit counts only the time the
 * page shows.
 */
function pageHidden(): boolean {
	return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * The error of a worker that failed to start. An engine error keeps its code and message; any
 * other failure becomes E1405.
 */
export function startError(role: string, message: string): EngineError {
	return (
		errorOfMessage(message) ??
		new EngineError('E1405', `the ${role} worker did not start: ${message}.`)
	);
}

/**
 * The error of an engine thread, or of the drawing on the page, that failed after the start,
 * where `what` names it. An engine error keeps its code and message, such as E1424 for a custom
 * material's builds that did not download; any other failure becomes E1404.
 */
export function failureError(what: string, message: string): EngineError {
	return errorOfMessage(message) ?? new EngineError('E1404', `${what} failed: ${message}.`);
}

type RunnerModule = typeof import('../sketch/runner');

/** The engine that runs its sketch on this page, where the page's copy of the core serves it. */
let pageSketch: Holder | undefined;

/**
 * Starts loading the sketch runner and the scene API, which the page needs only when it runs the
 * sketch itself. The bundler puts them in a file of their own.
 */
function loadRunnerModule(): Promise<RunnerModule> {
	return awaitLater(import('../sketch/runner'));
}

/** Loads the frame figures that a measurement reads, in a file of their own. */
function loadFrameStats(): Promise<typeof import('./frame-stats')> {
	return import('./frame-stats');
}

/** What the page does with the replies of a worker that answer no request. */
interface WorkerEvents {
	/** A message that the sketch sent with `ctx.page.post`. */
	sketchMessage(name: string, data: unknown): void;
	/** An error that the sketch's own code threw in a frame. The engine keeps drawing. */
	sketchError(error: Error): void;
	/** The error that stops the frames now, each time that it changes. */
	frameStopped?(message: string): void;
	/**
	 * A failure of a thread. It ends a start that is still under way, unless `endsStart` is false:
	 * the engine then runs on without the thread. It ends hold mode's read-back of its frame too,
	 * unless `endsHold` is false: the frames never needed the thread, such as a job worker that did
	 * not start.
	 */
	failure(error: EngineError, endsStart?: boolean, endsHold?: boolean): void;
	/** The GPU went away for good from `thread`, which stopped drawing. */
	gpuLost(thread: string, reason: string, facts: LossFacts): void;
	/** The GPU went away from the worker that draws, or the first frame after that is drawn. */
	gpuChange(state: GpuState): void;
	/** The GPU refused a shader of the engine, and the thread draws on. `failure` hears it too. */
	shaderRefused?(error: EngineError): void;
	/** The quality preset and settings after a change, and the calibration's result. */
	quality(update: QualityUpdate): void;
	/** The sketch asked to show or hide the stats overlay, or to change its options. */
	stats(show: StatsRequest): void;
	/**
	 * Reads a pixel of the next frame that the thread that draws reads back, for the development
	 * build's pixel probe, or rejects with why it could not.
	 */
	probePixel?: (x: number, y: number) => Promise<[number, number, number, number]>;
	/** The table and slot in the label tables of a label's id, or a slot of -1 once it has none. */
	labelSlot: LabelSlotSender;
	/** The sketch thread asked for this many job workers, as its parallel work grew. */
	jobsWanted(count: number): void;
	/**
	 * The sketch thread asked for a port to the glTF worker that parses its models. The page starts
	 * that worker and ends it, so it belongs to a thread that outlives the engine.
	 */
	gltfWorker?(): void;
	/**
	 * The sketch thread asked for a port to the panorama worker that reads its HDR files and images
	 * of pixels. The page starts that worker and ends it, so it belongs to a thread that outlives
	 * the engine.
	 */
	panoramaWorker?(): void;
	/**
	 * The sketch thread asked for a port to the task worker that runs its tasks where no job worker
	 * takes them. The page starts that worker and ends it, so it belongs to a thread that outlives
	 * the engine.
	 */
	taskWorker?(): void;
	/** A worker's script did not load, so the engine started a second copy from the same address. */
	workerRestart?(role: string, script: string): void;
	/** What a timed script's steps gave, after the sketch thread performed them in a hold. */
	holdScript?(result: HoldScriptResult | undefined): void;
	/** The recording of the session so far, which the page saves as a file. */
	recording?(bytes: Uint8Array): void;
	/** How many of a residency group's texture loads have decoded, or reached the GPU. */
	assetProgress?(
		phase: 'decode' | 'upload',
		done: number,
		total: number,
		figures: TextureProgressFigures | undefined,
		group: string,
	): void;
	/** Every texture of one residency group holds its texels on the GPU. */
	resident?(group: string): void;
	/** A load or a texture first named a residency group, with the id that it took. */
	groupNamed?(group: string, id: number): void;
	/** The groups whose loads run, with bit `n` for group `n`. */
	groupLoads?(loading: number): void;
	/** Every texture of one residency group holds its full chain on the GPU. */
	residentFull?(group: string): void;
	/** Every texture of the setup holds its texels on the GPU, so the scene's materials are complete. */
	texturesResident?(): void;
	/** The scene is built: its loads, uploads, pipelines and the sketch's named work have ended. */
	built?(): void;
	/** The scene settled: its loads, uploads, pipelines and the sketch's named work have ended. */
	settled?(): void;
	/**
	 * Work that the sketch named failed before the scene settled, so the scene misses a part. The
	 * engine keeps running, and the page fails its built signal at once.
	 */
	workFailed?(detail: string): void;
	/** The settled signal fails, with the first failure of the scene's settling that came before. */
	settledFailed?(): void;
	/**
	 * How far the calibration of a first run is, in ms, and the preset that it tests. `waits` marks
	 * one that waits for the scene to settle, and tests nothing yet.
	 */
	calibrating?(done: number, total: number, preset: QualityPreset, waits?: boolean): void;
	/**
	 * A texture stayed waiting to upload while every frame failed for engine memory. The engine keeps
	 * running, so the page fails its textures-ready, residency group and built signals at once, and
	 * reports the error without stopping.
	 */
	textureStall?(error: EngineError): void;
	/** In a development build, the sketch's module has loaded and its setup begins. */
	setupStarted?(): void;
	/** A scene swap reached a stage: loading its module, freeing the old scene, or its first frame. */
	swapStage?(id: number, stage: 'prepare' | SceneSwapStage): void;
	/** A scene swap finished, with the new scene's first frame drawn. */
	swapDone?(id: number): void;
	/** A scene swap failed, for the message's reason and its engine code. */
	swapError?(id: number, message: string, code?: ErrorCode): void;
	/** A scene swap was cancelled before it freed the old scene, which then stays. */
	swapCancelled?(id: number): void;
	/** What a replay gave, after the sketch thread ran the recording's frames. */
	replay?(result: ReplayResult): void;
	/** The pipeline list of the pipelines that the first frame built, which the page stores. */
	pipelineList?(list: PipelineList): void;
}

/**
 * The error of a GPU that ran out of memory (E1304), rejected a command (E1305), or whose driver
 * could not build a pipeline of the scene's objects (E1307), on `thread`, such as "the render
 * worker". `message` names the pipeline for E1307.
 */
export function gpuFailure(thread: string, kind: GpuErrorKind, message: string): EngineError {
	switch (kind) {
		case 'memory':
			return new EngineError('E1304', `${thread}'s GPU ran out of memory: ${message}.`);
		case 'rejected':
			return new EngineError('E1305', `${thread}'s GPU rejected a command: ${message}.`);
		case 'pipeline':
		case 'shader':
			return new EngineError(
				'E1307',
				`${thread}'s GPU driver could not build the pipeline of ${message}.`,
			);
	}
}

/** Hands a GPU failure that `thread` draws on after to the page's handlers. */
function gpuError(
	events: Pick<WorkerEvents, 'failure' | 'shaderRefused'>,
	thread: string,
	kind: GpuErrorKind,
	message: string,
): void {
	const error = gpuFailure(thread, kind, message);
	if (kind === 'shader') events.shaderRefused?.(error);
	events.failure(error, false);
}

/**
 * A worker whose replies are routed: events to the page's handlers, answers to their requests.
 * A failure that a started worker reports, or that ends it, reaches the page as E1404, or with its
 * own code when it is an engine error. A ready reply whose script or core is another build, or one
 * that reports no script version, fails the request that waits for it with E1438.
 */
export class EngineWorker {
	private readonly waiting: Pending[] = [];
	/**
	 * The inspection calls that wait for their answers, by their id. A production build never makes
	 * one, so the map is made at the first call.
	 */
	private inspectWaiters:
		| Map<
				number,
				{
					resolve: (value: unknown) => void;
					reject: (error: Error) => void;
					timer: ReturnType<typeof setTimeout>;
				}
		  >
		| undefined;
	private nextInspect = 1;
	private readyPromise: Promise<WorkerReply>;
	private readonly stoppedPromise: Promise<void>;
	/**
	 * Settles once the worker's thread has ended or will never speak: its error event fired, or a
	 * copy that replaced it never answered. A worker that replied with an error still runs, and
	 * answers a stop.
	 */
	private readonly endedPromise: Promise<void>;
	private worker: Worker;
	/**
	 * The recording that gathers the words of each thread that draws, when the page records them.
	 * Set before the page waits for any worker's ready reply.
	 */
	recording?: PermutationRecording;
	private started = false;
	/** True once the worker reported that its script, and the files it imports, loaded. */
	private scriptLoaded = false;
	/** True once the page replaced a worker whose script did not load. */
	private retried = false;
	/** When the replacement worker started, from `performance.now()`. */
	private copyAt = 0;
	/** Ends the wait for the replacement worker's first reply, or undefined once it has one. */
	private endWait: (() => void) | undefined;
	/**
	 * The messages that the page sent before the worker reported that its script loaded. A worker
	 * that has not run its script cannot take them, so they wait here: a copy that replaces a
	 * worker whose script did not load then gets all of them, and no message moves a canvas or a
	 * port to a worker that never ran.
	 */
	private readonly held: { message: unknown; transfer?: Transferable[] }[] = [];
	/** True once the worker answered a stop, and false while it has not or once it failed. */
	private stoppedCleanly = false;
	/** Settles the wait for the worker's answer to a stop of its drawing. */
	private answerStop: (() => void) | undefined;
	/** Removes the current worker's error listener, for a copy or for a worker that the page keeps. */
	private unwatch: (() => void) | undefined;

	constructor(
		worker: Worker,
		private readonly role: string,
		/**
		 * The script that the worker runs, which a failure to start names in its error. Absent for a
		 * worker that started for an engine before, whose script did not load this time.
		 */
		private readonly script: URL | string | undefined,
		events: WorkerEvents,
		/**
		 * Starts another copy of the worker, for the retry of a script that did not load. Absent
		 * for a worker that ran before, such as one that kept its canvas from an engine before.
		 */
		private readonly restart?: () => Worker,
	) {
		this.worker = worker;
		this.readyPromise = new Promise((resolve, reject) => {
			this.waiting.push({ resolve, reject });
		});
		void this.readyPromise.then(
			() => {
				this.started = true;
			},
			() => {},
		);
		let markStopped = () => {};
		this.stoppedPromise = new Promise((resolve) => {
			markStopped = resolve;
		});
		let markEnded = () => {};
		this.endedPromise = new Promise((resolve) => {
			markEnded = resolve;
		});
		/**
		 * A failure that ends the worker's loop. Before the worker has started, it fails the start.
		 * After that, each request that waits and the page's failure handler get the same error.
		 */
		const failed = (message: string) => {
			this.stoppedCleanly = false;
			if (!this.started) {
				this.failWaiting(startError(role, message));
				return;
			}
			const error = failureError(`the ${role} worker`, message);
			this.failWaiting(error);
			events.failure(error);
		};
		const listen = (worker: Worker) => {
			worker.onmessage = (event: MessageEvent<WorkerReply>) => {
				// A worker that answers at all has run its script: the replacement no longer needs
				// its error's wait, and its own error listener names whatever fails next.
				this.heardReply();
				const reply = event.data;
				switch (reply.type) {
					case 'recorded':
						// A recording publishes the drawing thread's words, which it gives once the held
						// frame has built the scene's pipelines.
						this.recording?.answered(reply.role, reply.permutations);
						return;
					case 'permutation':
						if (DEV) announcePermutationWord(reply.word);
						return;
					case 'recorded-word':
						this.recording?.heard(reply.word);
						return;
					case 'missing-word':
						publishMissingWord(reply.pipeline, reply.word, reply.joints);
						return;
					case 'unavailable-shader':
						publishUnavailableShader(reply.pipeline, reply.reason);
						return;
					case 'sketch-message':
						events.sketchMessage(reply.name, reply.data);
						return;
					case 'sketch-error':
						events.sketchError(new Error(reply.message));
						return;
					case 'frame-stopped':
						events.frameStopped?.(reply.message);
						return;
					case 'quality':
						events.quality(reply.update);
						return;
					case 'stats':
						events.stats(reply.show);
						return;
					case 'probe-pixel': {
						// The pixel probe reads a pixel of the next frame that the thread that draws
						// reads back. An answer that arrives after a new engine started finds no waiter.
						const answer = (
							pixel: [number, number, number, number] | undefined,
							message?: string,
						) => this.send({ type: 'probe-pixel-reply', id: reply.id, pixel, message });
						const read = events.probePixel;
						if (read === undefined) {
							answer(undefined, 'the page reads no frame here');
							return;
						}
						read(reply.x, reply.y).then(
							(pixel) => answer(pixel),
							(error) => answer(undefined, messageOf(error)),
						);
						return;
					}
					case 'label':
						events.labelSlot(reply.id, reply.table, reply.slot, reply.generation);
						return;
					case 'jobs-wanted':
						events.jobsWanted(reply.count);
						return;
					case 'gltf-worker':
						events.gltfWorker?.();
						return;
					case 'panorama-worker':
						events.panoramaWorker?.();
						return;
					case 'task-worker':
						events.taskWorker?.();
						return;
					case 'hold-script':
						events.holdScript?.(reply.result);
						return;
					case 'replay-done':
						events.replay?.(reply.result);
						return;
					case 'recording':
						events.recording?.(reply.bytes);
						return;
					case 'asset-progress':
						events.assetProgress?.(
							reply.phase,
							reply.done,
							reply.total,
							{
								perSecond: reply.perSecond,
								etaSeconds: reply.etaSeconds,
								texelBytesDone: reply.texelBytesDone,
								texelBytesTotal: reply.texelBytesTotal,
								fraction: reply.fraction,
								current: reply.current,
							},
							reply.group,
						);
						return;
					case 'resident':
						events.resident?.(reply.group);
						return;
					case 'group-named':
						events.groupNamed?.(reply.group, reply.id);
						return;
					case 'group-loads':
						events.groupLoads?.(reply.loading);
						return;
					case 'resident-full':
						events.residentFull?.(reply.group);
						return;
					case 'textures-resident':
						events.texturesResident?.();
						return;
					case 'built':
						events.built?.();
						return;
					case 'settled':
						events.settled?.();
						return;
					case 'work-failed':
						events.workFailed?.(reply.detail);
						return;
					case 'settled-failed':
						events.settledFailed?.();
						return;
					case 'calibrating':
						events.calibrating?.(reply.done, reply.total, reply.preset, reply.waits);
						return;
					case 'texture-stall':
						events.textureStall?.(
							errorOfMessage(reply.message) ??
								new EngineError(reply.code ?? 'E1109', reply.message),
						);
						return;
					case 'swap-stage':
						events.swapStage?.(reply.id, reply.stage);
						return;
					case 'swap-done':
						events.swapDone?.(reply.id);
						return;
					case 'swap-error':
						events.swapError?.(reply.id, reply.message, reply.code);
						return;
					case 'swap-cancelled':
						events.swapCancelled?.(reply.id);
						return;
					case 'inspect-reply':
						this.answerInspect(reply);
						return;
					case 'lost':
						events.gpuLost(`the ${reply.role} worker`, reply.reason, reply.facts);
						return;
					case 'gpu-change':
						events.gpuChange(reply.state);
						return;
					case 'gpu-error':
						gpuError(events, `the ${reply.role} worker`, reply.kind, reply.message);
						return;
					case 'fault':
						// A job worker that failed has left the job system, so a stop need not wait for it.
						if (reply.role === 'job') markStopped();
						failed(reply.message);
						return;
					case 'pipeline-list':
						events.pipelineList?.(reply.list);
						return;
					case 'progress':
						// The first step says that the worker's script and the files that it imports
						// ran, so the worker can now take the messages held for it.
						if (reply.step === 'loaded') this.scriptRan();
						if (DEV && reply.step === SETUP_STARTED) events.setupStarted?.();
						return;
					case 'stopped':
						this.stoppedCleanly = true;
						markStopped();
						this.answerStop?.();
						return;
				}
				if (reply.type === 'error') {
					markStopped();
					// A worker that started and then failed has no start waiting for the error.
					if (this.started) {
						failed(reply.message);
						return;
					}
				}
				const { id } = reply as { id?: number };
				const at = this.waiting.findIndex((pending) => pending.id === id);
				const pending = this.waiting[at];
				if (!pending) return;
				this.waiting.splice(at, 1);
				if (reply.type === 'ready') {
					try {
						checkWorkerVersions(`the ${this.role} worker`, reply.scriptVersion, reply.version);
					} catch (error) {
						pending.reject(error as Error);
						return;
					}
				}
				if (reply.type === 'error') pending.reject(startError(reply.role, reply.message));
				else pending.resolve(reply);
			};
			this.unwatch?.();
			this.unwatch = watchWorkerError(worker, (message) => {
				this.heardReply();
				// A worker whose script, or a file that the script imports, did not load fails before
				// it reports its first step. That fault comes and goes, so the worker gets one more
				// copy before the page reports it, whatever the browser's message says. A failure
				// that the engine already named, such as a policy that blocks the script, would fail
				// the copy the same way, so it is reported at once. A copy that a slow line kept from
				// loading, while the core's download took the bytes, gets a further one.
				if (
					!this.scriptLoaded &&
					this.restart &&
					!errorOfMessage(message) &&
					(!this.retried || lostToSlowLine(this.copyAt))
				) {
					const first = !this.retried;
					this.retried = true;
					this.copyAt = performance.now();
					// The copy starts while the failed worker still runs. A browser can keep a
					// stopped module worker's failed script load in its cache, and a copy started
					// after that stop then waits for a script that never arrives.
					try {
						const copy = this.restart();
						this.worker = copy;
						listen(copy);
						// A copy that never speaks fails the start with E1405, rather than leaving
						// the page to wait for a worker that may never answer.
						this.endWait = watchSilence(() => {
							this.endWait = undefined;
							markStopped();
							markEnded();
							failed(this.stalledFailure());
						});
						if (first)
							events.workerRestart?.(
								this.role,
								this.script === undefined ? '' : String(this.script),
							);
						worker.terminate();
						return;
					} catch {
						// The browser refused the copy too, so the page reports the first failure.
					}
				}
				markStopped();
				markEnded();
				// A worker that ran its script fails with its own message; one that never ran names
				// its script, which a wrong path or a host that does not serve it makes wrong.
				failed(this.scriptLoaded ? message || 'its script failed' : this.startFailure(message));
			});
		};
		listen(worker);
	}

	/**
	 * What the page reports for a worker that did not start. The message names the worker's script,
	 * so a page that loads the engine's files from a wrong path, or a host that does not serve them,
	 * shows which file failed.
	 */
	private startFailure(message: string): string {
		const script = this.script === undefined ? '' : String(this.script);
		if (message)
			return script ? `${message} (the ${this.role} worker's script is ${script})` : message;
		const at = script
			? `its script at ${script}, or a file that it imports, did not load`
			: 'its script, or a file that it imports, did not load';
		return this.retried ? `${at}, and a second copy failed too` : at;
	}

	/**
	 * What the page reports when the copy that replaced a worker whose script did not load has sent
	 * nothing within the wait. The first failure named the script; the copy's silence names it too,
	 * so a wrong path stays visible and a stall is not read as a wrong path.
	 */
	private stalledFailure(): string {
		const script = this.script === undefined ? '' : String(this.script);
		const at = script
			? `its script at ${script}, or a file that it imports, did not load`
			: 'its script, or a file that it imports, did not load';
		return `${at}, and a second copy sent nothing within ${RETRY_REPLY_MS / 1000} s`;
	}

	/** Ends the wait for a replacement worker's first reply, once one arrives or the worker fails. */
	private heardReply(): void {
		this.endWait?.();
		this.endWait = undefined;
	}

	/**
	 * Drops the handlers that reach this engine, so a worker that the page keeps, such as a drawing
	 * worker parked with its canvas, holds none of the engine or its shared memory alive. No answer
	 * arrives after that, so each request that still waits fails.
	 */
	detach(): void {
		this.heardReply();
		this.failWaiting(new Error('the engine stopped'));
		this.unwatch?.();
		this.unwatch = undefined;
		this.worker.onmessage = null;
	}

	/**
	 * Hands the held messages to the worker, once its script has run. A worker that the page kept
	 * from an engine before reports no step, so its messages go to it at once.
	 */
	private scriptRan(): void {
		if (this.scriptLoaded) return;
		this.scriptLoaded = true;
		for (const { message, transfer } of this.held.splice(0)) this.post(message, transfer);
	}

	/** Sends a message to the worker that the page holds now. */
	private post(message: unknown, transfer?: Transferable[]): void {
		if (transfer) this.worker.postMessage(message, transfer);
		else this.worker.postMessage(message);
	}

	/** The worker that the page holds now, which a copy replaces if its script did not load. */
	get handle(): Worker {
		return this.worker;
	}

	/**
	 * Sends a message to the worker. A worker whose script has not run yet holds it, so that a copy
	 * that replaces a worker whose script did not load receives every message in order, and no
	 * message moves a canvas or a port to a worker that never ran.
	 */
	send(message: unknown, transfer?: Transferable[]): void {
		if (this.restart && !this.scriptLoaded) this.held.push({ message, transfer });
		else this.post(message, transfer);
	}

	/**
	 * Asks the worker to stop: to run the sketch's onDestroy, and to free its GPU objects and device
	 * where it draws. Settles once it answers or its thread ends, also when that thread ended before
	 * the call. A worker whose start or frame loop failed still runs, so the stop waits for its
	 * answer. A copy whose script has not run may never run, and holds nothing that it could free, so
	 * the stop does not wait for it.
	 */
	stopDrawing(): Promise<void> {
		this.stoppedCleanly = false;
		if (this.retried && !this.scriptLoaded) return Promise.resolve();
		const answered = new Promise<void>((resolve) => {
			this.answerStop = resolve;
		});
		this.send({ type: 'stop-drawing' } satisfies RendererRequest);
		return Promise.race([answered, this.endedPromise]);
	}

	/** True when the worker answered the page's stop, so it is in a state to start again. */
	get cleanStop(): boolean {
		return this.stoppedCleanly;
	}

	ready(): Promise<WorkerReply> {
		return this.readyPromise;
	}

	/**
	 * Settles once a job worker has left the job system, once the worker that draws has destroyed
	 * its GPU objects, or once the worker has failed.
	 */
	stopped(): Promise<void> {
		return this.stoppedPromise;
	}

	/** Fails each request that still waits for its answer with `error`. */
	private failWaiting(error: Error): void {
		for (const pending of this.waiting.splice(0)) pending.reject(error);
	}

	/** Stops the worker, and fails each request that still waits for its answer. */
	terminate(): void {
		this.heardReply();
		// A late load failure would start a copy that nothing stops.
		this.unwatch?.();
		this.unwatch = undefined;
		this.worker.terminate();
		this.failWaiting(new Error('the engine stopped'));
		const waiters = this.inspectWaiters;
		if (waiters !== undefined) {
			for (const waiter of waiters.values()) {
				clearTimeout(waiter.timer);
				waiter.reject(new Error('the engine stopped'));
			}
			waiters.clear();
		}
	}

	/**
	 * Runs a development build's inspection call in this worker, and waits for its answer. The
	 * worker answers with the value of the call, or why it failed.
	 */
	inspect(call: string, args?: unknown): Promise<unknown> {
		if (this.inspectWaiters === undefined) this.inspectWaiters = new Map();
		const waiters = this.inspectWaiters;
		return new Promise((resolve, reject) => {
			const id = this.nextInspect++;
			const timer = setTimeout(() => {
				waiters.delete(id);
				reject(
					new Error(
						`the ${this.role} worker did not answer the ${call} inspection within ${INSPECT_REPLY_LIMIT_MS / 1000} s`,
					),
				);
			}, INSPECT_REPLY_LIMIT_MS);
			waiters.set(id, { resolve, reject, timer });
			this.send({ type: 'inspect', id, call, args });
		});
	}

	/** Gives an inspection call its answer. */
	private answerInspect(reply: {
		id: number;
		ok: boolean;
		result?: unknown;
		error?: string;
	}): void {
		const waiters = this.inspectWaiters;
		const waiter = waiters?.get(reply.id);
		if (waiter === undefined) return;
		waiters?.delete(reply.id);
		clearTimeout(waiter.timer);
		if (reply.ok) waiter.resolve(reply.result);
		else waiter.reject(new Error(reply.error ?? 'the inspection call failed'));
	}

	/**
	 * Asks the worker for a capture, as pixels or as an image file, and waits for its answer. The wait
	 * ends with a failure once the answer has taken longer than the wait's limit. An answer that
	 * arrives late reaches no other request.
	 */
	capture(image: boolean): Promise<WorkerReply> {
		return new Promise((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const id = ++captureId;
			const pending: Pending = {
				id,
				resolve: (reply) => {
					clearTimeout(timer);
					resolve(reply);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			};
			// A hidden page draws no frames, so its answer waits for the page to show again: the
			// limit then starts over instead of failing the request.
			const arm = () => {
				timer = setTimeout(() => {
					if (pageHidden()) arm();
					else
						pending.reject(
							new Error(
								`the ${this.role} worker did not answer the capture within ${WORKER_REPLY_LIMIT_MS / 1000} s`,
							),
						);
				}, WORKER_REPLY_LIMIT_MS);
			};
			this.waiting.push(pending);
			arm();
			this.send({ type: 'capture', id, image } satisfies RendererRequest);
		});
	}
}

/**
 * Stops the workers once each worker in `waitFor` reports that it stopped, or after a timeout. A job
 * worker without work blocks its thread in a wait. When Safari stops a thread inside such a wait,
 * it keeps the thread's shared memory until the tab closes, even across reloads. The worker that
 * draws destroys its GPU objects first, because a browser frees what a stopped worker held only
 * when it collects the worker's objects, and Safari does that late.
 */
async function stopWorkers(
	workers: readonly EngineWorker[],
	waitFor: readonly Promise<void>[],
	keep?: EngineWorker,
) {
	await settleWithin(Promise.all(waitFor), STOP_TIMEOUT_MS);
	for (const w of workers) if (w !== keep) w.terminate();
}

/** The engine's workers, which the page starts before the core has compiled. */
interface EngineWorkers {
	/** The sketch worker, unless the page runs the sketch. */
	sketch: EngineWorker | undefined;
	/** The render worker, in the mode where it draws. */
	render: EngineWorker | undefined;
	jobs: EngineWorker[];
}

/** The two-step probe's line: the answers, the compile state, and the browser. */
function twoStepText(answers: readonly number[], compiling: number, parallel: boolean): string {
	const [wanted, declared, built, runs, scale] = answers;
	return `two-step probe: ${navigator.userAgent} | wanted ${wanted} declared ${declared} built ${built} runs ${runs} scale ${scale} | compiling ${compiling} parallel ${parallel ? 1 : 0}`;
}

/**
 * Shows the probe's line, and keeps it for the page to publish among its own figures. Every number
 * comes from the control block: the thread that runs the sketch writes the pass's answers after
 * each frame, and the thread that draws writes the compile state of the WebGL2 path, which is the
 * programs that may still compile and whether its context has the extension.
 */
function sayTwoStep(slots: Int32Array): void {
	const answers = [
		Slot.TwoStepWanted,
		Slot.TwoStepDeclared,
		Slot.TwoStepBuilt,
		Slot.TwoStepRuns,
		Slot.TwoStepScale,
	].map((slot) => Atomics.load(slots, slot)) as number[];
	const compiling = Atomics.load(slots, Slot.WebglCompiling);
	const parallel = Atomics.load(slots, Slot.WebglParallel) !== 0;
	const line = twoStepText(answers, compiling, parallel);
	(globalThis as { __null3dTwoStep?: string }).__null3dTwoStep = line;
	console.warn(line);
}

/**
 * Prints the two-step pass's answers for `?two-step=report`: the browser's user agent, whether a
 * frame wanted the pass, declared it, had its second step built and drew it, the render scale in
 * thousandths, and the WebGL2 path's compile state. A development tool that says which answer a
 * browser loses.
 *
 * `held` reads the answers once, after the held frame that they are about. A live page turns its
 * effect on a moment into the scene, so the first presented frame asks for nothing: the probe then
 * watches the frames, keeps the largest answer of each, waits a second after the pass is first
 * wanted, and prints what it saw. A page whose pass never wants prints the zeros it kept, after ten
 * seconds.
 */
function logTwoStep(slots: Int32Array, held: boolean): void {
	if (held) {
		sayTwoStep(slots);
		return;
	}
	const end = performance.now() + 10_000;
	const best = [0, 0, 0, 0, 0];
	let wantedAt = 0;
	const check = () => {
		const answers = [
			Slot.TwoStepWanted,
			Slot.TwoStepDeclared,
			Slot.TwoStepBuilt,
			Slot.TwoStepRuns,
			Slot.TwoStepScale,
		].map((slot) => Atomics.load(slots, slot)) as number[];
		for (let i = 0; i < 5; i++) best[i] = Math.max(best[i] ?? 0, answers[i] as number);
		const now = performance.now();
		if (answers[0]) {
			if (wantedAt === 0) wantedAt = now;
			// A second of frames after the pass is wanted covers a pipeline that builds in the
			// background, which the frame that wanted it may have missed.
			if (now - wantedAt < 1000) {
				requestAnimationFrame(check);
				return;
			}
		} else if (now < end) {
			requestAnimationFrame(check);
			return;
		}
		sayTwoStep(slots);
	};
	requestAnimationFrame(check);
}

/** Every worker of a set, in the order the page stops them. */
function allWorkers(workers: EngineWorkers | undefined): EngineWorker[] {
	if (!workers) return [];
	return [workers.sketch, workers.render, ...workers.jobs].filter((w) => w !== undefined);
}

/**
 * Reports a job worker's failure to the page. A worker of another engine build ends the start:
 * the engine cannot run on with code from two builds, so the start fails with E1438 rather than
 * without that worker's share.
 */
function reportJobFailure(
	index: number,
	slots: Int32Array,
	events: WorkerEvents,
	error: unknown,
): void {
	const endsStart = error instanceof EngineError && error.code === 'E1438';
	if (Atomics.load(slots, Slot.Running) !== 0)
		events.failure(
			error instanceof EngineError ? error : startError(`job ${index}`, messageOf(error)),
			endsStart,
			false,
		);
}

/**
 * Routes a job worker's ready reply: the page hears that the worker runs, or its failure, which an
 * E1438 ends the start.
 */
export function routeJobReady(
	index: number,
	job: EngineWorker,
	slots: Int32Array,
	events: WorkerEvents,
	started: (index: number) => void,
): void {
	job.ready().then(
		() => started(index),
		(error: unknown) => reportJobFailure(index, slots, events, error),
	);
}

/**
 * Starts job worker `index`. It joins the job system once it is ready: until then the sketch thread
 * and the job workers already running take every chunk, so no frame waits for it. `started` hears
 * once it is ready, so the thread that runs the sketch learns which workers run. A job worker that
 * fails to start is reported as a failure of the running engine, and returns undefined when the
 * browser refuses it at once.
 */
export function startJobWorker(
	index: number,
	slots: Int32Array,
	events: WorkerEvents,
	started: (index: number) => void,
): EngineWorker | undefined {
	const start = () => newJobWorker(index);
	try {
		const first = startEngineWorker(start);
		const job = new EngineWorker(
			first.worker,
			`job ${index}`,
			first.script,
			events,
			() => startEngineWorker(start).worker,
		);
		routeJobReady(index, job, slots, events, started);
		return job;
	} catch (thrown) {
		reportJobFailure(index, slots, events, thrown);
		return undefined;
	}
}

/** Constructs job worker `index`, in the form that bundlers read. */
function newJobWorker(index: number): Worker {
	return new Worker(new URL('../workers/job-worker.ts', import.meta.url), {
		type: 'module',
		name: `null3d-job-${index}`,
	});
}

/** Constructs the page's glTF worker, in the form that bundlers read. */
function newGltfWorker(): Worker {
	return new Worker(new URL('../workers/gltf-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-gltf',
	});
}

/** Constructs the page's panorama worker, in the form that bundlers read. */
function newPanoramaWorker(): Worker {
	return new Worker(new URL('../workers/panorama-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-panorama',
	});
}

/** Constructs the page's task worker, in the form that bundlers read. */
function newTaskWorker(): Worker {
	return new Worker(new URL('../workers/task-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-tasks',
	});
}

/**
 * Starts an engine worker from a start function, with the engine's own error codes for a failure
 * of a worker's bootstrap from another origin.
 */
function startEngineWorker(start: () => Worker): { worker: Worker; script: URL | undefined } {
	const worker = spawnWorker(start, (code, message) => new EngineError(code, message));
	return { worker, script: startedWorkerScript() };
}

/**
 * Starts the engine's workers: the sketch worker unless the page runs the sketch, and the render
 * worker when it draws. The page starts them before the core has compiled, so their scripts and the
 * core's loader download while the core does. Each worker waits for its start message, which
 * carries the core. The job workers start later, as the thread that runs the sketch asks for them.
 * `reused` is the drawing worker that kept the canvas when an engine before stopped, which serves
 * in its role again.
 */
function startWorkers(
	sketchWorker: boolean,
	renderWorker: boolean,
	events: WorkerEvents,
	reused?: { worker: Worker; role: DrawingRole },
): EngineWorkers {
	/** Each worker as it starts, so that a refusal can stop the ones before it. */
	const made: Worker[] = [];
	/**
	 * Starts a worker, and keeps a function that starts another copy of it. A script, or a file
	 * that the script imports, can fail to load now and then; the engine tries one more copy
	 * before it reports the worker as failed.
	 */
	const kept = (start: () => Worker) => {
		const first = startEngineWorker(start);
		made.push(first.worker);
		return {
			worker: first.worker,
			script: first.script,
			restart: () => {
				const copy = startEngineWorker(start);
				made.push(copy.worker);
				return copy.worker;
			},
		};
	};
	/** A worker that ran for an engine before keeps its script: there is nothing to load again. */
	const keptBefore = (role: DrawingRole) =>
		reused?.role === role
			? { worker: reused.worker, script: undefined, restart: undefined }
			: undefined;
	try {
		const sketchStart = sketchWorker
			? (keptBefore('sketch') ??
				kept(
					() =>
						new Worker(new URL('../workers/sketch-worker.ts', import.meta.url), {
							type: 'module',
							name: 'null3d-sketch',
						}),
				))
			: undefined;
		const renderStart = renderWorker
			? (keptBefore('render') ??
				kept(
					() =>
						new Worker(new URL('../workers/render-worker.ts', import.meta.url), {
							type: 'module',
							name: 'null3d-render',
						}),
				))
			: undefined;
		const sketch = sketchStart
			? new EngineWorker(
					sketchStart.worker,
					'sketch',
					sketchStart.script,
					events,
					sketchStart.restart,
				)
			: undefined;
		const render = renderStart
			? new EngineWorker(
					renderStart.worker,
					'render',
					renderStart.script,
					events,
					renderStart.restart,
				)
			: undefined;
		return { sketch, render, jobs: [] };
	} catch (thrown) {
		// A browser that refuses a worker at once, such as for a script address it cannot read.
		for (const worker of made) worker.terminate();
		const reason = thrown instanceof Error ? thrown.message : String(thrown);
		throw new EngineError('E1405', `the browser refused to start an engine worker: ${reason}.`);
	}
}

/** The path of an address, which names a sketch across the machines that serve it. */
function pathOf(address: string): string {
	try {
		return new URL(address, globalThis.location?.href).pathname;
	} catch {
		return address;
	}
}

/**
 * The recording that `address` names, downloaded and read before the engine starts, so a file that
 * is not a recording fails the start with a message rather than a page that runs nothing. The
 * recording must be of the sketch that this page runs, or its frames mean nothing.
 */
async function readReplay(address: string, sketchUrl: string): Promise<ReplayProgram> {
	let url: URL;
	try {
		url = new URL(address, globalThis.location?.href);
	} catch {
		throw new EngineError(
			'E1435',
			`?replay=${address} is not an address. Give the address of a recording file, such as ?replay=/bug.n3dr.`,
		);
	}
	let response: Response;
	try {
		response = await fetch(url);
	} catch (error) {
		throw new EngineError(
			'E1435',
			`createEngine() could not download the recording ${url.href}: ${messageOf(error)}. Check the address, and that the file's server sends it to this page's origin.`,
		);
	}
	if (!response.ok)
		throw new EngineError(
			'E1435',
			`the server answered ${response.status} for the recording ${url.href}. Check that the file is there, and that its server sends it to this page's origin.`,
		);
	const bytes = new Uint8Array(await response.arrayBuffer());
	const { decodeRecording } = await import('../shared/recording');
	let program: ReplayProgram;
	try {
		program = decodeRecording(bytes);
	} catch (error) {
		throw new EngineError(
			'E1435',
			`createEngine() could not read the recording ${url.href}: ${messageOf(error)}`,
		);
	}
	// The recording's own origin is the machine that made it, which a replay never shares. The
	// sketch's path is what names the scene.
	if (pathOf(program.sketch) !== pathOf(sketchUrl))
		throw new EngineError(
			'E1435',
			`the recording was made with the sketch ${program.sketch}, and this page runs ${sketchUrl}. Open the page with the sketch that recorded the session.`,
		);
	return program;
}

/**
 * Downloads a file into the browser's cache, for a worker that imports it later. A host that lets
 * the browser keep build files, as the null3D Vite plugin asks, then saves the worker a round trip.
 * A failed download only loses that head start: the worker's own import reports the failure.
 */
function prefetch(url: string): void {
	fetch(url)
		.then((response) => response.arrayBuffer())
		.catch(() => {});
}

/**
 * Starts the engine on the page. It tests the device, picks the build and the GPU path, starts the
 * workers, and runs the sketch module. In hold mode it also steps the sketch to the held time, then
 * draws that frame and reads it back. It publishes the frame, or the error that stopped it, as
 * `window.__null3dHold` for test tools. With the `?bench` switch, it publishes the running engine
 * as `window.__null3dEngine`, where a benchmark tool calls `measure`.
 *
 * @category api/engine
 */
export async function createEngine(options: EngineOptions): Promise<Engine> {
	const { switches, warning } = startSwitches(
		globalThis.location?.search ?? '',
		URL_SWITCHES_OPTION,
		DEV,
	);
	if (warning && !warnedSwitches) {
		warnedSwitches = true;
		console.warn(warning);
	}
	resetMissingWords();
	const holding =
		options.hold !== undefined || switches.hold !== undefined || switches.replay !== undefined;
	const place = placement(options, switches);
	if (DEV && !warnedIsolation) {
		const warning = lostIsolationWarning(pageIsolation());
		if (warning) {
			warnedIsolation = true;
			console.warn(warning);
		}
	}
	const canvas = canvasHold(options.canvas);
	// This engine's hold on the canvas, and on the page's copy of the core when its sketch runs on
	// the page. Each serves one engine at a time.
	const holder = new Holder();
	const release = () => {
		if (pageSketch === holder) pageSketch = undefined;
		if (canvas.holder === holder) canvas.holder = undefined;
		holder.endStop();
	};
	try {
		checkPreload(options.preload);
		checkLeaveOut(options.leaveOut);
		const sketchData = sketchDataText(options.sketchData);
		const hold = holdSeconds(options.hold, switches.hold);
		// A test tool may set a timed script before the page loads. Only hold mode performs it, so a
		// live engine ignores one left on the page.
		const holdScript = hold === undefined ? undefined : readHoldScript();
		if (holding) publishHold(undefined);
		if (place.sketchThread === 'main')
			await takeWhenFree(
				() => pageSketch,
				() => {
					pageSketch = holder;
				},
				() =>
					new EngineError(
						'E1415',
						'createEngine() found another engine that runs its sketch on this page, which has not stopped.',
					),
				options.signal,
			);
		await takeWhenFree(
			() => canvas.holder,
			() => {
				canvas.holder = holder;
			},
			() =>
				new EngineError(
					'E1419',
					'createEngine() got a canvas that another engine draws on, which has not stopped.',
				),
			options.signal,
		);
		if (canvas.dead)
			throw new EngineError(
				'E1419',
				`createEngine() got a canvas that no engine can draw on again: ${canvas.dead}.`,
			);
		return await startEngine(
			options,
			switches,
			{ hold, holdScript, replay: switches.replay, record: switches.record, sketchData },
			place,
			canvas,
			holder,
			release,
		);
	} catch (error) {
		release();
		// A coded error's fix arrives in a file of its own, and a failed start reports it whole.
		await errorFixesReady();
		if (holding) publishHold(holdFailure(error));
		throw error;
	} finally {
		holder.startSettled();
	}
}

/** Throws E1421 for a name in `preload` that names no feature whose shaders load on first use. */
function checkPreload(preload: readonly string[] | undefined): void {
	const known: readonly string[] = SHADER_FEATURES;
	for (const feature of preload ?? [])
		if (!known.includes(feature))
			throw new EngineError(
				'E1421',
				`createEngine() got '${feature}' in preload. The features are ${known.join(', ')}.`,
			);
}

/** Throws E1213 for a name in `leaveOut` that names no lighting that a page can leave out. */
function checkLeaveOut(leaveOut: readonly string[] | undefined): void {
	const known: readonly string[] = LEFT_OUT_PARTS;
	for (const part of leaveOut ?? [])
		if (!known.includes(part))
			throw new EngineError(
				'E1213',
				`createEngine() got '${part}' in leaveOut, which takes ${known.join(', ')}.`,
			);
}

/** Where the engine runs: its build, and the thread that runs the sketch and the core. */
interface Placement {
	threaded: boolean;
	sketchThread: SketchThread;
}

/**
 * Picks the build and the sketch's thread from facts the page has at once, so the core downloads
 * and compiles while the probe tests the GPU paths. The threaded build needs shared memory, and the
 * single-threaded build runs the sketch on the page's thread.
 */
function placement(options: EngineOptions, switches: Switches): Placement {
	const threaded =
		globalThis.crossOriginIsolated === true &&
		typeof SharedArrayBuffer === 'function' &&
		switches.threads;
	const main = !threaded || (switches.sketchThread ?? options.sketchThread) === 'main';
	return { threaded, sketchThread: main ? 'main' : 'worker' };
}

/** Fires the event that hands a permutation word that the page draws with to the dev server. */
function announcePermutationWord(word: number): void {
	globalThis.dispatchEvent?.(new CustomEvent(PERMUTATION_WORD_EVENT, { detail: word }));
}

/** In a development build, tells the dev server the GPU path that this engine draws with. */
function announceGpuPath(tier: Tier): void {
	if (!DEV) return;
	globalThis.dispatchEvent?.(new CustomEvent(GPU_PATH_EVENT, { detail: pathOfTier(tier) }));
}

/** How a start runs: a live page, a hold at a sketch time, or a replay of a recording. */
interface StartModes {
	/** Hold mode's sketch time in seconds, or undefined for a live page or a replay. */
	hold?: number;
	/** A timed script that hold mode performs as it steps the sketch. */
	holdScript?: HoldScript;
	/** The address of a recording that the start plays, from ?replay=, or undefined for a live page. */
	replay?: string;
	/** True when the page records the session's frames and input. */
	record: boolean;
	/** The page's start data for the sketch, as JSON text. */
	sketchData?: string;
}

/**
 * Starts the engine with the page's switches. With a hold time or a replay, it resolves once the
 * last frame is read back, and publishes it.
 */
/**
 * The pixel that a point of the canvas names in a captured frame: `x` and `y` are CSS pixels from
 * the canvas's top-left corner, as the engine's picks take them, and the frame holds the drawing
 * buffer's pixels, which a device pixel ratio scales.
 */
function capturedPixel(
	frame: CapturedFrame,
	x: number,
	y: number,
	canvas: HTMLCanvasElement,
): [number, number, number, number] {
	const across =
		canvas.clientWidth > 0 ? frame.width / canvas.clientWidth : (globalThis.devicePixelRatio ?? 1);
	const down = canvas.clientHeight > 0 ? frame.height / canvas.clientHeight : across;
	const px = Math.min(frame.width - 1, Math.max(0, Math.floor(x * across)));
	const py = Math.min(frame.height - 1, Math.max(0, Math.floor(y * down)));
	const at = (py * frame.width + px) * 4;
	return [
		frame.pixels[at] ?? 0,
		frame.pixels[at + 1] ?? 0,
		frame.pixels[at + 2] ?? 0,
		frame.pixels[at + 3] ?? 0,
	];
}

async function startEngine(
	options: EngineOptions,
	switches: Switches,
	modes: StartModes,
	{ threaded, sketchThread }: Placement,
	canvasHold: CanvasHold,
	holder: Holder,
	release: () => void,
): Promise<Engine> {
	const { hold, holdScript } = modes;
	const startedAt = performance.now();
	/** The start's readiness marks, which a timing tool reads from the canvas. */
	const marks = new ReadinessMarks(options.canvas, startedAt);
	/** The live loading state that a tool follows, while the page records or a check drives it. */
	let live: LiveLoading | undefined;
	/** Ends a development build's hearing of add-ons for a runner that does not exist yet. */
	let stopEarlyAddons: (() => void) | undefined;
	/** Set once the start reaches the try whose failure stops the engine. */
	let startTried = false;
	const { signal } = options;
	// A page's progress handler that throws is the page's error: the console shows it, and the
	// start goes on.
	const onProgress = (stage: StartupStage, progress?: StartupProgress) => {
		try {
			options.onProgress?.(stage, progress);
		} catch (error) {
			console.error(error);
		}
	};
	signal?.throwIfAborted();
	const pageUrl = globalThis.location?.href;
	const sketchUrl = new URL(options.sketch, pageUrl).href;
	const replay = modes.replay === undefined ? undefined : await readReplay(modes.replay, sketchUrl);
	// A replay records nothing of its own: it runs a file that already holds the frames and input.
	const record = modes.record && replay === undefined;
	// A live start loads the sketch's module while the core downloads, so the module's imports and
	// its top-level code run meanwhile. Hold mode, a replay and a recording load it once the runner
	// has seeded the thread's random numbers, so that code draws the same numbers on every run.
	const moduleFirst = hold === undefined && replay === undefined && !record;
	// The quality preset follows the device hints and the crash marker, which the page has at once,
	// so its memory maximum is known before the core loads. Hold mode and the ?preset= switch fix
	// the preset for tests, so they neither read nor write the marker.
	const marker =
		hold === undefined && replay === undefined && switches.preset === undefined
			? new StartMarker(sketchUrl)
			: undefined;
	const history = marker?.read() ?? NO_HISTORY;
	const optionPreset = presetOption(options.preset);
	// The minimum frame rate that the calibration, the governor and the stats overlay defend on a
	// display that is fast enough for it.
	const optionTarget = targetFpsOption(options.targetFps);
	const maxTarget = maxTargetFps(switches.targetFps ?? optionTarget, switches.fps);
	const hints = readDeviceHints();
	const kind = deviceKind(hints);
	/** True where the engine or the visitor chooses the preset, and not the page, a switch or a hold. */
	const choiceAllowed =
		optionPreset === 'auto' && switches.preset === undefined && hold === undefined;
	// The calibration's code downloads beside the core. A game whose copy does not arrive starts
	// without a calibration.
	const firstRun = choiceAllowed
		? import('./first-run').catch((error) => console.warn(error))
		: undefined;
	/** The name of what the browser keeps for the game and its player. */
	// A new build can change the sketch's address, and a calibration holds for every build.
	const gameKey = options.storageKey ?? (pageUrl ?? sketchUrl).replace(/[?#].*/, '');
	const debugStart = DEV ? debugStartOf(switches, options.debug) : undefined;
	const pageSettings = optionSettings(options, switches);
	checkSettings('createEngine()', pageSettings);
	const textureCapMiB = textureMemoryCap(kind);
	/** The preset's limits that the page raised, which `engine.raiseLimits` replaces during play. */
	let raised = raisedLimits('raiseLimits of createEngine()', options.raiseLimits, {
		textureCapMiB,
	});
	const presetRequest: PresetRequest = {
		wanted: switches.preset ?? optionPreset,
		hints,
		crashedStarts: history.crashed,
	};
	/**
	 * The engine keeps a copy of each texture's texels after their upload where the device is a
	 * phone or a tablet, which is likeliest to lose its GPU, unless the page's option says
	 * otherwise (D-164).
	 */
	const keepTextureCopies = keepTextureCopiesOption(options.keepTextureCopies, kind !== 'desktop');
	const maximumMiB = memoryMaximumMiB(
		options.memory?.maximumMiB,
		switches.memoryMiB,
		presetValue('memoryMaximumMiB', memoryPreset(presetRequest)),
	);
	// Checked before any download, so an old browser learns at once why the engine cannot run.
	checkBrowser();
	const build: Build = threaded ? 'threaded' : 'single';
	let latency: EngineMode['latency'] = threaded
		? (switches.latency ?? options.latency ?? 'pipelined')
		: 'single';
	const sketchOnPage = sketchThread === 'main';
	let coreMs = 0;
	const requested = switches.gpu !== 'auto' ? switches.gpu : (options.gpu ?? 'auto');
	const powerPreference = options.powerPreference ?? DEFAULT_POWER_PREFERENCE;
	const loadCoreFor = (path: GpuPath, stopped?: AbortSignal) =>
		loadCore(
			build,
			path,
			maximumMiB,
			() => onProgress('memory-wait'),
			// The core's bytes are a stage of their own, so a page's bar measures them apart from
			// the scene's files and names what it counts.
			(done, total) => {
				heardBytes();
				onProgress('core-download', { done, total, unit: 'bytes' });
			},
			stopped,
		).then((loaded) => {
			const ready = performance.now();
			coreMs = ready - startedAt;
			marks.mark('core-ready', ready);
			return loaded;
		});
	// The core's download starts on the path that the page expects, long before the probe worker has
	// answered. A start that then draws with the other path stops it and loads the other core.
	const otherCore = new AbortController();
	const firstPath = expectedPath({
		wanted: requested,
		webgl2First:
			refusedInPage() ||
			(requested === 'auto' &&
				(crashTier(history.crashed, history.lastTier) === 'webgl2' ||
					(!DEV && hold === undefined && replay === undefined && refusedBefore()))),
		ships: shipsPath,
		powerPreference,
	});
	let coreLoad = awaitLater(firstPath.then((path) => loadCoreFor(path, otherCore.signal)));
	// A page that runs the sketch itself needs the core's loader, the sketch runner and the sketch
	// module right after the core, so they download while the core does: each later start delays the
	// first frame by a round trip on a slow network. A live sketch module's top-level code then runs
	// when the module arrives.
	if (sketchOnPage) void awaitLater(loadGlue(build));
	const runnerModule = sketchOnPage ? loadRunnerModule() : undefined;
	// A development build with input off hears each add-on that the sketch's module loads, such as
	// @null3d/controls, from before the load begins, and hands them to the runner once it exists.
	const earlyAddons =
		DEV && sketchOnPage && moduleFirst && options.input === false ? hearAddonsEarly() : undefined;
	if (earlyAddons) {
		stopEarlyAddons = earlyAddons.stop;
		// The start runs on with no wait to the try below, whose failure stops the engine and this
		// hearing with it. A start that throws before that try ends the hearing here.
		queueMicrotask(() => {
			if (!startTried) stopEarlyAddons?.();
		});
	}
	const sketchModule = sketchOnPage && moduleFirst ? awaitLater(loadSketch(sketchUrl)) : undefined;
	// The files that a live sketch lists start downloading once its module and the runner's code
	// have loaded, unless the runner's setup begins them first.
	const listed: ListedFiles = {};
	if (sketchModule && runnerModule)
		Promise.all([sketchModule, runnerModule]).then(
			([sketch, runner]) => runner.startListedFiles(listed, sketch, pageUrl ?? sketchUrl),
			() => {},
		);

	const messageHandlers = new Set<(name: string, data: unknown) => void>();
	if (options.onSketchMessage) messageHandlers.add(options.onSketchMessage);
	// The add-on features' figures, which the stats overlay shows beside the engine's own. Each
	// host keeps its list, so two hosts show side by side and one that stops leaves the other's.
	const featureLists = new Map<string, readonly FeatureStats[]>();
	let features: readonly FeatureStats[] = [];
	// Messages sent before the page listens wait for the first handler. The newest are kept when a
	// sketch sends many.
	let earlyMessages: [string, unknown][] | undefined = options.onSketchMessage ? undefined : [];
	const onSketchMessage = (name: string, data: unknown) => {
		if (name === FEATURE_STATS_MESSAGE) {
			features = mergeFeatureStats(featureLists, data);
			return;
		}
		if (name === VIDEO_FOLLOW) {
			const message = data as VideoFollowMessage | null;
			if (typeof message?.name === 'string') videos?.follow(message.name, message.follow === true);
			return;
		}
		if (earlyMessages) {
			if (earlyMessages.push([name, data]) > MAX_EARLY_MESSAGES) earlyMessages.shift();
			return;
		}
		for (const handler of messageHandlers) handler(name, data);
	};
	const failureHandlers = new Set<(error: EngineError) => void>();
	/** Ends hold mode's read-back of its frame, while it reads the frame back. */
	let endHold: ((error: EngineError) => void) | undefined;
	const stopHandlers = new Set<() => void>();
	/**
	 * Resolves `engine.presetChecked`: once the calibration ends, at once where none runs, and once
	 * the engine draws no new frames, which ends a calibration that measures them.
	 */
	let endCheck: () => void = () => {};
	const presetChecked = new Promise<void>((resolve) => {
		endCheck = resolve;
	});
	const firstFrame = new FirstFrame();
	/** Resolves `engine.texturesResident`, once the scene's textures are on the GPU. */
	const texturesResident = new TexturesResident();
	/** Resolves `engine.sceneBuilt`, once the scene's loads and builds have ended after the first frame. */
	const sceneBuilt = new SceneBuilt();
	/** Resolves `engine.settled`, once the scene's loads and builds have ended after the first frame. */
	const sceneSettled = new SceneSettled();
	/**
	 * True once work that the sketch named has failed. The frame that hold mode or a replay shows
	 * then leaves the canvas without the marks of a whole scene.
	 */
	let workFailed = false;
	/** The first failure of the scene's settling, which `engine.settled` rejects with once told. */
	let settleFailure: EngineError | undefined;
	/** Resolves `engine.resident`, once each residency group's textures are on the GPU. */
	// A development build tells the sketch thread of each group that the page waits for, so the
	// thread warns when no load names it.
	const residentGroups = new ResidentGroups(
		DEV ? (group) => sendToSketch(RESIDENT_WAIT, group) : undefined,
	);
	/**
	 * In a development build, true once the setup of the scene that the watch follows runs. It stays
	 * false in a release build, whose warning does not tell the parts of a start apart.
	 */
	let setupStarted = false;
	/** The pipelines that had started to build before the scene that the watch follows. */
	let buildsBefore = 0;
	/**
	 * Warns when a setup's texture reports stop arriving: the sketch thread then misses the message
	 * that a load is stalled, and the page still waits on a texture bar. A start or a swap arms it,
	 * and residency disarms it.
	 */
	const textureWatch = new TextureLoadWatch(
		DEV
			? { explain: (current) => textureWarning(current, { setupStarted, slots, buildsBefore }) }
			: undefined,
	);
	textureWatch.begin();
	/** Reports the start's pipeline builds, for a page that follows the start's progress. */
	let pipelineProgress: PipelineProgress | undefined;
	/** Starts to report the pipeline builds once the core has loaded, except in hold mode. */
	const startPipelines = () => {
		if (!options.onProgress || hold !== undefined) return;
		pipelineProgress = new PipelineProgress(slots, (done, total) =>
			onProgress('pipelines', { done, total, unit: 'pipelines' }),
		);
		pipelineProgress.start();
	};
	/** The metrics' header, where the thread that draws writes when the GPU finished the first frame. */
	let header: MetricsReader | undefined;
	/** True once the GPU has finished the first frame. */
	const firstFrameDone = () => (header?.firstFrameDoneTime ?? 0) > 0;
	/** True once the engine draws no new frames, which each stop handler hears once. */
	let drawingEnded = false;
	/**
	 * The progress handler of the latest swap, which the sketch thread's texture counts reach until
	 * another swap replaces it. Uploads can report after the swap's promise has resolved.
	 */
	let swapProgress: ((stage: SwapStage, progress?: StartupProgress) => void) | undefined;
	/** The swap that waits for the sketch worker's replies, if one runs. */
	let swapWaiter:
		| {
				id: number;
				stage(stage: 'prepare' | SceneSwapStage): void;
				done(): void;
				error(error: Error): void;
				cancelled(): void;
		  }
		| undefined;
	/** The number of the next swap that the page asks a worker to run. */
	let nextSwap = 1;
	/** The swaps that wait for the one before them, so two calls run in order. */
	let swapChain: Promise<void> = Promise.resolve();
	/**
	 * Runs a handler of the page with `value`. One that throws is the page's error, which the
	 * console shows, and the engine, its start and the other handlers go on.
	 */
	const runHandler = <T>(handler: (value: T) => void, value: T) => {
		try {
			handler(value);
		} catch (error) {
			console.error(error);
		}
	};
	/**
	 * Ends the engine's frames: with the failure that ended them, which `engine.firstFrame` then
	 * rejects with when the GPU has not finished the first frame, or with none for a stop.
	 */
	const endDrawing = (failure?: EngineError) => {
		if (drawingEnded) return;
		drawingEnded = true;
		if (failure) calibrationStore?.keepHeld();
		playNote?.end();
		swapWaiter?.error(
			failure ?? new EngineError('E1420', 'a call reached the engine after it stopped.'),
		);
		endCheck();
		firstFrame.stopped(firstFrameDone(), failure);
		texturesResident.stopped(failure);
		sceneBuilt.stopped(failure);
		sceneSettled.stopped(failure);
		residentGroups.stopped(failure);
		textureWatch.destroy();
		pipelineProgress?.stop();
		const handlers = [...stopHandlers];
		stopHandlers.clear();
		// The other handlers and the stop go on past one that throws.
		for (const handler of handlers) runHandler(handler, undefined);
	};
	const gpuWatch = new GpuWatch((error) => console.error(error));
	/** Tells the page's handlers of the GPU's change, and the thread that runs the sketch. */
	const gpuChanged = (state: GpuState) => {
		gpuWatch.change(state);
		if (localRunner) localRunner.gpuChanged(state);
		else threads?.sketch?.send({ type: 'gpu-change', state });
	};
	const sketchErrorHandlers = new Set<(error: Error) => void>();
	/**
	 * The failures that the engine reported while no handler listened, for the first handler that
	 * does: a failure that reaches nothing is worse than a slow path.
	 */
	const earlyFailures: EngineError[] = [];
	const reported = new Set<string>();
	/** The message of the error that stopped a frame last, with the cause, which a capture names. */
	let stopCause = '';
	const onSketchError = (error: Error) => {
		for (const handler of sketchErrorHandlers) runHandler(handler, error);
	};
	if (options.onSketchError) sketchErrorHandlers.add(options.onSketchError);
	/** The calibration's stored result, on a page that calibrates a game's first run. */
	let calibrationStore: CalibrationStore | undefined;
	/** True while the engine runs the calibration's result, and not the player's pick. */
	let runsCalibrated = false;
	/** Hears that the first seconds of play went by, which the crash note covers. */
	const lived = () => calibrationStore?.startLived();
	/** The note in the tab's storage that the game runs the calibration's result. */
	let playNote: PlayNote | undefined;
	/** Writes the play note while the engine runs the calibration's result, and else takes it away. */
	const notePlay = () => {
		if (!drawingEnded) playNote?.begin(runsCalibrated ? mode.preset : undefined);
	};
	/** The calibration's progress, on a page that calibrates a game's first run. */
	let calibration: CalibrationProgress | undefined;
	/** The stored list of the first frame's pipelines, on a start that keeps one. */
	let pipelineStore: PipelineStore | undefined;
	/** The recording that gathers the words of each thread that draws, when the page records them. */
	let recording: PermutationRecording | undefined;
	/** Keeps the first frame's pipeline list, or hands it to the recording. */
	const hearPipelineList = (list: PipelineList): void => {
		pipelineStore?.save(list);
		recording?.list(list);
	};
	/**
	 * The stored note of the stalls that builds ahead gave this sketch's starts, on a start that
	 * keeps the list. The calibration's reports and the settled signal hand it this start's stalls,
	 * as the thread that draws counts them.
	 */
	let stallNote: BuildStallNote | undefined;
	let orderNote: BuildOrderNote | undefined;
	const followBuilds = () => {
		stallNote?.follow(slots);
		orderNote?.follow(slots);
	};
	/**
	 * Ends the start when the caller cancels it, or when a thread fails before the engine has
	 * started. A thread that fails then, such as the one that draws, leaves the start waiting for
	 * frames that never come, and the page could never stop the engine that it never got.
	 */
	const start = new AbortController();
	let starting = true;
	const cancelStart = () => start.abort(signal?.reason);
	signal?.addEventListener('abort', cancelStart, { once: true });
	/**
	 * The note of a refused GPU path, while the engine draws on a WebGPU path that it chose by
	 * itself and could draw with WebGL2 instead.
	 */
	let chosenPath: PathStore | undefined;
	/** Hears that the GPU refused a shader of the engine, which may have `ended` the drawing. */
	const pathRefused = (error: EngineError, ended: boolean) => {
		// What fails while the engine stops, or after the caller gave the start up, says nothing of the
		// GPU path.
		if (stopping || start.signal.aborted || !chosenPath) return;
		if (ended) canvasHold.webgpu = 'refused';
		const moved = chosenPath.fail(error.message, ended);
		if (moved)
			console.warn(
				`null3D: the GPU refused a shader of the engine on WebGPU, so ${moved === 'site' ? 'the next starts on this site in this browser draw' : 'the next start in this page draws'} with WebGL2, on a new canvas.`,
			);
	};
	const onFailure = (error: EngineError, endsStart = true, endsHold = true) => {
		if (reported.has(error.message)) return;
		reported.add(error.message);
		if (error.code === 'E1309') pathRefused(error, true);
		if (starting && endsStart) {
			start.abort(error);
			return;
		}
		// Hold mode reads its frame back after the start. A failure ends that read-back, which then
		// reports it, unless the frames never needed the thread that failed.
		const hold = endsHold ? endHold : undefined;
		hold?.(error);
		// The failure reaches its handlers, or the console, before the stop handlers hear that the
		// frames ended, so a page hears why before it hears that.
		try {
			if (failureHandlers.size === 0) {
				if (!hold) {
					earlyFailures.push(error);
					console.error(error);
				}
			} else for (const handler of failureHandlers) handler(error);
		} finally {
			if (FAILURES_THAT_END_DRAWING.has(error.code)) endDrawing(error);
		}
	};
	// The GPU path, the mode and the threads, which the start sets once the probe has run. The
	// handlers below read them only after that.
	let tier!: Tier;
	let mode!: EngineMode;
	let engineThreads!: [string, number[]][];
	/** What a timed script's steps gave in the sketch worker, which the held result publishes. */
	let scriptResult: HoldScriptResult | undefined;
	/** What a replay gave in the sketch worker, which the held result publishes. */
	let replayResult: ReplayResult | undefined;
	/** The calls that wait for the session's recording, which the sketch thread answers together. */
	const recordingWaiters: ((bytes: Uint8Array | undefined) => void)[] = [];
	/** The frame readback that the sketch's pixel probe asks for, once the engine can read one. */
	let probeFrame: ((x: number, y: number) => Promise<[number, number, number, number]>) | undefined;
	/**
	 * The channels between the engine's threads, which the page keeps until the stop. Firefox drops
	 * the unread messages of a port that moved to a worker once the page collects the port it moved,
	 * if they hold image bitmaps or WebAssembly modules: the receiver then gets a messageerror event.
	 * So every channel comes from `channel`, and page/kept-channels.test.ts refuses any other.
	 */
	const channels: MessageChannel[] = [];
	const channel = () => {
		const made = new MessageChannel();
		channels.push(made);
		return made;
	};
	/**
	 * Starts a worker that the page owns, for a thread that outlives the engine, and hands that
	 * thread a port to it. A worker that a worker starts is a child of that worker, and Chrome can
	 * leave the parent attached when a stop ends both. `portType` names the message that delivers
	 * the port, `failedOf` makes the message that reports a failed start, `remember` keeps the
	 * worker for the stop, and `forget` clears it only while that same worker is still remembered.
	 */
	const startSharedWorker = (
		start: () => Worker,
		portType: 'gltf-port' | 'panorama-port' | 'task-port',
		failedOf: (
			message: string,
		) => Extract<SketchWorkerMessage, { type: 'gltf-failed' | 'panorama-failed' | 'task-failed' }>,
		remember: (worker: Worker) => void,
		forget: (worker: Worker) => void,
	): void => {
		const sketch = threads?.sketch;
		// A start that has stopped asks for no worker: the sketch thread is ending.
		if (!sketch || Atomics.load(slots, Slot.Running) === 0) return;
		let worker: Worker;
		try {
			worker = startEngineWorker(start).worker;
		} catch (error) {
			// The browser refused the worker at once, as for an address it cannot read. The loads
			// that wait for it fail rather than wait for a worker that never starts.
			sketch.send(failedOf(messageOf(error)));
			return;
		}
		remember(worker);
		const { port1, port2 } = channel();
		worker.postMessage({ type: portType, port: port1 }, [port1]);
		sketch.send(
			{ type: portType, port: port2 } as Extract<
				SketchWorkerMessage,
				{ type: 'gltf-port' | 'panorama-port' | 'task-port' }
			>,
			[port2],
		);
		watchWorkerError(worker, (message) => {
			worker.terminate();
			forget(worker);
			sketch.send(failedOf(message || 'its script did not load'));
		});
	};
	/** Ends the engine after a lost GPU, with an error that says why and what the engine drew with. */
	const gpuLost = (thread: string, reason: string, facts: LossFacts) => {
		forgetWorkerProbe();
		const { cause, losses, milliseconds } = facts;
		const gpu: GpuLoss = {
			cause,
			losses,
			preset: mode.preset,
			renderScale: Atomics.load(views.slots, Slot.RenderScale) / 1000,
		};
		if (milliseconds !== undefined) gpu.milliseconds = Math.round(milliseconds);
		const heavy =
			cause === 'too-heavy'
				? ` The scene is too heavy for this GPU, which had worked on one frame for ${gpu.milliseconds} ms.`
				: '';
		onFailure(new EngineError('E1302', `${thread} lost its GPU: ${reason}.${heavy}`, true, gpu));
	};
	const events: WorkerEvents = {
		sketchMessage: onSketchMessage,
		probePixel: (x, y) =>
			probeFrame === undefined
				? Promise.reject(new Error('the engine reads no frame yet'))
				: probeFrame(x, y),
		sketchError: onSketchError,
		frameStopped(message) {
			stopCause = message;
		},
		failure: onFailure,
		gpuLost,
		gpuChange: gpuChanged,
		shaderRefused: (error) => pathRefused(error, false),
		assetProgress: (phase, done, total, figures, group) => {
			const stage = phase === 'decode' ? 'texture-decode' : 'texture-upload';
			const progress: StartupProgress = { done, total, unit: 'textures', ...figures, group };
			textureWatch.report(group ?? 'first-view', figures?.fraction, figures?.current);
			if (swapProgress) swapProgress(stage, progress);
			else onProgress(stage, progress);
		},
		resident: (group) => {
			// The first view's residency ends the uploads that the first frame waits for.
			if (header) marks.update(header);
			residentGroups.reached(group);
			live?.resident(group);
		},
		groupNamed: (group, id) => live?.named(group, id),
		groupLoads: (loading) => live?.loads(loading),
		residentFull: (group) => {
			if (header) marks.update(header);
			residentGroups.reachedFull(group);
		},
		texturesResident: () => {
			textureWatch.resident();
			if (header) marks.update(header);
			texturesResident.reached();
		},
		built: () => {
			if (workFailed) return;
			marks.mark('scene-built', performance.now());
			sceneBuilt.reached();
		},
		calibrating: (done, total, preset, waits) => {
			followBuilds();
			if (Atomics.load(slots, Slot.Running) !== 0) calibration?.report(done, total, preset, waits);
		},
		settled: () => {
			followBuilds();
			if (workFailed) return;
			marks.mark('settled', performance.now());
			pipelineProgress?.finish();
			sceneSettled.reached();
		},
		workFailed: (detail) => {
			workFailed = true;
			// The scene never settles now, so no last report ends the count of pipeline builds. A
			// texture stall leaves the scene free to settle once memory frees, and that ends it.
			pipelineProgress?.stop();
			const error = new EngineError('E1448', detail);
			settleFailure ??= error;
			sceneBuilt.failed(error);
		},
		setupStarted: DEV
			? () => {
					setupStarted = true;
				}
			: undefined,
		textureStall: (error) => {
			console.error(error);
			settleFailure ??= error;
			texturesResident.failed(error);
			sceneBuilt.failed(error);
			residentGroups.failed(error);
		},
		settledFailed: () => {
			if (settleFailure) sceneSettled.failed(settleFailure);
		},
		swapStage: (id, stage) => {
			if (swapWaiter?.id === id) swapWaiter.stage(stage);
		},
		swapDone: (id) => {
			if (swapWaiter?.id === id) swapWaiter.done();
		},
		swapError: (id, message, code) => {
			if (swapWaiter?.id !== id) return;
			// The worker's message carries its code and fix; rebuild the error from it when possible.
			swapWaiter.error(errorOfMessage(message) ?? new EngineError(code ?? 'E1405', message));
		},
		swapCancelled: (id) => {
			if (swapWaiter?.id === id) swapWaiter.cancelled();
		},
		// The page applies the settings that it owns: the pixel ratio cap and the pixel limit size
		// the canvas. The engine's mode reports the preset and the calibration's result, which the
		// page stores for later starts.
		quality: (update) => {
			// Lasting headroom at the stored preset: the next start calibrates again.
			if (update.room) {
				calibrationStore?.markRoom();
				return;
			}
			if (update.settledScale !== undefined) {
				calibrationStore?.markScale(update.preset, update.settledScale);
				return;
			}
			canvasWatch?.setCaps({ preset: update.preset, settings: update.settings, raised });
			mode.preset = update.preset;
			// A preset that the sketch asked for is the visitor's own choice, which its next start
			// runs without the engine measuring again.
			if (update.choice !== undefined) {
				savePresetChoice(gameKey, update.choice);
				runsCalibrated = update.choice === 'auto' && calibrationStore?.settled === true;
				notePlay();
			}
			if (update.check) {
				if (update.checked) mode.presetCheck = update.check;
				calibrationStore?.save(update.check, update.checked === true);
				runsCalibrated = calibrationStore?.settled === true;
				if (update.checked) notePlay();
			}
			if (update.checked) {
				// The crash note covers the first seconds of play at the preset that the calibration chose.
				if (calibration?.end(update.preset)) marker?.endAfter(Promise.resolve(), undefined, lived);
				endCheck();
			}
		},
		pipelineList: hearPipelineList,
		stats: (show) => statsSwitch.show(show),
		labelSlot: (id, table, slot, generation) => pageLabels?.setSlot(id, table, slot, generation),
		jobsWanted: (count) => growJobs?.(count),
		gltfWorker: () => {
			gltfHelper?.terminate();
			gltfHelper = undefined;
			startSharedWorker(
				newGltfWorker,
				'gltf-port',
				(message) => ({ type: 'gltf-failed', message }),
				(worker) => {
					gltfHelper = worker;
				},
				(worker) => {
					if (gltfHelper === worker) gltfHelper = undefined;
				},
			);
		},
		panoramaWorker: () => {
			panoramaHelper?.terminate();
			panoramaHelper = undefined;
			startSharedWorker(
				newPanoramaWorker,
				'panorama-port',
				(message) => ({ type: 'panorama-failed', message }),
				(worker) => {
					panoramaHelper = worker;
				},
				(worker) => {
					if (panoramaHelper === worker) panoramaHelper = undefined;
				},
			);
		},
		taskWorker: () => {
			taskHelper?.terminate();
			taskHelper = undefined;
			startSharedWorker(
				newTaskWorker,
				'task-port',
				(message) => ({ type: 'task-failed', message }),
				(worker) => {
					taskHelper = worker;
				},
				(worker) => {
					if (taskHelper === worker) taskHelper = undefined;
				},
			);
		},
		holdScript: (result) => {
			scriptResult = result;
		},
		// A recovered worker is not a failure, so the page hears it here and in the console, never
		// through onFailure.
		workerRestart: (role, script) => {
			console.warn(
				`null3D: the ${role} worker did not load its script at ${script}, so the engine started a second copy.`,
			);
			options.onWorkerRetry?.(role, script);
		},
		replay: (result) => {
			replayResult = result;
		},
		recording: (bytes) => {
			for (const resolve of recordingWaiters.splice(0)) resolve(bytes);
		},
	};
	/** Starts job workers up to a count, once the core is ready to hand them. */
	let growJobs: ((count: number) => void) | undefined;
	/** The page's labels, once the page knows which thread draws. */
	let pageLabels: PageLabels | undefined;
	/** The page's video calls, which load the video support's code at their first call. */
	let videos: PageVideoCalls | undefined;

	const jobWorkers = threaded
		? jobWorkerCount(switches.jobs, navigator.hardwareConcurrency ?? 1)
		: 0;
	const control = createControlBuffer(
		threaded,
		labelCapacity(options.maxLabels),
		labelCapacity3d(options.maxLabels3d),
	);
	const expectedObjects = expectedObjectCount(options.expectedObjects);
	const metrics = createMetricsBuffer(threaded, jobWorkers);
	header = new MetricsReader(metrics);
	// The frame figures go on the page as the start makes them, so a test tool can time a start
	// that stalls before it publishes anything, and read the sketch's growth, the first draw's
	// pipelines and the first frame beside the steps it has noted.
	(globalThis as { __null3dMetrics?: ArrayBufferLike }).__null3dMetrics = metrics;
	const views = controlViews(control);
	const { slots } = views;
	// A page that records its shader words or that the shader tools check writes its live loading
	// state on the canvas, so the tool waits for the page's loads and pipelines rather than for its
	// guesses. No other page, benchmarks included, runs the loop.
	if (writesLiveLoading(switches)) {
		live = new LiveLoading(options.canvas, slots);
		live.start();
	}
	if (switches.replayDelay !== undefined)
		Atomics.store(slots, Slot.ReplayDelayMs, switches.replayDelay);
	if (switches.digest)
		Atomics.store(slots, Slot.DigestLists, switches.digest === 'fault' ? DIGEST_FAULT : DIGEST_ON);
	if (DEV && switches.bounceCounts) Atomics.store(slots, Slot.BounceCounts, 1);
	// Hold mode, a replay and the image tests draw each frame as it is: a still view there must not
	// accumulate or rest, so a captured frame is the frame the sketch drew once.
	if (
		!switches.still ||
		options.still === false ||
		options.hold !== undefined ||
		switches.hold !== undefined ||
		switches.replay !== undefined ||
		switches.upscale
	)
		Atomics.store(slots, Slot.StillOff, 1);
	if (switches.upscale) Atomics.store(slots, Slot.Upscale, switches.upscale);
	if (DEV && switches.cloudReference) Atomics.store(slots, Slot.CloudReference, 1);
	const statsSwitch = new StatsSwitch(() => ({
		canvas: options.canvas,
		metrics,
		threads: engineThreads,
		sources: {
			tier,
			preset: () => mode.preset,
			renderScaleThousandths: () => Atomics.load(slots, Slot.RenderScale),
			wasmBytes: () => memoryBytes(wasmMemory) ?? 0,
			materials: () => Atomics.load(slots, Slot.MaterialsTaken),
		},
		sharedMemory: threaded,
		maxTargetFps: maxTarget,
		gpuFeatures,
		mode,
		features: () => features,
	}));
	Atomics.store(slots, Slot.Running, 1);
	/**
	 * The thread that draws, unless the probe finds that a worker cannot draw here. In low-latency
	 * mode the thread that runs the sketch draws too.
	 */
	let renderThread: EngineMode['renderThread'] =
		latency === 'single' || switches.renderOnMain
			? 'main'
			: latency === 'low'
				? sketchOnPage
					? 'main'
					: 'sketch-worker'
				: 'render-worker';
	// A canvas that an engine before drew on keeps the thread that drew: the page, whose context it
	// has, or the worker that it moved to, which the page can never take it back from.
	if (canvasHold.pageContext && renderThread !== 'main') {
		latency = 'pipelined';
		renderThread = 'main';
	}
	const movedTo = canvasHold.movedTo;
	if (movedTo === 'render' && renderThread === 'sketch-worker') {
		latency = 'pipelined';
		renderThread = 'render-worker';
	}
	const drawingRole =
		renderThread === 'render-worker'
			? 'render'
			: renderThread === 'sketch-worker'
				? 'sketch'
				: undefined;
	if (movedTo && movedTo !== drawingRole)
		throw new EngineError(
			'E1419',
			`createEngine() got a canvas whose ${movedTo} worker drew for an engine before, and this engine draws ${renderThread === 'main' ? 'on the page' : 'in its sketch worker'}. Start it with the same options as that engine, or on a new canvas element`,
		);
	// A page that draws loads the renderer while the core downloads too. When the probe finds that a
	// worker cannot draw here, the page loads it as soon as the probe ends.
	let drawModule = renderThread === 'main' ? loadDrawModule() : undefined;
	/** The worker that keeps the canvas from an engine before, which draws for this one. */
	const keptWorker = movedTo ? takeParkedWorker(options.canvas, canvasHold) : undefined;
	// With worker threads the page starts the workers now. A live sketch's worker imports the sketch
	// module as soon as its script runs, while the core downloads. In hold mode, a replay and a
	// recording it imports the module only after it has started the core and the runner, so the page
	// gets the module into the browser's cache meanwhile. A live start leaves that download to the
	// worker's own import, which a second request of the same file would only delay, or double where
	// the browser does not join two requests of one file.
	const threads = threaded
		? startWorkers(
				!sketchOnPage,
				renderThread === 'render-worker',
				events,
				keptWorker && movedTo && { worker: keptWorker, role: movedTo },
			)
		: undefined;
	if (threads?.sketch) {
		// In low-latency mode the sketch worker draws, so it loads the renderer now too.
		if (renderThread === 'sketch-worker') threads.sketch.send({ type: 'load-renderer' });
		if (moduleFirst)
			threads.sketch.send({ type: 'load-sketch', url: sketchUrl, pageUrl: pageUrl ?? sketchUrl });
		else prefetch(sketchUrl);
	}
	// The job workers start later, as the sketch's tasks and frames ask for them, and a setup that
	// loads a model asks at once. Their script downloads now, so the first of them start from the
	// browser's cache.
	if (jobWorkers > 0) {
		const jobScript = workerScriptOf(() => newJobWorker(0));
		if (jobScript) prefetch(jobScript.href);
	}

	// What the start sets up, which a stop takes down again, from any point of the start.
	let coreMemory: WebAssembly.Memory | undefined;
	/** The engine's WebAssembly memory as the page sees it, once the core has loaded. */
	let wasmMemory: WebAssembly.Memory | undefined;
	/** The GPU features or WebGL2 extensions that the engine found, once it has probed the device. */
	let gpuFeatures: readonly string[] = [];
	let memoryKey: MemoryKey | undefined;
	/** True while the page's own core starts in the shared memory. */
	let pageCoreStarting = false;
	let canvasWatch: CanvasWatch | undefined;
	/** The page's input capture, which exists only while the engine takes input from the page. */
	let input: ReturnType<typeof captureInput> | undefined;
	/** True once `engine.requestPointerLock` took the lock, which the engine then gives back as it stops. */
	let tookLock = false;
	let stopPreferences: (() => void) | undefined;
	let stopDisplay: (() => void) | undefined;
	let rendererHost: EngineWorker | undefined;
	/**
	 * The glTF worker that parses the sketch thread's models. The page starts it and ends it: a
	 * worker that a worker starts is a child of that worker, and Chrome can leave the parent attached
	 * when a stop ends both.
	 */
	let gltfHelper: Worker | undefined;
	/**
	 * The panorama worker that reads the sketch thread's HDR files and images of pixels. The page
	 * starts it and ends it for the same reason as the glTF worker.
	 */
	let panoramaHelper: Worker | undefined;
	/**
	 * The task worker that runs the sketch thread's tasks where no job worker takes them. The page
	 * starts it and ends it for the same reason as the glTF worker.
	 */
	let taskHelper: Worker | undefined;
	/** The job workers that got the core, which a stop waits for. */
	let jobsWithCore: readonly EngineWorker[] = [];
	// While the browser measures the page's memory, this engine's idle job workers run their
	// threads' tasks, so the measurement never waits on a blocked thread.
	const removeMeasurementRelease = addMeasurementRelease(() =>
		coreMemory ? yieldJobWorkers(coreMemory, slots) : () => {},
	);
	/** The sketch worker and the render worker once they got the core, which a stop asks to stop. */
	const withCore = new Set<EngineWorker>();
	/** The worker that holds the canvas, or will once the start moves it there. */
	let canvasWorker = movedTo === 'render' ? threads?.render : movedTo ? threads?.sketch : undefined;
	let localDrawing: Drawing<Renderer> | undefined;
	/** What the page started for its renderer right after the probe, until the renderer takes it. */
	let pageEarly: Promise<EarlyStart | undefined> | undefined;
	let localRunner: SketchRunner | undefined;
	/** Sends the sketch a message, here where the page runs it, or through its worker. */
	const sendToSketch = (name: string, data: unknown, transfer: Transferable[] = []) => {
		if (localRunner) localRunner.receive(name, data);
		else threads?.sketch?.send(['post', name, data], transfer);
	};
	// The sketch asks for a video's frames from its setup, before the page registers the video, so
	// the calls wait for the code and then run in the order that the page and the sketch made them.
	let videoSupport: PageVideos | undefined;
	let videoSupportLoading: Promise<void> | undefined;
	let videoSupportStopped = false;
	const videoCalls: (() => void)[] = [];
	const loadVideoSupport = (): void => {
		if (videoSupport || videoSupportStopped) return;
		videoSupportLoading ??= import('./videos').then(({ PageVideos }) => {
			if (videoSupportStopped) return;
			videoSupport = new PageVideos(sendToSketch);
			for (const call of videoCalls.splice(0)) call();
		});
	};
	videos = {
		register(video, options) {
			let stop: (() => void) | undefined;
			let stopped = false;
			const call = () => {
				if (!stopped) stop = videoSupport?.register(video, options);
			};
			if (videoSupport) call();
			else videoCalls.push(call);
			loadVideoSupport();
			return () => {
				stopped = true;
				stop?.();
			};
		},
		follow(name, follow) {
			const call = () => {
				videoSupport?.follow(name, follow);
			};
			if (videoSupport) call();
			else videoCalls.push(call);
			loadVideoSupport();
		},
		dispose() {
			videoSupportStopped = true;
			videoCalls.length = 0;
			videoSupport?.dispose();
		},
	};
	/**
	 * The page's core, when the page runs the sketch. The page keeps the single-threaded build's core
	 * for the next engine it starts. The threaded build's core lives in the engine's own shared
	 * memory, so each engine starts a core of its own.
	 */
	let localCore: CoreGlue | undefined;
	/** The job workers' task ports that the page's on-demand loader uses, when the page runs the sketch. */
	let jobTaskHost: JobTaskHost | undefined;
	let stopping: Promise<void> | undefined;
	/** The marker of a start that may crash the tab, which the start sets once it knows the tier. */
	let markerSet = false;
	/**
	 * Ends the job workers' loops at once. A page that leaves without stopping the engine, such as a
	 * page in a frame that goes away, does it too, because the browser then stops the workers
	 * wherever they are.
	 */
	const stopJobs = () => {
		if (coreMemory) stopJobWorkers(coreMemory, slots);
	};
	const stopJobsAsPageLeaves = () => {
		stopJobs();
		waitForJobWorkersToLeave(slots);
	};
	/**
	 * Gives the GPU back while the browser keeps the page in its back/forward cache, and takes a new
	 * device when the page shows again, as after a GPU loss. Without it, the cached page holds every
	 * texture and buffer, and a phone or tablet can lack the memory for the next page: a repeat
	 * visit of the same page meets the cached one's GPU memory (D-390). The engine listens only where
	 * it keeps texture copies, which bring every map back on the new device.
	 */
	const pageCached = (event: PageTransitionEvent) => {
		if (!event.persisted) return;
		const cached = event.type === 'pagehide';
		if (!localDrawing) rendererHost?.send({ type: 'page-cache', cached });
		else if (cached) localDrawing.enterPageCache();
		else void localDrawing.leavePageCache();
	};
	/** On the dev server, hands each hot update of WGSL to the thread that runs the sketch. */
	const updateShaders = (event: Event) => {
		const updates = (event as CustomEvent<readonly WgslUpdate[]>).detail;
		if (localRunner) localRunner.updateShaders(updates);
		else threads?.sketch?.send({ type: 'wgsl', updates });
	};
	/**
	 * Stops every loop and then the workers, and wakes each thread that waits, so it sees the stop.
	 * It works from any point of the start. Then it drops the page's engine, lets go of the page's
	 * threaded core, and leaves the canvas to the next engine: a worker that holds it stays, without
	 * the core and the GPU device, unless it failed. A second call returns the first call's promise.
	 */
	const stop = () => {
		if (DEV) stopEarlyAddons?.();
		stopping ??= (async () => {
			holder.beginStop();
			Atomics.store(slots, Slot.Running, 0);
			// A thread that checked the slots just before the stop and is about to wait on one finds
			// its value changed, so it never sleeps through the stop.
			Atomics.store(slots, Slot.JobsReady, 1);
			Atomics.store(slots, Slot.Paused, 2);
			stopJobs();
			removeMeasurementRelease();
			globalThis.removeEventListener?.('pagehide', stopJobsAsPageLeaves);
			globalThis.removeEventListener?.('pagehide', pageCached);
			globalThis.removeEventListener?.('pageshow', pageCached);
			globalThis.removeEventListener?.(WGSL_UPDATE_EVENT, updateShaders);
			statsSwitch.show(false);
			calibration?.end();
			for (const slot of [
				Slot.Running,
				Slot.FramesTaken,
				Slot.Paused,
				Slot.JobsReady,
				Slot.PipelinesBuilt,
				Slot.FramePipelinesBuilt,
			])
				notifySlot(slots, slot, threads?.sketch?.handle);
			await localDrawing?.stop();
			// A start that stops before the page's renderer took its early device destroys it.
			void pageEarly?.then((early) => early?.release());
			localRunner?.dispose();
			videos?.dispose();
			input?.listen(false);
			// A stopped engine reads no input, so it gives back a lock that its input read or that it
			// took. With input off it took none, and a lock on the canvas is the page's own.
			if (
				(input !== undefined || tookLock) &&
				globalThis.document?.pointerLockElement === options.canvas
			)
				document.exitPointerLock();
			canvasWatch?.listen(false);
			stopPreferences?.();
			stopDisplay?.();
			live?.stop();
			// A start that fails or stops has not crashed the tab.
			if (markerSet) marker?.end();
			playNote?.end();
			const waitFor = jobsWithCore.map((job) => job.stopped());
			// The sketch worker runs the sketch's onDestroy, and the worker that draws destroys its GPU
			// objects and its device, before each answers. The worker that keeps the canvas answers
			// once its GPU has finished the frames that it was given: on WebGL2 the context's release
			// waits for them. A slow GPU takes longer for those than the other workers' timeout, and a
			// canvas whose worker missed its answer is lost for good, so it has a longer limit.
			let canvasAnswer: Promise<void> | undefined;
			for (const worker of withCore) {
				if (jobsWithCore.includes(worker)) continue;
				const answer = worker.stopDrawing();
				if (worker === canvasWorker) canvasAnswer = answer;
				else waitFor.push(answer);
			}
			const [, canvasAnswered] = await Promise.all([
				stopWorkers(allWorkers(threads), waitFor, canvasWorker),
				canvasAnswer ? settleWithin(canvasAnswer, DRAWING_STOP_LIMIT_MS) : true,
			]);
			// The glTF, panorama and task workers belong to the page, which outlives this engine, so
			// the stop ends them here rather than from the sketch thread that asked for them.
			gltfHelper?.terminate();
			gltfHelper = undefined;
			panoramaHelper?.terminate();
			panoramaHelper = undefined;
			taskHelper?.terminate();
			taskHelper = undefined;
			// A channel's ports keep the engine's closures alive while they stay open: a port with a
			// listener is a pending activity, which the page never collects. The engine has stopped, so
			// close both ends and let go of the channels.
			for (const { port1, port2 } of channels) {
				port1.close();
				port2.close();
			}
			channels.length = 0;
			leaveCanvas(canvasAnswered);
			// The render worker may have been inside a frame when the engine stopped, replaying a draw
			// list that the page's engine holds, so the engine stays until that worker has stopped.
			localCore?.destroyEngine();
			// The job workers have left the job system, so the page's threaded core has no more work,
			// and the browser can free the engine's memory once the page lets go of the core and of the
			// loader's call into it.
			clearJobTasks(jobTaskHost);
			if (threaded) localCore?.releaseInstance();
			release();
			keepCoreMemory();
		})();
		// The stop has begun, its slots written, before the stop handlers hear of it.
		endDrawing();
		return stopping;
	};
	/** Keeps the memory of a loaded core that no thread got. */
	const keepLoadedMemory = ({ memory, memoryKey }: LoadedCore) => {
		if (memory && memoryKey) keepMemory(memory, memoryKey);
	};
	/**
	 * Keeps the threaded core's memory for the page's next engine once no thread of this engine can
	 * run in it: every thread that got the core answered the stop, and the page's own core is not
	 * still starting. A memory that no thread got yet, from a start that ended first, is kept too.
	 */
	const keepCoreMemory = () => {
		if (!coreMemory) {
			void coreLoad.then(keepLoadedMemory, () => undefined);
			return;
		}
		const left = [...jobsWithCore, ...withCore].every((worker) => worker.cleanStop);
		if (memoryKey && left && !pageCoreStarting) keepMemory(coreMemory, memoryKey);
	};
	/**
	 * Leaves the canvas to the next engine. A worker that holds it and answered the stop, or never
	 * got this engine's core, stays with it; one that failed, or did not answer within its limit,
	 * ends, and the canvas with it. `answered` is false when the stop's wait for it ran out.
	 */
	const leaveCanvas = (answered: boolean) => {
		if (!canvasWorker || !canvasHold.movedTo) return;
		if (withCore.has(canvasWorker) && !canvasWorker.cleanStop) {
			canvasWorker.terminate();
			const role = canvasHold.movedTo;
			if (answered) canvasHold.dead = `its ${role} worker did not stop cleanly`;
			else {
				canvasHold.dead = `its ${role} worker did not answer the stop within ${DRAWING_STOP_LIMIT_MS / 1000} s`;
				// Nothing else reports this: the engine has stopped, and its failure handlers have
				// heard nothing, since the worker only stopped answering.
				console.warn(
					`null3D: destroy() ended the ${role} worker, which did not answer the stop within ${DRAWING_STOP_LIMIT_MS / 1000} s, as on a GPU that hangs. No engine can draw on this canvas again: put a new canvas element in its place.`,
				);
			}
			return;
		}
		canvasWorker.send({ type: 'park' } satisfies RendererRequest);
		canvasWorker.detach();
		parkWorker(options.canvas, canvasHold, canvasWorker.handle, canvasHold.movedTo);
	};
	startTried = true;
	try {
		const report = await abortable(
			probeCapabilities(
				powerPreference,
				presetRequest.hints,
				{
					multiDraw: switches.multiDraw,
					floatReadback: switches.floatReadback,
				},
				signal,
			),
			signal,
		);
		const probeMs = performance.now() - startedAt;
		// A path that the engine chooses by itself gives way to WebGL2 after a start where the GPU
		// refused a shader of the engine. A held frame and a replay keep to the engine's first choice. A
		// development build keeps nothing beyond the page: a shader that its author is repairing gets
		// its next try on the same path when the page loads again.
		const pathStore =
			requested === 'auto' && hold === undefined && replay === undefined
				? new PathStore(sketchUrl, pathConditions(report), DEV ? null : undefined)
				: undefined;
		const found = pathStore?.read();
		if ((found !== undefined || requested === 'webgl2') && canvasHold.webgpu === 'refused')
			throw new EngineError(
				'E1419',
				'createEngine() got a canvas that drew with WebGPU, which can never draw with WebGL2. The GPU refused a shader on WebGPU, so this start needs WebGL2. Put a new canvas element in its place',
			);
		// A canvas that drew with WebGPU until its engine stopped keeps that path, for a refusal that
		// another start met or that only left some objects out: it can draw with no other.
		const refusal = canvasHold.webgpu === undefined ? found : undefined;
		// After starts that crashed on WebGPU, WebGL2 comes first, unless the page names a GPU path.
		const safeGpu =
			refusal !== undefined
				? 'webgl2'
				: requested === 'auto'
					? crashTier(history.crashed, history.lastTier)
					: undefined;
		const pickTier = (inWorker: boolean) =>
			(safeGpu && chooseTier(report, safeGpu, inWorker)) || chooseTier(report, requested, inWorker);

		let choice = pickTier(renderThread !== 'main');
		let renderFallback: RenderFallback | null = null;
		if (!choice && renderThread !== 'main' && !movedTo) {
			// Worker rendering is unavailable here, so the page draws while the sketch worker computes
			// the frames, in pipelined mode. Low latency needs the sketch worker to draw.
			renderFallback = 'failure' in report.worker ? report.worker.failure : 'no-surface';
			if (DEV && !warnedFallback) {
				warnedFallback = true;
				console.warn(
					`null3D: the page draws instead of a worker, because ${fallbackText(report)}. The page's thread then shares its time with the drawing until the page reloads. engine.mode.renderFallback and engine.report.worker give the reason.`,
				);
			}
			if (DEV && latency === 'low')
				console.warn(
					'null3D: low latency needs a worker that draws, and this browser cannot draw in a worker. The engine runs in pipelined mode, and the page draws.',
				);
			latency = 'pipelined';
			renderThread = 'main';
			choice = pickTier(false);
			threads?.render?.terminate();
			if (threads) threads.render = undefined;
			drawModule ??= loadDrawModule();
		}
		if (!choice) throw noTierError(report, requested, renderThread !== 'main');
		tier = choice.tier;
		announceGpuPath(tier);
		const path = pathOfTier(tier);
		if ((await firstPath) !== path) {
			otherCore.abort();
			void coreLoad.then(keepLoadedMemory, () => undefined);
			coreLoad = awaitLater(loadCoreFor(path));
		}
		if (tier !== 'webgl2') {
			if (chooseTier(report, 'webgl2', renderThread !== 'main')) chosenPath = pathStore;
		} else if (refusal !== undefined)
			console.warn(
				`null3D: this start draws with WebGL2, because the GPU refused a shader of the engine on WebGPU in an earlier one. A later visit tries WebGPU again. engine.mode.webgpuRefusal gives the reason: ${refusal}`,
			);
		const { forceCompat } = choice;
		// Where the page draws, it moves the label elements right after each frame it draws.
		const labels = new PageLabels(views, renderThread === 'main');
		pageLabels = labels;
		const chosen = choosePreset(presetRequest, tier);
		// A preset that the visitor picked in the sketch's controls belongs to this sketch on this
		// browser. It replaces the engine's own choice, capped by the GPU path and still lowered by a
		// crashed start, and no calibration measures it: the visitor's choice stands.
		const visitorChoice =
			choiceAllowed && !switches.freshCheck ? readPresetChoice(gameKey) : undefined;
		const chosenByVisitor = visitorPreset(visitorChoice, tier, history.crashed);
		// The engine calibrates a preset that it chose itself, with no pick of the player. A preset
		// that the page, a switch, the player or hold mode fixes stays as it is.
		const choosesItself = choiceAllowed && chosenByVisitor === undefined;
		// A game keeps its calibration's result, and calibrates again from it after lasting headroom
		// or once it is old. A start after a crash runs what is stored, a preset lower as any other
		// choice, and leaves the calibration to a start after a clean one. A start at the player's
		// pick leaves the result alone: its crash is not the result's.
		const firstRunParts = firstRun && (await abortable(firstRun, signal));
		// The preset at which the game seems to have died in this tab, which takes its note out.
		const died = firstRunParts?.takePlayEnd(gameKey, kind !== 'desktop');
		if (firstRunParts) {
			const store = new firstRunParts.CalibrationStore(gameKey, { tier });
			calibrationStore = store;
			// The calibration waits for the scene's pipelines, and its frames build those of the
			// other presets ahead, so from its first report its stage counts the start's wait. The
			// pipeline stage then ends with no last report, and the stages never go back.
			calibration = new firstRunParts.CalibrationProgress(
				(progress) => {
					pipelineProgress?.stop();
					onProgress('calibration', progress);
				},
				options.calibrationScreen === false ? undefined : options.canvas,
				{
					began: () => {
						store.begin();
						runsCalibrated = false;
						notePlay();
						marker?.begin(NO_HISTORY, tier);
					},
					froze: () => store.keepHeld(),
					ended: () => store.drop(),
				},
			);
			playNote = new firstRunParts.PlayNote(gameKey);
		}
		const calibrateTo = calibrationCeiling(presetRequest.hints, tier);
		const small = smallTablet(hints);
		// The `?tier=off` switch keeps the governor out of the tier, and a start keeps its values.
		const lowestAllowed = switches.lowestTier !== 'off';
		const plan = calibrationStore?.plan(history, died, {
			chooses: choosesItself,
			fresh: switches.freshCheck,
			replays: replay !== undefined,
			from: chosen,
			ceiling: calibrateTo,
			waitsForRoom: small && lowestAllowed,
		});
		const calibrated = plan?.result;
		runsCalibrated = calibrated !== undefined;
		const calibrates = plan?.calibrates === true;
		// A calibration that goes on from an unfinished one begins at the preset that held there.
		const planned =
			calibrationStore && plan
				? firstRunParts?.calibrationStart(calibrationStore, plan, choosesItself, calibrateTo)
				: undefined;
		const resumes = planned?.calibrationResumes;
		const kept = choosesItself
			? calibrated?.check
			: switches.freshCheck
				? undefined
				: calibrationStore?.result;
		const automatic = kept
			? afterCrashes(withinTier(checkedPreset(kept), tier), calibrated?.crashes ?? 0)
			: uncheckedPreset(presetRequest, tier, resumes);
		const preset = choosesItself ? automatic : (chosenByVisitor ?? chosen);
		const chosenForSettings = chosenByVisitor ?? chosen;
		// Occlusion culling on the GPU needs WebGPU's compute passes. Phones and tablets run it only
		// when the page asks.
		const gpuOcclusion =
			tier === 'webgl2' ? false : gpuOcclusionChoice(kind, pageSettings.gpuOcclusion);
		// A start that crashed the tab twice begins in the lowest tier, as a page's switch does: the
		// engine has already lowered the preset, and the tier is the last step down (D-382). So does a
		// start whose stored calibration ran Low far below its target. A calibration measures Low at
		// the whole render scale, so a start that calibrates again begins outside the tier. A small
		// tablet with no stored result begins in the tier too, whoever chose Low: a heavy scene's
		// first frame at the whole scale can take longer than the GPU's driver allows, which ends the
		// page's GPU. The `?preset=` switch and hold mode keep Low's own picture for a test.
		const crashed = switches.preset === undefined && crashLowest(history.crashed);
		const startLowest =
			lowestAllowed &&
			(switches.lowestTier === 'lowest' ||
				crashed ||
				(!calibrates &&
					(slowLowest(calibrated?.check) ||
						(small &&
							hold === undefined &&
							replay === undefined &&
							switches.preset === undefined &&
							startsUnmeasured(preset, calibrated?.check)))));
		const optionsAfterTier = {
			...pageSettings,
			gpuOcclusion,
			governor: governorRuns(kind, startLowest),
		};
		const tierSettings = startLowest
			? { ...optionsAfterTier, ...lowestTierSettings(tier, small, optionsAfterTier) }
			: optionsAfterTier;
		const caps = { textureCapMiB, smallTablet: small, raised };
		const quality: QualityStart = {
			preset,
			settings: checkedSettings(chosenForSettings, preset, tierSettings, tier, caps),
			options: tierSettings,
			optionsAfterTier,
			...caps,
			keepCopies: keepTextureCopies,
			highest: withinTier('ultra', tier),
			choice: visitorChoice ?? presetRequest.wanted,
			automatic,
			...planned,
			calibrated: calibrates ? undefined : calibrated?.check,
			settledScale: calibrates ? undefined : calibrated?.scale,
			lowest: startLowest,
			afterCrashes: startLowest && crashed && switches.lowestTier !== 'lowest',
			lowestYields: startLowest && !crashed && switches.lowestTier !== 'lowest',
			lowestAllowed,
			tier,
		};
		mode = {
			build,
			latency: latency === 'pipelined' && sketchOnPage && renderThread === 'main' ? 'low' : latency,
			sketchThread,
			renderThread,
			jobWorkers,
			hold: hold ?? null,
			preset,
			presetCheck: calibrated?.check ?? null,
			calibrates,
			crashedStarts: history.crashed,
			webgpuRefusal: tier === 'webgl2' ? (refusal ?? null) : null,
			memoryMaximumMiB: threaded ? maximumMiB : null,
			renderFallback,
			keepTextureCopies,
		};
		notePlay();
		if (!calibrates) endCheck();
		/**
		 * The preset that the first frame draws at: the one the engine starts with, because its own
		 * calibration draws that frame before it can switch. The page can end on another preset, so
		 * the measurement keeps this one.
		 */
		const firstFramePreset = preset;
		/** Each engine thread's name and the roles it runs, for the frame figures. */
		engineThreads = [...threadRoles(mode)];
		// A recording run gathers the words of every thread that draws, and publishes them where the
		// tool that writes the build's list reads them.
		recording =
			switches.permutations === 'record'
				? new PermutationRecording(
						renderThread === 'render-worker'
							? 'render'
							: renderThread === 'sketch-worker'
								? 'sketch'
								: 'page',
					)
				: undefined;
		if (recording) for (const worker of allWorkers(threads)) worker.recording = recording;
		/**
		 * Ends the recording and lets the drawing thread answer with its words. A held page runs it
		 * once its frame has drawn the scene's pipelines, and a live page when the tool that records
		 * has driven the page through its states.
		 */
		const stopRecording = () => {
			if (!recording) return;
			if (renderThread === 'main') {
				recording.answered('page', stopRecordingPermutations());
				return;
			}
			const worker = renderThread === 'render-worker' ? threads?.render : threads?.sketch;
			worker?.send({ type: 'stop-recording' } satisfies RendererRequest);
		};
		// A live page has no held frame to end its recording, so the tool that records calls the
		// page's stop once the page has shown every state that it offers.
		if (recording && hold === undefined)
			(globalThis as { __null3dStopRecording?: () => void }).__null3dStopRecording = stopRecording;
		if (recording && renderThread === 'main') recordPermutations((word) => recording?.heard(word));
		if (renderThread === 'main') receiveMissingVariants(publishMissingWord);
		if (renderThread === 'main') receiveUnavailableShaders(publishUnavailableShader);
		// The dev server compares each word that the page draws with against the project's list.
		if (DEV && renderThread === 'main') reportPermutations(announcePermutationWord);
		// What the thread that draws needs besides its canvas, whichever thread that is.
		const rendererSetup: Omit<RendererSetup, 'canvas'> = {
			tier,
			forceCompat,
			powerPreference,
			fps: switches.fps,
			queue: switches.queue,
			displayChecks: switches.displayChecks,
			// A replay draws the frames it holds as a hold does: from the first frame that it made
			// every GPU object on, so that frame's creations reach the device before the last
			// frame draws with them.
			hold: hold !== undefined || replay !== undefined,
			glTiming: switches.glTiming,
			gpuSamples: switches.gpuSamples,
			digests: switches.digest !== undefined,
			preload: options.preload,
			// The recording run lists the words that the scene draws with, for a narrowed build.
			recordPermutations: switches.permutations === 'record',
			cloudSteps: quality.settings.cloudSteps,
		};

		const device = coreDevice(tier, report, {
			...switches,
			// The switch and the option can both only take the 8-bit path, and the switch wins.
			hdr: switches.hdr && options.hdr !== false,
			antialias: quality.settings.antialias,
			mobile: kind !== 'desktop',
			transparent: options.transparent === true,
			brightLight: options.hdrDisplay,
			depthPrepass: quality.settings.depthPrepass,
			largeWorld: options.largeWorld === true,
			leaveOut: switches.leaveOut ?? options.leaveOut,
			expectedObjects,
			gpuOcclusion: quality.settings.gpuOcclusion,
		});
		const shipped = shippedConditions(tier, device.shaderBits, preset);
		// A recording keeps the first frame's pipeline list with its words, so one run writes both
		// lists. A live start keeps the list of its first frame's pipelines, and builds the list that
		// the last start at the same preset kept as soon as the thread that draws can. A hold, a
		// replay and a recording of permutation words draw what they hold, so they neither read nor
		// keep one.
		if (recording) {
			recording.setPipelineTarget(sketchName(sketchUrl) ?? sketchUrl, shipped);
			rendererSetup.keepBuilds = true;
		}
		if (hold === undefined && replay === undefined && !rendererSetup.recordPermutations) {
			pipelineStore = new PipelineStore(
				sketchKey(sketchUrl),
				pipelineConditions(
					tier,
					device.shaderBits,
					preset,
					tier === 'webgl2'
						? undefined
						: device.brightest > 1
							? EXTENDED_FORMAT
							: (report.webgpu.preferredCanvasFormat ?? undefined),
				),
			);
			rendererSetup.keepBuilds = true;
			if (!switches.freshBuilds)
				rendererSetup.earlyBuilds =
					pipelineStore.read() ?? shippedPipelineList(sketchName(sketchUrl), shipped);
			// A start after enough stalls of earlier starts' builds ahead builds none.
			stallNote = new BuildStallNote(sketchKey(sketchUrl));
			stallNote.start(slots);
			orderNote = new BuildOrderNote();
			orderNote.start(slots);
		}
		// The GPU path and the device choose the renderers and the shader files that the thread that
		// draws loads first, and the GPU device that it asks for, so it starts them now, while the core
		// downloads.
		const drawingPreload: DrawingPreload = {
			tier,
			device,
			forceCompat,
			powerPreference,
			preload: options.preload,
		};
		const startFiles = startFilesFor(
			tier,
			device.shaderBits,
			(renderThread === 'render-worker'
				? 'render'
				: renderThread === 'sketch-worker'
					? 'sketch'
					: 'page') satisfies StartFileRole,
			options.preload,
		);
		// The setup asks for its custom materials' shaders only once it runs, after the core.
		const materialFiles = materialFilesFor(tier, device.shaderBits, sketchUrl);
		// A build without a list of its shaders names them in a file that the sketch reads only
		// while marked work holds the first frame, so no page downloads them at its start.
		const addresses = sketchAddresses(sketchUrl, pageUrl);
		if (sketchOnPage) prefetchStartFiles(materialFiles);
		else for (const file of materialFiles) prefetch(file);
		const shaderPreload: ShaderPreload = { type: 'load-shaders', ...drawingPreload, startFiles };
		if (renderThread === 'render-worker') threads?.render?.send(shaderPreload);
		else if (renderThread === 'sketch-worker') threads?.sketch?.send(shaderPreload);
		else if (drawModule) {
			prefetchStartFiles(startFiles);
			pageEarly = preloadDrawing(drawModule, drawingPreload);
		}

		const core = await abortable(coreLoad, signal);
		coreMemory = core.memory;
		memoryKey = core.memoryKey;
		onProgress('core');
		startPipelines();
		wasmMemory = core.memory;
		const capabilities: EngineCapabilities = {
			tier,
			sceneColorRounding:
				tier === 'webgl2'
					? report.webgl2.floatRenderTargets?.r11fG11fB10f?.roundsTowardZero === true
						? 'toward-zero'
						: report.webgl2.floatRenderTargets?.r11fG11fB10f?.roundsTowardZero === false
							? 'nearest'
							: null
					: report.webgpu.sceneColorRounding,
			threaded,
			features:
				tier === 'webgl2'
					? Object.keys(report.webgl2.extensions).filter((n) => report.webgl2.extensions[n])
					: report.webgpu.features,
			limits: tier === 'webgl2' ? {} : report.webgpu.limits,
			hdr: device.sceneColor !== FORMAT_CANVAS,
			hdrDisplay: device.brightest > 1,
			halfPrecision: (device.shaderBits & PERMUTATION_HALF) !== 0,
			maxInstances: maxInstances(device),
			maxMaterials: SIZE_MAX_MATERIALS,
			maxCanvasSize: maxCanvasSize(tier, report),
			depth: device.depth,
			directDraws: device.directDraws,
			drawPath: drawPath(tier, report, switches.direct).reason,
			vertexTextures: switches.noVertexTextures ? false : readsVertexTextures(tier, report),
		};
		gpuFeatures = capabilities.features;
		// Where the browser lacks Atomics.waitAsync, the threads wake each other with messages.
		const wakeByMessage = switches.wakeByMessage || !report.atomicsWaitAsync;
		setWakeByMessage(wakeByMessage);
		const handoff: CoreHandoff = {
			build,
			module: core.module,
			memory: core.memory,
			control,
			metrics,
			device: {
				...device,
				memoryMaximumMiB: threaded && !switches.hideMemoryMaximum ? maximumMiB : undefined,
			},
			wakeByMessage,
		};
		// Only a canvas that no engine used before may need its CSS size fixed: the fix resizes the
		// canvas, which a canvas in a worker refuses.
		const watch = watchCanvas(
			options.canvas,
			control,
			quality,
			capabilities.maxCanvasSize,
			!canvasHold.sized,
		);
		canvasHold.sized = true;
		canvasWatch = watch;
		watch.listen(true);
		// Hold mode keeps input out, so a held frame never depends on it. A page whose input another
		// library records turns it off, and then the engine adds no listener at all.
		const pageInput =
			hold === undefined && replay === undefined && options.input !== false
				? captureInput(options.canvas, control)
				: undefined;
		input = pageInput;
		pageInput?.listen(true);
		// A development build's sketch thread then says when the sketch relies on input.
		if (DEV && options.input === false) Atomics.store(slots, Slot.InputOff, 1);
		stopPreferences = watchPreferences(slots);
		// A worker that draws holds its frames to the display's rate, which only the page can measure.
		stopDisplay =
			renderThread !== 'main' && hold === undefined ? watchDisplay(slots, metrics) : undefined;

		let userPaused = false;
		let detached = false;
		const applyPause = () => {
			const paused = userPaused || detached;
			pageInput?.listen(!paused);
			// Counted before the flag clears, so the sketch's first step after the pause sees it.
			if (!paused && Atomics.load(slots, Slot.Paused) !== 0) Atomics.add(slots, Slot.Resumes, 1);
			Atomics.store(slots, Slot.Paused, paused ? 1 : 0);
			notifySlot(slots, Slot.Paused, threads?.sketch?.handle);
		};
		let draw: DrawModule | undefined;
		/**
		 * Draws on the page's thread from the draw lists in `memory`, with the renderer that the page
		 * loads for it. With a sketch, the page steps it before each draw. Texture images come into the
		 * page's table from that sketch, or through a port from the sketch worker.
		 */
		const drawOnPage = async (
			memory: WebAssembly.Memory | undefined,
			images: Pick<DrawingSetup, 'imageTable' | 'imagePort'>,
			sketch?: SketchRunner,
		) => {
			draw = await (drawModule ?? loadDrawModule());
			const early = await pageEarly;
			pageEarly = undefined;
			// The page's context stays with the canvas: an engine after this one draws on the page too.
			canvasHold.pageContext = true;
			if (tier !== 'webgl2') canvasHold.webgpu = 'drew';
			return draw.startDrawing({
				canvas: options.canvas,
				...rendererSetup,
				early,
				metrics,
				device,
				scene: memory && { memory, control },
				control,
				sketch,
				...images,
				presented: () => labels.update(),
				listBuilds: rendererSetup.keepBuilds ? hearPipelineList : undefined,
				fail: (reason, facts) => gpuLost('the page', reason, facts),
				gpuChanged,
				fault: (error) => onFailure(failureError('the drawing on the page', messageOf(error))),
				gpuError: (kind, message) => gpuError(events, 'the page', kind, message),
			});
		};

		if (threads && jobWorkers > 0) globalThis.addEventListener?.('pagehide', stopJobsAsPageLeaves);
		if (keepTextureCopies && hold === undefined) {
			globalThis.addEventListener?.('pagehide', pageCached);
			globalThis.addEventListener?.('pageshow', pageCached);
		}
		if (DEV) globalThis.addEventListener?.(WGSL_UPDATE_EVENT, updateShaders);

		/**
		 * Makes a port for each job worker that the engine may start, for the on-demand loader's
		 * tasks, and returns the other end of each, for the thread that runs the sketch. The job
		 * workers start as that thread asks for them: each gets the core and its port as it starts,
		 * and that thread then hears which of them run, so it sends its tasks only to those.
		 * A stop waits until each started job worker reports that it left the job system, which one
		 * without the core never does.
		 */
		const startJobs = (jobs: EngineWorker[]): MessagePort[] => {
			jobsWithCore = jobs;
			const taskPorts = Array.from({ length: jobWorkers }, () => channel());
			/** The job workers that started, by index, which the on-demand loader sends its tasks to. */
			const running: number[] = [];
			/**
			 * Tells the thread that runs the sketch which job workers run, in a new list each time. A
			 * sketch on this page reads the news itself, since no sketch worker carries it.
			 */
			const tell = () => {
				running.sort((a, b) => a - b);
				threads?.sketch?.send({ type: 'job-workers', running: [...running] });
				if (jobTaskHost) hearJobWorkers(jobTaskHost, [...running]);
			};
			growJobs = (count) => {
				// The sketch thread hears of each job worker as soon as it is ready, so its first task
				// runs on the first that is, and only on workers that run. A batch none of whose workers
				// started still says so once it has settled, so a task that waits for them goes to a
				// task worker instead. A batch that started no worker at all, because the browser
				// refused them or the engine is stopping, stays unheard: the thread then uses the
				// workers it asked for.
				let heard = false;
				const started = (index: number) => {
					heard = true;
					running.push(index);
					tell();
				};
				const starting: Promise<unknown>[] = [];
				for (let index = jobs.length; index < Math.min(count, jobWorkers); index++) {
					if (Atomics.load(slots, Slot.Running) === 0) break;
					const job = startJobWorker(index, slots, events, started);
					if (!job) break;
					jobs.push(job);
					const port = (taskPorts[index] as MessageChannel).port1;
					job.send({ type: 'init', ...handoff, index, taskPort: port }, [port]);
					starting.push(job.ready());
				}
				if (starting.length === 0) return;
				void Promise.allSettled(starting).then(() => {
					if (!heard) tell();
				});
			};
			return taskPorts.map((tasks) => tasks.port2);
		};
		/**
		 * Moves the canvas to the worker that draws, unless that worker kept it from an engine before.
		 * Returns the canvas to hand over, if any.
		 */
		const moveCanvas = (worker: EngineWorker, role: DrawingRole): OffscreenCanvas | undefined => {
			canvasWorker = worker;
			if (canvasHold.movedTo) return undefined;
			const canvas = options.canvas.transferControlToOffscreen();
			canvasHold.movedTo = role;
			if (tier !== 'webgl2') canvasHold.webgpu = 'drew';
			return canvas;
		};
		/** Hands the canvas and the core to the render worker, with the port that images come through. */
		const startRenderWorker = (render: EngineWorker, imagePort: MessagePort) => {
			const canvas = moveCanvas(render, 'render');
			render.send(
				{ type: 'init', ...handoff, canvas, ...rendererSetup, imagePort },
				canvas ? [canvas, imagePort] : [imagePort],
			);
			rendererHost = render;
			withCore.add(render);
		};

		marker?.begin(history, tier);
		markerSet = true;
		if (sketchOnPage) {
			// The page starts its core before the workers get theirs. The first core in a new shared
			// memory fills it with the core's data, and a core that starts while another fills it
			// waits, which the page's thread must never do.
			const coreStart = startCore(build, core.module, core.memory, undefined, core.path);
			pageCoreStarting = true;
			void coreStart
				.catch(() => undefined)
				.then(() => {
					pageCoreStarting = false;
				});
			const started = await abortable(coreStart, start.signal).catch((error: unknown) => {
				// A start that ends while the page's core starts lets go of that core once it has
				// started, or the core would keep the engine's memory.
				void coreStart.then(
					({ glue }) => threaded && glue.releaseInstance(),
					() => undefined,
				);
				throw error;
			});
			localCore = started.glue;
			// The page's own core comes from the same build as its JavaScript, so a version that
			// differs means the build mixed two engine files.
			checkEngineVersion('the engine core on the page', started.glue.engineVersion());
			const memory = started.memory as WebAssembly.Memory;
			wasmMemory = memory;
			const imageTable = new ImageTable();
			const render = threads?.render;
			// The page's on-demand loader sends its tasks to this engine's job workers; without them, it
			// starts a task worker. The job workers start as the tasks and the frames' parallel work
			// ask for them.
			const glue = started.glue;
			const wantJobs = jobAsker(jobWorkers, (count) => growJobs?.(count));
			jobTaskHost = {
				ports: threads ? startJobs(threads.jobs) : [],
				call: (index) => glue.callJobWorker(index),
				callDone: (index) => glue.jobWorkerCallDone(index),
				want: wantJobs,
			};
			setJobTasks(jobTaskHost);
			let imagePort: MessagePort | undefined;
			if (render) {
				// The setup can wait for frames of the render worker: in hold mode, for a warm-up, and
				// for the calibration. So a render worker that does not start ends the start at once.
				render.ready().catch((error: unknown) => start.abort(error));
				// Texture images and custom materials' shaders go from the page straight to the render
				// worker.
				const images = channel();
				imagePort = images.port1;
				startRenderWorker(render, images.port2);
			}
			const senders = drawingSenders(imageTable, slots, imagePort);
			const { SketchRunner, runPipelined } = await (runnerModule ?? loadRunnerModule());
			localRunner = new SketchRunner(
				(name, data) => onSketchMessage(name, data),
				metrics,
				{
					glue: started.glue,
					memory,
					control: views,
					keyCodes: KEY_CODES,
					jobWorkers,
					device,
					quality,
					applyQuality: events.quality,
					capabilities,
					...senders,
					...addresses,
					data: modes.sketchData,
					maxTargetFps: maxTarget,
					threads: engineThreads,
					twoStepProbe: DEV && switches.twoStep,
					loadFrames: switches.loadFrames,
					showStats: events.stats,
					probePixel: (x, y) =>
						probeFrame === undefined
							? Promise.reject(new Error('the engine reads no frame yet'))
							: probeFrame(x, y),
					wantJobs,
					sendLabelSlot: events.labelSlot,
					textureProgress: (
						phase,
						done,
						total,
						figures: TextureProgressFigures | undefined,
						group,
					) => events.assetProgress?.(phase, done, total, figures, group),
					resident: (group) => events.resident?.(group),
					groupNamed: (group, id) => events.groupNamed?.(group, id),
					groupLoads: (loading) => events.groupLoads?.(loading),
					residentFull: (group) => events.residentFull?.(group),
					texturesResident: () => events.texturesResident?.(),
					built: () => events.built?.(),
					settled: () => events.settled?.(),
					workFailed: (detail) => events.workFailed?.(detail),
					settledFailed: () => events.settledFailed?.(),
					calibrating: (...report) => events.calibrating?.(...report),
					textureStall: (error) => events.textureStall?.(error),
					reportSketchError: (message) => events.sketchError(new Error(message)),
					frameStopped: (message) => events.frameStopped?.(message),
					listed: sketchModule ? listed : undefined,
					// What the sketch's module loaded before the runner existed, then each later load.
					...(DEV && {
						hearAddons: (heard: (name: string) => void) =>
							earlyAddons?.hand(heard) ?? onAddonChecked(heard),
					}),
				},
				hold,
				holdScript,
				replay,
				record,
				debugStart,
			);
			// In hold mode, a replay and a recording the sketch module loads only now, after the runner
			// seeded the random numbers. The renderer starts before the setup, so a warm-up in the
			// setup has a renderer to build its pipelines.
			const sketchLoad = sketchModule ?? awaitLater(loadSketch(sketchUrl));
			if (!render)
				localDrawing = await abortable(
					drawOnPage(memory, { imageTable }, localRunner),
					start.signal,
				);
			// A setup that fails without an engine code fails the start with E1405, as a sketch worker's
			// does: a setup function that throws, or a trap in the core during a warm-up.
			const setup = sketchLoad
				.then((sketch) => {
					if (DEV) setupStarted = true;
					return localRunner?.setup(sketch);
				})
				.catch((error: unknown) => {
					throw error instanceof EngineError
						? error
						: new EngineError(
								'E1405',
								`the sketch on the page did not start: ${messageOf(error)}.`,
							);
				});
			await abortable(setup, start.signal);
			scriptResult = localRunner?.holdScriptResult;
			replayResult = localRunner?.replayOutcome;
			if (render) {
				await abortable(render.ready(), start.signal);
				if (hold === undefined && replay === undefined)
					void runPipelined(localRunner, control, (error) =>
						onFailure(
							new EngineError('E1404', `the sketch on the page failed: ${messageOf(error)}.`),
						),
					);
			}
		} else if (threads?.sketch) {
			const { sketch, render, jobs } = threads;
			const taskPorts = startJobs(jobs);
			const init: SketchWorkerInit = {
				taskPorts,
				type: 'init',
				...handoff,
				...addresses,
				data: modes.sketchData,
				keyCodes: KEY_CODES,
				jobWorkers,
				capabilities,
				hold,
				holdScript,
				replay,
				record,
				debug: debugStart,
				quality,
				maxTargetFps: maxTarget,
				threads: engineThreads,
				twoStepProbe: DEV && switches.twoStep,
				loadFrames: switches.loadFrames,
			};
			withCore.add(sketch);
			if (renderThread === 'sketch-worker') {
				const canvas = moveCanvas(sketch, 'sketch');
				sketch.send({ ...init, renderer: { canvas, ...rendererSetup } }, [
					...(canvas ? [canvas] : []),
					...taskPorts,
				]);
				rendererHost = sketch;
			} else {
				// Texture images go from the sketch worker straight to the thread that draws.
				const images = channel();
				sketch.send({ ...init, imagePort: images.port1 }, [images.port1, ...taskPorts]);
				if (render) startRenderWorker(render, images.port2);
				else
					localDrawing = await abortable(
						drawOnPage(core.memory, { imagePort: images.port2 }),
						start.signal,
					);
			}
			// The engine is ready once the sketch worker and the render worker are.
			const essential = render ? [sketch, render] : [sketch];
			await abortable(Promise.all(essential.map((w) => w.ready())), start.signal);
		}
		start.signal.throwIfAborted();
		starting = false;
		signal?.removeEventListener('abort', cancelStart);

		const engineStartMs = performance.now() - startedAt;
		onProgress('sketch');
		// The thread that draws writes the time the GPU finished the first frame; the page checks for
		// it once per animation frame until it appears, or until the engine stops drawing. Each check
		// also writes the readiness marks whose times the threads have recorded since.
		const check = () => {
			if (Atomics.load(slots, Slot.Running) === 0) return;
			if (header && marks.firstFrameDone(header)) {
				const pipelines = header.firstFramePipelines ?? 0;
				onProgress('first-frame', { done: pipelines, total: pipelines, unit: 'pipelines' });
				firstFrame.drawn();
				chosenPath?.drew();
				// A stall that the probe found while the first frame waited is stored at once.
				followBuilds();
				// A held frame is the scene that hold mode shows, so the scene is built and settled with it.
				if (hold !== undefined) {
					events.built?.();
					events.settled?.();
				}
				return;
			}
			requestAnimationFrame(check);
		};
		requestAnimationFrame(check);
		// The note covers the first frame and the first seconds of play. A calibration can wait far
		// into play for the scene, or for ever, so the note ends without it, and the calibration
		// begins a note of its own.
		marker?.endAfter(firstFrame.promise, undefined, lived);
		if (DEV && switches.twoStep)
			void firstFrame.promise.then(
				() => logTwoStep(slots, false),
				() => {},
			);
		/** Hold mode's frame, read back once. */
		let held: CapturedFrame | undefined;
		/**
		 * Throws a capture's error. A capture that failed because every frame stopped knows only the
		 * code, so the error that the frame reported, with its cause, takes its place.
		 */
		const failCapture = (error: unknown): never => {
			const known = error instanceof EngineError ? error : errorOfMessage(messageOf(error));
			throw (
				(known && stopCause.startsWith(known.code) && errorOfMessage(stopCause)) || known || error
			);
		};
		/** Throws the error of a thread that draws when it could not capture a frame. */
		const captureFailure = (reply: WorkerReply | undefined): never => {
			const cause = reply?.type === 'capture-failed' ? reply.message : undefined;
			return failCapture(
				(cause && errorOfMessage(cause)) ||
					new Error(`the frame could not be captured${cause ? `: ${cause}` : ''}`),
			);
		};
		/** Says which calls WebGL2 refused before a capture, whose picture can lack what they draw. */
		const reportRefused = (refused: string | undefined): void => {
			if (DEV && refused) console.error(refusedCallsError(refused));
		};
		/** Draws a frame offscreen on the thread that draws, and reads it back. */
		const capture = async (): Promise<CapturedFrame> => {
			let taken: CapturedFrame;
			if (localDrawing && draw)
				taken = await draw.captureFrame(localDrawing, slots).catch(failCapture);
			else {
				const reply = await rendererHost?.capture(false);
				if (reply?.type !== 'captured') return captureFailure(reply);
				taken = reply;
			}
			const { width, height, pixels, frame, refused, digests, brightest } = taken;
			reportRefused(refused);
			return { width, height, pixels, frame, digests, brightest };
		};
		/**
		 * Draws a frame offscreen on the thread that draws, which encodes it as a PNG file. Hold
		 * mode's frame is read back already, so the page encodes that and the GPU draws nothing more.
		 */
		const captureImage = async (): Promise<Blob> => {
			if (held) return encodeFrame({ ...held, pixels: held.pixels.slice() }, device.transparent);
			let taken: CapturedImage;
			if (localDrawing && draw)
				taken = await draw.captureImage(localDrawing, slots).catch(failCapture);
			else {
				const reply = await rendererHost?.capture(true);
				if (reply?.type !== 'captured-image') return captureFailure(reply);
				taken = reply;
			}
			reportRefused(taken.refused);
			return taken.image;
		};
		/**
		 * The pixel that the sketch's probe asks the page for, from the next frame it reads back. A
		 * held or paused page draws no frame, so every read would give the frame that it holds, and
		 * the probe refuses rather than answer a channel it never drew.
		 */
		const probePixelAt = async (
			x: number,
			y: number,
		): Promise<[number, number, number, number]> => {
			if (held !== undefined)
				throw new EngineError(
					'E1213',
					'debug.probePixel() needs a live frame; a held page draws the frame it holds and no channel frame.',
				);
			if (Atomics.load(slots, Slot.Paused) !== 0)
				throw new EngineError(
					'E1213',
					'debug.probePixel() needs a live frame; the engine is paused and draws no channel frame.',
				);
			return capturedPixel(await capture(), x, y, options.canvas);
		};
		probeFrame = probePixelAt;
		const stopped = () => Atomics.load(slots, Slot.Running) === 0;

		/**
		 * The development build's inspection bridge: a capture reads the current frame here, and
		 * every other call runs in the thread that runs the sketch. A release build defines none,
		 * so code that uses it checks for it first.
		 */
		const inspectCall = DEV
			? async (call: string, args?: unknown): Promise<unknown> => {
					if (call === 'capture') {
						const blob = await captureImage();
						const url = await new Promise<string>((resolve, reject) => {
							const reader = new FileReader();
							reader.onload = () => resolve(reader.result as string);
							reader.onerror = () => reject(reader.error);
							reader.readAsDataURL(blob);
						});
						return { png: url.slice(url.indexOf(',') + 1), bytes: blob.size };
					}
					if (localRunner?.inspect !== undefined) return await localRunner.inspect(call, args);
					const worker = threads?.sketch;
					if (worker === undefined)
						throw new Error(
							'the sketch worker is not running, so the inspector has nothing to read',
						);
					return await worker.inspect(call, args);
				}
			: undefined;

		/**
		 * Replaces the scene of the running engine: loads the new sketch module while the old scene
		 * runs, then frees the old scene and runs the new setup over the same core and device, and
		 * resolves once the new scene's first frame has drawn.
		 */
		const runSwap = async (swap: SceneSwapOptions): Promise<void> => {
			if (
				swap === null ||
				typeof swap !== 'object' ||
				!(swap.sketch instanceof URL || typeof swap.sketch === 'string')
			)
				throw new EngineError(
					'E1213',
					"engine.swapScene() got no sketch. Give the new scene's sketch module as a URL or a string.",
				);
			if (drawingEnded)
				throw new EngineError('E1420', 'a call reached the engine after it stopped.');
			const url = new URL(swap.sketch, pageUrl).href;
			const data = sketchDataText(swap.sketchData);
			const { signal } = swap;
			signal?.throwIfAborted();
			const report = (stage: SwapStage, progress?: StartupProgress) => {
				// The old scene goes once the new scene's module has loaded.
				if (DEV && stage === 'dispose') setupStarted = true;
				try {
					swap.onProgress?.(stage, progress);
				} catch (error) {
					console.error(error);
				}
			};
			// The texture counts of the new setup reach this swap, and keep reaching it after the
			// call resolves, while the last uploads finish.
			swapProgress = report;
			if (DEV) {
				setupStarted = false;
				buildsBefore = Atomics.load(slots, Slot.PipelinesStarted);
			}
			textureWatch.begin();
			if (localRunner) {
				report('prepare');
				const sketch = await loadSketch(url);
				signal?.throwIfAborted();
				try {
					await localRunner.swap(sketch, url, data, {
						stage: (stage) => report(stage),
					});
				} catch (error) {
					throw error instanceof EngineError
						? error
						: new EngineError(
								'E1405',
								`the new sketch on the page did not start: ${messageOf(error)}.`,
							);
				}
				return;
			}
			const worker = threads?.sketch;
			if (worker === undefined)
				throw new EngineError(
					'E1427',
					'engine.swapScene() found no sketch thread to run the scene.',
				);
			const id = nextSwap++;
			const settled = new Promise<void>((resolve, reject) => {
				let committed = false;
				const waiter = {
					id,
					stage(stage: 'prepare' | SceneSwapStage) {
						if (stage === 'dispose') committed = true;
						report(stage);
					},
					done() {
						finish(resolve);
					},
					error(error: Error) {
						finish(() => reject(error));
					},
					cancelled() {
						finish(() =>
							reject(
								signal?.reason ??
									new EngineError('E1427', 'engine.swapScene() was cancelled before it began.'),
							),
						);
					},
				};
				const finish = (run: () => void) => {
					signal?.removeEventListener('abort', abort);
					if (swapWaiter === waiter) swapWaiter = undefined;
					run();
				};
				const abort = () => {
					// Once the old scene goes, a new scene is the only one; the swap finishes.
					if (!committed) worker.send({ type: 'swap-cancel', id });
				};
				signal?.addEventListener('abort', abort, { once: true });
				swapWaiter = waiter;
			});
			worker.send({ type: 'swap', id, url, data });
			await settled;
		};
		/**
		 * Runs swaps one at a time, so a second call waits for the first. A swap that fails loads
		 * nothing more, so it ends the texture watch that it armed.
		 */
		const swapScene = (swap: SceneSwapOptions): Promise<void> => {
			const run = () =>
				runSwap(swap).catch((error: unknown) => {
					textureWatch.resident();
					throw error;
				});
			const next = swapChain.then(run, run);
			swapChain = next.then(
				() => {},
				() => {},
			);
			return next;
		};

		const engine: Engine = {
			capabilities,
			report,
			mode,
			get quality() {
				return {
					preset: mode.preset,
					antialias: antialiasMode(Atomics.load(slots, Slot.Antialias)),
					antialiasSettled: Atomics.load(slots, Slot.AntialiasOpen) === 0,
					pixelRatio: views.slotFloats[Slot.PixelRatio] as number,
					renderScale: Atomics.load(slots, Slot.RenderScale) / 1000,
					lowestTier: Atomics.load(slots, Slot.LowestTier) !== 0,
				};
			},
			firstFrame: firstFrame.promise,
			texturesResident: texturesResident.promise,
			sceneBuilt: sceneBuilt.promise,
			settled: sceneSettled.promise,
			resident: (group?: string, options?: ResidentOptions) => {
				const name = groupName(group, 'engine.resident');
				if (DEV) checkResidentOptions(options, 'engine.resident');
				return residentGroups.of(name, options?.full === true).promise;
			},
			presetChecked,
			swapScene,
			labels,
			postToSketch: sendToSketch,
			...(inspectCall === undefined ? {} : { inspect: inspectCall }),
			registerVideo: (video, videoOptions) =>
				(videos as PageVideoCalls).register(video, videoOptions),
			onSketchMessage(handler) {
				messageHandlers.add(handler);
				const early = earlyMessages;
				earlyMessages = undefined;
				if (early) for (const [name, data] of early) handler(name, data);
				return () => messageHandlers.delete(handler);
			},
			onFailure(handler) {
				failureHandlers.add(handler);
				for (const error of earlyFailures.splice(0)) handler(error);
				return () => failureHandlers.delete(handler);
			},
			onStop(handler) {
				if (drawingEnded) {
					runHandler(handler, undefined);
					return () => {};
				}
				stopHandlers.add(handler);
				return () => stopHandlers.delete(handler);
			},
			onGpuChange: (handler) => gpuWatch.onChange(handler),
			onSketchError(handler) {
				sketchErrorHandlers.add(handler);
				return () => sketchErrorHandlers.delete(handler);
			},
			raiseLimits(limits) {
				raised = raisedLimits('engine.raiseLimits()', limits, { textureCapMiB });
				sendToSketch(RAISE_LIMITS_MESSAGE, raised);
			},
			setPaused(paused) {
				userPaused = paused;
				applyPause();
			},
			detach() {
				if (detached) return;
				detached = true;
				watch.listen(false);
				applyPause();
				options.canvas.remove();
			},
			attach(container) {
				container.append(options.canvas);
				if (!detached) return;
				detached = false;
				watch.listen(true);
				applyPause();
			},
			async measure(seconds, options) {
				// The window opens at the call, before the figures' code loads, so work that the caller
				// starts right after the call is counted even when the import is cold. A sketch that
				// adds an object then builds its pipelines while the figures load.
				const reader = new MetricsReader(metrics);
				reader.begin();
				const {
					HeapSampler,
					drawingStartFigures,
					limitStats,
					secondRates,
					slowFrames,
					summarizeFrames,
					textureMemoryStats,
					wasmDownloadBytes,
				} = await loadFrameStats();
				const mainThread = new MainThreadWatch();
				const started = performance.now();
				const heap = new HeapSampler();
				heap.start();
				const drain = setInterval(() => reader.drain(), DRAIN_INTERVAL_MS);
				await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
				clearInterval(drain);
				reader.end();
				const firstFrame = reader.firstFrameTime;
				return {
					seconds: (performance.now() - started) / 1000,
					...summarizeFrames(reader.records, threadRoles(mode)),
					memory: { wasmBytes: memoryBytes(wasmMemory) ?? null, ...heap.stop() },
					load: {
						engineStartMs,
						probeMs,
						coreMs,
						firstFrameMs: firstFrame > 0 ? firstFrame - performance.timeOrigin : null,
						firstFrameDoneMs:
							reader.firstFrameDoneTime > 0
								? reader.firstFrameDoneTime - performance.timeOrigin
								: null,
						warmUpMs: reader.warmUpMs,
						firstDrawMs: reader.firstDrawMs,
						firstFramePipelines: reader.firstFramePipelines,
						firstFrameSkippedDraws: reader.firstFrameSkippedDraws,
						firstFramePreset,
						drawingStart: drawingStartFigures(reader),
					},
					gpuLosses: Atomics.load(slots, Slot.GpuEpoch),
					materials: {
						used: Atomics.load(slots, Slot.MaterialsTaken),
						waiting: Atomics.load(slots, Slot.MaterialsWaiting),
						capacity: SIZE_MAX_MATERIALS,
					},
					textures: reader.memoryPublished
						? textureMemoryStats(metrics, reader.gpuMemoryPublished)
						: null,
					limits: reader.memoryPublished ? limitStats(metrics, watch.askedPixels) : null,
					downloadBytes: { wasm: wasmDownloadBytes() },
					lostRecords: reader.lost,
					completionSignal: tier === 'webgl2' ? 'fence' : 'queue',
					refreshHz: reader.refreshHz > 0 ? reader.refreshHz : null,
					reportDelayMs: reader.reportMs > 0 ? reader.reportMs : null,
					mainThread: mainThread.stop(),
					perSecond: secondRates(reader.records),
					...(options?.slowMs === undefined
						? {}
						: { slow: slowFrames(reader.records, options.slowMs, threadRoles(mode)) }),
				};
			},
			stats(show = true) {
				if (!stopped()) statsSwitch.show(show);
			},
			async capture() {
				try {
					if (stopped()) throw new Error('the engine has stopped');
					return await captureImage();
				} catch (error) {
					throw new EngineError('E1414', `engine.capture() failed: ${messageOf(error)}.`);
				}
			},
			async captureFrame() {
				if (held) return { ...held, pixels: held.pixels.slice() };
				if (stopped()) throw new Error('the engine has stopped');
				return capture();
			},
			async saveRecording() {
				if (stopped()) return undefined;
				if (localRunner !== undefined) return localRunner.saveRecording();
				const worker = threads?.sketch;
				if (worker === undefined) return undefined;
				return await new Promise<Uint8Array | undefined>((resolve) => {
					recordingWaiters.push(resolve);
					worker.send({ type: 'save-recording' });
				});
			},
			simulateGpuLoss() {
				if (localDrawing) localDrawing.simulateLoss();
				else rendererHost?.send({ type: 'lose-gpu' });
			},
			requestPointerLock(lockOptions) {
				// The lock is input: the sketch reads the mouse's movement through the engine's listeners.
				if (options.input === false)
					return Promise.reject(
						new EngineError(
							'E1426',
							'engine.requestPointerLock() was called on an engine started with input: false, which reads no pointer movement.',
						),
					);
				return requestPointerLock(options.canvas, lockOptions).then(() => {
					tookLock = true;
				});
			},
			async destroy(destroyOptions) {
				await stop();
				if (destroyOptions?.release) releaseMemories();
			},
		};
		if (record && hold === undefined)
			void import('./record-button')
				.then(({ showRecordButton }) => showRecordButton(engine))
				.catch((error) => console.warn('null3D could not show the save-recording button:', error));
		if (hold === undefined && replay === undefined) {
			if (switches.bench) (globalThis as Record<string, unknown>)[BENCH_GLOBAL] = engine;
			if (DEV && inspectCall !== undefined) {
				// The page publishes the bridge so the MCP server and a developer's console can call
				// it. The switch opens the panel, whose code loads on first use. A stopped engine
				// takes the bridge away, so the page keeps none of its memory.
				(globalThis as Record<string, unknown>)[INSPECTOR_GLOBAL] = {
					inspect: inspectCall,
					engine,
				};
				engine.onStop(() => {
					const current = (globalThis as Record<string, unknown>)[INSPECTOR_GLOBAL] as
						| { engine?: unknown }
						| undefined;
					if (current?.engine === engine)
						delete (globalThis as Record<string, unknown>)[INSPECTOR_GLOBAL];
				});
				if (switches.inspect)
					void (async () => {
						// The panel's file loads from its source address. A development build runs the source,
						// whose file is TypeScript; the published package holds the compiled JavaScript. A
						// production build removes this branch, and emits no file for it.
						const extension = new URL(import.meta.url).pathname.endsWith('.ts') ? 'ts' : 'js';
						const source = `../debug/inspector.${extension}`;
						const url = new URL(source, import.meta.url).href;
						const module = (await import(
							/* @vite-ignore */ url
						)) as typeof import('../debug/inspector');
						const inspector = module.openInspector({
							inspect: inspectCall,
							canvas: options.canvas,
						});
						engine.onStop(() => inspector.remove());
					})().catch((error) => console.warn('null3D could not show the inspector:', error));
			}
			// The switch's start state goes on top of the option's corner.
			if (switches.stats !== false) {
				if (options.stats) statsSwitch.show(options.stats);
				if (switches.stats) statsSwitch.show(switches.stats);
			}
			return engine;
		}
		try {
			held = await abortable(
				holdFrame(capture, (end) => {
					endHold = end;
					return () => {
						endHold = undefined;
					};
				}),
				signal,
			);
			// The held frame built every pipeline that the scene draws with, so its words are
			// complete here, before the page publishes the frame the tool waits on.
			stopRecording();
			if (switches.digest || switches.bounceCounts) publishHeldFacts(held, slots, report);
			// A replay shows its last frame and draws no frame after it, so the scene is built and
			// settled with that frame, which is drawn now.
			if (replay !== undefined) {
				events.built?.();
				events.settled?.();
			}
		} catch (error) {
			await stop();
			throw error;
		}
		if (DEV && switches.twoStep) logTwoStep(slots, true);
		const { summarizeFrames } = await loadFrameStats();
		// The held frame is the one the session's steps reached. A run that draws a settle frame
		// after it, for a pass that reads the frame before, still reports the held frame's number.
		const drawn = Atomics.load(slots, Slot.FramesTaken);
		const frame = Atomics.load(slots, Slot.HeldFrame);
		const patchFrame = Atomics.load(slots, Slot.ClusterPatchFrame);
		const patchRanges = Atomics.load(slots, Slot.ClusterPatches);
		publishHold({
			ok: true,
			time: hold ?? replayResult?.seconds ?? 0,
			...held,
			frame,
			tier,
			directDraws: device.directDraws,
			// What the frame builder recorded: the patch ranges that its tree walk chose, or none
			// where it drew the trees' whole levels. A negative count is a path that picks the
			// patches on the GPU, and a count from another frame tells nothing about this one.
			clusterPatches: patchFrame === drawn && patchRanges >= 0 ? patchRanges > 0 : null,
			stats: summarizeFrames(new MetricsReader(metrics).readWritten(), threadRoles(mode), frame),
			...(scriptResult !== undefined && { script: scriptResult }),
			...(replayResult !== undefined && { replay: replayResult }),
		});
		// A replay ends on its last frame: the sketch stops there, rather than running on past the
		// session that the file holds.
		if (replay !== undefined) engine.setPaused(true);
		return engine;
	} catch (e) {
		starting = false;
		signal?.removeEventListener('abort', cancelStart);
		await stop();
		// The fix text of a coded error arrives in a file of its own, so a failed start waits for it
		// to end the message it rejects with.
		await errorFixesReady();
		throw e;
	}
}

/**
 * Publishes, for the ?digest=on test switch, what an image test compares beside the held frame's
 * pixels as `window.__null3dHeldFacts`: the digests of the lists that the thread that draws
 * replayed, the anti-aliasing that the frames drew with, the GPU's maker, lower case, as WebGPU's
 * adapter or the WebGL2 renderer names it, and the brightest channel of a canvas that goes past
 * white. Under ?bounce-counts=on it adds the bounce
 * light's counts of the held frame: HDR color's measure, the 8-bit path's estimate and the texels
 * that each read, -1 for a count that never came.
 */
function publishHeldFacts(
	{ digests = [], brightest }: CapturedFrame,
	slots: Int32Array,
	report: CapabilityReport,
): void {
	const count = (slot: number) => Atomics.load(slots, slot) - 1;
	(globalThis as { __null3dHeldFacts?: unknown }).__null3dHeldFacts = {
		digests,
		antialias: antialiasMode(Atomics.load(slots, Slot.Antialias)),
		gpuVendor: (report.webgpu.adapterInfo?.vendor || report.webgl2.renderer || '').toLowerCase(),
		...(brightest !== undefined && { brightest }),
		...(DEV &&
			Atomics.load(slots, Slot.BounceCounts) !== 0 && {
				bounceCounts: {
					hdr: count(Slot.BounceHdrCount),
					estimate: count(Slot.BounceEstimateCount),
					texels: Atomics.load(slots, Slot.BounceCountTexels),
				},
			}),
	};
}

/**
 * Draws the held frame and reads it back through `capture`. The first failure that the engine
 * reports meanwhile to the function that `listen` registers, such as a lost GPU, ends the hold
 * instead. `listen` returns the function that ends the listening. A failure without a code becomes
 * E1408.
 */
async function holdFrame<T>(
	capture: () => Promise<T>,
	listen: (fail: (error: EngineError) => void) => () => void,
): Promise<T> {
	let fail: (error: EngineError) => void = () => {};
	const failed = new Promise<never>((_, reject) => {
		fail = reject;
	});
	const stopListening = listen(fail);
	try {
		return await Promise.race([capture(), failed]);
	} catch (error) {
		if (error instanceof EngineError) throw error;
		throw new EngineError(
			'E1408',
			`hold mode stopped before it read the held frame back: ${messageOf(error)}.`,
		);
	} finally {
		stopListening();
	}
}
