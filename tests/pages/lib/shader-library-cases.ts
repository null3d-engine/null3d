// The cases of the shader library test: each library function with sample inputs, and a reference
// in TypeScript for its results. The library test shader (`test_library.wgsl`) numbers the
// functions in the same order as `FUNCTIONS`, and a unit test checks that the two agree.
//
// A case's inputs are eight texels of four 32-bit values, and its results are sixteen values, four
// per texel, as the test shader lays them out. The references compute in 64-bit floats, except
// where a subtraction cancels most of an operand: there 64-bit arithmetic keeps digits that a GPU
// loses, so those references round at each operation to 32-bit floats, as the shader does. A GPU
// computes in 32-bit floats, and its built-in functions such as `pow` and `sin` may differ from
// exact results by a few units, so float results must agree within a tolerance. Hashes are
// whole numbers and must agree bit for bit.

import { CARD_BAND } from '../../../packages/engine/levels/cards.js';
import {
	FOG_CURVE_EXP2,
	FOG_CURVE_EXPONENTIAL,
	FOG_CURVE_LINEAR,
	FOG_CURVE_NONE,
} from '../../../packages/engine/src/generated/core.ts';
import { VERTEX_CARD_RANK_SCALE } from '../../../packages/engine/src/generated/gpu.ts';
import { linearToSrgb, srgbToLinear } from '../../../packages/engine/src/math/color.ts';
import { inverseLerp, mapLinear, smoothstep } from '../../../packages/engine/src/math/math.ts';
import { setAxisAngle } from '../../../packages/engine/src/math/namespaces/quat.ts';
import { transformQuat } from '../../../packages/engine/src/math/vec3.ts';
import { dfgLut } from './dfg-table.ts';

type V2 = [number, number];
export type V3 = [number, number, number];
type V4 = [number, number, number, number];

/** Input texels per case, after the texel that holds the function number. */
export const INPUT_TEXELS = 8;
/** Results per case: four texels of four values. */
export const RESULT_VALUES = 16;

/** One case's inputs, as floats or as whole numbers that share the same bits. */
export class Inputs {
	readonly bits = new Uint32Array(INPUT_TEXELS * 4);
	private readonly floats = new Float32Array(this.bits.buffer);

	/** Writes floats into a texel, from its first value on. */
	setF(texel: number, values: readonly number[]): this {
		this.floats.set(values, texel * 4);
		return this;
	}

	/** Writes whole numbers into a texel, from its first value on. */
	setU(texel: number, values: readonly number[]): this {
		this.bits.set(
			values.map((v) => v >>> 0),
			texel * 4,
		);
		return this;
	}

	/** A texel as floats. */
	f(texel: number): V4 {
		const at = texel * 4;
		return [this.floats[at]!, this.floats[at + 1]!, this.floats[at + 2]!, this.floats[at + 3]!];
	}

	/** A texel as whole numbers. */
	u(texel: number): V4 {
		const at = texel * 4;
		return [this.bits[at]!, this.bits[at + 1]!, this.bits[at + 2]!, this.bits[at + 3]!];
	}
}

/** Results in the shader's layout, and whether they are whole numbers. */
export interface Expected {
	values: number[];
	whole: boolean;
}

/** A library function, the inputs of its cases, and its reference. */
/** How the GPU path that draws a case starts the rows of a view's target. */
export interface TargetRows {
	/** True when the first row is the top of the image, as WebGPU draws it. */
	fromTop: boolean;
}

export interface LibraryFunction {
	/** The function's path in the library, such as `math::square`. */
	name: string;
	/** Each case's inputs, from a random number generator that the test seeds. */
	cases(random: () => number): Inputs[];
	/** The results the function must give for a case's inputs. */
	expected(i: Inputs, rows: TargetRows): Expected;
	/**
	 * The largest difference allowed, relative to the expected value or to 1, whichever is larger.
	 * Whole numbers must match exactly.
	 */
	tolerance?: number;
}

/** The tolerance of most float results. */
export const DEFAULT_TOLERANCE = 1e-4;
/**
 * The tolerance of results that pass through a struct, which some WebGL2 drivers keep at half
 * precision: half precision's rounding, 2^-11, with room for the GPU's own.
 */
const HALF_TOLERANCE = 1e-3;
/**
 * The tolerance of results that go through `sin` and `cos`, which WGSL lets a GPU compute to within
 * 2^-11 of the exact value.
 */
const TRIG_TOLERANCE = 2e-3;
/** Cases per function, besides any fixed ones. */
const SAMPLES = 4;

// Results in the shader's layout.

const pad = (values: readonly number[]) => [...values, 0, 0, 0, 0].slice(0, 4);
const floats = (...rows: (readonly number[])[]): Expected => ({
	values: [...rows, [], [], [], []].slice(0, 4).flatMap(pad),
	whole: false,
});
const whole = (values: readonly number[]): Expected => ({
	values: [...pad(values), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
	whole: true,
});
const scalar = (x: number) => floats([x]);

// Vector math on tuples, as WGSL defines it.

const xyz = (v: V4): V3 => [v[0], v[1], v[2]];
const xy = (v: V4): V2 => [v[0], v[1]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const mul = (a: V3, b: V3): V3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const map3 = (a: V3, f: (x: number) => number): V3 => [f(a[0]), f(a[1]), f(a[2])];
const dot = (a: readonly number[], b: readonly number[]) =>
	a.reduce((sum, x, k) => sum + x * (b[k] ?? 0), 0);
const cross = (a: V3, b: V3): V3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: readonly number[]) => Math.sqrt(dot(a, a));
const normalize = (a: V3): V3 => scale(a, 1 / length(a));
const saturate = (x: number) => Math.min(Math.max(x, 0), 1);
const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t;
const mix3 = (a: V3, b: V3, t: number): V3 => [
	mix(a[0], b[0], t),
	mix(a[1], b[1], t),
	mix(a[2], b[2], t),
];
const fract = (x: number) => x - Math.floor(x);
/** A 3 x 3 matrix, given by columns, times a vector. */
const mat3 = (m: readonly V3[], v: V3): V3 =>
	add(add(scale(m[0]!, v[0]), scale(m[1]!, v[1])), scale(m[2]!, v[2]));
/** GLSL's `smoothstep(low, high, x)`, which the engine's `smoothstep(x, low, high)` matches. */
const smooth = (low: number, high: number, x: number) => smoothstep(x, low, high);

// Random inputs.

/** Mulberry32: a small seeded generator, so every run tests the same inputs. */
export function seededRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const between = (random: () => number, low: number, high: number) =>
	Math.fround(low + (high - low) * random());
const values = (random: () => number, count: number, low: number, high: number) =>
	Array.from({ length: count }, () => between(random, low, high));
const unit = (random: () => number): V3 => {
	for (;;) {
		const v: V3 = [between(random, -1, 1), between(random, -1, 1), between(random, -1, 1)];
		const l = length(v);
		if (l > 0.2 && l < 1) return map3(v, (x) => Math.fround(x / l));
	}
};
/** `SAMPLES` cases, each from one call of `make`. */
const samples =
	(make: (random: () => number) => Inputs) =>
	(random: () => number): Inputs[] =>
		Array.from({ length: SAMPLES }, () => make(random));
/** Cases whose first texel holds `count` floats from `low` to `high`. */
const uniform = (count: number, low: number, high: number) =>
	samples((random) => new Inputs().setF(0, values(random, count, low, high)));

/**
 * A fractal noise case with many octaves near the origin, where the last octave's point stays
 * small enough for 32-bit floats to keep its noise exact. It reaches octave scales up to 2^7.
 */
const MANY_OCTAVES = 8;
const MANY_OCTAVES_POINT = [0.37, -0.81, 0.52];
/**
 * An octave count past the most that the library sums. The octaves it leaves out change the result
 * by far less than the tolerance, so the reference, which sums them all, still holds.
 */
const TOO_MANY_OCTAVES = 40;

// References for null3d::noise, in 32-bit whole numbers.

function pcg(v: number): number {
	const state = (Math.imul(v, 747796405) + 2891336453) >>> 0;
	const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
	return ((word >>> 22) ^ word) >>> 0;
}

/** The reference of `noise::pixel_hash`: the PCG hash of the column and the row in one word. */
export function pixelHash(x: number, y: number): number {
	return pcg(((x & 0xffff) | (y << 16)) >>> 0);
}

function pcg3d(v: readonly number[]): V3 {
	let x = (Math.imul(v[0]!, 1664525) + 1013904223) >>> 0;
	let y = (Math.imul(v[1]!, 1664525) + 1013904223) >>> 0;
	let z = (Math.imul(v[2]!, 1664525) + 1013904223) >>> 0;
	x = (x + Math.imul(y, z)) >>> 0;
	y = (y + Math.imul(z, x)) >>> 0;
	z = (z + Math.imul(x, y)) >>> 0;
	x = (x ^ (x >>> 16)) >>> 0;
	y = (y ^ (y >>> 16)) >>> 0;
	z = (z ^ (z >>> 16)) >>> 0;
	x = (x + Math.imul(y, z)) >>> 0;
	y = (y + Math.imul(z, x)) >>> 0;
	z = (z + Math.imul(x, y)) >>> 0;
	return [x, y, z];
}

const toUnit = (h: number) => (h >>> 8) / 16777216;
const floatBits = (x: number) => new Uint32Array(new Float32Array([x]).buffer)[0]!;
const lattice = (c: V3) => pcg3d(c.map((k) => k >>> 0));
const floor3 = (p: V3): V3 => map3(p, Math.floor);
const fract3 = (p: V3): V3 => map3(p, fract);
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

function gradient(h: number, f: V3): number {
	const k = h & 15;
	const u = k < 8 ? f[0] : f[1];
	const v = k < 4 ? f[1] : k === 12 || k === 14 ? f[0] : f[2];
	return ((k & 1) === 0 ? u : -u) + ((k & 2) === 0 ? v : -v);
}

/** The corners of a lattice cell in the order the shader blends them: x fastest, then y, then z. */
function blendCorners(
	p: V3,
	dimensions: 2 | 3,
	corner: (c: V3, f: V3) => number,
	curve: (t: number) => number,
): number {
	const i = floor3(p);
	const f = fract3(p);
	const u = map3(f, curve);
	const at = (dx: number, dy: number, dz: number) =>
		corner([i[0] + dx, i[1] + dy, i[2] + dz], [f[0] - dx, f[1] - dy, f[2] - dz]);
	const row = (dy: number, dz: number) => mix(at(0, dy, dz), at(1, dy, dz), u[0]);
	const plane = (dz: number) => mix(row(0, dz), row(1, dz), u[1]);
	return dimensions === 2 ? plane(0) : mix(plane(0), plane(1), u[2]);
}

const value = (p: V3, dimensions: 2 | 3) =>
	blendCorners(p, dimensions, (c) => toUnit(lattice(c)[0]), fade);
const perlin = (p: V3, dimensions: 2 | 3) =>
	blendCorners(p, dimensions, (c, f) => gradient(lattice(c)[0], f), fade);

function simplexCorner(c: V3, x: V3, r2: number): number {
	const t = Math.max(r2 - dot(x, x), 0);
	return t * t * t * t * gradient(lattice(c)[0], x);
}

function simplex3(p: V3): number {
	const skew = (p[0] + p[1] + p[2]) / 3;
	const cell = map3(p, (x) => Math.floor(x + skew));
	const unskew = (cell[0] + cell[1] + cell[2]) / 6;
	const x0 = map3(sub(p, cell), (x) => x + unskew);
	const g: V3 = [x0[1] <= x0[0] ? 1 : 0, x0[2] <= x0[1] ? 1 : 0, x0[0] <= x0[2] ? 1 : 0];
	const l = map3(g, (x) => 1 - x);
	const i1: V3 = [Math.min(g[0], l[2]), Math.min(g[1], l[0]), Math.min(g[2], l[1])];
	const i2: V3 = [Math.max(g[0], l[2]), Math.max(g[1], l[0]), Math.max(g[2], l[1])];
	const x1 = map3(sub(x0, i1), (x) => x + 1 / 6);
	const x2 = map3(sub(x0, i2), (x) => x + 1 / 3);
	const x3 = map3(x0, (x) => x - 0.5);
	const n =
		simplexCorner(cell, x0, 0.6) +
		simplexCorner(add(cell, i1), x1, 0.6) +
		simplexCorner(add(cell, i2), x2, 0.6) +
		simplexCorner(add(cell, [1, 1, 1]), x3, 0.6);
	return 32 * n;
}

function simplex2(p: V2): number {
	const skew = (p[0] + p[1]) * 0.36602540378443865;
	const cell: V3 = [Math.floor(p[0] + skew), Math.floor(p[1] + skew), 0];
	const unskew = (cell[0] + cell[1]) * 0.21132486540518713;
	const x0: V3 = [p[0] - (cell[0] - unskew), p[1] - (cell[1] - unskew), 0];
	const i1: V3 = x0[0] > x0[1] ? [1, 0, 0] : [0, 1, 0];
	const x1: V3 = [x0[0] - i1[0] + 0.21132486540518713, x0[1] - i1[1] + 0.21132486540518713, 0];
	const x2: V3 = [x0[0] - 1 + 0.42264973081037427, x0[1] - 1 + 0.42264973081037427, 0];
	const n =
		simplexCorner(cell, x0, 0.5) +
		simplexCorner(add(cell, i1), x1, 0.5) +
		simplexCorner(add(cell, [1, 1, 0]), x2, 0.5);
	return 70 * n;
}

function worley(p: V3, dimensions: 2 | 3): number {
	const i = floor3(p);
	const f = fract3(p);
	let nearest = 8;
	for (let z = dimensions === 3 ? -1 : 0; z <= (dimensions === 3 ? 1 : 0); z++)
		for (let y = -1; y <= 1; y++)
			for (let x = -1; x <= 1; x++) {
				const o: V3 = [x, y, z];
				const h = lattice(add(i, o));
				const point = map3([0, 1, 2] as V3, (k) => (h[k]! >>> 8) / 16777216);
				const d = sub(add(o, point), f);
				if (dimensions === 2) d[2] = 0;
				nearest = Math.min(nearest, dot(d, d));
			}
	return Math.sqrt(nearest);
}

function fbm(noise: (p: V3) => number, p: V3, octaves: number): number {
	let sum = 0;
	let total = 0;
	let amplitude = 1;
	let q = p;
	for (let octave = 0; octave < octaves; octave++) {
		sum += amplitude * noise(q);
		total += amplitude;
		amplitude *= 0.5;
		q = scale(q, 2);
	}
	return total > 0 ? sum / total : 0;
}

// References for null3d::color.

const ACES_INPUT: V3[] = [
	[0.59719, 0.076, 0.0284],
	[0.35458, 0.90834, 0.13383],
	[0.04823, 0.01566, 0.83777],
];
const ACES_OUTPUT: V3[] = [
	[1.60475, -0.10208, -0.00327],
	[-0.53108, 1.10813, -0.07276],
	[-0.07367, -0.00605, 1.07602],
];
const REC2020_TO_SRGB: V3[] = [
	[1.6605, -0.1246, -0.0182],
	[-0.5876, 1.1329, -0.1006],
	[-0.0728, -0.0083, 1.1187],
];
const SRGB_TO_REC2020: V3[] = [
	[0.6274, 0.0691, 0.0164],
	[0.3293, 0.9195, 0.088],
	[0.0433, 0.0113, 0.8956],
];
const AGX_INSET: V3[] = [
	[0.856627153315983, 0.137318972929847, 0.11189821299995],
	[0.0951212405381588, 0.761241990602591, 0.0767994186031903],
	[0.0482516061458583, 0.101439036467562, 0.811302368396859],
];
const AGX_OUTSET: V3[] = [
	[1.1271005818144368, -0.1413297634984383, -0.14132976349843826],
	[-0.11060664309660323, 1.157823702216272, -0.11060664309660294],
	[-0.016493938717834573, -0.016493938717834257, 1.2519364065950405],
];
const AGX_MIN_EV = -12.47393;
const AGX_MAX_EV = 4.026069;

const rrtAndOdtFit = (v: V3) =>
	map3(v, (x) => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081));
export const acesFilmic = (c: V3) =>
	map3(mat3(ACES_OUTPUT, rrtAndOdtFit(mat3(ACES_INPUT, scale(c, 1 / 0.6)))), saturate);
const agxContrast = (v: V3) =>
	map3(v, (x) => {
		const x2 = x * x;
		const x4 = x2 * x2;
		return (
			15.5 * x4 * x2 -
			40.14 * x4 * x +
			31.96 * x4 -
			6.868 * x2 * x +
			0.4298 * x2 +
			0.1191 * x -
			0.00232
		);
	});
/** AgX, with Filament's punchy look after the contrast curve when `punchy` is true. */
export function agx(c: V3, punchy = false): V3 {
	const inset = mat3(AGX_INSET, mat3(SRGB_TO_REC2020, c));
	const logged = map3(
		inset,
		(x) => (Math.log2(Math.max(x, 1e-10)) - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV),
	);
	let contrast = agxContrast(map3(logged, saturate));
	if (punchy) {
		const looked = map3(contrast, (x) => Math.max(x, 0) ** 1.35);
		const luma = 0.2126 * looked[0] + 0.7152 * looked[1] + 0.0722 * looked[2];
		contrast = map3(looked, (x) => luma + 1.4 * (x - luma));
	}
	const curved = mat3(AGX_OUTSET, contrast);
	return map3(
		mat3(
			REC2020_TO_SRGB,
			map3(curved, (x) => Math.max(x, 0) ** 2.2),
		),
		saturate,
	);
}
function neutral(c: V3): V3 {
	const start = 0.8 - 0.04;
	const x = Math.min(...c);
	const toe = x < 0.08 ? x - 6.25 * x * x : 0.04;
	const shifted = map3(c, (v) => v - toe);
	const peak = Math.max(...shifted);
	if (peak < start) return shifted;
	const d = 1 - start;
	const newPeak = 1 - (d * d) / (peak + d - start);
	const g = 1 - 1 / (0.15 * (peak - newPeak) + 1);
	return mix3(scale(shifted, newPeak / peak), [newPeak, newPeak, newPeak], g);
}
function rgbToHsv([r, g, b]: V3): V3 {
	const max = Math.max(r, g, b);
	const d = max - Math.min(r, g, b);
	let h = 0;
	if (d > 0) {
		if (max === r) h = (g - b) / d / 6;
		else if (max === g) h = ((b - r) / d + 2) / 6;
		else h = ((r - g) / d + 4) / 6;
	}
	return [fract(h + 1), d / max, max];
}
function hsvToRgb([h, s, v]: V3): V3 {
	const channel = (k: number) => {
		const p = Math.abs(fract(h + k) * 6 - 3);
		return v * mix(1, saturate(p - 1), s);
	};
	return [channel(1), channel(2 / 3), channel(1 / 3)];
}

// References for null3d::lighting, after three.js's physical lighting.

