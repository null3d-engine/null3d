// Runs a sketch: starts the engine on this thread's core, calls the sketch's setup function once with
// the scene API, and steps it once per frame. A frame reads the canvas size and the input the page
// wrote, runs the sketch's fixed steps and its update, then the core's commands and transforms. It
// then runs the sketch's late update and updates what that moved, and ends with the core's other
// steps, which publish the frame's draw list. Each step's CPU time is recorded, and so is the time
// each job worker spent on the frame's work. Development builds report static objects whose
// transform changed without a setter, before each transform update. A warm-up during the setup
// records and publishes a frame of the scene as it stands, with none of the sketch's code, so the
// thread that draws builds its pipelines. In hold mode it seeds this thread's math.random and routes
// Math.random to it, steps the sketch to the held time in fixed steps after the setup, and publishes
// the last frame alone. Hold mode reads no input and no display preference, so the held frame never
// depends on them: the sketch sees no request for reduced motion and hears of no change. In
// development builds, the frame's debug drawing reaches the core just before the frame records;
// release builds give the sketch calls that do nothing. Each core step of the frame can grow the
// engine's memory, so the views of it are made again after each step that sketch code or a
// development check follows, and at the end of the frame, for code that runs between frames. When
// the engine chose the preset itself and no stored result applies, the setup ends with the
// calibration (calibration.ts), which loads after the first frame. The first frame after a change
// of preset, and the first frame whose handlers hear of it, wait for their pipelines on the thread
// that draws.

import { DebugChannel } from '../debug/channel';
import type { DebugStartOptions } from '../debug/debug';
import { DebugDraw } from '../debug/draw';
import { type DebugHost, SketchDebug } from '../debug/sketch-debug';
import type { StatsRequest } from '../debug/stats-options';
import { DEV } from '../errors/checks';
import { coreFailure, materialPlaces, QUEUED_CHANGE } from '../errors/core-failure';
import { EngineError } from '../errors/engine-error';
import { ERROR_DETAIL, type WithDetail } from '../errors/engine-error-core';
import { messageOf, reasonOf } from '../errors/message';
import {
	ANTIALIAS_MSAA,
	CORE_NOT_COUNTED,
	LIGHT_VALUE_HERO_SIZE,
	LIGHT_VALUE_SHADOW_CASCADES,
	LIGHT_VALUE_SHADOW_MAP_SIZE,
	TEXTURE_OPTION_KEEP_COPIES,
	TEXTURE_OPTION_UPLOAD_ALL,
	TEXTURE_OPTION_UPLOAD_BUDGET,
	TEXTURE_STAT_IMAGES_SENT,
	TEXTURE_STAT_LAST_FRAME_BYTES,
	TEXTURE_STAT_UPLOAD_BUDGET,
	TEXTURE_STAT_USED_CUBE_BYTES,
	TEXTURE_STAT_USED_MAP_BYTES,
	TEXTURE_STAT_USED_VOLUME_BYTES,
	TEXTURE_STAT_WAITING,
	TEXTURE_STAT_WAITING_BYTES,
} from '../generated/core';
import { FORMAT_CANVAS, PERMUTATION_DRAW_INDEX, PERMUTATION_TONE_MAP } from '../generated/gpu';
import type { EngineCapabilities } from '../page/engine';
import type {
	HoldDump,
	HoldScript,
	HoldScriptProblem,
	HoldScriptResult,
	HoldScriptStep,
} from '../page/hold';
import {
	type CoreDevice,
	cellTableWarning,
	MATERIAL_WARNING_PLACES,
	materialTableWarning,
	type SceneOutput,
} from '../page/limits';
import type { SketchAddresses } from '../page/start-files';
import type { BounceFollower } from '../quality/bounce-verdict';
import { FULL_SCALE, pixelFloorScale, thousandths } from '../quality/budget';
import type { PresetCheck } from '../quality/check';
import { CALIBRATION_CEILING } from '../quality/chooser';
import { FEWEST_SOFT_SAMPLES, Governor, GovernorLoop } from '../quality/governor';
import {
	BUILD_AHEAD,
	drawsBounceLight,
	drawsScatterLight,
	EXPOSURE_METERS,
	fitTextureSize,
	type HdrLightFacts,
	lowestTierCuts,
	lowestTierSettings,
	presetIndex,
	presetSettings,
	presetValue,
	type QualityPreset,
	type QualitySettingName,
	type QualitySettings,
	type RaisedLimits,
	SKETCH_SETTINGS,
	tierRestoreSettings,
} from '../quality/presets';
import { CALIBRATION_LIMIT_MS, checkTargetFps } from '../quality/target';
import type { Assets, Downloads, GltfExtensionHandler, ProgressHandler } from '../scene/assets';
import type { DerivedCache } from '../scene/derived-cache';
import type { FetchFile } from '../scene/downloads';
import { FrameCameras } from '../scene/frame-cameras';
import { GltfExtensions } from '../scene/gltf-extensions';
import { GradeTable } from '../scene/grade-table';
import type { LightingCheck } from '../scene/lighting';
import { CoreMemory } from '../scene/memory';
import { Post } from '../scene/post';
import type { Prefab } from '../scene/prefab';
import { Render } from '../scene/render';
import { ResidencyGroups } from '../scene/residency';
import { Geometry, Materials } from '../scene/resources';
import { Camera, Light, type Object3D, Scene } from '../scene/scene';
import { ShaderPreloads } from '../scene/shader-preloads';
import { ShaderTemplates } from '../scene/shader-templates';
import { Textures } from '../scene/textures';
import { awaitLater } from '../shared/await-later';
import {
	BEFORE_LOAD_FRAMES,
	type ControlViews,
	controlLabels,
	controlViews,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_WHEEL,
	FLAG_PRIMARY,
	frameAfter,
	frameReached,
	type InputEventType,
	nextFrame,
	Slot,
	writeInputEvent,
} from '../shared/control';
import type { CoreGlue } from '../shared/core';
import { type GpuState, GpuWatch } from '../shared/gpu-state';
import { startHelperWorkers, stopHelperWorkers } from '../shared/helper-workers';
import {
	type BuildsAsker,
	type BuildsSender,
	type DebugShaderLoader,
	type ImageSender,
	imagesArrived,
	type PreloadSender,
	type ShaderSender,
} from '../shared/images';
import { LEFT_OUT_PARTS } from '../shared/left-out';
import { MEMORY_AREA_COUNT } from '../shared/memory-area';
import { MemoryViews } from '../shared/memory-views';
import {
	Counter,
	FrameRecorder,
	MemoryFigure,
	PHASE_NAMES,
	Phase,
	RingFrames,
	Role,
	refreshRate,
	stepSharesDraw,
} from '../shared/metrics';
import { RAISE_LIMITS_MESSAGE } from '../shared/raise-limits';
import type { Recorder, ReplayProgram, ReplayResult } from '../shared/recording';
import { jobTasks } from '../shared/task-host';
import {
	endPlanHold,
	holdPlans,
	plansPending,
	releasePlans,
	tasksPending,
} from '../shared/task-pending';
import {
	checkResidentOptions,
	groupName,
	RESIDENT_WAIT,
	TEXTURE_STALL_SECONDS,
	type TextureProgressFigures,
	unnamedGroupWarning,
} from '../shared/texture-progress';
import { UPSCALE_PLAIN, UPSCALE_SMALL, upscaleMeasuresCanvas } from '../shared/upscale-word';
import { VIDEO_FRAME, type VideoFrameMessage } from '../shared/videos';
import { slotChange, slotChangeOrRecheck } from '../shared/wake';
import type { WgslUpdate } from '../shared/wgsl-updates';
import type { AheadHost, BuildsAhead } from './builds-ahead';
import { FixedClock, FrameClock, holdSteps } from './clock';
import type {
	ResidentOptions,
	SettleOptions,
	SketchCallbacks,
	SketchContext,
	SketchDefinition,
} from './define-sketch';
import { InputReader } from './input';
import { InputOffNotes, noteInputReads } from './input-off';
import { MemoryLimits } from './memory-limits';
import type { CheckHost } from './preset-check';
import {
	type QualityStart,
	type QualityUpdate,
	RAISE_LIMITS,
	RESTART_CHANGE,
	SketchQuality,
} from './quality';
import { HOLD_SEED, RECORDING_SEED, seedMathRandom } from './random';
import { type LabelSlotSender, Ui } from './ui';
import { WaitingUploads } from './waiting-uploads';

export type PagePoster = (type: string, data: unknown, transfer?: Transferable[]) => void;

/**
 * The engine core's instance batch table, sized for the most batches a page draws at once.
 *
 * A page that plants twelve species draws 258: 159 for the distance bands' parts, 65 for the near
 * shoot shapes and 34 for cards and dead wood. The table held 256 until Creek crossed it, so that
 * number was never a budget with slack, and one more species broke it. The count grows with each
 * species and each part a species draws, at about 21 a species, so 512 leaves room for some twelve
 * species more before the table is full again.
 *
 * This is a stopgap. The table should be sized from what a page asks for: the engine learns the
 * batches a page's meshes and plants need before its first frame, and refuses only past what the
 * device carries. A raise past that point fails as a browser validation fault, not as this table's
 * own error; at 1024 this table was still the limit.
 */
const MAX_BATCHES = 512;
/**
 * How long a held frame waits for the tasks that the sketch queued before it. A task answers
 * between frames, and a hold runs its frames with no frame loop, so the held frame waits here or
 * it draws what the tasks had not yet written. The limit keeps a task that never answers from
 * stopping the hold.
 */
const TASK_SETTLE_LIMIT_MS = 10_000;
/**
 * How long a held frame waits for the level plans of meshes made in code. A plan of a million
 * triangles takes about six seconds of one job worker on an idle machine, and far longer on a busy
 * one or behind other tasks, so the limit is a guard against a plan that never answers. Past the
 * limit, hold mode fails and names the meshes, so a held frame draws the levels that its meshes
 * plan. The exception is a mesh that first draws in a held frame that shows its motion: no frame
 * follows it, so that mesh draws without levels.
 */
const PLAN_SETTLE_LIMIT_MS = 300_000;
/** How often a held frame that waits for level plans says which meshes still plan. */
const PLAN_PROGRESS_MS = 10_000;
const COMMAND_CAPACITY = 1 << 16;
/** Microseconds in a second, to turn the display's period into its rate. */
const MICROSECONDS_PER_SECOND = 1_000_000;
/** A wait for a residency group, from `ctx.engine.resident`. */
interface ResidentWait {
	promise: Promise<void>;
	resolve(): void;
}
/** The id of the pointer that a timed script drives, and the bit of its main button. */
const MAIN_POINTER = 1;
const MAIN_BUTTON = 1;

/**
 * The stage of a scene swap that the page reports: freeing the old scene, running the new setup,
 * and drawing the new scene's first frame.
 */
export type SceneSwapStage = 'dispose' | 'setup' | 'first-frame';

/**
 * How the calibration switches presets: it builds the new preset's pipelines while `building` says
 * to go on, or goes back to a preset whose pipelines are built. `drawFrame` draws its frames.
 * `requests` counts the presets that the sketch asked for before it: one more ends the switch.
 */
interface PresetSwitch {
	building?: () => boolean;
	drawFrame(): Promise<boolean>;
	requests: number;
}

/** The longest that frames draw nothing so the meter reads the display's rate, in ms. */
const DISPLAY_READ_MS = 1200;

export interface SketchCore extends SketchAddresses {
	glue: CoreGlue;
	memory: WebAssembly.Memory;
	/** The control block: the canvas size and input in, the published draw lists out. */
	control: ControlViews;
	/** The key names, in the order of the numbers that the page gives keys in the input ring. */
	keyCodes: readonly string[];
	jobWorkers: number;
	/** The device the engine draws with. */
	device: CoreDevice;
	/**
	 * True when a frame with a texture upload pending may run its resource commands without drawing,
	 * so the uploads reach the GPU at the budget's pace. The page's ?load-frames= switch gives it;
	 * without the switch the engine keeps it on, so the first drawn frame holds every map.
	 */
	loadFrames?: boolean;
	/** The quality preset and settings that the page chose. */
	quality: QualityStart;
	/**
	 * Tells the page how far the calibration of a first run is: the ms that have passed, the most
	 * that it takes, and the preset that it tests.
	 */
	calibrating?(done: number, total: number, preset: QualityPreset, waits?: boolean): void;
	/** Gives the page the quality preset and settings after each change. */
	applyQuality(update: QualityUpdate): void;
	/** The GPU path the engine chose, and what it offers, as the page reports it. */
	capabilities: EngineCapabilities;
	/** Sends texture images to the thread that draws. */
	sendImage: ImageSender;
	/** Sends custom materials' shaders to the thread that draws. */
	sendShader: ShaderSender;
	/** Sends a set of a shader's builds that load on first use to the thread that draws. */
	sendBuilds: BuildsSender;
	/** Answers each ask of the thread that draws for a set of a shader's builds. */
	onAskBuilds(handler: BuildsAsker): void;
	/** Asks the thread that draws to load the shader files of features that the sketch will use. */
	sendPreload: PreloadSender;
	/** Has the thread that draws load a debug view's shaders, for development builds. */
	loadDebugShaders?: DebugShaderLoader;
	/**
	 * True when the page asked for the development probe of the two-step pass, whose answers it
	 * reads from the control block after each frame.
	 */
	twoStepProbe: boolean;
	/** The start data that the page passed, as JSON text, which the sketch reads as `ctx.data`. */
	data?: string;
	/**
	 * The highest frame rate that the calibration and the governor aim for: the page's `targetFps`
	 * setting under the ?fps= cap, and infinity for the display's full rate.
	 */
	maxTargetFps: number;
	/** Each engine thread's name and the roles it runs, as `engine.measure` names them. */
	threads: readonly (readonly [string, readonly number[]])[];
	/** Asks the page to show or hide its stats overlay, or to change its options. */
	showStats(show: StatsRequest): void;
	/** Reads a pixel of the next drawn frame, for the development build's pixel probe. */
	probePixel?(x: number, y: number): Promise<[number, number, number, number]>;
	/**
	 * Asks the page for at least `count` job workers, which it starts as the work grows, and
	 * returns how many it has been asked for.
	 */
	wantJobs(count: number): number;
	/** Tells the page the slot in the label table of each label's id. */
	sendLabelSlot: LabelSlotSender;
	/**
	 * Reports each residency group's texture loads to the page as they decode and reach the GPU,
	 * coalesced, so a host can show a finer bar than the setup's stage. The first view's counts
	 * cover the loads that the setup started; a later group's cover its loads at any time.
	 */
	textureProgress?(
		phase: 'decode' | 'upload',
		done: number,
		total: number,
		figures: TextureProgressFigures | undefined,
		group: string,
	): void;
	/**
	 * Tells the page that every texture of a residency group holds its texels on the GPU: no load of
	 * the group runs, and none of its textures waits to upload. It reports once for each group of
	 * each setup, from the first frame after the setup on.
	 */
	resident?(group: string): void;
	/**
	 * Tells the page that a load or a texture first named a residency group, with the id that the
	 * group took, so a tool can name the groups a page's live loading state holds.
	 */
	groupNamed(group: string, id: number): void;
	/**
	 * Tells the page the groups whose loads run, with bit `n` for group `n`: the page's live loading
	 * state reports it, so a tool waits for a load that starts after its group's textures arrived.
	 */
	groupLoads(loading: number): void;
	/**
	 * Tells the page that every texture of a residency group holds its full chain on the GPU: no
	 * load of the group runs, and no texture of it still draws a reduced first map. It reports
	 * once for each group of each setup, from the first frame after the setup on, after
	 * `resident` for that group.
	 */
	residentFull?(group: string): void;
	/**
	 * Tells the page that every texture of every residency group holds its texels on the GPU, so a
	 * host can wait for the scene's materials before it reports the scene ready. It reports once for
	 * each setup.
	 */
	texturesResident?(): void;
	/**
	 * Tells the page that the scene is built after its first frame: no load runs, no texture waits
	 * for its full chain, no pipeline builds and no work that the sketch named with
	 * `ctx.engine.settleAfter` runs, for a short quiet time, without waiting for the calibration.
	 * It reports once per engine, and never after `workFailed`.
	 */
	built?(): void;
	/**
	 * Tells the page that the scene has settled after its first frame: no load runs, no texture
	 * waits for its full chain, no pipeline builds, the calibration has ended and no work that the
	 * sketch named with `ctx.engine.settleAfter` runs, for a short quiet time. It reports once per
	 * engine, and never after `workFailed`.
	 */
	settled?(): void;
	/**
	 * Tells the page at once that work which the sketch named with `ctx.engine.settleAfter` failed
	 * before the scene settled, so the scene misses a part and neither `built` nor `settled` follows.
	 * `detail` says what failed, for the error that the page rejects its built signal with, and its
	 * settled signal at `settledFailed`. It reports once per engine, for the first such failure, and
	 * the engine keeps drawing.
	 */
	workFailed?(detail: string): void;
	/**
	 * Tells the page at once that a texture stayed waiting to upload while every frame failed for
	 * engine memory. It reports once per stall, and the engine keeps running, so the uploads resume
	 * when memory frees. The page reports the error, and fails its textures-ready, residency group
	 * and built signals with it, and its settled signal at `settledFailed`.
	 */
	textureStall?(error: EngineError): void;
	/**
	 * Tells the page that its settled signal fails, with the failure that `workFailed` or
	 * `textureStall` reported first. It reports once per engine, once no preset check or
	 * calibration measures: they hold the settled signal on a success too, so a loading screen that
	 * leaves at the failure never shows a preset change.
	 */
	settledFailed?(): void;
	/**
	 * Tells the page of an error that the sketch's own code threw in a frame, once for each distinct
	 * message. The engine keeps drawing; the page reports it through `onSketchError`, and counts the
	 * frames whose update failed.
	 */
	reportSketchError?(message: string): void;
	/**
	 * Tells the page of the error that stops the frames now, each time that it differs from the one
	 * before. A cause that returns before the frames recover is reported no second time, and a capture
	 * that fails must still name it.
	 */
	frameStopped?(message: string): void;
	/**
	 * Calls `heard` with each add-on that checks its version for the sketch, and returns a function
	 * that stops it. A development build's runner names the controls with it when the page writes no
	 * input. The thread's own code gives it: a worker hears from before the sketch's module loads,
	 * and the page from before it loads the module beside the runner's code. The runner imports no
	 * hearing of its own, since code that the page's files and the runner's share stays in a
	 * production build.
	 */
	hearAddons?(heard: (name: string) => void): () => void;
	/**
	 * @internal The downloads of a live sketch's list for this start, which the thread began as the
	 * sketch's module loaded. The runner begins them at the setup when the thread did not.
	 */
	listed?: ListedFiles;
}

/**
 * @internal The downloads of a sketch's list for one start. The thread that runs the sketch begins
 * them as its module loads, or the runner at the setup, whichever comes first, and only once. Like
 * the class of the downloads, it stays out of the published declarations.
 */
export interface ListedFiles {
	downloads?: Promise<Downloads>;
}

/**
 * How many of a sketch's listed files download at once, while no load asks for one. On HTTP/1.1 a
 * browser opens few connections to one server, and a large file holds one until it has arrived, so
 * the engine's own start files, such as the shader files that the setup's first frame asks for,
 * still find free ones. One file at a time would leave the link idle for a round trip between files.
 */
const LISTED_AT_ONCE = 2;

/**
 * How many of a sketch's listed files download at once while loads wait for them: those loads go
 * ahead of the rest of the list. A setup that asks for many listed files together then still
 * leaves connections for the engine's own files, which its loads need too, such as the model
 * loader's code and the warm-up's shader files.
 */
const LISTED_MOST = 4;

/**
 * Fetches a listed file that no load has asked for yet, at low priority, so the engine's own files
 * go first where the browser orders requests, as it does on HTTP/2.
 */
const fetchListed: FetchFile = (address) => fetch(address, { priority: 'low' });

/**
 * The addresses of a sketch's download list, resolved against the page's address, without repeats.
 * Throws E1214 for a list that is not an array, and for an entry that is not a file's address.
 */
function listedAddresses(list: unknown, base: string): URL[] {
	if (!Array.isArray(list))
		throw new EngineError(
			'E1214',
			`defineSketch() got ${String(list)} for downloads, which takes an array of addresses.`,
		);
	const addresses = new Map<string, URL>();
	for (const entry of list) {
		let address: URL | undefined;
		if (entry instanceof URL || (typeof entry === 'string' && entry.trim() !== '')) {
			try {
				address = new URL(entry, base);
			} catch {}
		}
		if (!address)
			throw new EngineError(
				'E1214',
				`defineSketch() got ${typeof entry === 'string' ? JSON.stringify(entry) : String(entry)} in downloads, which is not the address of a file.`,
			);
		addresses.set(address.href, address);
	}
	return [...addresses.values()];
}

/**
 * @internal Begins the downloads of a live sketch's list, unless `files` holds them already: the
 * first two fetches at once, and the assets loader's code beside them, whose downloads read the
 * bodies as they arrive and start the rest. A list that is not valid begins nothing, and the setup
 * reports it.
 */
export function startListedFiles(files: ListedFiles, sketch: SketchDefinition, base: string): void {
	const list = sketch.options.downloads;
	if (files.downloads || list === undefined) return;
	let addresses: URL[];
	try {
		addresses = listedAddresses(list, base);
	} catch {
		return;
	}
	if (addresses.length === 0) return;
	const started = addresses
		.slice(0, LISTED_AT_ONCE)
		.map((address) => awaitLater(fetchListed(address)));
	files.downloads = awaitLater(
		import('../scene/assets').then(({ Downloads }) => {
			const downloads = new Downloads(base);
			downloads.list(addresses, started, LISTED_AT_ONCE, LISTED_MOST, fetchListed);
			return downloads;
		}),
	);
}

/** The frames in a row with no build, after which a preset that builds ahead has every pipeline. */
const BUILT_QUIET_FRAMES = 2;
/** The most frames that a warm-up follows ordinary rebuilds for, waiting for one that builds none. */
const WARM_QUIET_FRAMES = 16;
/**
 * How long, in milliseconds, the scene stays quiet after its first frame before it reports that it
 * settled: long enough that a load which starts as soon as the last one ends does not settle it
 * between them. The window counts the frames' own time, not the sketch's, so on a GPU that takes
 * seconds over each frame, a single step after the scene first stands quiet ends it, and the
 * step cap does not stretch it over more frames.
 */
const SETTLE_QUIET_MS = 300;

/** How long a frame takes at the full rate, in milliseconds. */
const FULL_RATE_MS = 1000 / 60;

/** The most texel bytes that one slow frame of a load uploads. */
const LOAD_UPLOAD_BYTES = 16 * 1024 * 1024;

/**
 * The most texel bytes that wait for the GPU while a scene loads. A GPU that answers nothing for a
 * while then holds the load back, where more bytes could make a phone's browser end the page.
 */
const WAITING_UPLOAD_BYTES = 32 * 1024 * 1024;

/** Stands for a budget that the sketch gave the core itself, which may lie below the setting's range. */
const SKETCH_BUDGET = -1;

/** How long an upload during the setup waits for that room, and how often it looks, in ms. */
const UPLOAD_ROOM_MS = 1000;
const UPLOAD_ROOM_STEP_MS = 10;

/**
 * The longest hold of a start's first sight, in ms of the sketch's clock from its first frame: past
 * it, the first frame shows whatever still loads or builds, so work that never ends cannot keep the
 * loading screen up. On a cold visit to Creek, a cloud iPhone 17 downloaded and joined the plants
 * about 16 s after the first frame and compiled them for about 9 s, and the limit leaves about 1.8
 * times those 25 s.
 */
export const FIRST_SIGHT_LIMIT_MS = 45_000;

/**
 * `error` as the failure of named work quotes it: an engine error by its code and detail, without
 * its fix and docs link, so the message holds one link. Any other value, and one that throws when
 * it is read, stays as it is.
 */
function quoted(error: unknown): unknown {
	try {
		const detail = error instanceof EngineError ? (error as WithDetail)[ERROR_DETAIL] : undefined;
		return typeof detail === 'string' ? `${(error as EngineError).code}: ${detail}` : error;
	} catch {
		return error;
	}
}

/**
 * The detail of the error that the page's signals fail with when named work fails with `error`.
 * It never throws, whatever the value.
 */
function failedWork(error: unknown): string {
	const reason = reasonOf(quoted(error));
	const named = 'work that the sketch named with ctx.engine.settleAfter()';
	return reason === '' ? `${named} failed with no message.` : `${named} failed: ${reason}.`;
}

/**
 * Throws E1213 for options of `ctx.engine.settleAfter` that are not an object, that hold an option
 * that it does not take, or a `beforeFirstFrame` that is not a boolean. Development builds only.
 */
function checkSettleOptions(options: unknown): void {
	if (options === undefined) return;
	if (typeof options !== 'object' || options === null)
		throw new EngineError(
			'E1213',
			`ctx.engine.settleAfter() got ${String(options)}, which is not an object of options.`,
		);
	for (const [key, value] of Object.entries(options)) {
		if (key !== 'beforeFirstFrame')
			throw new EngineError(
				'E1213',
				`ctx.engine.settleAfter() got the option "${key}", which it does not take. It takes \`beforeFirstFrame\`.`,
			);
		if (typeof value !== 'boolean')
			throw new EngineError(
				'E1213',
				`ctx.engine.settleAfter() got beforeFirstFrame ${String(value)}: give true to hold the first frame back for the work, or leave it out.`,
			);
	}
}

/** How often a wait for a control slot checks it, where the control block is not shared memory. */
const SLOT_POLL_MS = 4;

/**
 * While a reader shows the frame figures, the first frame that samples publishes the memory
 * figures, and then one frame in every this many. While a measurement runs, every frame publishes
 * them.
 */
const MEMORY_EVERY = 8;
/**
 * The frames that must record in a row before the frame steps' failures may report again. A frame
 * can stop again after it recovers, and that stop is news; a failure that comes and goes from frame
 * to frame, such as a list near its limit while the camera moves, is one stop.
 */
export const FRAMES_TO_RECOVER = 30;
/**
 * Seconds of the scene's own time that a texture may wait to upload while every frame fails for
 * engine memory before the runner reports the stall. A stalled scene would otherwise keep drawing
 * with no textures and say nothing.
 */
export const UPLOAD_STALL_SECONDS = 10;
/** Frames over which the sketch thread averages its parallel work before it asks for job workers. */
const JOB_WINDOW = 30;
/**
 * The longest a window waits for its frames, in whole milliseconds of the sketch's own time, and
 * the fewest frames it judges: a software GPU draws so few frames a second that a window of frames
 * alone would never end inside a page's run, so the deadline ends the window once it holds the
 * fewest frames. The runner reads no clock for this and allocates nothing per frame: its own step
 * time carries the deadline, and a step is capped at a quarter second, so the deadline takes as few
 * as eight frames. The mean over the frames it has then decides as it does for a full window.
 */
const JOB_WINDOW_MS = 2000;
/** The fewest frames a window needs before the deadline may end it. */
const JOB_WINDOW_MIN_FRAMES = 2;
/**
 * The mean time per frame that the sketch thread spends in loops it hands out, in microseconds,
 * from which it asks for more job workers: twice as many, and at least 2.
 */
const JOB_GROW_US = 200;
/**
 * Whole milliseconds of sketch time that the sketch thread leaves its parallel loops untimed after
 * a window with too little work, before it times them again. Each timing reads the browser's clock,
 * which allocates a number. It is a time, so a slow frame rate holds the job workers back no longer
 * than a fast one does. The check keeps whole milliseconds in its fields, because a fraction there
 * allocates a number object at each store on some browsers.
 */
const JOB_PAUSE_MS = 4500;
/**
 * The least work that a frame hands out to parallel loops, in the loops' base units such as rows,
 * keys or triangles, for the sketch thread to start timing its loops: it reads the loops' time
 * only once a frame hands out enough work for the timing to matter. Counting the work reads no
 * clock, so a scene whose frames hand out less reads none.
 */
export const JOB_TIMED_WORK = 2048;

/**
 * The assets API, whose loader loads with the first call that reads a file: a sketch that loads no
 * file downloads none of it. Every call waits for the loader first. The two calls that answer with
 * a function of their own answer at once: the extension handlers live beside the runner, so a
 * registration keeps its errors, and the progress handlers join the loader once it arrives. The
 * loader takes the downloads of the sketch's list when `listed` gives them, and a development build
 * watches the sketch's loads while `watching` says so.
 *
 * With `inOrder`, as while the engine holds its frames, the calls run one at a time in the order
 * the sketch made them: each starts once the call before it has answered. A load makes its
 * textures, meshes and materials when its files arrive, and files arrive in an order that changes
 * from run to run, so loads that ran together would make the scene's content in another order on
 * each run, and the held frame would draw its objects in another order and with other ids.
 *
 * A call that waits for the loader, or for the call before it, may load textures of any residency
 * group, so it keeps every group of `residency` busy until the loader's own call begins and counts
 * its load. The later groups' downloads open up once `firstFrame` resolves.
 */
