// Grass seen from inside a field, which `grass-view-sketch.ts` draws. The two ways to build the
// blades draw the same tufts, to the picture's sides. The field covers its share of the ground, near
// and far. A blade keeps its color at a smoothed outline, and its fold and ribs close to the camera.
// Two meadows, and the shapes of tuft in one meadow, stand each at their own places, which
// `grass-meadows-sketch.ts` draws.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/** The most pixels of grass that one way to build the blades may draw where the other draws none. */
const LONE = 30;
/**
 * How far around a pixel that check looks. The two ways round a blade's turn differently, which moves
 * the dots of a blade thinner than a pixel. A tuft that is not there leaves a wider gap.
 */
const NEARBY = 4;
/**
 * The per cent of the pixels that the field covers, in a band of rows far from the camera and in one
 * close to it, with smoothed edges and without. It is what a field of upright tufts with flat blades
 * covers at the same count. The page draws more tufts on WebGPU, at a higher preset.
 */
const COVERED: Record<Tier, Record<'msaa' | 'none', readonly [number, number]>> = {
	webgpu: { msaa: [34.54, 8.08], none: [19.81, 5.93] },
	compat: { msaa: [21.54, 4.84], none: [11.67, 3.5] },
	webgl2: { msaa: [21.58, 4.83], none: [11.67, 3.5] },
};
/**
 * The least and the most of that cover that the field may have. Smoothed edges count a thin blade by
 * more than its area, so the same field reads higher with them.
 */
const COVER = [0.9, 1.2] as const;
/** The rows of the two bands, as shares of the picture's height. */
const BANDS = [
	[0.47, 0.56],
	[0.69, 1],
] as const;
/**
 * The most that smoothed edges may change the red light for each part of green, as a share. In
 * compatibility mode, smoothed edges dim thin blades, and each color a little differently.
 */
const SAME_HUE: Record<Tier, number> = { webgpu: 0.01, compat: 0.02, webgl2: 0.01 };
/** The least share of the blades' pixels where the light changes at once, at a fold or a rib. */
const DETAIL = 0.53;
/** The step of brightness between neighbors that counts as such a change. */
const STEP = 6;

/** The fewest pixels of grass that a meadow shows alone. */
const MEADOW = 2000;
/** The most that a meadow's cover may change when another meadow comes or goes, as a share. */
const SAME_COVER = 0.02;

/** A picture's pixels, four bytes each, and its width. */
interface Picture {
	readonly pixels: Uint8Array;
	readonly width: number;
}

/** Draws one picture of the field, or of another sketch's grass. */
async function draw(
	page: Page,
	tier: Tier,
	query: string,
	switches: readonly string[] = [],
	sketch = 'grass-view',
): Promise<Picture> {
	const [run] = imageRuns([
		{
			name: `${sketch}-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/${sketch}-sketch.ts?${query}`,
			// The view that culls the blade list is the frame before's, so some frames pass first.
			hold: 0.2,
			tiers: [tier],
			size: [960, 540],
			switches,
		},
	]);
	if (!run) throw new Error('a sketch test has a run on its tier');
	const result = await loadResult(page, run.path, run.timeoutSeconds * 1000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return {
		pixels: new Uint8Array(Buffer.from(String(result.pixels), 'base64')),
		width: Number(result.width),
	};
}

/** The light that a pixel's sRGB value shows, from 0 to 1. */
function light(value: number): number {
	const share = value / 255;
	return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
}

/** How many pixels of `one` hold a blade with none nearby in `other`. */
function lone(one: Picture, other: Picture): number {
	const { pixels, width } = one;
	const blade = (picture: Uint8Array, at: number) => (picture[at * 4 + 1] ?? 0) > 24;
	let count = 0;
	for (let at = 0; at < pixels.length / 4; at++) {
		if (!blade(pixels, at)) continue;
		let near = false;
		for (let y = -NEARBY; y <= NEARBY && !near; y++)
			for (let x = -NEARBY; x <= NEARBY && !near; x++)
				near = blade(other.pixels, at + y * width + x);
		if (!near) count++;
	}
	return count;
}

// WebGL2 has no compute pass, so its draw always tests each tuft.
for (const tier of TIERS.filter((tier) => tier !== 'webgl2'))
	test(`the blade list and the batch draw the same tufts on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		for (const turn of [0, 1, 2, 3]) {
			const tiles = await draw(page, tier, `look=edge&turn=${turn}&cull=tiles`);
			const views = await draw(page, tier, `look=edge&turn=${turn}&cull=views`);
			const only = lone(tiles, views) + lone(views, tiles);
			expect(only, `${only} pixels hold grass in one picture at turn ${turn}`).toBeLessThan(LONE);
		}
	});

for (const tier of TIERS)
	for (const antialias of ['msaa', 'none'] as const)
		test(`the field covers its share of the ground on ${tier} with aa=${antialias}`, async ({
			page,
		}) => {
			test.setTimeout(300_000);
			const covered = BANDS.map(() => 0);
			const turns = [0, 1, 2, 3];
			for (const turn of turns) {
				const { pixels, width } = await draw(page, tier, `look=cover&turn=${turn}`, [
					`aa=${antialias}`,
				]);
				const height = pixels.length / 4 / width;
				BANDS.forEach(([from, to], band) => {
					const [first, last] = [Math.round(from * height), Math.round(to * height)];
					let grass = 0;
					for (let at = first * width; at < last * width; at++)
						if ((pixels[at * 4 + 1] ?? 0) > 6) grass++;
					const share = (100 * grass) / width / (last - first);
					covered[band] = (covered[band] ?? 0) + share / turns.length;
				});
			}
			covered.forEach((share, band) => {
				const wanted = COVERED[tier][antialias][band] ?? 0;
				const name = `band ${band} covers ${share.toFixed(1)} per cent`;
				expect(share / wanted, name).toBeGreaterThan(COVER[0]);
				expect(share / wanted, name).toBeLessThan(COVER[1]);
			});
		});

for (const tier of TIERS)
	test(`a blade keeps its color at a smoothed edge on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		/** The red light of the whole field for each part of its green. */
		const redness = async (antialias: string) => {
			let [red, green] = [0, 0];
			for (const turn of [0, 1, 2, 3]) {
				const { pixels } = await draw(page, tier, `look=light&turn=${turn}`, [`aa=${antialias}`]);
				for (let at = 0; at < pixels.length; at += 4) {
					red += light(pixels[at] ?? 0);
					green += light(pixels[at + 1] ?? 0);
				}
			}
			return red / green;
		};
		const plain = await redness('none');
		const smooth = await redness('msaa');
		expect(Math.abs(smooth / plain - 1), 'how far the color moves').toBeLessThan(SAME_HUE[tier]);
	});