const INV_PI = 1 / Math.PI;
const fSchlick = (f0: V3, f90: number, vDotH: number) => {
	const fresnel = 2 ** ((-5.55473 * vDotH - 6.98316) * vDotH);
	return map3(f0, (f) => f * (1 - fresnel) + f90 * fresnel);
};
export const dGgx = (alpha: number, nDotH: number) => {
	const a2 = alpha * alpha;
	const denom = nDotH * nDotH * (a2 - 1) + 1;
	return (INV_PI * a2) / (denom * denom);
};
export const vGgx = (alpha: number, nDotL: number, nDotV: number) => {
	const a2 = alpha * alpha;
	const gv = nDotL * Math.sqrt(a2 + (1 - a2) * nDotV * nDotV);
	const gl = nDotV * Math.sqrt(a2 + (1 - a2) * nDotL * nDotL);
	return 0.5 / Math.max(gv + gl, 1e-6);
};
/**
 * The unit vector halfway between two unit directions. Where the two cancel no unit bisector
 * exists, so the result is zero, as `null3d::math::half_vector` gives it.
 */
const halfVector = (toLight: V3, toView: V3): V3 => {
	const sum = add(toLight, toView);
	return length(sum) === 0 ? [0, 0, 0] : normalize(sum);
};
function brdfGgx(toLight: V3, toView: V3, normal: V3, f0: V3, f90: number, roughness: number): V3 {
	const alpha = roughness * roughness;
	const half = halfVector(toLight, toView);
	if (length(half) === 0) return [0, 0, 0];
	const nDotL = saturate(dot(normal, toLight));
	const nDotV = saturate(dot(normal, toView));
	const nDotH = saturate(dot(normal, half));
	const vDotH = saturate(dot(toView, half));
	return scale(fSchlick(f0, f90, vDotH), vGgx(alpha, nDotL, nDotV) * dGgx(alpha, nDotH));
}
// References that round at each operation to 32-bit floats, as the shader computes them. The GGX
// distribution subtracts the squared alpha from a value near 1, so at the roughness floor it keeps
// only the low bits of that alpha: 64-bit arithmetic keeps digits that the GPU loses, and the
// difference is past the tolerance.

/** `Math.fround`: a value as a 32-bit float. */
const round32 = Math.fround;
const add32 = (a: number, b: number) => round32(a + b);
const sub32 = (a: number, b: number) => round32(a - b);
const mul32 = (a: number, b: number) => round32(a * b);
const div32 = (a: number, b: number) => round32(a / b);
const sqrt32 = (x: number) => round32(Math.sqrt(x));
/** The sum of the products of two vectors, rounded at each step. */
const dot32 = (a: readonly number[], b: readonly number[]) =>
	a.reduce((sum, x, k) => add32(sum, mul32(x, b[k] ?? 0)), 0);
/** The length of a vector, rounded at each step. */
const length32 = (a: readonly number[]) => sqrt32(dot32(a, a));
const normalize32 = (a: V3): V3 => {
	const l = length32(a);
	return [div32(a[0], l), div32(a[1], l), div32(a[2], l)];
};
/** The unit half vector, rounded at each step, and zero where the light and the view cancel. */
const halfVector32 = (toLight: V3, toView: V3): V3 => {
	const sum: V3 = [
		add32(toLight[0], toView[0]),
		add32(toLight[1], toView[1]),
		add32(toLight[2], toView[2]),
	];
	return dot32(sum, sum) === 0 ? [0, 0, 0] : normalize32(sum);
};
const saturate32 = (x: number) => Math.min(Math.max(x, 0), 1);
/** The shader's `INV_PI` and `EPSILON`, as 32-bit floats. */
const INV_PI32 = round32(INV_PI);
const EPSILON32 = round32(1e-6);

const fSchlick32 = (f0: V3, f90: number, vDotH: number) => {
	const exponent = mul32(sub32(mul32(round32(-5.55473), vDotH), round32(6.98316)), vDotH);
	const fresnel = round32(2 ** exponent);
	return map3(f0, (f) => add32(mul32(f, sub32(1, fresnel)), mul32(f90, fresnel)));
};
const dGgx32 = (alpha: number, nDotH: number) => {
	const a2 = mul32(alpha, alpha);
	const denom = add32(mul32(mul32(nDotH, nDotH), sub32(a2, 1)), 1);
	return div32(mul32(INV_PI32, a2), mul32(denom, denom));
};
const vGgx32 = (alpha: number, nDotL: number, nDotV: number) => {
	const a2 = mul32(alpha, alpha);
	const gv = mul32(nDotL, sqrt32(add32(a2, mul32(mul32(sub32(1, a2), nDotV), nDotV))));
	const gl = mul32(nDotV, sqrt32(add32(a2, mul32(mul32(sub32(1, a2), nDotL), nDotL))));
	return div32(0.5, Math.max(add32(gv, gl), EPSILON32));
};
/** The visibility term of a lobe stretched along the tangent, from the cosines of its frame. */
const vGgxAnisoF32 = (
	alphaT: number,
	alphaB: number,
	tDotV: number,
	bDotV: number,
	tDotL: number,
	bDotL: number,
	nDotV: number,
	nDotL: number,
) => {
	const gv = mul32(nDotL, length32([mul32(alphaT, tDotV), mul32(alphaB, bDotV), nDotV]));
	const gl = mul32(nDotV, length32([mul32(alphaT, tDotL), mul32(alphaB, bDotL), nDotL]));
	return div32(0.5, Math.max(add32(gv, gl), EPSILON32));
};
/** The anisotropic GGX distribution, which peaks along the stretched axis of the lobe. */
const dGgxAnisoF32 = (
	alphaT: number,
	alphaB: number,
	nDotH: number,
	tDotH: number,
	bDotH: number,
) => {
	const a2 = mul32(alphaT, alphaB);
	const v = [mul32(alphaB, tDotH), mul32(alphaT, bDotH), mul32(a2, nDotH)];
	const w2 = div32(a2, dot32(v, v));
	return mul32(mul32(mul32(INV_PI32, a2), w2), w2);
};
/**
 * The physical BRDF's specular part for a surface without anisotropy, as the shader computes it.
 * The test shader leaves the anisotropic branch out, so the lobe follows the roughness alone.
 */
function brdfGgxPhysicalF32(
	toLight: V3,
	toView: V3,
	normal: V3,
	f0: V3,
	f90: number,
	roughness: number,
): V3 {
	const alpha = mul32(roughness, roughness);
	const half = halfVector32(toLight, toView);
	if (length32(half) === 0) return [0, 0, 0];
	const nDotL = saturate32(dot32(normal, toLight));
	const nDotV = saturate32(dot32(normal, toView));
	const nDotH = saturate32(dot32(normal, half));
	const vDotH = saturate32(dot32(toView, half));
	const fresnel = fSchlick32(f0, f90, vDotH);
	const reflection = mul32(vGgx32(alpha, nDotL, nDotV), dGgx32(alpha, nDotH));
	return map3(fresnel, (f) => mul32(f, reflection));
}
export function multiscattering(f0: V3, f90: number, dfg: V2): [V3, V3] {
	const single = map3(f0, (f) => f * dfg[0] + f90 * dfg[1]);
	const ems = 1 - (dfg[0] + dfg[1]);
	const multi = map3([0, 1, 2] as V3, (k) => {
		const average = f0[k]! + (1 - f0[k]!) * 0.047619;
		return ((single[k]! * average) / (1 - ems * average)) * ems;
	});
	return [single, multi];
}
interface Pbr {
	base: V3;
	diffuse: V3;
	specular: V3;
	blended: V3;
	grazing: number;
	roughness: number;
	metalness: number;
}
function pbrMaterial(base: V3, metalness: number, roughness: number, kernel: number): Pbr {
	const specular: V3 = [0.04, 0.04, 0.04];
	const filtered = saturate(roughness ** 4 + kernel) ** 0.25;
	return {
		base,
		diffuse: scale(base, 1 - metalness),
		specular,
		blended: mix3(specular, base, metalness),
		grazing: 1,
		roughness: Math.min(Math.max(filtered, 0.045), 1),
		metalness,
	};
}
/** The angle that the facets of the roughest surface tilt from its normal, in radians. */
const FACET_TILT = Math.atan(Math.SQRT1_2);
/** `null3d::lighting::rough_diffuse`. */
export function roughDiffuse(
	roughness: number,
	nDotL: number,
	nDotV: number,
	lDotV: number,
): number {
	const tilt = FACET_TILT * roughness ** 2;
	const aligned = lDotV - nDotL * nDotV;
	const toward = aligned > 0 ? aligned / Math.max(nDotL, nDotV, 1e-3) : aligned;
	const lost = (cosine: number) => cosine * (1.41 - 0.41 * cosine);
	const kept = 0.5 - 2 / (3 * Math.PI);
	const between = kept ** 2 / (kept - (2 / 3 - 28 / (15 * Math.PI)));
	return (1 + tilt * (toward + between * lost(nDotL) * lost(nDotV))) / (1 + kept * tilt);
}
/** `null3d::lighting::crack_light`. */
const crackLight = (openness: number) => 0.3 + 0.7 * smooth(0.3, 0.75, openness);
/** The material that the test shader's cases build from the first two texels. */
const materialOf = (i: Inputs) => {
	const [r, g, b, metalness] = i.f(0);
	const [roughness, kernel] = i.f(1);
	return pbrMaterial([r, g, b], metalness, roughness, kernel);
};
/** A material with the specular values of glTF's specular extension, as `with_specular` sets them. */
function withSpecular(m: Pbr, reflectance: number, color: V3, intensity: number): Pbr {
	const specular = scale(
		map3(color, (c) => Math.min(reflectance * c, 1)),
		intensity,
	);
	return {
		...m,
		specular,
		blended: mix3(specular, m.base, m.metalness),
		grazing: intensity + (1 - intensity) * m.metalness,
	};
}
/** Inputs whose first two texels make a material, and whose later texels hold unit directions. */
const materialCase =
	(fill: (random: () => number, i: Inputs) => void) =>
	(random: () => number): Inputs[] =>
		Array.from({ length: SAMPLES }, () => {
			const i = new Inputs()
				.setF(0, [...values(random, 3, 0, 1), between(random, 0, 1)])
				.setF(1, [between(random, 0, 1), between(random, 0, 0.04)]);
			fill(random, i);
			return i;
		});

// References for null3d::vertex, with a transform as three rows.

const rows = (i: Inputs): V4[] => [i.f(0), i.f(1), i.f(2)];
const transformPoint = (t: V4[], p: V3): V3 => map3([0, 1, 2] as V3, (k) => dot(t[k]!, [...p, 1]));
/** Random transforms: rotation and uneven scale, sometimes a mirror, and a translation. */
const transformCase = (random: () => number) =>
	samples((r) => {
		const i = new Inputs();
		for (let k = 0; k < 3; k++) i.setF(k, values(r, 4, -2, 2));
		return i.setF(3, values(r, 3, -3, 3));
	})(random);

/**
 * The engine's two kinds of projection with reversed depth, by columns, as `camera.rs` builds them:
 * a perspective view of 60 degrees from 0.1 to 100 meters, and an orthographic view 16 by 9 meters
 * from 1 to 30 meters.
 */
const PROJECTIONS: readonly (readonly V4[])[] = (() => {
	const f = 1 / Math.tan(Math.PI / 6);
	const [aspect, near, far] = [1.5, 0.1, 100];
	const perspective: V4[] = [
		[f / aspect, 0, 0, 0],
		[0, f, 0, 0],
		[0, 0, near / (far - near), -1],
		[0, 0, (near * far) / (far - near), 0],
	];
	const [width, height, front, back] = [16, 9, 1, 30];
	const orthographic: V4[] = [
		[2 / width, 0, 0, 0],
		[0, 2 / height, 0, 0],
		[0, 0, 1 / (back - front), 0],
		[0, 0, back / (back - front), 1],
	];
	return [perspective, orthographic];
})();

/** Whether a projection, given by columns, is orthographic: its last element is 1. */
const orthographicColumns = (columns: readonly V4[]) => (columns[3]?.[3] ?? 0) > 0.5;

// References for null3d::wrap, whose box is twice the half extent, and at least a tiny fraction.

/** Rounds to the nearest whole number, with a tie away from zero, as WGSL's `round` does. */
const roundAway = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x));
/** A position wrapped into the box around the camera that the half extent gives. */
function wrapRelative(p: V3, half: V3): V3 {
	const box = map3(half, (h) => Math.max(2 * h, 1e-6));
	return [0, 1, 2].map((k) => p[k]! - box[k]! * roundAway(p[k]! / box[k]!)) as V3;
}
/** A position wrapped into the box around `center` that the half extent gives. */
function wrapAround(p: V3, center: V3, half: V3): V3 {
	const relative = wrapRelative(sub(p, center), half);
	return [0, 1, 2].map((k) => center[k]! + relative[k]!) as V3;
}

// References for null3d::air, the steady air of the wind add-on. The inputs hold the air's settings
// as a reader holds them, with the time in the swirl's free value.

/** The height over which the air slows to the ground, and a sent gust's life. */
const AIR_GROUND = 2;
const AIR_SENT_LIFE = 8;
/** A long gust's rise, its fall and the least calm after it, in seconds. */
const SURGE_RISE = 1.2;
const SURGE_FALL = 1.2;
const SURGE_REST = 2;
/** The share by which a long gust's hold varies, and the least share of its turn. */
const SURGE_SPREAD = 0.3;
const SURGE_LEAST_TURN = 0.35;

/** The random number of a long gust's slot, or of a beat of its pulse, for one use of it. */
const airUnit = (i: Inputs, slot: number, use: number) =>
	toUnit(lattice([slot, use, Math.floor(i.f(0)[3])])[0]);
/** Air of a strength that blows toward a heading. */
const toward = (heading: number, strength: number): V2 => [
	Math.cos(heading) * strength,
	Math.sin(heading) * strength,
];
/** The share of its full speed that the air has at a height. */
const airProfile = (i: Inputs, y: number) => 1 - i.f(0)[2] * Math.exp(-Math.max(y, 0) / AIR_GROUND);
/** The swirl's stream function at a place. */
function airStream(i: Inputs, [x, y, z]: V3): number {
	const [, size, drift, time] = i.f(2);
	return value([x * size + drift * time + i.f(0)[3], y * size, z * size + (drift * time) / 2], 3);
}
/** One gust's turn of the air about its center. */
function airWave(i: Inputs, center: V2, strength: number, p: V3, height: number): V3 {
	const [, radius, wave] = i.f(1);
	const x = (p[0] - center[0]) / radius;
	const z = (p[2] - center[1]) / radius;
	const distance = Math.hypot(x, z);
	if (distance >= 3) return [0, 0, 0];
	const turn = Math.exp(-(distance ** 2)) * Math.cos(distance * wave) * strength * height;
	return [z * turn, 0, -x * turn];
}
const surgeLongest = (i: Inputs) =>
	SURGE_RISE + i.f(4)[2] * (1 + SURGE_SPREAD) + SURGE_FALL + SURGE_REST;
const surgeCycle = (i: Inputs) => Math.max(i.f(4)[1], surgeLongest(i));
/** The start, the hold and the heading of the long gust of a slot. */
function surgeOf(i: Inputs, cycle: number, slot: number): V3 {
	const side = slot % 2 === 0 ? 1 : -1;
	const veer = mix(SURGE_LEAST_TURN, 1, airUnit(i, slot, 3));
	return [
		slot * cycle + airUnit(i, slot, 1) * (cycle - surgeLongest(i)),
		i.f(4)[2] * mix(1 - SURGE_SPREAD, 1 + SURGE_SPREAD, airUnit(i, slot, 2)),
		i.f(0)[1] + i.f(4)[3] * side * veer,
	];
}
/** How far a long gust has risen, at an age. */
const surgeLevel = (age: number, hold: number) =>
	Math.max(0, Math.min(1, age / SURGE_RISE, (SURGE_RISE + hold + SURGE_FALL - age) / SURGE_FALL));
/** The slow pulse of a long gust's strength. */
function surgeFlicker(i: Inputs): number {
	const at = i.f(2)[3] * 1.3;
	const beat = Math.floor(at);
	return 0.8 + 0.4 * mix(airUnit(i, beat, 4), airUnit(i, beat + 1, 4), smooth(0, 1, at - beat));
}
/** The long gusts' air across the ground. */
function surgeAir(i: Inputs): V2 {
	const time = i.f(2)[3];
	const cycle = surgeCycle(i);
	const [start, hold, heading] = surgeOf(i, cycle, Math.floor(time / cycle));
	return toward(heading, surgeLevel(time - start, hold) * i.f(4)[0] * surgeFlicker(i));
}
/** A damped spring's answer, an age after the air's slope changes by one. */
const springKick = (age: number, decay: number, swing: number) =>
	age <= 0 ? 0 : (Math.exp(-decay * age) * Math.sin(swing * age)) / swing;
/** How far a springy plant leads or trails the long gusts. */
function surgeSpring(i: Inputs): V2 {
	const time = i.f(2)[3];
	const [frequency, damping] = i.f(5);
	const omega = 2 * Math.PI * frequency;
	const swing = omega * Math.sqrt(1 - damping ** 2);
	const kick = (age: number) => springKick(age, damping * omega, swing);
	const cycle = surgeCycle(i);
	const slot = Math.floor(time / cycle);
	const sum: V2 = [0, 0];
	for (const k of [slot, slot - 1]) {
		const [start, hold, heading] = surgeOf(i, cycle, k);
		const age = time - start;
		const top = age - SURGE_RISE - hold;
		const lead =
			(kick(age - SURGE_RISE) - kick(age)) / SURGE_RISE +
			(kick(top) - kick(top - SURGE_FALL)) / SURGE_FALL;
		const air = toward(heading, lead * i.f(4)[0]);
		sum[0] += air[0];
		sum[1] += air[1];
	}
	return sum;
}
/** The steady air at a place. */
function steadyAir(i: Inputs, p: V3): V3 {
	const [speed, heading] = i.f(0);
	const [strength, , , gustSpeed] = i.f(1);
	const [swirl, size, , time] = i.f(2);
	const [sentX, sentZ, sentStrength, sentBorn] = i.f(3);
	const height = airProfile(i, p[1]);
	const surge = surgeAir(i);
	const base = toward(heading, speed);
	let v: V3 = [(base[0] + surge[0]) * height, 0, (base[1] + surge[1]) * height];
	v = add(v, airWave(i, toward(heading, gustSpeed * time), strength, p, height));
	const age = time - sentBorn;
	if (age >= 0 && age < AIR_SENT_LIFE) {
		const moved = toward(heading, gustSpeed * age);
		const center: V2 = [sentX + moved[0], sentZ + moved[1]];
		v = add(v, airWave(i, center, sentStrength * (1 - age / AIR_SENT_LIFE), p, height));
	}
	// The swirl: the curl of the stream function, over a step of a fiftieth of a noise cell.
	const step = 0.02 / size;
	const slope = (d: V3) =>
		((airStream(i, add(p, d)) - airStream(i, sub(p, d))) / (2 * step)) * swirl;
	return add(v, [slope([0, 0, step]) * height, 0, -slope([step, 0, 0]) * height]);
}
/** The air's settings at a time, with every gust on, and a place in the sixth texel. */
function airInputs(r: () => number, time: number): Inputs {
	return new Inputs()
		.setF(0, [between(r, 1, 6), between(r, -3, 3), between(r, 0, 1), between(r, 0, 20)])
		.setF(1, [between(r, 1, 5), between(r, 8, 20), between(r, 1, 3), between(r, 2, 8)])
		.setF(2, [between(r, 0.5, 2), between(r, 0.04, 0.1), between(r, 0.1, 0.6), time])
		.setF(3, [...values(r, 2, -10, 10), between(r, 2, 8), between(r, 0, 2)])
		.setF(4, [between(r, 1, 6), between(r, 8, 16), between(r, 2, 5), between(r, 0.2, 1.5)])
		.setF(5, [between(r, -20, 20), between(r, 0, 5), between(r, -20, 20)]);
}
/**
 * Cases of the air at eight times of its first 20 seconds, so some fall in a long gust and some in
 * a calm. `more` adds the rest of a case's inputs.
 */
