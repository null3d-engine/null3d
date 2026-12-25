import { describe, expect, it } from 'bun:test';
import { AheadWaits } from './ahead-waits';

describe('the pipelines that the builds ahead wait for', () => {
	it('names the oldest frame with a pipeline that builds, and forgets each that has built', () => {
		const waits = new AheadWaits();
		const building = new Set([1, 2, 3]);
		const builds = (id: number) => building.has(id);
		waits.note([1, 2], 5);
		// A later frame that asks for a pipeline again leaves it under the first frame.
		waits.note([2, 3], 6);
		expect(waits.oldest(builds)).toBe(5);
		building.delete(1);
		expect(waits.oldest(builds)).toBe(5);
		building.delete(2);
		expect(waits.oldest(builds)).toBe(6);
		// An older frame found elsewhere stays the oldest.
		expect(waits.oldest(builds, 4)).toBe(4);
		building.delete(3);
		expect(waits.oldest(builds)).toBe(0);
		// A forgotten pipeline counts for no frame, though it builds again.
		building.add(1);
		expect(waits.oldest(builds)).toBe(0);
	});
});
