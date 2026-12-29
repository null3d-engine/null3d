// The hex-tiling lattice's reference arithmetic: the triangular cells, their continuous weights,
// the deterministic cell hash and the anisotropy direction fallback that lit.wgsl holds. The
// checks fix the weights' partition of unity and continuity, and that a cancelled anisotropy
// blend never hands a zero direction to the shading.
import { describe, expect, test } from 'bun:test';

type V2 = [number, number];
type V3 = [number, number, number];
type Cell = [number, number];

const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
const length = (a: V2) => Math.sqrt(dot(a, a));
const normalize = (a: V2): V2 => {
	const l = length(a);
	return l > 0 ? [a[0] / l, a[1] / l] : [1, 0];
};

/** The hash of one cell, as three numbers from 0 up to 1, with the WGSL's wrapping arithmetic. */
function hexHash(cell: Cell): V3 {
	const add = (a: number, b: number) => (a + b) >>> 0;
	const mul = (a: number, b: number) => Math.imul(a, b) >>> 0;
	let x = add(mul(cell[0] >>> 0, 1664525), 1013904223);
	let y = add(mul(cell[1] >>> 0, 1664525), 1013904223);
	let z = 1013904223;
	x = add(x, mul(y, z));
	y = add(y, mul(z, x));
	z = add(z, mul(x, y));
	x = (x ^ (x >>> 16)) >>> 0;
	y = (y ^ (y >>> 16)) >>> 0;
	z = (z ^ (z >>> 16)) >>> 0;
	x = add(x, mul(y, z));
	y = add(y, mul(z, x));
	z = add(z, mul(x, y));
	return [x >>> 8, y >>> 8, z >>> 8].map((v) => v / 16777216) as V3;
}

interface Triangle {
	readonly cells: readonly [Cell, Cell, Cell];
	readonly weight: V3;
}

/** The three cell centers and their barycentric weights at map coordinates `at`. */
function hexTriangle(at: V2, scale: number): Triangle {
	const q: V2 = [at[0] * scale, at[1] * scale];
	const v = q[1] * 1.1547005383792517;
	const u = q[0] - 0.5 * v;
	const cell: Cell = [Math.floor(u), Math.floor(v)];
	const f: V2 = [u - cell[0], v - cell[1]];
	let cells: [Cell, Cell, Cell] = [cell, [cell[0] + 1, cell[1]], [cell[0], cell[1] + 1]];
	let weight: V3 = [1 - f[0] - f[1], f[0], f[1]];
	if (f[0] + f[1] > 1) {
		cells = [
			[cell[0] + 1, cell[1]],
			[cell[0], cell[1] + 1],
			[cell[0] + 1, cell[1] + 1],
		];
		weight = [1 - f[1], 1 - f[0], f[0] + f[1] - 1];
	}
	return { cells, weight };
}

/** A point given in lattice coordinates, as map coordinates at scale 1. */
function fromLattice(u: number, v: number): V2 {
	return [u + 0.5 * v, v * 0.8660254037844386];
}

/** The turned directions' weighted blend, with the fallback that avoids a zero direction. */
function blendAnisotropy(
	directions: readonly [V2, V2, V2],
	turns: readonly [number, number, number],
	weight: V3,
): { readonly direction: V2; readonly strength: number } {
	const turned = directions.map(([x, y], k) => {
		const cs = Math.cos(turns[k] as number);
		const sn = Math.sin(turns[k] as number);
		return [cs * x + sn * y, -sn * x + cs * y] as V2;
	}) as [V2, V2, V2];
	const firstSize = length(turned[0]);
	const first: V2 = firstSize > 1e-6 ? normalize(turned[0]) : [1, 0];
	const sum: V2 = [
		turned[0][0] * weight[0] + turned[1][0] * weight[1] + turned[2][0] * weight[2],
		turned[0][1] * weight[0] + turned[1][1] * weight[1] + turned[2][1] * weight[2],
	];
	const size = length(sum);
	const direction: V2 =
		size > 1e-3 ? [sum[0] / Math.max(size, 1e-6), sum[1] / Math.max(size, 1e-6)] : first;
	return { direction, strength: size };
}

/** A small deterministic random source, so each run checks the same points. */
function randomSource(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};
}

