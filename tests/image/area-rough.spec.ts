// The area lights' rough diffuse rule on WebGPU, in compatibility mode and on WebGL2: a rough
// matte floor is brighter than a smooth one for a light beside the camera, darker for a light
// beyond it, and nearly equal for a wide light overhead, for a rectangle and a tube. The floor
// has no shine, so the difference is the diffuse rule alone.
import { expect, type Page, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const WIDTH = 160;
const HEIGHT = 120;
const SKETCH = '/tests/pages/sketches/area-rough-sketch.ts';

async function draw(
	page: Page,
	query: string,
	rough: boolean,
	kind: string,
	side: string,
	extra = '',
) {
	const sketch = encodeURIComponent(
		`${SKETCH}?rough=${rough ? 1 : 0}&kind=${kind}&side=${side}${extra}`,
	);
	const path = `image.html?${query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

/** The mean linear light of the picture's values, as the camera encodes them as sRGB. */
function meanLight(pixels: Uint8Array): number {
	let sum = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		const value = (pixels[i] ?? 0) / 255;
		sum += value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	}
	return sum / (pixels.length / 4);
}

function changedShare(a: Uint8Array, b: Uint8Array): number {
	let changed = 0;
	for (let i = 0; i < a.length; i += 4)
		if (
			Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 1 ||
			Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) > 1 ||
			Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) > 1
		)
			changed++;
	return changed / (a.length / 4);
}

const PATHS = [
	['webgpu, high', 'gpu=webgpu&preset=high'],
	['webgpu, medium', 'gpu=webgpu&preset=medium'],
	['compat, high', 'gpu=compat&preset=high'],
	['compat, medium', 'gpu=compat&preset=medium'],
	['webgl2, high', 'gpu=webgl2&preset=high'],
	['webgl2, medium', 'gpu=webgl2&preset=medium'],
] as const;

for (const [pathName, query] of PATHS) {
	for (const [kind, side, low, high] of [
		['rect', 'near', 1.25, 1.37],
		['rect', 'far', 0.7, 0.8],
		['rect', 'overhead', 0.99, 1.01],
		['tube', 'near', 1.24, 1.33],
		['tube', 'far', 0.86, 0.92],
	] as const) {
		const relation = side === 'near' ? 'more' : side === 'far' ? 'less' : 'about the same';
		test(`a ${kind} light lights a rough floor ${relation} ${side === 'overhead' ? 'as' : 'than'} a smooth one, ${pathName}`, async ({
			page,
		}) => {
			test.setTimeout(180_000);
			const smoothImage = await draw(page, query, false, kind, side);
			const roughImage = await draw(page, query, true, kind, side);
			const smooth = meanLight(smoothImage);
			const roughLight = meanLight(roughImage);
			expect(smooth).toBeGreaterThan(0.02);
			const ratio = roughLight / smooth;
			console.log(
				`${pathName} ${kind} ${side}: smooth ${smooth.toFixed(3)}, rough ${roughLight.toFixed(3)}, ratio ${ratio.toFixed(3)}`,
			);
			expect(ratio).toBeGreaterThan(low);
			expect(ratio).toBeLessThan(high);
			expect(changedShare(smoothImage, roughImage)).toBeGreaterThan(0.15);
		});
	}
}

for (const [pathName, query] of PATHS.filter(([name]) => name.endsWith('high'))) {
	test(`a dielectric shine on a grazing floor takes its reflected share from the diffuse light, ${pathName}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const matte = await draw(page, query, false, 'rect', 'overhead', '&view=grazing');
		const shiny = await draw(page, query, false, 'rect', 'overhead', '&view=grazing&spec=1');
		const matteLight = meanLight(matte);
		const shinyLight = meanLight(shiny);
		const ratio = shinyLight / matteLight;
		console.log(
			`${pathName} grazing shine: matte ${matteLight.toFixed(3)}, shiny ${shinyLight.toFixed(3)}, ratio ${ratio.toFixed(3)}`,
		);
		expect(matteLight).toBeGreaterThan(0.02);
		expect(ratio).toBeGreaterThan(0.25);
		expect(ratio).toBeLessThan(0.7);
		expect(changedShare(matte, shiny)).toBeGreaterThan(0.2);
	});
}
