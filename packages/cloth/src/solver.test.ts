// The built solver on the shape that each maker cuts: threads keep their length, a long gap harms
// nothing, and a piece passes between the bend and the solver with no jump.
import { beforeAll, expect, test } from 'bun:test';
import * as L from './layout';
import {
	cutAwning,
	cutBunting,
	cutFlag,
	cutRope,
	cutSheet,
	pointCount,
	type Shape,
	STUFFS,
	shapeFloats,
	sheetPegs,
	vertexCount,
	writeShape,
} from './shapes';

/** The corners of a sheet that hangs around the middle of the world. */
const square = (width: number, height: number): readonly [V3, V3, V3, V3] => [
	[-width / 2, height / 2, 0],
	[width / 2, height / 2, 0],
	[width / 2, -height / 2, 0],
	[-width / 2, -height / 2, 0],
];
const SHAPES: Record<string, Shape> = {
	flag: cutFlag([1.8, 1.1], STUFFS.flag, true),
	awning: cutAwning(
		{ width: 3, depth: 1.5, drop: 0.6, valance: 0.24, scallops: 9 },
		STUFFS.awning,
		true,
	),
	sheet: cutSheet({ corners: square(1.3, 1.2), pins: 'top' }, STUFFS.sheet, true),
	bunting: cutBunting(
		{ length: 8, rise: 0, sag: 0.4, radius: 0.006, pennants: 22, drop: 0.3 },
		STUFFS.bunting,
	),
	sail: cutSheet({ corners: square(5, 4), pins: 'corners' }, STUFFS.sheet, true),
	curtain: cutSheet({ corners: square(2, 3), pins: 'topEdge' }, STUFFS.sheet, true),
	blind: cutSheet({ corners: square(2, 3), pins: 'topBottom' }, STUFFS.sheet, true),
	'small flag': cutFlag([0.15, 0.1], STUFFS.flag, true),
	handkerchief: cutSheet({ corners: square(0.2, 0.2), pins: 'top' }, STUFFS.sheet, true),
	rope: cutRope({ length: 7, rise: 0, sag: 0.1, radius: 0.012, hangs: 0 }, STUFFS.rope, true),
};

interface Solver {
	memory: WebAssembly.Memory;
	cloth_block(floats: number): number;
	cloth_run(): void;
}
let solver: Solver;

beforeAll(async () => {
	const bytes = await Bun.file(new URL('../dist/cloth.wasm', import.meta.url)).arrayBuffer();
	const { instance } = await WebAssembly.instantiate(bytes, {});
	solver = instance.exports as unknown as Solver;
});

type V3 = [number, number, number];
type Quad = [number, number, number, number];
interface Vector {
	x: number;
	y: number;
	z: number;
	w: number;
}

const WGSL = await Bun.file(new URL('./cloth.wgsl', import.meta.url)).text();

