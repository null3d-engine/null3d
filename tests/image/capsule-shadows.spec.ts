// Capsule shadows on every tier: a plain floor in shade with one upright capsule standing on it
// (tests/pages/sketches/capsule-shadows-sketch.ts). With ambient light alone, the floor around
// the capsule is darker than without it, and the patch fades out with no hard edge. With the sun
// alone and no ambient light the picture does not change, since the patch darkens the sky's light
// and never the sun's. A wall right in front of the capsule, and a floor far below it, take no
// patch. With no capsules, or a strength of 0, the picture stays as it was to the byte.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns } from '../lib/images.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = 'tests/pages/sketches/capsule-shadows-sketch.ts';
const SIZE = [480, 270] as const;

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

interface Picture {
	width: number;
	height: number;
	pixels: Uint8Array;
}

async function picture(page: Page, path: string): Promise<Picture> {
	await page.goto(path);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	return {
		width: frame.width,
		height: frame.height,
		pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')),
	};
}

/** The page of the sketch with `query` at `preset`, on `tier`. */
function pathOf(tier: string, query: string, preset = 'high'): string {
	const sketch = `${SKETCH}${query}`;
	const runs = imageRuns([
		{
			name: `capsule${query}-${preset}`,
			sketch,
			hold: 0,
			size: [...SIZE],
			switches: [`preset=${preset}`],
		},
	]);
	const run = runs.find((candidate) => candidate.tier === tier);
	if (!run) throw new Error(`no run of the capsule shadows sketch on ${tier}`);
	return run.path;
}

/** The mean of a pixel's channels, out of 255. */
function light(image: Picture, x: number, y: number): number {
	const i = 4 * (y * image.width + x);
	return ((image.pixels[i] ?? 0) + (image.pixels[i + 1] ?? 0) + (image.pixels[i + 2] ?? 0)) / 3;
}

/** How many pixels of two pictures differ by any level. */
function differences(a: Picture, b: Picture): number {
	expect(b.width).toBe(a.width);
	expect(b.height).toBe(a.height);
	let count = 0;
	for (let p = 0; p < a.pixels.length; p += 4)
		if (
			a.pixels[p] !== b.pixels[p] ||
			a.pixels[p + 1] !== b.pixels[p + 1] ||
			a.pixels[p + 2] !== b.pixels[p + 2] ||
			a.pixels[p + 3] !== b.pixels[p + 3]
		)
			count++;
	return count;
}

/** How many pixels of two pictures differ by more than `step` levels in any channel. */
function changes(a: Picture, b: Picture, step: number): number {
	let count = 0;
	for (let p = 0; p < a.pixels.length; p += 4)
		if (
			Math.abs((a.pixels[p] as number) - (b.pixels[p] as number)) > step ||
			Math.abs((a.pixels[p + 1] as number) - (b.pixels[p + 1] as number)) > step ||
			Math.abs((a.pixels[p + 2] as number) - (b.pixels[p + 2] as number)) > step
		)
			count++;
	return count;
}

/** How much darker `shaded` is than `plain` at each pixel, in levels of the mean channel. */
function darkening(plain: Picture, shaded: Picture): Float32Array {
	const out = new Float32Array(plain.width * plain.height);
	for (let y = 0; y < plain.height; y++)
		for (let x = 0; x < plain.width; x++)
			out[y * plain.width + x] = light(plain, x, y) - light(shaded, x, y);
	return out;
}

/**
 * Inches a pixel's darkening is: the most that the patch darkens any pixel, how many pixels it
 * darkens by more than `CHANGED` levels, the largest step of darkening between two neighbors of the
 * patch, and the most darkening of a pixel that touches an unchanged pixel.
 */
interface Patch {
	most: number;
	changed: number;
	step: number;
	rim: number;
}

/** Levels of darkening by which a pixel counts as changed by the patch. */
const CHANGED = 1;

function patchOf(plain: Picture, shaded: Picture): Patch {
	const { width, height } = plain;
	const d = darkening(plain, shaded);
	let most = 0;
	let changed = 0;
	let step = 0;
	let rim = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const value = d[y * width + x] as number;
			most = Math.max(most, value);
			if (value > CHANGED) changed++;
			for (const [dx, dy] of [
				[1, 0],
				[0, 1],
			] as const) {
				if (x + dx >= width || y + dy >= height) continue;
				const other = d[(y + dy) * width + x + dx] as number;
				step = Math.max(step, Math.abs(value - other));
				if (value > CHANGED !== other > CHANGED) rim = Math.max(rim, value, other);
			}
		}
	return { most, changed, step, rim };
}

