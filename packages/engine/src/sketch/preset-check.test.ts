// The calibration's measurements on a fake thread that draws, which fake-check-host.ts gives.
import { expect, test } from 'bun:test';
import { CALIBRATION_TIMING, CHECK_SETTLE_QUIET_MS } from '../quality/check';
import { checkMeasuresAt } from '../shared/metrics';
import { fakeCheckHost as host } from './fake-check-host';
import { checkStart, measure, settle, waitSettled } from './preset-check';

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
