// An environment from pixels lights a scene as an OpenEXR file of the same pixels does, on each GPU
// path: `assets.environmentFromData` against `assets.loadEnvironment`. The file holds 32-bit floats,
// so both give the engine the same light, and the frames must match with no reference picture. The
// mirrored pixels show that the comparison sees which way round the image lies. WebGPU runs every
// thread mode: the panorama worker starts from the page where the sketch runs in a worker, and from
// the sketch's own thread where it runs on the page, and the map reaches the thread that draws in
// each mode's own way. Compatibility mode and WebGL2 run the default mode.
import { expect, test } from '@playwright/test';
import { ENGINE_MODES, modeProblems, type ReportedMode } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';

interface Difference {
	mean: number;
	max: number;
}

interface Outcome {
	error?: string;
	tier: string;
	mode: ReportedMode;
	failures: string[];
	pixels: Difference;
	four: Difference;
	mirrored: Difference;
}

const RUNS = [
	...ENGINE_MODES.map((mode) => ({ gpu: 'webgpu', tier: 'webgpu', mode })),
	{ gpu: 'compat', tier: 'webgpu-compat', mode: ENGINE_MODES[0] },
	{ gpu: 'webgl2', tier: 'webgl2', mode: ENGINE_MODES[0] },
] as const;

for (const { gpu, tier, mode } of RUNS)
	test(`an environment from pixels lights a scene as a file of them does, on ${tier}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		await page.goto(`environment-data.html?gpu=${gpu}&tier=off&${mode.query}`);
		const result = await pageResult<Outcome>(page, 150_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect(modeProblems(result.mode, mode)).toEqual([]);
		expect(result.mirrored.mean).toBeGreaterThan(5);
		expect(result.pixels.max).toBeLessThanOrEqual(1);
		expect(result.four.max).toBeLessThanOrEqual(1);
		console.log(
			`${tier}, ${mode.name}: largest step ${result.pixels.max} with three numbers per pixel and ${result.four.max} with four; mirrored, a mean of ${result.mirrored.mean.toFixed(1)}`,
		);
	});