const airCases =
	(more: (inputs: Inputs, r: () => number) => Inputs = (inputs) => inputs) =>
	(random: () => number): Inputs[] =>
		Array.from({ length: 8 }, (_, k) =>
			more(airInputs(random, 2.5 * k + between(random, 0, 2.5)), random),
		);
/** The air's settings as the test shader lays them out. */
const airValues = (time: number, base: V4, gust: V4, swirl: V4, sent: V4, surge: V4) =>
	floats(
		[time, base[0], base[1], base[2]],
		gust,
		swirl,
		sent.map((v, k) => v + 2 * surge[3 - k]!),
	);

/** The angular radius of the sun's disc in radians, and the share of a disc's light that is drawn. */
const DISC_RADIUS = 0.00467;
const DISC_SHARE = 0.935;
/** The mean light of the default sun's disc under a clear sky at an exposure of 1, in units of white. */
const DEFAULT_SUN = 48_900;
/** Radii of a disc in pixels, and how much of its drawn light the default sun's can hold at each. */
const DISC_SIZES = [0.25, 0.5, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.6, 4.5, 6, 12];
const HELD_SHARES = [1, 1, 1, 1, 1, 0.77, 0.84, 0.82, 0.8, 0.84, 0.88, 0.94, 0.98, 1, 1];

