// The sun and the moon show as long as they stand over the horizon, also behind a cloud that light
// still passes. Under a clear sky the disc stands out at each step from its rise into the night, and
// back from the night to its setting. A cloud that hides the disc glows where the light stands, less
// the thicker it is, and a really thick one does not glow at all. The spec reads each picture against
// the sky or the cloud beside the light, so it needs no reference picture. While the clouds drift, the
// glow stays round its light and leaves no trail.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	pixels: string;
}

/** The width and height of a picture in pixels. */
type Size = readonly [number, number];
/** The size for a clear sky, where a disc must span a few pixels: a smaller one can fall between them. */
const CLEAR: Size = [480, 270];
/** The size for a sky with clouds, whose glow is far wider than a disc. */
const CLOUDED: Size = [160, 90];
/** How far beside the light the plain sky is read, in pixels: past the light's haze. */
const BESIDE = 180;
/** Two places beside the light, in pixels: within the glow but off the disc, and past the glow. */
const AROUND = [4, 24] as const;
/**
 * Two places within the glow. A layered cloud also sends a far wider light toward the camera, which
 * hardly changes from the one to the other.
 */
const NEAR = [2, 8] as const;
/** The disc's middle, and a place just off the disc. */
const DISC = [0, 6] as const;
/** The frames that the clouds drift for, and how far from the light a trail of its glow would show. */
const DRIFT = 300;
const TRAIL = 18;
/** The least that a light stands over its surroundings, and the most that a hidden one may, of 255. */
const SHOWN = 6;
const HIDDEN = 4;
/** The most that a disc may stand over its surroundings behind a cloud that nearly hides it. */
const FADED = 25;
/**
 * The lights, each at the hour that it stands highest or near it, with the share of the hour's
 * exposure at which its disc behind a thin cloud stays under full white, then the density and the
 * share of the exposure at which the glow in a medium layer stands out most.
 */
const LIGHTS = [
	['sun', 12, 0.3, 0.6, 0.2],
	['moon', 22, 1, 0.3, 1],
] as const;
/**
 * The thin sheet: its opacity, the share of the hour's exposure, and the least share of the flat clouds'
 * glow that the march's draw may show. It shows 0.59 to 0.67, and at most 0.52 when it counts the sheet as
 * a solid body.
 */
const SHEET = { opacity: 0.08, open: 0.3, least: 0.55 };
/** The steps of an hour across a rise or a setting, from the horizon up into the sky or back. */
const STEPS = Array.from({ length: 10 }, (_, k) => k / 10);
/** Each clear-sky run: its title, its light, and the hours whose discs must show as the light rises or sets. */
const CLEAR_SERIES = [
	{
		name: 'the moon shows at every step as it rises into the night under a clear sky',
		light: 'moon',
		hours: STEPS.map((step) => 18.1 + step),
	},
	{
		name: 'the moon shows at every step as it sets toward morning under a clear sky',
		light: 'moon',
		hours: STEPS.map((step) => 5.9 - step),
	},
	{
		name: 'the sun shows at every step as it rises under a clear sky',
		light: 'sun',
		hours: STEPS.map((step) => 6.1 + step),
	},
	{
		name: 'the sun shows at every step as it sets under a clear sky',
		light: 'sun',
		hours: STEPS.map((step) => 17.9 - step),
	},
] as const;
/** The longest that one page of the flat-cloud checks may take to draw, for a slow software GPU. */
const PAGE_MS = 60_000;
/** The wait for one page of the clear-sky checks, which draw the flat layer alone. */
const CLEAR_PAGE_MS = 25_000;
/** The wait for one page of the volumetric-cloud checks, whose 32-step march is slower. */
const VOLUMETRIC_PAGE_MS = 90_000;
/** The wait for one page of the layered-cloud checks, whose layered march takes longer still. */
const LAYER_PAGE_MS = 180_000;
/** The wait for the one page of a drift check, whose picture is drawn on every frame of the drift. */
const DRIFT_PAGE_MS = 420_000;

