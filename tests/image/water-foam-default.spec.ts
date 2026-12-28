// The foam round a stone that names no share of white water. In a current it is white water, closed
// at the stone and open further downstream. On a lake it stays in flecks. The page's opacity thins white
// water as it thins flecks. A slow stream has less foam than a fast one, and the stone never stands
// without any. On each GPU path.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

/** The picture's size: the software GPU draws the same view at half width and height. */
const WIDTH = SOFTWARE_GPU ? 480 : 960;
const HEIGHT = SOFTWARE_GPU ? 270 : 540;
/** Parts of the picture's width: the water right behind the stone, and the open wake after it. */
const LEE = [0.4, 0.5] as const;
const OPEN = [0.5, 1] as const;

/** Currents from almost still water to a fast stream, in meters a second. */
const SPEEDS = SOFTWARE_GPU
	? ([0.05, 0.2, 0.5] as const)
	: ([0.05, 0.12, 0.2, 0.27, 0.35, 0.5] as const);
/** The fastest stream: its foam is the most a slow one may not lack. */
const FAST = SPEEDS.at(-1) as number;
/** The middle currents, in groups whose checks share one draw of the slow stream. */
const MIDDLE: readonly (readonly number[])[] = SOFTWARE_GPU
	? [[0.2]]
	: [
			[0.12, 0.2],
			[0.27, 0.35],
		];
/** The longest that one picture page may take. */
const PAGE_MS = SOFTWARE_GPU ? 75_000 : 50_000;

async function draw(page: Page, tier: Tier, query: string): Promise<Buffer> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/water-foam-default-sketch.ts${query}`);
	if (SOFTWARE_GPU) url.searchParams.set('preset', 'low');
	const result = await loadResult(page, `${url.pathname}${url.search}`, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return Buffer.from(result.pixels as string, 'base64');
}

/** The mean brightness of a part of the picture's width, in steps of 255. */
function bright(picture: Buffer, [from, to]: readonly [number, number]): number {
	let sum = 0;
	for (let y = 0; y < HEIGHT; y++)
		for (let x = from * WIDTH; x < to * WIDTH; x++)
			sum += picture[(y * WIDTH + x) * 4 + 1] as number;
	return sum / (HEIGHT * WIDTH * (to - from));
}

/** The share of the pixels that differ clearly between two pictures. */
function apart(a: Buffer, b: Buffer): number {
	let count = 0;
	for (let i = 1; i < a.length; i += 4)
		if (Math.abs((a[i] as number) - (b[i] as number)) > 8) count++;
	return count / (WIDTH * HEIGHT);
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const) {
	testInOwnBrowser(
		`foam round a stone is white water in a current and flecks on a lake, on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const lake = apart(
				await draw(page, tier, '?still'),
				await draw(page, tier, '?still&solid=0'),
			);
			const river = await draw(page, tier, '');
			const flecks = apart(river, await draw(page, tier, '?solid=0'));
			console.log(
				`${tier}: changed on the lake ${(lake * 100).toFixed(2)}%, in the river ${(flecks * 100).toFixed(2)}%`,
			);
			expect(lake).toBe(0);
			expect(flecks).toBeGreaterThan(0.02);
		},
	);

	testInOwnBrowser(
		`a share of foam lies behind the stone and narrows in the open wake, on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const river = await draw(page, tier, '');
			// A share that the stone gives stays even along the wake.
			const even = await draw(page, tier, '?solid=0.5');
			const [lee, wake] = [LEE, OPEN].map((part) => bright(river, part) / bright(even, part)) as [
				number,
				number,
			];
			console.log(
				`${tier}: of an even share's foam ${lee.toFixed(2)} lies behind the stone and ${wake.toFixed(2)} in the open wake`,
			);
			expect(lee).toBeGreaterThan(0.8);
			expect(wake).toBeGreaterThan(0.1);
			expect(wake).toBeLessThan(0.6);
		},
	);

	testInOwnBrowser(
		`opacity thins white water and flecks alike, and zero leaves clear water, on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const all = bright(await draw(page, tier, ''), [0, 1]);
			const thin = bright(await draw(page, tier, '?opacity=0.4'), [0, 1]) / all;
			// Flecks at an opacity of 0 leave clear water, so white water at 0 must leave the same picture.
			const left = apart(
				await draw(page, tier, '?opacity=0'),
				await draw(page, tier, '?opacity=0&solid=0'),
			);
			console.log(
				`${tier}: thinned to 0.4 it is ${thin.toFixed(2)} as bright, and thinned to 0 it changes ${(left * 100).toFixed(2)}% of the clear water`,
			);
			expect(thin).toBeGreaterThan(0.3);
			expect(thin).toBeLessThan(0.85);
			expect(left).toBe(0);
		},
	);

	const foam = async (page: Page, speed: number) => {
		const wet = await draw(page, tier, `?speed=${speed}`);
		const clear = await draw(page, tier, `?speed=${speed}&opacity=0`);
		return bright(wet, [0, 1]) - bright(clear, [0, 1]);
	};

	testInOwnBrowser(`a stone keeps its foam in a slow stream, on ${tier}`, async ({ page }) => {
		test.setTimeout(4 * PAGE_MS);
		const [slow, fast] = [await foam(page, SPEEDS[0]), await foam(page, FAST)];
		const seen = `${slow.toFixed(2)} at ${SPEEDS[0]} m/s, ${fast.toFixed(2)} at ${FAST} m/s`;
		console.log(`${tier}: foam adds ${seen}`);
		expect(slow, seen).toBeGreaterThan(0.2 * fast);
		expect(slow, seen).toBeLessThan(0.8 * fast);
	});

	for (const group of MIDDLE)
		testInOwnBrowser(
			`a stone keeps its foam in the middle currents, on ${tier}, ${group.join(' and ')} m/s`,
			async ({ page }) => {
				test.setTimeout(2 * (1 + group.length) * PAGE_MS);
				const slow = await foam(page, SPEEDS[0]);
				const rest: number[] = [];
				for (const speed of group) rest.push(await foam(page, speed));
				const seen = [
					`${slow.toFixed(2)} at ${SPEEDS[0]} m/s`,
					...rest.map((value, i) => `${value.toFixed(2)} at ${group[i]} m/s`),
				].join(', ');
				console.log(`${tier}: foam adds ${seen}`);
				expect(Math.min(...rest), seen).toBeGreaterThan(0.8 * slow);
			},
		);
}
