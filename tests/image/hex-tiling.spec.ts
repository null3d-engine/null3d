// Hex-tiled reads of the standard material's maps, which `hex-tiling-sketch.ts` draws. A tiled
// wall's map repeats on the plain read; hex tiling turns and shifts a copy of each map in every
// cell of a triangular lattice and blends three copies per pixel, so the repeat goes away. The
// strength and scale settings act, the image is the same on every GPU path, and a strength of 0
// draws exactly as hex tiling turned off.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/** The picture's size. */
const SIZE = [320, 180] as const;
/** The sketch's camera and tiled wall: the world size of one map repeat, as the sketch draws it. */
const TILE_WORLD = 2.5;
const CAMERA_DISTANCE = 7;
const FOV = 40;
/** The left share of the picture, where the wall shows without the sphere in front of it. */
const WALL_SHARE = 0.6;

/** A picture's pixels, four bytes each, and its size. */
interface Picture {
	readonly pixels: Uint8Array;
	readonly width: number;
	readonly height: number;
}

/** Draws one picture on a tier, with `query` on its sketch's address. */
async function draw(page: Page, tier: Tier, query: string): Promise<Picture> {
	const [run] = imageRuns([
		{
			name: `hex-tiling-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/hex-tiling-sketch.ts${query}`,
			hold: 0,
			tiers: [tier],
			size: SIZE,
			switches: ['aa=none'],
			timeoutSeconds: 120,
		},
	]);
	if (!run) throw new Error('a sketch test has a run on its tier');
	const result = await loadResult(page, run.path, run.timeoutSeconds * 1000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return {
		pixels: new Uint8Array(Buffer.from(String(result.pixels), 'base64')),
		width: Number(result.width),
		height: Number(result.height),
	};
}

/** The share of pixels whose largest channel difference from the other picture is above `step`. */
function changed(a: Picture, b: Picture, step: number): number {
	let count = 0;
	const { pixels } = a;
	for (let at = 0; at < pixels.length; at += 4) {
		const diff = Math.max(
			Math.abs((pixels[at] ?? 0) - (b.pixels[at] ?? 0)),
			Math.abs((pixels[at + 1] ?? 0) - (b.pixels[at + 1] ?? 0)),
			Math.abs((pixels[at + 2] ?? 0) - (b.pixels[at + 2] ?? 0)),
		);
		if (diff > step) count++;
	}
	return count / (pixels.length / 4);
}

/** The mean absolute difference of the channels of two pictures, from 0 to 255. */
function meanDifference(a: Picture, b: Picture): number {
	let sum = 0;
	for (let at = 0; at < a.pixels.length; at++)
		sum += Math.abs((a.pixels[at] ?? 0) - (b.pixels[at] ?? 0));
	return sum / (a.pixels.length * 0.75);
}

/** The mean absolute difference between each wall pixel and the one a map repeat to its right. */
function repeatDifference(p: Picture): number {
	const { pixels, width, height } = p;
	// One map repeat in pixels, from the sketch's camera, field of view, tiled plane and repeat.
	const repeat = Math.round(
		(height * TILE_WORLD) / (2 * CAMERA_DISTANCE * Math.tan((FOV * Math.PI) / 360)),
	);
	const [from, to] = [Math.round(width * 0.03), Math.round(width * WALL_SHARE) - repeat];
	let sum = 0;
	let count = 0;
	for (let y = 0; y < height; y++) {
		for (let x = from; x < to; x++) {
			const at = (y * width + x) * 4;
			const ahead = at + repeat * 4;
			for (let c = 0; c < 3; c++) sum += Math.abs((pixels[at + c] ?? 0) - (pixels[ahead + c] ?? 0));
			count += 3;
		}
	}
	return sum / count;
}

for (const tier of TIERS)
	test(`hex tiling hides the map repeat and its settings act on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const on = await draw(page, tier, '');
		const off = await draw(page, tier, '?hex=off');
		const zero = await draw(page, tier, '?strength=0');
		const half = await draw(page, tier, '?strength=0.5');
		const big = await draw(page, tier, '?scale=2');
		// Strength 0 reads each map once, so it draws the same bytes as hex tiling turned off.
		expect(changed(zero, off, 0), 'hex tiling at strength 0 draws the off picture').toBe(0);
		// The plain wall repeats its flecks and waves one map repeat apart; the hex-tiled wall does
		// not repeat across the same spacing.
		const [plain, tiled] = [repeatDifference(off), repeatDifference(on)];
		expect(plain, 'the plain wall repeats across one tile').toBeLessThan(8);
		expect(tiled, 'the hex-tiled wall does not repeat across one tile').toBeGreaterThan(20);
		expect(tiled, 'the repeat the hex tiling hides').toBeGreaterThan(plain * 4);
		// Hex tiling changes most of the wall, and half and double strength each move it again.
		expect(changed(on, off, 8), 'hex tiling changes the wall').toBeGreaterThan(0.5);
		expect(changed(half, off, 8), 'half strength changes the wall').toBeGreaterThan(0.25);
		expect(changed(half, on, 8), 'half strength differs from full strength').toBeGreaterThan(0.25);
		expect(changed(big, on, 8), 'double scale differs from the default scale').toBeGreaterThan(0.5);
	});

test('hex tiling draws alike on every GPU path', async ({ page }) => {
	test.setTimeout(300_000);
	const pictures = new Map<Tier, Picture>();
	for (const tier of TIERS) pictures.set(tier, await draw(page, tier, ''));
	const [base, ...others] = TIERS.map((tier) => pictures.get(tier) as Picture);
	for (const [index, tier] of TIERS.slice(1).entries()) {
		const other = others[index] as Picture;
		expect(
			meanDifference(base as Picture, other),
			`mean channel difference on ${tier}`,
		).toBeLessThan(2);
		expect(changed(base as Picture, other, 16), `pixels far apart on ${tier}`).toBeLessThan(0.002);
	}
});

for (const tier of TIERS)
	test(`hex tiling turns each isolated surface map on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		// Normal, roughness and occlusion each change the picture on their own when they turn, so a
		// shader that turned only the color map would fail. The occlusion map's share is smallest on
		// WebGL2, where the ambient light reads it with a coarser filter.
		for (const [maps, least] of [
			['normal', 0.4],
			['roughness', 0.2],
			['ao', 0.003],
		] as const) {
			const on = await draw(page, tier, `?maps=${maps}`);
			const off = await draw(page, tier, `?maps=${maps}&hex=off`);
			expect(changed(on, off, 1), `${maps} map changes with hex tiling`).toBeGreaterThan(least);
		}
	});

for (const tier of TIERS)
	test(`hex tiling stays off beside a height or light map on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		for (const maps of [
			'bump',
			'displacement',
			'displacement-normal',
			'displacement-normal-parallax',
			'light',
		] as const) {
			const on = await draw(page, tier, `?maps=${maps}`);
			const off = await draw(page, tier, `?maps=${maps}&hex=off`);
			expect(changed(on, off, 0), `a ${maps} material draws the plain read`).toBe(0);
		}
	});

for (const tier of TIERS)
	test(`hex tiling blends anisotropy directions safely on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const on = await draw(page, tier, '?maps=anisotropy');
		const off = await draw(page, tier, '?maps=anisotropy&hex=off');
		const zero = await draw(page, tier, '?maps=anisotropy&strength=0');
		expect(changed(zero, off, 0), 'anisotropy at strength 0 draws the off picture').toBe(0);
		// A constant anisotropy direction map turns in each cell and blends to a largely different
		// lobe, and its strength fades where the turned directions cancel without drawing a NaN.
		expect(changed(on, off, 1), 'the anisotropy map changes with hex tiling').toBeGreaterThan(0.2);
	});
