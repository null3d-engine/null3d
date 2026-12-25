import { describe, expect, it } from 'bun:test';
import { type MeasuredWindow, measureLoading } from '../pages/lib/loading-stretch.ts';

/** A measure that answers at the next turn of the event loop, counting its windows. */
function windows(): {
	measure: () => Promise<MeasuredWindow>;
	count: () => number;
} {
	let count = 0;
	return {
		measure: () =>
			new Promise((resolve) =>
				setTimeout(() => {
					count++;
					resolve({
						frames: 10,
						seconds: 1,
						intervalMs: {},
						slow: [{ atMs: 12.4, intervalMs: 401.6 }],
					});
				}, 0),
			),
		count: () => count,
	};
}

/** A promise with its own resolve and reject. */
function settling(): {
	promise: Promise<void>;
	resolve: () => void;
	reject: (error: Error) => void;
} {
	let resolve: () => void = () => {};
	let reject: (error: Error) => void = () => {};
	const promise = new Promise<void>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

const OPTIONS = { waitMs: 30_000, windowSeconds: 1, slowMs: 300, measure: true };

describe('the loading stretch', () => {
	it('stops measuring once the scene settles, and gives the moment it settled', async () => {
		const scene = settling();
		const measured = windows();
		let clock = 0;
		const done = measureLoading(scene.promise, measured.measure, {
			...OPTIONS,
			now: () => clock,
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		clock = 2500;
		scene.resolve();
		const stretch = await done;
		expect(stretch.settled).toBe(true);
		expect(stretch.settledMs).toBe(2500);
		expect(stretch.windows.length).toBe(measured.count());
		expect(stretch.windows[0]?.slow).toEqual([{ atMs: 12, intervalMs: 402 }]);
	});

	it('stops measuring at once when the settling fails, well before the wait runs out', async () => {
		const scene = settling();
		const measured = windows();
		const started = performance.now();
		const done = measureLoading(scene.promise, measured.measure, OPTIONS);
		await new Promise((resolve) => setTimeout(resolve, 5));
		scene.reject(new Error('a model file did not load'));
		const stretch = await done;
		const at = measured.count();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(stretch.settled).toBe(false);
		expect(stretch.settledMs).toBeUndefined();
		expect(measured.count()).toBe(at);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	it('stops measuring when the wait runs out on a scene that never settles', async () => {
		const measured = windows();
		const waitMs = 200;
		const started = performance.now();
		const stretch = await measureLoading(new Promise(() => {}), measured.measure, {
			...OPTIONS,
			waitMs,
		});
		// After the windows, the wait holds only what is left of its limit: the whole call ends
		// within the limit and one window, here one turn of the event loop, with a margin for a
		// loaded machine that stays well below a second full wait.
		expect(performance.now() - started).toBeLessThan(waitMs * 1.5);
		expect(stretch.settled).toBe(false);
		expect(stretch.windows.length).toBeGreaterThan(0);
	});

	it('measures no window when the page measures nothing, and still waits for the settling', async () => {
		const measured = windows();
		const stretch = await measureLoading(Promise.resolve(), measured.measure, {
			...OPTIONS,
			measure: false,
		});
		expect(stretch.settled).toBe(true);
		expect(stretch.windows).toEqual([]);
	});
});