for (const tier of ['webgpu', 'compat', 'webgl2']) {
	test(`capsule shadows darken the floor by a capsule in shade and fade softly on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const plain = await picture(page, pathOf(tier, ''));
		for (const preset of ['high', 'low']) {
			const shaded = await picture(page, pathOf(tier, '?capsules', preset));
			const patch = patchOf(plain, shaded);
			console.log(
				`CAPSULE ${tier} ${preset}: most ${patch.most.toFixed(1)} levels, ${patch.changed} changed pixels, step ${patch.step.toFixed(1)}, rim ${patch.rim.toFixed(1)}`,
			);
			expect(patch.changed, `${preset}: pixels the patch changes`).toBeGreaterThan(200);
			expect(patch.most, `${preset}: the darkest pixel of the patch`).toBeGreaterThan(8);
			// A hard edge steps from the patch's full shade to nothing within a pixel; the fade's
			// steps are a level or two.
			expect(patch.step, `${preset}: the largest step between neighbors`).toBeLessThan(6);
			expect(patch.rim, `${preset}: darkening where the patch meets unchanged floor`).toBeLessThan(
				4,
			);
		}
	});

	test(`capsule shadows leave a sunlit scene without ambient light unchanged on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const plain = await picture(page, pathOf(tier, '?sun'));
		const shaded = await picture(page, pathOf(tier, '?sun&capsules'));
		expect(differences(plain, shaded), 'pixels the patch changed in full sun').toBe(0);
	});

	test(`capsule shadows leave a wall in front of the capsule and a floor far below it unchanged on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// The wall is reddish, so its pixels show beside the grey floor. The patch may reach the
		// floor in front of the wall, which is near the capsule; the wall itself faces away.
		const open = await picture(page, pathOf(tier, ''));
		const plain = await picture(page, pathOf(tier, '?wall'));
		const shaded = await picture(page, pathOf(tier, '?wall&capsules'));
		const { width, height } = plain;
		// The wall's pixels are those that differ from the open scene. A silhouette pixel takes
		// the texel next to it where the screen texture's half-size depth disagrees with the
		// pixel's, as ambient occlusion's own shade does there; the wall's surface keeps its light.
		const isWall = (x: number, y: number) => {
			const p = 4 * (y * width + x);
			return (
				Math.abs((open.pixels[p] as number) - (plain.pixels[p] as number)) > 4 ||
				Math.abs((open.pixels[p + 1] as number) - (plain.pixels[p + 1] as number)) > 4 ||
				Math.abs((open.pixels[p + 2] as number) - (plain.pixels[p + 2] as number)) > 4
			);
		};
		let wall = 0;
		let changed = 0;
		for (let y = 3; y < height - 3; y++)
			for (let x = 3; x < width - 3; x++) {
				if (!isWall(x, y)) continue;
				wall++;
				const p = 4 * (y * width + x);
				const delta = (c: number) =>
					Math.abs((plain.pixels[p + c] as number) - (shaded.pixels[p + c] as number));
				if (delta(0) <= 2 && delta(1) <= 2 && delta(2) <= 2) continue;
				let solid = true;
				for (let dy = -3; dy <= 3 && solid; dy++)
					for (let dx = -3; dx <= 3 && solid; dx++) solid = isWall(x + dx, y + dy);
				if (solid) changed++;
			}
		expect(wall, 'the wall covers part of the picture').toBeGreaterThan(1000);
		expect(changed, 'pixels the patch changed inside the wall').toBe(0);
		const above = await picture(page, pathOf(tier, '?high'));
		const withCapsule = await picture(page, pathOf(tier, '?high&capsules'));
		// A pixel or two may round a level apart where the capsule's box crosses the floor far
		// below; a patch would darken many pixels by many levels.
		expect(changes(above, withCapsule, 2), 'pixels the patch changed on the far floor').toBe(0);
	});

	test(`a scene without capsules, or with a strength of 0, draws the same picture to the byte on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const plain = await picture(page, pathOf(tier, ''));
		const off = await picture(page, pathOf(tier, '?capsules&strength=0'));
		expect(differences(plain, off), 'pixels a strength of 0 changed').toBe(0);
	});
}
