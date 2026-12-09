// Coarse smooth-shaded rings near point lights that cast shadows, and under a sun that casts them,
// on every tier: the coarse-shadows test of the image test manifest. The side of a closed mesh that
// a light shines through is the side that the light's shadow holds, so a lookup that does not clear
// its own stored face shadows it, in a cell of light or dark per face. Such a picture is still
// plausible, and a new reference could take it in, so this spec measures the rings against the
// same scene without shadows. It checks that the cube's shadow still shows through the ring, that
// the box's shadow meets it, and that the sun's surfaces that face it stay lit.
import { expect, test } from '@playwright/test';
import { type Image, imageOf, luma, project, variant } from '../lib/frame-pixels.ts';
import {
	BOX,
	CAMERA,
	CUBE_SHADOW,
	FLOOR_TOP,
	FRONT_LIGHT,
	RING,
	SUN_BOX,
	SUN_CUBE_SHADOW,
	SUN_DIRECTION,
	SUN_FLOOR,
	THROUGH,
} from '../pages/sketches/coarse-shadows-scene.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = 'coarse-shadows-sketch.ts';

/** Each pixel's brightness with shadows over its brightness without, where the second is lit. */
function ratios(shadowed: Image, plain: Image): Float32Array {
	const out = new Float32Array(shadowed.width * shadowed.height).fill(Number.NaN);
	for (let p = 0; p < out.length; p++) {
		const lit = luma(plain, p);
		if (lit > 0.08) out[p] = luma(shadowed, p) / lit;
	}
	return out;
}

/** The pixels within `radius` pixels of a point, from the top left. */
const near = (image: Image, at: { x: number; y: number }, radius: number) => {
	const pixels: number[] = [];
	for (let y = Math.ceil(at.y - radius); y <= at.y + radius; y++)
		for (let x = Math.ceil(at.x - radius); x <= at.x + radius; x++)
			if ((x - at.x) ** 2 + (y - at.y) ** 2 <= radius ** 2) pixels.push(y * image.width + x);
	return pixels;
};

/** The mean of `values` over `pixels`, leaving out pixels that have none. */
function meanOver(values: Float32Array, pixels: readonly number[]): number {
	let sum = 0;
	let count = 0;
	for (const p of pixels) {
		const value = values[p] as number;
		if (Number.isNaN(value)) continue;
		sum += value;
		count++;
	}
	return sum / count;
}

type Point = readonly [number, number, number];

/**
 * The lit-through ring's pixels, away from the cube's shadow at `cubeShadow`: the share darker
 * than 0.9 of the shadowless picture, and the cells, the root mean square of the ratio less its
 * mean over the 9 x 9 pixels around it. A dark patch of one level leaves the cells low, and a cell
 * per face raises them.
 */
function throughFigures(image: Image, ratio: Float32Array, cubeShadow: Point) {
	const { width, height } = image;
	const shadow = project(CAMERA, cubeShadow, width, height);
	// The ring's band on the image: the tube's inner and outer edges, seen from straight ahead.
	const center = project(CAMERA, THROUGH, width, height);
	const across = (r: number) =>
		project(CAMERA, [THROUGH[0] + r, THROUGH[1], THROUGH[2] + RING.tube], width, height).x -
		center.x;
	const [inner, outer] = [across(RING.radius - RING.tube), across(RING.radius + RING.tube)];
	let count = 0;
	let dark = 0;
	let squares = 0;
	// The ring's upper half, nearest the light, 3 pixels inside its edges.
	for (let y = 4; y < center.y; y++)
		for (let x = 4; x < width - 4; x++) {
			const p = y * width + x;
			const value = ratio[p] as number;
			const from = Math.hypot(x - center.x, y - center.y);
			if (Number.isNaN(value) || from < inner + 3 || from > outer - 3) continue;
			if (Math.hypot(x - shadow.x, y - shadow.y) < width / 25) continue;
			let sum = 0;
			let around = 0;
			for (let dy = -4; dy <= 4; dy++)
				for (let dx = -4; dx <= 4; dx++) {
					const q = ratio[p + dy * width + dx] as number;
					if (Number.isNaN(q)) continue;
					sum += q;
					around++;
				}
			if (around < 81) continue;
			count++;
			if (value < 0.9) dark++;
			squares += (value - sum / around) ** 2;
		}
	return { dark: dark / count, cells: Math.sqrt(squares / count) };
}

