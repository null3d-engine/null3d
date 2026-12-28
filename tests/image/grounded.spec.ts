// Objects that blend into the ground, in a live engine. The image tests keep pictures of the same
// scene. This spec proves what a picture alone does not say: the blend changes the feet of the
// objects and nothing else, and in a low sun the feet take the light of the ground beside them.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { percent } from '../../packages/cli/src/compare.js';
import { writePng } from '../../packages/cli/src/png.js';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const WIDTH = 320;
const HEIGHT = 180;

/** The pixels of the scene with these switches of its sketch. */
async function draw(page: Page, tier: Tier, name: string, switches: string): Promise<Uint8Array> {
	const url = new URL(manifestRun('grounded', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('sketch', `${url.searchParams.get('sketch')}?${switches}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	writePng(new URL(`../../test-results/grounded/${tier}-${name}.png`, import.meta.url).pathname, {
		width: WIDTH,
		height: HEIGHT,
		data,
	});
	return data;
}

/** The share of the pixels in some rows whose color moves by more than a few steps. */
function moved(a: Uint8Array, b: Uint8Array, from: number, to: number): number {
	let count = 0;
	for (let i = from * WIDTH * 4; i < to * WIDTH * 4; i += 4) {
		const step = (k: number) => Math.abs((a[i + k] as number) - (b[i + k] as number));
		if (Math.max(step(0), step(1), step(2)) > 8) count++;
	}
	return count / ((to - from) * WIDTH);
}

/** The mean green of a box of pixels, which grass sets most. */
function green(data: Uint8Array, [x0, y0, x1, y1]: readonly number[]): number {
	let sum = 0;
	for (let y = y0 as number; y < (y1 as number); y++)
		for (let x = x0 as number; x < (x1 as number); x++)
			sum += data[(y * WIDTH + x) * 4 + 1] as number;
	return sum / (((x1 as number) - (x0 as number)) * ((y1 as number) - (y0 as number)));
}

/** The mean over a box's columns of the greenest pixel in each, which a thin line across it sets. */
function brightest(data: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
	let sum = 0;
	for (let x = x0; x < x1; x++) {
		let most = 0;
		for (let y = y0; y < y1; y++) most = Math.max(most, data[(y * WIDTH + x) * 4 + 1] as number);
		sum += most;
	}
	return sum / (x1 - x0);
}

/** The share of a box's pixels whose green is more than twice a level. */
function lit(
	data: Uint8Array,
	[x0, y0, x1, y1]: readonly [number, number, number, number],
	level: number,
) {
	let count = 0;
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++)
			if ((data[(y * WIDTH + x) * 4 + 1] as number) > level * 2) count++;
	return count / ((x1 - x0) * (y1 - y0));
}

/**
 * The share of a box's rows with a hard edge between light and shade: a step within two pixels that
 * covers half of the range of the box.
 */
function hard(data: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
	const at = (x: number, y: number) => data[(y * WIDTH + x) * 4 + 1] as number;
	let least = 255;
	let most = 0;
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++) {
			least = Math.min(least, at(x, y));
			most = Math.max(most, at(x, y));
		}
	let count = 0;
	for (let y = y0; y < y1; y++) {
		let step = 0;
		for (let x = x0 + 2; x < x1; x++) step = Math.max(step, Math.abs(at(x, y) - at(x - 2, y)));
		if (step > (most - least) / 2) count++;
	}
	return count / (y1 - y0);
}

/** The box inside the ball, above its foot, where the light ends. */
const BALL = [130, 80, 210, 128] as const;

/** The box over the shaded foot of the middle stone, seen from behind. */
const SHADED = [125, 122, 175, 142] as const;

/** The box around the lowest edge of the middle stone, seen from behind. */
const LINE = [120, 134, 190, 156] as const;

/**
 * The views of the middle stone from its sunny side, from behind and across the light. Each one names
 * a box of pixels on the foot, where the grass climbs, and a box on the ground beside it.
 */
const SIDES = {
	stone: { foot: [110, 120, 150, 130], ground: [110, 138, 150, 150] },
	back: { foot: [125, 128, 165, 142], ground: [140, 151, 175, 156] },
	side: { foot: [150, 132, 200, 144], ground: [150, 152, 200, 164] },
} as const;

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	test(`the ground climbs the feet of objects and nothing else on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const on = await draw(page, tier, 'on', 'blend=on');
		const off = await draw(page, tier, 'off', 'blend=off');
		// The rows above every foot, where the objects wear their own maps alone.
		const above = moved(on, off, 0, 72);
		const feet = moved(on, off, 72, HEIGHT);
		console.log(
			`grounded on ${tier}: ${percent(feet)} of the lower rows move and ${percent(above)} of the upper`,
		);
		expect(feet).toBeGreaterThan(0.03);
		expect(above).toBeLessThan(0.001);
	});

	test(`no bright line runs under a stone with a lamp behind it on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const dark = await draw(page, tier, 'line', 'view=back&sun=lamp');
		const line = brightest(dark, LINE) / green(dark, SIDES.back.ground);
		console.log(
			`grounded on ${tier}: the line under the stone is ${line.toFixed(2)} times as bright`,
		);
		expect(line).toBeLessThan(2.5);
	});

	// The normal map lights triangles that face away from the light, and those cast shadows on
	// themselves, so their outlines would make a jagged edge.
	for (const sun of ['low', 'lamp'])
		test(`the light ends softly on a ball with a normal map under the light ${sun} on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const round = await draw(page, tier, `ball-${sun}`, `view=ball&sun=${sun}`);
			const edge = hard(round, BALL);
			console.log(
				`grounded on ${tier}: ${percent(edge)} of the ball's rows have a hard edge under the light ${sun}`,
			);
			expect(edge).toBeLessThan(0.05);
		});

	// A wide ground stretches the sun's shadow maps, so one texel covers a large part of the foot.
	// The shadow's edge is soft there and lights the ground box in part, so the foot may be darker.
	test(`the foot stays in the shadow of its stone on wide ground on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const wide = await draw(page, tier, 'wide', 'view=back&ground=wide');
		const foot = green(wide, SIDES.back.foot);
		const bright = foot / green(wide, SIDES.back.ground);
		const leak = lit(wide, SHADED, foot);
		console.log(
			`grounded on ${tier}: on wide ground, the foot is ${bright.toFixed(2)} times as bright as the ground, and ${percent(leak)} of it is lit`,
		);
		expect(bright).toBeLessThan(1.4);
		// Compatibility mode lets the sun through in two small slivers.
		expect(leak).toBeLessThan(tier === 'compat' ? 0.035 : 0.005);
	});

	for (const [side, { foot, ground }] of Object.entries(SIDES))
		for (const sun of ['low', 'high', 'lamp'])
			test(`the foot is as bright as the ground beside it, seen from the ${side} under the light ${sun} on ${tier}`, async ({
				page,
			}) => {
				test.setTimeout(240_000);
				const grown = await draw(page, tier, `${side}-${sun}`, `view=${side}&sun=${sun}`);
				const bright = green(grown, foot) / green(grown, ground);
				console.log(
					`grounded on ${tier}: from the ${side} under the light ${sun}, the foot is ${bright.toFixed(2)} times as bright as the ground`,
				);
				expect(bright).toBeGreaterThan(0.6);
				expect(bright).toBeLessThan(1.4);
			});
}
