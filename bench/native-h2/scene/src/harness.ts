// The H2 scene benchmark: the engine's real per-frame TypeScript pipeline (SketchRunner.step over
// the real Scene setters, command ring, property stepping and publishing) with a JavaScript stand-in
// for the Rust core. Three modes separate the TypeScript cost from a JavaScript surrogate of the
// core loops and from an integrated draw-list replay. Every figure is TypeScript plus stub, never a
// native-core figure.

import type { EngineCapabilities } from '../../../../packages/engine/src/page/engine';
import type { CoreDevice } from '../../../../packages/engine/src/page/limits';
import { presetSettings } from '../../../../packages/engine/src/quality/presets';
import { FrameReplay } from '../../../../packages/engine/src/render/scene-renderer';
import {
	controlViews,
	createControlBuffer,
	Slot,
} from '../../../../packages/engine/src/shared/control';
import {
	createMetricsBuffer,
	MetricsReader,
	PHASE_NAMES,
	Role,
} from '../../../../packages/engine/src/shared/metrics';
import { type Percentiles, percentiles } from '../../../../packages/engine/src/shared/stats';
import type { SketchCallbacks } from '../../../../packages/engine/src/sketch/define-sketch';
import type { QualityStart } from '../../../../packages/engine/src/sketch/quality';
import { SketchRunner } from '../../../../packages/engine/src/sketch/runner';
import { FRAME_BASE64, WORKLOAD } from '../../replay/src/workload.generated';
import { MockReplayBackend } from './mock-replay';
import { StubCore, type StubMode } from './stub-core';
import { buildWorkload, checksum, makeUpdate, type Workload } from './workload';

/** The bundle's version, which a host records beside its figures. */
export const VERSION = '1';

/** The honest label every result carries. */
export const FIGURE_LABEL =
	'TypeScript pipeline plus a JavaScript core stub; this is not a Rust-core figure.';

/** The GPU device the benchmark's runner is built with, as the runner tests build theirs. */
const DEVICE: CoreDevice = {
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
	sceneColor: 0x11,
	antialias: 2,
	effectsSceneColor: 0x11,
	effectsAntialias: 2,
	occlusionTargets: true,
	motionTargets: [true, true],
	transparent: false,
	shaderBits: 0,
	cellCulling: true,
	joinEffects: true,
	depthPrepass: false,
	prepassColor: 0,
	skinning: 1,
	indexInstances: false,
	shadowDepthBits: 16,
	largeWorld: false,
	// A small hint makes the stub grow its scene arrays during setup, which exercises the
	// moved-count protocol that a fixed-size shortcut would miss.
	expectedObjects: 16,
	gpuOcclusion: false,
	directDraws: false,
	derivedCache: true,
	occlusionBuffer: 0,
	occlusionCheck: true,
};

/** The GPU path's capabilities, as the runner tests give them. */
const CAPABILITIES: EngineCapabilities = {
	tier: 'webgl2',
	threaded: false,
	features: ['WEBGL_multi_draw'],
	limits: {},
	hdr: true,
	halfPrecision: false,
	maxInstances: 2_097_152,
	maxCanvasSize: 4096,
	depth: 'reversed',
	directDraws: false,
	drawPath: 'webgl2',
};

/** The quality the benchmark runs: Medium, with no preset check. */
const QUALITY: QualityStart = {
	preset: 'medium',
	settings: presetSettings('medium'),
	options: {},
	highest: 'ultra',
};

/** The canvas the benchmark draws, in device pixels, with one device pixel per CSS pixel. */
const CANVAS = { width: 1280, height: 720 } as const;

/** The step between frames that the clock receives, in milliseconds. */
const FRAME_MS = 1000 / 60;

