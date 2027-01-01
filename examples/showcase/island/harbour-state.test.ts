// The harbour's state grid box covers its moored boats with room outside the grid's border fade,
// and the boats' foam push clears the ocean surface's memory-foam threshold.
import { expect, test } from 'bun:test';
import { HARBOUR_BOAT_FOAM, HARBOUR_STATE_BOX, harbourBoatMoorings } from './harbour-state';
import { mooringSpots } from './town';

test('every harbour boat that pushes the grid lies inside it and outside the border fade', () => {
	const moorings = mooringSpots();
	const pushed = harbourBoatMoorings(moorings);
	expect(pushed.length).toBeGreaterThan(20);
	expect(pushed.length).toBeLessThanOrEqual(256);
	expect(pushed.length).toBeLessThan(moorings.length);
	const [ox, oz] = HARBOUR_STATE_BOX.origin;
	const [sx, sz] = HARBOUR_STATE_BOX.size;
	// The least side of the lightest grid is 64 texels. Its border fades over six texels.
	const cell = Math.max(sx / 64, sz / Math.round((64 * sz) / sx));
	const fade = 6 * cell;
	for (const [x, z] of pushed) {
		expect(x - ox, `boat at ${x}, ${z} left edge`).toBeGreaterThan(fade);
		expect(ox + sx - x, `boat at ${x}, ${z} right edge`).toBeGreaterThan(fade);
		expect(z - oz, `boat at ${x}, ${z} near edge`).toBeGreaterThan(fade);
		expect(oz + sz - z, `boat at ${x}, ${z} far edge`).toBeGreaterThan(fade);
	}
});

test('the harbour boat foam clears the surface’s memory-foam band', () => {
	// The ocean shader shows memory foam over the 0.2 to 0.5 band of thickness times age and flecks.
	const factor = 0.35 + 0.65 * 0.5;
	expect(HARBOUR_BOAT_FOAM * factor).toBeGreaterThan(0.5);
	expect(HARBOUR_BOAT_FOAM).toBeGreaterThan(0.5);
});