function lazyAssets(
	textures: Textures,
	base: string,
	makers: import('../scene/assets').ModelMakers,
	listed: () => Promise<Downloads> | undefined,
	watching: () => boolean,
	inOrder: boolean,
	residency: ResidencyGroups,
	firstFrame: () => Promise<void>,
	prefabs?: Set<Prefab>,
): Assets {
	const extensions = new GltfExtensions();
	// The loader's file starts downloading at the first call that reads a file, or with the
	// sketch's list, never at the start: a page that loads nothing must download none of it.
	let ready: Promise<Assets> | undefined;
	/** The answer of the call made last, which the next call waits for when the calls run in order. */
	let answered: Promise<unknown> = Promise.resolve();
	const load = (): Promise<Assets> =>
		(ready ??= awaitLater(
			import('../scene/assets').then(({ Assets, Downloads }) => {
				const make = (downloads: Downloads) => {
					if (DEV) downloads.watch(watching);
					void firstFrame().then(() => downloads.openLater());
					return new Assets(textures, base, makers, extensions, downloads, prefabs);
				};
				// Without a list the loader is ready within the import's own promise steps, so its
				// calls keep their place among the setup's other promises, as hold mode, a replay
				// and a recording need.
				const early = listed();
				return early ? early.then(make) : make(new Downloads(base));
			}),
		));
	return new Proxy({} as Assets, {
		get(_target, name: string | symbol) {
			// The proxy must not look like a promise to the code that awaits a call's result.
			if (name === 'then') return undefined;
			if (name === 'registerGltfExtension')
				return (handler: GltfExtensionHandler) => extensions.register(handler);
			if (name === 'cache')
				return (cacheName: string, version: string | number) => lazyCache(load, cacheName, version);
			if (name === 'onProgress') {
				return (handler: ProgressHandler) => {
					let off: (() => void) | undefined;
					void load().then((assets) => {
						off = assets.onProgress(handler);
					});
					return () => off?.();
				};
			}
			return (...args: unknown[]) => {
				const release = residency.holdCall();
				const call = () =>
					load().then(
						(assets) => {
							try {
								return (assets[name as keyof Assets] as unknown as (...a: unknown[]) => unknown)(
									...args,
								);
							} finally {
								release();
							}
						},
						(error: unknown) => {
							release();
							throw error;
						},
					);
				if (!inOrder) return call();
				const answer = answered.then(call, call);
				answered = answer;
				return answer;
			};
		},
	});
}

/**
 * A namespace of the cache of derived data that answers at once, as `assets.cache` does, while
 * the loader that holds the cache loads with its first read or write.
 */
function lazyCache(
	load: () => Promise<Assets>,
	name: string,
	version: string | number,
): DerivedCache {
	const cache = () => load().then((assets) => assets.cache(name, version));
	return {
		name,
		version: String(version),
		get: (key) => cache().then((own) => own.get(key)),
		put: (key, bytes) => cache().then((own) => own.put(key, bytes)),
	};
}

/**
 * Resolves once a control slot holds frame `target` or a later one, or once the engine stops. With
 * `epoch`, it also ends once another GPU device than that one draws, and with `stop`, once that
 * returns true. It waits without blocking the thread, and checks the slot on a timer where the
 * control block is not shared memory. A start's steps wait this way, so each wait also checks the
 * slot again after a short time, in case the browser missed the wake.
 */
async function reached(
	slots: Int32Array,
	slot: number,
	target: number,
	epoch?: number,
	stop?: () => boolean,
): Promise<void> {
	const shared =
		typeof SharedArrayBuffer !== 'undefined' && slots.buffer instanceof SharedArrayBuffer;
	for (;;) {
		const value = Atomics.load(slots, slot);
		if (frameReached(value, target) || Atomics.load(slots, Slot.Running) === 0) return;
		if (epoch !== undefined && Atomics.load(slots, Slot.GpuEpoch) !== epoch) return;
		if (stop?.()) return;
		if (shared) {
			const change = slotChangeOrRecheck(slots, slot, value);
			if (change) await change;
		} else await new Promise((resolve) => setTimeout(resolve, SLOT_POLL_MS));
	}
}

/**
 * The pipelined frame loop of a thread that runs the sketch while another thread draws: the sketch
 * worker, or the page with sketchThread: 'main'. It steps the sketch once the thread that draws has
 * taken the frame before, and waits for that without blocking, so the thread's event loop stays free
 * for promises, messages and the page's events. It ends when the engine stops, or when a frame
 * step throws, such as a trap in the core: `fault` then hears the error, and the engine draws the
 * last frame until the page destroys it. Each pass reads the newest published frame, because the
 * setup's frames publish from the same thread.
 */
export async function runPipelined(
	sketch: SketchRunner,
	control: ArrayBufferLike,
	fault: (error: unknown) => void,
): Promise<void> {
	const { slots } = controlViews(control);
	sketch.context.scene.attachPickControl(slots);
	sketch.context.render.attachReadControl(slots);
	try {
		while (Atomics.load(slots, Slot.Running) !== 0) {
			const paused = Atomics.load(slots, Slot.Paused);
			if (paused !== 0) {
				const change = slotChange(slots, Slot.Paused, paused);
				if (change) await change;
				continue;
			}
			if (sketch.stepsWait) {
				await sketch.stepsResume();
				continue;
			}
			const taken = Atomics.load(slots, Slot.FramesTaken);
			if (frameAfter(Atomics.load(slots, Slot.FramesPublished), taken)) {
				const change = slotChange(slots, Slot.FramesTaken, taken);
				if (change) await change;
				continue;
			}
			const published = sketch.step(performance.now());
			Atomics.store(slots, Slot.FramesPublished, published);
			Atomics.notify(slots, Slot.FramesPublished);
		}
	} catch (error) {
		if (Atomics.load(slots, Slot.Running) !== 0) fault(error);
	}
}

export class SketchRunner {
	private readonly messageHandlers = new Set<(type: string, data: unknown) => void>();
	private readonly preferenceHandlers = new Set<() => void>();
	private readonly gpuWatch = new GpuWatch((error) => this.report(error));
	/** The motion preference as the sketch last saw it. */
	private reducedMotion: number;
	private callbacks: SketchCallbacks = {};
	/** The scene's residency groups: their names, their loads and their texture progress. */
	private readonly residency: ResidencyGroups;
	/** The residency groups whose first maps all reached the GPU, which the host heard of. */
	private residentGroups = 0;
	/** The groups whose loads ran at the last check, as the host last heard, or -1 before one. */
	private reportedLoads = -1;
	/** The residency groups whose full chains all reached the GPU, which the host heard of. */
	private residentFullGroups = 0;
	/** True once every group's full chains reached the GPU and the host heard of it. */
	private allFullResident = false;
	/** The work that the current scene named with `ctx.engine.settleAfter` and that still runs. */
	private settleHolds = 0;
	/**
	 * What failed first of the work that the current scene named before its settling ended, which
	 * leaves the scene without a part: the detail that the page's signals fail with.
	 */
	private missingPart: string | undefined;
	/** The failures of the current scene's named work that the page has not heard of yet. */
	private readonly untoldFailures: unknown[] = [];
	/**
	 * True once the current scene's settling failed before it settled, until it settles: a texture
	 * stall, or named work that left the scene without a part. Such a scene never settles for the
	 * page, so a calibration that waits for it stops. A scene that settles after a
	 * stall stands whole again, so a later calibration measures it.
	 */
	private settleFailed = false;
	/** True once the page heard that its settled signal fails, which it hears once per engine. */
	private settledFailedReported = false;
	/** Counts the scene swaps, so work that an older scene named no longer releases a hold. */
	private settleScene = 0;
	/**
	 * True once the host heard how the scene's settling ended, which it hears once per engine: that
	 * the scene settled, or that work which the sketch named failed first.
	 */
	private settledReported = false;
	/** The texel bytes a frame that the core holds, or `SKETCH_BUDGET`. */
	private uploadBudget = 0;
	/** The preset's limits on the memory of the meshes and the shadow maps. */
	private readonly limits: MemoryLimits;
	/** The time of the last frame that `paceUploads` saw, or below 0 before the first. */
	private uploadedAt = -1;
	/** What the frames of the load uploaded that the GPU has not finished. */
	private readonly uploads: WaitingUploads;
	/** True once the scene has settled and uploads keep to the setting. */
	private uploadsPaced = false;

	/** True once a development build has named the lighting that the scene never used. */
	private namedUnusedLighting = false;
	/** True when the page gives `createEngine` a `leaveOut` list, which may be empty. */
	private listsLighting = false;
	/** True once the host heard that the scene was built, which it hears once per engine. */
	private builtReported = false;
	/** When the scene last became quiet, in the frames' own time, or -1 while work runs. */
	private quietSince = -1;
	/** When the scene last became built, in the frames' own time, or -1 while work runs. */
	private builtQuietSince = -1;
	/**
	 * The residency groups that held a texture waiting to upload at the last check, with bit `n`
	 * for group `n`.
	 */
	private waitingGroups = 0;
	/** The same for a texture whose full chain is not up, with bit `n` for group `n`. */
	private waitingFullGroups = 0;
	/** The promises of `ctx.engine.resident` that wait for a group's first maps, by group id. */
	private readonly residentWaits: (ResidentWait | undefined)[] = [];
	/** The promises of `ctx.engine.resident` that wait for a group's full chains, by group id. */
	private readonly residentFullWaits: (ResidentWait | undefined)[] = [];
	/**
	 * The promises of `ctx.engine.resident` that wait for a group's first maps, for a group that no
	 * load or texture has named, by name. The group's first name moves its promise to
	 * `residentWaits`.
	 */
	private readonly unnamedWaits = new Map<string, ResidentWait>();
	/** The same for the waits for a group's full chains. */
	private readonly unnamedFullWaits = new Map<string, ResidentWait>();
	/** The groups that a promise of `ctx.engine.resident` waits for, with bit `n` for group `n`. */
	private waitedGroups = 0;
	/** The groups that a promise waits to see fully resident, with bit `n` for group `n`. */
	private waitedFullGroups = 0;
	/**
	 * In a development build, the groups that a wait in the sketch names and that no load or texture
	 * has named, which a warning has not called out yet, with the scene time when the wait began.
	 */
	private readonly sketchUnnamed = new Map<string, number>();
	/** The same for the waits for a group's full chains. */
	private readonly sketchUnnamedFull = new Map<string, number>();
	/** The same for the waits of the page's `engine.resident`, which the page names to the thread. */
	private readonly pageUnnamed = new Map<string, number>();
	/** The same for the page's waits for a group's full chains. */
	private readonly pageUnnamedFull = new Map<string, number>();
	/** In a development build, the scene time of the first frame. */
	private firstFrameAt = 0;
	/** In a development build, the scene time at which the next unnamed wait is due for a warning. */
	private unnamedDue = 0;
	/** True once the metrics header holds when the setup's texture loads decoded, once per engine. */
	private decodesMarked = false;
	/** When the latest setup function returned, on the `performance.now()` clock. */
	private setupEndedAt = 0;
	/**
	 * True when a frame with a texture upload pending may run its resource commands without drawing.
	 * The page's switch gives it, and without the switch the engine keeps it on for every device, so
	 * the first drawn frame holds every map.
	 */
	private readonly loadFrames: boolean;
	/**
	 * True when the frame in progress failed to record for engine memory, so a texture may wait to
	 * upload behind a full heap.
	 */
	private frameOutOfMemory = false;
	/** The number of the error that stopped the frame which records now, or 0. */
	private frameStopped = 0;
	/** The message of the error that stopped a frame last. */
	private stopCause = '';
	/**
	 * The scene time in seconds at which the current upload stall began, or -1 while no frame has
	 * failed for memory with a texture waiting.
	 */
	private uploadStallSince = -1;
	/** How many textures waited to upload when the runner last checked the stall. */
	private uploadStallWaiting = 0;
	/** True once the current stall reached the page, so it reports once. */
	private uploadStallReported = false;
	/** True once the setup function has returned. */
	private get setUp(): boolean {
		return this.recorded.setUp;
	}

	private set setUp(done: boolean) {
		this.recorded.setUp = done;
	}

	/** The downloads of the sketch's list, once a live setup began or took them. */
	private listed: Promise<Downloads> | undefined;
	/**
	 * Resolves the current setup's `engine.firstFrame`. It stays until the next setup arms another,
	 * after the promise has resolved too. The frame step calls it, and V8's optimized code of the
	 * step checks this very function: a resolver that a full garbage collection freed would throw
	 * that code away, and the frame step would compile again.
	 */
	private firstFrameResolve: () => void = () => {};
	/** True until the current setup's `engine.firstFrame` has resolved. */
	private firstFramePending = false;
	/** True while the start holds back its first sight (`holdFirstSight`). */
	private sightHeld = false;
	/** The work that holds back the first sight and still runs. */
	private sightHolds = 0;
	/** True once a held first sight started the model loaders' downloads (`warmLoaders`). */
	private loadersWarmed = false;
	/** True once a held first sight started the transcoder's compile (`warmTranscoder`). */
	private transcoderWarmed = false;
	/** The first frame of play that the held start recorded, or 0 before it. */
	private sightFrame = 0;
	/** When the held start last became quiet, in the frames' own time, or -1 while work runs. */
	private sightQuietSince = -1;
	/** When the held start reached its first frame, in the frames' own time. */
	private sightReachedAt = 0;
	/** True once a first frame has drawn, after which the frames may list fades (`listFades`). */
	private drewFirst = false;
	/**
	 * True while a development build watches the sketch's loads for one that waits for another:
	 * during the setup function of a live start.
	 */
	private watchesLoads = false;
	/** The frames that warm-ups during the setup published, one after another, as the last one's number. */
	private setupFrames: Promise<number> = Promise.resolve(0);
	/** True while a frame that sends the setup's texels waits for its turn, and after one failed. */
	private sending = false;
	/** The last frame that uploaded textures for a hold or a replay, or 0 before the first. */
	private loadFrame = 0;
	private readonly clock = new FrameClock();
	/** The fixed steps' clock, which the sketch's options set up. */
	private fixed = new FixedClock();
	/** The page's count of resumes as the last frame read it, and whether the page showed since. */
	private resumes = -1;
	private resumed = false;
	/** The sketch's `time`, which each frame updates in place. Its frames are those that run the sketch. */
	private readonly time = { now: 0, dt: 0, frame: 0, held: false, drawn: true };
	/**
	 * The engine's number of the frame it recorded last. The setup's frames, for warm-ups and the
	 * preset check, count here but not in `time.frame`. The core, the draw lists and the thread that
	 * draws use these numbers. `held` is true while hold mode steps the frames, so a mesh that
	 * makes its planned levels one a frame takes them all at once. `setUp` is false until the scene's
	 * setup has ended, so a query in it brings the scene up to date first.
	 */
	private readonly recorded = { frame: 0, held: false, setUp: false };
	/** The sketch's `engine.viewport`, which each frame updates in place when the canvas changed. */
	private readonly viewport = { width: 0, height: 0, pixelRatio: 1 };
	/** The page's count of canvas size changes when the viewport last read them. */
	private viewportSerial = -1;
	private gpuEpoch = 0;
	/** Reports a texture whose remake after a GPU reset failed, made once so a reset makes no closure. */
	private readonly reportRemake = (error: Error): void => this.report(error);
	/** True while the page lets a still view accumulate its frames, as the frame loop last read it. */
	private stillEnabled = true;
	/** What the core last heard: 1 for a frame that builds ahead, plus 2 where such builds stall. */
	private buildsAhead = 0;
	/** The pipelines that new versions had replaced when the frame loop last read their count. */
	private replacedPipelines = 0;
	/** True once the core draws the clouds with the reference march that the page asked for. */
	private cloudReference = false;
	/** The render scale of the temporal upscale in thousandths, or 0 while it is off. */
	private upscale = 0;
	/** True once the development probe of the two-step pass asked the core for its answers. */
	private twoStepAsked = false;
	/**
	 * Frames left before the next publish of the memory figures, while a reader samples them. It is
	 * 0 while nobody samples, so the first frame that samples publishes them.
	 */
	private memoryWait = 0;
	/** True once the first report checked that the core's areas are the ones the page names. */
	private areasChecked = false;
	private readonly record: FrameRecorder;
	/** One recorder per job worker, for the busy time the core reports for it each frame. */
	private readonly jobRecords: FrameRecorder[];
	/**
	 * The parallel work of the frames in the current window, in whole microseconds, and the
	 * window's frames.
	 */
	private jobWindowUs = 0;
	private jobWindowFrames = 0;
	/** The sketch time at which the window's first frame arrived, in seconds. */
	private jobWindowStart = 0;
	/** The sketch time at which the sketch thread times its parallel loops again, while they pause. */
	private jobPauseUntil = -1;
	/** Whether the core times the parallel loops that the sketch thread hands out. It starts untimed. */
	private timingHanded = false;
	private readonly core: CoreMemory;
	private readonly reported = new Set<string>();
	/** The frame steps' failures since the frames last recovered, which report once each. */
	private readonly frameFailures = new Set<string>();
	/** The frames recorded in a row since a frame step last failed. */
	private framesRecorded = 0;
	/** True once the frame in progress has reported an error: its update did not run to its end. */
	private updateFailed = false;
	/** True while a frame is open, so an error outside one does not mark the next frame. */
	private frameOpen = false;
	/**
	 * When the current phase of the frame started, in a typed array: the frame stores it at each
	 * phase, and a fraction stored in a field of a class instance becomes a new object at each store
	 * where the browser's middle tier runs the frame.
	 */
	private readonly phaseStart = new Float64Array(1);
	/**
	 * True while the frame in progress times its phases: only while a reader collects the frame
	 * figures, such as `engine.measure` or the stats overlay, and in hold mode, whose report gives
	 * the frames' figures. Each phase's time costs a reading of the browser's clock, which makes a
	 * number object wherever the browser's middle tier runs the code that reads it.
	 */
	private timingPhases = false;
	/** The last phase that the frame in progress ended, which names where a hold stopped. */
	private lastPhase: string | undefined;
	/** True while hold mode steps the sketch: the first failure then stops it. */
	private holding = false;
	/** Gives the thread its own Math.random back, after hold mode seeded it. */
	private restoreRandom: (() => void) | undefined;
	private readonly input: InputReader;
	/**
	 * Stops a development build's watch for add-ons that rely on input that the page does not
	 * write, which the runner keeps while it runs.
	 */
	declare private stopAddonNotes: (() => void) | undefined;
	private readonly quality: SketchQuality;
	/** The sketch's textures, whose memory budget each frame looks at. */
	private readonly textures: Textures;
	/**
	 * The frame-budget governor, which moves the render scale and the shadow settings during play.
	 * In hold mode it takes no step, and the settings apply as set.
	 */
	private readonly governor = new Governor();
	/** The governor's part of the frame loop; none in hold mode. */
	private readonly governorLoop: GovernorLoop | undefined;
	/** The governor's settled render scale that the page last heard of, or 0 for none. */
	private settledScale = 0;
	/**
	 * The GPU's time for each frame that it finished, which GPU occlusion culling's check compares
	 * with its passes on and off; none without GPU occlusion culling.
	 */
	private readonly frameTimes: RingFrames | undefined;
	/** The newest frame whose pipelines the core took as built, or 0 for none of this device. */
	private builtBefore = 0;
	/** The governor's count of changes when the core last took the settings that its steps move. */
	private stepChanges = 0;
	/** The governor's count of tier changes when the sketch last took the tier's settings. */
	private tierChanges = 0;
	/** True from a change of the tier until the sketch's handlers heard of it. */
	private tierMoved = false;
	/** The settings that the tier replaced, to give back when it leaves, or undefined outside it. */
	private tierRestore: Partial<QualitySettings> | undefined;
	/** The preset behind `tierRestore`, and the sketch's requests for one when it was read. */
	private tierPreset: QualityPreset;
	private tierRequests = 0;
	/** The `Slot.LossLevel` that a GPU loss put the level at, or 0 while no loss holds it down. */
	private lossLevel = 0;
	/**
	 * True while the page's start in the lowest quality tier after crashes lasts, whose small picture
	 * the settings' pixel floor does not raise.
	 */
	private crashTier = false;
	/** True once a sketch with `lowestTier: false` ended the tier, until a sketch that allows it starts. */
	private tierLeft = false;
	/** True where a sketch with `lowestTier: false` ends a tier that the governor did not enter itself. */
	private tierYields = false;
	/** The GPU epoch whose start level the sketch has taken. */
	private levelEpoch = 0;
	/** The budgets' count of changes when the governor last took the steps that they allow. */
	private budgetChanges = 0;
	/** The sketch's post-processing settings, which say whether bloom is on. */
	private readonly post: Post;
	/** The sketch's scene, whose lights follow the quality setting's shadow hold. */
	private readonly scene: Scene;
	private readonly render: Render;
	/** True while the sketch has bloom on, as the governor knows it. */
	private bloomOn = false;
	/**
	 * What decides whether the light that only HDR color holds draws, read afresh at each frame from
	 * one object, so the check allocates nothing.
	 */
	private readonly hdrLightFacts: HdrLightFacts = (() => {
		const runner = this;
		return {
			get settings() {
				return runner.quality.settings;
			},
			get preset() {
				return runner.quality.preset;
			},
			chose: (name) => runner.quality.chose(name),
			get probeGrid() {
				return runner.context.scene.probeGridOn;
			},
			get screenLight() {
				return !runner.core.leftOut.includes('screen_light');
			},
			get debugView() {
				return runner.debugDraw?.showsCoreView ?? false;
			},
			get scatters() {
				return runner.context.materials.scatters;
			},
		};
	})();
	/** The base of bloom's chain that the `bloomSize` setting gives. */
	private bloomSetting = 0;
	/** The `followMovingCasters` setting, which the governor's shadow steps keep. */
	private followMovers = true;
	/** The `keepStillShadows` setting, which the governor's shadow steps keep. */
	private keepStill = false;
	/** The MiB that shadow maps may take before the cascades keep no still casters. */
	private stillLimit = Number.POSITIVE_INFINITY;
	/** The `shadowCascadeBlend` setting, which the governor's shadow steps keep. */
	private cascadeBlend = 0;
	/** The samples of soft shadow edges, and the shadow filter, as the settings give them. */
	private softShadows = 0;
	private shadowFilter = 0;
	/** The settings of the levels of detail, which the governor's detail steps keep. */
	private lodThreshold = 1;
	private lodShadowThreshold = 1;
	private cardThinning = 0;
	private cardPixelRatio = 1;
	private lodFade = true;
	/** Asks the thread that draws for the shader files that the sketch will use. */
	private readonly preloads: ShaderPreloads;
	/** True while the sketch has ambient occlusion on, as the governor knows it. */
	private aoOn = false;
	/** The scale of ambient occlusion's targets that the `aoScale` setting gives, in thousandths. */
	private aoSetting = 0;
	/** True while ambient occlusion draws: the sketch has it on, and its scale is above 0. */
	private aoDrawn = false;
	/** True while the sketch has screen-space reflections on, as the governor knows it. */
	private ssrOn = false;
	/** The scale of the reflections' grid that the `ssrScale` setting gives, in thousandths. */
	private ssrSetting = 0;
	/** The most steps of the reflections' march that the `ssrSteps` setting gives. */
	private ssrStepSetting = 0;
	/** True while screen-space reflections draw: the sketch has them on, and their scale is above 0. */
	private ssrDrawn = false;
	/**
	 * The format of the scene color that the device draws now: the start's, or HDR color once an
	 * effect or the subsurface blur moved a device that started on the 8-bit path.
	 */
	private canvasSceneColor = FORMAT_CANVAS;
	/** The code of the anti-aliasing mode that the canvas draws with now. */
	private canvasAntialias = 0;
	/**
	 * True while the newest frame's anti-aliasing may still move for the scene as it stands, as
	 * `Slot.AntialiasOpen` tells the page.
	 */
	private antialiasOpen = false;
	/** The output of the anti-aliasing mode that the preset asks for. */
	private output: SceneOutput;
	/** True once an effect that needs HDR color moved the canvas off the 8-bit path. */
	private effectsHdr = false;
	/**
	 * The bounce light's verdict and the keys it reads, on a device that keeps the 8-bit path for
	 * MSAA alone, from the setup on. Its code loads only on such a device.
	 */
	private bounce: BounceFollower | undefined;
	/** The load of the verdict's code, which starts with the runner on such a device. */
	private readonly verdictCode: Promise<typeof import('../quality/bounce-verdict')> | undefined;
	/**
	 * The newest frame that recorded after a restart, until the thread that draws reports that
	 * frame drawn with every pipeline built; 0 for none. Until then each frame counts every pipeline
	 * as built and holds until they are, so no frame leaves out a pass whose pipeline the restart
	 * made new, and the frame before stays on screen meanwhile.
	 */
	private restartHold = 0;
	/** The latest frame's timestamp, in whole milliseconds. */
	private frameMs = 0;
	/** True while the scene's fog is volumetric, as the governor knows it. */
	private fogOn = false;
	/** The volumetric fog's slices that the `fogSlices` setting gives. */
	private fogSetting = 0;
	/** The render scale in thousandths where the governor does not move it: the highest. */
	private heldScale = FULL_SCALE;
	/** Whether the core knows that the scale can drop below the whole canvas, once it was told. */
	private scales: boolean | undefined;
	/** The sketch's debug drawing, in development builds only, which is also its `ctx.debug`. */
	private readonly debugDraw: DebugDraw | undefined;
	/**
	 * The development build's inspection channel, which the in-page inspector and the MCP server
	 * call. A release build holds none of it.
	 */
	private channel: DebugChannel | undefined;
	/**
	 * Runs an inspection call, in a development build only: the page's `engine.inspect`, and the
	 * sketch worker's answer to the debug channel. The property is absent in a release build.
	 */
	declare inspect?: (call: string, args?: unknown) => Promise<unknown>;
	/** The sketch's labels, which each frame projects. */
	private readonly ui: Ui;
	/** True once the sketch thread has warned that the grid cells ran out. */
	private cellsWarned = false;
	/** What a timed script's steps gave, once hold mode has performed them. */
	private scriptResult: HoldScriptResult | undefined;
	/** The recording of this session, while the page records one. */
	private recorder: Recorder | undefined;
	/** The frames that this session replays, when the page gave a recording instead of a page to play. */
	private readonly replayProgram: ReplayProgram | undefined;
	/** What a replay gave, once its frames ran. */
	private replayResult: ReplayResult | undefined;
	/** True while a replay's frames run, so each frame reads the input that the replay wrote. */
	private replaying = false;
	/** True when the page records this session's frames and input. */
	private readonly records: boolean;
	/** The start data as JSON text: a replay's own, or the page's. A recording keeps it. */
	private dataText: string | undefined;
	/** The start data that `ctx.data` gives the current setup, parsed once. */
	private contextData: unknown;
	/** The promise that `ctx.engine.firstFrame` gives the current setup. */
	private currentFirstFrame: Promise<void> = Promise.resolve();
	/** True while a swap frees the old scene and builds the new one, when no frame steps. */
	private swappingNow = false;
	/** Settles when the swap in progress has ended, which a frame loop that waits reads. */
	private swapBarrier: Promise<void> = Promise.resolve();
	private releaseSwapBarrier: (() => void) | undefined;
	/**
	 * True while a swap's first frame has not drawn, when the frame step must not resolve the
	 * sketch's `engine.firstFrame` on an earlier frame's completion.
	 */
	private waitingSwapFirstFrame = false;
	/** The address of the sketch module whose setup made the current scene. */
	private sketchAddress: string;
	/**
	 * True once a development build warned that the current sketch's materials near the limit of
	 * the material table.
	 */
	private materialsWarned = false;
	/** The models that this session's loads made, which a teardown destroys. */
	private readonly swapPrefabs = new Set<Prefab>();
	/**
	 * True when the session runs fixed frames rather than the page's: hold mode, which steps to a
	 * time, or a replay, which steps through a recording.
	 */
	private readonly holdsFrames: boolean;
	/**
	 * True while the calibration measures the frames of play. The governor waits until it ends, so
	 * the calibration measures each preset at the full render scale.
	 */
	private checking = false;
	/** How the calibration's current switch draws its frames. */
	private switching: PresetSwitch | undefined;
	/** True while the calibration's frames only build pipelines or read the display's rate. */
	private drawsNothing = false;
	/** True when the sketch starts the calibration itself, with `calibrateOnCall`. */
	private calibratesOnCall = false;
	/** True once this start queued the other presets' builds, or found that it builds none. */
	private prebuildQueued = false;
	/**
	 * The builds ahead of the other presets that the calibration can try, once their module has
	 * loaded. Only a start that may build ahead loads it (`prebuildPresets`).
	 */
	private ahead: BuildsAhead | undefined;
	/** True while the module of the builds ahead loads. */
	private aheadPending = false;
	/** The load of the module of the builds ahead, once a start that calibrates began it. */
	private aheadModule: Promise<typeof import('./builds-ahead')> | undefined;
	/** The calibration of this start, once the start or the sketch asked for it. */
	private calibration: Promise<boolean> | undefined;
	/** True while a calibration runs. */
	private calibrating = false;
	/** True once a calibration of this start found a preset. */
	private calibrated = false;
	/** True while the calibration of this start waits for the scene to settle during play. */
	private calibratesSettled = false;
	/**
	 * The refresh rate that the thread that draws measured when the sketch's setup returned, before
	 * the frames of play loaded the GPU, or 0 before it measured one. The calibration's target and
	 * the governor's start from it.
	 */
	private setupRefreshHz = 0;
	readonly context: SketchContext;

