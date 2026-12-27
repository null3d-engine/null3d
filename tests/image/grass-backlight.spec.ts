// Light through the grass blades, which `grass-backlight-sketch.ts` draws. A low sun behind a
// field lights the tips in the blades' own color; the sun's shadow takes that light away; and a
// sun in front leaves the field as it was. Every GPU path draws the same result.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/** The blades' color in the sketch, as sRGB bytes and as linear shares for the hue check. */
const COLOR = '#2aa0d8';
/** The picture's size. */
const SIZE = [640, 360] as const;
/** A pixel whose brightest channel is above this shows a blade. */
const BLADE = 16;
/** The least share of brightness that the default adds over 0 with the sun behind the grass. */
const GLOW = 1.3;
/** How far the glow's color shares may sit from the blade's own color. */
const HUE = 0.06;
/**
 * The most that a sun in front may change the field's brightness, as a share. The gloss follows the
 * camera-facing side of the blade, which moves the front lit field by about 5 per cent.
 */
const FRONT_CHANGE = 0.07;
/** The most of the glow that may stay in the wall's shadow, as a share of the open glow. */
const SHADOW_LEFT = 0.15;
/** The share of the blade's height, at the bottom and at the top, where roots and tips are read. */
const BAND = 0.3;

/** A picture's pixels, four bytes each, and its width. */
interface Picture {
	readonly pixels: Uint8Array;
	readonly width: number;
	readonly height: number;
}

/** The light that an sRGB value shows, from 0 to 1. */
function light(value: number): number {
	const share = value / 255;
	return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
}

/** The linear light of a hex color's three channels. */
function linearColor(hex: string): [number, number, number] {
	const value = Number.parseInt(hex.slice(1), 16);
	return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map(light) as [
		number,
		number,
		number,
	];
}

/** The linear light summed over each channel of a picture, or of its rows from `from` to `to`. */
function sum(picture: Picture, from = 0, to = picture.height): [number, number, number] {
	const total: [number, number, number] = [0, 0, 0];
	const { pixels, width } = picture;
	for (let at = from * width * 4; at < to * width * 4; at += 4) {
		total[0] += light(pixels[at] ?? 0);
		total[1] += light(pixels[at + 1] ?? 0);
		total[2] += light(pixels[at + 2] ?? 0);
	}
	return total;
}

const brightness = ([r, g, b]: readonly [number, number, number]) => r + g + b;

/** The rows that hold a blade, from the first to the last. */
function bladeRows(pictures: readonly Picture[]): readonly [number, number] {
	const { pixels, width, height } = pictures[0] as Picture;
	let first = height;
	let last = -1;
	for (const picture of pictures) {
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const at = (y * width + x) * 4;
				if ((picture.pixels[at] ?? 0) > BLADE || (picture.pixels[at + 1] ?? 0) > BLADE) {
					first = Math.min(first, y);
					last = Math.max(last, y);
				}
			}
	}
	return [first, last + 1];
}

/** Draws one picture. */
async function draw(page: Page, tier: Tier, query: string): Promise<Picture> {
	const [run] = imageRuns([
		{
			name: `grass-backlight-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/grass-backlight-sketch.ts?${query}`,
			hold: 0.2,
			tiers: [tier],
			size: SIZE,
			switches: ['aa=none'],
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

/** The pair of pictures at the default translucency and at 0. */
async function pair(page: Page, tier: Tier, query: string): Promise<readonly [Picture, Picture]> {
	const on = await draw(page, tier, query);
	const off = await draw(page, tier, `${query}&translucency=0`);
	return [on, off];
}

for (const tier of TIERS)
	test(`a sun behind the grass lights it in the blades' color on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const [on, off] = await pair(page, tier, 'side=behind');
		const [a, b] = [sum(on), sum(off)];
		const lift = brightness(a) / brightness(b);
		expect(lift, 'the brightness that the glow adds').toBeGreaterThan(GLOW);
		const added = a.map((value, k) => value - (b[k] ?? 0)) as [number, number, number];
		const total = brightness(added);
		const own = linearColor(COLOR);
		const ownTotal = brightness(own);
		const shares = added.map((value) => value / total);
		const wanted = own.map((value) => value / ownTotal);
		for (let k = 0; k < 3; k++)
			expect(Math.abs((shares[k] ?? 0) - (wanted[k] ?? 0)), `the glow's hue ${k}`).toBeLessThan(
				HUE,
			);
	});

for (const tier of TIERS)
	test(`a backlit blade lets more light through its tip than its root on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(300_000);
		const [on, off] = await pair(page, tier, 'side=behind&view=tuft');
		const [first, last] = bladeRows([on, off]);
		const span = last - first;
		expect(span, 'the tuft’s height in pixels').toBeGreaterThan(60);
		const rows = Math.max(1, Math.round(span * BAND));
		const gain = (from: number, to: number) =>
			(brightness(sum(on, from, to)) - brightness(sum(off, from, to))) /
			Math.max(brightness(sum(off, from, to)), 1e-6);
		const tip = gain(first, first + rows);
		const root = gain(last - rows, last);
		expect(tip, 'the glow at the tips').toBeGreaterThan(0.15);
		expect(tip, 'how much more the tips gain than the roots').toBeGreaterThan(root * 2);
	});

for (const tier of TIERS)
	test(`a wall's shadow takes the glow away on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const [openOn, openOff] = await pair(page, tier, 'side=behind');
		const [wallOn, wallOff] = await pair(page, tier, 'side=behind&wall');
		const open = brightness(sum(openOn)) - brightness(sum(openOff));
		const wall = brightness(sum(wallOn)) - brightness(sum(wallOff));
		const front = brightness(sum(openOff));
		expect(open, 'the open field’s glow').toBeGreaterThan(0);
		expect(brightness(sum(wallOff)) / front, 'the wall’s shadow on the front light').toBeLessThan(
			0.5,
		);
		expect(wall / open, 'the share of the glow that stays in the shadow').toBeLessThan(SHADOW_LEFT);
	});

for (const tier of TIERS)
	test(`a sun in front leaves the field's brightness on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const [on, off] = await pair(page, tier, 'side=front');
		const change = Math.abs(brightness(sum(on)) / brightness(sum(off)) - 1);
		expect(change, 'how far the field’s brightness moves').toBeLessThan(FRONT_CHANGE);
	});
