// The light that reaches the back of a thin sheet from the surroundings follows the light probes, as
// the light on its front does: it is dark in a closed black room, and unchanged in the open. A sheet
// of the standard material and one of a custom material show only that light.
//
// A sheet that divides a dark room from the day must glow on the room's side and stay dark on the
// other, also where it is in the bake itself or lies as a roof. A sheet close to a dark room's wall
// must stay dark. At the faded edge of the probes a sheet must show a part of both lights. The light
// through it must keep the sheet's own normal where its material bends the normal of the sky's
// light. A grid whose probes lean toward the front must take no light from the back.
import { expect, type Page, test } from '@playwright/test';
import { type Image, imageOf } from '../lib/frame-pixels.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = './sketches/light-behind-sketch.ts';
const image = (page: Page, gpu: string, query: string) =>
	imageOf(
		page,
		`scene.html?gpu=${gpu}&preset=high&hold=1&sketch=${encodeURIComponent(`${SKETCH}?${query}`)}`,
	);

/** The most that a channel may move in the open, from 0 to 1. */
const OPEN = 2 / 255;
/**
 * The least share of the open sky's light that a sheet shows from inside a dark room. A plain grid
 * holds only how much sky a probe sees, and not where, so an upright sheet shows half.
 */
const GLOWS = 0.4;
/** The same where some of the probes that light its back stand in the dark room. */
const GLOWS_BETWEEN = 0.3;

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

/** The mean light of each sheet, as shares of the light that `free` shows, before the display's curve. */
function shares(picture: Image, free: Image): number[] {
	const linear = (value: number) =>
		value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	const light = (of: Image) => sheets(of).map((sheet) => mean(sheet.map(linear)));
	const open = light(free);
	return light(picture).map((sheet, k) => sheet / (open[k] ?? 0));
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
	for (const [name, placed] of [
		['window', ''],
		['roof', '&roof'],
	] as const)
		test(`a ${name} between a dark room and the day shows the light of the side behind it, on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const free = await image(page, gpu, `sky=white${placed}`);
			for (const live of ['', '&live']) {
				for (const probes of ['curtain', 'paper']) {
					const picture = await image(page, gpu, `sky=white&probes=${probes}${placed}${live}`);
					for (const [k, lit] of shares(picture, free).entries())
						expect.soft(lit, `${probes}${live}, sheet ${k}`).toBeGreaterThan(GLOWS);
					const between = await image(
						page,
						gpu,
						`sky=white&probes=${probes}${placed}${live}&between`,
					);
					for (const [k, lit] of shares(between, free).entries())
						expect
							.soft(lit, `${probes}${live} between probes, sheet ${k}`)
							.toBeGreaterThan(GLOWS_BETWEEN);
				}
				for (const probes of ['shade', 'wall']) {
					const picture = await image(page, gpu, `sky=white&probes=${probes}${placed}${live}`);
					for (const [k, lit] of shares(picture, free).entries())
						expect.soft(lit, `${probes}${live}, sheet ${k}`).toBeLessThan(0.05);
				}
			}
		});

	test(`the light through a sheet fades at the edge of the probes, on ${gpu}`, async ({ page }) => {
		test.setTimeout(240_000);
		const free = await image(page, gpu, 'sky=white');
		for (const probes of ['shade', 'shade&live', 'reflection']) {
			const picture = await image(page, gpu, `sky=white&probes=${probes}&edge`);
			for (const [k, lit] of shares(picture, free).entries())
				expect.soft(Math.abs(lit - 0.5), `${probes}, sheet ${k}: ${lit}`).toBeLessThan(0.1);
		}
	});

	test(`the light through a sheet keeps the sheet's own normal, on ${gpu}`, async ({ page }) => {
		test.setTimeout(240_000);
		for (const query of ['', '&probes=curtain', '&probes=curtain&live', '&probes=lit-room']) {
			const [, own = []] = sheets(await image(page, gpu, `sky=white${query}`));
			const [, bent = []] = sheets(await image(page, gpu, `sky=white${query}&bent`));
			expect(mean(own), query).toBeGreaterThan(0.1);
			expect(Math.abs(mean(bent) - mean(own)), query).toBeLessThanOrEqual(OPEN);
		}
	});

	test(`a grid takes no light from the back of a sheet, on ${gpu}`, async ({ page }) => {
		const lamp = sheets(await image(page, gpu, 'lamp'));
		const spot = sheets(await image(page, gpu, 'lamp&probes=spot'));
		for (const [k, sheet] of spot.entries()) {
			expect(mean(lamp[k] ?? []), `sheet ${k}`).toBeGreaterThan(0.1);
			expect(mean(sheet), `sheet ${k}`).toBeGreaterThanOrEqual(mean(lamp[k] ?? []) - OPEN);
		}
	});
}