/** Every library function in the test shader's order. */
export const FUNCTIONS: readonly LibraryFunction[] = [
	// null3d::math
	{
		name: 'math::square',
		cases: uniform(1, -10, 10),
		expected: (i) => scalar(i.f(0)[0] ** 2),
	},
	{
		name: 'math::max_component',
		cases: uniform(3, -5, 5),
		expected: (i) => scalar(Math.max(...xyz(i.f(0)))),
	},
	{
		name: 'math::min_component',
		cases: uniform(3, -5, 5),
		expected: (i) => scalar(Math.min(...xyz(i.f(0)))),
	},
	{
		name: 'math::inverse_lerp',
		cases: uniform(3, -5, 5),
		expected: (i) => {
			const [a, b, x] = i.f(0);
			return scalar(inverseLerp(a, b, x));
		},
		tolerance: 1e-3,
	},
	{
		name: 'math::remap',
		cases: samples((random) =>
			new Inputs()
				.setF(0, [between(random, -2, 2), -3, 3, between(random, -10, 0)])
				.setF(1, [between(random, 1, 10)]),
		),
		expected: (i) => {
			const [x, a1, a2, b1] = i.f(0);
			return scalar(mapLinear(x, a1, a2, b1, i.f(1)[0]));
		},
	},
	{
		name: 'math::modulo',
		cases: (random) => [
			new Inputs().setF(0, [-0.25, 1]),
			new Inputs().setF(0, [0.25, -1]),
			...samples((r) => new Inputs().setF(0, [between(r, -10, 10), between(r, 0.5, 3)]))(random),
		],
		expected: (i) => {
			const [x, y] = i.f(0);
			return scalar(x - y * Math.floor(x / y));
		},
	},
	{
		name: 'math::rotate_2d',
		cases: uniform(3, -3, 3),
		expected: (i) => {
			const [x, y, angle] = i.f(0);
			const c = Math.cos(angle);
			const s = Math.sin(angle);
			return floats([c * x - s * y, s * x + c * y]);
		},
		tolerance: TRIG_TOLERANCE,
	},
	{
		name: 'math::rotate_axis',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, -2, 2))
				.setF(1, [...unit(random), between(random, -3, 3)]),
		),
		expected: (i) => {
			const [ax, ay, az, angle] = i.f(1);
			const q = setAxisAngle([0, 0, 0, 1], [ax, ay, az], angle);
			return floats(transformQuat([0, 0, 0], xyz(i.f(0)), q));
		},
		tolerance: TRIG_TOLERANCE,
	},
	{
		name: 'math::quat_rotate',
		cases: samples((random) => {
			const [x, y, z] = unit(random);
			const half = between(random, -1.5, 1.5);
			const s = Math.sin(half);
			return new Inputs()
				.setF(0, [x * s, y * s, z * s, Math.cos(half)])
				.setF(1, values(random, 3, -2, 2));
		}),
		expected: (i) => floats(transformQuat([0, 0, 0], xyz(i.f(1)), i.f(0))),
	},
	{
		name: 'math::basis_from_normal',
		cases: (random) => [
			new Inputs().setF(0, [0, 0, 1]),
			new Inputs().setF(0, [0, 0, -1]),
			...samples((r) => new Inputs().setF(0, unit(r)))(random),
		],
		expected: (i) => {
			const [x, y, z] = xyz(i.f(0));
			const s = z >= 0 ? 1 : -1;
			const a = -1 / (s + z);
			const b = x * y * a;
			return floats([1 + s * x * x * a, s * b, -s * x], [b, s + y * y * a, -y], [x, y, z]);
		},
	},
	{
		name: 'math::PI',
		cases: () => [new Inputs()],
		expected: () => floats([Math.PI, 2 * Math.PI, Math.PI / 2, 1 / Math.PI], [1e-6]),
		tolerance: 0,
	},
	// null3d::noise
	{
		name: 'noise::pcg',
		cases: (random) =>
			[0, 1, 0xffffffff, ...values(random, SAMPLES, 0, 2 ** 32)].map((v) =>
				new Inputs().setU(0, [v]),
			),
		expected: (i) => whole([pcg(i.u(0)[0])]),
	},
	{
		name: 'noise::pcg3d',
		cases: samples((random) => new Inputs().setU(0, values(random, 3, 0, 2 ** 32))),
		expected: (i) => whole(pcg3d(i.u(0))),
	},
	{
		name: 'noise::to_unit',
		cases: (random) =>
			[0, 0xffffffff, ...values(random, SAMPLES, 0, 2 ** 32)].map((v) => new Inputs().setU(0, [v])),
		expected: (i) => scalar(toUnit(i.u(0)[0])),
		tolerance: 0,
	},
	{
		name: 'noise::random',
		cases: samples((random) => new Inputs().setU(0, [between(random, 0, 1e6)])),
		expected: (i) => scalar(toUnit(pcg(i.u(0)[0]))),
		tolerance: 0,
	},
	{
		name: 'noise::random2',
		cases: uniform(2, -100, 100),
		expected: (i) => {
			const [x, y] = i.f(0);
			return scalar(toUnit(pcg((floatBits(x) ^ pcg(floatBits(y))) >>> 0)));
		},
		tolerance: 0,
	},
	{
		name: 'noise::random3',
		cases: uniform(3, -100, 100),
		expected: (i) => scalar(toUnit(pcg3d(xyz(i.f(0)).map(floatBits))[0])),
		tolerance: 0,
	},
	{
		name: 'noise::lattice',
		cases: samples((random) =>
			new Inputs().setU(0, values(random, 3, -1000, 1000).map(Math.round)),
		),
		expected: (i) => whole(pcg3d(i.u(0))),
	},
	{
		name: 'noise::fade',
		cases: uniform(3, 0, 1),
		expected: (i) => floats(map3(xyz(i.f(0)), fade)),
	},
	{
		name: 'noise::value3',
		cases: uniform(3, -50, 50),
		expected: (i) => scalar(value(xyz(i.f(0)), 3)),
	},
	{
		name: 'noise::value2',
		cases: uniform(2, -50, 50),
		expected: (i) => scalar(value([...xy(i.f(0)), 0], 2)),
	},
	{
		name: 'noise::gradient',
		cases: (random) =>
			Array.from({ length: 16 }, (_, k) =>
				new Inputs().setU(0, [k]).setF(1, values(random, 3, -1, 1)),
			),
		expected: (i) => scalar(gradient(i.u(0)[0], xyz(i.f(1)))),
	},
	{
		name: 'noise::perlin3',
		cases: uniform(3, -50, 50),
		expected: (i) => scalar(perlin(xyz(i.f(0)), 3)),
	},
	{
		name: 'noise::perlin2',
		cases: uniform(2, -50, 50),
		expected: (i) => scalar(perlin([...xy(i.f(0)), 0], 2)),
	},
	{
		name: 'noise::simplex_corner',
		cases: samples((random) =>
			new Inputs()
				.setU(0, values(random, 3, -100, 100).map(Math.round))
				.setF(1, [...values(random, 3, -0.6, 0.6), 0.6]),
		),
		expected: (i) => {
			const [x, y, z, r2] = i.f(1);
			return scalar(
				simplexCorner(
					i
						.u(0)
						.slice(0, 3)
						.map((k) => k | 0) as V3,
					[x, y, z],
					r2,
				),
			);
		},
	},
	{
		name: 'noise::simplex3',
		cases: uniform(3, -50, 50),
		expected: (i) => scalar(simplex3(xyz(i.f(0)))),
	},
	{
		name: 'noise::simplex2',
		cases: uniform(2, -50, 50),
		expected: (i) => scalar(simplex2(xy(i.f(0)))),
	},
	{
		name: 'noise::worley3',
		cases: uniform(3, -50, 50),
		expected: (i) => scalar(worley(xyz(i.f(0)), 3)),
	},
	{
		name: 'noise::worley2',
		cases: uniform(2, -50, 50),
		expected: (i) => scalar(worley([...xy(i.f(0)), 0], 2)),
	},
	{
		name: 'noise::fbm3',
		cases: (random) => [
			...[0, 1, 3, 5].map((octaves) =>
				new Inputs().setF(0, values(random, 3, -20, 20)).setU(1, [octaves]),
			),
			new Inputs().setF(0, MANY_OCTAVES_POINT).setU(1, [MANY_OCTAVES]),
			new Inputs().setF(0, MANY_OCTAVES_POINT).setU(1, [TOO_MANY_OCTAVES]),
		],
		expected: (i) => scalar(fbm(simplex3, xyz(i.f(0)), i.u(1)[0])),
	},
	{
		name: 'noise::fbm2',
		cases: (random) => [
			...[0, 1, 3, 5].map((octaves) =>
				new Inputs().setF(0, values(random, 2, -20, 20)).setU(1, [octaves]),
			),
			new Inputs().setF(0, MANY_OCTAVES_POINT).setU(1, [MANY_OCTAVES]),
			new Inputs().setF(0, MANY_OCTAVES_POINT).setU(1, [TOO_MANY_OCTAVES]),
		],
		expected: (i) => scalar(fbm((p) => simplex2(xy([...p, 0])), [...xy(i.f(0)), 0], i.u(1)[0])),
	},
	// null3d::color
	{
		name: 'color::linear_to_srgb',
		cases: (random) => [new Inputs().setF(0, [0, 0.002, 1]), ...uniform(3, 0, 1)(random)],
		expected: (i) => floats(map3(xyz(i.f(0)), linearToSrgb)),
	},
	{
		name: 'color::srgb_to_linear',
		cases: (random) => [new Inputs().setF(0, [0, 0.03, 1]), ...uniform(3, 0, 1)(random)],
		expected: (i) => floats(map3(xyz(i.f(0)), srgbToLinear)),
	},
	{
		name: 'color::luminance',
		cases: uniform(3, 0, 2),
		expected: (i) => scalar(dot(xyz(i.f(0)), [0.2126, 0.7152, 0.0722])),
	},
	{
		name: 'color::rgb_to_hsv',
		cases: uniform(3, 0.1, 1),
		expected: (i) => floats(rgbToHsv(xyz(i.f(0)))),
	},
	{
		name: 'color::hsv_to_rgb',
		cases: uniform(3, 0, 1),
		expected: (i) => floats(hsvToRgb(xyz(i.f(0)))),
	},
	{
		name: 'color::rrt_and_odt_fit',
		cases: uniform(3, 0, 8),
		expected: (i) => floats(rrtAndOdtFit(xyz(i.f(0)))),
	},
	{
		name: 'color::tone_map_aces',
		cases: uniform(3, 0, 8),
		expected: (i) => floats(acesFilmic(xyz(i.f(0)))),
	},
	{
		name: 'color::agx_contrast',
		cases: uniform(3, 0, 1),
		expected: (i) => floats(agxContrast(xyz(i.f(0)))),
	},
	{
		name: 'color::tone_map_agx',
		cases: uniform(3, 0.01, 8),
		expected: (i) => floats(agx(xyz(i.f(0)))),
	},
	{
		name: 'color::tone_map_neutral',
		cases: (random) => [new Inputs().setF(0, [0.2, 0.3, 0.5]), ...uniform(3, 0, 8)(random)],
		expected: (i) => floats(neutral(xyz(i.f(0)))),
	},
	// null3d::lighting
	{
		name: 'lighting::lambert',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, 0, 1))
				.setF(1, unit(random))
				.setF(2, unit(random))
				.setF(3, values(random, 3, 0, 3))
				.setF(4, values(random, 3, 0, 0.5)),
		),
		expected: (i) => {
			const nDotL = Math.max(dot(xyz(i.f(1)), xyz(i.f(2))), 0);
			const irradiance = add(scale(xyz(i.f(3)), nDotL), xyz(i.f(4)));
			return floats(mul(scale(xyz(i.f(0)), 1 / Math.PI), irradiance));
		},
	},
	{
		name: 'lighting::brdf_lambert',
		cases: uniform(3, 0, 1),
		expected: (i) => floats(scale(xyz(i.f(0)), INV_PI)),
	},
	{
		name: 'lighting::f_schlick',
		cases: samples((random) =>
			new Inputs().setF(0, [...values(random, 3, 0, 1), 1]).setF(1, [between(random, 0, 1)]),
		),
		expected: (i) => floats(fSchlick(xyz(i.f(0)), i.f(0)[3], i.f(1)[0])),
	},
	{
		name: 'lighting::d_ggx',
		cases: samples((random) =>
			new Inputs().setF(0, [between(random, 0.05, 1), between(random, 0, 1)]),
		),
		expected: (i) => scalar(dGgx(i.f(0)[0], i.f(0)[1])),
	},
	{
		name: 'lighting::v_ggx_smith_correlated',
		cases: uniform(3, 0.05, 1),
		expected: (i) => scalar(vGgx(i.f(0)[0], i.f(0)[1], i.f(0)[2])),
	},
	{
		name: 'lighting::brdf_ggx',
		cases: (random) => [
			// The light and the view cancel, so no unit half vector exists: the lobe has no value
			// there, whatever the normal and the roughness.
			new Inputs()
				.setF(0, [0, 0, 1])
				.setF(1, [0, 0, -1])
				.setF(2, [1, 0, 0])
				.setF(3, [0.04, 0.04, 0.04, 1])
				.setF(4, [0.5, 0, 0, 0]),
			...samples((random) => {
				const normal = unit(random);
				const facing = (v: V3) => (dot(v, normal) < 0 ? scale(v, -1) : v);
				return new Inputs()
					.setF(0, facing(unit(random)))
					.setF(1, facing(unit(random)))
					.setF(2, normal)
					.setF(3, [...values(random, 3, 0.02, 1), 1])
					.setF(4, [between(random, 0.1, 1)]);
			})(random),
		],
		expected: (i) =>
			floats(brdfGgx(xyz(i.f(0)), xyz(i.f(1)), xyz(i.f(2)), xyz(i.f(3)), i.f(3)[3], i.f(4)[0])),
	},
	{
		// three.js's table, which the page binds as the engine does: at entry centers, between
		// entries, past the edges, and at random.
		name: 'lighting::dfg_lut',
		cases: (random) => [
			new Inputs().setF(0, [0.53125, 0.21875]),
			new Inputs().setF(0, [0.5, 0.5]),
			new Inputs().setF(0, [0, 0]),
			new Inputs().setF(0, [1, 1]),
			...uniform(2, 0, 1)(random),
		],
		expected: (i) => floats(dfgLut(i.f(0)[0], i.f(0)[1])),
	},
	{
		name: 'lighting::environment_brdf',
		cases: samples((random) =>
			new Inputs().setF(0, [...values(random, 3, 0, 1), 1]).setF(1, values(random, 2, 0, 1)),
		),
		expected: (i) => {
			const [a, b] = i.f(1);
			return floats(map3(xyz(i.f(0)), (f) => f * a + i.f(0)[3] * b));
		},
	},
	{
		name: 'lighting::multiscattering',
		cases: samples((random) =>
			new Inputs()
				.setF(0, [...values(random, 3, 0, 1), 1])
				.setF(1, dfgLut(between(random, 0, 1), between(random, 0, 1))),
		),
		expected: (i) => floats(...multiscattering(xyz(i.f(0)), i.f(0)[3], xy(i.f(1)))),
	},
	{
		name: 'lighting::multiscatter_compensation',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, 0, 1))
				.setF(1, dfgLut(between(random, 0, 1), between(random, 0, 1))),
		),
		expected: (i) => {
			const [a, b] = i.f(1);
			return floats(map3(xyz(i.f(0)), (f) => 1 + f * (1 / (a + b) - 1)));
		},
	},
	{
		name: 'lighting::specular_occlusion',
		cases: uniform(3, 0, 1),
		expected: (i) => {
			const [nDotV, occlusion, roughness] = i.f(0);
			return scalar(saturate((nDotV + occlusion) ** (2 ** (-16 * roughness - 1)) - 1 + occlusion));
		},
	},
	{
		name: 'lighting::distance_attenuation',
		cases: (random) => [
			new Inputs().setF(0, [0.05, 0, 2]),
			new Inputs().setF(0, [12, 10, 2]),
			...samples((r) =>
				new Inputs().setF(0, [between(r, 0.5, 10), between(r, 0, 12), between(r, 0, 2)]),
			)(random),
		],
		expected: (i) => {
			const [distance, cutoff, decay] = i.f(0);
			let falloff = 1 / Math.max(distance ** decay, 0.01);
			if (cutoff > 0) falloff *= saturate(1 - (distance / cutoff) ** 4) ** 2;
			return scalar(falloff);
		},
	},
	{
		name: 'lighting::spot_attenuation',
		cases: samples((random) => new Inputs().setF(0, [0.7, 0.9, between(random, 0.6, 1)])),
		expected: (i) => {
			const [cone, penumbra, angle] = i.f(0);
			return scalar(smooth(cone, penumbra, angle));
		},
	},
	{
		name: 'lighting::hemisphere_irradiance',
		cases: samples((random) =>
			new Inputs()
				.setF(0, unit(random))
				.setF(1, [0, 1, 0])
				.setF(2, values(random, 3, 0, 1))
				.setF(3, values(random, 3, 0, 1)),
		),
		expected: (i) =>
			floats(mix3(xyz(i.f(3)), xyz(i.f(2)), 0.5 * dot(xyz(i.f(0)), xyz(i.f(1))) + 0.5)),
	},
	{
		name: 'lighting::sh_irradiance',
		cases: samples((random) => {
			const i = new Inputs().setF(0, unit(random));
			for (let k = 1; k < 8; k++) i.setF(k, values(random, 4, -0.5, 1));
			return i;
		}),
		expected: (i) => {
			const [x, y, z] = xyz(i.f(0));
			const packed = [1, 2, 3, 4, 5, 6, 7].flatMap((k) => i.f(k));
			const sh = (k: number): V3 => [packed[k * 3]!, packed[k * 3 + 1]!, packed[k * 3 + 2]!];
			const weights = [
				0.886227,
				2 * 0.511664 * y,
				2 * 0.511664 * z,
				2 * 0.511664 * x,
				2 * 0.429043 * x * y,
				2 * 0.429043 * y * z,
				0.743125 * z * z - 0.247708,
				2 * 0.429043 * x * z,
				0.429043 * (x * x - y * y),
			];
			return floats(weights.reduce<V3>((sum, w, k) => add(sum, scale(sh(k), w)), [0, 0, 0]));
		},
	},
	{
		name: 'lighting::pbr_material',
		cases: materialCase(() => {}),
		expected: (i) => {
			const m = materialOf(i);
			return floats(
				[...m.base, m.grazing],
				[...m.diffuse, m.roughness],
				[...m.specular, m.metalness],
				[...m.blended, 1],
			);
		},
	},
	{
		name: 'lighting::direct_light',
		cases: (random) => [
			// The surface faces the light head on while the camera stands behind it, so the light and
			// the view cancel: the specular lobe gives nothing, and the diffuse takes the Fresnel
			// limit there.
			new Inputs()
				.setF(0, [0.8, 0.8, 0.8, 0])
				.setF(1, [0.4, 0])
				.setF(2, [0, 0, 1])
				.setF(3, [0, 0, -1])
				.setF(4, [0, 0, 1])
				.setF(5, [1, 1, 1])
				.setF(6, [1.2, 1.2, 1.2, 1]),
			...materialCase((random, i) => {
				const normal = unit(random);
				const facing = (v: V3) => (dot(v, normal) < 0 ? scale(v, -1) : v);
				i.setF(2, normal)
					.setF(3, facing(unit(random)))
					.setF(4, facing(unit(random)))
					.setF(5, values(random, 3, 0, 3))
					.setF(6, [...values(random, 3, 1, 1.5), between(random, 0, 1)]);
			})(random),
		],
		expected: (i) => {
			const m = materialOf(i);
			const [normal, toView, toLight, light, compensation] = [2, 3, 4, 5, 6].map((k) =>
				xyz(i.f(k)),
			);
			const cosine = saturate(dot(normal!, toLight!));
			const irradiance = scale(light!, cosine * i.f(6)[3]);
			const brdf = brdfGgx(toLight!, toView!, normal!, m.blended, m.grazing, m.roughness);
			const vDotH = saturate(dot(toView!, halfVector(toLight!, toView!)));
			const fresnel = fSchlick(m.specular, m.grazing, vDotH);
			const shape = roughDiffuse(
				m.roughness,
				cosine,
				saturate(dot(normal!, toView!)),
				dot(toLight!, toView!),
			);
			return floats(
				mul(
					mul(irradiance, scale(m.diffuse, INV_PI)),
					map3(fresnel, (f) => shape * (1 - f)),
				),
				mul(mul(irradiance, brdf), compensation!),
			);
		},
	},
	{
		name: 'lighting::indirect_diffuse',
		cases: materialCase((random, i) => {
			i.setF(2, values(random, 3, 0, 2)).setF(
				3,
				dfgLut(between(random, 0, 1), between(random, 0, 1)),
			);
		}),
		expected: (i) => {
			const m = materialOf(i);
			const [single, multi] = multiscattering(m.specular, m.grazing, xy(i.f(3)));
			const kept = sub(sub([1, 1, 1], single), multi);
			return floats(mul(mul(xyz(i.f(2)), scale(m.diffuse, INV_PI)), kept));
		},
	},
	{
		name: 'lighting::indirect_specular',
		cases: materialCase((random, i) => {
			i.setF(2, values(random, 3, 0, 2))
				.setF(3, values(random, 3, 0, 2))
				.setF(4, dfgLut(between(random, 0, 1), between(random, 0, 1)));
		}),
		expected: (i) => {
			const m = materialOf(i);
			const dfg = xy(i.f(4));
			const [dielectricSingle, dielectricMulti] = multiscattering(m.specular, m.grazing, dfg);
			const [metallicSingle, metallicMulti] = multiscattering(m.base, m.grazing, dfg);
			const single = mix3(dielectricSingle, metallicSingle, m.metalness);
			const multi = mix3(dielectricMulti, metallicMulti, m.metalness);
			const cosineWeighted = scale(xyz(i.f(3)), INV_PI);
			const diffuse = mul(m.diffuse, sub([1, 1, 1], add(dielectricSingle, dielectricMulti)));
			return floats(
				mul(diffuse, cosineWeighted),
				add(mul(xyz(i.f(2)), single), mul(multi, cosineWeighted)),
			);
		},
	},
	// null3d::fog
	{
		name: 'fog::fog_exponential',
		cases: samples((random) =>
			new Inputs().setF(0, [between(random, 0, 300), between(random, 0, 0.05)]),
		),
		expected: (i) => {
			const [distance, density] = i.f(0);
			return scalar(1 - Math.exp(-density * distance));
		},
	},
	{
		name: 'fog::fog_linear',
		cases: samples((random) => new Inputs().setF(0, [between(random, 0, 120), 10, 100])),
		expected: (i) => {
			const [depth, near, far] = i.f(0);
			return scalar(smooth(near, far, depth));
		},
	},
	{
		name: 'fog::fog_exp2',
		cases: samples((random) =>
			new Inputs().setF(0, [between(random, 0, 100), between(random, 0, 0.05)]),
		),
		expected: (i) => {
			const [depth, density] = i.f(0);
			return scalar(1 - Math.exp(-density * density * depth * depth));
		},
	},
	{
		name: 'fog::apply_fog',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, 0, 1))
				.setF(1, values(random, 3, 0, 1))
				.setF(2, [between(random, 0, 1)]),
		),
		expected: (i) => floats(mix3(xyz(i.f(0)), xyz(i.f(1)), i.f(2)[0])),
	},
	// null3d::vertex
	{
		name: 'vertex::transform_point',
		cases: transformCase,
		expected: (i) => floats(transformPoint(rows(i), xyz(i.f(3)))),
	},
	{
		name: 'vertex::transform_direction',
		cases: transformCase,
		expected: (i) => floats(map3([0, 1, 2] as V3, (k) => dot(rows(i)[k]!, [...xyz(i.f(3)), 0]))),
	},
	{
		name: 'vertex::transform_normal',
		cases: transformCase,
		expected: (i) => {
			// The inverse transpose of the 3 x 3 part, solved directly: n' = inverse(M)^T n.
			const [a, b, c] = rows(i).map(xyz) as [V3, V3, V3];
			const det = dot(a, cross(b, c));
			const n = xyz(i.f(3));
			const inverseTranspose: V3[] = [cross(b, c), cross(c, a), cross(a, b)].map((r) =>
				scale(r, 1 / det),
			);
			return floats(normalize(map3([0, 1, 2] as V3, (k) => dot(inverseTranspose[k]!, n))));
		},
	},
	{
		name: 'vertex::move_transform',
		cases: transformCase,
		expected: (i) => {
			const offset = xyz(i.f(3));
			return floats(...rows(i).map((row, k) => [row[0], row[1], row[2], row[3] + offset[k]!]));
		},
	},
	{
		name: 'vertex::to_clip',
		cases: samples((random) => {
			const i = new Inputs();
			for (let k = 0; k < 4; k++) i.setF(k, values(random, 4, -2, 2));
			return i.setF(4, values(random, 3, -10, 10));
		}),
		expected: (i) => {
			const p = [...xyz(i.f(4)), 1];
			const columns = [0, 1, 2, 3].map((k) => i.f(k));
			return floats(
				[0, 1, 2, 3].map((row) =>
					columns.reduce((sum, column, k) => sum + column[row]! * p[k]!, 0),
				),
			);
		},
	},
	{
		name: 'vertex::OUTSIDE_CLIP',
		cases: () => [new Inputs()],
		expected: () => floats([2, 2, 2, 1]),
		tolerance: 0,
	},
	// null3d::depth
	{
		name: 'depth::perspective_depth_to_view_z',
		cases: samples((random) => new Inputs().setF(0, [between(random, 0, 1), 0.1, 1000])),
		expected: (i) => {
			const [depth, near, far] = i.f(0);
			return scalar((-near * far) / (near + depth * (far - near)));
		},
	},
	{
		name: 'depth::view_z_to_perspective_depth',
		cases: samples((random) => new Inputs().setF(0, [between(random, -1000, -0.1), 0.1, 1000])),
		expected: (i) => {
			const [viewZ, near, far] = i.f(0);
			return scalar((near * (viewZ + far)) / (-viewZ * (far - near)));
		},
	},
	{
		name: 'depth::orthographic_depth_to_view_z',
		cases: samples((random) => new Inputs().setF(0, [between(random, 0, 1), 1, 50])),
		expected: (i) => {
			const [depth, near, far] = i.f(0);
			return scalar(depth * (far - near) - far);
		},
	},
	{
		name: 'depth::view_z_to_orthographic_depth',
		cases: samples((random) => new Inputs().setF(0, [between(random, -50, -1), 1, 50])),
		expected: (i) => {
			const [viewZ, near, far] = i.f(0);
			return scalar((viewZ + far) / (far - near));
		},
	},
	{
		name: 'depth::linear_depth',
		cases: samples((random) => new Inputs().setF(0, [between(random, 0, 1), 0.1, 1000])),
		expected: (i) => {
			const [depth, near, far] = i.f(0);
			return scalar((near * far) / (near + depth * (far - near)));
		},
	},
	{
		name: 'depth::view_position',
		cases: samples((random) => {
			// The inverse of the engine's reversed perspective projection, with a 60-degree view.
			const f = 1 / Math.tan(Math.PI / 6);
			const [aspect, near, far] = [1.5, 0.1, 100];
			const i = new Inputs()
				.setF(0, [between(random, 0, 1), between(random, 0, 1), between(random, 0.01, 1)])
				.setF(1, [aspect / f, 0, 0, 0])
				.setF(2, [0, 1 / f, 0, 0])
				.setF(3, [0, 0, 0, (far - near) / (near * far)])
				.setF(4, [0, 0, -1, 1 / far]);
			return i;
		}),
		expected: (i) => {
			const [u, v, depth] = i.f(0);
			const clip = [u * 2 - 1, 1 - v * 2, depth, 1];
			const columns = [1, 2, 3, 4].map((k) => i.f(k));
			const p = [0, 1, 2, 3].map((row) =>
				columns.reduce((sum, column, k) => sum + column[row]! * clip[k]!, 0),
			);
			return floats([p[0]! / p[3]!, p[1]! / p[3]!, p[2]! / p[3]!]);
		},
	},
	{
		name: 'depth::distance_code',
		// The near plane, whole octaves, past the code's span, the far plane, and depths between.
		cases: (random) => [
			...[1, 0.5, 2 ** -8, 2 ** -16, 2 ** -20, 0].map((depth) => new Inputs().setF(0, [depth])),
			...samples((r) => new Inputs().setF(0, [between(r, 0, 1)]))(random),
		],
		expected: (i) => {
			const depth = Math.max(i.f(0)[0]!, 1e-20);
			return scalar(Math.min(Math.max(-Math.log2(depth) / 16, 0), 1));
		},
	},
	// null3d::sdf
	{
		name: 'sdf::sphere',
		cases: samples((random) =>
			new Inputs().setF(0, [...values(random, 3, -2, 2), between(random, 0.5, 1.5)]),
		),
		expected: (i) => scalar(length(xyz(i.f(0))) - i.f(0)[3]),
	},
	{
		name: 'sdf::box',
		cases: samples((random) =>
			new Inputs().setF(0, values(random, 3, -2, 2)).setF(1, values(random, 3, 0.2, 1.5)),
		),
		expected: (i) => scalar(box(xyz(i.f(0)), xyz(i.f(1)))),
	},
	{
		name: 'sdf::round_box',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, -2, 2))
				.setF(1, [...values(random, 3, 0.4, 1.5), between(random, 0, 0.3)]),
		),
		expected: (i) => {
			const radius = i.f(1)[3];
			return scalar(
				box(
					xyz(i.f(0)),
					map3(xyz(i.f(1)), (h) => h - radius),
				) - radius,
			);
		},
	},
	{
		name: 'sdf::torus',
		cases: samples((random) =>
			new Inputs().setF(0, values(random, 3, -2, 2)).setF(1, [1, between(random, 0.1, 0.5)]),
		),
		expected: (i) => {
			const [x, y, z] = xyz(i.f(0));
			const [major, minor] = i.f(1);
			return scalar(length([length([x, z]) - major, y]) - minor);
		},
	},
	{
		name: 'sdf::capsule',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, -2, 2))
				.setF(1, values(random, 3, -1, 1))
				.setF(2, [...values(random, 3, -1, 1), between(random, 0.1, 0.5)]),
		),
		expected: (i) => {
			const pa = sub(xyz(i.f(0)), xyz(i.f(1)));
			const ba = sub(xyz(i.f(2)), xyz(i.f(1)));
			const h = saturate(dot(pa, ba) / dot(ba, ba));
			return scalar(length(sub(pa, scale(ba, h))) - i.f(2)[3]);
		},
	},
	{
		name: 'sdf::cylinder',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, -2, 2))
				.setF(1, [between(random, 0.3, 1), between(random, 0.3, 1)]),
		),
		expected: (i) => {
			const [x, y, z] = xyz(i.f(0));
			const [halfHeight, radius] = i.f(1);
			const d = [Math.abs(length([x, z])) - radius, Math.abs(y) - halfHeight];
			return scalar(Math.min(Math.max(d[0]!, d[1]!), 0) + length(d.map((k) => Math.max(k, 0))));
		},
	},
	{
		name: 'sdf::plane',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, -2, 2))
				.setF(1, [...unit(random), between(random, -1, 1)]),
		),
		expected: (i) => scalar(dot(xyz(i.f(0)), xyz(i.f(1))) - i.f(1)[3]),
	},
	{
		name: 'sdf::circle',
		cases: samples((random) =>
			new Inputs().setF(0, [...values(random, 2, -2, 2), between(random, 0.5, 1.5)]),
		),
		expected: (i) => scalar(length(xy(i.f(0))) - i.f(0)[2]),
	},
	{
		name: 'sdf::rect',
		cases: samples((random) =>
			new Inputs().setF(0, [...values(random, 2, -2, 2), ...values(random, 2, 0.2, 1.5)]),
		),
		expected: (i) => {
			const [x, y, hx, hy] = i.f(0);
			const d = [Math.abs(x) - hx, Math.abs(y) - hy];
			return scalar(length(d.map((k) => Math.max(k, 0))) + Math.min(Math.max(d[0]!, d[1]!), 0));
		},
	},
	{
		name: 'sdf::segment',
		cases: samples((random) =>
			new Inputs().setF(0, values(random, 4, -2, 2)).setF(1, values(random, 2, -2, 2)),
		),
		expected: (i) => {
			const [px, py, ax, ay] = i.f(0);
			const [bx, by] = i.f(1);
			const pa: V3 = [px - ax, py - ay, 0];
			const ba: V3 = [bx - ax, by - ay, 0];
			const h = saturate(dot(pa, ba) / dot(ba, ba));
			return scalar(length(sub(pa, scale(ba, h))));
		},
	},
	{
		name: 'sdf::merge',
		cases: uniform(2, -2, 2),
		expected: (i) => scalar(Math.min(i.f(0)[0], i.f(0)[1])),
	},
	{
		name: 'sdf::subtract',
		cases: uniform(2, -2, 2),
		expected: (i) => scalar(Math.max(i.f(0)[0], -i.f(0)[1])),
	},
	{
		name: 'sdf::intersect',
		cases: uniform(2, -2, 2),
		expected: (i) => scalar(Math.max(i.f(0)[0], i.f(0)[1])),
	},
	{
		name: 'sdf::smooth_merge',
		cases: uniform(3, 0.05, 1),
		expected: (i) => {
			const [a, b, k] = i.f(0);
			const h = saturate(0.5 + (0.5 * (b - a)) / k);
			return scalar(mix(b, a, h) - k * h * (1 - h));
		},
	},
	{
		name: 'sdf::smooth_subtract',
		cases: uniform(3, 0.05, 1),
		expected: (i) => {
			const [a, b, k] = i.f(0);
			const h = saturate(0.5 - (0.5 * (a + b)) / k);
			return scalar(mix(a, -b, h) + k * h * (1 - h));
		},
	},
	{
		name: 'sdf::smooth_intersect',
		cases: uniform(3, 0.05, 1),
		expected: (i) => {
			const [a, b, k] = i.f(0);
			const h = saturate(0.5 - (0.5 * (b - a)) / k);
			return scalar(mix(b, a, h) + k * h * (1 - h));
		},
	},
	{
		name: 'sdf::rounded',
		cases: uniform(2, -2, 2),
		expected: (i) => scalar(i.f(0)[0] - i.f(0)[1]),
	},
	{
		name: 'sdf::onion',
		cases: uniform(2, -2, 2),
		expected: (i) => scalar(Math.abs(i.f(0)[0]) - i.f(0)[1]),
	},
	// null3d::fog's scene fog, numbered after the other modules' functions. Each curve, by the
	// engine's codes, at points around the camera, in fog that thins with height and in fog that
	// does not, and at points that a mirror shows.
	{
		name: 'fog::fog_factor',
		cases: (random) =>
			[FOG_CURVE_NONE, FOG_CURVE_LINEAR, FOG_CURVE_EXP2, FOG_CURVE_EXPONENTIAL].flatMap((curve) =>
				[0, 0.05].flatMap((falloff) => [
					...sceneFogCases(curve, falloff)(random),
					...samples((r) => mirroredFog(r, curve, falloff))(random),
				]),
			),
		expected: (i) => scalar(i.f(7)[3] === 1 ? mirroredFogFactor(i) : fogFactor(i)),
	},
	// null3d::vertex, the attribute readers. The test page sets no pipeline constants, so each
	// scale keeps its default of 1, as on WebGL2 and for float attributes on WebGPU.
	{
		name: 'vertex::mesh_position',
		cases: samples((random) => new Inputs().setF(0, values(random, 3, -100, 100))),
		expected: (i) => floats(xyz(i.f(0))),
		tolerance: 0,
	},
	{
		name: 'vertex::mesh_uv',
		cases: samples((random) => new Inputs().setF(0, values(random, 2, -2, 2))),
		expected: (i) => floats(i.f(0).slice(0, 2)),
		tolerance: 0,
	},
	{
		name: 'vertex::mesh_second_uv',
		cases: samples((random) => new Inputs().setF(0, values(random, 2, -2, 2))),
		expected: (i) => floats(i.f(0).slice(0, 2)),
		tolerance: 0,
	},
	// null3d::color, the limit of HDR color: each channel no brighter than one step below the
	// largest 16-bit float, infinity included, every value below it kept, and a NaN of either sign
	// and any payload as 0.
	{
		name: 'color::limit_hdr',
		cases: (random) => [
			new Inputs().setF(0, [65472, 65473, 1e30]),
			new Inputs().setF(0, [Number.POSITIVE_INFINITY, 0.5, -2]),
			new Inputs().setU(0, [0x7fc00000, 0xffc00000, 0x7f800001]),
			new Inputs().setU(0, [0x7fffffff, 0x40000000, 0x7f800000]),
			...uniform(3, 0, 70000)(random),
		],
		expected: (i) =>
			floats(map3(xyz(i.f(0)), (value) => (Number.isNaN(value) ? 0 : Math.min(value, 65472)))),
		tolerance: 0,
	},
	{
		name: 'lighting::with_specular',
		// A reflectance, a specular color whose components may exceed 1, and an intensity.
		cases: materialCase((random, i) => {
			i.setF(2, [between(random, 0, 1), ...values(random, 3, 0, 4)]).setF(3, [
				between(random, 0, 1),
			]);
		}),
		expected: (i) => {
			const m = materialOf(i);
			const [reflectance, r, g, b] = i.f(2);
			const [intensity] = i.f(3);
			const specular = map3([r, g, b], (c) => Math.min(reflectance * c, 1) * intensity);
			return floats(
				[...m.base, intensity + (1 - intensity) * m.metalness],
				[...m.diffuse, m.roughness],
				[...specular, m.metalness],
				[...mix3(specular, m.base, m.metalness), 1],
			);
		},
	},
	// null3d::fog's functions of the native fog: its height and its sun glow.
	{
		name: 'fog::fog_height_ratio',
		cases: (random) => [
			// No rise, and rises on both sides of the series' limit.
			new Inputs().setF(0, [0]),
			new Inputs().setF(0, [0.005]),
			new Inputs().setF(0, [-0.02]),
			new Inputs().setF(0, [-1000]),
			...samples((r) => new Inputs().setF(0, [between(r, -16, 16)]))(random),
		],
		expected: (i) => scalar(heightRatio(i.f(0)[0])),
	},
	{
		name: 'fog::fog_color',
		cases: (random) =>
			[0, 0.5].flatMap((glow) => [
				// A glow of power zero is the same size in every direction, even exactly away from the
				// light, where `pow` of zero with zero is undefined on some GPUs.
				(() => {
					const light = unit(random);
					return sceneFog(random, FOG_CURVE_EXPONENTIAL, 0)
						.setF(3, [glow, 0])
						.setF(4, light)
						.setF(5, light)
						.setF(6, values(random, 3, 0, 4));
				})(),
				...samples((r) =>
					sceneFog(r, FOG_CURVE_EXPONENTIAL, 0)
						.setF(3, [glow, between(r, 1, 32)])
						.setF(5, unit(r))
						.setF(6, values(r, 3, 0, 4)),
				)(random),
			]),
		expected: (i) => {
			const [glow, exponent] = i.f(3);
			const toward = Math.max(dot(normalize(xyz(i.f(4))), scale(xyz(i.f(5)), -1)), 0);
			return floats(add(xyz(i.f(0)), scale(xyz(i.f(6)), glow * toward ** exponent)));
		},
	},
	// null3d::reflection: a clip position in front of the camera, and an offset.
	{
		name: 'reflection::reflection_uv',
		cases: samples((random) =>
			new Inputs()
				.setF(0, [...values(random, 3, -4, 4), between(random, 0.5, 8)])
				.setF(1, values(random, 2, -0.1, 0.1)),
		),
		expected: (i, rows) => {
			const [x, y, , w] = i.f(0);
			const [u, v] = i.f(1);
			// WebGPU draws a view's rows from the top, so the lookup turns them. WebGL2 draws them
			// from the bottom, as the texture coordinates count.
			// The offset moves the place right and down the screen on both.
			const down = 0.5 - (0.5 * y) / w + v;
			return floats([0.5 - (0.5 * x) / w - u, rows.fromTop ? down : 1 - down]);
		},
	},
	// A unit normal, the ambient light, and the colors that hemisphere lights add along x, y and z,
	// which may be negative where a light's ground is brighter than its sky.
	{
		name: 'lighting::ambient_irradiance',
		cases: samples((random) =>
			new Inputs()
				.setF(0, unit(random))
				.setF(1, values(random, 3, 0, 1))
				.setF(2, values(random, 3, -0.5, 0.5))
				.setF(3, values(random, 3, -0.5, 0.5))
				.setF(4, values(random, 3, -0.5, 0.5)),
		),
		expected: (i) => {
			const [x, y, z] = xyz(i.f(0));
			const along = add(add(scale(xyz(i.f(2)), x), scale(xyz(i.f(3)), y)), scale(xyz(i.f(4)), z));
			return floats(add(xyz(i.f(1)), along));
		},
	},
	// The 4 x 4 matrix of a transform's rows, column by column, as WGSL keeps a matrix.
	{
		name: 'vertex::affine_matrix',
		cases: transformCase,
		expected: (i) => {
			const [x, y, z] = rows(i) as [V4, V4, V4];
			return floats(...[0, 1, 2, 3].map((k) => [x[k]!, y[k]!, z[k]!, k === 3 ? 1 : 0]));
		},
	},
	// The inverse transpose of a transform's 3 x 3 part, column by column, of transforms far from
	// flat, so that the inverse stays well within the floats' precision.
	{
		name: 'vertex::affine_normal_matrix',
		cases: samples((random) => {
			const i = new Inputs();
			for (let k = 0; k < 3; k++) {
				const row = values(random, 4, -0.4, 0.4);
				row[k] = (row[k] ?? 0) + (random() < 0.5 ? -1.5 : 1.5);
				i.setF(k, row);
			}
			return i;
		}),
		expected: (i) => {
			const [a, b, c] = rows(i).map(xyz) as [V3, V3, V3];
			const det = dot(a, cross(b, c));
			const inverseTranspose = [cross(b, c), cross(c, a), cross(a, b)].map((r) =>
				scale(r, 1 / det),
			);
			return floats(...[0, 1, 2].map((k) => inverseTranspose.map((r) => r[k]!)));
		},
	},
	// null3d::atmosphere: the values of the whole sky, as three.js's sky shader finds them, with
	// the scattering coefficients per million metres. The first case is the sky of the
	// background-sky image test. Some WebGL2 drivers keep a struct's floats at half precision, so
	// the tolerance allows half precision's rounding, and a coefficient that such a driver turns
	// to zero still fails.
	{
		name: 'atmosphere::sky_whole',
		cases: (random) => [
			new Inputs().setF(0, sunPosition(4, 180)).setF(1, [10, 3, 0.005, 0.7]),
			...samples((r) =>
				new Inputs()
					.setF(0, normalize([between(r, -1, 1), between(r, -0.3, 1), between(r, -1, 1)]))
					.setF(1, [between(r, 1, 20), between(r, 0.5, 4), between(r, 0.001, 0.1), 0.8]),
			)(random),
		],
		expected: (i) => {
			const position = xyz(i.f(0));
			const [turbidity, rayleigh, mie] = i.f(1);
			const direction = normalize(position);
			const height = Math.min(Math.max(direction[1], -1), 1);
			const sunE =
				1000 * Math.max(0, 1 - Math.E ** -((SKY_CUTOFF_ANGLE - Math.acos(height)) / 1.5));
			const lowSun = Math.min(Math.max((1 - direction[1]) ** 5, 0), 1);
			const sunFade = 1 - Math.min(Math.max(1 - Math.exp(position[1] / 450000), 0), 1);
			const perMillion = 1e6;
			const betaR = scale(SKY_TOTAL_RAYLEIGH, (rayleigh - (1 - sunFade)) * perMillion);
			const betaM = scale(
				SKY_MIE_CONST,
				SKY_MIE_FACTOR * (0.2 * turbidity * 10e-18) * mie * perMillion,
			);
			return floats(direction, betaR, betaM, [sunE, lowSun, smoothstep(direction[1], -0.08, 0.3)]);
		},
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'color::tone_map_agx_punchy',
		cases: uniform(3, 0.01, 8),
		expected: (i) => floats(agx(xyz(i.f(0)), true)),
	},
	{
		name: 'lighting::horizon_occlusion',
		cases: samples((random) =>
			new Inputs().setF(0, unit(random)).setF(1, unit(random)).setF(2, unit(random)),
		),
		expected: (i) => {
			const [view, normal, vertex] = [xyz(i.f(0)), xyz(i.f(1)), xyz(i.f(2))];
			const reflected = sub(scale(normal, 2 * dot(normal, view)), view);
			return scalar(saturate(1 + dot(reflected, vertex)) ** 2);
		},
	},
	{
		name: 'lighting::specular_aa_kernel',
		cases: (random) => [
			new Inputs().setF(0, [0, 0, 0]).setF(1, [0, 0, 0]),
			new Inputs().setF(0, [0.5, 0.2, 0]).setF(1, [0, 0.3, 0.1]),
			...samples((r) =>
				new Inputs().setF(0, values(r, 3, -0.1, 0.1)).setF(1, values(r, 3, -0.1, 0.1)),
			)(random),
		],
		expected: (i) => {
			const [du, dv] = [xyz(i.f(0)), xyz(i.f(1))];
			return scalar(Math.min(2 * 0.15 * (dot(du, du) + dot(dv, dv)), 0.01));
		},
	},
	{
		// The first texel holds the two alphas and the view's cosines with the tangent and the
		// bitangent, and the second the light's cosines and both cosines with the normal.
		name: 'lighting::v_ggx_smith_correlated_anisotropic',
		cases: (random) => [
			// Face on with equal alphas: the term is small where both normal cosines are largest.
			new Inputs().setF(0, [0.5, 0.5, 0, 0]).setF(1, [0.6, 0, 1, 0.8]),
			// The view near grazing and the light face on: the term grows as the view cosine falls.
			new Inputs().setF(0, [0.3, 0.1, 0.9962, 0]).setF(1, [0, 0, 0.0872, 1]),
			// Both near grazing, with the lobe stretched along the tangent.
			new Inputs().setF(0, [0.9, 0.05, 0.9962, 0]).setF(1, [-0.9962, 0, 0.0872, 0.0872]),
			// The same directions with the alphas swapped, so the stretch runs across the frame:
			// the term differs, because the lobe follows the tangent.
			new Inputs().setF(0, [0.05, 0.9, 0.9962, 0]).setF(1, [-0.9962, 0, 0.0872, 0.0872]),
			...samples((random) => {
				// The frame is x, y and z, so a direction's components are its cosines.
				const facing = (v: V3) => (v[2] < 0 ? scale(v, -1) : v);
				const view = facing(unit(random));
				const light = facing(unit(random));
				return new Inputs()
					.setF(0, [between(random, 0.05, 1), between(random, 0.05, 1), view[0], view[1]])
					.setF(1, [light[0], light[1], view[2], light[2]]);
			})(random),
		],
		expected: (i) => {
			const [alphaT, alphaB, tDotV, bDotV] = i.f(0);
			const [tDotL, bDotL, nDotV, nDotL] = i.f(1);
			return scalar(vGgxAnisoF32(alphaT, alphaB, tDotV, bDotV, tDotL, bDotL, nDotV, nDotL));
		},
	},
	{
		// The first texel holds the two alphas, the half vector's cosine with the normal and its
		// cosine with the tangent; the second texel starts with its cosine with the bitangent.
		name: 'lighting::d_ggx_anisotropic',
		cases: (random) => [
			// The half vector along the normal, where the lobe peaks. With equal alphas the peak is
			// the isotropic one, one over pi times the squared alpha.
			new Inputs().setF(0, [0.4, 0.4, 1, 0]).setF(1, [0]),
			// The half vector at 60 degrees from the normal: the distribution falls away.
			new Inputs().setF(0, [0.4, 0.4, 0.5, 0.8660254]).setF(1, [0]),
			// A lobe stretched along the tangent, with the half vector on the stretched axis: the
			// value stays well above the one across the stretch.
			new Inputs().setF(0, [0.5, 0.05, 0, 1]).setF(1, [0]),
			// The same lobe with the half vector across the stretched axis.
			new Inputs().setF(0, [0.5, 0.05, 0, 0]).setF(1, [1]),
			...samples((random) => {
				const half = unit(random);
				return new Inputs()
					.setF(0, [between(random, 0.05, 1), between(random, 0.05, 1), half[2], half[0]])
					.setF(1, [half[1]]);
			})(random),
		],
		expected: (i) => scalar(dGgxAnisoF32(i.f(0)[0], i.f(0)[1], i.f(0)[2], i.f(0)[3], i.f(1)[0])),
	},
	{
		// The first two texels make a material, with the specular tint's reflectance and intensity
		// in the rest of the second; the next texels hold the normal, the view, the tint's color
		// and the light.
		name: 'lighting::brdf_ggx_physical',
		cases: (random) => [
			// A surface without a specular layer reflects no specular light, even face on.
			new Inputs()
				.setF(0, [0.8, 0.8, 0.8, 0])
				.setF(1, [0.4, 0, 0, 0])
				.setF(2, [0, 0, 1])
				.setF(3, [0, 0, 1])
				.setF(4, [1, 1, 1])
				.setF(5, [0, 0.6, 0.8]),
			// The light and the view cancel, so no unit half vector exists: the lobe has no value
			// there, whatever the normal and the roughness.
			new Inputs()
				.setF(0, [0.5, 0.5, 0.5, 0])
				.setF(1, [0.5, 0, 0.04, 1])
				.setF(2, [1, 0, 0])
				.setF(3, [0, 0, -1])
				.setF(4, [1, 1, 1])
				.setF(5, [0, 0, 1]),
			// Roughness at zero reaches the floor, so the lobe peaks finitely instead of dividing by
			// a zero alpha. The view stands a few degrees off the normal, since at the exact peak the
			// distribution's denominator is a difference of two numbers near one, which loses about
			// a part in two hundred to 32-bit arithmetic on every GPU: the case checks the floor, not
			// the last digits of a near-singular division.
			new Inputs()
				.setF(0, [0.5, 0.5, 0.5, 0])
				.setF(1, [0, 0, 0.04, 1])
				.setF(2, [0, 0, 1])
				.setF(3, [0.1045285, 0, 0.9945219])
				.setF(4, [1, 1, 1])
				.setF(5, [0, 0, 1]),
			// A grazing view raises the Fresnel term above the dielectric reflectance.
			new Inputs()
				.setF(0, [0.5, 0.5, 0.5, 0])
				.setF(1, [0.5, 0, 0.04, 1])
				.setF(2, [0, 0, 1])
				.setF(3, [0.9962, 0, 0.0872])
				.setF(4, [1, 1, 1])
				.setF(5, [0, 0, 1]),
			...materialCase((random, i) => {
				const [roughness, kernel] = i.f(1);
				i.setF(1, [roughness, kernel, between(random, 0.02, 0.08), between(random, 0, 1)]);
				const normal = unit(random);
				const facing = (v: V3) => (dot(v, normal) < 0 ? scale(v, -1) : v);
				i.setF(2, normal)
					.setF(3, facing(unit(random)))
					.setF(5, facing(unit(random)))
					.setF(4, values(random, 3, 0, 1));
			})(random),
		],
		expected: (i) => {
			const m = withSpecular(materialOf(i), i.f(1)[2], xyz(i.f(4)), i.f(1)[3]);
			return floats(
				brdfGgxPhysicalF32(
					xyz(i.f(5)),
					xyz(i.f(3)),
					xyz(i.f(2)),
					m.blended,
					m.grazing,
					m.roughness,
				),
			);
		},
	},
	{
		name: 'math::half_vector',
		cases: (random) => [
			// The two directions cancel, so no unit bisector exists and the result is zero.
			new Inputs().setF(0, [0, 0, 1]).setF(1, [0, 0, -1]),
			// A pair that faces the same way has no rotation, and the bisector is that direction.
			new Inputs().setF(0, [0, 0, 1]).setF(1, [0, 0, 1]),
			...samples((random) => new Inputs().setF(0, unit(random)).setF(1, unit(random)))(random),
		],
		expected: (i) => floats(halfVector(xyz(i.f(0)), xyz(i.f(1)))),
	},
	// null3d::motion
	{
		name: 'motion_math::surface_motion',
		cases: (random) => [
			// A still surface gives this frame's place less the same place of the last frame, which
			// is exactly zero.
			...Array.from({ length: SAMPLES }, () => {
				const still = values(random, 4, -3, 3);
				still[3] = between(random, 0.25, 4);
				return new Inputs().setF(0, still).setF(1, still);
			}),
			// A surface that moved a known part of the image.
			new Inputs().setF(0, [0.5, 0.5, 0.5, 1]).setF(1, [-0.5, -0.5, 0.5, 1]),
			// A point at or behind the last camera's plane has no motion.
			new Inputs().setF(0, [0.5, 0.5, 0.5, 1]).setF(1, [0.25, -0.25, 0.5, 0]),
			// Two places of all zeros are an object that jumped, which gets the mark.
			new Inputs().setF(0, [0, 0, 0, 0]).setF(1, [0, 0, 0, 0]),
		],
		expected: (i) => {
			const still = i.f(0);
			const last = i.f(1);
			if (still[3] === 0 && last[3] === 0) return floats([4096, 0, 0, 0]);
			if (still[3]! <= 1e-6 || last[3]! <= 1e-6) return floats([0, 0, 0, 0]);
			const place = (c: V4): V2 => [(c[0]! / c[3]!) * 0.5 + 0.5, 0.5 - (c[1]! / c[3]!) * 0.5];
			const now = place(still);
			const then = place(last);
			return floats([now[0]! - then[0]!, now[1]! - then[1]!, 0, 0]);
		},
		// A still surface's two places are the same values, so the difference is zero. A GPU may
		// contract one evaluation into a fused multiply and add and not the other, which leaves a
		// residue far below a pixel: the engine's target clears to zero and still objects draw
		// nothing, which is where the exact zero comes from.
		tolerance: 1e-6,
	},
	// null3d::temporal
	{
		name: 'temporal::temporal_ycocg',
		cases: uniform(3, -2, 2),
		expected: (i) => {
			const [r, g, b] = xyz(i.f(0));
			return floats([
				0.25 * r! + 0.5 * g! + 0.25 * b!,
				0.5 * r! - 0.5 * b!,
				-0.25 * r! + 0.5 * g! - 0.25 * b!,
				0,
			]);
		},
	},
	{
		name: 'temporal::temporal_rgb',
		cases: uniform(3, -2, 2),
		expected: (i) => {
			const [x, y, z] = xyz(i.f(0));
			return floats([x! - z! + y!, x! + z!, x! - z! - y!, 0]);
		},
	},
	{
		name: 'temporal::temporal_widen',
		cases: samples((random) =>
			new Inputs()
				.setF(0, values(random, 3, 0, 0.4))
				.setF(1, values(random, 3, 0.6, 1))
				.setF(2, values(random, 3, -1, 2)),
		),
		expected: (i) => {
			const low = xyz(i.f(0));
			const high = xyz(i.f(1));
			const centre = xyz(i.f(2));
			const wideLow = low.map((v, k) => Math.min(v, centre[k]!));
			const wideHigh = high.map((v, k) => Math.max(v, centre[k]!));
			return floats([...wideLow, 0], [...wideHigh, 0]);
		},
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'temporal::temporal_weight',
		cases: samples((random) =>
			new Inputs().setF(0, [between(random, 0, 1), between(random, 0, 1), between(random, 0, 3)]),
		),
		expected: (i) => {
			const [base, reactive, change] = i.f(0);
			return scalar(saturate(base!) * (1 - saturate(reactive!)) * (1 - smooth(0.5, 2.0, change!)));
		},
	},
	{
		name: 'depth::is_orthographic',
		cases: () =>
			PROJECTIONS.map((columns) => {
				const i = new Inputs();
				for (const [k, column] of columns.entries()) i.setF(k, column);
				return i;
			}),
		expected: (i) => scalar(orthographicColumns([0, 1, 2, 3].map((k) => i.f(k))) ? 1 : 0),
	},
	{
		// Positions in front of each kind of camera, across its view. A perspective camera's
		// direction leans toward the eye, and an orthographic camera's is the view's own +z.
		name: 'depth::toward_camera',
		cases: (random) =>
			PROJECTIONS.flatMap((columns) =>
				samples((r) => {
					const i = new Inputs().setF(0, [
						between(r, -8, 8),
						between(r, -4.5, 4.5),
						between(r, -30, -1),
					]);
					for (const [k, column] of columns.entries()) i.setF(k + 1, column);
					return i;
				})(random),
			),
		expected: (i) =>
			floats(
				orthographicColumns([1, 2, 3, 4].map((k) => i.f(k)))
					? [0, 0, 1]
					: normalize(scale(xyz(i.f(0)), -1)),
			),
	},
	// null3d::fog's background fog: the fog that a surface at the camera's far plane takes along a
	// direction, at the share that a scene sets, and the clear light left for a pass that adds its
	// own light over the sky.
	{
		name: 'fog::background_share',
		cases: (random) => backgroundCases(random),
		expected: (i) => scalar(backgroundShare(i)),
	},
	{
		name: 'fog::fogged_background',
		cases: (random) =>
			[0, 0.5, 1].flatMap((share) =>
				samples((r) =>
					// The surface's color shares the far texel's spare values: texel 1 holds the fog's
					// curve as whole numbers, whose bits would be the color's.
					sceneFog(r, FOG_CURVE_EXPONENTIAL, 0)
						.setF(3, [between(r, 0, 2), between(r, 1, 32), share, 0])
						.setF(4, unit(r))
						.setF(5, [between(r, 10, 500), ...values(r, 3, 0, 1)])
						.setF(6, unit(r))
						.setF(7, values(r, 3, 0, 4)),
				)(random),
			),
		expected: (i) => floats(foggedBackground(i)),
	},
	// null3d::wrap: positions wrapped into a box that follows the camera.
	{
		name: 'wrap::wrap_relative',
		cases: (random) => [
			new Inputs().setF(0, [5.3, -2.7, 0.9]).setF(1, [2, 2, 2]),
			...samples((r) => new Inputs().setF(0, values(r, 3, -20, 20)).setF(1, values(r, 3, 0.5, 5)))(
				random,
			),
		],
		expected: (i) => floats(wrapRelative(xyz(i.f(0)), xyz(i.f(1)))),
	},
	{
		name: 'wrap::wrap_around',
		cases: (random) => [
			new Inputs().setF(0, [5.3, -2.7, 0.9]).setF(1, [1, 1, 1]).setF(2, [2, 2, 2]),
			...samples((r) =>
				new Inputs()
					.setF(0, values(r, 3, -20, 20))
					.setF(1, values(r, 3, -10, 10))
					.setF(2, values(r, 3, 0.5, 5)),
			)(random),
		],
		expected: (i) => floats(wrapAround(xyz(i.f(0)), xyz(i.f(1)), xyz(i.f(2)))),
	},
	{
		name: 'noise::pixel_hash',
		// The corners of a 2048-pixel target and of the largest one, a column past the 16 bits that
		// the hash keeps, and pixels anywhere.
		cases: (random) =>
			[
				[0, 0],
				[1, 0],
				[0, 1],
				[2047, 2047],
				[65535, 65535],
				[65536 + 3, 7],
				...Array.from({ length: SAMPLES }, () => [
					Math.floor(random() * 65536),
					Math.floor(random() * 65536),
				]),
			].map((pixel) => new Inputs().setU(0, pixel)),
		expected: (i) => whole([pixelHash(i.u(0)[0], i.u(0)[1])]),
	},
	// null3d::vertex, the leaf cards: the vertex record as the shader reads it, at its default
	// scale of 1, and a card's vertex for a keep share. A vertex of no card stays, a card ranked
	// under the share grows, one in the band past it shrinks, and one past the band shrinks to its
	// anchor.
	{
		name: 'vertex::mesh_record',
		cases: samples((random) => new Inputs().setF(0, values(random, 4, -100, 100))),
		expected: (i) => floats(i.f(0)),
		tolerance: 0,
	},
	{
		name: 'vertex::card_place',
		cases: (random) => [
			new Inputs().setF(0, [1, 2, 3]).setF(1, [1, 2, 3, 0]).setF(2, [0.3]),
			...[0.1, 0.6, 0.9].map((rank) =>
				new Inputs()
					.setF(0, [1.5, -0.5, 2])
					.setF(1, [1, 0, 2, rank * VERTEX_CARD_RANK_SCALE])
					.setF(2, [0.5]),
			),
			new Inputs()
				.setF(0, [1.5, -0.5, 2])
				.setF(1, [1, 0, 2, 0.99 * VERTEX_CARD_RANK_SCALE])
				.setF(2, [1]),
			...samples((r) =>
				new Inputs()
					.setF(0, values(r, 3, -5, 5))
					.setF(1, [...values(r, 3, -5, 5), Math.floor(between(r, 0, VERTEX_CARD_RANK_SCALE))])
					.setF(2, [between(r, 0.1, 1)]),
			)(random),
		],
		expected: (i) => floats(cardPlace(xyz(i.f(0)), i.f(1), i.f(2)[0] as number)),
		tolerance: 1e-3,
	},
	// null3d::fog, a cloud over the background: a half-opaque cloud of known light with no fog keeps
	// that light, the same cloud in full fog takes the fog's color, a nearly clear pixel grows no
	// speck, and a dense cloud covers the background whole.
	{
		name: 'fog::fogged_cloud',
		cases: (random) => {
			const cloudIn = (
				share: number,
				density: number,
				light: V3,
				opacity: number,
				exposure: number,
			) =>
				new Inputs()
					.setF(0, [0.6, 0.7, 0.8, density])
					.setU(1, [FOG_CURVE_EXPONENTIAL])
					.setF(2, [0, 100, 0, 1])
					.setF(3, [0, 1, share, 0])
					.setF(4, [0, 0, -1, opacity])
					.setF(5, [1000, ...scale(light, opacity)])
					.setF(6, [0, -1, 0, exposure])
					.setF(7, [0, 0, 0]);
			return [
				cloudIn(0, 0, [2, 1.5, 1], 0.5, 1),
				cloudIn(1, 1, [2, 1.5, 1], 0.5, 1),
				cloudIn(0, 0, [2, 1.5, 1], 1e-5, 1),
				cloudIn(0, 0, [2, 1.5, 1], 0, 1),
				cloudIn(0, 0, [2, 1.5, 1], 0.95, 0.25),
				...[0, 0.5, 1].flatMap((share) =>
					samples((r) =>
						sceneFog(r, FOG_CURVE_EXPONENTIAL, 0)
							.setF(3, [between(r, 0, 2), between(r, 1, 32), share, 0])
							.setF(4, [...unit(r), between(r, 0, 1)])
							.setF(5, [between(r, 10, 500), ...values(r, 3, 0, 1)])
							.setF(6, [...unit(r), between(r, 0.1, 4)])
							.setF(7, values(r, 3, 0, 4)),
					)(random),
				),
			];
		},
		expected: (i) => floats(foggedCloud(i)),
	},
	// null3d::ground: texels of the ground's picture, and how an object near it wears its maps.
	{
		name: 'ground::ground_height',
		cases: samples((r) => new Inputs().setF(0, values(r, 4, -9, 9)).setF(1, values(r, 1, -9, 9))),
		expected: (i) => scalar(i.f(0)[0] + i.f(0)[1] + i.f(1)[0]),
	},
	// The first layer takes what the other three leave, and nothing where they pass one.
	{
		name: 'ground::ground_weights',
		cases: samples((r) => new Inputs().setF(0, values(r, 4, 0, 0.5))),
		expected: (i) => {
			const [a, b, c] = i.f(0);
			return floats([saturate(1 - a - b - c), a, b, c]);
		},
	},
	{
		name: 'ground::ground_tint',
		cases: samples((r) => new Inputs().setF(0, values(r, 4, 0, 1))),
		expected: (i) => floats([...scale(xyz(i.f(0)), 2), i.f(0)[3]]),
	},
	{
		name: 'ground::ground_normal',
		cases: samples((r) => new Inputs().setF(0, values(r, 4, -2, 2))),
		expected: (i) => floats(normalize([-i.f(0)[2], 1, -i.f(0)[3]])),
	},
	// Each order of the four weights, two equal ones, and three equal ones, which all stay.
	{
		name: 'ground::ground_strongest',
		cases: (random) =>
			[
				[0.5, 0.3, 0.15, 0.05],
				[0.05, 0.15, 0.5, 0.3],
				[0.3, 0.05, 0.5, 0.15],
				[1, 0, 0, 0],
				[0.5, 0.5, 0, 0],
				[0.3, 0.3, 0.3, 0.1],
				values(random, 4, 0, 1),
				values(random, 4, 0, 1),
			].map((weights) => new Inputs().setF(0, weights)),
		expected: (i) => {
			const weights = i.f(0);
			const third = [...weights].sort((a, b) => b - a)[2] as number;
			const kept = weights.map((w) => Math.max(w - third, 0));
			const total = kept.reduce((sum, w) => sum + w, 0);
			return floats(total > 1e-3 ? kept.map((w) => w / total) : weights);
		},
	},
	{
		name: 'ground::ground_distance',
		cases: samples((r) => new Inputs().setF(0, [...unit(r), between(r, -2, 2)])),
		expected: (i) => scalar(i.f(0)[3] * i.f(0)[1]),
	},
	// Above the ground, at the contact, a little way under it and deep under it.
	{
		name: 'ground::ground_away',
		cases: () =>
			[0.3, 0, -0.1, -0.2, -0.5, -3].map((distance) => new Inputs().setF(0, [distance, 0.2])),
		expected: (i) => {
			const [distance, reach] = i.f(0);
			return scalar(Math.max(distance, -distance - reach, 0));
		},
	},
	// The object's unit normal and the height, then the place that sets the noise.
	{
		name: 'ground::ground_reach',
		cases: samples((r) =>
			new Inputs().setF(0, [...unit(r), between(r, 0.05, 1)]).setF(1, values(r, 3, -20, 20)),
		),
		expected: (i) => {
			const [, up, , height] = i.f(0);
			const place = xyz(i.f(1));
			const uneven = 0.5 + 0.6 * value(scale(place, 2.3), 3) + 0.4 * value(scale(place, 9.7), 3);
			return scalar(height * uneven * mix(0.2, 1, smooth(-0.8, -0.2, up)));
		},
		tolerance: 1e-3,
	},
	{
		name: 'ground::ground_sides',
		cases: samples((r) => new Inputs().setF(0, unit(r))),
		expected: (i) => {
			const shares = map3(xyz(i.f(0)), (n) => Math.max(Math.abs(n) ** 5 - 0.02, 0));
			return floats(scale(shares, 1 / (shares[0] + shares[1] + shares[2])));
		},
	},
	// Every side of a normal that points to each quarter of the ground.
	{
		name: 'ground::ground_fold',
		cases: () =>
			[0, 1, 2].flatMap((side) =>
				[
					[0.6, 0.5, 0.4],
					[-0.6, 0.5, -0.4],
				].map((normal) => new Inputs().setF(0, normal).setU(1, [side])),
			),
		expected: (i) => {
			const [x, , z] = i.f(0);
			const side = i.u(1)[0];
			return floats([side === 0 ? Math.sign(x) : 0, side === 2 ? Math.sign(z) : 0]);
		},
	},
	{
		name: 'ground::ground_place',
		cases: (random) =>
			[
				[1, 0],
				[0, -1],
				[0, 0],
			].map((fold) => new Inputs().setF(0, values(random, 4, -9, 9)).setF(1, fold)),
		expected: (i) => {
			const [x, , z, above] = i.f(0);
			const [a, b] = i.f(1);
			return floats([a === 0 ? x : -a * above, b === 0 ? z : -b * above]);
		},
	},
	{
		name: 'ground::ground_tilt',
		cases: (random) =>
			[
				[1, 0],
				[0, -1],
				[0, 0],
			].map((fold) => new Inputs().setF(0, values(random, 2, -1, 1)).setF(1, fold)),
		expected: (i) => {
			const [x, z] = i.f(0);
			const [a, b] = i.f(1);
			return floats([a === 0 ? x : 0, -(x * a + z * b), b === 0 ? z : 0]);
		},
	},
	// The distance and the reach, the two maps' heights and the softness. The last case lies under
	// the ground, where the object shows the ground alone.
	{
		name: 'ground::ground_share',
		cases: (random) => [
			...samples((r) =>
				new Inputs()
					.setF(0, [between(r, 0, 0.4), between(r, 0.1, 0.3), ...values(r, 2, 0, 1)])
					.setF(1, [between(r, 0.05, 1)]),
			)(random),
			new Inputs().setF(0, [-0.2, 0.1, 0, 1]).setF(1, [0.3]),
		],
		expected: (i) => {
			const [away, reach, ground, own] = i.f(0);
			const soft = i.f(1)[0];
			const lead = 1 - Math.max(away, 0) / reach;
			return scalar(smooth(-soft, soft, lead * 2.2 + 1.2 * (ground - own)));
		},
	},
	{
		name: 'ground::ground_turn',
		cases: samples((r) =>
			new Inputs().setF(0, [...unit(r), between(r, 0, 0.5)]).setF(1, [between(r, 0.1, 0.4)]),
		),
		expected: (i) => {
			const [, up, , away] = i.f(0);
			return scalar((1 - smooth(0.4, 1.6, away / i.f(1)[0])) * smooth(-0.95, -0.55, up));
		},
	},
	{
		name: 'ground::ground_beside',
		cases: samples((r) =>
			new Inputs()
				.setF(0, [...unit(r), between(r, -0.1, 0.4)])
				.setF(1, [between(r, 0.1, 0.4), between(r, 0, 1)]),
		),
		expected: (i) => {
			const [x, up, z, above] = i.f(0);
			const [reach, rise] = i.f(1);
			const flat = Math.max(Math.hypot(x, z), 0.05);
			const step =
				Math.max(above, 0) * Math.min(Math.abs(up) / flat, 1.5) +
				(0.2 + 0.4 * smooth(0.7, 0.94, rise)) * reach;
			return floats([(x / flat) * step, 0.05 * reach - above, (z / flat) * step]);
		},
	},
	{
		name: 'ground::ground_wet',
		cases: samples((r) => new Inputs().setF(0, values(r, 2, 0, 1))),
		expected: (i) => scalar(saturate(i.f(0)[0] * 1.6 - i.f(0)[1] * 0.6)),
	},
	{
		name: 'ground::ground_soak',
		cases: samples((r) => new Inputs().setF(0, values(r, 4, 0.01, 1))),
		expected: (i) => {
			const color = xyz(i.f(0));
			const bright = color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722;
			return floats(
				map3(color, (c) => c * Math.max(bright * 0.7 + c * 0.3, 1e-4) ** (0.6 * i.f(0)[3])),
			);
		},
		tolerance: 1e-3,
	},
	// In the middle, near one edge, on it and past it.
	{
		name: 'ground::ground_known',
		cases: () =>
			[
				[0.5, 0.4],
				[0.5, 0.985],
				[0, 0.5],
				[0.5, 1.2],
			].map((at) => new Inputs().setF(0, at)),
		expected: (i) => {
			const [x, y] = i.f(0);
			return scalar(smooth(0, 0.03, Math.min(x, 1 - x, y, 1 - y)));
		},
	},
	// A perspective and an orthographic camera that look down at a plane, a point in front of them,
	// and a normal that a ripple tilts from the plane's. Steep ripples look past the picture's border,
	// down into the plane and behind the camera.
	{
		name: 'reflection::rippled_reflection',
		tolerance: HALF_TOLERANCE,
		cases: (random) =>
			[0.1, 0.1, 0.1, 0.1, 0.6, 0.6, 1.5, 1.5, 1.5, 1.5].map((steep, k) => {
				const orthographic = k % 2 === 1;
				const turn = between(random, -3, 3);
				const down = between(random, 0.3, 1);
				const ahead: V3 = [
					Math.sin(turn) * Math.cos(down),
					-Math.sin(down),
					Math.cos(turn) * Math.cos(down),
				];
				const right = normalize(cross(ahead, [0, 1, 0]));
				const up = cross(right, ahead);
				const zoom = orthographic ? 0.2 : 1.6;
				const rows: V4[] = [
					[...scale(right, zoom), 0],
					[...scale(up, zoom), 0],
					orthographic ? [...scale(ahead, -0.01), 0.5] : [0, 0, 0, 0.1],
					orthographic ? [0, 0, 0, 1] : [...ahead, 0],
				];
				const position = add(
					scale(ahead, between(random, 4, 9)),
					add(scale(right, between(random, -1, 1)), scale(up, between(random, -1, 1))),
				);
				const tilted = normalize([
					between(random, -steep, steep),
					1,
					between(random, -steep, steep),
				]);
				const inputs = new Inputs();
				for (let column = 0; column < 4; column++)
					inputs.setF(
						column,
						rows.map((row) => row[column] ?? 0),
					);
				return inputs
					.setF(4, [...position, between(random, 0.5, 3)])
					.setF(5, tilted)
					.setF(6, [0, 1, 0]);
			}),
		expected: (i, target) => {
			const row = (k: number): V4 => [i.f(0)[k]!, i.f(1)[k]!, i.f(2)[k]!, i.f(3)[k]!];
			const position = xyz(i.f(4));
			const plane = xyz(i.f(6));
			const orthographic = xyz(row(3)).every((value) => value === 0);
			const sight = normalize(orthographic ? scale(xyz(row(2)), -1) : position);
			const mirror = (ray: V3, normal: V3) => sub(ray, scale(normal, 2 * dot(ray, normal)));
			const bounced = mirror(sight, xyz(i.f(5)));
			// The flat mirror shows the light that comes back up from the plane, mirrored across it.
			const seen =
				dot(bounced, plane) > 0
					? mirror(bounced, plane)
					: sub(bounced, scale(plane, dot(bounced, plane)));
			const moved = [...add(position, scale(seen, i.f(4)[3])), 1];
			const ahead = dot(row(3), moved) > 0;
			const at = ahead ? moved : [...position, 1];
			const w = dot(row(3), at);
			const across = 0.5 + (0.5 * dot(row(0), at)) / w;
			const down = 0.5 - (0.5 * dot(row(1), at)) / w;
			const uv = [1 - across, target.fromTop ? down : 1 - down];
			const past = uv.map((v) => Math.max(-v, v - 1, 0));
			const inside = uv.map((v, k) => (v < 0 ? past[k]! : v > 1 ? 1 - past[k]! : v));
			const held = 1 - smooth(0, 0.15, Math.max(...past));
			const above = 1 - smooth(0, 0.2, -dot(bounced, plane));
			return floats([...inside.map((v) => Math.min(Math.max(v, 0), 1)), ahead ? held * above : 0]);
		},
	},
	// null3d::relief: a view ray that comes down to an even slope, and a ray from there to the light,
	// against the lines' exact meeting. The coordinates lie at any turn, scale and mirroring.
	{
		name: 'relief::relief_uv',
		cases: samples((r) => slopeUnderRays(r)),
		expected: (i) => floats(slopeMeeting(i).seen),
		tolerance: 1e-3,
	},
	{
		name: 'relief::relief_light',
		cases: (random) => [
			...samples((r) => slopeUnderRays(r))(random),
			// A slope away from the light shades nothing, and relief finer than a pixel fades.
			slopeUnderRays(random, DEEP, -1),
			slopeUnderRays(random, SLOPE_PIXEL),
			// A light near the surface's plane, and one below it.
			slopeUnderRays(random, DEEP, 1, [0.03, 0.04]),
			slopeUnderRays(random, DEEP, 1, [0.06, 0.07]),
			slopeUnderRays(random, DEEP, 1, [-0.05, -0.04]),
			// Stones that stand over the place that the view ray found.
			...samples((r) => {
				const inputs = slopeUnderRays(r);
				return inputs.setF(6, [...xyz(inputs.f(6)), 0.1]);
			})(random),
		],
		expected: (i) => {
			const { deep, depth } = slopeMeeting(i);
			const up = dot(xyz(i.f(7)), xyz(i.f(2)));
			const facing = Math.max(up, 0.1);
			const way = alongSurface(i, scale(xyz(i.f(7)), (depth * deep) / facing));
			const rise = dot(xy(i.f(6)), way) / deep;
			const shows = (depth / i.f(0)[2]) * smooth(0, 0.1, up);
			return scalar(1 - saturate(((rise - 1) * facing) / 0.35) * shows);
		},
		tolerance: 5e-3,
	},
	{
		name: 'relief::relief_near',
		cases: samples((r) =>
			new Inputs()
				.setF(0, [between(r, 0.001, 0.03)])
				.setF(1, scale(unit(r), 0.01))
				.setF(2, scale(unit(r), between(r, 0.005, 0.05))),
		),
		expected: (i) =>
			scalar(smooth(0.5, 2, i.f(0)[0] / Math.min(length(xyz(i.f(1))), length(xyz(i.f(2)))))),
	},
	{
		name: 'relief::relief_steps',
		cases: uniform(2, 0.1, 1),
		expected: (i) => scalar(Math.max(Math.floor((32 - 24 * i.f(0)[0]) * i.f(0)[1]), 1)),
	},
	{
		name: 'relief::relief_shadow_steps',
		cases: uniform(2, 0.1, 1),
		expected: (i) => scalar(Math.max(Math.floor((8 - 4 * i.f(0)[0]) * i.f(0)[1]), 1)),
	},
	{
		name: 'relief::relief_across',
		cases: samples((r) =>
			new Inputs()
				.setF(0, [...scale(unit(r), 3), between(r, 0.1, 1)])
				.setF(1, scale(unit(r), 3))
				.setF(2, unit(r)),
		),
		expected: (i) => {
			const [direction, facing] = [xyz(i.f(2)), i.f(0)[3]];
			return floats([dot(xyz(i.f(0)), direction) / facing, dot(xyz(i.f(1)), direction) / facing]);
		},
		tolerance: 1e-4,
	},
	{
		name: 'relief::relief_shade',
		cases: samples((r) =>
			new Inputs().setF(0, [between(r, -0.1, 0.5), between(r, 0.05, 1), between(r, 0.1, 1)]),
		),
		expected: (i) => {
			const [over, rise, facing] = i.f(0);
			return scalar(saturate((over * facing) / (rise * 0.35)));
		},
	},
	{
		name: 'relief::relief_foot',
		cases: samples((r) => new Inputs().setF(0, [r(), r()])),
		expected: (i) => scalar(Math.max(i.f(0)[0], i.f(0)[1])),
	},
	{
		name: 'lighting::crack_light',
		// From a closed crack, through the depths where the sun's disc comes into view, to a plain surface.
		cases: () =>
			[0, 0.2, 0.3, 0.35, 0.45, 0.5, 0.6, 0.7, 0.75, 0.9, 1].map((openness) =>
				new Inputs().setF(0, [openness]),
			),
		expected: (i) => scalar(crackLight(i.f(0)[0])),
	},
	{
		name: 'lighting::rough_diffuse',
		// The light and the view as angles from the normal, and the turn between them about it.
		cases: (random) =>
			Array.from({ length: SAMPLES }, () => {
				const [light, view] = [between(random, 0, 1.55), between(random, 0, 1.55)];
				const [nDotL, nDotV] = [Math.cos(light), Math.cos(view)];
				const turn = Math.cos(between(random, 0, Math.PI));
				const lDotV = nDotL * nDotV + Math.sin(light) * Math.sin(view) * turn;
				return new Inputs().setF(0, [between(random, 0.045, 1), nDotL, nDotV, lDotV]);
			}),
		expected: (i) => {
			const [roughness, nDotL, nDotV, lDotV] = i.f(0);
			return scalar(roughDiffuse(roughness, nDotL, nDotV, lDotV));
		},
	},
	// null3d::sky_scattering: the light of all the pixels of a sun and of a moon, whose rims are dimmed
	// to fade in even steps, stays that of the whole disc at any size and any place between the pixels.
	// The brightest two suns are the engine's default one at a day's exposure and at an exposure of 1.
	// The second meets the most that a 16-bit float holds in the few pixels inside a small disc's rim.
	{
		name: 'sky_scattering::disc_over',
		cases: (random) =>
			DISC_SIZES.flatMap((pixels) =>
				[
					[20_000, 0.2, 1],
					[36_000, 0.2, 1],
					[DEFAULT_SUN, 0.2, 1],
					[2500, 0.01, 0],
				].map(([light, sky, limb]) =>
					new Inputs()
						.setF(0, [DISC_RADIUS, DISC_RADIUS / pixels, random(), random()])
						.setF(1, [light as number, sky as number, limb as number]),
				),
			),
		expected: (i) => {
			const pixels = i.f(0)[0] / i.f(0)[1];
			const size = DISC_SIZES.findIndex((radius) => Math.abs(radius - pixels) < 0.01);
			return scalar(DISC_SHARE * (i.f(1)[0] === DEFAULT_SUN ? HELD_SHARES[size]! : 1));
		},
		tolerance: 0.03 * DISC_SHARE,
	},
	// A background picture on the screen, seen by the camera and in a level mirror under it.
	{
		name: 'fog::fogged_picture',
		cases: (random) =>
			[FOG_CURVE_NONE, FOG_CURVE_LINEAR, FOG_CURVE_EXP2, FOG_CURVE_EXPONENTIAL].flatMap((curve) =>
				[0, 1].flatMap((mirrored) =>
					samples((r) => {
						const [x, y, z] = unit(r);
						return sceneFog(r, curve, 0)
							.setF(3, [between(r, 0, 2), between(r, 1, 32), between(r, 0.2, 1), between(r, 0, 4)])
							.setF(4, [x, Math.abs(y) + 0.3, z])
							.setF(5, [between(r, 50, 500), ...values(r, 3, 0, 1)])
							.setF(6, unit(r))
							.setF(7, [0, mirrored * between(r, -4, -1), 0, mirrored]);
					})(random),
				),
			),
		expected: (i) => floats(foggedPicture(i)),
	},
	{
		name: 'fog::way_start',
		cases: samples((r) => mirroredFog(r, FOG_CURVE_EXPONENTIAL, 0)),
		expected: (i) => floats(mirrorCrossing(i)),
	},
	{
		name: 'fog::fog_path',
		cases: (random) =>
			[0, 0.02].flatMap((falloff) =>
				samples((r) => sceneFog(r, FOG_CURVE_EXPONENTIAL, falloff).setF(5, [between(r, -20, 20)]))(
					random,
				),
			),
		expected: (i) => scalar(fogPathAt(xyz(i.f(4)), i) * Math.exp(-i.f(2)[2] * i.f(5)[0])),
	},
	{
		name: 'fog::fog_behind',
		cases: (random) =>
			[FOG_CURVE_LINEAR, FOG_CURVE_EXP2, FOG_CURVE_EXPONENTIAL].flatMap((curve) =>
				samples((r) => sceneFog(r, curve, 0).setF(5, [between(r, 0, 25), between(r, 0, 80)]))(
					random,
				),
			),
		expected: (i) => scalar(fogBehind(i, i.f(5)[0], i.f(5)[1])),
	},
	{
		name: 'fog::fog_color_along',
		cases: samples((r) =>
			sceneFog(r, FOG_CURVE_EXPONENTIAL, 0)
				.setF(3, [between(r, 0, 2), between(r, 1, 32), 0, between(r, 0, 4)])
				.setF(6, unit(r)),
		),
		expected: (i) => floats(fogColorAlong(i, xyz(i.f(4)))),
	},
	{
		name: 'fog::background_place',
		cases: samples((r) => mirroredFog(r, FOG_CURVE_EXPONENTIAL, 0).setF(5, [between(r, 10, 500)])),
		expected: (i) => floats(add(xyz(i.f(7)), backgroundPoint(i))),
	},
	{
		name: 'lighting::bounced_occlusion',
		// Surfaces from black to white, in full shade and in none too.
		cases: (random) => [
			new Inputs().setF(0, [0.9, 0.5, 0, 0]),
			new Inputs().setF(0, [1, 0.5, 0, 1]),
			...samples((r) => new Inputs().setF(0, values(r, 4, 0, 1)))(random),
		],
		expected: (i) => {
			const [, , , occlusion] = i.f(0);
			return floats(
				map3(xyz(i.f(0)), (albedo) => {
					const a = 2.0404 * albedo - 0.3324;
					const b = -4.7951 * albedo + 0.6417;
					const c = 2.7552 * albedo + 0.6903;
					return Math.max(occlusion, saturate(((occlusion * a + b) * occlusion + c) * occlusion));
				}),
			);
		},
	},
	// null3d::bend: the waves that bend a picture, at places over the view and at any time.
	{
		name: 'bend::bend_waves',
		cases: (random) => [
			new Inputs().setF(0, [0, 0, 0]),
			...samples((r) => new Inputs().setF(0, [...values(r, 2, -2, 2), between(r, 0, 20)]))(random),
		],
		expected: (i) => {
			const [x, y, t] = i.f(0);
			return floats([
				Math.sin(y * 23 + t * 1.7) + 0.6 * Math.sin(y * 41 + x * 9 - t * 2.3),
				Math.cos(x * 19 + t * 1.3) + 0.5 * Math.sin(x * 37 - y * 7 + t * 2.9),
			]);
		},
		tolerance: 1e-3,
	},
	{
		name: 'vertex::transform_mirrored',
		cases: transformCase,
		expected: (i) => {
			const [a, b, c] = rows(i).map(xyz) as [V3, V3, V3];
			return scalar(dot(a, cross(b, c)) < 0 ? 1 : 0);
		},
		tolerance: 0,
	},
	// null3d::air: the settings of the wind add-on's air, the parts of its steady field, and the
	// field itself.
	{
		name: 'air::wind_air',
		cases: samples((r) =>
			new Inputs()
				.setF(0, values(r, 4, -9, 9))
				.setF(1, values(r, 4, -9, 9))
				.setF(2, values(r, 4, -9, 9)),
		),
		expected: (i) => {
			const [time, ...base] = i.f(0);
			return airValues(time, [...base, 0], i.f(1), i.f(2), [0, 0, 0, 0], [0, 0, 0, 0]);
		},
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_reading',
		cases: airCases(),
		expected: (i) => {
			const [swirl, size, drift] = i.f(2);
			return airValues(i.f(5)[0], i.f(0), i.f(1), [swirl, size, drift, i.f(0)[3]], i.f(3), i.f(4));
		},
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_profile',
		// A height under the ground counts as the ground.
		cases: airCases((i, r) => i.setF(5, [0, between(r, -1, 6)])),
		expected: (i) => scalar(airProfile(i, i.f(5)[1])),
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_stream',
		cases: airCases(),
		expected: (i) => scalar(airStream(i, xyz(i.f(5)))),
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_gust_wave',
		// The gust's center, its strength and the height's share. The last case is past its reach.
		cases: (random) => [
			...airCases((i, r) => i.setF(6, [...values(r, 2, -15, 15), ...values(r, 2, 0.5, 5)]))(random),
			airInputs(random, 1).setF(5, [70, 1, 0]).setF(6, [0, 0, 3, 1]),
		],
		expected: (i) => {
			const [x, z, strength, height] = i.f(6);
			return floats(airWave(i, [x, z], strength, xyz(i.f(5)), height));
		},
		tolerance: TRIG_TOLERANCE,
	},
	{
		name: 'air::wind_surge_longest',
		cases: airCases(),
		expected: (i) => scalar(surgeLongest(i)),
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_surge_cycle',
		cases: airCases(),
		expected: (i) => scalar(surgeCycle(i)),
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_surge_of',
		// A slot's length and its number: the gusts of even and odd slots turn to two sides.
		cases: (random) =>
			airCases()(random).map((i, slot) => i.setF(5, [Math.fround(surgeCycle(i)), slot - 1])),
		expected: (i) => floats(surgeOf(i, i.f(5)[0], i.f(5)[1])),
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_surge_level',
		cases: () =>
			[-1, 0.3, 0.9, 2, 4.5, 5, 9].map((age) => new Inputs().setF(0, [Math.fround(age), 3])),
		expected: (i) => scalar(surgeLevel(i.f(0)[0], i.f(0)[1])),
	},
	{
		name: 'air::wind_surge_flicker',
		cases: airCases(),
		expected: (i) => scalar(surgeFlicker(i)),
		tolerance: HALF_TOLERANCE,
	},
	{
		name: 'air::wind_surge',
		// The last case sends no long gusts.
		cases: (random) => [...airCases()(random), airInputs(random, 5).setF(4, [0, 9, 3, 1])],
		expected: (i) => floats(surgeAir(i)),
		tolerance: TRIG_TOLERANCE,
	},
	{
		name: 'air::wind_spring_kick',
		cases: () => [-1, 0.2, 0.7, 1.9].map((age) => new Inputs().setF(0, [Math.fround(age), 0.5, 3])),
		expected: (i) => scalar(springKick(i.f(0)[0], i.f(0)[1], i.f(0)[2])),
		tolerance: TRIG_TOLERANCE,
	},
	{
		name: 'air::wind_surge_spring',
		// A plant's swing in hertz, and its damping.
		cases: airCases((i, r) => i.setF(5, [between(r, 0.2, 0.6), between(r, 0.1, 0.5)])),
		expected: (i) => floats(surgeSpring(i)),
		tolerance: TRIG_TOLERANCE,
	},
	{
		name: 'air::wind_steady',
		cases: airCases(),
		expected: (i) => floats(steadyAir(i, xyz(i.f(5)))),
		tolerance: TRIG_TOLERANCE,
	},
	// The unit normal and the amount, then the place that sets the uneven edge and the relief.
	{
		name: 'cover::cover_share',
		cases: (random) => [
			...samples((r) =>
				new Inputs()
					.setF(0, [...unit(r), between(r, 0, 1.2)])
					.setF(1, [...values(r, 3, -20, 20), between(r, -0.2, 1.2)]),
			)(random),
			// Nothing has fallen: a level face stays bare.
			new Inputs().setF(0, [0, 1, 0, 0]).setF(1, [3, 1, 4, 1]),
			// The first flakes barely show, in a crack too.
			new Inputs().setF(0, [0, 1, 0, 0.004]).setF(1, [3, 1, 4, 1]),
			// A thin fall holds on a level face, and a full one leaves a wall and an underside bare.
			new Inputs().setF(0, [0, 1, 0, 0.3]).setF(1, [3, 1, 4, 0.5]),
			new Inputs().setF(0, [1, 0, 0, 1]).setF(1, [3, 1, 4, 0.5]),
			new Inputs().setF(0, [0, -1, 0, 1]).setF(1, [3, 1, 4, 1]),
		],
		expected: (i) => {
			const [, up, , amount] = i.f(0);
			if (amount <= 0) return scalar(0);
			const place = xyz(i.f(1));
			const edge = 0.65 * value(scale(place, 0.9), 3) + 0.35 * value(scale(place, 3.7), 3);
			const steepest = mix(0.97, 0.24, saturate(amount));
			const held = up + 0.24 * (edge - 0.5) + 0.2 * (saturate(i.f(1)[3]) - 0.5);
			return scalar(smooth(steepest, steepest + 0.14, held) * smooth(0, 0.1, amount));
		},
		tolerance: 1e-3,
	},
	{
		name: 'cover::cover_normal',
		cases: samples((r) => {
			const mesh = unit(r);
			const relief = normalize(add(mesh, scale(unit(r), 0.6)));
			return new Inputs().setF(0, [...relief, between(r, -0.2, 1.2)]).setF(1, mesh);
		}),
		expected: (i) => floats(normalize(mix3(xyz(i.f(0)), xyz(i.f(1)), 0.85 * saturate(i.f(0)[3])))),
	},
	// The normal and the distance to the neighbors, then the depths toward +x, -x, +z and -z.
	{
		name: 'cover::cover_marked',
		cases: samples((r) => {
			const [x, y, z] = unit(r);
			return new Inputs()
				.setF(0, [...normalize([x, Math.abs(y) + 0.5, z]), between(r, 0.01, 0.1)])
				.setF(1, values(r, 4, 0, 0.1));
		}),
		expected: (i) => {
			const [right, left, far, near] = i.f(1);
			const across = 2 * i.f(0)[3];
			return floats(
				normalize(add(xyz(i.f(0)), [(right - left) / across, 0, (far - near) / across])),
			);
		},
	},
];