	/**
	 * Starts the engine on the core's thread. `holdSeconds` starts hold mode at that sketch time: it
	 * seeds this thread's math.random, and routes Math.random to it, at once. So the runner must
	 * exist before the sketch module loads, and `setup` then steps the sketch to that time.
	 * `holdScript` gives hold mode the input steps, property writes and dumps to perform as it steps.
	 */
	constructor(
		post: PagePoster,
		private readonly metrics: ArrayBufferLike,
		private readonly sketch: SketchCore,
		private readonly holdSeconds?: number,
		private readonly holdScript?: HoldScript,
		replay?: ReplayProgram,
		record = false,
		debugStart?: DebugStartOptions,
	) {
		// A runner starts with each engine, so a helper that a stop ended starts afresh.
		startHelperWorkers();
		this.replayProgram = replay;
		this.records = record;
		this.sketchAddress = sketch.sketchUrl;
		this.dataText = replay === undefined ? sketch.data : replay.data;
		this.holdsFrames = holdSeconds !== undefined || replay !== undefined;
		this.record = new FrameRecorder(metrics, Role.Sketch);
		this.uploads = new WaitingUploads(metrics);
		this.jobRecords = Array.from(
			{ length: sketch.jobWorkers },
			(_, k) => new FrameRecorder(metrics, Role.Job + k),
		);
		const { glue, device } = sketch;
		this.limits = new MemoryLimits(glue);
		const { slots } = sketch.control;
		this.loadFrames = sketch.loadFrames ?? true;
		this.canvasSceneColor = device.sceneColor;
		this.canvasAntialias = device.antialias;
		this.output = device;
		// A device whose MSAA keeps the 8-bit path, as compatibility mode's does, decides between
		// MSAA and the bounce light by measure.
		if (
			Object.values(device.outputs).some(
				(output) =>
					output.sceneColor === FORMAT_CANVAS && output.effectsSceneColor !== FORMAT_CANVAS,
			)
		)
			this.verdictCode = import('../quality/bounce-verdict');
		glue.setMemoryMaximum(device.memoryMaximumMiB ?? 0);
		const status = glue.initEngine(
			sketch.jobWorkers,
			device.expectedObjects,
			MAX_BATCHES,
			COMMAND_CAPACITY,
			device.storageBindingBytes,
			device.webgl2,
			device.capabilities,
			device.maxTextureSize,
			device.sceneColor,
			device.sceneColorTruncates,
			device.antialias,
			device.transparent,
			device.cellCulling,
			device.depthPrepass,
			device.prepassColor,
			device.mirrorPrepass,
			device.skinning,
			device.indexInstances,
			device.largeWorld,
			device.gpuOcclusion,
			device.directDraws,
			device.shadowDepthBits,
		);
		if (status !== 0) throw coreFailure(glue, 'createEngine');
		if (glue.allowMotion(...device.motionTargets) !== 0) throw coreFailure(glue, 'createEngine');
		this.core = new CoreMemory(glue, sketch.memory, glue.arraysMovedAddress());
		this.core.leftOut = device.leaveOut ?? [];
		this.listsLighting = device.leaveOut !== undefined;
		if (device.occlusionBuffer > 0) glue.setOcclusionBuffer(device.occlusionBuffer);
		if (device.gpuOcclusion) glue.setOcclusionReadSlot(Slot.OcclusionRead);
		if (device.gpuOcclusion && !device.occlusionCheck) glue.holdOcclusionCheck(true);
		// Hold mode and a replay draw every frame with every pipeline built, so their first frame
		// creates the ones that a live start builds behind its first.
		if (this.holdsFrames) glue.setFixedFrames(true);
		if (device.recordsShaders) glue.setListsFades(true);
		this.frameTimes = device.gpuOcclusion ? new RingFrames(metrics, Role.Completion) : undefined;
		if (sketch.jobWorkers > 0) {
			// The page ends the job workers' loops through these words when the engine stops, and
			// lets them run the browser's measurement of its memory through the yield word.
			Atomics.store(slots, Slot.JobsWakeAddress, glue.jobsWakeAddress());
			Atomics.store(slots, Slot.JobsStopAddress, glue.jobsStopAddress());
			Atomics.store(slots, Slot.JobsYieldAddress, glue.jobsYieldAddress());
			Atomics.store(slots, Slot.JobsReady, 1);
			Atomics.notify(slots, Slot.JobsReady);
		}
		this.reducedMotion = Atomics.load(slots, Slot.ReducedMotion);
		this.input = new InputReader(sketch.control, sketch.keyCodes);
		const report = sketch.textureProgress;
		this.residency = new ResidencyGroups(
			report &&
				((phase, done, total, figures, group) =>
					report.call(sketch, phase, done, total, figures, group)),
		);
		this.residency.onNamed = (name, id) => this.groupNamed(name, id);
		const textures = new Textures(
			this.core,
			sketch.sendImage,
			this.time,
			device.capabilities,
			() => {
				this.quality.own('uploadBytesPerFrame');
				this.uploadBudget = SKETCH_BUDGET;
			},
			(id) => imagesArrived(slots, id),
			device.webgl2,
			device.derivedCache,
			() => this.quality.own('textureMemoryMiB'),
			post,
			this.residency,
		);
		// A device that draws on the CPU keeps the whole render scale once a step below it failed:
		// its two-step upscale costs about what the smaller scene saves (D-237).
		this.governor.setSoftware(device.softwareRenderer);
		// The page's `?tier=off` switch keeps the tier out, which a test that measures the presets
		// asks for.
		this.governor.setLowestTier(sketch.quality.lowestAllowed !== false);
		this.governorLoop =
			holdSeconds === undefined
				? new GovernorLoop(
						this.governor,
						metrics,
						{
							shadowCasters: () => glue.shadowCasters(),
							hasLevels: () => glue.hasLevels() !== 0,
							loading: () => glue.textureStat(TEXTURE_STAT_WAITING, 0) > 0,
							pipelinesStarted: () =>
								Atomics.load(this.sketch.control.slots, Slot.PipelinesStarted),
							pipelinesBuilding: () =>
								Atomics.load(this.sketch.control.slots, Slot.PipelinesBuilding) !== 0,
						},
						sketch.maxTargetFps,
					)
				: undefined;
		// The watch for lasting headroom loads only on a start whose stored calibration asks for it.
		// Where its file does not arrive, the start calibrates again only once the result is old.
		const { roomMs } = sketch.quality;
		const loop = this.governorLoop;
		if (roomMs !== undefined && loop)
			void import('../quality/headroom')
				.then(({ HeadroomWatch }) =>
					loop.watchHeadroom(
						new HeadroomWatch(roomMs, sketch.capabilities.tier === 'webgl2', () =>
							this.heardRoom(),
						),
					),
				)
				.catch((error) => console.warn(error));
		// Alpha to coverage fades a mask's edges only on targets with MSAA.
		this.preloads = new ShaderPreloads(sketch.sendPreload);
		this.preloads.setUsable('coverage', device.antialias === ANTIALIAS_MSAA);
		this.preloads.setPassFacts({
			tier: sketch.capabilities.tier,
			device,
			settings: () => this.quality.settings,
		});
		this.tierPreset = sketch.quality.preset;
		const { governor } = this;
		const bloomSize = () => this.bloomSetting / 2 ** governor.bloomHalvings;
		this.quality = new SketchQuality(
			sketch.quality,
			(update, changed) => {
				this.applyFrameSettings(update.settings, update.preset);
				this.applyQualityGates(update.settings);
				textures.applyQuality(update.settings, changed);
				if (changed.includes('uploadBytesPerFrame'))
					this.uploadBudget = update.settings.uploadBytesPerFrame;
				sketch.applyQuality(update);
				// A preset or the sketch gives the settings their own values again, and the tier
				// keeps its cuts. A new preset's values are the ones that the tier's end gives back.
				this.followTierPreset(update.preset);
				// Turning the governor off ends the tier inside this call, so the settings go back before
				// the sketch's next change.
				if (this.governor.lowest || this.tierRestore) this.applyTierSettings();
			},
			() => this.settle(true),
			() => this.measuredScale() / FULL_SCALE,
			{
				get steps() {
					return governor.steps;
				},
				get farCascadeInterval() {
					return governor.farInterval;
				},
				get shadowFilter() {
					return governor.filter as 1 | 3 | 5;
				},
				get bloomSize() {
					return bloomSize();
				},
				get aoScale() {
					return governor.aoScale / FULL_SCALE;
				},
				get ssrScale() {
					return governor.ssrScale / FULL_SCALE;
				},
				get contactShadowSteps() {
					return governor.contactSteps;
				},
				get farAnimationInterval() {
					return governor.animationInterval;
				},
				get lowest() {
					return governor.lowest;
				},
			},
			textures.memory,
		);
		// The core takes every texture setting of the preset before the setup runs, so a sketch's own
		// budget wins until the setting changes. The page applies the settings it owns.
		textures.applyQuality(this.quality.settings, SKETCH_SETTINGS);
		this.uploadBudget = this.quality.settings.uploadBytesPerFrame;
		// The page's own setting, which is not one of the preset's: it keeps the copies that bring
		// each texture's map back after the GPU is lost.
		glue.setTextureOption(TEXTURE_OPTION_KEEP_COPIES, sketch.quality.keepCopies === true ? 1 : 0);
		this.quality.runCalibration = () => this.calibrate(this.setUp);
		this.textures = textures;
		if (sketch.quality.lowest === true) {
			// The page started in the tier, so the settings carry its values already. Remember the
			// preset's, which the governor gives back when the frames have room for its window.
			const { preset } = sketch.quality;
			const path = sketch.capabilities.tier;
			this.governor.startLowest(
				thousandths(presetValue('minRenderScale', preset, path)),
				thousandths(presetValue('maxRenderScale', preset, path)),
			);
			this.crashTier = sketch.quality.afterCrashes === true;
			this.tierYields = sketch.quality.lowestYields === true;
			this.tierRestore = tierRestoreSettings(
				presetSettings(preset, sketch.quality.optionsAfterTier, path),
			);
			this.tierChanges = this.governor.tierChanges;
		}
		this.applyFrameSettings(this.quality.settings, this.quality.preset);
		this.readViewport();
		const host: DebugHost = {
			showStats: sketch.showStats,
			probePixel: sketch.probePixel,
			loadDebugShaders: sketch.loadDebugShaders,
			failed: (error) => {
				// Each failed load is an event of its own, so the same message counts again.
				this.reported.delete(error.message);
				this.tellFailure(error);
			},
			metrics,
			threads: sketch.threads,
			sources: {
				tier: sketch.capabilities.tier,
				preset: () => this.quality.preset,
				renderScaleThousandths: () => this.renderScale(),
				wasmBytes: () => this.core.bytes,
				materials: () => Atomics.load(slots, Slot.MaterialsTaken),
			},
		};
		const templates = new ShaderTemplates(
			sketch.sendShader,
			device.webgl2 ? 'glsl' : 'wgsl',
			sketch.sendBuilds,
			device.shaderBits & (PERMUTATION_DRAW_INDEX | PERMUTATION_TONE_MAP),
		);
		sketch.onAskBuilds((template, set) => templates.answer(template, set));
		const materials = new Materials(this.core, templates, this.preloads);
		const geometry = new Geometry(this.core, this.preloads);
		const scene = new Scene(
			this.core,
			this.recorded,
			device.webgl2,
			() => this.warmUp(),
			new FrameCameras(this.core, sketch.control, this.input),
			{ geometry, materials },
			this.input,
		);
		this.scene = scene;
		geometry.users = scene;
		scene.needSoftSun = () => this.preloads.needSoftSun();
		scene.needCloudShadows = () => {
			this.preloads.need('cloud_shadow');
			this.preloads.needCloudShadows();
		};
		// The capsules' pass reads what ambient occlusion's steps leave, so it needs their file too.
		scene.needCapsules = () => {
			this.preloads.need('ao');
			this.preloads.need('capsules');
		};
		scene.screenTargets = device.occlusionTargets;
		scene.probeHost = {
			sendGenerator: (id) => textures.sendProbeGenerator(id),
			floatTargets: device.occlusionTargets,
			time: this.recorded,
		};
		this.post = new Post(
			this.core,
			device.effectsSceneColor !== FORMAT_CANVAS,
			device.occlusionTargets,
			materials.shaders,
			templates,
			device.joinEffects,
			new GradeTable(textures),
			this.quality,
		);
		// The tier may start with the cuts already on, so the engine takes them before the sketch's
		// setup runs.
		this.applyQualityGates(this.quality.settings);
		this.render = new Render(
			this.core,
			scene,
			materials.shaders,
			templates,
			textures.maxSize,
			device.webgl2,
		);
		// A pass's target has the scene color's format: 8-bit color only on the 8-bit path.
		textures.passFormat = device.sceneColor === FORMAT_CANVAS ? 'rgba8unorm' : 'rgba16float';
		this.ui = new Ui(
			controlLabels(slots.buffer),
			scene,
			this.core,
			scene.frameCameras,
			sketch.sendLabelSlot,
		);
		this.debugDraw = DEV ? new DebugDraw(this.core, host, scene) : undefined;
		// The page's debug switches apply before the sketch's setup, so a sketch that never calls
		// the debug API still draws them. A feature that registers an add-on view during the setup
		// starts it when it registers.
		if (debugStart !== undefined) this.debugDraw?.start(debugStart);
		const debug = this.debugDraw ?? new SketchDebug(host);
		if (DEV) {
			// The channel reads the scene, the render passes and the quality settings that the
			// inspector changes, and outlines the object that it selects.
			const channel = new DebugChannel({
				scene,
				render: this.render,
				quality: this.quality,
				debug,
				debugDraw: this.debugDraw,
				info: () => ({
					tier: sketch.capabilities.tier,
					preset: this.quality.preset,
					renderScale: this.renderScale() / FULL_SCALE,
				}),
			});
			this.channel = channel;
			this.inspect = (call, args) => channel.inspect(call, args);
		}
		const holdsFrames = this.holdsFrames;
		this.contextData = this.dataText === undefined ? undefined : JSON.parse(this.dataText);
		const runner = this;
		const firstFrame = this.armFirstFrame();
		this.currentFirstFrame = firstFrame;
		this.askStallProbe();
		// A start that calibrates fetches the module of the builds ahead while the scene loads, so the
		// builds wait for no download once the first frame has drawn.
		if (!holdsFrames && this.sketch.quality.calibrateTo !== undefined && !this.quality.picked)
			this.loadAhead().catch(() => {});
		this.context = {
			get data() {
				return runner.contextData;
			},
			time: this.time,
			engine: {
				viewport: this.viewport,
				capabilities: sketch.capabilities,
				held: this.holdsFrames,
				get firstFrame() {
					return runner.currentFirstFrame;
				},
				resident: (group?: string, options?: ResidentOptions) => runner.residentOf(group, options),
				settleAfter: (work: PromiseLike<unknown>, options?: SettleOptions) =>
					runner.settleAfter(work, options),
				onGpuChange: (handler) => this.gpuWatch.onChange(handler),
			},
			scene,
			materials,
			geometry,
			textures,
			assets: lazyAssets(
				textures,
				sketch.pageUrl,
				{ core: this.core, geometry, materials, scene },
				() => this.listed,
				() => this.watchesLoads,
				this.holdsFrames,
				this.residency,
				() => this.currentFirstFrame,
				this.swapPrefabs,
			),
			input: this.input,
			post: this.post,
			render: this.render,
			ui: this.ui,
			quality: this.quality,
			preferences: {
				get reducedMotion() {
					return !holdsFrames && Atomics.load(slots, Slot.ReducedMotion) !== 0;
				},
				onChange: (handler) => {
					this.preferenceHandlers.add(handler);
					return () => this.preferenceHandlers.delete(handler);
				},
			},
			page: {
				post: (type, data, transfer) => post(type, data, transfer),
				onMessage: (handler) => {
					this.messageHandlers.add(handler);
					return () => this.messageHandlers.delete(handler);
				},
			},
			debug,
		};
		// A page that started the engine with `input: false` writes no input. A development build
		// says so, once for each kind, when the sketch relies on it.
		if (DEV && Atomics.load(slots, Slot.InputOff) !== 0) {
			const notes = new InputOffNotes();
			this.input.inputOffNotes = notes;
			noteInputReads(this.context, notes);
			// The controls read the input, whenever the sketch loads them: in its module, in its
			// setup, or later.
			this.stopAddonNotes = sketch.hearAddons?.((name) => {
				if (name === '@null3d/controls') notes.note('controls');
			});
		}
		// Last, so a constructor that fails leaves the thread's own Math.random in place.
		const seed =
			holdSeconds !== undefined
				? HOLD_SEED
				: (replay?.seed ?? (record ? RECORDING_SEED : undefined));
		if (seed !== undefined) this.restoreRandom = seedMathRandom(seed);
		// The level plans that the setup starts hand over their levels when the hold begins, in the
		// order they started, so the scene's meshes sit in engine memory in one order on every run.
		// Last too, so a constructor that fails leaves the plans handing over as they answer.
		if (holdSeconds !== undefined) holdPlans();
	}

	/**
	 * Lets every job worker take a software renderer's setup loads: with the first worker reserved
	 * for frames, one transcode runs at a time, and a software renderer's slow frames leave the
	 * others waiting. A calibration before play needs its frames, and hold mode and a replay draw their
	 * own, so each keeps the reservation.
	 */
	private beginLoads(): void {
		if (!this.sketch.device.softwareRenderer || this.holdsFrames) return;
		if (this.sketch.quality.calibrateTo !== undefined) return;
		const tasks = jobTasks();
		if (tasks) tasks.reserveFrameWorker = false;
	}

	/**
	 * Keeps the governor out of the lowest quality tier for the sketch that is about to start. A tier
	 * that already runs ends, and the scene draws at the whole render scale from its first frame. The
	 * tier stays where crashes, a lost GPU or the page's switch asked for it.
	 */
	private keepOutOfTier(): void {
		const { governor } = this;
		governor.setLowestTier(false);
		if (!governor.lowest || this.lossLevel !== 0) return;
		if (governor.pinned && !this.tierYields) return;
		governor.leaveForSketch();
		this.applyTierSettings();
		// The settings gave the range back only now, so the scale rises after them.
		governor.takeHighest();
		this.tierLeft = true;
	}

	/**
	 * Lets the lowest quality tier in for the sketch that a swap is about to start, unless the page's
	 * switch keeps it out. On a small tablet at Low, a tier that only the sketch before it ended starts
	 * again, as the page's start there does: a heavy scene's first frame at the whole render scale can
	 * lose the GPU. The governor has to run, since only it can end the tier.
	 */
	private allowTier(): void {
		const { governor, quality } = this;
		const { lowestAllowed, smallTablet, optionsAfterTier } = this.sketch.quality;
		governor.setLowestTier(lowestAllowed !== false);
		const { settings } = quality;
		const small = smallTablet === true && quality.preset === 'low' && settings.governor;
		const again = this.tierLeft && small && !governor.lowest;
		this.tierLeft = false;
		if (!again) return;
		this.tierYields = true;
		const { minRenderScale, maxRenderScale } = settings;
		this.tierRestore = tierRestoreSettings(settings);
		governor.startLowest(thousandths(minRenderScale), thousandths(maxRenderScale));
		const tier = lowestTierSettings(this.sketch.capabilities.tier, true, optionsAfterTier);
		const floor = quality.owns('minRenderScale') ? minRenderScale : tier.minRenderScale;
		const cap = Math.min(maxRenderScale, tier.maxRenderScale ?? 1);
		void quality.setGoverned({
			...tier,
			minRenderScale: floor,
			maxRenderScale: Math.max(cap, floor ?? 0),
		});
		this.applyTierSettings();
	}

	/** Reserves the first job worker for frames again, once a setup's loads end. */
	private endLoads(): void {
		const tasks = jobTasks();
		if (tasks) tasks.reserveFrameWorker = true;
	}

	/**
	 * Runs the sketch's setup function, which returns the sketch's callbacks. On a start that
	 * calibrates, the calibration follows, and the setup resolves after it, unless the scene waits
	 * for named work or the sketch calibrates on its own call: the calibration then measures the
	 * frames of play later. In hold mode, it then steps the sketch to the held time
	 * (see `hold`). Options out of range fail with E1214 before the setup function runs. A live
	 * start's listed files are downloading by then; hold mode, a replay and a recording leave each
	 * file to its load, so their order stays as without the list.
	 */
	async setup(sketch: SketchDefinition): Promise<void> {
		const { options } = sketch;
		this.beginLoads();
		this.beginResidency();
		try {
			// The page's switch keeps no data, whatever store the sketch names. A store set here is
			// ready before the setup's first load.
			this.textures.setCacheStore(this.sketch.device.derivedCache ? options.cache : false);
			this.fixed = new FixedClock(options.fixedRate, options.maxFixedSteps);
			if (this.verdictCode)
				this.bounce ??= new (await this.verdictCode).BounceFollower(
					this.context.scene,
					this.sketch.glue,
					this.sketch.control.slots,
					this.core,
				);
			// A sketch whose own thread limits its frames keeps the governor out of the lowest tier:
			// its smaller render cannot speed the sketch work, so the cut only loses the picture.
			if (options.lowestTier === false) this.keepOutOfTier();
			const live = !this.holdsFrames && !this.records;
			if (options.downloads !== undefined) {
				const { pageUrl, listed = {} } = this.sketch;
				listedAddresses(options.downloads, pageUrl);
				if (live) {
					startListedFiles(listed, sketch, pageUrl);
					this.listed = listed.downloads;
				}
			}
			const lighting = this.prepareLighting(options.lightingCheck);
			// The setup grows the scene, and a page that stalls here reports the time it spent doing it.
			this.record.markSetupStart();
			const growing = performance.now();
			// The development warning watches the setup function's own loads. A setup that fails ends
			// the start, so the watch needs no end of its own then.
			if (DEV) this.watchesLoads = live && options.serialLoadWarning !== false;
			this.textures.landed = this.sendTexels;
			this.callbacks = (await sketch.setup(this.context)) ?? {};
			this.textures.landed = undefined;
			if (DEV) this.watchesLoads = false;
			await this.checkSetupLighting(lighting);
			this.setupEndedAt = performance.now();
			this.record.markSetupDone(this.setupEndedAt - growing);
			this.setupRefreshHz = refreshRate(this.metrics);
			this.governorLoop?.startTarget(this.setupRefreshHz);
			const calibrates = !this.holdsFrames && this.sketch.quality.calibrateTo !== undefined;
			const { calibrated, settledScale } = this.sketch.quality;
			if (calibrated) this.startScale(calibrated, this.quality.preset, settledScale);
			this.calibratesOnCall = options.calibrateOnCall === true;
			if (calibrates) {
				// A sketch that calibrates later, or whose scene lacks a part, leaves the start with no
				// check to wait for.
				if (this.calibration) await this.calibration;
				else if (options.calibrateOnCall || this.quality.picked || this.lacksPart())
					this.quality.report(undefined);
				// The work that the sketch named stands only later in play, so the calibration measures
				// the scene then.
				else if (this.settleHolds > 0) this.calibratesSettled = true;
				else await this.calibrate();
			}
			// Warm-ups that the setup started without waiting for them publish their frames first, so
			// the frame loop never records while a setup frame does.
			await this.setupFrames;
			if (this.records) {
				// The format's code loads only for a session that records one, so a page that records
				// nothing downloads none of it.
				const { Recorder: Recording } = await import('../shared/recording');
				this.recorder = new Recording(RECORDING_SEED, this.sketch.keyCodes);
				this.input.recorder = this.recorder;
			}
			this.setUp = true;
			this.reportWorkFailure();
			if (this.holdSeconds !== undefined) await this.hold(this.holdSeconds);
			else if (this.replayProgram !== undefined) await this.replay(this.replayProgram);
			// Hold mode and a replay record no frame after their last, so the sketch's `firstFrame`
			// work can no longer change the frames that they show.
			if (this.holdsFrames) this.reachFirstFrame();
		} catch (error) {
			// A setup that fails, at any step, leaves no runner to dispose, so the runner stops hearing
			// add-ons now.
			if (DEV) this.stopAddonNotes?.();
			throw error;
		} finally {
			this.textures.landed = undefined;
			// The reservation comes back before the progress flush, which runs the page's reporter.
			this.endLoads();
			this.residency.endSetup();
		}
	}

	/**
	 * Sets what the scene's lighting check does, and starts the download of its rules where the
	 * check runs in this build, so the download runs beside the setup. A failed download fails the
	 * start at the check that ends the setup.
	 */
	private prepareLighting(mode: LightingCheck = 'warn'): Promise<void> {
		const { scene } = this.context;
		scene.setLightingCheck(mode);
		const ready = scene.prepareLighting();
		// A setup that fails first leaves the download's own failure with no one to hear it.
		ready.catch(() => {});
		return ready;
	}

	/**
	 * Runs the scene's lighting check on the scene that the setup built, once its rules have
	 * downloaded, before a frame draws it. With `'error'`, a fault fails the setup.
	 */
	private async checkSetupLighting(ready: Promise<void>): Promise<void> {
		await ready;
		const error = this.context.scene.checkLighting();
		if (error) throw error;
	}

	/**
	 * True while no frame steps: a scene swap frees the old scene and builds the new one, or the
	 * thread that draws loads the shaders of a debug view that the first frame shows.
	 */
	get stepsWait(): boolean {
		return (
			this.swappingNow ||
			(DEV && this.time.frame === 0 && this.debugDraw?.viewLoading !== undefined)
		);
	}

	/** Settles when the wait in progress has ended, or at once when none runs. */
	async stepsResume(): Promise<void> {
		await this.swapBarrier;
		await this.debugViewLoaded();
	}

	/**
	 * Settles once a debug view that the sketch asked for shows from the next frame on, or its
	 * shaders did not load and the view before it stays. A frame that must show the view waits here.
	 */
	private async debugViewLoaded(): Promise<void> {
		while (DEV && this.debugDraw?.viewLoading) await this.debugDraw.viewLoading;
	}

	/**
	 * Waits for the debug view that the sketch asked for, for a session whose picture must show it.
	 * Throws when its shaders did not load, as the picture would show another view.
	 */
	private async heldViewLoaded(): Promise<void> {
		await this.debugViewLoaded();
		const failed = this.debugDraw?.viewFailed;
		if (failed) throw failed;
	}

	/**
	 * Waits for the debug view that the held frame's own code asked for, which one more frame shows,
	 * and resolves with true. Throws when the session `drewBefore` that frame, as it then draws no more.
	 */
	private async lateViewLoaded(drewBefore: boolean): Promise<boolean> {
		await this.heldViewLoaded();
		if (drewBefore)
			throw new EngineError(
				'E1451',
				'the sketch asked for a debug view in the last frame of a session that draws the frame before it too, and the shaders came after both. Ask for the view in an earlier frame.',
			);
		return true;
	}

