// Depth of field's blur grows with the distance from the focus and never starts at once. An even
// ground crosses the focus, so a blur that switched on at a size, or that darkened what it blurs a
// little, would draw a line straight across the image. The first test reads the light of each row
// of a plain ground, which a blur must leave alone. The second reads how much of a striped ground's
// detail each row keeps, which must start to fall softly. The third reads the light of small bright
// lamps, which a blur spreads and neither adds to nor takes away. The fourth pulls the focus slowly
// across a wall behind a blurred post, whose soft edge must follow in steps too small to see. The
// last stands a sharp card of the far wall's own light behind the post, whose turned edge must not
// draw a line across the post's soft edge.
import { expect, type Page } from '@playwright/test';
import { testInOwnBrowser as test } from '../lib/own-browser.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = '/tests/pages/sketches/dof-ramp-sketch.ts';
/** The `gpu` switch of each GPU path, and the name that the engine gives the path. */
const TIERS = { webgpu: 'webgpu', compat: 'webgpu-compat', webgl2: 'webgl2' } as const;

/** The most that a row's light may move, as a share of its light without the blur. */
const LIGHT = 0.02;
/**
 * The most light that one pixel may gain, and the most that it may lose beside a near object, where
 * the blur draws a thin dark edge.
 */
const PIXEL_GAIN = 0.06;
const PIXEL_LOSS = 0.08;
/** The rows where the near blur starts, and the most of its detail that the ground loses over them. */
const SOFT_ROWS = 8;
const SOFT_LOSS = 0.11;

/**
 * The most of the lamps' light that the blur may add or lose, and how far that share may move as the
 * camera slides. In compatibility mode depth of field also swaps MSAA for FXAA, which thins a lamp
 * of a few pixels by a share that depends on its place.
 */
const LAMPS = {
	webgpu: { light: 0.05, shimmer: 0.02 },
	compat: { light: 0.15, shimmer: 0.08 },
	webgl2: { light: 0.05, shimmer: 0.02 },
} as const;

/** How long one page of the light tests may take. */
const LIGHT_PAGE_MS = 60_000;
/** How long one page of the many-page tests may take. */
const HEAVY_PAGE_MS = 30_000;
/** The picture size of the tests with few pages, and of the ones with many. */
const LIGHT_SIZE = '480x270';
const HEAVY_SIZE = '320x180';
/** The focus distances of the pull, in meters, a centimeter apart up to the wall's 8 m and past it. */
const PULL = Array.from({ length: 13 }, (_, k) => (7.9 + 0.01 * k).toFixed(2));
/** The two halves of the pull, overlapping at their shared end so every step is compared. */
const PULL_CHUNKS = [PULL.slice(0, 7), PULL.slice(6)];
/** The posts of the pull, darker and brighter than the wall, and as bright as it. */
const POSTS = ['101010', 'f0f0f0', '808080'];
/** The most that a column's light may change in one step of the pull, as a share of the brightest. */
const PULL_STEP = 0.02;

/** The turns of the card's edge, in degrees. */
const EDGES = ['20', '45', '90'];
/**
 * The most that a pixel along the card's edge may stand out from its column, lighter and darker, as a
 * share of white. One texel of the half-size image holds one mix of the post and the wall, so the
 * edge keeps a faint line: the limits hold the light one well under the dark one, as a light line
 * stands outside the post's own shape.
 */
const EDGE_LIGHT = 0.1;
const EDGE_DARK = 0.17;

interface Frame {
	width: number;
	height: number;
	/** The linear light of each pixel's green channel, row by row. */
	light: number[];
}

