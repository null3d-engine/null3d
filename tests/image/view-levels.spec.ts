// A mirror picks its levels of detail in its own pixels, on the three GPU paths. The test page counts
// the triangles that the frames draw without a mirror floor, and with it at each scale of the live
// setting (tests/pages/sketches/view-levels-sketch.ts). A mirror at the render size draws the levels
// that the camera draws. Each smaller mirror draws fewer triangles, both of meshes with levels and
// of crowns that thin their leaf cards. A lamp that covers a pixel or two of the camera's picture
// stays in a mirror of any size.
import { expect, type Page, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Result {
	error?: string;
	tier: string;
	levels: number;
	/** The triangles of a frame by the mirror's scale, with 0 for no mirror. */
	triangles: Record<string, number>;
}

/** The longest that one page may take to settle its triangle counts. */
const PAGE_MS = 180_000;

const PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu-compat' },
	{ path: 'webgl2', tier: 'webgl2' },
];

/**
 * The triangles of a frame without the mirror, and those that the mirror adds at each scale. The
 * camera's view draws no depth prepass, so it draws each object once, as a mirror does.
 */
async function drawn(page: Page, path: string, tier: string, meshes: string) {
	const light = SOFTWARE_GPU && meshes !== 'lamps' ? '&size=320x180' : '';
	const fewer = SOFTWARE_GPU && meshes === 'cards' ? '&instances=4' : '';
	await page.goto(`view-levels.html?gpu=${path}&case=${meshes}&prepass=off${light}${fewer}`);
	const { error, triangles, ...result } = await pageResult<Result>(page, PAGE_MS);
	expect(error).toBeUndefined();
	test.skip(result.tier !== tier, `this browser has no ${path}`);
	expect(result.levels).toBeGreaterThanOrEqual(2);
	const alone = triangles['0'] as number;
	const [whole, half, quarter] = ['1', '0.5', '0.25'].map(
		(scale) => (triangles[scale] as number) - alone,
	) as [number, number, number];
	console.log(`${path}, ${meshes}: ${alone} alone, mirrors ${whole}, ${half}, ${quarter}`);
	return { alone, whole, half, quarter };
}

for (const { path, tier } of PATHS) {
	for (const meshes of ['grids', 'cards'])
		testInOwnBrowser(
			`a smaller mirror of ${meshes} draws fewer triangles on ${path}`,
			async ({ page }) => {
				test.setTimeout(PAGE_MS);
				const { alone, whole, half, quarter } = await drawn(page, path, tier, meshes);
				// The camera also draws the floor and the last pass, which the mirror leaves out.
				expect(alone - whole).toBeGreaterThan(0);
				expect(alone - whole).toBeLessThan(10);
				expect(half).toBeLessThan(0.95 * whole);
				expect(quarter).toBeLessThan(0.95 * half);
			},
		);

	testInOwnBrowser(
		`far lamps keep their reflection in a smaller mirror on ${path}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			const { whole, half, quarter } = await drawn(page, path, tier, 'lamps');
			expect(whole).toBeGreaterThan(0);
			expect([half, quarter]).toEqual([whole, whole]);
		},
	);
}
