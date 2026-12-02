// The integrated frame: the real scene update publishes a draw list into engine memory, the real
// WebGPUBackend replays it, every GPU call crosses the nativePacked bridge, and the native host
// records and submits the frame with Dawn. The loop and the phase measurement live here.

import { WebGPUBackend } from '../../../../packages/engine/src/gpu/webgpu/backend';
import { UploadRoutes } from '../../../../packages/engine/src/gpu/webgpu/upload-routes';
import { Slot } from '../../../../packages/engine/src/shared/control';
import { createMetricsBuffer } from '../../../../packages/engine/src/shared/metrics';
import { percentiles } from '../../../../packages/engine/src/shared/stats';
import { FRAME_BASE64, SETUP_BASE64, WORKLOAD } from '../../replay/src/workload.generated';
import { CANVAS, decodeBase64, FRAME_MS, makeControl, makeRunner } from '../../scene/src/harness';
import { StubCore } from '../../scene/src/stub-core';
import { buildWorkload, makeUpdate } from '../../scene/src/workload';
import { createBridgeDevice } from './device';
import { installPerformance, NativeBridge, nativePresent, now } from './native';

/** The honest label that every figure carries. */
export const FIGURE_LABEL =
	'Scene update, engine replay, packed bridge and Dawn submit in one loop on an iOS target; the ' +
	'JavaScript engine and Metal driver are those of the target, and the core is the JavaScript stub.';

/** One shader variant, at permutation word 0, which every template of the list builds against. */
const SHADER_VARIANT = {
	permutation: 0,
	wgsl: {
		source: '@compute @workgroup_size(1) fn main() {}',
		pipelines: new Proxy({}, { get: () => ({ vertex: 'vs', fragment: 'fs' }) }),
	},
	glsl: null,
};
const SHADER = { main: SHADER_VARIANT };
/** The pipeline builder reads shaders by template name; this table answers every name. */
const SHADERS = new Proxy({}, { get: () => SHADER }) as never;

/** What a run may change. */
export interface RunOptions {
	/** Measured frames after the warm-up. */
	frames?: number;
	/** Unmeasured frames before the measurement. */
	warmup?: number;
	/** Frames replayed while the host is still in its setup phase. */
	prime?: number;
	/** Frames read without recording, to report the native decode apart from the record. */
	decodeFrames?: number;
	/** Drain the GPU queue every this many measured frames; 0 drains only at the end. */
	drainEvery?: number;
	/** Moved objects in the scene, matching the scene benchmark's default. */
	n?: number;
	/** Instance rows in the batch, matching the scene benchmark's default. */
	m?: number;
	/** The host reports its JavaScript engine. */
	runtime?: string;
	/** The target's name, such as the simulator device or the iPad model. */
	host?: string;
}

/**
 * The engine's published list for a frame, read from the slots the runner wrote. The word and float
 * views cover the whole heap, and `start` is the list's absolute word index, so the engine's
 * `words[a]` and `floats[a]` name the same word as they do in the drawing thread.
 */
interface Published {
	words: Uint32Array;
	floats: Float32Array;
	start: number;
	end: number;
}

/** The raw per-frame samples, all in milliseconds. */
interface Samples {
	scene: number[];
	/** The wall around the engine replay, which includes the pack, the bridge and the host. */
	replay: number[];
	/** The replay wall less the host's decode, record and submit, so the JavaScript part shows. */
	replayEngine: number[];
	decode: number[];
	endFrame: number[];
	submit: number[];
	frame: number[];
}

