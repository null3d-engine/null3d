// Bloom's glow must not depend on where a small light falls between the pixels, nor on the size of
// the image. A first step that skips a pixel gives a far lamp or a glint of the sea its glow at one
// place and none at the next, so the glow blinks as the camera moves. The first test draws lamps of
// one pixel at 36 places of the grid of bloom's texels, and adds up the light that each one's glow
// puts on the screen. The second draws one lamp of the same share of the view at several heights and
// render scales, and compares how far its glow spreads. The third walks that lamp's view through the
// render scales in small steps, a frame for each, as the adaptive render scale does while a scene
// runs: the glow must not jump, and no step may make a texture. None needs a reference picture.
import { expect, type Page, test } from '@playwright/test';
import {
	coveredBy,
	DOTS,
	dotPlaces,
	lightOf,
	REACHES,
	type Spread,
	spreadOf,
} from '../lib/bloom-dots.ts';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

/** The views' heights in pixels: a laptop's window, and the usual screens. */
const HEIGHTS = [900, 1080, 1440, 2160];
/** The most that one lamp's glow may differ from the mean of all, as a share of the mean. */
const OFF = 0.1;
/** The most that the share of the glow within such a distance may differ from its share at 1080 rows. */
const SPREAD_OFF = 0.05;
/** The most that a step of the render scale may move such a share, and the glow's whole light. */
const STEP_SPREAD_OFF = 0.01;
const STEP_LIGHT_OFF = 0.05;
/** The longest that one page may take to draw its image. */
const PAGE_MS = 180_000;

/** The light of a square view of `rows` pixels of the sketch with `query`. */
async function viewLight(page: Page, gpu: string, rows: number, query: string) {
	const sketch = `/tests/pages/sketches/bloom-steady-sketch.ts?rows=${rows}&${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&antialias=none&size=${rows}x${rows}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	return lightOf(pixels);
}

/**
 * The light that each lamp's glow adds within its cell, without the lamp's own pixels, which lie
 * within `core` pixels of its place.
 */
function glows(light: Float32Array, rows: number, core = 2): number[] {
	const half = Math.floor(rows / DOTS / 2) - 8;
	return dotPlaces(rows).map(([x, y]) => {
		let sum = 0;
		let beside = 0;
		for (let down = -half; down <= half; down++)
			for (let across = -half; across <= half; across++) {
				const away = Math.max(Math.abs(across), Math.abs(down));
				const at = light[(y + down) * rows + x + across]!;
				if (away > core) sum += at;
				if (away === core + 1) beside += at;
			}
		// The lamp covers its own glow, so the ring around it stands for the glow there.
		return sum + ((2 * core + 1) ** 2 * beside) / (8 * (core + 1));
	});
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [name, size, heights] of [
		['the largest base', '', HEIGHTS],
		["Low's base", '&size=64', [540, 1080]],
	] as const)
		test(`a lamp of one pixel glows the same at every place with ${name} on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * heights.length + 60_000);
			for (const rows of heights) {
				const found = glows(await viewLight(page, gpu, rows, `dots${size}`), rows);
				const mean = found.reduce((sum, glow) => sum + glow, 0) / found.length;
				const [least, most] = [Math.min(...found) / mean, Math.max(...found) / mean];
				console.log(
					`BLOOMSTEADY ${gpu} ${rows}${size}: mean ${mean.toFixed(1)}, from ${least.toFixed(3)} to ${most.toFixed(3)} of it`,
				);
				expect.soft(mean, `${rows} rows: the lamps glow`).toBeGreaterThan(5);
				expect.soft(least, `${rows} rows: the weakest glow`).toBeGreaterThan(1 - OFF);
				expect.soft(most, `${rows} rows: the strongest glow`).toBeLessThan(1 + OFF);
			}
		});

