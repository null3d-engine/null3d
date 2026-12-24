// Grass seen from inside a field, which `grass-view-sketch.ts` draws. The two ways to build the
// blades draw the same tufts, to the picture's sides. The field covers its share of the ground, near
// and far. A blade keeps its color at a smoothed outline, and its fold and ribs close to the camera.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/** The most pixels of grass that one way to build the blades may draw where the other draws none. */
const LONE = 30;
/** How far around a pixel that check looks, since the two ways round a blade's turn differently. */
const NEARBY = 2;
/**
 * The per cent of the pixels that the field covers, in a band of rows far from the camera and in one
 * close to it, with smoothed edges and without. It is what a field of upright tufts with flat blades
 * covers at the same count. The page draws more tufts on WebGPU, at a higher preset.
 */
const COVERED: Record<Tier, Record<'msaa' | 'none', readonly [number, number]>> = {
	webgpu: { msaa: [39.07, 9.7], none: [23.75, 7.34] },
	compat: { msaa: [24.76, 5.87], none: [14.19, 4.39] },
	webgl2: { msaa: [24.81, 5.86], none: [14.19, 4.38] },
};
/**
 * The share by which a band's cover may differ. The bands measure from 5.3 per cent under to 5.3 per
 * cent over, since smoothed edges count thin blades by more than their area.
 */
const SPARE = 0.06;
/** The rows of the two bands, as shares of the picture's height. */
const BANDS = [
	[0.47, 0.56],
	[0.69, 1],
] as const;
/** The most that smoothed edges may change the grass's redness, as a share. */
const SAME_HUE = 0.06;
/** The least share of the blades' pixels where the light changes at once, at a fold or a rib. */
const DETAIL = 0.53;
/** The step of brightness between neighbors that counts as such a change. */
const STEP = 6;

/** A picture's pixels, four bytes each, and its width. */
interface Picture {
	readonly pixels: Uint8Array;
	readonly width: number;
}

/** Draws one picture of the field. */
async function draw(
	page: Page,
	tier: Tier,
	query: string,
	switches: readonly string[] = [],
): Promise<Picture> {
	const [run] = imageRuns([
		{
			name: `grass-view-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/grass-view-sketch.ts?${query}`,
			hold: 0,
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
				const off = Math.abs(share / wanted - 1);
				expect(off, `band ${band} covers ${share.toFixed(1)} per cent`).toBeLessThan(SPARE);
			});
		});

for (const tier of TIERS)
	test(`a blade keeps its color at a smoothed edge on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		/** The red light of the whole field for each part of its green. */
		const redness = async (antialias: string) => {
			const { pixels } = await draw(page, tier, 'look=cover', [`aa=${antialias}`]);
			let [red, green] = [0, 0];
			for (let at = 0; at < pixels.length; at += 4) {
				red += pixels[at] ?? 0;
				green += pixels[at + 1] ?? 0;
			}
			return red / green;
		};
		const plain = await redness('none');
		const smooth = await redness('msaa');
		expect(Math.abs(smooth / plain - 1), 'how far the color moves').toBeLessThan(SAME_HUE);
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
