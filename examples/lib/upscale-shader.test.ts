// The temporal upscale rebuilds a canvas from a smaller picture and a history. These tests run the
// shader's own functions on the CPU, over a fine pattern that moves by a part of a pixel in each
// frame, and compare the picture with one drawn from many samples. A mistake in the sign of the
// offset, in the direction of the motion or in the weights makes each of them fail.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runWgsl, type Value } from './run-wgsl';

const file = (name: string) =>
	readFileSync(new URL(`../../crates/null3d-shaders/wgsl/${name}`, import.meta.url), 'utf8');
const shader = file('upscale.wgsl');
const temporal = file('lib/temporal.wgsl');

type Color = [number, number, number];
/** What a sample shows: a color, a distance, and how far its surface moved to the right since then. */
interface Shown {
	color: Color;
	distance: number;
	moved?: number;
}
type Pattern = (x: number, y: number, frame: number) => Shown;

const [WIDTH, HEIGHT] = [16, 10];
/** The pixels at the canvas's edge that the measures leave out: a moving picture enters there. */
const EDGE = 3;

/** Element `index` of the Halton sequence of base `base`. */
function halton(index: number, base: number): number {
	let [result, part, left] = [0, 1, index];
	while (left > 0) {
		part /= base;
		result += part * (left % base);
		left = Math.floor(left / base);
	}
	return result;
}

const lit = (v: number): Color => [v, v, v];
const luma = (c: number[]) => ((c[0] ?? 0) + (c[1] ?? 0) + (c[2] ?? 0)) / 3;

/** What a run of frames may set. */
interface Drawn {
	/** How far the pattern moves to the right in each frame, in the canvas's pixels. */
	speed?: number;
	/** The move that the motion target tells the shader: the pattern's own unless given. */
	told?: number;
	/** How much a blended surface changed each pixel, from 0 to 1. */
	changed?: number;
	/** The frame that starts the history again. */
	cutAt?: number;
}

/** Draws `frames` frames of `pattern`, which moves `speed` pixels to the right in each, through the shader. */
function rebuild(
	pattern: Pattern,
	ratio: number,
	frames: number,
	{ speed = 0, told = speed, changed = 0, cutAt = -1 }: Drawn = {},
): number[][] {
	const small = [Math.round(WIDTH / ratio), Math.round(HEIGHT / ratio)] as const;
	const length = Math.ceil(8 * ratio * ratio);
	const at = (x: number, y: number) =>
		Math.min(HEIGHT - 1, Math.max(0, y)) * WIDTH + Math.min(WIDTH - 1, Math.max(0, x));
	const block: { [name: string]: Value } = {
		size: [...small, 1 / small[0], 1 / small[1]],
		settings: [0, 1, 1, 0],
		parity: [0, 1, 1, 0],
		offset: [0, 0, WIDTH, HEIGHT],
	};
	let history: number[][] = Array.from({ length: WIDTH * HEIGHT }, () => [0, 0, 0, 0]);
	let picture: Shown[] = [];
	let last: typeof picture = [];
	const texel = (of: typeof picture, [x = 0, y = 0]: number[]) =>
		of[Math.min(small[1] - 1, Math.max(0, y)) * small[0] + Math.min(small[0] - 1, Math.max(0, x))];
	/** The nearest surface around a texel, as the shader's first step keeps it. */
	const nearest = (of: Shown[], [x = 0, y = 0]: number[]) => {
		let found = texel(of, [x, y]) as Shown;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const near = texel(of, [x + dx, y + dy]) as Shown;
				if (near.distance < found.distance) found = near;
			}
		return found;
	};
	const run = runWgsl(
		`${shader}\n${temporal}`,
		{ block },
		{
			exp: (v: number) => Math.exp(v),
			length: ([x = 0, y = 0]: number[]) => Math.hypot(x, y),
			mix: (a: number[], b: number[], share: number) =>
				a.map((v, c) => v * (1 - share) + (b[c] as number) * share),
			color_at: (place: number[]) => texel(picture, place)?.color,
			converted_at: (place: number[]) => {
				const { distance, moved = told } = nearest(picture, place);
				return [moved / WIDTH, 0, distance, changed];
			},
			last_distance_at: (place: number[]) => (last.length ? nearest(last, place).distance : 0),
			kept_at: ([x = 0, y = 0]: number[]) => Math.max((history[at(x, y)]?.[3] ?? 0) - 1, 0),
			history_at: ([px = 0, py = 0]: number[]) => {
				const [x, y] = [Math.floor(px - 0.5), Math.floor(py - 0.5)];
				const [fx, fy] = [px - 0.5 - x, py - 0.5 - y];
				return [0, 1, 2].map((c) => {
					const read = (dx: number, dy: number) => history[at(x + dx, y + dy)]?.[c] ?? 0;
					const row = (dy: number) => read(0, dy) * (1 - fx) + read(1, dy) * fx;
					return row(0) * (1 - fy) + row(1) * fy;
				});
			},
		},
	);
	for (let frame = 0; frame < frames; frame++) {
		const jitter = [halton((frame % length) + 1, 2) - 0.5, halton((frame % length) + 1, 3) - 0.5];
		const [right = 0, up = 0] = jitter;
		last = picture;
		picture = Array.from({ length: small[0] * small[1] }, (_, index) =>
			pattern(
				(((index % small[0]) + 0.5 - right) * WIDTH) / small[0] - speed * frame,
				((Math.floor(index / small[0]) + 0.5 + up) * HEIGHT) / small[1],
				frame,
			),
		);
		block.offset = [right, up, WIDTH, HEIGHT];
		block.settings = [0, frame === 0 || frame === cutAt ? 1 : 0, 1, 0];
		history = history.map(
			(_, index) =>
				run('upscaled', [(index % WIDTH) + 0.5, Math.floor(index / WIDTH) + 0.5]) as number[],
		);
	}
	return history;
}

