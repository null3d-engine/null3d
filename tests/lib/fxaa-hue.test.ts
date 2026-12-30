// The hue check of FXAA, by the shader's own functions, run on the CPU. FXAA blends up to four pixels
// along an edge. Where the edge ends at a thing of another color that stands in front of it, the
// blend can take that color in, and its brightness alone does not show it: a red post once drew red
// lines into the gray edges behind it. A blend whose hue no texel around the pixel has must step back.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWgsl } from '../../examples/lib/run-wgsl';
import { REPO_ROOT } from './server';

type Texel = [red: number, green: number, blue: number, coverage: number];
type Picture = (x: number, y: number) => Texel;
/** The first and last texel of the drawn part, across and down. */
type Corner = [first: [number, number], last: [number, number]];

const [WIDTH, HEIGHT] = [40, 24];
const WHOLE: Corner = [
	[0, 0],
	[WIDTH - 1, HEIGHT - 1],
];
const LUMINANCE = [0.2126, 0.7152, 0.0722] as const;

const FINAL = readFileSync(join(REPO_ROOT, 'crates/null3d-shaders/wgsl/final.wgsl'), 'utf8');
const FXAA = /^#ifdef FXAA\n(\/\/ FXAA after[\s\S]*?)^#else$/m.exec(FINAL)?.[1] ?? '';
/** The hue check's margin, and the same shader with a margin that no hue leaves. */
const MARGIN = Number(/^const HUE_MARGIN: f32 = ([\d.]+);$/m.exec(FXAA)?.[1]);
const UNCHECKED = FXAA.replace(/^(const HUE_MARGIN: f32 = )[\d.]+;$/m, '$1100.0;');

/** Whether the scene color holds display color, on the 8-bit path, or linear color. */
const COLORS = [
	['display color', true],
	['linear color', false],
] as const;

/** The drawn part of `picture`, row by row, as FXAA smooths it. */
function smoothed(picture: Picture, display: boolean, [first, last] = WHOLE, text = FXAA): Texel[] {
	const run = runWgsl(
		text,
		{},
		{
			display_color: () => display,
			scene_texel: ([x = 0, y = 0]: number[]) => picture(x, y),
		},
	);
	const out: Texel[] = [];
	for (let y = first[1]; y <= last[1]; y++)
		for (let x = first[0]; x <= last[0]; x++)
			out.push(run('pixel_color', [x + 0.5, y + 0.5], first, last) as Texel);
	return out;
}

/** The pixels of the whole picture, each with its place. */
const placed = (pixels: Texel[]) =>
	pixels.map((texel, p) => ({ texel, x: p % WIDTH, y: Math.floor(p / WIDTH) }));

/** How far a pixel's channels lie apart: 0 for a gray. */
const tint = ([r, g, b]: Texel) => Math.max(r, g, b) - Math.min(r, g, b);

/** A color as FXAA compares it: as it is on the 8-bit path, and below 1 otherwise. */
function squeezed([r, g, b, a]: Texel, display: boolean): Texel {
	const scale = display ? 1 : 1 / (1 + r * LUMINANCE[0] + g * LUMINANCE[1] + b * LUMINANCE[2]);
	return [r * scale, g * scale, b * scale, a];
}
const hue = ([r, g, b]: Texel) => [r - g, b - g] as const;
/** The brightness that FXAA compares. */
function brightness([r, g, b]: Texel, display: boolean): number {
	const sum = r * LUMINANCE[0] + g * LUMINANCE[1] + b * LUMINANCE[2];
	return display ? sum : Math.sqrt(sum);
}

/** The same numbers in each run, from 0 to 1. */
function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
}

const POST = { left: 18, right: 21 };
const POSTS = { red: [0.76, 0.05, 0.015], blue: [0.04, 0.2, 1], green: [0.02, 0.4, 0.05] } as const;

/** Bands of two grays, whose level edges end at a post of `color` in front of them. */
const bands =
	([r, g, b]: readonly [number, number, number]): Picture =>
	(x, y) => {
		if (x >= POST.left && x <= POST.right) return [r, g, b, 1];
		const gray = ((y >> 3) + (x >> 4)) % 2 ? 0.73 : 0.12;
		return [gray, gray, gray, 1];
	};
/** Whether column `x` lies more than a pixel away from the post. */
const away = (x: number) => x < POST.left - 1 || x > POST.right + 1;