/** The mean of red, green and blue over the 3 x 3 pixels around a place. */
function mean(pixels: Uint8Array, width: number, x: number, y: number): number {
	let sum = 0;
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++)
			for (let c = 0; c < 3; c++) sum += pixels[((y + dy) * width + x + dx) * 4 + c] as number;
	return sum / 27;
}

/** The picture of a light at the middle of the view, by the sketch's switches. */
async function picture(
	page: Page,
	gpu: string,
	steps: number,
	size: Size,
	query: string,
	waitMs = PAGE_MS,
): Promise<Uint8Array> {
	const sketch = `/tests/pages/sketches/behind-cloud-sketch.ts?${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=${steps}&size=${size.join('x')}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, waitMs);
	expect(frame.error).toBeUndefined();
	return new Uint8Array(Buffer.from(frame.pixels, 'base64'));
}

/** How far a place `from` pixels beside the light stands over one `to` pixels beside it. */
function stands(pixels: Uint8Array, [width, height]: Size, from: number, to: number): number {
	const at = (x: number) => mean(pixels, width, width / 2 + x, height / 2);
	return Math.min(at(from), at(-from)) - Math.max(at(to), at(-to));
}

/** How far the place `from` stands over `to` beside the light of the sketch's `query`. */
async function seen(
	page: Page,
	gpu: string,
	query: string,
	steps: number,
	[from, to]: readonly [number, number],
	size: Size = CLOUDED,
	waitMs = PAGE_MS,
): Promise<number> {
	return stands(await picture(page, gpu, steps, size, query, waitMs), size, from, to);
}

for (const { name, light, hours } of CLEAR_SERIES)
	test(name, async ({ page }) => {
		test.setTimeout(hours.length * CLEAR_PAGE_MS);
		for (const hour of hours)
			expect(
				stands(
					await picture(
						page,
						'webgpu',
						0,
						CLEAR,
						`light=${light}&hour=${hour.toFixed(2)}`,
						CLEAR_PAGE_MS,
					),
					CLEAR,
					0,
					BESIDE,
				),
				`the ${light} at ${hour.toFixed(1)}`,
			).toBeGreaterThan(SHOWN);
	});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [light, hour, dim, medium, share] of LIGHTS) {
		const behind = (cloud: string, density: number) =>
			`cloud=${cloud}&light=${light}&hour=${hour}&density=${density}`;

		test(`a flat cloud glows before the ${light} until it is thick on ${gpu}`, async ({ page }) => {
			// The sun's series also checks the sun's disc behind a denser flat cloud.
			test.setTimeout((light === 'sun' ? 4 : 3) * PAGE_MS);
			expect(
				await seen(page, gpu, behind('broad', 0.2), 0, AROUND),
				`the ${light} behind a medium flat cloud`,
			).toBeGreaterThan(SHOWN);
			expect(
				await seen(page, gpu, behind('broad', 8), 0, AROUND),
				`the ${light} behind a thick flat cloud`,
			).toBeLessThan(HIDDEN);
			expect(
				await seen(page, gpu, `${behind('broad', 0.05)}&open=${dim}`, 0, DISC, CLEAR),
				`the ${light}'s disc behind a thin flat cloud`,
			).toBeGreaterThan(SHOWN);
			if (light === 'sun')
				expect(
					await seen(
						page,
						gpu,
						'cloud=broad&light=sun&hour=12&density=0.4&open=0.1',
						0,
						DISC,
						CLEAR,
					),
					"the sun's disc behind a denser flat cloud",
				).toBeLessThan(FADED);
		});

		test(`a volumetric cloud glows before the ${light} until it is thick on ${gpu}`, async ({
			page,
		}) => {
			// Three page loads, each waiting at most VOLUMETRIC_PAGE_MS.
			test.setTimeout(3 * VOLUMETRIC_PAGE_MS);
			expect(
				await seen(page, gpu, behind('broad', 0.2), 32, AROUND, CLOUDED, VOLUMETRIC_PAGE_MS),
				`the ${light} behind a medium volumetric cloud`,
			).toBeGreaterThan(SHOWN);
			expect(
				await seen(page, gpu, behind('broad', 2), 32, AROUND, CLOUDED, VOLUMETRIC_PAGE_MS),
				`the ${light} behind a thick volumetric cloud`,
			).toBeLessThan(HIDDEN);
			expect(
				await seen(
					page,
					gpu,
					`${behind('broad', 0.05)}&open=${dim}`,
					32,
					DISC,
					CLEAR,
					VOLUMETRIC_PAGE_MS,
				),
				`the ${light}'s disc behind a thin volumetric cloud`,
			).toBeGreaterThan(SHOWN);
		});

		test(`a layered cloud glows before the ${light} until it is thick on ${gpu}`, async ({
			page,
		}) => {
			// Two layered page loads wait at most LAYER_PAGE_MS each and the flat one at most
			// PAGE_MS: 2 * LAYER_PAGE_MS + PAGE_MS.
			test.setTimeout(2 * LAYER_PAGE_MS + PAGE_MS);
			expect(
				await seen(
					page,
					gpu,
					`${behind('layer', medium)}&open=${share}`,
					32,
					NEAR,
					CLOUDED,
					LAYER_PAGE_MS,
				),
				`the ${light} behind a medium layer`,
			).toBeGreaterThan(SHOWN);
			expect(
				await seen(page, gpu, behind('layer', 2), 32, AROUND, CLOUDED, LAYER_PAGE_MS),
				`the ${light} behind a thick layer`,
			).toBeLessThan(HIDDEN);
			// The disc goes out in a thinner cloud than the sky does.
			expect(
				await seen(page, gpu, `${behind('layer', 0.4)}&open=0.1`, 0, DISC, CLEAR),
				`the ${light}'s disc behind a denser flat layer`,
			).toBeLessThan(FADED);
		});
	}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a thin sheet glows before the sun by its own density with a march on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(LAYER_PAGE_MS + PAGE_MS);
		const sheet = `cloud=sheet&light=sun&hour=12&density=${SHEET.opacity}&open=${SHEET.open}`;
		const flat = await seen(page, gpu, sheet, 0, NEAR);
		const marched = await seen(page, gpu, sheet, 32, NEAR, CLOUDED, LAYER_PAGE_MS);
		console.log(`SHEETGLOW ${gpu}: flat ${flat.toFixed(1)}, marched ${marched.toFixed(1)}`);
		expect(flat, 'the glow without a march').toBeGreaterThan(SHOWN);
		expect(marched, 'the glow with a march').toBeGreaterThan(flat * SHEET.least);
	});

