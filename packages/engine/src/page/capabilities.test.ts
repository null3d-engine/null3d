import { afterEach, describe, expect, it } from 'bun:test';
import { heardBytes, SLOW_LOAD_MS } from '../shared/worker-start';
import type { WorkerProbe } from '../workers/probe-worker';
import {
	forgetWorkerProbe,
	pageWorkerProbe,
	probeCompressedParts,
	probeFloatTarget,
	probeWorker,
} from './capabilities';

const GL = {
	TEXTURE_2D: 0x0de1,
	FRAMEBUFFER: 0x8d40,
	COLOR_ATTACHMENT0: 0x8ce0,
	FRAMEBUFFER_COMPLETE: 0x8cd5,
	FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
	COLOR_BUFFER_BIT: 0x4000,
	RGBA: 0x1908,
	FLOAT: 0x1406,
	RGBA16F: 0x881a,
	RENDERBUFFER: 0x8d41,
	SAMPLES: 0x80a9,
	NO_ERROR: 0,
	INVALID_ENUM: 0x0500,
	INVALID_OPERATION: 0x0502,
};

interface Device {
	/** Whether the framebuffer with the float texture is complete. */
	complete: boolean;
	/** What the texture stores of a cleared value. */
	stores?: (value: number) => number;
	/** The browser refuses to read the pixel back. */
	refusesRead?: boolean;
	/** The browser throws when the texture's storage is made. */
	throws?: boolean;
	/** The sample counts that renderbuffers of the format take, the most first. */
	samples?: number[];
}

/** A WebGL2 context that renders into a float texture as a device might, and the calls it saw. */
function fakeContext(device: Device) {
	const calls: string[] = [];
	const errors: number[] = [];
	let stored: number[] = [];
	const gl = {
		...GL,
		createTexture: () => ({}),
		createFramebuffer: () => ({}),
		bindTexture: () => {},
		texStorage2D: () => {
			if (device.throws) throw new Error('not supported');
		},
		bindFramebuffer: (_target: number, framebuffer: object | null) => {
			calls.push(framebuffer ? 'bind' : 'unbind');
		},
		framebufferTexture2D: () => {},
		checkFramebufferStatus: () =>
			device.complete ? GL.FRAMEBUFFER_COMPLETE : GL.FRAMEBUFFER_INCOMPLETE_ATTACHMENT,
		clearColor: (...color: number[]) => {
			stored = color.map(device.stores ?? ((value) => value));
		},
		clear: () => calls.push('clear'),
		readPixels: (...args: unknown[]) => {
			calls.push('read');
			if (device.refusesRead) errors.push(GL.INVALID_ENUM, GL.INVALID_OPERATION);
			else (args[6] as Float32Array).set(stored);
		},
		getError: () => errors.shift() ?? GL.NO_ERROR,
		getInternalformatParameter: (target: number, _format: number, name: number) => {
			calls.push('samples');
			if (target !== GL.RENDERBUFFER || name !== GL.SAMPLES) throw new Error('unknown query');
			return new Int32Array(device.samples ?? [8, 4, 2]);
		},
		deleteFramebuffer: () => calls.push('delete framebuffer'),
		deleteTexture: () => calls.push('delete texture'),
	};
	return { gl: gl as unknown as WebGL2RenderingContext, calls, errors };
}

const CLEAN_UP = ['unbind', 'delete framebuffer', 'delete texture'];

