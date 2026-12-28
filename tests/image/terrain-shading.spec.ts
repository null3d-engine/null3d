// Terrain shading in a live engine: the normals that the add-on bakes over the ground, and the
// height that each layer of its surface carries. The terrain image test draws the same scene with
// both features, so each draw here is compared with the same scene without the feature: a picture
// that moves this much could not match the reference, and a switch that the sketch never reads
// leaves the two pictures equal, which fails too.
//
// The normals are drawn at the Low preset with `coarse=on`, which makes every block's cells span
// the ground's small folds. A block's own vertices then lose the far hills' relief, and the baked
// normals keep it. The manifest's `terrain-baked-normals` test keeps a reference picture of this
// baked draw, so a bake that moves but lights the hills wrongly fails there, and this spec proves
// the other half: the vertex draw is a different picture.
import { expect, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { compareImages, percent, TOLERANCE } from '../../packages/cli/src/compare.js';
import { writePng } from '../../packages/cli/src/png.js';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 320;
const HEIGHT = 180;

/**
 * The pixelmatch threshold that counts a moved pixel. The image tests' own threshold, one tenth of
 * full scale, answers whether two draws of one scene match. This test asks the opposite question,
 * how far a feature moves the picture, and both of these features move many pixels a little rather
 * than a few pixels a lot: measured against their own pairs, about four tenths of the frame moves
 * for the baked normals and a quarter for the height blending, and almost none of that reaches a
 * tenth of full scale. At this threshold a two-step change in a channel counts and a one-step
 * change does not, and a switch that the sketch never reads moves exactly nothing, so the test
 * still fails then.
 */
const MOVED = 1 / 255;

/**
 * The pixels that one load of a manifest test, the terrain test by default, draws with these switches and preset. The switches
 * join the sketch's own query, which the page passes to the module.
 */
async function draw(
	page: import('@playwright/test').Page,
	tier: Tier,
	switches: string,
	preset: string,
	name = 'terrain',
): Promise<Uint8Array> {
	const url = new URL(manifestRun(name, tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('preset', preset);
	const sketch = url.searchParams.get('sketch') ?? '';
	url.searchParams.set('sketch', `${sketch}${sketch.includes('?') ? '&' : '?'}${switches}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	return data;
}

/** The share of two pictures that differs past the image tests' own threshold. */
function share(a: Uint8Array, b: Uint8Array): number {
	const image = (data: Uint8Array) => ({ width: WIDTH, height: HEIGHT, data });
	return compareImages(image(a), image(b), MOVED).share;
}

/** The upper half of a picture, where the far hills stand, as a picture of its own. */
function farHills(data: Uint8Array): { width: number; height: number; data: Uint8Array } {
	const rows = Math.floor(HEIGHT / 2);
	return { width: WIDTH, height: rows, data: data.subarray(0, WIDTH * rows * 4) };
}

/** The share of the two pictures' far hills that carries any difference at all. */
function farShare(a: Uint8Array, b: Uint8Array): number {
	return compareImages(farHills(a), farHills(b), MOVED).share;
}

/** The wait for one terrain page. */
const PAGE_WAIT_MS = 90_000;

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`terrain shading shows its baked normals on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		const baked = await draw(page, tier, 'normals=baked&coarse=on', 'low');
		const vertex = await draw(page, tier, 'normals=vertex&coarse=on', 'low');
		for (const [name, data] of [
			['baked-normals', baked],
			['vertex-normals', vertex],
		] as const)
			writePng(
				new URL(`../../test-results/terrain-shading/${tier}-${name}.png`, import.meta.url).pathname,
				{ width: WIDTH, height: HEIGHT, data },
			);
		const normals = share(baked, vertex);
		const hills = farShare(baked, vertex);
		console.log(
			`terrain shading on ${tier}: normals move ${percent(normals)} of the frame and ${percent(hills)} of the far hills`,
		);
		expect(normals).toBeGreaterThan(TOLERANCE.maxDiffRatio);
		expect(hills).toBeGreaterThan(TOLERANCE.maxDiffRatio);
	});

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`terrain shading shows its height blending on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		const blended = await draw(page, tier, 'blend=on', 'high');
		const flat = await draw(page, tier, 'blend=off', 'high');
		for (const [name, data] of [
			['height-blended', blended],
			['plain-blend', flat],
		] as const)
			writePng(
				new URL(`../../test-results/terrain-shading/${tier}-${name}.png`, import.meta.url).pathname,
				{ width: WIDTH, height: HEIGHT, data },
			);
		const layers = share(blended, flat);
		console.log(`terrain shading on ${tier}: height blending ${percent(layers)}`);
		expect(layers).toBeGreaterThan(TOLERANCE.maxDiffRatio);
	});

/** The parts of the full material maps, each with the switch of the sketch that leaves it out. */
const MAP_PARTS = [
	['normals, roughness and occlusion', 'surface=off'],
	['variation', 'variation=off'],
	['wetness', 'wetness=off'],
	['maps from the sides', 'steep=off'],
	['hidden repeat', 'repeat=on'],
	['far tile', 'far=off'],
] as const;

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (let at = 0; at < MAP_PARTS.length; at += 2) {
		const parts = MAP_PARTS.slice(at, at + 2);
		test(`the terrain's full material maps move the picture on ${tier}: ${parts.map(([part]) => part).join(' and ')}`, async ({
			page,
		}) => {
			test.setTimeout((1 + parts.length) * PAGE_WAIT_MS);
			const whole = await draw(page, tier, '', 'high', 'terrain-maps');
			for (const [part, without] of parts) {
				const moved = share(whole, await draw(page, tier, without, 'high', 'terrain-maps'));
				console.log(`terrain maps on ${tier}: ${part} moves ${percent(moved)} of the frame`);
				expect(moved, part).toBeGreaterThan(TOLERANCE.maxDiffRatio);
			}
		});
	}

