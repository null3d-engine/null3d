// A card's stored normal can point away from the eye, which stands a little off the picture's own
// view. A leaf shows its other side there, so its normal turns about. A solid part shows no such
// side, so its normal is mirrored to face the eye. The spec needs no reference picture: the stored
// normal points to the right and away from the viewer, and each rule gives its own light.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;
const SIZE = 64;

/** The linear light of the middle pixel of the card with these switches. */
async function light(page: Page, gpu: string, switches: string, pageSwitches = '') {
	const sketch = encodeURIComponent(
		`/tests/pages/sketches/impostor-normal-rule-sketch.ts?${switches}`,
	);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=${SIZE}x${SIZE}${pageSwitches}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const at = ((SIZE / 2) * SIZE + SIZE / 2) * 4 + 1;
	return ((Buffer.from(frame.pixels, 'base64')[at] as number) / 255) ** 2.2;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`impostor-normal-rule: a leaf turns about and a solid part is mirrored on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 2);
		const lit: Record<string, number> = {};
		for (const part of ['leaf', 'solid'])
			for (const sun of ['front', 'right'])
				lit[`${part} ${sun}`] = await light(page, gpu, `part=${part}&sun=${sun}`);
		console.log(
			`NORMAL ${gpu}: ${Object.entries(lit)
				.map(([name, value]) => `${name} ${value.toFixed(3)}`)
				.join(', ')}`,
		);
		// Both normals face the viewer in the end, so the sun at the viewer's side lights both.
		expect.soft(lit['leaf front']).toBeGreaterThan(0.1);
		expect.soft(lit['solid front']).toBeGreaterThan(0.1);
		// The leaf's other side faces left, away from the sun at the right. The solid part keeps
		// its side to the right.
		expect.soft(lit['leaf right']).toBeLessThan(0.05);
		expect.soft(lit['solid right']).toBeGreaterThan(0.1);
	});

test('impostor-normal-rule: the flat card shader draws the same picture on every tier', async ({
	page,
}) => {
	test.setTimeout(PAGE_MS * 4);
	for (const gpu of ['webgpu', 'compat', 'webgl2']) {
		const relief = await light(page, gpu, 'sun=right');
		// ?vertex-textures=off forces the flat card shader that Adreno WebGPU draws with.
		const flat = await light(page, gpu, 'sun=right', '&vertex-textures=off');
		expect(flat, `${gpu} flat light`).toBeCloseTo(relief, 6);
	}
});