describe('the compressed part test', () => {
	/** A context whose arrays refuse compressed texels below a layer's top, or take them. */
	const context = (refuses: boolean) => {
		const calls: string[] = [];
		const errors: number[] = [];
		const gl = {
			NO_ERROR: 0,
			TEXTURE_2D_ARRAY: 0x8c1a,
			createTexture: () => ({}),
			bindTexture: () => {},
			texStorage3D: (_target: number, _levels: number, format: number) =>
				calls.push(`storage ${format.toString(16)}`),
			compressedTexSubImage3D: (_target: number, _level: number, _x: number, y: number) => {
				if (refuses && y > 0) errors.push(0x0501);
			},
			getError: () => errors.shift() ?? 0,
			deleteTexture: () => calls.push('delete'),
		};
		return { gl: gl as unknown as WebGL2RenderingContext, calls, errors };
	};
	const BPTC = { EXT_texture_compression_bptc: true };

	it('tells a device that takes a part from one that refuses it', () => {
		for (const refuses of [false, true]) {
			const { gl, calls, errors } = context(refuses);
			expect(probeCompressedParts(gl, BPTC)).toBe(!refuses);
			expect(calls).toEqual(['storage 8e8c', 'delete']);
			expect(errors).toEqual([]);
		}
	});

	it('tests nothing without a compressed format', () => {
		const { gl, calls } = context(false);
		expect(probeCompressedParts(gl, { EXT_texture_compression_bptc: false })).toBeNull();
		expect(calls).toEqual([]);
	});
});

describe('the float render target test', () => {
	it('passes a texture that renders and reads back, and deletes what it made', () => {
		const { gl, calls } = fakeContext({ complete: true });
		expect(probeFloatTarget(gl, GL.RGBA16F)).toEqual({
			complete: true,
			readsBack: true,
			samples: 8,
		});
		expect(calls).toEqual(['bind', 'clear', 'read', 'samples', ...CLEAN_UP]);
	});

	it('neither clears nor reads an incomplete framebuffer', () => {
		const { gl, calls } = fakeContext({ complete: false });
		expect(probeFloatTarget(gl, GL.RGBA16F)).toEqual({
			complete: false,
			readsBack: false,
			samples: 0,
		});
		expect(calls).toEqual(['bind', ...CLEAN_UP]);
	});

	it('reports a format that takes no antialiasing samples as 0', () => {
		const { gl } = fakeContext({ complete: true, samples: [] });
		expect(probeFloatTarget(gl, GL.RGBA16F).samples).toBe(0);
	});

	it('fails the readback of a texture that clamps values above 1', () => {
		const { gl } = fakeContext({ complete: true, stores: (value) => Math.min(value, 1) });
		expect(probeFloatTarget(gl, GL.RGBA16F)).toMatchObject({ complete: true, readsBack: false });
	});

	it('fails a readback the browser refuses, and leaves no error behind', () => {
		const { gl, errors } = fakeContext({ complete: true, refusesRead: true });
		expect(probeFloatTarget(gl, GL.RGBA16F)).toMatchObject({ complete: true, readsBack: false });
		expect(errors).toEqual([]);
	});

	it('fails a format whose texture the browser refuses to make', () => {
		const { gl, calls } = fakeContext({ complete: true, throws: true });
		expect(probeFloatTarget(gl, GL.RGBA16F)).toEqual({
			complete: false,
			readsBack: false,
			samples: 0,
		});
		expect(calls).toEqual(CLEAN_UP);
	});
});

/** What each fake probe worker does, in the order the page starts them. */
type ProbeBehavior =
	| 'stalls'
	| 'answers'
	| 'fails'
	| 'fails-in-words'
	| 'blocked'
	| 'throws'
	| 'fails-slowly'
	| 'silent';

const ANSWER: WorkerProbe = {
	requestAnimationFrame: true,
	offscreenWebGL2: true,
	offscreenWebGPU: false,
	directDraws: false,
	drawPath: 'no-probe',
	sceneColorRounding: null,
	extendedCanvas: false,
	transientAttachments: false,
};

/**
 * What the fake probe workers do, in the order the page starts them, how many it handled, and what
 * the page asked of them.
 */
const probes = {
	behaviors: [] as ProbeBehavior[],
	started: 0,
	terminated: 0,
	requests: [] as unknown[],
	/** How far the slow scripts moved the clock that the page reads, in ms. */
	passed: 0,
};

/**
 * A probe worker that acts as the next of `probes.behaviors` says. One class serves every test: the
 * engine's worker starter starts each worker through the class that the thread holds at that start.
 */
