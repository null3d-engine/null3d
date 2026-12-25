import { describe, expect, it } from 'bun:test';
import { AheadWaits } from './ahead-waits';

describe('the pipelines that the builds ahead wait for', () => {
	it('names each preset with a pipeline that builds, a shared one for each, and forgets the built', () => {
		const waits = new AheadWaits();
		const building = new Set([1, 2, 3]);
		const builds = (id: number) => building.has(id);
		// Preset 1 needs pipelines 1 and 2, and preset 3 needs 2, which it shares, and 3.
		waits.note([1, 2], 1);
		waits.note([2, 3], 3);
		expect(waits.waiting(builds)).toBe(0b1010);
		building.delete(1);
		// The shared pipeline still holds both.
		expect(waits.waiting(builds)).toBe(0b1010);
		building.delete(2);
		expect(waits.waiting(builds)).toBe(0b1000);
		building.delete(3);
		expect(waits.waiting(builds)).toBe(0);
		// A forgotten pipeline counts for no preset, though it builds again.
		building.add(1);
		expect(waits.waiting(builds)).toBe(0);
	});
});