/** The change of the texture coordinates along `offset`, whose part out of the surface counts none. */
function alongSurface(i: Inputs, offset: V3): V2 {
	const [x, y] = [xyz(i.f(4)), xyz(i.f(5))];
	const [xx, xy2, yy] = [dot(x, x), dot(x, y), dot(y, y)];
	const [ox, oy] = [dot(offset, x), dot(offset, y)];
	const area = xx * yy - xy2 * xy2;
	const a = (ox * yy - oy * xy2) / area;
	const b = (oy * xx - ox * xy2) / area;
	const changes = i.f(1);
	return [changes[0] * a + changes[2] * b, changes[1] * a + changes[3] * b];
}

/** How deep relief of `depth` looks on pixels of the size of a slope's: it flattens as it gets fine. */
const slopeDepth = (depth: number) => depth * smooth(0.5, 2, depth / SLOPE_PIXEL);

/**
 * Where a case's view ray meets its slope: the coordinates, how deep from 0 to 1, and the depth of
 * the whole relief as the pixel sees it.
 */
function slopeMeeting(i: Inputs): { seen: V2; deep: number; depth: number } {
	const view = xyz(i.f(3));
	const [u, v] = i.f(0);
	const depth = slopeDepth(i.f(0)[2]);
	const across = alongSurface(i, scale(view, -depth / dot(view, xyz(i.f(2)))));
	const [su, sv, height] = i.f(6);
	const deep = (1 - height - su * u - sv * v) / (1 + su * across[0] + sv * across[1]);
	return { seen: [u + across[0] * deep, v + across[1] * deep], deep, depth };
}