	/**
	 * Replaces the scene in place: frees everything the old setup made, then runs `sketch`'s setup
	 * over the same engine core, GPU device and managers, and resolves once the new scene's first
	 * frame has drawn with every pipeline built. The definition must have loaded already, so its
	 * download fails before the old scene goes. A swap refused or cancelled before this call leaves
	 * the old scene untouched. A setup that throws leaves no scene: what it made is freed, the
	 * frame loop draws the empty scene, and the error rejects the call.
	 */
	async swap(
		sketch: SketchDefinition,
		address: string,
		dataText: string | undefined,
		hooks: { stage(stage: SceneSwapStage): void },
	): Promise<void> {
		if (this.swappingNow)
			throw new EngineError(
				'E1427',
				'engine.swapScene() found another swap of this engine still running. Wait for the one before it to settle.',
			);
		if (this.holdsFrames || this.records || this.replayProgram !== undefined)
			throw new EngineError(
				'E1427',
				'engine.swapScene() cannot replace the scene of hold mode, a replay or a recording, whose scene is the one that the hold, the replay or the recording draws.',
			);
		if (this.checking)
			throw new EngineError(
				'E1427',
				'engine.swapScene() cannot replace the scene while the calibration measures it. Wait for engine.presetChecked, then swap.',
			);
		if (Atomics.load(this.sketch.control.slots, Slot.Paused) !== 0)
			throw new EngineError(
				'E1427',
				'engine.swapScene() cannot replace the scene while the engine is paused, because the new scene needs a frame to draw. Call engine.setPaused(false), then swap.',
			);
		this.swappingNow = true;
		this.swapBarrier = new Promise<void>((resolve) => {
			this.releaseSwapBarrier = resolve;
		});
		try {
			// The drawing thread must take the last frame that the old scene recorded before its
			// resources go, so it never reads a list that names freed objects.
			await this.waitForLastFrame();
			hooks.stage('dispose');
			this.disposeScene();
			hooks.stage('setup');
			this.prepareSwap(address, dataText);
			await this.runSwapSetup(sketch);
			hooks.stage('first-frame');
			if (!(await this.drawSetupFrame()))
				throw new EngineError('E1420', 'a call reached the engine after it stopped.');
			// The setup frame is the new scene's first: wait until the thread that draws built every
			// pipeline that it needs, so the picture is complete when the swap resolves.
			await this.setupFrameBuilt(this.recorded.frame);
			this.waitingSwapFirstFrame = false;
			this.reachFirstFrame();
		} catch (error) {
			// A setup that failed leaves no half-built scene: free what it made and draw nothing.
			try {
				this.disposeScene();
				// Draw the empty scene once, so the canvas does not keep the half-built picture, or the
				// old scene's, after the swap failed.
				await this.drawSetupFrame();
			} catch (teardown) {
				console.error(teardown);
			}
			this.setUp = false;
			this.waitingSwapFirstFrame = false;
			throw error;
		} finally {
			this.swappingNow = false;
			const release = this.releaseSwapBarrier;
			this.releaseSwapBarrier = undefined;
			release?.();
		}
	}

	/** Waits until the drawing thread has taken the frame that was published last. */
	private async waitForLastFrame(): Promise<void> {
		const { slots } = this.sketch.control;
		if (Atomics.load(slots, Slot.Running) === 0) return;
		await reached(slots, Slot.FramesTaken, Atomics.load(slots, Slot.FramesPublished));
	}

	/**
	 * Frees the current setup's scene while its callbacks still work: its own `onDestroy` first,
	 * then its objects and passes, then the meshes, materials, models and textures that no object
	 * uses any more.
	 */
	private disposeScene(): void {
		try {
			this.callbacks.onDestroy?.();
		} catch (error) {
			console.error(error);
		}
		this.callbacks = {};
		this.setUp = false;
		this.messageHandlers.clear();
		this.preferenceHandlers.clear();
		this.gpuWatch.clear();
		this.quality.handlers.clear();
		if (DEV) {
			this.stopAddonNotes?.();
			this.stopAddonNotes = undefined;
		}
		this.watchesLoads = false;
		// The work that the scene named may never end once the scene is gone, and the load that it
		// waits for can fail as its objects go, so it neither holds the signals nor reports.
		this.settleHolds = 0;
		this.endFirstSight();
		this.missingPart = undefined;
		this.untoldFailures.length = 0;
		this.settleFailed = false;
		this.settleScene++;
		this.residency.abandon();
		this.dropResidentWaits();
		this.ui.clear();
		this.render.removeAll();
		this.context.scene.destroyContents();
		for (const prefab of [...this.swapPrefabs]) {
			if (!prefab.live) continue;
			try {
				prefab.destroyForSwap();
			} catch (error) {
				console.error(error);
			}
		}
		this.swapPrefabs.clear();
		this.context.geometry.destroyAll('geometry.destroy');
		this.context.materials.destroyAllForSwap();
		// The post chain's table textures go with the scene, so the core stops naming them before
		// the store frees them, and the next setup sets its own.
		this.post.resetSceneResources();
		this.textures.destroyAll();
		this.context.scene.stopPicks();
		this.render.stopReads();
		this.listed = undefined;
	}

	/** Starts the new setup's sketch time, first frame and data, before its setup runs. */
	private prepareSwap(address: string, dataText: string | undefined): void {
		this.sketchAddress = address;
		this.materialsWarned = false;
		this.dataText = dataText;
		this.contextData = dataText === undefined ? undefined : JSON.parse(dataText);
		this.currentFirstFrame = this.armFirstFrame();
		this.waitingSwapFirstFrame = true;
		this.time.now = 0;
		this.time.dt = 0;
		this.time.frame = 0;
		this.time.held = false;
		this.time.drawn = true;
		this.recorded.held = false;
		this.input.reset();
		this.input.resetActions();
		this.clock.reset();
		// The old scene's quiet time was read on the clock that restarts.
		this.quietSince = -1;
		this.builtQuietSince = -1;
		// So was the pause of its job workers' growth, and its window holds that scene's work.
		this.jobPauseUntil = -1;
		this.jobWindowUs = 0;
		this.jobWindowFrames = 0;
		this.setupFrames = Promise.resolve(this.recorded.frame);
		this.setUp = false;
		this.frameOutOfMemory = false;
		this.uploadStallSince = -1;
		this.uploadStallWaiting = 0;
		this.uploadStallReported = false;
	}

	/**
	 * Runs the new sketch's setup over the managers that the old scene used, without the preset
	 * check, a hold or a replay. Its options' cache, fixed step, lowest tier and download list apply
	 * as a start's do.
	 */
	private async runSwapSetup(sketch: SketchDefinition): Promise<void> {
		const { options } = sketch;
		this.beginLoads();
		this.beginResidency();
		try {
			this.textures.setCacheStore(this.sketch.device.derivedCache ? options.cache : false);
			this.fixed = new FixedClock(options.fixedRate, options.maxFixedSteps);
			if (options.lowestTier === false) this.keepOutOfTier();
			else this.allowTier();
			if (options.downloads !== undefined) {
				const { pageUrl, listed = {} } = this.sketch;
				listedAddresses(options.downloads, pageUrl);
				startListedFiles(listed, sketch, pageUrl);
				this.listed = listed.downloads;
			}
			const lighting = this.prepareLighting(options.lightingCheck);
			this.record.markSetupStart();
			const growing = performance.now();
			if (DEV) this.watchesLoads = options.serialLoadWarning !== false;
			this.sending = false;
			this.textures.landed = this.sendTexels;
			this.callbacks = (await sketch.setup(this.context)) ?? {};
			this.textures.landed = undefined;
			if (DEV) this.watchesLoads = false;
			await this.checkSetupLighting(lighting);
			this.setupEndedAt = performance.now();
			this.record.markSetupDone(this.setupEndedAt - growing);
			await this.setupFrames;
			this.setUp = true;
			this.reportWorkFailure();
		} finally {
			this.textures.landed = undefined;
			// The reservation comes back before the progress flush, which runs the page's reporter.
			this.endLoads();
			this.residency.endSetup();
		}
	}

	/**
	 * Tells the page of lasting headroom at the preset that the engine chose, which the page marks
	 * for the next start's calibration. A preset that the player or the sketch chose since says
	 * nothing of it.
	 */
	private heardRoom(): void {
		const { quality } = this;
		if (quality.picked || quality.preset !== this.sketch.quality.preset) return;
		this.tellOfPlay({ room: true });
	}

	/** Tells the page what play showed of the preset, which it keeps for the next start. */
	private tellOfPlay(shown: Pick<QualityUpdate, 'room' | 'settledScale'>): void {
		const { preset, settings } = this.quality;
		this.sketch.applyQuality({ preset, settings: { ...settings }, ...shown });
	}

	/**
	 * Calibrates the preset of a first run, once for each start: with frames that it publishes
	 * itself before play, and with the frame loop's during play. It starts at the whole render scale
	 * and every setting of the preset, whatever the governor lowered before.
	 */
	private calibrate(asked = false): Promise<boolean> {
		// A calibration that runs takes a second call too, whoever makes it.
		if (this.calibrating && this.calibration) return this.calibration;
		const { quality } = this;
		if (
			this.holdsFrames ||
			this.calibrated ||
			quality.picked ||
			this.sketch.quality.calibrateTo === undefined ||
			this.lacksPart()
		)
			return Promise.resolve(false);
		this.calibrating = true;
		this.calibratesSettled = false;
		// The content that the game loaded before its call can need pipelines that no build ahead saw,
		// so a call during play builds the other presets ahead again, and the calibration waits. Builds
		// that could not begin before, as for a scene that missed a part until a swap replaced it,
		// begin now, with the reading of the room first.
		if (asked && this.setUp && this.prebuildQueued) {
			if (this.ahead) this.ahead.rebuild();
			else {
				this.prebuildQueued = false;
				this.prebuildPresets();
			}
		}
		// The page hears at once of a call during play, while the scene still loads.
		if (asked) this.sketch.calibrating?.(0, CALIBRATION_LIMIT_MS, quality.preset, true);
		const run = this.setUp ? this.calibrateDuringPlay(asked) : this.calibrateBeforePlay();
		this.calibration = run
			.then((measured) => {
				this.calibrated = measured;
				return measured;
			})
			.finally(() => {
				this.calibrating = false;
				this.ahead?.end();
				this.failSettled();
			});
		return this.calibration;
	}

	/**
	 * The calibration before play, with frames that it publishes itself. It ends as `checkGoesOn`
	 * says, as during play.
	 */
	private calibrateBeforePlay(): Promise<boolean> {
		const goesOn = this.checkGoesOn();
		return this.runCalibration(async () => (await this.drawSetupFrame()) && goesOn());
	}

	/**
	 * Makes the test that each frame of a calibration passes, before play and during play. A preset
	 * that the sketch asks for itself ends the calibration, which then reports no result: the
	 * sketch chose its preset. Named work that leaves the scene without a part ends it in the same
	 * way while it has not switched the preset, since a scene without a
	 * part would keep a preset too heavy for the whole one.
	 */
	private checkGoesOn(): () => boolean {
		const { quality } = this;
		const { preset: from, presetRequests: requests } = quality;
		return () =>
			quality.presetRequests === requests &&
			!(this.calibrating && quality.preset === from && this.lacksPart());
	}

	/**
	 * The calibration during play: the frame loop draws the scene and runs the sketch, and the
	 * calibration measures its frames. The governor is off until it ends, with every setting of the
	 * preset back. It ends as `checkGoesOn` says. A failure of the scene's settling fails the page's
	 * settled signal at the end. `asked` says that the game called for it, with its own view shown.
	 */
	private async calibrateDuringPlay(asked: boolean): Promise<boolean> {
		const { governor } = this;
		const { slots } = this.sketch.control;
		governor.setOn(false);
		this.applyGovernedSteps();
		const goesOn = this.checkGoesOn();
		this.checking = true;
		try {
			return await this.runCalibration(async () => {
				if (Atomics.load(slots, Slot.Running) === 0) return false;
				// The frame that the sketch records next, which has every change made before this call.
				await reached(slots, Slot.FramesTaken, nextFrame(this.recorded.frame));
				return Atomics.load(slots, Slot.Running) !== 0 && goesOn();
			}, asked);
		} finally {
			this.checking = false;
			this.failSettled();
			governor.setOn(this.quality.settings.governor);
		}
	}

	/**
	 * The calibration, after the setup: the first frame draws with every pipeline built, then the
	 * calibration measures the scene, and moves the preset to the heaviest that holds the target.
	 * `drawFrame` resolves once the thread that draws has taken one more frame: a frame that it
	 * publishes of the scene as the setup built it, before play, or the frame loop's next frame,
	 * during play. It resolves with false when the calibration must stop. Its code loads after the
	 * first frame, while the scene keeps drawing. A calibration that cannot load leaves the preset as
	 * it is. While the engine runs, the page hears of each switch with the rounds so far, and that the
	 * calibration ended, with its result when it measured one. A scene whose settling failed never
	 * settles for the page, so a calibration that has not measured yet ends then with no result. The
	 * governor starts at the target that the calibration measured against, and at the render scale
	 * that its GPU time asks for. `viewShown` says that the game's own view shows while it measures.
	 * Resolves with true when it measured.
	 */
	private async runCalibration(
		drawFrame: () => Promise<boolean>,
		viewShown = false,
	): Promise<boolean> {
		let check: PresetCheck | undefined;
		try {
			check = await this.measurePreset(drawFrame, viewShown);
		} catch (error) {
			console.warn(`null3D could not calibrate the quality preset: ${messageOf(error)}`);
		}
		if (this.engineStopped) return false;
		// Frames that stopped past the limit, in a trial or in a climb's build at its switch, end the
		// calibration before it switched to the preset to keep, which the frames then draw once they
		// come again.
		const cut = check?.times?.stalled !== undefined || check?.times?.overranSwitch !== undefined;
		if (cut && check?.endedAt && check.endedAt !== this.quality.preset) {
			this.switching = undefined;
			this.quality
				.step(check, check.endedAt)
				.catch((error) => console.warn(`null3D could not switch the preset: ${messageOf(error)}`));
		}
		const measured = check !== undefined && check.rounds.length > 0;
		if (check && measured) {
			this.governorLoop?.takeTarget(check.targetFps);
			this.startScale(check, check.endedAt ?? this.quality.preset);
		}
		try {
			this.quality.report(check);
		} catch (error) {
			console.warn(`null3D could not report the calibration: ${messageOf(error)}`);
		}
		return measured;
	}

	/**
	 * Starts play at the render scale that `check` measured for `preset`, where the governor runs, or
	 * at `settled` where an earlier start of the engine's preset settled higher.
	 */
	private startScale(check: PresetCheck, preset: QualityPreset, settled?: number): void {
		if (!this.quality.settings.governor) return;
		const same = preset === this.sketch.quality.preset;
		this.governorLoop?.startScale(check, preset, same ? settled : undefined);
	}

	/**
	 * Runs the calibration with `drawFrame`, as `runCalibration` says, once the thread that draws
	 * has built the pipelines that the scene needs; undefined when it stopped, or when the scene's
	 * settling failed before it measured. Before play, its first frame puts the scene on the screen
	 * before the start ends, so that frame draws also for such a scene.
	 */
	private async measurePreset(
		drawFrame: () => Promise<boolean>,
		viewShown: boolean,
	): Promise<PresetCheck | undefined> {
		// A frame before the calibration measures, which stops it once the scene can never settle.
		const waits = async () => !this.settleFailed && (await drawFrame());
		if (this.setUp && this.settleFailed) return undefined;
		// Frames draw while later pipelines build, so the warm-up can span the rest of the scene's
		// load. A failure there ends it, and the check stops at once.
		await this.settle(false, () => this.settleFailed);
		const shown = this.setUp ? await waits() : (await drawFrame()) && !this.settleFailed;
		if (!shown) return undefined;
		const { glue, maxTargetFps } = this.sketch;
		const { quality } = this;
		const { calibrateTo } = this.sketch.quality;
		const loading = Promise.all([import('./preset-check'), import('./calibration')]);
		let loaded = false;
		const settled = () => {
			loaded = true;
		};
		loading.then(settled, settled);
		// A setup too short for the meter leaves the display's rate unread, and the scene's own load
		// would slow a reading from now on. So frames that draw nothing read it first.
		const readsFrom = performance.now();
		const readUntil = readsFrom + DISPLAY_READ_MS;
		let readMs = 0;
		const readsDisplay = () => refreshRate(this.metrics) === 0 && performance.now() < readUntil;
		try {
			while (!loaded || readsDisplay()) {
				this.drawsNothing = readsDisplay();
				if (!(await waits())) return undefined;
				if (this.drawsNothing) readMs = performance.now() - readsFrom;
			}
		} finally {
			this.drawsNothing = false;
		}
		if (this.setupRefreshHz === 0) this.setupRefreshHz = refreshRate(this.metrics);
		// The calibration waits for the scene to settle, and the builds ahead are part of that wait.
		this.prebuildPresets();
		const [{ checkStart }, calibration] = await loading;
		const step = async (check: PresetCheck, to: QualityPreset, building?: () => boolean) => {
			this.switching = { building, drawFrame, requests: quality.presetRequests };
			try {
				await quality.step(check, to);
			} finally {
				this.switching = undefined;
			}
		};
		const host: CheckHost = {
			metrics: this.metrics,
			get preset() {
				return quality.preset;
			},
			now: () => performance.now(),
			settled: () => this.sceneSettled(),
			failed: () => this.settleFailed,
			timing: this.sketch.quality.checkTiming,
			change: (check, to, building) =>
				building ? step(check, to, building) : quality.step(check, to),
			back: (check, to) => step(check, to),
			hold: () => this.settle(true),
			drawFrame,
			uploading: () => glue.textureStat(TEXTURE_STAT_WAITING, 0) > 0,
			maxTargetFps,
			stepSharesDraw: stepSharesDraw(this.sketch.threads),
			pageDisplay: () => {
				const { slots } = this.sketch.control;
				const us = Atomics.load(slots, Slot.DisplayInterval);
				return {
					hz: us > 0 ? Math.round(MICROSECONDS_PER_SECOND / us) : 0,
					readings: Atomics.load(slots, Slot.DisplayReadings),
				};
			},
			resumes: () => Atomics.load(this.sketch.control.slots, Slot.Resumes),
			away: () => {
				const { slots } = this.sketch.control;
				return Atomics.load(slots, Slot.Hidden) !== 0 || Atomics.load(slots, Slot.Paused) !== 0;
			},
			losses: () => Atomics.load(this.sketch.control.slots, Slot.GpuEpoch),
			pipelinesStarted: () => Atomics.load(this.sketch.control.slots, Slot.PipelinesStarted),
			pipelinesBuilding: () =>
				Atomics.load(this.sketch.control.slots, Slot.PipelinesCompiling) !== 0,
			stallProbeMs: () => Atomics.load(this.sketch.control.slots, Slot.StallProbeMs),
			roomReading: () => this.ahead?.roomRead,
			roomAfterLoad: (reading) => this.ahead?.reread(reading),
			buildsAtSwitch: () => !this.buildsBehindFrames(),
			aheadBuilding: (preset) => this.ahead?.buildsAheadOf(preset) === true,
			switchPipelines: (preset) => this.ahead?.switchPipelines(preset),
			countsSwitch: (preset) => this.ahead?.countsSwitch(preset) === true,
		};
		return calibration.calibratePreset(host, {
			highest:
				calibrateTo ??
				(presetIndex(quality.highest) < presetIndex(CALIBRATION_CEILING)
					? quality.highest
					: CALIBRATION_CEILING),
			start: checkStart(quality.preset, this.setupRefreshHz, maxTargetFps),
			loadMs: this.setUp ? undefined : this.sketch.quality.calibrationLoadMs,
			spentMs: readMs,
			viewShown,
			report: (done, total, preset) => this.sketch.calibrating?.(done, total, preset),
			resumes: this.sketch.quality.calibrationResumes,
			switches: this.sketch.quality.calibrationSwitches,
		});
	}

	/**
	 * Draws a switch of the preset as `switching` says. Resolves with true when the switch's frame
	 * was drawn, or when its time ran out while its pipelines built.
	 */
	private async drawSwitch({ building, drawFrame }: PresetSwitch): Promise<boolean> {
		if (!building) return drawFrame();
		// Frames that load and draw nothing build the pipelines, and the frame before them stays on
		// screen, so the switch can stop at any of them.
		const { slots } = this.sketch.control;
		this.drawsNothing = true;
		try {
			for (let quiet = 0; quiet < BUILT_QUIET_FRAMES; ) {
				if (!(await drawFrame()) || !building()) return true;
				quiet = Atomics.load(slots, Slot.PipelinesBuilding) === 0 ? quiet + 1 : 0;
			}
		} finally {
			this.drawsNothing = false;
		}
		return false;
	}

	/**
	 * Begins the builds of the pipelines of the other presets that the calibration can try, those
	 * below the one that runs and those above it up to the calibration's ceiling, on a start that
	 * calibrates, once the pipelines of the preset that runs are built. Their module, which such a
	 * start alone fetches while its scene loads, reads the frames of the preset that runs, and
	 * builds ahead only where that preset leaves room for the next one up. The core keeps every pipeline that it created,
	 * so the calibration's switch to such a preset then finds its pipelines built. Pipelines must
	 * build in the background: on WebGPU always, on WebGL2 only with parallel compiles, since a
	 * program that compiles in the frame would stop the thread that draws.
	 */
	private prebuildPresets(): void {
		if (this.prebuildQueued || this.holdsFrames || this.aheadPending) return;
		if (!this.mayBuildAhead()) {
			this.prebuildQueued = true;
			return;
		}
		if (this.ahead) {
			this.prebuildQueued = true;
			this.ahead.start();
			return;
		}
		this.aheadPending = true;
		this.loadAhead()
			.then(({ BuildsAhead }) => {
				this.ahead = new BuildsAhead(this.aheadHost());
			})
			.catch((error) => {
				this.prebuildQueued = true;
				console.warn(`null3D could not load the builds ahead: ${messageOf(error)}`);
			})
			.finally(() => {
				this.aheadPending = false;
				this.prebuildPresets();
			});
	}

	/**
	 * True when this start may build the other presets ahead, as far as the runner knows: it
	 * calibrates and has found no preset, its scene lacks no part, and its pipelines build in the
	 * background. The builds ahead also wait for the room that the preset that runs leaves.
	 */
	private mayBuildAhead(): boolean {
		return (
			this.sketch.quality.calibrateTo !== undefined &&
			!this.calibrated &&
			!this.quality.picked &&
			!this.lacksPart() &&
			this.buildsInBackground()
		);
	}

	/**
	 * True unless the page left the screen's light out of its shaders. Shaders without its code
	 * would never read what the contact shadows and the bounce light draw, so no frame turns them on.
	 */
	private screenLight(): boolean {
		return !this.core.leftOut.includes('screen_light');
	}

	/** Loads the module of the builds ahead, once for the start. */
	private loadAhead(): Promise<typeof import('./builds-ahead')> {
		this.aheadModule ??= import('./builds-ahead');
		return this.aheadModule;
	}

	/** True from a pass of builds ahead until the thread that draws built it. */
	private get prebuilding(): boolean {
		return this.ahead?.prebuilding === true;
	}

	/** What the builds ahead ask of this runner. */
	private aheadHost(): AheadHost {
		const runner = this;
		const { glue } = this.sketch;
		return {
			slots: this.sketch.control.slots,
			glue,
			get calibrateTo() {
				return runner.sketch.quality.calibrateTo;
			},
			get preset() {
				return runner.quality.preset;
			},
			get picked() {
				return runner.quality.picked;
			},
			get calibratesSettled() {
				return runner.calibratesSettled;
			},
			reading: {
				metrics: this.metrics,
				get preset() {
					return runner.quality.preset;
				},
				maxTargetFps: this.sketch.maxTargetFps,
				stepSharesDraw: stepSharesDraw(this.sketch.threads),
			},
			mayBuild: () => this.mayBuildAhead(),
			stalled: () => this.aheadStalled(),
			screenLight: () => this.screenLight(),
			addonPasses: () => this.quality[BUILD_AHEAD].hosts.size > 0,
			grown: () =>
				!this.calibrating &&
				!this.quality.picked &&
				this.sketch.quality.calibrateTo !== undefined &&
				this.settleHolds === 0 &&
				this.allFullResident &&
				this.residency.loads === 0 &&
				this.textures.waitingFullGroups === 0,
			targetFps: () =>
				checkTargetFps(refreshRate(this.metrics) || this.setupRefreshHz, this.sketch.maxTargetFps),
			stepSettings: (preset) => this.quality.stepSettings(preset),
			buildAhead: (preset) => this.quality.buildAhead(preset),
			prepare: (settings) => {
				this.followAntialias(settings);
				this.applyPresetSizes(settings);
				// The code of soft shadow edges changes the lit pipelines, so it arrives with the builds
				// ahead of the first preset that draws them, and not at the switch. Where builds stall the
				// frames, a frame of another preset only counts its pipelines, and the code would build
				// every lit pipeline again behind the preset that runs, so it waits for the switch.
				if (settings.softShadowSamples > 0 && !this.aheadStalled())
					this.preloads.setSoftSunUsable(true);
				return this.core.callValues();
			},
			setReflectionScale: (scale) => this.setReflectionScale(scale),
			setLevelQuality: (lodFade) => this.setLevelQuality(lodFade),
			refused: () => this.report(coreFailure(glue, 'the calibration')),
		};
	}

	/**
	 * True where pipelines build in the background, so builds ahead can run behind the frames: on
	 * WebGPU always, and on WebGL2 only with parallel compiles.
	 */
	private buildsInBackground(): boolean {
		return (
			this.sketch.capabilities.tier !== 'webgl2' ||
			Atomics.load(this.sketch.control.slots, Slot.WebglParallel) !== 0
		);
	}

	/**
	 * Asks the thread that draws to probe the builds' stalls while the first frame waits for its
	 * pipelines, on a start that may build the other presets ahead (`BuildStallProbe`). A stall that
	 * it finds stops the builds ahead before any frame shows. Where pipelines build in the frame, as
	 * on WebGL2 without parallel compiles, the thread that draws times nothing, since a timing would
	 * measure the first frame's own compiles. That thread knows its context's compiles only once it
	 * made the context, after this ask, so the ask goes to every GPU path.
	 */
	private askStallProbe(): void {
		if (
			this.holdsFrames ||
			this.sketch.quality.calibrateTo === undefined ||
			this.quality.picked ||
			this.aheadStalled()
		)
			return;
		Atomics.store(this.sketch.control.slots, Slot.StallProbe, 1);
	}

	/**
	 * Holds back a live start's first sight for work that the sketch marked (`beforeFirstFrame`),
	 * where builds stall the frames (`FirstSightHold`). Where the probe before the first frame, or an
	 * earlier start's note, finds a stall, the thread that draws takes each frame as a load-only one
	 * until that work and the builds it starts have ended. The sketch's `engine.firstFrame` then
	 * resolves once the first frame's pipelines are built, so marked work that waits for it starts
	 * behind the page's loading screen, and its pipelines build before the first frame shows instead
	 * of freezing the frames after it. Where no stall shows, or no work is marked, the first frame
	 * draws as soon as its pipelines are built.
	 */
	private holdFirstSight(): void {
		if (this.holdsFrames || this.sightHeld || !this.firstFramePending) return;
		this.sightHeld = true;
		this.sightFrame = 0;
		this.sightQuietSince = -1;
		Atomics.store(this.sketch.control.slots, Slot.FirstSightHold, 1);
	}

	/**
	 * True once a held start's first frame of play has its pipelines built, where builds stall the
	 * frames: the thread that draws took that frame without showing it. `PipelinesBuilt` stays 0
	 * until a frame has drawn, so this reads the number that such frames count for too.
	 */
	private sightBuilt(): boolean {
		if (!this.sightHeld || this.sightFrame === 0) return false;
		const { slots } = this.sketch.control;
		return (
			Atomics.load(slots, Slot.BuildsAheadStall) !== 0 &&
			frameReached(Atomics.load(slots, Slot.FramePipelinesBuilt), this.sightFrame)
		);
	}

	/**
	 * Ends the hold of the first sight once the first frame was reached and, for the quiet time of a
	 * settled scene, no marked work runs and no pipeline of the scene builds. Marked work that
	 * creates pipelines just after the last build ended is still held, and a compile holds the
	 * sight until it ends, however long no build ends. Other named work and loads hold nothing. The
	 * builds ahead of other presets never hold it: after a stall they build only at their switch, so
	 * they count as no build. The next frame then draws and shows. Past `FIRST_SIGHT_LIMIT_MS` the
	 * first frame shows whatever still runs.
	 */
	private checkFirstSight(): void {
		const { slots } = this.sketch.control;
		const stalls = this.sightHeld && Atomics.load(slots, Slot.BuildsAheadStall) !== 0;
		if (stalls && !this.loadersWarmed) this.warmLoaders();
		if (!this.sightHeld || this.firstFramePending || !this.setUp) return;
		if (stalls && !this.transcoderWarmed) this.warmTranscoder();
		const now = this.clock.frameMs;
		if (now - this.sightReachedAt < FIRST_SIGHT_LIMIT_MS) {
			if (this.sightHolds > 0 || Atomics.load(slots, Slot.PipelinesBuilding) !== 0) {
				this.sightQuietSince = -1;
				return;
			}
			if (this.sightQuietSince < 0) this.sightQuietSince = now;
			if (now - this.sightQuietSince < SETTLE_QUIET_MS) return;
		}
		this.endFirstSight();
	}

