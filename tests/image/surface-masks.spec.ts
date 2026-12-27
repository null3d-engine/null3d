// The surface-mask rules (tests/pages/surface-masks.html) on every GPU path and across paths. Each
// rule must move its surface the way the rule names, its negative face must stay clear, turning the
// rules off must leave each masked plane equal to its control with the red occlusion shade still
// present, and the three GPU paths must hold the same picture.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface SurfaceMasksResult {
	error?: string;
	tier: string;
	failures: string[];
	on: Record<string, number[]>;
	off: Record<string, number[]>;
	back: Record<string, number[]>;
}

const RULES = ['moss', 'dirt', 'rust', 'wear'] as const;
const TO_TIER: Record<string, string> = {
	webgpu: 'webgpu',
	compat: 'webgpu-compat',
	webgl2: 'webgl2',
};
const TOLERANCE = 3;
const PATH_TOLERANCE = 5;
const luminance = (rgb: readonly number[]) =>
	0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);

async function capture(page: import('@playwright/test').Page, gpu: string) {
	await page.goto(`surface-masks.html?gpu=${gpu}`);
	const result = await pageResult<SurfaceMasksResult>(page, 60_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.tier).toBe(TO_TIER[gpu]);
	return result;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`surface masks layer moss, dirt, rust and wear, and turn off cleanly, on ${gpu}`, async ({
		page,
	}) => {
		const result = await capture(page, gpu);
		const { on, off, back } = result;
		for (const [k, rule] of RULES.entries()) {
			const masked = on[`${k}`] as number[];
			const control = on[`${k}-control`] as number[];
			if (rule === 'moss')
				expect(masked[1]! / masked[0]!).toBeGreaterThan(control[1]! / control[0]! + 0.08);
			if (rule === 'rust')
				expect(masked[0]! / masked[1]!).toBeGreaterThan(control[0]! / control[1]! + 0.12);
			if (rule === 'dirt') expect(luminance(masked)).toBeLessThan(luminance(control) * 0.95);
			if (rule === 'wear') expect(luminance(masked)).toBeGreaterThan(luminance(control) * 1.03);
			const negative = on[`${k}-negative`] as number[];
			const negativeControl = on[`${k}-negative-control`] as number[];
			for (let c = 0; c < 3; c++) {
				expect(Math.abs((negative[c] ?? 0) - (negativeControl[c] ?? 0))).toBeLessThanOrEqual(
					TOLERANCE,
				);
				expect(
					Math.abs((off[`${k}`]?.[c] ?? 0) - (off[`${k}-control`]?.[c] ?? 0)),
				).toBeLessThanOrEqual(TOLERANCE);
				expect(
					Math.abs((off[`${k}-negative`]?.[c] ?? 0) - (off[`${k}-negative-control`]?.[c] ?? 0)),
				).toBeLessThanOrEqual(TOLERANCE);
				expect(Math.abs((back[`${k}`]?.[c] ?? 0) - masked[c]!)).toBeLessThanOrEqual(TOLERANCE);
			}
		}
		// With the rules off, the red channel of the dirt mask still shades occlusion below an open
		// plain surface of the same orientation.
		expect(luminance(off['1'] as number[])).toBeLessThan(
			luminance(off['1-negative-control'] as number[]) * 0.9,
		);
	});

test('the three GPU paths draw the same surface mask picture', async ({ context }) => {
	const results = new Map<string, SurfaceMasksResult>();
	for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
		const page = await context.newPage();
		results.set(gpu, await capture(page, gpu));
		await page.close();
	}
	const base = results.get('webgpu') as SurfaceMasksResult;
	for (const gpu of ['compat', 'webgl2'] as const) {
		const other = results.get(gpu) as SurfaceMasksResult;
		for (const state of ['on', 'off', 'back'] as const)
			for (const key of Object.keys(base[state]))
				for (let c = 0; c < 3; c++)
					expect(
						Math.abs((base[state][key]?.[c] ?? 0) - (other[state][key]?.[c] ?? 0)),
						`${gpu} ${state} ${key} channel ${c}`,
					).toBeLessThanOrEqual(PATH_TOLERANCE);
	}
});
