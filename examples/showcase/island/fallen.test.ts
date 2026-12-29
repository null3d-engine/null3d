import { describe, expect, test } from 'bun:test';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { HEAP_LEAVES, HEAP_LEVELS, LOOSE_LEAVES, leafDrift, leafHeaps } from './fallen';
import { roadEdge } from './plan';

describe('the dry leaves', () => {
	test('have finite places and colors in every form', () => {
		for (const mesh of [
			leafDrift(HEAP_LEAVES),
			leafDrift(LOOSE_LEAVES),
			...HEAP_LEVELS.map((level) => level.mesh),
		])
			expect([...mesh.positions, ...mesh.colors].every(Number.isFinite)).toBe(true);
	});

	test(
		'have finite places and keep to a number that loads fast',
		() => {
			const { thick, loose } = leafHeaps(roadEdge);
			expect(thick.length).toBeGreaterThan(1000);
			expect(thick.length + loose.length).toBeLessThan(50_000);
			for (const spot of [...thick, ...loose])
				expect(Number.isFinite(spot.x + spot.y + spot.z + spot.scale)).toBe(true);
		},
		scaledBudget(60_000),
	);
});
