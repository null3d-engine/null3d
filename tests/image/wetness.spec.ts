// Wetness on standard materials (tests/pages/wetness.html) on every GPU path: rain darkens a
// porous surface and keeps its texture, porosity controls how much it darkens, a water level soaks
// the wall below it and damps a band above it, the film lowers roughness to a glossy film rather
// than plastic, and the weather add-on drives the same input as a hand-set wetness.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface WetnessResult {
	error?: string;
	tier: string;
	failures: string[];
	ambient: Record<string, number[]>;
	gloss: Record<string, number[]>;
}

const TO_TIER: Record<string, string> = {
	webgpu: 'webgpu',
	compat: 'webgpu-compat',
	webgl2: 'webgl2',
};
/** The levels of 8-bit color that a channel may differ by between two panels of the same shade. */
const TOLERANCE = 4;
const PATH_TOLERANCE = 5;
const luminance = (rgb: readonly number[]) =>
	0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);
const mean = (a: readonly number[], b: readonly number[]) => (luminance(a) + luminance(b)) / 2;

async function capture(page: import('@playwright/test').Page, gpu: string) {
	await page.goto(`wetness.html?gpu=${gpu}`);
	const result = await pageResult<WetnessResult>(page, 60_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.tier).toBe(TO_TIER[gpu]);
	return result;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`standard wetness darkens, glosses and follows a waterline on ${gpu}`, async ({ page }) => {
		const { ambient, gloss } = await capture(page, gpu);
		const at = (state: Record<string, number[]>, k: number, at: string) =>
			state[`${k}-${at}`] as number[];

		// The checker stays readable: both wet texels darken, and the dark one darkens more, so the
		// contrast remains without turning the texture flat.
		const dryLeft = luminance(at(ambient, 0, 'tex-left'));
		const dryRight = luminance(at(ambient, 0, 'tex-right'));
		const dryContrast = Math.abs(dryLeft - dryRight);
		const wetLeft = luminance(at(ambient, 1, 'tex-left'));
		const wetRight = luminance(at(ambient, 1, 'tex-right'));
		expect(dryContrast).toBeGreaterThan(30);
		expect(Math.abs(wetLeft - wetRight)).toBeGreaterThan(dryContrast * 0.4);
		expect(mean(at(ambient, 1, 'tex-left'), at(ambient, 1, 'tex-right'))).toBeLessThan(
			mean(at(ambient, 0, 'tex-left'), at(ambient, 0, 'tex-right')) * 0.85,
		);

		// Porosity 0 leaves the albedo alone under ambient light, and porosity 1 darkens more than
		// the surface's own 0.8.
		for (const spot of ['tex-left', 'tex-right'] as const)
			for (let c = 0; c < 3; c++)
				expect(
					Math.abs((at(ambient, 2, spot)[c] ?? 0) - (at(ambient, 0, spot)[c] ?? 0)),
					`porosity 0 ${spot} channel ${c}`,
				).toBeLessThanOrEqual(TOLERANCE);
		expect(mean(at(ambient, 3, 'tex-left'), at(ambient, 3, 'tex-right'))).toBeLessThan(
			mean(at(ambient, 1, 'tex-left'), at(ambient, 1, 'tex-right')) * 0.98,
		);

		// The waterline soaks the wall below it, damps a band above it and leaves the far wall dry.
		const dryBelow = luminance(at(ambient, 0, 'below'));
		const dryDamp = luminance(at(ambient, 0, 'damp'));
		const dryFar = luminance(at(ambient, 0, 'far'));
		const lineBelow = luminance(at(ambient, 4, 'below'));
		const lineDamp = luminance(at(ambient, 4, 'damp'));
		const lineFar = luminance(at(ambient, 4, 'far'));
		expect(lineBelow).toBeLessThan(dryBelow * 0.85);
		expect(lineDamp).toBeLessThan(dryDamp * 0.95);
		expect(lineDamp).toBeGreaterThan(lineBelow);
		for (let c = 0; c < 3; c++)
			expect(
				Math.abs((at(ambient, 4, 'far')[c] ?? 0) - (at(ambient, 0, 'far')[c] ?? 0)),
				`far above the water line channel ${c}`,
			).toBeLessThanOrEqual(TOLERANCE);
		expect(lineFar).toBeGreaterThan(lineDamp);

		// The rain amount darkens the whole panel, without a water line.
		expect(luminance(at(ambient, 1, 'far'))).toBeLessThan(dryFar * 0.85);

		// The weather add-on drives the same wetness: its rain, darken and waterline match the same
		// values set by hand.
		for (const spot of ['tex-left', 'tex-right', 'below', 'damp', 'far'] as const)
			for (let c = 0; c < 3; c++)
				expect(
					Math.abs((at(ambient, 6, spot)[c] ?? 0) - (at(ambient, 5, spot)[c] ?? 0)),
					`weather-driven ${spot} channel ${c}`,
				).toBeLessThanOrEqual(TOLERANCE);

		// A custom surface that replaces its base color after defaultSurface still takes wetness.
		const customDry = mean(at(ambient, 7, 'tex-left'), at(ambient, 7, 'tex-right'));
		const customWet = mean(at(ambient, 8, 'tex-left'), at(ambient, 8, 'tex-right'));
		expect(customWet).toBeLessThan(customDry * 0.97);

		// Wetness lowers roughness and never raises it: a surface smoother than the soaked
		// roughness keeps its highlight under the sun.
		const smoothDry = mean(at(gloss, 9, 'tex-left'), at(gloss, 9, 'tex-right'));
		const smoothWet = mean(at(gloss, 10, 'tex-left'), at(gloss, 10, 'tex-right'));
		expect(Math.abs(smoothWet - smoothDry)).toBeLessThanOrEqual(10);

		// Under a sun at the mirror angle the wet film's lower roughness gives a much brighter
		// highlight than the dry matte surface, with no albedo change (porosity 0).
		const dryGloss = mean(at(gloss, 0, 'tex-left'), at(gloss, 0, 'tex-right'));
		const wetGloss = mean(at(gloss, 2, 'tex-left'), at(gloss, 2, 'tex-right'));
		expect(wetGloss).toBeGreaterThan(dryGloss * 1.15);

		// The normal map stays on the wet surface: the two normals still light differently.
		const normalDry = Math.abs(
			luminance(at(gloss, 9, 'tex-left')) - luminance(at(gloss, 9, 'tex-right')),
		);
		const normalWet = Math.abs(
			luminance(at(gloss, 10, 'tex-left')) - luminance(at(gloss, 10, 'tex-right')),
		);
		expect(normalDry).toBeGreaterThan(4);
		expect(normalWet).toBeGreaterThan(normalDry * 0.4);
	});

test('the three GPU paths draw the same wetness picture', async ({ context }) => {
	const results = new Map<string, WetnessResult>();
	for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
		const page = await context.newPage();
		results.set(gpu, await capture(page, gpu));
		await page.close();
	}
	const base = results.get('webgpu') as WetnessResult;
	for (const gpu of ['compat', 'webgl2'] as const) {
		const other = results.get(gpu) as WetnessResult;
		for (const state of ['ambient', 'gloss'] as const)
			for (const key of Object.keys(base[state]))
				for (let c = 0; c < 3; c++)
					expect(
						Math.abs((base[state][key]?.[c] ?? 0) - (other[state][key]?.[c] ?? 0)),
						`${gpu} ${state} ${key} channel ${c}`,
					).toBeLessThanOrEqual(PATH_TOLERANCE);
	}
});