describe('the hex lattice', () => {
	test('the hash is deterministic, in range and distinct for neighbouring cells', () => {
		expect(hexHash([0, 0])).toEqual([0.6081518530845642, 0.659798264503479, 0.24641847610473633]);
		expect(hexHash([1, 0])).toEqual([0.6327937841415405, 0.33161765336990356, 0.48092371225357056]);
		expect(hexHash([-1, -2])).toEqual([0.6333611011505127, 0.5733728408813477, 0.376909077167511]);
		expect(hexHash([12345, -6789])).toEqual([
			0.738977313041687, 0.7316553592681885, 0.6861528754234314,
		]);
		const seen = new Set<string>();
		for (let j = -12; j <= 12; j++)
			for (let i = -12; i <= 12; i++) {
				const hash = hexHash([i, j]);
				for (const value of hash) expect(value >= 0 && value < 1).toBe(true);
				seen.add(hash.map((value) => Math.round(value * 16777216)).join(','));
			}
		expect(seen.size).toBe(25 * 25);
	});

	test('weights are nonnegative and sum to one across the plane', () => {
		const random = randomSource(7);
		for (let n = 0; n < 5000; n++) {
			const at: V2 = [random() * 40 - 20, random() * 40 - 20];
			const scale = 0.25 + random() * 4;
			const { weight } = hexTriangle(at, scale);
			expect(weight[0] + weight[1] + weight[2]).toBeCloseTo(1, 6);
			for (const w of weight) expect(w).toBeGreaterThanOrEqual(-1e-9);
		}
		// Each cell's center gives its full weight to that cell.
		for (const [x, y] of [
			[0, 0],
			[1, 0],
			[0, 1],
			[2, 3],
			[-2, -3],
		] as const) {
			const point = fromLattice(x, y);
			const { cells, weight } = hexTriangle(point, 1);
			const at = cells.findIndex(([cx, cy]) => cx === x && cy === y);
			expect(at).toBeGreaterThanOrEqual(0);
			expect(weight[at]).toBeCloseTo(1, 5);
		}
	});

	test('weights match every shared cell across every cell and triangle edge', () => {
		const eps = 1e-5;
		const weights = (at: V2): Map<string, number> => {
			const { cells, weight } = hexTriangle(at, 1);
			return new Map(cells.map((cell, k) => [cell.join(','), weight[k] as number]));
		};
		let shared = 0;
		for (let line = -4; line <= 4; line++) {
			for (let t = 0.1; t < 4; t += 0.37) {
				for (const [p, normal] of [
					[fromLattice(line, t), fromLattice(1, 0)],
					[fromLattice(t, line), fromLattice(0, 1)],
					[fromLattice(t, line - t), [0.5, -0.8660254037844386] as V2],
				] as const) {
					// Step perpendicular to the edge, so the two sides meet across it.
					const n = normalize(normal);
					const a = weights([p[0] + n[0] * eps, p[1] + n[1] * eps]);
					const b = weights([p[0] - n[0] * eps, p[1] - n[1] * eps]);
					for (const cell of a.keys()) {
						if (!b.has(cell)) continue;
						shared++;
						expect(a.get(cell)).toBeGreaterThanOrEqual(-1e-9);
						expect(b.get(cell)).toBeGreaterThanOrEqual(-1e-9);
						expect(Math.abs((a.get(cell) ?? 0) - (b.get(cell) ?? 0))).toBeLessThan(2e-4);
					}
				}
			}
		}
		expect(shared).toBeGreaterThan(80);
	});

	test('anisotropy blending fades cancelled directions and never returns a zero direction', () => {
		const dirs: [V2, V2, V2] = [
			[1, 0],
			[-0.5, 0.8660254037844386],
			[-0.5, -0.8660254037844386],
		];
		const cancelled = blendAnisotropy(dirs, [0, 0, 0], [1 / 3, 1 / 3, 1 / 3]);
		expect(cancelled.strength).toBeLessThan(1e-6);
		expect(length(cancelled.direction)).toBeCloseTo(1, 6);
		const random = randomSource(11);
		for (let n = 0; n < 1000; n++) {
			const randomDirs = [0, 1, 2].map(() => {
				const angle = random() * Math.PI * 2;
				return [Math.cos(angle), Math.sin(angle)] as V2;
			}) as [V2, V2, V2];
			const turns = [0, 1, 2].map(() => random() * Math.PI * 2) as [number, number, number];
			const raw = [random(), random(), random()];
			const total = (raw[0] as number) + (raw[1] as number) + (raw[2] as number);
			const weight = raw.map((v) => v / total) as V3;
			const blended = blendAnisotropy(randomDirs, turns, weight);
			expect(length(blended.direction)).toBeCloseTo(1, 6);
			expect(blended.strength).toBeGreaterThanOrEqual(0);
			expect(blended.strength).toBeLessThanOrEqual(1 + 1e-9);
			const encoded: V2 = [blended.direction[0] * 0.5 + 0.5, blended.direction[1] * 0.5 + 0.5];
			const decoded: V2 = [encoded[0] * 2 - 1, encoded[1] * 2 - 1];
			expect(length(decoded)).toBeCloseTo(1, 5);
		}
	});
});
