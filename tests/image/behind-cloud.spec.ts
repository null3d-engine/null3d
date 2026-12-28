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
/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;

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
): Promise<Uint8Array> {
	const sketch = `/tests/pages/sketches/behind-cloud-sketch.ts?${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=${steps}&size=${size.join('x')}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return new Uint8Array(Buffer.from(frame.pixels, 'base64'));
}

/** How far a place `from` pixels beside the light stands over one `to` pixels beside it. */
function stands(pixels: Uint8Array, [width, height]: Size, from: number, to: number): number {
	const at = (x: number) => mean(pixels, width, width / 2 + x, height / 2);
	return Math.min(at(from), at(-from)) - Math.max(at(to), at(-to));
}

test('a risen moon and sun show at every step under a clear sky', async ({ page }) => {
	const steps = Array.from({ length: 10 }, (_, k) => k / 10);
	test.setTimeout(PAGE_MS * 4);
	for (const [light, hours] of [
		['moon', steps.map((step) => 18.1 + step)],
		['moon', steps.map((step) => 5.9 - step)],
		['sun', steps.map((step) => 6.1 + step)],
		['sun', steps.map((step) => 17.9 - step)],
	] as const)
		for (const hour of hours)
			expect(
				stands(
					await picture(page, 'webgpu', 0, CLEAR, `light=${light}&hour=${hour.toFixed(2)}`),
					CLEAR,
					0,
					BESIDE,
				),
				`the ${light} at ${hour.toFixed(1)}`,
			).toBeGreaterThan(SHOWN);
});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a cloud glows before the sun and the moon until it is thick on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 4);
		const seen = async (
			query: string,
			steps: number,
			[from, to]: readonly [number, number],
			size = CLOUDED,
		) => stands(await picture(page, gpu, steps, size, query), size, from, to);
		for (const [light, hour, dim, medium, share] of LIGHTS) {
			const behind = (cloud: string, density: number) =>
				`cloud=${cloud}&light=${light}&hour=${hour}&density=${density}`;
			for (const [tier, steps, thick] of [
				['flat', 0, 8],
				['volumetric', 32, 2],
			] as const) {
				expect(
					await seen(behind('broad', 0.2), steps, AROUND),
					`the ${light} behind a medium ${tier} cloud`,
				).toBeGreaterThan(SHOWN);
				expect(
					await seen(behind('broad', thick), steps, AROUND),
					`the ${light} behind a thick ${tier} cloud`,
				).toBeLessThan(HIDDEN);
				expect(
					await seen(`${behind('broad', 0.05)}&open=${dim}`, steps, DISC, CLEAR),
					`the ${light}'s disc behind a thin ${tier} cloud`,
				).toBeGreaterThan(SHOWN);
			}
			expect(
				await seen(`${behind('layer', medium)}&open=${share}`, 32, NEAR),
				`the ${light} behind a medium layer`,
			).toBeGreaterThan(SHOWN);
			expect(
				await seen(behind('layer', 2), 32, AROUND),
				`the ${light} behind a thick layer`,
			).toBeLessThan(HIDDEN);
			// The disc goes out in a thinner cloud than the sky does.
			expect(
				await seen(`${behind('layer', 0.4)}&open=0.1`, 0, DISC, CLEAR),
				`the ${light}'s disc behind a denser flat layer`,
			).toBeLessThan(FADED);
		}
		expect(
			await seen('cloud=broad&light=sun&hour=12&density=0.4&open=0.1', 0, DISC, CLEAR),
			"the sun's disc behind a denser flat cloud",
		).toBeLessThan(FADED);
	});

for (const [light, hour, open] of [
	['sun', 12, 1],
	['moon', 22, 3],
] as const)
	test(`the glow of the ${light} stays round it while the clouds drift`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 2);
		const [width, height] = CLEAR;
		const behind = `cloud=broad&density=0.2&light=${light}&hour=${hour}&open=${open}`;
		await page.goto(
			`cloud-grain.html?gpu=webgpu&preset=high&governor=off&width=${width}&height=${height}&drift=${DRIFT}&behind=${encodeURIComponent(behind)}`,
		);
		const result = await pageResult<Frame & { drifted?: string }>(page, PAGE_MS);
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