/** A result that a reader can trust to say what it measured and what it did not. */
export interface RunResult {
	version: string;
	runtime: string;
	host: string;
	label: string;
	frames: number;
	warmup: number;
	prime: number;
	decodeFrames: number;
	n: number;
	m: number;
	canvas: { width: number; height: number };
	phases: {
		scene: ReturnType<typeof percentiles>;
		replay: ReturnType<typeof percentiles>;
		replayEngine: ReturnType<typeof percentiles>;
		decode: ReturnType<typeof percentiles>;
		decodeOnly: ReturnType<typeof percentiles>;
		record: ReturnType<typeof percentiles>;
		endFrame: ReturnType<typeof percentiles>;
		submit: ReturnType<typeof percentiles>;
		frame: ReturnType<typeof percentiles>;
		/** The queue drain that follows each measured frame, outside the frame's CPU phases. */
		gpuWait: ReturnType<typeof percentiles>;
	};
	bridge: {
		callsPerFrame: number;
		fieldsPerFrame: number;
		payloadBytesPerFrame: number;
		handleWordsPerFrame: number;
		dataBytesPerFrame: number;
		bufferBytes: number;
		callsByOp: Record<string, number>;
	};
	engine: {
		drawCallsPerFrame: number;
		dispatchesPerFrame: number;
		skippedDrawsPerFrame: number;
		uploadBytesPerFrame: number;
		drawListWords: number;
		drawListCommands: number;
	};
	/** The queue drain summed over the measured frames, divided by their count. */
	gpuWaitPerFrame: number;
	/** The per-frame samples, so a host can pool sessions into one result. */
	raw: {
		scene: number[];
		replay: number[];
		replayEngine: number[];
		decode: number[];
		record: number[];
		submit: number[];
		frame: number[];
		gpuWait: number[];
		decodeOnly: number[];
	};
	native: Record<string, unknown>;
	checks: Record<string, boolean | number>;
	limitations: string[];
}

function installGlobals(): void {
	installPerformance();
	const scope = globalThis as Record<string, unknown>;
	if (scope.navigator === undefined)
		scope.navigator = {
			userAgent:
				'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
		};
	const gpuGlobals: Record<string, unknown> = {
		GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
		GPUBufferUsage: {
			MAP_READ: 1,
			MAP_WRITE: 2,
			COPY_SRC: 4,
			COPY_DST: 8,
			INDEX: 16,
			VERTEX: 32,
			UNIFORM: 64,
			STORAGE: 128,
			INDIRECT: 256,
			QUERY_RESOLVE: 512,
		},
		GPUTextureUsage: {
			COPY_SRC: 1,
			COPY_DST: 2,
			TEXTURE_BINDING: 4,
			STORAGE_BINDING: 8,
			RENDER_ATTACHMENT: 16,
		},
		GPUMapMode: { READ: 1, WRITE: 2 },
	};
	for (const [name, value] of Object.entries(gpuGlobals)) {
		if (scope[name] !== undefined) continue;
		try {
			scope[name] = value;
		} catch {
			// A read-only global keeps the runtime's definition.
		}
	}
}

/** Counts the commands in a draw list, by their headers. */
function countCommands(words: Uint32Array): number {
	let at = 0;
	let commands = 0;
	while (at < words.length) {
		const length = (words[at] as number) >>> 8;
		if (length === 0) break;
		commands++;
		at += length;
	}
	return commands;
}

/**
 * One integrated run, advanced a frame at a time. The host calls `step` once per run-loop tick, so
 * the main thread never blocks for the whole interpreted run.
 */
export interface IntegratedSession {
	/** Runs one frame of the current phase; returns false when every phase has run. */
	step(): boolean;
	done(): boolean;
	/** The result, once the phases have run. */
	finish(): RunResult;
}

type Phase = 'decode' | 'warmup' | 'measure' | 'done';