	/**
	 * Starts the downloads of the glTF loader, the KTX2 transcoder and the sketch's custom materials
	 * once marked work holds the first sight where builds stall, after the setup asked for the first
	 * frame's own files. Such work most often loads models and makes their materials after the
	 * sketch's first frame, and its pipelines cannot start until that code and those shaders have
	 * arrived, so they download during the first frame's own builds instead of after them, in series
	 * with the work.
	 */
	private warmLoaders(): void {
		this.loadersWarmed = true;
		const { heldMaterials, device, sketchUrl } = this.sketch;
		void import('../scene/assets')
			.then(({ warmModelLoaders, warmMaterials }) => {
				warmModelLoaders();
				if (heldMaterials !== undefined) warmMaterials(heldMaterials, device, sketchUrl);
			})
			.catch(() => {});
	}

	/**
	 * Starts the compile of the KTX2 transcoder, whose download `warmLoaders` started, once the first
	 * frame's own pipelines are built while marked work still holds the first sight: on a phone, a
	 * compile beside those builds would slow them.
	 */
	private warmTranscoder(): void {
		this.transcoderWarmed = true;
		void import('../scene/ktx2').then(({ warmTranscoder }) => warmTranscoder()).catch(() => {});
	}

	/** Ends the hold of the first sight, as at its end or when a new setup replaces the scene. */
	private endFirstSight(): void {
		this.sightHeld = false;
		this.sightHolds = 0;
		Atomics.store(this.sketch.control.slots, Slot.FirstSightHold, 0);
	}

	/**
	 * True where pipelines build behind the frames without stalling them: they build in the
	 * background, and no build ahead stalled a frame.
	 */
	private buildsBehindFrames(): boolean {
		return this.buildsInBackground() && !this.aheadStalled();
	}

	/** True once a frame stalled while pipelines built ahead, as the thread that draws measures. */
	private aheadStalled(): boolean {
		return Atomics.load(this.sketch.control.slots, Slot.BuildsAheadStall) !== 0;
	}

	/**
	 * Gives the frame to the builds ahead, and returns true when it builds another preset ahead: it
	 * then draws nothing. A scene whose calibration waits for the work that the setup named, or for
	 * the sketch's call, begins those builds once the first frame of play has its pipelines. `built`
	 * is the newest frame whose pipelines are built.
	 */
	private takeProbe(built: number): boolean {
		if (
			!this.prebuildQueued &&
			this.setUp &&
			!this.firstFramePending &&
			(this.calibratesSettled || this.calibratesOnCall)
		)
			this.prebuildPresets();
		return this.ahead?.take(built) ?? false;
	}

	/** Makes the promise that the current setup's `ctx.engine.firstFrame` gives, and returns it. */
	private armFirstFrame(): Promise<void> {
		let reached: () => void = () => {};
		const promise = new Promise<void>((resolve) => {
			reached = resolve;
		});
		this.firstFrameResolve = reached;
		this.firstFramePending = true;
		return promise;
	}

	/** Resolves the sketch's `engine.firstFrame`, once. */
	private reachFirstFrame(): void {
		if (!this.firstFramePending) return;
		this.firstFramePending = false;
		// The first frame has drawn its reduced maps, so the hidden full chains may upload now.
		this.sketch.glue.setTextureFullChains(false);
		this.residency.fullChainsHeld = false;
		if (DEV) this.firstFrameAt = this.clock.now;
		this.sightReachedAt = this.clock.frameMs;
		this.drewFirst = true;
		this.listFades();
		this.firstFrameResolve();
	}

	/**
	 * Lets the frames ask for the pipelines that measured levels fade with once the governor raises
	 * their threshold, and draw nothing with them: while the page records its shader list, and from
	 * the first frame on where the governor may take steps and pipelines build behind the frames.
	 * They then build after the first frame, which never waits for them, and before play needs
	 * them. The core holds a raise that would start those fades until they are built, so no fading
	 * band draws with a pipeline that builds. Where builds stall the frames, or compile in the
	 * frame, those builds would freeze the frames for a raise that may never come, so only a raise
	 * lists them, and the core keeps the old levels until they are built.
	 */
	private listFades(): void {
		const governs =
			this.drewFirst &&
			this.governorLoop !== undefined &&
			this.quality.settings.governor &&
			this.buildsBehindFrames();
		this.sketch.glue.setListsFades(this.sketch.device.recordsShaders || governs);
	}

	/** True once the engine stops, from the moment that the page asks for it. */
	private get engineStopped(): boolean {
		return this.core.stopped || Atomics.load(this.sketch.control.slots, Slot.Running) === 0;
	}

	/**
	 * Holds the settled signal until `work` ends, or until a swap replaces the scene that named it.
	 * Work named after the scene settled holds nothing, and its failure reaches the page as a sketch
	 * error alone. Work named before that which rejects also leaves the scene without a part: it
	 * fails the page's signals and gives a first run's calibration no result, since a scene without
	 * a part would keep a preset too heavy for the whole one.
	 */
	private settleAfter(work: PromiseLike<unknown>, options?: SettleOptions): void {
		if (DEV) checkSettleOptions(options);
		const holds = !this.settledReported;
		if (holds) this.settleHolds++;
		// Marked work holds the first sight until the first frame shows, which under a hold comes
		// after the sketch's `engine.firstFrame`, so work that waits for it may be marked too.
		const sight = options?.beforeFirstFrame === true && (this.firstFramePending || this.sightHeld);
		if (sight) {
			this.holdFirstSight();
			this.sightHolds++;
		} else if (DEV && options?.beforeFirstFrame === true && !this.holdsFrames)
			console.warn(
				'null3D: ctx.engine.settleAfter() got beforeFirstFrame after the first frame had shown, so the work holds no frame back. Name such work in the setup, or before the first frame shows.',
			);
		const scene = this.settleScene;
		Promise.resolve(work).then(
			() => {
				if (scene !== this.settleScene) return;
				if (sight) this.sightHolds--;
				if (holds) this.settleHolds--;
			},
			(error: unknown) => {
				if (scene !== this.settleScene) return;
				if (sight) this.sightHolds--;
				// The text of a value never throws, and no frame runs between the release and the
				// record, so the scene never settles as whole.
				if (holds) {
					this.settleHolds--;
					this.missingPart ??= failedWork(error);
					this.settleFailed = true;
				}
				this.untoldFailures.push(error);
				this.reportWorkFailure();
			},
		);
	}

	/**
	 * Tells the page of the scene's failed named work once the setup has ended without an error of
	 * its own: a setup that awaits the work fails with it, and the start or the swap reports that.
	 * The page hears at once that the scene misses a part, the settled signal fails as
	 * `failSettled` says, and the page's error handlers hear of each failure at once. A stop fails
	 * the loads that still run, which is no fault of the sketch, so nothing reports once the engine
	 * stops.
	 */
	private reportWorkFailure(): void {
		if (!this.setUp || this.engineStopped) return;
		const part = this.missingPart;
		if (part !== undefined && !this.settledReported) {
			// The scene never settles now.
			this.settledReported = true;
			this.sketch.workFailed?.(part);
		}
		this.failSettled();
		for (const error of this.untoldFailures.splice(0)) this.tellFailure(error);
	}

	/**
	 * Fails the page's settled signal once the scene's settling failed after the setup, and no
	 * calibration measures. A calibration holds the settled signal on a success too, so a loading
	 * screen that leaves at the failure never shows the preset change. A calibration that still
	 * waits for the scene stops at the failure, so the signal then fails at once, and so does a
	 * calibration that waits for the scene before it starts, which ends with no result. A
	 * calibration's end calls this again. After a stop, nothing reports: the stop fails the signals that still wait.
	 */
	private failSettled(): void {
		if (!this.settleFailed || this.settledFailedReported || !this.setUp || this.engineStopped)
			return;
		if (this.calibratesSettled) {
			this.calibratesSettled = false;
			this.quality.report(undefined);
		}
		if (this.checking || this.calibrating) return;
		this.settledFailedReported = true;
		this.sketch.settledFailed?.();
	}

	/** True when the scene misses a part, so a calibration would measure a scene without it. */
	private lacksPart(): boolean {
		return this.missingPart !== undefined;
	}

	/** Throws when the scene misses a part: a held frame would show the scene without it. */
	private checkNamedWork(): void {
		if (this.missingPart !== undefined) throw new Error(this.missingPart);
	}

	/**
	 * True when the scene has settled for the calibration: nothing loads, uploads or builds, and
	 * no work that the sketch named runs. Before play, work that the sketch named can wait for the
	 * first frame, and the full texture chains wait for it too, so the check waits only for the
	 * first maps. During play it waits for the named work and every full chain. The check itself is
	 * not part of this: it asks before it measures, and `engine.settled` waits for the check to end.
	 */
	private sceneSettled(): boolean {
		this.ahead?.met();
		if (
			this.prebuilding ||
			this.aheadPending ||
			this.residency.loads !== 0 ||
			this.pipelinesPending() ||
			this.bounce?.settling
		)
			return false;
		if (!this.setUp) return this.textures.waitingGroups === 0;
		return (
			this.settleHolds === 0 &&
			!this.firstFramePending &&
			this.allFullResident &&
			this.textures.waitingFullGroups === 0
		);
	}

	/**
	 * True while a pipeline builds, or while the core still has a pipeline to build behind the
	 * first frame, which a slow device may not ask for until after a quiet window.
	 */
	private pipelinesPending(): boolean {
		return (
			Atomics.load(this.sketch.control.slots, Slot.PipelinesBuilding) !== 0 ||
			this.sketch.glue.latePipelinesPending() !== 0
		);
	}

	/**
	 * Tells the host once that the scene is built and once that it has settled: after its first
	 * frame, nothing loads, uploads or builds and the sketch's named work is done, for a quiet time
	 * that a frame alone cannot span. The built report comes without waiting for the calibration;
	 * the settled report waits for it to end. A frame calls it after its residency check.
	 */
	private checkSettled(): void {
		if (this.settledReported || !this.setUp || this.firstFramePending) return;
		const busy =
			this.prebuilding ||
			this.settleHolds > 0 ||
			!this.allFullResident ||
			this.residency.loads !== 0 ||
			this.textures.waitingFullGroups !== 0 ||
			this.pipelinesPending() ||
			this.bounce?.settling === true;
		const now = this.clock.frameMs;
		if (!this.builtReported) {
			if (busy) {
				this.builtQuietSince = -1;
			} else {
				if (this.builtQuietSince < 0) this.builtQuietSince = now;
				if (now - this.builtQuietSince >= SETTLE_QUIET_MS) {
					this.builtReported = true;
					this.sketch.built?.();
				}
			}
		}
		if (busy || this.checking) {
			this.quietSince = -1;
			return;
		}
		if (this.quietSince < 0) this.quietSince = now;
		if (now - this.quietSince < SETTLE_QUIET_MS) return;
		// The scene stands whole for the first time, behind the loading screen of a page that waits
		// for the settled signal, which the calibration holds until it ends.
		if (this.calibratesSettled) {
			this.calibratesSettled = false;
			if (this.quality.picked) this.quality.report(undefined);
			else void this.calibrate();
			return;
		}
		this.settledReported = true;
		this.settleFailed = false;
		this.sketch.settled?.();
		if (DEV) this.nameUnusedLighting();
	}

	/**
	 * Names, once the scene first settles, the kinds of lighting that it has not used, which
	 * `createEngine`'s `leaveOut` could name so that the materials' shaders compile sooner. Only a
	 * page that gives a list, even an empty one, hears it, and only when the list could name more.
	 */
	private nameUnusedLighting(): void {
		if (this.namedUnusedLighting || !this.listsLighting) return;
		this.namedUnusedLighting = true;
		const { usedLighting, leftOut } = this.core;
		const unused = LEFT_OUT_PARTS.filter(
			(part) => !usedLighting.has(part) && !leftOut.includes(part),
		);
		if (unused.length > 0)
			console.info(
				`null3D: the scene has used no ${unused.map((part) => `'${part}'`).join(', ')} lighting. If it never will, createEngine({ leaveOut }) can name them, and a phone compiles the shaders sooner. See "Leave out lighting" in docs/guides/start-time.md.`,
			);
	}

	/** Starts a setup's residency groups, with none resident and no wait. */
	private beginResidency(): void {
		this.residency.beginSetup();
		this.residency.holdsFrames = this.holdsFrames;
		// The first frame draws the reduced first maps; the full chains follow it.
		this.sketch.glue.setTextureFullChains(true);
		this.residency.fullChainsHeld = true;
		this.residentGroups = 0;
		this.residentFullGroups = 0;
		this.allFullResident = false;
		this.waitingGroups = 0;
		this.waitingFullGroups = 0;
		this.dropResidentWaits();
	}

	/** Forgets the waits of `ctx.engine.resident`, whose scene ended: they never resolve. */
	private dropResidentWaits(): void {
		this.residentWaits.length = 0;
		this.residentFullWaits.length = 0;
		this.unnamedWaits.clear();
		this.unnamedFullWaits.clear();
		this.waitedGroups = 0;
		this.waitedFullGroups = 0;
		this.sketchUnnamed.clear();
		this.sketchUnnamedFull.clear();
		this.pageUnnamed.clear();
		this.pageUnnamedFull.clear();
	}

	/** Moves the waits for a group that a load or a texture first named to the group's id. */
	private groupNamed(name: string, id: number): void {
		this.sketch.groupNamed(name, id);
		const wait = this.unnamedWaits.get(name);
		if (wait) {
			this.unnamedWaits.delete(name);
			this.residentWaits[id] = wait;
			this.waitedGroups |= 1 << id;
		}
		const full = this.unnamedFullWaits.get(name);
		if (full) {
			this.unnamedFullWaits.delete(name);
			this.residentFullWaits[id] = full;
			this.waitedFullGroups |= 1 << id;
		}
		if (DEV) {
			this.sketchUnnamed.delete(name);
			this.sketchUnnamedFull.delete(name);
			this.pageUnnamed.delete(name);
			this.pageUnnamedFull.delete(name);
		}
	}

	/**
	 * Reads which residency groups are resident: a group that a load or a texture named, with no
	 * load of it running and none of its first maps waiting to upload. It also reads which groups
	 * are fully resident: no load of them runs and no texture of them still draws a reduced chain.
	 * It resolves the sketch's waits for those groups. It tells the host of each group the first
	 * time that it is resident, and of its full chains, then, once every group that the scene named
	 * is fully resident, that all are. A scene whose sketch loads no texture reports at its first
	 * frame, so a host that waits for it adds no delay there. It keeps the start's times for the
	 * readiness marks in the metrics header, once per engine: when the first view's loads of the
	 * setup decoded, when the first view's group was resident, which ends the uploads that the
	 * first frame waits for, and when every group was fully resident. A frame calls it; once every
	 * named group is fully resident and no wait remains, it reads two numbers.
	 */
	private checkResidency(): void {
		if (!this.setUp) return;
		const groups = this.residency;
		const named = groups.named;
		const loads = groups.loads;
		if (loads !== this.reportedLoads) {
			this.reportedLoads = loads;
			this.sketch.groupLoads(loads);
		}
		if (
			DEV &&
			(this.sketchUnnamed.size > 0 ||
				this.sketchUnnamedFull.size > 0 ||
				this.pageUnnamed.size > 0 ||
				this.pageUnnamedFull.size > 0)
		)
			this.watchUnnamed();
		if (this.residentFullGroups === named && this.waitedGroups === 0 && this.waitedFullGroups === 0)
			return;
		if (!this.decodesMarked) {
			const decodedAt = groups.setupDecodedAt();
			if (decodedAt !== undefined) {
				this.decodesMarked = true;
				// A setup that started no texture load of the first view had nothing to decode once it
				// returned.
				this.record.markTexturesDecoded(decodedAt >= 0 ? decodedAt : this.setupEndedAt);
			}
		}
		this.waitingGroups = this.textures.waitingGroups;
		this.waitingFullGroups = this.textures.waitingFullGroups;
		const idle = named & ~(loads | this.waitingGroups);
		const idleFull = named & ~(loads | this.waitingFullGroups);
		this.resolveWaits(idle);
		this.resolveFullWaits(idleFull);
		// One timestamp serves both marks when they fall in the same frame.
		let now = -1;
		const fresh = idle & ~this.residentGroups;
		if (fresh !== 0) {
			this.residentGroups = (this.residentGroups | fresh) >>> 0;
			now = performance.now();
			// The first frame waits for the first view's first maps alone, so its uploads end with
			// that group's residency, which the header holds before the host hears of the group.
			if ((fresh & 1) !== 0) this.record.markUploadDone(now);
			// The host hears of the groups in their order, the first view's first.
			this.announce(fresh, 'resident');
		}
		const freshFull = idleFull & ~this.residentFullGroups;
		if (freshFull !== 0) {
			this.residentFullGroups = (this.residentFullGroups | freshFull) >>> 0;
			this.announce(freshFull, 'residentFull');
		}
		if (!this.allFullResident && this.residentFullGroups === named) {
			this.allFullResident = true;
			if (now < 0) now = performance.now();
			this.record.markTexturesResident(now);
			// The start's wait ends here, so the first view's counts take no later load.
			groups.closeFirstView();
			this.sketch.texturesResident?.();
		}
	}

	/** Resolves the sketch's waits for the groups in `mask`. */
	private resolveWaits(mask: number): void {
		let ready = this.waitedGroups & mask;
		this.waitedGroups &= ~ready;
		while (ready !== 0) {
			const bit = ready & -ready;
			ready ^= bit;
			const id = 31 - Math.clz32(bit);
			const wait = this.residentWaits[id];
			this.residentWaits[id] = undefined;
			wait?.resolve();
		}
	}

	/** Resolves the sketch's waits for the full chains of the groups in `mask`. */
	private resolveFullWaits(mask: number): void {
		let ready = this.waitedFullGroups & mask;
		this.waitedFullGroups &= ~ready;
		while (ready !== 0) {
			const bit = ready & -ready;
			ready ^= bit;
			const id = 31 - Math.clz32(bit);
			const wait = this.residentFullWaits[id];
			this.residentFullWaits[id] = undefined;
			wait?.resolve();
		}
	}

	/** Tells the host of each group in `mask`, in their order, that it reached the state. */
	private announce(mask: number, state: 'resident' | 'residentFull'): void {
		let fresh = mask;
		while (fresh !== 0) {
			const bit = fresh & -fresh;
			fresh ^= bit;
			const name = this.residency.nameOf(31 - Math.clz32(bit));
			if (state === 'resident') this.sketch.resident?.(name);
			else this.sketch.residentFull?.(name);
		}
	}

	/**
	 * In a development build, warns once of each wait, in the sketch or on the page, for a group that
	 * no load or texture has named for `TEXTURE_STALL_SECONDS` of the scene's time, counted from the
	 * later of the wait and the first frame. A misspelled name would otherwise wait for ever in
	 * silence, while a group whose loads start at the first frame is named within a frame. Until a
	 * wait is due, a frame compares two numbers.
	 */
	private watchUnnamed(): void {
		const now = this.clock.now;
		if (this.firstFramePending || now < this.unnamedDue) return;
		let due = Number.POSITIVE_INFINITY;
		const look = (waits: Map<string, number>, call: string): void => {
			for (const [name, since] of waits) {
				const at = Math.max(since, this.firstFrameAt) + TEXTURE_STALL_SECONDS;
				if (at > now) due = Math.min(due, at);
				else {
					waits.delete(name);
					console.warn(unnamedGroupWarning(call, name));
				}
			}
		};
		look(this.sketchUnnamed, 'ctx.engine.resident');
		look(this.sketchUnnamedFull, 'ctx.engine.resident');
		look(this.pageUnnamed, 'engine.resident');
		look(this.pageUnnamedFull, 'engine.resident');
		this.unnamedDue = due;
	}

	/** In a development build, starts the watch of a wait for a group that no load named. */
	private watchWait(waits: Map<string, number>, name: string): void {
		if (waits.has(name)) return;
		waits.set(name, this.clock.now);
		this.unnamedDue = 0;
	}

	/**
	 * The promise of `ctx.engine.resident`: it resolves at the first frame after the call, from the
	 * first frame after the setup on, where the residency group that `group` names is resident, as
	 * `checkResidency` reads it then. With `full`, it waits for the group's full chains instead of
	 * its first maps. A wait after a group was resident therefore waits for the loads that run at
	 * its call, and a wait for a group that no load has named waits until one does. Throws E1226
	 * for a name that is not a non-empty string.
	 */
	residentOf(group?: string, options?: ResidentOptions): Promise<void> {
		const name = groupName(group, 'engine.resident');
		if (DEV) checkResidentOptions(options, 'engine.resident');
		const full = options?.full === true;
		const id = this.residency.known(name);
		const waits = full ? this.residentFullWaits : this.residentWaits;
		const unnamed = full ? this.unnamedFullWaits : this.unnamedWaits;
		let wait = id === undefined ? unnamed.get(name) : waits[id];
		if (wait) return wait.promise;
		let resolve = () => {};
		const promise = new Promise<void>((done) => {
			resolve = done;
		});
		wait = { promise, resolve };
		if (id === undefined) {
			unnamed.set(name, wait);
			if (DEV) this.watchWait(full ? this.sketchUnnamedFull : this.sketchUnnamed, name);
		} else {
			waits[id] = wait;
			if (full) this.waitedFullGroups |= 1 << id;
			else this.waitedGroups |= 1 << id;
		}
		return promise;
	}

	/**
	 * True when this frame may run its resource commands without drawing, so the first view's
	 * texture uploads reach the GPU at the budget's pace. Only a frame of play qualifies: a setup
	 * frame, a warm-up, hold mode and a replay draw the frames they show, and so does a preset
	 * check. A frame with no upload of the first view waiting gains nothing, since a later group's
	 * textures upload behind frames that draw, and a frame whose draws a probe captures, a GPU pick
	 * waits for, or whose pass reads the frame before must draw, because the work that it records
	 * is lost otherwise. The frames that build a preset's pipelines ahead draw for a GPU pick alone,
	 * since the core keeps a probe's capture until a frame draws.
	 */
	private loadsOnlyFrame(play: boolean): boolean {
		if (this.drawsNothing && !this.switchEnded) return this.sketch.glue.pickWaiting() === 0;
		if (
			!play ||
			!this.loadFrames ||
			(this.residentGroups & 1) !== 0 ||
			!this.setUp ||
			this.holdsFrames ||
			this.checking
		)
			return false;
		if ((this.waitingGroups & 1) === 0) return false;
		const { glue } = this.sketch;
		return glue.readsLastFrame() === 0 && glue.probesWaiting() === 0 && glue.pickWaiting() === 0;
	}

	/**
	 * Sets the texel bytes that this frame may upload until the scene first settles. The setting
	 * suits the full frame rate, and the browser's builds of shaders draw out the frames of a load. So
	 * a frame may upload as much as the full rate would have sent since the frame before, up to a
	 * limit, and never more than there is room for in what waits for the GPU. A budget that the
	 * sketch chose itself stays.
	 */
	private paceUploads(play: boolean): void {
		if (this.uploadsPaced) return;
		const now = this.clock.frameMs;
		const passed = this.uploadedAt < 0 ? 0 : now - this.uploadedAt;
		this.uploadedAt = now;
		let budget = this.quality.settings.uploadBytesPerFrame;
		if (this.settledReported) this.uploadsPaced = true;
		else if (!this.holdsFrames && this.textures.waitingFullGroups !== 0) {
			if (play) {
				const frames = Math.max(1, Math.round(passed / FULL_RATE_MS));
				budget = Math.max(budget, Math.min(budget * frames, LOAD_UPLOAD_BYTES));
			}
			budget = this.uploadRoom(budget);
		}
		this.setUploadBudget(budget);
	}

	/**
	 * The part of `bytes` that has room in what waits for the GPU. It is never 0: the core sends one
	 * row of a texture at least, so a load whose report from the GPU got lost still goes on.
	 */
	private uploadRoom(bytes: number): number {
		return Math.max(1, Math.min(bytes, WAITING_UPLOAD_BYTES - this.uploads.bytes()));
	}

	/**
	 * Gives the core the texel bytes that a frame may upload. Where the sketch chose them itself, the
	 * core gets its choice in place of a budget that this frame loop set before.
	 */
	private setUploadBudget(wanted: number): void {
		if (this.uploadBudget === SKETCH_BUDGET) return;
		const { quality } = this;
		const own = quality.owns('uploadBytesPerFrame');
		const bytes = own ? quality.settings.uploadBytesPerFrame : wanted;
		if (bytes === this.uploadBudget) return;
		this.uploadBudget = bytes;
		this.sketch.glue.setTextureOption(TEXTURE_OPTION_UPLOAD_BUDGET, bytes);
	}

	/** Notes what `frame` uploads, as recorded, until the scene settles. */
	private noteUploads(frame: number): void {
		if (this.uploadsPaced || this.holdsFrames) return;
		this.uploads.add(frame, this.sketch.glue.textureStat(TEXTURE_STAT_LAST_FRAME_BYTES, 0));
	}

	/** True once the setup function has returned, so the frame loop may step the sketch. */
	get started(): boolean {
		return this.setUp;
	}

	/**
	 * Resolves once the thread that draws has built every pipeline that the scene needs as it
	 * stands. The next frame that the sketch records creates each pipeline the GPU lacks, and the
	 * thread that draws reports each frame whose pipelines are built. The setup has no frame loop,
	 * so there a warm-up records that frame itself. Hold mode draws one frame, which waits for its
	 * pipelines, so there a warm-up resolves at once. The frames of play draw the debug view
	 * from before while the shaders of a new one load, so a warm-up waits for that load first. A
	 * setup's frame waits for them itself, and is queued at once, so none follows the setup.
	 */
	async warmUp(): Promise<void> {
		if (DEV && this.setUp && !this.holdsFrames) await this.debugViewLoaded();
		return this.settle(false);
	}

	/**
	 * Resolves once the next frame's pipelines are built, as `warmUp` describes, and with `drawn`,
	 * once the thread that draws has taken that frame too, so the targets it makes exist. It ends
	 * early once `stop` returns true.
	 */
	private async settle(drawn: boolean, stop?: () => boolean): Promise<void> {
		if (this.holdsFrames) return;
		const { switching } = this;
		if (switching && !this.switchEnded && (await this.drawSwitch(switching))) return;
		const { slots } = this.sketch.control;
		const target = this.setUp
			? nextFrame(this.recorded.frame)
			: await this.setupFrameBuilt(await this.queueSetupFrame());
		await reached(slots, Slot.FramePipelinesBuilt, target, undefined, stop);
		// Rebuilds can follow the frame that the warm-up recorded, each asking for pipelines that
		// the one before it opened: a skin's pipelines finishing open its buckets, and a hidden
		// caster's shadow keys can be asked for then. The warm-up waits through them until a built
		// frame starts no pipeline, so the reveal finds every one. The setup has no frame loop to
		// advance, so it waits for the frame it asked for alone.
		if (!drawn && this.setUp) {
			let frame = target;
			let started = Atomics.load(slots, Slot.PipelinesStarted);
			for (let k = 0; k < WARM_QUIET_FRAMES; k++) {
				frame = nextFrame(frame);
				await reached(slots, Slot.FramePipelinesBuilt, frame, undefined, stop);
				if (stop?.()) return;
				const builds = Atomics.load(slots, Slot.PipelinesStarted);
				const building = Atomics.load(slots, Slot.PipelinesBuilding) !== 0;
				if (!building && builds === started) break;
				started = builds;
			}
		}
		if (drawn) await reached(slots, Slot.FramesTaken, target);
	}

	/**
	 * Resolves once the pipelines of the setup frame `frame` are built, with the number of the frame
	 * that needed them. The thread that draws reports nothing for a frame of a device that was lost,
	 * and no frame loop records another one here. So after a loss, this records the scene again for
	 * the new device. A loss that ends the engine ends the wait with the engine's stop.
	 */
	private async setupFrameBuilt(frame: number): Promise<number> {
		const { slots } = this.sketch.control;
		for (let target = frame; ; target = await this.queueSetupFrame()) {
			const epoch = Atomics.load(slots, Slot.FrameEpoch0 + (target & 1));
			await reached(slots, Slot.FramePipelinesBuilt, target, epoch);
			if (
				frameReached(Atomics.load(slots, Slot.FramePipelinesBuilt), target) ||
				Atomics.load(slots, Slot.Running) === 0
			)
				return target;
		}
	}

