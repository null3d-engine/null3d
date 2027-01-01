// The shade that ambient occlusion and a capsule both find counts once: the darker of the two
// draws, not their product. A person accepts a still picture by eye and cannot tell the two apart,
// so this measures them. The blend is one state of the pipeline that every GPU path sets, and the
// manifest's pictures of the scene hold it on the others, so the check draws on WebGL2 alone.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** A wall whose base ambient occlusion darkens, and a capsule that stands in front of it. */
const SKETCH = '/tests/pages/sketches/capsule-shadows-sketch.ts?wall&near=1.35';

/** The mean channel of each pixel of the scene with `options`, out of 255. */
async function light(page: Page, options: string): Promise<Float32Array> {
	const sketch = encodeURIComponent(`${SKETCH}${options}`);
	await page.goto(
		`image.html?gpu=webgl2&hold=0&preset=high&occlusion=off&size=480x270&sketch=${sketch}`,
	);
	const result = await pageResult<{ error?: string; pixels: string }>(page, 60_000);
	expect(result.error).toBeUndefined();
	const bytes = Buffer.from(result.pixels, 'base64');
	return Float32Array.from(
		{ length: bytes.length / 4 },
		(_, k) =>
			(bytes.readUInt8(4 * k) + bytes.readUInt8(4 * k + 1) + bytes.readUInt8(4 * k + 2)) / 3,
	);
}

test('ambient occlusion and a capsule darken a shared surface once', async ({ page }) => {
	// Four pages, each with the wait of one.
	test.setTimeout(240_000);
	const plain = await light(page, '');
	const occluded = await light(page, '&ao');
	const shaded = await light(page, '&capsules');
	const both = await light(page, '&ao&capsules');
	let shared = 0;
	let excess = 0;
	let smaller = 0;
	plain.forEach((level, k) => {
		const ao = level - (occluded[k] as number);
		const capsule = level - (shaded[k] as number);
		if (ao <= 6 || capsule <= 4) return;
		shared++;
		excess += level - (both[k] as number) - Math.max(ao, capsule);
		smaller += Math.min(ao, capsule);
	});
	expect(shared, 'pixels that both darken').toBeGreaterThan(50);
	expect(
		excess / shared,
		`levels past the darker of the two, where a product adds nearly all of the smaller, ${(smaller / shared).toFixed(1)}`,
	).toBeLessThan((0.35 * smaller) / shared);
});