/** What a run may change. */
export interface RunOptions {
	/** Measured frames per repeat. */
	frames?: number;
	/** Warm-up frames before each repeat's measurement. */
	warmup?: number;
	/** Independent runs of each mode. */
	repeats?: number;
	/** Objects that move every frame. */
	n?: number;
	/** Rows in the instance batch. */
	m?: number;
	/** The modes to run. */
	modes?: StubMode[];
	/** Run the N sweep and the command-record measurement. */
	detail?: boolean;
	/** The name the host reports for its JavaScript engine. */
	runtime?: string;
}

/** The raw per-frame samples of one repeat. */
interface Samples {
	/** Each phase that ran, by name, in frame order. */
	phases: Record<string, number[]>;
	busy: number[];
	wall: number[];
	replay?: number[];
}

/** One repeat's summary. */
interface RepeatResult {
	samples: Samples;
	checksum: number;
	recordsPerFrame: number;
	sceneMoves: number;
}

/** One mode's result over its repeats. */
export interface ModeResult {
	mode: StubMode;
	label: string;
	repeats: number;
	frames: number;
	warmup: number;
	n: number;
	m: number;
	/** Each phase's percentiles over the stated frames. */
	phases: Record<string, Percentiles>;
	/** The sketch frame's own busy time, as the engine records it. */
	busy: Percentiles;
	/** The wall time around each `SketchRunner.step` call, for an outside check. */
	wall: Percentiles;
	/** The replay of each published list, in the integrated mode. */
	replay?: Percentiles;
	/** Phases that no drawing thread ran, so the result cannot report them. */
	unmeasuredPhases: string[];
	/** The checksum of the scene state after each repeat, and whether they agree. */
	checksums: number[];
	deterministic: boolean;
	/** Calls into the stub per measured frame. */
	crossingsPerFrame: number;
	/** Command records applied per measured frame. */
	recordsPerFrame: number;
	/** Scene-array moves during the run, from the memory protocol. */
	sceneMoves: number;
	/** The stub ledger, taken from the last repeat's measured frames. */
	ledger: ReturnType<StubCore['ledger']>;
	/** Per-repeat medians, for a reader that wants the spread. */
	perRepeat: {
		phases: Record<string, Percentiles>;
		busy: Percentiles;
		wall: Percentiles;
		checksum: number;
		replay?: Percentiles;
	}[];
}

/** The whole benchmark's result. */
export interface RunResult {
	version: string;
	measuredAt: string;
	runtime: string;
	label: string;
	modes: Record<string, ModeResult>;
	sweep: Record<
		string,
		{
			n: number;
			update: Percentiles;
			busy: Percentiles;
			wall: Percentiles;
			crossingsPerFrame: number;
		}[]
	>;
	perObjectSlope?: Record<string, { nanosecondsPerObject: number; interceptNanoseconds: number }>;
	crossingEstimate?: {
		nanosecondsPerCrossing: number;
		source: string;
		byMode: Record<string, { crossingsPerFrame: number; estimatedMs: number; shareOfBusy: number }>;
	};
	commandCost?: {
		updateNsPerRecord: number;
		commandsNsPerRecord: number;
		totalNsPerRecord: number;
		recordsPerFrame: number;
	};
	capturedList: { source: string; words: number; commands: number; copied: boolean };
	ledgerNote: string;
	limitations: readonly string[];
}

function defaultRuntime(): string {
	return 'javascript';
}

/** Decodes base64 text without assuming a host decoder. */
function decodeBase64(text: string): Uint8Array {
	const atobFn = (globalThis as { atob?: (value: string) => string }).atob;
	if (typeof atobFn === 'function') {
		const binary = atobFn(text);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	}
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
	const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
	let at = 0;
	for (let i = 0; i < clean.length; i += 4) {
		const a = alphabet.indexOf(clean[i] as string);
		const b = alphabet.indexOf(clean[i + 1] as string);
		const c = alphabet.indexOf(clean[i + 2] as string);
		const d = alphabet.indexOf(clean[i + 3] as string);
		bytes[at++] = (a << 2) | (b >> 4);
		if (c >= 0) bytes[at++] = ((b & 15) << 4) | (c >> 2);
		if (d >= 0) bytes[at++] = ((c & 3) << 6) | d;
	}
	return bytes.slice(0, at);
}

