import { describe, expect, it } from 'bun:test';
import { SAMPLED_EVERY } from '../../packages/engine/src/shared/metrics';
import { windowIsWhole } from '../pages/lib/whole-window.ts';

describe('windowIsWhole', () => {
	const none = null;

	it('takes a window with frames and a GPU time, and none without a frame', () => {
		expect(windowIsWhole({ frames: 60, gpuMs: { count: 5 } }, true)).toBe(true);
		expect(windowIsWhole({ frames: 0, gpuMs: none }, true)).toBe(false);
		expect(windowIsWhole({ frames: 0, gpuMs: none }, false)).toBe(false);
	});

	it('refuses a window that misses the time of its only timed frame', () => {
		for (const frames of [SAMPLED_EVERY, 2 * SAMPLED_EVERY - 1]) {
			expect(windowIsWhole({ frames, gpuMs: none }, true)).toBe(false);
			expect(windowIsWhole({ frames, gpuMs: { count: 0 } }, true)).toBe(false);
			expect(windowIsWhole({ frames, gpuMs: { count: 1 } }, true)).toBe(true);
		}
	});

	it('shows a timer that gives no time for two timed frames or more', () => {
		expect(windowIsWhole({ frames: 2 * SAMPLED_EVERY, gpuMs: none }, true)).toBe(true);
	});

	it('expects no GPU time without a timer, or in a window too short for a timed frame', () => {
		expect(windowIsWhole({ frames: SAMPLED_EVERY, gpuMs: none }, false)).toBe(true);
		expect(windowIsWhole({ frames: SAMPLED_EVERY - 1, gpuMs: none }, true)).toBe(true);
	});
});
