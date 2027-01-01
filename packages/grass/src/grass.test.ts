// The grass's placement and tuft shape: one seed places the same tufts on every device, steep
// ground is left bare, a tuft's blades have the shape the mesh takes, and a preset draws its share.
import { describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { EngineError, type QualityPreset, type SketchContext } from '@null3d/engine';
import type { WindField } from '@null3d/wind';
import {
	CLUMP_HEIGHT,
	createGrass,
	type GrassBladeShape,
	placeTufts,
	type TuftMesh,
	tuftMesh,
} from './grass';

/** A place that accepts every tuft: a flat ground. */
const flat = () => 1;
/** A place that refuses every tuft: a slope of two, steeper than the option allows. */
const steep = (x: number) => x * 2;
/** The options of a small field. */
const field = { height: flat, area: { x: 0, z: 0, size: 10 }, count: 100, seed: 3 };

/** The first vertex of each blade of a tuft and the vertex of its tip, which stands on its middle. */
function bladesOf({ colors }: TuftMesh) {
	const blades: { first: number; tip: number }[] = [];
	let first = 0;
	for (let vertex = 0; vertex < colors.length / 3; vertex++)
		if (colors[vertex * 3] === 0.5 && colors[vertex * 3 + 1] === 0.5) {
			blades.push({ first, tip: vertex });
			first = vertex + 1;
		}
	return blades;
}

describe('the grass placement', () => {
	test('one seed places the same tufts, and another seed places others', () => {
		const a = placeTufts(field, 0, 100);
		const b = placeTufts(field, 0, 100);
		const c = placeTufts({ ...field, seed: 4 }, 0, 100);
		expect(a).toEqual(b);
		expect(a).not.toEqual(c);
		expect(a.length).toBe(100);
	});

	test('grows no tuft where the option refuses the ground', () => {
		const tufts = placeTufts({ ...field, where: (x) => x > 0 }, 0, 100);
		expect(tufts.length).toBeGreaterThan(0);
		expect(tufts.every((tuft) => tuft.x > 0)).toBe(true);
	});

	test('a tuft stands on the ground, inside the area, with its traits in range', () => {
		const tufts = placeTufts(field, 0, 100);
		for (const tuft of tufts) {
			expect(tuft.y).toBeCloseTo(1 - 0.02, 5);
			expect(Math.abs(tuft.x)).toBeLessThanOrEqual(5);
			expect(Math.abs(tuft.z)).toBeLessThanOrEqual(5);
			expect(tuft.turn).toBeGreaterThanOrEqual(0);
			expect(tuft.turn).toBeLessThan(Math.PI * 2 + 1e-9);
			expect(tuft.size).toBeGreaterThanOrEqual(0.75);
			expect(tuft.size).toBeLessThanOrEqual(1.35);
			expect(tuft.tint).toBeGreaterThanOrEqual(0);
			expect(tuft.tint).toBeLessThanOrEqual(1);
		}
	});

	test('the tufts of one clump share its height and lean, and draw toward its middle', () => {
		const wide = { ...field, count: 3000 };
		const tufts = placeTufts(wide, 0, 3000);
		const clumps = new Map<string, typeof tufts>();
		for (const tuft of tufts) {
			const key = `${tuft.leanX},${tuft.leanZ}`;
			clumps.set(key, [...(clumps.get(key) ?? []), tuft]);
		}
		// Clumps stand half a meter apart, so a square of 10 meters holds about four hundred.
		expect(clumps.size).toBeGreaterThan(300);
		expect(clumps.size).toBeLessThan(530);
		// The heights in a clump lie close together, and the clumps differ much more.
		for (const clump of clumps.values()) {
			const grown = clump.map((tuft) => tuft.height);
			expect(Math.max(...grown) / Math.min(...grown)).toBeLessThan(1.55);
		}
		const heights = tufts.map((tuft) => tuft.height);
		expect(Math.min(...heights)).toBeLessThan(0.45);
		expect(Math.max(...heights)).toBeGreaterThan(1.55);
		expect(tufts.every((tuft) => Math.hypot(tuft.leanX, tuft.leanZ) < 0.6)).toBe(true);
		// A clump covers one patch of ground, tighter than its share of the field would be.
		const spread = [...clumps.values()]
			.filter((clump) => clump.length > 4)
			.map((clump) => {
				const mean = (axis: 'x' | 'z') =>
					clump.reduce((sum, tuft) => sum + tuft[axis], 0) / clump.length;
				const [x, z] = [mean('x'), mean('z')];
				return Math.sqrt(
					clump.reduce((sum, tuft) => sum + (tuft.x - x) ** 2 + (tuft.z - z) ** 2, 0) /
						clump.length,
				);
			});
		expect(Math.max(...spread)).toBeLessThan(0.3);
	});

	test('every shape of tuft grows in the same clumps, and a wider spacing makes fewer', () => {
		const of = (options: typeof field & { clump?: number }, shape: number) =>
			new Set(placeTufts({ ...options, count: 2000 }, shape, 2000).map((tuft) => tuft.leanX));
		const [first, second] = [of(field, 0), of(field, 1)];
		const shared = [...first].filter((lean) => second.has(lean)).length;
		expect(shared).toBeGreaterThan(first.size * 0.8);
		expect(of({ ...field, clump: 2 }, 0).size).toBeLessThan(first.size / 3);
	});

	test('a patch ends in a low rim, and its middle grows to full height', () => {
		const tufts = placeTufts({ ...field, count: 6000, mask: (x) => x > 0 }, 0, 6000);
		const mean = (from: number, to: number) => {
			const band = tufts.filter((tuft) => tuft.x >= from && tuft.x < to);
			return band.reduce((sum, tuft) => sum + tuft.height, 0) / band.length;
		};
		expect(mean(0, 0.1)).toBeLessThan(0.85 * mean(1, 4));
	});

	test('a wide clump bares no ground, and an endless one grows no clumps', () => {
		const wide = { ...field, area: { x: 0, z: 0, size: 40 }, count: 16000 };
		const bare = (clump: number) => {
			const grown = placeTufts({ ...wide, clump }, 0, 16000);
			const squares = new Set(grown.map(({ x, z }) => `${Math.floor(x)},${Math.floor(z)}`));
			return 1 - squares.size / 1600;
		};
		for (const clump of [2, 5, 20]) expect(bare(clump)).toBeLessThan(0.01);
		expect(placeTufts({ ...field, clump: Number.POSITIVE_INFINITY }, 0, 100)).toEqual(
			placeTufts({ ...field, clump: 0 }, 0, 100),
		);
	});

	test('asks the mask only for ground inside the area', () => {
		const mask = (x: number, z: number) => {
			expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThanOrEqual(5);
			return true;
		};
		expect(placeTufts({ ...field, count: 4000, mask }, 0, 4000).length).toBe(4000);
	});

	test('a root lies where the blade list holds it, so each way to draw picks the same stems', () => {
		/** A number as the half floats of the blade list's data hold it. */
		const half = (value: number) => {
			const step = 2 ** (Math.floor(Math.log2(Math.abs(value) || 1)) - 10);
			return Math.round(value / step) * step;
		};
		for (const { x, z } of placeTufts({ ...field, area: { x: 300, z: 0, size: 40 } }, 0, 500))
			for (const place of [x, z]) {
				const whole = Math.round(place);
				expect(half(whole) + half(place - whole)).toBe(place);
			}
	});

	test('no root lies near the border of a square that the shader picks its stem by', () => {
		for (const { x, z } of placeTufts({ ...field, area: { x: 300, z: 0, size: 40 } }, 0, 5000))
			for (const place of [x, z]) {
				// The shader rounds eighths of a meter, so a border lies halfway between two eighths.
				const fromBorder = Math.abs(place * 8 - Math.floor(place * 8) - 0.5) / 8;
				expect(fromBorder).toBeGreaterThan(0.0002);
			}
	});

	test('no blade shows its lower end on a slope', () => {
		const slope = 0.55;
		const mesh = tuftMesh(101, 13, 3);
		const blades = bladesOf(mesh);
		let [ends, shown] = [0, 0];
		for (const tuft of placeTufts({ ...field, height: (x) => slope * x }, 0, 400)) {
			const { leanX, leanZ, size } = tuft;
			const up = Math.sqrt(1 - leanX ** 2 - leanZ ** 2);
			const [bendX, bendZ] = [leanX / (1 + up), leanZ / (1 + up)];
			const [c, s] = [Math.cos(tuft.turn), Math.sin(tuft.turn)];
			for (const { first } of blades)
				for (const corner of [first, first + 1]) {
					const at = corner * 3;
					const [px = 0, py = 0, pz = 0] = mesh.positions.subarray(at, at + 3);
					const [x, z] = [(c * px + s * pz) * size, (c * pz - s * px) * size];
					const y = py * size * tuft.height;
					const [across, rise] = [
						x * (1 - leanX * bendX) + leanX * y - leanX * bendZ * z,
						up * y - leanX * x - leanZ * z,
					];
					ends++;
					if (tuft.y + rise > slope * (tuft.x + across)) shown++;
				}
		}
		expect(ends).toBeGreaterThan(0);
		expect(shown / ends).toBeLessThan(0.002);
	});

	test('a mown lawn has no clumps: each tuft stands upright at its own size', () => {
		for (const tuft of placeTufts({ ...field, clump: 0 }, 0, 100))
			expect([tuft.height, tuft.leanX, tuft.leanZ]).toEqual([1, 0, 0]);
	});

	test('steep ground grows no tufts', () => {
		expect(placeTufts({ ...field, height: steep }, 0, 100).length).toBe(0);
	});

	test('the mask keeps grass off the ground that it refuses', () => {
		// The left half of the field is water, which grows no grass.
		const mask = (x: number) => x > 0;
		const tufts = placeTufts({ ...field, mask }, 0, 100);
		expect(tufts.length).toBe(100);
		for (const tuft of tufts) expect(tuft.x).toBeGreaterThan(0);
		expect(placeTufts({ ...field, mask: () => false }, 0, 100)).toEqual([]);
	});
});

describe('the tuft mesh', () => {
	test('a tuft takes the triangles of the blades that it was asked for', () => {
		for (const segments of [1, 2, 3])
			for (const lawn of [false, true]) {
				const mesh = tuftMesh(7, 10, segments, undefined, lawn);
				// A blade of three segments has two quads and a tip triangle.
				expect(mesh.indices.length / 3).toBe(10 * (2 * segments - 1));
				expect(mesh.normals.length).toBe(mesh.positions.length);
				expect(Math.max(...mesh.indices)).toBe(mesh.positions.length / 3 - 1);
				for (const value of mesh.positions) expect(Number.isFinite(value)).toBe(true);
			}
	});

	test('blades keep a natural width, and a tuft holds more short ones than tall', () => {
		for (const [lawn, most] of [
			[false, 0.02],
			[true, 0.012],
		] as const) {
			const mesh = tuftMesh(7, 13, 3, undefined, lawn);
			const blades = bladesOf(mesh);
			for (const { first, tip } of blades)
				for (let at = first; at < tip; at++) {
					const [x = 0, z = 0] = mesh.colors.subarray(at * 3, at * 3 + 2);
					expect(2 * Math.hypot(x - 0.5, z - 0.5)).toBeLessThanOrEqual(most);
				}
			const short = blades.filter(({ first, tip }) => tip - first === 2);
			expect(short.length).toBeGreaterThan(blades.length / 2);
		}
	});

	test('each vertex holds its way from the middle of its blade, which the far tufts widen by', () => {
		const mesh = tuftMesh(7, 1, 3);
		const pair = (list: Float32Array, vertex: number, second: number) =>
			[list[vertex * 3] ?? Number.NaN, list[vertex * 3 + second] ?? Number.NaN] as const;
		const [left, right] = [pair(mesh.positions, 0, 2), pair(mesh.positions, 1, 2)];
		const [toLeft, toRight] = [pair(mesh.colors, 0, 1), pair(mesh.colors, 1, 1)];
		for (const axis of [0, 1] as const) {
			expect(toLeft[axis] - 0.5).toBeCloseTo((left[axis] - right[axis]) / 2, 6);
			expect(toRight[axis] - 0.5).toBeCloseTo((right[axis] - left[axis]) / 2, 6);
		}
		// The tip is one vertex, so it stands on the blade's middle.
		expect(pair(mesh.colors, 6, 1)).toEqual([0.5, 0.5]);
	});

	test('blades start close together under the ground, fan out, and differ in height and width', () => {
		const mesh = tuftMesh(7, 40, 3);
		const vertex = (k: number) => {
			const [x = 0, y = 0, z = 0] = mesh.positions.subarray(k * 3, k * 3 + 3);
			return {
				out: Math.hypot(x, z),
				y,
				x,
				z,
				straw: mesh.uvs1[k * 2] ?? Number.NaN,
			};
		};
		const grown = bladesOf(mesh).map((blade) => {
			const [left, right] = [vertex(blade.first), vertex(blade.first + 1)];
			const tip = vertex(blade.tip);
			return { left, right, tip, wide: Math.hypot(left.x - right.x, left.z - right.z) };
		});
		const spread = (list: number[]) => Math.max(...list) / Math.min(...list);
		for (const { left, right } of grown) {
			expect(Math.max(left.out, right.out)).toBeLessThan(0.1);
			expect(Math.max(left.y, right.y)).toBeLessThan(-0.02);
		}
		expect(Math.max(...grown.map(({ tip }) => tip.out))).toBeGreaterThan(0.12);
		expect(spread(grown.map(({ tip }) => tip.y))).toBeGreaterThan(2.5);
		expect(spread(grown.map(({ wide }) => wide))).toBeGreaterThan(1.8);
		// Each blade holds one measure of straw. A few are dead, and most are green.
		for (const { left, right, tip } of grown)
			expect([left.straw, right.straw]).toEqual([tip.straw, tip.straw]);
		const dead = grown.filter(({ tip }) => tip.straw === 1).length;
		expect(dead).toBeGreaterThan(0);
		expect(dead).toBeLessThan(grown.length / 4);
	});

	test('a lawn stays green, and its mesh says so to the shader', () => {
		const straw = (lawn: boolean) => {
			const mesh = tuftMesh(101, 400, 3, undefined, lawn);
			const [turned, mown] = [0, 1].map((at) =>
				bladesOf(mesh).map(({ tip }) => mesh.uvs1[tip * 2 + at] ?? Number.NaN),
			) as [number[], number[]];
			expect(new Set(mown)).toEqual(new Set([lawn ? 1 : 0]));
			return turned.reduce((sum, value) => sum + value, 0) / turned.length;
		};
		expect(straw(false)).toBeGreaterThan(0.15);
		expect(straw(true)).toBeLessThan(0.05);
	});

	test('each tuft holds one thin seed stem, marked in blue, taller than its blades', () => {
		for (const seed of [101, 102, 103]) {
			const mesh = tuftMesh(seed, 11, 3);
			const tips = bladesOf(mesh).map(({ tip }) => tip * 3);
			const height = (at: number) => mesh.positions[at + 1] ?? 0;
			const stems = tips.filter((at) => mesh.colors[at + 2] === 1);
			expect(stems).toHaveLength(1);
			const rest = tips.filter((at) => mesh.colors[at + 2] === 0).map(height);
			expect(height(stems[0] ?? 0)).toBeGreaterThan(Math.max(...rest));
		}
	});

	test('the shaders keep room for the farthest blade of the tallest tuft', () => {
		const read = (name: string, constant: string) => {
			const source = readFileSync(new URL(name, import.meta.url), 'utf8');
			return Number(new RegExp(`const ${constant}: f32 = ([\\d.]+);`).exec(source)?.[1]);
		};
		const reach = read('./grass.wgsl', 'TUFT_REACH');
		const spread = 1 + 3 * read('./grass.wgsl', 'TUFT_SPREAD');
		const options = { height: flat, area: { x: 0, z: 0, size: 200 }, count: 20000, seed: 3 };
		const tufts = placeTufts(options, 0, 20000);
		const tallest = Math.max(...tufts.map((tuft) => tuft.size * tuft.height));
		const widest = Math.max(...tufts.map((tuft) => tuft.size));
		for (const seed of [101, 102, 103, 104]) {
			const { positions } = tuftMesh(seed, 13, 3);
			for (let at = 0; at < positions.length; at += 3) {
				const [x = 0, y = 0, z = 0] = positions.subarray(at, at + 3);
				expect(Math.hypot(Math.hypot(x, z) * widest * spread, y * tallest)).toBeLessThan(reach);
			}
		}
		const tile = read('./grass-blades.wgsl', 'TILE');
		const radius = read('./grass-blades.wgsl', 'TILE_RADIUS');
		expect(radius).toBeGreaterThanOrEqual((tile / 2) * Math.SQRT2 + reach);
	});

	test('one seed grows the same tuft', () => {
		expect(tuftMesh(7, 3, 3)).toEqual(tuftMesh(7, 3, 3));
		expect(tuftMesh(7, 3, 3)).not.toEqual(tuftMesh(8, 3, 3));
	});
});

describe('the blade shape', () => {
	/** A keeled blade that narrows to a closed tip, as a plant's own blade gives it. */
	const shape: GrassBladeShape = { widthAt: (t) => 0.012 * (1 - t * t), fold: 20 };

	test('a shape gives the blades its width and its keel', () => {
		const shaped = tuftMesh(7, 1, 3, shape);
		// Three vertices across each row, one at the midrib, and one at the tip.
		expect(shaped.positions.length).toBe((3 * 3 + 1) * 3);
		expect(shaped.indices.length).toBe(2 * 2 * 6 + 2 * 3);
		const at = (index: number) => shaped.positions[index] ?? Number.NaN;
		// The collar's two sides span the shape's width at the root.
		const span = Math.hypot(at(0) - at(6), at(1) - at(7), at(2) - at(8));
		expect(span).toBeGreaterThan(0.74 * shape.widthAt(0));
		expect(span).toBeLessThan(1.11 * shape.widthAt(0));
		// The midrib sits between them and below, as the fold makes it.
		expect(at(3)).toBeCloseTo((at(0) + at(6)) / 2, 5);
		expect(at(4)).toBeLessThan(at(1));
		expect(at(4)).toBeLessThan(at(7));
		// The two halves light apart, since the fold turns each one's normal its own way.
		const normal = (index: number) => shaped.normals[index] ?? Number.NaN;
		expect(Math.abs(normal(0) - normal(6))).toBeGreaterThan(0.01);
	});

	test('a shape with no fold keeps the flat two-sided strip', () => {
		const mesh = tuftMesh(7, 1, 3, { ...shape, fold: 0 });
		expect(mesh.positions.length).toBe((3 * 2 + 1) * 3);
		expect(mesh.indices.length).toBe(2 * 6 + 3);
		// The collar still spans the shape's width at the root, and its two sides stand level.
		const at = (index: number) => mesh.positions[index] ?? Number.NaN;
		const span = Math.hypot(at(0) - at(3), at(2) - at(5));
		expect(span).toBeGreaterThan(0.74 * shape.widthAt(0));
		expect(span).toBeLessThan(1.11 * shape.widthAt(0));
		expect(at(1)).toBeCloseTo(at(4), 6);
	});

	test('grass with no shape draws the narrowing strip', () => {
		const mesh = tuftMesh(7, 1, 3);
		expect(mesh.positions.length).toBe((3 * 2 + 1) * 3);
		expect(mesh.indices.length).toBe(2 * 6 + 3);
	});
});

describe('the grass batches', () => {
	/** A batch that keeps its arrays and its active count, as the engine's batch does. */
	function batch(capacity: number) {
		return {
			count: capacity,
			positions: new Float32Array(capacity * 3),
			rotations: new Float32Array(capacity * 4),
			scales: new Float32Array(capacity * 3),
			values: new Float32Array(capacity * 4),
			active: capacity,
			ranges: [] as [number, number][],
			setDrawRange(start: number, end: number) {
				this.ranges.push([start, end]);
			},
			setActiveCount(count: number) {
				this.active = count;
			},
			markDirty() {},
		};
	}

	/** A sketch context that makes batches and a material, with no engine behind it. */
	function context(preset: QualityPreset, lowest = false) {
		const made: ReturnType<typeof batch>[] = [];
		const materials: Record<string, unknown>[] = [];
		const uploads: Record<string, unknown>[] = [];
		const updates: Float32Array[] = [];
		const layers: number[] = [];
		const origins: number[][] = [];
		const paces: number[] = [];
		/** The textures that each call of a material's `setMaps` gave, and the boxes it was given. */
		const maps: unknown[] = [];
		const boxes: number[] = [];
		const ctx = {
			materials: {
				shader: (options: Record<string, unknown>) => {
					materials.push(options);
					return {
						setSwaySpeed: (_flat: number, perScale: number) => paces.push(perScale),
						setUniform: (name: string, value: number | number[]) => {
							if (name === 'windLayer') layers.push(value as number);
							if (name === 'windOrigin') origins.push([...(value as number[])]);
							if (name === 'windBox') boxes.push(value as number);
						},
						setMaps: (given: unknown) => maps.push(given),
					};
				},
			},
			geometry: { fromArrays: (arrays: unknown) => arrays },
			scene: {
				createInstances: (_mesh: unknown, count: number) => {
					const b = batch(count);
					made.push(b);
					return b;
				},
			},
			textures: {
				fromData: (options: Record<string, unknown>) => {
					uploads.push(options);
					return {
						update: (data: Float32Array) => {
							// Keep the numbers as the engine receives them, not the live buffer.
							updates.push(new Float32Array(data));
						},
					};
				},
			},
			quality: { preset, governor: { lowest }, onChange: () => () => {} },
			engine: { capabilities: { tier: 'webgl2' } },
		} as unknown as SketchContext;
		return { ctx, paces, made, materials, uploads, updates, layers, origins, maps, boxes };
	}

	test('a page that starts in the lowest tier draws the blades with the plain builds', async () => {
		const low = context('low', true);
		await createGrass(low.ctx, field);
		expect(low.materials[0]?.diffuseTransmission).toBeUndefined();
		const high = context('high');
		await createGrass(high.ctx, field);
		expect(high.materials[0]?.diffuseTransmission).toBeGreaterThan(0);
	});

	test('the lowest quality tier draws six tenths of the preset share', async () => {
		const low = context('low', true);
		const grass = await createGrass(low.ctx, field);
		const b = low.made[0] as ReturnType<typeof batch>;
		expect(b.active).toBe(21);
		grass.fit('medium');
		expect(b.active).toBe(36);
	});

	test('the High count fills the hill and each preset draws its share', async () => {
		const { ctx, made } = context('high');
		const grass = await createGrass(ctx, field);
		expect(grass.batches.length).toBe(1);
		const b = made[0] as ReturnType<typeof batch>;
		// The capacity also holds Ultra's extra quarter.
		expect(b.count).toBe(125);
		expect(b.active).toBe(100);
		expect(b.positions[1]).toBeCloseTo(1 - 0.02, 5);
		for (let row = 0; row < b.count; row++)
			expect(Number.isFinite(b.positions[row * 3 + 1] as number)).toBe(true);
		// A row's matrix holds its clump: the blades' own length against their width gives its height,
		// and its up direction gives the lean.
		const tuft = placeTufts(field, 0, 125);
		for (let row = 0; row < b.count; row++) {
			const x = b.positions[row * 3] as number;
			const placed = tuft.find((one) => Math.fround(one.x) === x);
			if (!placed) throw new Error('a row stands where no tuft was placed');
			const [wide, tall] = [b.scales[row * 3] as number, b.scales[row * 3 + 1] as number];
			expect(tall / wide).toBeCloseTo(placed.height, 5);
			const [qx, qy, qz, qw] = b.rotations.subarray(row * 4, row * 4 + 4) as unknown as number[];
			if (qx === undefined || qy === undefined || qz === undefined || qw === undefined)
				throw new Error('a row has no rotation');
			expect(2 * (qx * qy - qw * qz)).toBeCloseTo(placed.leanX, 5);
			expect(2 * (qy * qz + qw * qx)).toBeCloseTo(placed.leanZ, 5);
		}
		grass.fit('low');
		expect(b.active).toBe(35);
		grass.fit('medium');
		expect(b.active).toBe(60);
		grass.fit('ultra');
		expect(b.active).toBe(125);
	});
	test('the grass reads the field it is given, and takes its newest layer', async () => {
		const { ctx, materials, uploads, layers, origins } = context('high');
		const air = {
			base: [2, 0.5, 0.3, 7],
			gust: [1, 10, 0.4, 8],
			swirl: [0.5, 20, 0.1, 0],
			sent: [0, 0, 0, -1e9],
			surge: [6, 13, 4.5, 1.2],
		};
		const wind = {
			texture: { layer: 3 },
			origin: [436, -364],
			size: 128,
			air,
			pace: () => {},
		} as unknown as WindField;
		const grass = await createGrass(ctx, { ...field, wind });
		const options = materials[0] as {
			uniforms: { windStrength: number; windBox: number; windOrigin: number[] };
			textures: { wind: unknown };
		};
		expect(options.uniforms.windStrength).toBe(1);
		expect(options.uniforms.windBox).toBe(128);
		expect(options.uniforms.windOrigin).toEqual([436, -364]);
		expect(options.textures.wind).toBe(wind.texture);
		// The air's five vectors, the sent gust and the long gusts among them, travel as the reading
		// texture the shader samples. The texture holds them as 16-bit floats, so the test rounds the
		// expected values the same way.
		const reading = uploads.find((upload) => upload.width === 5);
		const data = (reading?.data ?? new Float32Array()) as Float32Array;
		expect([...data]).toEqual([
			...new Float32Array([...air.base, ...air.gust, ...air.swirl, ...air.sent, ...air.surge]),
		]);
		grass.setWindLayer(wind);
		expect(layers).toEqual([3]);
		// The box moves with the field's camera, which need not be the one that draws.
		wind.origin[0] = 440;
		grass.setWindLayer(wind);
		expect(origins.at(-1)).toEqual([440, -364]);
	});
	test('the blades take the field’s new texture and box when a preset change makes the grid again', async () => {
		const { ctx, maps, boxes, layers, materials } = context('high');
		const wind = {
			texture: { layer: 1 },
			origin: [0, 0],
			size: 128,
			air: { base: [], gust: [], swirl: [], sent: [], surge: [] },
			pace: () => {},
		};
		const moving = wind as unknown as WindField;
		const grass = await createGrass(ctx, { ...field, shapes: 2, wind: moving });
		expect(materials).toHaveLength(2);
		grass.setWindLayer(moving);
		// The same grid gives no texture again.
		expect(maps).toEqual([]);
		const medium = { layer: 2 };
		wind.texture = medium;
		grass.setWindLayer(moving);
		grass.setWindLayer(moving);
		// Each shape draws with a material of its own.
		expect(maps).toEqual([{ wind: medium }, { wind: medium }]);
		expect(boxes).toEqual([128, 128]);
		expect(layers.at(-1)).toBe(2);
		// The Low preset keeps no grid, so the blades read the steady field alone.
		const none = { layer: 0 };
		wind.texture = none;
		wind.size = 0;
		grass.setWindLayer(moving);
		expect(maps.slice(2)).toEqual([{ wind: none }, { wind: none }]);
		expect(boxes.slice(2)).toEqual([0, 0]);
		// The way back gives the box again.
		wind.texture = medium;
		wind.size = 128;
		grass.setWindLayer(moving);
		expect(maps).toHaveLength(6);
		expect(boxes.slice(4)).toEqual([128, 128]);
	});
	test('grass that is made while the grid changes reads the grid that lives', async () => {
		/** The textures and boxes that each draw's material had, from its first on. */
		const made: { maps: unknown[]; boxes: unknown[] }[] = [];
		const arrivals: (() => void)[] = [];
		const { ctx } = context('high');
		Object.assign(ctx, {
			engine: { capabilities: { tier: 'webgpu' } },
			render: { addPass: () => ({}), setPassUniforms() {} },
		});
		Object.assign(ctx.scene, {
			// As the engine does, the material takes its options once the draw's code has arrived.
			addComputeInstances: async (_description: unknown, options: Record<string, unknown>) => {
				await new Promise<void>((resolve) => arrivals.push(resolve));
				const { textures, uniforms } = { ...options } as {
					textures: { wind: unknown };
					uniforms: { windBox: unknown };
				};
				const reader = { maps: [textures.wind], boxes: [uniforms.windBox] };
				made.push(reader);
				return {
					counts: {},
					instances: {},
					materialIndex: 1,
					material: {
						setMaps: ({ wind }: { wind: unknown }) => reader.maps.push(wind),
						setUniform: (name: string, value: unknown) => {
							if (name === 'windBox') reader.boxes.push(value);
						},
						setSwaySpeed() {},
					},
					object: { setCastShadows() {}, setReceiveShadows() {} },
				};
			},
		});
		const [high, none, medium] = [{ layer: 1 }, { layer: 0 }, { layer: 2 }];
		const wind = {
			texture: high,
			origin: [0, 0],
			size: 128,
			air: { base: [], gust: [], swirl: [], sent: [], surge: [] },
			pace: () => {},
		};
		const moving = wind as unknown as WindField;
		const growing = createGrass(ctx, { ...field, shapes: 2, wind: moving });
		const arrive = async () => {
			while (arrivals.length === 0) await Promise.resolve();
			arrivals.shift()?.();
		};
		// The first grid is gone before the first material comes, so no material may ask for it.
		wind.texture = none;
		wind.size = 0;
		await arrive();
		while (made.length === 0) await Promise.resolve();
		wind.texture = medium;
		wind.size = 128;
		await arrive();
		const grass = await growing;
		for (let frame = 0; frame < 3; frame++) grass.setWindLayer(moving);
		expect(made).toEqual([
			{ maps: [none, medium], boxes: [0, 128] },
			{ maps: [medium], boxes: [128] },
		]);
	});
	test('grass that no wind moves keeps its own texture', async () => {
		const { ctx, maps, boxes } = context('high');
		const grass = await createGrass(ctx, field);
		grass.setWindLayer({
			texture: { layer: 1 },
			origin: [0, 0],
			size: 128,
		} as unknown as WindField);
		expect(maps).toEqual([]);
		expect(boxes).toEqual([]);
	});
	test('the steady settings follow a base wind that a page changes', async () => {
		const { ctx, updates } = context('high');
		const air = {
			base: [2, 0.5, 0.3, 7],
			gust: [1, 10, 0.4, 8],
			swirl: [0.5, 20, 0.1, 0],
			sent: [0, 0, 0, -1e9],
			surge: [6, 13, 4.5, 1.2],
		};
		const wind = {
			texture: { layer: 0 },
			origin: [0, 0],
			size: 128,
			air,
			pace: () => {},
		} as unknown as WindField;
		const grass = await createGrass(ctx, { ...field, wind });
		grass.setWindLayer(wind);
		const settled = updates.length;
		// A page's strength slider raises the base wind, as the demo's does.
		air.base[0] = 9;
		air.base[1] = 1.2;
		grass.setWindLayer(wind);
		expect(updates.length).toBe(settled + 1);
		const held = updates.at(-1) as Float32Array;
		expect(held[0]).toBe(9);
		// The texture holds the numbers as 32-bit floats, so the test rounds the expected value.
		expect(held[1]).toBe(Math.fround(1.2));
		// A frame that changes nothing writes nothing.
		grass.setWindLayer(wind);
		expect(updates.length).toBe(settled + 1);
		// Turning the long gusts on reaches the blades too, in the settings' fifth texel.
		air.surge[0] = 9;
		grass.setWindLayer(wind);
		expect(updates.length).toBe(settled + 2);
		expect((updates.at(-1) as Float32Array)[16]).toBe(9);
	});
	test('keeps the time of a sent gust exact in the half-float texture that the blades read', async () => {
		const { ctx, updates } = context('high');
		const air = {
			base: [2, 0.5, 0.3, 7],
			gust: [1, 10, 0.4, 8],
			swirl: [0.5, 20, 0.1, 0],
			sent: [0, 0, 0, -1e9],
			surge: [6, 13, 4.5, 1.2],
		};
		const wind = {
			texture: { layer: 0 },
			origin: [0, 0],
			size: 128,
			air,
			pace: () => {},
		} as unknown as WindField;
		const grass = await createGrass(ctx, { ...field, wind });
		// A gust sent after an hour, when a half float alone would hold the time to 2 seconds.
		air.sent = [10.5, -3.25, 6, 3601.37];
		grass.setWindLayer(wind);
		const held = updates.at(-1) as Float32Array;
		const half = (value: number) => {
			const step = 2 ** (Math.floor(Math.log2(Math.abs(value))) - 10);
			return Math.round(value / step) * step;
		};
		expect(half(held[15] as number) + half(held[11] as number)).toBeCloseTo(3601.37, 2);
		expect([...held.slice(12, 15)]).toEqual([10.5, -3.25, 6]);
		// The blades' shader adds the two parts again.
		expect(readFileSync(new URL('./grass.wgsl', import.meta.url), 'utf8')).toContain(
			'textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w)',
		);
	});
	test('the grass tells the engine how fast its tips may move, and stands still without wind', async () => {
		const calm = context('high');
		await createGrass(calm.ctx, field);
		expect(calm.paces).toEqual([0]);
		const { ctx, paces } = context('high');
		let gust = [2, 1];
		const wind = {
			texture: { layer: 0 },
			origin: [0, 0],
			size: 128,
			air: { base: [], gust: [], swirl: [], sent: [], surge: [] },
			pace: (_spring: number, _damping: number, out: number[]) => {
				out.splice(0, 2, ...gust);
			},
		} as unknown as WindField;
		const grass = await createGrass(ctx, { ...field, sway: 0.1, wind });
		expect(paces[0]).toBeCloseTo(0.1 * 1.16);
		grass.setWindLayer(wind);
		expect(paces.at(-1)).toBeCloseTo(0.1 * 1.16);
		gust = [10, 8];
		grass.setWindLayer(wind);
		expect(paces.at(-1)).toBeCloseTo(0.8 * 1.8);
	});
	test('the grass that names no field binds the slots and stands still', async () => {
		const { ctx, materials, uploads } = context('high');
		await createGrass(ctx, field);
		const options = materials[0] as {
			uniforms: { windStrength: number; windBox: number };
			textures: Record<string, unknown>;
		};
		expect(options.uniforms.windStrength).toBe(0);
		// Wild grass raises some seed stems, and its blades fold.
		expect(options.uniforms).toMatchObject({ stems: 0.35, fold: 0.45, keel: 0 });
		expect(options.uniforms.windBox).toBe(0);
		// A tiny still texture for the field and its settings, so both GPU paths bind the same
		// shapes whether or not a page gives a field.
		expect(uploads.map((upload) => upload.width)).toEqual([1, 1]);
		expect(Object.keys(options.textures).sort()).toEqual(['airSettings', 'wind']);
	});
	test('the limits reach the shader, and a batch skips the rows past them', async () => {
		const limited = async (options: Partial<Parameters<typeof createGrass>[1]>) => {
			const { ctx, made, materials } = context('high');
			await createGrass(ctx, { ...field, ...options });
			const { drawDistance, shadowDistance } = (
				materials[0] as { uniforms: Record<string, number> }
			).uniforms;
			return { limits: [drawDistance, shadowDistance], ranges: made[0]?.ranges };
		};
		expect(await limited({})).toEqual({ limits: [0, 0], ranges: [] });
		// The batch's range ends past the limit, where the shader has shrunk every tuft away.
		const near = await limited({ drawDistance: 100, shadowDistance: 30 });
		expect(near.limits).toEqual([100, 30]);
		expect(near.ranges?.length).toBe(1);
		expect(near.ranges?.[0]?.[0]).toBe(0);
		expect((near.ranges?.[0]?.[1] ?? 0) * 0.92).toBeGreaterThan(100);
		// No limit is a limit of 0 in the shader.
		const none = { drawDistance: Number.POSITIVE_INFINITY, shadowDistance: -1 };
		expect(await limited(none)).toEqual({ limits: [0, 0], ranges: [] });
	});
	test('a batch leaves the shadow maps while the camera is past the shadow limit', async () => {
		const place = [0, 2, 0];
		const camera = {
			getParent: () => null,
			getPosition: (out: number[]) => out.splice(0, 3, ...place),
			getRotation: (out: number[]) => out.splice(0, 4, 0, 0, 0, 1),
			getWorldMatrix: (out: Float64Array) => out.fill(0),
		} as unknown as NonNullable<Parameters<typeof createGrass>[1]['camera']>;
		const switched = async (options: Partial<Parameters<typeof createGrass>[1]>) => {
			const { ctx, made } = context('high');
			const grass = await createGrass(ctx, { ...field, camera, ...options });
			const casts: boolean[] = [];
			Object.assign(made[0] as object, { setCastShadows: (on: boolean) => casts.push(on) });
			for (const x of [0, 900, 901, 0]) {
				place[0] = x;
				grass.setWindLayer({ texture: { layer: 0 }, origin: [0, 0] } as unknown as WindField);
			}
			return casts;
		};
		expect(await switched({ shadowDistance: 30 })).toEqual([false, true]);
		expect(await switched({})).toEqual([]);
	});
	test('the blades let light through by default, and a share of 0 takes the plain material', async () => {
		const sharesOf = async (options: Partial<Parameters<typeof createGrass>[1]>) => {
			const { ctx, materials } = context('high');
			await createGrass(ctx, { ...field, ...options });
			const { diffuseTransmission, uniforms } = materials[0] as {
				diffuseTransmission?: number;
				uniforms: { translucency: number };
			};
			return [diffuseTransmission, uniforms.translucency];
		};
		expect(await sharesOf({})).toEqual([0.8, 0.8]);
		expect(await sharesOf({ translucency: 0.35 })).toEqual([0.35, 0.35]);
		expect(await sharesOf({ translucency: 2 })).toEqual([1, 1]);
		// The option picks the engine's light-through builds by its presence, so none must reach it.
		for (const none of [0, -2, Number.NaN])
			expect(await sharesOf({ translucency: none })).toEqual([undefined, 0]);
	});
	test('a mown lawn raises no stem, and a flat blade shows no fold', async () => {
		const uniformsOf = async (options: Partial<Parameters<typeof createGrass>[1]>) => {
			const { ctx, materials } = context('high');
			await createGrass(ctx, { ...field, ...options });
			return (materials[0] as { uniforms: Record<string, number> }).uniforms;
		};
		expect((await uniformsOf({ clump: 0 })).stems).toBe(0);
		const widthAt = () => 0.01;
		const flat = await uniformsOf({ blade: { widthAt, fold: 0 } });
		expect([flat.fold, flat.keel]).toEqual([0, 0]);
		// The mesh's normals hold a real keel already, so the shader only sharpens it.
		const keeled = await uniformsOf({ blade: { widthAt, fold: 45 } });
		expect(keeled.fold).toBeCloseTo(1, 6);
		expect(keeled.keel).toBeCloseTo(1, 6);
	});

	test('WebGPU builds the blade list in a compute pass, which the shadows read', async () => {
		const passes: Record<string, unknown>[] = [];
		const uniformCalls: number[][] = [];
		const uploads: Record<string, unknown>[] = [];
		const made: {
			capacity: number;
			options: Record<string, unknown>;
			description: { ready?: () => boolean };
		}[] = [];
		const cast: boolean[] = [];
		const place = [1, 2, 3];
		let ran = [...new Array<number>(15).fill(0), 1];
		let boat: object | null = null;
		let destroyed = false;
		const camera = {
			fov: 90,
			near: 0.5,
			far: 300,
			lensShift: [0.25, -0.5],
			getParent: () => boat,
			getPosition: (out: number[]) => out.splice(0, 3, ...place),
			getRotation: (out: number[]) => out.splice(0, 4, 0, 0, 0, 1),
			// As the engine does, the world matrix holds the frame that last ran, and all zeros before
			// the first.
			getWorldMatrix(out: Float64Array) {
				if (destroyed) throw new EngineError('E1101', 'the camera was destroyed');
				out.set(ran);
			},
		};
		const ctx = {
			engine: {
				capabilities: { tier: 'webgpu' },
				viewport: { width: 960, height: 540 },
			},
			materials: {},
			geometry: {},
			scene: {
				addComputeInstances: async (
					description: { ready?: () => boolean },
					options: Record<string, unknown>,
				) => {
					made.push({ capacity: options.capacity as number, options, description });
					return {
						counts: { buffer: 1, bytes: 4 },
						instances: { buffer: 2, bytes: (options.capacity as number) * 64 },
						materialIndex: 7,
						material: { setUniform: () => undefined, setSwaySpeed: () => undefined },
						object: {
							setCastShadows: (on: boolean) => cast.push(on),
							setReceiveShadows: () => undefined,
						},
					};
				},
			},
			render: {
				addPass: (options: Record<string, unknown>) => {
					passes.push(options);
					return {};
				},
				setPassUniforms: (_pass: unknown, values: number[]) => uniformCalls.push(values),
			},
			textures: {
				fromData: (options: Record<string, unknown>) => {
					uploads.push(options);
					return { update: () => undefined };
				},
			},
			quality: { preset: 'high', onChange: () => () => {} },
		} as unknown as SketchContext;
		const grass = await createGrass(ctx, {
			...field,
			camera,
			drawDistance: 120,
			shadowDistance: 40,
		} as unknown as Parameters<typeof createGrass>[1]);
		expect(grass.batches).toEqual([]);
		expect(grass.draws.length).toBe(1);
		expect(made[0]?.capacity).toBe(125);
		// The draw's count starts empty: the pass writes it each frame.
		expect(made[0]?.options.count).toBe(0);
		expect(cast).toEqual([true]);
		// The material thins the far tufts and widens their blades, as the pass does.
		if (!made[0]) throw new Error('the blade list made no draw');
		expect((made[0].options.uniforms as Record<string, number>).cull).toBe(1);
		// The pass's values hold the camera's place, its right, up and forward with its lens, then
		// the tufts that the preset draws, the material that the rows read, the data texture's width
		// and the far plane. The camera looks down its own -z, at the origin turned.
		// The engine's question before each frame brings them, so a page with no wind makes no call.
		const values = passes[0]?.values as number[];
		expect(made[0].description.ready?.()).toBe(true);
		expect(values.slice(0, 4)).toEqual([1, 2, 3, 1]);
		expect(values.slice(4, 7)).toEqual([1, 0, 0]);
		expect(values[7]).toBeCloseTo(1, 12);
		expect(values.slice(8, 12)).toEqual([0, 1, 0, 960 / 540]);
		expect(values.slice(12, 15).map((value) => value || 0)).toEqual([0, 0, -1]);
		expect(values[15]).toBe(0.5);
		expect(values.slice(16, 19)).toEqual([100, 7, 2048]);
		expect(values[19]).toBe(300);
		// Past the shadow limit of every tuft the shadow maps lose the whole draw, and they get it
		// back as the camera comes near. A frame that changes neither sets nothing.
		for (const x of [900, 901, 1, 2]) {
			place[0] = x;
			made[0].description.ready?.();
		}
		expect(cast).toEqual([true, false, true]);
		place[0] = 9;
		const sent = uniformCalls.length;
		expect(made[0].description.ready?.()).toBe(true);
		expect(uniformCalls.length).toBe(sent + 1);
		expect(values.slice(0, 4)).toEqual([9, 2, 3, 1]);
		// A camera on a boat has a place that is relative to it, so the world matrix gives its view.
		boat = {};
		ran = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 50, 6, 70, 1];
		expect(made[0].description.ready?.()).toBe(true);
		expect(values.slice(0, 7)).toEqual([50, 6, 70, 1, 0, 0, -1]);
		boat = null;
		expect(made[0].description.ready?.()).toBe(true);
		// A camera that the page destroyed leaves the last view in place, with one warning.
		destroyed = true;
		const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
		for (let frame = 0; frame < 2; frame++) expect(made[0].description.ready?.()).toBe(true);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
		expect(uniformCalls.length).toBe(sent + 3);
		expect(values.slice(0, 4)).toEqual([9, 2, 3, 1]);
		// Then the middle of the shifted view, across and up per unit along it.
		expect(values[20]).toBeCloseTo((2 * 0.25 * 960) / 540, 12);
		expect(values[21]).toBeCloseTo(-1, 12);
		// Last the distance limit, which the pass and the draw's shader share.
		expect(values[22]).toBe(120);
		// The tuft data holds three texels for each tuft: its place and turn, the rest of its place
		// and its size, and its clump.
		const data = uploads.find((upload) => upload.width === 2048);
		if (!data) throw new Error('the blade list wrote no tuft texture');
		expect(data.height).toBe(Math.ceil((125 * 3) / 2048));
		const texels = data.data as Float32Array;
		const first = placeTufts(field, 0, 125).find(
			(tuft) => Math.fround(tuft.size) === texels[7] && Math.fround(tuft.turn) === texels[3],
		);
		if (!first) throw new Error('the first texels hold no placed tuft');
		expect([...texels.subarray(8, 11)]).toEqual(
			[first.height, first.leanX, first.leanZ].map(Math.fround),
		);
		grass.fit('low');
		expect(uniformCalls.at(-1)?.[16]).toBe(35);
	});
});