/** The size of a pixel on a slope's surface, and the depth of relief that many pixels span. */
const SLOPE_PIXEL = 0.01;
const DEEP = 0.2;

/**
 * A slope that a view ray meets between its top and its bottom, `depth` deep and rising toward the
 * light, or away from it where `toward` is -1. The part of the light's way that points out of the
 * surface lies within `light`.
 */
function slopeUnderRays(
	random: () => number,
	depth = DEEP,
	toward = 1,
	[low, high]: V2 = [0.15, 0.9],
): Inputs {
	const normal = unit(random);
	const side = normalize(cross(normal, Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
	const up = cross(normal, side);
	const inPlane = (x: number, y: number, z = 0) =>
		add(add(scale(side, x), scale(up, y)), scale(normal, z));
	const ray = (low: number, high: number) => {
		const angle = between(random, 0, 2 * Math.PI);
		const z = between(random, low, high);
		const flat = Math.sqrt(1 - z * z);
		return inPlane(Math.cos(angle) * flat, Math.sin(angle) * flat, z);
	};
	const pixel = SLOPE_PIXEL;
	const turn = between(random, 0, 2 * Math.PI);
	const stretch = between(random, 0.5, 2) * (random() < 0.5 ? -1 : 1);
	const inputs = new Inputs()
		.setF(0, [between(random, -1, 1), between(random, -1, 1), depth])
		.setF(1, [
			Math.cos(turn) * pixel,
			Math.sin(turn) * pixel,
			-Math.sin(turn) * pixel * stretch,
			Math.cos(turn) * pixel * stretch,
		])
		.setF(2, normal)
		.setF(3, ray(0.25, 0.9))
		.setF(4, inPlane(pixel, 0))
		.setF(5, inPlane(pixel * 0.2, pixel * 1.1))
		.setF(7, ray(low, high));
	// The slope rises along the light's way across the surface, by a little more than the light does.
	const light = xyz(inputs.f(7));
	const seenDepth = slopeDepth(depth);
	const way = alongSurface(inputs, scale(light, seenDepth / Math.max(dot(light, normal), 0.1)));
	const rise = (toward * between(random, 1.05, 1.5)) / dot(way, way);
	const slope: V2 = [way[0] * rise, way[1] * rise];
	const view = xyz(inputs.f(3));
	const across = alongSurface(inputs, scale(view, -seenDepth / dot(view, normal)));
	// A ray that sinks no faster than the slope would never meet it from above.
	if (dot(slope, across) < -0.8) return slopeUnderRays(random, depth, toward, [low, high]);
	const deep = between(random, 0.2, 0.8);
	const [u, v] = inputs.f(0);
	const seen: V2 = [u + across[0] * deep, v + across[1] * deep];
	return inputs.setF(6, [...slope, 1 - deep - dot(slope, seen)]);
}

/**
 * A leaf card's vertex at `position`, with its card's vertex `record`, for an instance that keeps
 * the share `keep` of its cards: the card draws whole under the share and shrinks to nothing over
 * the band past it, and every card grows by the root of the cover that the shrinking cards keep,
 * the mean of a smoothstep's square over the band times its width, about the record's anchor.
 */
function cardPlace(position: V3, record: V4, keep: number): V3 {
	const rank = record[3] / VERTEX_CARD_RANK_SCALE;
	const gone = keep / (1 - CARD_BAND);
	const kept = 1 - smooth(keep, gone, rank);
	const cover = Math.min(1, keep + (13 / 35) * (Math.min(gone, 1) - keep));
	const anchor = xyz(record);
	return add(anchor, scale(sub(position, anchor), kept / Math.sqrt(Math.max(cover, 1e-4))));
}

/** three.js's sky: its Rayleigh coefficients per metre, and its Mie constant. */
const SKY_TOTAL_RAYLEIGH: V3 = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const SKY_MIE_CONST: V3 = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];
/** three.js's factor of the Mie coefficients, which is not log10(e). */
// biome-ignore lint/suspicious/noApproximativeNumericConstant: three.js's own constant
const SKY_MIE_FACTOR = 0.434;
/** The earth's shadow in three.js's sky: pi / 1.95. */
const SKY_CUTOFF_ANGLE = 1.6110731556870734;

/** A point toward the sun at an elevation and an azimuth in degrees, as three.js's sky example places it. */
function sunPosition(elevation: number, azimuth: number): V3 {
	const phi = ((90 - elevation) * Math.PI) / 180;
	const theta = (azimuth * Math.PI) / 180;
	return [Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta)];
}

