// What local exposure leaves alone: the light that bloom and the automatic exposure's meter read, the
// picture once it is off again, the evenness of a wall beside a bright opening, and the surfaces that
// keep their display color. It also draws the same after a resize and after a lost GPU.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	/** The light of bloom's glow on the black panel, in levels of a channel. */
	glow: number;
	/** How much local exposure changed the panel and the dark wall, in levels of a channel. */
	panel: number;
	wall: number;
	/** How much the picture differed from the first one once local exposure was off again. */
	off: number;
}

/** The mean level of an even wall right beside a bright opening, and far from it. */
interface Wall {
	near: number;
	far: number;
}

interface WallResult {
	error?: string;
	before: Wall;
	corrected: Wall;
	/** The most that local exposure changed a pixel of a sign that keeps its display color. */
	sign: number;
	signLevel: number;
	/** How much the corrected picture differed after a resize, after one while off, and after a lost GPU. */
	resized: number;
	resizedOff: number;
	restored: number;
}

/** A software renderer draws a few frames in a second. */
const TIMEOUT_MS = 170_000;

const PATHS = ['webgpu', 'compat', 'webgl2'] as const;

for (const gpu of PATHS)
	test(`bloom and automatic exposure read the uncorrected light on ${gpu}`, async ({ page }) => {
		test.setTimeout(TIMEOUT_MS + 10_000);
		await page.goto(`local-exposure.html?preset=high&gpu=${gpu}`);
		const result = await pageResult<Result>(page, TIMEOUT_MS);
		expect(result.error).toBeUndefined();
		expect(result.glow, 'the glow on the black panel').toBeGreaterThan(2);
		expect(result.wall, 'the change of the dark wall').toBeGreaterThan(5);
		expect(result.panel, 'the change of the glow').toBeLessThan(0.05);
		expect(result.off, 'the change once local exposure is off again').toBe(0);
	});

/** The walls to test: the light of each in stops, where it is not the scene's own. */
const WALLS = [
	{ wall: 'dark', stops: '' },
	{ wall: 'very dark', stops: '-5.5' },
];

/** The shares to test, each with the most that the wall may darken toward the opening. */
const SHARES = [
	{ name: 'the default shares', query: '', darker: 0.05 },
	{ name: 'strong shares', query: '&shadows=0.4&highlights=0.5', darker: 0.08 },
];

for (const gpu of PATHS)
	for (const { wall, stops } of WALLS)
		for (const { name, query, darker } of SHARES)
			test(`a ${wall} wall stays even beside a bright opening with ${name} on ${gpu}`, async ({
				page,
			}) => {
				test.setTimeout(TIMEOUT_MS + 10_000);
				// Keep the quality level across a loss, so the check measures the restored picture and
				// not how fast the governor climbs back; a software GPU does not climb at all.
				await page.goto(
					`local-exposure.html?wall=${stops}&preset=high&gpu=${gpu}&tier=off${query}`,
				);
				const result = await pageResult<WallResult>(page, TIMEOUT_MS);
				expect(result.error).toBeUndefined();
				const { before, corrected } = result;
				expect(before.near / before.far, 'the wall before').toBeCloseTo(1, 1);
				expect(corrected.far, 'the lifted wall').toBeGreaterThan(before.far + 5);
				expect(1 - corrected.near / corrected.far, 'the ring').toBeLessThan(darker);
				expect(result.sign, 'the change of the sign').toBeLessThanOrEqual(1);
				expect(result.signLevel, 'the level of the sign').toBeCloseTo(128, 0);
				expect(result.resized, 'the change after a resize').toBe(0);
				expect(result.resizedOff, 'the change after a resize while off').toBe(0);
				expect(result.restored, 'the change after a lost GPU').toBe(0);
			});
