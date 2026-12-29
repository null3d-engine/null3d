// The volumetric clouds take the background's fog as the sky behind them does, so a cloud in the
// haze near the horizon fades into the haze. In fog that hides the whole background, a cloud must
// therefore draw the fog's own color. A cloud that only loses its light to the fog draws dark there,
// and a band of far cloud then stands black over the horizon. This spec draws each sky's march in
// full fog and holds the sky to one color. An add-on's sky layer that covers the whole sky follows the
// same rule. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import type { ImageRun } from '../lib/images.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/**
 * The longest that one page may take to draw its image, for a slow software GPU. The layered sky
 * with its environment map took 95 s on CI at 8 steps, and a slow runner may take twice that.
 */
const PAGE_MS = 240_000;
/** The same for a page of the physical sky's clouds, whose slowest test took 21 s on CI. */
const CLOUDS_MS = 120_000;
/**
 * The cloud steps that the software GPU marches, as the cloud pages that set their own steps there
 * do. Eight steps still draw the clouds that the fog has to color.
 */
const SOFTWARE_STEPS = 8;
/** The share of the picture's height from its top that holds sky alone. */
const SKY_SHARE = 0.4;
/** The side in pixels of the blocks whose mean colors the test compares, which averages the dither out. */
const BLOCK = 16;
/** The most that two blocks of the fogged sky may differ, in levels of 255. */
const SPREAD = 1.5;

/** Each sky's name, the manifest's test that draws it, and the switches that the test adds. */
const SKIES = [
	{ name: 'clouds-volume', test: 'clouds-volume', switches: '&fog=full' },
	{ name: 'clouds-physical', test: 'clouds-physical', switches: '&fog=full' },
	{ name: 'clouds-layers', test: 'clouds-layers', switches: '&fog=full' },
	{ name: 'sky-layer', test: 'clouds-volume', switches: '&fog=full&layer=cover' },
];

/** The page's address with the software GPU's cheaper cloud march. */
const lighterPath = (path: string) =>
	SOFTWARE_GPU ? path.replace(/cloudSteps=\d+/, `cloudSteps=${SOFTWARE_STEPS}`) : path;

/**
 * The mean color of each block of a page's sky, with `switches` added to the page of `run`, after a
 * wait of at most `wait` milliseconds.
 */
async function skyBlocks(
	page: Page,
	run: ImageRun,
	switches: string,
	wait: number,
): Promise<number[][]> {
	const url = lighterPath(run.path).replace(/(mode(?:%3D|=)\w+)/, (mode) =>
		mode.includes('%3D')
			? `${mode}${switches.replaceAll('&', '%26').replaceAll('=', '%3D')}`
			: `${mode}${switches}`,
	);
	expect(url, 'the page takes the fog').toContain('fog');
	await page.goto(url);
	const frame = await pageResult<Frame>(page, wait);
	expect(frame.error).toBeUndefined();
	const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
	const blocks: number[][] = [];
	for (let top = 0; top + BLOCK <= frame.height * SKY_SHARE; top += BLOCK)
		for (let left = 0; left + BLOCK <= frame.width; left += BLOCK)
			blocks.push(
				[0, 1, 2].map((c) => {
					let sum = 0;
					for (let y = top; y < top + BLOCK; y++)
						for (let x = left; x < left + BLOCK; x++)
							sum += pixels[(y * frame.width + x) * 4 + c] as number;
					return sum / (BLOCK * BLOCK);
				}),
			);
	return blocks;
}

for (const { name, test: drawn, switches } of SKIES)
	for (const run of IMAGE_RUNS.filter((other) => other.test === drawn))
		test(`${name}: full fog hides the sky's clouds and layers on ${run.tier}`, async ({ page }) => {
			// One page load, waiting at most PAGE_MS.
			test.setTimeout(PAGE_MS);
			const blocks = await skyBlocks(page, run, switches, PAGE_MS);
			const channel = (c: number) => blocks.map((block) => block[c] as number);
			const low = [0, 1, 2].map((c) => Math.min(...channel(c)));
			const high = [0, 1, 2].map((c) => Math.max(...channel(c)));
			console.log(
				`CLOUDFOG ${name} ${run.tier} low ${low.map((v) => v.toFixed(1))} high ${high.map((v) => v.toFixed(1))}`,
			);
			for (let c = 0; c < 3; c++)
				expect((high[c] as number) - (low[c] as number)).toBeLessThanOrEqual(SPREAD);
			// The fog is lit well above black, so an empty frame cannot pass.
			expect(Math.min(...low)).toBeGreaterThan(40);
		});

// One shader mixes the fog into the clouds on every path, so the sky's color is checked on one.
for (const run of IMAGE_RUNS.filter(
	(other) => other.test === 'clouds-physical' && other.tier === 'webgl2',
))
	test(`full fog in the sky's color hides the clouds on ${run.tier}`, async ({ page }) => {
		// Two page loads, waiting at most CLOUDS_MS each.
		test.setTimeout(2 * CLOUDS_MS);
		const cloudy = await skyBlocks(page, run, '&fog=sky', CLOUDS_MS);
		const clear = await skyBlocks(page, run, '&fog=sky&clear', CLOUDS_MS);
		const worst = Math.max(
			...cloudy.flatMap((block, at) =>
				block.map((value, c) => Math.abs(value - ((clear[at] as number[])[c] as number))),
			),
		);
		const light = cloudy.map((block) => Math.max(...block));
		console.log(
			`CLOUDFOG sky color ${run.tier} worst block ${worst.toFixed(2)}, light ${Math.min(...light).toFixed(1)} to ${Math.max(...light).toFixed(1)}`,
		);
		expect(worst, 'the clouds show only the fog').toBeLessThanOrEqual(SPREAD);
		// The fog keeps the sky's gradient, so a flat or an empty frame cannot pass.
		expect(Math.max(...light) - Math.min(...light)).toBeGreaterThan(5);
		expect(Math.max(...light)).toBeGreaterThan(30);
	});
