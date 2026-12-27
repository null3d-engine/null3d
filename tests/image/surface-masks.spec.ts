// The surface-mask rules (tests/pages/surface-masks.html) on every GPU path. Each rule must move its
// surface the way the rule names, turning the rules off must leave every masked plane equal to its
// control, and turning them on again must restore the masked picture.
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
const TOLERANCE = 2;
const luminance = (rgb: readonly number[]) =>
	0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`surface masks layer moss, dirt, rust and wear, and turn off cleanly, on ${gpu}`, async ({
		page,
	}) => {
		await page.goto(`surface-masks.html?gpu=${gpu}`);
		const result = await pageResult<SurfaceMasksResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(TO_TIER[gpu]);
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
			for (let c = 0; c < 3; c++) {
				expect(
					Math.abs((off[`${k}`]?.[c] ?? 0) - (off[`${k}-control`]?.[c] ?? 0)),
				).toBeLessThanOrEqual(TOLERANCE);
				expect(Math.abs((back[`${k}`]?.[c] ?? 0) - masked[c]!)).toBeLessThanOrEqual(TOLERANCE);
			}
		}
	});
