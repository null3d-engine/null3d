// The probe grid's light must reach every lit surface, past a far area light and through the
// material features that the grid templates left out. The page draws one sphere and a floor lit by
// the grid alone, and the same scene without the grid, then each material feature in turn, and the
// plain surface with a rectangle light 100 m away that reaches nothing. It posts the mean of each
// of 8 x 6 blocks of each settled frame, so this test compares the grid's light block by block on
// all three GPU paths. It fails while a far area light or a coat, sheen, transmission, bump or
// parallax build drops the grid's light.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes; the fields are in tests/pages/grid-light-bug.ts. */
interface GridLightBugResult {
	tier: string;
	width: number;
	height: number;
	cases: {
		material: string;
		grid: boolean;
		area: boolean;
		mean: number;
		blocks: number[];
	}[];
}

const PATHS = [
	{ query: 'gpu=webgpu', tier: 'webgpu' },
	{ query: 'gpu=compat', tier: 'webgpu-compat' },
	{ query: 'gpu=webgl2', tier: 'webgl2' },
];

/** The materials that the page draws in turn. */
const MATERIALS = ['plain', 'coat', 'glass', 'bump', 'parallax'] as const;

/** The least mean difference between corresponding blocks that proves the grid lights a surface. */
const LEAST_GRID_STEPS = 3;

/** The most mean difference between the grid's light with the area light and without it. */
const MOST_AREA_STEPS = 1.5;

/** The mean of the blocks' absolute differences between two frames. */
function steps(a: number[], b: number[]): number {
	return (
		a.reduce((sum, value, block) => sum + Math.abs(value - (b[block] as number)), 0) / a.length
	);
}

for (const { query, tier } of PATHS) {
	test(`the probe grid lights every surface past an area light and a material feature on ${tier}`, async ({
		page,
	}) => {
		// The page starts twelve engines in turn, one per material and grid state, and a loaded
		// shard's SwiftShader can take much longer over that, so the limits hold a slow run.
		test.setTimeout(600_000);
		page.on('console', (m) => {
			if (m.text().includes('GRIDDBG')) console.log(m.text());
		});
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`grid-light-bug.html?${query}&preset=high`);
		const result = await pageResult<GridLightBugResult & { error?: string }>(page, 420_000);
		expect(result.error, 'the page started').toBeUndefined();
		expect(result.tier, 'the tier').toBe(tier);
		expect([result.width, result.height], 'the frame').toEqual([800, 600]);
		const find = (material: string, grid: boolean, area: boolean) => {
			const found = result.cases.find(
				(c) => c.material === material && c.grid === grid && c.area === area,
			);
			expect(found, `${material}, grid ${grid}, area ${area}`).toBeDefined();
			return found as GridLightBugResult['cases'][number];
		};
		const measured: Record<string, number> = {};
		for (const material of MATERIALS) {
			const lit = find(material, true, false);
			const dark = find(material, false, false);
			const gridSteps = steps(lit.blocks, dark.blocks);
			measured[material] = gridSteps;
			console.log(
				`${tier} ${material}: mean ${lit.mean.toFixed(1)} with the grid, ` +
					`${dark.mean.toFixed(1)} without it, ${gridSteps.toFixed(2)} steps`,
			);
		}
		const lit = find('plain', true, false);
		const withArea = find('plain', true, true);
		const areaSteps = steps(withArea.blocks, lit.blocks);
		const areaDark = steps(withArea.blocks, find('plain', false, true).blocks);
		console.log(
			`${tier} the far area light: ${areaSteps.toFixed(2)} steps from the grid's own light, ` +
				`${areaDark.toFixed(2)} from no grid`,
		);
		for (const material of MATERIALS)
			expect(measured[material] ?? 0, `${material}: the grid's light`).toBeGreaterThanOrEqual(
				LEAST_GRID_STEPS,
			);
		expect(areaSteps, 'the area light leaves the grid light alone').toBeLessThanOrEqual(
			MOST_AREA_STEPS,
		);
	});
}
