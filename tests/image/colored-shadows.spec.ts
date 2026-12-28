// Tinted shadows: a pane that stands in the sun's or a lamp's path casts a shadow on a gray floor
// tinted by the color it transmits. The spec measures the floor's linear light in the shadow and in
// the open, with and without the pane, so the tinted shadow's per-channel light must match the
// transmitted color, an opaque pane must leave a gray shadow, and thin cloth and a volume must carry
// their color through. Every GPU tier draws the same tint, and the Low preset's sun cascades do too.
import { expect, type Page, test } from '@playwright/test';
import { type Image, imageOf, meanOf, project } from '../lib/frame-pixels.ts';
import { srgbToLinear } from '../lib/splat-cloud.ts';
import {
	ATTENUATION_COLOR,
	CAMERA,
	extraSunShadowCenter,
	lampShadowCenter,
	sunShadowCenter,
	TINTS,
	type Vec3,
} from '../pages/lib/colored-shadow-scene.ts';

const SKETCH = './sketches/colored-shadow-sketch.ts';

/** The frame of the colored-shadow sketch with `query` under `preset` on `gpu`. */
async function shot(page: Page, gpu: string, preset: string, query: string): Promise<Image> {
	const sketch = encodeURIComponent(`${SKETCH}?${query}`);
	return imageOf(
		page,
		`scene.html?gpu=${gpu}&preset=${preset}&hold=3&pointLightShadows&sketch=${sketch}`,
	);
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

/** The share of the direct light that reaches `point`, per channel, from its lit, opaque-shadowed and tinted-shadowed images. */
function transmitted(lit: Vec3, opaque: Vec3, tinted: Vec3): Vec3 {
	const share = (c: number) => {
		const direct = lit[c]! - opaque[c]!;
		expect(direct, `the floor at channel ${c} has direct light to tint`).toBeGreaterThan(0.04);
		return (tinted[c]! - opaque[c]!) / direct;
	};
	return [share(0), share(1), share(2)];
}

function expectChannels(actual: Vec3, expected: Vec3, tolerance: number, what: string): void {
	for (let c = 0; c < 3; c++)
		expect
			.soft(
				Math.abs(actual[c]! - expected[c]!),
				`${what}: channel ${c} is ${actual[c]!.toFixed(3)}, expected ${expected[c]!.toFixed(3)}`,
			)
			.toBeLessThan(tolerance);
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`colored shadows: a pane's sun shadow takes its transmitted color on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(300_000);
		const center = sunShadowCenter();
		const litImage = await shot(page, gpu, 'high', 'pane=none&light=sun');
		const opaqueImage = await shot(page, gpu, 'high', 'pane=opaque&light=sun');
		const blackImage = await shot(page, gpu, 'high', 'pane=tint&tint=black&light=sun');
		const lit = floorLight(litImage, center);
		const opaque = floorLight(opaqueImage, center);
		const black = floorLight(blackImage, center);
		// The open floor reads the same as the lit floor under the shadow's place.
		const open = floorLight(litImage, [2, 0, 1.5]);
		expectChannels(open, lit, 0.02, `${gpu}: open floor equals lit floor`);
		// An opaque pane leaves a gray shadow, and a black color leaves it unchanged.
		expect(Math.max(...opaque) - Math.min(...opaque), `${gpu}: opaque shadow is gray`).toBeLessThan(
			0.02,
		);
		expectChannels(black, opaque, 0.015, `${gpu}: black shadow transmission changes nothing`);
		// Each glass color tints the direct light by its linear color.
		for (const name of ['red', 'green', 'blue'] as const) {
			const tintedImage = await shot(page, gpu, 'high', `pane=tint&tint=${name}&light=sun`);
			const tinted = floorLight(tintedImage, center);
			const shares = transmitted(lit, opaque, tinted);
			expectChannels(shares, TINTS[name], 0.07, `${gpu}: ${name} glass sun shadow`);
		}
		// A masked, mapped pane exercises the cutout shadow map's tint path.
		const maskedImage = await shot(page, gpu, 'high', 'pane=masked&tint=red&light=sun');
		expectChannels(
			transmitted(lit, opaque, floorLight(maskedImage, center)),
			TINTS.red,
			0.07,
			`${gpu}: masked pane sun shadow`,
		);
		// An opaque caster keeps its gray shadow while the tint map draws for another pane.
		const extraCenter = extraSunShadowCenter();
		const extraBase = await shot(page, gpu, 'high', 'pane=none&extra=opaque&light=sun');
		const extraTint = await shot(page, gpu, 'high', 'pane=tint&tint=green&extra=opaque&light=sun');
		const extraGrey = floorLight(extraBase, extraCenter);
		expect(
			Math.max(...extraGrey) - Math.min(...extraGrey),
			`${gpu}: extra opaque shadow is gray`,
		).toBeLessThan(0.02);
		expectChannels(
			floorLight(extraTint, extraCenter),
			extraGrey,
			0.02,
			`${gpu}: opaque shadow stays gray while a tint map draws`,
		);
		// Thin cloth carries its tint in the shadow too.
		const clothImage = await shot(page, gpu, 'high', 'pane=cloth&light=sun');
		expectChannels(
			transmitted(lit, opaque, floorLight(clothImage, center)),
			TINTS.cloth,
			0.07,
			`${gpu}: cloth sun shadow`,
		);
		// A volume's color absorbs light by Beer's law along its thickness, over its distance.
		const volumeImage = await shot(page, gpu, 'high', 'pane=attenuate&light=sun');
		expectChannels(
			transmitted(lit, opaque, floorLight(volumeImage, center)),
			ATTENUATION_COLOR,
			0.07,
			`${gpu}: volume sun shadow at equal thickness and distance`,
		);
		// Twice the thickness over one distance raises the color to the second power, so an
		// inverted ratio does not pass.
		const thickImage = await shot(page, gpu, 'high', 'pane=attenuate&thickness=2&light=sun');
		const squared: Vec3 = [
			ATTENUATION_COLOR[0] ** 2,
			ATTENUATION_COLOR[1] ** 2,
			ATTENUATION_COLOR[2] ** 2,
		];
		expectChannels(
			transmitted(lit, opaque, floorLight(thickImage, center)),
			squared,
			0.07,
			`${gpu}: volume sun shadow at twice the thickness`,
		);
	});

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`colored shadows: the Low preset casts tinted sun shadows on ${gpu}`, async ({ page }) => {
		test.setTimeout(300_000);
		const center = sunShadowCenter();
		const lit = floorLight(await shot(page, gpu, 'low', 'pane=none&light=sun'), center);
		const opaque = floorLight(await shot(page, gpu, 'low', 'pane=opaque&light=sun'), center);
		const red = floorLight(await shot(page, gpu, 'low', 'pane=tint&tint=red&light=sun'), center);
		expectChannels(
			transmitted(lit, opaque, red),
			TINTS.red,
			0.07,
			`${gpu}: Low preset red sun shadow`,
		);
		// Low holds up to four shadow tiles, so a spot light casts a tinted shadow there too.
		const lampCenter = lampShadowCenter();
		const spotLit = floorLight(await shot(page, gpu, 'low', 'pane=none&light=spot'), lampCenter);
		const spotOpaque = floorLight(
			await shot(page, gpu, 'low', 'pane=opaque&light=spot'),
			lampCenter,
		);
		const spotRed = floorLight(
			await shot(page, gpu, 'low', 'pane=tint&tint=red&light=spot'),
			lampCenter,
		);
		expectChannels(
			transmitted(spotLit, spotOpaque, spotRed),
			TINTS.red,
			0.07,
			`${gpu}: Low preset red spot shadow`,
		);
	});

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`colored shadows: point and spot light shadows take the tint on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(300_000);
		const center = lampShadowCenter();
		for (const light of ['spot', 'point'] as const) {
			const lit = floorLight(await shot(page, gpu, 'high', `pane=none&light=${light}`), center);
			const opaque = floorLight(
				await shot(page, gpu, 'high', `pane=opaque&light=${light}`),
				center,
			);
			const red = floorLight(
				await shot(page, gpu, 'high', `pane=tint&tint=red&light=${light}`),
				center,
			);
			expectChannels(
				transmitted(lit, opaque, red),
				TINTS.red,
				0.07,
				`${gpu}: ${light} light red shadow`,
			);
		}
	});