/** The picture of `frame` from `samples` x `samples` samples in each pixel, blended as light. */
function reference(pattern: Pattern, frame: number, speed: number, samples = 8): number[] {
	return Array.from({ length: WIDTH * HEIGHT }, (_, index) => {
		let sum = 0;
		for (let y = 0; y < samples; y++)
			for (let x = 0; x < samples; x++)
				sum +=
					luma(
						pattern(
							(index % WIDTH) + (x + 0.5) / samples - speed * frame,
							Math.floor(index / WIDTH) + (y + 0.5) / samples,
							frame,
						).color,
					) ** 2;
		return Math.sqrt(sum / samples ** 2);
	});
}

/** The mean difference from `wanted` in levels of 255, inside the canvas's edge. */
function error(picture: number[][], wanted: number[]): number {
	let [sum, count] = [0, 0];
	for (let y = EDGE; y < HEIGHT - EDGE; y++)
		for (let x = EDGE; x < WIDTH - EDGE; x++) {
			const place = y * WIDTH + x;
			sum += Math.abs(luma(picture[place] as number[]) - (wanted[place] as number));
			count++;
		}
	return (sum / count) * 255;
}

/** The first frame alone, which has no history: this frame's samples and nothing else. */
const alone = (pattern: Pattern, ratio: number) => rebuild(pattern, ratio, 1);

/** Bars 1.7 pixels wide that lean over: finer than the smaller picture's pixels. */
const bars: Pattern = (x, y) => ({
	color: lit(((((x + y * 0.31) / 3.4) % 1) + 1) % 1 < 0.5 ? 0.85 : 0.2),
	distance: 10,
});