describe('the memory of grass that goes', () => {
	/** A sketch context that counts what it holds, and refuses what the engine refuses to free. */
	function counted(tier: 'webgl2' | 'webgpu') {
		const live = new Set<object>();
		const keep = <T extends object>(part: T, users: () => boolean = () => false) => {
			const kept = {
				...part,
				destroy() {
					if (!live.has(kept)) throw new Error('a part was freed twice');
					if (users()) throw new Error('a part was freed while the scene uses it');
					live.delete(kept);
				},
			};
			live.add(kept);
			return kept;
		};
		const usedBy = new Map<object, object[]>();
		const inUse = (part: () => object) => () =>
			[...usedBy].some(([user, parts]) => live.has(user) && parts.includes(part()));
		const part = <T extends object>(values: T) => {
			const kept: T & { destroy(): void } = keep(
				values,
				inUse(() => kept),
			);
			return kept;
		};
		const shader = () => part({ setUniform() {}, setSwaySpeed() {} });
		const ctx = {
			engine: { capabilities: { tier }, viewport: { width: 960, height: 540 } },
			quality: { preset: 'high' },
			materials: { shader },
			geometry: { fromArrays: () => part({}) },
			textures: { fromData: () => part({ update() {} }) },
			scene: {
				createInstances: (mesh: object, count: number, { material }: { material: object }) => {
					const batch = part({
						positions: new Float32Array(count * 3),
						rotations: new Float32Array(count * 4),
						scales: new Float32Array(count * 3),
						setActiveCount() {},
						markDirty() {},
					});
					usedBy.set(batch, [mesh, material]);
					return batch;
				},
				addComputeInstances: async () => {
					const [counts, instances] = [{}, {}];
					const draw = part({
						counts,
						instances,
						materialIndex: 1,
						material: { setUniform() {}, setSwaySpeed() {} },
						object: { setCastShadows() {}, setReceiveShadows() {} },
					});
					buffers.set(counts, draw);
					buffers.set(instances, draw);
					return draw;
				},
			},
			render: {
				addPass: ({ buffers: read, textures }: { buffers: object[]; textures: object[] }) => {
					const pass = part({});
					usedBy.set(pass, [...textures, ...read.map((buffer) => buffers.get(buffer) ?? buffer)]);
					return pass;
				},
				removePass: (pass: { destroy(): void }) => pass.destroy(),
				setPassUniforms() {},
			},
		};
		/** The draw that each buffer belongs to. */
		const buffers = new Map<object, object>();
		return { ctx: ctx as unknown as SketchContext, live };
	}

	const still = [0, 0, 0, 0];
	const wind = {
		texture: { layer: 0 },
		size: 64,
		air: { base: still, gust: still, swirl: still, sent: still, surge: still },
		pace: (_spring: number, _damping: number, out: number[]) => {
			out[0] = 0;
			out[1] = 0;
		},
	} as unknown as WindField;

	for (const tier of ['webgl2', 'webgpu'] as const)
		test(`on ${tier}, grass that is made and removed again leaves nothing behind`, async () => {
			const { ctx, live } = counted(tier);
			for (let round = 0; round < 3; round++) {
				const grass = await createGrass(ctx, { ...field, shapes: 2, wind });
				expect(live.size).toBeGreaterThan(4);
				grass.destroy();
				expect(live.size).toBe(0);
			}
		});

	for (const tier of ['webgl2', 'webgpu'] as const)
		test(`on ${tier}, grass whose wind goes while it is made leaves nothing behind`, async () => {
			const { ctx, live } = counted(tier);
			// The engine refuses the removed texture when it makes the third shape's material.
			const { shader } = ctx.materials;
			const { addComputeInstances } = ctx.scene;
			let made = 0;
			const refuse = () => {
				if (++made === 3) throw new Error('E1101: the texture was destroyed');
			};
			Object.assign(ctx.materials, {
				shader: (options: never) => {
					refuse();
					return shader(options);
				},
			});
			Object.assign(ctx.scene, {
				addComputeInstances: async (description: never, options: never) => {
					refuse();
					return addComputeInstances(description, options);
				},
			});
			await expect(createGrass(ctx, { ...field, shapes: 4, wind })).rejects.toThrow('E1101');
			expect(made).toBe(3);
			expect(live.size).toBe(0);
		});

	test('grass whose pass has no place frees the draw that waits for it', async () => {
		const { ctx, live } = counted('webgpu');
		Object.assign(ctx.render, {
			addPass: () => {
				throw new Error('E1501: no view is free');
			},
		});
		await expect(createGrass(ctx, { ...field, wind })).rejects.toThrow('E1501');
		expect(live.size).toBe(0);
	});

	test('a call on grass that was destroyed names the grass', async () => {
		const { ctx } = counted('webgpu');
		const grass = await createGrass(ctx, { ...field, wind });
		grass.destroy();
		const calls = {
			fit: () => grass.fit('low'),
			setSwayDistance: () => grass.setSwayDistance(10),
			setWindLayer: () => grass.setWindLayer(wind),
			destroy: () => grass.destroy(),
		};
		for (const [name, call] of Object.entries(calls))
			expect(call).toThrow(`E1101: grass.${name}() was called on grass that was destroyed.`);
	});

	test('the textures of still air stay for the other grass that no wind moves', async () => {
		const { ctx, live } = counted('webgl2');
		const [first, second] = [await createGrass(ctx, field), await createGrass(ctx, field)];
		first.destroy();
		second.destroy();
		expect(live.size).toBe(2);
	});
});