/** The largest exponent of the fog's height terms, as `null3d::fog` limits it. */
const FOG_HEIGHT_EXPONENT_LIMIT = 40;

/**
 * Inputs of a scene fog with `curve` and `falloff`: its color and density, its curve, its shape (near,
 * far, falloff and the density share at the camera's height), and a point relative to the camera.
 * Without a falloff the share is 1, as the engine writes it.
 */
function sceneFog(random: () => number, curve: number, falloff: number): Inputs {
	return new Inputs()
		.setF(0, [...values(random, 3, 0, 1), between(random, 0, 0.05)])
		.setU(1, [curve])
		.setF(2, [
			between(random, 0, 20),
			between(random, 30, 100),
			falloff,
			falloff === 0 ? 1 : between(random, 0.2, 3),
		])
		.setF(4, values(random, 3, -80, 80));
}

const sceneFogCases = (curve: number, falloff: number) =>
	samples((random) => sceneFog(random, curve, falloff));

/**
 * A scene fog in a view that draws a reflection: the place of the camera's mirror image, and a point
 * on the camera's side of the mirror, which stands halfway between the two places.
 */
function mirroredFog(random: () => number, curve: number, falloff: number): Inputs {
	const image = scale(
		normalize([between(random, -0.6, 0.6), -1, between(random, -0.6, 0.6)]),
		between(random, 1, 30),
	);
	const toImage = normalize(image);
	const point: V3 = [between(random, -40, 40), between(random, -10, 40), between(random, -40, 40)];
	const behind = Math.max(dot(point, toImage) - length(image) / 2, 0);
	return sceneFog(random, curve, falloff)
		.setF(4, add(point, scale(toImage, -2 * behind)))
		.setF(7, [...image, 1]);
}