describe('the temporal upscale', () => {
	test.each([1.41, 1.63, 1.73])('gathers a held fine pattern over the sequence at %d', (ratio) => {
		const wanted = reference(bars, 0, 0);
		const settled = error(rebuild(bars, ratio, 24), wanted);
		expect(settled).toBeLessThan(error(alone(bars, ratio), wanted) * 0.45);
	});

	test('keeps the fine pattern while it moves by a part of a pixel in each frame', () => {
		const [frames, speed] = [16, 0.37];
		const wanted = reference(bars, frames - 1, speed);
		const told = error(rebuild(bars, 1.63, frames, { speed }), wanted);
		// Without the motion the history holds another place's bars.
		expect(told).toBeLessThan(error(rebuild(bars, 1.63, frames, { speed, told: 0 }), wanted) * 0.8);
	});

	test('leaves no trail where a near surface uncovers a far one', () => {
		// A dark block 6 pixels wide passes to the right at 1.5 pixels in each frame, over a light wall
		// that holds still.
		const passing =
			(far: number): Pattern =>
			(x, _, frame) => {
				const place = x - frame * 1.5;
				const near = place > -14 && place < -8;
				return near
					? { color: lit(0.1), distance: far, moved: 1.5 }
					: { color: lit(0.8), distance: 10, moved: 0 };
			};
		const wanted = reference(passing(2), 18, 0);
		const clean = error(rebuild(passing(2), 1.63, 19), wanted);
		expect(clean).toBeLessThan(6);
	});

	test('lets a changed pixel follow this frame more than an unchanged one', () => {
		const flash: Pattern = (x, y, frame) => ({
			color: lit(0.4 + 0.15 * Math.sin(x + y) + (frame === 12 ? 0.1 : 0)),
			distance: 10,
		});
		const wanted = reference(flash, 12, 0);
		const still = error(rebuild(flash, 1.63, 13), wanted);
		expect(error(rebuild(flash, 1.63, 13, { changed: 1 }), wanted)).toBeLessThan(still);
	});

	test('takes nothing of the history in the frame of a camera cut', () => {
		const cut: Pattern = (x, y, frame) =>
			frame < 8 ? { color: lit(0.9), distance: 10 } : bars(x, y, frame);
		const settled = rebuild(cut, 1.63, 9, { cutAt: 8 });
		for (const [, , , alpha = 0] of settled) expect(alpha).toBeLessThanOrEqual(2);
		expect(error(settled, reference(bars, 0, 0))).toBeLessThan(60);
	});

	test('drops a history that a nearer surface hid, and keeps the one of a thin surface', () => {
		const shown = (distances: number[]) => {
			const run = runWgsl(
				shader,
				{ block: {} },
				{ last_distance_at: ([x = 0, y = 0]: number[]) => distances[y * 3 + x] ?? 0 },
			);
			return run('was_shown', [1.5, 1.5], 10);
		};
		expect(shown(Array(9).fill(2))).toBe(false);
		expect(shown(Array(9).fill(10))).toBe(true);
		// Some of the last frame's samples missed a leaf that this frame's hit, or hit one it missed.
		expect(shown([2, 2, 2, 2, 2, 2, 2, 2, 10])).toBe(true);
		expect(shown(Array(9).fill(50))).toBe(true);
	});

	test('counts a sample at the pixel itself most, and a fast pixel keeps little', () => {
		const run = runWgsl(shader, { block: {} }, { exp: (v: number) => Math.exp(v) });
		expect(run('sample_weight', 0)).toBe(1);
		expect(run('new_weight', 0)).toBe(1);
		expect(run('sample_weight', 0.5) as number).toBeLessThan(run('sample_weight', 0.1) as number);
		expect(run('most_kept', 0)).toBe(32);
		expect(run('most_kept', 1) as number).toBeCloseTo(32 / 25, 5);
	});

	test('finds where a point stood in the last frame', () => {
		// The last camera saw everything a tenth of the screen farther right and up.
		const reproject = (v: number[]) => [(v[0] as number) + 0.2, (v[1] as number) + 0.2, v[2], v[3]];
		const run = runWgsl(
			shader
				.replace('block.reproject * vec4f(', 'reproject(vec4f(')
				.replace('depth, 1.0);\n    let w', 'depth, 1.0));\n    let w'),
			{ block: {} },
			{ reproject: reproject as never },
		);
		const [x = 0, y = 0] = run('moved', [0.5, 0.5], 0.3, [0.01, 0]) as number[];
		expect(x).toBeCloseTo(-0.1 + 0.01, 6);
		expect(y).toBeCloseTo(0.1, 6);
	});
});