/** The committed recording that the integrated mode copies, and a walk of its op headers. */
function capturedList(): { words: Uint32Array; commands: number; bytes: Uint8Array } {
	const bytes = decodeBase64(FRAME_BASE64);
	const words = new Uint32Array(bytes.buffer, bytes.byteOffset, WORKLOAD.frameWords);
	let at = 0;
	let commands = 0;
	while (at < words.length) {
		const length = (words[at] as number) >>> 8;
		if (length === 0) break;
		commands++;
		at += length;
	}
	return { words, commands, bytes };
}

/** A control block with the benchmark's canvas. */
function makeControl() {
	const buffer = createControlBuffer(false);
	const control = controlViews(buffer);
	Atomics.store(control.slots, Slot.CanvasWidth, CANVAS.width);
	Atomics.store(control.slots, Slot.CanvasHeight, CANVAS.height);
	control.slotFloats[Slot.CanvasCssWidth] = CANVAS.width;
	control.slotFloats[Slot.CanvasCssHeight] = CANVAS.height;
	control.slotFloats[Slot.PixelRatio] = 1;
	Atomics.store(control.slots, Slot.ResizeSerial, 1);
	return { buffer, control };
}

/** Constructs the real runner over the stub core. */
function makeRunner(
	stub: StubCore,
	metrics: ArrayBufferLike,
	control: ReturnType<typeof controlViews>,
) {
	return new SketchRunner(() => {}, metrics, {
		glue: stub.glue,
		memory: stub.memory,
		control,
		keyCodes: [],
		jobWorkers: 0,
		device: DEVICE,
		capabilities: CAPABILITIES,
		quality: QUALITY,
		applyQuality: () => {},
		sendImage: () => {},
		sendShader: () => {},
		sendBuilds: () => {},
		sendPreload: () => {},
		onAskBuilds: () => {},
		pageUrl: 'http://localhost/',
		sketchUrl: 'http://localhost/sketch.ts',
		maxTargetFps: 60,
		threads: [['sketch-worker', [Role.Sketch, Role.Render]]],
		showStats: () => {},
		twoStepProbe: false,
		wantJobs: () => 0,
		sendLabelSlot: () => {},
	});
}

/** Runs one mode for one repeat and returns its measurements. */
function runOnce(
	mode: StubMode,
	n: number,
	m: number,
	frames: number,
	warmup: number,
	toggle: boolean,
	captured: Uint32Array,
	toggleRecords = 1,
): RepeatResult & { stub: StubCore; workload: Workload } {
	const stub = new StubCore({
		mode,
		captured: mode === 'ts-faithful-replay' ? captured : undefined,
	});
	const metrics = createMetricsBuffer(false, 0);
	const { buffer: controlBuffer, control } = makeControl();
	const runner = makeRunner(stub, metrics, control);
	const workload = buildWorkload(runner.context, n, m);
	const update = makeUpdate(workload, { toggle, toggleRecords });
	(runner as unknown as { callbacks: SketchCallbacks }).callbacks = { onUpdate: update };
	const replay =
		mode === 'ts-faithful-replay'
			? new FrameReplay(new MockReplayBackend() as never, stub.memory, controlBuffer)
			: undefined;
	let stamp = 0;
	for (let k = 0; k < warmup; k++) {
		stamp += FRAME_MS;
		runner.step(stamp);
	}
	stub.resetCounters();
	const reader = new MetricsReader(metrics);
	const measured: number[] = [];
	const walls: number[] = [];
	const replayTimes: number[] = [];
	for (let k = 0; k < frames; k++) {
		stamp += FRAME_MS;
		const start = now();
		const frame = runner.step(stamp);
		walls.push(now() - start);
		measured.push(frame);
		if (replay !== undefined) {
			const replayStart = now();
			replay.prepare(frame);
			replay.replay(frame);
			replayTimes.push(now() - replayStart);
		}
	}
	// Read the records without turning the costly measurement sampling on: the phase timing is
	// always written, and the warm-up records are filtered out by their frame numbers.
	reader.readWritten();
	return {
		samples: {
			phases: phaseSamples(reader, measured),
			busy: busySamples(reader, measured),
			wall: walls,
			...(replayTimes.length > 0 ? { replay: replayTimes } : {}),
		},
		checksum: checksum(workload, runner.context.scene.views),
		recordsPerFrame: stub.recordsApplied / frames,
		sceneMoves: stub.sceneMoves,
		stub,
		workload,
	};
}