/** Draws the sketch with `switches` on `gpu`, and reads the light of its held frame. */
async function draw(
	page: Page,
	gpu: keyof typeof TIERS,
	switches: string,
	{ size = LIGHT_SIZE, waitMs = LIGHT_PAGE_MS } = {},
): Promise<Frame> {
	const sketch = encodeURIComponent(`${SKETCH}?${switches}`).replaceAll('%2F', '/');
	await page.goto(`image.html?gpu=${gpu}&hold=0&preset=high&size=${size}&sketch=${sketch}`);
	await page.waitForFunction('globalThis.__null3dHold !== undefined', undefined, {
		timeout: waitMs,
	});
	const frame = await page.evaluate(() => {
		const hold = (globalThis as Record<string, unknown>).__null3dHold as {
			ok: boolean;
			error?: string;
			tier: string;
			width: number;
			height: number;
			pixels: Uint8Array;
		};
		const greens = [];
		for (let at = 1; hold.ok && at < hold.pixels.length; at += 4) greens.push(hold.pixels[at]);
		return {
			ok: hold.ok,
			error: hold.error,
			tier: hold.tier,
			width: hold.width,
			height: hold.height,
			greens,
		};
	});
	expect(frame.ok, frame.error).toBe(true);
	expect(frame.tier).toBe(TIERS[gpu]);
	const linear = (byte: number) => {
		const c = byte / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return { ...frame, light: (frame.greens as number[]).map(linear) };
}

/** The mean light of each row, and its spread over the mean, which is the row's detail. */
function rowsOf({ width, height, light }: Frame): { mean: number; detail: number }[] {
	return Array.from({ length: height }, (_, y) => {
		const row = light.slice(y * width, (y + 1) * width);
		const mean = row.reduce((sum, value) => sum + value, 0) / width;
		const spread = Math.sqrt(row.reduce((sum, value) => sum + (value - mean) ** 2, 0) / width);
		return { mean, detail: spread / mean };
	});
}

for (const gpu of Object.keys(TIERS) as (keyof typeof TIERS)[]) {
	test(`the blur draws no line across an even ground on ${gpu}`, async ({ page }) => {
		test.setTimeout(2 * LIGHT_PAGE_MS);
		const plain = rowsOf(await draw(page, gpu, 'even'));
		const image = await draw(page, gpu, 'dof');
		const blurred = rowsOf(image);
		const moved = blurred.map((row, y) => row.mean / (plain[y]?.mean as number) - 1);
		const worst = moved.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
		console.log(
			`dof-ramp: ${gpu}: a row's light moves by ${(100 * worst).toFixed(1)}% at most, in row ${moved.indexOf(worst)}`,
		);
		expect(Math.abs(worst)).toBeLessThan(LIGHT);
		// The posts have the ground's light, so no pixel may stand out either.
		const light = plain[0]?.mean as number;
		const gain = image.light.reduce((most, value) => Math.max(most, value / light - 1), 0);
		const loss = image.light.reduce((most, value) => Math.max(most, 1 - value / light), 0);
		console.log(
			`dof-ramp: ${gpu}: a pixel gains ${(100 * gain).toFixed(1)}% of light at most and loses ${(100 * loss).toFixed(1)}%`,
		);
		expect(gain).toBeLessThan(PIXEL_GAIN);
		expect(loss).toBeLessThan(PIXEL_LOSS);
	});

	test(`a striped ground starts to blur softly on ${gpu}`, async ({ page }) => {
		test.setTimeout(2 * LIGHT_PAGE_MS);
		const plain = rowsOf(await draw(page, gpu, 'stripes'));
		const blurred = rowsOf(await draw(page, gpu, 'stripes&dof'));
		const kept = blurred.map((row, y) => row.detail / (plain[y]?.detail as number));
		// The rows around the focus keep all of their detail that the path's edge smoothing leaves.
		const sharp = kept.slice(50, 80).reduce((sum, value) => sum + value, 0) / 30;
		const start = kept.findIndex((value, y) => y > 80 && value < 0.985 * sharp);
		const lost = (kept[start] as number) - (kept[start + SOFT_ROWS] as number);
		console.log(
			`dof-ramp: ${gpu}: the first ${SOFT_ROWS} blurred rows, from row ${start}, lose ${lost.toFixed(3)} of their detail`,
		);
		expect(lost).toBeLessThan(SOFT_LOSS);
		// The nearest rows blur, so the test compares a blur with a sharp ground.
		expect(kept.at(-1)).toBeLessThan(0.5);
	});

	test(`the blur keeps the light of small lamps on ${gpu}`, async ({ page }) => {
		test.setTimeout(8 * HEAVY_PAGE_MS);
		const sum = (frame: Frame) => frame.light.reduce((total, value) => total + value, 0);
		const shares: number[] = [];
		// The camera slides by a part of a pixel at a time, so a lamp that shimmers shows.
		for (const slide of ['0', '0.0017', '0.0034', '0.0051']) {
			const plain = sum(
				await draw(page, gpu, `lamps&slide=${slide}`, { size: LIGHT_SIZE, waitMs: HEAVY_PAGE_MS }),
			);
			shares.push(
				sum(
					await draw(page, gpu, `lamps&dof&slide=${slide}`, {
						size: LIGHT_SIZE,
						waitMs: HEAVY_PAGE_MS,
					}),
				) / plain,
			);
		}
		console.log(
			`dof-ramp: ${gpu}: the lamps keep ${shares.map((share) => share.toFixed(2)).join(', ')} of their light`,
		);
		for (const share of shares) expect(Math.abs(share - 1)).toBeLessThan(LAMPS[gpu].light);
		expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(LAMPS[gpu].shimmer);
	});

	for (const post of POSTS)
		for (const [chunk, focuses] of PULL_CHUNKS.entries())
			test(`a slow focus pull moves the edge of a blurred post softly on ${gpu}, post ${post}, part ${chunk + 1}`, async ({
				page,
			}) => {
				test.setTimeout(focuses.length * HEAVY_PAGE_MS);
				const columnsOf = ({ width, height, light }: Frame) =>
					Array.from({ length: width }, (_, x) => {
						let sum = 0;
						for (let y = 0; y < height; y++) sum += light[y * width + x] as number;
						return sum / height;
					});
				let before: number[] | undefined;
				const steps: number[] = [];
				let least = 1;
				for (const focus of focuses) {
					const columns = columnsOf(
						await draw(page, gpu, `dof&wall=${post}&focus=${focus}`, {
							size: HEAVY_SIZE,
							waitMs: HEAVY_PAGE_MS,
						}),
					);
					// The image's first column lies far from the post, so it holds the wall's own light.
					const wall = columns[0] as number;
					least = Math.min(least, ...columns.map((light) => light / wall));
					if (before)
						steps.push(
							Math.max(...columns.map((light, x) => Math.abs(light - (before?.[x] ?? 0)))) /
								Math.max(...columns),
						);
					before = columns;
				}
				console.log(
					`dof-ramp: ${gpu}: post ${post}: a step of the pull changes a column by ${steps.map((step) => (100 * step).toFixed(1)).join(', ')}%, and the darkest column keeps ${(100 * least).toFixed(1)}%`,
				);
				expect(Math.max(...steps)).toBeLessThan(PULL_STEP);
				// A post of the wall's own light leaves no edge at all.
				if (post === '808080') expect(1 - least).toBeLessThan(PIXEL_LOSS);
			});

	test(`a sharp edge behind a blurred post draws no light line on ${gpu}`, async ({ page }) => {
		test.setTimeout(3 * LIGHT_PAGE_MS);
		for (const edge of EDGES) {
			const { width, height, light } = await draw(page, gpu, `dof&wall=f0f0f0&edge=${edge}`);
			let lighter = 0;
			let darker = 0;
			// The card and the wall hold one light, so each column holds one too.
			for (let x = 0; x < width; x++) {
				const column = Array.from({ length: height }, (_, y) => light[y * width + x] as number);
				const middle = column.toSorted((a, b) => a - b)[height >> 1] as number;
				lighter = Math.max(lighter, Math.max(...column) - middle);
				darker = Math.max(darker, middle - Math.min(...column));
			}
			console.log(
				`dof-ramp: ${gpu}: an edge at ${edge} degrees is ${(100 * lighter).toFixed(1)}% lighter at most and ${(100 * darker).toFixed(1)}% darker`,
			);
			expect(lighter).toBeLessThan(EDGE_LIGHT);
			expect(darker).toBeLessThan(EDGE_DARK);
		}
	});
}
