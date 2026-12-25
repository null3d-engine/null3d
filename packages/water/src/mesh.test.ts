// The surface's mesh: a strip that follows a river's middle line, and a grid over a lake's bounds
// with the cells outside its shore left out. The current rides in the second texture coordinate, so
// the surface shader drifts its ripples and its foam the way the water runs there.
import { describe, expect, it } from 'bun:test';
import { type FallSheet, fallSheet } from './fall';
import { lipOut, type WaterLip } from './lip';
import { bodyMesh } from './mesh';
import { type RiverShape, type WaterShape, waterBody } from './shape';

/** One mesh's arrays, as the builder writes them. */
type Arrays = {
	positions: Float32Array;
	uvs: Float32Array;
	uvs1: Float32Array;
	colors?: Float32Array;
	indices: Uint32Array;
};

/** The normal of one triangle of a mesh, from its three corners. */
function normalOf(mesh: Arrays, triangle: number): [number, number, number] {
	const at = (corner: number) => (mesh.indices[triangle * 3 + corner] as number) * 3;
	const [a, b, c] = [at(0), at(1), at(2)] as [number, number, number];
	const ux = (mesh.positions[b] as number) - (mesh.positions[a] as number);
	const uy = (mesh.positions[b + 1] as number) - (mesh.positions[a + 1] as number);
	const uz = (mesh.positions[b + 2] as number) - (mesh.positions[a + 2] as number);
	const vx = (mesh.positions[c] as number) - (mesh.positions[a] as number);
	const vy = (mesh.positions[c + 1] as number) - (mesh.positions[a + 1] as number);
	const vz = (mesh.positions[c + 2] as number) - (mesh.positions[a + 2] as number);
	return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** A shape's surface mesh, as the add-on builds it. */
function meshOf(shape: WaterShape, level = 0, detail = {}, bed = false): Arrays {
	const body = waterBody(shape);
	const mesh = bodyMesh(shape, body, level, detail, 0, bed);
	return {
		positions: mesh.positions as Float32Array,
		uvs: mesh.uvs as Float32Array,
		uvs1: mesh.uvs1 as Float32Array,
		...(mesh.colors && { colors: mesh.colors as Float32Array }),
		indices: mesh.indices as Uint32Array,
	};
}

describe('a river’s mesh', () => {
	/** A straight river 20 m long, 4 m wide. */
	const shape: RiverShape = {
		kind: 'river',
		middle: [
			[-10, 0],
			[10, 0],
		],
		halfWidth: 2,
		speed: 0.6,
	};

	it('follows the middle line at the water’s height', () => {
		const { positions } = meshOf(shape, 1, { step: 2 });
		for (let i = 0; i < positions.length; i += 3) {
			expect(positions[i + 1]).toBe(1);
			expect(positions[i] as number).toBeGreaterThanOrEqual(-10.1);
			expect(positions[i] as number).toBeLessThanOrEqual(10.1);
			expect(Math.abs(positions[i + 2] as number)).toBeLessThanOrEqual(2 * 1.36 + 1e-4);
		}
	});

	it('carries the current in its texture coordinates', () => {
		const { uvs, uvs1 } = meshOf(shape);
		for (let i = 0; i < uvs.length; i += 2) expect(uvs[i]).toBeCloseTo(0.6, 6);
		for (let i = 0; i < uvs1.length; i += 2) {
			// The current runs toward +x, which the shader reads back as a direction.
			expect(uvs1[i]).toBeCloseTo(1, 6);
			expect(uvs1[i + 1]).toBeCloseTo(0.5, 6);
		}
	});

	it('faces up along its whole length', () => {
		const mesh = meshOf(shape);
		const triangles = mesh.indices.length / 3;
		for (let t = 0; t < triangles; t++) {
			const [x, y, z] = normalOf(mesh, t);
			expect(y).toBeGreaterThan(0);
			expect(Math.abs(x) + Math.abs(z)).toBeCloseTo(0, 6);
		}
	});

	/** The triangles of a mesh that face down or have no area. */
	const down = (mesh: Arrays): number => {
		let count = 0;
		for (let k = 0; k < mesh.indices.length / 3; k++) if (normalOf(mesh, k)[1] <= 0) count++;
		return count;
	};

	/** True where a triangle of a mesh covers a point of the ground. */
	const covers = (mesh: Arrays, x: number, z: number): boolean => {
		const side = (k: number, from: number, to: number): number => {
			const a = (mesh.indices[k + from] as number) * 3;
			const b = (mesh.indices[k + to] as number) * 3;
			const [ax, az] = [mesh.positions[a] as number, mesh.positions[a + 2] as number];
			const [bx, bz] = [mesh.positions[b] as number, mesh.positions[b + 2] as number];
			return (bx - ax) * (z - az) - (bz - az) * (x - ax);
		};
		for (let k = 0; k < mesh.indices.length; k += 3) {
			const sides = [side(k, 0, 1), side(k, 1, 2), side(k, 2, 0)];
			if (sides.every((s) => s <= 1e-4) || sides.every((s) => s >= -1e-4)) return true;
		}
		return false;
	};

	/** A river of straight legs and round turns, as points on its middle line. */
	const course = (parts: readonly (readonly [length: number, turn: number])[], step: number) => {
		const points: [number, number][] = [[0, 0]];
		let [x, z, heading] = [0, 0, 0];
		for (const [length, turn] of parts) {
			const count = Math.ceil(length / step);
			for (let k = 0; k < count; k++) {
				heading += turn / count / 2;
				x += (Math.cos(heading) * length) / count;
				z += (Math.sin(heading) * length) / count;
				heading += turn / count / 2;
				points.push([x, z]);
			}
		}
		return points;
	};

	// As many rows as a showcase stream takes on each quality preset, from Low to Ultra.
	it.each([160, 240, 300, 360])('never folds in a tight bend at its end, with %i rows', (rows) => {
		// A stream 7 m wide whose last two meters turn by 38 degrees.
		const turned = Array.from({ length: rows + 1 }, (_, k) => {
			const x = (40 * k) / rows;
			const past = Math.max(x - 38, 0);
			return [x, 0.2 * past * past] as const;
		});
		const river = { kind: 'river', middle: turned, halfWidth: 3.5, depth: 1 } as const;
		const mesh = meshOf(river, 0, { step: 1e9, reach: 1 });
		expect(down(mesh)).toBe(0);
		// The end stays square across the stream, where a fall takes the water over.
		const first = mesh.positions.length / 3 - 17;
		const [ax, az] = [mesh.positions[first * 3], mesh.positions[first * 3 + 2]] as [number, number];
		const [bx, bz] = [mesh.positions.at(-3), mesh.positions.at(-1)] as [number, number];
		const [[px, pz], [lx, lz]] = turned.slice(-2) as [
			readonly [number, number],
			readonly [number, number],
		];
		expect((bx - ax) * (lx - px) + (bz - az) * (lz - pz)).toBeCloseTo(0, 4);
	});

	const meander = Array.from({ length: 101 }, (_, k): [number, number] => [
		k * 0.8,
		3 * Math.sin((k * 0.8 * 2 * Math.PI) / 10.5),
	]);
	it.each([
		[
			'a hairpin',
			course(
				[
					[20, 0],
					[2 * Math.PI, Math.PI],
					[20, 0],
				],
				0.5,
			),
		],
		['a tight meander', meander],
		[
			'a corner of three points',
			[
				[-20, 0],
				[0, 0],
				[0, 20],
			] as [number, number][],
		],
	])('never folds in %s, and leaves no dry place along it', (_name, middle) => {
		const mesh = meshOf({ kind: 'river', middle, halfWidth: 3, depth: 1 });
		expect(down(mesh)).toBe(0);
		// Points beside each part of the middle line, from bank to bank, clear of the river's ends.
		const dry: number[][] = [];
		for (let k = 1; k + 2 < middle.length || k === 1; k++) {
			const [ax, az] = middle[k - 1] as [number, number];
			const [bx, bz] = middle[k] as [number, number];
			const length = Math.hypot(bx - ax, bz - az);
			for (const across of [-2.7, -1.3, 0, 1.3, 2.7]) {
				const x = (ax + bx) / 2 - ((bz - az) / length) * across;
				const z = (az + bz) / 2 + ((bx - ax) / length) * across;
				if (!covers(mesh, x, z)) dry.push([x, z]);
			}
		}
		expect(dry).toEqual([]);
	});

	it('moves no row away from a bend, and none where the rows do not cross', () => {
		// Two straight legs of 60 m with a hairpin between them.
		const middle = course(
			[
				[60, 0],
				[2 * Math.PI, Math.PI],
				[60, 0],
			],
			0.5,
		);
		const mesh = meshOf({ kind: 'river', middle, halfWidth: 3, depth: 1 }, 0, { reach: 1 });
		for (let row = 0; row < 110; row++) {
			const at = row * 17 * 3;
			expect(mesh.positions[at] as number).toBeCloseTo(row * 0.5, 4);
			expect(mesh.positions[at + 2] as number).toBe(-3);
			expect(mesh.positions[at + 48] as number).toBeCloseTo(row * 0.5, 4);
			expect(mesh.positions[at + 50] as number).toBe(3);
		}
		// A bend of five meters under a river three meters to each side keeps its full width all round.
		const wide = course(
			[
				[20, 0],
				[2.5 * Math.PI, Math.PI / 2],
				[20, 0],
			],
			0.5,
		);
		const round = meshOf({ kind: 'river', middle: wide, halfWidth: 3, depth: 1 }, 0, { reach: 1 });
		for (let at = 0; at < round.positions.length; at += 51)
			expect(
				Math.hypot(
					(round.positions[at + 48] as number) - (round.positions[at] as number),
					(round.positions[at + 50] as number) - (round.positions[at + 2] as number),
				),
			).toBeCloseTo(6, 4);
	});

	it('reads a current of its own at each vertex, where the middle line does not give it', () => {
		// A current that turns across the river, so each vertex's own point decides its direction.
		const turning: RiverShape = {
			...shape,
			current: (x) => [Math.cos(x * 0.1) * 0.5, Math.sin(x * 0.1) * 0.5],
		};
		const { uvs, uvs1 } = meshOf(turning);
		// The first vertex lies at x = -10: its direction and its speed.
		expect(uvs[0]).toBeCloseTo(0.5, 6);
		expect(uvs1[0]).toBeCloseTo(Math.cos(-1) * 0.5 + 0.5, 6);
		expect(uvs1[1]).toBeCloseTo(Math.sin(-1) * 0.5 + 0.5, 6);
		// The vertices across one section all share it, and the last section's differs.
		const last = uvs1.length - 1;
		expect(uvs1[last]).not.toBeCloseTo(uvs1[0] as number, 3);
	});

	it('gives the mesh exactly the half width when the shape asks, for a bed that ends the water', () => {
		const exact = meshOf(shape, 0, { reach: 1 });
		for (let i = 0; i < exact.positions.length; i += 3)
			expect(Math.abs(exact.positions[i + 2] as number)).toBeLessThanOrEqual(2 + 1e-6);
	});

	it('carries a bed of its own in the vertex colors when the water reads it', () => {
		const bedded: RiverShape = { ...shape, bed: (x, z) => 0.5 + x * 0.01 + Math.abs(z) * 0.2 };
		const { colors } = meshOf(bedded, 0, { reach: 1 }, true);
		expect(colors).toBeDefined();
		const positions = meshOf(bedded, 0, { reach: 1 }, true).positions;
		for (let v = 0; v < (colors as Float32Array).length / 4; v++) {
			expect((colors as Float32Array)[v * 4 + 3]).toBeCloseTo(
				0.5 + (positions[v * 3] as number) * 0.01 + Math.abs(positions[v * 3 + 2] as number) * 0.2,
				5,
			);
		}
	});
});

describe('a lake’s mesh', () => {
	/** A square lake 20 m across. */
	const shape: WaterShape = {
		kind: 'lake',
		shore: [
			[-10, -10],
			[10, -10],
			[10, 10],
			[-10, 10],
		],
		depth: 3,
	};

	it('covers the cells inside the shore and a band of two cells past it', () => {
		const { indices } = meshOf(shape, 0, { cell: 2 });
		// 10 cells each way inside, and 2 more on each side, two triangles each.
		expect(indices.length / 3).toBe(14 * 14 * 2);
	});

	it('leaves out the cells past the band', () => {
		// A triangle's bounds hold a corner 14 m from its long side, far past the band.
		const triangle: WaterShape = {
			kind: 'lake',
			shore: [
				[-10, -10],
				[10, -10],
				[-10, 10],
			],
		};
		const mesh = meshOf(triangle, 0, { cell: 2 });
		const at = (corner: number) => (mesh.indices[corner] as number) * 3;
		for (let corner = 0; corner < mesh.indices.length; corner++) {
			// No drawn vertex lies more than the band and one cell's diagonal past the long side.
			const x = mesh.positions[at(corner)] as number;
			const z = mesh.positions[at(corner) + 2] as number;
			expect((x + z) / Math.SQRT2).toBeLessThan(4 + 2 * Math.SQRT2 + 1e-6);
		}
	});

	it('holds still water', () => {
		const { uvs } = meshOf(shape, 0, { cell: 5 });
		for (let i = 0; i < uvs.length; i += 2) expect(uvs[i]).toBe(0);
	});

	it('faces up', () => {
		const mesh = meshOf(shape, 0, { cell: 5 });
		const triangles = mesh.indices.length / 3;
		for (let t = 0; t < triangles; t++) expect(normalOf(mesh, t)[1]).toBeGreaterThan(0);
	});

	it('carries a bed of its own in the vertex colors when the water reads it', () => {
		const bedded: WaterShape = { ...shape, bed: (x) => 1 + x * 0.01 };
		const mesh = meshOf(bedded, 0, { cell: 5 }, true);
		const colors = mesh.colors as Float32Array;
		for (let v = 0; v < colors.length / 4; v++)
			expect(colors[v * 4 + 3]).toBeCloseTo(1 + (mesh.positions[v * 3] as number) * 0.01, 5);
	});

	it('takes no vertex colors when the water reads the scene’s depth', () => {
		expect(meshOf(shape).colors).toBeUndefined();
	});
});

describe('a river’s lip', () => {
	const LIP: WaterLip = {
		lip: [10, 0],
		direction: [3, 0],
		lipForm: [
			[-2, 0],
			[-1.3, 0.02],
			[-1.1, -0.18],
			[-0.7, -0.15],
			[-0.62, 0],
			[0.4, 0.05],
			[0.55, -0.2],
			[1.9, 0],
		],
	};
	const river = (lips: RiverShape['lips']): RiverShape => ({
		kind: 'river',
		middle: [
			[-10, 0],
			[10, 0],
		],
		halfWidth: 2,
		...(lips && { lips }),
	});
	/** The points of a mesh's edge, as [across, out], in order across. */
	const inOrder = (points: [number, number][]) =>
		points.sort((a, b) => a[0] - b[0]) as readonly [number, number][];
	/** The river's last points: those within a notch of its end. */
	const riverEdge = (shape: RiverShape) => {
		const { positions } = meshOf(shape, 0, { step: 2, across: 5, reach: 1 });
		const points: [number, number][] = [];
		for (let v = 0; v < positions.length; v += 3)
			if ((positions[v] as number) > 9.5)
				points.push([positions[v + 2] as number, (positions[v] as number) - 10]);
		return inOrder(points);
	};

	it('ends the river and starts the fall on one line, between their vertices too', () => {
		const sheet: FallSheet = {
			...LIP,
			halfWidth: 2,
			level: 0,
			speed: 0.5,
			drop: 12,
			spread: 0,
			mesh: { across: 7, down: 6 },
		};
		const fall = fallSheet(sheet);
		const [places, times] = [fall.positions as Float32Array, fall.uvs as Float32Array];
		const points: [number, number][] = [];
		for (let v = 0; v < times.length / 2; v++)
			if (times[v * 2 + 1] === 0)
				points.push([places[v * 3 + 2] as number, (places[v * 3] as number) - 10]);
		const [ofRiver, ofFall] = [riverEdge(river({ end: LIP })), inOrder(points)];
		for (let across = -1.99; across < 2; across += 0.013) {
			const line = lipOut(LIP.lipForm, across);
			expect(lipOut(ofRiver, across)).toBeCloseTo(line, 5);
			expect(lipOut(ofFall, across)).toBeCloseTo(line, 3);
		}
	});

	it.each([10, 20, 45, -30])('keeps the line at a lip that points %i degrees aside', (degrees) => {
		const turn = (degrees * Math.PI) / 180;
		const lip: WaterLip = { ...LIP, direction: [Math.cos(turn), Math.sin(turn)] };
		const shape = { ...river({ end: lip }), halfWidth: 3 };
		const fall = fallSheet({
			...lip,
			halfWidth: 2,
			level: 0,
			speed: 0.5,
			drop: 12,
			spread: 0,
			mesh: { across: 7, down: 6 },
		});
		const [cos, sin] = lip.direction;
		const inLip = (positions: ArrayLike<number>, v: number): [number, number] => {
			const [x, z] = [(positions[v * 3] as number) - 10, positions[v * 3 + 2] as number];
			return [z * cos - x * sin, x * cos + z * sin];
		};
		// The river's last section holds its last vertices, as many as the even steps and the lip's points.
		const mesh = meshOf(shape, 0, { step: 5, across: 5, reach: 1 });
		const count = mesh.positions.length / 3;
		const edge: [number, number][] = [];
		for (let v = count - 6 - (LIP.lipForm?.length ?? 0); v < count; v++)
			edge.push(inLip(mesh.positions, v));
		const top: [number, number][] = [];
		const times = fall.uvs as Float32Array;
		for (let v = 0; v < times.length / 2; v++)
			if (times[v * 2 + 1] === 0) top.push(inLip(fall.positions as Float32Array, v));
		const [ofRiver, ofFall] = [inOrder(edge), inOrder(top)];
		for (let across = -1.99; across < 2; across += 0.013) {
			const line = lipOut(LIP.lipForm, across);
			expect(lipOut(ofRiver, across)).toBeCloseTo(line, 4);
			expect(lipOut(ofFall, across)).toBeCloseTo(line, 3);
		}
		for (let k = 0; k < mesh.indices.length / 3; k++)
			expect(normalOf(mesh, k)[1]).toBeGreaterThan(0);
	});

	it('refuses a slanted lip that crosses the section before it', () => {
		const lip: WaterLip = { lip: [10, 0], direction: [1, 1] };
		expect(() => meshOf(river({ end: lip }), 0, { step: 1, across: 5, reach: 1 })).toThrow(
			/before the mesh's next section/,
		);
	});

	it('keeps the river whole at the lip: every triangle faces up, and its area is the river’s', () => {
		const mesh = meshOf(river({ end: LIP }), 0, { step: 2, across: 5, reach: 1 });
		let area = 0;
		for (let k = 0; k < mesh.indices.length / 3; k++) {
			const [x, y, z] = normalOf(mesh, k);
			expect(y).toBeGreaterThan(0);
			area += Math.hypot(x, y, z) / 2;
		}
		let line = 0;
		for (let k = 0; k < 4000; k++) line += lipOut(LIP.lipForm, -2 + (k + 0.5) / 1000) / 1000;
		expect(area).toBeCloseTo(80 + line, 3);
	});

	it('takes a lip at the river’s source, whose water runs the other way', () => {
		const start: WaterLip = { ...LIP, lip: [-10, 0], direction: [-1, 0] };
		const { positions } = meshOf(river({ start }), 0, { step: 2, across: 5, reach: 1 });
		let found = 0;
		for (let v = 0; v < positions.length; v += 3) {
			if ((positions[v] as number) > -9.5) continue;
			found++;
			// The right of water that runs toward -x is -z.
			const across = -(positions[v + 2] as number);
			expect(-(positions[v] as number) - 10).toBeCloseTo(lipOut(LIP.lipForm, across), 5);
		}
		expect(found).toBeGreaterThan(8);
	});

	it('draws the same mesh with a straight lip as with none', () => {
		const straight = meshOf(river({ end: { lip: [10, 0], direction: [1, 0] } }));
		const none = meshOf(river(undefined));
		expect(straight.indices).toEqual(none.indices);
		for (const [k, value] of straight.positions.entries())
			expect(value).toBeCloseTo(none.positions[k] as number, 5);
	});

	it('refuses a lip that it cannot end on, and names the fault', () => {
		const at = (lip: Partial<WaterLip>) => () => meshOf(river({ end: { ...LIP, ...lip } }));
		expect(at({ direction: [-1, 0] })).toThrow(/point out of the river/);
		expect(at({ direction: [0, 0] })).toThrow(/a direction/);
		expect(at({ lipForm: [[0, -2.5]] })).toThrow(/before the mesh's next section/);
		expect(
			at({
				lipForm: [
					[1, 0],
					[0, 0],
				],
			}),
		).toThrow(/in order/);
	});
});
