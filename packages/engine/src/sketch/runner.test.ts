import { describe, expect, it, spyOn } from 'bun:test';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { EngineError } from '../errors/engine-error';
import { EngineErrorWithFix } from '../errors/engine-error-core';
import { messageOf } from '../errors/message';
import * as C from '../generated/core';
import { FORMAT_CANVAS, FORMAT_RGBA16_FLOAT } from '../generated/gpu';
import { JoinedBuilds } from '../gpu/effect-join';
import { GpuMemory } from '../gpu/memory';
import type { EngineCapabilities } from '../page/engine';
import { limitStats } from '../page/frame-stats';
import type { HoldScript } from '../page/hold';
import type { CoreDevice, SceneOutput } from '../page/limits';
import {
	MEASURE_GAP_MS,
	MEASURED_FRAMES,
	RESETTLE_MS,
	SETTLE_FRAMES,
} from '../quality/bounce-verdict';
import type {
	CalibrationTimes,
	KnownSwitches,
	PresetCheck,
	PresetCheckRound,
	RoomReading,
} from '../quality/check';
import type { HeadroomWatch } from '../quality/headroom';
import {
	LIMIT_SETTINGS,
	LOWEST_TIER_SCALE,
	lowestTierSettings,
	presetSettings,
} from '../quality/presets';
import { WINDOW_MS } from '../quality/target';
import { runRenderLoop } from '../render/loop';
import { FrameReplay } from '../render/scene-renderer';
import type { CacheStore } from '../scene/derived-cache';
import { callValueArguments } from '../scene/fake-call-values';
import { MATERIAL_PART_DIFFUSE } from '../scene/material-parts';
import type { CoreMemory } from '../scene/memory';
import { Post } from '../scene/post';
import { boundsOf, Prefab } from '../scene/prefab';
import { Render } from '../scene/render';
import { Material, type MeshGeometry } from '../scene/resources';
import type { ShaderPreloads } from '../scene/shader-preloads';
import {
	controlViews,
	createControlBuffer,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	frameAfter,
	frameLoadsOnly,
	frameReached,
	nextFrame,
	Slot,
	writeInputEvent,
} from '../shared/control';
import type { CoreGlue } from '../shared/core';
import { onEngineStop } from '../shared/helper-workers';
import type { DebugShaderLoader } from '../shared/images';
import {
	createMetricsBuffer,
	FrameRecorder,
	MemoryFigure,
	MetricsReader,
	memoryFigures,
	PHASE_NAMES,
	Role,
	sampleFrames,
} from '../shared/metrics';
import { RAISE_LIMITS_MESSAGE } from '../shared/raise-limits';
import { decodeRecording, type ReplayProgram } from '../shared/recording';
import {
	clearJobTasks,
	type JobTaskHost,
	jobAsker,
	jobTasks,
	setJobTasks,
	taskTakers,
} from '../shared/task-host';
import { taskEnded, taskStarted } from '../shared/task-pending';
import { RESIDENT_WAIT } from '../shared/texture-progress';
import type { Tier } from '../shared/tier';
import { UPSCALE_FINER, UPSCALE_PLAIN, UPSCALE_SMALL } from '../shared/upscale-word';
import { checkAddonVersion, onAddonChecked, VERSION } from '../shared/version';
import type { AheadHost } from './builds-ahead';
import * as aheadModule from './builds-ahead';
import * as calibrationModule from './calibration';
import {
	defineSketch,
	type ResidentOptions,
	type SketchContext,
	type SketchOptions,
} from './define-sketch';
import { INPUT_OFF_NOTES } from './input-off';
import { JOB_TIMED_WORK } from './job-growth';
import { type CheckHost, PlayReading } from './preset-check';
import type { QualityStart, QualityUpdate, SketchQuality } from './quality';
import {
	FIRST_SIGHT_LIMIT_MS,
	FRAMES_TO_RECOVER,
	type ListedFiles,
	runPipelined,
	type SketchCore,
	SketchRunner,
	startListedFiles,
} from './runner';
import { UPLOAD_STALL_SECONDS } from './upload-stall';

/** The core's frame steps, which the tests follow among the sketch's callbacks. */
const FRAME_STEPS = new Set([
	'beginFrame',
	'updateTransforms',
	'updateLateTransforms',
	'updateBatches',
	'cullFrame',
	'recordFrame',
]);

const CAPABILITIES: EngineCapabilities = {
	tier: 'webgl2',
	sceneColorRounding: null,
	threaded: false,
	features: ['WEBGL_multi_draw'],
	limits: {},
	hdr: true,
	hdrDisplay: false,
	maxInstances: 2_097_152,
	maxMaterials: 1024,
	maxCanvasSize: 4096,
	depth: 'reversed',
	directDraws: false,
	drawPath: 'webgl2',
	vertexTextures: true,
};

/** Scene slots of the fake core, and records of its command ring. */
const CAPACITY = 15;
const RING = 64;
/** The fake core's first ring block, past room for every scene field. */
const RING_BLOCK = 16;

/** Where the fake core keeps the debug line arrays, past every scene and ring block. */
const LINES_AT = 4096 * 32;

/** The GPU bytes of every mesh, as the fake core reports them. */
const MESH_BYTES = 4096;

/** The calls whose arguments the fake core keeps. */
const KEPT_ARGUMENTS = new Set([
	'recordFrame',
	'setRenderScaling',
	'setTaa',
	'setDepthPrepass',
	'setShadowQuality',
	'setLevelQuality',
	'setLightDefault',
	'setMorphTargets',
	'setCanvasOutput',
	'drawDebugLines',
	'setKeepSkyTiers',
	'setBuildsAhead',
	'setBounceRays',
	'setContactSteps',
	'pipelinesReplaced',
]);

/** How the log shows a change of one of the core's texture settings. */
const textureOption = (option: number, value: number) => `setTextureOption ${option} ${value}`;

/**
 * A core that keeps the scene arrays and the command ring in memory, hands out slots, and logs each
 * frame step it takes and each texture setting it gets. It reports `MESH_BYTES` of meshes. It
 * keeps the arguments of some calls in `calls`. Its transform updates clear the dirty bits, as the
 * core's do. With `grows`, each frame step grows the memory, which detaches the views of a memory
 * that is not shared, as the single-threaded build's is. `cellsRefused` gives the core's count of
 * refused grid cells. `answers` replaces the answers of some calls. Its other calls do nothing.
 */
function fakeGlue(
	log: string[],
	memory: WebAssembly.Memory,
	calls: unknown[][] = [],
	grows = false,
	cellsRefused = () => 0,
	handed: { handedMs: number; work?: number; timing?: boolean[] } = { handedMs: 0 },
	readsLastFrame = () => 0,
	answers: GlueAnswers = {},
): CoreGlue {
	// Each scene field, then each ring field, in its own 4 KB block.
	const block = (index: number) => 4096 * (index + 1);
	let slots = 0;
	let linePoints = 0;
	const kept: Partial<Record<keyof CoreGlue, (field: number) => number>> = {
		sceneCapacity: () => CAPACITY,
		sceneArrays: block,
		commandRing: (field) => (field === C.RING_FIELD_CAPACITY ? RING : block(RING_BLOCK + field)),
		reserveObject: () => ++slots,
		// The debug line arrays: each point's three positions, then each point's color.
		reserveDebugLines: (points) => {
			linePoints = points;
			const short = LINES_AT + points * 28 - memory.buffer.byteLength;
			if (short > 0) memory.grow(Math.ceil(short / 65536));
			return 0;
		},
		debugLineArrays: (field) =>
			field === C.DEBUG_LINE_FIELD_POSITIONS ? LINES_AT : LINES_AT + linePoints * 24,
		// The first block holds no field, so the call values take its start.
		callValues: () => 0,
		cellsRefused,
		readsLastFrame,
		meshMemoryBytes: () => MESH_BYTES,
		takeHandedWork: () => handed.work ?? JOB_TIMED_WORK,
		takeHandedUs: () => (handed.timing?.at(-1) ? Math.round(handed.handedMs * 1000) : 0),
		// The fake takes numbers, so the flag arrives as one.
		timeHandedLoops: (on) => handed.timing?.push(Boolean(on)) ?? 0,
		// Every mesh draws with its material.
		pairLight: () => C.PAIR_LIGHT_DRAWN,
		...answers,
	};
	const clearDirty = () =>
		new Uint32Array(
			memory.buffer,
			block(C.SCENE_FIELD_DIRTY_WORDS),
			Math.ceil((CAPACITY + 1) / 32),
		).fill(0);
	return new Proxy({} as CoreGlue, {
		get: (_, name: string) =>
			kept[name as keyof CoreGlue] ??
			((...args: number[]) => {
				if (KEPT_ARGUMENTS.has(name))
					calls.push([name, ...args, ...callValueArguments(name, memory, 0)]);
				if (FRAME_STEPS.has(name)) log.push(name);
				if (grows && FRAME_STEPS.has(name)) memory.grow(1);
				if (name === 'setTextureOption') log.push(textureOption(args[0] ?? -1, args[1] ?? -1));
				if (name === 'updateTransforms' || name === 'updateLateTransforms') clearDirty();
				return name === 'drawTablesRebuilt' ? false : 0;
			}),
	});
}

/**
 * A window of 30 frames recorded with every frame's parallel loops timed: the job workers asked for
 * so far, the most work that one of its frames handed out in the loops' base units, the mean
 * microseconds that a frame spent in its loops, and 1 when the window asked for more job workers.
 */
type RecordedWindow = [asked: number, work: number, us: number, asked: 0 | 1];

/**
 * The windows that the benchmark scenes and the examples recorded on a Mac with an Apple GPU, in
 * order, up to the window that asks for the most job workers: S1 to S6 at their own sizes, S1 at
 * the allocation check's size in CI's mode, the showcase apps that start with fewer job workers
 * than the most, and the skinned-character demos. A window that did not ask is followed by a
 * pause, which the recording leaves out.
 */
const RECORDED_WINDOWS: Record<string, RecordedWindow[]> = {
	'S1, 1,000 boxes, WebGPU': [
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
	],
	'S1, 1,000 boxes, WebGL2': [
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
	],
	'S1, WebGPU': [
		[0, 100032, 538, 1],
		[2, 100032, 202, 1],
		[4, 100032, 161, 0],
		[4, 100032, 136, 0],
		[4, 100032, 140, 0],
		[4, 100032, 156, 0],
		[4, 100032, 163, 0],
		[4, 100032, 179, 0],
		[4, 100032, 163, 0],
		[4, 100032, 160, 0],
	],
	'S1, WebGL2': [
		[0, 299132, 762, 1],
		[2, 299114, 284, 1],
		[4, 299101, 232, 1],
		[8, 299091, 206, 1],
	],
	'S1 with wind': [
		[2, 100032, 236, 1],
		[4, 100032, 170, 0],
		[4, 100032, 163, 0],
		[4, 100032, 164, 0],
		[4, 100032, 157, 0],
		[4, 100032, 176, 0],
		[4, 100032, 146, 0],
		[4, 100032, 150, 0],
		[4, 100032, 163, 0],
		[4, 100032, 170, 0],
	],
	'S1-cells, WebGPU': [
		[0, 100032, 9, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
	],
	'S1-cells, WebGL2': [
		[0, 100032, 8, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
	],
	'S3, WebGPU': [
		[0, 20812, 11, 0],
		[0, 780, 6, 0],
		[0, 780, 5, 0],
		[0, 780, 6, 0],
		[0, 780, 8, 0],
		[0, 780, 7, 0],
		[0, 780, 6, 0],
		[0, 780, 6, 0],
		[0, 780, 5, 0],
		[0, 780, 5, 0],
	],
	'S3, WebGL2': [
		[0, 20812, 8, 0],
		[0, 780, 7, 0],
		[0, 780, 7, 0],
		[0, 780, 5, 0],
		[0, 780, 14, 0],
		[0, 780, 6, 0],
		[0, 780, 13, 0],
		[0, 780, 8, 0],
		[0, 780, 7, 0],
		[0, 780, 10, 0],
	],
	'S4, WebGPU': [
		[2, 15657, 30, 0],
		[2, 15657, 19, 0],
		[2, 15657, 23, 0],
		[2, 15657, 22, 0],
		[2, 15657, 23, 0],
		[2, 15657, 24, 0],
		[2, 15657, 16, 0],
		[2, 15657, 22, 0],
		[2, 15657, 22, 0],
		[2, 15657, 23, 0],
	],
	'S4, WebGL2': [
		[2, 15657, 34, 0],
		[2, 15657, 23, 0],
		[2, 15657, 23, 0],
		[2, 15657, 25, 0],
		[2, 15657, 24, 0],
		[2, 15657, 24, 0],
		[2, 15657, 28, 0],
		[2, 15657, 18, 0],
		[2, 15657, 21, 0],
		[2, 15657, 28, 0],
	],
	'S5, WebGPU': [
		[2, 169512, 232, 1],
		[4, 169512, 199, 0],
		[4, 169512, 222, 1],
		[8, 169512, 250, 1],
	],
	'S5, WebGL2': [
		[2, 169512, 180, 0],
		[2, 169512, 165, 0],
		[2, 169512, 160, 0],
		[2, 169512, 221, 1],
		[4, 169512, 186, 0],
		[4, 169512, 184, 0],
		[4, 169512, 149, 0],
		[4, 169512, 144, 0],
	],
	'S6, WebGPU': [
		[4, 57267, 83, 0],
		[4, 57267, 48, 0],
		[4, 57267, 58, 0],
		[4, 57267, 52, 0],
		[4, 57267, 50, 0],
		[4, 57267, 58, 0],
		[4, 57267, 48, 0],
		[4, 57267, 51, 0],
		[4, 57267, 51, 0],
		[4, 57267, 57, 0],
	],
	'S6, WebGL2': [
		[4, 113737, 147, 0],
		[4, 114537, 127, 0],
		[4, 114537, 127, 0],
		[4, 114537, 124, 0],
		[4, 114537, 115, 0],
		[4, 114537, 119, 0],
		[4, 114537, 123, 0],
		[4, 114537, 119, 0],
		[4, 114537, 146, 0],
		[4, 114537, 129, 0],
	],
	'Creek, WebGPU': [[8, 383530, 2275, 1]],
	'Creek, WebGL2': [[8, 317798, 3039, 1]],
	'Skyway, WebGPU': [
		[2, 49811, 397, 1],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 13960, 30, 0],
		[4, 13960, 18, 0],
		[4, 13960, 16, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 13960, 29, 0],
		[4, 0, 0, 0],
		[4, 13960, 17, 0],
	],
	'Skyway, WebGL2': [
		[2, 43983, 391, 1],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 10948, 24, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 0, 0, 0],
		[4, 10948, 14, 0],
		[4, 0, 0, 0],
	],
	'Character, WebGPU': [
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
	],
	'Character, WebGL2': [
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
		[2, 0, 0, 0],
	],
	'Look-at, WebGPU': [
		[2, 2142, 30, 0],
		[2, 2142, 13, 0],
		[2, 2142, 14, 0],
		[2, 2142, 14, 0],
		[2, 2142, 12, 0],
		[2, 2142, 13, 0],
		[2, 2142, 14, 0],
		[2, 2142, 14, 0],
	],
	'Look-at, WebGL2': [
		[2, 2142, 29, 0],
		[2, 2142, 15, 0],
		[2, 2142, 15, 0],
		[2, 2142, 14, 0],
		[2, 2142, 14, 0],
		[2, 2142, 14, 0],
		[2, 2142, 15, 0],
		[2, 2142, 18, 0],
	],
	"S1 in CI's mode, WebGPU": [
		[0, 1088, 16, 0],
		[0, 1088, 137, 0],
		[0, 1088, 12, 0],
		[0, 1088, 12, 0],
		[0, 1088, 13, 0],
		[0, 1088, 12, 0],
		[0, 1088, 12, 0],
		[0, 1088, 14, 0],
		[0, 1088, 18, 0],
		[0, 1088, 16, 0],
	],
	"S1 in CI's mode, WebGL2": [
		[0, 1088, 14, 0],
		[0, 1088, 13, 0],
		[0, 1088, 13, 0],
		[0, 1088, 12, 0],
		[0, 1088, 14, 0],
		[0, 1088, 14, 0],
		[0, 1088, 13, 0],
		[0, 1088, 13, 0],
		[0, 1088, 20, 0],
		[0, 1088, 15, 0],
		[0, 1088, 14, 0],
		[0, 1088, 14, 0],
		[0, 1088, 12, 0],
		[0, 1088, 14, 0],
		[0, 1088, 16, 0],
	],
};

/** Calls of the test glue whose answers a test gives. */
type GlueAnswers = Partial<Record<keyof CoreGlue, (...operands: number[]) => number>>;

/**
 * The core's texture figures while `waiting()` textures wait to upload, in the residency groups
 * that `groups()` marks with bit `n` for group `n`: the first view's alone unless it says otherwise.
 */
function waitingTextures(
	waiting: () => number,
	groups: () => number = () => (waiting() > 0 ? 1 : 0),
	full: () => number = groups,
): (field: number) => number {
	return (field) => {
		if (field === C.TEXTURE_STAT_WAITING) return waiting();
		if (field === C.TEXTURE_STAT_WAITING_GROUPS) return groups();
		if (field === C.TEXTURE_STAT_WAITING_FULL_GROUPS) return full();
		return 0;
	};
}

/**
 * How the thread that draws behaves in a test: the intervals it records, in ms. With `replayMs`,
 * each frame's replay lasts that long after the frame is taken, and `overwritten` gets each frame
 * whose list the sketch recorded again during its replay. `refreshHz` is the refresh rate that
 * its meter reads before it takes a frame, and `loadedHz` the one it reads once it takes frames.
 */
interface FakeDrawing {
	presentedMs: number;
	completedMs: number;
	replayMs?: number;
	overwritten?: number[];
	refreshHz?: number;
	loadedHz?: number;
	/** How many of the next frames lose their GPU, which a new device then replaces. */
	losses?: number;
	/** The refresh rate that the meter reads once the thread takes a frame that draws nothing. */
	emptyHz?: number;
	/** The display's rate that the page's own frame callbacks read, once a frame. */
	pageHz?: number;
	/** Called with each preset that the page hears of, so a test can change the drawn rate. */
	onPreset?: (preset: string) => void;
	/** True while pipelines build behind the frames: the frames draw, and none counts as built. */
	building?: boolean;
	/** The CPU time of each frame's draw, in ms, 0 without it. */
	drawMs?: number;
	/** The time from each frame's submit until the GPU finished it, in ms, 0 without it. */
	gpuDelayMs?: number;
	/** The time that the GPU's timer gives each frame, in ms, while a reader wants every frame's. */
	gpuMs?: number;
	/** Takes each frame that the thread takes as one that builds presets ahead. */
	aheadFrames?: number[];
	/** Takes the index of the preset that each of those frames builds ahead. */
	aheadPresets?: number[];
	/** Takes the first frame taken while a reader wants the GPU timer on every frame, from 0. */
	timedFrom?: number;
}

/**
 * A stand-in for the thread that draws: each few ms it takes the newest published frame, reports
 * its pipelines built, and records a presented and a completed frame with the given intervals. As
 * the real thread does, it marks a frame taken before it replays the frame's list. Returns a
 * function that stops it.
 */
function drawFrames(
	control: ReturnType<typeof controlViews>,
	metrics: ArrayBufferLike,
	drawing: FakeDrawing,
): () => void {
	const { slots } = control;
	const render = new FrameRecorder(metrics, Role.Render);
	const completion = new FrameRecorder(metrics, Role.Completion);
	const gpuTimer = new FrameRecorder(metrics, Role.Gpu);
	if (drawing.refreshHz) render.setRefreshHz(drawing.refreshHz);
	let replaying = 0;
	let replayEnd = 0;
	const timer = setInterval(() => {
		if (replaying !== 0) {
			// The frame two after shares the list.
			if (frameReached(Atomics.load(slots, Slot.FramesPublished), nextFrame(nextFrame(replaying))))
				drawing.overwritten?.push(replaying);
			else if (performance.now() < replayEnd) return;
			replaying = 0;
		}
		const published = Atomics.load(slots, Slot.FramesPublished);
		if (!frameAfter(published, Atomics.load(slots, Slot.FramesTaken))) return;
		if (drawing.losses) {
			drawing.losses--;
			Atomics.store(slots, Slot.PipelinesBuilt, 0);
			Atomics.store(slots, Slot.FramePipelinesBuilt, 0);
			Atomics.add(slots, Slot.GpuEpoch, 1);
		}
		// A frame that was recorded for a device that is gone is taken, and reports nothing.
		const epoch = Atomics.load(slots, Slot.FrameEpoch0 + (published & 1));
		if (epoch === Atomics.load(slots, Slot.GpuEpoch) && !drawing.building) {
			Atomics.store(slots, Slot.PipelinesBuilt, published);
			Atomics.store(slots, Slot.FramePipelinesBuilt, published);
		}
		Atomics.store(slots, Slot.FramesTaken, published);
		if (slots.buffer instanceof SharedArrayBuffer) Atomics.notify(slots, Slot.FramesTaken);
		if (Atomics.load(slots, Slot.BuildAheadFrame0 + (published & 1)) === published) {
			drawing.aheadFrames?.push(published);
			drawing.aheadPresets?.push(Atomics.load(slots, Slot.BuildAheadPreset0 + (published & 1)));
		}
		if (drawing.timedFrom === 0 && gpuTimer.timesEveryFrame) drawing.timedFrom = published;
		if (drawing.loadedHz) render.setRefreshHz(drawing.loadedHz);
		if (drawing.emptyHz && Atomics.load(slots, Slot.LoadFrame0 + (published & 1)) === published)
			render.setRefreshHz(drawing.emptyHz);
		if (drawing.pageHz) {
			Atomics.store(slots, Slot.DisplayInterval, Math.round(1_000_000 / drawing.pageHz));
			Atomics.add(slots, Slot.DisplayReadings, 1);
		}
		if (drawing.replayMs) {
			replaying = published;
			replayEnd = performance.now() + drawing.replayMs;
		}
		for (const [recorder, ms, busy] of [
			[render, drawing.presentedMs, drawing.drawMs ?? 0],
			[completion, drawing.completedMs, drawing.gpuDelayMs ?? 0],
		] as const) {
			recorder.begin(published);
			recorder.interval(ms);
			recorder.commit(busy);
		}
		if (drawing.gpuMs !== undefined && gpuTimer.timesEveryFrame) {
			gpuTimer.begin(published);
			gpuTimer.commit(drawing.gpuMs);
		}
	}, 2);
	return () => clearInterval(timer);
}

/**
 * A mesh named Crate that the active camera draws, with a material that has a diffuse part alone.
 * The scene has no light, so the lighting rules find no light that reaches it.
 */
function darkMesh(scene: SketchContext['scene']) {
	const { core } = scene;
	scene.setActiveCamera(scene.createPerspectiveCamera());
	const mesh = {
		id: 1,
		radius: 1,
		center: [0, 0, 0],
		core,
		live: true,
		drawnWith() {},
	} as unknown as MeshGeometry;
	const material = {
		id: 1,
		core,
		live: true,
		name: 'Paint',
		shading: C.SHADING_LIT,
		// The material's light as the rules read it once: a diffuse part, as a colored dielectric's.
		lightingBits: MATERIAL_PART_DIFFUSE,
	} as unknown as Material;
	return scene.createMesh({ name: 'Crate', mesh, material });
}

/** The option that the page gives on a phone or a tablet, where the frame-budget governor runs. */
const GOVERNED = { governor: true };

/** The quality that the tests' page chose on a tablet: Medium, with no check. */
const MEDIUM: QualityStart = {
	preset: 'medium',
	settings: presetSettings('medium', GOVERNED),
	options: GOVERNED,
	highest: 'ultra',
};

/** The options of a page that asks for MSAA, which every preset below Ultra then draws with. */
const PAGE_MSAA = { ...GOVERNED, antialias: 'msaa' } as const;
/** Medium on such a page. Compatibility mode draws MSAA, on its 8-bit path, only there. */
const MEDIUM_MSAA: QualityStart = {
	...MEDIUM,
	settings: presetSettings('medium', PAGE_MSAA),
	options: PAGE_MSAA,
};

/**
 * The check's times in these tests: short enough to cover the same rules within a test's budget,
 * while the frames keep their recorded intervals.
 */
const TEST_CHECK_TIMING = {
	quietMs: 10,
	settleLimitMs: 1000,
	warmUpMs: 100,
	graceMs: 10,
	uploadWaitMs: 10,
	windowMs: 200,
};

/** The output of a device that draws HDR color with MSAA, from the start and for the effects. */
const output: SceneOutput = {
	sceneColor: FORMAT_RGBA16_FLOAT,
	sceneColorTruncates: false,
	antialias: C.ANTIALIAS_MSAA,
	effectsSceneColor: FORMAT_RGBA16_FLOAT,
	effectsSceneColorTruncates: false,
	effectsAntialias: C.ANTIALIAS_MSAA,
};

/** The outputs of a device whose MSAA output is `msaa`, where the other modes smooth at one sample. */
function outputsOf(msaa: SceneOutput): CoreDevice['outputs'] {
	const mode = (antialias: number) => ({ ...msaa, antialias, effectsAntialias: antialias });
	return { none: mode(C.ANTIALIAS_NONE), fxaa: mode(C.ANTIALIAS_FXAA), msaa };
}

/** The runner's governor, whose entry and exit the frames' judgement would otherwise take time to reach. */
const governorOf = (runner: SketchRunner) =>
	(
		runner as unknown as {
			governor: {
				readonly low: number;
				readonly lowest: boolean;
				readonly tiered: boolean;
				enterLowest(now: number): void;
				exitLowest(now: number): void;
			};
		}
	).governor;

/**
 * A runner of a sketch whose callbacks come from `callbacks`, with a log of what each frame ran.
 * `quality` replaces the page's quality start. With `drawing`, a stand-in for the thread that
 * draws takes the frames, and the engine runs, so waits for frames wait for that stand-in. With
 * `running`, the engine runs with no stand-in, as a page that started it and did not stop it.
 * `updates` takes the page's quality updates, which the result gives too. With
 * `grows`, each frame step grows the memory. `cellsRefused` gives the core's count of refused grid
 * cells. `control` gives the page's control block, which the test can write. `maxTargetFps` is the
 * highest target that the page allows. `device` replaces fields of the stand-in device. `answers`
 * replaces the answers of some of the core's calls. `capabilities` replaces the page's capabilities.
 * The log also shows the settings that the page got.
 */
async function start(
	callbacks: (context: SketchContext, log: string[]) => object,
	options?: SketchOptions,
	{
		quality = MEDIUM,
		capabilities = CAPABILITIES,
		drawing,
		grows = false,
		holdSeconds,
		holdScript,
		replay,
		record = false,
		keyCodes = [],
		shared = false,
		cellsRefused,
		readsLastFrame,
		control = controlViews(createControlBuffer(shared)),
		running = false,
		updates = [],
		maxTargetFps = 60,
		jobs = { most: 0, handedMs: 0, asked: [] },
		device,
		loadFrames,
		loadDebugShaders,
		answers,
		threads = [['sketch-worker', [Role.Sketch, Role.Render]]],
		hearAddons = onAddonChecked,
		listed,
		data,
		resident,
		groupResident,
		groupResidentFull,
		built,
		settled,
		workFailed,
		settledFailed,
		sketchError,
		frameStopped,
		stall,
		textureProgress,
		calibrating,
		heldMaterials,
	}: {
		/** The address of the file that lists the sketch's custom materials for a held first sight. */
		heldMaterials?: string;
		quality?: QualityStart;
		capabilities?: EngineCapabilities;
		drawing?: FakeDrawing;
		grows?: boolean;
		holdSeconds?: number;
		holdScript?: HoldScript;
		replay?: ReplayProgram;
		record?: boolean;
		keyCodes?: readonly string[];
		shared?: boolean;
		cellsRefused?: () => number;
		/** What the core answers to `readsLastFrame`: nonzero when a pass reads the frame before. */
		readsLastFrame?: () => number;
		control?: ReturnType<typeof controlViews>;
		/** True when the engine runs, as after the page started it, though no stand-in draws. */
		running?: boolean;
		/** Where the page's quality updates go, from the start on. */
		updates?: QualityUpdate[];
		maxTargetFps?: number;
		/**
		 * The most job workers, the parallel work each frame hands out in ms, and where the counts
		 * of job workers that the runner asks for go.
		 */
		jobs?: {
			most: number;
			handedMs: number;
			asked: number[];
			timing?: boolean[];
			/** The parallel work that each frame hands out, in the loops' base units. */
			work?: number;
			/** The job workers asked for before the first frame, as the loader's first task asks. */
			start?: number;
		};
		device?: Partial<CoreDevice>;
		/** The page's ?load-frames= switch, or undefined for the engine to keep load-only frames on. */
		loadFrames?: boolean;
		/** How the thread that draws loads the shaders of a debug view. */
		loadDebugShaders?: DebugShaderLoader;
		answers?: GlueAnswers;
		/** Each engine thread's name and the roles that it runs. */
		threads?: SketchCore['threads'];
		/** How the runner hears add-ons, which a worker gives as `onAddonChecked`. */
		hearAddons?: (heard: (name: string) => void) => () => void;
		/** The downloads of the sketch's list that the thread began before the runner. */
		listed?: ListedFiles;
		/** The page's start data for the sketch, as JSON text. */
		data?: string;
		/** How the page hears that the setup's textures reached the GPU. */
		resident?: () => void;
		/** How the page hears that one residency group's textures reached the GPU. */
		groupResident?: (group: string) => void;
		/** How the page hears that one residency group's full chains reached the GPU. */
		groupResidentFull?: (group: string) => void;
		/** How the page hears that the scene is built. */
		built?: () => void;
		/** How the page hears that the scene settled. */
		settled?: () => void;
		/** How the page hears that work which the sketch named failed before the scene settled. */
		workFailed?: (detail: string) => void;
		/** How the page hears that its settled signal fails. */
		settledFailed?: () => void;
		/** How the page hears of an error of the sketch's own code. */
		sketchError?: (message: string) => void;
		/** How the page hears of the error that stops the frames now. */
		frameStopped?: (message: string) => void;
		/** How the page hears how far the calibration of a first run is. */
		calibrating?: (done: number, total: number, preset: string, waits?: boolean) => void;
		/** How the page hears of a texture upload stall. */
		stall?: (error: EngineError) => void;
		/** How the page hears of each residency group's texture loads. */
		textureProgress?: (
			phase: 'decode' | 'upload',
			done: number,
			total: number,
			figures: unknown,
			group: string,
		) => void;
	} = {},
) {
	const log: string[] = [];
	const calls: unknown[][] = [];
	control.slotFloats[Slot.CanvasCssWidth] = 320;
	control.slotFloats[Slot.CanvasCssHeight] = 180;
	control.slotFloats[Slot.PixelRatio] = 2;
	const metrics = createMetricsBuffer(false, jobs.most);
	const stopDrawing = drawing ? drawFrames(control, metrics, drawing) : () => {};
	if (drawing || running) Atomics.store(control.slots, Slot.Running, 1);
	const memory = new WebAssembly.Memory({ initial: 2 });
	const wantJobs = jobAsker(jobs.most, (count) => jobs.asked.push(count));
	if (jobs.start) wantJobs(jobs.start);
	const runner = new SketchRunner(
		() => {},
		metrics,
		{
			glue: fakeGlue(log, memory, calls, grows, cellsRefused, jobs, readsLastFrame, answers),
			memory,
			control,
			keyCodes,
			jobWorkers: jobs.most,
			device: {
				webgl2: true,
				softwareRenderer: false,
				storageBindingBytes: 0,
				capabilities: 0,
				maxTextureSize: 4096,
				sharedUploads: false,
				multiDraw: false,
				depth: 'reversed',
				parallelCompile: true,
				freshShaders: false,
				...output,
				outputs: outputsOf({ ...output, ...device }),
				occlusionTargets: true,
				motionTargets: [true, true],
				transparent: false,
				brightest: 1,
				shaderBits: 0,
				cellCulling: true,
				leaveOutUnseen: true,
				joinEffects: true,
				depthPrepass: false,
				prepassColor: C.PREPASS_COLOR_LOAD,
				mirrorPrepass: false,
				skinning: C.SKINNING_VERTEX,
				indexInstances: false,
				shadowDepthBits: 16,
				largeWorld: false,
				leaveOut: [],
				expectedObjects: 0,
				gpuOcclusion: false,
				directDraws: false,
				derivedCache: true,
				occlusionBuffer: 0,
				occlusionCheck: true,
				recordsShaders: false,
				...device,
			},
			loadFrames,
			loadDebugShaders,
			capabilities,
			quality:
				quality.calibrateTo === undefined || quality.checkTiming !== undefined
					? quality
					: { ...quality, checkTiming: TEST_CHECK_TIMING },
			applyQuality: (update) => {
				updates.push(update);
				log.push(`page ${JSON.stringify(update.settings)}`);
				drawing?.onPreset?.(update.preset);
			},
			sendImage: () => {},
			sendShader: () => {},
			sendBuilds: () => {},
			sendPreload: () => {},
			onAskBuilds: () => {},
			pageUrl: 'http://localhost/',
			sketchUrl: 'http://localhost/sketch.ts',
			heldMaterials,
			maxTargetFps,
			calibrating,
			threads,
			showStats: (show) => log.push(`stats ${show}`),
			twoStepProbe: false,
			wantJobs,
			sendLabelSlot: () => {},
			hearAddons,
			listed,
			data,
			texturesResident: resident,
			resident: groupResident,
			groupNamed: () => {},
			groupLoads: () => {},
			residentFull: groupResidentFull,
			built,
			settled,
			workFailed,
			settledFailed,
			reportSketchError: sketchError,
			frameStopped,
			textureStall: stall,
			textureProgress,
		},
		holdSeconds,
		holdScript,
		replay,
		record,
	);
	let context: SketchContext | undefined;
	try {
		await runner.setup(
			defineSketch((ctx) => {
				context = ctx;
				return callbacks(ctx, log);
			}, options),
		);
	} catch (error) {
		stopDrawing();
		throw error;
	}
	return {
		runner,
		log,
		calls,
		control,
		metrics,
		updates,
		stopDrawing,
		context: context as SketchContext,
	};
}

/** The message that `call` throws. */
function thrownMessage(call: () => unknown): string {
	try {
		call();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error('the call did not throw');
}

describe('SketchRunner', () => {
	it('runs the fixed steps and the update, the transforms, then the late update and its transforms', async () => {
		const { runner, log } = await start(
			(_, log) => ({
				onFixedUpdate: (step: number) => log.push(`fixed ${step}`),
				onUpdate: () => log.push('update'),
				onLateUpdate: () => log.push('late'),
			}),
			{ fixedRate: 30 },
		);
		runner.step(0);
		log.length = 0;
		runner.step(1000 / 15);
		expect(log).toEqual([
			'fixed 0.03333333333333333',
			'fixed 0.03333333333333333',
			'update',
			'beginFrame',
			'updateTransforms',
			'late',
			'updateLateTransforms',
			'updateBatches',
			'cullFrame',
			'recordFrame',
		]);
	});

	it('reports the setup’s textures as resident once the GPU holds them all, once', async () => {
		let waiting = 2;
		const heard: number[] = [];
		const { runner } = await start(() => ({}), undefined, {
			answers: { textureStat: waitingTextures(() => waiting) },
			resident: () => heard.push(waiting),
		});
		runner.step(0);
		expect(heard).toEqual([]);
		waiting = 0;
		runner.step(16);
		expect(heard).toEqual([0]);
		runner.step(32);
		expect(heard).toEqual([0]);
	});

	it('keeps when the setup’s decodes, the first frame’s uploads and residency ended, once', async () => {
		let waiting = 2;
		// Each reading of this clock is a millisecond after the one before, so a moment that two
		// readings give shows as two times.
		let clock = performance.now();
		using _clock = spyOn(performance, 'now').mockImplementation(() => ++clock);
		const { runner, metrics } = await start(() => ({}), undefined, {
			answers: { textureStat: waitingTextures(() => waiting) },
		});
		const reader = new MetricsReader(metrics);
		runner.step(0);
		// A setup that started no texture load had nothing left to decode once it returned. The two
		// times sum the same moment from different parts, so they agree to rounding.
		expect(reader.texturesDecodedTime).toBeCloseTo(reader.setupEnd, 2);
		expect([reader.uploadDoneTime, reader.texturesResidentTime]).toEqual([0, 0]);
		waiting = 0;
		runner.step(16);
		const resident = reader.texturesResidentTime;
		expect(resident).toBeGreaterThanOrEqual(reader.setupEnd);
		// With no later group, the first view's residency is the whole scene's, so the uploads that
		// the first frame waits for end with residency.
		expect(reader.uploadDoneTime).toBe(resident);
		waiting = 2;
		runner.step(32);
		waiting = 0;
		runner.step(48);
		expect(reader.texturesResidentTime).toBe(resident);
	});

	it('keeps a progressive first view’s reduced uploads before its full chain, as separate times', async () => {
		let waiting = 1;
		let full = 1;
		const { runner, metrics } = await start(() => ({}), undefined, {
			answers: {
				textureStat: waitingTextures(
					() => waiting,
					() => (waiting > 0 ? 1 : 0),
					() => full,
				),
			},
		});
		const reader = new MetricsReader(metrics);
		runner.step(0);
		expect([reader.uploadDoneTime, reader.texturesResidentTime]).toEqual([0, 0]);
		// The first view's reduced first maps are up, while its full chains still upload.
		waiting = 0;
		runner.step(16);
		const uploadDone = reader.uploadDoneTime;
		expect(uploadDone).toBeGreaterThanOrEqual(reader.setupEnd);
		expect(reader.texturesResidentTime).toBe(0);
		// The full chains end later, so the textures-resident mark follows the upload-done mark.
		full = 0;
		runner.step(32);
		expect(reader.texturesResidentTime).toBeGreaterThan(uploadDone);
	});

	it('keeps the end of the first frame’s uploads at the first view’s residency, before a later group’s', async () => {
		let later: { end(): void } | undefined;
		const { runner, metrics } = await start(
			(context) => {
				later = context.textures.residency.begin('detail', 'assets.loadTexture');
				return {};
			},
			undefined,
			{ answers: { textureStat: waitingTextures(() => 0) } },
		);
		const reader = new MetricsReader(metrics);
		runner.step(0);
		// The first view is resident while the later group's load runs.
		expect(reader.uploadDoneTime).toBeGreaterThan(0);
		expect(reader.texturesResidentTime).toBe(0);
		later?.end();
		runner.step(16);
		expect(reader.texturesResidentTime).toBeGreaterThanOrEqual(reader.uploadDoneTime);
		expect(reader.texturesDecodedTime).toBeLessThanOrEqual(reader.uploadDoneTime);
	});

	it('writes the decodes’ time once while a texture uploads in every frame, as a canvas texture does', async () => {
		const { runner, metrics } = await start(() => ({}), undefined, {
			answers: { textureStat: waitingTextures(() => 1) },
		});
		const reader = new MetricsReader(metrics);
		const decoded = spyOn(
			(runner as unknown as { record: FrameRecorder }).record,
			'markTexturesDecoded',
		);
		// An upload waits in every frame, so the residency check runs in every frame; only its first
		// run writes the time, and the later ones do no number work that could allocate.
		for (let frame = 0; frame < 4; frame++) runner.step(frame * 16);
		expect(decoded).toHaveBeenCalledTimes(1);
		expect(reader.texturesDecodedTime).toBeGreaterThan(0);
		expect(reader.texturesResidentTime).toBe(0);
	});

	it('keeps the time of the setup’s last decode once every load has decoded', async () => {
		let load: { expect(address: string): void; decodeFinished(address: string): void; end(): void };
		const { runner, metrics } = await start(
			(context) => {
				load = context.textures.residency.begin(undefined, 'assets.loadTexture');
				load.expect('a.png');
				return {};
			},
			undefined,
			{ answers: { textureStat: () => 0 }, textureProgress: () => {} },
		);
		const reader = new MetricsReader(metrics);
		const loads = (runner as unknown as { residency: { progress: { lastFinishedAt: number }[] } })
			.residency.progress[0]!;
		runner.step(0);
		expect([reader.texturesDecodedTime, reader.texturesResidentTime]).toEqual([0, 0]);
		load!.decodeFinished('a.png');
		loads.lastFinishedAt = 5;
		load!.end();
		runner.step(16);
		expect(reader.texturesDecodedTime).toBeCloseTo(performance.timeOrigin + 5, 6);
		expect(reader.texturesResidentTime).toBeGreaterThan(0);
	});

	it('marks a frame load-only while the setup uploads textures, and not once they are resident', async () => {
		let waiting = 3;
		const answers = { textureStat: waitingTextures(() => waiting) };
		const { runner, control } = await start(() => ({}), undefined, {
			answers,
			device: { softwareRenderer: true },
		});
		const first = runner.step(0);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (first & 1))).toBe(first);
		expect(Atomics.load(control.slots, Slot.FrameRest0 + (first & 1))).toBe(0);
		// It builds nothing ahead, so a held frame waits for the builds that it starts.
		expect(Atomics.load(control.slots, Slot.BuildAheadFrame0 + (first & 1))).toBe(0);
		// A frame that still has an upload waiting is load-only too.
		const second = runner.step(16);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (second & 1))).toBe(second);
		// The frame that finds no upload waiting draws, and signals residency.
		waiting = 0;
		const drawn = runner.step(32);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (drawn & 1))).toBe(0);
		// A texture that arrives after residency waits with the frames that draw.
		waiting = 2;
		const later = runner.step(48);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (later & 1))).toBe(0);
	});

	it('marks a frame load-only without a switch on any device, and draws when the switch stops it', async () => {
		const answers = { textureStat: waitingTextures(() => 2) };
		// Without a switch a software renderer and a real GPU both take load-only frames.
		for (const softwareRenderer of [true, false]) {
			const { runner, control } = await start(() => ({}), undefined, {
				answers,
				device: { softwareRenderer },
			});
			const frame = runner.step(0);
			expect(Atomics.load(control.slots, Slot.LoadFrame0 + (frame & 1))).toBe(frame);
		}
		// The switch stops them on either device.
		for (const softwareRenderer of [true, false]) {
			const { runner, control } = await start(() => ({}), undefined, {
				answers,
				loadFrames: false,
				device: { softwareRenderer },
			});
			const frame = runner.step(0);
			expect(Atomics.load(control.slots, Slot.LoadFrame0 + (frame & 1))).toBe(0);
		}
	});

	it('draws a frame that a probe captures from, that reads the frame before, or that a check measures', async () => {
		const waiting = { textureStat: waitingTextures(() => 2) };
		for (const gate of [
			{ probesWaiting: () => 1 },
			{ readsLastFrame: () => 1 },
			{ pickWaiting: () => 1 },
		]) {
			const { runner, control } = await start(() => ({}), undefined, {
				answers: { ...waiting, ...gate },
				device: { softwareRenderer: true },
			});
			const frame = runner.step(0);
			expect(Atomics.load(control.slots, Slot.LoadFrame0 + (frame & 1))).toBe(0);
		}
		const check = await start(() => ({}), undefined, {
			answers: waiting,
			device: { softwareRenderer: true },
		});
		(check.runner as unknown as { checking: boolean }).checking = true;
		const checked = check.runner.step(0);
		expect(Atomics.load(check.control.slots, Slot.LoadFrame0 + (checked & 1))).toBe(0);
	});

	it('draws a setup frame that a swap publishes, even while textures upload', async () => {
		const answers = { textureStat: waitingTextures(() => 2) };
		const { runner, control } = await start(() => ({}), undefined, {
			answers,
			device: { softwareRenderer: true },
			drawing: { presentedMs: 0, completedMs: 0 },
		});
		const published = await (
			runner as unknown as { publishSetupFrame(): Promise<number> }
		).publishSetupFrame();
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (published & 1))).toBe(0);
	});

	it('draws while a setup load still runs, even with nothing left to upload', async () => {
		const heard: string[] = [];
		const { runner, control } = await start(
			(ctx) => {
				// A load that the setup started and did not await keeps the first view busy.
				ctx.textures.residency.begin(undefined, 'assets.loadTexture');
				return {};
			},
			undefined,
			{
				answers: { textureStat: waitingTextures(() => 0) },
				device: { softwareRenderer: true },
				resident: () => heard.push('all'),
				groupResident: (group) => heard.push(group),
			},
		);
		// Residency does not signal while the load runs, and with no upload waiting the frame draws.
		const frame = runner.step(0);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (frame & 1))).toBe(0);
		expect(heard).toEqual([]);
	});

	it('signals residency only once a load that the setup did not await has ended and uploaded', async () => {
		let waiting = 0;
		const heard: string[] = [];
		let load: { end(): void } | undefined;
		const { runner } = await start(
			(ctx) => {
				load = ctx.textures.residency.begin(undefined, 'assets.loadTexture');
				return {};
			},
			undefined,
			{
				answers: { textureStat: waitingTextures(() => waiting) },
				resident: () => heard.push('all'),
				groupResident: (group) => heard.push(group),
			},
		);
		runner.step(0);
		expect(heard).toEqual([]);
		// The load lands after the setup returned: its texture waits to upload.
		waiting = 1;
		load?.end();
		runner.step(16);
		expect(heard).toEqual([]);
		waiting = 0;
		runner.step(32);
		expect(heard).toEqual(['first-view', 'all']);
		runner.step(48);
		expect(heard).toEqual(['first-view', 'all']);
	});

	it('signals the first view while a later group still loads and uploads, and that group after', async () => {
		let waiting = 0;
		let groups = 0;
		const heard: string[] = [];
		let detail: { end(): void } | undefined;
		let ctx: SketchContext | undefined;
		const { runner, control } = await start(
			(context) => {
				ctx = context;
				detail = context.textures.residency.begin('detail', 'assets.loadGltf');
				return {};
			},
			undefined,
			{
				answers: {
					textureStat: waitingTextures(
						() => waiting,
						() => groups,
					),
				},
				device: { softwareRenderer: true },
				resident: () => heard.push('all'),
				groupResident: (group) => heard.push(group),
			},
		);
		const detailResident = ctx?.engine.resident('detail');
		let detailHeard = false;
		void detailResident?.then(() => {
			detailHeard = true;
		});
		// The first view's textures wait: the frame only uploads.
		waiting = 3;
		groups = 0b11;
		const first = runner.step(0);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (first & 1))).toBe(first);
		const firstView = ctx?.engine.resident();
		// Only the later group waits: the first view is resident, and the frame draws.
		waiting = 2;
		groups = 0b10;
		const drawn = runner.step(16);
		expect(Atomics.load(control.slots, Slot.LoadFrame0 + (drawn & 1))).toBe(0);
		expect(heard).toEqual(['first-view']);
		await firstView;
		// The later group's load ends, but its textures still wait.
		detail?.end();
		runner.step(32);
		expect(heard).toEqual(['first-view']);
		waiting = 0;
		groups = 0;
		runner.step(48);
		expect(heard).toEqual(['first-view', 'detail', 'all']);
		await detailResident;
		expect(detailHeard).toBe(true);
		expect(() => ctx?.engine.resident('')).toThrow('E1226');
	});

	it('signals a group’s full chains after its first maps, and keeps the every-texture signal for them', async () => {
		let waiting = 0;
		let groups = 0;
		let full = 0;
		const heard: string[] = [];
		let ctx: SketchContext | undefined;
		const { runner } = await start(
			(context) => {
				ctx = context;
				context.textures.residency.begin('detail', 'assets.loadGltf').end();
				return {};
			},
			undefined,
			{
				answers: {
					textureStat: waitingTextures(
						() => waiting,
						() => groups,
						() => full,
					),
				},
				device: { softwareRenderer: true },
				resident: () => heard.push('all'),
				groupResident: (group) => heard.push(group),
				groupResidentFull: (group) => heard.push(`${group}-full`),
			},
		);
		const detail = ctx?.engine.resident('detail');
		const detailFull = ctx?.engine.resident('detail', { full: true });
		let detailHeard = false;
		let fullHeard = false;
		void detail?.then(() => {
			detailHeard = true;
		});
		void detailFull?.then(() => {
			fullHeard = true;
		});
		// Nothing is on the GPU yet.
		waiting = 3;
		groups = 0b11;
		full = 0b11;
		runner.step(0);
		expect(heard).toEqual([]);
		// The first view's first maps are up while every full chain still uploads.
		waiting = 0;
		groups = 0b10;
		runner.step(16);
		expect(heard).toEqual(['first-view']);
		expect(detailHeard).toBe(false);
		expect(fullHeard).toBe(false);
		// Every first map is up, and the first view's full chains with them.
		groups = 0;
		full = 0b10;
		runner.step(32);
		expect(heard).toEqual(['first-view', 'detail', 'first-view-full']);
		await detail;
		expect(detailHeard).toBe(true);
		expect(fullHeard).toBe(false);
		// The later group's full chains finish last, and the every-texture signal follows them.
		full = 0;
		runner.step(48);
		expect(heard).toEqual(['first-view', 'detail', 'first-view-full', 'detail-full', 'all']);
		await detailFull;
		expect(fullHeard).toBe(true);
	});

	it('resolves a wait in the sketch from the state at its call: a new wave of loads into a resident group waits again', async () => {
		let waiting = 0;
		let groups = 0;
		const heard: string[] = [];
		let ctx: SketchContext | undefined;
		const { runner } = await start(
			(context) => {
				ctx = context;
				context.textures.residency.begin('detail', 'assets.loadTexture').end();
				return {};
			},
			undefined,
			{
				answers: {
					textureStat: waitingTextures(
						() => waiting,
						() => groups,
					),
				},
				resident: () => heard.push('all'),
				groupResident: (group) => heard.push(group),
			},
		);
		runner.step(0);
		expect(heard).toEqual(['first-view', 'detail', 'all']);
		const residency = ctx!.textures.residency;
		const settled: string[] = [];
		const wait = (group?: string) =>
			void ctx!.engine.resident(group).then(() => settled.push(group ?? 'first-view'));
		// A second wave into each group, after both were resident once.
		const wave = residency.begin('detail', 'assets.loadTexture');
		const firstWave = residency.begin(undefined, 'assets.loadTexture');
		wait('detail');
		wait();
		runner.step(16);
		await Promise.resolve();
		expect(settled).toEqual([]);
		firstWave.end();
		wave.end();
		// The wave's textures wait to upload.
		waiting = 2;
		groups = 0b11;
		runner.step(32);
		await Promise.resolve();
		expect(settled).toEqual([]);
		groups = 0b10;
		waiting = 1;
		runner.step(48);
		await Promise.resolve();
		expect(settled).toEqual(['first-view']);
		groups = 0;
		waiting = 0;
		runner.step(64);
		await Promise.resolve();
		expect(settled).toEqual(['first-view', 'detail']);
		// The host's signals stay as they were: each group reported once.
		expect(heard).toEqual(['first-view', 'detail', 'all']);
		// A wait for a group that is resident resolves at the next frame.
		wait('detail');
		await Promise.resolve();
		expect(settled).toEqual(['first-view', 'detail']);
		runner.step(80);
		await Promise.resolve();
		expect(settled).toEqual(['first-view', 'detail', 'detail']);
	});

	it('warns once in development of a wait whose group no load names for 30 seconds from the later of the wait and the first frame', async () => {
		const warnings: string[] = [];
		const warn = console.warn;
		console.warn = (text: string) => warnings.push(text);
		try {
			let ctx: SketchContext | undefined;
			let late: Promise<void> | undefined;
			let lateLoad: { end(): void } | undefined;
			const { runner, metrics } = await start(
				(context) => {
					ctx = context;
					late = context.engine.resident('later');
					// The later group's loads start at the first frame.
					void context.engine.firstFrame.then(() => {
						lateLoad = context.textures.residency.begin('later', 'assets.loadTexture');
					});
					return {};
				},
				undefined,
				{ answers: { textureStat: waitingTextures(() => 0) } },
			);
			let lateHeard = false;
			void late?.then(() => {
				lateHeard = true;
			});
			void ctx!.engine.resident('detial');
			// The page waits for two groups, one of them misspelled.
			runner.receive(RESIDENT_WAIT, 'later');
			runner.receive(RESIDENT_WAIT, 'page typo');
			// Each step adds a quarter of a second of the scene's time.
			let time = 0;
			const steps = (count: number) => {
				for (let k = 0; k < count; k++) {
					time += 250;
					runner.step(time);
				}
			};
			// Before the first frame, nothing warns however long it takes.
			steps(200);
			expect(warnings).toEqual([]);
			new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
			steps(1);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(lateLoad).toBeDefined();
			lateLoad?.end();
			steps(1);
			await Promise.resolve();
			expect(lateHeard).toBe(true);
			// 29 seconds after the first frame: no warning yet.
			steps(114);
			expect(warnings).toEqual([]);
			steps(8);
			const heard = (call: string, name: string) =>
				warnings.filter((text) => text.startsWith(`null3D: ${call}('${name}')`)).length;
			expect([
				heard('ctx.engine.resident', 'detial'),
				heard('engine.resident', 'page typo'),
				heard('engine.resident', 'later'),
				heard('ctx.engine.resident', 'later'),
			]).toEqual([1, 1, 0, 0]);
			steps(200);
			expect(warnings).toHaveLength(2);
			// A wait made long after the first frame counts its 30 seconds from the wait.
			void ctx!.engine.resident('late typo');
			runner.receive(RESIDENT_WAIT, 'late page typo');
			steps(116);
			expect(warnings).toHaveLength(2);
			steps(8);
			expect([
				heard('ctx.engine.resident', 'late typo'),
				heard('engine.resident', 'late page typo'),
			]).toEqual([1, 1]);
			expect(warnings).toHaveLength(4);
			// A development build refuses an option that the wait does not take.
			const options = { everything: true } as unknown as ResidentOptions;
			expect(() => ctx!.engine.resident('detail', options)).toThrow('E1213');
		} finally {
			console.warn = warn;
		}
	});

	it('draws every frame of hold mode, even while textures upload', async () => {
		const answers = { textureStat: waitingTextures(() => 3) };
		const { runner, control } = await start(() => ({}), undefined, {
			answers,
			device: { softwareRenderer: true },
			holdSeconds: 0.1,
		});
		expect(runner.started).toBe(true);
		expect(Atomics.load(control.slots, Slot.LoadFrame0)).toBe(0);
		expect(Atomics.load(control.slots, Slot.LoadFrame1)).toBe(0);
	});

	it('asks for twice the job workers, up to the most, after each 30 frames that hand out 0.2 ms or more of parallel work', async () => {
		const busy = { most: 6, handedMs: 0.25, asked: [] as number[], timing: [] as boolean[] };
		const { runner } = await start(() => ({}), undefined, { jobs: busy });
		for (let frame = 0; frame < 29; frame++) runner.step(frame * 16);
		expect(busy.asked).toEqual([]);
		for (let frame = 29; frame < 200; frame++) runner.step(frame * 16);
		expect(busy.asked).toEqual([2, 4, 6]);

		// The first frame's work starts the timing. With every job worker asked for, the loops go
		// untimed.
		expect(busy.timing).toEqual([true, false]);

		const light = { most: 6, handedMs: 0.15, asked: [] as number[], timing: [] as boolean[] };
		const quiet = await start(() => ({}), undefined, { jobs: light });
		for (let frame = 0; frame < 200; frame++) quiet.runner.step(frame * 16);
		expect(light.asked).toEqual([]);
		// A window with too little work stops the timing for 4.5 s of sketch time, then it times again.
		expect(light.timing).toEqual([true, false]);
		for (let frame = 200; frame < 312; frame++) quiet.runner.step(frame * 16);
		expect(light.timing).toEqual([true, false]);
		quiet.runner.step(312 * 16);
		expect(light.timing).toEqual([true, false, true]);
		light.handedMs = 0.3;
		for (let frame = 313; frame < 343; frame++) quiet.runner.step(frame * 16);
		expect(light.asked).toEqual([2]);
	});

	it('asks for job workers on a deadline when a slow page draws too few frames to fill the window', async () => {
		const busy = { most: 6, handedMs: 0.25, asked: [] as number[], timing: [] as boolean[] };
		const { runner } = await start(() => ({}), undefined, { jobs: busy });
		// A frame a second: the runner caps a step at a quarter second. The first frame starts the
		// timing, and the window's first frame and eight slow ones carry two seconds of its own time,
		// too few for the 30-frame window.
		for (let frame = 0; frame < 9; frame++) runner.step(frame * 1000);
		expect(busy.asked).toEqual([]);
		runner.step(9 * 1000);
		expect(busy.asked).toEqual([2]);
	});

	it('times its parallel loops again after the same sketch time at a slow frame rate', async () => {
		// About 9 frames a second, as CI's software GPU draws some pages. The first window has too
		// little work, as a page's first frames before its heavy work starts, so it ends at the two
		// seconds of the runner's time, about its twentieth frame, and the loops pause for 4.5 s of
		// that time: the pause ends at about 6.7 s, its sixty-second frame.
		const slow = { most: 2, handedMs: 0.1, asked: [] as number[], timing: [] as boolean[] };
		const { runner } = await start(() => ({}), undefined, { jobs: slow });
		for (let frame = 0; frame < 61; frame++) runner.step(frame * 111);
		expect(slow.timing).toEqual([true, false]);
		runner.step(61 * 111);
		expect(slow.timing).toEqual([true, false, true]);
		slow.handedMs = 5;
		for (let frame = 62; frame < 102; frame++) runner.step(frame * 111);
		expect(slow.asked).toEqual([2]);
	});

	it('times no parallel loops, and so reads no clock, while each frame hands out too little work', async () => {
		const few = {
			most: 6,
			handedMs: 5,
			work: JOB_TIMED_WORK - 1,
			asked: [] as number[],
			timing: [] as boolean[],
		};
		const { runner } = await start(() => ({}), undefined, { jobs: few });
		for (let frame = 0; frame < 400; frame++) runner.step(frame * 16);
		expect(few.timing).toEqual([]);
		expect(few.asked).toEqual([]);

		// Once frames hand out enough work, the frame after the pause times the next frame's loops,
		// and the windows decide as before.
		few.work = JOB_TIMED_WORK;
		for (let frame = 400; frame < 1000; frame++) runner.step(frame * 16);
		expect(few.timing).toEqual([true, false]);
		expect(few.asked).toEqual([2, 4, 6]);
	});

	it('asks for the job workers that timing every frame asked for, in the windows recorded on the benchmark scenes', async () => {
		for (const [scene, windows] of Object.entries(RECORDED_WINDOWS)) {
			const jobs = {
				most: 16,
				handedMs: 0,
				asked: [] as number[],
				timing: [] as boolean[],
				start: windows[0]?.[0],
			};
			// The fake core answers with the recorded window that the runner's window has reached.
			let windowFrames = 0;
			const recorded = () =>
				windows[Math.min(Math.floor(windowFrames / 30), windows.length - 1)] as RecordedWindow;
			const answers: GlueAnswers = {
				// A window whose frames stay under the cut-off passes untimed, a frame at a time.
				takeHandedWork: () => {
					const [, work] = recorded();
					if (!jobs.timing.at(-1) && work < JOB_TIMED_WORK) windowFrames++;
					return work;
				},
				takeHandedUs: () => {
					const us = jobs.timing.at(-1) ? recorded()[2] : 0;
					windowFrames++;
					return us;
				},
			};
			const { runner } = await start(() => ({}), undefined, { jobs, answers });
			// A run whose frames never reach the cut-off never times a frame, so it stops at a frame count.
			for (
				let frame = 0;
				windowFrames < windows.length * 30 && frame < windows.length * 400;
				frame++
			)
				runner.step(frame * 16);
			const asks = windows
				.filter((window) => window[3] === 1)
				.map(([asked]) => Math.min(jobs.most, Math.max(2, asked * 2)));
			expect(jobs.asked, scene).toEqual(jobs.start ? [jobs.start, ...asks] : asks);
			// The allocation check's frames must stay untimed, because each timed loop reads the clock.
			const check = scene.startsWith("S1 in CI's mode");
			if (check)
				expect(
					windows.every(([, work]) => work < JOB_TIMED_WORK),
					scene,
				).toBe(true);
			if (windows.every(([, work]) => work < JOB_TIMED_WORK))
				expect(jobs.timing, scene).not.toContain(true);
		}
	});

	it('times the loops of a static scene whose frames hand out two heavy runs to cull', async () => {
		// The CPU culling path hands out its runs of rows only once the job workers are awake, so its
		// least handed-out loop is two full runs: few items, but each is a whole run of rows.
		const runs = {
			most: 6,
			handedMs: 3,
			work: 2 * 4096,
			asked: [] as number[],
			timing: [] as boolean[],
			start: 2,
		};
		const { runner } = await start(() => ({}), undefined, { jobs: runs });
		for (let frame = 0; frame < 40; frame++) runner.step(frame * 16);
		expect(runs.timing).toEqual([true]);
		expect(runs.asked).toEqual([2, 4]);
	});

	it('times the loops of skinned characters, whose work is 6 rows for each joint', async () => {
		// Island's 12 skinned objects of 237 joints alone, and crowds of 42 and 400 characters of 48
		// joints in one instanced batch: few items, many joints.
		for (const work of [12 * 237 * 6, 42 * 48 * 6, 400 * 48 * 6]) {
			const crowd = {
				most: 6,
				handedMs: 0.28,
				work,
				asked: [] as number[],
				timing: [] as boolean[],
			};
			const { runner } = await start(() => ({}), undefined, { jobs: crowd });
			for (let frame = 0; frame < 40; frame++) runner.step(frame * 16);
			expect(crowd.timing, `${work} units`).toEqual([true]);
			expect(crowd.asked, `${work} units`).toEqual([2]);
		}
	});

	it('asks for job workers in the same window as timing every frame did, when heavy frames alternate with empty ones', async () => {
		/** Whether timing every frame asks in the first window of 30 frames: their mean against 0.2 ms. */
		const everyFrameAsks = (heavyUs: number, heavyFirst: boolean) => {
			let us = 0;
			for (let frame = 0; frame < 30; frame++)
				if (frame % 2 === (heavyFirst ? 0 : 1)) us += heavyUs;
			return us >= 200 * 30;
		};
		// 400 µs is the threshold's edge, and 380 µs falls just short of it.
		for (const heavyUs of [420, 400, 380])
			for (const heavyFirst of [true, false]) {
				const jobs = { most: 6, handedMs: 0, asked: [] as number[], timing: [] as boolean[] };
				let frame = 0;
				const heavy = () => frame % 2 === (heavyFirst ? 0 : 1);
				const answers: GlueAnswers = {
					takeHandedWork: () => (heavy() ? JOB_TIMED_WORK : 0),
					takeHandedUs: () => (jobs.timing.at(-1) && heavy() ? heavyUs : 0),
				};
				const { runner } = await start(() => ({}), undefined, { jobs, answers });
				// The first heavy frame starts the timing, so the window ends at most two frames after the
				// first 30.
				for (; frame < 32; frame++) runner.step(frame * 16);
				const label = `${heavyUs} µs, ${heavyFirst ? 'heavy' : 'empty'} frame first`;
				expect(everyFrameAsks(heavyUs, heavyFirst), label).toBe(heavyUs >= 400);
				expect(jobs.asked, label).toEqual(heavyUs >= 400 ? [2] : []);
			}
	});

	it('updates no transforms a second time for a sketch without a late update', async () => {
		const { runner, log } = await start((_, log) => ({ onUpdate: () => log.push('update') }));
		runner.step(0);
		runner.step(16);
		expect(log).not.toContain('updateLateTransforms');
		expect(log.filter((entry) => entry === 'update')).toHaveLength(2);
	});

	it('writes through views of the current memory after frame steps that grow it', async () => {
		const { runner, context } = await start(
			({ scene }) => {
				const box = scene.createGroup();
				return {
					onUpdate: () => box.setPosition(1, 2, 3),
					onLateUpdate: () => box.translate(1, 0, 0),
				};
			},
			undefined,
			{ grows: true },
		);
		const position = (slot: number) => [
			...context.scene.views.positions.subarray(slot * 3, slot * 3 + 3),
		];
		runner.step(0);
		// The late update runs after the commands and the transform update grew the memory.
		expect(position(1)).toEqual([2, 2, 3]);
		// Code between frames runs after the frame's last steps grew it.
		const other = context.scene.createGroup();
		other.setPosition(5, 6, 7);
		expect(position(other.slot)).toEqual([5, 6, 7]);
	});

	it("gives time.dt the frame's step, which the update and the late update also get", async () => {
		const seen: number[][] = [];
		const { runner, context } = await start(({ time }) => ({
			onUpdate: (dt: number) => seen.push([time.frame, time.dt, dt]),
			onLateUpdate: (dt: number) => seen.push([time.frame, time.dt, dt]),
		}));
		expect([context.time.now, context.time.dt, context.time.frame]).toEqual([0, 0, 0]);
		runner.step(1000);
		runner.step(1020);
		expect(seen[0]).toEqual([1, 0, 0]);
		expect(seen[1]).toEqual([1, 0, 0]);
		expect(seen[2]?.[0]).toBe(2);
		expect(seen[2]?.[1]).toBeCloseTo(0.02, 12);
		expect(seen[3]).toEqual(seen[2] as number[]);
		expect(context.time.now).toBeCloseTo(0.02, 12);
	});

	it("shows the canvas's size at the start of each frame, and the page's capabilities", async () => {
		const { runner, control, context } = await start(() => ({}));
		const { viewport, capabilities, held } = context.engine;
		expect([viewport.width, viewport.height, viewport.pixelRatio]).toEqual([320, 180, 2]);
		expect(capabilities).toEqual(CAPABILITIES);
		// A live page runs the sketch itself; a held page steps it.
		expect(held).toBe(false);
		const holding = await start(() => ({}), undefined, { holdSeconds: 0 });
		expect(holding.context.engine.held).toBe(true);
		control.slotFloats[Slot.CanvasCssWidth] = 640.5;
		control.slotFloats[Slot.PixelRatio] = 1.5;
		runner.step(0);
		// The page counts each size it writes; without a new count the frame keeps the size it has.
		expect(viewport.width).toBe(320);
		Atomics.add(control.slots, Slot.ResizeSerial, 1);
		runner.step(16);
		expect([viewport.width, viewport.height, viewport.pixelRatio]).toEqual([640.5, 180, 1.5]);
	});

	it('logs an error in a fixed step once, and runs the rest of the frame', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { runner, log } = await start(
				(_, log) => ({
					onFixedUpdate: () => {
						log.push('fixed');
						throw new Error('the step failed');
					},
					onUpdate: () => log.push('update'),
				}),
				{ fixedRate: 120 },
			);
			runner.step(0);
			runner.step(1000 / 60);
			expect(log.filter((entry) => entry === 'fixed')).toHaveLength(2);
			expect(log).toContain('update');
			expect(error).toHaveBeenCalledTimes(1);
		} finally {
			error.mockRestore();
		}
	});

	/**
	 * Starts a runner whose frame steps fail with E1109 in each frame for which `stopped` says so,
	 * which it asks once a frame, and returns a function that steps a number of frames.
	 */
	async function stopping(stopped: () => boolean) {
		let failing = 0;
		const { runner } = await start(() => ({}), undefined, {
			answers: {
				cullFrame: () => {
					failing = stopped() ? 1 : 0;
					return failing;
				},
				recordFrame: () => failing,
				lastErrorCode: () => 1109,
				lastErrorDetail: (index) => (index === 0 ? 8 << 20 : 0),
			},
		});
		let frame = 0;
		return (frames: number) => {
			for (let k = 0; k < frames; k++) runner.step((frame++ * 1000) / 60);
		};
	}

	it('reports a frame that stops again once the frames recovered, and each stop once', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			let stopped = false;
			const step = await stopping(() => stopped);
			stopped = true;
			step(2);
			expect(error).toHaveBeenCalledTimes(1);
			stopped = false;
			step(FRAMES_TO_RECOVER);
			stopped = true;
			step(2);
			expect(error).toHaveBeenCalledTimes(2);
			expect(String(error.mock.calls[1]?.[0])).toContain('E1109');
		} finally {
			error.mockRestore();
		}
	});

	it('reports a failure that comes and goes from frame to frame once', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			let frame = 0;
			const step = await stopping(() => frame++ % 2 === 1);
			step(2 * FRAMES_TO_RECOVER);
			expect(error).toHaveBeenCalledTimes(1);
		} finally {
			error.mockRestore();
		}
	});

	it('names each cause that stops the frames, also one that returns before they recover', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			let mib = 0;
			const causes: string[] = [];
			const { runner } = await start(() => ({}), undefined, {
				frameStopped: (message) => causes.push(message),
				answers: {
					cullFrame: () => (mib > 0 ? 1 : 0),
					recordFrame: () => (mib > 0 ? 1 : 0),
					lastErrorCode: () => 1109,
					lastErrorDetail: (index) => (index === 0 ? mib << 20 : 0),
				},
			});
			let frame = 0;
			for (const size of [12, 0, 10, 0, 12]) {
				mib = size;
				for (let k = 0; k < 3; k++) runner.step((frame++ * 1000) / 60);
			}
			expect(causes.map((cause) => /\d+ MB/.exec(cause)?.[0])).toEqual(['12 MB', '10 MB', '12 MB']);
			// The page's handlers still hear each cause once.
			expect(error).toHaveBeenCalledTimes(2);
		} finally {
			error.mockRestore();
		}
	});

	/** The step between the frames of a stall test, in milliseconds. */
	const STEP_MS = 250;

	/**
	 * Starts a runner of an engine that runs, whose frames fail for engine memory while `failing`
	 * says so, with `waiting` textures waiting to upload, and returns a function that steps frames
	 * in quarter-second steps. Each stall that the runner reports goes into `stalls`. `errorCode`
	 * gives the core's code for a failure, and `records` says whether the frame's record succeeds,
	 * so a test can leave the cull failing while the record draws. `control` gives the page's
	 * control block, which the test can write.
	 */
	async function stalling(
		failing: () => boolean,
		waiting: () => number,
		stalls: EngineError[],
		{
			errorCode = () => 1109,
			records = () => !failing(),
			control,
			settledFailed,
		}: {
			errorCode?: () => number;
			records?: () => boolean;
			control?: ReturnType<typeof controlViews>;
			settledFailed?: () => void;
		} = {},
	) {
		const { runner } = await start(() => ({}), undefined, {
			running: true,
			control,
			settledFailed,
			answers: {
				cullFrame: () => (failing() ? 1 : 0),
				recordFrame: () => (records() ? 0 : 1),
				lastErrorCode: () => errorCode(),
				lastErrorDetail: (index) => (index === 0 ? 8 << 20 : 0),
				textureStat: (field) => (field === C.TEXTURE_STAT_WAITING ? waiting() : 0),
			},
			stall: (error) => stalls.push(error),
		});
		let timestamp = 0;
		return (frames: number) => {
			for (let k = 0; k < frames; k++) {
				runner.step(timestamp);
				timestamp += STEP_MS;
			}
		};
	}

	/** The frames of quarter-second steps that reach the stall threshold. */
	const STALL_STEPS = UPLOAD_STALL_SECONDS / (STEP_MS / 1000);

	it('reports a texture upload stall once the frames have failed for memory for 10 seconds', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const step = await stalling(
				() => true,
				() => 3,
				stalls,
			);
			step(STALL_STEPS);
			expect(stalls).toEqual([]);
			step(1);
			expect(stalls).toHaveLength(1);
			expect(stalls[0]?.code).toBe('E1109');
			expect(stalls[0]?.message).toContain('3 textures wait to upload');
			// One report for each stall, however long the frames keep failing.
			step(40);
			expect(stalls).toHaveLength(1);
		} finally {
			error.mockRestore();
		}
	});

	it('fails the settled signal with the stall at once while no calibration runs', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const heard: string[] = [];
			const step = await stalling(
				() => true,
				() => 3,
				stalls,
				{ settledFailed: () => heard.push(`settled fails after ${stalls.length} stalls`) },
			);
			step(STALL_STEPS + 1);
			expect(heard).toEqual(['settled fails after 1 stalls']);
		} finally {
			error.mockRestore();
		}
	});

	it('reports no stall once the page has stopped the engine', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const heard: string[] = [];
			const control = controlViews(createControlBuffer(false));
			const step = await stalling(
				() => true,
				() => 3,
				stalls,
				{ control, settledFailed: () => heard.push('settled fails') },
			);
			step(STALL_STEPS);
			// The stop clears the running flag at its start, while a frame of the page's thread can
			// still run.
			Atomics.store(control.slots, Slot.Running, 0);
			step(4);
			expect([stalls, heard]).toEqual([[], []]);
		} finally {
			error.mockRestore();
		}
	});

	it('restarts the stall clock when a frame records', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			let failing = true;
			const step = await stalling(
				() => failing,
				() => 3,
				stalls,
			);
			step(32);
			expect(stalls).toEqual([]);
			failing = false;
			step(4);
			expect(stalls).toEqual([]);
			failing = true;
			step(STALL_STEPS);
			expect(stalls).toEqual([]);
			step(1);
			expect(stalls).toHaveLength(1);
		} finally {
			error.mockRestore();
		}
	});

	it('restarts the stall clock when an upload finishes', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			let waiting = 3;
			const step = await stalling(
				() => true,
				() => waiting,
				stalls,
			);
			step(32);
			expect(stalls).toEqual([]);
			waiting = 2;
			step(1);
			step(STALL_STEPS - 1);
			expect(stalls).toEqual([]);
			step(1);
			expect(stalls).toHaveLength(1);
		} finally {
			error.mockRestore();
		}
	});

	it('reports a later stall again once the textures stopped waiting', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			let waiting = 3;
			const step = await stalling(
				() => true,
				() => waiting,
				stalls,
			);
			step(STALL_STEPS + 1);
			expect(stalls).toHaveLength(1);
			waiting = 0;
			step(1);
			waiting = 3;
			step(STALL_STEPS);
			expect(stalls).toHaveLength(1);
			step(1);
			expect(stalls).toHaveLength(2);
			expect(stalls[1]?.code).toBe('E1109');
		} finally {
			error.mockRestore();
		}
	});

	it('never stalls while no texture waits to upload', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const step = await stalling(
				() => true,
				() => 0,
				stalls,
			);
			step(60);
			expect(stalls).toEqual([]);
		} finally {
			error.mockRestore();
		}
	});

	it('never stalls when the frames fail for a reason other than engine memory', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const step = await stalling(
				() => true,
				() => 3,
				stalls,
				{ errorCode: () => 1501 },
			);
			step(60);
			expect(stalls).toEqual([]);
		} finally {
			error.mockRestore();
		}
	});

	it('restarts the stall clock when a frame fails its cull for memory but records', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			let records = false;
			const step = await stalling(
				() => true,
				() => 3,
				stalls,
				{ records: () => records },
			);
			step(STALL_STEPS - 4);
			expect(stalls).toEqual([]);
			// The cull fails for memory while the record draws, so the frames still upload.
			records = true;
			step(1);
			records = false;
			step(STALL_STEPS);
			expect(stalls).toEqual([]);
			step(1);
			expect(stalls).toHaveLength(1);
		} finally {
			error.mockRestore();
		}
	});

	it('does not carry a stall across a scene swap', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const { runner, control, stopDrawing } = await start(() => ({}), undefined, {
				drawing: { presentedMs: 16, completedMs: 16 },
				answers: {
					cullFrame: () => 1,
					recordFrame: () => 1,
					lastErrorCode: () => 1109,
					lastErrorDetail: (index) => (index === 0 ? 8 << 20 : 0),
					textureStat: (field) => (field === C.TEXTURE_STAT_WAITING ? 3 : 0),
				},
				stall: (stallError) => stalls.push(stallError),
			});
			try {
				let timestamp = 0;
				const step = (frames: number) => {
					for (let k = 0; k < frames; k++) {
						const played = runner.step(timestamp);
						Atomics.store(control.slots, Slot.FramesPublished, played);
						Atomics.notify(control.slots, Slot.FramesPublished);
						timestamp += STEP_MS;
					}
				};
				step(STALL_STEPS + 1);
				expect(stalls).toHaveLength(1);
				await runner.swap(
					defineSketch(() => ({})),
					'http://localhost/swapped.ts',
					undefined,
					{ stage: () => {} },
				);
				// The new scene's clock starts again: the same waiting count needs its own 10 seconds.
				step(STALL_STEPS);
				expect(stalls).toHaveLength(1);
				step(1);
				expect(stalls).toHaveLength(2);
			} finally {
				stopDrawing();
			}
		} finally {
			error.mockRestore();
		}
	});

	it('brings the world up to date for a query in the setup of a swapped scene', async () => {
		let starting: string[] = [];
		const { runner, control, stopDrawing } = await start(
			(_, steps) => {
				starting = steps;
				return {};
			},
			undefined,
			{ drawing: { presentedMs: 16, completedMs: 16 } },
		);
		try {
			Atomics.store(control.slots, Slot.FramesPublished, runner.step(0));
			Atomics.notify(control.slots, Slot.FramesPublished);
			let settled: string[] = [];
			await runner.swap(
				defineSketch(({ scene }) => {
					scene.createGroup();
					const before = starting.length;
					scene.raycastAny([0, 0, 0], [0, 0, -1]);
					settled = starting.slice(before);
					return {};
				}),
				'http://localhost/swapped.ts',
				undefined,
				{ stage: () => {} },
			);
			// The engine has drawn the old scene, and the ray still finds what this setup made.
			expect(settled).toEqual(['beginFrame', 'updateTransforms', 'updateBatches']);
		} finally {
			stopDrawing();
		}
	});

	it('clears the post tables that a swap frees before the textures go', async () => {
		const cleared: string[] = [];
		const { runner, stopDrawing } = await start(() => ({}), undefined, {
			drawing: { presentedMs: 16, completedMs: 16 },
			answers: {
				setGrade: (texture: number) => {
					cleared.push(`grade ${texture}`);
					return 0;
				},
				setLut: (texture: number) => {
					cleared.push(`lut ${texture}`);
					return 0;
				},
			},
		});
		try {
			await runner.swap(
				defineSketch(() => ({})),
				'http://localhost/swapped.ts',
				undefined,
				{
					stage: () => {},
				},
			);
			// The setup's grading and lookup tables go with the scene, so the core names none before
			// the store frees their textures.
			expect(cleared).toContain('grade 0');
			expect(cleared).toContain('lut 0');
		} finally {
			stopDrawing();
		}
	});

	it('warns once, from the first frame in which the grid cells ran out', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			let refused = 0;
			const { runner } = await start(() => ({}), undefined, { cellsRefused: () => refused });
			runner.step(0);
			runner.step(16);
			expect(warn).not.toHaveBeenCalled();
			refused = 1;
			runner.step(32);
			refused = 5;
			runner.step(48);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0]?.[0])).toContain(`all ${C.CELL_MAX} grid cells are in use`);
		} finally {
			warn.mockRestore();
		}
	});

	it("publishes the material table's places each frame, and warns once for each sketch past three quarters", async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			let taken = 700;
			const { runner, control, stopDrawing } = await start(() => ({}), undefined, {
				drawing: { presentedMs: 16, completedMs: 16 },
				answers: { materialsTaken: () => taken, materialsWaiting: () => 3 },
			});
			try {
				let timestamp = 0;
				const step = () => {
					const played = runner.step(timestamp);
					Atomics.store(control.slots, Slot.FramesPublished, played);
					Atomics.notify(control.slots, Slot.FramesPublished);
					timestamp += STEP_MS;
				};
				step();
				expect(Atomics.load(control.slots, Slot.MaterialsTaken)).toBe(700);
				expect(Atomics.load(control.slots, Slot.MaterialsWaiting)).toBe(3);
				expect(warn).not.toHaveBeenCalled();
				taken = 768;
				step();
				taken = 900;
				step();
				expect(Atomics.load(control.slots, Slot.MaterialsTaken)).toBe(900);
				expect(warn).toHaveBeenCalledTimes(1);
				expect(String(warn.mock.calls[0]?.[0])).toContain(
					'the sketch http://localhost/sketch.ts nears the limit of the material table (768 of 1,024 places taken, 3 of them by destroyed materials that objects, batches, levels or the override material still use, or that the frame being recorded may still draw).',
				);
				// A swap's sketch is another sketch, which hears of the table once itself.
				await runner.swap(
					defineSketch(() => ({})),
					'http://localhost/swapped.ts',
					undefined,
					{ stage: () => {} },
				);
				step();
				expect(warn).toHaveBeenCalledTimes(2);
				expect(String(warn.mock.calls[1]?.[0])).toContain('the sketch http://localhost/swapped.ts');
			} finally {
				stopDrawing();
			}
		} finally {
			warn.mockRestore();
		}
	});

	it('checks static objects before the late transform update too, which clears the marks of its setters', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			let skip = false;
			const { runner } = await start(({ scene, time }) => {
				const { core } = scene;
				const mesh = {
					id: 1,
					radius: 1,
					center: [0, 0, 0],
					core,
					drawnWith() {},
				} as unknown as MeshGeometry;
				const material = { id: 1, core } as unknown as Material;
				const crate = scene.createMesh({ name: 'Crate', mesh, material });
				const sign = scene.createMesh({ name: 'Sign', mesh, material });
				return {
					onLateUpdate: () => {
						sign.setPosition(time.frame, 0, 0);
						if (skip) scene.views.positions[crate.slot * 3] = time.frame;
					},
				};
			});
			for (let k = 0; k < 3; k++) runner.step(k * 16);
			expect(error).not.toHaveBeenCalled();
			// A write that skips a setter in the late update shows in the same frame.
			skip = true;
			runner.step(48);
			expect(error).toHaveBeenCalledTimes(1);
			expect(messageOf(error.mock.calls[0]?.[0])).toStartWith(
				'E1110: the position of "Crate" (slot 1) changed without a setter.',
			);
		} finally {
			error.mockRestore();
		}
	});

	it("runs the lighting check when the setup ends, so 'error' fails the start before a frame", async () => {
		let updated = false;
		const failed = start(
			({ scene }) => {
				darkMesh(scene);
				return {
					onUpdate: () => {
						updated = true;
					},
				};
			},
			{ lightingCheck: 'error' },
		);
		await expect(failed).rejects.toThrow("E1439: the scene's lighting check found W1446");
		expect(updated).toBe(false);
	});

	it('checks a change to the light paths before the frame that draws it, and warns once', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		const error = spyOn(console, 'error').mockImplementation(() => {});
		const lighting = () => warn.mock.calls.filter((call) => String(call[0]).includes('W1446'));
		try {
			let shown = false;
			const { runner } = await start(({ scene }) => {
				const crate = darkMesh(scene);
				crate.setVisible(false);
				return {
					onUpdate: () => {
						if (shown) crate.setVisible(true);
					},
				};
			});
			runner.step(0);
			expect(lighting()).toHaveLength(0);
			shown = true;
			for (let k = 1; k <= 3; k++) runner.step(k * 16);
			expect(lighting()).toHaveLength(1);
			expect(String(lighting()[0]?.[0])).toContain('"Crate"');
			expect(error).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
			error.mockRestore();
		}
	});

	it("reports a fault that a frame's change makes with 'error', and draws on", async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			let shown = false;
			const { runner } = await start(
				({ scene }) => {
					const crate = darkMesh(scene);
					crate.setVisible(false);
					return {
						onUpdate: () => {
							if (shown) crate.setVisible(true);
						},
					};
				},
				{ lightingCheck: 'error' },
			);
			runner.step(0);
			expect(error).not.toHaveBeenCalled();
			shown = true;
			for (let k = 1; k <= 3; k++) runner.step(k * 16);
			expect(error).toHaveBeenCalledTimes(1);
			expect(messageOf(error.mock.calls[0]?.[0])).toStartWith(
				"E1439: the scene's lighting check found W1446",
			);
		} finally {
			error.mockRestore();
		}
	});

	it("draws the temporal upscale at the address's ratio on WebGPU alone, whatever the sketch asks", async () => {
		const drawn = async (tier: 'webgpu' | 'webgl2', word: number) => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.Upscale, word);
			let measured = 0;
			let first = 0;
			const { runner, calls } = await start(
				({ quality }) => {
					void quality.set({ minRenderScale: 1, maxRenderScale: 1 });
					first = quality.renderScale;
					return {
						onUpdate() {
							measured = quality.renderScale;
						},
					};
				},
				undefined,
				{ control, capabilities: { ...CAPABILITIES, tier } },
			);
			runner.step(0);
			runner.step(16);
			return {
				taa: calls.filter((call) => call[0] === 'setTaa'),
				scale: calls.find((call) => call[0] === 'recordFrame')?.[4],
				scaling: calls.filter((call) => call[0] === 'setRenderScaling').at(-1)?.[1],
				measured: [first, measured],
			};
		};
		// The sketch measures by the canvas, so its trees keep their distances to the flat cards.
		expect(await drawn('webgpu', 1630)).toEqual({
			taa: [['setTaa', 900, true, false, 3, true, 1]],
			scale: 613,
			scaling: true,
			measured: [1, 1],
		});
		// Levels for the smaller picture go on to the core, and the sketch then measures by it too.
		expect((await drawn('webgpu', 1410 + UPSCALE_SMALL)).taa[0]?.[6]).toBe(5);
		expect((await drawn('webgpu', 1410 + UPSCALE_SMALL)).measured[1]).toBe(0.709);
		expect((await drawn('webgpu', 1410 + UPSCALE_FINER)).taa[0]?.[6]).toBe(1);
		expect(await drawn('webgl2', 1630)).toEqual({
			taa: [],
			scale: 1000,
			scaling: false,
			measured: [1, 1],
		});
		// FXAA draws the same smaller picture and keeps no history.
		expect(await drawn('webgpu', 1630 + UPSCALE_PLAIN)).toEqual({
			taa: [],
			scale: 613,
			scaling: true,
			measured: [1, 0.613],
		});
		expect((await drawn('webgpu', 0)).taa).toEqual([]);
	});

	it("draws at the range's highest render scale, and lets the core scale while the scale can drop", async () => {
		const { runner, calls } = await start(() => ({}));
		runner.step(0);
		expect(calls.find((call) => call[0] === 'setRenderScaling')).toEqual([
			'setRenderScaling',
			true,
		]);
		const record = calls.find((call) => call[0] === 'recordFrame');
		expect(record?.[4]).toBe(1000);
	});

	it("gives the core the preset's shadow filter, far cascade interval, moving casters, soft samples, kept still casters, height-map steps and cascade blend, and each change", async () => {
		const { runner, calls } = await start(({ quality }) => ({
			onUpdate: () => {
				quality.set({
					shadowFilter: 3,
					farCascadeInterval: 1,
					followMovingCasters: false,
					softShadowSamples: 32,
					keepStillShadows: true,
					shadowCascadeBlend: 0.2,
				});
			},
		}));
		const shadowCalls = () => calls.filter((call) => call[0] === 'setShadowQuality');
		expect(shadowCalls()).toEqual([['setShadowQuality', 5, 3, true, 16, false, 20, 0.1, 72]]);
		runner.step(0);
		expect(shadowCalls().at(-1)).toEqual(['setShadowQuality', 3, 1, false, 32, true, 20, 0.2, 72]);
	});

	it('gives the core the memory within which the cascades keep their still casters', async () => {
		const limits: unknown[] = [];
		for (const preset of ['low', 'medium', 'high', 'ultra'] as const) {
			const quality: QualityStart = { ...MEDIUM, preset, settings: presetSettings(preset) };
			const { calls } = await start(() => ({}), undefined, { quality });
			const call = calls.findLast((call) => call[0] === 'setShadowQuality');
			limits.push([call?.[5], call?.at(-1)]);
		}
		expect(limits).toEqual([
			[false, 16],
			[false, 72],
			[true, 256],
			[true, Number.POSITIVE_INFINITY],
		]);
	});

	it("gives the core each preset's leaf card size and the pixel ratio that it counts up to", async () => {
		const cards = async (preset: 'low' | 'medium' | 'high' | 'ultra') => {
			const quality: QualityStart = { ...MEDIUM, preset, settings: presetSettings(preset) };
			const { calls, context, runner } = await start(() => ({}), undefined, { quality });
			const last = () => calls.findLast((call) => call[0] === 'setLevelQuality')?.slice(-2);
			const first = last();
			await context.quality.set({ cardPixelRatio: 1.5 });
			runner.step(0);
			return [first, last()];
		};
		expect(await cards('low')).toEqual([
			[24, 1],
			[24, 1.5],
		]);
		for (const preset of ['medium', 'high'] as const)
			expect([preset, await cards(preset)]).toEqual([
				preset,
				[
					[12, 2],
					[12, 1.5],
				],
			]);
		expect((await cards('ultra'))[0]).toEqual([12, 1]);
	});

	it("moves the canvas to the lower preset's anti-aliasing mode when a check lowers Ultra", async () => {
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, preset: 'ultra', settings: presetSettings('ultra', GOVERNED) },
		});
		const moves = () => calls.filter((call) => call[0] === 'setCanvasOutput');
		expect(moves()).toEqual([]);
		// The check's step is the runner's own, not part of a sketch's quality API.
		const quality = context.quality as unknown as SketchQuality;
		await quality.step(undefined, 'low');
		runner.step(1000 / 60);
		expect(moves()).toEqual([['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_FXAA, false]]);
	});

	it("moves the canvas to Ultra's MSAA and back when the sketch changes the preset", async () => {
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, preset: 'high', settings: presetSettings('high', GOVERNED) },
		});
		const modes = () =>
			calls.filter((call) => call[0] === 'setCanvasOutput').map(([, , antialias]) => antialias);
		// The test's device starts with MSAA, which High's own mode replaces.
		runner.step(0);
		expect(modes()).toEqual([C.ANTIALIAS_FXAA]);
		calls.length = 0;
		await context.quality.setPreset('ultra');
		expect(context.quality.settings.antialias).toBe('msaa');
		runner.step(1000 / 60);
		expect(modes()).toEqual([C.ANTIALIAS_MSAA]);
		await context.quality.setPreset('high');
		expect(context.quality.settings.antialias).toBe('fxaa');
		runner.step(2000 / 60);
		expect(modes()).toEqual([C.ANTIALIAS_MSAA, C.ANTIALIAS_FXAA]);
	});

	it('keeps the HDR color that an effect moved an 8-bit start to when a check lowers Ultra to FXAA', async () => {
		const { runner, context, calls } = await start(
			({ quality, materials }) => {
				quality.set({ subsurfaceSamples: 11 });
				materials.standard({ subsurfaceRadius: 0.01 });
				return {};
			},
			undefined,
			{
				quality: { ...MEDIUM, preset: 'ultra', settings: presetSettings('ultra', GOVERNED) },
				device: {
					sceneColor: FORMAT_CANVAS,
					antialias: C.ANTIALIAS_MSAA,
					effectsSceneColor: FORMAT_RGBA16_FLOAT,
					effectsAntialias: C.ANTIALIAS_FXAA,
				},
				answers: { createMaterial: () => 1 },
			},
		);
		const moves = () => calls.filter((call) => call[0] === 'setCanvasOutput');
		runner.step(0);
		expect(moves()).toEqual([['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_FXAA, false]]);
		const quality = context.quality as unknown as SketchQuality;
		await quality.step(undefined, 'low');
		expect(context.quality.settings.antialias).toBe('fxaa');
		runner.step(1000 / 60);
		runner.step(2000 / 60);
		expect(moves()).toEqual([['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_FXAA, false]]);
	});

	it("draws the preset's contact shadows and bounce light, and neither once the page leaves out the screen's light", async () => {
		const settings = { ...presetSettings('high'), contactShadowSteps: 8, bounceRays: 8 } as const;
		const quality: QualityStart = { ...MEDIUM, preset: 'high', settings };
		const steps = async (device: Partial<CoreDevice>) => {
			const { calls } = await start(() => ({}), undefined, { quality, device });
			const last = (name: string) => calls.findLast((call) => call[0] === name)?.[1];
			return [last('setContactSteps'), last('setBounceRays')];
		};
		expect(await steps({})).toEqual([8, 8]);
		expect(await steps({ leaveOut: ['environment'] })).toEqual([8, 8]);
		expect(await steps({ leaveOut: ['screen_light'] })).toEqual([0, 0]);
	});

	it("moves an 8-bit device to HDR color for High's light only where that light draws", async () => {
		const eightBit = { sceneColor: FORMAT_CANVAS, antialias: C.ANTIALIAS_MSAA };
		const moves = (calls: unknown[][]) => calls.filter((call) => call[0] === 'setCanvasOutput');
		const answers = { createMaterial: () => 1 };
		for (const tier of ['webgpu', 'webgl2'] as const) {
			const high: QualityStart = {
				...MEDIUM,
				preset: 'high',
				settings: presetSettings('high', PAGE_MSAA, tier),
				options: PAGE_MSAA,
			};
			// High's bounce light draws in a scene without a light probe grid.
			const bounce = await start(() => ({}), undefined, { quality: high, device: eightBit });
			bounce.runner.step(0);
			expect([tier, moves(bounce.calls).length]).toEqual([tier, 1]);
			// A light probe grid replaces the bounce light, and the blur spreads only a material that
			// scatters, so a scene with the grid moves once its first such material is made.
			const grid = await start(() => ({}), undefined, { quality: high, device: eightBit, answers });
			Object.defineProperty(grid.context.scene, 'probeGridOn', { get: () => true });
			grid.runner.step(0);
			expect([tier, moves(grid.calls).length]).toEqual([tier, 0]);
			grid.context.materials.standard({ subsurfaceRadius: 0.01 });
			grid.runner.step(1000 / 60);
			grid.runner.step(2000 / 60);
			expect([tier, moves(grid.calls).length]).toEqual([tier, 1]);
			// A page that leaves out the screen's light draws no bounce light either.
			const leftOut = { ...eightBit, leaveOut: ['screen_light'] as const };
			const plain = await start(() => ({}), undefined, { quality: high, device: leftOut });
			plain.runner.step(0);
			plain.runner.step(1000 / 60);
			expect([tier, moves(plain.calls).length]).toEqual([tier, 0]);
		}
	});

	it("draws no bounce light at WebGL2's Medium, so an 8-bit device keeps its MSAA", async () => {
		const eightBit = { sceneColor: FORMAT_CANVAS, antialias: C.ANTIALIAS_MSAA };
		const medium: QualityStart = {
			...MEDIUM_MSAA,
			settings: presetSettings('medium', PAGE_MSAA, 'webgl2'),
		};
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: medium,
			device: eightBit,
		});
		runner.step(0);
		runner.step(1000 / 60);
		expect(context.quality.settings.bounceRays).toBe(0);
		expect(calls.filter((call) => call[0] === 'setCanvasOutput')).toEqual([]);
	});

	it('moves an 8-bit device to HDR color for a blur that the page or the sketch gives, once a material scatters', async () => {
		const eightBit = { sceneColor: FORMAT_CANVAS, antialias: C.ANTIALIAS_MSAA };
		const moves = (calls: unknown[][]) => calls.filter((call) => call[0] === 'setCanvasOutput');
		const answers = { createMaterial: () => 1 };
		const chosen = await start(() => ({}), undefined, {
			quality: MEDIUM_MSAA,
			device: eightBit,
			answers,
		});
		chosen.runner.step(0);
		chosen.context.quality.set({ subsurfaceSamples: 11 });
		chosen.runner.step(1000 / 60);
		expect(moves(chosen.calls)).toEqual([]);
		chosen.context.materials.standard({ subsurfaceRadius: 0.01 });
		chosen.runner.step(2000 / 60);
		chosen.runner.step(3000 / 60);
		expect(moves(chosen.calls)).toEqual([
			['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_MSAA, false],
		]);
		const page = await start(
			(context) => {
				context.materials.standard({ subsurfaceRadius: 0.01 });
				return {};
			},
			undefined,
			{
				quality: {
					...MEDIUM,
					settings: { ...MEDIUM_MSAA.settings, subsurfaceSamples: 17 },
					options: { ...PAGE_MSAA, subsurfaceSamples: 17 },
				},
				device: eightBit,
				answers,
			},
		);
		page.runner.step(0);
		expect(moves(page.calls)).toHaveLength(1);
	});

	it('moves an 8-bit device to HDR color in the frame whose update makes a material that blends, lets light through or is a decal', async () => {
		const eightBit = { sceneColor: FORMAT_CANVAS, antialias: C.ANTIALIAS_MSAA };
		const moves = (calls: unknown[][]) => calls.filter((call) => call[0] === 'setCanvasOutput');
		const answers = { createMaterial: () => 1 };
		const makers: [string, (materials: SketchContext['materials']) => void, number][] = [
			['an opaque material', (materials) => materials.standard({}), 0],
			['a material that blends', (materials) => materials.standard({ alphaMode: 'blend' }), 1],
			[
				'a material of additive blending',
				(materials) => materials.unlit({ alphaMode: 'blend', blending: 'additive' }),
				1,
			],
			[
				'a material that lets light through',
				(materials) => materials.standard({ transmission: 1 }),
				1,
			],
			['a shadow catcher', (materials) => materials.shadowCatcher(), 1],
			['a decal', (materials) => materials.decal(), 1],
		];
		for (const [name, make, expected] of makers) {
			let now = false;
			const { runner, calls, control } = await start(
				({ materials }) => ({
					onUpdate: () => {
						if (now) make(materials);
						now = false;
					},
				}),
				undefined,
				{ quality: MEDIUM_MSAA, device: eightBit, answers },
			);
			runner.step(0);
			expect([name, moves(calls).length]).toEqual([name, 0]);
			now = true;
			const frame = runner.step(1000 / 60);
			expect([name, moves(calls).length]).toEqual([name, expected]);
			if (expected === 0) continue;
			// The frame that moves records with the new targets, and holds until its pipelines are built.
			expect(calls.findLast((call) => call[0] === 'recordFrame')?.[5]).toBe(0);
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(frame);
		}
	});

	it('moves an 8-bit device to HDR color once screen-space reflections draw', async () => {
		const eightBit = { sceneColor: FORMAT_CANVAS, antialias: C.ANTIALIAS_MSAA };
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: MEDIUM_MSAA,
			device: eightBit,
		});
		const moves = () => calls.filter((call) => call[0] === 'setCanvasOutput');
		context.quality.set({ ssrScale: 0 });
		context.post.set({ ssr: {} });
		runner.step(0);
		expect(moves()).toEqual([]);
		context.quality.set({ ssrScale: 0.5 });
		runner.step(1000 / 60);
		expect(moves()).toEqual([['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_MSAA, false]]);
	});

	it('moves an 8-bit device to HDR color in the frame whose update sets a sky layer', async () => {
		const eightBit = { sceneColor: FORMAT_CANVAS, antialias: C.ANTIALIAS_MSAA };
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: MEDIUM_MSAA,
			device: eightBit,
		});
		const moves = () => calls.filter((call) => call[0] === 'setCanvasOutput');
		runner.step(0);
		expect(moves()).toEqual([]);
		context.scene.setSkyLayer(
			{
				name: 'test-layer',
				frame: 'background',
				kind: 'draw',
				provides: ['sky'],
				views: ['main', 'scenePass', 'reflection'],
			},
			{
				wgsl: { kind: 'skyLayer', variants: {}, map: {} } as unknown as Parameters<
					typeof context.scene.setSkyLayer
				>[1]['wgsl'],
			},
		);
		runner.step(1000 / 60);
		expect(moves()).toEqual([['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_MSAA, false]]);
	});

	it("moves compatibility mode to HDR color with FXAA where the settings march the sky's clouds, for good", async () => {
		const msaa: SceneOutput = {
			...output,
			sceneColor: FORMAT_CANVAS,
			effectsSceneColor: FORMAT_RGBA16_FLOAT,
			effectsAntialias: C.ANTIALIAS_FXAA,
		};
		const compat = { ...msaa, outputs: { ...outputsOf(msaa), msaa } };
		const moved = ['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_FXAA, false];
		const begin = async () => {
			const started = await start(() => ({}), undefined, {
				quality: MEDIUM_MSAA,
				device: compat,
			});
			// A light probe grid replaces High's bounce light, so only the clouds can move the output.
			Object.defineProperty(started.context.scene, 'probeGridOn', { get: () => true });
			const moves = () => started.calls.filter((call) => call[0] === 'setCanvasOutput');
			return { ...started, moves };
		};
		// Medium draws the flat cloud layer, and High's march over a clear sky draws no cloud.
		const clear = await begin();
		clear.context.scene.setBackground({ sky: { cloudCoverage: 0 } });
		clear.runner.step(0);
		void clear.context.quality.setPreset('high');
		clear.runner.step(1000 / 60);
		expect(clear.context.quality.preset).toBe('high');
		expect(clear.moves()).toEqual([]);
		// High's march over clouds moves in the frame that applies the preset, which holds until the
		// new pipelines are built, and a step down to Medium keeps HDR color.
		const cloudy = await begin();
		cloudy.context.scene.setBackground({ sky: { cloudCoverage: 0.5 } });
		cloudy.runner.step(0);
		expect(cloudy.moves()).toEqual([]);
		void cloudy.context.quality.setPreset('high');
		const frame = cloudy.runner.step(1000 / 60);
		expect(cloudy.moves()).toEqual([moved]);
		expect(Atomics.load(cloudy.control.slots, Slot.PipelineHold)).toBe(frame);
		void cloudy.context.quality.setPreset('medium');
		cloudy.runner.step(2000 / 60);
		cloudy.runner.step(3000 / 60);
		expect(cloudy.context.quality.preset).toBe('medium');
		expect(cloudy.moves()).toEqual([moved]);
		// A sketch's own steps turn the march on during play too.
		const stepped = await begin();
		stepped.context.scene.setBackground({ atmosphere: { cloudCoverage: 0.5 } });
		stepped.runner.step(0);
		stepped.context.quality.set({ cloudSteps: 16 });
		stepped.runner.step(1000 / 60);
		expect(stepped.moves()).toEqual([moved]);
	});

	it("keeps HDR color that High's light moved to, through a change to Medium", async () => {
		// Compatibility mode's MSAA keeps the 8-bit path, and its effects draw HDR color with FXAA.
		const msaa: SceneOutput = {
			...output,
			sceneColor: FORMAT_CANVAS,
			effectsSceneColor: FORMAT_RGBA16_FLOAT,
			effectsAntialias: C.ANTIALIAS_FXAA,
		};
		const compat = { ...msaa, outputs: { ...outputsOf(msaa), msaa } };
		const high: QualityStart = {
			...MEDIUM_MSAA,
			preset: 'high',
			settings: presetSettings('high', PAGE_MSAA),
		};
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: high,
			device: compat,
		});
		const moves = () => calls.filter((call) => call[0] === 'setCanvasOutput');
		runner.step(0);
		expect(moves()).toEqual([['setCanvasOutput', FORMAT_RGBA16_FLOAT, C.ANTIALIAS_FXAA, false]]);
		void context.quality.setPreset('medium');
		runner.step(1000 / 60);
		runner.step(2000 / 60);
		expect(context.quality.preset).toBe('medium');
		expect(moves()).toHaveLength(1);
	});

	it("gives new directional lights the preset's shadow cascades, map size and hero tile size", async () => {
		const { calls } = await start(() => ({}));
		const medium = presetSettings('medium');
		expect(calls.filter((call) => call[0] === 'setLightDefault')).toEqual([
			['setLightDefault', C.LIGHT_VALUE_SHADOW_CASCADES, medium.shadowCascades],
			['setLightDefault', C.LIGHT_VALUE_SHADOW_MAP_SIZE, medium.shadowMapSize],
			['setLightDefault', C.LIGHT_VALUE_HERO_SIZE, medium.heroTileSize],
		]);
	});

	it('tells the core once, before the next frame records, that new versions of pipelines took over', async () => {
		const { runner, calls, control } = await start(() => ({}));
		const step = (time: number) => {
			calls.length = 0;
			runner.step(time);
			return calls
				.map(([name]) => name)
				.filter((name) => /pipelinesReplaced|recordFrame/.test(`${name}`));
		};
		expect(step(0)).toEqual(['recordFrame']);
		Atomics.store(control.slots, Slot.PipelinesReplaced, 2);
		expect(step(1000 / 60)).toEqual(['pipelinesReplaced', 'recordFrame']);
		expect(step(2000 / 60)).toEqual(['recordFrame']);
	});

	it('draws the frame being drawn at a range that the sketch fixes in its update', async () => {
		const { runner, calls } = await start(({ quality }) => ({
			onUpdate: () => {
				quality.set({ minRenderScale: 0.5, maxRenderScale: 0.5 });
				expect(quality.renderScale).toBe(0.5);
			},
		}));
		runner.step(0);
		const records = calls.filter((call) => call[0] === 'recordFrame');
		expect(records.map((call) => call[4])).toEqual([500]);
		expect(calls.filter((call) => call[0] === 'setRenderScaling').at(-1)).toEqual([
			'setRenderScaling',
			true,
		]);
	});

	it('draws at the highest render scale with the settings as set while the governor is off', async () => {
		const { runner, calls, context } = await start(({ quality }) => {
			quality.set({ minRenderScale: 0.5, maxRenderScale: 0.75, governor: false });
			return {};
		});
		runner.step(0);
		const scaling = () => calls.filter((call) => call[0] === 'setRenderScaling').at(-1);
		expect(scaling()).toEqual(['setRenderScaling', true]);
		expect(calls.find((call) => call[0] === 'recordFrame')?.[4]).toBe(750);
		context.quality.set({ maxRenderScale: 1 });
		expect(scaling()).toEqual(['setRenderScaling', false]);
		const { governor, settings } = context.quality;
		expect([governor.steps, governor.shadowFilter, governor.farCascadeInterval]).toEqual([
			0,
			settings.shadowFilter,
			settings.farCascadeInterval,
		]);
	});

	it('builds the watch for lasting headroom with the rule of its GPU path', async () => {
		// WebGL2 reads a frame that the GPU finishes past the line as a whole frame, so its watch
		// counts the frames within the line. WebGPU reads exact delays and judges their mean. A window
		// of 8 light frames and 7 heavy ones has a light median and a heavy mean.
		const budgetUs = 16_667;
		const frames = 15;
		const late = 7;
		const delayUs = ((frames - late) * 6000 + late * 16_600) / frames;
		const roomMs = 1000;
		const marked: Partial<Record<EngineCapabilities['tier'], boolean>> = {};
		for (const tier of ['webgl2', 'webgpu', 'webgpu-compat'] as const) {
			const updates: QualityUpdate[] = [];
			const { runner } = await start(() => ({}), undefined, {
				quality: { ...MEDIUM, roomMs },
				capabilities: { ...CAPABILITIES, tier },
				updates,
			});
			const loop = (runner as unknown as { governorLoop: { headroom?: HeadroomWatch } })
				.governorLoop;
			// The watch loads on its own, after the start.
			while (!loop.headroom) await Bun.sleep(1);
			const { headroom } = loop;
			for (let now = WINDOW_MS; now <= roomMs + WINDOW_MS; now += WINDOW_MS)
				headroom.judge(now, budgetUs, delayUs, budgetUs, true, frames, late, 0, 0);
			marked[tier] = updates.some((update) => update.room === true);
		}
		expect(marked).toEqual({ webgl2: true, webgpu: false, 'webgpu-compat': false });
	});

	it("starts in the lowest tier as the page asks, at the tier's scale", async () => {
		const tier = lowestTierSettings('webgpu');
		const { runner, calls, context } = await start(() => ({}), undefined, {
			quality: {
				...MEDIUM,
				settings: { ...MEDIUM.settings, ...tier },
				options: tier,
				lowest: true,
			},
		});
		runner.step(0);
		expect(context.quality.governor.lowest).toBe(true);
		expect(context.quality.settings.castShadows).toBe(true);
		expect(context.quality.settings.bloom).toBe(false);
		expect(context.quality.settings.minRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(calls.find((call) => call[0] === 'recordFrame')?.[4]).toBe(333);
	});

	it('keeps a render-scale floor that the sketch sets itself in a page that starts in the lowest tier', async () => {
		const tier = lowestTierSettings('webgpu');
		const { runner, calls, context } = await start(
			({ quality }) => {
				quality.set({ minRenderScale: 1 });
				return {};
			},
			undefined,
			{
				quality: {
					...MEDIUM,
					settings: { ...MEDIUM.settings, ...tier },
					options: tier,
					lowest: true,
				},
			},
		);
		runner.step(0);
		runner.step(1000 / 60);
		// The tier's cuts stay, and the sketch's floor wins over its cap of the scale.
		expect(context.quality.governor.lowest).toBe(true);
		expect(context.quality.settings.castShadows).toBe(true);
		expect(context.quality.settings.minRenderScale).toBe(1);
		expect(calls.filter((call) => call[0] === 'recordFrame').at(-1)?.[4]).toBe(1000);
	});

	it('keeps a render-scale floor that the sketch sets itself while the governor holds the lowest tier, and after it', async () => {
		const { runner, calls, context } = await start(() => ({}));
		const governor = governorOf(runner);
		governor.enterLowest(0);
		runner.step(0);
		expect(context.quality.settings.minRenderScale).toBe(LOWEST_TIER_SCALE);
		await context.quality.set({ minRenderScale: 1 });
		runner.step(1000 / 60);
		expect(context.quality.governor.lowest).toBe(true);
		expect(context.quality.settings.castShadows).toBe(true);
		expect(context.quality.settings.minRenderScale).toBe(1);
		expect(calls.filter((call) => call[0] === 'recordFrame').at(-1)?.[4]).toBe(1000);
		governor.exitLowest(0);
		runner.step(2000 / 60);
		expect(context.quality.governor.lowest).toBe(false);
		expect(context.quality.settings.castShadows).toBe(MEDIUM.settings.castShadows);
		expect(context.quality.settings.minRenderScale).toBe(1);
	});

	/** Writes a canvas of `ratio` device pixels per CSS pixel, as the page does on a resize. */
	const writeRatio = ({ slots, slotFloats }: ReturnType<typeof controlViews>, ratio: number) => {
		slotFloats[Slot.PixelRatio] = ratio;
		Atomics.add(slots, Slot.ResizeSerial, 1);
	};
	const scaleOf = (calls: readonly unknown[][]) =>
		calls.filter((call) => call[0] === 'recordFrame').at(-1)?.[4];

	it('holds the pixel floor in the lowest tier, and follows the pixel ratio of the canvas', async () => {
		const control = controlViews(createControlBuffer(false));
		const { runner, calls, context } = await start(
			({ quality }) => {
				quality.set({ minPixelRatio: 1, governor: true });
				return {};
			},
			undefined,
			{ control },
		);
		const governor = governorOf(runner);
		writeRatio(control, 2);
		runner.step(0);
		expect(governor.low).toBe(600);
		governor.enterLowest(0);
		runner.step(0);
		expect(context.quality.governor.lowest).toBe(true);
		expect(context.quality.settings.minRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(governor.low).toBe(500);
		writeRatio(control, 1);
		runner.step(1000 / 60);
		expect([governor.low, scaleOf(calls)]).toEqual([1000, 1000]);
		expect(calls.filter((call) => call[0] === 'setRenderScaling').at(-1)).toEqual([
			'setRenderScaling',
			false,
		]);
		writeRatio(control, 3);
		runner.step(2000 / 60);
		expect(governor.low).toBe(334);
	});

	for (const [why, afterCrashes, scale] of [
		['a switch raises it to the pixel floor', false, 500],
		['crashes keeps the small picture', true, 333],
	] as const)
		it(`starts in the lowest tier with a pixel floor: a start after ${why}`, async () => {
			const tier = { ...lowestTierSettings('webgpu'), minPixelRatio: 1 };
			const control = controlViews(createControlBuffer(false));
			const { runner, calls } = await start(() => ({}), undefined, {
				control,
				quality: {
					...MEDIUM,
					settings: { ...MEDIUM.settings, ...tier },
					options: tier,
					lowest: true,
					afterCrashes,
				},
			});
			writeRatio(control, 2);
			runner.step(0);
			expect(scaleOf(calls)).toBe(scale);
		});

	it("gives every preset the page's own options back once a start in the tier has ended", async () => {
		const optionsAfterTier = { minPixelRatio: 1, depthPrepass: true };
		const options = { ...optionsAfterTier, ...lowestTierSettings('webgl2') };
		const { runner, context } = await start(() => ({}), undefined, {
			quality: {
				...MEDIUM,
				settings: { ...MEDIUM.settings, ...options },
				options,
				optionsAfterTier,
				lowest: true,
				afterCrashes: true,
			},
		});
		governorOf(runner).exitLowest(0);
		runner.step(0);
		expect(context.quality.settings).toMatchObject({ maxRenderScale: 1, depthPrepass: true });
		void context.quality.setPreset('low');
		expect(context.quality.settings).toMatchObject({
			minPixelRatio: 1,
			maxRenderScale: 1,
			depthPrepass: true,
		});
	});

	it('draws the small picture after a lost GPU in a start whose switch asked for the tier', async () => {
		const tier = { ...lowestTierSettings('webgl2'), minPixelRatio: 1 };
		const { runner, calls } = await start(() => ({}), undefined, {
			quality: {
				...MEDIUM,
				settings: { ...MEDIUM.settings, ...tier, governor: true },
				options: tier,
				lowest: true,
			},
		});
		runner.step(0);
		expect(scaleOf(calls)).toBe(500);
		(runner as unknown as { lowerAfterLoss(level: number): void }).lowerAfterLoss(1);
		runner.step(1000 / 60);
		expect(scaleOf(calls)).toBe(333);
	});

	it('tells the page how frames will draw before the first one', async () => {
		const control = controlViews(createControlBuffer(false));
		await start(
			({ quality }) => {
				quality.set({ maxRenderScale: 0.8 });
				return {};
			},
			undefined,
			{ control },
		);
		expect(Atomics.load(control.slots, Slot.RenderScale)).toBe(800);
		expect(Atomics.load(control.slots, Slot.Antialias)).toBe(C.ANTIALIAS_FXAA);
	});

	it('tells the page what the newest frame drew with', async () => {
		const control = controlViews(createControlBuffer(false));
		const { runner } = await start(() => ({}), undefined, { control });
		const { slots } = control;
		const governor = governorOf(runner);
		runner.step(0);
		const drawn = () => [Atomics.load(slots, Slot.Antialias), Atomics.load(slots, Slot.LowestTier)];
		expect(drawn()).toEqual([C.ANTIALIAS_FXAA, 0]);
		governor.enterLowest(0);
		runner.step(1000 / 60);
		expect(drawn()).toEqual([C.ANTIALIAS_FXAA, 1]);
	});

	it('turns the depth prepass on and off during play, with no new preset', async () => {
		const { runner, calls, context } = await start(() => ({}));
		runner.step(0);
		const prepass = () => calls.filter((call) => call[0] === 'setDepthPrepass').at(-1);
		expect(prepass()).toEqual(['setDepthPrepass', false]);
		await context.quality.set({ depthPrepass: true });
		expect(prepass()).toEqual(['setDepthPrepass', true]);
		expect(context.quality.settings.depthPrepass).toBe(true);
		await context.quality.set({ depthPrepass: false });
		expect(prepass()).toEqual(['setDepthPrepass', false]);
	});

	it("applies the lowest tier's cuts on entry, and gives the settings back on its exit", async () => {
		const { runner, context, calls } = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, settings: { ...MEDIUM.settings, depthPrepass: true } },
		});
		const levels = () => {
			const call = calls.findLast((entry) => entry[0] === 'setLevelQuality');
			return call?.slice(-4);
		};
		const governor = governorOf(runner);
		governor.enterLowest(0);
		runner.step(0);
		expect(context.quality.governor.lowest).toBe(true);
		expect(context.quality.preset).toBe('medium');
		expect(context.quality.settings.castShadows).toBe(true);
		expect(context.quality.settings.bloom).toBe(false);
		expect(context.quality.settings.minRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(context.quality.settings.lodThreshold).toBe(16);
		expect(context.quality.settings.cardThinning).toBe(64);
		expect(context.quality.settings.lodShadowThreshold).toBe(16);
		expect(context.quality.settings.depthPrepass).toBe(false);
		// The core gets the tier's thresholds, and its leaf cards thin at their product.
		expect(levels()).toEqual([16, 16, 1024, MEDIUM.settings.cardPixelRatio]);
		governor.exitLowest(0);
		runner.step(0);
		expect(context.quality.governor.lowest).toBe(false);
		expect(context.quality.settings.castShadows).toBe(MEDIUM.settings.castShadows);
		expect(context.quality.settings.bloom).toBe(MEDIUM.settings.bloom);
		expect(context.quality.settings.minRenderScale).toBe(MEDIUM.settings.minRenderScale);
		expect(context.quality.settings.lodThreshold).toBe(MEDIUM.settings.lodThreshold);
		expect(context.quality.settings.cardThinning).toBe(MEDIUM.settings.cardThinning);
		expect(context.quality.settings.lodShadowThreshold).toBe(MEDIUM.settings.lodShadowThreshold);
		expect(context.quality.settings.depthPrepass).toBe(true);
		expect(levels()).toEqual([
			MEDIUM.settings.lodThreshold,
			MEDIUM.settings.lodShadowThreshold,
			MEDIUM.settings.cardThinning * MEDIUM.settings.lodThreshold,
			MEDIUM.settings.cardPixelRatio,
		]);
	});

	it('gives back what the sketch chose in the lowest tier, where the cuts won meanwhile', async () => {
		const { runner, context } = await start(() => ({}));
		const governor = governorOf(runner);
		governor.enterLowest(0);
		runner.step(0);
		void context.quality.set({
			shadowFilter: 3,
			farCascadeInterval: 1,
			followMovingCasters: false,
			bloom: true,
			maxRenderScale: 0.5,
		});
		runner.step(1000 / 60);
		expect(context.quality.settings).toMatchObject({ shadowFilter: 1, bloom: false });
		governor.exitLowest(0);
		runner.step(2000 / 60);
		expect(context.quality.settings).toMatchObject({
			shadowFilter: 3,
			farCascadeInterval: 1,
			followMovingCasters: false,
			bloom: true,
			minRenderScale: 0.5,
			maxRenderScale: 0.5,
		});
	});

	it('keeps what the sketch sets right after it turned the governor off in the lowest tier', async () => {
		const { runner, context } = await start(() => ({}));
		governorOf(runner).enterLowest(0);
		runner.step(0);
		void context.quality.set({ governor: false });
		void context.quality.set({ shadowFilter: 3, bloom: false, reflectionScale: 1 });
		runner.step(1000 / 60);
		expect(context.quality.governor.lowest).toBe(false);
		expect(context.quality.settings).toMatchObject({
			shadowFilter: 3,
			bloom: false,
			reflectionScale: 1,
			farCascadeInterval: MEDIUM.settings.farCascadeInterval,
		});
	});

	for (const [why, lowestYields, small] of [
		['the engine chose', true, false],
		['a small tablet chose', true, true],
		["the page's switch asked for", false, false],
	] as const)
		it(`lets a sketch that keeps the tier out leave a start that ${why}: ${lowestYields}`, async () => {
			const tier = lowestTierSettings('webgpu', small);
			const { runner, calls, context } = await start(
				() => ({}),
				{ lowestTier: false },
				{
					quality: {
						...MEDIUM,
						settings: { ...MEDIUM.settings, ...tier },
						options: tier,
						optionsAfterTier: {},
						lowest: true,
						lowestYields,
					},
				},
			);
			runner.step(0);
			expect(context.quality.governor.lowest).toBe(!lowestYields);
			expect(context.quality.settings.shadowFilter).toBe(
				lowestYields ? MEDIUM.settings.shadowFilter : 1,
			);
			const scale = calls.find((call) => call[0] === 'recordFrame')?.[4];
			expect(scale).toBe(lowestYields ? 1000 : 333);
		});

	/** Runs `play` on a start in the lowest tier, or outside it, with a function that swaps scenes. */
	async function withSwaps(
		quality: Partial<QualityStart>,
		play: (run: {
			/** Draws a frame, which the thread that draws takes. */
			step(): void;
			governor: ReturnType<typeof governorOf>;
			slots: Int32Array;
			swap(lowestTier: boolean): Promise<void>;
			scale(): unknown;
			context: SketchContext;
		}) => Promise<void>,
	): Promise<void> {
		const { runner, calls, context, control, stopDrawing } = await start(() => ({}), undefined, {
			capabilities: { ...CAPABILITIES, tier: 'webgpu' },
			drawing: { presentedMs: 16, completedMs: 16 },
			quality: { ...MEDIUM, ...quality },
		});
		const step = () => Atomics.store(control.slots, Slot.FramesPublished, runner.step(0));
		try {
			step();
			await play({
				step,
				governor: governorOf(runner),
				slots: control.slots,
				swap: async (lowestTier) => {
					await runner.swap(
						defineSketch(() => ({}), { lowestTier }),
						'http://localhost/swapped.ts',
						undefined,
						{ stage: () => {} },
					);
				},
				scale: () => calls.filter((call) => call[0] === 'recordFrame').at(-1)?.[4],
				context,
			});
		} finally {
			stopDrawing();
		}
	}
	const LOW = { preset: 'low', settings: presetSettings('low', GOVERNED, 'webgpu') } as const;
	/** A small tablet's start in the tier, which the engine chose or the page's switch asked for. */
	const tierStart = (lowestYields: boolean): Partial<QualityStart> => {
		const tier = { ...GOVERNED, ...lowestTierSettings('webgpu', true) };
		return {
			preset: LOW.preset,
			settings: { ...LOW.settings, ...tier },
			options: tier,
			optionsAfterTier: GOVERNED,
			lowest: true,
			lowestYields,
			smallTablet: true,
		};
	};

	for (const [why, lowestYields, scale] of [
		['a small tablet chose', true, 1000],
		["the page's switch asked for", false, 500],
	] as const)
		it(`lets a swap to a sketch that keeps the tier out leave a tier that ${why}: ${lowestYields}`, () =>
			withSwaps(tierStart(lowestYields), async (run) => {
				expect(run.scale()).toBe(500);
				await run.swap(false);
				expect(run.governor.lowest).toBe(!lowestYields);
				expect(run.scale()).toBe(scale);
			}));

	for (const [where, quality] of [
		['that started in it', tierStart(true)],
		['whose governor entered it', { ...LOW, smallTablet: true }],
	] as const)
		it(`starts a small tablet ${where} in the tier again at each swap back from a sketch that ended it`, () =>
			withSwaps(quality, async (run) => {
				if (!run.governor.lowest) run.governor.enterLowest(0);
				run.step();
				for (let round = 0; round < 2; round++) {
					await run.swap(false);
					await run.swap(false);
					expect([run.governor.lowest, run.scale()]).toEqual([false, 1000]);
					await run.swap(true);
					expect([run.governor.lowest, run.scale()]).toEqual([true, 500]);
					const { shadowFilter, depthPrepass } = run.context.quality.settings;
					expect([shadowFilter, depthPrepass]).toEqual([1, true]);
				}
				// The frames had room, so the governor gives back the settings from before the tier.
				run.governor.exitLowest(0);
				run.step();
				expect(run.context.quality.settings).toEqual(LOW.settings);
				// Only the governor ended the tier this time, so a later swap leaves it ended.
				await run.swap(true);
				expect(run.governor.lowest).toBe(false);
			}));

	for (const [why, quality, governor] of [
		['on a device that is no small tablet', LOW, true],
		['at a preset above Low', { smallTablet: true }, true],
		['with the governor off, which alone could end it', tierStart(true), false],
	] as const)
		it(`does not start the tier again at a swap back ${why}`, () =>
			withSwaps(quality, async (run) => {
				if (!run.governor.lowest) run.governor.enterLowest(0);
				run.step();
				await run.swap(false);
				await run.context.quality.set({ governor });
				await run.swap(true);
				expect([run.governor.lowest, run.scale()]).toEqual([false, 1000]);
				if (!governor) return;
				run.governor.enterLowest(0);
				run.step();
				await run.swap(false);
				expect([run.governor.lowest, run.scale()]).toEqual([false, 1000]);
			}));

	it("keeps a sketch's own lowest scale where the tier starts again", () =>
		withSwaps(tierStart(true), async (run) => {
			await run.swap(false);
			await run.context.quality.set({ minRenderScale: 0.7 });
			await run.swap(true);
			expect([run.governor.lowest, run.scale()]).toEqual([true, 700]);
		}));

	it('leaves a tier that the governor entered, at a swap to a sketch that keeps it out', async () => {
		for (const quality of [{}, tierStart(false)])
			await withSwaps(quality, async (run) => {
				// What put the page's start in the tier no longer holds once the governor has ended it.
				if (run.governor.lowest) run.governor.exitLowest(0);
				run.governor.enterLowest(0);
				run.step();
				expect(run.governor.lowest).toBe(true);
				await run.swap(false);
				expect(run.governor.lowest).toBe(false);
				const { shadowFilter } = quality.preset === 'low' ? LOW.settings : MEDIUM.settings;
				expect(run.context.quality.settings.shadowFilter).toBe(shadowFilter);
			});
	});

	it('keeps the tier of a lost GPU at a swap to a sketch that keeps the tier out', () =>
		withSwaps(tierStart(true), async (run) => {
			Atomics.store(run.slots, Slot.LossLevel, 1);
			Atomics.add(run.slots, Slot.GpuEpoch, 1);
			run.step();
			expect(run.governor.lowest).toBe(true);
			await run.swap(false);
			expect(run.governor.lowest).toBe(true);
		}));

	it("turns the governor on after a lost GPU's tier, where the sketch asked for a preset in it", () =>
		withSwaps({}, async (run) => {
			const { quality } = run.context;
			await quality.set({ governor: false });
			Atomics.store(run.slots, Slot.LossLevel, 1);
			Atomics.add(run.slots, Slot.GpuEpoch, 1);
			run.step();
			void quality.setPreset('medium');
			run.step();
			run.governor.exitLowest(0);
			run.step();
			expect([run.governor.lowest, quality.settings.governor]).toEqual([false, true]);
		}));

	it("keeps the page's switch against the tier after a swap", () =>
		withSwaps({ lowestAllowed: false }, async (run) => {
			await run.swap(true);
			expect(run.governor.tiered).toBe(false);
		}));

	it('gives back the values of a preset that the sketch asks for in the lowest tier', async () => {
		const { runner, context } = await start(() => ({}));
		const governor = governorOf(runner);
		await context.quality.set({ reflectionScale: 1 });
		governor.enterLowest(0);
		runner.step(0);
		void context.quality.setPreset('low');
		runner.step(1000 / 60);
		expect(context.quality.governor.lowest).toBe(true);
		expect(context.quality.settings).toMatchObject({ shadowFilter: 1, farCascadeInterval: 8 });
		governor.exitLowest(0);
		runner.step(2000 / 60);
		const { shadowFilter, farCascadeInterval, followMovingCasters, bloom, reflectionScale } =
			presetSettings('low', {}, 'webgpu');
		expect(context.quality.settings).toMatchObject({
			shadowFilter,
			farCascadeInterval,
			followMovingCasters,
			bloom,
			reflectionScale,
		});
	});

	it("holds the frame in which the sketch's handlers hear of the lowest tier", async () => {
		const control = controlViews(createControlBuffer(false));
		const heard: boolean[] = [];
		const { runner } = await start(
			({ quality }) => {
				quality.onChange(() => heard.push(quality.governor.lowest));
				return {};
			},
			undefined,
			{ control },
		);
		const hold = () => Atomics.load(control.slots, Slot.PipelineHold);
		const governor = governorOf(runner);
		runner.step(0);
		governor.enterLowest(0);
		// The tier moves in one frame, and the handlers hear of it in the next at the latest.
		let frame = runner.step(1000 / 60);
		while (heard.length === 0) frame = runner.step(2000 / 60);
		expect([heard, hold()]).toEqual([[true], frame]);
		// The hold ends once the thread that draws reports the frame's pipelines built.
		Atomics.store(control.slots, Slot.PipelinesBuilt, frame);
		runner.step(3000 / 60);
		expect(hold()).toBe(frame);
		governor.exitLowest(0);
		while (heard.length === 1) frame = runner.step(4000 / 60);
		expect([heard, hold()]).toEqual([[true, false], frame]);
	});

	it('draws the effects of every joined shader that failed alone, from the next step on', async () => {
		const control = controlViews(createControlBuffer(false));
		const { runner } = await start(() => ({}), undefined, { control });
		const dropped = spyOn(Post.prototype, 'dropJoin').mockImplementation(() => {});
		control.slots.set([130, 129], Slot.JoinFailed0);
		runner.step(0);
		runner.step(0);
		expect(dropped.mock.calls).toEqual([[130], [129]]);
		dropped.mockRestore();
	});

	it('takes no newer frame as built until the core heard of every lost pipeline', async () => {
		const control = controlViews(createControlBuffer(false));
		const { slots } = control;
		const lost: number[] = [];
		let taken = -1;
		const { runner } = await start(() => ({}), undefined, {
			control,
			answers: {
				pipelineLost: (id) => lost.push(id),
				cullFrame: (_frame, _width, _height, _scale, built) => {
					taken = built as number;
					return 0;
				},
			},
		});
		/** The frame that the core takes as built where the thread that draws reports `built`. */
		const step = (built: number, waiting: number) => {
			Atomics.store(slots, Slot.PipelinesBuilt, built);
			Atomics.store(slots, Slot.PipelinesLostWaiting, waiting);
			runner.step(0);
			return taken;
		};
		expect(step(3, 0)).toBe(3);
		slots.set([130, 129], Slot.PipelineLost0);
		expect(step(5, 1)).toBe(3);
		expect(lost).toEqual([130, 129]);
		slots.set([131], Slot.PipelineLost0);
		expect(step(5, 0)).toBe(5);
		expect(lost).toEqual([130, 129, 131]);
		// A new GPU device has built nothing yet, also where reports of its own already wait.
		Atomics.add(slots, Slot.GpuEpoch, 1);
		expect(step(0, 1)).toBe(0);
	});

	it("keeps the sun's shadows and cuts bloom in the lowest tier", async () => {
		const { runner, context } = await start(
			({ scene, post }) => {
				scene.createDirectionalLight({ castShadows: true, name: 'sun' });
				post.set({ bloom: {} });
				return {};
			},
			undefined,
			{ answers: { createLight: () => 1 } },
		);
		runner.step(0);
		const casts = () => (context.scene.find('sun')?.flags ?? 0) & C.FLAG_CAST_SHADOWS;
		expect(casts()).toBeTruthy();
		expect(context.post.bloomOn).toBe(true);
		const governor = governorOf(runner);
		governor.enterLowest(0);
		runner.step(0);
		// Switching the shadows off and on read as a flash, so the tier keeps them on.
		expect(casts()).toBeTruthy();
		expect(context.post.bloomOn).toBe(false);
		governor.exitLowest(0);
		runner.step(0);
		expect(casts()).toBeTruthy();
		expect(context.post.bloomOn).toBe(true);
	});

	it("starts a page in the lowest tier with the engine's cuts already on", async () => {
		const tier = lowestTierSettings('webgpu');
		const { runner, context } = await start(
			({ scene, post }) => {
				scene.createDirectionalLight({ castShadows: true, name: 'sun' });
				post.set({ bloom: {} });
				return {};
			},
			undefined,
			{
				quality: {
					...MEDIUM,
					settings: { ...MEDIUM.settings, ...tier },
					options: tier,
					lowest: true,
				},
				answers: { createLight: () => 1 },
			},
		);
		runner.step(0);
		expect((context.scene.find('sun')?.flags ?? 0) & C.FLAG_CAST_SHADOWS).toBeTruthy();
		expect(context.post.bloomOn).toBe(false);
	});

	it('holds at the highest render scale, with the passes of its range', async () => {
		const whole = await start(
			({ quality }) => {
				quality.set({ minRenderScale: 1 });
				return {};
			},
			undefined,
			{ holdSeconds: 0 },
		);
		expect(whole.calls.filter((call) => call[0] === 'setRenderScaling').at(-1)).toEqual([
			'setRenderScaling',
			false,
		]);
		expect(whole.calls.find((call) => call[0] === 'recordFrame')?.[4]).toBe(1000);
		const preset = await start(() => ({}), undefined, { holdSeconds: 0 });
		expect(preset.calls.filter((call) => call[0] === 'setRenderScaling')).toEqual([
			['setRenderScaling', true],
		]);
		expect(preset.calls.find((call) => call[0] === 'recordFrame')?.[4]).toBe(1000);
		const scaled = await start(
			({ quality }) => {
				quality.set({ minRenderScale: 0.5, maxRenderScale: 0.75 });
				return {};
			},
			undefined,
			{ holdSeconds: 0 },
		);
		expect(scaled.calls.filter((call) => call[0] === 'setRenderScaling').at(-1)).toEqual([
			'setRenderScaling',
			true,
		]);
		expect(scaled.calls.find((call) => call[0] === 'recordFrame')?.[4]).toBe(750);
	});

	it('tells a held sketch that no reduced motion is asked for, and of no change, whatever the page reports', async () => {
		/** A sketch that logs the preference, and whose first update has the page report a change. */
		const motion =
			(control: ReturnType<typeof controlViews>) => (context: SketchContext, log: string[]) => {
				const { preferences } = context;
				log.push(`setup ${preferences.reducedMotion}`);
				preferences.onChange(() => log.push(`change ${preferences.reducedMotion}`));
				return {
					onUpdate() {
						log.push(`update ${preferences.reducedMotion}`);
						Atomics.store(control.slots, Slot.ReducedMotion, 0);
					},
				};
			};
		const preferenceLines = (log: string[]) =>
			log.filter((line) => /^(setup|change|update) /.test(line));
		const asking = () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.ReducedMotion, 1);
			return control;
		};

		const liveControl = asking();
		const live = await start(motion(liveControl), undefined, { control: liveControl });
		live.runner.step(0);
		live.runner.step(1000 / 60);
		expect(preferenceLines(live.log)).toEqual([
			'setup true',
			'update true',
			'change false',
			'update false',
		]);

		const heldControl = asking();
		const held = await start(motion(heldControl), undefined, {
			control: heldControl,
			holdSeconds: 0.1,
		});
		const lines = preferenceLines(held.log);
		expect(lines.length).toBeGreaterThan(2);
		expect(new Set(lines)).toEqual(new Set(['setup false', 'update false']));
	});

	it("gives the core the preset's texture settings before the setup, then only those that change", async () => {
		const { log, context } = await start((ctx, log) => {
			log.push('setup');
			ctx.textures.setUploadBudget(2048);
			return {};
		});
		const medium = presetSettings('medium', GOVERNED);
		expect(log).toEqual([
			textureOption(C.TEXTURE_OPTION_UPLOAD_BUDGET, medium.uploadBytesPerFrame),
			textureOption(C.TEXTURE_OPTION_MAX_ANISOTROPY, medium.maxAnisotropy),
			textureOption(C.TEXTURE_OPTION_MEMORY_BUDGET_KIB, medium.textureMemoryMiB * 1024),
			textureOption(C.TEXTURE_OPTION_KEEP_COPIES, 0),
			'setup',
			textureOption(C.TEXTURE_OPTION_UPLOAD_BUDGET, 2048),
		]);
		// Another setting's change leaves the sketch's own budget in place.
		log.length = 0;
		context.quality.set({ maxPixelRatio: 1 });
		expect(log).toEqual([
			`page ${JSON.stringify({ ...medium, maxPixelRatio: 1, minPixelRatio: 1 })}`,
		]);
		log.length = 0;
		context.quality.set({ maxAnisotropy: 2, uploadBytesPerFrame: 65_536 });
		expect(log).toEqual([
			textureOption(C.TEXTURE_OPTION_UPLOAD_BUDGET, 65_536),
			textureOption(C.TEXTURE_OPTION_MAX_ANISOTROPY, 2),
			`page ${JSON.stringify({ ...medium, maxPixelRatio: 1, minPixelRatio: 1, maxAnisotropy: 2, uploadBytesPerFrame: 65_536 })}`,
		]);
	});

	it('keeps the texture copies when the page keeps them, and frees them otherwise', async () => {
		const kept = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, keepCopies: true },
		});
		expect(kept.log.filter((line) => line.startsWith('setTextureOption'))).toContain(
			textureOption(C.TEXTURE_OPTION_KEEP_COPIES, 1),
		);
		const freed = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, keepCopies: false },
		});
		expect(freed.log.filter((line) => line.startsWith('setTextureOption'))).toContain(
			textureOption(C.TEXTURE_OPTION_KEEP_COPIES, 0),
		);
	});

	it('records no setup frame into the list of a frame that the thread that draws still replays', async () => {
		const drawing = { presentedMs: 16, completedMs: 16, replayMs: 10, overwritten: [] as number[] };
		const { stopDrawing } = await start(
			async ({ scene }) => {
				await Promise.all([scene.warmUp(), scene.warmUp(), scene.warmUp(), scene.warmUp()]);
				return {};
			},
			undefined,
			{ drawing },
		);
		stopDrawing();
		expect(drawing.overwritten).toEqual([]);
	});

	describe('sending texels during the setup', () => {
		const TEXTURE = 8 * 8 * 4;
		/** A core whose load-only frames upload one texture each, and the frames it recorded. */
		function textureCore(perFrame = TEXTURE) {
			const state = { waiting: 0, last: 0, loads: [] as number[][] };
			let made = 0;
			const answers: GlueAnswers = {
				createTexture: () => ++made,
				setTextureData: () => {
					state.waiting += TEXTURE;
					return LINES_AT - TEXTURE;
				},
				textureStat: (field) => {
					if (field === C.TEXTURE_STAT_WAITING_BYTES) return state.waiting;
					if (field === C.TEXTURE_STAT_WAITING) return state.waiting > 0 ? 1 : 0;
					if (field === C.TEXTURE_STAT_LAST_FRAME_BYTES) return state.last;
					if (field === C.TEXTURE_STAT_UPLOAD_BUDGET) return 2 * TEXTURE;
					return field === C.TEXTURE_STAT_MAX_SIZE ? 4096 : 0;
				},
				recordLoads: (frame, apart) => {
					state.loads.push([frame, apart]);
					state.last = Math.min(state.waiting, perFrame);
					state.waiting -= state.last;
					return 0;
				},
			};
			return { state, answers };
		}
		const data = new Uint8Array(TEXTURE);
		const textures = (count: number) => async (context: SketchContext) => {
			for (let k = 0; k < count; k++) {
				context.textures.fromData({ width: 8, height: 8, data });
				await Bun.sleep(5);
			}
			await Bun.sleep(40);
			return {};
		};

		it('starts once a full upload budget waits, and leaves the rest to the frame loop', async () => {
			const drawing = { presentedMs: 16, completedMs: 16 };
			const { state, answers } = textureCore();
			const { stopDrawing, runner } = await start(textures(4), undefined, { drawing, answers });
			stopDrawing();
			expect(state.loads).toEqual([
				[1, 0],
				[2, 0],
				[3, 0],
			]);
			expect(state.waiting).toBe(TEXTURE);
			expect(runner.step(0)).toBe(4);
		});

		it('waits for no room where the sketch chose a budget larger than what may wait for the GPU', async () => {
			const drawing = { presentedMs: 16, completedMs: 16 };
			const { state, answers } = textureCore();
			const { stopDrawing } = await start(
				(context) => {
					context.quality.set({ uploadBytesPerFrame: 48 * 1024 * 1024 });
					return textures(4)(context);
				},
				undefined,
				{ drawing, answers },
			);
			stopDrawing();
			expect(state.loads).toHaveLength(3);
		});

		it('sends no more load frames once the engine stops before a failed setup ends', async () => {
			const drawing = { presentedMs: 16, completedMs: 16 };
			const { state, answers } = textureCore();
			const control = controlViews(createControlBuffer(false));
			const failed = start(
				async (context) => {
					for (let k = 0; k < 4; k++) context.textures.fromData({ width: 8, height: 8, data });
					Atomics.store(control.slots, Slot.Running, 0);
					throw new Error('the setup failed');
				},
				undefined,
				{ drawing, answers, control },
			);
			await expect(failed).rejects.toThrow('the setup failed');
			expect(state.loads).toEqual([]);
		});

		it('stops load frames when the engine stops while the setup is still running', async () => {
			const drawing = { presentedMs: 16, completedMs: 16 };
			const { state, answers } = textureCore();
			const control = controlViews(createControlBuffer(false));
			let release: () => void = () => {};
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			const started = start(
				async (context) => {
					for (let k = 0; k < 4; k++) context.textures.fromData({ width: 8, height: 8, data });
					Atomics.store(control.slots, Slot.Running, 0);
					await held;
					return {};
				},
				undefined,
				{ drawing, answers, control },
			);
			await Bun.sleep(20);
			expect(state.loads).toEqual([]);
			release();
			await started;
		});

		it('sends the textures of a swapped scene during its setup too', async () => {
			const drawing = { presentedMs: 16, completedMs: 16 };
			const { state, answers } = textureCore();
			const { control, runner, stopDrawing } = await start(textures(4), undefined, {
				drawing,
				answers,
			});
			try {
				Atomics.store(control.slots, Slot.FramesPublished, runner.step(0));
				Atomics.notify(control.slots, Slot.FramesPublished);
				state.waiting = 0;
				state.loads = [];
				await runner.swap(defineSketch(textures(4)), 'http://localhost/swapped.ts', undefined, {
					stage: () => {},
				});
				expect(state.loads).toHaveLength(3);
				expect(state.waiting).toBe(TEXTURE);
			} finally {
				stopDrawing();
			}
		});

		it('holds the first step for a debug view, though the setup used up frame numbers', async () => {
			const { state, answers } = textureCore();
			let arrive: (failure?: string) => void = () => {};
			const { runner, stopDrawing } = await start(
				async (context) => {
					const callbacks = await textures(4)(context);
					context.debug.view('normals');
					return callbacks;
				},
				undefined,
				{
					drawing: { presentedMs: 16, completedMs: 16 },
					answers,
					loadDebugShaders: () => new Promise((resolve) => (arrive = resolve)),
				},
			);
			stopDrawing();
			expect(state.loads.length).toBeGreaterThan(0);
			expect(runner.stepsWait).toBe(true);
			arrive();
			await runner.stepsResume();
			expect(runner.stepsWait).toBe(false);
			runner.step(0);
			// A view that changes during play keeps the frames going while its shaders load.
			runner.context.debug.view('motion');
			expect(runner.stepsWait).toBe(false);
		});

		it('sends nothing for a scene of less than one budget, or once a frame failed', async () => {
			const drawing = { presentedMs: 16, completedMs: 16 };
			const small = textureCore();
			(await start(textures(1), undefined, { drawing, answers: small.answers })).stopDrawing();
			expect(small.state.loads).toEqual([]);
			const failing = textureCore();
			let failed = 0;
			failing.answers.recordLoads = () => ++failed;
			(await start(textures(4), undefined, { drawing, answers: failing.answers })).stopDrawing();
			expect(failed).toBe(1);
		});

		it('keeps the number of the held frame however many frames loaded', async () => {
			for (const count of [1, 4]) {
				const drawing = { presentedMs: 16, completedMs: 16 };
				const { state, answers } = textureCore();
				const { control, stopDrawing } = await start(textures(count), undefined, {
					drawing,
					answers,
					holdSeconds: 0.05,
				});
				stopDrawing();
				expect(state.loads.every(([frame, apart]) => (frame as number) < 0 && apart === 1)).toBe(
					true,
				);
				expect(state.waiting).toBe(count === 1 ? TEXTURE : 0);
				expect(Atomics.load(control.slots, Slot.HeldFrame)).toBe(4);
			}
		});
	});

	it('records the frames of warm-ups in the setup before it ends, though a debug view loads', async () => {
		type Inner = { frame(play?: boolean): number; readonly started: boolean };
		const inner = SketchRunner.prototype as unknown as Inner;
		const record = inner.frame;
		/** Whether the setup had ended at each frame that a warm-up in the setup recorded. */
		const ended: boolean[] = [];
		const frame = spyOn(inner, 'frame').mockImplementation(function (this: Inner, play) {
			if (play === false) ended.push(this.started);
			return record.call(this, play);
		});
		try {
			const { stopDrawing } = await start(
				({ scene, debug }) => {
					void scene.warmUp();
					debug.view('normals');
					void scene.warmUp();
					return {};
				},
				undefined,
				{
					drawing: { presentedMs: 16, completedMs: 16 },
					loadDebugShaders: () => Bun.sleep(30).then(() => undefined),
				},
			);
			await Bun.sleep(50);
			stopDrawing();
			expect(ended).toEqual([false, false]);
		} finally {
			frame.mockRestore();
		}
	});

	it('ends a warm-up during play only once the debug view that loads shows', async () => {
		let arrive: (failure?: string) => void = () => {};
		const { runner, control, stopDrawing } = await start(() => ({}), undefined, {
			drawing: { presentedMs: 16, completedMs: 16 },
			loadDebugShaders: () => new Promise((resolve) => (arrive = resolve)),
		});
		let now = 0;
		const play = async (frames: number) => {
			for (let k = 0; k < frames; k++) {
				now += 16;
				Atomics.store(control.slots, Slot.FramesPublished, runner.step(now));
				Atomics.notify(control.slots, Slot.FramesPublished);
				await Bun.sleep(5);
			}
		};
		try {
			await play(2);
			runner.context.debug.view('normals');
			let warm = false;
			const warmUp = runner.context.scene.warmUp().then(() => (warm = true));
			await play(20);
			expect(warm).toBe(false);
			arrive();
			await play(20);
			expect(warm).toBe(true);
			await warmUp;
		} finally {
			stopDrawing();
		}
	});

	it('records the scene again when the GPU is lost while the setup waits for its pipelines', async () => {
		const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16, losses: 2 };
		const { calls, control, stopDrawing } = await start(
			async ({ scene }) => {
				await scene.warmUp();
				return {};
			},
			undefined,
			{ drawing },
		);
		stopDrawing();
		expect(Atomics.load(control.slots, Slot.GpuEpoch)).toBe(2);
		// One frame for each lost device, and one for the device that stayed.
		expect(calls.filter(([name]) => name === 'recordFrame')).toHaveLength(3);
	});

	it('ends a scene swap whose first picture lost the GPU', async () => {
		const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16 };
		const { runner, control, stopDrawing } = await start(() => ({}), undefined, { drawing });
		try {
			Atomics.store(control.slots, Slot.FramesPublished, runner.step(0));
			await runner.swap(
				defineSketch(() => ({})),
				'http://localhost/swapped.ts',
				undefined,
				{
					stage: (stage) => {
						if (stage === 'first-frame') drawing.losses = 1;
					},
				},
			);
			const { slots } = control;
			expect(Atomics.load(slots, Slot.GpuEpoch)).toBe(1);
			expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(
				Atomics.load(slots, Slot.FramesPublished),
			);
		} finally {
			stopDrawing();
		}
	});

	it('records no frame of the loop while warm-ups that the setup did not wait for record', async () => {
		const drawing = { presentedMs: 16, completedMs: 16, replayMs: 10, overwritten: [] as number[] };
		const { runner, control, stopDrawing } = await start(
			({ scene }) => {
				void scene.warmUp();
				void scene.warmUp();
				return {};
			},
			undefined,
			{ drawing, shared: true },
		);
		const faults: unknown[] = [];
		const loop = runPipelined(runner, control.slots.buffer, (error) => faults.push(error));
		await new Promise((resolve) => setTimeout(resolve, 150));
		Atomics.store(control.slots, Slot.Running, 0);
		await loop;
		stopDrawing();
		expect(faults).toEqual([]);
		expect(drawing.overwritten).toEqual([]);
	});

	it('counts frames on past the last of the 32-bit count, with no frame 0 or -1', async () => {
		const drawing = { presentedMs: 16, completedMs: 16, replayMs: 2, overwritten: [] as number[] };
		const { runner, control, calls, stopDrawing } = await start(() => ({}), undefined, {
			drawing,
			shared: true,
		});
		// The engine's count stands four frames before the end of the circle.
		(runner as unknown as { recorded: { frame: number } }).recorded.frame = -5;
		Atomics.store(control.slots, Slot.FramesPublished, -5);
		Atomics.store(control.slots, Slot.FramesTaken, -5);
		calls.length = 0;
		const loop = runPipelined(runner, control.slots.buffer, () => {});
		await new Promise((resolve) => setTimeout(resolve, 150));
		Atomics.store(control.slots, Slot.Running, 0);
		await loop;
		stopDrawing();
		const frames = calls.filter(([name]) => name === 'recordFrame').map(([, frame]) => frame);
		expect(frames.slice(0, 6)).toEqual([-4, -3, -2, 1, 2, 3]);
		expect(frames).not.toContain(0);
		expect(frames).not.toContain(-1);
		expect(Atomics.load(control.slots, Slot.FramesTaken)).toBeGreaterThan(3);
		expect(drawing.overwritten).toEqual([]);
	});

	it('ends the pipelined loop with a fault when a frame step throws', async () => {
		const drawing = { presentedMs: 16, completedMs: 16 };
		let frames = 0;
		const { runner, control, stopDrawing } = await start(
			() => ({
				onUpdate() {
					frames++;
					if (frames === 3) throw new Error('a sketch error is reported, and play goes on');
				},
			}),
			undefined,
			{ drawing, shared: true },
		);
		const step = runner.step.bind(runner);
		let steps = 0;
		runner.step = (timestamp) => {
			if (++steps === 5) throw new Error('the core trapped');
			return step(timestamp);
		};
		const faults: unknown[] = [];
		const errors = spyOn(console, 'error').mockImplementation(() => {});
		await runPipelined(runner, control.slots.buffer, (error) => faults.push(error));
		errors.mockRestore();
		stopDrawing();
		expect(faults.map(messageOf)).toEqual(['the core trapped']);
		expect(frames).toBe(4);
	});

	it('runs onDestroy once when the engine stops, then refuses every call with E1420', async () => {
		let destroyed = 0;
		const { runner, context } = await start(() => ({
			onDestroy() {
				destroyed++;
			},
		}));
		let helperStopped = 0;
		onEngineStop(() => helperStopped++);
		runner.dispose();
		runner.dispose();
		expect(destroyed).toBe(1);
		expect(helperStopped).toBe(1);
		expect(() => context.geometry.box()).toThrow('E1420');
		expect(() => context.scene.createGroup()).toThrow('E1420');
	});

	it('keeps assets.cache namespaces in the store that the sketch names', async () => {
		const entries = new Map<string, Uint8Array>();
		const store: CacheStore = {
			namespace(name, version) {
				const at = (key: string) => `${name}\n${version}\n${key}`;
				return {
					name,
					version,
					async get(key) {
						return entries.get(at(key))?.slice();
					},
					async put(key, bytes) {
						entries.set(at(key), bytes.slice());
					},
				};
			},
			async clear() {
				entries.clear();
			},
		};
		const { context } = await start(() => ({}), { cache: store });
		const cache = context.assets.cache('terrain', 2);
		await cache.put('tile', new Uint8Array([1, 2, 3]));
		expect([...((await cache.get('tile')) ?? [])]).toEqual([1, 2, 3]);
		expect(entries.size).toBe(1);
	});

	it('refuses options out of range with E1214, before the setup function runs', async () => {
		let ran = false;
		const failed = start(
			() => {
				ran = true;
				return {};
			},
			{ fixedRate: 0 },
		);
		await expect(failed).rejects.toThrow('E1214: defineSketch() got 0 for fixedRate.');
		expect(ran).toBe(false);
	});
});

describe("SketchRunner and the page's start data", () => {
	it('gives the setup its own copy of the data, live and in hold mode, and undefined without data', async () => {
		const seen: unknown[] = [];
		const reading = (context: SketchContext) => {
			seen.push(context.data);
			return {};
		};
		const text = '{"stop":"city","level":3,"path":[1,2]}';
		const live = await start(reading, undefined, { data: text });
		await start(reading, undefined, { data: text, holdSeconds: 0.05 });
		await start(reading);
		const parsed = { stop: 'city', level: 3, path: [1, 2] };
		expect(seen).toEqual([parsed, parsed, undefined]);
		expect(seen[0]).not.toBe(seen[1]);
		expect(live.context.data).toEqual(parsed);
	});
});

describe("SketchRunner and the sketch's first frame", () => {
	/** Lets every promise reaction that is due run. */
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

	it('a live start resolves engine.firstFrame at the first step after the GPU finished the first frame', async () => {
		for (const modes of [{}, { record: true }]) {
			let reached = false;
			const { runner, context, metrics } = await start(() => ({}), undefined, modes);
			void context.engine.firstFrame.then(() => {
				reached = true;
			});
			runner.step(16);
			await settle();
			expect(reached).toBe(false);
			// The thread that draws records when the GPU finished the first frame.
			new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
			await settle();
			expect(reached).toBe(false);
			runner.step(32);
			await settle();
			expect(reached).toBe(true);
		}
	});

	it("keeps engine.firstFrame's resolver after it resolved, so the frame step's code that checks it stays", async () => {
		const { runner, context, metrics } = await start(() => ({}));
		const resolver = () => (runner as unknown as { firstFrameResolve: unknown }).firstFrameResolve;
		const armed = resolver();
		expect(typeof armed).toBe('function');
		let reached = 0;
		void context.engine.firstFrame.then(() => {
			reached++;
		});
		new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
		runner.step(16);
		runner.step(32);
		await settle();
		expect(reached).toBe(1);
		expect(resolver()).toBe(armed);
	});

	it('hold mode resolves engine.firstFrame once the held frame is stepped, never during the setup', async () => {
		let duringSetup: boolean | undefined;
		let reached = false;
		const { context } = await start(
			async (ctx) => {
				void ctx.engine.firstFrame.then(() => {
					reached = true;
				});
				await settle();
				duringSetup = reached;
				return {};
			},
			undefined,
			{ holdSeconds: 0.05 },
		);
		expect(duringSetup).toBe(false);
		await settle();
		expect(reached).toBe(true);
		await context.engine.firstFrame;
	});
});

describe('SketchRunner and the settled signal', () => {
	/** Lets every promise reaction that is due run. */
	const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

	/**
	 * A live runner that steps a frame each 50 ms of page time from 0, with no pause, so the
	 * sketch's clock follows the page's. `heard` gets the page time of each `settled` report.
	 * `frames` steps on by `ms`, `pause` takes one step `ms` later, `firstFrame` marks the GPU's
	 * first frame done, which the next step reaches, and `now` gives the time of the last step.
	 */
	const settling = async (
		callbacks: (context: SketchContext) => object = () => ({}),
		options: Parameters<typeof start>[2] = {},
	) => {
		const heard: number[] = [];
		let at = 0;
		const started = await start((context) => callbacks(context), undefined, {
			...options,
			settled: () => heard.push(at),
		});
		const { runner, metrics } = started;
		runner.step(at);
		return {
			...started,
			heard,
			now: () => at,
			frames: (ms: number) => {
				const end = at + ms;
				while (at < end) {
					at = Math.min(at + 50, end);
					runner.step(at);
				}
			},
			pause: (ms: number) => {
				at += ms;
				runner.step(at);
			},
			firstFrame: () => new FrameRecorder(metrics, Role.Render).markFirstFrameDone(),
		};
	};

	/**
	 * Checks that the scene settles one quiet window after the step at `quiet`, and not before:
	 * silent through the frame 50 ms short of the window, and heard by the frame 50 ms past it.
	 */
	const settlesAfterWindow = (scene: Awaited<ReturnType<typeof settling>>, quiet: number): void => {
		scene.frames(quiet + 250 - scene.now());
		expect(scene.heard).toEqual([]);
		scene.frames(100);
		expect(scene.heard.length).toBe(1);
		expect(scene.heard[0]).toBeGreaterThanOrEqual(quiet + 300);
		expect(scene.heard[0]).toBeLessThanOrEqual(quiet + 350);
	};

	it('has the core rest the bounce light on live HDR frames alone, and gives it each count once', async () => {
		const runs: number[] = [];
		let taken = 0;
		const answers = {
			measureBounce: (run: number, slot = 0) => {
				runs.push(slot === Slot.BounceMeasure ? run : -1);
				return 0;
			},
			takeBounceMeasure: () => {
				taken++;
				return 0;
			},
		};
		await start(() => ({}), undefined, { holdSeconds: 0, answers });
		expect(runs).toEqual([]);
		const scene = await settling(undefined, { answers });
		expect(runs).toEqual([0xffffffff]);
		scene.firstFrame();
		scene.frames(100);
		expect(taken).toBe(0);
		Atomics.add(scene.control.slots, Slot.BounceMeasure, 1);
		scene.frames(100);
		expect(taken).toBe(1);
	});

	it('sends compatibility mode back to MSAA where the bounce light adds nothing, and never back and forth', async () => {
		// Compatibility mode's MSAA keeps the 8-bit path, and its effects draw HDR color with FXAA.
		const msaa: SceneOutput = {
			...output,
			sceneColor: FORMAT_CANVAS,
			effectsSceneColor: FORMAT_RGBA16_FLOAT,
			effectsAntialias: C.ANTIALIAS_FXAA,
		};
		const compat = { ...msaa, outputs: { ...outputsOf(msaa), msaa } };
		const high: QualityStart = {
			...MEDIUM_MSAA,
			preset: 'high',
			settings: presetSettings('high', PAGE_MSAA),
		};
		// Each call to the core's measure, as its run, or -1 where it forgets the measure.
		const runs: number[] = [];
		let values: Float64Array | undefined;
		let landing: { counted: number; texels: number } | undefined;
		let lights = 0;
		// The core's check of the view answers 1 once after `viewChanges` is set, and each mark of
		// the measured view is noted.
		let viewChanges = false;
		let viewMarks = 0;
		// The core's key of where the lights stand.
		let places = 1;
		const scene = await settling(undefined, {
			quality: high,
			device: compat,
			answers: {
				// Each light that the scene makes takes the core's next light id.
				createLight: () => ++lights,
				measureBounce: (run: number, slot = 0) => {
					runs.push(slot === Slot.BounceMeasure ? run : -1);
					return 0;
				},
				bounceLightPlaces: () => places,
				bounceViewChanged: (mark: number) => {
					if (mark !== 0) viewMarks++;
					else if (viewChanges) {
						viewChanges = false;
						return 1;
					}
					return 0;
				},
				takeBounceMeasure: () => {
					const count = landing;
					landing = undefined;
					if (count === undefined || values === undefined) return 0;
					values[0] = count.texels;
					return count.counted + 1;
				},
			},
		});
		values = (
			scene.runner as unknown as { core: { callValues(): Float64Array } }
		).core.callValues();
		const moves = () =>
			scene.calls
				.filter((call) => call[0] === 'setCanvasOutput')
				.map((call) => (call[1] === FORMAT_CANVAS ? 'msaa' : 'fxaa'));
		const land = (counted: number) => {
			landing = { counted, texels: 160 * 90 };
			Atomics.add(scene.control.slots, Slot.BounceMeasure, 1);
			scene.frames(50);
		};
		const world = scene.context.scene;
		const lamp = world.createDirectionalLight();
		scene.firstFrame();
		scene.frames(50);
		expect(moves()).toEqual(['fxaa']);
		// The measure is readied from the start, so its pipeline builds behind the first frame, and
		// counts only once the scene stays the same in HDR color: no count lands before.
		expect(runs).toEqual([0]);
		scene.frames(50 * (SETTLE_FRAMES - 3));
		expect(runs).toEqual([0]);
		land(0);
		scene.frames(50 * 5);
		expect(runs).toEqual([0, 1]);
		// The settled signal waits for the verdict.
		expect(scene.heard).toEqual([]);
		for (let k = 0; k < MEASURED_FRAMES; k++) land(0);
		expect(moves()).toEqual(['fxaa', 'msaa']);
		expect(runs).toEqual([0, 1, 0]);
		settlesAfterWindow(scene, scene.now() - 50);
		// Objects that come and go on their own, as shots do, measure nothing again: no AA change.
		for (let k = 0; k < 3; k++) {
			const shot = world.createGroup();
			scene.frames(50 * 4);
			shot.destroy();
			scene.frames(50 * (SETTLE_FRAMES + 2));
		}
		world.createGroup();
		scene.frames(50 * (SETTLE_FRAMES + 2));
		expect(moves()).toEqual(['fxaa', 'msaa']);
		expect(runs).toEqual([0, 1, 0]);
		expect(viewMarks).toBe(1);
		// A light that hides measures again once its new state has held and the gap has passed. The
		// measure runs on the 8-bit path, so the canvas keeps MSAA through it.
		const { verdict } = (scene.runner as unknown as { bounce: { verdict: { open: boolean } } })
			.bounce;
		const measuring = () => verdict.open;
		const measures = () => runs.filter((run) => run > 0).length;
		const known: ('fxaa' | 'msaa')[] = ['fxaa', 'msaa'];
		scene.frames(MEASURE_GAP_MS);
		lamp.setVisible(false);
		scene.frames(RESETTLE_MS - 100);
		expect(measuring()).toBe(false);
		scene.frames(200);
		expect(measuring()).toBe(true);
		scene.frames(50 * (SETTLE_FRAMES + 2));
		for (let k = 0; k < MEASURED_FRAMES; k++) land(0);
		expect(measuring()).toBe(false);
		expect(moves()).toEqual(known);
		// Both of the light's states are known now, so it shows and hides with no measure.
		const before = measures();
		for (let k = 0; k < 4; k++) {
			lamp.setVisible(k % 2 === 0);
			scene.frames(MEASURE_GAP_MS + RESETTLE_MS);
		}
		expect(measures()).toBe(before);
		// So does a scene that loads in place of the last, once it holds.
		for (let k = 0; k < 3; k++) world.createGroup();
		scene.frames(RESETTLE_MS + 100);
		expect(measuring()).toBe(true);
		scene.frames(50 * (SETTLE_FRAMES + 2));
		for (let k = 0; k < MEASURED_FRAMES; k++) land(0);
		expect(measuring()).toBe(false);
		expect(viewMarks).toBe(3);
		// So does a light that the core finds moved past a step, once the gap has passed.
		places = 2;
		scene.frames(MEASURE_GAP_MS - 200);
		expect(measuring()).toBe(false);
		scene.frames(RESETTLE_MS + 200);
		expect(measuring()).toBe(true);
		scene.frames(50 * (SETTLE_FRAMES + 2));
		for (let k = 0; k < MEASURED_FRAMES; k++) land(0);
		expect(measuring()).toBe(false);
		expect(moves()).toEqual(known);
		// So does a view that the core finds changed as a whole, once the gap has passed. Its light
		// shows, so the canvas moves to HDR color with FXAA once, at the verdict.
		viewChanges = true;
		scene.frames(MEASURE_GAP_MS - 200);
		expect(viewChanges).toBe(false);
		expect(measuring()).toBe(false);
		scene.frames(RESETTLE_MS + 200);
		expect(measuring()).toBe(true);
		expect(moves()).toEqual(known);
		scene.frames(50 * (SETTLE_FRAMES + 2));
		land(160 * 90);
		expect(moves()).toEqual([...known, 'fxaa']);
		// A change after it measures again in HDR color, which keeps FXAA through the measure and
		// goes back to MSAA once, where the light adds nothing now.
		lamp.setVisible(true);
		scene.frames(MEASURE_GAP_MS + RESETTLE_MS);
		expect(measuring()).toBe(true);
		expect(moves()).toEqual([...known, 'fxaa']);
		scene.frames(50 * (SETTLE_FRAMES + 2));
		for (let k = 0; k < MEASURED_FRAMES; k++) land(0);
		expect(moves()).toEqual([...known, 'fxaa', 'msaa']);
	});

	/**
	 * A live start whose setup names work that ends when `finish` runs, marked to hold the first
	 * frame unless `marked` is false, and marks `reached` once its `engine.firstFrame` resolves.
	 * With `stalled`, an earlier start's note says that builds stall the frames, as the probe before
	 * the first frame also finds.
	 */
	const heldStart = async (stalled: boolean, marked = true, heldMaterials?: string) => {
		const control = controlViews(createControlBuffer(false));
		if (stalled) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
		let finish = () => {};
		const state = { reached: false };
		const scene = await settling(
			(context) => {
				void context.engine.firstFrame.then(() => {
					state.reached = true;
				});
				context.engine.settleAfter(
					new Promise<void>((resolve) => {
						finish = resolve;
					}),
					marked ? { beforeFirstFrame: true } : undefined,
				);
				return {};
			},
			{ control, heldMaterials },
		);
		const { slots } = control;
		const hold = () => Atomics.load(slots, Slot.FirstSightHold);
		// The thread that draws reports the frames up to the last one recorded built.
		const recorded = (scene.runner as unknown as { recorded: { frame: number } }).recorded;
		const built = () => Atomics.store(slots, Slot.FramePipelinesBuilt, recorded.frame);
		return { scene, state, hold, built, finish: () => finish() };
	};

	it('holds back the first sight where builds stall until the named work ends and nothing builds', async () => {
		const { scene, state, hold, built, finish } = await heldStart(true);
		expect(hold()).toBe(1);
		scene.frames(100);
		await flush();
		// The first frame's pipelines still build, so the sketch's first frame waits.
		expect(state.reached).toBe(false);
		built();
		scene.frames(50);
		await flush();
		// No frame showed, and the later loads that wait for the first frame may start.
		expect(state.reached).toBe(true);
		scene.frames(2000);
		expect(hold()).toBe(1);
		finish();
		await flush();
		// The first step after the work ended finds the scene quiet, and the hold ends one quiet
		// window after it.
		scene.frames(300);
		expect(hold()).toBe(1);
		scene.frames(100);
		expect(hold()).toBe(0);
	});

	/**
	 * A held start whose frames the real frame loop takes, over a backend whose builds the test
	 * ends. `wanted` programs hold the frames, and `queued` ones build behind them. `play` steps
	 * the sketch and the loop by turns, as a page with both on one thread does.
	 */
	const joinedStart = async () => {
		const pending: FrameRequestCallback[] = [];
		const scope = globalThis as { requestAnimationFrame: unknown };
		const before = scope.requestAnimationFrame;
		scope.requestAnimationFrame = (callback: FrameRequestCallback) => pending.push(callback);
		const held = await heldStart(true);
		const { slots } = held.scene.control;
		const builds = { wanted: 1, queued: 1, lost: false };
		const drew: { frame: number; wanted: number }[] = [];
		const backend = {
			get building() {
				return builds.wanted + builds.queued > 0;
			},
			get holding() {
				return builds.wanted > 0;
			},
			waitsFor: () => builds.wanted > 0,
			pendingBuilds: 0,
			buildsCompiling: 0,
			aheadUnbuilt: 0,
			aheadWaiting: () => 0,
			replaced: 0,
			counts: { pipelines: 0 },
			prepare: (_words: Uint32Array, from: number) => from,
			replay() {},
			gpuMemory: new GpuMemory(),
			joins: new JoinedBuilds(new Map()),
			lostBuilds: [] as number[],
			takeListing() {},
		};
		const memory = new WebAssembly.Memory({ initial: 1 });
		const block = slots.buffer;
		for (const place of [Slot.DrawListAddress0, Slot.DrawListAddress1, Slot.DrawListWords0])
			Atomics.store(slots, place, 0);
		const replay = new FrameReplay(backend as never, memory, block);
		const renderer = {
			prepare: (frame: number) => {
				// The core of this test records no list, so each frame's is empty.
				Atomics.store(slots, Slot.DrawListAddress0 + (frame & 1), 0);
				Atomics.store(slots, Slot.DrawListWords0 + (frame & 1), 0);
				return replay.prepare(frame);
			},
			get building() {
				return replay.building;
			},
			get holding() {
				return backend.holding;
			},
			drawFrame: ({ frame }: { frame: number }) => {
				const draws = !frameLoadsOnly(slots, frame);
				replay.replay(frame, draws);
				replay.publishBuilds(0);
				if (draws) drew.push({ frame, wanted: builds.wanted });
			},
			firstFramePipelines: 0,
			finished: () => Promise.resolve(true),
			confirmLoss: () => Promise.resolve(undefined),
			resize() {},
		};
		Atomics.store(slots, Slot.Running, 1);
		const loop = runRenderLoop(renderer as never, block, createMetricsBuffer(false, 0), {});
		const recorded = (held.scene.runner as unknown as { recorded: { frame: number } }).recorded;
		const play = async (ms: number) => {
			for (let k = 0; k < ms / 50; k++) {
				if (Atomics.load(slots, Slot.FramesTaken) === Atomics.load(slots, Slot.FramesPublished)) {
					held.scene.frames(50);
					Atomics.store(slots, Slot.FramesPublished, recorded.frame);
				}
				for (const callback of pending.splice(0)) callback(held.scene.now());
				await flush();
			}
		};
		const end = () => {
			loop.stop();
			scope.requestAnimationFrame = before;
		};
		return { ...held, slots, builds, drew, play, end };
	};

	it('reaches the first frame under a hold and shows it with its shaders, through the real frame loop', async () => {
		for (const queue of [false, true]) {
			const { state, hold, builds, drew, play, finish, end, slots } = await joinedStart();
			try {
				if (!queue) builds.queued = 0;
				await play(3000);
				expect({ queue, reached: state.reached, hold: hold(), drew }).toEqual({
					queue,
					reached: false,
					hold: 1,
					drew: [],
				});
				builds.wanted = 0;
				await play(300);
				// The frame was reached and nothing showed.
				expect({ queue, reached: state.reached, drew }).toEqual({ queue, reached: true, drew: [] });
				expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
				// The marked work makes pipelines, then ends while they build.
				builds.wanted = 1;
				await play(200);
				finish();
				await play(5000);
				expect({ queue, hold: hold(), drew }).toEqual({ queue, hold: 1, drew: [] });
				builds.wanted = 0;
				builds.queued = 0;
				await play(1000);
				expect(hold()).toBe(0);
				expect(drew.length).toBeGreaterThan(0);
				expect(drew[0]?.wanted).toBe(0);
				expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBeGreaterThan(0);
			} finally {
				end();
			}
		}
	});

	it('shows the first frame at the limit where a build never ends after the first ones', async () => {
		const { hold, builds, drew, play, finish, end } = await joinedStart();
		try {
			builds.wanted = 0;
			await play(300);
			finish();
			builds.queued = 1;
			await play(FIRST_SIGHT_LIMIT_MS + 1000);
			expect(hold()).toBe(0);
			expect(drew.length).toBeGreaterThan(0);
		} finally {
			end();
		}
	});

	it('reaches the first frame after the GPU was lost under the hold', async () => {
		const { state, hold, builds, drew, play, finish, end, slots } = await joinedStart();
		try {
			await play(500);
			Atomics.store(slots, Slot.PipelinesBuilt, 0);
			Atomics.store(slots, Slot.FramePipelinesBuilt, 0);
			Atomics.add(slots, Slot.GpuEpoch, 1);
			await play(500);
			expect(state.reached).toBe(false);
			builds.wanted = builds.queued = 0;
			await play(500);
			expect(state.reached).toBe(true);
			finish();
			await play(1000);
			expect(hold()).toBe(0);
			expect(drew[0]?.wanted).toBe(0);
		} finally {
			end();
		}
	});

	it('shows the first frame at the limit while a compile or marked work never ends', async () => {
		for (const never of ['compile', 'work'] as const) {
			const { scene, state, hold, built, finish } = await heldStart(true);
			const { slots } = scene.control;
			built();
			scene.frames(50);
			await flush();
			expect(state.reached).toBe(true);
			const reachedAt = scene.now();
			if (never !== 'work') finish();
			if (never === 'compile') Atomics.store(slots, Slot.PipelinesBuilding, 1);
			await flush();
			// No build ends for far longer than the stuck time, and the hold stays.
			scene.frames(FIRST_SIGHT_LIMIT_MS - 100);
			expect(hold()).toBe(1);
			scene.frames(200);
			expect(hold()).toBe(0);
			expect(scene.now() - reachedAt).toBeGreaterThanOrEqual(FIRST_SIGHT_LIMIT_MS);
		}
	});

	it('holds the first sight for pipelines that a load creates just after the first builds ended', async () => {
		const { scene, hold, built, finish } = await heldStart(true);
		const { slots } = scene.control;
		built();
		scene.frames(50);
		await flush();
		// The first view's builds have ended; the named work is still loading.
		scene.frames(1000);
		expect(hold()).toBe(1);
		// The load lands and creates its pipelines, then its work ends while they compile.
		Atomics.store(slots, Slot.PipelinesBuilding, 1);
		finish();
		await flush();
		scene.frames(9000);
		expect(hold()).toBe(1);
		// The burst ends within the limit, and the hold ends one quiet window after it.
		Atomics.store(slots, Slot.PipelinesBuilding, 0);
		scene.frames(300);
		expect(hold()).toBe(1);
		scene.frames(100);
		expect(hold()).toBe(0);
	});

	it('holds nothing for unmarked work or a load that never ends', async () => {
		const { scene, state, hold, built } = await heldStart(true, false);
		expect(hold()).toBe(0);
		const residency = (scene.runner as unknown as { residency: object }).residency;
		Object.defineProperty(residency, 'loads', { get: () => 1 });
		built();
		scene.frames(500);
		await flush();
		// The thread that draws shows the first frame at once, and only that resolves it.
		expect(hold()).toBe(0);
		expect(state.reached).toBe(false);
		scene.firstFrame();
		scene.frames(50);
		await flush();
		expect(state.reached).toBe(true);
	});

	it('ends the hold once the marked work ends, though another load never ends', async () => {
		const { scene, hold, built, finish } = await heldStart(true);
		const residency = (scene.runner as unknown as { residency: object }).residency;
		Object.defineProperty(residency, 'loads', { get: () => 1 });
		built();
		scene.frames(50);
		await flush();
		finish();
		await flush();
		scene.frames(400);
		expect(hold()).toBe(0);
	});

	it("holds the first sight for work marked after the sketch's first frame resolved under the hold", async () => {
		const { scene, state, hold, built, finish } = await heldStart(true);
		built();
		scene.frames(50);
		await flush();
		expect(state.reached).toBe(true);
		// Work that waited for the sketch's first frame is marked while the frame is still held.
		let later = () => {};
		scene.context.engine.settleAfter(
			new Promise<void>((resolve) => {
				later = resolve;
			}),
			{ beforeFirstFrame: true },
		);
		finish();
		await flush();
		scene.frames(1000);
		expect(hold()).toBe(1);
		later();
		await flush();
		scene.frames(400);
		expect(hold()).toBe(0);
	});

	it('warns in a development build of a mark made after the first frame showed', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const { scene, state } = await heldStart(false, false);
			scene.firstFrame();
			scene.frames(500);
			await flush();
			expect(state.reached).toBe(true);
			expect(warn).not.toHaveBeenCalled();
			scene.context.engine.settleAfter(Promise.resolve(), { beforeFirstFrame: true });
			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0]?.[0])).toContain('beforeFirstFrame');
		} finally {
			warn.mockRestore();
		}
	});

	it('gives a new setup its own hold of the first sight', async () => {
		for (const [marks, ends] of [
			[false, 'resolve'],
			[true, 'resolve'],
			[true, 'reject'],
		] as const) {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
			const never = () => new Promise<void>(() => {});
			let end: { resolve: () => void; reject: (error: Error) => void } | undefined;
			const old = new Promise<void>((resolve, reject) => {
				end = { resolve, reject };
			});
			const { runner, stopDrawing } = await start(
				(context) => {
					context.engine.settleAfter(old, { beforeFirstFrame: true });
					return {};
				},
				undefined,
				{ control, drawing: { presentedMs: 16, completedMs: 16 } },
			);
			const held = runner as unknown as { sightHolds: number; sightHeld: boolean };
			try {
				expect(Atomics.load(control.slots, Slot.FirstSightHold)).toBe(1);
				expect(held.sightHolds).toBe(1);
				// The new setup marks its own work or none.
				await runner.swap(
					defineSketch((context) => {
						if (marks) context.engine.settleAfter(never(), { beforeFirstFrame: true });
						return {};
					}),
					'http://localhost/swapped.ts',
					undefined,
					{ stage: () => {} },
				);
				expect(held.sightHolds).toBe(marks ? 1 : 0);
				expect(held.sightHeld).toBe(marks);
				if (!marks) expect(Atomics.load(control.slots, Slot.FirstSightHold)).toBe(0);
				// The old setup's marked work ends after the swap, and leaves the new setup's alone.
				if (ends === 'resolve') end?.resolve();
				else end?.reject(new Error('the old load failed'));
				await flush();
				expect(held.sightHolds).toBe(marks ? 1 : 0);
				expect(held.sightHeld).toBe(marks);
			} finally {
				stopDrawing();
			}
		}
	});

	it('starts the model loaders and the materials only while marked work holds the first sight where builds stall', async () => {
		const list = 'http://localhost/assets/early-0a1b2c3d-materials.json';
		const asked: string[] = [];
		const { fetch } = globalThis;
		globalThis.fetch = Object.assign(
			(input: string | URL | Request) => {
				asked.push(String(input));
				return Promise.resolve(new Response('{}'));
			},
			{ preconnect: () => {} },
		) as typeof globalThis.fetch;
		try {
			for (const [stalled, marked, warms] of [
				[true, true, true],
				[false, true, false],
				[true, false, false],
			] as const) {
				asked.length = 0;
				const { scene, built } = await heldStart(stalled, marked, list);
				scene.frames(50);
				await flush();
				const runner = scene.runner as unknown as {
					loadersWarmed: boolean;
					transcoderWarmed: boolean;
				};
				expect(runner.loadersWarmed).toBe(warms);
				expect(asked.includes(list)).toBe(warms);
				// The transcoder compiles only once the first frame's own pipelines are built.
				expect(runner.transcoderWarmed).toBe(false);
				built();
				scene.frames(50);
				await flush();
				expect(runner.transcoderWarmed).toBe(warms);
			}
		} finally {
			globalThis.fetch = fetch;
		}
	});

	it('lets no unmarked work hold the first sight, and ends the hold once marked work ends or fails', async () => {
		for (const ends of ['resolve', 'reject'] as const) {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
			let end: { resolve: () => void; reject: (error: Error) => void } | undefined;
			const scene = await settling(
				(context) => {
					context.engine.settleAfter(
						new Promise<void>((resolve, reject) => {
							end = { resolve, reject };
						}),
						{ beforeFirstFrame: true },
					);
					// Unmarked work that never ends holds the settled scene, and no frame.
					context.engine.settleAfter(new Promise<void>(() => {}));
					return {};
				},
				{ control },
			);
			const hold = () => Atomics.load(control.slots, Slot.FirstSightHold);
			const recorded = (scene.runner as unknown as { recorded: { frame: number } }).recorded;
			scene.frames(100);
			Atomics.store(control.slots, Slot.FramePipelinesBuilt, recorded.frame);
			scene.frames(100);
			await flush();
			expect(hold()).toBe(1);
			if (ends === 'resolve') end?.resolve();
			else end?.reject(new Error('the marked load failed'));
			await flush();
			// A quiet window after the marked work ended or failed, the hold ends, far before its limit.
			scene.frames(500);
			expect(hold()).toBe(0);
		}
	});

	it('holds no first sight in a start that holds its frames for a test', async () => {
		const control = controlViews(createControlBuffer(false));
		Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
		const { runner, stopDrawing } = await start(
			(context) => {
				context.engine.settleAfter(new Promise<void>(() => {}), { beforeFirstFrame: true });
				return {};
			},
			undefined,
			{ control, holdSeconds: 0 },
		);
		try {
			expect(Atomics.load(control.slots, Slot.FirstSightHold)).toBe(0);
			expect((runner as unknown as { sightHeld: boolean }).sightHeld).toBe(false);
		} finally {
			stopDrawing();
		}
	});

	it('refuses a settle option that it does not take', async () => {
		const { scene } = await heldStart(false);
		const engine = scene.context.engine as unknown as {
			settleAfter: (work: Promise<void>, options: unknown) => void;
		};
		expect(() => engine.settleAfter(Promise.resolve(), { first: true })).toThrow('E1213');
		expect(() => engine.settleAfter(Promise.resolve(), { beforeFirstFrame: 1 })).toThrow('E1213');
	});

	it('lets no build ahead of another preset hold the first sight', async () => {
		const { scene, hold, built, finish } = await heldStart(true);
		built();
		scene.frames(50);
		await flush();
		finish();
		await flush();
		Object.defineProperty(scene.runner, 'prebuilding', { value: true });
		scene.frames(400);
		expect(hold()).toBe(0);
	});

	it('leaves the first frame as it was where no stall shows, whatever the hold slot says', async () => {
		const { scene, state, hold, built, finish } = await heldStart(false);
		expect(hold()).toBe(1);
		built();
		scene.frames(500);
		await flush();
		// With no stall the thread that draws shows the first frame, and only that resolves it.
		expect(state.reached).toBe(false);
		scene.firstFrame();
		scene.frames(50);
		await flush();
		expect(state.reached).toBe(true);
		finish();
		await flush();
		scene.frames(400);
		expect(hold()).toBe(0);
	});

	describe('the texel bytes that a slow frame of a load uploads', () => {
		const MIB = 1024 * 1024;
		/** A scene with a waiting texture, and the upload budgets in MiB that the core got since the last read. */
		async function loading(callbacks?: (context: SketchContext) => object) {
			const textures = { waiting: 1, sent: 0 };
			const waits = () => textures.waiting;
			const stat = waitingTextures(waits, waits, waits);
			const scene = await settling(callbacks, {
				answers: {
					textureStat: (field) =>
						field === C.TEXTURE_STAT_LAST_FRAME_BYTES ? textures.sent * MIB : stat(field),
				},
			});
			const option = textureOption(C.TEXTURE_OPTION_UPLOAD_BUDGET, 0).slice(0, -1);
			const budgets = () =>
				scene.log
					.splice(0)
					.filter((line) => line.startsWith(option))
					.map((line) => Number(line.slice(option.length)) / MIB);
			budgets();
			return { ...scene, textures, budgets };
		}

		it('is what frames at the full rate would have sent, to a limit, until the scene settles', async () => {
			const scene = await loading();
			scene.pause(16);
			expect(scene.budgets()).toEqual([]);
			scene.pause(50);
			scene.pause(1000);
			scene.pause(16);
			expect(scene.budgets()).toEqual([12, 16, 4]);
			scene.pause(1000);
			scene.textures.waiting = 0;
			scene.pause(1000);
			expect(scene.budgets()).toEqual([16, 4]);
			scene.firstFrame();
			scene.frames(3000);
			expect(scene.heard).toHaveLength(1);
			scene.textures.waiting = 1;
			scene.pause(1000);
			expect(scene.budgets()).toEqual([]);
		});

		it('leaves no more than a limit waiting for the GPU, however long the GPU answers nothing', async () => {
			const scene = await loading();
			const completion = new FrameRecorder(scene.metrics, Role.Completion);
			const finish = (frame: number) => {
				completion.begin(frame);
				completion.commit(1);
			};
			scene.textures.sent = 14;
			scene.pause(1000);
			scene.pause(1000);
			expect(scene.budgets()).toEqual([16]);
			scene.textures.sent = 4;
			scene.pause(1000);
			expect(scene.budgets()).toEqual([4]);
			// With no room left, a frame sends the least that the core knows: one row of a texture.
			scene.textures.sent = 0;
			scene.pause(1000);
			scene.pause(1000);
			expect(scene.budgets()).toEqual([1 / MIB]);
			finish(scene.runner.step(scene.now()) - 1);
			scene.pause(1000);
			expect(scene.budgets()).toEqual([16]);
		});

		it("is a new preset's own at once, and never replaces the budget that the sketch chose", async () => {
			let context: SketchContext | undefined;
			const scene = await loading((ctx) => {
				context = ctx;
				return {};
			});
			scene.pause(1000);
			context?.quality.set({ maxAnisotropy: 2 });
			scene.pause(1000);
			expect(scene.budgets()).toEqual([16]);
			context?.quality.set({ uploadBytesPerFrame: MIB });
			scene.pause(1000);
			scene.pause(16);
			expect(scene.budgets()).toEqual([1]);
		});

		it('gives way to the budget that a sketch chooses, also when the setting has that value already', async () => {
			let context: SketchContext | undefined;
			const choose = (ctx: SketchContext) => {
				context = ctx;
				return {};
			};
			const same = await loading(choose);
			same.pause(1000);
			context?.quality.set({ uploadBytesPerFrame: 4 * MIB });
			same.pause(1000);
			same.pause(1000);
			expect(same.budgets()).toEqual([16, 4]);

			const below = await loading(choose);
			below.pause(1000);
			context?.textures.setUploadBudget(MIB / 1024);
			below.pause(1000);
			expect(below.budgets()).toEqual([16, 1 / 1024]);
		});
	});

	it('settles one quiet window after the first frame, and never before that frame', async () => {
		const scene = await settling();
		scene.frames(2000);
		expect(scene.heard).toEqual([]);
		scene.firstFrame();
		scene.frames(50);
		settlesAfterWindow(scene, scene.now());
	});

	/** The texture figures that a test gives the page, and the load that it started. */
	interface Textures {
		/** Textures that wait to upload, all in the first view. */
		waiting: number;
		/** Residency groups whose full chains wait, with bit `n` for group `n`. */
		full: number;
		load?: { end(): void };
	}

	/** A scene that a busy state acts on. */
	interface Busy {
		context: SketchContext;
		control: ReturnType<typeof controlViews>;
		textures: Textures;
	}

	/** Each state that keeps the scene busy: `busy` starts it and `clear` ends it. */
	const BUSY_STATES: { name: string; busy: (scene: Busy) => void; clear: (scene: Busy) => void }[] =
		[
			{
				name: 'a texture load runs',
				busy: ({ context, textures }) => {
					textures.load = context.textures.residency.begin(undefined, 'assets.loadTexture');
				},
				clear: ({ textures }) => textures.load?.end(),
			},
			{
				name: 'a texture waits to upload',
				busy: ({ textures }) => {
					textures.waiting = 2;
				},
				clear: ({ textures }) => {
					textures.waiting = 0;
				},
			},
			{
				name: 'a texture waits for its full chain',
				busy: ({ textures }) => {
					textures.full = 1;
				},
				clear: ({ textures }) => {
					textures.full = 0;
				},
			},
			{
				name: 'a pipeline builds',
				busy: ({ control }) => Atomics.store(control.slots, Slot.PipelinesBuilding, 1),
				clear: ({ control }) => Atomics.store(control.slots, Slot.PipelinesBuilding, 0),
			},
		];

	for (const state of BUSY_STATES)
		for (const from of ['the setup', 'play'] as const)
			it(`holds the signal while ${state.name} from ${from}, and settles one quiet window after it ends`, async () => {
				const textures: Textures = { waiting: 0, full: 0 };
				let context: SketchContext | undefined;
				const scene = await settling(
					(ctx) => {
						context = ctx;
						return {};
					},
					{
						answers: {
							textureStat: waitingTextures(
								() => textures.waiting,
								() => (textures.waiting > 0 ? 1 : 0),
								() => (textures.waiting > 0 ? 1 : textures.full),
							),
						},
					},
				);
				const busy: Busy = { context: context as SketchContext, control: scene.control, textures };
				if (from === 'the setup') state.busy(busy);
				scene.firstFrame();
				scene.frames(50);
				if (from === 'play') {
					// The state starts inside the first frame's quiet window.
					scene.frames(200);
					state.busy(busy);
				}
				scene.frames(3000);
				expect(scene.heard).toEqual([]);
				state.clear(busy);
				scene.frames(50);
				settlesAfterWindow(scene, scene.now());
			});

	it('holds the signal until each piece of work that the sketch named ends', async () => {
		const first = Promise.withResolvers<void>();
		const second = Promise.withResolvers<void>();
		const scene = await settling((ctx) => {
			ctx.engine.settleAfter(first.promise);
			ctx.engine.settleAfter(second.promise);
			return {};
		});
		scene.firstFrame();
		scene.frames(3000);
		expect(scene.heard).toEqual([]);
		first.resolve();
		await flush();
		scene.frames(3000);
		expect(scene.heard).toEqual([]);
		second.resolve();
		await flush();
		scene.frames(50);
		settlesAfterWindow(scene, scene.now());
	});

	it('starts the quiet window again when a load starts inside it', async () => {
		let context: SketchContext | undefined;
		const scene = await settling((ctx) => {
			context = ctx;
			return {};
		});
		scene.firstFrame();
		scene.frames(50);
		const firstQuiet = scene.now();
		scene.frames(200);
		const load = context?.textures.residency.begin(undefined, 'assets.loadTexture');
		scene.frames(50);
		load?.end();
		scene.frames(50);
		const quiet = scene.now();
		// The first window has passed, but the load restarted it.
		scene.frames(firstQuiet + 350 - scene.now());
		expect(scene.heard).toEqual([]);
		settlesAfterWindow(scene, quiet);
	});

	it("times the quiet window in the frames' own time, which a pause of the page stops", async () => {
		const scene = await settling();
		scene.firstFrame();
		scene.frames(50);
		const quiet = scene.now();
		scene.frames(200);
		// The page resumes after a long pause, and its next frame counts no sketch time.
		Atomics.add(scene.control.slots, Slot.Resumes, 1);
		scene.pause(10_000);
		expect(scene.heard).toEqual([]);
		scene.frames(50);
		expect(scene.heard).toEqual([]);
		scene.frames(100);
		expect(scene.heard.length).toBe(1);
		expect(scene.heard[0]).toBeGreaterThan(quiet + 10_000);
	});

	it('waits for the pipelines that the core builds behind the first frame, past a quiet window', async () => {
		// A slow device asks for those pipelines after a quiet window: until it has built them, a
		// frame draws without them, and no pipeline builds in the meantime.
		let late = 1;
		const scene = await settling(undefined, {
			answers: { latePipelinesPending: () => late },
		});
		scene.firstFrame();
		scene.frames(2000);
		expect(scene.heard).toEqual([]);
		late = 0;
		scene.frames(50);
		settlesAfterWindow(scene, scene.now());
	});

	it('ends the quiet window on the step after the scene stands quiet when each frame takes seconds', async () => {
		const scene = await settling();
		scene.firstFrame();
		// On a GPU that takes seconds over each frame, the step cap counts a quarter second of
		// sketch time for each. The scene first stands quiet at the first of these steps, and the
		// next step, seconds later, ends the window.
		scene.pause(4000);
		expect(scene.heard).toEqual([]);
		scene.pause(4000);
		expect(scene.heard).toEqual([scene.now()]);
	});

	it('reports once: work, loads and builds after the scene settled do not report it again', async () => {
		let context: SketchContext | undefined;
		const scene = await settling((ctx) => {
			context = ctx;
			return {};
		});
		scene.firstFrame();
		scene.frames(50);
		settlesAfterWindow(scene, scene.now());
		context?.engine.settleAfter(new Promise(() => {}));
		const load = context?.textures.residency.begin(undefined, 'assets.loadTexture');
		Atomics.store(scene.control.slots, Slot.PipelinesBuilding, 1);
		scene.frames(1000);
		load?.end();
		Atomics.store(scene.control.slots, Slot.PipelinesBuilding, 0);
		scene.frames(1000);
		expect(scene.heard.length).toBe(1);
	});

	/**
	 * A live runner with a stand-in for the thread that draws, whose first frame is done, and whose
	 * scene `setup` makes. `heard` gets the sketch time of each `settled` report. `frames` steps on
	 * by `ms`, a frame each 50 ms, and `swap` brings in the scene that its setup makes, whose clock
	 * starts again at 0.
	 */
	const swapping = async (
		setup: (context: SketchContext) => void = () => {},
		listeners: Parameters<typeof start>[2] = {},
	) => {
		const heard: number[] = [];
		let sketchMs = 0;
		let timestamp = 0;
		const started = await start(
			(context) => {
				setup(context);
				return {};
			},
			undefined,
			{
				drawing: { presentedMs: 16, completedMs: 16 },
				settled: () => heard.push(sketchMs),
				...listeners,
			},
		);
		const { runner, control, metrics } = started;
		runner.step(timestamp);
		new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
		return {
			...started,
			heard,
			frames: (ms: number) => {
				const end = sketchMs + ms;
				while (sketchMs < end) {
					timestamp += 50;
					sketchMs += 50;
					Atomics.store(control.slots, Slot.FramesPublished, runner.step(timestamp));
					Atomics.notify(control.slots, Slot.FramesPublished);
				}
			},
			swap: async (next: (context: SketchContext) => void | Promise<void> = () => {}) => {
				await runner.swap(
					defineSketch(async (context) => {
						await next(context);
						return {};
					}),
					'http://localhost/swapped.ts',
					undefined,
					{ stage: () => {} },
				);
				sketchMs = 0;
			},
		};
	};

	it('settles a scene that a swap brought in one quiet window after its own first frame', async () => {
		const scene = await swapping();
		try {
			// The old scene turns quiet late on its own clock, and the swap comes inside its window.
			Atomics.store(scene.control.slots, Slot.PipelinesBuilding, 1);
			scene.frames(2000);
			Atomics.store(scene.control.slots, Slot.PipelinesBuilding, 0);
			scene.frames(100);
			expect(scene.heard).toEqual([]);
			await scene.swap();
			scene.frames(1000);
			expect(scene.heard.length).toBe(1);
			expect(scene.heard[0]).toBeLessThanOrEqual(400);
		} finally {
			scene.stopDrawing();
		}
	});

	it('lets a swap end the holds of work that the old scene named and that never ends', async () => {
		const scene = await swapping((ctx) => ctx.engine.settleAfter(new Promise(() => {})));
		try {
			scene.frames(1000);
			expect(scene.heard).toEqual([]);
			await scene.swap();
			scene.frames(1000);
			expect(scene.heard.length).toBe(1);
			expect(scene.heard[0]).toBeLessThanOrEqual(400);
		} finally {
			scene.stopDrawing();
		}
	});

	it("keeps the new scene's holds when work that the old scene named ends after a swap", async () => {
		const old = Promise.withResolvers<void>();
		const fresh = Promise.withResolvers<void>();
		const scene = await swapping((ctx) => ctx.engine.settleAfter(old.promise));
		try {
			scene.frames(500);
			await scene.swap((ctx) => ctx.engine.settleAfter(fresh.promise));
			old.resolve();
			await flush();
			scene.frames(1000);
			expect(scene.heard).toEqual([]);
			fresh.resolve();
			await flush();
			scene.frames(1000);
			expect(scene.heard.length).toBe(1);
		} finally {
			scene.stopDrawing();
		}
	});

	/** What the page hears of a scene's end: each signal, named work's failure and sketch error. */
	const listening = () => {
		const heard: string[] = [];
		return {
			heard,
			listeners: {
				built: () => heard.push('built'),
				settled: () => heard.push('settled'),
				workFailed: (detail: string) => heard.push(`failed: ${detail}`),
				settledFailed: () => heard.push('settled fails'),
				sketchError: (message: string) => heard.push(`sketch error: ${message}`),
			},
		};
	};

	/**
	 * What the page's signals hear of work that failed with `message`, while no calibration runs:
	 * the built signal fails with its detail, and the settled signal fails then.
	 */
	const failure = (message: string) => [
		`failed: work that the sketch named with ctx.engine.settleAfter() failed: ${message}.`,
		'settled fails',
	];

	/**
	 * Runs `test` with a silent console, and checks that the console got `errors`, in order, and that
	 * no rejection stayed unhandled.
	 */
	const watched = async (errors: unknown[], test: () => Promise<void>): Promise<void> => {
		const unhandled: unknown[] = [];
		const listen = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', listen);
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			await test();
			await new Promise((resolve) => setTimeout(resolve, 10));
			// By position in `errors`, as a value that cannot be read, such as a revoked proxy, has no
			// deep equality.
			const logged = error.mock.calls.map(([first]) => errors.indexOf(first));
			expect(logged).toEqual(errors.map((_, k) => k));
			expect(unhandled).toEqual([]);
		} finally {
			error.mockRestore();
			process.off('unhandledRejection', listen);
		}
	};

	/** A live scene of a running engine that names `works`, with what the page hears of it. */
	const naming = async (works: readonly PromiseLike<unknown>[]) => {
		const { heard, listeners } = listening();
		let at = 0;
		const started = await start(
			(ctx) => {
				for (const work of works) ctx.engine.settleAfter(work);
				return {};
			},
			undefined,
			{ running: true, ...listeners },
		);
		started.runner.step(at);
		return {
			...started,
			heard,
			frames: (ms: number) => {
				for (const end = at + ms; at < end; at += 50) started.runner.step(at + 50);
			},
			firstFrame: () => new FrameRecorder(started.metrics, Role.Render).markFirstFrameDone(),
		};
	};

	const BEFORE_OR_AFTER = ['before', 'after'] as const;
	for (const when of BEFORE_OR_AFTER)
		it(`reports named work that fails ${when} the first frame once, and the scene never settles`, async () => {
			const error = new Error('the garden did not grow');
			await watched([error], async () => {
				const work = Promise.withResolvers<void>();
				const scene = await naming([work.promise]);
				if (when === 'after') scene.firstFrame();
				scene.frames(1000);
				work.reject(error);
				await flush();
				if (when === 'before') scene.firstFrame();
				scene.frames(3000);
				expect(scene.heard).toEqual([
					...failure('the garden did not grow'),
					'sketch error: the garden did not grow',
				]);
			});
		});

	it('fails the signals at the first of two pieces of work, and reports the failure of both', async () => {
		const errors = [new Error('the garden did not grow'), new Error('the pond stayed dry')];
		await watched(errors, async () => {
			const works = errors.map(() => Promise.withResolvers<void>());
			const scene = await naming(works.map((work) => work.promise));
			scene.firstFrame();
			for (const [k, work] of works.entries()) {
				work.reject(errors[k]);
				await flush();
				scene.frames(1000);
			}
			expect(scene.heard).toEqual([
				...failure('the garden did not grow'),
				'sketch error: the garden did not grow',
				'sketch error: the pond stayed dry',
			]);
		});
	});

	it('never settles when one piece of work failed and the other one ended well', async () => {
		const error = new Error('the garden did not grow');
		await watched([error], async () => {
			const bad = Promise.withResolvers<void>();
			const good = Promise.withResolvers<void>();
			const scene = await naming([bad.promise, good.promise]);
			scene.firstFrame();
			bad.reject(error);
			await flush();
			good.resolve();
			await flush();
			scene.frames(3000);
			expect(scene.heard).toEqual([
				...failure('the garden did not grow'),
				'sketch error: the garden did not grow',
			]);
		});
	});

	it('fails the signals for work that had already rejected when the sketch named it', async () => {
		const error = new Error('the garden did not grow');
		await watched([error], async () => {
			const scene = await naming([Promise.reject(error)]);
			scene.firstFrame();
			scene.frames(1000);
			expect(scene.heard).toEqual([
				...failure('the garden did not grow'),
				'sketch error: the garden did not grow',
			]);
		});
	});

	for (const [name, reason, text] of [
		['a string', 'no garden', 'no garden'],
		['undefined', undefined, 'undefined'],
		['null', null, 'null'],
		['a number', 404, '404'],
		['a symbol', Symbol('no garden'), 'Symbol(no garden)'],
		['an object with no prototype', Object.create(null), 'a value that has no text'],
	] as const)
		it(`reports work that rejects with ${name}, which is no Error, in words`, async () => {
			await watched([reason], async () => {
				const scene = await naming([Promise.reject(reason)]);
				expect(scene.heard).toEqual([...failure(text), `sketch error: ${text}`]);
			});
		});

	/** A proxy whose handler was revoked, so each read of it throws. */
	const revokedProxy = () => {
		const { proxy, revoke } = Proxy.revocable({}, {});
		revoke();
		return proxy;
	};
	const NO_TEXT = 'a value that has no text';
	const throws = (what: string) => () => {
		throw new Error(`no ${what}`);
	};
	for (const [name, make, text] of [
		[
			'an Error whose message is undefined',
			() => Object.assign(new Error('x'), { message: undefined }),
			'undefined',
		],
		[
			'an Error whose message is null',
			() => Object.assign(new Error('x'), { message: null }),
			'null',
		],
		[
			'an Error whose message is an object',
			() => Object.assign(new Error('x'), { message: { code: 5 } }),
			'[object Object]',
		],
		[
			'an Error whose message throws',
			() => Object.defineProperty(new Error('x'), 'message', { get: throws('message') }),
			NO_TEXT,
		],
		['an object whose text throws', () => ({ toString: throws('text') }), NO_TEXT],
		['a revoked proxy', revokedProxy, NO_TEXT],
	] as const)
		it(`reports work that rejects with ${name} in words, and releases its hold`, async () => {
			const reason = make();
			await watched([reason], async () => {
				const scene = await naming([Promise.reject(reason)]);
				expect(scene.heard).toEqual([...failure(text), `sketch error: ${text}`]);
				expect((scene.runner as unknown as { settleHolds: number }).settleHolds).toBe(0);
			});
		});

	it('reports nothing for work that catches its own rejection, and the scene settles', async () => {
		await watched([], async () => {
			const scene = await naming([Promise.reject(new Error('no birds')).catch(() => {})]);
			scene.firstFrame();
			scene.frames(1000);
			expect(scene.heard).toEqual(['built', 'settled']);
		});
	});

	it('reports work that is named after the scene settled and fails as a sketch error alone', async () => {
		const error = new Error('the later wave did not load');
		await watched([error], async () => {
			const scene = await naming([]);
			scene.firstFrame();
			scene.frames(1000);
			expect(scene.heard).toEqual(['built', 'settled']);
			scene.context.engine.settleAfter(Promise.reject(error));
			await flush();
			scene.frames(1000);
			expect(scene.heard).toEqual([
				'built',
				'settled',
				'sketch error: the later wave did not load',
			]);
		});
	});

	it('reports nothing for work that fails because the engine stops, at each step of the stop', async () => {
		await watched([], async () => {
			// A stop clears the running slot first, and ends the sketch later.
			const stopping = Promise.withResolvers<void>();
			const first = await naming([stopping.promise]);
			Atomics.store(first.control.slots, Slot.Running, 0);
			stopping.reject(new EngineError('E1420', 'a call reached the engine after it stopped.'));
			await flush();
			expect(first.heard).toEqual([]);
			const ended = Promise.withResolvers<void>();
			const second = await naming([ended.promise]);
			second.runner.dispose();
			ended.reject(new Error('the download was cut off'));
			await flush();
			expect(second.heard).toEqual([]);
		});
	});

	it('reports nothing for work of a scene that a swap replaced, and the new scene settles', async () => {
		await watched([], async () => {
			const { heard, listeners } = listening();
			const old = Promise.withResolvers<void>();
			const scene = await swapping((ctx) => ctx.engine.settleAfter(old.promise), listeners);
			try {
				scene.frames(500);
				await scene.swap();
				old.reject(new Error('the old garden did not grow'));
				await flush();
				scene.frames(1000);
				expect(heard).toEqual(['built', 'settled']);
			} finally {
				scene.stopDrawing();
			}
		});
	});

	it('reports nothing for work of a swapped scene whose own setup failed', async () => {
		await watched([], async () => {
			const { heard, listeners } = listening();
			const fresh = Promise.withResolvers<void>();
			const scene = await swapping(() => {}, listeners);
			try {
				scene.frames(50);
				await expect(
					scene.swap((ctx) => {
						ctx.engine.settleAfter(fresh.promise);
						throw new Error('the new setup failed');
					}),
				).rejects.toThrow('the new setup failed');
				fresh.reject(new Error('its objects went'));
				await flush();
				expect(heard).toEqual([]);
			} finally {
				scene.stopDrawing();
			}
		});
	});

	it('reports only the failure of a swapped scene whose setup awaits the named work that fails', async () => {
		await watched([], async () => {
			const { heard, listeners } = listening();
			const scene = await swapping(() => {}, listeners);
			try {
				scene.frames(50);
				await expect(
					scene.swap(async (ctx) => {
						// The work's own handler runs before the setup's wait, as a real load's does.
						const load = new Promise((_, reject) =>
							setTimeout(() => reject(new Error('the new model did not load')), 0),
						);
						ctx.engine.settleAfter(load);
						await load;
					}),
				).rejects.toThrow('the new model did not load');
				await flush();
				scene.frames(1000);
				expect(heard).toEqual([]);
			} finally {
				scene.stopDrawing();
			}
		});
	});

	it('reports only the failed start for a setup that awaits the named work that fails', async () => {
		await watched([], async () => {
			const { heard, listeners } = listening();
			await expect(
				start(
					async ({ engine }) => {
						const load = new Promise((_, reject) =>
							setTimeout(() => reject(new Error('a model file did not load')), 0),
						);
						engine.settleAfter(load);
						await load;
						return {};
					},
					undefined,
					{ running: true, ...listeners },
				),
			).rejects.toThrow('a model file did not load');
			await flush();
			expect(heard).toEqual([]);
		});
	});

	it('reports named work that fails during the setup once the setup has returned', async () => {
		const error = new Error('the garden did not grow');
		await watched([error], async () => {
			const { heard, listeners } = listening();
			await start(
				async ({ engine }) => {
					engine.settleAfter(Promise.reject(error));
					await flush();
					heard.push('the setup returns');
					return {};
				},
				undefined,
				{ running: true, ...listeners },
			);
			expect(heard).toEqual([
				'the setup returns',
				...failure('the garden did not grow'),
				'sketch error: the garden did not grow',
			]);
		});
	});

	it('quotes an engine error of named work by its code and detail, without its fix and link', async () => {
		const error = new EngineError('E1108', 'loadTexture() got a file of 0 bytes.');
		await watched([error], async () => {
			const scene = await naming([Promise.reject(error)]);
			expect(scene.heard).toEqual([
				...failure('E1108: loadTexture() got a file of 0 bytes'),
				`sketch error: ${error.message}`,
			]);
		});
	});

	it('quotes an engine error that carries its own fix by its code and detail alone', async () => {
		const error = new EngineErrorWithFix(
			'E1213',
			'createMath() got no function for sin.',
			'Pass the four functions.',
		);
		await watched([error], async () => {
			const scene = await naming([Promise.reject(error)]);
			expect(scene.heard).toEqual([
				...failure('E1213: createMath() got no function for sin'),
				`sketch error: ${error.message}`,
			]);
		});
	});

	it('says that named work failed with no message', async () => {
		const error = new Error();
		await watched([error], async () => {
			const scene = await naming([Promise.reject(error)]);
			expect(scene.heard).toEqual([
				'failed: work that the sketch named with ctx.engine.settleAfter() failed with no message.',
				'settled fails',
				'sketch error: ',
			]);
		});
	});

	// The steps of a hold run with no wait, so the engine hears of a rejection only when the hold
	// waits: before its first step, and for the first frame that the thread that draws draws. That is
	// the held frame, or the step before it with the motion debug view. Thus, a failure in an early
	// step stops the hold there, before it draws, with every step before it run.
	for (const [when, at, steps, motion] of [
		['the setup', '0 seconds, in frame 0', 0, false],
		['the first step of the hold', '2 seconds, in frame 120', 120, false],
		[
			'the first step of the hold, with the motion debug view',
			'1.983 seconds, in frame 119',
			119,
			true,
		],
	] as const)
		it(`ends hold mode with the failure of work that fails in ${when}, at the time that it hears of it`, async () => {
			const error = new Error('the garden did not grow');
			await watched([error], async () => {
				const { heard, listeners } = listening();
				const work = Promise.withResolvers<void>();
				let updates = 0;
				const held = start(
					(ctx) => {
						ctx.engine.settleAfter(work.promise);
						if (when === 'the setup') work.reject(error);
						return {
							onUpdate: () => {
								updates++;
								work.reject(error);
							},
						};
					},
					undefined,
					{
						running: true,
						holdSeconds: 2,
						...(motion && { answers: { holdsFrameBefore: () => 1 } }),
						...listeners,
					},
				);
				await expect(held).rejects.toThrow(
					`E1408: hold mode stopped at ${at}: work that the sketch named with ctx.engine.settleAfter() failed: the garden did not grow.`,
				);
				expect(updates).toBe(steps);
				expect(heard).toEqual([
					...failure('the garden did not grow'),
					'sketch error: the garden did not grow',
				]);
			});
		});

	it('replays the whole session when named work fails, and reports the failure', async () => {
		const error = new Error('the garden did not grow');
		await watched([error], async () => {
			const session = await start(() => ({}), undefined, { record: true });
			for (const at of [0, 16, 32]) session.runner.step(at);
			const replay = decodeRecording((await session.runner.saveRecording()) as Uint8Array);
			const { heard, listeners } = listening();
			const { runner } = await start(
				(ctx) => {
					ctx.engine.settleAfter(Promise.reject(error));
					return {};
				},
				undefined,
				{ running: true, replay, ...listeners },
			);
			expect(runner.replayOutcome?.frames).toBe(3);
			expect(heard).toEqual([
				...failure('the garden did not grow'),
				'sketch error: the garden did not grow',
			]);
		});
	});

	it('leaves a held frame to the page, which settles it with the first frame: the held steps report nothing', async () => {
		const heard: string[] = [];
		const { runner } = await start(() => ({}), undefined, {
			holdSeconds: 1,
			settled: () => heard.push('settled'),
		});
		expect(runner.started).toBe(true);
		expect(heard).toEqual([]);
	});
});

describe('the texture loads that a setup starts and does not await', () => {
	/** Holds every fetch of a path in `held` until `release`; answers the rest at once. */
	function holdFetches(held: string[]) {
		let release = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const real = globalThis.fetch;
		globalThis.fetch = (async (input: URL) => {
			const path = new URL(String(input)).pathname;
			if (held.includes(path)) await released;
			return new Response('not an image', { status: 200 });
		}) as unknown as typeof fetch;
		return { release, restore: () => (globalThis.fetch = real) };
	}

	it('signals no residency while a load that counts its texture only after its download still downloads', async () => {
		const fetches = holdFetches(['/table.cube']);
		try {
			const heard: string[] = [];
			let pending: Promise<unknown> | undefined;
			const { runner } = await start(
				(ctx) => {
					pending = ctx.assets.loadLut('table.cube').catch(() => 'failed');
					return {};
				},
				undefined,
				{
					answers: { textureStat: () => 0 },
					resident: () => heard.push('all'),
					textureProgress: () => {},
				},
			);
			for (let k = 0; k < 4; k++) {
				runner.step(k * 16);
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			expect(heard).toEqual([]);
			fetches.release();
			await pending;
			runner.step(80);
			runner.step(96);
			expect(heard).toEqual(['all']);
		} finally {
			fetches.restore();
		}
	});

	it('signals residency once a load that the setup counted ends after the setup', async () => {
		const fetches = holdFetches(['/late.png']);
		try {
			const heard: string[] = [];
			let pending: Promise<unknown> | undefined;
			const { runner } = await start(
				(ctx) => {
					pending = ctx.assets.loadTexture('late.png').catch(() => 'failed');
					return {};
				},
				undefined,
				{
					answers: { textureStat: () => 0 },
					resident: () => heard.push('all'),
					textureProgress: () => {},
				},
			);
			runner.step(0);
			expect(heard).toEqual([]);
			fetches.release();
			await pending;
			for (let k = 1; k < 5; k++) {
				runner.step(k * 16);
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			expect(heard).toEqual(['all']);
		} finally {
			fetches.restore();
		}
	});
});

describe('SketchRunner and the download list', () => {
	/**
	 * Answers every fetch with its own path, and records each fetch's path and priority. A fetch of
	 * a path in `held` answers only when the test calls `release`.
	 */
	function recordFetches(held: string[] = []) {
		const fetched: [string, RequestPriority | undefined][] = [];
		let release = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const real = globalThis.fetch;
		globalThis.fetch = (async (input: URL, init?: RequestInit) => {
			const path = new URL(String(input)).pathname;
			fetched.push([path, init?.priority]);
			if (held.includes(path)) await released;
			return new Response(path);
		}) as unknown as typeof fetch;
		return { fetched, release, restore: () => (globalThis.fetch = real) };
	}

	const LIST = {
		downloads: ['a.glb', '/b.glb', 'c.glb', 'a.glb', new URL('http://localhost/d.bin')],
	};

	it('a live start begins two listed files at low priority before the setup runs, and the setup takes each without a second fetch', async () => {
		const fetches = recordFetches(['/a.glb', '/b.glb']);
		try {
			let atSetup: string[] = [];
			const { context } = await start(() => {
				atSetup = fetches.fetched.map(([path]) => path);
				return {};
			}, LIST);
			expect(atSetup).toEqual(['/a.glb', '/b.glb']);
			expect(fetches.fetched).toEqual([
				['/a.glb', 'low'],
				['/b.glb', 'low'],
			]);
			fetches.release();
			const files = await Promise.all(
				['a.glb', 'b.glb', 'c.glb', 'd.bin'].map((path) => context.assets.loadBinary(path)),
			);
			expect(files.map((bytes) => new TextDecoder().decode(bytes))).toEqual([
				'/a.glb',
				'/b.glb',
				'/c.glb',
				'/d.bin',
			]);
			// The repeat in the list downloads once, and every file downloads once.
			expect(fetches.fetched.map(([path]) => path).sort()).toEqual([
				'/a.glb',
				'/b.glb',
				'/c.glb',
				'/d.bin',
			]);
		} finally {
			fetches.restore();
		}
	});

	it('takes the downloads that the thread began as the module loaded, and begins none of its own', async () => {
		const fetches = recordFetches();
		try {
			const listed: ListedFiles = {};
			startListedFiles(
				listed,
				defineSketch(() => ({}), LIST),
				'http://localhost/',
			);
			expect(fetches.fetched.map(([path]) => path)).toEqual(['/a.glb', '/b.glb']);
			const { context } = await start(() => ({}), LIST, { listed });
			await context.assets.loadBinary('a.glb');
			await context.assets.loadBinary('/c.glb');
			expect(fetches.fetched.filter(([path]) => path === '/a.glb')).toHaveLength(1);
			expect(fetches.fetched.filter(([path]) => path === '/c.glb')).toHaveLength(1);
		} finally {
			fetches.restore();
		}
	});

	for (const [mode, modes] of [
		['hold mode', { holdSeconds: 0 }],
		['a recording', { record: true }],
	] as const)
		it(`${mode} downloads each listed file only at its load, as without the list`, async () => {
			const fetches = recordFetches();
			try {
				let atSetup = -1;
				const { context } = await start(
					() => {
						atSetup = fetches.fetched.length;
						return {};
					},
					LIST,
					modes,
				);
				expect(atSetup).toBe(0);
				await context.assets.loadBinary('a.glb');
				expect(fetches.fetched).toEqual([['/a.glb', undefined]]);
			} finally {
				fetches.restore();
			}
		});

	it('refuses a list entry that is not a file address with E1214, before the setup runs, in every mode', async () => {
		for (const [downloads, message] of [
			[
				['a.glb', ''],
				'E1214: defineSketch() got "" in downloads, which is not the address of a file.',
			],
			[
				['http://[bad'],
				'E1214: defineSketch() got "http://[bad" in downloads, which is not the address of a file.',
			],
			[[7], 'E1214: defineSketch() got 7 in downloads, which is not the address of a file.'],
			[
				'a.glb',
				'E1214: defineSketch() got a.glb for downloads, which takes an array of addresses.',
			],
		] as const)
			for (const modes of [{}, { holdSeconds: 0 }]) {
				let ran = false;
				const failed = start(
					() => {
						ran = true;
						return {};
					},
					{ downloads } as unknown as SketchOptions,
					modes,
				);
				await expect(failed).rejects.toThrow(message);
				expect(ran).toBe(false);
			}
	});

	it('warns once in a live setup whose load waited for another, unless the sketch turns the warning off', async () => {
		const fetches = recordFetches();
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		const serialWarnings = () =>
			warn.mock.calls.filter(([text]) => String(text).includes('only after')).length;
		try {
			const loadInTurn = async (ctx: SketchContext) => {
				await ctx.assets.loadBinary('first.bin');
				await ctx.assets.loadBinary('second.bin');
				await ctx.assets.loadBinary('third.bin');
				return {};
			};
			await start(loadInTurn);
			expect(serialWarnings()).toBe(1);
			await start(loadInTurn, { serialLoadWarning: false });
			await start(loadInTurn, undefined, { holdSeconds: 0 });
			expect(serialWarnings()).toBe(1);
			// Loads after the setup, as the frames make them, are left alone.
			const { context } = await start(() => ({}));
			await context.assets.loadBinary('first.bin');
			await context.assets.loadBinary('second.bin');
			expect(serialWarnings()).toBe(1);
		} finally {
			warn.mockRestore();
			fetches.restore();
		}
	});
});

describe('SketchRunner and quality presets', () => {
	it('holds the frame after a change of preset, whose handlers hear of it, until it draws', async () => {
		const heard: string[] = [];
		const drawing = { presentedMs: 16, completedMs: 16 };
		const { runner, control, context, stopDrawing } = await start(
			({ quality }) => {
				quality.onChange(() => heard.push(quality.preset));
				return {};
			},
			undefined,
			{ drawing },
		);
		try {
			const { slots } = control;
			const publish = (frame: number) => Atomics.store(slots, Slot.FramesPublished, frame);
			publish(runner.step(0));
			let drawn = false;
			const changed = context.quality.setPreset('low').then(() => {
				drawn = true;
			});
			const frame = runner.step(16);
			expect(heard).toEqual(['low']);
			expect(Atomics.load(slots, Slot.PipelineHold)).toBe(frame);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(drawn).toBe(false);
			publish(frame);
			await changed;
			expect(Atomics.load(slots, Slot.FramesTaken)).toBeGreaterThanOrEqual(frame);
			// Later frames draw at once.
			publish(runner.step(32));
			expect(Atomics.load(slots, Slot.PipelineHold)).toBe(frame);
		} finally {
			stopDrawing();
		}
	});

	it("counts every pipeline but the joined effects' as built in a restart's frames until the thread that draws reports the restart drawn", async () => {
		const drawing = { presentedMs: 16, completedMs: 16 };
		const { runner, control, context, calls, stopDrawing } = await start(() => ({}), undefined, {
			drawing,
		});
		try {
			const { slots } = control;
			const publish = (frame: number) => Atomics.store(slots, Slot.FramesPublished, frame);
			const built = () => calls.findLast((call) => call[0] === 'recordFrame')?.[5];
			const joinsBuilt = () => calls.findLast((call) => call[0] === 'recordFrame')?.[6];
			const drawn = async (frame: number) => {
				while (Atomics.load(slots, Slot.PipelinesBuilt) !== frame)
					await new Promise((resolve) => setTimeout(resolve, 2));
			};
			const before = runner.step(0);
			publish(before);
			await drawn(before);
			const changed = context.quality.setPreset('low');
			// The restart makes new targets and pipelines, which a frame recorded against the last
			// drawn frame would leave out, so the restart's frames count them all as built and hold.
			// Joined effects keep the real state: a join whose file never arrives fails to build, and
			// a frame that counted it as built would lose its effects.
			const restart = runner.step(16);
			expect(built()).toBe(0);
			expect(joinsBuilt()).toBe(before);
			expect(Atomics.load(slots, Slot.PipelineHold)).toBe(restart);
			const next = runner.step(32);
			expect(built()).toBe(0);
			expect(joinsBuilt()).toBe(before);
			expect(Atomics.load(slots, Slot.PipelineHold)).toBe(next);
			publish(next);
			await changed;
			await drawn(next);
			// Once the thread that draws reports them drawn, frames count the pipelines as it reports.
			runner.step(48);
			expect(built()).toBe(next);
			expect(joinsBuilt()).toBe(next);
			expect(Atomics.load(slots, Slot.PipelineHold)).toBe(next);
		} finally {
			stopDrawing();
		}
	});

	it('holds the frame whose own update changed the preset, as it records with the new settings', async () => {
		const drawing = { presentedMs: 16, completedMs: 16 };
		let change: Promise<void> | undefined;
		const { runner, control, context, stopDrawing } = await start(
			({ quality }) => ({
				onUpdate: () => {
					change ??= quality.setPreset('low');
				},
			}),
			undefined,
			{ drawing },
		);
		try {
			const frame = runner.step(0);
			expect(context.quality.preset).toBe('low');
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(frame);
			// The next frame's handlers hear of the change, so it holds too.
			const next = runner.step(16);
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(next);
			Atomics.store(control.slots, Slot.FramesPublished, next);
			await change;
		} finally {
			stopDrawing();
		}
	});

	it('holds a setup frame for a change in the setup, and the first frame of play for its handlers', async () => {
		const heard: string[] = [];
		const { runner, control, log, stopDrawing } = await start(
			async ({ quality, time }, log) => {
				quality.onChange(() => heard.push(quality.preset));
				await quality.setPreset('low');
				log.push(`set up at frame ${time.frame}`);
				return {};
			},
			undefined,
			{ drawing: { presentedMs: 16, completedMs: 16 } },
		);
		try {
			// The setup's frame is the engine's first, and the sketch's time counts no frame yet.
			expect(log).toContain('set up at frame 0');
			expect(heard).toEqual([]);
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(1);
			const played = runner.step(0);
			expect(heard).toEqual(['low']);
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(played);
		} finally {
			stopDrawing();
		}
	});

	it("holds a swap's setup frame until the thread that draws built its pipelines", async () => {
		const { runner, control, stopDrawing } = await start(() => ({}), undefined, {
			drawing: { presentedMs: 16, completedMs: 16 },
		});
		try {
			const played = runner.step(0);
			Atomics.store(control.slots, Slot.FramesPublished, played);
			await runner.swap(
				defineSketch(() => ({})),
				'http://localhost/swapped.ts',
				undefined,
				{ stage: () => {} },
			);
			// A setup frame's pipelines can still build when the thread that draws takes the frame, as
			// they do on WebGPU, so the frame waits for them. A frame taken before they are built would
			// leave a wait for built pipelines with nothing to end it, since that thread reports them
			// only while a frame waits.
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(nextFrame(played));
		} finally {
			stopDrawing();
		}
	});

	it('frees a tracked model through its swap teardown and keeps a sketch-destroyed material message', async () => {
		const { runner, context, control, stopDrawing } = await start(() => ({}), undefined, {
			drawing: { presentedMs: 16, completedMs: 16 },
		});
		try {
			// A material that the sketch destroys itself stays out of the swap's marking.
			const core = (context.materials as unknown as { core: CoreMemory }).core;
			const gone = new Material(4, core, 'materials.standard.set');
			gone.destroy();
			const live = new Material(5, core, 'materials.standard.set');
			const prefab = new Prefab(
				core,
				'https://example.com/model.glb',
				[],
				[],
				[],
				boundsOf([0, 0, 0], [0, 0, 0]),
				[live],
				[],
				undefined,
				{
					meshes: [],
					materials: [gone, live],
					geometry: undefined,
					error: context.scene.checks.error,
				},
			);
			// The model is one that the setup loaded, which a swap frees before its material sweep.
			(runner as unknown as { swapPrefabs: Set<Prefab> }).swapPrefabs.add(prefab);
			const played = runner.step(0);
			Atomics.store(control.slots, Slot.FramesPublished, played);
			await runner.swap(
				defineSketch(() => ({})),
				'http://localhost/swapped.ts',
				undefined,
				{ stage: () => {} },
			);
			// The tracked model's live material names the swap, and its teardown completes.
			expect(thrownMessage(() => live.id)).toContain('after engine.swapScene() freed it');
			expect(prefab.live).toBe(false);
			// A material the sketch destroyed itself keeps the message of destroy().
			expect(thrownMessage(() => gone.id)).toContain('after its destroy().');
			expect(thrownMessage(() => gone.id)).not.toContain('engine.swapScene() freed it');
		} finally {
			stopDrawing();
		}
	});

	it('asks the page for the stats overlay at each call, and gives the sketch frame figures', async () => {
		const { runner, context, control, log, stopDrawing } = await start(() => ({}), undefined, {
			drawing: { presentedMs: 20, completedMs: 25 },
		});
		try {
			const { debug } = context;
			// The page may have changed the overlay since the sketch's last call, so each call goes on.
			debug.stats(true);
			debug.stats();
			debug.stats(false);
			expect(log.filter((entry) => entry.startsWith('stats'))).toEqual([
				'stats true',
				'stats true',
				'stats false',
			]);
			expect(debug.frameStats().frames).toBe(0);
			expect(debug.frameStats().preset).toBe('medium');
			let time = 0;
			for (let k = 0; k < 200 && debug.frameStats().frames === 0; k++) {
				Atomics.store(control.slots, Slot.FramesPublished, runner.step(time));
				time += 20;
				await new Promise((resolve) => setTimeout(resolve, 3));
			}
			const stats = debug.frameStats();
			expect(stats.frames).toBeGreaterThan(0);
			expect(stats.presentedFps).toBeCloseTo(50, 6);
			expect(stats.completedFps).toBeCloseTo(40, 6);
			expect(stats.renderScale).toBe(1);
			expect(stats.threads.map((thread) => thread.name)).toEqual(['sketch-worker']);
			expect(Atomics.load(control.slots, Slot.RenderScale)).toBe(1000);
		} finally {
			stopDrawing();
		}
	});

	it('publishes the memory figures from the first frame that samples, then one frame in eight', async () => {
		const { runner, metrics } = await start(() => ({}));
		const figures = memoryFigures(metrics);
		const meshBytes = () => figures[MemoryFigure.MeshBytes];
		let time = 0;
		const step = () => {
			time += 16;
			return runner.step(time);
		};
		// Sampling starts on a frame whose number is not a multiple of eight.
		let frame = step();
		while (frame % 8 !== 2) frame = step();
		expect(meshBytes()).toBe(0);
		sampleFrames(metrics, true);
		step();
		expect(meshBytes()).toBe(MESH_BYTES);
		// The figures stay current: the eighth frame after the first publishes them again.
		const published: number[] = [];
		for (let k = 1; k <= 16; k++) {
			figures[MemoryFigure.MeshBytes] = 0;
			step();
			if (meshBytes() === MESH_BYTES) published.push(k);
		}
		expect(published).toEqual([8, 16]);
		// A reader that samples again after a pause gets the figures in its first frame.
		sampleFrames(metrics, false);
		step();
		figures[MemoryFigure.MeshBytes] = 0;
		sampleFrames(metrics, true);
		step();
		expect(meshBytes()).toBe(MESH_BYTES);
	});

	it("times the frame's phases only while a reader collects them, and reads no clock for them otherwise", async () => {
		const { runner, metrics } = await start(() => ({ onUpdate: () => {}, onLateUpdate: () => {} }));
		let time = 0;
		const step = () => {
			time += 16;
			return runner.step(time);
		};
		step();
		let now = 0;
		const clock = spyOn(performance, 'now').mockImplementation(() => ++now);
		try {
			step();
			const untimed = clock.mock.calls.length;
			const measurement = new MetricsReader(metrics);
			measurement.begin();
			clock.mockClear();
			step();
			const timed = clock.mock.calls.length;
			measurement.end();
			// One reading more for each phase that the frame ends: the update, the commands, the
			// transforms, the late update and its transforms, the batches, the cull and the record.
			expect(timed - untimed).toBe(8);
			const phases = (measurement.records[Role.Sketch]?.phases ?? []).map((values) =>
				values.at(-1),
			);
			expect(phases).toHaveLength(PHASE_NAMES.length);
			for (const name of ['update', 'commands', 'transforms', 'batches', 'cull', 'record'] as const)
				expect(phases[PHASE_NAMES.indexOf(name)]).toBeGreaterThan(0);
		} finally {
			clock.mockRestore();
		}
	});

	it('publishes the texture figures in every frame while a measurement runs, with the overlay closed', async () => {
		// Each kind's bytes as the core reports them. The volumes pass 4 GiB, which the figures keep.
		const used: Record<number, number> = {
			[C.TEXTURE_STAT_USED_MAP_BYTES]: 5_592_404,
			[C.TEXTURE_STAT_USED_CUBE_BYTES]: 98_304,
			[C.TEXTURE_STAT_USED_VOLUME_BYTES]: 5 * 2 ** 30,
			[C.TEXTURE_STAT_MEMORY_BYTES]: 6 * 2 ** 30,
		};
		const { runner, metrics } = await start(() => ({}), undefined, {
			answers: { textureStat: (field) => used[field] ?? 0 },
		});
		const figures = memoryFigures(metrics);
		let time = 0;
		const step = () => {
			time += 16;
			return runner.step(time);
		};
		step();
		expect(figures[MemoryFigure.MapBytes]).toBe(0);
		const measurement = new MetricsReader(metrics);
		measurement.begin();
		expect(measurement.memoryPublished).toBe(false);
		for (let k = 0; k < 10; k++) {
			figures.fill(0);
			step();
			expect([
				figures[MemoryFigure.MapBytes],
				figures[MemoryFigure.CubeBytes],
				figures[MemoryFigure.VolumeBytes],
				figures[MemoryFigure.TextureBytes],
				figures[MemoryFigure.MeshBytes],
			]).toEqual([5_592_404, 98_304, 5 * 2 ** 30, 6 * 2 ** 30, MESH_BYTES]);
		}
		expect(measurement.memoryPublished).toBe(true);
		// A measurement that no frame reaches, as in a hidden tab, sees figures that an earlier
		// measurement's frame published, and knows them as old until a frame publishes again.
		const idle = new MetricsReader(metrics);
		idle.begin();
		expect(figures[MemoryFigure.MapBytes]).toBe(5_592_404);
		expect(idle.memoryPublished).toBe(false);
		step();
		expect(idle.memoryPublished).toBe(true);
		idle.end();
		// The overlay's readers keep their own pace once the measurement ends.
		sampleFrames(metrics, true);
		measurement.end();
		const published: number[] = [];
		for (let k = 1; k <= 16; k++) {
			figures.fill(0);
			step();
			if (figures[MemoryFigure.MapBytes] !== 0) published.push(k);
		}
		expect(published).toHaveLength(2);
		// Nobody samples: no frame publishes.
		sampleFrames(metrics, false);
		figures.fill(0);
		for (let k = 0; k < 8; k++) step();
		expect(figures[MemoryFigure.MapBytes]).toBe(0);
	});

	it("publishes each limited cost beside the preset's limit, and tells the sketch of a dropped level", async () => {
		const MIB = 1024 * 1024;
		let dropped = 0;
		let changes = 0;
		const sent = new Map<number, number>();
		let wanted = 3 * MIB;
		const { runner, metrics, control, context } = await start(() => ({}), undefined, {
			answers: {
				setMemoryLimit: (cost, kib) => {
					sent.set(cost as number, kib as number);
					return 0;
				},
				memoryCost: (figure) => {
					if (figure === C.MEMORY_COST_DROPPED_MESH_LEVELS) return dropped;
					if (figure === C.MEMORY_COST_SHADOWS_WANTED) return wanted;
					if (figure === C.MEMORY_COST_GEOMETRY_WANTED) return 7 * MIB;
					if (figure === C.MEMORY_COST_TEXTURES_WANTED) return 9 * MIB;
					return figure === C.MEMORY_COST_SHADOWS ? 3 * MIB : 0;
				},
			},
		});
		const medium = presetSettings('medium');
		expect(sent.get(C.MEMORY_LIMIT_GEOMETRY)).toBe(medium.geometryMemoryMiB * 1024);
		expect(sent.get(C.MEMORY_LIMIT_SHADOWS)).toBe(medium.shadowMemoryMiB * 1024);
		context.quality.onChange(() => {
			changes++;
		});
		Atomics.store(control.slots, Slot.CanvasWidth, 1000);
		Atomics.store(control.slots, Slot.CanvasHeight, 600);
		sampleFrames(metrics, true);
		runner.step(16);
		const limits = {
			textures: { used: 0, asked: 9 * MIB, limit: Number.POSITIVE_INFINITY, cut: false },
			geometry: {
				used: MESH_BYTES,
				asked: 7 * MIB,
				limit: medium.geometryMemoryMiB * MIB,
				cut: false,
			},
			shadows: {
				used: 3 * MIB,
				asked: 3 * MIB,
				limit: medium.shadowMemoryMiB * MIB,
				cut: false,
			},
			pixels: { used: 600_000, asked: 600_000, limit: medium.maxPixels, cut: false },
		};
		expect(limitStats(metrics, 600_000)).toEqual(limits);
		dropped = 2;
		wanted = 12 * MIB;
		for (let k = 2; k <= 9; k++) runner.step(16 * k);
		const asked = medium.maxPixels + 1;
		expect(limitStats(metrics, asked)).toEqual({
			textures: limits.textures,
			geometry: { ...limits.geometry, cut: true },
			shadows: { ...limits.shadows, asked: 12 * MIB, cut: true },
			pixels: { ...limits.pixels, asked, cut: true },
		});
		expect(changes).toBe(1);
		// A model's finer stage that waits for room is a cut, though no mesh lacks a level.
		dropped = 0;
		context.geometry.waitingBytes = 10 * MIB;
		for (let k = 10; k <= 18; k++) runner.step(16 * k);
		expect(limitStats(metrics, asked).geometry).toEqual({
			...limits.geometry,
			asked: 17 * MIB,
			cut: true,
		});
		// A setting below the preset's limit reaches the core at once.
		context.quality.set({ geometryMemoryMiB: 20 });
		runner.step(16 * 19);
		expect(sent.get(C.MEMORY_LIMIT_GEOMETRY)).toBe(20 * 1024);
	});

	it('holds the limits that a sketch asks to pass in the lowest tier, in the tier and after it', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		const low = presetSettings('low');
		const sent = new Map<number, number>();
		try {
			const { runner, context } = await start(() => ({}), undefined, {
				answers: {
					setMemoryLimit: (cost, kib) => {
						sent.set(cost as number, kib as number);
						return 0;
					},
				},
				quality: {
					...MEDIUM,
					preset: 'low',
					settings: { ...low, governor: true },
				},
			});
			const governor = governorOf(runner);
			governor.enterLowest(0);
			runner.step(0);
			const { quality } = context;
			const held = () => {
				for (const name of LIMIT_SETTINGS) expect(quality.settings[name]).toBe(low[name]);
				expect(sent.get(C.MEMORY_LIMIT_GEOMETRY)).toBe(low.geometryMemoryMiB * 1024);
				expect(sent.get(C.MEMORY_LIMIT_SHADOWS)).toBe(low.shadowMemoryMiB * 1024);
			};
			expect(quality.governor.lowest).toBe(true);
			quality.set({
				textureMemoryMiB: 4096,
				geometryMemoryMiB: 9999,
				shadowMemoryMiB: 999,
				maxPixels: Number.POSITIVE_INFINITY,
			});
			held();
			// The end of the tier gives the sketch the values that it chose in it.
			governor.exitLowest(0);
			runner.step(17);
			expect(quality.governor.lowest).toBe(false);
			held();
		} finally {
			warn.mockRestore();
		}
	});

	it('takes the raised limits from the message of the page, and keeps it from the sketch', async () => {
		const sent = new Map<number, number>();
		const heard: string[] = [];
		const { runner, context } = await start(
			(ctx) => {
				ctx.page.onMessage((name) => heard.push(name));
				return {};
			},
			undefined,
			{
				answers: {
					setMemoryLimit: (cost, kib) => {
						sent.set(cost as number, kib as number);
						return 0;
					},
				},
			},
		);
		runner.step(0);
		const { settings } = context.quality;
		runner.receive('app', undefined);
		runner.receive(RAISE_LIMITS_MESSAGE, { geometryMemoryMiB: 2000, shadowMemoryMiB: 300 });
		runner.step(16);
		expect(heard).toEqual(['app']);
		expect(settings.geometryMemoryMiB).toBe(2000);
		expect(sent.get(C.MEMORY_LIMIT_GEOMETRY)).toBe(2000 * 1024);
		expect(sent.get(C.MEMORY_LIMIT_SHADOWS)).toBe(300 * 1024);
		runner.receive(RAISE_LIMITS_MESSAGE, undefined);
		runner.step(33);
		const own = presetSettings(context.quality.preset);
		expect(sent.get(C.MEMORY_LIMIT_GEOMETRY)).toBe(own.geometryMemoryMiB * 1024);
		expect(sent.get(C.MEMORY_LIMIT_SHADOWS)).toBe(own.shadowMemoryMiB * 1024);
	});

	it('says in a development build that the shadow maps shrank to their limit', async () => {
		const printed: string[] = [];
		const warn = spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
			printed.push(parts.join(' '));
		});
		try {
			const { runner } = await start(() => ({}), undefined, {
				answers: {
					memoryCost: (figure) => (figure === C.MEMORY_COST_SHADOWS_WANTED ? 2 ** 30 : 1),
				},
			});
			for (let k = 0; k < 3; k++) runner.step(16 * k);
		} finally {
			warn.mockRestore();
		}
		expect(printed.filter((line) => line.includes('shadowMemoryMiB'))).toHaveLength(1);
	});

	it('calibrates the preset before play, and keeps a preset that holds the target', async () => {
		const { context, updates, log, stopDrawing } = await start(
			(_, log) => ({ onUpdate: () => log.push('update') }),
			undefined,
			{
				quality: { ...MEDIUM, calibrateTo: 'medium' },
				drawing: { presentedMs: 16, completedMs: 16.5 },
			},
		);
		stopDrawing();
		expect(context.quality.preset).toBe('medium');
		// The calibration draws the scene as the setup built it, without the sketch's update.
		expect(log).not.toContain('update');
		// The setup resolves after the calibration, whose end the page hears once.
		expect(updates.filter((update) => update.checked).length).toBe(1);
		const check = updates.at(-1)?.check;
		expect(updates.at(-1)?.checked).toBe(true);
		expect(check?.from).toBe('medium');
		expect(check?.targetFps).toBe(60);
		expect(check?.rounds).toMatchObject([
			{ preset: 'medium', presentedFps: 62.5, completedFps: 60.6 },
		]);
	});

	it('settles before play without waiting for the calibration’s settle limit', async () => {
		// The scene has nothing to load, so it settles at once during the setup, before the runner
		// marks the start. Work that waits for the first frame cannot run before play, so it must not
		// hold the calibration either.
		const began = performance.now();
		const { stopDrawing } = await start(
			(ctx) => {
				ctx.engine.settleAfter(ctx.engine.firstFrame);
				return {};
			},
			undefined,
			{
				quality: {
					...MEDIUM,
					calibrateTo: 'medium',
					checkTiming: { ...TEST_CHECK_TIMING, settleLimitMs: 5000 },
				},
				drawing: { presentedMs: 16, completedMs: 16 },
			},
		);
		stopDrawing();
		expect(performance.now() - began).toBeLessThan(2000);
	});

	it(
		'lowers the preset when the GPU finishes too few frames, and keeps a lowering that gains',
		async () => {
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 40 };
			// The lighter preset draws at 60 frames a second here, so its step gains enough to keep.
			drawing.onPreset = (preset) => {
				if (preset === 'low') drawing.completedMs = 16;
			};
			const { context, updates, stopDrawing } = await start(() => ({}), undefined, {
				quality: { ...MEDIUM, calibrateTo: 'medium' },
				drawing,
			});
			stopDrawing();
			expect(context.quality.preset).toBe('low');
			expect(context.quality.settings.maxPixelRatio).toBe(1.5);
			const last = updates.at(-1);
			expect(last?.preset).toBe('low');
			// A preset that misses as clearly as this one gets no second round.
			expect(last?.check?.rounds.map((round) => round.preset)).toEqual(['medium', 'low']);
			expect(last?.check?.rounds[0]?.completedFps).toBe(25);
			expect(last?.check?.rounds[1]?.completedFps).toBeGreaterThan(50);
			// The lowering tells the page of the rounds so far, so a page that closes keeps them.
			const lowering = updates.filter((update) => update.check && !update.checked);
			expect(lowering.map((update) => update.preset)).toEqual(['low']);
			expect(lowering[0]?.check?.rounds.map((round) => round.preset)).toEqual(['medium']);
		},
		scaledBudget(10_000),
	);

	it(
		"keeps the settings that the sketch's setup chose when the calibration lowers the preset",
		async () => {
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 40 };
			drawing.onPreset = (preset) => {
				if (preset === 'low') drawing.completedMs = 16;
			};
			const { context, log, stopDrawing } = await start(
				(ctx, log) => {
					ctx.textures.setUploadBudget(2048);
					ctx.quality.set({ maxAnisotropy: 16 });
					log.length = 0;
					return {};
				},
				undefined,
				{
					quality: { ...MEDIUM, calibrateTo: 'medium' },
					drawing,
				},
			);
			stopDrawing();
			expect(context.quality.preset).toBe('low');
			// Low's pixel ratio cap and texture memory budget apply, and the sketch's own anisotropy cap
			// and upload budget stay.
			expect(context.quality.settings.maxPixelRatio).toBe(1.5);
			expect(context.quality.settings.maxAnisotropy).toBe(16);
			expect(log.filter((line) => line.startsWith('setTextureOption'))).toEqual([
				textureOption(
					C.TEXTURE_OPTION_MEMORY_BUDGET_KIB,
					presetSettings('low').textureMemoryMiB * 1024,
				),
			]);
		},
		scaledBudget(10_000),
	);

	it(
		'takes a lowering back when the lighter preset gains nothing, and keeps the start preset',
		async () => {
			// Eleven frames a second on Medium and on Low: the step costs picture quality and gains
			// nothing, so the calibration takes it back. The lowest tier stays the governor's step.
			const { context, updates, stopDrawing } = await start(() => ({}), undefined, {
				quality: { ...MEDIUM, calibrateTo: 'medium' },
				drawing: { presentedMs: 16, completedMs: 90 },
			});
			stopDrawing();
			const check = updates.at(-1)?.check;
			// Both miss clearly, so neither gets a second round.
			expect(check?.rounds.map((round) => round.preset)).toEqual(['medium', 'low']);
			expect(context.quality.preset).toBe('medium');
			expect(check?.endedAt).toBe('medium');
			expect(context.quality.governor.lowest).toBe(false);
			const { settings } = context.quality;
			const medium = presetSettings('medium');
			expect([settings.maxRenderScale, settings.castShadows, settings.bloom]).toEqual([
				medium.maxRenderScale,
				medium.castShadows,
				medium.bloom,
			]);
			// A sketch can still set a floor of its own after the calibration.
			expect(() => context.quality.set({ minRenderScale: 1 })).not.toThrow();
		},
		scaledBudget(10_000),
	);

	/** The part of a start that runs `preset`. */
	const presetOf = (preset: 'low' | 'medium') => ({
		preset,
		settings: presetSettings(preset, GOVERNED),
	});
	it("starts play at the render scale that the calibration's GPU time asks for", async () => {
		// The GPU takes one and a half times the frame of the target at the whole scale.
		const scaleAfter = async (
			quality: Partial<QualityStart>,
			drawing: Partial<FakeDrawing> = {},
			picks: 'low' | 'medium' = 'low',
		) => {
			const setup: Parameters<typeof start>[0] = (ctx) => {
				if (picks !== 'low') ctx.quality.setPreset(picks);
				return {};
			};
			const { context, updates, stopDrawing } = await start(setup, undefined, {
				quality: { ...MEDIUM, ...presetOf('low'), ...quality },
				// A display that gives its rate at once, as each calibration waits over a second for one.
				drawing: { refreshHz: 60, presentedMs: 30, completedMs: 30, gpuMs: 25, ...drawing },
			});
			stopDrawing();
			expect(context.quality.preset).toBe(picks);
			return { scale: context.quality.renderScale, check: updates.at(-1)?.check };
		};
		const first = await scaleAfter({ calibrateTo: 'low' });
		expect(first.check?.rounds.at(-1)?.gpuMs).toBeCloseTo(25);
		expect(first.scale).toBe(0.65);
		// A later visit measures nothing, and starts from what the page stored.
		const calibrated = { ...first.check, reused: true } as PresetCheck;
		expect((await scaleAfter({ calibrated })).scale).toBe(0.65);
		// An earlier visit that settled higher shows that the measurement was too low.
		expect((await scaleAfter({ calibrated, settledScale: 900 })).scale).toBe(0.9);
		// One that settled lower, on a hot device, does not lower this visit.
		expect((await scaleAfter({ calibrated, settledScale: 500 })).scale).toBe(0.65);
		// Its scale is the start preset's, so a preset that the setup picks keeps its own.
		const both: PresetCheck = {
			...calibrated,
			rounds: [
				...calibrated.rounds,
				...calibrated.rounds.map((round) => ({ ...round, preset: 'medium' as const })),
			],
		};
		const picked = await scaleAfter({ calibrated: both, settledScale: 900 }, {}, 'medium');
		expect(picked.scale).toBe(0.65);
		// A preset that held the target, or one that the processor held back, starts whole.
		const measured = (times: object): PresetCheck => ({
			...calibrated,
			rounds: calibrated.rounds.map((round) => ({ ...round, ...times })),
		});
		const held = measured({ presentedFps: 58.5, completedFps: 58.5 });
		expect((await scaleAfter({ calibrated: held, settledScale: 750 })).scale).toBe(1);
		const processor = measured({ cpuMs: 40 });
		expect((await scaleAfter({ calibrated: processor, settledScale: 500 })).scale).toBe(1);
		// Without the timer's figure, without the governor, and with a fixed scale, it stays whole.
		expect((await scaleAfter({ calibrateTo: 'low' }, { gpuMs: undefined })).scale).toBe(1);
		expect(
			(
				await scaleAfter({
					calibrateTo: 'low',
					settings: presetSettings('low', { governor: false }),
				})
			).scale,
		).toBe(1);
		const ungoverned = presetSettings('low', { governor: false, minRenderScale: 0.5 });
		expect((await scaleAfter({ calibrated, settledScale: 900, settings: ungoverned })).scale).toBe(
			1,
		);
		const fixed = presetSettings('low', { ...GOVERNED, minRenderScale: 1 });
		expect((await scaleAfter({ calibrated, settings: fixed })).scale).toBe(1);
	});

	/** A phone at Low whose game calibrates its first run, up to High. */
	const FIRST_RUN: QualityStart = {
		...MEDIUM,
		...presetOf('low'),
		calibrateTo: 'high',
		checkTiming: { ...TEST_CHECK_TIMING, limitMs: 5000 },
	};

	it('climbs and builds ahead only where the preset that runs leaves room for the next one up', async () => {
		/** The presets in the order that their settings came, and whether any built ahead. */
		const presets = async (gpuDelayMs: number) => {
			const control = controlViews(createControlBuffer(false));
			const sizes: number[] = [];
			let ahead = false;
			let aheadFrom = 0;
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16, gpuDelayMs, timedFrom: 0 };
			const { updates, stopDrawing } = await start(() => ({}), undefined, {
				quality: FIRST_RUN,
				capabilities: { ...CAPABILITIES, tier: 'webgpu' },
				// Every preset draws at the display's rate, so only the GPU's cost tells them apart.
				drawing,
				control,
				answers: {
					setMorphTargets: (size: number) => {
						if (size !== sizes.at(-1)) sizes.push(size);
						return 0;
					},
					recordFrame: () => {
						const published = Atomics.load(control.slots, Slot.FramesPublished);
						if (!ahead && Atomics.load(control.slots, Slot.BuildingAhead) !== 0) {
							ahead = true;
							aheadFrom = published + 1;
						}
						return 0;
					},
				},
			});
			stopDrawing();
			// The reading of the preset that runs times the GPU on every frame, and the builds ahead
			// wait for its 15 frames.
			expect(drawing.timedFrom).toBeGreaterThan(0);
			if (ahead) expect(aheadFrom - (drawing.timedFrom ?? 0)).toBeGreaterThanOrEqual(15);
			return { sizes, ahead, rounds: updates.at(-1)?.check?.rounds.map((each) => each.preset) };
		};
		const morphs = (list: readonly ('low' | 'medium' | 'high')[]) =>
			list.map((preset) => presetSettings(preset).morphTargets);
		// Low's GPU work fills most of a frame at 60 fps: Medium's would miss, so neither is tried.
		expect(await presets(15)).toEqual({ sizes: morphs(['low']), ahead: false, rounds: ['low'] });
		// With room, the start builds Medium and High ahead, and the calibration climbs to High.
		expect(await presets(4)).toEqual({
			sizes: morphs(['low', 'medium', 'low', 'high', 'low', 'medium', 'high']),
			ahead: true,
			rounds: ['low', 'medium', 'high'],
		});
	});

	it('builds each switch of a calibration by the stored switch times that the page hands it', async () => {
		const climb = async (calibrationSwitches?: KnownSwitches) => {
			const control = controlViews(createControlBuffer(false));
			// After a stall, each preset builds its pipelines at its switch.
			Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
			const { updates, stopDrawing } = await start(() => ({}), undefined, {
				quality: { ...FIRST_RUN, calibrationSwitches },
				drawing: { presentedMs: 16, completedMs: 16 },
				control,
			});
			stopDrawing();
			return updates.at(-1)?.check?.rounds.map((round) => round.preset);
		};
		// Each stored pipeline took a minute, so no switch fits the calibration's time.
		const slow = { built: [], times: { switchMs: 60_000, pipelineMs: 60_000 } };
		expect(await climb(slow)).toEqual(['low']);
		expect((await climb())?.length).toBeGreaterThan(1);
	});

	it('goes on from an unfinished calibration whose preset held, without measuring that preset again', async () => {
		const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16 };
		drawing.onPreset = (preset) => {
			drawing.completedMs = preset === 'high' ? 40 : 16;
		};
		// The earlier start measured Low and Medium, and its time ended before High.
		const round = (preset: 'low' | 'medium') => ({
			preset,
			presentedFps: 59,
			completedFps: 59,
		});
		const resumes: PresetCheck = {
			from: 'low',
			targetFps: 60,
			rounds: [round('low'), round('medium')],
			reused: false,
			endedAt: 'medium',
			unfinished: true,
		};
		const { context, updates, stopDrawing } = await start(() => ({}), undefined, {
			quality: { ...FIRST_RUN, ...presetOf('medium'), calibrationResumes: resumes },
			drawing,
		});
		stopDrawing();
		const check = updates.at(-1)?.check;
		// It keeps the earlier rounds, tries High, and ends finished at Medium when High misses.
		expect(check?.rounds.map((each) => each.preset)).toEqual(['low', 'medium', 'high']);
		expect(check?.rounds.slice(0, 2)).toEqual(resumes.rounds);
		expect(check?.endedAt).toBe('medium');
		expect(check?.unfinished).toBeFalsy();
		expect(context.quality.preset).toBe('medium');
	});

	it(
		'calibrates a first run before play, up to the preset that still holds, and tells the page',
		async () => {
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16 };
			// High draws at 25 frames a second here.
			drawing.onPreset = (preset) => {
				drawing.completedMs = preset === 'high' ? 40 : 16;
			};
			const reports: [done: number, total: number, preset: string][] = [];
			const { context, updates, calls, log, stopDrawing } = await start(
				(_, log) => ({ onUpdate: () => log.push('update') }),
				undefined,
				{
					quality: FIRST_RUN,
					drawing,
					calibrating: (done, total, preset) => reports.push([done, total, preset]),
				},
			);
			stopDrawing();
			expect(log).not.toContain('update');
			expect(context.quality.preset).toBe('medium');
			const last = updates.at(-1);
			expect(last?.checked).toBe(true);
			// High misses clearly, so it gets no second round.
			expect(last?.check?.rounds.map((round) => round.preset)).toEqual(['low', 'medium', 'high']);
			expect(last?.check?.endedAt).toBe('medium');
			expect(new Set(reports.map(([, , preset]) => preset))).toEqual(
				new Set(['low', 'medium', 'high']),
			);
			expect(reports.every(([done, total]) => done >= 0 && done <= total)).toBe(true);
			// The sizes that the core holds follow each preset too.
			const sizes = calls.filter((call) => call[0] === 'setMorphTargets').map((call) => call[1]);
			expect(sizes.filter((size, at) => size !== sizes[at - 1])).toEqual(
				(['low', 'medium', 'high', 'medium'] as const).map(
					(preset) => presetSettings(preset).morphTargets,
				),
			);
		},
		scaledBudget(10_000),
	);

	it(
		'stops a calibration whose next preset builds past the limit, and draws the one that held',
		async () => {
			const control = controlViews(createControlBuffer(false));
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16 };
			const holds: number[] = [];
			drawing.onPreset = (preset) => {
				// Medium's pipelines never finish while the calibration runs.
				Atomics.store(control.slots, Slot.PipelinesBuilding, preset === 'medium' ? 1 : 0);
				holds.push(Atomics.load(control.slots, Slot.PipelineHold));
			};
			const began = performance.now();
			const { context, updates, stopDrawing } = await start(() => ({}), undefined, {
				quality: { ...FIRST_RUN, checkTiming: { ...TEST_CHECK_TIMING, limitMs: 2000 } },
				drawing,
				control,
			});
			stopDrawing();
			expect(performance.now() - began).toBeLessThan(scaledBudget(5_000));
			expect(context.quality.preset).toBe('low');
			expect(updates.at(-1)?.check?.rounds.map((round) => round.preset)).toEqual(['low']);
			expect(updates.at(-1)?.check?.endedAt).toBe('low');
			// No frame of the switch, nor the one that goes back, waits for pipelines.
			expect(new Set(holds).size).toBe(1);
			expect(Atomics.load(control.slots, Slot.PipelineHold)).toBe(holds[0] as number);
		},
		scaledBudget(10_000),
	);

	it(
		'lists the fades of measured levels from the first frame only where builds run behind the frames',
		async () => {
			/** Whether the frames list the fades on `tier`, with parallel compiles and a stored stall. */
			const lists = async (tier: 'webgpu' | 'webgl2', parallel: boolean, stall: boolean) => {
				const control = controlViews(createControlBuffer(false));
				if (parallel) Atomics.store(control.slots, Slot.WebglParallel, 1);
				if (stall) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
				const listed: boolean[] = [];
				const { runner, metrics, stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					capabilities: { ...CAPABILITIES, tier },
					// Low leaves no room for Medium, so no switch up builds the fades.
					drawing: { presentedMs: 16, completedMs: 16, gpuDelayMs: 15 },
					control,
					answers: {
						// The fake takes numbers, so the flag arrives as one.
						setListsFades: (on: number) => {
							listed.push(Boolean(on));
							return 0;
						},
					},
				});
				// The GPU finishes the first frame, and the next step reaches it.
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				runner.step(16);
				stopDrawing();
				return listed.at(-1);
			};
			expect(await lists('webgpu', false, false)).toBe(true);
			expect(await lists('webgl2', true, false)).toBe(true);
			// Where builds stall the frames, or compile in the frame, a raise builds the fades when it
			// needs them, and the load builds none of them.
			expect(await lists('webgpu', false, true)).toBe(false);
			expect(await lists('webgl2', false, false)).toBe(false);
		},
		scaledBudget(30_000),
	);

	it(
		"builds no fades of measured levels with a calibration's switch up, where builds stall",
		async () => {
			const control = controlViews(createControlBuffer(false));
			// An earlier start stored a stall of the builds ahead.
			Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
			const seen: string[] = [];
			const { stopDrawing } = await start(() => ({}), undefined, {
				quality: FIRST_RUN,
				capabilities: { ...CAPABILITIES, tier: 'webgpu' },
				drawing: { presentedMs: 16, completedMs: 16, gpuDelayMs: 4 },
				control,
				answers: {
					setMorphTargets: (size: number) => {
						if (`morph ${size}` !== seen.findLast((each) => each.startsWith('morph')))
							seen.push(`morph ${size}`);
						return 0;
					},
					setListsFades: (on: number) => {
						if (on) seen.push('fades');
						return 0;
					},
				},
			});
			stopDrawing();
			// The calibration climbs, and each switch builds that preset's pipelines alone. Only a
			// governor's raise in play lists the fades, which the core holds until they are built.
			expect(seen).toContain(`morph ${presetSettings('medium').morphTargets}`);
			expect(seen).not.toContain('fades');
		},
		scaledBudget(30_000),
	);

	it("asks for a preset's soft shadow edges as it builds ahead, unless builds stall the frames", async () => {
		const control = controlViews(createControlBuffer(false));
		const { runner, stopDrawing } = await start(() => ({}), undefined, { control });
		stopDrawing();
		const { preloads, aheadHost } = runner as unknown as {
			preloads: ShaderPreloads;
			aheadHost(): AheadHost;
		};
		const asked = spyOn(preloads, 'setSoftSunUsable');
		const host = aheadHost.call(runner);
		const medium = presetSettings('medium');
		Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
		host.apply(medium);
		expect(asked).not.toHaveBeenCalled();
		Atomics.store(control.slots, Slot.BuildsAheadStall, 0);
		host.apply({ ...medium, softShadowSamples: 0 });
		expect(asked).not.toHaveBeenCalled();
		host.apply(medium);
		expect(asked.mock.calls).toEqual([[true]]);
	});

	it('gives the core the same settings for a preset that builds ahead as for a switch to it', async () => {
		const calls = new Map<string, unknown[]>();
		const { runner, stopDrawing } = await start(() => ({}));
		stopDrawing();
		const inner = runner as unknown as {
			core: { callValues(): Float64Array };
			sketch: { glue: Record<string, (...given: unknown[]) => unknown> };
			aheadHost(): AheadHost;
			applyFrameSettings(settings: ReturnType<typeof presetSettings>): void;
		};
		// Records each setter's last arguments, with the numbers that it takes from the call values.
		const takesValues: Record<string, number> = {
			setShadowQuality: 2,
			setReflectionScale: 1,
		};
		inner.sketch.glue = new Proxy(inner.sketch.glue, {
			get: (target, name: string) =>
				name.startsWith('set') && name !== 'setLevelQuality'
					? (...given: unknown[]) => {
							const values = inner.core.callValues().slice(0, takesValues[name] ?? 0);
							calls.set(name, [...given, ...values]);
							return target[name]?.(...given) ?? 0;
						}
					: target[name],
		});
		for (const preset of ['low', 'medium', 'high', 'ultra'] as const) {
			const settings = { ...presetSettings(preset), governor: false };
			calls.clear();
			inner.applyFrameSettings(settings);
			const switched = new Map(calls);
			// The software occlusion makes no pipeline, only play lists the fades, the render scale
			// stays as it runs, and the switch before this has already moved the canvas.
			for (const name of [
				'setSoftwareOcclusion',
				'setListsFades',
				'setRenderScaling',
				'setCanvasOutput',
			])
				switched.delete(name);
			calls.clear();
			inner.aheadHost().apply(settings);
			expect([...calls].filter(([name]) => switched.has(name)).sort()).toEqual(
				[...switched].sort(),
			);
			expect(calls.size).toBeGreaterThan(20);
		}
	});

	it(
		"tells the calibration that a preset builds ahead until the thread that draws took the frame after its frame and built that preset's pipelines",
		async () => {
			const original = calibrationModule.calibratePreset;
			let host: CheckHost | undefined;
			const spy = spyOn(calibrationModule, 'calibratePreset').mockImplementation((told, plan) => {
				host = told;
				return original(told, plan);
			});
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			let runner: { ahead?: { probes: unknown[]; aheadFrames: Map<string, number> } } | undefined;
			try {
				Atomics.store(slots, Slot.WebglParallel, 1);
				const started = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
				});
				started.stopDrawing();
				runner = started.runner as unknown as typeof runner;
			} finally {
				spy.mockRestore();
			}
			const ahead = runner?.ahead;
			if (!ahead || !host) throw new Error('no calibration ran');
			const told = host;
			const building = (preset: 'medium' | 'high') => told.aheadBuilding?.(preset);
			ahead.aheadFrames.clear();
			// A frame queued to build Medium ahead.
			ahead.probes.push({ preset: 'medium' });
			expect([building('medium'), building('high')]).toEqual([true, false]);
			ahead.probes.length = 0;
			// Medium's frame is 5: not yet taken; taken, while what the thread published before it took
			// the frame holds none of the frame's builds; the next frame taken while Medium's pipelines
			// build; then built while High's and Ultra's still build.
			ahead.aheadFrames.set('medium', 5);
			const at = (taken: number, ...presets: number[]) => {
				Atomics.store(slots, Slot.FramesTaken, taken);
				Atomics.store(
					slots,
					Slot.AheadWaiting,
					presets.reduce((bits, k) => bits | (1 << k), 0),
				);
				return building('medium');
			};
			expect(at(4)).toBe(true);
			expect(at(5)).toBe(true);
			expect(at(6, 1)).toBe(true);
			expect(at(6, 1, 3)).toBe(true);
			expect(at(6)).toBe(false);
			expect(at(7, 2, 3)).toBe(false);
		},
		scaledBudget(30_000),
	);

	it(
		'begins the builds ahead once the round after the load replaces a reading during it that found no room',
		async () => {
			const original = calibrationModule.calibratePreset;
			let host: CheckHost | undefined;
			const spy = spyOn(calibrationModule, 'calibratePreset').mockImplementation((told, plan) => {
				host = told;
				return original(told, plan);
			});
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			type Ahead = {
				probes: { preset: string }[];
				room: string | undefined;
				builtAhead: number;
				roomRead: RoomReading | undefined;
				host: { mayBuild(): boolean };
				aheadFrames: Map<string, number>;
				prebuilding: boolean;
			};
			let runner: { ahead?: Ahead } | undefined;
			try {
				Atomics.store(slots, Slot.WebglParallel, 1);
				const started = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
				});
				started.stopDrawing();
				runner = started.runner as unknown as typeof runner;
			} finally {
				spy.mockRestore();
			}
			const ahead = runner?.ahead;
			if (!ahead || !host?.roomAfterLoad) throw new Error('no calibration ran');
			const round = { preset: 'low', presentedFps: 60, completedFps: 60 } as PresetCheckRound;
			const after: RoomReading = { round, targetFps: 60, found: true };
			// The start's calibration has ended; here it still may build ahead, and runs Low below a
			// ceiling of High.
			ahead.host.mayBuild = () => true;
			Object.defineProperty(ahead.host, 'preset', { get: () => 'low' });
			Object.defineProperty(ahead.host, 'calibrateTo', { get: () => 'high' });
			// The reading during the load found no room, and nothing built ahead.
			ahead.probes.length = 0;
			ahead.aheadFrames.clear();
			ahead.room = 'none';
			ahead.builtAhead = -1;
			host.roomAfterLoad(after);
			expect(ahead.room).toBe('room');
			expect(ahead.roomRead).toEqual({ ...after, afterLoad: true });
			expect(ahead.probes.length).toBeGreaterThan(0);
			// The pass after the load builds the next preset up alone, so its round comes sooner.
			expect(new Set(ahead.probes.map((probe) => probe.preset))).toEqual(new Set(['medium']));
			// Once Medium's frames built, the climb's ask for High queues High's frames, and waits.
			ahead.probes.length = 0;
			ahead.prebuilding = false;
			ahead.aheadFrames.set('medium', 1);
			Atomics.store(slots, Slot.FramesTaken, 9);
			Atomics.store(slots, Slot.AheadWaiting, 0);
			expect(host.aheadBuilding?.('medium')).toBe(false);
			expect(host.aheadBuilding?.('high')).toBe(true);
			expect(new Set(ahead.probes.map((probe) => probe.preset))).toEqual(new Set(['high']));
			// A round handed over where a pass built already, or where the reading found room, begins
			// nothing more.
			for (const [room, builtAhead] of [
				['none', 3],
				['room', -1],
			] as const) {
				ahead.probes.length = 0;
				ahead.room = room;
				ahead.builtAhead = builtAhead;
				host.roomAfterLoad(after);
				expect([ahead.room, ahead.probes.length]).toEqual([room, 0]);
			}
		},
		scaledBudget(30_000),
	);

	it(
		'tells the calibration that a build runs only while the thread that draws compiles one',
		async () => {
			const original = calibrationModule.calibratePreset;
			let host: CheckHost | undefined;
			const spy = spyOn(calibrationModule, 'calibratePreset').mockImplementation((told, plan) => {
				host = told;
				return original(told, plan);
			});
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			try {
				const { stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
				});
				stopDrawing();
			} finally {
				spy.mockRestore();
			}
			const building = (pending: number, compiling: number) => {
				Atomics.store(slots, Slot.PipelinesBuilding, pending > 0 ? 1 : 0);
				Atomics.store(slots, Slot.PipelinesPending, pending);
				Atomics.store(slots, Slot.PipelinesCompiling, compiling);
				return host?.pipelinesBuilding?.();
			};
			// A build that runs, which started before the round, makes the round measure again.
			expect(building(1, 1)).toBe(true);
			// A pipeline that waits for its shader file compiles nothing, so it keeps no round waiting.
			expect(building(1, 0)).toBe(false);
			expect(building(0, 0)).toBe(false);
		},
		scaledBudget(30_000),
	);

	it(
		'switches to the result of a calibration that stopped frames ended at its limit, and only then',
		async () => {
			/**
			 * The preset that play runs after a calibration switched to Medium and then ended at Low,
			 * with `times` as the end left them.
			 */
			const after = async (times: Partial<CalibrationTimes>) => {
				const spy = spyOn(calibrationModule, 'calibratePreset').mockImplementation(async (host) => {
					const check: PresetCheck = {
						from: 'low',
						targetFps: 60,
						reused: false,
						rounds: [{ preset: 'low', presentedFps: 60, completedFps: 60 }],
					};
					await host.change(check, 'medium');
					return {
						...check,
						endedAt: 'low',
						times: { readingMs: 0, warmUpMs: 0, leftMs: 0, ...times },
					};
				});
				try {
					const { context, stopDrawing } = await start(() => ({}), undefined, {
						quality: FIRST_RUN,
						drawing: { presentedMs: 16, completedMs: 16 },
					});
					try {
						const until = performance.now() + 2000;
						while (context.quality.preset !== 'low' && performance.now() < until)
							await new Promise((resolve) => setTimeout(resolve, 20));
						return context.quality.preset;
					} finally {
						stopDrawing();
					}
				} finally {
					spy.mockRestore();
				}
			};
			// Frames that stopped in a trial, or in a climb's build at its switch, ended the calibration
			// before it switched back, so the runner switches once the frames come again.
			expect(await after({ stalled: 'medium', overrunMs: 900 })).toBe('low');
			const overranSwitch = { preset: 'medium', switchMs: 6000 } as const;
			expect(await after({ overrunMs: 900, overranSwitch })).toBe('low');
			// A calibration that ended on its own switched back itself, so the runner switches nothing.
			expect(await after({})).toBe('medium');
		},
		scaledBudget(30_000),
	);

	it(
		'tells the calibration where each preset builds at its switch',
		async () => {
			const original = calibrationModule.calibratePreset;
			const told: (boolean | undefined)[] = [];
			const spy = spyOn(calibrationModule, 'calibratePreset').mockImplementation((host, plan) => {
				told.push(host.buildsAtSwitch?.());
				return original(host, plan);
			});
			try {
				/** What the calibration hears on `tier`, with parallel compiles and a stored stall. */
				const buildsAtSwitch = async (
					tier: 'webgpu' | 'webgl2',
					parallel: boolean,
					stall: boolean,
				) => {
					const control = controlViews(createControlBuffer(false));
					if (parallel) Atomics.store(control.slots, Slot.WebglParallel, 1);
					if (stall) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
					const { stopDrawing } = await start(() => ({}), undefined, {
						quality: FIRST_RUN,
						capabilities: { ...CAPABILITIES, tier },
						drawing: { presentedMs: 16, completedMs: 16 },
						control,
					});
					stopDrawing();
					return told.at(-1);
				};
				// Builds ahead run on WebGPU, and on WebGL2 with parallel compiles.
				expect(await buildsAtSwitch('webgpu', false, false)).toBe(false);
				expect(await buildsAtSwitch('webgl2', true, false)).toBe(false);
				// A stall of the builds ahead stops them, and WebGL2 without parallel compiles builds in
				// the frame.
				expect(await buildsAtSwitch('webgpu', false, true)).toBe(true);
				expect(await buildsAtSwitch('webgl2', false, false)).toBe(true);
			} finally {
				spy.mockRestore();
			}
		},
		scaledBudget(30_000),
	);

	it(
		'builds the heavier presets ahead in frames that draw nothing, before the calibration measures',
		async () => {
			const control = controlViews(createControlBuffer(false));
			// WebGL2 compiles in the background here, so the start builds ahead.
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			// The probe for a build stall before the first frame found a short wait.
			Atomics.store(control.slots, Slot.StallProbeMs, 42);
			const drawing: FakeDrawing = {
				presentedMs: 16,
				completedMs: 16,
				aheadFrames: [],
				aheadPresets: [],
			};
			const { context, updates, calls, stopDrawing, runner } = await start(() => ({}), undefined, {
				quality: FIRST_RUN,
				drawing,
				control,
			});
			stopDrawing();
			expect(context.quality.preset).toBe('high');
			// The sketch keeps the last frame that built each preset ahead, which its waits for that
			// preset's builds read.
			const names = ['low', 'medium', 'high', 'ultra'];
			const last = new Map(
				(drawing.aheadFrames ?? []).map((frame, k) => [
					names[drawing.aheadPresets?.[k] ?? 0],
					frame,
				]),
			);
			const kept = (runner as unknown as { ahead: { aheadFrames: Map<string, number> } }).ahead
				.aheadFrames;
			expect(Object.fromEntries(kept)).toEqual(Object.fromEntries(last));
			// The thread that draws hears which frames build ahead, so a held frame waits for no build
			// of theirs.
			expect(drawing.aheadFrames?.length).toBeGreaterThanOrEqual(2);
			// It hears the preset of each, Medium's first, so it keeps each preset's builds apart.
			expect(drawing.aheadPresets?.slice(0, 2)).toEqual([1, 2]);
			// The calibration's result gives the probe's wait.
			expect(updates.at(-1)?.check?.times?.stallProbeMs).toBe(42);
			expect(updates.at(-1)?.check?.rounds.map((round) => round.preset)).toEqual([
				'low',
				'medium',
				'high',
			]);
			const morph = (preset: 'low' | 'medium' | 'high') => presetSettings(preset).morphTargets;
			const steps = calls.filter(
				(call) => call[0] === 'setMorphTargets' || call[0] === 'recordFrame',
			);
			const sizes = steps
				.filter((call) => call[0] === 'setMorphTargets')
				.map((call) => call[1])
				.filter((size, at, all) => size !== all[at - 1]);
			// One frame for Medium and one for High, each back to Low, and then the calibration's climb.
			expect(sizes).toEqual(
				(['low', 'medium', 'low', 'high', 'low', 'medium', 'high'] as const).map(morph),
			);
			// Each frame that builds ahead draws nothing.
			for (const preset of ['medium', 'high'] as const) {
				const at = steps.findIndex(
					(call) => call[0] === 'setMorphTargets' && call[1] === morph(preset),
				);
				const record = steps.slice(at).find((call) => call[0] === 'recordFrame');
				expect(record?.[7]).toBe(0);
			}
		},
		scaledBudget(10_000),
	);

	it(
		"builds no contact shadows or bounce light ahead once the page leaves out the screen's light",
		async () => {
			/** The contact steps and bounce rays above zero that the start's frames turn on. */
			const screenLight = async (device: Partial<CoreDevice>) => {
				const control = controlViews(createControlBuffer(false));
				Atomics.store(control.slots, Slot.WebglParallel, 1);
				const drawing: FakeDrawing = {
					presentedMs: 16,
					completedMs: 16,
					aheadFrames: [],
					aheadPresets: [],
				};
				const { calls, stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					drawing,
					control,
					device,
				});
				stopDrawing();
				expect(drawing.aheadPresets).toContain(2);
				return calls
					.filter((call) => call[0] === 'setContactSteps' || call[0] === 'setBounceRays')
					.filter((call) => (call[1] as number) > 0)
					.map((call) => call[0]);
			};
			// High's frame that builds ahead turns both on where the page keeps the screen's light.
			expect(await screenLight({})).toEqual(
				expect.arrayContaining(['setContactSteps', 'setBounceRays']),
			);
			// Without it, no frame turns either on, so none builds their pipelines.
			expect(await screenLight({ leaveOut: ['screen_light'] })).toEqual([]);
		},
		scaledBudget(10_000),
	);

	it(
		'builds the lighter presets ahead on a start above Low, so a step down builds no shader',
		async () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			const drawing: FakeDrawing = { presentedMs: 40, completedMs: 40 };
			// High misses, as on a desktop whose GPU cannot hold it.
			drawing.onPreset = (preset) => {
				const ms = preset === 'high' ? 40 : 16;
				drawing.presentedMs = ms;
				drawing.completedMs = ms;
			};
			const { context, updates, calls, stopDrawing } = await start(() => ({}), undefined, {
				quality: { ...FIRST_RUN, preset: 'high', settings: presetSettings('high') },
				drawing,
				control,
			});
			stopDrawing();
			expect(context.quality.preset).toBe('medium');
			expect(updates.at(-1)?.check?.rounds.map((round) => round.preset)).toEqual([
				'high',
				'medium',
			]);
			const morph = (preset: 'low' | 'medium' | 'high') => presetSettings(preset).morphTargets;
			const sizes = calls
				.filter((call) => call[0] === 'setMorphTargets')
				.map((call) => call[1])
				.filter((size, at, all) => size !== all[at - 1]);
			// One frame for Medium and one for Low, nearest first, each back to High, then the step down.
			expect(sizes.slice(0, 5)).toEqual(
				(['high', 'medium', 'high', 'low', 'high'] as const).map(morph),
			);
		},
		scaledBudget(10_000),
	);

	it(
		'counts the heavier presets first on a start above Low once builds ahead stalled',
		async () => {
			const order = async (stalled: boolean) => {
				const control = controlViews(createControlBuffer(false));
				Atomics.store(control.slots, Slot.WebglParallel, 1);
				if (stalled) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
				const { calls, stopDrawing } = await start(() => ({}), undefined, {
					quality: { ...FIRST_RUN, preset: 'medium', settings: presetSettings('medium') },
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
				});
				stopDrawing();
				return calls
					.filter((call) => call[0] === 'setMorphTargets')
					.map((call) => call[1])
					.filter((size, at, all) => size !== all[at - 1])
					.slice(0, 5);
			};
			const morphs = (list: readonly ('low' | 'medium' | 'high')[]) =>
				list.map((preset) => presetSettings(preset).morphTargets);
			// Builds ahead serve a step down first.
			expect(await order(false)).toEqual(morphs(['medium', 'low', 'medium', 'high', 'medium']));
			// Held frames list only the pipelines that no frame created before them, so High's frame
			// comes first and counts a pipeline that it shares with Low, which High's switch builds.
			expect(await order(true)).toEqual(morphs(['medium', 'high', 'medium', 'low', 'medium']));
		},
		scaledBudget(20_000),
	);

	it(
		'builds the heavier presets ahead again once the named work arrived, before the calibration',
		async () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			let grown = () => {};
			const growth = new Promise<void>((resolve) => {
				grown = resolve;
			});
			const { runner, context, calls, metrics, stopDrawing } = await start(
				({ engine }) => {
					engine.settleAfter(growth);
					return {};
				},
				undefined,
				{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16 }, control },
			);
			const morph = (preset: 'low' | 'medium' | 'high') => presetSettings(preset).morphTargets;
			const sizes = () =>
				calls
					.filter((call) => call[0] === 'setMorphTargets')
					.map((call) => call[1])
					.filter((size, at, all) => size !== all[at - 1]);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 40);
				// The first pass runs once the first frame of play has its pipelines.
				const first = (['low', 'medium', 'low', 'high', 'low'] as const).map(morph);
				expect(sizes()).toEqual(first);
				grown();
				await play(runner, control, () => context.quality.preset === 'high');
				// The work that arrived can add pipelines, so a second pass runs before the climb.
				expect(sizes()).toEqual([
					...first,
					...(['medium', 'low', 'high', 'low', 'medium', 'high'] as const).map(morph),
				]);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'adds the pipelines that each pass of a preset counted under the hold, as a later pass lists only new ones',
		async () => {
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			Atomics.store(slots, Slot.WebglParallel, 1);
			// A stall from the start, as the page's stored note says, so each frame built ahead holds
			// what it asks for and counts it.
			Atomics.store(slots, Slot.BuildsAheadStall, 1);
			let grown = () => {};
			const growth = new Promise<void>((resolve) => {
				grown = resolve;
			});
			const morph = (preset: 'low' | 'medium' | 'high') => presetSettings(preset).morphTargets;
			// The pipelines that each pass's frame of a preset creates: the first pass creates every
			// one, and the second only those of the work that arrived since.
			const passes = { [morph('medium')]: [2, 0], [morph('high')]: [12, 3] };
			const seen = new Map<number, number>();
			let last = 0;
			const { runner, calls, metrics, stopDrawing } = await start(
				({ engine }) => {
					engine.settleAfter(growth);
					return {};
				},
				undefined,
				{
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
					answers: {
						setMorphTargets: (size: number) => {
							const counts = passes[size];
							if (counts && size !== last) {
								const pass = seen.get(size) ?? 0;
								seen.set(size, pass + 1);
								Atomics.store(slots, Slot.PipelinesHeldAhead, counts[pass] ?? 0);
							}
							last = size;
							return 0;
						},
					},
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 40);
				grown();
				frames = 0;
				await play(runner, control, () => ++frames > 60);
			} finally {
				stopDrawing();
			}
			expect(seen.get(morph('high'))).toBeGreaterThanOrEqual(2);
			const counted = (runner as unknown as { ahead: aheadModule.BuildsAhead }).ahead;
			expect(counted.switchPipelines('high')).toBe(15);
			expect(counted.switchPipelines('medium')).toBe(2);
			// The core hears of the stall before the first frame, and of each frame that only counts.
			const told = calls
				.filter((call) => call[0] === 'setBuildsAhead')
				.map((call) => call.slice(1));
			expect(told[0]).toEqual([false, true]);
			expect(told.every(([, stalled]) => stalled)).toBe(true);
			expect(told.filter(([ahead]) => ahead).length).toBeGreaterThanOrEqual(4);
			expect(told.at(-1)).toEqual([false, true]);
		},
		scaledBudget(10_000),
	);

	it(
		'builds the heavier presets ahead once more when play builds after a pass, before the calibration',
		async () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			let grown = () => {};
			const growth = new Promise<void>((resolve) => {
				grown = resolve;
			});
			// The scene must stay quiet for long enough that the test can act while the calibration
			// waits to measure.
			const checkTiming = { ...TEST_CHECK_TIMING, quietMs: 1500, settleLimitMs: 5000 };
			const { runner, context, calls, metrics, stopDrawing } = await start(
				({ engine }) => {
					engine.settleAfter(growth);
					return {};
				},
				undefined,
				{
					quality: { ...FIRST_RUN, checkTiming },
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
				},
			);
			const morph = (preset: 'low' | 'medium' | 'high') => presetSettings(preset).morphTargets;
			const sizes = () =>
				calls
					.filter((call) => call[0] === 'setMorphTargets')
					.map((call) => call[1])
					.filter((size, at, all) => size !== all[at - 1]);
			const pass = (['medium', 'low', 'high', 'low'] as const).map(morph);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 40);
				const passes = [morph('low'), ...pass, ...pass];
				grown();
				// The second pass runs once the named work arrived. Nothing new builds after it, so the
				// scene waits to settle with no more passes.
				frames = 0;
				await play(runner, control, () => ++frames > 60);
				expect(sizes()).toEqual(passes);
				// A frame of Low meets content that no pass saw, such as a mesh whose levels arrived
				// later, and builds a pipeline for it.
				Atomics.add(control.slots, Slot.PipelinesStarted, 1);
				await play(runner, control, () => context.quality.preset === 'high');
				// The calibration's wait for the scene to settle finds it, so one more pass runs.
				expect(sizes()).toEqual([...passes, ...pass, ...(['medium', 'high'] as const).map(morph)]);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'builds the target ahead once more for what play built after its pass, and once only while content streams',
		async () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			let grown = () => {};
			const growth = new Promise<void>((resolve) => {
				grown = resolve;
			});
			const { runner, context, metrics, stopDrawing } = await start(
				({ engine }) => {
					engine.settleAfter(growth);
					return {};
				},
				undefined,
				{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16 }, control },
			);
			const { prototype } = aheadModule.BuildsAhead;
			const passes = new Set<number>();
			const queuePass = prototype.queuePass;
			const queueSpy = spyOn(prototype, 'queuePass').mockImplementation(function (
				this: aheadModule.BuildsAhead,
				presets,
			) {
				if (metAt !== undefined && presets.length === 1) passes.add(asks);
				queuePass.call(this, presets);
			});
			const aheadOf = prototype.buildsAheadOf;
			let metAt: number | undefined;
			let asks = 0;
			const aheadSpy = spyOn(prototype, 'buildsAheadOf').mockImplementation(function (
				this: aheadModule.BuildsAhead,
				preset,
			) {
				// Low's trial met content that no pass saw, such as a part that arrived after the scene
				// settled, and built a pipeline for it, before the climb asks whether Medium is built.
				// Content then keeps arriving while the climb waits, as in a scene that streams.
				if (preset === 'medium') {
					metAt ??= this.aheadFrames.get('medium');
					Atomics.add(control.slots, Slot.PipelinesStarted, 1);
					asks++;
				}
				return aheadOf.call(this, preset);
			});
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 40);
				grown();
				await play(runner, control, () => context.quality.preset === 'medium');
				expect(context.quality.preset).toBe('medium');
				expect(metAt).toBeGreaterThan(0);
				// Medium's switch waited for a pass that built what Low met since the last one, and the
				// content that started during the wait held it for no second pass.
				const { ahead } = runner as unknown as { ahead: aheadModule.BuildsAhead };
				expect(ahead.aheadFrames.get('medium')).toBeGreaterThan(metAt as number);
				expect(asks).toBeGreaterThan(2);
				expect(passes.size).toBe(1);
			} finally {
				queueSpy.mockRestore();
				aheadSpy.mockRestore();
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		"gives each switch's wait its own count, so content between two waits gets the second its pass",
		async () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			const { prototype } = aheadModule.BuildsAhead;
			const asked = new Set<string>();
			const passes: string[][] = [];
			const queuePass = prototype.queuePass;
			const queueSpy = spyOn(prototype, 'queuePass').mockImplementation(function (
				this: aheadModule.BuildsAhead,
				presets,
			) {
				if (asked.size > 0) passes.push([...presets]);
				queuePass.call(this, presets);
			});
			const aheadOf = prototype.buildsAheadOf;
			const aheadSpy = spyOn(prototype, 'buildsAheadOf').mockImplementation(function (
				this: aheadModule.BuildsAhead,
				preset,
			) {
				// A part arrives after Medium's switch, before the climb begins to wait for High.
				if (preset === 'high' && !asked.has('high'))
					Atomics.add(control.slots, Slot.PipelinesStarted, 1);
				asked.add(preset);
				return aheadOf.call(this, preset);
			});
			try {
				const { updates, stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
				});
				stopDrawing();
				const rounds = updates.at(-1)?.check?.rounds.map((each) => each.preset);
				expect(rounds).toEqual(['low', 'medium', 'high']);
				// Medium's wait met nothing new. High's began after the part, so it took one pass.
				expect([...asked]).toEqual(['medium', 'high']);
				expect(passes).toEqual([['high']]);
			} finally {
				queueSpy.mockRestore();
				aheadSpy.mockRestore();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'loads the builds ahead on a start that calibrates, first or again, and on no other start',
		async () => {
			/**
			 * Whether a start at `quality` fetched the builds ahead by the end of its setup, before its
			 * first frame, and whether it loaded them, began them and built any after play.
			 */
			const loads = async (quality: QualityStart) => {
				const control = controlViews(createControlBuffer(false));
				Atomics.store(control.slots, Slot.WebglParallel, 1);
				const begun = spyOn(aheadModule.BuildsAhead.prototype, 'start');
				const { runner, metrics, stopDrawing } = await start(
					() => ({}),
					{ calibrateOnCall: true },
					{ quality, drawing: { presentedMs: 16, completedMs: 16 }, control },
				);
				try {
					const early =
						(runner as unknown as { aheadModule?: Promise<unknown> }).aheadModule !== undefined;
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					let frames = 0;
					await play(runner, control, () => ++frames > 40);
					const { ahead } = runner as unknown as { ahead?: aheadModule.BuildsAhead };
					return {
						fetched: early,
						loaded: ahead !== undefined,
						begun: begun.mock.calls.length,
						built: Atomics.load(control.slots, Slot.BuildingAhead) !== 0,
					};
				} finally {
					begun.mockRestore();
					stopDrawing();
				}
			};
			// The page gives no ceiling where the preset is fixed or a stored calibration chose it.
			expect(await loads(MEDIUM)).toEqual({
				fetched: false,
				loaded: false,
				begun: 0,
				built: false,
			});
			expect(await loads(FIRST_RUN)).toEqual({
				fetched: true,
				loaded: true,
				begun: 1,
				built: true,
			});
			// A repeat visit whose stored Medium is due again, after lasting headroom or once it is
			// old, starts at Medium with the ceiling, and builds Low and High ahead.
			const again = await loads({
				...MEDIUM,
				calibrateTo: 'high',
				checkTiming: FIRST_RUN.checkTiming,
			});
			expect(again).toEqual({ fetched: true, loaded: true, begun: 1, built: true });
		},
		scaledBudget(10_000),
	);

	it(
		'begins on the game call the builds ahead that could not begin before, reading the room first',
		async () => {
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16, timedFrom: 0 };
			let aheadFrom = 0;
			const { runner, context, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing,
					control,
					answers: {
						recordFrame: () => {
							if (aheadFrom === 0 && Atomics.load(slots, Slot.BuildingAhead) !== 0)
								aheadFrom = Atomics.load(slots, Slot.FramesPublished) + 1;
							return 0;
						},
					},
				},
			);
			const loaded = () => (runner as unknown as { ahead?: unknown }).ahead !== undefined;
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				// Without background compiles on WebGL2, the start builds nothing ahead.
				await play(runner, control, () => ++frames > 40);
				expect([loaded(), aheadFrom]).toEqual([false, 0]);
				// The builds could begin later, as once a swap replaced a part that the scene missed.
				Atomics.store(slots, Slot.WebglParallel, 1);
				let ended = false;
				void context.quality.calibrate().then(() => {
					ended = true;
				});
				await play(runner, control, () => ended);
				expect(loaded()).toBe(true);
				expect(aheadFrom).toBeGreaterThan(0);
				// The frames that read the room came first, as at the start.
				expect(drawing.timedFrom).toBeGreaterThan(0);
				expect(aheadFrom - (drawing.timedFrom ?? 0)).toBeGreaterThanOrEqual(15);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'reads the room first on the game call where the builds ahead loaded but could not begin',
		async () => {
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			Atomics.store(slots, Slot.WebglParallel, 1);
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16, timedFrom: 0 };
			let aheadFrom = 0;
			const { runner, context, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing,
					control,
					answers: {
						recordFrame: () => {
							if (aheadFrom === 0 && Atomics.load(slots, Slot.BuildingAhead) !== 0)
								aheadFrom = Atomics.load(slots, Slot.FramesPublished) + 1;
							return 0;
						},
					},
				},
			);
			const inside = runner as unknown as {
				ahead?: unknown;
				aheadModule?: Promise<typeof aheadModule>;
			};
			// The module's download outlasts the start's chance to build ahead, as where the scene
			// lost a part meanwhile.
			let arrive = () => {};
			inside.aheadModule = new Promise((resolve) => {
				arrive = () => resolve(aheadModule);
			});
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 20);
				Atomics.store(slots, Slot.WebglParallel, 0);
				arrive();
				frames = 0;
				await play(runner, control, () => ++frames > 40);
				expect([inside.ahead !== undefined, aheadFrom, drawing.timedFrom]).toEqual([true, 0, 0]);
				// Once the builds can begin, the game's call reads the room before it builds ahead.
				Atomics.store(slots, Slot.WebglParallel, 1);
				let ended = false;
				void context.quality.calibrate().then(() => {
					ended = true;
				});
				await play(runner, control, () => ended);
				expect(aheadFrom).toBeGreaterThan(0);
				expect(drawing.timedFrom).toBeGreaterThan(0);
				expect(aheadFrom - (drawing.timedFrom ?? 0)).toBeGreaterThanOrEqual(15);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'builds the heavier presets ahead again on the game call, and keeps the sky tiers until the end',
		async () => {
			const control = controlViews(createControlBuffer(false));
			Atomics.store(control.slots, Slot.WebglParallel, 1);
			const { runner, context, calls, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16 }, control },
			);
			const morph = (preset: 'low' | 'medium' | 'high') => presetSettings(preset).morphTargets;
			const sizes = () =>
				calls
					.filter((call) => call[0] === 'setMorphTargets')
					.map((call) => call[1])
					.filter((size, at, all) => size !== all[at - 1]);
			const kept = () =>
				calls.filter((call) => call[0] === 'setKeepSkyTiers').map((call) => call[1]);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 40);
				const first = (['low', 'medium', 'low', 'high', 'low'] as const).map(morph);
				expect(sizes()).toEqual(first);
				// The sky tiers that the heavier presets draw stay while the calibration may come.
				expect(kept()).toEqual([true]);
				let ended = false;
				void context.quality.calibrate().then(() => {
					ended = true;
				});
				await play(runner, control, () => ended);
				// The game's content may have grown since, so the call builds ahead once more.
				expect(sizes()).toEqual([
					...first,
					...(['medium', 'low', 'high', 'low', 'medium', 'high'] as const).map(morph),
				]);
				expect(context.quality.preset).toBe('high');
				expect(kept()).toEqual([true, false]);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'builds one preset ahead at a time, so from a stall on the next only counts its switch',
		async () => {
			const control = controlViews(createControlBuffer(false));
			const { slots } = control;
			Atomics.store(slots, Slot.WebglParallel, 1);
			const sizes: number[] = [];
			const medium = presetSettings('medium').morphTargets;
			const high = presetSettings('high').morphTargets;
			let mediumAt = 0;
			let highHeld: boolean | undefined;
			let highAt = 0;
			let laterHighAt = 0;
			let hostBeforeDraw = false;
			let beforeDraw: number | undefined;
			const original = calibrationModule.calibratePreset;
			let host: CheckHost | undefined;
			const spy = spyOn(calibrationModule, 'calibratePreset').mockImplementation((told, plan) => {
				host = told;
				return original(told, plan);
			});
			try {
				const { stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
					answers: {
						setMorphTargets: (size: number) => {
							// The frame that builds Medium ahead is the one that the start records now.
							if (size === medium && mediumAt === 0)
								mediumAt = Atomics.load(slots, Slot.FramesPublished) + 1;
							// A later pass of High creates nothing new: its pipelines exist, held, and a
							// frame that builds ahead draws nothing, so it lists no pipeline.
							if (size === high && highAt !== 0 && laterHighAt === 0 && sizes.at(-1) !== high) {
								laterHighAt = Atomics.load(slots, Slot.FramesPublished) + 1;
								Atomics.store(slots, Slot.PipelinesHeldAhead, 0);
							}
							// High's frame, under the hold, asks for the pipelines of its switch.
							if (size === high && highHeld === undefined) {
								highHeld = Atomics.load(slots, Slot.BuildsAheadStall) !== 0;
								// The slot still holds the count of an earlier frame until High's frame
								// draws, so a count asked for now must wait for that frame.
								if (highHeld) {
									Atomics.store(slots, Slot.PipelinesHeldAhead, 5);
									// The calibration asks once the frame's step ends, before the frame draws.
									queueMicrotask(() => {
										hostBeforeDraw = host !== undefined;
										beforeDraw = host?.switchPipelines?.('high');
									});
									highAt = Atomics.load(slots, Slot.FramesPublished) + 1;
								}
							}
							if (size !== sizes.at(-1)) sizes.push(size);
							return 0;
						},
						recordFrame: () => {
							// High's frames draw, and the thread that draws publishes the count of each.
							const taken = Atomics.load(slots, Slot.FramesTaken);
							if (laterHighAt === 0 && highAt !== 0 && frameReached(taken, highAt))
								Atomics.store(slots, Slot.PipelinesHeldAhead, 12);
							// The thread that draws counts the stall as it takes the frame after the one
							// that built Medium ahead, as WebKit's builds hold that frame back.
							if (
								mediumAt !== 0 &&
								frameReached(Atomics.load(slots, Slot.FramesTaken), mediumAt + 1)
							)
								Atomics.store(slots, Slot.BuildsAheadStall, 1);
							return 0;
						},
					},
				});
				stopDrawing();
			} finally {
				spy.mockRestore();
			}
			const morphs = (list: readonly ('low' | 'medium' | 'high')[]) =>
				list.map((preset) => presetSettings(preset).morphTargets);
			expect(sizes).toEqual(morphs(['low', 'medium', 'low', 'high', 'low', 'medium', 'high']));
			// High's frame waits for the frame after Medium's, which shows the stall, so the thread
			// holds what it asks for, and the calibration hears how many pipelines its switch builds.
			expect(highHeld).toBe(true);
			expect([hostBeforeDraw, beforeDraw]).toEqual([true, undefined]);
			expect(laterHighAt).toBeGreaterThan(highAt);
			expect(host?.switchPipelines?.('high')).toBe(12);
			// Medium built ahead before the stall, so no frame counted its switch.
			expect(host?.switchPipelines?.('medium')).toBeUndefined();
		},
		scaledBudget(30_000),
	);
	it(
		'holds what the frames of the other presets ask for once a frame stalled, on either path',
		async () => {
			/**
			 * The presets in the order that their settings came, each with whether a stall was marked
			 * as its frame came, which makes the thread that draws hold what the frame asks for.
			 * `stalled` marks the stall from the start, as the page's stored note does; `stallAt` marks
			 * it when the start first applies that preset's settings, as the thread that draws does
			 * while that preset builds ahead.
			 */
			const presets = async (tier: Tier, stalled: boolean, stallAt?: 'medium') => {
				const control = controlViews(createControlBuffer(false));
				if (stalled) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
				Atomics.store(control.slots, Slot.WebglParallel, 1);
				const sizes: string[] = [];
				let marked = false;
				let keptSky = false;
				const stallSize = stallAt && presetSettings(stallAt).morphTargets;
				const { stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					capabilities: { ...CAPABILITIES, tier },
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
					answers: {
						setMorphTargets: (size: number) => {
							const held = Atomics.load(control.slots, Slot.BuildsAheadStall) !== 0;
							if (size === stallSize) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
							const entry = `${size}${held ? ' held' : ''}`;
							if (entry !== sizes.at(-1)) sizes.push(entry);
							return 0;
						},
						recordFrame: () => {
							marked ||= Atomics.load(control.slots, Slot.BuildingAhead) === 1;
							return 0;
						},
						setKeepSkyTiers: (keep: number) => {
							keptSky ||= keep !== 0;
							return 0;
						},
					},
				});
				stopDrawing();
				// The page sees that a pass ended, and the draw thread's watch sees it marked while it
				// ran.
				expect(Atomics.load(control.slots, Slot.BuildingAhead)).toBe(2);
				expect(marked).toBe(true);
				expect(keptSky).toBe(true);
				return sizes;
			};
			/** The morph size of each entry of `list`: a preset, held where it ends in `!`. */
			const morphs = (list: readonly string[]) =>
				list.map((entry) => {
					const preset = entry.replace('!', '') as 'low' | 'medium' | 'high';
					return `${presetSettings(preset).morphTargets}${entry.endsWith('!') ? ' held' : ''}`;
				});
			for (const tier of ['webgpu', 'webgl2'] as const) {
				// Without a stall the start builds Medium and High ahead first.
				expect(await presets(tier, false)).toEqual(
					morphs(['low', 'medium', 'low', 'high', 'low', 'medium', 'high']),
				);
				// With a stored stall, every frame of the other presets is held, and so is every switch's
				// frame, which builds what its frame held.
				expect(await presets(tier, true)).toEqual(
					morphs(['low!', 'medium!', 'low!', 'high!', 'low!', 'medium!', 'high!']),
				);
				// A stall while Medium builds ahead holds what High's frame asks for.
				expect(await presets(tier, false, 'medium')).toEqual(
					morphs(['low', 'medium', 'low!', 'high!', 'low!', 'medium!', 'high!']),
				);
			}
		},
		scaledBudget(30_000),
	);

	it(
		'asks for the stall probe before the first frame, and only counts the builds ahead once it found a stall',
		async () => {
			/**
			 * The presets in the order that their settings came, and the probe's slot as the first
			 * frame recorded. `probeStalls` acts out the thread that draws, whose probe found a stall
			 * while the first frame waited; `stored` marks the stall from the start, as the page's note
			 * does.
			 */
			const presets = async (
				probeStalls: boolean,
				stored = false,
				tier: 'webgpu' | 'webgl2' = 'webgpu',
			) => {
				const control = controlViews(createControlBuffer(false));
				if (stored) Atomics.store(control.slots, Slot.BuildsAheadStall, 1);
				const sizes: number[] = [];
				let asked: number | undefined;
				const reads = spyOn(PlayReading.prototype, 'take');
				const { stopDrawing } = await start(() => ({}), undefined, {
					quality: FIRST_RUN,
					capabilities: { ...CAPABILITIES, tier },
					drawing: { presentedMs: 16, completedMs: 16 },
					control,
					answers: {
						setMorphTargets: (size: number) => {
							if (size !== sizes.at(-1)) sizes.push(size);
							return 0;
						},
						recordFrame: () => {
							if (asked === undefined) {
								asked = Atomics.load(control.slots, Slot.StallProbe);
								if (probeStalls && asked === 1) {
									Atomics.store(control.slots, Slot.StallProbe, 2);
									Atomics.add(control.slots, Slot.BuildsAheadStall, 1);
								}
							}
							return 0;
						},
					},
				});
				stopDrawing();
				// The reading of the room for the builds ahead, which times the GPU on every frame.
				const readsRoom = reads.mock.calls.length > 0;
				reads.mockRestore();
				return { sizes, asked, readsRoom };
			};
			const morphs = (list: readonly ('low' | 'medium' | 'high')[]) =>
				list.map((preset) => presetSettings(preset).morphTargets);
			// A clean probe leaves the builds ahead, and the reading of the room for them, as they are.
			expect(await presets(false)).toEqual({
				sizes: morphs(['low', 'medium', 'low', 'high', 'low', 'medium', 'high']),
				asked: 1,
				readsRoom: true,
			});
			// After a probe that stalled, the frames of the other presets still come, and the thread
			// that draws holds what they ask for, so they only count each preset's switch.
			expect(await presets(true)).toEqual({
				sizes: morphs(['low', 'medium', 'low', 'high', 'low', 'medium', 'high']),
				asked: 1,
				readsRoom: true,
			});
			// A stall that the page's note stored asks for no probe.
			expect(await presets(false, true)).toEqual({
				sizes: morphs(['low', 'medium', 'low', 'high', 'low', 'medium', 'high']),
				asked: 0,
				readsRoom: true,
			});
			// WebGL2 asks too, since only the thread that draws knows whether its programs compile in
			// the background, and there it times nothing without that. Without parallel compiles,
			// nothing builds ahead.
			expect(await presets(false, false, 'webgl2')).toEqual({
				sizes: morphs(['low', 'medium', 'high']),
				asked: 1,
				readsRoom: false,
			});
		},
		scaledBudget(30_000),
	);

	it('holds each frame whose passes change, a frame that builds ahead too, so the next drawn frame waits', async () => {
		// Every frame finds new passes, as the frames that give add-on features another preset's
		// settings do, and as a frame does where the sketch turns an effect on or off. The thread
		// that draws carries the hold of a frame that builds ahead, which draws nothing, to the next
		// frame that draws, and waits there only for the pipelines that frame draws with.
		const passes = spyOn(Render.prototype, 'takeNewPipelines').mockReturnValue(true);
		try {
			const control = controlViews(createControlBuffer(false));
			const running = presetSettings('low').morphTargets;
			let size = running;
			const ahead: number[] = [];
			const held = new Set<number>();
			const { stopDrawing } = await start(() => ({}), undefined, {
				quality: FIRST_RUN,
				capabilities: { ...CAPABILITIES, tier: 'webgpu' },
				drawing: { presentedMs: 16, completedMs: 16 },
				control,
				answers: {
					setMorphTargets: (next: number) => {
						size = next;
						return 0;
					},
					recordFrame: (frame: number) => {
						held.add(Atomics.load(control.slots, Slot.PipelineHold));
						if (size !== running && Atomics.load(control.slots, Slot.BuildingAhead) === 1)
							ahead.push(frame);
						return 0;
					},
				},
			});
			stopDrawing();
			held.add(Atomics.load(control.slots, Slot.PipelineHold));
			expect(ahead.length).toBeGreaterThan(0);
			expect(ahead.filter((frame) => !held.has(frame))).toEqual([]);
			// The frames that draw the running preset hold for the passes that they found as well.
			expect(held.size).toBeGreaterThan(ahead.length + 2);
		} finally {
			passes.mockRestore();
		}
	});

	it('builds nothing ahead on WebGL2 without background compiles', async () => {
		const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16 };
		const { calls, stopDrawing } = await start(() => ({}), undefined, {
			quality: FIRST_RUN,
			drawing,
		});
		stopDrawing();
		const sizes = calls
			.filter((call) => call[0] === 'setMorphTargets')
			.map((call) => call[1])
			.filter((size, at, all) => size !== all[at - 1]);
		expect(sizes).toEqual(
			(['low', 'medium', 'high'] as const).map((preset) => presetSettings(preset).morphTargets),
		);
	});

	it('starts the target at the refresh rate read before the calibration, which its load cannot lower', async () => {
		// A GPU that falls behind slows the frame callbacks, which then read as a slower display.
		const { context, updates, stopDrawing } = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, calibrateTo: 'medium' },
			drawing: { presentedMs: 16, completedMs: 16.5, refreshHz: 90, loadedHz: 45 },
		});
		stopDrawing();
		expect(context.quality.preset).toBe('medium');
		expect(updates.at(-1)?.check?.targetFps).toBe(60);
	});

	it('asks for no more than the highest target that the page and ?fps= allow', async () => {
		const { context, updates, stopDrawing } = await start(() => ({}), undefined, {
			quality: { ...MEDIUM, calibrateTo: 'medium' },
			maxTargetFps: 30,
			drawing: { presentedMs: 1000 / 30, completedMs: 1000 / 30 },
		});
		stopDrawing();
		expect(context.quality.preset).toBe('medium');
		expect(updates.at(-1)?.check?.targetFps).toBe(30);
	});

	/**
	 * Steps the sketch as the pipelined frame loop does, a frame once the stand-in for the thread
	 * that draws has taken the one before, until `done` or the time runs out. The sketch's clock
	 * starts at `from` ms and moves on by `stepMs` at each frame. `stepped` hears the count of
	 * frames after each one. Resolves with the sketch's clock after the last frame.
	 */
	const play = async (
		runner: SketchRunner,
		control: ReturnType<typeof controlViews>,
		done: () => boolean,
		{
			from = 0,
			stepMs = () => 16,
			stepped,
		}: { from?: number; stepMs?: () => number; stepped?: (frames: number) => void } = {},
	) => {
		const { slots } = control;
		const end = performance.now() + scaledBudget(8_000);
		let time = from;
		let frames = 0;
		while (!done() && performance.now() < end) {
			const published = Atomics.load(slots, Slot.FramesPublished);
			if (!frameAfter(published, Atomics.load(slots, Slot.FramesTaken))) {
				Atomics.store(slots, Slot.FramesPublished, runner.step(time));
				time += stepMs();
				stepped?.(++frames);
			}
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		return time;
	};

	it(
		"builds nothing ahead before the room's reading ends, for a game's call during the reading",
		async () => {
			const control = controlViews(createControlBuffer(false));
			let aheadFrom = 0;
			const drawing: FakeDrawing = {
				presentedMs: 16,
				completedMs: 16,
				gpuDelayMs: 4,
				timedFrom: 0,
			};
			const { runner, context, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					capabilities: { ...CAPABILITIES, tier: 'webgpu' },
					drawing,
					control,
					answers: {
						recordFrame: () => {
							if (aheadFrom === 0 && Atomics.load(control.slots, Slot.BuildingAhead) !== 0)
								aheadFrom = Atomics.load(control.slots, Slot.FramesPublished) + 1;
							return 0;
						},
					},
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				// The game calls for the calibration a few frames into the reading of the room.
				await play(runner, control, () => (drawing.timedFrom ?? 0) > 0);
				let frames = 0;
				await play(runner, control, () => ++frames > 3);
				let ended = false;
				void context.quality.calibrate().then(() => {
					ended = true;
				});
				await play(runner, control, () => ended);
				expect(ended).toBe(true);
				expect(aheadFrom).toBeGreaterThan(0);
				expect(aheadFrom - (drawing.timedFrom ?? 0)).toBeGreaterThanOrEqual(15);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(20_000),
	);

	/** What the core answers while `failing` says so: each frame fails for engine memory, while textures wait. */
	const memoryFull = (failing: () => boolean): GlueAnswers => ({
		cullFrame: () => (failing() ? 1 : 0),
		recordFrame: () => (failing() ? 1 : 0),
		lastErrorCode: () => 1109,
		lastErrorDetail: (index) => (index === 0 ? 8 << 20 : 0),
		textureStat: (field) => (failing() && field === C.TEXTURE_STAT_WAITING ? 3 : 0),
	});

	it(
		'calibrates a first run when the sketch asks during play, from its full quality',
		async () => {
			const drawing: FakeDrawing = { presentedMs: 16, completedMs: 16 };
			drawing.onPreset = (preset) => {
				drawing.completedMs = preset === 'high' ? 40 : 16;
			};
			const reports: string[] = [];
			const { runner, control, context, updates, log, metrics, stopDrawing } = await start(
				(_, log) => ({ onUpdate: () => log.push('update') }),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing,
					calibrating: (_done, _total, preset) => reports.push(preset),
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				// The start waits for no check, and measures nothing until the sketch asks.
				expect(updates.at(-1)).toMatchObject({ checked: true, preset: 'low' });
				expect(updates.at(-1)?.check).toBeUndefined();
				let frames = 0;
				await play(runner, control, () => ++frames > 10);
				expect(reports).toEqual([]);
				let ended = false;
				const calibration = context.quality.calibrate();
				void calibration.then(() => {
					ended = true;
				});
				expect(context.quality.calibrate()).toBe(calibration);
				log.length = 0;
				await play(runner, control, () => ended);
				expect(ended).toBe(true);
				expect(log.filter((line) => line === 'update').length).toBeGreaterThan(10);
				expect(updates.at(-1)?.checked).toBe(true);
				expect(updates.at(-1)?.check?.endedAt).toBe('medium');
				expect(context.quality.preset).toBe('medium');
				expect(new Set(reports)).toEqual(new Set(['low', 'medium', 'high']));
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'tells at once that a calibration during play waits, and measures at a later call',
		async () => {
			const reports: [done: number, waits: boolean | undefined][] = [];
			const { runner, control, context, updates, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: {
						...FIRST_RUN,
						checkTiming: { ...FIRST_RUN.checkTiming, settleLimitMs: 200 },
					},
					drawing: { presentedMs: 16, completedMs: 16 },
					calibrating: (done, _total, _preset, waits) => reports.push([done, waits]),
				},
			);
			try {
				const calibrate = async () => {
					let measured: boolean | undefined;
					void context.quality.calibrate().then((found) => {
						measured = found;
					});
					await play(runner, control, () => measured !== undefined);
					return measured;
				};
				// The GPU has not ended the first frame, so the scene has not settled.
				expect(await calibrate()).toBe(false);
				expect(reports).toEqual([[0, true]]);
				expect(updates.at(-1)).toMatchObject({ checked: true, preset: 'low' });
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				expect(await calibrate()).toBe(true);
				expect(updates.at(-1)?.check?.endedAt).toBe('high');
				// A start finds its preset once.
				reports.length = 0;
				expect([await calibrate(), reports]).toEqual([false, []]);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it('calibrates no scene whose textures stalled, since the loading screen has left', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const stalls: EngineError[] = [];
			const { runner, updates } = await start(
				({ engine }) => {
					engine.settleAfter(new Promise(() => {}));
					return {};
				},
				undefined,
				{
					quality: FIRST_RUN,
					running: true,
					answers: {
						cullFrame: () => 1,
						recordFrame: () => 1,
						lastErrorCode: () => 1109,
						lastErrorDetail: () => 0,
						textureStat: (field) => (field === C.TEXTURE_STAT_WAITING ? 3 : 0),
					},
					stall: (error) => stalls.push(error),
				},
			);
			const checked = () => updates.filter((update) => update.checked);
			runner.step(0);
			expect(checked()).toEqual([]);
			for (let k = 1; k <= UPLOAD_STALL_SECONDS * 5; k++) runner.step(k * 250);
			expect(stalls).toHaveLength(1);
			expect(checked()).toHaveLength(1);
			expect(checked()[0]?.check).toBeUndefined();
		} finally {
			error.mockRestore();
		}
	});

	it(
		'calibrates on a call once a scene whose textures stalled before it settled has settled',
		async () => {
			const events: string[] = [];
			const error = spyOn(console, 'error').mockImplementation(() => {});
			let failing = false;
			// Work that keeps the scene from settling, so the stall comes first.
			const busy = Promise.withResolvers<void>();
			const { runner, control, context, metrics, stopDrawing } = await start(
				(ctx) => {
					ctx.engine.settleAfter(busy.promise);
					return {};
				},
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					answers: memoryFull(() => failing),
					stall: () => events.push('stall'),
					settled: () => events.push('settled'),
					settledFailed: () => events.push('settled fails'),
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				failing = true;
				let time = await play(runner, control, () => events.includes('stall'), {
					stepMs: () => 250,
				});
				// Memory frees, the textures upload and the work ends, so the scene stands whole.
				failing = false;
				busy.resolve();
				time = await play(runner, control, () => events.includes('settled'), {
					from: time + 1000,
				});
				expect(events).toEqual(['stall', 'settled fails', 'settled']);
				let measured: boolean | undefined;
				void context.quality.calibrate().then((found) => {
					measured = found;
				});
				await play(runner, control, () => measured !== undefined, { from: time + 1000 });
				expect(measured).toBe(true);
			} finally {
				error.mockRestore();
				busy.resolve();
				stopDrawing();
			}
		},
		scaledBudget(20_000),
	);

	it(
		'refuses a swap of the scene while a calibration measures it, and goes on',
		async () => {
			const { runner, control, context, updates, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16 } },
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let ended = false;
				void context.quality.calibrate().then(() => {
					ended = true;
				});
				let frames = 0;
				await play(runner, control, () => ++frames > 10);
				const swap = runner.swap(
					defineSketch(() => ({})),
					'http://localhost/swapped.ts',
					undefined,
					{ stage: () => {} },
				);
				await expect(swap).rejects.toThrow('E1427');
				expect(ended).toBe(false);
				await play(runner, control, () => ended);
				expect(updates.at(-1)?.check?.endedAt).toBe('high');
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it('calibrates nothing after a preset that the player picked in this start', async () => {
		const { context, updates, stopDrawing } = await start(
			({ quality }) => {
				void quality.setPreset('medium');
				return {};
			},
			undefined,
			{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16 } },
		);
		stopDrawing();
		expect(updates.at(-1)).toMatchObject({ checked: true, preset: 'medium' });
		expect(updates.at(-1)?.check).toBeUndefined();
		expect(await context.quality.calibrate()).toBe(false);
	});

	for (const pick of [false, true])
		it(
			pick
				? 'calibrates no scene for which the player picked a preset while it grew'
				: 'calibrates a scene that names later work once that work ends, and settles after it',
			async () => {
				let grown = () => {};
				const growth = new Promise<void>((resolve) => {
					grown = resolve;
				});
				const events: string[] = [];
				const { runner, control, context, updates, metrics, stopDrawing } = await start(
					({ engine }) => {
						engine.settleAfter(growth);
						return {};
					},
					undefined,
					{
						quality: FIRST_RUN,
						drawing: { presentedMs: 16, completedMs: 16 },
						calibrating: () => events.push('calibrating'),
						settled: () => events.push('settled'),
					},
				);
				try {
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					let frames = 0;
					await play(runner, control, () => ++frames > 30);
					expect([events, updates.some((update) => update.checked)]).toEqual([[], false]);
					if (pick) void context.quality.setPreset('medium');
					grown();
					await play(runner, control, () => events.includes('settled'));
					expect(updates.filter((update) => update.checked)).toHaveLength(1);
					expect(context.quality.preset).toBe(pick ? 'medium' : 'high');
					expect(new Set(events)).toEqual(new Set(pick ? ['settled'] : ['calibrating', 'settled']));
					expect(events.at(-1)).toBe('settled');
				} finally {
					stopDrawing();
				}
			},
			scaledBudget(10_000),
		);

	for (const when of ['in the setup', 'during play', 'after the call'] as const)
		it(
			`calibrates no scene whose named work failed ${when}, and fails the settled signal`,
			async () => {
				let fail = (_error: Error) => {};
				const work = new Promise<void>((_, reject) => {
					fail = reject;
				});
				const events: string[] = [];
				const error = spyOn(console, 'error').mockImplementation(() => {});
				const asks = when === 'after the call';
				const { runner, control, context, updates, metrics, stopDrawing } = await start(
					async ({ engine }) => {
						engine.settleAfter(work);
						if (when === 'in the setup') {
							fail(new Error('a model file did not load'));
							await new Promise((resolve) => setTimeout(resolve, 0));
						}
						return {};
					},
					{ calibrateOnCall: asks },
					{
						quality: FIRST_RUN,
						drawing: { presentedMs: 16, completedMs: 16 },
						calibrating: (_done, _total, _preset, waits) => events.push(waits ? 'waits' : 'tests'),
						settled: () => events.push('settled'),
						workFailed: () => events.push('failed'),
					},
				);
				try {
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					const measured = asks ? context.quality.calibrate() : undefined;
					let frames = 0;
					await play(runner, control, () => ++frames > 10);
					fail(new Error('a model file did not load'));
					let ended = false;
					void measured?.finally(() => {
						ended = true;
					});
					await play(runner, control, () => events.includes('failed') && (!measured || ended));
					expect(events).toEqual(asks ? ['waits', 'failed'] : ['failed']);
					expect(context.quality.preset).toBe('low');
					expect(updates.some((update) => update.check?.rounds.length)).toBe(false);
					expect(updates.some((update) => update.checked)).toBe(true);
					if (measured) expect(await measured).toBe(false);
					expect(await context.quality.calibrate()).toBe(false);
				} finally {
					error.mockRestore();
					stopDrawing();
				}
			},
			scaledBudget(10_000),
		);

	it(
		'fails the built signal at once for named work that fails during a calibration, and the settled signal once it has ended',
		async () => {
			const events: string[] = [];
			const error = spyOn(console, 'error').mockImplementation(() => {});
			const checks = () => updates.filter((update) => update.checked).length;
			const { runner, control, context, updates, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					calibrating: (_done, _total, preset, waits) => {
						if (!waits) events.push(`tests ${preset}`);
					},
					settled: () => events.push('settled'),
					workFailed: () => events.push(`failed after ${checks()} checks`),
					settledFailed: () => events.push(`settled fails after ${checks()} checks`),
					sketchError: (message) => events.push(`sketch error: ${message}`),
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				// The start reports its check at once, since the sketch calibrates on its call.
				expect(checks()).toBe(1);
				let ended = false;
				const measured = context.quality.calibrate().finally(() => {
					ended = true;
				});
				await play(runner, control, () => events.some((event) => event.startsWith('tests')));
				const work = Promise.withResolvers<void>();
				context.engine.settleAfter(work.promise);
				work.reject(new Error('a later stage did not load'));
				await play(runner, control, () => ended);
				// The calibration had not switched the preset, so the failure ended it with no result.
				expect(await measured).toBe(false);
				// The page hears at once that the scene misses a part, and of the error. The settled
				// signal fails after the calibration's report.
				expect(events.filter((event) => !event.startsWith('tests'))).toEqual([
					'failed after 1 checks',
					'sketch error: a later stage did not load',
					'settled fails after 2 checks',
				]);
			} finally {
				error.mockRestore();
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'calibrates on a call after the scene settled, without waiting for work named after it',
		async () => {
			const events: string[] = [];
			const { runner, control, context, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
					settled: () => events.push('settled'),
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				await play(runner, control, () => events.includes('settled'));
				context.engine.settleAfter(new Promise(() => {}));
				let ended = false;
				const measured = context.quality.calibrate().finally(() => {
					ended = true;
				});
				await play(runner, control, () => ended);
				expect(await measured).toBe(true);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	for (const when of ['before the call', 'while it measures'] as const)
		it(
			`calibrates on a call after the scene settled, though work named after it failed ${when}`,
			async () => {
				const events: string[] = [];
				const error = spyOn(console, 'error').mockImplementation(() => {});
				const { runner, control, context, updates, metrics, stopDrawing } = await start(
					() => ({}),
					{ calibrateOnCall: true },
					{
						quality: FIRST_RUN,
						drawing: { presentedMs: 16, completedMs: 16 },
						calibrating: (_done, _total, preset, waits) => {
							if (!waits) events.push(`tests ${preset}`);
						},
						settled: () => events.push('settled'),
						workFailed: () => events.push('failed'),
						sketchError: (message) => events.push(`sketch error: ${message}`),
					},
				);
				try {
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					await play(runner, control, () => events.includes('settled'));
					// A later stream that the scene can do without, which the sketch named all the same.
					const fail = () => {
						const late = Promise.reject(new Error('a later wave did not load'));
						context.engine.settleAfter(late);
					};
					if (when === 'before the call') {
						fail();
						await play(runner, control, () => events.some((event) => event.startsWith('sketch')));
					}
					let ended = false;
					const measured = context.quality.calibrate().finally(() => {
						ended = true;
					});
					if (when === 'while it measures') {
						await play(runner, control, () => events.some((event) => event.startsWith('tests')));
						fail();
					}
					await play(runner, control, () => ended);
					// The scene that settled is whole, so the calibration measures it to its end.
					expect(await measured).toBe(true);
					expect(updates.at(-1)?.check?.endedAt).toBe('high');
					expect(events).toContain('tests high');
					expect(events).toContain('sketch error: a later wave did not load');
					expect(events).not.toContain('failed');
				} finally {
					error.mockRestore();
					stopDrawing();
				}
			},
			scaledBudget(10_000),
		);

	for (const when of [
		'while it warms up',
		'while it waits for the scene',
		'while it measures',
	] as const)
		it(
			`fails the texture and built signals at once for a texture stall during a calibration ${when}, and the settled signal once it has ended`,
			async () => {
				const events: string[] = [];
				const error = spyOn(console, 'error').mockImplementation(() => {});
				const waits = when !== 'while it measures';
				// Work that keeps the scene from settling, as a later stage that still loads does.
				const busy = Promise.withResolvers<void>();
				// Pipelines that keep building behind the frames, as the scene's later loads ask for
				// them, hold the calibration's warm-up.
				const drawing: FakeDrawing = {
					presentedMs: 16,
					completedMs: 16,
					building: when === 'while it warms up',
				};
				let failing = false;
				let checks = () => 0;
				const { runner, control, context, updates, metrics, stopDrawing } = await start(
					() => ({}),
					{ calibrateOnCall: true },
					{
						quality: FIRST_RUN,
						drawing,
						answers: memoryFull(() => failing),
						calibrating: (_done, _total, preset, waiting) => {
							if (!waiting) events.push(`tests ${preset}`);
						},
						stall: () => events.push(`stall after ${checks()} checks`),
						settledFailed: () => events.push(`settled fails after ${checks()} checks`),
					},
				);
				checks = () => updates.filter((update) => update.checked).length;
				try {
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					// The start reports its check at once, since the sketch calibrates on its call.
					expect(checks()).toBe(1);
					if (waits) context.engine.settleAfter(busy.promise);
					let ended = false;
					const measured = context.quality.calibrate().finally(() => {
						ended = true;
					});
					if (!waits)
						await play(runner, control, () => events.some((event) => event.startsWith('tests')));
					// Frames a quarter second apart fail for engine memory while textures wait to upload,
					// so the stall comes within a few dozen frames.
					failing = true;
					let stalledAt = -1;
					let endedAt = -1;
					await play(runner, control, () => ended, {
						from: 60_000,
						stepMs: () => 250,
						stepped: (frames) => {
							if (stalledAt < 0 && events.some((event) => event.startsWith('stall')))
								stalledAt = frames;
							if (endedAt < 0 && checks() === 2) endedAt = frames;
						},
					});
					// The page hears of the stall at once. The settled signal fails after the calibration's
					// report.
					expect(events.filter((event) => !event.startsWith('tests'))).toEqual([
						'stall after 1 checks',
						'settled fails after 2 checks',
					]);
					if (waits) {
						// A calibration that waits for a scene which can never settle ends at the stall,
						// with no result.
						expect(await measured).toBe(false);
						expect(events.some((event) => event.startsWith('tests'))).toBe(false);
						expect(endedAt - stalledAt).toBeLessThanOrEqual(5);
					} else await measured;
				} finally {
					error.mockRestore();
					busy.resolve();
					stopDrawing();
				}
			},
			scaledBudget(10_000),
		);

	it(
		'ends a calibration during play at the preset that the player picks',
		async () => {
			const { runner, control, context, updates, metrics, stopDrawing } = await start(
				() => ({}),
				{ calibrateOnCall: true },
				{
					quality: FIRST_RUN,
					drawing: { presentedMs: 16, completedMs: 16 },
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let ended = false;
				void context.quality.calibrate().then(() => {
					ended = true;
				});
				let frames = 0;
				await play(runner, control, () => ++frames > 10);
				void context.quality.setPreset('medium');
				await play(runner, control, () => ended);
				expect(ended).toBe(true);
				expect(context.quality.preset).toBe('medium');
				expect(updates.some((update) => update.choice === 'medium')).toBe(true);
				expect(updates.at(-1)?.checked).toBe(true);
				expect(updates.at(-1)?.check).toBeUndefined();
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'calibrates once, with the scene that a setup has built when it asks',
		async () => {
			const presets: string[] = [];
			const { updates, stopDrawing } = await start(
				async ({ quality }) => {
					await quality.calibrate();
					presets.push(quality.preset);
					return {};
				},
				undefined,
				{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16 } },
			);
			stopDrawing();
			expect(presets).toEqual(['high']);
			expect(updates.filter((update) => update.checked)).toHaveLength(1);
		},
		scaledBudget(10_000),
	);

	it(
		'calibrates no scene in a setup that awaits the calibration, when named work fails while it measures',
		async () => {
			let fail = (_error: Error) => {};
			const work = new Promise<void>((_, reject) => {
				fail = reject;
			});
			const events: string[] = [];
			const measured: boolean[] = [];
			const error = spyOn(console, 'error').mockImplementation(() => {});
			try {
				const { context, updates, stopDrawing } = await start(
					async ({ engine, quality }) => {
						engine.settleAfter(work);
						measured.push(await quality.calibrate());
						return {};
					},
					undefined,
					{
						quality: FIRST_RUN,
						drawing: { presentedMs: 16, completedMs: 16 },
						// The first report comes as the calibration begins to measure the settled scene.
						calibrating: () => fail(new Error('a model file did not load')),
						workFailed: () => events.push('failed'),
					},
				);
				stopDrawing();
				expect(measured).toEqual([false]);
				expect(events).toEqual(['failed']);
				expect(updates.some((update) => update.check?.rounds.length)).toBe(false);
				expect(updates.filter((update) => update.checked)).toHaveLength(1);
				expect(await context.quality.calibrate()).toBe(false);
			} finally {
				error.mockRestore();
			}
		},
		scaledBudget(10_000),
	);

	it(
		'ends a calibration before play at the preset that the player picks',
		async () => {
			const { context, updates, stopDrawing } = await start(
				({ quality }) => {
					// The game's settings ask while the calibration measures.
					setTimeout(() => void quality.setPreset('medium'), 50);
					return {};
				},
				undefined,
				{ quality: FIRST_RUN, drawing: { presentedMs: 16, completedMs: 16, refreshHz: 60 } },
			);
			stopDrawing();
			expect(context.quality.preset).toBe('medium');
			expect(updates.some((update) => update.choice === 'medium')).toBe(true);
			expect(updates.at(-1)?.checked).toBe(true);
			expect(updates.at(-1)?.check).toBeUndefined();
		},
		scaledBudget(10_000),
	);

	it(
		'measures against the full rate before play, where the loading screen can hold the display slow',
		async () => {
			// The display runs at 30 Hz behind the loading screen, as both the frames that draw nothing
			// and the page read it.
			const { updates, stopDrawing } = await start(() => ({}), undefined, {
				quality: FIRST_RUN,
				drawing: { presentedMs: 33, completedMs: 10, emptyHz: 30, pageHz: 30 },
			});
			stopDrawing();
			expect(updates.at(-1)?.checked).toBe(true);
			const check = updates.at(-1)?.check;
			expect(check?.targetFps).toBe(60);
			expect(check?.rounds.length).toBeGreaterThan(0);
		},
		scaledBudget(10_000),
	);

	it(
		"takes the page's display reading in a call during play, and starts the governor at its target",
		async () => {
			/** The target of a calibration that the game calls during play, then the governor's. */
			const called = async (drawing: FakeDrawing) => {
				const { runner, control, context, updates, metrics, stopDrawing } = await start(
					() => ({}),
					{ calibrateOnCall: true },
					{ quality: FIRST_RUN, drawing },
				);
				try {
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					let frames = 0;
					await play(runner, control, () => ++frames > 10);
					let ended = false;
					void context.quality.calibrate().then(() => {
						ended = true;
					});
					await play(runner, control, () => ended);
					const loop = (runner as unknown as { governorLoop: { targetHz: Float64Array } })
						.governorLoop;
					return [updates.at(-1)?.check?.targetFps, loop.targetHz[0]];
				} finally {
					stopDrawing();
				}
			};
			// The GPU holds the meter's callbacks to 30 a second, and the page reads the display's 60.
			expect(await called({ presentedMs: 33, completedMs: 33, refreshHz: 30, pageHz: 60 })).toEqual(
				[60, 60],
			);
			// A display that saves power at 30 Hz, where the GPU keeps up with it but not with 60.
			expect(await called({ presentedMs: 33, completedMs: 20, refreshHz: 30, pageHz: 30 })).toEqual(
				[30, 30],
			);
		},
		scaledBudget(20_000),
	);

	it(
		'measures against the full rate in a calibration that starts once named work ends, as behind a loading screen',
		async () => {
			let grown = () => {};
			const growth = new Promise<void>((resolve) => {
				grown = resolve;
			});
			// The display runs at 30 Hz, as the page reads it, and the GPU keeps up with 30 but not 60.
			const { runner, control, updates, metrics, stopDrawing } = await start(
				({ engine }) => {
					engine.settleAfter(growth);
					return {};
				},
				undefined,
				{
					quality: FIRST_RUN,
					drawing: { presentedMs: 33, completedMs: 20, refreshHz: 30, pageHz: 30 },
				},
			);
			try {
				new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
				let frames = 0;
				await play(runner, control, () => ++frames > 10);
				grown();
				await play(runner, control, () => updates.some((update) => update.checked));
				expect(updates.find((update) => update.checked)?.check?.targetFps).toBe(60);
			} finally {
				stopDrawing();
			}
		},
		scaledBudget(20_000),
	);

	it(
		"counts a round's CPU work across the threads that run the sketch's step and the draw",
		async () => {
			/** The first round's CPU work, where the sketch's step takes 12 ms and the draw 12 ms. */
			const cpuMs = async (threads: SketchCore['threads']) => {
				const { runner, control, context, updates, metrics, stopDrawing } = await start(
					() => ({
						onUpdate: () => {
							const until = performance.now() + 12;
							while (performance.now() < until);
						},
					}),
					{ calibrateOnCall: true },
					{
						quality: FIRST_RUN,
						drawing: { presentedMs: 16, completedMs: 16, drawMs: 12 },
						threads,
					},
				);
				try {
					new FrameRecorder(metrics, Role.Render).markFirstFrameDone();
					let ended = false;
					void context.quality.calibrate().then(() => {
						ended = true;
					});
					await play(runner, control, () => ended);
					return updates.at(-1)?.check?.rounds[0]?.cpuMs ?? 0;
				} finally {
					stopDrawing();
				}
			};
			// One thread runs both, so their times add up.
			expect(await cpuMs([['sketch-worker', [Role.Sketch, Role.Render]]])).toBeGreaterThan(23);
			// Each runs on its own thread, so the larger counts. A busy machine adds a few milliseconds.
			expect(
				await cpuMs([
					['sketch-worker', [Role.Sketch]],
					['render-worker', [Role.Render]],
				]),
			).toBeLessThan(20);
		},
		scaledBudget(30_000),
	);

	it('calibrates nothing when the page checks no first run', async () => {
		const { context, updates, stopDrawing } = await start(
			() => ({}),
			{ calibrateOnCall: true },
			{ quality: MEDIUM, drawing: { presentedMs: 16, completedMs: 16 } },
		);
		stopDrawing();
		await context.quality.calibrate();
		expect(updates.some((update) => update.checked)).toBe(false);
	});
});

describe('the held frames that draw', () => {
	/** Each update's time and whether its frame draws, then the flag after the hold. */
	const drawnFrames = async (answers?: GlueAnswers) => {
		const lines: string[] = [];
		let time: SketchContext['time'] | undefined;
		await start(
			(context) => {
				time = context.time;
				return {
					onUpdate: () => lines.push(`${context.time.now.toFixed(3)} ${context.time.drawn}`),
				};
			},
			undefined,
			{ holdSeconds: 0.05, answers },
		);
		return { lines, after: time?.drawn };
	};

	it('marks only the frame at the held time as drawn', async () => {
		const { lines, after } = await drawnFrames();
		expect(lines).toEqual(['0.000 false', '0.017 false', '0.033 false', '0.050 true']);
		expect(after).toBe(true);
	});

	it('marks the frame before it drawn when the held frame reads the motion since it', async () => {
		const { lines } = await drawnFrames({ holdsFrameBefore: () => 1 });
		expect(lines).toEqual(['0.000 false', '0.017 false', '0.033 true', '0.050 true']);
	});

	it('draws two frames, and no settle frame, when a pass reads the frame before and another the motion', async () => {
		// The thread that draws keeps two frames' lists, and the first drawn frame's list makes every
		// GPU object, so a third frame would lose them.
		const { control } = await start(() => ({}), undefined, {
			holdSeconds: 0.05,
			readsLastFrame: () => 1,
			answers: { holdsFrameBefore: () => 1 },
		});
		const slot = (at: number) => Atomics.load(control.slots, at);
		expect(slot(Slot.HeldFrame)).toBe(4);
		expect([slot(Slot.HeldFrom), slot(Slot.FramesPublished)]).toEqual([3, 4]);
	});

	it.each([
		['a task in every frame', false],
		['one task at a time', true],
	])(
		'gives both frames that show the motion the answers of the frame before, with %s',
		async (_, single) => {
			// One task still waits after the last step. Both drawn frames read the answer to the frame
			// before them, so the motion between them is one step, as in a live page.
			const queueing = (seen: string[]) => (context: SketchContext) => {
				let answered = 0;
				let queued = 0;
				return {
					onUpdate: () => {
						const { frame, drawn } = context.time;
						seen.push(`${frame} ${drawn} ${answered}`);
						if (single && queued !== answered) return;
						queued = frame;
						taskStarted();
						setTimeout(() => {
							answered = frame;
							taskEnded();
						}, 0);
					},
				};
			};
			const motion = { answers: { holdsFrameBefore: () => 1 } };
			const drawnOf = ({ control: { slots } }: { control: { slots: Int32Array } }) => [
				Atomics.load(slots, Slot.HeldFrom),
				Atomics.load(slots, Slot.FramesPublished),
			];
			const held: string[] = [];
			const hold = await start(queueing(held), undefined, { holdSeconds: 0.1, ...motion });
			expect(held.slice(0, 4)).toEqual(['1 false 0', '2 false 0', '3 false 0', '4 false 0']);
			expect(held.slice(5)).toEqual(['6 true 5', '7 true 6']);
			expect(drawnOf(hold)).toEqual([6, 7]);

			const session = await start(() => ({}), undefined, { record: true });
			for (const at of [0, 16, 32, 48, 64, 80, 96]) session.runner.step(at);
			const replay = decodeRecording((await session.runner.saveRecording()) as Uint8Array);
			const replayed: string[] = [];
			const run = await start(queueing(replayed), undefined, { replay, ...motion });
			expect(replayed).toEqual(held);
			expect(drawnOf(run)).toEqual([6, 7]);
		},
	);

	it('runs no update in the settle frame after the held one, so the held update is the one drawn', async () => {
		// The thread that draws draws a settle frame when a pass reads the frame before, but the
		// sketch's code stays out of it, so the air and every other drawn-frame cost run once.
		const { lines, after } = await drawnFrames({ readsLastFrame: () => 1 });
		expect(lines).toEqual(['0.000 false', '0.017 false', '0.033 false', '0.050 true']);
		expect(after).toBe(true);
	});
});

describe('hold mode with a timed script', () => {
	/** A hold of `seconds` that performs `steps`, with a group named Car in the scene. */
	const holdOf = (
		steps: HoldScript['steps'],
		seconds = 0.5,
		keyCodes: readonly string[] = [],
		log: (context: SketchContext, seconds: number) => object = () => ({}),
	) =>
		start(
			(context) => {
				context.scene.createGroup({ name: 'Car' });
				return log(context, seconds);
			},
			undefined,
			{ holdSeconds: seconds, holdScript: { steps }, keyCodes },
		);

	it('reports the held frame when a pass makes it draw one more', async () => {
		// A pass that reads the frame before makes the hold record a settle frame after the held
		// one. The page reports the frame that the session's steps reached, not that settle frame,
		// and the settle frame runs none of the sketch's code.
		let updates = 0;
		const { control } = await start(() => ({ onUpdate: () => updates++ }), undefined, {
			holdSeconds: 0.5,
			readsLastFrame: () => 1,
		});
		expect(updates).toBe(31);
		expect(Atomics.load(control.slots, Slot.HeldFrame)).toBe(31);
		expect(Atomics.load(control.slots, Slot.FramesPublished)).toBe(32);
	});

	it('draws the held frame debug lines in the settle frame too', async () => {
		// The update draws its debug lines again in each frame, and the settle frame runs no update,
		// so it draws the held frame's lines: the settle frame is the one that the page captures.
		const { calls } = await start(
			(context) => ({
				onUpdate: () => {
					context.debug.line([0, 0, 0], [1, 0, 0]);
					context.debug.box([0, 0, 0], [1, 1, 1]);
				},
			}),
			undefined,
			{ holdSeconds: 0.5, readsLastFrame: () => 1 },
		);
		const handed = calls.filter(([name]) => name === 'drawDebugLines').map(([, points]) => points);
		expect(handed.length).toBe(32);
		expect(handed.slice(-2)).toEqual([26, 26]);
	});

	it('writes a property before the frame at its time, and dumps it after', async () => {
		const { runner } = await holdOf([
			{ at: 0, verb: 'set', target: 'Car', path: 'position', value: [1, 2, 3] },
			{ at: 0.25, verb: 'set', target: 'Car', path: 'visible', value: [0] },
			{ at: 0.25, verb: 'dump', target: 'Car', path: 'position' },
			{ at: 0.5, verb: 'dump', target: 'Car' },
		]);
		const result = runner.holdScriptResult;
		expect(result?.problems).toEqual([]);
		expect(result?.dumps[0]).toEqual({
			at: 0.25,
			target: 'Car',
			path: 'position',
			value: [1, 2, 3],
		});
		expect(result?.dumps[1]).toMatchObject({
			at: 0.5,
			target: 'Car',
			value: { name: 'Car', kind: 'object', position: [1, 2, 3], visible: false },
		});
	});

	it('gives a key pressed at its time to the frames that follow, and releases it', async () => {
		/** The key's state at each frame from a third of a second to a half. */
		const states: boolean[] = [];
		const { runner } = await holdOf(
			[
				{ at: 0, verb: 'key', code: 'KeyW', down: true },
				{ at: 0.4, verb: 'key', code: 'KeyW', down: false },
			],
			0.5,
			['KeyW'],
			({ input, time }) => ({
				onUpdate: () => {
					if (time.now > 0.3 && time.now < 0.5) states.push(input.isDown('KeyW'));
				},
			}),
		);
		expect(runner.holdScriptResult?.problems).toEqual([]);
		expect(states.length).toBeGreaterThan(3);
		expect(states.slice(0, -2)).toContain(true);
		expect(states.slice(-1)).toEqual([false]);
	});

	it('moves and presses the pointer, which the frames read as the mouse', async () => {
		/** The pointer's position and main button in the frame at a half second. */
		let seen: [number, number, number] = [0, 0, 0];
		const { runner } = await holdOf(
			[
				{ at: 0, verb: 'pointer', action: 'move', x: 100, y: 50 },
				// A press without a place keeps the pointer where it is.
				{ at: 0.2, verb: 'pointer', action: 'down' },
			],
			0.5,
			[],
			({ input, time }) => ({
				onUpdate: () => {
					if (time.now === 0.5) seen = [input.pointer.x, input.pointer.y, input.pointer.buttons];
				},
			}),
		);
		expect(runner.holdScriptResult?.problems).toEqual([]);
		expect(seen).toEqual([100, 50, 1]);
	});

	it('says why a target is not in the scene, and names those that are close', async () => {
		const { runner } = await holdOf([
			{ at: 0.1, verb: 'set', target: 'Cr', path: 'position', value: [0, 0, 0] },
		]);
		expect(runner.holdScriptResult?.problems).toEqual([
			{
				at: 0.1,
				step: 'set "Cr".position',
				error: 'the scene has no object named "Cr". Names that are close: "Car".',
			},
		]);
	});

	it('says why a property is not one that the object takes', async () => {
		const { runner } = await holdOf([
			{ at: 0, verb: 'set', target: 'Car', path: 'speed', value: [1] },
		]);
		const problem = runner.holdScriptResult?.problems[0];
		expect(problem?.step).toBe('set "Car".speed');
		expect(problem?.error).toContain('set() got "speed" on "Car"');
		expect(problem?.error).toContain('position');
	});

	it('says why a key is not one that the engine reads, and goes on', async () => {
		const { runner } = await holdOf([
			{ at: 0, verb: 'key', code: 'KeyZ', down: true },
			{ at: 0.5, verb: 'dump', target: 'Car', path: 'position' },
		]);
		expect(runner.holdScriptResult?.problems).toEqual([
			{
				at: 0,
				step: 'key KeyZ down',
				error:
					'the engine reads no key named "KeyZ". Name a key by its code on a standard keyboard, such as KeyA, Space or ArrowLeft.',
			},
		]);
		expect(runner.holdScriptResult?.dumps).toHaveLength(1);
	});
});

describe('recording a session and replaying it', () => {
	/** The key that the session presses, as the harness numbers it. */
	const KEYS = ['KeyW'];

	/** What a frame showed the sketch: its time, its step and whether the key was down. */
	const seenLine = (now: number, dt: number, down: boolean) =>
		`${now.toFixed(6)} ${dt.toFixed(6)} ${down ? 1 : 0}`;

	/** A sketch that logs what each frame gave it: its time, its step and the key that drove it. */
	const logging = (lines: string[]) => (context: SketchContext) => {
		const { input, time } = context;
		return {
			onUpdate(dt: number) {
				lines.push(seenLine(time.now, dt, input.isDown('KeyW')));
			},
		};
	};

	it('records each frame’s step and the input it read, and replays them to the same states', async () => {
		/** What the live session's frames gave the sketch. */
		const live: string[] = [];
		const session = await start(logging(live), undefined, { keyCodes: KEYS, record: true });
		session.runner.step(0);
		// A key press lands before the second frame, then a long frame, then a release.
		writeInputEvent(session.control, EVENT_KEY_DOWN, 0, 0, 0, 0, 0, 0, 0);
		session.runner.step(1000 / 60);
		session.runner.step(1000 / 60 + 200);
		writeInputEvent(session.control, EVENT_KEY_UP, 0, 0, 0, 0, 0, 0, 0);
		session.runner.step(1000 / 60 + 216);
		session.runner.step(1000 / 60 + 232);

		const bytes = await session.runner.saveRecording();
		expect(bytes).toBeDefined();
		const program = decodeRecording(bytes as Uint8Array);
		expect(program.fixedRate).toBe(60);
		expect(program.steps.length).toBe(5);

		/** What the replay's frames gave the sketch. */
		const replayed: string[] = [];
		const replay = await start(logging(replayed), undefined, { keyCodes: KEYS, replay: program });
		expect(replayed).toEqual(live);
		expect(replay.runner.replayOutcome).toEqual({
			frames: 5,
			seconds: program.steps.reduce((sum, step) => sum + step, 0),
			sketch: 'http://localhost/sketch.ts',
			stopped: false,
		});
		// A pass that reads the frame before makes the replay record a settle frame after its last
		// one. The session's frames stay five, and the settle frame runs none of the sketch's code.
		const settling: string[] = [];
		const settled = await start(logging(settling), undefined, {
			keyCodes: KEYS,
			replay: program,
			readsLastFrame: () => 1,
		});
		expect(settling).toEqual(live);
		expect(settled.runner.replayOutcome?.frames).toBe(5);
		expect(Atomics.load(settled.control.slots, Slot.HeldFrame)).toBe(5);
		expect(Atomics.load(settled.control.slots, Slot.FramesPublished)).toBe(6);
	});

	it("keeps the page's start data, and a replay gives the setup the recorded data, not the page's", async () => {
		const seen: unknown[] = [];
		const reading = (context: SketchContext) => {
			seen.push(context.data);
			return {};
		};
		const session = await start(reading, undefined, { record: true, data: '{"stop":"city"}' });
		session.runner.step(0);
		const program = decodeRecording((await session.runner.saveRecording()) as Uint8Array);
		expect(program.data).toBe('{"stop":"city"}');
		await start(reading, undefined, { replay: program, data: '{"stop":"park"}' });
		await start(reading, undefined, { replay: { ...program, data: undefined }, data: '"park"' });
		expect(seen).toEqual([{ stop: 'city' }, { stop: 'city' }, undefined]);
	});

	it('runs no recording when the page does not record, and no replay when it gives none', async () => {
		const lines: string[] = [];
		const session = await start(logging(lines), undefined, { keyCodes: KEYS });
		session.runner.step(0);
		expect(await session.runner.saveRecording()).toBeUndefined();
		expect(session.runner.replayOutcome).toBeUndefined();
	});

	it('refuses a recording of a sketch with another fixed rate, naming both rates', async () => {
		const program = {
			seed: 1,
			fixedRate: 30,
			sketch: 'http://localhost/sketch.ts',
			stopped: false,
			steps: new Float64Array([0]),
			starts: new Uint32Array([0]),
			counts: new Uint32Array([0]),
			events: new Float64Array(0),
			keyNames: [],
			stride: 7,
		} satisfies ReplayProgram;
		await expect(
			start(logging([]), undefined, { keyCodes: KEYS, replay: program }),
		).rejects.toThrow('the recording runs 30 fixed steps a second, and this sketch runs 60');
	});

	it('refuses a recording that names a key that this engine does not have', async () => {
		const program = {
			seed: 1,
			fixedRate: 60,
			sketch: 'http://localhost/sketch.ts',
			stopped: false,
			steps: new Float64Array([0]),
			starts: new Uint32Array([0]),
			counts: new Uint32Array([1]),
			events: new Float64Array([EVENT_KEY_DOWN, 0, 0, 0, 0, 0, 0]),
			keyNames: ['KeyZ'],
			stride: 7,
		} satisfies ReplayProgram;
		await expect(
			start(logging([]), undefined, { keyCodes: KEYS, replay: program }),
		).rejects.toThrow('the recording used the key "KeyZ"');
	});
});

describe('a runner on a page that writes no input', () => {
	/** A control block whose page started the engine with `input: false`, as a development build writes it. */
	const inputOff = () => {
		const control = controlViews(createControlBuffer(false));
		control.slots[Slot.InputOff] = 1;
		return control;
	};
	/** The controls' notes among the console's warnings. */
	const controlsNotes = (warn: { mock: { calls: unknown[][] } }) =>
		warn.mock.calls.filter(([note]) => note === INPUT_OFF_NOTES.controls).length;

	it('names the controls that its own sketch loads, in its setup or later, and none from before', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// A worker that ran an earlier sketch, or another engine on the thread, loaded the controls
			// before this runner: that load is not this sketch's.
			checkAddonVersion('@null3d/controls', VERSION);
			const { runner } = await start(
				() => {
					checkAddonVersion('@null3d/controls', VERSION);
					return {};
				},
				undefined,
				{ control: inputOff() },
			);
			expect(controlsNotes(warn)).toBe(1);
			runner.dispose();
			const late = await start(() => ({}), undefined, { control: inputOff() });
			expect(controlsNotes(warn)).toBe(1);
			// A load from a callback after the setup.
			checkAddonVersion('@null3d/controls', VERSION);
			expect(controlsNotes(warn)).toBe(2);
			late.runner.dispose();
		} finally {
			warn.mockRestore();
		}
	});

	it('stops hearing add-ons when its setup fails at any step, and when it is disposed', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			let failed = '';
			try {
				await start(
					() => {
						throw new Error('the setup failed on purpose');
					},
					undefined,
					{ control: inputOff() },
				);
			} catch (error) {
				failed = messageOf(error);
			}
			expect(failed).toContain('the setup failed on purpose');
			// A setup refused before the sketch's own setup runs, here for a rate of fixed steps that
			// is no rate, stops the hearing too.
			let refused = '';
			try {
				await start(() => ({}), { fixedRate: 0 }, { control: inputOff() });
			} catch (error) {
				refused = messageOf(error);
			}
			expect(refused).toContain('E1214');
			checkAddonVersion('@null3d/controls', VERSION);
			const { runner } = await start(() => ({}), undefined, { control: inputOff() });
			runner.dispose();
			checkAddonVersion('@null3d/controls', VERSION);
			expect(controlsNotes(warn)).toBe(0);
		} finally {
			warn.mockRestore();
		}
	});

	it('hears no add-on on a page that writes input', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const { runner } = await start(() => {
				checkAddonVersion('@null3d/controls', VERSION);
				return {};
			});
			expect(controlsNotes(warn)).toBe(0);
			runner.dispose();
		} finally {
			warn.mockRestore();
		}
	});

	it('hears add-ons through the hearing that its thread gives it, from before it existed', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// The page's thread gives the controls that the sketch's module loaded before the runner
			// existed, then each later load.
			let stopped = 0;
			const { runner } = await start(() => ({}), undefined, {
				control: inputOff(),
				hearAddons: (heard) => {
					heard('@null3d/physics');
					heard('@null3d/controls');
					const stop = onAddonChecked(heard);
					return () => {
						stopped++;
						stop();
					};
				},
			});
			expect(controlsNotes(warn)).toBe(1);
			// Said once, when the sketch loads them again later.
			checkAddonVersion('@null3d/controls', VERSION);
			expect(controlsNotes(warn)).toBe(1);
			runner.dispose();
			expect(stopped).toBe(1);
			// A runner on a page that writes input asks for no hearing.
			let asked = 0;
			const writing = await start(() => ({}), undefined, {
				hearAddons: () => {
					asked++;
					return () => {};
				},
			});
			writing.runner.dispose();
			expect(asked).toBe(0);
		} finally {
			warn.mockRestore();
		}
	});
});

/**
 * A job task host with the given number of job worker ports, as the thread's start gives one. The
 * ports carry no messages: a start only reads and writes the reservation flag.
 */
function fakeJobHost(ports = 2): JobTaskHost {
	return {
		ports: Array.from({ length: ports }, () => ({}) as MessagePort),
		reserveFrameWorker: true,
		call: () => {},
		want: () => ports,
	};
}

describe("SketchRunner and a software start's worker reservation", () => {
	const WORKERS = 2;
	/** The workers that take tasks under the host's current flag, out of two job workers. */
	const takers = () => taskTakers(undefined, WORKERS, jobTasks()?.reserveFrameWorker);

	it('lets every job worker take the setup loads of a software renderer, then reserves the first', async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			let during: boolean | undefined;
			let taking: number[] = [];
			await start(
				() => {
					during = jobTasks()?.reserveFrameWorker;
					taking = takers();
					return {};
				},
				undefined,
				{ device: { softwareRenderer: true } },
			);
			expect(during).toBe(false);
			expect(taking).toEqual([0, 1]);
			expect(jobTasks()?.reserveFrameWorker).toBe(true);
			expect(takers()).toEqual([1]);
		} finally {
			clearJobTasks(host);
		}
	});

	it('keeps the first job worker reserved on a real GPU', async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			let during: boolean | undefined;
			await start(() => {
				during = jobTasks()?.reserveFrameWorker;
				return {};
			});
			expect(during).toBe(true);
			expect(jobTasks()?.reserveFrameWorker).toBe(true);
		} finally {
			clearJobTasks(host);
		}
	});

	it('keeps the first job worker reserved for a check before play', async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			let during: boolean | undefined;
			const { stopDrawing } = await start(
				() => {
					during = jobTasks()?.reserveFrameWorker;
					return {};
				},
				undefined,
				{
					device: { softwareRenderer: true },
					quality: { ...MEDIUM, calibrateTo: 'medium' },
					drawing: { presentedMs: 16, completedMs: 16 },
				},
			);
			stopDrawing();
			expect(during).toBe(true);
			expect(jobTasks()?.reserveFrameWorker).toBe(true);
		} finally {
			clearJobTasks(host);
		}
	});

	it('keeps the first job worker reserved in hold mode', async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			let during: boolean | undefined;
			await start(
				() => {
					during = jobTasks()?.reserveFrameWorker;
					return {};
				},
				undefined,
				{ device: { softwareRenderer: true }, holdSeconds: 0 },
			);
			expect(during).toBe(true);
			expect(jobTasks()?.reserveFrameWorker).toBe(true);
		} finally {
			clearJobTasks(host);
		}
	});

	it('reserves the first job worker again when the setup throws', async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			await expect(
				start(
					() => {
						throw new Error('the setup failed');
					},
					undefined,
					{ device: { softwareRenderer: true } },
				),
			).rejects.toThrow('the setup failed');
			expect(jobTasks()?.reserveFrameWorker).toBe(true);
		} finally {
			clearJobTasks(host);
		}
	});

	it("lets every job worker take a swap's setup loads of a software renderer, then reserves the first", async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			const running = await start(() => ({}), undefined, {
				device: { softwareRenderer: true },
				drawing: { presentedMs: 16, completedMs: 16 },
			});
			try {
				const played = running.runner.step(0);
				Atomics.store(running.control.slots, Slot.FramesPublished, played);
				let during: boolean | undefined;
				await running.runner.swap(
					defineSketch(() => {
						during = jobTasks()?.reserveFrameWorker;
						return {};
					}),
					'http://localhost/swapped.ts',
					undefined,
					{ stage: () => {} },
				);
				expect(during).toBe(false);
				expect(jobTasks()?.reserveFrameWorker).toBe(true);
			} finally {
				running.stopDrawing();
			}
		} finally {
			clearJobTasks(host);
		}
	});

	it("reserves the first job worker again when a swap's setup throws", async () => {
		const host = fakeJobHost();
		setJobTasks(host);
		try {
			const running = await start(() => ({}), undefined, {
				device: { softwareRenderer: true },
				drawing: { presentedMs: 16, completedMs: 16 },
			});
			try {
				const played = running.runner.step(0);
				Atomics.store(running.control.slots, Slot.FramesPublished, played);
				await expect(
					running.runner.swap(
						defineSketch(() => {
							throw new Error('the swap setup failed');
						}),
						'http://localhost/swapped.ts',
						undefined,
						{ stage: () => {} },
					),
				).rejects.toThrow('the swap setup failed');
				expect(jobTasks()?.reserveFrameWorker).toBe(true);
			} finally {
				running.stopDrawing();
			}
		} finally {
			clearJobTasks(host);
		}
	});
});

describe('SketchRunner.swap() and the state that the old scene leaves', () => {
	/** Starts a runner with `options`, swaps its sketch for one with `next`, and stops the frames. */
	async function swapped(
		options: SketchOptions | undefined,
		next: SketchOptions | undefined,
		more: Parameters<typeof start>[2],
		before: (running: Awaited<ReturnType<typeof start>>) => void | Promise<void>,
	) {
		const running = await start(() => ({}), options, {
			...more,
			drawing: { presentedMs: 16, completedMs: 16 },
		});
		try {
			await before(running);
			let context: SketchContext | undefined;
			await running.runner.swap(
				defineSketch((ctx) => {
					context = ctx;
					return {};
				}, next),
				'http://localhost/swapped.ts',
				undefined,
				{ stage: () => {} },
			);
			return { ...running, context: context as SketchContext };
		} finally {
			running.stopDrawing();
		}
	}

	it('grows the job workers of a scene whose old scene paused the growth late in its play', async () => {
		const jobs = { most: 6, handedMs: 0.1, asked: [] as number[], timing: [] as boolean[] };
		const { runner } = await swapped(undefined, undefined, { jobs }, ({ runner, control }) => {
			// A minute of play whose windows hold too little work leave a pause that ends after it.
			for (let frame = 0; frame < 60 * 60; frame++)
				Atomics.store(control.slots, Slot.FramesPublished, runner.step(frame * 16));
		});
		expect(jobs.asked).toEqual([]);
		jobs.handedMs = 5;
		// The first frame's work starts the timing, and a window is 30 frames.
		for (let frame = 0; frame < 40; frame++) runner.step(frame * 16);
		expect(jobs.asked).toEqual([2]);
	});

	it('keeps derived data in the store that the new sketch names', async () => {
		const puts: string[] = [];
		const store = (name: string): CacheStore => ({
			namespace: (producer, version) => ({
				name: producer,
				version,
				get: async () => undefined,
				put: async () => {
					puts.push(name);
				},
			}),
			clear: async () => {},
		});
		const { context } = await swapped(
			{ cache: store('old') },
			{ cache: store('new') },
			{},
			({ context }) => context.assets.cache('terrain', 1).put('tile', new Uint8Array(1)),
		);
		await context.assets.cache('terrain', 1).put('tile', new Uint8Array(1));
		expect(puts).toEqual(['old', 'new']);
	});
});