// The first step holds back very bright light, so such a lamp's glow follows the count of pixels it
// lights rather than their light. With one sample per pixel, a lamp a few pixels wide lights a few
// pixels more or fewer as it moves by parts of a pixel. Its glow may change by that share alone.
for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const radius of [2.4, 1.2])
		test(`a very bright lamp of ${radius} pixels glows by the pixels it lights on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS + 60_000);
			const light = await viewLight(page, gpu, 1080, `bright=${radius}`);
			const found = glows(light, 1080, Math.ceil(radius) + 2);
			const range = (values: number[]) => {
				const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
				return { mean, least: Math.min(...values) / mean, most: Math.max(...values) / mean };
			};
			const glow = range(found);
			const each = range(found.map((sum, k) => sum / coveredBy(k, radius)));
			console.log(
				`BLOOMSTEADY ${gpu} bright ${radius}: mean ${glow.mean.toFixed(1)}, from ${glow.least.toFixed(3)} to ${glow.most.toFixed(3)} of it, for each lit pixel from ${each.least.toFixed(3)} to ${each.most.toFixed(3)}`,
			);
			expect.soft(glow.mean, 'the lamps glow').toBeGreaterThan(5);
			expect.soft(each.least, 'the weakest glow of a lit pixel').toBeGreaterThan(1 - OFF);
			expect.soft(each.most, 'the strongest glow of a lit pixel').toBeLessThan(1 + OFF);
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`the glow spreads over the same share of the view at every size on ${gpu}`, async ({
		page,
	}) => {
		const views = [
			...HEIGHTS.map((rows) => ({ rows, scale: 1 })),
			{ rows: 1080, scale: 0.75 },
			{ rows: 2160, scale: 0.75 },
		];
		test.setTimeout(PAGE_MS * views.length + 60_000);
		const found = [];
		for (const { rows, scale } of views) {
			const spread = spreadOf(await viewLight(page, gpu, rows, `scale=${scale}`), rows);
			console.log(
				`BLOOMSPREAD ${gpu} ${rows} at ${scale}: light ${(1e4 * spread.whole).toFixed(2)}, shares ${spread.shares.map((s) => s.toFixed(3)).join(' ')}`,
			);
			found.push({ rows, scale, ...spread });
		}
		const usual = found.find(({ rows }) => rows === 1080)!;
		for (const { rows, scale, shares, whole } of found) {
			expect
				.soft(whole / usual.whole, `the glow's light at ${rows} rows and a scale of ${scale}`)
				.toBeCloseTo(1, 1);
			shares.forEach((share, k) => {
				expect
					.soft(
						Math.abs(share - usual.shares[k]!),
						`the share within ${REACHES[k]} at ${rows} rows and a scale of ${scale}`,
					)
					.toBeLessThan(SPREAD_OFF);
			});
		}
	});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`the glow does not jump as the render scale moves on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS + 60_000);
		// One thread draws everything on the page, where the page counts the textures.
		await page.goto(
			`bloom-walk.html?gpu=${gpu}&preset=high&antialias=none&threads=off&render=main&rows=1080`,
		);
		const walk = await pageResult<{
			error?: string;
			before: number;
			still: number;
			walked: number;
			steps: (Spread & { scale: number })[];
		}>(page, PAGE_MS);
		expect(walk.error).toBeUndefined();
		expect(walk.steps.length).toBeGreaterThan(90);
		let [light, spread] = [0, 0];
		walk.steps.slice(1).forEach((step, k) => {
			const last = walk.steps[k]!;
			light = Math.max(light, Math.abs(step.whole / last.whole - 1));
			step.shares.forEach((share, i) => {
				spread = Math.max(spread, Math.abs(share - last.shares[i]!));
			});
		});
		const wholes = walk.steps.map(({ whole }) => whole / walk.steps[0]!.whole);
		console.log(
			`BLOOMWALK ${gpu}: ${walk.steps.length} scales, a step moves the light by ${(100 * light).toFixed(1)}% and a share by ${spread.toFixed(4)} at most, the light stays from ${Math.min(...wholes).toFixed(3)} to ${Math.max(...wholes).toFixed(3)} of its start, ${walk.walked} textures made, and ${walk.still} by as many captures at one scale`,
		);
		expect.soft(light, "a step's change of the glow's light").toBeLessThan(STEP_LIGHT_OFF);
		expect.soft(spread, "a step's change of the glow's shares").toBeLessThan(STEP_SPREAD_OFF);
		expect.soft(Math.min(...wholes), "the glow's least light").toBeGreaterThan(0.95);
		expect.soft(Math.max(...wholes), "the glow's most light").toBeLessThan(1.05);
		expect(walk.before).toBeGreaterThan(0);
		expect(walk.walked).toBeLessThanOrEqual(walk.still);
	});