class FakeProbeWorker extends EventTarget {
	onmessage: ((event: { data: unknown }) => void) | null = null;
	constructor() {
		super();
		const behavior = probes.behaviors[probes.started++] ?? 'stalls';
		setTimeout(() => {
			// A script that did not load fails with a plain event and no message, as Firefox sends it.
			if (behavior === 'fails') return this.dispatchEvent(new Event('error'));
			if (behavior === 'fails-slowly') {
				// The core's bytes arrive while the script waits for the line, until the browser gives up.
				probes.passed += SLOW_LOAD_MS;
				heardBytes();
				return this.dispatchEvent(new Event('error'));
			}
			const fail = (message: string) =>
				this.dispatchEvent(Object.assign(new Event('error'), { message }));
			// Safari words the failure of an import that names something the file does not hold.
			if (behavior === 'fails-in-words')
				return fail("SyntaxError: Importing binding name 'a' is not found.");
			if (behavior === 'blocked') return fail("E1422: the page's policy blocks the probe worker.");
			if (behavior === 'silent') return;
			this.onmessage?.({ data: 'loaded' });
			if (behavior === 'throws') return fail('the script threw');
			if (behavior === 'answers') this.onmessage?.({ data: ANSWER });
		}, 0);
	}
	postMessage(request: unknown) {
		probes.requests.push(request);
	}
	terminate() {
		probes.terminated++;
	}
}

/** Makes the next probe workers act as `behaviors` say, in turn. */
function fakeProbeWorkers(behaviors: ProbeBehavior[]): typeof probes {
	Object.assign(probes, { behaviors, started: 0, terminated: 0, requests: [], passed: 0 });
	globalThis.Worker = FakeProbeWorker as unknown as typeof Worker;
	return probes;
}

describe('the worker probe', () => {
	const Native = globalThis.Worker;
	afterEach(() => {
		globalThis.Worker = Native;
	});

	it('starts a second worker, with the next time limit, when the first gives no answer', async () => {
		const counts = fakeProbeWorkers(['stalls', 'answers']);
		expect(await probeWorker([10, 50])).toEqual(ANSWER);
		expect(counts).toMatchObject({ started: 2, terminated: 2 });
	});

	it('reports no answer, with every time limit, when no worker answers', async () => {
		const counts = fakeProbeWorkers(['stalls', 'stalls']);
		expect(await probeWorker([10, 20])).toEqual({
			failure: 'no-answer',
			error: 'no probe worker answered within its time limit (0.01 s, then 0.02 s)',
		});
		expect(counts).toMatchObject({ started: 2, terminated: 2 });
	});

	it('starts a copy of a worker whose script did not load, so a worker still draws', async () => {
		const counts = fakeProbeWorkers(['fails', 'answers']);
		expect(await probeWorker([10, 20], 'low-power')).toEqual(ANSWER);
		expect(counts).toMatchObject({ started: 2, terminated: 2 });
		// The copy tests the same GPU.
		expect(counts.requests).toEqual([
			{ powerPreference: 'low-power' },
			{ powerPreference: 'low-power' },
		]);
	});

	it("starts a copy whatever the browser's message for the failed load says", async () => {
		const counts = fakeProbeWorkers(['fails-in-words', 'answers']);
		expect(await probeWorker([10, 20])).toEqual(ANSWER);
		expect(counts).toMatchObject({ started: 2, terminated: 2 });
	});

	it('tries no copy of a worker that a policy blocks, as a copy would fail the same way', async () => {
		const counts = fakeProbeWorkers(['blocked', 'answers']);
		expect(await probeWorker([10, 20])).toMatchObject({ failure: 'failed-to-start' });
		expect(counts).toMatchObject({ started: 1, terminated: 1 });
	});

	it('reports a start failure when the copy does not load either', async () => {
		const counts = fakeProbeWorkers(['fails', 'fails', 'answers']);
		expect(await probeWorker([10, 20])).toEqual({
			failure: 'failed-to-start',
			error: 'the probe worker failed to start',
		});
		expect(counts).toMatchObject({ started: 2, terminated: 2 });
	});

	it('starts a further copy while a slow line keeps the copies from loading', async () => {
		const real = performance.now;
		// The clock runs on, moved by the time that the slow scripts waited.
		performance.now = () => real.call(performance) + probes.passed;
		try {
			const counts = fakeProbeWorkers(['fails', 'fails-slowly', 'fails-slowly', 'answers']);
			expect(await probeWorker([10, 20])).toEqual(ANSWER);
			expect(counts).toMatchObject({ started: 4, terminated: 4 });
		} finally {
			performance.now = real;
		}
	});

	it('tries no copy of a worker whose script ran and threw', async () => {
		const counts = fakeProbeWorkers(['throws', 'answers']);
		expect(await probeWorker([10, 20])).toEqual({
			failure: 'failed-to-start',
			error: 'the script threw',
		});
		expect(counts).toMatchObject({ started: 1, terminated: 1 });
	});
});

