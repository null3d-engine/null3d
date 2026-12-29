// A card whose leaves let light through is as bright as its mesh when the sun stands behind the tree,
// where a card without that light is too dark. The trunk lets no light through. The page draws a round
// crown of loose leaves on a trunk, as its mesh and as its card. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 60_000;
const WIDTH = 320;
const HEIGHT = 240;
/** The rows that hold the bare trunk alone, under the crown. */
const TRUNK_ROWS = [155, 185] as const;
/** Each sun's place, as the sketch names it: the way its light meets the card. */
const SUNS = [
	['sun behind the viewer', 0],
	['sun at the side', 90],
	['sun behind the tree', 180],
] as const;

/** The linear light of the page's picture with these switches: of all of it, and of the bare trunk. */
async function light(page: Page, gpu: string, switches: string) {
	const sketch = encodeURIComponent(
		`/tests/pages/sketches/impostor-leaf-light-sketch.ts?${switches}`,
	);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	let all = 0;
	let trunk = 0;
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			const at = (y * WIDTH + x) * 4;
			const value = [0, 1, 2].reduce(
				(sum, c) => sum + ((pixels[at + c] as number) / 255) ** 2.2,
				0,
			);
			all += value;
			if (y >= TRUNK_ROWS[0] && y < TRUNK_ROWS[1]) trunk += value;
		}
	return { all, trunk };
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [name, sun] of SUNS)
		test(`impostor-leaf-light: a card glows against the sun as its mesh does with the ${name} on ${gpu}`, async ({
			page,
		}) => {
			// Three page loads, each waiting at most PAGE_MS.
			test.setTimeout(3 * PAGE_MS);
			const mesh = await light(page, gpu, `sun=${sun}&as=mesh`);
			const card = await light(page, gpu, `sun=${sun}`);
			const plain = await light(page, gpu, `sun=${sun}&through=off`);
			const [lit, dark] = [card.all / mesh.all, plain.all / mesh.all];
			console.log(
				`LEAF ${gpu} ${name}: card ${lit.toFixed(2)} of the mesh's light, without the leaves' light ${dark.toFixed(2)}, trunk ${mesh.trunk.toFixed(2)} ${card.trunk.toFixed(2)} ${plain.trunk.toFixed(2)}`,
			);
			expect.soft(lit, name).toBeGreaterThan(0.75);
			expect.soft(lit, name).toBeLessThan(1.25);
			if (sun === 180) expect.soft(dark, `${name}, no light through`).toBeLessThan(0.5);
			expect.soft(card.trunk, `${name} trunk shows`).toBeGreaterThan(0.1);
			expect.soft(Math.abs(card.trunk / plain.trunk - 1), `${name} trunk`).toBeLessThan(0.02);
		});
