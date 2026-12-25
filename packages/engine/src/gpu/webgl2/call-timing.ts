// The time of each WebGL call on the thread that draws, for benchmarks that ask for it with
// ?gl-timing. A browser that runs WebGL in a process of its own, as Safari does, answers a call that
// returns a value only after that process has run every call before it, so the call that waits
// shows where the thread that draws blocks. With ?gl-timing=sync, each call ends with such a call,
// `getError`, so the time that the browser's process takes for a call, and any wait there for the
// GPU, counts toward that call. The engine loads this module only with the switch: the timed
// context wraps every call, and allocates for each one.
//
// The thread that draws counts calls only while the page measures. It answers requests for the
// counts on a broadcast channel, so a benchmark page reads them without a message to the worker.

import { openBroadcastChannel } from '../../host/services/messaging';
import { now as hostNow } from '../../host/services/timers';
import type { GlTimingMode } from '../../page/switches';
import { FrameRecorder, Role } from '../../shared/metrics';

/** The broadcast channel on which the thread that draws answers requests for its call times. */
export const GL_TIMING_CHANNEL = 'null3d-gl-timing';
/** The message that asks for the call times; the answer is a `GlTimingReport`. */
export const GL_TIMING_REQUEST = 'gl-timing-request';

/** One WebGL call's figures over the measured frames. */
export interface GlCallTimes {
	/** The call's name, as `extension.call` for a call of an extension object. */
	name: string;
	/** Time in the call, summed over the measured frames, in milliseconds. */
	ms: number;
	calls: number;
	/** The longest single call, in milliseconds. */
	longestMs: number;
}

/** One call of a frame, in order. */
export interface GlFrameCall {
	name: string;
	ms: number;
}

/** The call times of the measured frames. A frame counts at its fence, which ends each frame. */
export interface GlTimingReport {
	type: 'gl-timing';
	frames: number;
	calls: GlCallTimes[];
	/** The calls of the measured frame whose calls took the longest, in order. */
	slowestFrame: GlFrameCall[];
}

type Method = (...args: unknown[]) => unknown;

/**
 * Returns a stand-in for `gl` that times each call while the page measures, in `mode`, and starts
 * answering requests for the times. Constants and properties read through to `gl`. Without
 * `metrics` it times every call.
 */