function now(): number {
	const performance = (globalThis as { performance?: { now?: () => number } }).performance;
	return typeof performance?.now === 'function' ? performance.now() : Date.now();
}

/** The records of the measured frames, joined to the frame numbers the runner returned. */
function measuredRecords(reader: MetricsReader, measured: number[]) {
	const ring = reader.records[Role.Sketch];
	if (ring === undefined) return undefined;
	const want = new Set(measured);
	const indexes: number[] = [];
	for (let at = 0; at < ring.frames.length; at++)
		if (want.has(ring.frames[at] as number)) indexes.push(at);
	return { ring, indexes };
}

function phaseSamples(reader: MetricsReader, measured: number[]): Record<string, number[]> {
	const found = measuredRecords(reader, measured);
	if (found === undefined) return {};
	const { ring, indexes } = found;
	const out: Record<string, number[]> = {};
	for (let phase = 0; phase < PHASE_NAMES.length; phase++) {
		const samples: number[] = [];
		for (const at of indexes) samples.push((ring.phases[phase]?.[at] as number) ?? 0);
		const name = PHASE_NAMES[phase] as string;
		// A phase that never ran is absent rather than zero, so a reader cannot take it for free.
		if (samples.some((value) => value > 0)) out[name] = samples;
	}
	return out;
}

function busySamples(reader: MetricsReader, measured: number[]): number[] {
	const found = measuredRecords(reader, measured);
	if (found === undefined) return [];
	return found.indexes.map((at) => found.ring.busy[at] as number);
}

/** Combines a mode's repeats into one result. The percentiles pool every repeat's frames. */
function combine(
	mode: StubMode,
	repeats: (RepeatResult & { stub: StubCore; workload: Workload })[],
	n: number,
	m: number,
	frames: number,
	warmup: number,
): ModeResult {
	const first = repeats[0] as RepeatResult;
	const checksums = repeats.map((repeat) => repeat.checksum);
	const ledger = (repeats[repeats.length - 1] as { stub: StubCore }).stub.ledger();
	const sumCalls = repeats.reduce((sum, repeat) => sum + totalCalls(repeat.stub as StubCore), 0);
	const crossFrames = repeats.length * frames;
	const names = new Set<string>();
	for (const repeat of repeats)
		for (const name of Object.keys(repeat.samples.phases)) names.add(name);
	const phases: Record<string, Percentiles> = {};
	for (const name of names) {
		const pooled: number[] = [];
		for (const repeat of repeats) pooled.push(...(repeat.samples.phases[name] ?? []));
		phases[name] = percentiles(pooled);
	}
	const pooledBusy = repeats.flatMap((repeat) => repeat.samples.busy);
	const pooledWall = repeats.flatMap((repeat) => repeat.samples.wall);
	const pooledReplay = repeats.flatMap((repeat) => repeat.samples.replay ?? []);
	const perRepeat = repeats.map((repeat) => {
		const phasesHere: Record<string, Percentiles> = {};
		for (const [name, samples] of Object.entries(repeat.samples.phases))
			phasesHere[name] = percentiles(samples);
		return {
			phases: phasesHere,
			busy: percentiles(repeat.samples.busy),
			wall: percentiles(repeat.samples.wall),
			checksum: repeat.checksum,
			...(repeat.samples.replay === undefined
				? {}
				: { replay: percentiles(repeat.samples.replay) }),
		};
	});
	return {
		mode,
		label: FIGURE_LABEL,
		repeats: repeats.length,
		frames,
		warmup,
		n,
		m,
		phases,
		busy: percentiles(pooledBusy),
		wall: percentiles(pooledWall),
		...(pooledReplay.length === 0 ? {} : { replay: percentiles(pooledReplay) }),
		unmeasuredPhases: ['upload'],
		checksums,
		deterministic: checksums.every((value) => value === checksums[0]),
		crossingsPerFrame: Math.round((sumCalls / crossFrames) * 100) / 100,
		recordsPerFrame: first.recordsPerFrame,
		sceneMoves: first.sceneMoves,
		ledger,
		perRepeat,
	};
}

