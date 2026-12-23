import { describe, expect, it } from 'bun:test';
import { BuildTimes, longWaitWarning } from './build-times';

describe('the warning for a long wait before the first frame', () => {
	it('names the slowest shaders by their longest build', () => {
		const times = new BuildTimes();
		for (const [template, ms] of [
			[128, 900],
			[129, 2400],
			[128, 2500],
			[3, 40],
			[130, 100],
		] as const)
			times.note(template, ms);
		const slowest = times.slowest((template) => `shader ${template}`);
		expect(slowest).toEqual(['shader 128 (2.5 s)', 'shader 129 (2.4 s)', 'shader 130 (0.1 s)']);
		const text = longWaitWarning(5200, 34, slowest);
		expect(text).toContain('waited 5.2 s for its 34 pipelines');
		expect(text).toContain('The slowest: shader 128 (2.5 s), shader 129 (2.4 s)');
	});

	it('stays silent for a short wait', () => {
		expect(longWaitWarning(2000, 34, [])).toBeUndefined();
	});
});