describe("the page's worker probe", () => {
	const Native = globalThis.Worker;
	afterEach(() => {
		globalThis.Worker = Native;
		forgetWorkerProbe();
	});

	it('gives starts that ask at once the answer of one worker', async () => {
		const counts = fakeProbeWorkers(['answers', 'answers']);
		const answers = await Promise.all([pageWorkerProbe([10]), pageWorkerProbe([10])]);
		expect(answers).toEqual([ANSWER, ANSWER]);
		expect(counts.started).toBe(1);
	});

	it('keeps a full answer for later starts, until a lost GPU drops it', async () => {
		const counts = fakeProbeWorkers(['answers', 'answers']);
		expect(await pageWorkerProbe([10])).toEqual(ANSWER);
		expect(await pageWorkerProbe([10])).toEqual(ANSWER);
		expect(counts.started).toBe(1);
		forgetWorkerProbe();
		expect(await pageWorkerProbe([10])).toEqual(ANSWER);
		expect(counts.started).toBe(2);
	});

	it("tests the GPU of each start's power preference, and keeps an answer for each", async () => {
		const counts = fakeProbeWorkers(['answers', 'answers', 'answers']);
		expect(await pageWorkerProbe([10], 'low-power')).toEqual(ANSWER);
		expect(await pageWorkerProbe([10], 'low-power')).toEqual(ANSWER);
		expect(await pageWorkerProbe([10])).toEqual(ANSWER);
		expect(counts.started).toBe(2);
		expect(counts.requests).toEqual([{ powerPreference: 'low-power' }, {}]);
	});

	it('keeps no failure, so the next start probes again', async () => {
		const counts = fakeProbeWorkers(['stalls', 'answers']);
		expect(await pageWorkerProbe([10])).toMatchObject({ failure: 'no-answer' });
		expect(await pageWorkerProbe([10])).toEqual(ANSWER);
		expect(counts.started).toBe(2);
	});

	it('ends the worker of a cancelled start, the first or a copy', async () => {
		for (const [behaviors, started] of [
			[['silent', 'answers'], 1],
			[['fails', 'silent', 'answers'], 2],
		] as [ProbeBehavior[], number][]) {
			const counts = fakeProbeWorkers(behaviors);
			const start = new AbortController();
			const answer = pageWorkerProbe([10], undefined, start.signal);
			await new Promise((resolve) => setTimeout(resolve, 5));
			expect(counts).toMatchObject({ started, terminated: started - 1 });
			start.abort();
			expect(await answer).toMatchObject({ failure: 'failed-to-start' });
			expect(counts).toMatchObject({ started, terminated: started });
			// The next start probes again.
			expect(await pageWorkerProbe([10])).toEqual(ANSWER);
			forgetWorkerProbe();
		}
	});

	it('keeps the worker of a cancelled start while another start waits for it', async () => {
		const counts = fakeProbeWorkers(['answers']);
		const start = new AbortController();
		const answers = [pageWorkerProbe([10], undefined, start.signal), pageWorkerProbe([10])];
		start.abort();
		expect(await Promise.all(answers)).toEqual([ANSWER, ANSWER]);
		expect(counts.started).toBe(1);
	});
});
