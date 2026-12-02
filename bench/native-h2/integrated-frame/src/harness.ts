// The integrated frame: the real scene update publishes a draw list into engine memory, the real
// WebGPUBackend replays it, every GPU call crosses the nativePacked bridge, and the native host
// records and submits the frame with Dawn. The loop and the phase measurement live here.

import { WebGPUBackend } from '../../../../packages/engine/src/gpu/webgpu/backend';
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
	'Scene update, engine replay, packed bridge and Dawn submit in one loop on the iOS simulator; ' +
	'the simulator has a host JIT and its Metal driver is not a phone driver.';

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
	/** Moved objects in the scene, matching the scene benchmark's default. */
	n?: number;
	/** Instance rows in the batch, matching the scene benchmark's default. */
	m?: number;
	/** The host reports its JavaScript engine. */
	runtime?: string;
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
	label: string;
	frames: number;
	warmup: number;
	prime: number;
	n: number;
	m: number;
	canvas: { width: number; height: number };
	phases: Record<keyof Samples, ReturnType<typeof percentiles>>;
	bridge: {
		callsPerFrame: number;
		fieldsPerFrame: number;
		payloadBytesPerFrame: number;
		handleWordsPerFrame: number;
		dataBytesPerFrame: number;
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

/** Runs the integrated loop and returns its result. */
export function runResult(options: RunOptions = {}): RunResult {
	installGlobals();
	const frames = Math.max(1, Math.floor(options.frames ?? 300));
	const warmup = Math.max(0, Math.floor(options.warmup ?? 30));
	const prime = Math.max(0, Math.floor(options.prime ?? 5));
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
	const backend = new WebGPUBackend(bridged.device, undefined, 'rgba8unorm', SHADERS);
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
	bridged.resetStats();
	stub.resetCounters();
	for (let k = 0; k < warmup; k++) {
		const frame = step();
		bridge.beginFrame();
		replay(frame);
		bridge.endFrame();
	}

	backend.resetCounts();
	bridged.resetStats();
	stub.resetCounters();
	bridge.resetStats();
	const samples: Samples = {
		scene: [],
		replay: [],
		replayEngine: [],
		decode: [],
		endFrame: [],
		submit: [],
		frame: [],
	};
	let drawListWords = 0;
	let drawListCommands = 0;
	let error = '';
	for (let k = 0; k < frames; k++) {
		try {
			const sceneStart = now();
			const frame = step();
			const sceneMs = now() - sceneStart;
			const list = published(frame);
			drawListWords = list.end - list.start;
			if (k === 0) drawListCommands = countCommands(list.words.subarray(list.start, list.end));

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
		} catch (caught) {
			error = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
			break;
		}
	}

	const measured = samples.scene.length;
	const native = (() => {
		try {
			return JSON.parse(bridge.finish()) as Record<string, unknown>;
		} catch {
			return {} as Record<string, unknown>;
		}
	})();
	const framesMeasured = Math.max(1, measured);
	const callsByOp: Record<string, number> = {};
	for (const [op, count] of [...bridged.stats.callsByOp].sort((a, b) => a[0] - b[0]))
		callsByOp[String(op)] = count / framesMeasured;

	const engine = backend.counts;
	const result: RunResult = {
		version: '1',
		runtime: options.runtime ?? (nativePresent() ? 'javascriptcore' : 'node'),
		label: FIGURE_LABEL,
		frames: measured,
		warmup,
		prime,
		n,
		m,
		canvas: { width: CANVAS.width, height: CANVAS.height },
		phases: {
			scene: percentiles(samples.scene),
			replay: percentiles(samples.replay),
			replayEngine: percentiles(samples.replayEngine),
			decode: percentiles(samples.decode),
			endFrame: percentiles(samples.endFrame),
			submit: percentiles(samples.submit),
			frame: percentiles(samples.frame),
		},
		bridge: {
			callsPerFrame: bridged.stats.calls / framesMeasured,
			fieldsPerFrame: bridged.stats.fields / framesMeasured,
			payloadBytesPerFrame: bridged.stats.payloadBytes / framesMeasured,
			handleWordsPerFrame: bridged.stats.handleWords / framesMeasured,
			dataBytesPerFrame: bridged.stats.dataBytes / framesMeasured,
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
			'The simulator runs a host JIT and its Metal driver is the simulator driver, not a phone driver.',
			'The queue submit is real; the run waits for GPU completion once at the end, not per frame.',
			'Pipeline creation, texture streaming and the first frame are outside the measured frames.',
			'Allocations and garbage collection during the loop are not measured.',
		],
	};
	return result;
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
