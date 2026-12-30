// The light reference for later bounces: a path-traced room open at the top under an even sky,
// compared with the engine's live probe grid of every bounce, alone and with the screen-space bounce
// light beside it. The reference reports the direct light, the first bounce and the later bounces
// apart (tests/lib/light-reference.ts). The white room measures the total light; the red and green
// room measures how each wall's colour reaches the floor beside it.
import { expect, type Page, test } from '@playwright/test';
import { COLOURED_ROOM, type Rgb, traceRoom, WHITE_ROOM } from '../lib/light-reference.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const WIDTH = 240;
const HEIGHT = 180;
const SKETCH = '/tests/pages/sketches/room-bounce-sketch.ts';
const EYE = [0, 6, 2.5] as const;
const TARGET = [0, 0, 0] as const;
const HALF_FOV = (55 * Math.PI) / 360;

type Vec3 = readonly [number, number, number];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
	const length = Math.hypot(...a);
	return [a[0] / length, a[1] / length, a[2] / length];
};

const FORWARD = unit(minus(TARGET, EYE));
const RIGHT = unit(cross(FORWARD, [0, 1, 0]));
const UP = cross(RIGHT, FORWARD);

/** The pixel of a floor point (x, 0, z) in the sketch's view. */
function pixelOf(x: number, z: number): [number, number] {
	const relative = minus([x, 0, z], EYE);
	const depth = dot(relative, FORWARD);
	const across = dot(relative, RIGHT) / (depth * Math.tan(HALF_FOV) * (WIDTH / HEIGHT));
	const up = dot(relative, UP) / (depth * Math.tan(HALF_FOV));
	return [Math.round((across * 0.5 + 0.5) * WIDTH), Math.round((0.5 - up * 0.5) * HEIGHT)];
}

/** The mean linear color of a square of pixels around a floor point. */
function lightAt(pixels: Uint8Array, x: number, z: number, radius = 3): Rgb {
	const [cx, cy] = pixelOf(x, z);
	let r = 0;
	let g = 0;
	let b = 0;
	let n = 0;
	for (let y = cy - radius; y <= cy + radius; y++)
		for (let col = cx - radius; col <= cx + radius; col++) {
			const at = 4 * (y * WIDTH + col);
			const decode = (value: number) => {
				const c = value / 255;
				return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
			};
			r += decode(pixels[at] ?? 0);
			g += decode(pixels[at + 1] ?? 0);
			b += decode(pixels[at + 2] ?? 0);
			n++;
		}
	return [r / n, g / n, b / n];
}

async function draw(page: Page, query: string, room: string, bounce: boolean) {
	const sketch = encodeURIComponent(`${SKETCH}?room=${room}&bounce=${bounce ? 1 : 0}`);
	const path = `image.html?${query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, 120_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

const WHITE_POINTS = [
	[0, 0],
	[-2.2, 0],
	[2.2, 0],
	[0, -2.2],
	[0, 2.2],
] as const;
/** Every path draws these rooms alike, and `bounce.spec.ts` covers the bounce light on each. */
const query = 'gpu=webgl2&preset=high';

test("the white room's floor takes the light of every bounce", async ({ page }) => {
	test.setTimeout(240_000);
	const grid = await draw(page, query, 'white', false);
	const both = await draw(page, query, 'white', true);
	const mean = { grid: 0, both: 0, first: 0, total: 0 };
	for (const [x, z] of WHITE_POINTS) {
		const ref = traceRoom(WHITE_ROOM, x, z, 32_768, 3, [1, 1, 1]);
		mean.grid += lightAt(grid, x, z)[0] / WHITE_POINTS.length;
		mean.both += lightAt(both, x, z)[0] / WHITE_POINTS.length;
		mean.first += (ref.direct[0] + ref.once[0]) / WHITE_POINTS.length;
		mean.total += ref.total[0] / WHITE_POINTS.length;
	}
	console.log(
		`white means: grid ${mean.grid.toFixed(3)}, with the screen's light ${mean.both.toFixed(3)}, exact ${mean.total.toFixed(3)}, of which ${mean.first.toFixed(3)} with one bounce`,
	);
	// The grid gives more than exact light with one bounce holds, and no more than all of it.
	expect(mean.grid).toBeGreaterThan(mean.first * 1.05);
	expect(mean.grid / mean.total).toBeGreaterThan(0.88);
	expect(mean.grid / mean.total).toBeLessThan(1.04);
	// The screen's light takes the place of the grid's own, so the two do not add up.
	expect(Math.abs(mean.both - mean.grid)).toBeLessThan(0.03);
});

test("a red wall and a green wall colour the floor's light through every bounce", async ({
	page,
}) => {
	test.setTimeout(240_000);
	const grid = await draw(page, query, 'colour', false);
	const both = await draw(page, query, 'colour', true);
	for (const [x, own, other] of [
		[-2.4, 0, 1],
		[2.4, 1, 0],
	] as const) {
		const ref = traceRoom(COLOURED_ROOM, x, 0, 32_768, 5, [1, 1, 1]);
		const plain = lightAt(grid, x, 0);
		const all = lightAt(both, x, 0);
		const shown = (light: Rgb) => light.map((v) => v.toFixed(3)).join(', ');
		console.log(
			`colour ${x}: grid ${shown(plain)}, with the screen's light ${shown(all)}, exact ${shown(ref.total)}`,
		);
		// More of the wall's own color than exact light with one bounce holds, and no more than all.
		const first = ref.direct[own] + ref.once[own];
		for (const light of [plain, all]) {
			expect(light[own]).toBeGreaterThan(first * 1.05);
			expect(light[own]).toBeLessThan(ref.total[own] * 1.03);
			expect(light[own]).toBeGreaterThan(light[other] * 1.15);
		}
		// The screen sees the wall itself where a probe holds four soft numbers, so the other wall's
		// color falls.
		expect(all[other]).toBeLessThan(plain[other] - 0.01);
	}
});
