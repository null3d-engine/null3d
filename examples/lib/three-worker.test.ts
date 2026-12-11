import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
	DrawnFrames,
	gpuFinished,
	measuredFigures,
	waitForFence,
	warmUpFrames,
} from './three-worker';

describe('the three.js worker', () => {
	test('frames that draw nothing are not drawn frames', () => {
		const drawn = new DrawnFrames();
		drawn.note(0, 10);
		expect(drawn.count).toBe(0);
		expect(drawn.since(0)).toBe(false);
		drawn.note(3, 20);
		expect(drawn.count).toBe(1);
		expect(drawn.since(20)).toBe(true);
		expect(drawn.since(21)).toBe(false);
	});

	test('a measurement with no drawn frame has no frame rate, whatever the empty frames ran at', () => {
		const means = new Float64Array([120, 120, 0.002, 0.001, 0.001, 0]);
		expect(measuredFigures(means, false)).toEqual({
			frames: 0,
			fps: 0,
			cpuMs: null,
			codeMs: null,
			renderMs: null,
		});
		expect(measuredFigures(means, true).fps).toBe(120);
	});

	// A guard on the wiring: every frame notes its draws, and every measurement goes through the
	// rule, so empty frames can never count as a frame rate again.
	test('every frame and every measurement goes through the drawn-frame rule', () => {
		const source = readFileSync(new URL('./three-worker.ts', import.meta.url), 'utf8');
		expect(source).toContain('this.drawn.note(renderer.info.render.drawCalls');
		const posts = source.match(/type: 'measured'/g) ?? [];
		const ruled = source.match(/type: 'measured', id, \.\.\.measuredFigures\(/g) ?? [];
		expect(posts.length).toBeGreaterThan(0);
		expect(ruled.length).toBe(posts.length);
		expect(source).toContain('measuredFigures(means, this.drawn.since(');
	});

	// A guard on the start: a live three.js run starts at its first frame that draws, as null3D's run
	// starts at its first frame, so a warm-up and a measurement never fall in three.js's shader builds.
	test('a live three.js run starts at its first frame that draws', () => {
		const worker = readFileSync(new URL('./three-worker.ts', import.meta.url), 'utf8');
		expect(worker).toContain(
			"if (drawnBefore === 0 && this.drawn.count > 0) this.post({ type: 'drawn' });",
		);
		const page = readFileSync(new URL('./compare.ts', import.meta.url), 'utf8');
		const started = page.slice(page.indexOf("case 'started':"), page.indexOf("case 'held':"));
		expect(started).toContain("case 'drawn':");
		expect(started.split("case 'drawn':")[0]).not.toContain('started({');
		expect(started.split("case 'drawn':")[1]).toContain('if (!held) started({ label });');
	});

	// A guard on the warm-up's wiring: a live run draws its first frames and waits for the GPU
	// before it posts started, so the page never measures a driver's program build.
	test('a live run draws its warm-up frames and waits for the GPU before it starts', () => {
		const worker = readFileSync(new URL('./three-worker.ts', import.meta.url), 'utf8');
		expect(worker).toContain('if (options.hold === null) await this.warmUp(renderer);');
		const warm = worker.slice(
			worker.indexOf('private async warmUp('),
			worker.indexOf('private readonly onFrame'),
		);
		expect(warm).toContain('warmUpFrames(');
		expect(warm).toContain('gpuFinished(renderer, WARM_LIMIT_MS)');
	});
});

describe('the warm-up before a live run starts', () => {
	test('draws two frames, then waits for the GPU to finish them', async () => {
		const order: string[] = [];
		await warmUpFrames(
			() => order.push('draw'),
			async () => {
				order.push('wait');
			},
		);
		expect(order).toEqual(['draw', 'draw', 'wait']);
	});
});

describe('the WebGL 2 fence wait', () => {
	/** A context whose fence reports the given wait result, and which counts its work. */
	const context = (waited: () => number) => {
		let deleted = 0;
		let flushes = 0;
		const gl = {
			SYNC_GPU_COMMANDS_COMPLETE: 1,
			TIMEOUT_EXPIRED: 2,
			fenceSync: () => ({}),
			clientWaitSync: waited,
			deleteSync: () => {
				deleted++;
			},
			flush: () => {
				flushes++;
			},
		};
		return { gl, deleted: () => deleted, flushes: () => flushes };
	};

	test('stops at once when the fence signals', async () => {
		let polls = 0;
		const { gl, deleted, flushes } = context(() => {
			polls++;
			return 0;
		});
		await waitForFence(gl, 60_000);
		expect(polls).toBe(1);
		expect(flushes()).toBe(1);
		expect(deleted()).toBe(1);
	});

	test('polls until the fence signals, yielding between polls', async () => {
		const times: number[] = [];
		const { gl, deleted } = context(() => {
			times.push(performance.now());
			return times.length < 3 ? 2 : 0;
		});
		await waitForFence(gl, 60_000);
		expect(times).toHaveLength(3);
		// A retry with no wait would hold the worker for the whole limit, so each poll yields.
		expect(times[1] - times[0]).toBeGreaterThanOrEqual(8);
		expect(times[2] - times[1]).toBeGreaterThanOrEqual(8);
		expect(deleted()).toBe(1);
	});

	test('a fence that never signals ends at its limit and leaves no poll timer', async () => {
		let polls = 0;
		const { gl, deleted } = context(() => {
			polls++;
			return 2;
		});
		const started = performance.now();
		await waitForFence(gl, 40);
		expect(performance.now() - started).toBeLessThan(1000);
		expect(deleted()).toBe(1);
		const atEnd = polls;
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(polls).toBe(atEnd);
	});
});

describe('the GPU wait of a live run', () => {
	test('waits on the WebGPU queue when the backend names one', async () => {
		let waited = 0;
		const backend = {
			device: {
				queue: {
					onSubmittedWorkDone: async () => {
						waited++;
					},
				},
			},
		};
		await gpuFinished({ backend }, 60_000);
		expect(waited).toBe(1);
	});

	test('ends at its limit when the WebGPU queue never reports back', async () => {
		const backend = {
			device: { queue: { onSubmittedWorkDone: () => new Promise<void>(() => {}) } },
		};
		const started = performance.now();
		await gpuFinished({ backend }, 40);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	test('waits on a fence when the backend names a WebGL 2 context', async () => {
		let polls = 0;
		const backend = {
			gl: {
				SYNC_GPU_COMMANDS_COMPLETE: 1,
				TIMEOUT_EXPIRED: 2,
				fenceSync: () => ({}),
				clientWaitSync: () => {
					polls++;
					return 0;
				},
				deleteSync: () => {},
				flush: () => {},
			},
		};
		await gpuFinished({ backend }, 60_000);
		expect(polls).toBe(1);
	});

	test('fails the start when the backend names neither a queue nor a context', async () => {
		await expect(gpuFinished({ backend: {} }, 60_000)).rejects.toThrow(
			'neither a GPU queue nor a WebGL 2 context',
		);
	});
});