/** Builds a run and performs the setup, the setup replay and the prime frames. */
export function createSession(options: RunOptions = {}): IntegratedSession {
	installGlobals();
	const frames = Math.max(1, Math.floor(options.frames ?? 300));
	const warmup = Math.max(0, Math.floor(options.warmup ?? 30));
	const prime = Math.max(0, Math.floor(options.prime ?? 5));
	const decodeFrames = Math.max(0, Math.floor(options.decodeFrames ?? 30));
	const drainEvery = Math.max(0, Math.floor(options.drainEvery ?? 0));
	const n = Math.max(1, Math.floor(options.n ?? 1000));
	const m = Math.max(1, Math.floor(options.m ?? 4096));

	const setupBytes = decodeBase64(SETUP_BASE64);
	const setupWords = new Uint32Array(setupBytes.buffer, setupBytes.byteOffset, WORKLOAD.setupWords);
	const setupFloats = new Float32Array(setupBytes.buffer, setupBytes.byteOffset);
	const frameBytes = decodeBase64(FRAME_BASE64);
	const frameWords = new Uint32Array(frameBytes.buffer, frameBytes.byteOffset, WORKLOAD.frameWords);

	const bridge = new NativeBridge();
	const bridged = createBridgeDevice(bridge);
	bridge.beginSetup();
	// The upload route is fixed to queue.writeBuffer. The staging ring's mapped range lives in the
	// mock device's JavaScript memory, so its bytes would never reach the native buffer; the fixed
	// direct route puts every upload on the packed bridge.
	const backend = new WebGPUBackend(
		bridged.device,
		undefined,
		'rgba8unorm',
		SHADERS,
		new UploadRoutes(false),
	);
	// Apple's WebKit copies each indirect draw's arguments into its own buffer, and the captured
	// trace was recorded that way. The frame's call mix and its buffer set must match.
	(backend as unknown as { indirect: { copying: boolean } }).indirect.copying = true;

	const stub = new StubCore({ mode: 'ts-faithful-replay', captured: frameWords });
	const metrics = createMetricsBuffer(false, 0);
	const { control } = makeControl();
	const runner = makeRunner(stub, metrics, control);
	const workload = buildWorkload(runner.context, n, m);
	const update = makeUpdate(workload, { toggle: true });
	(runner as unknown as { callbacks: { onUpdate: (step: number) => void } }).callbacks = {
		onUpdate: update,
	};

	let stamp = 0;
	const step = (): number => {
		stamp += FRAME_MS;
		return runner.step(stamp);
	};
	const published = (frame: number): Published => {
		const parity = frame & 1;
		const address = Atomics.load(control.slots, Slot.DrawListAddress0 + parity) >>> 0;
		const count = Atomics.load(control.slots, Slot.DrawListWords0 + parity) >>> 0;
		const start = address / 4;
		return {
			words: new Uint32Array(stub.memory.buffer),
			floats: new Float32Array(stub.memory.buffer),
			start,
			end: start + count,
		};
	};
	const replay = (frame: number): void => {
		const list = published(frame);
		backend.replay(list.words, list.floats, list.start, list.end, stub.memory.buffer);
	};

	// The setup list creates the resources once, then a few frame replays create the buffers that
	// the steady frame reuses. Both run while the host is still in its setup phase.
	backend.replay(setupWords, setupFloats, 0, setupWords.length, setupBytes.buffer);
	for (let k = 0; k < prime; k++) replay(step());

	bridged.setSetup(false);

	const decodeOnlySamples: number[] = [];
	const gpuWaitSamples: number[] = [];
	const samples: Samples = {
		scene: [],
		replay: [],
		replayEngine: [],
		decode: [],
		endFrame: [],
		submit: [],
		frame: [],
	};
	let phase: Phase = bridge.present() && decodeFrames > 0 ? 'decode' : 'warmup';
	let index = 0;
	let drawListWords = 0;
	let drawListCommands = 0;
	let error = '';

	const prepareWarmup = (): void => {
		bridged.resetStats();
		bridge.resetStats();
		backend.resetCounts();
		stub.resetCounters();
	};
	const prepareMeasure = (): void => {
		backend.resetCounts();
		bridged.resetStats();
		stub.resetCounters();
		bridge.resetStats();
	};
	if (phase === 'decode') {
		bridged.resetStats();
		bridge.beginDecodePass();
	} else {
		prepareWarmup();
	}

	/** Reads one frame without recording, for the decode figure. */
	const runDecodeFrame = (): void => {
		const frame = step();
		bridged.resetFrameIds();
		bridge.beginFrame();
		const before = bridged.stats.nativeNs;
		replay(frame);
		decodeOnlySamples.push((bridged.stats.nativeNs - before) / 1e6);
		bridge.endFrame();
	};
	const runWarmupFrame = (): void => {
		const frame = step();
		bridged.resetFrameIds();
		bridge.beginFrame();
		replay(frame);
		bridge.endFrame();
		if (drainEvery > 0) bridge.waitGpu();
	};
	const runMeasuredFrame = (): void => {
		try {
			const sceneStart = now();
			const frame = step();
			const sceneMs = now() - sceneStart;
			const list = published(frame);
			drawListWords = list.end - list.start;
			if (samples.scene.length === 0)
				drawListCommands = countCommands(list.words.subarray(list.start, list.end));

			bridged.resetFrameIds();
			bridge.beginFrame();
			const nativeBefore = bridged.stats.nativeNs;
			const replayStart = now();
			backend.replay(list.words, list.floats, list.start, list.end, stub.memory.buffer);
			const replayMs = now() - replayStart;
			const decodeMs = (bridged.stats.nativeNs - nativeBefore) / 1e6;

			const endStart = now();
			const submitNs = bridge.endFrame();
			const endMs = now() - endStart;
			const submitMs = submitNs / 1e6;

			samples.scene.push(sceneMs);
			samples.replay.push(replayMs);
			samples.replayEngine.push(Math.max(0, replayMs - decodeMs - submitMs));
			samples.decode.push(decodeMs);
			samples.endFrame.push(endMs);
			samples.submit.push(submitMs);
			samples.frame.push(sceneMs + replayMs + endMs);

			// Drain the queue after the frame's phases, so the driver does not hold every frame's
			// submitted work to the end of the run. The wait is reported apart from the frame.
			if (drainEvery > 0 && samples.scene.length % drainEvery === 0) {
				const waitStart = now();
				bridge.waitGpu();
				gpuWaitSamples.push(now() - waitStart);
			}
		} catch (caught) {
			error = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
			phase = 'done';
		}
	};

	/** Runs one frame of the current phase. */
	const stepPhase = (): boolean => {
		if (phase === 'done') return false;
		if (phase === 'decode') {
			if (index >= decodeFrames) {
				bridge.endDecodePass();
				phase = 'warmup';
				index = 0;
				prepareWarmup();
				return stepPhase();
			}
			runDecodeFrame();
			index++;
			return true;
		}
		if (phase === 'warmup') {
			if (index >= warmup) {
				phase = 'measure';
				index = 0;
				prepareMeasure();
				return stepPhase();
			}
			runWarmupFrame();
			index++;
			return true;
		}
		if (index >= frames) {
			phase = 'done';
			return false;
		}
		runMeasuredFrame();
		index++;
		return phase !== 'done';
	};

	const done = (): boolean => phase === 'done';

	const finish = (): RunResult => {
		const measured = samples.scene.length;
		const native = (() => {
			try {
				return JSON.parse(bridge.finish()) as Record<string, unknown>;
			} catch {
				return {} as Record<string, unknown>;
			}
		})();
		const framesMeasured = Math.max(1, measured);
		// The decode-only pass and the measured record run on the same call stream, so the record is
		// the measured decode-and-record less the decode-only median.
		const decodeOnly = percentiles(decodeOnlySamples);
		const recordSamples = samples.decode.map((value) => Math.max(0, value - decodeOnly.median));
		const callsByOp: Record<string, number> = {};
		for (const [op, count] of [...bridged.stats.callsByOp].sort((a, b) => a[0] - b[0]))
			callsByOp[String(op)] = count / framesMeasured;

		const engine = backend.counts;
		return {
			version: '1',
			runtime: options.runtime ?? (nativePresent() ? 'javascriptcore' : 'node'),
			host: options.host ?? (nativePresent() ? 'ios' : 'node'),
			label: FIGURE_LABEL,
			frames: measured,
			warmup,
			prime,
			decodeFrames: decodeOnlySamples.length,
			n,
			m,
			canvas: { width: CANVAS.width, height: CANVAS.height },
			phases: {
				scene: percentiles(samples.scene),
				replay: percentiles(samples.replay),
				replayEngine: percentiles(samples.replayEngine),
				decode: percentiles(samples.decode),
				decodeOnly,
				record: percentiles(recordSamples),
				endFrame: percentiles(samples.endFrame),
				submit: percentiles(samples.submit),
				frame: percentiles(samples.frame),
				gpuWait: percentiles(gpuWaitSamples),
			},
			bridge: {
				callsPerFrame: bridged.stats.calls / framesMeasured,
				fieldsPerFrame: bridged.stats.fields / framesMeasured,
				payloadBytesPerFrame: bridged.stats.payloadBytes / framesMeasured,
				handleWordsPerFrame: bridged.stats.handleWords / framesMeasured,
				dataBytesPerFrame: bridged.stats.dataBytes / framesMeasured,
				bufferBytes: bridged.stats.bufferBytes,
				callsByOp,
			},
			engine: {
				drawCallsPerFrame: engine.drawCalls / framesMeasured,
				dispatchesPerFrame: engine.dispatches / framesMeasured,
				skippedDrawsPerFrame: engine.skippedDraws / framesMeasured,
				uploadBytesPerFrame: engine.uploadBytes / framesMeasured,
				drawListWords,
				drawListCommands,
			},
			gpuWaitPerFrame: gpuWaitSamples.reduce((sum, value) => sum + value, 0) / framesMeasured,
			raw: {
				scene: samples.scene.slice(),
				replay: samples.replay.slice(),
				replayEngine: samples.replayEngine.slice(),
				decode: samples.decode.slice(),
				record: recordSamples,
				submit: samples.submit.slice(),
				frame: samples.frame.slice(),
				gpuWait: gpuWaitSamples.slice(),
				decodeOnly: decodeOnlySamples.slice(),
			},
			native,
			checks: {
				sceneMoves: workload.frames,
				sceneElapsedSeconds: workload.elapsed,
				measuredFrames: measured,
				complete: measured === frames && error === '',
				error,
				...summarizeNumbers(native),
			},
			limitations: [
				FIGURE_LABEL,
				'The scene is the scene benchmark workload: the draw list is the synthesized replay recording copied into engine memory, not a list that the real scene recorded.',
				'The engine core is the JavaScript stub, not the Rust core, so the scene update is TypeScript plus the stub.',
				"The target JavaScript engine and Metal driver are the target's own; the iPhone simulator has a host JIT, while a device runs interpreted.",
				'The queue submit is real; the run waits for GPU completion once at the end, not per frame.',
				"The live path records no per-frame readback copy; the earlier spike's trace path does.",
				'Pipeline creation, texture streaming and the first frame are outside the measured frames.',
				'Allocations and garbage collection during the loop are not measured.',
			],
		};
	};

	return { step: stepPhase, done, finish };
}

