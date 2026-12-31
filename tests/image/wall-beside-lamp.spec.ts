// A wall that passes a lamp keeps its whole shadow. The wall is long, and part of it lies behind the
// lamp, so its two triangles cross the plane where the lamp's view begins. The GPU must cut them
// there. A caster shader that pushes such corners onto the plane, as the sun's maps need, bends the
// triangles and loses most of the shadow. The same wall in small triangles shows what is right,
// since few of those cross the plane. On every GPU path.
import { expect, type Page, test } from '@playwright/test';
import { differentShare } from '../lib/images.ts';
import { pageResult } from '../lib/page-result.ts';
import { CHANNEL } from '../lib/setting-switch.ts';

/** The wall's cells on each side in the picture that shows what is right. */
const SMALL = 48;
/** The share of pixels that may differ: a few along the shadow's edge. */
const MOST = 0.005;

async function drawn(page: Page, tier: string, cut: number): Promise<Buffer> {
	const sketch = encodeURIComponent(`/tests/pages/sketches/wall-beside-lamp-sketch.ts?cut=${cut}`);
	await page.goto(`image.html?gpu=${tier}&hold=0&size=320x320&sketch=${sketch}`);
	const result = await pageResult<{ error?: string; pixels: string }>(page, 30_000);
	expect(result.error).toBeUndefined();
	return Buffer.from(result.pixels, 'base64');
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`a wall of two triangles beside a lamp casts the shadow of a fine one on ${tier}`, async ({
		page,
	}) => {
		const [coarse, fine] = [await drawn(page, tier, 1), await drawn(page, tier, SMALL)];
		expect(differentShare(coarse, fine, CHANNEL)).toBeLessThan(MOST);
	});