describe('the hue check of FXAA', () => {
	for (const [name, display] of COLORS) {
		for (const [color, post] of Object.entries(POSTS))
			test(`a ${color} post leaves the edges behind it gray, in ${name}`, () => {
				const behind = placed(smoothed(bands(post), display)).filter(({ x }) => away(x));
				expect(Math.max(...behind.map(({ texel }) => tint(texel)))).toBeLessThan(1e-6);
			});

		test(`a blend shows no hue that the texels around its pixel lack, in ${name}`, () => {
			const next = random(7);
			// Blocks of grays and strong colors, up to 50 times as bright as white in linear color.
			const blocks = Array.from({ length: 90 }, (): Texel => {
				const light = display ? 1 : 50 ** (2 * next() - 1);
				if (next() < 0.5) {
					const gray = light * next();
					return [gray, gray, gray, 1];
				}
				return [light * next() ** 3, light * next() ** 3, light * next() ** 3, 1];
			});
			const picture: Picture = (x, y) =>
				blocks[(x >> 2) + 10 * Math.floor((y + (x >> 3)) / 4)] ?? [0, 0, 0, 1];
			const at = (x: number, y: number) =>
				squeezed(
					picture(Math.min(Math.max(x, 0), WIDTH - 1), Math.min(Math.max(y, 0), HEIGHT - 1)),
					display,
				);
			let strayed = 0;
			for (const { texel, x, y } of placed(smoothed(picture, display))) {
				const around = [at(x, y), at(x - 1, y - 1), at(x + 1, y - 1), at(x - 1, y + 1)];
				around.push(at(x + 1, y + 1));
				const margin = MARGIN * Math.max(...around.map((c) => brightness(c, display))) + 1e-6;
				const shown = hue(squeezed(texel, display));
				for (const k of [0, 1] as const) {
					const range = around.map((c) => hue(c)[k]);
					if (shown[k] < Math.min(...range) - margin || shown[k] > Math.max(...range) + margin)
						strayed++;
				}
			}
			expect(MARGIN).toBeGreaterThan(0);
			expect(strayed).toBe(0);
		});

		test(`a gray edge beside a highlight stays gray, in ${name}`, () => {
			// A lamp's color past white in linear color, and full on the 8-bit path.
			const lamp = display ? ([1, 0.7, 0.4] as const) : ([20, 14, 8] as const);
			const behind = placed(smoothed(bands(lamp), display)).filter(({ x }) => away(x));
			expect(Math.max(...behind.map(({ texel }) => tint(texel)))).toBeLessThan(1e-6);
		});

		test(`a scene in one corner of the canvas takes nothing from past it, in ${name}`, () => {
			const corner: Corner = [
				[0, 5],
				[25, 20],
			];
			const [columns, rows] = [26, 16];
			const scene = bands(POSTS.red);
			const picture: Picture = (x, y) =>
				x > corner[1][0] || y < corner[0][1] || y > corner[1][1] ? [0, 3, 0, 1] : scene(x, y);
			const pixels = smoothed(picture, display, corner);
			expect(pixels.length).toBe(columns * rows);
			const behind = pixels.filter((_, p) => away(p % columns));
			expect(Math.max(...behind.map(tint))).toBeLessThan(1e-6);
		});

		test(`the edges of a transparent canvas keep their color and coverage, in ${name}`, () => {
			// Level strips of gray end at the post, with nothing behind them, and cover what they draw.
			const scene = bands(POSTS.red);
			const picture: Picture = (x, y) => {
				const texel = scene(x, y);
				return texel[0] === 0.12 ? [0, 0, 0, 0] : texel;
			};
			const pixels = placed(smoothed(picture, display));
			const behind = pixels.filter(({ x }) => away(x));
			expect(Math.max(...behind.map(({ texel }) => tint(texel)))).toBeLessThan(1e-6);
			// Some edges are smooth, and no pixel covers less than nothing or more than all of itself.
			expect(behind.some(({ texel }) => texel[3] > 0.1 && texel[3] < 0.9)).toBe(true);
			expect(Math.min(...pixels.map(({ texel }) => texel[3]))).toBeGreaterThanOrEqual(0);
			expect(Math.max(...pixels.map(({ texel }) => texel[3]))).toBeLessThanOrEqual(1 + 1e-6);
			// A pixel in the open, four pixels from every strip, stays clear.
			for (const { texel, x, y } of pixels)
				if (y >> 3 !== 1 && y % 8 === 4 && x < 12) expect(texel).toEqual([0, 0, 0, 0]);
		});

		test(`a smooth change of hue keeps its smooth edges, in ${name}`, () => {
			// A third of the way from blue to orange over the picture, under slanted shadows, in the
			// steps of the packed HDR format: 6 bits for red and green, and 5 for blue.
			const stored = (value: number, bits: number) => {
				const step = 2 ** (Math.floor(Math.log2(value)) - bits);
				return Math.round(value / step) * step;
			};
			const picture: Picture = (x, y) => {
				const along = x / (3 * WIDTH) + 0.3;
				const light = (y + 0.13 * x) % 12 < 6 ? 1 : 0.35;
				const [r, g, b] = [0.2 + 0.7 * along, 0.5, 0.9 - 0.7 * along];
				return [stored(r * light, 6), stored(g * light, 6), stored(b * light, 5), 1];
			};
			const pixels = smoothed(picture, display);
			expect(pixels).toEqual(smoothed(picture, display, WHOLE, UNCHECKED));
			expect(placed(pixels).some(({ texel, x, y }) => texel[1] !== picture(x, y)[1])).toBe(true);
		});

		test.each([-0.02, -2])(`a block of light at %p stays dark and finite, in ${name}`, (light) => {
			// A light map with negative texels gives such a color, here inside a black band.
			const picture: Picture = (x, y) => {
				if (x >= 16 && x < 24 && y >= 8 && y < 16) return [light, light, light, 1];
				return y < 4 ? [0.8, 0.8, 0.8, 1] : [0, 0, 0, 1];
			};
			const pixels = placed(smoothed(picture, display));
			expect(pixels.every(({ texel }) => texel.every(Number.isFinite))).toBe(true);
			const dark = pixels.filter(({ y }) => y >= 6);
			expect(Math.max(...dark.map(({ texel }) => Math.max(...texel.slice(0, 3))))).toBeLessThan(
				1e-6,
			);
		});
	}
});
