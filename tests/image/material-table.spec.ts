// The material table's places on both GPU paths: engine.measure() counts each material that the
// sketch makes, gives back the places of destroyed materials that nothing uses, and keeps the place
// of one that a box still uses. A full table fails with E1501, whose message gives the places, and a
// development build warns once, naming the sketch, when three quarters of the places are taken.
// A venue's setup that replaces every material of a large model, again and again before the first
// frame, fits the table, because each destroyed material's place comes back at once, with or
// without tangents on its parts. A place that comes free in a frame's late update waits for the
// frame's end, so a new material never takes a place that the frame still draws.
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

interface VenueRound {
	parts: number;
	made: number;
	places: Places;
}

interface MaterialVenueResult {
	error?: string;
	tier: string;
	started: VenueRound;
	rounds: VenueRound[];
}

interface MaterialLateResult {
	error?: string;
	tier: string;
	centers: number[][];
	places: Places;
}

/** The venue model's parts, each with a material of its own, as its sketch makes them. */
const VENUE_PARTS = 600;
/** The rounds of replacement that the venue's setup runs, its own one among them. */
const SETUP_ROUNDS = 21;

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
			'the material table is full (1,024 of 1,024 places taken, 1 of them by destroyed materials that objects, batches, levels or the override material still use, or that the frame being recorded may still draw).',
		);
		expect(full).toEqual({ used: CAPACITY, waiting: 1, capacity: CAPACITY });

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('sketches/material-table-sketch.ts');
		// The fill passes the mark between two frames, so the warning counts the full table.
		expect(warnings[0]).toContain('1,024 of 1,024 places taken, 1 of them');
	});

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const tangents of [true, false])
		test(`a setup that replaces a model's materials again and again fits the table, ${tangents ? 'with' : 'without'} tangents, on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(90_000);
			await page.goto(`material-venue.html?gpu=${gpu}&tangents=${tangents ? 1 : 0}`);
			const result = await pageResult<MaterialVenueResult>(page, 80_000);
			expect(result.error).toBeUndefined();
			expect(result.tier.startsWith(gpu)).toBe(true);
			const { started, rounds } = result;
			// The model's materials and one round's new ones would overfill the table together.
			expect(VENUE_PARTS * 2).toBeGreaterThan(CAPACITY);
			expect(started.parts).toBe(VENUE_PARTS);
			expect(started.made).toBe(VENUE_PARTS * SETUP_ROUNDS);
			// Only the parts' live materials take places, and no destroyed material holds one. A
			// model whose parts lack tangents takes one place for each of its materials too.
			expect(started.places).toEqual({ used: VENUE_PARTS, waiting: 0, capacity: CAPACITY });
			rounds.forEach((round, k) => {
				expect(round.made).toBe(VENUE_PARTS * (SETUP_ROUNDS + k + 1));
				expect(round.places).toEqual({ used: VENUE_PARTS, waiting: 0, capacity: CAPACITY });
			});
		});

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a place freed in the late update waits for the frame's end, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(90_000);
		await page.goto(`material-late.html?gpu=${gpu}`);
		const result = await pageResult<MaterialLateResult>(page, 80_000);
		expect(result.error).toBeUndefined();
		expect(result.tier.startsWith(gpu)).toBe(true);
		// The box is never given the green material, so no frame draws it green.
		for (const [, green] of result.centers) expect(green).toBeLessThan(128);
		// The box's material, the spare one and the new one of a frame at most: the places stay flat.
		expect(result.places.used).toBeLessThanOrEqual(4);
		expect(result.places.waiting).toBe(0);
	});
