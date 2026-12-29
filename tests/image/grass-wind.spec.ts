// Grass on every tier: it bends downwind, and far grass covers its ground after it thins.
//
// The tufts bend one way, whatever way each is turned. `grass-wind-sketch.ts` draws
// one patch of tufts from the side, in even wind. The test reads the middle of the blades across the
// picture: a wind to the right moves it right, one to the left moves it left, and one toward the
// camera moves it to neither side.
//
// Past the distance where the grass thins, the tufts that still draw widen their blades. The test
// counts the pixels that they cover against those of the whole patch.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/** The least shift of the blades' middle that counts as a lean, as a share of the patch's width. */
const LEANS = 0.02;
/** The most shift that a wind along the camera's view may give, as the same share. */
const STILL = 0.01;

/** The least share of the whole patch's cover that the thinned patch keeps. */
const COVER = 0.71;
/** The picture's size for the cover: a far blade is several pixels wide, so its area counts. */
const FINE = [1280, 720] as const;
/** The longest that one picture page may take. */
const PAGE_MS = 75_000;

/** The count, the middle and the width of the drawn blades across the picture, in pixels. */
async function blades(page: Page, tier: Tier, query: string, size?: readonly [number, number]) {
	const [run] = imageRuns([
		{
			name: `grass-wind-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/grass-wind-sketch.ts?${query}`,
			hold: 0,
			tiers: [tier],
			...(size ? { size } : {}),
		},
	]);
	if (!run) throw new Error('a sketch test has a run on its tier');
	const result = await loadResult(page, run.path, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const pixels = new Uint8Array(Buffer.from(String(result.pixels), 'base64'));
	const width = Number(result.width);
	let [count, sum, first, last] = [0, 0, width, 0];
	for (let at = 0; at < pixels.length; at += 4) {
		// The background is black, and the blades are green.
		if ((pixels[at + 1] ?? 0) < 24) continue;
		const x = (at / 4) % width;
		count++;
		sum += x;
		first = Math.min(first, x);
		last = Math.max(last, x);
	}
	expect(count, 'the patch draws its blades').toBeGreaterThan(1000);
	return { count, middle: sum / count, width: last - first };
}

for (const tier of TIERS)
	testInOwnBrowser(`every tuft of grass bends downwind on ${tier}`, async ({ page }) => {
		test.setTimeout(4 * PAGE_MS);
		const still = await blades(page, tier, 'wind=off');
		const shift = async (heading: number) =>
			((await blades(page, tier, `heading=${heading}`)).middle - still.middle) / still.width;
		expect(await shift(0), 'a wind to the right').toBeGreaterThan(LEANS);
		expect(await shift(2), 'a wind to the left').toBeLessThan(-LEANS);
		expect(Math.abs(await shift(1)), 'a wind toward the camera').toBeLessThan(STILL);
	});

for (const tier of TIERS)
	testInOwnBrowser(`far grass covers its ground after it thins on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_MS);
		const whole = await blades(page, tier, 'wind=off&far=whole', FINE);
		const thinned = await blades(page, tier, 'wind=off&far=thinned', FINE);
		// A pixel counts when a blade touches it, which favors the narrow blades of the whole patch.
		const cover = thinned.count / whole.count;
		expect(cover, `the thinned patch keeps ${cover.toFixed(2)} of the cover`).toBeGreaterThan(
			COVER,
		);
		expect(cover).toBeLessThan(2 - COVER);
	});
