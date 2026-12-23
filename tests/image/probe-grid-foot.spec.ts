// The screen's bounce light beside a light probe grid with a live bounce (D-284, D-507).
//
// At the foot of a white wall on open ground, the grid alone lies within 1 percent of exact rays.
// The screen's light answers directions there that the grid's bounce answers too, so the two
// together must give the grid's light. If the screen's light also takes the place of the sky, the
// foot is a seventh to a fifth too dark. If it takes the place of its own share of the bounce alone, the ground
// is 6 to 10 percent too bright. The limit fails both.
//
// The second test draws a face that turns away from a bright panel under an almost dark sky. A
// probe's few coefficients give that face less than no light. With no floor at zero, the face loses
// its ambient light and turns black.
import { expect, type Page, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/probe-grid-foot-sketch.ts';
/** The most that the light of a surface may move, as a share of it. */
const LIMIT = 0.05;

/** The sketch's camera: its place, and the point that it looks at. */
const EYE = [0, 3, 6] as const;
const TARGET = [0, 1, 0] as const;
const HALF_VIEW = Math.tan((25 * Math.PI) / 180);

/** The pixel at which the camera sees a point of the plane that the camera looks along. */
function pixelRow(y: number, z: number): number {
	const [dy, dz] = [TARGET[1] - EYE[1], TARGET[2] - EYE[2]];
	const length = Math.hypot(dy, dz);
	const [forwardY, forwardZ] = [dy / length, dz / length];
	const [py, pz] = [y - EYE[1], z - EYE[2]];
	const depth = py * forwardY + pz * forwardZ;
	const up = py * -forwardZ + pz * forwardY;
	return (0.5 - up / (depth * HALF_VIEW * 2)) * HEIGHT;
}

/** The mean linear light of the picture's middle columns between two rows. */
function band(pixels: Uint8Array, from: number, to: number): number {
	let sum = 0;
	let count = 0;
	for (let row = Math.ceil(Math.min(from, to)); row < Math.floor(Math.max(from, to)); row++)
		for (let column = WIDTH * 0.45; column < WIDTH * 0.55; column++) {
			const value = (pixels[4 * (row * WIDTH + column) + 1] ?? 0) / 255;
			sum += value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
			count++;
		}
	expect(count).toBeGreaterThan(100);
	return sum / count;
}

async function draw(page: Page, query: string, variant: string): Promise<Uint8Array> {
	const sketch = encodeURIComponent(`${SKETCH}?${variant}`);
	const path = `image.html?${query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

const PATHS = {
	'webgpu, High': 'gpu=webgpu&preset=high',
	'webgpu, Ultra': 'gpu=webgpu&preset=ultra',
	'compat, High': 'gpu=compat&preset=high',
	'webgl2, High': 'gpu=webgl2&preset=high',
	'webgl2, Medium': 'gpu=webgl2&preset=medium',
};

for (const [name, query] of Object.entries(PATHS)) {
	test(`the screen's bounce light keeps a wall's foot as bright as a live grid makes it, ${name}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const alone = await draw(page, query, 'alone');
		const both = await draw(page, query, 'both');
		const moved = (from: number, to: number) => band(both, from, to) / band(alone, from, to) - 1;
		const wall = moved(pixelRow(0.25, 0), pixelRow(1, 0));
		const ground = moved(pixelRow(0, 0.25), pixelRow(0, 1));
		console.log(
			`${name}: the wall's foot moves ${(wall * 100).toFixed(1)}%, the ground ${(ground * 100).toFixed(1)}%`,
		);
		expect(Math.abs(wall)).toBeLessThan(LIMIT);
		expect(Math.abs(ground)).toBeLessThan(LIMIT);
		// The 8-bit path of compatibility mode has no bounce light from the screen, so the two
		// pictures are the same there. Everywhere else the light must draw, or the test shows nothing.
		expect(Buffer.from(both).equals(Buffer.from(alone))).toBe(name.startsWith('compat'));
	});
}

for (const [name, query] of Object.entries(PATHS)) {
	if (!name.endsWith('High')) continue;
	test(`a live grid takes no light from a face that turns away from a bright panel, ${name}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const off = await draw(page, query, 'dark&off&alone');
		const grid = await draw(page, query, 'dark&alone');
		const face = [pixelRow(1.6, 0.25), pixelRow(0.4, 0.25)] as const;
		const change = band(grid, ...face) / band(off, ...face) - 1;
		console.log(`${name}: the grid changes the face by ${(change * 100).toFixed(1)}%`);
		expect(band(off, ...face)).toBeGreaterThan(0.01);
		// The grid hides a little of the faint sky, and nothing of the ambient light.
		expect(change).toBeGreaterThan(-LIMIT);
	});
}
