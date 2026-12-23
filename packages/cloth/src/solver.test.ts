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
	shapeFloats,
	vertexCount,
	writeShape,
} from './shapes';

const CORNERS = [
	[-0.65, 0.6, 0],
	[0.65, 0.6, 0],
	[0.65, -0.6, 0],
	[-0.65, -0.6, 0],
] as const;
const SHAPES: Record<string, Shape> = {
	flag: cutFlag([1.8, 1.1], { mass: 0.12, stiffness: 0.3, ripple: 0.11 }, true),
	awning: cutAwning(
		{ width: 3, depth: 1.5, drop: 0.6, valance: 0.24, scallops: 9 },
		{ mass: 0.3, stiffness: 0.7, ripple: 0.16 },
		true,
	),
	sheet: cutSheet(
		{ corners: CORNERS, pins: 'top' },
		{ mass: 0.36, stiffness: 0.3, ripple: 0.05 },
		true,
	),
	bunting: cutBunting(
		{ length: 8, rise: 0, sag: 0.4, radius: 0.006, pennants: 22, drop: 0.3 },
		{ mass: 0.12, stiffness: 0.5, ripple: 0.12 },
	),
	rope: cutRope(
		{ length: 7, rise: 0, sag: 0.1, radius: 0.012, hangs: 0 },
		{ mass: 0.2, stiffness: 0.3, ripple: 0 },
		true,
	),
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
	private readonly at: Record<'live' | 'piece' | 'slot' | 'row' | 'points' | 'offsets', number>;

	constructor(
		private readonly shape: Shape,
		speed: number,
	) {
		let size = L.HEADER;
		const take = (floats: number) => {
			size += floats;
			return size - floats;
		};
		const vertices = vertexCount(shape);
		const pattern = take(L.PATTERN);
		const lists = take(shapeFloats(shape));
		this.at = {
			live: size,
			piece: take(L.PIECE),
			slot: take(L.SLOT),
			row: take(4),
			points: take(pointCount(shape) * L.POINT),
			offsets: take(vertices * 4),
		};
		const shorts = take(Math.ceil((vertices * 7) / 2));
		const h = new Float32Array(size);
		this.block = h;
		this.shorts = new Int16Array(h.buffer, shorts * 4, vertices * 4);
		writeShape(h, pattern, lists, shape, 1);
		const { live, piece, slot, row, points, offsets } = this.at;
		h[L.H_PIECES] = 1;
		h[L.H_SLOTS] = 1;
		h[L.H_SUBSTEPS] = 5;
		h[L.H_BUDGET] = 1;
		h[L.H_REACH] = 20;
		h[L.H_PATTERN_AT] = pattern;
		h[L.H_PIECE_AT] = piece;
		h[L.H_SLOT_AT] = slot;
		h[L.H_COLLIDER_AT] = live;
		h[L.H_MOVE_AT] = live;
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
		h[slot + L.S_PIECE] = -1;
		h[slot + L.S_POINT_AT] = points;
		h[slot + L.S_OFFSET_AT] = offsets;
		h[slot + L.S_SHORT_AT] = shorts;
	}

	run(from: number, steps: number, away: number): void {
		const h = this.block;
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
		const s = this.shape;
		const [a, d, g, r] = Array.from(s.looks.subarray(v * L.BEND, (v + 1) * L.BEND)) as [
			number,
			number,
			number,
			number,
		];
		const [lean, side] = [x, z].map((packed) => {
			const [now, change] = unpair(packed);
			return now - 0.5 * change * L.LEAN_SCALE;
		}) as [number, number];
		const height = (r * s.span * s.ripple * speed) / (speed + 6);
		const phase = turned - (((2 * Math.PI * 0.45 * speed) / s.span) * 0.5) / 30;
		if (s.flies) {
			const e2 = Math.min(lean * lean + side * side, 1);
			const e = Math.max(Math.sqrt(e2), 0.05);
			const turn = phase - a * s.along;
			const wave =
				height *
				(0.7 * Math.sin(turn + d * s.across) + 0.3 * Math.sin(1.7 * turn - d * 1.6 * s.across));
			return [
				a * (lean - 1) - (side / e) * wave,
				-a * Math.sqrt(1 - e2),
				a * side + (lean / e) * wave,
			];
		}
		const hang = (x: number, z: number, r: number): V3 => [
			x * r,
			(1 - Math.sqrt(1 - Math.min(1, x * x + z * z))) * r,
			z * r,
		];
		const turn = phase - d * s.along;
		const wave =
			height *
			(0.65 * Math.sin(turn + a * s.across) + 0.35 * Math.sin(1.7 * turn - a * 1.9 * s.across));
		const [cloth, rope] = [hang(lean, side, d), hang(0.8 * lean, 0.8 * side, g)];
		return [cloth[0] + rope[0], cloth[1] + rope[1], cloth[2] + rope[2] + wave];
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

for (const [name, shape] of Object.entries(SHAPES)) {
	test(`a ${name} keeps its threads' length, also after a long gap`, () => {
		const piece = new Piece(shape, 4);
		const threads = piece.threads();
		expect(threads.length).toBeGreaterThan(10);
		const check = () => {
			for (const [i, j, length] of threads) {
				const stretch = apart(piece.point(i), piece.point(j)) - length;
				// A short thread may be a little long: the eye sees the millimeters.
				expect(stretch).toBeLessThan(Math.max(0.04 * length, 0.01));
			}
		};
		piece.run(0, 45, 5);
		for (let step = 45; step < 300; step += 5) {
			piece.run(step, 5, 5);
			check();
		}
		// A page that was hidden for ten minutes asks for the last steps alone.
		piece.run(18_000, 6, 5);
		check();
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
			const away = 10 + 60 * Math.sin((Math.PI * step) / 900);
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
		// The limit is the piece's own ripple in the bend, the smaller of its two motions, and a quarter
		// more: the solver's share of the last blended step. A rope has no ripple, so it gets a millimeter.
		expect(own.switched).toBeLessThan(Math.max(own.bend * 1.25, 0.001));
	});
}