	/** True when the sketch asked for a preset of its own during the calibration's switch. */
	private get switchEnded(): boolean {
		const { switching } = this;
		return switching !== undefined && switching.requests !== this.quality.presetRequests;
	}

	/**
	 * True when a frame of a new preset waits for its pipelines. A switch that builds them ahead, or
	 * that goes back to a preset whose pipelines are built, never waits.
	 */
	private get holdsPipelines(): boolean {
		const { switching } = this;
		if (!switching || this.switchEnded) return true;
		return !this.drawsNothing && switching.building !== undefined;
	}

	/** Publishes a setup frame after those already queued, and resolves with its number. */
	private queueSetupFrame(): Promise<number> {
		this.setupFrames = this.setupFrames.then(() => this.publishSetupFrame());
		return this.setupFrames;
	}

	/**
	 * Publishes a setup frame and waits until the thread that draws has taken it. Resolves with
	 * false when the engine stopped first.
	 */
	private async drawSetupFrame(): Promise<boolean> {
		const { slots } = this.sketch.control;
		if (Atomics.load(slots, Slot.Running) === 0) return false;
		await reached(slots, Slot.FramesTaken, await this.queueSetupFrame());
		return Atomics.load(slots, Slot.Running) !== 0;
	}

	/**
	 * Records a frame of the scene as the setup has built it so far, with no update, and publishes
	 * it for the thread that draws. The frame before the last shares its list. The thread that
	 * draws marks a frame taken before it replays the frame's list, so that list is free only once
	 * the last frame is taken, as in the frame loop. The frame holds until the thread that draws
	 * built every pipeline that it needs, so the picture is complete when it takes the frame, and a
	 * wait for the built pipelines then ends.
	 */
	private async publishSetupFrame(): Promise<number> {
		const { slots } = this.sketch.control;
		await this.taken(this.recorded.frame);
		await this.debugViewLoaded();
		const frame = this.frame(false);
		if (this.holdsPipelines && !this.prebuilding) Atomics.store(slots, Slot.PipelineHold, frame);
		Atomics.store(slots, Slot.FramesPublished, frame);
		Atomics.notify(slots, Slot.FramesPublished);
		return frame;
	}

	/** Resolves once the thread that draws took `frame`, or once the engine stops. */
	private taken(frame: number): Promise<void> {
		return reached(this.sketch.control.slots, Slot.FramesTaken, frame);
	}

	/**
	 * Sends the setup's texels to the GPU as they land, once more wait than one frame uploads, so
	 * engine memory never holds every texture of the scene at once and no single frame uploads them
	 * all. The setup's other frames take their turn between two of these.
	 */
	private readonly sendTexels = (): void => {
		const { glue } = this.sketch;
		if (
			this.sending ||
			!this.loadFrames ||
			!this.textures.landed ||
			glue.textureStat(TEXTURE_STAT_WAITING_BYTES, 0) <
				glue.textureStat(TEXTURE_STAT_UPLOAD_BUDGET, 0)
		)
			return;
		this.sending = true;
		this.setupFrames = this.setupFrames.then(async (frame) => {
			// The frame loop uploads what is left once the setup ends.
			if (this.textures.landed) {
				await this.publishLoads();
				if (this.frameStopped === 0) {
					this.sending = false;
					// A stopped engine takes no load frames, and a chain of them would not yield.
					if (Atomics.load(this.sketch.control.slots, Slot.Running) !== 0) this.sendTexels();
				}
			}
			return this.holdsFrames ? frame : this.recorded.frame;
		});
	};

	/**
	 * Publishes a frame that uploads textures up to the budget and draws nothing, once the thread
	 * that draws took the frame before it. Hold mode and a replay count these frames apart, below
	 * every other frame, so the held frame keeps its number however many the setup needed.
	 */
	private async publishLoads(): Promise<void> {
		const { slots } = this.sketch.control;
		const { glue } = this.sketch;
		const apart = this.holdsFrames;
		if (apart && this.loadFrame === 0) {
			this.loadFrame = BEFORE_LOAD_FRAMES;
			Atomics.store(slots, Slot.FramesTaken, BEFORE_LOAD_FRAMES);
		}
		await this.taken(apart ? this.loadFrame : this.recorded.frame);
		if (!apart) await this.waitForRoom(this.uploadBudget);
		if (Atomics.load(slots, Slot.Running) === 0) return;
		const frame = nextFrame(apart ? this.loadFrame : this.recorded.frame);
		if (apart) this.loadFrame = frame;
		else this.recorded.frame = frame;
		const epoch = Atomics.load(slots, Slot.GpuEpoch);
		this.syncGpu(epoch);
		this.frameStopped = 0;
		const setting = this.uploadBudget;
		if (!apart) this.setUploadBudget(this.uploadRoom(setting));
		if (glue.recordLoads(frame, apart ? 1 : 0) !== 0) this.reportFrameFailure(glue);
		else this.noteUploads(frame);
		this.setUploadBudget(setting);
		this.core.refresh();
		this.placeList(frame, epoch, true);
		Atomics.store(slots, Slot.FramesPublished, frame);
		Atomics.notify(slots, Slot.FramesPublished);
	}

	/**
	 * Waits a while until `bytes` more texel bytes may wait for the GPU. A budget that the sketch
	 * chose itself waits for nothing.
	 */
	private async waitForRoom(bytes: number): Promise<void> {
		if (this.quality.owns('uploadBytesPerFrame')) return;
		const until = performance.now() + UPLOAD_ROOM_MS;
		while (this.uploadRoom(bytes) < bytes && performance.now() < until)
			await new Promise((resolve) => setTimeout(resolve, UPLOAD_ROOM_STEP_MS));
	}

	/**
	 * Ends the sketch when the engine stops: runs its onDestroy, then makes every later call to the
	 * engine fail with E1420, so code that outlives the engine never reaches the next engine's core.
	 * It also gives the thread its own Math.random back, where hold mode seeded it, and ends hold
	 * mode's hold on the level plans, for a setup that failed before its hold.
	 */
	dispose(): void {
		// Before the check below: a runner whose core stopped first still lets go of the channel,
		// which holds the scene and its memory.
		this.inspect = undefined;
		this.channel = undefined;
		// Before the check below: a runner whose core stopped first still stops hearing add-ons.
		if (DEV) this.stopAddonNotes?.();
		if (DEV) this.debugDraw?.end();
		if (this.core.stopped) return;
		try {
			this.callbacks.onDestroy?.();
		} catch (error) {
			console.error(error);
		}
		this.context.scene.stopPicks();
		this.render.stopReads();
		this.core.stop();
		stopHelperWorkers();
		this.restoreRandom?.();
		this.restoreRandom = undefined;
		endPlanHold();
	}

	/**
	 * Delivers a message the page sent with engine.postToSketch. It arrives between frames. A
	 * video's frame goes to the texture that follows the video, and the limits that the page raises
	 * go to the quality settings: neither reaches the sketch's handlers.
	 */
	receive(type: string, data: unknown): void {
		if (type === VIDEO_FRAME) {
			this.context.textures.receiveVideoFrame(data as VideoFrameMessage);
			return;
		}
		if (type === RAISE_LIMITS_MESSAGE) {
			this.quality[RAISE_LIMITS](data as RaisedLimits | undefined);
			return;
		}
		if (type === RESIDENT_WAIT) {
			if (DEV && typeof data === 'string' && this.residency.known(data) === undefined)
				this.watchWait(this.pageUnnamed, data);
			return;
		}
		for (const handler of this.messageHandlers) handler(type, data);
	}

	/** Tells the sketch's handlers that the GPU went away, or that it draws again. */
	gpuChanged(state: GpuState): void {
		this.gpuWatch.change(state);
	}

	/** Swaps the shaders of the sketch's custom materials that hot updates of WGSL name. */
	updateShaders(updates: readonly WgslUpdate[]): void {
		this.context.materials.updateShaders(updates);
	}

	/** Reads the canvas's size into the viewport, when the page wrote a new one. */
	private readViewport(): void {
		const { slots, slotFloats } = this.sketch.control;
		const serial = Atomics.load(slots, Slot.ResizeSerial);
		if (serial === this.viewportSerial) return;
		this.viewportSerial = serial;
		const viewport = this.viewport;
		viewport.width = slotFloats[Slot.CanvasCssWidth] as number;
		viewport.height = slotFloats[Slot.CanvasCssHeight] as number;
		viewport.pixelRatio = slotFloats[Slot.PixelRatio] as number;
		this.core.callValues()[0] = viewport.pixelRatio;
		this.sketch.glue.setPixelRatio();
		this.applyRenderRange(this.quality.settings);
	}

	/**
	 * Ends a phase of the frame, and while the frame times its phases, records the time since the
	 * previous phase ended. The time is added here rather than passed to the recorder: a double
	 * handed to a call costs an allocation that the allocation check counts, and a frame ends eight
	 * phases.
	 */
	private endPhase(phase: number): void {
		this.lastPhase = PHASE_NAMES[phase];
		if (!this.timingPhases) return;
		const now = performance.now();
		const floats = this.record.phaseFloats();
		const at = this.record.phaseIndex(phase);
		floats[at] = (floats[at] as number) + (now - (this.phaseStart[0] as number));
		this.phaseStart[0] = now;
	}

	/**
	 * Reports a failure in the sketch or the core during a frame. A live engine carries on; hold mode
	 * stops at the first one.
	 */
	private report(error: unknown): void {
		if (this.frameOpen) this.updateFailed = true;
		this.tellFailure(error);
		if (this.holding) throw error;
	}

	/**
	 * Sends a failure to the console and the page, each distinct message once so a repeating one does
	 * not flood the console.
	 */
	private tellFailure(error: unknown): void {
		const message = messageOf(error);
		if (this.reported.has(message)) return;
		this.reported.add(message);
		this.channel?.recordError(message);
		console.error(error);
		this.sketch.reportSketchError?.(message);
	}

	/** Reports the failure of a frame step, once until the frames recover. */
	private reportFrameFailure(glue: CoreGlue): void {
		const error = coreFailure(glue, 'the frame');
		if (error.code === 'E1109') this.frameOutOfMemory = true;
		this.frameStopped = Number(error.code.slice(1));
		this.framesRecorded = 0;
		this.frameFailures.add(error.message);
		if (error.message !== this.stopCause) {
			this.stopCause = error.message;
			this.sketch.frameStopped?.(error.message);
		}
		this.report(error);
	}

	/**
	 * Reports a texture upload stall once: textures wait to upload while every frame fails for engine
	 * memory for `UPLOAD_STALL_SECONDS` of the scene's time. A frame that records, a change in the
	 * count of waiting textures, or no waiting texture ends the stall, and the next one reports
	 * again. The engine keeps running, so the uploads resume when memory frees. The page hears of
	 * the stall at once, and its settled signal fails as `failSettled` says. After a stop, nothing
	 * reports: the stop fails the signals that still wait.
	 */
	private checkUploadStall(now: number, waiting: number, recorded: boolean): void {
		if (recorded || !this.frameOutOfMemory || waiting === 0) {
			this.uploadStallSince = -1;
			this.uploadStallWaiting = waiting;
			this.uploadStallReported = false;
			return;
		}
		// Upload progress, or new loads that join the queue, starts the stall's clock again.
		if (waiting !== this.uploadStallWaiting) {
			this.uploadStallSince = now;
			this.uploadStallWaiting = waiting;
			this.uploadStallReported = false;
			return;
		}
		if (this.uploadStallSince < 0) {
			this.uploadStallSince = now;
			return;
		}
		if (this.uploadStallReported || now - this.uploadStallSince < UPLOAD_STALL_SECONDS) return;
		this.uploadStallReported = true;
		const error = new EngineError(
			'E1109',
			`texture upload stalled: ${waiting} ${waiting === 1 ? 'texture waits' : 'textures wait'} to upload while every frame failed for engine memory for ${UPLOAD_STALL_SECONDS} seconds.`,
		);
		// A later group's load that waits for this upload fails with the stall, not for ever.
		this.residency.failTurns(error);
		if (this.engineStopped) return;
		this.sketch.textureStall?.(error);
		if (this.settledReported) return;
		this.settleFailed = true;
		this.failSettled();
	}

	/**
	 * Counts a frame that recorded. Once enough record in a row, the frames have recovered, and the
	 * frame steps' failures may report again.
	 */
	private frameRecorded(): void {
		if (this.frameFailures.size === 0 || ++this.framesRecorded < FRAMES_TO_RECOVER) return;
		for (const message of this.frameFailures) this.reported.delete(message);
		this.frameFailures.clear();
	}

	/** The render scale of the frame being drawn, in thousandths. */
	/**
	 * Writes the two-step pass's answers for the frame that just recorded into the control block,
	 * where the page's probe reads them: whether the frame wanted the pass, declared it, had its
	 * second step built and drew it, and the render scale in thousandths.
	 */
	private reportTwoStep(): void {
		const { glue, memory, control } = this.sketch;
		if (!this.twoStepAsked) {
			this.twoStepAsked = true;
			glue.setDebugTwoStep(true);
		}
		const at = glue.debugTwoStep();
		if (at === 0) return;
		const answers = new MemoryViews(memory).view(Int32Array, at, 5);
		for (let k = 0; k < 5; k++)
			Atomics.store(control.slots, Slot.TwoStepWanted + k, answers[k] as number);
	}

	/**
	 * The newest frame that drew with every pipeline built, once the core has heard of each pipeline
	 * that can never be. While some of those still wait to be reported, it stays the frame before, so
	 * the core moves to no build that will not come.
	 */
	private takeBuilt(slots: Int32Array, glue: CoreGlue): number {
		const built = Atomics.load(slots, Slot.PipelinesBuilt);
		if (Atomics.load(slots, Slot.PipelinesLostWaiting) === 0) this.builtBefore = built;
		for (let place = Slot.PipelineLost0; place <= Slot.PipelineLost7; place++) {
			const lost = Atomics.exchange(slots, place, 0);
			if (lost !== 0) glue.pipelineLost(lost);
		}
		return this.builtBefore;
	}

	/**
	 * Starts the temporal upscale, a trial, once the address asks for it on WebGPU: every frame then
	 * draws at one scale of the canvas, whatever the sketch and the governor ask for.
	 */
	private startUpscale(slots: Int32Array, glue: CoreGlue): void {
		const word = Atomics.load(slots, Slot.Upscale);
		if (word === 0 || !this.sketch.capabilities.tier.startsWith('webgpu')) return;
		this.upscale = Math.round((FULL_SCALE * FULL_SCALE) / (word & 0xfff));
		if (!(word & UPSCALE_PLAIN)) {
			this.preloads.need('taa');
			this.preloads.need('motion');
			glue.setTaa(900, true, false, 3, true, word & UPSCALE_SMALL ? 5 : 1);
		}
		this.scales = true;
		glue.setRenderScaling(true);
		this.publishQuality(this.upscale);
	}

	/**
	 * The render scale that the sketch reads, by which it picks what depends on size on the screen,
	 * such as where trees hand over to flat cards: the canvas's own while the temporal upscale
	 * rebuilds the canvas, from the setup on.
	 */
	private measuredScale(): number {
		const word = Atomics.load(this.sketch.control.slots, Slot.Upscale);
		const canvas =
			upscaleMeasuresCanvas(word) && this.sketch.capabilities.tier.startsWith('webgpu');
		return canvas ? FULL_SCALE : this.renderScale();
	}

	private renderScale(): number {
		if (this.upscale) return this.upscale;
		return this.governorLoop ? this.governor.scale : this.heldScale;
	}

	/**
	 * Adds a frame's parallel work to the window, and at the window's end asks the page for twice
	 * the `asked` job workers, and at least 2, when the frames handed out enough work to share.
	 * The window ends at its frame count, or at its deadline once it holds enough frames, so a
	 * slow GPU asks as a fast one does. The loops stay untimed until a frame hands out
	 * `JOB_TIMED_WORK` or more work, so a scene with less reads no clock. From the next frame on,
	 * every frame is timed and the window runs, so it judges the same frames, all timed, whatever
	 * the work of each. After a window with too little work, the loops go untimed for a while, then
	 * wait for such a frame again; once every job worker has been asked for, for good.
	 */
	private growJobs(glue: CoreGlue, asked: number): void {
		if (asked >= this.jobRecords.length) {
			this.timeHandedLoops(glue, false);
			return;
		}
		// Read in every frame, so that the count covers one frame.
		const enoughWork = glue.takeHandedWork() >= JOB_TIMED_WORK;
		if (this.jobPauseUntil >= 0) {
			if (this.clock.ms < this.jobPauseUntil) return;
			this.jobPauseUntil = -1;
		}
		if (!this.timingHanded) {
			if (enoughWork) this.timeHandedLoops(glue, true);
			return;
		}
		if (this.jobWindowFrames === 0) this.jobWindowStart = this.clock.ms;
		this.jobWindowUs += glue.takeHandedUs();
		this.jobWindowFrames++;
		const byFrames = this.jobWindowFrames >= JOB_WINDOW;
		const byDeadline =
			this.jobWindowFrames >= JOB_WINDOW_MIN_FRAMES &&
			this.clock.ms - this.jobWindowStart >= JOB_WINDOW_MS;
		if (!byFrames && !byDeadline) return;
		const enough = this.jobWindowUs >= JOB_GROW_US * this.jobWindowFrames;
		this.jobWindowUs = 0;
		this.jobWindowFrames = 0;
		if (enough) {
			this.sketch.wantJobs(Math.max(2, asked * 2));
		} else {
			this.jobPauseUntil = this.clock.ms + JOB_PAUSE_MS;
			this.timeHandedLoops(glue, false);
		}
	}

	/** Starts or stops the core's timing of the parallel loops that this thread hands out. */
	private timeHandedLoops(glue: CoreGlue, on: boolean): void {
		if (this.timingHanded === on) return;
		this.timingHanded = on;
		glue.timeHandedLoops(on);
	}

	/**
	 * Publishes the textures' and meshes' GPU memory for the frame figures on every thread and for
	 * `engine.measure`. A development build also publishes the memory register's areas while a
	 * reader shows the frame figures, which alone show them.
	 */
	private publishMemory(): void {
		const { record } = this;
		const glue = this.sketch.glue;
		const textures = this.textures.memory;
		record.publishMemory(MemoryFigure.TextureBytes, textures.bytes);
		record.publishMemory(MemoryFigure.TextureBudgetBytes, textures.budgetBytes);
		record.publishMemory(MemoryFigure.DroppedLevels, textures.droppedLevels);
		record.publishMemory(MemoryFigure.MeshBytes, this.context.geometry.memoryBytes);
		const { limits } = this;
		record.publishMemory(MemoryFigure.MeshLimitBytes, limits.geometryBytes);
		record.publishMemory(MemoryFigure.DroppedMeshLevels, limits.droppedMeshLevels);
		const { waitingBytes } = this.context.geometry;
		record.publishMemory(MemoryFigure.MeshWaitingBytes, waitingBytes);
		record.publishMemory(MemoryFigure.MeshWantedBytes, limits.wantedGeometryBytes + waitingBytes);
		record.publishMemory(MemoryFigure.TextureWantedBytes, limits.wantedTextureBytes);
		record.publishMemory(MemoryFigure.ShadowBytes, limits.shadowMapBytes);
		record.publishMemory(MemoryFigure.ShadowLimitBytes, limits.shadowBytes);
		record.publishMemory(MemoryFigure.ShadowWantedBytes, limits.wantedShadowBytes);
		const { slots } = this.sketch.control;
		record.publishMemory(
			MemoryFigure.Pixels,
			Atomics.load(slots, Slot.CanvasWidth) * Atomics.load(slots, Slot.CanvasHeight),
		);
		record.publishMemory(MemoryFigure.PixelLimit, this.quality.settings.maxPixels);
		record.publishMemory(MemoryFigure.MapBytes, glue.textureStat(TEXTURE_STAT_USED_MAP_BYTES, 0));
		record.publishMemory(MemoryFigure.CubeBytes, glue.textureStat(TEXTURE_STAT_USED_CUBE_BYTES, 0));
		record.publishMemory(
			MemoryFigure.VolumeBytes,
			glue.textureStat(TEXTURE_STAT_USED_VOLUME_BYTES, 0),
		);
		record.countMemoryPublish();
		if (!DEV || !record.figures) return;
		const at = glue.updateMemoryRegister();
		if (!this.areasChecked) {
			this.areasChecked = true;
			// The page names the areas, so a core that reports others would mislabel them.
			if (glue.memoryAreas() !== MEMORY_AREA_COUNT)
				console.error(
					`the core reports ${glue.memoryAreas()} memory areas, not ${MEMORY_AREA_COUNT}`,
				);
		}
		if (at !== 0)
			record.publishMemoryRegister(
				this.core.heap(Float64Array),
				at / Float64Array.BYTES_PER_ELEMENT,
			);
	}

	/**
	 * Publishes the places of the material table that materials hold after the frame, for
	 * `engine.measure`. A development build warns once for each sketch whose materials pass the
	 * warning's mark.
	 */
	private publishMaterials(glue: CoreGlue): void {
		const { slots } = this.sketch.control;
		const taken = glue.materialsTaken();
		const waiting = glue.materialsWaiting();
		Atomics.store(slots, Slot.MaterialsTaken, taken);
		Atomics.store(slots, Slot.MaterialsWaiting, waiting);
		if (!DEV || this.materialsWarned || taken < MATERIAL_WARNING_PLACES) return;
		this.materialsWarned = true;
		console.warn(materialTableWarning(this.sketchAddress, materialPlaces(taken, waiting)));
	}

	/**
	 * Applies the settings that the frames read: gives the governor the render scale's range and
	 * the shadow settings, and tells the core whether the scale can drop below the whole canvas, and
	 * how shadows filter and update after the governor's steps. With the governor off, the range
	 * holds the highest scale alone. Hold mode draws at the highest scale of the range, with the
	 * passes that play draws the range with.
	 */
	private applyFrameSettings(settings: QualitySettings, preset: QualityPreset): void {
		this.followAntialias(settings);
		this.applyPresetSizes(settings);
		this.limits.apply(settings);
		const { governor } = this;
		governor.setOn(settings.governor);
		this.listFades();
		governor.setLevelSteps(settings.governorLevels);
		governor.setRange(
			thousandths(settings.minRenderScale),
			thousandths(settings.maxRenderScale),
			this.quality.owns('minRenderScale'),
		);
		this.applyRenderRange(settings);
		this.followMovers = settings.followMovingCasters;
		this.keepStill = settings.keepStillShadows;
		this.stillLimit = settings.shadowMemoryMiB;
		this.cascadeBlend = settings.shadowCascadeBlend;
		this.softShadows = settings.softShadowSamples;
		this.preloads.setSoftSunUsable(settings.softShadowSamples > 0);
		this.shadowFilter = settings.shadowFilter;
		this.lodThreshold = settings.lodThreshold;
		this.lodShadowThreshold = settings.lodShadowThreshold;
		this.cardThinning = settings.cardThinning;
		this.cardPixelRatio = settings.cardPixelRatio;
		this.lodFade = settings.lodFade;
		this.preloads.setUsable('lod_fade', settings.lodFade);
		this.preloads.setUsable('parallax', settings.parallax);
		governor.setShadows(settings.shadowFilter, settings.farCascadeInterval, this.followMovers);
		this.bloomSetting = settings.bloomSize;
		governor.setBloom(this.bloomOn, this.bloomSetting);
		this.aoSetting = Math.round(settings.aoScale * FULL_SCALE);
		governor.setAo(this.aoOn, this.aoSetting);
		this.ssrSetting = Math.round(settings.ssrScale * FULL_SCALE);
		this.ssrStepSetting = settings.ssrSteps;
		governor.setSsr(this.ssrOn, this.ssrSetting);
		this.fogSetting = settings.fogSlices;
		governor.setFog(this.fogOn, this.fogSetting);
		const screenLight = this.screenLight();
		if (DEV && screenLight && (settings.contactShadowSteps > 0 || settings.bounceRays > 0))
			this.core.usedLighting.add('screen_light');
		governor.setContact(screenLight ? settings.contactShadowSteps : 0);
		governor.setAnimation(settings.farAnimationInterval);
		this.stepChanges = governor.stepChanges;
		const { glue } = this.sketch;
		if (
			glue.setDepthPrepass(settings.depthPrepass) !== 0 ||
			this.setShadowQuality() !== 0 ||
			glue.setBloomChain(this.bloomSetting, governor.bloomHalvings) !== 0 ||
			glue.setAoScale(governor.aoScale) !== 0 ||
			glue.setSsrQuality(governor.ssrScale, this.ssrStepSetting) !== 0 ||
			glue.setBounceRays(screenLight ? settings.bounceRays : 0) !== 0 ||
			glue.setContactSteps(governor.contactSteps) !== 0 ||
			glue.setDofTaps(settings.dofSamples) !== 0 ||
			glue.setMotionBlurSamples(settings.motionBlurSamples) !== 0 ||
			glue.setSubsurfaceTaps(settings.subsurfaceSamples) !== 0 ||
			glue.setExposureMeter(EXPOSURE_METERS[settings.exposureMeter]) !== 0 ||
			glue.setFogSlices(settings.fogSlices) !== 0 ||
			glue.setFogHalvings(governor.fogHalvings) !== 0 ||
			this.setReflectionScale(settings.reflectionScale) !== 0 ||
			glue.setProbeSize(settings.probeSize) !== 0 ||
			glue.setAreaLightCap(settings.areaLights) !== 0 ||
			glue.setLightFit(settings.lightFit ? 1 : 0) !== 0 ||
			this.setLevelQuality() !== 0 ||
			glue.setPhysicalSky(settings.physicalSky) !== 0 ||
			glue.setCloudSteps(settings.cloudSteps) !== 0 ||
			glue.setSoftwareOcclusion(settings.softwareOcclusion) !== 0 ||
			glue.setParallax(settings.parallax) !== 0 ||
			glue.setMomentTransparency(settings.momentTransparency) !== 0 ||
			glue.setSoftParticles(settings.softParticles) !== 0
		)
			this.report(coreFailure(glue, 'quality.set'));
	}

	/**
	 * Holds the render scale at the settings' fewest device pixels per CSS pixel, for the canvas's
	 * pixel ratio now, and tells the core whether the scale can drop below the whole canvas. A start
	 * after crashes and a lost GPU need the smaller picture, so there the floor does not raise the
	 * lowest quality tier's scale.
	 */
	private applyRenderRange(settings: QualitySettings): void {
		const { governor } = this;
		const { glue } = this.sketch;
		governor.setPixelFloor(
			pixelFloorScale(settings.minPixelRatio, this.viewport.pixelRatio),
			!this.crashTier && this.lossLevel === 0,
		);
		this.heldScale = governor.high;
		this.publishQuality(this.renderScale());
		const scales =
			this.upscale !== 0 || (settings.governor ? governor.low : governor.high) < FULL_SCALE;
		if (scales === this.scales) return;
		this.scales = scales;
		if (glue.setRenderScaling(scales) !== 0) this.report(coreFailure(glue, 'quality.set'));
	}

	/** Tells the page the render scale, the anti-aliasing mode and the tier that frames draw with. */
	private publishQuality(scale: number): void {
		const { slots } = this.sketch.control;
		Atomics.store(slots, Slot.RenderScale, scale);
		Atomics.store(slots, Slot.Antialias, this.canvasAntialias);
		Atomics.store(slots, Slot.AntialiasOpen, this.antialiasOpen ? 1 : 0);
		Atomics.store(slots, Slot.LowestTier, this.governor.lowest ? 1 : 0);
	}

	/**
	 * Applies the settings that cut the engine's own drawing: the sun's cast shadows and bloom. The
	 * engine holds the cuts whatever the sketch asks for, and gives its choices back when the
	 * settings return.
	 */
	private applyQualityGates(settings: QualitySettings): void {
		// Standard depth stores the shadow maps the other way round from the shaders' depths.
		this.scene.setQualityShadows(settings.castShadows && this.sketch.device.depth !== 'standard');
		this.post.setQualityBloom(settings.bloom);
	}