/** Runs one mode, warm-up frames, measured frames, several repeats. */
function runMode(
	mode: StubMode,
	n: number,
	m: number,
	frames: number,
	warmup: number,
	repeats: number,
	toggle: boolean,
	captured: Uint32Array,
	toggleRecords = 1,
): ModeResult {
	const results: (RepeatResult & { stub: StubCore; workload: Workload })[] = [];
	for (let repeat = 0; repeat < repeats; repeat++)
		results.push(runOnce(mode, n, m, frames, warmup, toggle, captured, toggleRecords));
	return combine(mode, results, n, m, frames, warmup);
}

/** Runs the benchmark and returns its result object. */
export function runResult(options: RunOptions = {}): RunResult {
	const frames = Math.max(1, Math.floor(options.frames ?? 240));
	const warmup = Math.max(0, Math.floor(options.warmup ?? 60));
	const repeats = Math.max(1, Math.floor(options.repeats ?? 3));
	const n = Math.max(1, Math.floor(options.n ?? 1000));
	const m = Math.max(1, Math.floor(options.m ?? 4096));
	const modes = options.modes ?? ['ts', 'ts-faithful', 'ts-faithful-replay'];
	const detail = options.detail ?? true;
	const captured = capturedList();
	const result: RunResult = {
		version: VERSION,
		measuredAt: new Date().toISOString(),
		runtime: options.runtime ?? defaultRuntime(),
		label: FIGURE_LABEL,
		modes: {},
		sweep: {},
		capturedList: {
			source: 'bench/native-h2/replay/workload.generated.ts (FRAME_BASE64)',
			words: captured.words.length,
			commands: captured.commands,
			copied: modes.includes('ts-faithful-replay'),
		},
		ledgerNote:
			'The ledger names every CoreGlue member the stub implements, every one it answers as a no-op, and every call made during the measured frames.',
		limitations: [
			FIGURE_LABEL,
			'The stub composes transforms, applies commands, copies batch rows and clears dirty bits in JavaScript when the mode says faithful; those figures are a surrogate, not the Rust core.',
			'In the `ts` mode the core compute is absent: the figure is the TypeScript setters, command ring, property stepping, publishing and the memory protocol plus the cost of calling the stub.',
			'The integrated mode copies a captured draw list and walks it with a counter-only backend, not the WebGPU backend; the browser replay benchmark measures that path.',
			'No drawing thread runs, so upload, GPU time and frame pacing are not measured.',
			'Node with V8 stands in for the host JavaScript engine; it is not the iPhone JavaScriptCore.',
		],
	};
	for (const mode of modes)
		result.modes[mode] = runMode(mode, n, m, frames, warmup, repeats, true, captured.words);
	if (detail) {
		const sweepFrames = Math.min(frames, 180);
		const sweepWarmup = Math.min(warmup, 45);
		for (const mode of ['ts', 'ts-faithful'] as StubMode[]) {
			const rows: RunResult['sweep'][string] = [];
			for (const count of [1, 100, 1000, 10_000]) {
				const points: (RepeatResult & { stub: StubCore; workload: Workload })[] = [];
				for (let repeat = 0; repeat < repeats; repeat++)
					points.push(runOnce(mode, count, m, sweepFrames, sweepWarmup, true, captured.words));
				const updateSamples = points.flatMap((point) => point.samples.phases.update ?? []);
				const busy = points.flatMap((point) => point.samples.busy);
				const wall = points.flatMap((point) => point.samples.wall);
				rows.push({
					n: count,
					update: percentiles(updateSamples),
					busy: percentiles(busy),
					wall: percentiles(wall),
					crossingsPerFrame:
						Math.round(
							(points.reduce((sum, point) => sum + totalCalls(point.stub), 0) /
								(points.length * sweepFrames)) *
								100,
						) / 100,
				});
			}
			result.sweep[mode] = rows;
			const firstPoint = rows[0] as RunResult['sweep'][string][number];
			const lastPoint = rows[rows.length - 1] as RunResult['sweep'][string][number];
			const slope =
				((lastPoint.update.median - firstPoint.update.median) * 1e6) /
				Math.max(1, lastPoint.n - firstPoint.n);
			result.perObjectSlope ??= {};
			result.perObjectSlope[mode] = {
				nanosecondsPerObject: Math.round(slope * 1000) / 1000,
				interceptNanoseconds:
					Math.round((firstPoint.update.median * 1e6 - slope * firstPoint.n) * 1000) / 1000,
			};
		}
		// A probe with many records isolates the per-record cost from the frame's noise. The core
		// applies nothing in the `ts` mode, so this is the TypeScript write and ring consumption.
		const probeRecords = 4096;
		const many = runMode('ts', n, m, frames, warmup, repeats, true, captured.words, probeRecords);
		const without = runMode('ts', n, m, frames, warmup, repeats, false, captured.words, 0);
		const updateDelta =
			((many.phases.update?.median ?? 0) - (without.phases.update?.median ?? 0)) / probeRecords;
		const commandDelta =
			((many.phases.commands?.median ?? 0) - (without.phases.commands?.median ?? 0)) / probeRecords;
		result.commandCost = {
			updateNsPerRecord: Math.round(updateDelta * 1e6 * 100) / 100,
			commandsNsPerRecord: Math.round(commandDelta * 1e6 * 100) / 100,
			totalNsPerRecord: Math.round((updateDelta + commandDelta) * 1e6 * 100) / 100,
			recordsPerFrame: many.recordsPerFrame,
		};
	}
	// A prior measurement put an iPhone WebAssembly crossing at 346 ns. The stub's own calls are
	// not that figure, so this share is a sanity reference only.
	const crossingNs = 346;
	result.crossingEstimate = {
		nanosecondsPerCrossing: crossingNs,
		source: 'prior iPhone figure in h2-scene-analysis.md, used as a sanity check only',
		byMode: Object.fromEntries(
			Object.entries(result.modes).map(([mode, value]) => {
				const estimatedMs = (value.crossingsPerFrame * crossingNs) / 1e6;
				return [
					mode,
					{
						crossingsPerFrame: value.crossingsPerFrame,
						estimatedMs: Math.round(estimatedMs * 1000) / 1000,
						shareOfBusy:
							Math.round((estimatedMs / Math.max(1e-9, value.busy.median)) * 10000) / 10000,
					},
				];
			}),
		),
	};
	return result;
}

function totalCalls(stub: StubCore): number {
	let total = 0;
	for (const count of stub.calls.values()) total += count;
	return total;
}

/** Runs the benchmark and returns its result as JSON text. */
export function run(options: RunOptions = {}): string {
	return JSON.stringify(runResult(options));
}