for (const tier of TIERS)
	test(`a blade shows its fold and ribs close to the camera on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const { pixels, width } = await draw(page, tier, 'look=near');
		const green = (at: number) => pixels[at * 4 + 1] ?? 0;
		let [blades, sharp] = [0, 0];
		for (let at = 2; at < pixels.length / 4 - 2; at++) {
			// The blade must cover the pixel's neighbors too, so its outline does not count.
			if (at % width < 2 || at % width > width - 3) continue;
			const around = [-2, -1, 0, 1, 2].map((step) => green(at + step));
			if (Math.min(...around) < 24) continue;
			blades++;
			const [left = 0, , here = 0, , right = 0] = around;
			if (Math.abs(2 * here - left - right) > STEP) sharp++;
		}
		expect(blades, 'the picture shows blades').toBeGreaterThan(20_000);
		const share = sharp / blades;
		expect(share, `the light changes at once in ${share.toFixed(3)}`).toBeGreaterThan(DETAIL);
	});

for (const tier of TIERS)
	test(`two meadows of one size each stand on their own ground on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		/** The pixels of grass in the left and the right half of the picture. */
		const halves = async (show: string) => {
			const { pixels, width } = await draw(page, tier, `show=${show}`, [], 'grass-meadows');
			const grass = [0, 0];
			for (let at = 0; at < pixels.length / 4; at++) {
				const half = at % width < width / 2 ? 0 : 1;
				if ((pixels[at * 4 + 1] ?? 0) > 24) grass[half] = (grass[half] ?? 0) + 1;
			}
			return grass as [number, number];
		};
		const [first] = await halves('first');
		const [bare, second] = await halves('second');
		expect(Math.min(first, second), 'each meadow shows').toBeGreaterThan(MEADOW);
		expect(bare).toBe(0);
		const both = await halves('both');
		expect(Math.abs(both[0] / first - 1), 'the first meadow').toBeLessThan(SAME_COVER);
		expect(Math.abs(both[1] / second - 1), 'the second meadow').toBeLessThan(SAME_COVER);
		// The meadow that stays keeps its own ground once the other one is destroyed.
		const left = await halves('destroyed');
		expect(left[0]).toBe(0);
		expect(Math.abs(left[1] / second - 1), 'the meadow that stays').toBeLessThan(SAME_COVER);
	});

// WebGL2 has no compute pass, so an instance batch always draws its shapes.
for (const tier of TIERS.filter((tier) => tier !== 'webgl2'))
	test(`each shape of tuft stands at its own places on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const list = await draw(page, tier, 'show=shapes', [], 'grass-meadows');
		const batch = await draw(page, tier, 'show=shapes&cull=views', [], 'grass-meadows');
		const only = lone(list, batch) + lone(batch, list);
		expect(only, `${only} pixels hold grass in one picture`).toBeLessThan(LONE);
	});