describe('the size of a tuft in the picture', () => {
	test('counts the rows that the levels of detail count, not those of a smaller drawn picture', () => {
		const source = readFileSync(new URL('./grass.wgsl', import.meta.url), 'utf8');
		// The target's last number is one over the rows that the levels of detail pick by.
		expect(source).toContain('0.5 / engine_frame.camera_target.w');
		expect(source).not.toMatch(/camera_target\.[xy]/);
		// The compute pass that lists the tufts takes the same rows.
		const blades = readFileSync(new URL('./grass-blades.wgsl', import.meta.url), 'utf8');
		expect(blades).toContain('block.clock.w * 0.5 / lens.x');
		expect(blades).not.toContain('block.size');
	});
});

describe('the wind blocks of the grass shader', () => {
	test("hold the wind add-on's own copy of the field, and one tuft share in both shaders", () => {
		// The sampling function reads the material's own texture, so the grass holds a copy. The wind
		// add-on's own test holds its readers' copies to its canonical file, and this one holds the
		// grass's copy to it as well.
		const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
		const block = (source: string, name: string) => {
			const from = `// <${name}>`;
			const to = `// </${name}>`;
			return source.slice(source.indexOf(from), source.indexOf(to));
		};
		const grass = block(read('./grass.wgsl'), 'wind-sample');
		expect(grass.length).toBeGreaterThan(0);
		expect(grass).toBe(block(read('../../wind/shaders/field.wgsl'), 'wind-sample'));
		// The box stands where the field says, and not about the camera that draws.
		expect(read('./grass.wgsl')).toContain('material.windOrigin,');
		// The blade list and the draw both thin the far tufts by the same hash and share, so a
		// change to one copy must reach the other.
		// The draw reads how well a clump grows from the heights that the placement gives.
		const heights = [...read('./grass.wgsl').matchAll(/const CLUMP_\w+: f32 = ([\d.]+);/g)];
		expect(heights.map((match) => Number(match[1]))).toEqual([...CLUMP_HEIGHT]);
		const density = block(read('./grass.wgsl'), 'tuft-density');
		expect(density.length).toBeGreaterThan(0);
		expect(block(read('./grass-blades.wgsl'), 'tuft-density')).toBe(density);
	});
});
