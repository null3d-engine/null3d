// Grass seen from inside a field, which `grass-view-sketch.ts` draws. The two ways to build the
// blades draw the same tufts, to the picture's sides. The field covers its share of the ground, near
// and far. The blade list leaves out the tufts behind its camera, and the page draws on when that
// camera is gone. A blade keeps its color at a smoothed outline, and its fold and ribs close to the
// camera. Two meadows, and the shapes of tuft in one meadow, stand each at their own places, which
// `grass-meadows-sketch.ts` draws.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/**
 * The most pixels of grass that one way to build the blades may draw where the other draws none.
 * The software GPU draws a smaller picture and keeps the same share of it.
 */
const SMALL = SOFTWARE_GPU ? 0.5 : 1;
/** The software GPU measured from 3 to 13 lone pixels at half size; a missing tuft adds hundreds. */
const LONE = SOFTWARE_GPU ? 20 : 30;
/**
 * How far around a pixel that check looks. The two ways round a blade's turn differently, which moves
 * the dots of a blade thinner than a pixel. A tuft that is not there leaves a wider gap.
 */
const NEARBY = Math.round(8 * SMALL);
/** The picture's size for that check: large, so a missing tuft leaves many pixels; the software GPU draws half of it. */
/** The picture's size: the software GPU draws a smaller picture of the same view. */
const SIZE = [960, 540] as const;
const FINE = [Math.round(1920 * SMALL), Math.round(1080 * SMALL)] as const;
/**
 * The per cent of the pixels that the field covers, in a band of rows far from the camera and in one
 * close to it, with smoothed edges and without. It is what a field of upright tufts with flat blades
 * covers at the same count. WebGPU and WebGL2 draw the High preset's share of the tufts;
 * compatibility mode stops at Medium, which draws 0.6 of them. SwiftShader measures 24.97 and 5.82
 * for compatibility mode with smoothed edges, so its near band's reference is 5.0.
 */
const COVERED: Record<Tier, Record<'msaa' | 'none', readonly [number, number]>> = {
	webgpu: { msaa: [34.54, 8.08], none: [19.81, 5.93] },
	compat: { msaa: [21.54, 5.0], none: [11.67, 3.5] },
	webgl2: { msaa: [34.54, 8.08], none: [19.81, 5.93] },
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
/** The most red light that a lawn planted in white shows for each part of its blue. */
const LAWN_YELLOW = 1.1;
/** The least red light that wild grass planted in white shows for each part of its blue. */
const WILD_YELLOW = 2;
/** The least share of the blades' pixels where the light changes at once, at a fold or a rib. */
const DETAIL = 0.53;
/** The step of brightness between neighbors that counts as such a change. */
const STEP = 6;
/** The longest that one picture page may take. */
const PAGE_MS = 75_000;
/** The turns of the camera that the color averages sample. */
const TURNS = [0, 1, 2, 3] as const;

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
	size: readonly [number, number] = SIZE,
	sketch = 'grass-view',
): Promise<Picture> {
	const [run] = imageRuns([
		{
			name: `${sketch}-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/${sketch}-sketch.ts?${query}`,
			// The view that culls the blade list is the frame before's, so some frames pass first.
			hold: 0.2,
			tiers: [tier],
			size,
			switches,
		},
	]);
	if (!run) throw new Error('a sketch test has a run on its tier');
	const result = await loadResult(page, run.path, PAGE_MS);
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
	for (const turn of [0, 1, 2, 3])
		testInOwnBrowser(
			`the blade list and the batch draw the same tufts on ${tier} at turn ${turn}`,
			async ({ page }) => {
				test.setTimeout(2 * PAGE_MS);
				const tiles = await draw(page, tier, `look=edge&turn=${turn}&cull=tiles`, [], FINE);
				const views = await draw(page, tier, `look=edge&turn=${turn}&cull=views`, [], FINE);
				const only = lone(tiles, views) + lone(views, tiles);
				console.log(`${tier} turn ${turn}: ${only} lone pixels`);
				expect(only, `${only} pixels hold grass in one picture at turn ${turn}`).toBeLessThan(LONE);
			},
		);

for (const tier of TIERS.filter((tier) => tier !== 'webgl2'))
	testInOwnBrowser(
		`the blade list drops the tufts behind the camera with no wind on ${tier}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			const { pixels, width } = await draw(page, tier, 'look=above');
			const height = pixels.length / 4 / width;
			/** The pixels of grass between two rows, given as shares of the picture's height. */
			const grass = (from: number, to: number) => {
				let count = 0;
				for (let at = Math.round(from * height) * width; at < Math.round(to * height) * width; at++)
					if ((pixels[at * 4 + 1] ?? 0) > 24) count++;
				return count;
			};
			// The camera looks up the picture. The tiles just behind it may stay.
			expect(grass(0, 0.25), 'tufts ahead').toBeGreaterThan(200);
			expect(grass(0.75, 1), 'tufts behind').toBe(0);
		},
	);

for (const tier of TIERS.filter((tier) => tier !== 'webgl2'))
	testInOwnBrowser(
		`the blade list drops the tufts too small for its camera on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const grass = async (query: string) => {
				const { pixels } = await draw(page, tier, query);
				let count = 0;
				for (let at = 1; at < pixels.length; at += 4) if ((pixels[at] ?? 0) > 24) count++;
				return count;
			};
			// The wide lens sees more ground than the other. Its list still holds fewer tufts: the near ones,
			// and those far to its sides, which such a lens stretches.
			const seen = await grass('look=above');
			const small = await grass('look=above&lens=wide');
			expect(small / seen, 'the share that a wide lens keeps').toBeLessThan(0.7);
		},
	);

