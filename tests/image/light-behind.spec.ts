// The light that reaches the back of a thin sheet from the surroundings follows the light probes, as
// the light on its front does: it is dark in a closed black room, and unchanged in the open. A sheet
// of the standard material and one of a custom material show only that light.
import { expect, type Page, test } from '@playwright/test';
import { type Image, imageOf } from '../lib/frame-pixels.ts';

const SKETCH = './sketches/light-behind-sketch.ts';
const image = (page: Page, gpu: string, query: string) =>
	imageOf(
		page,
		`scene.html?gpu=${gpu}&preset=high&hold=1&sketch=${encodeURIComponent(`${SKETCH}?${query}`)}`,
	);

/** The most that a channel may move in the open, from 0 to 1. */
const OPEN = 2 / 255;

/** The green of each sheet's pixels, away from its edges. */
function sheets({ width, height, rgb }: Image): number[][] {
	return [0.32, 0.68].map((middle) => {
		const greens: number[] = [];
		for (let y = Math.round(height * 0.42); y < height * 0.58; y++)
			for (let x = Math.round(width * (middle - 0.05)); x < width * (middle + 0.05); x++)
				greens.push(rgb[3 * (y * width + x) + 1] ?? 0);
		return greens;
	});
}
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [sky, light] of [
		['white', 'an even white sky'],
		['clouds', 'a cloudy sky'],
	] as const)
		test(`the light through a sheet follows the light probes under ${light}, on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const free = sheets(await image(page, gpu, `sky=${sky}`));
			for (const sheet of free) expect(mean(sheet)).toBeGreaterThan(0.3);
			for (const live of ['', '&live']) {
				const open = sheets(await image(page, gpu, `sky=${sky}&probes=open${live}`));
				for (const [k, sheet] of open.entries()) {
					const moved = sheet.map((green, p) => Math.abs(green - (free[k]?.[p] ?? 0)));
					expect(Math.max(...moved), `open${live}, sheet ${k}`).toBeLessThanOrEqual(OPEN + 1e-6);
				}
				const dark = sheets(await image(page, gpu, `sky=${sky}&probes=dark${live}`));
				for (const [k, sheet] of dark.entries())
					expect(mean(sheet), `dark${live}, sheet ${k}`).toBeLessThan(0.05);
			}
			const reflected = sheets(await image(page, gpu, `sky=${sky}&probes=reflection`));
			for (const [k, sheet] of reflected.entries())
				expect(mean(sheet), `the dark room's reflection probe, sheet ${k}`).toBeLessThan(0.05);
		});
