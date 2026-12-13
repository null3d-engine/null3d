// A scene's textures belong to the setup that made them across swaps: the second scene that asks
// for the same white balance draws the same grade as the first, and a scene between them whose
// final pass builds its bind group again names no texture that the swap freed. The page reads the
// middle pixel, which the marker covers, and the engine's failures and console warnings.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Center {
	r: number;
	g: number;
	b: number;
}

interface Outcome {
	ok: boolean;
	error?: string;
	failures: string[];
	plain: Center;
	gradeOnce: Center;
	afterGrade: Center;
	gradeTwice: Center;
	final: Center;
	trail: string[];
}

const brightness = (c: Center) => (c.r + c.g + c.b) / 3;
const isWarm = (c: Center) => c.r - c.b >= 16;
const gap = (a: Center, b: Center) =>
	Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a graded textured scene swaps in twice and draws, on ${gpu}`, async ({ page }) => {
		test.setTimeout(180_000);
		// The sketch's and the renderer's warnings reach these, which the page's own trail cannot
		// see: a bake and a draw run in workers.
		const logs: string[] = [];
		const record = (message: { type(): string; text(): string }) =>
			logs.push(`${message.type()}: ${message.text()}`);
		page.on('console', record);
		page.on('worker', (worker) => worker.on('console', record));
		page.on('pageerror', (error) => logs.push(`pageerror: ${error.message}`));
		await page.goto(`scene-swap-grade.html?gpu=${gpu}`);
		const result = await pageResult<Outcome>(page, 150_000);
		const logged = logs.join(' | ');
		expect(result.error, logged).toBeUndefined();
		expect(result.ok).toBe(true);

		// The swap kept no texture of the setup it replaced: no failure names a missing one, and no
		// warning says the grading table could not bake.
		expect(result.failures).toEqual([]);
		expect(logs.filter((entry) => /E1101|E1404/.test(entry))).toEqual([]);
		expect(logs.filter((entry) => entry.includes('the grading values could not bake'))).toEqual([]);

		// The ungraded scene draws its grey marker.
		expect(brightness(result.plain)).toBeGreaterThan(40);
		expect(isWarm(result.plain)).toBe(false);

		// The first graded scene draws warmer than the ungraded one, and the second draws that same
		// grade: its table was baked again after the swap freed the first.
		expect(isWarm(result.gradeOnce)).toBe(true);
		expect(gap(result.plain, result.gradeOnce)).toBeGreaterThan(16);
		expect(isWarm(result.gradeTwice)).toBe(true);
		expect(gap(result.gradeOnce, result.gradeTwice)).toBeLessThanOrEqual(4);

		// The ungraded scene between them draws like the ungraded scene at the start, and the scene
		// after the second grade draws without the grade.
		expect(gap(result.plain, result.afterGrade)).toBeLessThanOrEqual(4);
		expect(gap(result.plain, result.final)).toBeLessThanOrEqual(4);
	});
