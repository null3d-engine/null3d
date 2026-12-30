// The light on the settling leaves (@null3d/particles) on every GPU tier. The light that shines
// through a leaf has that leaf's own color, a leaf in the shadow of another object is dark, and a
// leaf takes the light of the probes around it. The leaves that a sketch lays lie where it wants them,
// on both of their sides, and only a loose one leaves its place in a gust.
import { expect, type Page, test } from '@playwright/test';
import { REFERENCE_ANTIALIAS_SWITCH } from '../../bench/lib/parity.ts';
import { type Image, imageOf } from '../lib/frame-pixels.ts';
import { srgbToLinear } from '../lib/splat-cloud.ts';

const SKETCH = './sketches/leaf-look-sketch.ts';
/** MSAA keeps each thin leaf's own color, which the tests count. FXAA would mix it with the sky's. */
const image = (page: Page, gpu: string, view: string, hold = 1) =>
	imageOf(
		page,
		`scene.html?gpu=${gpu}&preset=high&${REFERENCE_ANTIALIAS_SWITCH}&hold=${hold}&sketch=${encodeURIComponent(`${SKETCH}?view=${view}`)}`,
	);

type Color = [red: number, green: number, blue: number];
/** The pixels of the leaves in each half of the picture. The background is a pure blue. */
function leavesOf({ width, height, rgb }: Image): [left: Color[], right: Color[]] {
	const halves: [Color[], Color[]] = [[], []];
	for (let p = 0; p < width * height; p++) {
		const color = [0, 1, 2].map((c) => rgb[3 * p + c] ?? 0) as Color;
		if (color[2] > 0.5 && color[2] > 1.5 * Math.max(color[0], color[1])) continue;
		(p % width < width / 2 ? halves[0] : halves[1]).push(color);
	}
	return halves;
}

/** The mean green of a half's leaves in linear light, which stands for the light that they get. */
const light = (half: Color[]) =>
	half.reduce((sum, [, green]) => sum + srgbToLinear(green), 0) / half.length;

/**
 * The share of the free sky that the open half's leaves see beside the dark room. The room's wall is
 * 6 m long, reaches 2 m above and below the leaves, and stands 0 to 2 m from them. By its form
 * factor for a level surface it hides 16% to 48% of their sky, on the face and the underside alike,
 * and 32% as the mean over the pixels of the leaves.
 */
const SKY_BESIDE_ROOM = 0.68;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
	test(`light shines through each leaf in its own color, on ${gpu}`, async ({ page }) => {
		test.setTimeout(180_000);
		const pixels = leavesOf(await image(page, gpu, 'under')).flat();
		const share = (is: (color: Color) => boolean) => pixels.filter(is).length / pixels.length;
		// A red leaf is orange beside its veins, where its last green mixes in. The tan of
		// the undersides alone is less red than this limit, so a leaf that lost its color still fails.
		const red = share(([r, g]) => r > 1.3 * g);
		const green = share(([r, g]) => g > 1.15 * r);
		const found = `${pixels.length} pixels, ${red} red and ${green} green`;
		expect(red, found).toBeGreaterThan(0.25);
		expect(green, found).toBeGreaterThan(0.25);
		expect(red + green, found).toBeGreaterThan(0.9);
	});

	test(`laid leaves lie on both sides, and stay in a gust, on ${gpu}`, async ({ page }) => {
		test.setTimeout(240_000);
		const still = await image(page, gpu, 'laid');
		const [left, right] = leavesOf(still);
		const share = (is: (color: Color) => boolean) => left.filter(is).length / left.length;
		const back = share(([r, g]) => r > 1.6 * g);
		const face = share(([r, g]) => g > 1.6 * r);
		const found = `${left.length} and ${right.length} pixels, ${back} red and ${face} green`;
		expect(left.length, found).toBeGreaterThan(0.05 * still.width * still.height);
		expect(right.length, found).toBe(0);
		expect(back, found).toBeGreaterThan(0.35);
		expect(face, found).toBeGreaterThan(0.2);
		// Leaves that take the place of others that are gone look the same.
		expect((await image(page, gpu, 'laid&again=1')).rgb).toEqual(still.rgb);
		// The gust carries loose leaves away, and leaves that are not loose stay in place.
		const [loose] = leavesOf(await image(page, gpu, 'laid&gust=40&loose=1', 2));
		expect(loose.length / left.length).toBeLessThan(0.9);
		const [blown, gone] = leavesOf(await image(page, gpu, 'laid&gust=40', 2));
		expect(gone.length).toBe(0);
		expect(Math.abs(blown.length / left.length - 1)).toBeLessThan(0.05);
	});

	// The share of its light that the open half keeps, and the most that the dark one may keep. The
	// sky's light still reaches a leaf under the roof, and nothing reaches one in the closed room.
	for (const [name, view, without, keeps, most] of [
		['the shadow of a roof', 'shade', 'roof=off', 1, 0.6],
		['the dark that the light probes hold', 'grid', 'probes=off', SKY_BESIDE_ROOM, 0.05],
	] as const)
		test(`a leaf stands in ${name}, on ${gpu}`, async ({ page }) => {
			test.setTimeout(240_000);
			const [open, dark] = leavesOf(await image(page, gpu, view)).map(light) as [number, number];
			const [left, right] = leavesOf(await image(page, gpu, `${view}&${without}`)).map(light) as [
				number,
				number,
			];
			const found = JSON.stringify({ open, dark, left, right });
			// Without it, both halves are alike, so it alone makes the right one dark.
			expect(Math.abs(left - right) / left, found).toBeLessThan(0.1);
			expect(dark / right, found).toBeLessThan(most);
			expect(Math.abs(open / (keeps * left) - 1), found).toBeLessThan(0.15);
		});
}
