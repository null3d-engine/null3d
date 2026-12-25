// The calibration's measurements on a fake thread that draws, which fake-check-host.ts gives.
import { expect, test } from 'bun:test';
import { CALIBRATION_TIMING, CHECK_SETTLE_QUIET_MS } from '../quality/check';
import { checkMeasuresAt, FrameRecorder, Role } from '../shared/metrics';
import { fakeCheckHost as host } from './fake-check-host';
import { checkStart, measure, PlayReading, settle, waitSettled } from './preset-check';

test('the wait for the scene ends after a quiet time, and records when the measurement begins', async () => {
	const settles = host({ settledAt: 1000 });
	expect(checkMeasuresAt(settles.metrics)).toBe(0);
	expect(await waitSettled(settles, CALIBRATION_TIMING)).toBe(true);
	expect(settles.clock).toBeGreaterThanOrEqual(1000 + CHECK_SETTLE_QUIET_MS);
	expect(settles.clock).toBeLessThan(1000 + CHECK_SETTLE_QUIET_MS + 100);
	expect(checkMeasuresAt(settles.metrics)).toBeGreaterThan(0);
});

test('a scene that never settles is measured once the settle limit passes', async () => {
	const busy = host({ settledAt: Number.POSITIVE_INFINITY });
	expect(await waitSettled(busy, { ...CALIBRATION_TIMING, settleLimitMs: 3000 })).toBe(true);
	expect(busy.clock).toBeGreaterThanOrEqual(3000);
	expect(busy.clock).toBeLessThan(3000 + 100);
});

test('a scene whose settling fails ends the wait with no measurement', async () => {
	const fails = host({ settledAt: Number.POSITIVE_INFINITY, failedAt: 500 });
	expect(await waitSettled(fails, CALIBRATION_TIMING)).toBe(false);
	expect(fails.clock).toBeLessThan(500 + 100);
	expect(checkMeasuresAt(fails.metrics)).toBe(0);
});

test('a round during which the page resumed measures again', async () => {
	const resumed = host({ resumeAt: 400, resumeMs: 10_000 });
	const round = await measure(resumed, CALIBRATION_TIMING);
	expect(round?.presentedFps).toBeGreaterThan(50);
	// The second round asks first, and gives none when no time is left for it.
	const once = host({ resumeAt: 400, resumeMs: 10_000 });
	expect(await measure(once, CALIBRATION_TIMING, () => false)).toBeNull();
});

test('the first frames’ long finish passes before the next window opens', async () => {
	const slow = host({ slowFrames: 3 });
	expect(await settle(slow)).toBe(true);
	const round = await measure(slow, CALIBRATION_TIMING);
	expect(round?.completedFps).toBeGreaterThan(50);
});

test('a calibration starts its target at the rate that the meter read before it, once it read one', () => {
	expect(checkStart('high', 0, 60)).toEqual({ from: 'high', targetFps: 0, rounds: [] });
	expect(checkStart('high', 90, 60).targetFps).toBe(60);
	expect(checkStart('high', 30, 60).targetFps).toBe(30);
	expect(checkStart('high', 90, 30).targetFps).toBe(30);
});

test("a reading of play gives the GPU timer's busy time where the GPU path has a timer", async () => {
	/**
	 * The round of a reading of 15 frames, whether the timer ran every frame meanwhile, and the
	 * frames that the reading took. The timer times one frame in `gpuEvery`, as one whose readbacks
	 * lag.
	 */
	const read = async (gpuMs?: number, gpuEvery?: number) => {
		const timed = host({ ...(gpuMs !== undefined && { gpuMs }), ...(gpuEvery && { gpuEvery }) });
		const timer = new FrameRecorder(timed.metrics, Role.Gpu);
		const reading = new PlayReading(timed, 15);
		let everyFrame = false;
		for (let k = 0; k < 60; k++) {
			everyFrame ||= timer.timesEveryFrame;
			await timed.drawFrame();
			const round = reading.take();
			if (round) return { round, everyFrame, after: timer.timesEveryFrame, frames: k + 1 };
		}
		return undefined;
	};
	const timed = await read(12);
	expect(timed?.round.gpuMs).toBe(12);
	expect(timed?.everyFrame).toBe(true);
	// The timer goes back to play's rate once the reading ends.
	expect(timed?.after).toBe(false);
	// Without a timer the reading gives the delay alone, after the frames that it asked for.
	const untimed = await read();
	expect(untimed?.round.gpuMs).toBeUndefined();
	expect(untimed?.round.gpuDelayMs).toBeDefined();
	// A timer that times one frame in two has timed 7 or 8 by the 15th frame, so the reading
	// draws on until it timed 10.
	const lagging = await read(12, 2);
	expect(lagging?.frames).toBeGreaterThanOrEqual(19);
	expect(lagging?.round.gpuMs).toBe(12);
	// One that times one frame in four has not timed 10 by twice the frames, so the reading ends
	// there without the timer's figure.
	const sparse = await read(12, 4);
	expect(sparse?.frames).toBe(30);
	expect(sparse?.round.gpuMs).toBeUndefined();
});
