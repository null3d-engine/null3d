import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { controlViews, createControlBuffer, Slot } from '../shared/control';
import { createMetricsBuffer, FrameRecorder, Role } from '../shared/metrics';
import { nextDisplayRate, watchDisplay } from './display';

/** Frame callbacks that the watch asked for, which the test runs in place of a display. */
let pending: FrameRequestCallback[] = [];
const browserRequest = globalThis.requestAnimationFrame;
const scope = globalThis as { requestAnimationFrame: (callback: FrameRequestCallback) => number };

beforeEach(() => {
	pending = [];
	scope.requestAnimationFrame = (callback) => pending.push(callback);
});

afterEach(() => {
	scope.requestAnimationFrame = browserRequest;
});

/** A page's control block and metrics, and the recorder of the frames that the GPU finishes. */
function page() {
	const { slots } = controlViews(createControlBuffer(false));
	const metrics = createMetricsBuffer(false, 0);
	const gpu = new FrameRecorder(metrics, Role.Completion);
	return { slots, metrics, gpu, interval: () => Atomics.load(slots, Slot.DisplayInterval) };
}

/**
 * A display at `hz` that calls the page `count` times. With `gpu`, the GPU finishes a frame before
 * each call, `delayMs` after its submit.
 */
function refresh(
	hz: number,
	count: number,
	start = 0,
	gpu?: { recorder: FrameRecorder; delayMs: number },
): void {
	for (let call = 0; call < count; call++) {
		if (gpu) {
			gpu.recorder.begin(call);
			gpu.recorder.interval(1000 / hz);
			gpu.recorder.commit(gpu.delayMs);
		}
		const callbacks = pending;
		pending = [];
		for (const callback of callbacks) callback(start + (call * 1000) / hz);
	}
}

describe('watchDisplay', () => {
	it("writes the display's refresh period in microseconds once it has measured it", () => {
		const { slots, metrics, interval } = page();
		const stop = watchDisplay(slots, metrics);
		refresh(60, 10);
		expect(interval()).toBe(0);
		refresh(60, 30, 10_000);
		expect(interval()).toBe(16_667);
		// The display changes, as when the window moves to another screen.
		refresh(120, 40, 20_000);
		expect(interval()).toBe(8_333);
		stop();
	});

	it('writes no period for callbacks that a busy GPU slows below any display rate', () => {
		const { slots, metrics, interval } = page();
		const stop = watchDisplay(slots, metrics);
		// A software GPU that draws a few frames a second holds the page's callbacks to that rate.
		refresh(8, 40);
		expect(interval()).toBe(0);
		// Each reading counts, though it wrote no period.
		expect(Atomics.load(slots, Slot.DisplayReadings)).toBeGreaterThan(0);
		refresh(60, 40, 10_000);
		expect(interval()).toBe(16_667);
		// The GPU falls behind again: the display's period stays as measured.
		refresh(6, 40, 20_000);
		expect(interval()).toBe(16_667);
		stop();
	});

	it('writes no period for callbacks that a busy GPU holds to a listed rate, such as 30 Hz', () => {
		const { slots, metrics, gpu, interval } = page();
		const stop = watchDisplay(slots, metrics);
		refresh(60, 64, 0, { recorder: gpu, delayMs: 4 });
		expect(interval()).toBe(16_667);
		// Each frame takes the GPU longer than a refresh, so the callbacks come every second one.
		refresh(30, 64, 10_000, { recorder: gpu, delayMs: 40 });
		expect(interval()).toBe(16_667);
		stop();
	});

	it('writes no first period of 30 Hz while the GPU holds the callbacks back', () => {
		const { slots, metrics, gpu, interval } = page();
		const stop = watchDisplay(slots, metrics);
		refresh(30, 64, 0, { recorder: gpu, delayMs: 45 });
		expect(interval()).toBe(0);
		stop();
	});

	it('writes the period of a steady 30 Hz display while the GPU keeps up', () => {
		const { slots, metrics, interval } = page();
		const stop = watchDisplay(slots, metrics);
		// Before the engine draws, no frame reaches the GPU.
		refresh(30, 40);
		expect(interval()).toBe(33_333);
		stop();
		const later = page();
		const stopLater = watchDisplay(later.slots, later.metrics);
		refresh(60, 64, 0, { recorder: later.gpu, delayMs: 5 });
		expect(later.interval()).toBe(16_667);
		// The display turns slower, as a phone's does to save power, and the GPU still keeps up.
		refresh(30, 64, 10_000, { recorder: later.gpu, delayMs: 5 });
		expect(later.interval()).toBe(33_333);
		// Each later reading takes the GPU's test again, and the display keeps its rate.
		refresh(30, 160, 20_000, { recorder: later.gpu, delayMs: 5 });
		expect(later.interval()).toBe(33_333);
		stopLater();
	});

	it('leaves the report delay, within its share of the period, out of the GPU test', () => {
		// At 30 Hz the GPU may take half of the period, 16.7 ms; each frame's reading holds the
		// report delay too.
		const follows = (reportMs: number, delayMs: number) => {
			const { slots, metrics, gpu, interval } = page();
			gpu.setReportMs(reportMs);
			const stop = watchDisplay(slots, metrics);
			refresh(60, 64, 0, { recorder: gpu, delayMs: 4 });
			refresh(30, 64, 10_000, { recorder: gpu, delayMs });
			stop();
			return interval();
		};
		expect(follows(2, 18)).toBe(33_333);
		expect(follows(0, 18)).toBe(16_667);
		// A report delay past a tenth of the period takes that tenth only.
		expect(follows(10, 20.5)).toBe(16_667);
		expect(follows(10, 19.5)).toBe(33_333);
	});

	it('goes back to 60 Hz when the GPU holds the callbacks at a slow rate that came in without it', () => {
		const { slots, metrics, gpu, interval } = page();
		const stop = watchDisplay(slots, metrics);
		refresh(60, 64, 0, { recorder: gpu, delayMs: 4 });
		expect(interval()).toBe(16_667);
		// The page's own work slows its callbacks to 30 Hz while the engine draws nothing, so the
		// reading passes the GPU's test.
		refresh(30, 64, 10_000);
		expect(interval()).toBe(33_333);
		// The scene's frames then take the GPU 40 ms each, and hold the callbacks at that rate.
		refresh(30, 64, 20_000, { recorder: gpu, delayMs: 40 });
		expect(interval()).toBe(16_667);
		refresh(30, 64, 30_000, { recorder: gpu, delayMs: 40 });
		expect(interval()).toBe(16_667);
		stop();
	});

	it('writes the period of a display that the meter does not list, and of no rate a busy GPU forces', () => {
		const { slots, metrics, gpu, interval } = page();
		const stop = watchDisplay(slots, metrics);
		refresh(85, 64);
		expect(interval()).toBe(11_765);
		// The window moves to a faster screen that the list lacks too.
		refresh(170, 64, 10_000, { recorder: gpu, delayMs: 3 });
		expect(interval()).toBe(5_882);
		// The GPU falls behind and holds the callbacks to every second refresh, a rate off the list.
		refresh(85, 64, 20_000, { recorder: gpu, delayMs: 14 });
		expect(interval()).toBe(5_882);
		// The window moves back to the 85 Hz screen, where the GPU keeps up.
		refresh(85, 64, 30_000, { recorder: gpu, delayMs: 3 });
		expect(interval()).toBe(11_765);
		stop();
	});

	it('asks for no more frame callbacks once stopped', () => {
		const { slots, metrics } = page();
		const stop = watchDisplay(slots, metrics);
		refresh(60, 5);
		stop();
		refresh(60, 1);
		expect(pending).toEqual([]);
	});
});

