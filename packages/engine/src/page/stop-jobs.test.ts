import { describe, expect, it } from 'bun:test';
import { settleWithin } from './stop-jobs';

describe('settleWithin', () => {
	it('resolves when the work settles before the limit', async () => {
		const started = performance.now();
		expect(await settleWithin(Promise.resolve(), 1_000)).toBe(true);
		expect(performance.now() - started).toBeLessThan(500);
	});

	it('resolves at the limit when the work never settles', async () => {
		const started = performance.now();
		expect(await settleWithin(new Promise(() => {}), 20)).toBe(false);
		expect(performance.now() - started).toBeGreaterThanOrEqual(15);
	});

	it('resolves when the work fails', async () => {
		expect(await settleWithin(Promise.reject(new Error('the worker failed')), 1_000)).toBe(true);
	});
});
