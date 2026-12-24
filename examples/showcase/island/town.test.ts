// The town's night: most houses light their windows at dusk, about a third stay lit from bedtime
// until the morning, and none while the town's lamps are out.
import { describe, expect, it } from 'bun:test';
import { windowsLit } from './town';

describe("the houses' windows", () => {
	it('light in most houses from dusk', () => {
		expect(windowsLit(true, 18.4)).toBeGreaterThan(0.5);
		expect(windowsLit(true, 22.99)).toBeGreaterThan(0.5);
	});

	it('stay lit in fewer houses from bedtime until the morning', () => {
		for (const hour of [23, 0.5, 3]) {
			expect(windowsLit(true, hour)).toBeGreaterThan(0);
			expect(windowsLit(true, hour)).toBeLessThan(0.4);
		}
	});

	it('stay out while the town lamps are not lit', () => {
		expect(windowsLit(false, 20)).toBe(0);
	});
});
