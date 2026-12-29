// A morphing mesh must draw, move and cast its shadow with each of 18 materials, on every GPU path, with and without the depth prepass. WebGL2 has shader builds of its own for each pair of
// morph targets and a material feature, and a missing build leaves the object out. The sketch lifts
// one square in each cell with its morph target. The spec reads the picture where each square rests,
// where it stands lifted, and where its shadow falls. It needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

const SIZE = 480;
/**
 * The sketch's cells, in its order: each square's material, whether it has a hole, and whether light
 * passes through it, which leaves less of the sun's light on its front.
 */
const CASES = [
	{ name: 'opaque' },
	{ name: 'cut out by coverage', hole: true },
	{ name: 'cut out by the hash', hole: true },
	{ name: 'blended' },
	{ name: 'clear coat' },
	{ name: 'thin, with vertex colors', thin: true },
	{ name: 'thin', thin: true },
	{ name: 'thin and cut out', thin: true, hole: true },
	{ name: 'transmission', thin: true },
	{ name: 'transmission and cut out', thin: true, hole: true },
	{ name: 'subsurface' },
	{ name: 'subsurface and cut out', hole: true },
	{ name: 'sheen' },
	{ name: 'normal map' },
	{ name: 'bump map and anisotropy' },
	{ name: 'displacement map' },
	{ name: 'unlit, in its display color', display: true },
	{ name: 'outlined', outlined: true },
];

/** The lighting that the scene never uses, so a software GPU builds its shaders in time. */
const LEFT_OUT =
	'local_lights,area_lights,environment,probes,screen_light,screen_reflections,shadow_catcher';

interface Frame {
	error?: string;
	tier: string;
	pixels: string;
}

/** Draws the scene, and gives the color at a place that the sketch names in meters, from 0 to 255. */
async function scene(page: Page, gpu: string, prepass: string, bare = false) {
	const sketch = `/tests/pages/sketches/morph-materials-sketch.ts${bare ? '?bare&view=levels' : ''}`;
	await page.goto(
		`image.html?gpu=${gpu}&prepass=${prepass}&preset=high&hold=0&size=${SIZE}x${SIZE}&leave-out=${LEFT_OUT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	expect(frame.tier).toBe(gpu === 'compat' ? 'webgpu-compat' : gpu);
	const pixels = Buffer.from(frame.pixels, 'base64');
	return (x: number, y: number) => {
		const [column, row] = [Math.round((x + 3) * 80), Math.round((3 - y) * 80)];
		const at = (row * SIZE + column) * 4;
		const [red, green, blue] = [0, 1, 2].map((k) => pixels[at + k]) as [number, number, number];
		return { red, green, blue };
	};
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`morph targets move each material and its shadow on ${gpu}`, async ({ page }) => {
		test.setTimeout(150_000);
		for (const prepass of ['on', 'off']) {
			const color = await scene(page, gpu, prepass);
			const wall = color(0, 0);
			CASES.forEach(({ name, hole, thin, display, outlined }, k) => {
				const what = `${name}, with the prepass ${prepass}`;
				const [x, rest] = [(k % 6) - 2.75, 1.5 - Math.floor(k / 6) * 2];
				const lifted = rest + 0.9;
				const [square, shadow] = [color(x + 0.09, lifted), color(x + 0.46, lifted)];
				expect.soft(square.red - square.green, `${what}: the square`).toBeGreaterThan(8);
				expect.soft(wall.green - square.green, `${what}: its color`).toBeGreaterThan(20);
				// The sun lights the fronts, so a square that light passes through is darker. A square whose
				// skin pass or lit pass draws it at rest loses its light too.
				if (thin) expect.soft(square.red, `${what}: the light passes`).toBeLessThan(180);
				else expect.soft(square.red, `${what}: the light stays`).toBeGreaterThan(190);
				// The tone curve would turn this color darker.
				if (display)
					expect.soft(square, `${what}: its color`).toMatchObject({ red: 255, green: 48 });
				if (outlined) {
					const [line, old] = [color(x + 0.2, lifted), color(x + 0.2, rest)];
					expect.soft(line.green - line.red, `${what}: the line`).toBeGreaterThan(150);
					expect.soft(old.green - old.red, `${what}: no line at rest`).toBeLessThan(8);
				}
				expect.soft(wall.green - shadow.green, `${what}: the shadow`).toBeGreaterThan(40);
				for (const [at, place] of [
					[color(x + 0.09, rest), 'where the square rests'],
					[color(x + 0.46, rest), 'where its shadow would rest'],
					...(hole
						? ([
								[color(x - 0.09, lifted), 'the hole'],
								[color(x + 0.28, lifted), "the shadow's hole"],
							] as const)
						: []),
				] as const)
					expect
						.soft(
							Math.abs(wall.green - at.green) + Math.abs(wall.red - at.red),
							`${what}: ${place}`,
						)
						.toBeLessThan(12);
			});
		}
	});

for (const gpu of ['webgpu', 'webgl2'])
	test(`the levels debug view shows each morphed mesh once, where it stands, on ${gpu}`, async ({
		page,
	}) => {
		const color = await scene(page, gpu, 'off', true);
		CASES.forEach(({ name }, k) => {
			const [x, rest] = [(k % 6) - 2.75, 1.5 - Math.floor(k / 6) * 2];
			// The base level's blue, on black.
			const square = color(x + 0.09, rest + 0.9);
			expect.soft(square.blue - square.red, `${name}: the square`).toBeGreaterThan(120);
			const old = color(x + 0.09, rest);
			expect.soft(old.red + old.green + old.blue, `${name}: at rest`).toBeLessThan(12);
		});
	});
