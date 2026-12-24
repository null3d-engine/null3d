// The light that a sea's own water scatters back must hide the bed under deep water and leave it in
// plain sight under shallow water. The page draws one sea over an even slope, white or red. At every
// depth between, the water must show the bed's light and its own in the shares that its distance sets,
// each color on its own, so no gray band stands between the shallows and the deep. On the way from sand
// to deep blue, no color may stop with an edge on the screen. From below, the
// water must not hide the sky. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;
/** The page's camera height, and the bed's depth in meters under it and its fall for each meter. */
const EYE = 60;
const BED = 20.5;
const FALL = 39 / 80;
/** The meters of water that hide about two thirds of the bed. */
const DISTANCE = 8;

type Color = [number, number, number];

/** The mean linear color of each column of the page with these switches. */
async function columns(page: Page, gpu: string, switches: string): Promise<Color[]> {
	const sketch = encodeURIComponent(`/tests/pages/sketches/ocean-body-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=160x90&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	const linear = (byte: number) => {
		const v = byte / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	return Array.from({ length: frame.width }, (_, x) => {
		const sum: Color = [0, 0, 0];
		for (let y = 0; y < frame.height; y++)
			for (let c = 0; c < 3; c++)
				sum[c] = (sum[c] as number) + linear(pixels[(y * frame.width + x) * 4 + c] as number);
		return sum.map((v) => v / frame.height) as Color;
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
		test.setTimeout(PAGE_MS * 3);
		const white = await columns(page, gpu, 'bed=white');
		const red = await columns(page, gpu, 'bed=red');
		const dark = await columns(page, gpu, 'bed=white&light=0');
		const depth = depths(white.length);
		// How far a picture's columns lie from the shares that their depths set, and how much red rises
		// again with depth. A white bed is as bright as the water's white tint, so only the red bed
		// shows a tint that the water scatters by mistake.
		const check = (frame: Color[]) => {
			const deep = frame.at(-1) as Color;
			const passes = (x: number) => share(depth[x] as number, x, frame.length, 90);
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

	test(`ocean-body: the sky shows through the surface from below on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 2);
		const on = await columns(page, gpu, 'view=below');
		const off = await columns(page, gpu, 'view=below&body=off');
		const middle = on.length / 2;
		console.log(
			`OCEANBODY ${gpu}: from below ${tell(on[middle] as Color)}, without the body ${tell(off[middle] as Color)}`,
		);
		expect(off[middle]?.[2] as number).toBeGreaterThan(0.1);
		for (let x = 0; x < on.length; x++)
			for (let c = 0; c < 3; c++)
				expect(Math.abs((on[x]?.[c] as number) - (off[x]?.[c] as number))).toBeLessThan(0.002);
	});
}
