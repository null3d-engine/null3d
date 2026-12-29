// The light that a sea's own water scatters back must hide the bed under deep water and leave it in
// plain sight under shallow water. The page draws one sea over an even slope, white or red. At every
// depth between, the water must show the bed's light and its own in the shares that its distance sets,
// each color on its own, so no gray band stands between the shallows and the deep. On the way from sand
// to deep blue, no color may stop with an edge on the screen.
// Foam must cover the shallows without a rim of another color, and a wave that stands as high as the
// eye must show no line. From below, the water must not hide the sky. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 40_000;
/** The wait for one page of the wave check, whose two pictures are larger. */
const WAVE_PAGE_MS = 60_000;
/** The page's camera height, and the bed's depth in meters under it and its fall for each meter. */
const EYE = 60;
const BED = 20.5;
const FALL = 39 / 80;
/** The most that a row across a wave may stand out from the rows beside it, in linear light. */
const MOST_BEND = 0.03;
/** The meters of water that hide about two thirds of the bed. */
const DISTANCE = 8;

type Color = [number, number, number];

/** The linear color of each pixel of the page with these switches, by rows. */
async function colors(
	page: Page,
	gpu: string,
	switches: string,
	[width, height, hold]: readonly [number, number, number] = [WIDTH, HEIGHT, 0],
	waitMs = PAGE_MS,
): Promise<Color[]> {
	const sketch = encodeURIComponent(`/tests/pages/sketches/ocean-body-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=${hold}&preset=high&size=${width}x${height}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, waitMs);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	const linear = (byte: number) => {
		const v = byte / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	return Array.from(
		{ length: frame.width * frame.height },
		(_, i) => [0, 1, 2].map((c) => linear(pixels[i * 4 + c] as number)) as Color,
	);
}

/** The page's size in pixels. */
const WIDTH = 160;
const HEIGHT = 90;

/** The mean linear color of each column of the page with these switches. */
async function columns(
	page: Page,
	gpu: string,
	switches: string,
	waitMs = PAGE_MS,
): Promise<Color[]> {
	const all = await colors(page, gpu, switches, [WIDTH, HEIGHT, 0], waitMs);
	return Array.from({ length: WIDTH }, (_, x) => {
		const column = all.filter((_, i) => i % WIDTH === x);
		return [0, 1, 2].map(
			(c) => column.reduce((sum, v) => sum + (v[c] as number), 0) / HEIGHT,
		) as Color;
	});
}

/** The tangent of half the camera's angle, up and down the page. */
const HALF = Math.tan(Math.PI / 9);

/** The water's depth in meters behind each of `count` columns, along the ray of its pixel. */
function depths(count: number): number[] {
	return Array.from({ length: count }, (_, x) => {
		const slope = (((x + 0.5) / count) * 2 - 1) * HALF * (16 / 9);
		return (BED + FALL * slope * EYE) / (1 - FALL * slope);
	});
}

/**
 * The mean share of the bed's light over one column's rows. The water takes its depth from the ray's
 * fall, which shortens toward the page's edges.
 */
function share(depth: number, x: number, width: number, height: number): number {
	const across = (((x + 0.5) / width) * 2 - 1) * HALF * (width / height);
	let sum = 0;
	for (let y = 0; y < height; y++) {
		const down = (((y + 0.5) / height) * 2 - 1) * HALF;
		const fall = 1 / Math.hypot(1, across, down);
		sum += Math.exp(-(((depth * fall) / DISTANCE) ** 1.5));
	}
	return sum / height;
}

/** A linear value as the byte that the screen shows, before it rounds. */
const encoded = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

const tell = (color: Color) => color.map((v) => v.toFixed(3)).join(' ');

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	test(`ocean-body: the bed gives way to the water's color by its depth on ${gpu}`, async ({
		page,
	}) => {
		// Three page loads, each waiting at most PAGE_MS.
		test.setTimeout(3 * PAGE_MS);
		const white = await columns(page, gpu, 'bed=white');
		const red = await columns(page, gpu, 'bed=red');
		const dark = await columns(page, gpu, 'bed=white&light=0');
		const depth = depths(white.length);
		// How far a picture's columns lie from the shares that their depths set, and how much red rises
		// again with depth. A white bed is as bright as the water's white tint, so only the red bed
		// shows a tint that the water scatters by mistake.
		const check = (frame: Color[]) => {
			const deep = frame.at(-1) as Color;
			const passes = (x: number) => share(depth[x] as number, x, frame.length, HEIGHT);
			// The bed's own light, which the shallowest column shows through the least water.
			const first = passes(0);
			const bed = deep.map((v, c) => ((frame[0]?.[c] as number) - v * (1 - first)) / first);
			let worst = 0;
			let rise = 0;
			frame.forEach((color, x) => {
				const clear = passes(x);
				color.forEach((v, c) => {
					const due = (bed[c] as number) * clear + (deep[c] as number) * (1 - clear);
					worst = Math.max(worst, Math.abs(v - due));
				});
				if (x > 0) rise = Math.max(rise, color[0] - (frame[x - 1] as Color)[0]);
			});
			return { worst, rise };
		};
		const at = depth.findIndex((v) => v >= DISTANCE);
		for (const [bed, frame] of Object.entries({ white, red })) {
			const { worst, rise } = check(frame);
			const told = [0, at, frame.length - 1]
				.map((x) => `${depth[x]?.toFixed(1)} m ${tell(frame[x] as Color)}`)
				.join(', ');
			console.log(
				`OCEANBODY ${gpu}: ${bed} bed ${told}; worst ${worst.toFixed(4)}, red rises ${rise.toFixed(4)}`,
			);
			expect(worst).toBeLessThan(0.02);
			expect(rise).toBeLessThan(0.002);
		}
		const deep = white.at(-1) as Color;
		const first = white[0] as Color;
		// The white bed holds green and blue that the red one lacks, and only the shallows show it.
		expect(first[1] - (red[0]?.[1] as number)).toBeGreaterThan(0.1);
		for (let c = 0; c < 3; c++)
			expect(Math.abs((deep[c] as number) - (red.at(-1)?.[c] as number))).toBeLessThan(0.002);
		// The deep keeps the water's own blue, which its light lifts, and with no light it is black.
		expect(deep[2]).toBeGreaterThan(0.05);
		expect(deep[2]).toBeGreaterThan(deep[0] * 4);
		expect(Math.max(...(dark.at(-1) as Color))).toBeLessThan(0.0005);
	});

	test(`ocean-body: the color turns from sand to deep blue without an edge on ${gpu}`, async ({
		page,
	}) => {
		// One page load, waiting at most PAGE_MS.
		test.setTimeout(PAGE_MS);
		const frame = await columns(page, gpu, 'look=screen&light=3.4');
		const screen = frame.map((color) => color.map(encoded) as Color);
		// The bend of each color along the slope, over two columns each way. Where a color reaches the
		// screen's black at a slant, it stops there and bends hard, which draws a line along the depth.
		let bend = 0;
		for (let x = 2; x < screen.length - 2; x++)
			for (let c = 0; c < 3; c++) {
				const [before, here, after] = [x - 2, x, x + 2].map((at) => screen[at]?.[c] as number);
				bend = Math.max(
					bend,
					Math.abs((after as number) - 2 * (here as number) + (before as number)),
				);
			}
		const told = [0, 20, 40, 80, screen.length - 1].map((x) =>
			(screen[x] as Color).map((v) => Math.round(v)).join(' '),
		);
		console.log(`OCEANBODY ${gpu}: screen ${told.join(', ')}; largest bend ${bend.toFixed(2)}`);
		expect(bend).toBeLessThan(2);
		// The sand is pale at the shore, and the deep is blue.
		expect(screen[0]?.[0] as number).toBeGreaterThan(100);
		expect(screen.at(-1)?.[2] as number).toBeGreaterThan(60);
		expect(screen.at(-1)?.[0] as number).toBeLessThan(30);
	});

	test(`ocean-body: foam covers the shallows without a rim of another color on ${gpu}`, async ({
		page,
	}) => {
		// Six page loads, each waiting at most PAGE_MS.
		test.setTimeout(6 * PAGE_MS);
		for (const depth of [0.2, 0.5]) {
			const clear = await colors(page, gpu, `flat=${depth}`);
			const foam = await colors(page, gpu, `flat=${depth}&foam=on`);
			const middle = clear[(HEIGHT / 2) * WIDTH + WIDTH / 2] as Color;
			// The small waves bend the bed's light, so clear water has a range of its own.
			const least = clear.reduce(
				(low, v) => v.map((part, c) => Math.min(part, low[c] as number)) as Color,
			);
			const most = clear.reduce(
				(high, v) => v.map((part, c) => Math.max(part, high[c] as number)) as Color,
			);
			// Thick foam is white and hides most of the water, so the body changes nothing there.
			const plain = await colors(page, gpu, `flat=${depth}&foam=on&body=off`);
			const thick = plain.reduce((top, v) => (v[0] > top[0] ? v : top), [0, 0, 0] as Color);
			// How far any pixel lies past the clear water or the thick foam, on either side.
			const over: Color = [0, 0, 0];
			const under: Color = [0, 0, 0];
			let thin = 0;
			for (const color of foam) {
				const cover = (color[0] - middle[0]) / (thick[0] - middle[0]);
				if (cover > 0.2 && cover < 0.8) thin++;
				color.forEach((v, c) => {
					const white = thick[c] as number;
					over[c] = Math.max(over[c] as number, v - Math.max(most[c] as number, white));
					under[c] = Math.max(under[c] as number, Math.min(least[c] as number, white) - v);
				});
			}
			console.log(
				`OCEANBODY ${gpu}: ${depth} m, clear ${tell(middle)}, thick foam ${tell(thick)}, ${thin} thin; over ${tell(over)}, under ${tell(under)}`,
			);
			expect(thick[0] - middle[0]).toBeGreaterThan(0.05);
			expect(thin).toBeGreaterThan(500);
			expect(Math.max(...over)).toBeLessThan(0.02);
			expect(Math.max(...under)).toBeLessThan(0.02);
		}
	});

	test(`ocean-body: a wave as high as the eye shows no line on ${gpu}`, async ({ page }) => {
		// Two page loads, each waiting at most WAVE_PAGE_MS.
		test.setTimeout(2 * WAVE_PAGE_MS);
		const [width, height] = [640, 360];
		for (const body of ['', '&body=off']) {
			const all = await colors(page, gpu, `view=swim${body}`, [width, height, 2], WAVE_PAGE_MS);
			// The wave fills the left quarter of the page from above the level view to far under it.
			const row = (y: number) =>
				[0, 1, 2].map((c) => {
					let sum = 0;
					for (let x = 0; x < width / 4; x++) sum += (all[y * width + x] as Color)[c] as number;
					return sum / (width / 4);
				}) as Color;
			// How far a row lies from the mean of the rows a little above and below it. The level view
			// crosses the page's middle, so a line stands there.
			let bend = 0;
			for (let y = height / 2 - 6; y < height / 2 + 6; y++) {
				const [above, here, under] = [row(y - 10), row(y), row(y + 10)];
				for (let c = 0; c < 3; c++)
					bend = Math.max(
						bend,
						Math.abs((here[c] as number) - ((above[c] as number) + (under[c] as number)) / 2),
					);
			}
			console.log(`OCEANBODY ${gpu}: swim${body}, the level row bends ${bend.toFixed(4)}`);
			expect(bend).toBeLessThan(MOST_BEND);
		}
	});

	test(`ocean-body: the sky shows through the surface from below on ${gpu}`, async ({ page }) => {
		// Two page loads, each waiting at most PAGE_MS.
		test.setTimeout(2 * PAGE_MS);
		const on = await columns(page, gpu, 'view=below');
		const off = await columns(page, gpu, 'view=below&body=off');
		const [sky, panel] = [on[WIDTH / 8], on[(WIDTH * 7) / 8]].sort(
			(a, b) => (a as Color)[0] - (b as Color)[0],
		) as [Color, Color];
		console.log(`OCEANBODY ${gpu}: from below the sky ${tell(sky)} and the panel ${tell(panel)}`);
		// The panel is as white as its light and the sky as blue as it is, though both lie far behind
		// the surface.
		expect(panel[0]).toBeGreaterThan(0.5);
		expect(sky[0]).toBeLessThan(0.3);
		expect(sky[2]).toBeGreaterThan(0.45);
		for (let x = 0; x < on.length; x++)
			for (let c = 0; c < 3; c++)
				expect(Math.abs((on[x]?.[c] as number) - (off[x]?.[c] as number))).toBeLessThan(0.002);
	});
}
