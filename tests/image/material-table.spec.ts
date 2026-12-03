// The material table's places on both GPU paths: engine.measure() counts each material that the
// sketch makes, gives back the places of destroyed materials that nothing uses, and keeps the place
// of one that a box still uses. A full table fails with E1501, whose message gives the places, and a
// development build warns once, naming the sketch, when three quarters of the places are taken.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Places {
	used: number;
	waiting: number;
	capacity: number;
}

interface MaterialTableResult {
	error?: string;
	tier: string;
	maxMaterials: number;
	start: Places;
	made100: Places;
	made400: Places;
	destroyed: Places;
	filled: { count: number; code?: string; message?: string };
	full: Places;
}

/** The materials that one engine holds, on every device and GPU path. */
const CAPACITY = 1024;

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`engine.measure() counts the material table's places, on ${gpu}`, async ({ page }) => {
		test.setTimeout(90_000);
		const warnings: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'warning' && message.text().includes('material table'))
				warnings.push(message.text());
		});
		await page.goto(`material-table.html?gpu=${gpu}`);
		const result = await pageResult<MaterialTableResult>(page, 80_000);
		expect(result.error).toBeUndefined();
		expect(result.tier.startsWith(gpu)).toBe(true);
		expect(result.maxMaterials).toBe(CAPACITY);
		const { start, made100, made400, destroyed, filled, full } = result;
		for (const step of [start, made100, made400, destroyed, full])
			expect(step.capacity).toBe(CAPACITY);

		// The box's material takes a place before any step.
		expect(start.used).toBeGreaterThanOrEqual(1);
		expect(start.waiting).toBe(0);
		expect(made100.used).toBe(start.used + 100);
		expect(made400.used).toBe(start.used + 400);
		// Fifty destroyed materials give their places back; the box's still holds its own.
		expect(destroyed).toEqual({ used: made400.used - 50, waiting: 1, capacity: CAPACITY });

		expect(filled.count).toBe(CAPACITY - destroyed.used);
		expect(filled.code).toBe('E1501');
		expect(filled.message).toContain(
			'the material table is full (1,024 of 1,024 places taken, 1 of them by destroyed materials,',
		);
		expect(full).toEqual({ used: CAPACITY, waiting: 1, capacity: CAPACITY });

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('sketches/material-table-sketch.ts');
		// The fill passes the mark between two frames, so the warning counts the full table.
		expect(warnings[0]).toContain('1,024 of 1,024 places taken, 1 of them');
	});