/** The shader's own bend, made into a function that runs here. */
function shader(material: object): {
	sway_at(row: Vector, ahead: number): Vector;
	bend(sway: Vector, ahead: number, ...at: Quad): Vector;
} {
	const text = WGSL.slice(WGSL.indexOf('const RATE'), WGSL.indexOf('fn vertexOffset'))
		.replace(/\/\/.*$/gm, '')
		.replace(/\blet\b/g, 'const')
		.replace(/^fn (\w+)\((.*)\) -> \w+ \{$/gm, (_, name: string, args: string) => {
			return `function ${name}(${args.replace(/: \w+/g, '')}) {`;
		})
		.replace(/^const (\w+): f32/gm, 'const $1');
	const math = 'const { min, max, sqrt, sin, floor } = Math;';
	const vectors =
		'const vec2f = (x, y, z, w) => ({ x, y, z, w }); const vec3f = vec2f; const vec4f = vec2f;';
	return new Function('material', `${math}${vectors}${text} return { sway_at, bend };`)(material);
}

const v3 = (f: ArrayLike<number>, at: number): V3 => [
	f[at] as number,
	f[at + 1] as number,
	f[at + 2] as number,
];
const apart = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** One piece of a shape at the world's middle, in a wind of `speed` across it. */
class Piece {
	private readonly block: Float32Array;
	private readonly shorts: Int16Array;
	private readonly at: Record<
		'live' | 'piece' | 'slot' | 'row' | 'move' | 'points' | 'offsets' | 'hang',
		number
	>;

	private readonly shader: ReturnType<typeof shader>;

	constructor(
		private readonly shape: Shape,
		speed: number,
	) {
		this.shader = shader({ ...shape, flies: shape.flies ? 1 : 0 });
		let size = L.HEADER;
		const take = (floats: number) => {
			size += floats;
			return size - floats;
		};
		const vertices = vertexCount(shape);
		const pattern = take(L.PATTERN);
		const lists = take(shapeFloats(shape));
		const all = take(pointCount(shape));
		this.at = {
			live: size,
			piece: take(L.PIECE),
			slot: take(L.SLOT),
			row: take(4),
			move: take(L.MOVE),
			points: take(pointCount(shape) * L.POINT),
			offsets: take(vertices * 4),
			hang: take(pointCount(shape) * L.HANG),
		};
		const shorts = take(Math.ceil((vertices * 7) / 2));
		const h = new Float32Array(size);
		this.block = h;
		this.shorts = new Int16Array(h.buffer, shorts * 4, vertices * 4);
		writeShape(h, pattern, lists, shape, 1);
		// Something hangs from every point, so the solver tells where its bend puts each.
		h[pattern + L.P_HANGS] = pointCount(shape);
		h[pattern + L.P_HANG_AT] = all;
		for (let k = 0; k < pointCount(shape); k++) h[all + k] = k;
		const { live, piece, slot, row, move, points, offsets, hang } = this.at;
		h[L.H_PIECES] = 1;
		h[L.H_SLOTS] = 1;
		h[L.H_SUBSTEPS] = 5;
		h[L.H_BUDGET] = 1;
		h[L.H_REACH] = 20;
		h[L.H_PATTERN_AT] = pattern;
		h[L.H_PIECE_AT] = piece;
		h[L.H_SLOT_AT] = slot;
		h[L.H_COLLIDER_AT] = live;
		h[L.H_MOVE_AT] = move;
		h[L.H_LIVE_AT] = live;
		h[L.H_ROW_AT] = row;
		h[L.H_FORWARD + 2] = -1;
		h[L.H_CONE] = 0.5;
		h.set(
			[speed, 0.8, 0, 3, speed / 3, 14, 2, 6, speed / 3, 0.08, 1.2, 6, 0, 0, 13, 4.5, 1.2],
			L.H_AIR,
		);
		const place = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1];
		h.set(place, piece + L.C_PLACE);
		h.set(place, piece + L.C_PLACE_BEFORE);
		h[piece + L.C_SLOT] = -1;
		h[piece + L.C_SLOTS] = 1;
		h[piece + L.C_ALIVE] = 1;
		h[piece + L.C_HANG_AT] = hang;
		h[slot + L.S_PIECE] = -1;
		h[slot + L.S_POINT_AT] = points;
		h[slot + L.S_OFFSET_AT] = offsets;
		h[slot + L.S_SHORT_AT] = shorts;
	}

	/** Asks for the piece at `place` at the next run's last step, or for no move. */
	move(place?: readonly number[]): void {
		this.block[L.H_MOVES] = place ? 1 : 0;
		if (place) this.block.set([L.MOVE_PIECE, 0, ...place], this.at.move);
	}

	/** Puts a number that is none into a point of the solver's own. */
	poison(point: number): void {
		this.block[this.at.points + point * L.POINT + 1] = Number.NaN;
	}

	/** The speed of the fastest point, in meters a second. */
	fastest(): number {
		const speeds = Array.from({ length: pointCount(this.shape) }, (_, k) =>
			Math.hypot(...v3(this.block, this.at.points + k * L.POINT + 3)),
		);
		return Math.max(...speeds);
	}

	/** The speed that the solver tells the page for the piece, in meters a second. */
	told(): number {
		return this.block[this.at.piece + L.C_FASTEST] as number;
	}

	/** Where each point hangs at the last two steps, in the piece's own space. */
	steps(): [V3, V3][] {
		return Array.from({ length: pointCount(this.shape) }, (_, k) => [
			v3(this.block, this.at.hang + k * L.HANG + 3),
			v3(this.block, this.at.hang + k * L.HANG + 6),
		]);
	}

	/** The most that a thread is too long by, as a share of its length, and NaN for a broken one. */
	stretch(): number {
		return Math.max(
			...this.threads().map(([i, j, length]) => {
				const over = apart(this.point(i), this.point(j)) - length;
				return Math.max(0, over - 0.01) / length;
			}),
		);
	}

	/** Sets the small steps of the preset. */
	preset(substeps: number): void {
		this.block[L.H_SUBSTEPS] = substeps;
	}

	/** Runs some steps. `lost` counts the steps that the page left out before them. */
	run(from: number, steps: number, away: number, lost = 0): void {
		const h = this.block;
		h[L.H_LOST] = lost;
		h[L.H_STEP] = from;
		h[L.H_STEPS] = steps;
		h[L.H_CAMERA + 2] = away;
		const at = solver.cloth_block(h.length);
		new Float32Array(solver.memory.buffer, at, h.length).set(h);
		solver.cloth_run();
		h.set(new Float32Array(solver.memory.buffer, at, h.length));
	}

	get solved(): boolean {
		return (this.block[this.at.piece + L.C_SLOT] as number) >= 0;
	}

	point(k: number): V3 {
		return v3(this.block, this.at.points + k * L.POINT);
	}

	/** The offset that the vertex function gives a vertex a whole step after the shape's start. */
	drawn(v: number): V3 {
		const h = this.block;
		const [x, z, turned, speed] = [0, 1, 2, 3].map((c) => h[this.at.row + c] as number) as [
			number,
			number,
			number,
			number,
		];
		const unpair = (packed: number): [number, number] => {
			const first = Math.floor(packed / 4096);
			return [(first - 2048) / 2047, (packed - first * 4096 - 2048) / 2047];
		};
		if (speed < 0) {
			const from = v3(h, this.at.offsets + v * 4);
			const move = v3(this.shorts, v * 4);
			const curve = [
				...unpair(h[this.at.offsets + v * 4 + 3] as number),
				(this.shorts[v * 4 + 3] as number) / 32767,
			];
			return from.map(
				(p, c) => p + (move[c] as number) / 32767 + 0.5 * L.CURVE_SCALE * (curve[c] as number),
			) as V3;
		}
		const [a, d, g, r] = Array.from(this.shape.looks.subarray(v * L.BEND, (v + 1) * L.BEND));
		return this.bent([x, z, turned, speed], 1, [a, d, g, r] as Quad);
	}

	/** Where the shader's bend moves a point at a share of the step. */
	private bent(row: Quad, ahead: number, at: Quad): V3 {
		const { sway_at, bend } = this.shader;
		const sway = sway_at({ x: row[0], y: row[1], z: row[2], w: row[3] }, ahead);
		const { x, y, z } = bend(sway, ahead - 1.5, ...at);
		return [x, y, z];
	}

	/** How far the solver's bend and the shader's lie apart, at most, over the piece's points. */
	apartInBend(): number {
		const h = this.block;
		const row = Array.from(h.subarray(this.at.row, this.at.row + 4)) as Quad;
		let most = 0;
		for (let k = 0; k < pointCount(this.shape); k++) {
			const at = Array.from(this.shape.bends.subarray(k * L.BEND, (k + 1) * L.BEND)) as Quad;
			const moved = this.bent(row, 1.5, at);
			const rest = v3(this.shape.rest, k * L.REST);
			const own = v3(h, this.at.hang + k * L.HANG + 6);
			most = Math.max(most, apart(own, rest.map((x, c) => x + (moved[c] as number)) as V3));
		}
		return most;
	}

	/** The links that keep the cloth's length: two points and the length between them. */
	threads(): [number, number, number][] {
		const { columns, links, rest } = this.shape;
		const count = pointCount(this.shape);
		const pairs: [number, number][] = [];
		for (let k = 0; k < count && columns > 0; k++) {
			if ((k + 1) % columns > 0) pairs.push([k, k + 1]);
			if (k + columns < count) pairs.push([k, k + columns]);
		}
		for (let at = 0; at < links.length; at += L.LINK)
			if ((links[at + 3] as number) < 1e-6)
				pairs.push([links[at] as number, links[at + 1] as number]);
		return pairs.map(([i, j]) => [i, j, apart(v3(rest, i * L.REST), v3(rest, j * L.REST))]);
	}
}

