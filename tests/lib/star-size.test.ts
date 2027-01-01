// A star is far smaller than a pixel, so the physical sky draws it as a small spot. These tests run
// the size and the light of that spot, as the sky's shader writes them, over the pixels of a picture
// at each render scale. They need no GPU.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const SOURCE = readFileSync(
	new URL('../../crates/null3d-shaders/wgsl/sky_physical.wgsl', import.meta.url),
	'utf8',
);

/** A constant of the shader. */
const constant = (name: string): number =>
	Number(new RegExp(`const ${name}: f32 = ([\\d.e-]+);`).exec(SOURCE)?.[1]);

const STAR_SIZE = constant('STAR_SIZE');
const STAR_PIXELS = constant('STAR_PIXELS');

/** A WGSL function of plain numbers as JavaScript. A star's distance from a pixel is a number here. */
function shaderFunction(name: string): (...args: number[]) => number {
	const text = new RegExp(`fn ${name}\\(([^)]*)\\)[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(
		SOURCE,
	) as RegExpExecArray;
	const params = (text[1] as string).split(',').map((param) => param.split(':')[0]?.trim());
	const body = (text[2] as string).replace(/\blet\b/g, 'const');
	return new Function(
		'STAR_PIXELS',
		'PI',
		`const { max, sin, exp, abs: length } = Math;
		const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
		return function (${params.join(', ')}) {${body}\n};`,
	)(STAR_PIXELS, Math.PI) as (...args: number[]) => number;
}

const starSize = shaderFunction('star_size');
const starLight = shaderFunction('star_light');

/** The width in radians of a pixel in the middle of a picture `height` pixels high, 45 degrees up. */
const pixelWidth = (height: number) => (2 * Math.tan(Math.PI / 8)) / height;
/** That pixel as the shader measures it, over both its sides. */
const measured = (height: number) => Math.SQRT2 * pixelWidth(height);
/** The spot of a mapped star in a picture at `scale` of a canvas `canvas` pixels high. */
const mapped = (canvas: number, scale: number) =>
	starSize(measured(Math.ceil(canvas * scale)), 0.95, STAR_SIZE, 1 - scale);

const SCALES = [0.5, 0.71, 0.75, 1];
/** The pixels in the height of a canvas of 1080 CSS pixels, at pixel ratios of 1 and 2. */
const CANVASES = [1080, 2160];

/** The light of a whole star, and of its brightest pixel, with its middle off a pixel's middle. */
function drawn(height: number, size: number, [across, up]: readonly [number, number]) {
	const width = pixelWidth(height);
	let light = 0;
	let peak = 0;
	for (let y = -12; y <= 12; y++)
		for (let x = -12; x <= 12; x++) {
			const away = Math.hypot(x - across, y - up) * width;
			// High in the sky a star does not twinkle.
			const pixel = starLight(away, 0, 1, size, 1, 0, 0);
			light += pixel * width * width;
			peak = Math.max(peak, pixel);
		}
	return { light, peak };
}

/** Places of a star between the middles of four pixels, in pixels. */
const PLACES = [0, 0.25, 0.5].flatMap((x) => [0, 0.25, 0.5].map((y) => [x, y] as const));

describe('the size of a star', () => {
	test('is the same to the last bit at the full render scale', () => {
		for (let height = 90; height <= 4320; height += 45) {
			const pixel = measured(height);
			expect(starSize(pixel, 0.95, STAR_SIZE, 0)).toBe(Math.max(pixel * 0.95, STAR_SIZE));
			expect(starSize(pixel, 1, 0.0003, 0)).toBe(Math.max(pixel, 0.0003));
		}
	});

	test('does not grow with the wider pixels of a lower render scale', () => {
		for (const canvas of CANVASES)
			for (const scale of SCALES) expect(mapped(canvas, scale)).toBe(mapped(canvas, 1));
	});

	test('follows a falling render scale with no jump', () => {
		// A small canvas, so the least spot of its pixels shows over most of the way.
		for (let scale = 1; scale > 0.25; scale -= 0.01) {
			const step = mapped(540, scale - 0.01) / mapped(540, scale);
			expect(Math.abs(step - 1)).toBeLessThan(0.05);
		}
	});
});

describe('the light of a star', () => {
	test('stays whole at each render scale, wherever the star lies between the pixels', () => {
		for (const canvas of CANVASES)
			for (const scale of SCALES)
				for (const place of PLACES) {
					const height = Math.ceil(canvas * scale);
					const { light } = drawn(height, mapped(canvas, scale), place);
					expect(Math.abs(light - 1)).toBeLessThan(0.03);
				}
	});

	test('stays whole at the least spot, which a small canvas at a low render scale takes', () => {
		const spot = mapped(360, 0.25);
		expect(spot).toBeGreaterThan(mapped(360, 1));
		for (const place of PLACES)
			expect(Math.abs(drawn(90, spot, place).light - 1)).toBeLessThan(0.05);
	});

	test('keeps its brightest pixel, so a faint star still shows over the sky', () => {
		for (const canvas of CANVASES) {
			const whole = drawn(canvas, mapped(canvas, 1), [0, 0]).peak;
			for (const scale of SCALES) {
				const { peak } = drawn(Math.ceil(canvas * scale), mapped(canvas, scale), [0, 0]);
				expect(peak / whole).toBeGreaterThan(0.95);
			}
		}
	});
});