/** Runs the integrated loop to the end in one call, for Node. */
export function runResult(options: RunOptions = {}): RunResult {
	const session = createSession(options);
	while (!session.done()) session.step();
	return session.finish();
}

/** The host's current session, which it advances a frame at a time. */
let current: IntegratedSession | undefined;

/** Starts a session for the host; returns 1 while work remains. */
export function begin(options: RunOptions = {}): number {
	current = createSession(options);
	return current.done() ? 0 : 1;
}

/** Runs up to `count` frames; returns 1 while work remains and 0 when the run is complete. */
export function chunk(count: number): number {
	if (current === undefined) return 0;
	let remaining = Math.max(1, Math.floor(count));
	while (remaining > 0 && !current.done()) {
		current.step();
		remaining--;
	}
	return current.done() ? 0 : 1;
}

/** The started session's result as JSON text. */
export function finish(): string {
	return JSON.stringify(current?.finish() ?? {});
}

/** Copies the flat numeric checks that a reader can assert against. */
function summarizeNumbers(native: Record<string, unknown>): Record<string, number> {
	const out: Record<string, number> = {};
	for (const [key, value] of Object.entries(native)) {
		if (typeof value === 'number') out[key] = value;
	}
	return out;
}

/** Runs the integrated loop and returns its result as JSON text. */
export function run(options: RunOptions = {}): string {
	return JSON.stringify(runResult(options));
}
