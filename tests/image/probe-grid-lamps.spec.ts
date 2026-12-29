// A lit emissive window behind the camera lights a white wall only through the probe grid. The
// scene has no ambient, hemisphere or directional light and zero environment radiance, so the
// grid's fixed emissive bounce is the only light that reaches the wall. The test covers plain
// and live grids on WebGPU and WebGL2. The later-bounce case places a floor outside the grid's box:
// the grid gives it no light, and screen-space bounce light from the lit wall must light it.
import { expect, type Page, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/probe-grid-lamps-sketch.ts';

/** The mean linear light of the middle columns between two rows. */
function regionLight(pixels: Uint8Array, fromRow: number, toRow: number): number {
	let sum = 0;
	let count = 0;
	for (let row = Math.ceil(HEIGHT * fromRow); row < Math.floor(HEIGHT * toRow); row++)
		for (let column = Math.floor(WIDTH * 0.3); column < Math.floor(WIDTH * 0.7); column++) {
			const value = (pixels[4 * (row * WIDTH + column) + 1] ?? 0) / 255;
			sum += value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
			count++;
		}
	return sum / count;
}

const wallLight = (pixels: Uint8Array) => regionLight(pixels, 0.3, 0.7);
const floorLight = (pixels: Uint8Array) => regionLight(pixels, 0.78, 0.95);

async function draw(page: Page, query: string, variant: string): Promise<Uint8Array> {
	const sketch = encodeURIComponent(`${SKETCH}?${variant}`);
	const path = `image.html?${query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

const PATHS = {
	'webgpu, High': 'gpu=webgpu&preset=high',
	'compat, High': 'gpu=compat&preset=high',
	'webgl2, High': 'gpu=webgl2&preset=high',
};

for (const [name, query] of Object.entries(PATHS)) {
	for (const live of [false, true]) {
		test(`a lit window lights a wall through a ${live ? 'live' : 'plain'} probe grid, ${name}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const variant = live ? 'live' : '';
			const off = wallLight(await draw(page, query, `${variant}&off`));
			const dark = wallLight(await draw(page, query, `${variant}&dark`));
			const lit = wallLight(await draw(page, query, variant));
			console.log(
				`${name} ${live ? 'live' : 'plain'}: off ${off.toFixed(5)}, dark ${dark.toFixed(5)}, lit ${lit.toFixed(5)}`,
			);
			expect(off).toBeLessThan(0.002);
			expect(dark).toBeLessThan(0.002);
			expect(lit).toBeGreaterThan(0.005);
			expect(lit).toBeGreaterThan(dark + 0.005);
		});
	}
}

// Compatibility mode has no screen-space bounce light, so it is left out of this path.
for (const [name, query] of Object.entries(PATHS)) {
	if (name.startsWith('compat')) continue;
	test(`screen-space bounce light carries a live grid's window bounce further, ${name}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const grid = await draw(page, query, 'live&later');
		const bounced = await draw(page, query, 'live&later&bounce');
		const gridFloor = floorLight(grid);
		const bouncedFloor = floorLight(bounced);
		const gridWall = wallLight(grid);
		console.log(
			`${name}: wall ${gridWall.toFixed(5)}, floor ${gridFloor.toFixed(5)}, with screen bounce ${bouncedFloor.toFixed(5)}`,
		);
		expect(gridWall).toBeGreaterThan(0.005);
		expect(gridFloor).toBeLessThan(0.002);
		expect(bouncedFloor).toBeGreaterThan(0.002);
	});
}

for (const [name, query] of Object.entries(PATHS)) {
	test(`instanced multi-material and same-material batches light a wall, ${name}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		for (const variant of ['instanced', 'instancedSame']) {
			const off = wallLight(await draw(page, query, `${variant}&off`));
			const dark = wallLight(await draw(page, query, `${variant}&dark`));
			const lit = wallLight(await draw(page, query, variant));
			console.log(
				`${name} ${variant}: off ${off.toFixed(5)}, dark ${dark.toFixed(5)}, lit ${lit.toFixed(5)}`,
			);
			expect(off).toBeLessThan(0.002);
			expect(dark).toBeLessThan(0.002);
			expect(lit).toBeGreaterThan(0.005);
			expect(lit).toBeGreaterThan(dark + 0.005);
		}
	});
}

for (const [name, query] of Object.entries(PATHS)) {
	test(`a real blocker hides a point light’s bounce from the probe grid, ${name}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const off = wallLight(await draw(page, query, 'lamp&off'));
		const open = wallLight(await draw(page, query, 'lamp'));
		const blockedOff = wallLight(await draw(page, query, 'lamp&block&off'));
		const blocked = wallLight(await draw(page, query, 'lamp&block'));
		console.log(
			`${name} lamp: off ${off.toFixed(5)}, open ${open.toFixed(5)}, blocked off ${blockedOff.toFixed(5)}, blocked ${blocked.toFixed(5)}`,
		);
		const openBounce = open - off;
		const blockedBounce = blocked - blockedOff;
		expect(openBounce).toBeGreaterThan(0.002);
		expect(blockedBounce).toBeLessThan(0.001);
		expect(openBounce - blockedBounce).toBeGreaterThan(0.004);
	});
}