for (const tier of TIERS)
	testInOwnBrowser(
		`the grass draws on after its camera is destroyed on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			// The page destroys the camera before the frame that it holds, so a picture means that the
			// frames went on. The held view draws the same tufts.
			const kept = await draw(page, tier, 'look=above');
			const gone = await draw(page, tier, 'look=above&camera=gone');
			let [grass, changed] = [0, 0];
			for (let at = 1; at < kept.pixels.length; at += 4) {
				if ((kept.pixels[at] ?? 0) > 24) grass++;
				if (kept.pixels[at] !== gone.pixels[at]) changed++;
			}
			expect(grass, 'the picture shows grass').toBeGreaterThan(1000);
			expect(changed, `${changed} pixels change when the camera goes`).toBe(0);
		},
	);

for (const tier of TIERS)
	for (const antialias of ['msaa', 'none'] as const)
		testInOwnBrowser(
			`the field covers its share of the ground on ${tier} with aa=${antialias}`,
			async ({ page }) => {
				test.setTimeout(4 * PAGE_MS);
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
			},
		);

/** The light of the whole field in one channel for each part of it in another. */
async function lightRatio(
	page: Page,
	tier: Tier,
	query: string,
	antialias: string,
	[over, under]: readonly [number, number],
	turns: readonly number[] = TURNS,
): Promise<number> {
	let [top, bottom] = [0, 0];
	for (const turn of turns) {
		const { pixels } = await draw(page, tier, `look=light&turn=${turn}${query}`, [
			`aa=${antialias}`,
		]);
		for (let at = 0; at < pixels.length; at += 4) {
			top += light(pixels[at + over] ?? 0);
			bottom += light(pixels[at + under] ?? 0);
		}
	}
	return top / bottom;
}

for (const tier of TIERS)
	testInOwnBrowser(`a white lawn keeps the color it is given on ${tier}`, async ({ page }) => {
		test.setTimeout(TURNS.length * PAGE_MS);
		// White blades show the tint that the grass adds, and nothing else.
		const yellow = await lightRatio(page, tier, '&color=white&clump=0', 'none', [0, 2]);
		expect(yellow, 'the red of a white lawn').toBeLessThan(LAWN_YELLOW);
	});

for (const tier of TIERS)
	testInOwnBrowser(`wild grass dries on ${tier}`, async ({ page }) => {
		test.setTimeout(TURNS.length * PAGE_MS);
		const yellow = await lightRatio(page, tier, '&color=white', 'none', [0, 2]);
		expect(yellow, 'the red of white wild grass').toBeGreaterThan(WILD_YELLOW);
	});

/**
 * The turns whose light each smoothed-edge check adds. Two turns per check keep each test's pages
 * within its limit while all four turns are sampled.
 */
const TURN_PAIRS = [
	[0, 1],
	[2, 3],
] as const;
for (const tier of TIERS)
	for (const turns of TURN_PAIRS)
		testInOwnBrowser(
			`a blade keeps its color at a smoothed edge on ${tier}, turns ${turns.join(' and ')}`,
			async ({ page }) => {
				test.setTimeout(2 * turns.length * PAGE_MS);
				const plain = await lightRatio(page, tier, '', 'none', [0, 1], turns);
				const smooth = await lightRatio(page, tier, '', 'msaa', [0, 1], turns);
				expect(Math.abs(smooth / plain - 1), 'how far the color moves').toBeLessThan(
					SAME_HUE[tier],
				);
			},
		);

for (const tier of TIERS)
	testInOwnBrowser(
		`a blade shows its fold and ribs close to the camera on ${tier}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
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
		},
	);

for (const tier of TIERS)
	testInOwnBrowser(
		`two meadows of one size each stand on their own ground on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			/** The pixels of grass in the left and the right half of the picture. */
			const halves = async (show: string) => {
				const { pixels, width } = await draw(
					page,
					tier,
					`show=${show}`,
					[],
					undefined,
					'grass-meadows',
				);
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
		},
	);

// WebGL2 has no compute pass, so an instance batch always draws its shapes.
for (const tier of TIERS.filter((tier) => tier !== 'webgl2'))
	testInOwnBrowser(`each shape of tuft stands at its own places on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_MS);
		const list = await draw(page, tier, 'show=shapes', [], undefined, 'grass-meadows');
		const batch = await draw(page, tier, 'show=shapes&cull=views', [], undefined, 'grass-meadows');
		const only = lone(list, batch) + lone(batch, list);
		console.log(`${tier} shapes: ${only} lone pixels`);
		expect(only, `${only} pixels hold grass in one picture`).toBeLessThan(LONE);
	});