/** Where the way from the camera to the case's point behind a mirror crosses the mirror. */
function mirrorCrossing(i: Inputs): V3 {
	const point = xyz(i.f(4));
	const image = xyz(i.f(7));
	const toCamera = scale(normalize(image), -1);
	const [from, to] = [length(image) / 2, dot(point, toCamera) + length(image) / 2];
	return mix3(image, point, from / (from + to));
}

/**
 * The fog factor that `path` adds behind `before`: the two stretches together hide as much as one
 * stretch of both lengths does. Linear fog that hides everything over `before` gives 1.
 */
function fogBehind(i: Inputs, before: number, path: number): number {
	const curve = i.u(1)[0];
	const density = i.f(0)[3];
	const [near, far] = i.f(2);
	if (curve === FOG_CURVE_LINEAR)
		return (
			1 - (1 - smooth(near, far, before + path)) / Math.max(1 - smooth(near, far, before), 1e-4)
		);
	if (curve === FOG_CURVE_EXP2)
		return 1 - Math.exp(density * density * (before ** 2 - (before + path) ** 2));
	if (curve === FOG_CURVE_EXPONENTIAL) return 1 - Math.exp(-density * path);
	return 0;
}

/**
 * The fog that the way behind a mirror adds: the whole way from the camera to the mirror and on to
 * the point hides as much as the way to the mirror and this factor do together.
 */
function mirroredFogFactor(i: Inputs): number {
	const surface = mirrorCrossing(i);
	const way = add(xyz(i.f(4)), scale(surface, -1));
	const path = fogPathAt(way, i) * Math.exp(-i.f(2)[2] * surface[1]);
	return fogBehind(i, fogPathAt(surface, i), path);
}

/** The mean fog density along a ray whose rise times the falloff is `x`, as a share of the density at its start. */
function heightRatio(x: number): number {
	if (x === 0) return 1;
	return (1 - Math.exp(Math.min(-x, FOG_HEIGHT_EXPONENT_LIMIT))) / x;
}

/** The path through fog at its base density that hides as much as the scene fog's inputs do. */
function fogPathAt(relative: V3, i: Inputs): number {
	const [, , falloff, share] = i.f(2);
	const distance = length(relative);
	return distance * share * heightRatio(falloff * relative[1]);
}

/** The scene fog's factor at a point relative to the camera, for the case's fog inputs. */
function fogFactorAt(i: Inputs, relative: V3): number {
	const curve = i.u(1)[0];
	const density = i.f(0)[3];
	const [near, far] = i.f(2);
	const path = fogPathAt(relative, i);
	if (curve === FOG_CURVE_LINEAR) return smooth(near, far, path);
	if (curve === FOG_CURVE_EXP2) return 1 - Math.exp(-density * density * path * path);
	if (curve === FOG_CURVE_EXPONENTIAL) return 1 - Math.exp(-density * path);
	return 0;
}

/** The scene fog's factor at the case's point. */
const fogFactor = (i: Inputs): number => fogFactorAt(i, xyz(i.f(4)));

/** The point at the camera's far plane along the case's direction. */
const backgroundPoint = (i: Inputs): V3 => scale(normalize(xyz(i.f(4))), i.f(5)[0]);

/** The share of the fog that the background takes along the case's direction. */
function backgroundShare(i: Inputs): number {
	const [, , share] = i.f(3);
	return share * fogFactorAt(i, backgroundPoint(i));
}

/** The background's own light after the fog, by the case's fog, direction, far and light. */
function foggedBackground(i: Inputs): V3 {
	const relative = backgroundPoint(i);
	const [glow, exponent] = i.f(3);
	const [, r, g, b] = i.f(5);
	const toward = Math.max(dot(normalize(relative), scale(xyz(i.f(6)), -1)), 0);
	const fogged = add(xyz(i.f(0)), scale(xyz(i.f(7)), glow * toward ** exponent));
	return mix3([r, g, b], fogged, backgroundShare(i));
}

/**
 * A background picture's light after the fog. The whole way is the far distance, whatever the
 * pixel's direction, and in a level mirror the picture takes the part of it behind the mirror.
 */
function foggedPicture(i: Inputs): V3 {
	const share = i.f(3)[2];
	const [far, r, g, b] = i.f(5);
	const direction = xyz(i.f(4));
	const depth = -i.f(7)[1] / 2;
	const before = depth === 0 ? 0 : (depth * length(direction)) / direction[1];
	return mix3([r, g, b], fogColorAlong(i, [0, 0, -1]), share * fogBehind(i, before, far - before));
}

/** The fog's color along `way`, with the case's gray sunlight. */
function fogColorAlong(i: Inputs, way: V3): V3 {
	const [glow, exponent, , light] = i.f(3);
	const added = light * glow * Math.max(-dot(normalize(way), xyz(i.f(6))), 0) ** exponent;
	return add(xyz(i.f(0)), [added, added, added]);
}

/** A premultiplied cloud's own light after the background's fog, and the opacity that it blends with. */
function foggedCloud(i: Inputs): [number, number, number, number] {
	const [far, r, g, b] = i.f(5);
	const [, , , opacity] = i.f(4);
	const [x, y, z, exposure] = i.f(6);
	const own = exposure / Math.max(opacity, 1e-3);
	const drawn = new Inputs()
		.setF(0, i.f(0))
		.setU(1, i.u(1))
		.setF(2, i.f(2))
		.setF(3, i.f(3))
		.setF(4, i.f(4))
		.setF(5, [far, r * own, g * own, b * own])
		.setF(6, [x, y, z])
		.setF(7, i.f(7));
	const t = Math.min(Math.max((opacity - 0.8) / 0.14, 0), 1);
	const cover = t * t * (3 - 2 * t);
	return [...foggedBackground(drawn), opacity + (1 - opacity) * cover];
}

/** Cases of the background fog: each curve, shares from none to all, a direction and a far plane. */
function backgroundCases(random: () => number): Inputs[] {
	return [FOG_CURVE_LINEAR, FOG_CURVE_EXPONENTIAL].flatMap((curve) =>
		[0, 0.35, 1].flatMap((share) =>
			samples((r) =>
				sceneFog(r, curve, 0)
					.setF(3, [0, 1, share, 0])
					.setF(4, unit(r))
					.setF(5, [between(r, 10, 500)]),
			)(random),
		),
	);
}

function box(p: V3, half: V3): number {
	const q = sub(map3(p, Math.abs), half);
	return length(map3(q, (x) => Math.max(x, 0))) + Math.min(Math.max(...q), 0);
}

/** One case: the number of its function in `FUNCTIONS`, and its inputs. */
export interface Case {
	function: number;
	inputs: Inputs;
}

/** Every case of every function, from a seeded generator, so every run tests the same values. */
export function allCases(seed = 1): Case[] {
	const random = seededRandom(seed);
	return FUNCTIONS.flatMap((fn, index) =>
		fn.cases(random).map((inputs) => ({ function: index, inputs })),
	);
}

/** The library module of a test shader variant: its name without the suffix that marks a build of
 * one language only, such as the reflection's GLSL build. */
export function moduleOfVariant(variant: string): string {
	return variant.replace(/_glsl$/, '');
}

/** The library module of a case. */
export function moduleOfCase(c: Case): string {
	const name = FUNCTIONS[c.function]?.name ?? '';
	return name.slice(0, name.indexOf('::'));
}

/**
 * The rows that a comparison keeps: those of the modules whose variant drew. A module whose variant
 * could not draw has no results, so its failure alone reports it, whichever of its builds failed.
 */
export function drawnRows(cases: readonly Case[], failures: ReadonlyMap<string, string>): number[] {
	return cases.flatMap((c, row) => (failures.has(moduleOfCase(c)) ? [] : [row]));
}

/** Records a failed variant under the module whose rows it draws. */
export function recordFailure(
	failures: Map<string, string>,
	variant: string,
	reason: string,
): void {
	failures.set(moduleOfVariant(variant), reason);
}

/** A result that differs from its reference. */
export interface Mismatch {
	function: string;
	/** The case's inputs as floats, texel by texel. */
	inputs: number[];
	expected: number[];
	got: number[];
}

/**
 * Compares the bits the GPU wrote for each case with the references. `bits` holds sixteen values
 * per case, in the order of `cases`. `rows` says how the path that drew them starts a view's rows.
 */
export function compareResults(
	cases: readonly Case[],
	bits: Uint32Array,
	rows: TargetRows,
): Mismatch[] {
	const asFloats = new Float32Array(bits.buffer, bits.byteOffset, bits.length);
	const mismatches: Mismatch[] = [];
	cases.forEach(({ function: index, inputs }, k) => {
		const fn = FUNCTIONS[index]!;
		const { values: expected, whole: isWhole } = fn.expected(inputs, rows);
		const at = k * RESULT_VALUES;
		const got = Array.from(
			isWhole ? bits.subarray(at, at + RESULT_VALUES) : asFloats.subarray(at, at + RESULT_VALUES),
		);
		const tolerance = fn.tolerance ?? DEFAULT_TOLERANCE;
		const wrong = expected.some((e, j) => {
			const g = got[j]!;
			if (isWhole) return g !== e >>> 0;
			if (tolerance === 0) return g !== Math.fround(e);
			return !(Math.abs(g - e) <= tolerance * Math.max(1, Math.abs(e)));
		});
		if (wrong)
			mismatches.push({
				function: fn.name,
				inputs: [...inputs.bits].map((_, j) => inputs.f(j >> 2)[j & 3]!),
				expected,
				got,
			});
	});
	return mismatches;
}

/**
 * Whole numbers that the WebGL2 page writes into its 32-bit integer target and reads back before
 * the library draws. Each has bits set in both halves, so a target or a readback that keeps fewer
 * than 32 bits changes every one of them.
 */
export const TARGET_PROBE: readonly number[] = [0x89abcdef, 0x12345678, 0xfedcba98, 0x76543210];

/**
 * What a probe of the 32-bit integer target found, when the values it read back differ from
 * `TARGET_PROBE`: how many low bits of each value survived, and the values both ways. Undefined
 * when every value came back whole.
 */
export function probeFault(what: string, read: ArrayLike<number>): string | undefined {
	const got = TARGET_PROBE.map((_, k) => (read[k] ?? 0) >>> 0);
	if (TARGET_PROBE.every((value, k) => got[k] === value)) return undefined;
	const hex = (values: readonly number[]) =>
		values.map((v) => `0x${v.toString(16).padStart(8, '0')}`).join(', ');
	// A value's lowest changed bit counts the low bits that it kept.
	const kept = Math.min(
		...TARGET_PROBE.map((value, k) => {
			const changed = (value ^ got[k]!) >>> 0;
			return changed === 0 ? 32 : 31 - Math.clz32(changed & -changed);
		}),
	);
	const bits = kept > 0 ? `kept only the low ${kept} bits of each value` : 'changed the values';
	return `${what} ${bits}: wrote ${hex(TARGET_PROBE)}, read ${hex(got)}`;
}