for (const [light, hour, open] of [
	['sun', 12, 1],
	['moon', 22, 3],
] as const)
	test(`the glow of the ${light} stays round it while the clouds drift`, async ({ page }) => {
		// One page load, waiting at most DRIFT_PAGE_MS.
		test.setTimeout(DRIFT_PAGE_MS);
		const [width, height] = CLEAR;
		const behind = `cloud=broad&density=0.2&light=${light}&hour=${hour}&open=${open}`;
		await page.goto(
			`cloud-grain.html?gpu=webgpu&preset=high&governor=off&width=${width}&height=${height}&drift=${DRIFT}&behind=${encodeURIComponent(behind)}`,
		);
		const result = await pageResult<Frame & { drifted?: string }>(page, DRIFT_PAGE_MS);
		expect(result.error).toBeUndefined();
		const pixels = new Uint8Array(Buffer.from(result.drifted ?? '', 'base64'));
		const around = [
			[-1, -1],
			[1, -1],
			[-1, 1],
			[1, 1],
		].map(([x = 0, y = 0]) => mean(pixels, width, width / 2 + x * TRAIL, height / 2 + y * TRAIL));
		expect(Math.min(...around)).toBeGreaterThan(SHOWN);
		expect(Math.max(...around) - Math.min(...around)).toBeLessThan(SHOWN);
	});
