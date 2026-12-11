// Leaf thinning must add no step that the eye sees as a plant moves away. The card comparison page
// draws one Island plant alone, with shadows on High, over a range of distances in one load: once
// with its full leaves and once thinned from the default start. At each distance it sums the crown's
// mass, each pixel's darkness against the sky. Mass times distance squared stays level for a plant
// that does not change, so the full leaves' own largest move of it between neighbouring distances
// is the noise of drawing a crown a few dozen pixels wide. From one distance to the next, thinning's
// share of the full leaves' mass must move no more than that noise, and at every distance it must
// stay within a tenth of the full leaves' mass. The olive starts to thin at about 90 m and keeps
// about a tenth of its cards at 300 m.
import { expect, type Page, test } from '@playwright/test';

/** The distances of the sweep: near, far and step, in metres. */
const SWEEP = '30:300:10';
/** The most that thinning's mass may stray from the full leaves' at any distance, as a share. */
const MOST_DRIFT = 0.1;
/** The least step allowed, as a share, so a sweep whose full leaves hardly move is not too strict. */
const LEAST_STEP = 0.02;

interface Row {
	dist: number;
	mass: number;
	triangles: number;
}

/** The page's rows for one sweep of the olive, thinned from `thinning` pixels, 0 for none. */
async function sweep(page: Page, path: string, thinning: number): Promise<Row[]> {
	await page.goto(
		`/tests/pages/card-pair.html?mode=mesh&kind=olive&sweep=${SWEEP}&tilt=8&shadows=on&preset=high&thinning=${thinning}&${path}`,
	);
	await page.waitForFunction(
		() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined,
		undefined,
		{ timeout: 240_000 },
	);
	const result = (await page.evaluate(
		() => (globalThis as { __null3dResult?: unknown }).__null3dResult,
	)) as { ok: boolean; error?: string; rows?: Row[] };
	if (!result.ok || !result.rows) throw new Error(result.error ?? 'the page failed');
	return result.rows;
}

/** The largest move between neighbouring values, as a share of the earlier value. */
function largestStep(values: number[]): number {
	return values.reduce(
		(most, value, i) =>
			i > 0 ? Math.max(most, Math.abs(value / (values[i - 1] as number) - 1)) : most,
		0,
	);
}

for (const [name, path] of [
	['WebGPU', 'gpu=webgpu'],
	['WebGL2', 'gpu=webgl2'],
] as const)
	test(`thinned leaves keep the full leaves' mass with no step, on ${name}`, async ({
		page,
		browserName,
	}, info) => {
		test.skip(
			browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
			'the island models load slowly on a software GPU',
		);
		test.setTimeout(600_000);
		const full = await sweep(page, path, 0);
		const thin = await sweep(page, path, 12);
		expect(thin.map((row) => row.dist)).toEqual(full.map((row) => row.dist));
		const noise = Math.max(LEAST_STEP, largestStep(full.map((row) => row.mass * row.dist ** 2)));
		const share = thin.map((row, i) => row.mass / (full[i] as Row).mass);
		for (const [i, value] of share.entries()) {
			expect(Math.abs(value - 1), `at ${thin[i]?.dist} m`).toBeLessThanOrEqual(MOST_DRIFT);
			if (i > 0)
				expect(
					Math.abs(value - (share[i - 1] as number)),
					`from ${thin[i - 1]?.dist} m to ${thin[i]?.dist} m, against the full leaves' ${noise}`,
				).toBeLessThanOrEqual(noise);
		}
		// Thinning draws fewer triangles at the far end than the full leaves.
		expect((thin.at(-1) as Row).triangles).toBeLessThan((full.at(-1) as Row).triangles);
	});