	/**
	 * Gives the core the sizes that only a preset changes: the shadow atlas, the morph targets, and
	 * the cascades, map size and hero tile size of the directional lights that name none. On WebGL2
	 * each shadow size keeps within the device's largest texture, so a device whose textures stop
	 * below Ultra's maps draws them at its largest size.
	 */
	private applyPresetSizes(settings: QualitySettings): void {
		const { glue, device } = this.sketch;
		const fit = (size: number) => fitTextureSize(size, device.maxTextureSize);
		glue.setShadowTiles(
			settings.shadowTiles,
			fit(settings.shadowTileSize),
			settings.pointLightShadows,
		);
		glue.setMorphTargets(settings.morphTargets);
		const values = this.core.callValues();
		values[0] = settings.shadowCascades;
		glue.setLightDefault(LIGHT_VALUE_SHADOW_CASCADES);
		values[0] = fit(settings.shadowMapSize);
		glue.setLightDefault(LIGHT_VALUE_SHADOW_MAP_SIZE);
		values[0] = fit(settings.heroTileSize);
		glue.setLightDefault(LIGHT_VALUE_HERO_SIZE);
	}

	/**
	 * Moves the canvas to the output of the anti-aliasing mode that the preset asks for. The frame's
	 * passes and pipelines follow the change. An effect that moved an 8-bit start to HDR color keeps
	 * HDR color in every mode.
	 */
	private followAntialias(settings: QualitySettings): void {
		const hdr = this.effectsHdr || this.marchesClouds(settings);
		this.setOutput(this.sketch.device.outputs[settings.antialias], 'quality.setPreset', hdr);
	}

	/**
	 * True when `settings` march the cloud tier over the scene's sky. Its clouds blend over the sky,
	 * which on the 8-bit path mixes display colors. The settings of a preset that will march them
	 * take HDR color as soon as they apply, so the preset's pipelines build in the form that its
	 * frames draw with. The start's settings apply before the sketch's context exists, with no sky.
	 */
	private marchesClouds(settings: QualitySettings): boolean {
		return settings.cloudSteps > 0 && this.context !== undefined && this.context.scene.skyHasClouds;
	}

	/**
	 * Draws the scene with `output` from the next frame on, or with its HDR color while `hdr`: once
	 * an effect needs it. Returns true when that changed how the canvas draws.
	 */
	private setOutput(output: SceneOutput, call: string, hdr = this.effectsHdr): boolean {
		this.output = output;
		const { glue } = this.sketch;
		const sceneColor = hdr ? output.effectsSceneColor : output.sceneColor;
		const antialias = hdr ? output.effectsAntialias : output.antialias;
		if (sceneColor === this.canvasSceneColor && antialias === this.canvasAntialias) return false;
		this.canvasSceneColor = sceneColor;
		this.canvasAntialias = antialias;
		this.preloads.setUsable('coverage', antialias === ANTIALIAS_MSAA);
		const truncates = hdr ? output.effectsSceneColorTruncates : output.sceneColorTruncates;
		if (glue.setCanvasOutput(sceneColor, antialias, truncates) !== 0)
			this.report(coreFailure(glue, call));
		return true;
	}

	/**
	 * Gives the core how the levels of detail are picked: the threshold in pixels and the shadow
	 * maps' threshold in texels, both after the governor's detail steps, the size in pixels at
	 * which leaf cards start to thin, times the threshold before those steps, so that a step of the
	 * governor never thins every plant's cards at once, the pixel ratio that this size counts up to,
	 * and the fading bands. Returns the core's result: 0 when it took them.
	 */
	private setLevelQuality(lodFade = this.lodFade): number {
		const values = this.core.callValues();
		values[0] = this.lodThreshold * this.governor.detailFactor;
		values[1] = this.lodShadowThreshold * this.governor.detailFactor;
		values[2] = this.cardThinning * this.lodThreshold;
		values[3] = this.cardPixelRatio;
		return this.sketch.glue.setLevelQuality(lodFade, this.governor.detailFactor > 1);
	}

	/** Gives the core the share of the render size that reflection targets take by default. */
	private setReflectionScale(scale: number): number {
		this.core.callValues()[0] = scale;
		return this.sketch.glue.setReflectionScale();
	}

	/**
	 * Gives the core the shadow filter and the far cascades' interval after the governor's steps,
	 * whether far cascades follow moving casters, the samples of soft edges, which the governor's
	 * filter step holds at the fewest, whether the cascades keep their still casters and within what
	 * memory, and the blend between cascades. Returns the core's result: 0 when it took them.
	 */
	private setShadowQuality(): number {
		const { governor } = this;
		const values = this.core.callValues();
		values[0] = this.cascadeBlend;
		values[1] = this.stillLimit;
		return this.sketch.glue.setShadowQuality(
			governor.filter,
			governor.farInterval,
			this.followMovers,
			governor.filter < this.shadowFilter
				? Math.min(this.softShadows, FEWEST_SOFT_SAMPLES)
				: this.softShadows,
			this.keepStill,
		);
	}

	/**
	 * Gives the core the shadow settings and bloom's base after a step of the governor, and tells
	 * the sketch's change handlers of it. The lowest quality tier's settings come before those
	 * steps, so a step that the tier's cuts allow reads the values that it leaves.
	 */
	private applyGovernedSteps(): void {
		const { governor } = this;
		const { glue } = this.sketch;
		this.applyTierSettings();
		this.stepChanges = governor.stepChanges;
		if (
			this.setLevelQuality() !== 0 ||
			this.setShadowQuality() !== 0 ||
			glue.setBloomChain(this.bloomSetting, governor.bloomHalvings) !== 0 ||
			glue.setAoScale(governor.aoScale) !== 0 ||
			glue.setSsrQuality(governor.ssrScale, this.ssrStepSetting) !== 0 ||
			glue.setContactSteps(governor.contactSteps) !== 0 ||
			glue.setFogHalvings(governor.fogHalvings) !== 0
		)
			this.report(coreFailure(glue, 'the quality governor'));
		this.quality.governed();
	}

	/**
	 * Takes the values that the lowest quality tier's end gives back from `preset`, where the sketch
	 * or the calibration moved to it in the tier. A setting that the sketch still owns keeps the
	 * value that it had before the tier.
	 */
	private followTierPreset(preset: QualityPreset): void {
		const { quality, tierRestore } = this;
		const requests = quality.presetRequests;
		if (preset === this.tierPreset && requests === this.tierRequests) return;
		this.tierPreset = preset;
		this.tierRequests = requests;
		if (!tierRestore) return;
		const { options, optionsAfterTier } = this.sketch.quality;
		const path = this.sketch.capabilities.tier;
		const next = presetSettings(preset, optionsAfterTier ?? options, path);
		const values = tierRestoreSettings(next) as Record<string, unknown>;
		// A lost GPU's tier holds the governor's own switch too, which the preset sets again.
		if (tierRestore.governor !== undefined) values.governor = next.governor;
		for (const name of Object.keys(values))
			if (quality.owns(name as QualitySettingName)) delete values[name];
		this.tierRestore = { ...tierRestore, ...values };
	}

	/**
	 * Applies the lowest quality tier's cuts when the governor enters it, and gives the settings
	 * back when it leaves. The sketch's own choice of a preset does not keep them: a preset gives
	 * the settings its own values again.
	 */
	private applyTierSettings(): void {
		const { governor, quality } = this;
		if (governor.tierChanges !== this.tierChanges) this.tierMoved = true;
		this.tierChanges = governor.tierChanges;
		const { settings } = quality;
		const { tier } = this.sketch.capabilities;
		const { lossLevel } = this;
		// A render-scale floor that the sketch set itself wins over the tier's, in the tier and as it
		// leaves, but not where a lost GPU needs the smaller picture.
		const ownFloor = lossLevel === 0 && quality.owns('minRenderScale');
		if (governor.lowest) {
			this.tierRestore ??= tierRestoreSettings(settings);
			const cuts: Partial<QualitySettings> =
				lossLevel === 0
					? lowestTierCuts(tier, settings.minRenderScale)
					: { ...lowestTierSettings(tier), governor: lossLevel === 1 };
			if (ownFloor) delete cuts.minRenderScale;
			const current = settings as unknown as Record<string, unknown>;
			if (Object.entries(cuts).some(([name, value]) => current[name] !== value))
				void quality.setGoverned(cuts);
			if (ownFloor)
				governor.setRange(
					thousandths(settings.minRenderScale),
					thousandths(settings.maxRenderScale),
					true,
				);
		} else if (this.tierRestore) {
			const restore = { ...this.tierRestore, ...quality.takeChosenInTier() };
			this.tierRestore = undefined;
			this.crashTier = false;
			const { optionsAfterTier } = this.sketch.quality;
			if (optionsAfterTier) quality.keepOptions(optionsAfterTier);
			if (lossLevel !== 0) {
				this.lossLevel = 0;
				// The thread that draws judges a loss soon after this raise by it.
				Atomics.store(
					this.sketch.control.slots,
					Slot.LevelRaisedAt,
					Math.trunc(performance.timeOrigin + performance.now()) | 0 || 1,
				);
			}
			if (ownFloor) {
				delete restore.minRenderScale;
				restore.maxRenderScale = Math.max(
					restore.maxRenderScale ?? settings.maxRenderScale,
					settings.minRenderScale,
				);
			} else if (restore.minRenderScale !== undefined && restore.maxRenderScale !== undefined) {
				// The sketch may have capped the scale in the tier. The floor that comes back stays under
				// its cap.
				restore.minRenderScale = Math.min(restore.minRenderScale, restore.maxRenderScale);
			}
			void quality.setGoverned(restore);
		}
		this.applyRenderRange(quality.settings);
	}

	/**
	 * Lowers the level as the thread that draws asked for a device that replaces a lost one: the lost
	 * one never finished a frame, its pictures did not hold, or the losses repeat. The level goes below a preset and a
	 * render scale that the page or the sketch fixed, as the game would end otherwise. The governor
	 * runs meanwhile, so it can raise the level once; with `level` 2 it may not. Nothing is stored: a
	 * new start takes the preset as it was (D-485).
	 */
	private lowerAfterLoss(level: number): void {
		if (this.sketch.quality.lowestAllowed === false) return;
		const { governor, quality } = this;
		const { settings } = quality;
		this.tierRestore = {
			...(this.tierRestore ?? tierRestoreSettings(settings)),
			governor: this.tierRestore?.governor ?? settings.governor,
		};
		governor.startLowest(
			thousandths(settings.minRenderScale),
			thousandths(settings.maxRenderScale),
		);
		this.lossLevel = level;
		this.applyTierSettings();
		console.warn(
			'null3D: the GPU was lost, so the engine draws at its lowest quality level for now.',
		);
	}

	/**
	 * Gives the governor the steps that the sketch's budgets allow, and moves the budgets to the
	 * governor's steps of their scale, which calls their `onScale` handlers.
	 */
	private followBudgets(): void {
		const { governor } = this;
		const { budgets } = this.quality;
		if (budgets.changes !== this.budgetChanges) {
			this.budgetChanges = budgets.changes;
			governor.setBudgetSteps(budgets.steps);
		}
		if (governor.budgetLevel !== budgets.level)
			budgets.follow(governor.budgetLevel, this.reportError);
	}

	/**
	 * Follows the sketch's effects. Returns true when the frame has new targets and pipelines, so
	 * the thread that draws holds it until they are built, and the frame before stays on screen
	 * meanwhile.
	 */
	private followEffects(): boolean {
		const ao = this.followAo();
		const ssr = this.followSsr();
		const bloom = this.followBloom();
		this.followFog();
		const custom = this.post.takeNewPipelines();
		const passes = this.render.takeNewPipelines();
		return ao || ssr || bloom || custom || passes;
	}

	/**
	 * Follows the sketch's screen-space reflections: the governor's step needs them on. Returns true
	 * when they start or stop drawing: the frame adds or removes the depth prepass and the steps.
	 */
	private followSsr(): boolean {
		const on = this.post.ssrOn;
		if (on !== this.ssrOn) {
			this.ssrOn = on;
			this.governor.setSsr(on, this.ssrSetting);
		}
		const drawn = on && this.ssrSetting > 0;
		if (drawn === this.ssrDrawn) return false;
		this.ssrDrawn = drawn;
		return true;
	}

	/**
	 * Follows the sketch's ambient occlusion: the governor's steps need it on. Returns true when it
	 * starts or stops drawing, either from the setting or from the governor's removal step: the
	 * frame adds or removes the depth prepass and the steps.
	 */
	private followAo(): boolean {
		const on = this.post.aoOn;
		if (on !== this.aoOn) {
			this.aoOn = on;
			this.governor.setAo(on, this.aoSetting);
		}
		const drawn = on && this.governor.aoScale > 0;
		if (drawn === this.aoDrawn) return false;
		this.aoDrawn = drawn;
		return true;
	}

	/** Follows the scene's volumetric fog, which the governor's fog step needs on. */
	private followFog(): void {
		const on = this.context.scene.needsHdr;
		if (on === this.fogOn) return;
		this.fogOn = on;
		this.governor.setFog(on, this.fogSetting);
	}

	/**
	 * Follows the sketch's bloom, which the governor's bloom step needs on, and its other effects.
	 * The first time bloom, depth of field, temporal anti-aliasing, a custom effect, a custom tone
	 * curve, a reflection pass, screen-space reflections, volumetric fog with slices to draw, a
	 * subsurface blur that will draw, a material that blends, lets light through or is a decal, a
	 * sky layer, or clouds that the settings march over the sky turn on, on a device that started
	 * on the 8-bit path only for MSAA, the core moves to HDR
	 * color with FXAA for the engine's life. High's and Ultra's light moves it too, so those presets
	 * draw it on WebGPU and WebGL2. The bounce light alone moves it while the light's verdict says that
	 * the light shows: the measure can send it back to MSAA (D-499). Returns true when the output
	 * changed: the frame has new targets and pipelines, so the thread that draws holds it until they
	 * are built, and the frame before stays on screen meanwhile.
	 */
	private followBloom(): boolean {
		const on = this.post.bloomOn;
		if (on !== this.bloomOn) {
			this.bloomOn = on;
			this.governor.setBloom(on, this.bloomSetting);
		}
		const { bounce } = this;
		this.antialiasOpen = false;
		const held = this.holding || this.replaying;
		const measure = held ? undefined : bounce?.takeMeasure();
		if (
			this.output.sceneColor !== FORMAT_CANVAS ||
			this.output.effectsSceneColor === FORMAT_CANVAS
		) {
			bounce?.stop();
			return false;
		}
		if (this.effectsHdr && !bounce?.hdr) return false;
		const facts = this.hdrLightFacts;
		const fog = this.context.scene.needsHdr && this.fogSetting > 0;
		// The 8-bit path stores a pass's picture tone mapped, and a surface that reflects it, or that
		// lets light through from its copy, tone maps it again. A surface, a sky layer or marched
		// clouds that blend mix tone mapped colors there, where HDR color mixes light.
		if (
			this.post.needsHdr ||
			fog ||
			drawsScatterLight(facts) ||
			this.render.hasReflection ||
			this.ssrDrawn ||
			this.context.materials.blends ||
			this.context.scene.drawsSkyLayer ||
			this.marchesClouds(this.quality.settings)
		) {
			bounce?.stop();
			if (bounce) bounce.hdr = false;
			if (this.effectsHdr) return false;
			this.effectsHdr = true;
			return this.setOutput(this.output, 'post.set');
		}
		if (!bounce || !drawsBounceLight(facts)) {
			bounce?.stop();
			return false;
		}
		const hdr = held
			? bounce.followHeld(this.effectsHdr, this.time.drawn)
			: bounce.follow(facts, this.sceneLoaded(), this.effectsHdr, this.frameMs, measure);
		this.antialiasOpen = !bounce.verdict.answered;
		if (hdr === this.effectsHdr) return false;
		this.effectsHdr = hdr;
		return this.setOutput(this.output, 'post.set');
	}

	/** True while nothing that the scene draws still loads, after its first frame. */
	private sceneLoaded(): boolean {
		return (
			this.setUp &&
			!this.firstFramePending &&
			this.residency.loads === 0 &&
			this.allFullResident &&
			this.textures.waitingFullGroups === 0
		);
	}

	/** Calls each of the sketch's handlers with `value`, and reports each error that one throws. */
	private notify<T>(handlers: Iterable<(value: T) => void>, value: T): void {
		for (const handler of handlers) {
			try {
				handler(value);
			} catch (error) {
				this.report(error);
			}
		}
	}

	/**
	 * Advances the sketch by one frame and returns the new frame number, counting from 1.
	 * `timestamp` is the frame's time in milliseconds.
	 */
	step(timestamp: number): number {
		// A live sketch's `firstFrame` resolves at the first step after the GPU finished the first
		// frame, which the thread that draws records, or, where a stall holds back the first sight,
		// once that frame's pipelines are built; the check ends once it has.
		if (
			this.firstFramePending &&
			!this.holdsFrames &&
			!this.waitingSwapFirstFrame &&
			(this.record.firstFrameDone || this.sightBuilt())
		)
			this.reachFirstFrame();
		const resumes = Atomics.load(this.sketch.control.slots, Slot.Resumes);
		this.resumed = this.resumes >= 0 && resumes !== this.resumes;
		this.resumes = resumes;
		this.clock.advance(timestamp, resumes);
		this.frameMs = Math.floor(timestamp);
		return this.frame();
	}

	/**
	 * Hold mode: steps the sketch from time 0 to `seconds` in fixed steps, with no frame loop, and
	 * publishes the last frame for the thread that draws. That thread draws none of the earlier
	 * frames, except the one before the last when a pass reads the motion between the two. The first
	 * frame that it draws creates every GPU object and uploads the whole scene, as after a GPU
	 * loss, textures included. It waits for the area lights' tables to load and for every texture
	 * image to reach that thread first. When that frame draws with what the frame before it drew, as
	 * screen-space reflections read the frame before's color, or a reflection probe waits for its
	 * capture, it records one more frame at the same time without the sketch's code, and that thread
	 * draws both in turn. A frame that shows its motion has no such extra frame. The first failure in the sketch or the
	 * core stops the hold with E1408.
	 *
	 * A timed script that the page gave is performed alongside the steps: its input events reach the
	 * frame that falls at their time, its property writes land before that frame, and its dumps read
	 * the state after it. A step that fails is recorded and the hold goes on.
	 */
	private async hold(seconds: number): Promise<void> {
		const steps = holdSteps(seconds);
		const { slots } = this.sketch.control;
		const { glue } = this.sketch;
		const script = this.holdScript;
		const scriptSteps = script?.steps ?? [];
		const keys = new Map(this.sketch.keyCodes.map((code, key) => [code, key]));
		const dumps: HoldDump[] = [];
		const problems: HoldScriptProblem[] = [];
		let cursor = 0;
		let frame = 0;
		let first = 0;
		let held = 0;
		this.holding = true;
		this.time.held = true;
		this.render.held = true;
		this.recorded.held = true;
		try {
			// The tasks and level plans that the setup started answer whenever the job workers finish
			// them. The steps start once they all have, and the plans hand over their levels in the
			// order they started, so the steps and the held frame find the same scene on every run.
			releasePlans();
			if (tasksPending() > 0) await this.settleTasks();
			for (let step = 0; step <= steps; step++) {
				if (DEV && this.debugDraw?.viewMissing) await this.heldViewLoaded();
				this.clock.holdStep(step, steps, seconds);
				const now = this.clock.now;
				// Input and property writes land before the frame at their time, so the frame reads
				// them. Dumps wait for it, so they read the state that it gave.
				this.scriptDumps.length = 0;
				while (cursor < scriptSteps.length && (scriptSteps[cursor] as HoldScriptStep).at <= now) {
					const one = scriptSteps[cursor++] as HoldScriptStep;
					if (one.verb === 'dump') this.scriptDumps.push(one);
					else this.performScriptStep(one, keys, problems);
				}
				// A held frame whose passes read the motion since the frame before it, as the motion
				// debug view does, has the thread that draws draw the frame before it first.
				const before = step === steps - 1 && glue.holdsFrameBefore() !== 0;
				// The thread that draws draws only the frames from the first held one on, so the steps
				// before it tell the sketch that their GPU work never runs.
				this.time.drawn = before || step === steps;
				if (this.settlesForMotion(steps - step, first)) await this.settleTasks();
				if (first === 0 && (this.time.drawn || this.loadFrame !== 0)) await this.readyHeld();
				this.checkNamedWork();
				frame = this.frame();
				if (first === 0 && this.time.drawn) first = frame;
				for (const one of this.scriptDumps) this.dumpScriptStep(one, dumps, problems);
			}
			// A reflection probe captures in one frame and lights surfaces from then on, and the
			// capture views take one probe a frame, so a second frame at the same time captures the
			// next. A light's picture copied from a texture shows from the frame after the copy, so
			// that frame draws the picture too. The thread that draws keeps two frames' lists.
			held = frame;
			Atomics.store(slots, Slot.HeldFrom, frame);
			// A task that the sketch queued in a frame answers between frames, so the last frame that
			// the loop ran may have drawn what the task had not yet written. Once the tasks settle, one
			// more frame at the same time draws what they wrote.
			// A view that the held frame's own code asked for shows in the settle frame.
			let viewed = false;
			if (DEV && this.debugDraw?.viewMissing) viewed = await this.lateViewLoaded(held !== first);
			if (this.wantsSettleFrame(held - first, viewed)) {
				if (tasksPending() > 0) await this.settleTasks();
				this.clock.holdStep(steps, steps, seconds);
				// The settle frame draws what the held frame prepared, such as the light that a pass
				// reads from the frame before. It is no frame of the session, so the sketch's code
				// does not run again and the held frame keeps its numbers.
				frame = this.frame(false);
			}
			this.checkNamedWork();
		} catch (error) {
			// The message alone rarely says where the frame stopped, so name the phase that finished
			// last: a failure during the phase after it belongs to that part of the frame.
			const phase =
				this.frameOpen && this.lastPhase !== undefined ? ` (past its ${this.lastPhase} phase)` : '';
			throw new EngineError(
				'E1408',
				`hold mode stopped at ${Number(this.clock.now.toFixed(3))} seconds, in frame ${this.context.time.frame}: ${messageOf(error)}${phase}`,
			);
		} finally {
			endPlanHold();
			this.holding = false;
			this.time.held = false;
			this.time.drawn = true;
			this.render.held = false;
			this.recorded.held = false;
		}
		if (script !== undefined) this.scriptResult = { dumps, problems };
		this.publishHeld(held, first, frame, 'hold', () => this.clock.holdStep(steps, steps, seconds));
	}

	/**
	 * Publishes the held frames from `first` to `frame` for the thread that draws, with `held` as
	 * the session's frame. Where the canvas keeps HDR color for the bounce light alone, the bounce
	 * light's verdict code publishes them and measures the light in rounds of its own. `atHeldTime`
	 * puts the clock back at the held frame's time, for frames that are no frames of the session.
	 */
	private publishHeld(
		held: number,
		first: number,
		frame: number,
		mode: 'hold' | 'replay',
		atHeldTime: () => void,
	): void {
		const { bounce } = this;
		if (bounce?.heldMeasures) {
			bounce.publishHeld(
				{
					stopped: () => this.engineStopped,
					frame: () => {
						atHeldTime();
						return this.heldFrame(mode);
					},
					report: (error) => this.report(error),
				},
				held,
				first,
				frame,
			);
			return;
		}
		const { slots } = this.sketch.control;
		Atomics.store(slots, Slot.HeldFrame, held);
		Atomics.store(slots, Slot.HeldFrom, first);
		Atomics.store(slots, Slot.FramesPublished, frame);
		Atomics.notify(slots, Slot.FramesPublished);
	}

	/** Records one frame at the held frame's time that runs no sketch code, as hold mode does. */
	private heldFrame(mode: 'hold' | 'replay'): number {
		const hold = mode === 'hold';
		this.holding = hold;
		this.replaying = !hold;
		this.time.held = hold;
		this.render.held = hold;
		this.recorded.held = hold;
		try {
			return this.frame(false);
		} finally {
			this.holding = false;
			this.replaying = false;
			this.time.held = false;
			this.render.held = false;
			this.recorded.held = false;
		}
	}

	/**
	 * Readies the next frame of a hold or a replay before any has drawn. The first one that draws
	 * waits for every image, light table and grading table, so the picture shows what the sketch set,
	 * and uploads all of them. Like a new GPU device, the thread that draws has none of the objects
	 * that the earlier frames' lists created, so that frame records as it does after a GPU loss.
	 */
	private async readyHeld(): Promise<void> {
		const { glue } = this.sketch;
		const { drawn } = this.time;
		if (drawn) {
			const { scene } = this.context;
			await scene.imagesSettled();
			await scene.areaTablesSettled();
			await this.post.gradingSettled();
			await imagesArrived(this.sketch.control.slots, glue.textureStat(TEXTURE_STAT_IMAGES_SENT, 0));
		}
		// Texels went up during the setup, so the rest follow them before the frame records.
		if (this.loadFrame !== 0) {
			await this.setupFrames;
			while (glue.textureStat(TEXTURE_STAT_WAITING, 0) > 0) {
				await this.publishLoads();
				if (Atomics.load(this.sketch.control.slots, Slot.Running) === 0) break;
				if (glue.textureStat(TEXTURE_STAT_LAST_FRAME_BYTES, 0) === 0) break;
			}
			await this.taken(this.loadFrame);
		}
		if (!drawn) return;
		glue.setTextureOption(TEXTURE_OPTION_UPLOAD_ALL, 1);
		this.gpuEpoch = -1;
	}

	/**
	 * True when the tasks settle before the frame that has `left` frames after it, because the last
	 * frame shows its motion. Such a frame draws once, so the tasks settle before it, before the
	 * frame ahead of it and before the frame ahead of that one. Both drawn frames then draw the answers
	 * of the frame before them. That holds for a sketch that queues a task in every frame, and for one
	 * that queues the next task only when the last one has answered. `first` is the first frame that
	 * draws, or 0 while none has.
	 */
	private settlesForMotion(left: number, first: number): boolean {
		if (left > 2 || tasksPending() === 0) return false;
		return left === 0 ? first !== 0 : this.sketch.glue.holdsFrameBefore() !== 0;
	}

	/**
	 * True when one more frame at the held time draws what the held frame prepared, such as the light
	 * that a pass reads from the frame before. A session that drew `earlier` frames before the held
	 * one needs none: the held frame read what they prepared, and the tasks settled before each of
	 * them. The thread that draws keeps two frames' lists, and a third would write over the list of
	 * the first, which creates every GPU object that the others name. `viewed` says that a debug view
	 * loaded after the held frame.
	 */
	private wantsSettleFrame(earlier: number, viewed: boolean): boolean {
		const { glue } = this.sketch;
		return (
			earlier === 0 &&
			(viewed ||
				glue.readsLastFrame() !== 0 ||
				glue.probesWaiting() !== 0 ||
				glue.lightImagesWaiting() !== 0 ||
				tasksPending() > 0)
		);
	}