export function timeGlCalls(
	gl: WebGL2RenderingContext,
	metrics: ArrayBufferLike | undefined,
	mode: GlTimingMode,
): WebGL2RenderingContext {
	const recorder = metrics && new FrameRecorder(metrics, Role.Render);
	const sync = mode === 'sync';
	const times = new Map<string, GlCallTimes>();
	let frames = 0;
	let frame: GlFrameCall[] = [];
	let frameMs = 0;
	let slowestFrame: GlFrameCall[] = [];
	let slowestMs = -1;
	/** Ends a frame's list of calls at its fence, keeping it when it took the longest so far. */
	const endFrame = (): void => {
		if (frameMs > slowestMs) {
			slowestFrame = frame;
			slowestMs = frameMs;
		}
		frame = [];
		frameMs = 0;
	};

	const record = (name: string, ms: number): void => {
		frame.push({ name, ms });
		frameMs += ms;
		let figures = times.get(name);
		if (!figures) {
			figures = { name, ms: 0, calls: 0, longestMs: 0 };
			times.set(name, figures);
		}
		figures.ms += ms;
		figures.calls++;
		if (ms > figures.longestMs) figures.longestMs = ms;
	};

	// Texture writes count apart for each texture, named by its size and format, as the texture
	// bound on the active unit gets them.
	const textureNames = new WeakMap<object, string>();
	const unitTextures = new Map<number, WebGLTexture | null>();
	let unit = 0;
	const boundTexture = () => unitTextures.get(unit) ?? null;
	const callName = (name: string): string => {
		if (!name.startsWith('texSubImage') && !name.startsWith('compressedTexSubImage')) return name;
		const texture = boundTexture();
		return `${name} into ${(texture && textureNames.get(texture)) ?? 'a texture'}`;
	};
	const watch = (name: string, args: unknown[]): void => {
		if (name === 'activeTexture') unit = (args[0] as number) - gl.TEXTURE0;
		else if (name === 'bindTexture') unitTextures.set(unit, args[1] as WebGLTexture | null);
		else if (name === 'texStorage2D' || name === 'texStorage3D') {
			const texture = boundTexture();
			const layers = name === 'texStorage3D' ? `x${args[5]}` : '';
			const format = (args[2] as number).toString(16);
			if (texture) textureNames.set(texture, `${args[3]}x${args[4]}${layers} 0x${format}`);
		}
	};

	const timed = (name: string, target: object, method: Method): Method => {
		return (...args) => {
			watch(name, args);
			if (recorder && !recorder.measuring) return method.apply(target, args);
			if (name === 'fenceSync') frames++;
			const start = hostNow();
			try {
				return method.apply(target, args);
			} finally {
				if (sync) gl.getError();
				record(callName(name), hostNow() - start);
				if (name === 'fenceSync') endFrame();
			}
		};
	};

	/** An object whose functions are timed calls on `target`, and whose other properties read it. */
	const wrap = (target: object, prefix: string, prototype: object): Record<string, unknown> => {
		const stand: Record<string, unknown> = {};
		for (let from: object | null = prototype; from && from !== Object.prototype; ) {
			for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(from))) {
				if (key in stand || key === 'constructor') continue;
				if (typeof descriptor.value === 'function')
					stand[key] = timed(`${prefix}${key}`, target, descriptor.value as Method);
				else
					Object.defineProperty(stand, key, {
						get: () => (target as Record<string, unknown>)[key],
						enumerable: true,
					});
			}
			from = Object.getPrototypeOf(from);
		}
		return stand;
	};

	const stand = wrap(gl, '', Object.getPrototypeOf(gl));
	// Extension objects with calls of their own, such as multi-draw, are timed as well.
	const extensions = new Map<string, unknown>();
	const getExtension = stand.getExtension as Method;
	stand.getExtension = (name: unknown) => {
		const key = String(name);
		if (!extensions.has(key)) {
			const extension = getExtension(name);
			extensions.set(
				key,
				extension && typeof extension === 'object'
					? wrap(extension, `${key}.`, extension)
					: extension,
			);
		}
		return extensions.get(key);
	};

	const channel = openBroadcastChannel(GL_TIMING_CHANNEL);
	if (!channel) return stand as unknown as WebGL2RenderingContext;
	channel.onmessage = (event: MessageEvent<unknown>) => {
		if (event.data !== GL_TIMING_REQUEST) return;
		const calls = [...times.values()].filter((call) => call.calls > 0).sort((a, b) => b.ms - a.ms);
		channel.postMessage({
			type: 'gl-timing',
			frames,
			calls,
			slowestFrame,
		} satisfies GlTimingReport);
	};
	return stand as unknown as WebGL2RenderingContext;
}

/** The broadcast channel on which the thread that draws answers requests for its program times. */
export const PROGRAM_TIMING_CHANNEL = 'null3d-program-timing';
/** The message that asks for the program times; the answer is a `ProgramTimingReport`. */
export const PROGRAM_TIMING_REQUEST = 'program-timing-request';

/**
 * Where a program came from: the queue of a context that compiles one program at a time, before
 * the first drawn frame or after it, or a compile that started at once.
 */
export type ProgramPhase = 'first' | 'queued' | 'now';

