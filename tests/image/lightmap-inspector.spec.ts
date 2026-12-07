// The development-only light map inspector reads a light map's payloads as a bake wrote them,
// draws the radiance and the direction vectors, and reports the counts that find a stale or
// missing direction. The page (tests/pages/lightmap-inspector.ts) is in tests/pages, so no
// production engine bundle carries it. This test loads a deliberately bad direction payload, whose
// texels point down and include zero-length ones, and a direction file shorter than its metadata
// declares, and checks the counts, the fault marks and the warning codes that the loader's checks
// raise.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { radianceStats, readLightMap } from '@null3d/engine/light-map-stats';
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { REPO_ROOT } from '../lib/server.ts';

/** What the inspector publishes. */
interface InspectorResult {
	radiance: { width: number; height: number; encoding: string; bytes: number };
	direction?: { width: number; height: number; bytes: number; declaredBytes: number };
	nearBlack: number;
	minRadiance: number;
	texels: number;
	zero: number;
	zeroShare: number;
	zeroUnderLit: number;
	down: number;
	downShare: number;
	offUnit: number;
	badCells: number;
	warnings: { code: string; message: string }[];
	error?: string;
}

test('the inspector reports a direction payload that points down and has zero texels', async ({
	page,
}) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/bad-direction.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.radiance).toMatchObject({ width: 8, height: 8, encoding: 'rgb8', bytes: 192 });
	expect(result.direction).toMatchObject({ width: 8, height: 8, bytes: 192, declaredBytes: 192 });
	// The fixture has four zero texels, four up, four along +X and the rest down.
	expect([result.texels, result.zero, result.down]).toEqual([64, 4, 52]);
	expect(result.zeroShare).toBeCloseTo(4 / 64, 10);
	expect(result.downShare).toBeCloseTo(52 / 64, 10);
	// The page counts the near-black texels with the shared module, as the loader's report and the
	// asset tool do: the same count for the same file.
	const light = join(REPO_ROOT, 'tests/pages/assets/light');
	const metadata = readLightMap(readFileSync(join(light, 'bad-direction.json'), 'utf8'));
	const figures = radianceStats({
		bytes: new Uint8Array(readFileSync(join(light, metadata.radianceFile))),
		width: metadata.width,
		height: metadata.height,
		encoding: metadata.encoding,
		scale: metadata.scale,
	});
	expect([result.nearBlack, result.minRadiance]).toEqual([figures.nearBlack, figures.minRadiance]);
	expect(figures.nearBlack).toBeGreaterThan(0);
	// The four zero texels lie under the fixture's lit island, and every other texel is a unit vector.
	expect([result.zeroUnderLit, result.offUnit]).toEqual([4, 0]);
	// Each zero and each down texel is marked on the canvas.
	expect(result.badCells).toBe(56);
	// Without padding, the zero block resamples to one zero texel of the 4 x 4 direction level, under
	// lit radiance, so the loader's checks raise W1441.
	expect(result.warnings.map((warning) => warning.code)).toEqual(['W1441']);
	expect(result.warnings[0]?.message).toContain('1 of 16 texels of its 4 x 4 direction level');
});

test("the inspector counts the near-black texels after the file's scale", async ({ page }) => {
	// The same payloads at a scale of 0.004: the lit island's brightest channel, byte 180, falls
	// below the line, so every texel is near-black, where at scale 1 only the 48 zero texels are.
	await page.goto('lightmap-inspector.html?map=./assets/light/dark-scale.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect([result.nearBlack, result.texels]).toEqual([64, 64]);
	const light = join(REPO_ROOT, 'tests/pages/assets/light');
	const metadata = readLightMap(readFileSync(join(light, 'dark-scale.json'), 'utf8'));
	const payload = {
		bytes: new Uint8Array(readFileSync(join(light, metadata.radianceFile))),
		width: metadata.width,
		height: metadata.height,
		encoding: metadata.encoding,
	};
	expect(radianceStats({ ...payload, scale: metadata.scale }).nearBlack).toBe(64);
	expect(radianceStats({ ...payload, scale: 1 }).nearBlack).toBe(48);
});

test('the inspector raises no W1441 where the load’s padding fills the zero block', async ({
	page,
}) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/bad-direction.json&padding=8');
	const result = await pageResult<InspectorResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	// The file's own figures do not change with the load's padding.
	expect([result.zero, result.zeroUnderLit]).toEqual([4, 4]);
	expect(result.warnings).toEqual([]);
});

test('the inspector reports a direction file that does not match its declared size', async ({
	page,
}) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/bad-size.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	// The existing contract refuses the mismatch in every build, so the inspector shows E1434's
	// message rather than a warning.
	expect(result.error).toContain('holds 96 bytes');
	expect(result.error).toContain('8 x 8 texels');
});

test('the inspector reports no fault for a healthy map', async ({ page }) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/light-map.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.direction).toMatchObject({ width: 1, height: 1, bytes: 3, declaredBytes: 3 });
	expect([result.zero, result.down, result.badCells]).toEqual([0, 0, 0]);
	expect(result.warnings).toEqual([]);
});
