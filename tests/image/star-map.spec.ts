// A star of a star map is a small point of light at its own place, in its own color. It gives the same
// whole light at every resolution, and it keeps that light while the camera turns by parts of a
// pixel, so it does not flicker. The spec adds up the light close to the star, over the dark sky
// around it, so it needs no reference picture. The haze near the horizon and a cloud take the star's
// light away.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
	width: number;
	height: number;
}

/** The star's light in a picture: red, green and blue, and how it spreads. */
interface Star {
	light: [number, number, number];
	/** Its middle, in picture heights from the middle of the picture. */
	place: [number, number];
	/** The pixels whose light is over a tenth of the brightest one's. */
	pixels: number;
	/** The brightest pixel's light, and the most that a pixel far from the star has. */
	peak: number;
	elsewhere: number;
}

const [WIDTH, HEIGHT] = [160, 90];
/** The part of the picture's height, to each side of the middle, that holds the star. */
const NEAR = 0.15;
/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;

/** A value of a picture as linear light. */
const linear = (value: number) => {
	const v = value / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** The star in the picture that the sketch draws with these switches, at `scale` times the size. */
async function star(page: Page, gpu: string, scale: number, query: string): Promise<Star> {
	const [width, height] = [WIDTH * scale, HEIGHT * scale];
	const sketch = `/tests/pages/sketches/star-map-sketch.ts?${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&size=${width}x${height}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	const light: Star['light'] = [0, 0, 0];
	const place: Star['place'] = [0, 0];
	let elsewhere = 0;
	const lit: number[] = [];
	let sum = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let over = 0;
			const rgb = [0, 0, 0];
			for (let c = 0; c < 3; c++) {
				// The first pixel holds the plain sky.
				const value =
					linear(pixels[(y * width + x) * 4 + c] as number) - linear(pixels[c] as number);
				rgb[c] = value;
				over += value;
			}
			const [across, up] = [(x + 0.5 - width / 2) / height, (y + 0.5 - height / 2) / height];
			if (Math.max(Math.abs(across), Math.abs(up)) > NEAR) {
				elsewhere = Math.max(elsewhere, over);
				continue;
			}
			for (let c = 0; c < 3; c++) light[c] = (light[c] as number) + (rgb[c] as number) / scale ** 2;
			if (over <= 0) continue;
			lit.push(over);
			sum += over;
			place[0] += over * across;
			place[1] += over * up;
		}
	const most = lit.reduce((a, b) => Math.max(a, b), 0);
	return {
		light,
		place: [place[0] / sum, place[1] / sum],
		pixels: lit.filter((over) => over > most / 10).length,
		peak: most,
		elsewhere,
	};
}

const total = ({ light }: Star) => light[0] + light[1] + light[2];

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a mapped star is a point that keeps its light at any size and turn on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 5);
		const still = await star(page, gpu, 1, '');
		// Bright enough to measure, and under the picture's whitest value even at the larger size.
		expect(still.peak).toBeGreaterThan(0.1);
		expect(still.peak).toBeLessThan(0.7);
		// Away from the star there is only the noise that hides the steps between the values.
		expect(still.elsewhere).toBeLessThan(still.peak / 100);
		expect(still.pixels).toBeLessThan(25);
		// The map may move a star by a part of a degree in a view of five.
		expect(Math.hypot(...still.place)).toBeLessThan(0.05);

		const large = await star(page, gpu, 2, '');
		// The star keeps its size in the sky, so it covers more of the smaller pixels.
		expect(large.pixels).toBeLessThan(60);
		expect(large.peak, 'the larger picture holds the star under white').toBeLessThan(2.4);
		expect(total(large) / total(still), 'at twice the size').toBeCloseTo(1, 1);

		// The camera turns by parts of a pixel, and the star moves the other way across the picture.
		for (const part of [0.25, 0.5, 0.75]) {
			const turned = await star(page, gpu, 1, `aside=${part / HEIGHT}`);
			expect(total(turned) / total(still), `${part} of a pixel`).toBeCloseTo(1, 1);
			expect(Math.abs(turned.place[0] - still.place[0]) * HEIGHT).toBeCloseTo(part, 0);
		}

		// Two and a half degrees up, the star shines through some fifteen times the air overhead.
		const low = await star(page, gpu, 1, 'ascension=3');
		expect(total(low) / total(still)).toBeLessThan(0.3);
		const covered = await star(page, gpu, 1, 'cover=1');
		expect(covered.peak).toBeLessThan(still.peak / 10);

		const [cool, hot] = [
			await star(page, gpu, 1, 'kelvin=3500'),
			await star(page, gpu, 1, 'kelvin=20000'),
		];
		expect(cool.light[0]).toBeGreaterThan(cool.light[2] * 1.5);
		expect(hot.light[2]).toBeGreaterThan(hot.light[0] * 1.2);
	});