	/**
	 * Waits for the tasks that the sketch queued, which write their answers between frames, so the
	 * held frame draws what they wrote. A chain of tasks has each one queued before the promise that
	 * answered before it runs its next code, so the count reaches zero only when the chain is done.
	 * The level plans of meshes made in code count as tasks until their levels are in, and the wait
	 * for them goes on past the other tasks' limit: a held frame draws every planned level, or hold
	 * mode fails and names the meshes that still plan.
	 */
	private async settleTasks(): Promise<void> {
		const start = performance.now();
		let warned = false;
		let progressAt = start + PLAN_PROGRESS_MS;
		while (tasksPending() > 0) {
			const now = performance.now();
			const planning = plansPending();
			const others = tasksPending() - planning.length;
			if (others > 0 && now - start >= TASK_SETTLE_LIMIT_MS) {
				if (planning.length === 0) {
					console.warn(`hold mode stopped waiting for ${others} task(s) that did not answer`);
					return;
				}
				if (!warned)
					console.warn(
						`hold mode stopped waiting for ${others} task(s) that did not answer, and waits on for the levels of detail of ${planning.length} mesh(es)`,
					);
				warned = true;
			}
			if (planning.length > 0 && now - start >= PLAN_SETTLE_LIMIT_MS)
				throw new EngineError(
					'E1408',
					`hold mode waited ${PLAN_SETTLE_LIMIT_MS / 1000} seconds for the levels of detail that meshes made in code plan, and these still plan: ${planning.join(', ')}. Pass levels: false for a mesh that a held frame should draw without them.`,
				);
			if (planning.length > 0 && now >= progressAt) {
				console.info(
					`hold mode waits for the levels of detail of ${planning.length} mesh(es): ${planning.join(', ')}`,
				);
				progressAt = now + PLAN_PROGRESS_MS;
			}
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	}

	/**
	 * Steps the sketch through a recording: each frame gets the step and the sketch time that it had
	 * when the session was recorded, and the input that the sketch read in it. The frames run from
	 * the recording's first one on a fresh setup, so the session's states come out the same on
	 * another machine, whatever its frame rate. The last frame is the one that the thread that draws
	 * draws, as in hold mode.
	 */
	private async replay(program: ReplayProgram): Promise<void> {
		const { slots } = this.sketch.control;
		const { glue } = this.sketch;
		const rate = Math.round(1 / this.fixed.step);
		if (program.fixedRate !== rate)
			throw new EngineError(
				'E1435',
				`the recording runs ${program.fixedRate} fixed steps a second, and this sketch runs ${rate}.`,
			);
		/** The engine's key index of each name in the recording's dictionary. */
		const keyIndex = program.keyNames.map((name) => {
			const index = this.sketch.keyCodes.indexOf(name);
			if (index >= 0) return index;
			throw new EngineError(
				'E1435',
				`the recording used the key "${name}", which this engine's key codes do not hold. Play the recording with the engine that recorded it.`,
			);
		});
		const frames = program.steps.length;
		this.replaying = true;
		let first = 0;
		let frame = 0;
		let held = 0;
		let now = 0;
		try {
			for (let at = 0; at < frames; at++) {
				const step = program.steps[at] as number;
				now += step;
				if (DEV && this.debugDraw?.viewMissing) await this.heldViewLoaded();
				this.clock.replayStep(now, step);
				const start = program.starts[at] as number;
				const count = program.counts[at] as number;
				for (let k = start; k < start + count; k++) this.writeRecordedEvent(program, k, keyIndex);
				// The last frame is the only one that the thread that draws draws, so it is the first
				// to wait for the scene's images, as a held frame does. A pass that reads the frame
				// before it, as screen-space reflections do, draws the frame before the last too.
				const before = at === frames - 2 && glue.holdsFrameBefore() !== 0;
				this.time.drawn = before || at === frames - 1;
				if (this.settlesForMotion(frames - 1 - at, first)) await this.settleTasks();
				if (first === 0 && (this.time.drawn || this.loadFrame !== 0)) await this.readyHeld();
				frame = this.frame();
				if (first === 0 && this.time.drawn) first = frame;
			}
			held = frame;
			Atomics.store(slots, Slot.HeldFrom, frame);
			// A view that the held frame's own code asked for shows in the settle frame.
			let viewed = false;
			if (DEV && this.debugDraw?.viewMissing) viewed = await this.lateViewLoaded(held !== first);
			if (this.wantsSettleFrame(held - first, viewed)) {
				if (tasksPending() > 0) await this.settleTasks();
				this.clock.replayStep(now, 0);
				// The settle frame draws what the recording's last frame prepared, such as a
				// light's copied picture. It is no frame of the session, so the sketch's code does
				// not run again and the replay gives the recording's frames, no more.
				frame = this.frame(false);
			}
		} catch (error) {
			if (error instanceof EngineError && error.code === 'E1435') throw error;
			throw new EngineError(
				'E1408',
				`the replay stopped at ${Number(now.toFixed(3))} seconds, in frame ${this.context.time.frame}: ${messageOf(error)}`,
			);
		} finally {
			this.replaying = false;
			this.time.drawn = true;
		}
		this.replayResult = {
			frames,
			seconds: now,
			sketch: program.sketch,
			stopped: program.stopped,
		};
		this.publishHeld(held, first, frame, 'replay', () => this.clock.replayStep(now, 0));
	}

	/** Writes one recorded input record into the ring for the frame that reads it. */
	private writeRecordedEvent(
		program: ReplayProgram,
		event: number,
		keyIndex: readonly number[],
	): void {
		const at = event * program.stride;
		const type = program.events[at] as number;
		const code = program.events[at + 1] as number;
		writeInputEvent(
			this.sketch.control,
			type as InputEventType,
			program.events[at + 5] as number,
			program.events[at + 6] as number,
			type === EVENT_KEY_DOWN || type === EVENT_KEY_UP ? (keyIndex[code] as number) : code,
			program.events[at + 3] as number,
			program.events[at + 4] as number,
			program.events[at + 2] as number,
			nextFrame(this.recorded.frame),
		);
	}

	/** What a replay gave, once its frames ran. */
	get replayOutcome(): ReplayResult | undefined {
		return this.replayResult;
	}

	/** The recording of this session so far, or undefined when the page records nothing. */
	async saveRecording(): Promise<Uint8Array | undefined> {
		if (this.recorder === undefined) return undefined;
		return this.recorder.encode({
			fixedRate: Math.round(1 / this.fixed.step),
			sketch: this.sketch.sketchUrl,
			data: this.dataText,
		});
	}

	/** The dump steps that fall at the frame that is about to run, which read it after it ran. */
	private readonly scriptDumps: Extract<HoldScriptStep, { verb: 'dump' }>[] = [];

	/** What a timed script's steps gave, once hold mode has performed them. */
	get holdScriptResult(): HoldScriptResult | undefined {
		return this.scriptResult;
	}

	/**
	 * Performs one step of a timed script that lands before a frame: writes the input event that the
	 * next frame reads, or writes a property at once. A step that fails leaves a problem and the rest
	 * of the script goes on.
	 */
	private performScriptStep(
		step: HoldScriptStep,
		keys: ReadonlyMap<string, number>,
		problems: HoldScriptProblem[],
	): void {
		const text = scriptStepText(step);
		try {
			if (step.verb === 'key') {
				const key = keys.get(step.code);
				if (key === undefined)
					problems.push({
						at: step.at,
						step: text,
						error: `the engine reads no key named "${step.code}". Name a key by its code on a standard keyboard, such as KeyA, Space or ArrowLeft.`,
					});
				else writeKeyEvent(this.sketch.control, step.down, key, this.nextInputFrame());
				return;
			}
			if (step.verb === 'pointer') {
				writePointerEvent(this.sketch.control, step, this.input.pointer, this.nextInputFrame());
				return;
			}
			if (step.verb === 'set') {
				const target = this.scriptTarget(step, problems);
				if (target !== undefined) this.context.scene.setScriptPath(target, step.path, step.value);
			}
		} catch (error) {
			problems.push({ at: step.at, step: text, error: messageOf(error) });
		}
	}

	/** Records what a dump step reads, or the problem that stopped it. */
	private dumpScriptStep(
		step: Extract<HoldScriptStep, { verb: 'dump' }>,
		dumps: HoldDump[],
		problems: HoldScriptProblem[],
	): void {
		const target = this.scriptTarget(step, problems);
		if (target === undefined) return;
		const { scene } = this.context;
		try {
			if (step.path !== undefined) {
				dumps.push({
					at: step.at,
					target: step.target,
					path: step.path,
					value: scene.readScriptPath(target, step.path),
				});
				return;
			}
			const visible = scene.readScriptPath(target, 'visible');
			dumps.push({
				at: step.at,
				target: step.target,
				value: {
					name: target.name,
					kind: target instanceof Camera ? 'camera' : target instanceof Light ? 'light' : 'object',
					position: scene.readScriptPath(target, 'position'),
					rotation: scene.readScriptPath(target, 'rotation'),
					scale: scene.readScriptPath(target, 'scale'),
					visible: visible[0] === 1,
				},
			});
		} catch (error) {
			problems.push({ at: step.at, step: scriptStepText(step), error: messageOf(error) });
		}
	}

	/**
	 * The object that a script step names: an object by name, or the scene's active camera. A name
	 * that finds nothing leaves a problem that says so, with the names that are close.
	 */
	private scriptTarget(
		step: Extract<HoldScriptStep, { verb: 'set' | 'dump' }>,
		problems: HoldScriptProblem[],
	): Object3D | undefined {
		const { scene } = this.context;
		const found = step.target === '#camera' ? scene.activeCamera : scene.find(step.target);
		if (found !== undefined) return found;
		const near = scene.nearNames(step.target.replace(/^#/, ''));
		const where =
			step.target === '#camera'
				? 'the scene has no active camera'
				: `the scene has no object named "${step.target}"`;
		const hint =
			near.length > 0
				? ` Names that are close: ${near.map((name) => `"${name}"`).join(', ')}.`
				: ' The scene has no named objects.';
		problems.push({ at: step.at, step: scriptStepText(step), error: `${where}.${hint}` });
		return undefined;
	}

	/** The number of the frame that the next input event reaches. */
	private nextInputFrame(): number {
		return nextFrame(this.recorded.frame);
	}

	/**
	 * Updates the world transforms of the objects that moved: every one, or with `late`, only those
	 * that moved since the last update, and the objects below them. Development builds first report
	 * static objects whose transform changed without a setter, because the update clears the marks
	 * that setters leave.
	 */
	private updateTransforms(late: boolean): void {
		if (DEV) {
			const unmarked = this.context.scene.unmarkedWrites?.check();
			if (unmarked) this.report(unmarked);
		}
		const { glue } = this.sketch;
		if (late) glue.updateLateTransforms();
		else glue.updateTransforms();
		this.core.refresh();
		this.endPhase(Phase.Transforms);
	}

	/**
	 * The animation step, once the scene has animated or morphed objects: advances their clips by
	 * `stepUs` whole microseconds, poses them on the job workers, and moves the bounds of skinned
	 * and morphed objects, which marks them. It runs before the transform update and its check of
	 * static objects. It counts as transform time, with the transform update that follows it. The
	 * events it collects reach the sketch's handlers at the start of the next frame's update.
	 */
	private animate(stepUs: number): void {
		const { scene } = this.context;
		const properties = scene.properties;
		if (scene.animations === undefined && !scene.morphed && properties === undefined) return;
		try {
			// The property tracks follow the clips' times and weights, so they sample after the
			// job workers advanced them.
			if (scene.animations !== undefined || scene.morphed) {
				const step = this.sketch.glue.updateAnimations(stepUs);
				this.core.check(step, 'the animation step', undefined, true);
			}
			// The sketch's own step, which hold mode also gives, so a held frame shows each track
			// at the held time.
			properties?.step(this.clock.dt);
		} catch (error) {
			this.report(error);
		}
	}

	/** Reports an error from a sketch's handler, as `report` does. */
	private readonly reportError = (error: unknown): void => this.report(error);

	/**
	 * Runs one frame at the clock's time and step, and returns its number. Without `play`, the
	 * frame reads no input and runs none of the sketch's code: only the core's steps.
	 */
	private frame(play = true): number {
		const start = performance.now();
		const { time, callbacks } = this;
		const { glue } = this.sketch;
		const { slots } = this.sketch.control;
		const dt = this.clock.dt;
		time.now = this.clock.now;
		time.dt = dt;
		const frame = nextFrame(this.recorded.frame);
		this.recorded.frame = frame;
		if (play) time.frame++;
		if (play && this.sightFrame === 0 && this.sightHeld && this.setUp) this.sightFrame = frame;
		this.record.begin(frame);
		this.updateFailed = false;
		this.frameOpen = true;
		this.timingPhases = this.holding || this.record.measuring;
		this.phaseStart[0] = start;
		this.lastPhase = undefined;
		this.readViewport();
		// Read once for the whole frame: a device that arrives later takes the next frame, which then
		// starts at the level that the thread that draws wrote for it.
		const epoch = Atomics.load(slots, Slot.GpuEpoch);
		if (epoch !== this.levelEpoch) {
			this.levelEpoch = epoch;
			const level = Atomics.load(slots, Slot.LossLevel);
			if (level !== 0) this.lowerAfterLoss(level);
		}
		// The governor judges the frames so far before the sketch's update, which then sees the
		// render scale of this frame, and whose change handlers hear of a shadow step.
		// A check keeps it from judging. Turned off, as a calibration has it, it only forgets its
		// frames, so it starts anew afterwards.
		if (play && this.governorLoop && (!this.checking || !this.governor.on)) {
			this.governorLoop.now[0] = start;
			this.governorLoop.frame(this.resumed);
			this.resumed = false;
			if (
				this.governor.stepChanges !== this.stepChanges ||
				this.governor.tierChanges !== this.tierChanges
			)
				this.applyGovernedSteps();
			const { settledScale } = this.governor;
			if (settledScale !== this.settledScale) {
				this.settledScale = settledScale;
				if (settledScale > 0) this.tellOfPlay({ settledScale });
			}
		}
		// Handlers that hear of a restart may create objects with new pipelines, so their frame
		// waits for them.
		let restart = false;
		// The sketch's part of the frame: the input the page wrote and its pointer events on
		// objects, preference changes, the fixed steps and the update. It stays in this function: a
		// call that passed the step on would allocate a number for it in every frame.
		if (play) {
			this.recorder?.beginFrame(dt);
			if (!this.holdsFrames) {
				this.input.beginFrame(frame, (frame - time.frame) | 0);
				this.context.scene.dispatchPointerEvents(this.reportError);
				const reducedMotion = Atomics.load(slots, Slot.ReducedMotion);
				if (reducedMotion !== this.reducedMotion) {
					this.reducedMotion = reducedMotion;
					this.notify(this.preferenceHandlers, undefined);
				}
			} else if (this.replaying || (this.holding && this.holdScript !== undefined)) {
				// A hold that performs a timed script, or a replay, reads the events that were written
				// for the frame, so a frame driven by input stays the same on every run.
				this.input.beginFrame(frame, 0);
				this.context.scene.dispatchPointerEvents(this.reportError);
			}
			const change = this.quality.takeChange();
			if (change !== 0) {
				// A handler may also change what an object draws with as the tier begins or ends,
				// such as the shadows on a plant, so that frame waits too.
				if (change === RESTART_CHANGE || this.tierMoved) restart = true;
				this.tierMoved = false;
				this.notify(this.quality.handlers, this.quality);
			}
			this.followBudgets();
			// The clips' events of the frame before, so the sketch's update sees them.
			this.context.scene.animations?.dispatch(this.reportError);
			const tablesFailure = this.context.scene.takeAreaTablesFailure();
			if (tablesFailure) this.report(tablesFailure);
			const imageFailure = this.context.scene.takeImageFailure();
			if (imageFailure) this.report(imageFailure);
			// Steps that fall due count even when the sketch has no fixed update, so none pile up.
			const steps = this.fixed.stepsAt(time.now);
			if (callbacks.onFixedUpdate) {
				for (let k = 0; k < steps; k++) {
					try {
						callbacks.onFixedUpdate(this.fixed.step);
					} catch (error) {
						this.report(error);
					}
				}
			}
			try {
				callbacks.onUpdate?.(dt);
			} catch (error) {
				this.report(error);
			}
		}
		this.endPhase(Phase.Update);
		// Job workers woken now start while the engine applies the frame's commands; woken before
		// the sketch's update, they would spin through it and sleep again.
		glue.prepareJobs();
		// Each feature draw answers whether its feature is ready before the frame takes its room.
		this.context.scene.pollReadiness();
		// Whole milliseconds and microseconds cross into the core without a number object each.
		const timeMs = Math.round(time.now * 1000);
		const stepUs = Math.round(dt * 1_000_000);
		if (glue.beginFrame(frame, timeMs, stepUs, true) !== 0)
			this.report(coreFailure(glue, QUEUED_CHANGE));
		this.core.refresh();
		this.endPhase(Phase.Commands);
		this.animate(play ? stepUs : 0);
		this.updateTransforms(false);
		if (play && callbacks.onLateUpdate) {
			try {
				callbacks.onLateUpdate(dt);
			} catch (error) {
				this.report(error);
			}
			this.endPhase(Phase.Update);
			this.updateTransforms(true);
		}
		if (this.followEffects()) restart = true;
		if (
			this.governor.stepChanges !== this.stepChanges ||
			this.governor.tierChanges !== this.tierChanges
		)
			this.applyGovernedSteps();
		// Development builds first report static batch rows written without markDirty, because the
		// batch update clears the marks.
		if (DEV) {
			const unmarked = this.context.scene.unmarkedRows?.check();
			if (unmarked) this.report(unmarked);
		}
		// The lighting check reads the scene as the frame's update left it, once the setup has built
		// it. A frame with no change compares a count and the length of a list.
		if (this.setUp) {
			const lighting = this.context.scene.checkLighting();
			if (lighting) this.report(lighting);
		}
		glue.updateBatches(frame);
		if (!this.cellsWarned && glue.cellsRefused() !== 0) {
			this.cellsWarned = true;
			console.warn(cellTableWarning());
		}
		this.endPhase(Phase.Batches);
		const width = Math.max(1, Atomics.load(slots, Slot.CanvasWidth));
		const height = Math.max(1, Atomics.load(slots, Slot.CanvasHeight));
		this.syncGpu(epoch);
		// The texture memory budget dropped levels or asks for some again: the loads again start
		// now, and the quality change handlers hear of it in the next frame.
		if (this.textures.pollBudget()) this.quality.governed();
		// So did the geometry memory limit with levels of detail, as this frame began.
		if (this.limits.poll()) this.quality.governed();
		if (DEV) this.limits.check(this.textures, this.context.geometry);
		this.textures.pollProgress();
		this.checkResidency();
		this.checkFirstSight();
		this.checkSettled();
		const builtFrame = this.takeBuilt(slots, glue);
		const probe = this.takeProbe(builtFrame);
		const loadsOnly = probe || this.loadsOnlyFrame(play);
		this.paceUploads(play);
		// Read after the newest built frame: a frame that the thread that draws names as built
		// without a pipeline that it holds comes after the stall that holds it.
		const buildsAhead = (probe ? 1 : 0) | (this.aheadStalled() ? 2 : 0);
		if (buildsAhead !== this.buildsAhead) {
			this.buildsAhead = buildsAhead;
			glue.setBuildsAhead(probe, buildsAhead >= 2);
		}
		// The first frame that records after a restart, whether the sketch asked for it between
		// frames or in this frame's own code, has the new settings, and so do the frames after it.
		if (this.quality.takeRestart()) restart = true;
		if (this.restartHold !== 0 && frameReached(builtFrame, this.restartHold)) this.restartHold = 0;
		if (restart && this.holdsPipelines) this.restartHold = frame;
		// A frame after a restart counts every pipeline as built, and so does a held frame that may
		// measure the bounce light, as the held frames recorded before the thread that draws reports
		// one do: that thread draws such a frame only once no pipeline builds, so every run records
		// and draws the same frames, whenever that thread gets to them. The joined effects of a
		// restart's frames keep the real state: their build fails when a file that joins them never
		// arrives, and a frame that counted such a join as built would lose its effects.
		const built =
			this.restartHold !== 0 ||
			((this.holding || this.replaying) && this.time.drawn && this.bounce?.heldMeasures)
				? 0
				: builtFrame;
		const joinsBuilt = this.restartHold !== 0 ? builtFrame : built;
		for (let place = Slot.JoinFailed0; place <= Slot.JoinFailed7; place++) {
			const joinFailed = Atomics.exchange(slots, place, 0);
			if (joinFailed !== 0) this.post.dropJoin(joinFailed);
		}
		if (!this.upscale) this.startUpscale(slots, glue);
		const scale = this.renderScale();
		const times = this.frameTimes;
		if (times) while (times.step()) glue.gpuFrameTime(times.frame, times.busyUs);
		const stillEnabled = Atomics.load(slots, Slot.StillOff) === 0;
		if (stillEnabled !== this.stillEnabled) {
			this.stillEnabled = stillEnabled;
			glue.setStillEnabled(stillEnabled);
		}
		const replaced = Atomics.load(slots, Slot.PipelinesReplaced);
		if (replaced !== this.replacedPipelines) {
			this.replacedPipelines = replaced;
			glue.pipelinesReplaced();
		}
		if (DEV && !this.cloudReference && Atomics.load(slots, Slot.CloudReference) !== 0) {
			this.cloudReference = true;
			glue.setCloudReference(true);
		}
		this.frameOutOfMemory = false;
		this.frameStopped = 0;
		const culled = glue.cullFrame(frame, width, height, scale, built, loadsOnly ? 0 : 1) === 0;
		if (!culled) this.reportFrameFailure(glue);
		this.endPhase(Phase.Cull);
		if (DEV && this.debugDraw) {
			this.core.refresh();
			try {
				this.debugDraw.flush(width, height, play);
			} catch (error) {
				this.report(error);
			}
		}
		const recorded =
			glue.recordFrame(frame, width, height, scale, built, joinsBuilt, loadsOnly ? 0 : 1) === 0;
		// The frame after a frame that builds ahead records with the settings that run.
		if (probe) {
			const last = this.ahead?.recorded(frame);
			this.applyFrameSettings(this.quality.settings, this.quality.preset);
			// The add-on features take the preset that runs again once no frame builds ahead.
			if (last) this.quality.buildAhead(undefined);
		}
		if (!recorded) this.reportFrameFailure(glue);
		else {
			if (culled) this.frameRecorded();
			this.noteUploads(frame);
		}
		this.checkUploadStall(this.time.now, this.textures.pendingUploads, recorded);
		if (this.sketch.twoStepProbe) this.reportTwoStep();
		this.publishQuality(scale);
		// Input names frames in the engine's count, so each frame of the setup and of the preset
		// check keeps its own camera: a click can come while any of them is on screen.
		this.context.scene.keepFrameCamera(frame, width, height);
		// Every frame places the labels, as the thread that draws presents each one.
		try {
			this.ui.project(frame, width, height);
		} catch (error) {
			this.report(error);
		}
		this.record.count(Counter.Rebuilds, glue.drawTablesRebuilt() ? 1 : 0);
		this.publishMaterials(glue);
		this.record.count(Counter.VisibleEntries, glue.visibleEntries(frame));
		this.record.count(Counter.OccludedEntries, glue.occludedEntries(frame));
		// The path that the frame's cluster trees took, for a page that reports which one a held
		// frame drew: the ranges the walk chose, or none where the device draws whole levels.
		const ranges = glue.patchRanges(frame);
		Atomics.store(slots, Slot.ClusterPatches, ranges === CORE_NOT_COUNTED ? -1 : ranges);
		Atomics.store(slots, Slot.ClusterPatchFrame, frame);
		// A frame whose update threw still presents, so its record marks it: the figure that counts
		// completed updates leaves it out.
		this.record.count(Counter.UpdateErrors, this.updateFailed ? 1 : 0);
		// The memory figures change slowly, so a few times a window is enough for the frame figures.
		// They start with the first frame that samples, so the figures never show 0 for memory the
		// engine holds, nor the memory of the last time a reader sampled. A measurement reads them
		// once, at its end, so while one runs every frame publishes them.
		if (this.record.measuring) {
			if (this.memoryWait === 0 || this.record.measurement) {
				this.publishMemory();
				this.memoryWait = MEMORY_EVERY;
			}
			this.memoryWait--;
		} else this.memoryWait = 0;
		Atomics.store(slots, Slot.FrameBuilt0 + (frame & 1), built);
		Atomics.store(slots, Slot.FrameStopped, recorded ? 0 : this.frameStopped);
		this.placeList(frame, epoch, loadsOnly, probe);
		// A new debug view's shaders load and build with its first frame, and the picture before it
		// stays on screen until they are there. A frame after a restart holds until the pipelines
		// that it draws with are built; a frame that builds ahead draws nothing, so its hold waits
		// at the next frame that draws.
		const viewed = DEV && this.debugDraw?.takeViewChange() === true;
		if (this.restartHold !== 0 || viewed) Atomics.store(slots, Slot.PipelineHold, frame);
		this.core.refresh();
		this.endPhase(Phase.Record);
		this.frameOpen = false;
		this.record.commit(performance.now() - start);
		// Only the job workers asked for so far have records, so the figures count the ones that run.
		const asked = this.sketch.wantJobs(0);
		for (let k = 0; k < asked; k++) {
			const jobRecord = this.jobRecords[k] as FrameRecorder;
			jobRecord.begin(frame);
			jobRecord.commitMicros(glue.takeJobBusyUs(k));
		}
		this.growJobs(glue, asked);
		// A pick whose read landed answers now, before the next frame's update, and so does a read
		// of a compute pass's region.
		this.context.scene.pollPicks(this.sketch.control.slots);
		this.render.pollReads(this.sketch.control.slots);
		return frame;
	}

	/**
	 * Tells the core which images and frames the thread that draws has taken, and starts its GPU
	 * objects again after a loss. The frame reads `epoch` first, and the counts before a GPU reset,
	 * which needs them. The count then covers every frame that an old device replayed, as the thread
	 * that draws skips the old device's frames that it takes later, with their releases of images.
	 */
	private syncGpu(epoch: number): void {
		const { glue } = this.sketch;
		const { slots } = this.sketch.control;
		glue.syncTextures(
			Atomics.load(slots, Slot.ImagesArrived),
			Atomics.load(slots, Slot.FramesTaken),
		);
		if (epoch === this.gpuEpoch) return;
		// A new GPU device has none of the old one's objects: this frame creates them all again.
		if (glue.resetGpu() !== 0) this.report(coreFailure(glue, 'the GPU reset'));
		this.context.textures.remakeLost(this.reportRemake);
		this.gpuEpoch = epoch;
		this.builtBefore = 0;
	}

	/**
	 * Gives the thread that draws the place of a frame's list, the GPU device and plan it was
	 * recorded for, and what kind of frame it is: `loadsOnly` for one that draws nothing, and
	 * `probe` for one of those that builds another preset ahead. A frame whose list needs more room than any before
	 * moves the list.
	 */
	private placeList(frame: number, epoch: number, loadsOnly: boolean, probe = false): void {
		const { glue } = this.sketch;
		const { slots } = this.sketch.control;
		const parity = frame & 1;
		Atomics.store(slots, Slot.DrawListAddress0 + parity, glue.drawListAddress(parity));
		Atomics.store(slots, Slot.DrawListWords0 + parity, glue.drawListWords(frame));
		Atomics.store(slots, Slot.DrawListFrame0 + parity, frame);
		// A load-only frame runs the frame's uploads and creates, so a still view must not rest it.
		Atomics.store(slots, Slot.FrameRest0 + parity, loadsOnly ? 0 : glue.frameRests() ? 1 : 0);
		Atomics.store(slots, Slot.LoadFrame0 + parity, loadsOnly ? frame : 0);
		Atomics.store(slots, Slot.BuildAheadFrame0 + parity, probe ? frame : 0);
		const aheadOf = probe ? this.ahead?.probePreset : undefined;
		const preset = aheadOf ? presetIndex(aheadOf) : -1;
		Atomics.store(slots, Slot.BuildAheadPreset0 + parity, preset);
		Atomics.store(slots, Slot.FrameEpoch0 + parity, epoch);
		// The frame may have made the plan's targets again, which leaves the other parity's list
		// naming textures that the new plan replaced.
		const planEpoch = glue.planEpoch();
		Atomics.store(slots, Slot.PlanEpoch, planEpoch);
		Atomics.store(slots, Slot.FramePlan0 + parity, planEpoch);
	}
}

/** A step of a timed script as a person writes it, for a message about the step. */
function scriptStepText(step: HoldScriptStep): string {
	switch (step.verb) {
		case 'key':
			return `key ${step.code} ${step.down ? 'down' : 'up'}`;
		case 'pointer':
			return `pointer ${step.action}`;
		case 'set':
			return `set "${step.target}".${step.path}`;
		case 'dump':
			return step.path === undefined
				? `dump "${step.target}"`
				: `dump "${step.target}".${step.path}`;
	}
}

/** Writes a key's press or release for the frame that reads it. */
function writeKeyEvent(control: ControlViews, down: boolean, key: number, frame: number): void {
	writeInputEvent(control, down ? EVENT_KEY_DOWN : EVENT_KEY_UP, 0, 0, key, 0, 0, 0, frame);
}

/** Writes a pointer's step for the frame that reads it. The script's pointer is the main pointer. */
function writePointerEvent(
	control: ControlViews,
	step: Extract<HoldScriptStep, { verb: 'pointer' }>,
	pointer: { x: number; y: number; buttons: number },
	frame: number,
): void {
	// A press or a release without a place keeps the pointer where it is. A move or a wheel
	// scroll carries its own numbers.
	const x = step.x ?? pointer.x;
	const y = step.y ?? pointer.y;
	switch (step.action) {
		case 'move':
			writeInputEvent(
				control,
				EVENT_POINTER_MOVE,
				x,
				y,
				0,
				MAIN_POINTER,
				pointer.buttons,
				FLAG_PRIMARY,
				frame,
			);
			return;
		case 'down':
			writeInputEvent(
				control,
				EVENT_POINTER_DOWN,
				x,
				y,
				0,
				MAIN_POINTER,
				pointer.buttons | MAIN_BUTTON,
				FLAG_PRIMARY,
				frame,
			);
			return;
		case 'up':
			writeInputEvent(
				control,
				EVENT_POINTER_UP,
				x,
				y,
				0,
				MAIN_POINTER,
				pointer.buttons & ~MAIN_BUTTON,
				FLAG_PRIMARY,
				frame,
			);
			return;
		case 'wheel':
			writeInputEvent(control, EVENT_WHEEL, x, y, 0, 0, 0, 0, frame);
			return;
	}
}
