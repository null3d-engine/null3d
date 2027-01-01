// Tinted shadows: a pane in the sun's path casts a shadow on a gray floor, tinted by the color that
// the pane lets through. The test measures the floor's linear light in the shadow and in the open on
// WebGL2, against the color that the material names. The manifest's `colored-shadows` pictures hold
// every kind of caster and light on each GPU path.
import { expect, type Page, test } from '@playwright/test';
import { type Image, imageOf, meanOf, project } from '../lib/frame-pixels.ts';
import { srgbToLinear } from '../lib/splat-cloud.ts';
import {
	ATTENUATION_COLOR,
	CAMERA,
	RED,
	sunShadowCenter,
	type Vec3,
} from '../pages/lib/colored-shadow-scene.ts';

const SKETCH = './sketches/colored-shadow-sketch.ts';

/** The frame of the colored-shadow sketch with `query` on WebGL2. */
async function shot(page: Page, query: string): Promise<Image> {
	const sketch = encodeURIComponent(`${SKETCH}?${query}`);
	return imageOf(page, `scene.html?gpu=webgl2&preset=high&hold=3&sketch=${sketch}`);
}

/** The pixels of a small square of `radius` pixels around a world point on the floor. */
function floorPatch(image: Image, point: Vec3, radius = 2): number[] {
	const at = project(CAMERA, point, image.width, image.height);
	const pixels: number[] = [];
	for (let y = Math.round(at.y) - radius; y <= Math.round(at.y) + radius; y++)
		for (let x = Math.round(at.x) - radius; x <= Math.round(at.x) + radius; x++)
			pixels.push(y * image.width + x);
	return pixels;
}

/** The mean linear color of the floor at `point`. */
function floorLight(image: Image, point: Vec3): Vec3 {
	const mean = meanOf(image, floorPatch(image, point));
	return [srgbToLinear(mean[0]), srgbToLinear(mean[1]), srgbToLinear(mean[2])];
}

/** The share of the direct light, per channel, that a tinted shadow lets through. */
function transmitted(lit: Vec3, opaque: Vec3, tinted: Vec3): Vec3 {
	const share = (c: number) => {
		const direct = lit[c]! - opaque[c]!;
		expect(direct, `the floor at channel ${c} has direct light to tint`).toBeGreaterThan(0.04);
		return (tinted[c]! - opaque[c]!) / direct;
	};
	return [share(0), share(1), share(2)];
}

test("a pane's sun shadow holds the color that the pane lets through", async ({ page }) => {
	test.setTimeout(240_000);
	const center = sunShadowCenter();
	const lit = floorLight(await shot(page, 'pane=none'), center);
	const opaque = floorLight(await shot(page, 'pane=opaque'), center);
	const red = floorLight(await shot(page, 'pane=red'), center);
	const thick = floorLight(await shot(page, 'pane=volume'), center);
	expect(Math.max(...opaque) - Math.min(...opaque), 'an opaque shadow is gray').toBeLessThan(0.02);
	const redShare = transmitted(lit, opaque, red);
	const thickShare = transmitted(lit, opaque, thick);
	for (let c = 0; c < 3; c++) {
		// Red glass tints the direct light by its linear color.
		expect.soft(redShare[c], `red glass, channel ${c}`).toBeGreaterThan(RED[c]! - 0.07);
		expect.soft(redShare[c], `red glass, channel ${c}`).toBeLessThan(RED[c]! + 0.07);
		// Twice the thickness over one distance raises the volume's color to the second power, so an
		// inverted ratio does not pass.
		const squared = ATTENUATION_COLOR[c]! ** 2;
		expect.soft(thickShare[c], `thick volume, channel ${c}`).toBeGreaterThan(squared - 0.07);
		expect.soft(thickShare[c], `thick volume, channel ${c}`).toBeLessThan(squared + 0.07);
	}
});