/** The mean of a picture's colors, from 0 to 255. */
function brightness(data: Uint8Array): number {
	let sum = 0;
	for (let i = 0; i < data.length; i += 4)
		sum += (data[i] as number) + (data[i + 1] as number) + (data[i + 2] as number);
	return sum / (data.length * 0.75);
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`terrain maps take small weights at Low on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		const maps = (switches: string, preset = 'high') =>
			draw(page, tier, switches, preset, 'terrain-maps');
		// The Low preset drops the layers with little weight. A splat map of small weights must not
		// lose them all, which would draw black ground.
		const whole = brightness(await maps('', 'low'));
		const small = brightness(await maps('weights=small', 'low'));
		console.log(`small weights at Low on ${tier}: brightness ${small} beside ${whole}`);
		expect(Math.abs(small - whole)).toBeLessThan(whole * 0.02);
	});

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`terrain maps drawn as images match those drawn as bytes on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		const maps = (switches: string, preset = 'high') =>
			draw(page, tier, switches, preset, 'terrain-maps');
		// An image keeps its color where the height in its alpha is zero, so it packs as its bytes do.
		const plain = 'variation=off&wetness=off&heights=low';
		const bytes = await maps(`layers=files&${plain}`);
		const images = await maps(`layers=images&${plain}`);
		console.log(`images beside bytes on ${tier}: ${percent(share(bytes, images))} moves`);
		expect(share(bytes, images)).toBeLessThanOrEqual(TOLERANCE.maxDiffRatio);
	});

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`terrain normals from a file light the studs as their height does on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(3 * PAGE_WAIT_MS);
		const maps = (switches: string, preset = 'high') =>
			draw(page, tier, switches, preset, 'terrain-maps');
		const plain = 'variation=off&wetness=off&heights=low';
		const bytes = await maps(`layers=files&${plain}`);
		// Normals from a file whose green points to its top light the studs as their height does. The
		// same file with its green turned over lights them as dents, which lie much further off.
		const apart = (a: Uint8Array) => {
			let sum = 0;
			for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] as number) - (bytes[i] as number));
			return sum / a.length;
		};
		const file = apart(await maps(`layers=files&normals=file&${plain}`));
		const wrong = apart(await maps(`layers=files&normals=wrong&${plain}`));
		console.log(`normals from a file on ${tier}: ${file} levels off, turned over ${wrong}`);
		expect(file).toBeLessThan(wrong / 4);
	});
