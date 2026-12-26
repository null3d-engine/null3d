// A bump that a normal map draws must be bright on the side that faces the light, on every GPU path
// and however the map lies on the mesh. Pixel rows count down on WebGPU and up on WebGL2, so a
// shader that builds the map's directions from screen changes alone lights the wrong side: the
// right one on WebGPU, and the lower one on WebGL2. The page draws four domes lit from the upper
// left, and the test compares the two halves of each. On the back of a square a dome is a hollow, so
// there the other half must be the bright one.
import { expect, type Page, test } from '@playwright/test';

const SKETCH = '/tests/pages/sketches/map-frame-sketch.ts';
const [WIDTH, HEIGHT] = [480, 270];
/** How the texture lies on each dome, from left to right. */
const LAYOUTS = ['as an image', 'mirrored sideways', 'mirrored up and down', 'turned'] as const;
/**
 * The least that a dome's lit half gives over its other half, as a ratio. A dome lit from the right
 * side measures 1.16 to 1.20 on every path, and one lit from the wrong side 0.87 to 0.90.
 */
const LEAST_LEAD = 1.08;
/** The least mean green of a dome, of 255, so an empty picture fails by its own check. */
const LEAST_LIGHT = 40;
/** A square's side and the distance between two, in pixels, from the page's camera. */
const [SIDE, STEP] = [
	(1.6 / (24 * Math.tan(Math.PI / 18))) * HEIGHT,
	(1.75 / (24 * Math.tan(Math.PI / 18))) * HEIGHT,
];

/** The held frame's pixels, as RGBA from the top left. */
async function held(page: Page, query: string): Promise<number[]> {
	const sketch = encodeURIComponent(`${SKETCH}?${query}`);
	await page.goto(
		`/tests/pages/image.html?sketch=${sketch}&hold=0.2&size=${WIDTH}x${HEIGHT}&preset=medium&${query}`,
	);
	await page.waitForFunction(
		() => (globalThis as { __null3dHold?: unknown }).__null3dHold !== undefined,
		undefined,
		{ timeout: 120_000 },
	);
	const result = await page.evaluate(
		() =>
			(
				globalThis as unknown as {
					__null3dHold: { ok: boolean; error?: string; pixels?: number[] };
				}
			).__null3dHold,
	);
	expect(result.ok, result.error ?? 'the page held its frame').toBe(true);
	if (!result.pixels) throw new Error('the held frame carried no pixels');
	return Array.from(result.pixels);
}

/**
 * Each dome's mean green, and how far its left half outshines its right one and its upper half its
 * lower one.
 */
function leads(pixels: number[]): { mean: number; left: number; upper: number }[] {
	return LAYOUTS.map((_, column) => {
		const middle = WIDTH / 2 + (column - 1.5) * STEP;
		const light = { left: 0, right: 0, upper: 0, lower: 0 };
		let count = 0;
		// The part inside the dome's rim.
		for (let y = -SIDE / 2; y < SIDE / 2; y++)
			for (let x = -SIDE / 2; x < SIDE / 2; x++) {
				if (Math.hypot(x, y) > SIDE * 0.45) continue;
				const at = (Math.floor(HEIGHT / 2 + y) * WIDTH + Math.floor(middle + x)) * 4;
				const value = pixels[at + 1] as number;
				count++;
				light[x < 0 ? 'left' : 'right'] += value;
				light[y < 0 ? 'upper' : 'lower'] += value;
			}
		return {
			mean: (light.left + light.right) / count,
			left: light.left / light.right,
			upper: light.upper / light.lower,
		};
	});
}

for (const [name, gpu] of [
	['WebGPU', 'gpu=webgpu'],
	['compatibility mode', 'gpu=compat'],
	['WebGL2', 'gpu=webgl2'],
] as const)
	for (const [material, side] of [
		['frame', 'front'],
		['frame', 'back'],
		['sway', 'front'],
		['sway', 'back'],
	] as const)
		test(`the ${material} material lights a mapped bump from the light's side, on the ${side}, on ${name}`, async ({
			page,
			browserName,
		}, info) => {
			test.skip(
				browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
				'the custom material builds take a while on a software GPU',
			);
			test.setTimeout(180_000);
			const found = leads(await held(page, `material=${material}&side=${side}&${gpu}`));
			for (const [column, { mean, left, upper }] of found.entries()) {
				expect(mean, `the light of the dome that lies ${LAYOUTS[column]}`).toBeGreaterThan(
					LEAST_LIGHT,
				);
				for (const [halves, lead] of [
					['left over right', left],
					['upper over lower', upper],
				] as const)
					expect(
						side === 'front' ? lead : 1 / lead,
						`${halves}, ${LAYOUTS[column]}`,
					).toBeGreaterThan(LEAST_LEAD);
			}
		});