describe('nextDisplayRate', () => {
	it('takes a faster reading at once, and a slow one only while the GPU keeps up', () => {
		// 60 Hz with nothing held, and 120 Hz over a held 60.
		expect(nextDisplayRate(60, true, 0, 0, 30, 30 * 40)).toBe(60);
		expect(nextDisplayRate(120, true, 60, 60, 30, 30 * 40)).toBe(120);
		// 30 Hz over a held 60: a mean delay of 16.6 ms fits in half of its 33.3 ms period, 17 does not.
		expect(nextDisplayRate(30, true, 60, 60, 30, 30 * 16.6)).toBe(30);
		expect(nextDisplayRate(30, true, 60, 60, 30, 30 * 17)).toBe(0);
		// No frame finished: the GPU did nothing that could hold the callbacks back.
		expect(nextDisplayRate(24, true, 60, 60, 0, 0)).toBe(24);
	});

	it('tests a reading at the held slow rate too, and goes back to the last fast rate when it fails', () => {
		expect(nextDisplayRate(30, true, 30, 60, 30, 30 * 5)).toBe(30);
		expect(nextDisplayRate(30, true, 30, 60, 30, 30 * 40)).toBe(60);
		expect(nextDisplayRate(30, true, 30, 120, 30, 30 * 40)).toBe(120);
		// With no fast rate held before, the page goes back to the floor.
		expect(nextDisplayRate(30, true, 30, 0, 30, 30 * 40)).toBe(60);
		// A held-back reading off the list also shows that the GPU holds the callbacks.
		expect(nextDisplayRate(20, false, 30, 60, 30, 30 * 50)).toBe(60);
	});

	it('takes a reading off the list only above 60 Hz', () => {
		expect(nextDisplayRate(20, false, 0, 0, 0, 0)).toBe(0);
		expect(nextDisplayRate(60, false, 0, 0, 0, 0)).toBe(0);
		expect(nextDisplayRate(85, false, 0, 0, 0, 0)).toBe(85);
		expect(nextDisplayRate(85, false, 170, 170, 40, 40 * 14)).toBe(0);
	});
});