/** The checks of one light's view, from its picture and the same view without shadows. */
function checkRing(id: string, image: Image, plain: Image, cubeShadow: Point) {
	const ratio = ratios(image, plain);
	const { width, height } = image;
	const { dark, cells } = throughFigures(image, ratio, cubeShadow);
	expect.soft(dark, `${id}: the ring lit through stays lit`).toBeLessThan(0.05);
	expect.soft(cells, `${id}: the ring lit through shows no cells`).toBeLessThan(0.025);
	const shadow = meanOver(ratio, near(image, project(CAMERA, cubeShadow, width, height), 3));
	expect.soft(shadow, `${id}: the cube's shadow shows through`).toBeLessThan(0.6);
	return ratio;
}

/**
 * The share of the light that reaches the floor just past the base of the box at `box`, away from
 * the light, along the floor's direction `away`.
 */
function contactBeside(
	image: Image,
	ratio: Float32Array,
	box: Point,
	away: readonly [number, number],
) {
	const length = Math.hypot(...away);
	const reach = BOX.size * 0.75;
	const foot = project(
		CAMERA,
		[box[0] + (away[0] / length) * reach, FLOOR_TOP, box[2] + (away[1] / length) * reach],
		image.width,
		image.height,
	);
	return meanOver(ratio, near(image, foot, 1.5));
}

const RUNS = IMAGE_RUNS.filter((run) => run.test === 'coarse-shadows');

test('coarse-shadows: a ring lit through by a near point light does not shadow itself', async ({
	page,
}) => {
	test.setTimeout(240_000);
	expect(RUNS.length).toBe(3);
	for (const run of RUNS) {
		const image = await imageOf(page, run.path);
		const plain = await imageOf(page, variant(run.path, SKETCH, '?off'));
		const ratio = checkRing(run.id, image, plain, CUBE_SHADOW);
		const away = [BOX.position[0] - FRONT_LIGHT[0], BOX.position[2] - FRONT_LIGHT[2]] as const;
		const contact = contactBeside(image, ratio, BOX.position, away);
		expect.soft(contact, `${run.id}: the box's shadow meets the box`).toBeLessThan(0.5);
	}
});

test('coarse-shadows: a ring lit through by the sun does not shadow itself', async ({ page }) => {
	test.setTimeout(240_000);
	for (const run of RUNS) {
		const image = await imageOf(page, variant(run.path, SKETCH, '?sun'));
		const plain = await imageOf(page, variant(run.path, SKETCH, '?sun&off'));
		const ratio = checkRing(`${run.id} sun`, image, plain, SUN_CUBE_SHADOW);
		const { width, height } = image;
		const contact = contactBeside(image, ratio, SUN_BOX, [SUN_DIRECTION[0], SUN_DIRECTION[2]]);
		expect.soft(contact, `${run.id} sun: the box's shadow meets the box`).toBeLessThan(0.5);
		// Surfaces that face the sun, clear of every shadow, keep all of its light: the floor, and
		// the box's top.
		const top = [SUN_BOX[0], SUN_BOX[1] + BOX.size / 2, SUN_BOX[2]] as const;
		for (const [name, at] of [
			['floor', SUN_FLOOR],
			["box's top", top],
		] as const) {
			const lit = meanOver(ratio, near(image, project(CAMERA, at, width, height), 3));
			expect.soft(lit, `${run.id} sun: the ${name} stays lit`).toBeGreaterThan(0.97);
		}
	}
});