/** One program's times, in milliseconds on the thread that draws. */
export interface ProgramTime {
	/** The pipeline's name, as errors give it. */
	name: string;
	/** The pipeline's template and permutation word, which together name the program. */
	template: number;
	permutation: number;
	phase: ProgramPhase;
	/** When its compile started, since the backend started. */
	at: number;
	/** The calls that hand the shaders to the browser and start the link. */
	linkMs: number;
	/** The wait for the link's result, which waits for the compile. */
	statusMs: number;
	/** The first use: the link's result where no step asked for it before, and the bindings. */
	prepareMs: number;
	/** The wait after its first draw for the browser's GPU process to run that draw. */
	firstDrawMs: number;
	/** The replay of its first draw, counting from 1. */
	frame: number;
}

/** A replay that took long, with the programs that drew for the first time in it. */
export interface SlowReplay {
	at: number;
	ms: number;
	frame: number;
	firstDraws: number;
}

/** The program times of a run, and its slow replays. */
export interface ProgramTimingReport {
	type: 'program-timing';
	programs: ProgramTime[];
	slowReplays: SlowReplay[];
}

/** The replay time from which a replay counts as slow. */
const SLOW_REPLAY_MS = 250;

/**
 * Times each WebGL2 program of the backend, for ?gl-timing=programs: its link, the wait for its
 * result, its first use and its first draw. After the first draw it asks the context for its error
 * state, which waits until the browser's GPU process has run the draw, so a driver that compiles at
 * the first draw shows there. It answers requests for the times on a broadcast channel.
 */
export class ProgramTimes {
	private readonly start = performance.now();
	private readonly times = new WeakMap<object, ProgramTime>();
	private readonly list: ProgramTime[] = [];
	private readonly slow: SlowReplay[] = [];
	private replays = 0;
	private replayStart = 0;
	private firstDraws = 0;

	constructor() {
		const channel = new BroadcastChannel(PROGRAM_TIMING_CHANNEL);
		channel.onmessage = (event: MessageEvent<unknown>) => {
			if (event.data !== PROGRAM_TIMING_REQUEST) return;
			channel.postMessage({
				type: 'program-timing',
				programs: this.list,
				slowReplays: this.slow,
			} satisfies ProgramTimingReport);
		};
	}

	/** Notes a new program, by its pipeline's name, and the time that its link calls took. */
	created(
		program: object,
		name: string,
		template: number,
		permutation: number,
		phase: ProgramPhase,
		linkMs: number,
	): void {
		const time: ProgramTime = {
			name,
			template,
			permutation,
			phase,
			at: performance.now() - this.start - linkMs,
			linkMs,
			statusMs: 0,
			prepareMs: 0,
			firstDrawMs: -1,
			frame: 0,
		};
		this.times.set(program, time);
		this.list.push(time);
	}

	/** Notes that a queued program started its compile now, with its link calls' and result's times. */
	started(program: object, linkMs: number, statusMs: number): void {
		const time = this.times.get(program);
		if (!time) return;
		time.at = performance.now() - this.start - linkMs - statusMs;
		time.linkMs = linkMs;
		time.statusMs = statusMs;
	}

	/** Adds the time of a program's first use. */
	prepared(program: object, ms: number): void {
		const time = this.times.get(program);
		if (time) time.prepareMs += ms;
	}

	/** After a draw with `program`, waits for the GPU process at its first draw, and notes the time. */
	drew(gl: WebGL2RenderingContext, program: object): void {
		const time = this.times.get(program);
		if (!time || time.firstDrawMs >= 0) return;
		const start = performance.now();
		gl.getError();
		time.firstDrawMs = performance.now() - start;
		time.frame = this.replays;
		this.firstDraws++;
	}

	/** Marks the start of a replay. */
	replayStarted(): void {
		this.replays++;
		this.replayStart = performance.now();
		this.firstDraws = 0;
	}

	/** Marks the end of a replay, and keeps it when it took long. */
	replayEnded(): void {
		const ms = performance.now() - this.replayStart;
		if (ms >= SLOW_REPLAY_MS)
			this.slow.push({
				at: this.replayStart - this.start,
				ms,
				frame: this.replays,
				firstDraws: this.firstDraws,
			});
	}
}
