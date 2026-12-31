// The light reference for later bounces: a path-traced room open at the top under an even sky,
// compared with the engine's live probe grid and screen-space bounce light. The reference
// follows light through every bounce and reports the direct light, the first bounce and the
// later bounces separately (tests/lib/light-reference.ts). The white room measures the total
// light; the red and green room measures how each wall's colour boxes the other side's floor.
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
const COLOUR_POINTS = [
	[-2.4, 0],
	[2.4, 0],
	[0, 0],
] as const;

/** Every path draws these rooms alike, and `bounce.spec.ts` covers the bounce light on each. */
const query = 'gpu=webgl2&preset=high';

test('the white room takes its later bounces toward the reference', async ({ page }) => {
	test.setTimeout(240_000);
	const first = await draw(page, query, 'white', false);
	const later = await draw(page, query, 'white', true);
	let firstMean = 0;
	let laterMean = 0;
	let referenceFirst = 0;
	let referenceTotal = 0;
	for (const [x, z] of WHITE_POINTS) {
		const ref = traceRoom(WHITE_ROOM, x, z, 32_768, 3, [1, 1, 1]);
		const plain = lightAt(first, x, z);
		const all = lightAt(later, x, z);
		console.log(
			`white (${x}, ${z}): grid ${plain[0].toFixed(3)}, both ${all[0].toFixed(3)}, ref direct+once ${(ref.direct[0] + ref.once[0]).toFixed(3)}, total ${ref.total[0].toFixed(3)}`,
		);
		firstMean += plain[0] / WHITE_POINTS.length;
		laterMean += all[0] / WHITE_POINTS.length;
		referenceFirst += (ref.direct[0] + ref.once[0]) / WHITE_POINTS.length;
		referenceTotal += ref.total[0] / WHITE_POINTS.length;
	}
	console.log(
		`white means: grid ${firstMean.toFixed(3)} (ref first ${referenceFirst.toFixed(3)}), with bounce ${laterMean.toFixed(3)} (ref total ${referenceTotal.toFixed(3)}), gap ${((1 - laterMean / referenceTotal) * 100).toFixed(1)}%`,
	);
	// The grid alone stands for direct light and the first bounce (D-547: 0.358 against 0.399).
	// A room without a grid shows the floor's albedo, 0.70, under this even sky, and a grid too
	// bright overshoots the same way. A grid slightly too dim fails the gap below.
	expect(firstMean).toBeGreaterThan(referenceFirst * 0.75);
	expect(firstMean).toBeLessThan(referenceFirst * 1.05);
	expect(referenceTotal).toBeGreaterThan(referenceFirst * 1.1);
	// The screen's light takes some of the later light that the one-bounce grid lacks. Closer light
	// passes the gap's upper limit and the total's upper bound. The increments cap a much stronger
	// screen bounce, so a change that grows it moves those limits with its reason.
	expect(laterMean).toBeGreaterThan(firstMean + 0.008);
	expect(laterMean).toBeLessThan(firstMean + 0.05);
	const gap = 1 - laterMean / referenceTotal;
	expect(gap).toBeLessThan(0.27);
	expect(laterMean).toBeLessThan(referenceTotal * 1.05);
});

test("a red wall and a green wall colour the floor's later bounces", async ({ page }) => {
	test.setTimeout(240_000);
	const first = await draw(page, query, 'colour', false);
	const later = await draw(page, query, 'colour', true);
	const references = new Map<number, ReturnType<typeof traceRoom>>();
	const referenceAt = (x: number) => {
		let ref = references.get(x);
		if (!ref) {
			ref = traceRoom(COLOURED_ROOM, x, 0, 32_768, 5);
			references.set(x, ref);
		}
		return ref;
	};
	for (const [x, z] of COLOUR_POINTS) {
		const ref = referenceAt(x);
		const plain = lightAt(first, x, z);
		const all = lightAt(later, x, z);
		console.log(
			`colour (${x}, ${z}): grid ${plain.map((v) => v.toFixed(3)).join(',')}, both ${all.map((v) => v.toFixed(3)).join(',')}, ref first ${[ref.direct[0] + ref.once[0], ref.direct[1] + ref.once[1], ref.direct[2] + ref.once[2]].map((v) => v.toFixed(3)).join(',')}, total ${ref.total.map((v) => v.toFixed(3)).join(',')}`,
		);
	}
	const redFirst = lightAt(first, -2.4, 0);
	const greenFirst = lightAt(first, 2.4, 0);
	const red = lightAt(later, -2.4, 0);
	const green = lightAt(later, 2.4, 0);
	const redReference = referenceAt(-2.4);
	const greenReference = referenceAt(2.4);
	expect(redReference.total[0] - redReference.direct[0] - redReference.once[0]).toBeGreaterThan(
		0.05,
	);
	expect(
		greenReference.total[1] - greenReference.direct[1] - greenReference.once[1],
	).toBeGreaterThan(0.05);
	for (const [plain, all, ref] of [
		[redFirst, red, redReference],
		[greenFirst, green, greenReference],
	] as const) {
		for (let c = 0; c < 3; c++) {
			// The grid alone stands for direct light and the first bounce (D-547: 9% to 14% low).
			// A missing grid shows the floor's albedo, 0.70, and a grid too bright overshoots.
			const gridOnly = (ref.direct[c] as number) + (ref.once[c] as number);
			expect(plain[c]).toBeGreaterThan(gridOnly * 0.75);
			expect(plain[c]).toBeLessThan(gridOnly * 1.05);
			// Closer light passes; a combined figure above the exact total does not.
			expect(all[c]).toBeLessThan((ref.total[c] as number) * 1.05);
		}
	}
	// The screen's light adds the red and green walls' later bounce to the floor.
	expect(red[0]).toBeGreaterThan(redFirst[0] + 0.025);
	expect(red[0]).toBeLessThan(redFirst[0] + 0.06);
	expect(green[1]).toBeGreaterThan(greenFirst[1] + 0.025);
	expect(green[1]).toBeLessThan(greenFirst[1] + 0.06);
	expect(red[0]).toBeGreaterThan(red[1] * 1.05);
	expect(green[1]).toBeGreaterThan(green[0] * 1.05);
});