/** How far the pole rides in a step, in meters. */
const RIDE_STEP = 2.5 / 30;

test('ends that move apart take their line along with no shake', () => {
	for (const name of ['rope', 'bunting']) {
		/** The fastest that a point moves while the ends go apart by a share of the line's length. */
		const fastest = (apartBy: number) => {
			const piece = new Piece(SHAPES[name] as Shape, 4);
			piece.run(0, 45, 5);
			let most = 0;
			for (let step = 45; step < 180; step++) {
				const long = 1 + apartBy * Math.min(1, (step - 44) / 60);
				piece.move([0, 0, 0, 0, 0, 0, 1, long, long, long]);
				piece.run(step, 1, 5);
				most = Math.max(most, piece.fastest());
			}
			return most;
		};
		expect(fastest(0.05), name).toBeLessThan(fastest(0) + 1);
	}
});

test('a flag on a moving pole takes no blow from a frame that takes long', () => {
	/** The fastest point after a long frame of the page, for a pole at an even speed. */
	const after = (left: number) => {
		const piece = new Piece(SHAPES.flag as Shape, 1);
		const ride = (step: number) => piece.move([step * RIDE_STEP, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
		piece.run(0, 45, 5);
		for (let step = 45; step < 105; step += 3) {
			ride(step + 3 - 45);
			piece.run(step, 3, 5);
		}
		let most = 0;
		for (let step = 105 + left; step < 135 + left; step += 6) {
			ride(step + 6 - 45);
			piece.run(step, 6, 5, step === 105 + left ? left : 0);
			most = Math.max(most, piece.fastest());
		}
		return most;
	};
	const even = after(0);
	for (const left of [3, 9, 24]) {
		const speed = after(left);
		expect([left, speed < even + 1]).toEqual([left, true]);
	}
});

test('a line of pennants or a rope comes to rest in still air', () => {
	const pennants = (length: number, sag: number, gap = 0.3) =>
		cutBunting(
			{ length, rise: 0, sag, radius: 0.006, pennants: Math.round(length / gap), drop: gap },
			STUFFS.bunting,
		);
	const rope = (length: number, sag: number, hangs: number, degrees = 0) => {
		const slope = (degrees * Math.PI) / 180;
		const [across, rise] = [length * Math.cos(slope), length * Math.sin(slope)];
		return cutRope({ length: across, rise, sag, radius: 0.012, hangs }, STUFFS.rope, true);
	};
	const lines: Record<string, Shape> = {
		'8 m, no sag': pennants(8, 0),
		'12 m': pennants(12, 0.72),
		'20 m': pennants(20, 1.2),
		'20 m, small pennants': pennants(20, 1.2, 0.15),
		'30 m': pennants(30, 1.8),
		'60 m': pennants(60, 3.6),
		'a rope of 40 m, no sag': rope(40, 0, 0),
		'a rope with 200 lanterns': rope(8, 0.48, 200),
		'a rope of 20 m with 200 lanterns, no sag': rope(20, 0, 200),
		'a steep rope of 6 m, no sag': rope(6, 0, 0, 85),
		'an upright rope of 6 m, no sag': rope(6, 0, 0, 90),
	};
	// A line that needs more small steps than a preset asks takes the same count on both.
	for (const [name, shape] of Object.entries(lines))
		for (const substeps of new Set([4, 5].map((least) => Math.max(least, shape.steps)))) {
			const piece = new Piece(shape, 0);
			piece.preset(substeps);
			// A long rope bounces for some seconds before it hangs still.
			piece.run(0, 600, 5);
			let fastest = 0;
			let stretch = 0;
			for (let step = 600; step < 660; step++) {
				piece.run(step, 1, 5);
				fastest = Math.max(fastest, piece.fastest());
				stretch = Math.max(stretch, piece.stretch());
			}
			const what = `${name}, ${substeps} small steps: ${fastest.toFixed(3)} m/s, ${stretch.toFixed(3)}`;
			expect([what, piece.solved, fastest < 0.05, stretch < 0.01]).toEqual([
				what,
				true,
				true,
				true,
			]);
		}
});

test('a line that asks for no sag hangs a little, and a slack one as it asks', () => {
	const low = (length: number, sag: number) => {
		const size = { length, rise: 0, sag, radius: 0.006, pennants: 27, drop: 0.3 };
		const { rest, rope } = cutBunting(size, STUFFS.bunting);
		return -Math.min(...Array.from({ length: rope }, (_, k) => rest[k * L.REST + 1] as number));
	};
	expect(low(8, 0)).toBeGreaterThan(0.02);
	expect(low(8, 0)).toBeLessThan(0.05);
	expect(low(8, 0.48)).toBeCloseTo(0.48, 2);
});

test('thin cloth, heavy cloth and small cloth hold their threads in a storm', () => {
	const sheet = (side: number, pins: 'top' | 'corners' | 'topBottom', mass: number) =>
		cutSheet({ corners: square(side, side), pins }, { ...STUFFS.sheet, mass }, true);
	const flag = (mass: number) => cutFlag([1.5, 1], { ...STUFFS.flag, mass }, true);
	const line = { length: 20, rise: 0, sag: 1.2, radius: 0.006, pennants: 67, drop: 0.3 };
	const own = STUFFS.sheet.mass;
	const pieces: Record<string, Shape> = {
		'thin flag': flag(0.03),
		'heavy flag': flag(0.45),
		'thin laundry': sheet(1.3, 'top', 0.05),
		'thin sail': sheet(4, 'corners', 0.05),
		'small sail': sheet(1, 'corners', own),
		'thin blind': sheet(2, 'topBottom', 0.05),
		'small blind': sheet(0.5, 'topBottom', own),
		'thin pennants': cutBunting(line, { ...STUFFS.bunting, mass: 0.03 }),
		'heavy pennants': cutBunting(line, { ...STUFFS.bunting, mass: 0.5 }),
	};
	for (const [name, shape] of Object.entries(pieces)) {
		const piece = new Piece(shape, 20);
		const near = 5 * Math.min(1, shape.radius);
		piece.run(0, 45, near);
		const all: number[] = [];
		for (let step = 45; step < 345; step++) {
			piece.run(step, 1, near);
			all.push(piece.stretch());
		}
		all.sort((a, b) => a - b);
		const [middle, worst] = [all[150] as number, all[299] as number];
		const what = `${name}: ${middle.toFixed(3)}, at worst ${worst.toFixed(3)}`;
		expect([what, middle < 0.05, worst < 0.35]).toEqual([what, true, true]);
	}
});

test('folds and pegs keep their proportion on small cloth', () => {
	const depth = (shape: Shape) => {
		let most = 0;
		for (let k = 2; k < shape.rest.length; k += L.REST)
			most = Math.max(most, Math.abs(shape.rest[k] as number));
		return most;
	};
	for (const side of [0.1, 0.2]) {
		const size = { corners: square(side, side), pins: 'top' } as const;
		const small = cutSheet(size, STUFFS.sheet, true);
		expect(depth(small)).toBeLessThan(0.3 * side);
		const pegs = sheetPegs(size.corners).positions;
		const heights = Array.from(pegs).filter((_, k) => k % 3 === 1);
		expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.25 * side);
	}
});

for (const [name, shape] of Object.entries(SHAPES)) {
	// The solver's reach grows with a piece's size.
	const size = Math.min(1, shape.radius);
	const near = 5 * size;
	// Cloth that is held on two sides carries more, and gives more at its corners.
	const taut = shape.rounds > 3;
	const most = taut ? 0.2 : 0.05;
	test(`a ${name} keeps its threads' length, also after a long gap`, () => {
		const piece = new Piece(shape, 4);
		const threads = piece.threads();
		expect(threads.length).toBeGreaterThan(10);
		const check = () => {
			for (const [i, j, length] of threads) {
				const stretch = apart(piece.point(i), piece.point(j)) - length;
				// A short thread may be a little long: the eye sees the millimeters.
				expect(stretch).toBeLessThan(Math.max((taut ? 0.2 : 0.04) * length, 0.01));
			}
		};
		piece.run(0, 45, near);
		for (let step = 45; step < 300; step += 5) {
			piece.run(step, 5, near);
			check();
		}
		// A page that was hidden for ten minutes asks for the last steps alone.
		piece.run(18_000, 6, near);
		check();
	});

	test(`a far ${name} bends in the shader as it does in the solver`, () => {
		const piece = new Piece(shape, 4);
		piece.run(0, 45, 1000);
		expect(piece.solved).toBe(false);
		// The row holds the lean to a two-thousandth, which moves a long flag's end by some millimeters.
		expect(piece.apartInBend()).toBeLessThan(0.004);
	});

	for (const speed of [8, 12, 25])
		test(`a ${name} holds its threads in a wind of ${speed} m/s`, () => {
			const piece = new Piece(shape, speed);
			piece.run(0, 45, near);
			let worst = 0;
			for (let step = 45; step < 345; step += 5) {
				piece.run(step, 5, near);
				worst = Math.max(worst, piece.stretch());
			}
			expect(worst).toBeLessThan(0.2);
		});

	test(`a ${name} tells how fast its fastest point moves, near and far`, () => {
		for (const away of [near, 1000]) {
			const piece = new Piece(shape, 8);
			piece.run(0, 60, away);
			let [most, told] = [0, 0];
			for (let step = 60; step < 240; step++) {
				piece.run(step, 1, away);
				const moved = Math.max(...piece.steps().map(([a, b]) => apart(a, b))) * 30;
				// A point's share of the ripples and the change of their height are small beside the sum.
				expect(piece.told()).toBeGreaterThan(moved * 0.9);
				most = Math.max(most, moved);
				told = Math.max(told, piece.told());
			}
			expect(piece.solved).toBe(away === near);
			// The ripples of small cloth turn far within a step, so two steps show less than the speed.
			expect(told).toBeLessThan(most * 5);
		}
	});

	test(`a ${name} that jumps keeps its shape`, () => {
		for (const far of [0.4, 1, 2, 5, 20, 300]) {
			for (const turn of [0, Math.PI]) {
				const piece = new Piece(shape, 4);
				piece.run(0, 45, near);
				piece.move([far, 0, 0, 0, Math.sin(turn / 2), 0, Math.cos(turn / 2), 1, 1, 1]);
				piece.run(45, 1, near);
				piece.move();
				const during = piece.stretch();
				piece.run(46, 30, near);
				const after = piece.stretch();
				const what = `${far} m, turn ${turn}: ${during.toFixed(2)} then ${after.toFixed(3)}`;
				expect([what, after < most]).toEqual([what, true]);
				if (far > 1.5) expect([what, during < most]).toEqual([what, true]);
			}
		}
	});

	test(`a ${name} starts again from the bend when a number breaks`, () => {
		const piece = new Piece(shape, 4);
		piece.run(0, 45, near);
		piece.poison(Math.floor(pointCount(shape) / 2));
		piece.run(45, 1, near);
		expect(piece.stretch()).toBeLessThan(most);
	});

	test(`a ${name} passes between the bend and the solver with no jump`, () => {
		const piece = new Piece(shape, 4);
		const vertices = vertexCount(shape);
		const own = { solved: 0, bend: 0, switched: 0 };
		let last: V3[] = [];
		let was = false;
		let switches = 0;
		for (let step = 0; step < 900; step++) {
			// The camera goes out past the solver's reach and comes back.
			const away = (10 + 60 * Math.sin((Math.PI * step) / 900)) * size;
			piece.run(step, 1, away);
			const now = Array.from({ length: vertices }, (_, v) => piece.drawn(v));
			if (step > 60) {
				const moved = Math.max(...now.map((p, v) => apart(p, last[v] as V3)));
				const kind = piece.solved !== was ? 'switched' : piece.solved ? 'solved' : 'bend';
				own[kind] = Math.max(own[kind], moved);
				if (kind === 'switched') switches++;
			}
			last = now;
			was = piece.solved;
		}
		expect(switches).toBe(2);
		// The limit is the piece's own ripple in the bend, the smaller of its two motions. A rope has no
		// ripple, so it gets a millimeter, and taut cloth, which the solver fills like a sail, gets ten.
		expect(own.switched).toBeLessThan(Math.max(own.bend, taut ? 0.01 : 0.001));
	});
}
