// The shapes that the makers cut: the points, links and triangles that the solver moves, and the
// mesh that draws them. A shape is made once, at setup, and every piece of one maker's call shares
// it. Its own space has x across the piece, y up and z out of its front.

import * as L from './layout';

const { BEND, LINK, REST, TRIANGLE, VERTEX } = L;

/**
 * Three numbers: a place or a direction in the world, in meters.
 *
 * @category api/cloth
 */
export type Point = readonly [number, number, number];

/** The numbers of a cloth's stuff that the solver and the bend read. */
export interface Stuff {
	/** The mass of a square meter, in kilograms. */
	mass: number;
	/** The height of the ripples as a share of the length that they run along. */
	ripple: number;
	/** How little the cloth bends, from 0 for silk to 1 for canvas. */
	stiffness: number;
}

/** One cut shape, in the solver's numbers. */
export interface Shape extends Stuff {
	flies: boolean;
	rest: Float32Array;
	bends: Float32Array;
	links: Float32Array;
	triangles: Float32Array;
	/** The points along each row of a woven piece that the solver moves, or 0. */
	columns: number;
	/** How often the drawn grid doubles the solved one's columns. */
	doubles: number;
	/** The drawn row where an edge cut in scallops starts, and the scallops along it, or 0. */
	edgeRow: number;
	scallops: number;
	/** The air's speed past the cloth from which its push grows no more, in meters a second. */
	mostAir: number;
	/** The rounds in which the threads settle in each of the solver's small steps. */
	rounds: number;
	/** The fewest small steps in each step of the solver, for a piece that needs more than the preset. */
	steps: number;
	/** The give of a woven piece across its weave, and against a fold along a row and down the rows. */
	skew: number;
	folds: readonly [number, number];
	/** Each vertex's place in the bend. */
	looks: Float32Array;
	/** The width and the height of the whole texture on the cloth, in meters, or 0 for no hem. */
	size: readonly [number, number];
	/** Each vertex's point, its way out from a rope's middle and its place at rest. */
	vertices: Float32Array;
	/** Each vertex's normal at rest, or nothing where the triangles give it. */
	normals: Float32Array;
	uvs: Float32Array;
	indices: Uint16Array;
	/** The length that the ripples run along, and their turns across and along the cloth. */
	span: number;
	across: number;
	along: number;
	center: [number, number, number];
	radius: number;
	/** The points along a rope, which come first, and the points that things hang from. */
	rope: number;
	hangs: number[];
	edgeOn: number;
	ropeArea: number;
	/** How far apart the layers of a fold stay, in meters. */
	gap: number;
	/** The farthest that a point swings with its rope, in meters. */
	swing: number;
}

/** The stuff that each maker cuts its cloth from, unless the page gives its own. */
export const STUFFS = {
	flag: { mass: 0.12, stiffness: 0.3, ripple: 0.11 },
	awning: { mass: 0.3, stiffness: 0.7, ripple: 0.16 },
	sheet: { mass: 0.36, stiffness: 0.3, ripple: 0.05 },
	bunting: { mass: 0.12, stiffness: 0.5, ripple: 0.12 },
	rope: { mass: 0.2, stiffness: 0.3, ripple: 0 },
} as const satisfies Record<string, Stuff>;

/**
 * The air's speed from which its push grows no more. The threads hold a pull for each kilogram that
 * lies behind them, and the push grows with the square of the speed. So light cloth stops at a lower
 * speed than its maker's own stuff, and heavy cloth at a higher one.
 */
const mostAir = (most: number, own: Stuff, stuff: Stuff): number =>
	most * Math.sqrt(stuff.mass / own.mass);

/** The give of a link that keeps the cloth's length, and of one that keeps it from folding. */
const TIGHT = 1e-7;
/** The give of a link across the weave, and of one that keeps cloth from folding, for silk and for
 * canvas. Woven cloth skews far more easily than it stretches, which lets it fall in round folds. */
const SKEWS = [0.03, 0.0006] as const;
const FOLDS = [0.12, 0.002] as const;
/** The most air in meters a second that pushes on hanging cloth, awnings, pennants and ropes. */
const MOST_AIR = 10;
/** The mass of a cubic meter of rope, in kilograms. */
const ROPE_DENSITY = 700;
/** The sides of a drawn rope. */
const ROPE_SIDES = 6;

/** A give between silk's and canvas's, by the stuff's stiffness. */
const give = ([silk, canvas]: readonly [number, number], stuff: Stuff): number =>
	silk * (canvas / silk) ** stuff.stiffness;

/** Collects a shape's points, links, triangles and vertices as a maker cuts it. */
export class Cutter {
	readonly places: number[] = [];
	readonly bends: number[] = [];
	readonly pinned = new Set<number>();
	readonly triangles: number[] = [];
	private readonly links: number[] = [];
	private readonly vertices: number[] = [];
	private readonly looks: number[] = [];
	private readonly normals: number[] = [];
	private readonly uvs: number[] = [];
	private readonly indices: number[] = [];
	private readonly ropeMass: number[] = [];
	hangs: number[] = [];
	columns = 0;
	doubles = 0;
	edgeRow = 0;
	scallops = 0;
	mostAir = MOST_AIR;
	rounds = 2;
	steps = 1;
	folds: readonly [number, number];
	gap = 0;
	rope = 0;
	ropeArea = 0;

	constructor(private readonly stuff: Stuff) {
		const fold = give(FOLDS, stuff);
		this.folds = [fold, fold];
	}

	/** Adds a point at rest with its place in the bend, and gives its number. */
	point(at: Point, bend: readonly [number, number, number, number], pinned = false): number {
		const k = this.places.length / 3;
		this.places.push(...at);
		this.bends.push(...bend);
		this.ropeMass.push(0);
		if (pinned) this.pinned.add(k);
		return k;
	}

	/** Links two points at their distance at rest, times `share`. */
	link(i: number, j: number, give: number, share = 1): void {
		const p = this.places;
		const d = Math.hypot(
			(p[i * 3] as number) - (p[j * 3] as number),
			(p[i * 3 + 1] as number) - (p[j * 3 + 1] as number),
			(p[i * 3 + 2] as number) - (p[j * 3 + 2] as number),
		);
		this.links.push(i, j, d * share, give);
	}

	/** Adds a vertex that draws a point, and gives its number. */
	vertex(k: number, u: number, v: number): number {
		const p = this.places;
		const at = this.vertices.length / VERTEX;
		this.vertices.push(k, 0, 0, p[k * 3] as number, p[k * 3 + 1] as number, p[k * 3 + 2] as number);
		this.uvs.push(u, v);
		this.looks.push(...this.bends.slice(k * BEND, k * BEND + BEND));
		return at;
	}

	/** Adds a triangle of cloth between three vertices that draw points of their own. */
	triangle(a: number, b: number, c: number): void {
		const point = (v: number) => this.vertices[v * VERTEX] as number;
		this.triangles.push(point(a), point(b), point(c));
		this.indices.push(a, b, c);
	}

	/**
	 * Cuts a grid of cloth in rows that run away from its pins. `at` gives the place of each share
	 * along a row and down the rows, and `bend` where it lies in the bend. `drawn` and `drawnBend` give
	 * the same for the mesh where it differs from the grid. A piece that is solved is drawn
	 * finer than its points, on the curves through them. `curved` cloth folds between its columns, so
	 * its normals come from the curve of `at` and not from the flat triangles of a far mesh.
	 */
	grid(cut: {
		columns: number;
		rows: number;
		at: (u: number, v: number) => Point;
		drawn?: (u: number, v: number) => Point;
		bend: (u: number, v: number) => readonly [number, number, number, number];
		drawnBend?: (u: number, v: number) => readonly [number, number, number, number];
		pinned: (column: number, row: number) => boolean;
		uv?: (u: number, v: number) => readonly [number, number];
		/** How often the mesh doubles the columns, or undefined for a piece that is never solved. */
		doubles: number | undefined;
		curved?: boolean;
	}): void {
		const { columns, rows, at, bend, pinned, doubles } = cut;
		const drawn = cut.drawn ?? at;
		const drawnBend = cut.drawnBend ?? bend;
		const uv = cut.uv ?? ((u, v) => [u, v]);
		const share = doubles === undefined ? 1 : 2;
		const wide = columns * 2 ** (doubles ?? 0);
		for (let row = 0; row <= rows; row++)
			for (let column = 0; column <= columns; column++) {
				const [u, v] = [column / columns, row / rows];
				this.point(at(u, v), bend(u, v), pinned(column, row));
			}
		checker(columns, rows, (a, b, c) => this.triangles.push(a, b, c));
		if (doubles !== undefined) {
			this.columns = columns + 1;
			this.doubles = doubles;
		}
		for (let row = 0; row <= rows * share; row++)
			for (let column = 0; column <= wide; column++) {
				const [u, v] = [column / wide, row / (rows * share)];
				this.vertices.push(this.vertices.length / VERTEX, 0, 0, ...drawn(u, v));
				this.uvs.push(...uv(u, v));
				this.looks.push(...drawnBend(u, v));
				if (cut.curved) this.normals.push(...normalOf(drawn, u, v, 0.5 / columns, 0.5 / rows));
			}
		checker(wide, rows * share, (a, b, c) => this.indices.push(a, b, c));
	}

	/** Strings a rope from end to end through a point at each share of `us`, and draws it as a tube. */
	string(
		us: readonly number[],
		at: (u: number) => Point,
		swing: (u: number) => number,
		radius: number,
		length: number,
	): void {
		const count = us.length;
		this.rope = count;
		const step = length / (count - 1);
		this.ropeArea = 2 * radius * step;
		const mass = Math.PI * radius * radius * step * ROPE_DENSITY;
		for (let k = 0; k < count; k++) {
			const u = us[k] as number;
			const p = at(u);
			this.point(p, [p[0], 0, swing(u), 0], k === 0 || k === count - 1);
			this.ropeMass[k] = mass;
			if (k > 0) this.link(k - 1, k, TIGHT);
			if (k > 1) this.link(k - 2, k, 0.05);
		}
		for (let k = 0; k < count; k++) {
			const from = this.vertices.length / VERTEX;
			for (let side = 0; side <= ROPE_SIDES; side++) {
				const angle = (side / ROPE_SIDES) * 2 * Math.PI;
				const z = Math.cos(angle) * radius;
				const y = Math.sin(angle) * radius;
				const p = this.places;
				this.vertices.push(
					k,
					z,
					y,
					p[k * 3] as number,
					(p[k * 3 + 1] as number) + y,
					(p[k * 3 + 2] as number) + z,
				);
				this.looks.push(...this.bends.slice(k * BEND, k * BEND + BEND));
				this.uvs.push(side / ROPE_SIDES, ((us[k] as number) * length) / (2 * Math.PI * radius));
			}
			if (k === 0) continue;
			const row = ROPE_SIDES + 1;
			for (let side = 0; side < ROPE_SIDES; side++) {
				const a = from + side;
				this.indices.push(a - row, a, a - row + 1, a - row + 1, a, a + 1);
			}
		}
	}

	/** The finished shape. */
	finish(waves: {
		flies?: boolean;
		span: number;
		across: number;
		along: number;
		edgeOn?: number;
		size?: readonly [number, number];
	}): Shape {
		const count = this.places.length / 3;
		const mass = [...this.ropeMass];
		const p = this.places;
		for (let t = 0; t < this.triangles.length; t += 3) {
			const [i, j, k] = this.triangles.slice(t, t + 3).map((n) => n * 3) as [
				number,
				number,
				number,
			];
			const e = [0, 1, 2].map((c) => (p[j + c] as number) - (p[i + c] as number));
			const f = [0, 1, 2].map((c) => (p[k + c] as number) - (p[i + c] as number));
			const [ex, ey, ez, fx, fy, fz] = [...e, ...f] as [
				number,
				number,
				number,
				number,
				number,
				number,
			];
			const area = 0.5 * Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx);
			for (const n of [i / 3, j / 3, k / 3])
				mass[n] = (mass[n] as number) + (area * this.stuff.mass) / 3;
		}
		const rest = new Float32Array(count * REST);
		const low = [Infinity, Infinity, Infinity];
		const high = [-Infinity, -Infinity, -Infinity];
		for (let k = 0; k < count; k++) {
			for (let c = 0; c < 3; c++) {
				const x = p[k * 3 + c] as number;
				rest[k * REST + c] = x;
				low[c] = Math.min(low[c] as number, x);
				high[c] = Math.max(high[c] as number, x);
			}
			rest[k * REST + 3] = this.pinned.has(k) ? 0 : 1 / Math.max(mass[k] as number, 1e-9);
		}
		const center = low.map((x, c) => (x + (high[c] as number)) / 2) as [number, number, number];
		let radius = 0;
		let swing = 0;
		for (let k = 0; k < count; k++) {
			const d = Math.hypot(...center.map((x, c) => (p[k * 3 + c] as number) - x));
			radius = Math.max(radius, d);
			swing = Math.max(swing, this.bends[k * BEND + 2] as number);
		}
		return {
			...this.stuff,
			flies: waves.flies ?? false,
			rest,
			bends: Float32Array.from(this.bends),
			links: Float32Array.from(this.links),
			// The solver reads a woven piece's cells from its grid.
			triangles: Float32Array.from(this.columns > 0 ? [] : this.triangles),
			columns: this.columns,
			doubles: this.doubles,
			edgeRow: this.edgeRow,
			scallops: this.scallops,
			mostAir: this.mostAir,
			rounds: this.rounds,
			steps: this.steps,
			skew: give(SKEWS, this.stuff),
			folds: this.folds,
			gap: this.gap,
			looks: Float32Array.from(this.looks),
			size: waves.size ?? [0, 0],
			vertices: Float32Array.from(this.vertices),
			normals: Float32Array.from(this.normals),
			uvs: Float32Array.from(this.uvs),
			indices: Uint16Array.from(this.indices),
			span: waves.span,
			across: waves.across,
			along: waves.along,
			center,
			radius,
			rope: this.rope,
			hangs: this.hangs,
			edgeOn: waves.edgeOn ?? 0.15,
			ropeArea: this.ropeArea,
			swing: Math.max(swing, 1e-3),
		};
	}
}

/** The direction out of a curved cloth at a share across and down it, not of length one. */
function normalOf(
	at: (u: number, v: number) => Point,
	u: number,
	v: number,
	du: number,
	dv: number,
): Point {
	const between = (from: Point, to: Point): Point => [
		to[0] - from[0],
		to[1] - from[1],
		to[2] - from[2],
	];
	const x = between(at(Math.max(u - du, 0), v), at(Math.min(u + du, 1), v));
	const y = between(at(u, Math.min(v + dv, 1)), at(u, Math.max(v - dv, 0)));
	return [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
}

/** Splits each cell of a grid in two. The diagonals turn over in a checker, so no fold prefers one
 * way. */
function checker(
	columns: number,
	rows: number,
	triangle: (a: number, b: number, c: number) => void,
): void {
	const wide = columns + 1;
	for (let row = 0; row < rows; row++)
		for (let column = 0; column < columns; column++) {
			const a = row * wide + column;
			const [b, c, d] = [a + 1, a + wide, a + wide + 1];
			if ((row + column) % 2 === 0) {
				triangle(a, c, b);
				triangle(b, c, d);
			} else {
				triangle(a, c, d);
				triangle(a, d, b);
			}
		}
}

/** The floats that a shape's lists take in the block, in the order that the block holds them. */
export const shapeFloats = (s: Shape): number =>
	s.rest.length +
	s.bends.length +
	s.links.length +
	s.triangles.length +
	s.vertices.length +
	s.hangs.length;

export const pointCount = (s: Shape): number => s.rest.length / REST;
export const linkCount = (s: Shape): number => s.links.length / LINK;
export const triangleCount = (s: Shape): number => s.triangles.length / TRIANGLE;
export const vertexCount = (s: Shape): number => s.vertices.length / VERTEX;

/** Writes a shape into the solver's block: its header at `p`, and its lists from `at` on. */
export function writeShape(
	h: Float32Array,
	p: number,
	at: number,
	s: Shape,
	exposure: number,
): void {
	let next = at;
	const put = (values: ArrayLike<number>) => {
		const from = next;
		h.set(values, from);
		next += values.length;
		return from;
	};
	h[p + L.P_KIND] = s.flies ? 1 : 0;
	h[p + L.P_POINTS] = pointCount(s);
	h[p + L.P_REST_AT] = put(s.rest);
	h[p + L.P_BEND_AT] = put(s.bends);
	h[p + L.P_LINKS] = linkCount(s);
	h[p + L.P_LINK_AT] = put(s.links);
	h[p + L.P_TRIANGLES] = triangleCount(s);
	h[p + L.P_TRIANGLE_AT] = put(s.triangles);
	h[p + L.P_VERTICES] = vertexCount(s);
	h[p + L.P_VERTEX_AT] = put(s.vertices);
	h[p + L.P_HANGS] = s.hangs.length;
	h[p + L.P_HANG_AT] = put(s.hangs);
	h[p + L.P_LENGTH] = s.span;
	h[p + L.P_MASS] = s.mass;
	h[p + L.P_RIPPLE] = s.ripple;
	h[p + L.P_WAVE_ACROSS] = s.across;
	h[p + L.P_WAVE_ALONG] = s.along;
	h.set(s.center, p + L.P_CENTER);
	h[p + L.P_RADIUS] = s.radius;
	h[p + L.P_ROPE] = s.rope;
	h[p + L.P_EDGE_ON] = s.edgeOn;
	h[p + L.P_ROPE_AREA] = s.ropeArea;
	h[p + L.P_COLUMNS] = s.columns;
	h[p + L.P_EXPOSURE] = exposure;
	h[p + L.P_GAP] = s.gap;
	h[p + L.P_SKEW] = s.skew;
	h.set(s.folds, p + L.P_FOLD_ACROSS);
	h[p + L.P_DOUBLES] = s.doubles;
	h[p + L.P_EDGE_ROW] = s.edgeRow;
	h[p + L.P_SCALLOPS] = s.scallops;
	h[p + L.P_MOST_AIR] = s.mostAir;
	h[p + L.P_ROUNDS] = s.rounds;
	h[p + L.P_STEPS] = s.steps;
}

/** The least side of a solved cell, in meters. The solver's small steps are too long for smaller ones,
 * whose threads would stretch, and small cloth has no small folds. */
const LEAST_CELL = 0.035;

/** Steps across a length that hold a side of about `size` meters, within the solver's room. */
const cells = (length: number, size: number, most: number): number =>
	Math.min(most, Math.max(4, Math.round(length / size)));

/** A flag that flies from its left edge. Its own space starts at the top of the hoist. The rows run
 * down the wind from the pole, and each goes up the hoist. */
export function cutFlag(size: readonly [number, number], stuff: Stuff, fine: boolean): Shape {
	const [width, height] = size;
	const cutter = new Cutter(stuff);
	const cell = Math.max(LEAST_CELL, Math.max(width, height) / (fine ? 22 : 16));
	cutter.grid({
		columns: cells(height, cell, 20),
		rows: cells(width, cell, 28),
		at: (u, v) => [v * width, (u - 1) * height, 0],
		bend: (u, v) => [v * width, (1 - u) * height, 0, v],
		pinned: (_, row) => row === 0,
		uv: (u, v) => [v, 1 - u],
		doubles: fine ? 1 : undefined,
	});
	cutter.gap = cell * 0.45;
	cutter.mostAir = mostAir(13, STUFFS.flag, stuff);
	const wave = (2 * Math.PI) / width;
	return cutter.finish({ flies: true, span: width, across: 0.35 * wave, along: 1.6 * wave, size });
}

/** An awning's canvas, from the wall down to its front bar, and the valance that hangs from it. */
export function cutAwning(
	size: { width: number; depth: number; drop: number; valance: number; scallops: number },
	stuff: Stuff,
	fine: boolean,
): Shape {
	const { width, depth, drop, valance, scallops } = size;
	const cutter = new Cutter(stuff);
	// The wall and the front bar hold the canvas between them, and one round settles it.
	cutter.rounds = 1;
	cutter.mostAir = mostAir(MOST_AIR, STUFFS.awning, stuff);
	const slope = Math.hypot(depth, drop);
	// A scallop takes a whole number of the mesh's columns, so every one has the same curve.
	const round = scallops > 0 && valance > 0;
	const doubles = round ? 2 : 1;
	const each = Math.max(
		1,
		Math.min(2, Math.round(width / scallops / 0.16), Math.floor(28 / scallops)),
	);
	const across = round ? scallops * each : cells(width, width / 16, 16);
	const columns = fine ? across : across * (round ? 4 : 1);
	const down = fine ? 5 : 4;
	const below = valance > 0 ? (fine ? 3 : 2) : 0;
	const rows = down + below;
	const where = (v: number) => {
		const row = v * rows;
		return {
			t: Math.min(row / down, 1),
			hang: below > 0 ? Math.max(row - down, 0) / below : 0,
		};
	};
	/** The share of the valance's height that hangs at a place along it. */
	const reach = (u: number) =>
		round ? SCALLOP + (1 - SCALLOP) * Math.sqrt(Math.abs(Math.sin(Math.PI * u * scallops))) : 1;
	const place =
		(long: (u: number) => number) =>
		(u: number, v: number): Point => {
			const { t, hang } = where(v);
			// The canvas is cut a little long, so it sags between the wall and the bar, and more in the
			// middle than at the arms.
			const sag = SAG * slope * Math.sin(Math.PI * t) * (0.45 + 0.55 * Math.sin(Math.PI * u));
			return [(u - 0.5) * width, -t * drop - sag - hang * valance * long(u), t * depth];
		};
	const sway =
		(long: (u: number) => number) =>
		(u: number, v: number): readonly [number, number, number, number] => {
			const { t, hang } = where(v);
			const down = hang * long(u);
			// The canvas breathes between its bars, and the valance flaps free.
			return [(u - 0.5) * width, down * valance, 0, hang > 0 ? down : 0.12 * Math.sin(Math.PI * t)];
		};
	cutter.grid({
		columns,
		rows,
		// The solver moves a straight edge, and the mesh cuts the scallops out of it.
		at: place(() => 1),
		drawn: place(reach),
		bend: sway(() => 1),
		drawnBend: sway(reach),
		pinned: (_, row) => row === 0 || row === down,
		uv: (u, v) => {
			const { t, hang } = where(v);
			return [u, (t * slope + hang * valance) / (slope + valance)];
		},
		doubles: fine ? doubles : undefined,
	});
	if (round) {
		cutter.edgeRow = down * 2;
		cutter.scallops = scallops;
	}
	const span = Math.max(valance, 0.2);
	return cutter.finish({
		span,
		across: 5.5,
		along: 0.8 / span,
		size: [width, slope + valance],
		edgeOn: 0.01,
	});
}

/** The least part of a scalloped edge's height that hangs between two scallops, which the solver's
 * `drawn.rs` shares. */
const SCALLOP = 0.62;

/** How far an awning's canvas sags, as a share of its length down the slope. */
const SAG = 0.035;

/** Collects the round bars that carry a piece. */
class Bars {
	private readonly positions: number[] = [];
	private readonly normals: number[] = [];
	private readonly colors: number[] = [];
	private readonly indices: number[] = [];

	/** Adds a bar with closed ends. Its shade darkens the material's color. */
	add(from: Point, to: Point, radius: number, shade = 1): void {
		const { positions, normals, indices } = this;
		const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
		const l = Math.hypot(...d);
		// A bar runs along x or across it, which gives its first side.
		const side = Math.abs(d[0]) > 0.5 * l ? ([0, 0, 1] as const) : ([1, 0, 0] as const);
		const up = [
			(side[1] * d[2] - side[2] * d[1]) / l,
			(side[2] * d[0] - side[0] * d[2]) / l,
			(side[0] * d[1] - side[1] * d[0]) / l,
		] as const;
		const first = positions.length / 3;
		for (const [end, sign] of [
			[from, 0],
			[to, 0],
			[from, -1],
			[to, 1],
		] as const) {
			const start = positions.length / 3;
			for (let k = 0; k < BAR_SIDES; k++) {
				const [c, s] = [
					Math.cos((k / BAR_SIDES) * 2 * Math.PI),
					Math.sin((k / BAR_SIDES) * 2 * Math.PI),
				];
				const out = [0, 1, 2].map((n) => (side[n] as number) * c + (up[n] as number) * s);
				positions.push(...out.map((x, n) => (end[n] as number) + x * radius));
				normals.push(...(sign === 0 ? out : d.map((x) => (x / l) * sign)));
				this.colors.push(...[shade, shade, shade, 1].map((x) => Math.round(x * 255)));
			}
			if (sign !== 0)
				for (let k = 2; k < BAR_SIDES; k++)
					indices.push(
						...(sign > 0 ? [start, start + k - 1, start + k] : [start, start + k, start + k - 1]),
					);
		}
		for (let k = 0; k < BAR_SIDES; k++) {
			const [a, b] = [first + k, first + ((k + 1) % BAR_SIDES)];
			indices.push(a, b, a + BAR_SIDES, a + BAR_SIDES, b, b + BAR_SIDES);
		}
	}

	finish() {
		return {
			positions: Float32Array.from(this.positions),
			normals: Float32Array.from(this.normals),
			colors: Uint8Array.from(this.colors),
			indices: Uint16Array.from(this.indices),
		};
	}
}

/** The metal that carries an awning: a rail on the wall, the front bar, and an arm at each side that
 * ends in a plate on the wall. */
export function awningFrame(size: { width: number; depth: number; drop: number }) {
	const { width, depth, drop } = size;
	const bars = new Bars();
	const half = width / 2;
	// The bars lie just below the cloth, so the canvas rests on them.
	const [y, z] = [-drop - BAR, depth - BAR];
	bars.add([-half, -BAR, BAR], [half, -BAR, BAR], BAR * 0.8);
	bars.add([-half, y, z], [half, y, z], BAR);
	for (const x of [-half + 2 * BAR, half - 2 * BAR]) {
		const foot = -drop - depth * 0.55;
		bars.add([x, foot, 0.01], [x, y, z], BAR * 0.8);
		bars.add([x, foot, 0], [x, foot, 0.014], BAR * 3);
	}
	return bars.finish();
}

/** The radius of an awning's front bar in meters, and the sides that a bar is drawn with. */
const BAR = 0.017;
const BAR_SIDES = 10;

/** The line that a sheet hangs on and the pegs that hold it there, in the sheet's own space. */
export function sheetPegs(corners: readonly [Point, Point, Point, Point]) {
	const [a, b] = corners;
	const bars = new Bars();
	const count = pegCount(corners);
	const size = pegGap(corners) / PEG_GAP;
	bars.add(a, b, 0.004 * size, 0.75);
	for (let k = 0; k < count; k++) {
		// The outer pegs stand a little in from the sheet's corners.
		const u = Math.min(1 - 0.012, Math.max(0.012, k / (count - 1)));
		const [x, y, z] = [0, 1, 2].map(
			(c) => (a[c] as number) + ((b[c] as number) - (a[c] as number)) * u,
		) as [number, number, number];
		for (const side of [-1, 1])
			bars.add(
				[x, y - 0.045 * size, z + side * 0.009 * size],
				[x, y + 0.03 * size, z + side * 0.006 * size],
				0.0055 * size,
			);
	}
	return bars.finish();
}

const apart = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

const pegCount = ([a, b, c, d]: readonly [Point, Point, Point, Point]) =>
	Math.max(2, Math.round(Math.max(apart(a, b), apart(c, d)) / PEG_GAP) + 1);

/** The most that two pegs on a line stand apart, in meters. */
const PEG_GAP = 0.42;

/** The size of a sheet's folds and pegs: the gap between two pegs, or less on small cloth. */
const pegGap = (corners: readonly [Point, Point, Point, Point]) => {
	const [a, b, c, d] = corners;
	const width = Math.max(apart(a, b), apart(c, d)) / (pegCount(corners) - 1);
	return Math.min(PEG_GAP, width, apart(a, d), apart(b, c));
};
/** How far the cloth between two pegs swells out of the line, as a share of the gap. The cloth is
 * then about an eighth wider than the line that it hangs on. */
const SLACK = 0.22;

/** A sheet between four corners, held where `pins` says. */
export function cutSheet(
	size: {
		corners: readonly [Point, Point, Point, Point];
		pins: 'top' | 'topEdge' | 'corners' | 'topBottom';
	},
	stuff: Stuff,
	fine: boolean,
): Shape {
	const [a, b, c, d] = size.corners;
	const cutter = new Cutter(stuff);
	const width = Math.max(apart(a, b), apart(c, d));
	const height = Math.max(apart(a, d), apart(b, c));
	const pegs = pegCount(size.corners);
	const both = size.pins === 'corners' || size.pins === 'topBottom';
	// Cloth that is held on two sides carries the whole push in its threads, as a drum's skin does.
	// Its threads take more rounds to settle, and so do those of a whole edge that hangs.
	if (size.pins !== 'top') cutter.rounds = both ? 4 : 3;
	const cell = Math.max(LEAST_CELL, Math.max(width, height) / (fine ? 18 : 14));
	// Small cells hold less of such a push, because less cloth lies behind each thread. The second
	// number is the side of the cell, in meters, that the speed belongs to.
	const [most, tested] = size.pins === 'corners' ? [4, 5 / 18] : [7, 3 / 18];
	cutter.mostAir = mostAir(
		both ? most * Math.sqrt(Math.min(1, cell / tested)) : MOST_AIR,
		STUFFS.sheet,
		stuff,
	);
	const gap = pegGap(size.corners);
	// Whole cells between two pegs put a point of the cloth at each peg.
	const columns = both
		? cells(width, cell, 18)
		: Math.max(2, Math.min(6, Math.floor(36 / (pegs - 1)))) * (pegs - 1) * (fine ? 1 : 2);
	const rows = cells(height, cell, 16);
	const mid = (p: number, q: number, t: number) => p + (q - p) * t;
	const at = (u: number, v: number): Point =>
		[0, 1, 2].map((k) =>
			mid(mid(a[k] as number, b[k] as number, u), mid(d[k] as number, c[k] as number, u), v),
		) as unknown as Point;
	// Cloth on a line is wider than the line it hangs on, so it falls in folds from its pegs: one side
	// of each gap swells to the front and the next to the back.
	const [ax, ay, az] = [at(1, 0), at(0, 0), at(0, 1)].map((p) => p as readonly number[]) as [
		readonly number[],
		readonly number[],
		readonly number[],
	];
	const [ex, ey] = [
		ax.map((x, k) => x - (ay[k] as number)),
		ay.map((x, k) => x - (az[k] as number)),
	];
	const out = [
		(ex[1] as number) * (ey[2] as number) - (ex[2] as number) * (ey[1] as number),
		(ex[2] as number) * (ey[0] as number) - (ex[0] as number) * (ey[2] as number),
		(ex[0] as number) * (ey[1] as number) - (ex[1] as number) * (ey[0] as number),
	];
	const area = Math.hypot(...out) || 1;
	/** How far the cloth sags between two pegs, which fades toward the hem. */
	const dip = (u: number, v: number) =>
		size.pins === 'top' ? gap * 0.13 * Math.sin(Math.PI * u * (pegs - 1)) ** 2 * (1 - v) ** 2 : 0;
	const fold = (u: number, v: number): Point => {
		const p = at(u, v);
		if (both) return p;
		// No two folds are alike, and each wanders a little on its way down to the hem.
		const turn = Math.PI * u * (pegs - 1);
		const between = Math.min(pegs - 2, Math.floor(u * (pegs - 1)));
		const own = 0.85 + 0.3 * Math.abs(Math.sin(between * 2.4 + 1));
		const wander = 0.5 * v * Math.sin(1.7 * turn + 0.6);
		const swell =
			gap * SLACK * own * (Math.sin(turn + wander) + 0.25 * v * Math.sin(2.3 * turn + 1.1));
		return [0, 1, 2].map(
			(k) =>
				(p[k] as number) +
				((out[k] as number) / area) * swell -
				((ey[k] as number) / (height || 1)) * dip(u, v),
		) as unknown as Point;
	};
	cutter.gap = cell * 0.45;
	// The folds run down the cloth, so it holds its shape along a row and bends freely down the rows.
	if (!both) cutter.folds = [cutter.folds[0] * 0.05, cutter.folds[1]];
	cutter.grid({
		columns,
		rows,
		at: fold,
		bend: (u, v) => {
			const x = (u - 0.5) * width;
			if (both) return [x, 0, 0.25 * height * Math.sin(Math.PI * v), 0.5 * Math.sin(Math.PI * v)];
			const down = v * height + dip(u, v);
			return [x, down, 0, down / height];
		},
		pinned: (column, row) => {
			const corner = column === 0 || column === columns;
			if (row === 0)
				return size.pins === 'top'
					? column % (columns / (pegs - 1)) === 0
					: size.pins === 'corners'
						? corner
						: true;
			if (row !== rows || !both) return false;
			return size.pins === 'topBottom' || corner;
		},
		doubles: fine ? 1 : undefined,
		curved: true,
	});
	const wave = (2 * Math.PI) / height;
	return cutter.finish({
		span: height,
		across: (1.3 * 2 * Math.PI) / width,
		along: 0.6 * wave,
		size: [width, height],
	});
}

/** The places of a line that hangs between two points, one `rise` meters above the other. */
function line(length: number, rise: number, sag: number) {
	const at = (u: number): Point => [
		(u - 0.5) * length,
		(u - 0.5) * rise - 4 * sag * u * (1 - u),
		0,
	];
	const swing = (u: number) => 4 * sag * u * (1 - u);
	let run = 0;
	for (let k = 1; k <= 64; k++) {
		const [p, q] = [at((k - 1) / 64), at(k / 64)];
		run += Math.hypot(q[0] - p[0], q[1] - p[1]);
	}
	return { at, swing, run };
}

/** The most small steps that a line takes in each step of the solver. */
const MOST_STEPS = 16;
/** The least sag, as a share of a line's length. A line with no slack at all cannot give way. */
const LEAST_SAG = 0.005;
/** The gap from point to point of a rope, and from pennant to pennant, in meters, at which a line
 * needs as many small steps as the root of its pull. */
const ROPE_GAP = 0.08;
const PENNANT_GAP = 0.3;

/**
 * The small steps that keep a line calm, and the sag that it hangs with. The pull in a line grows
 * with its length and as it hangs tighter, and short pieces of cord shake when a small step is too
 * long for that pull. `gap` is the length of the pieces, as a share of the one that needs as many
 * small steps as the root of the pull. A line that would need too many small steps hangs a little
 * deeper instead.
 */
function calm(size: { length: number; rise: number; sag: number }, gap: number) {
	const long = Math.hypot(size.length, size.rise);
	const sag = Math.max(size.sag, LEAST_SAG * long, long ** 2 / (8 * (MOST_STEPS * gap) ** 2));
	const pull = long ** 2 / (8 * sag) + Math.abs(size.rise);
	return { sag, steps: Math.min(MOST_STEPS, Math.ceil(Math.sqrt(pull) / gap)) };
}

/** A rope, with the points that things hang from. */
export function cutRope(
	size: { length: number; rise: number; sag: number; radius: number; hangs: number },
	stuff: Stuff,
	fine: boolean,
): Shape {
	const cutter = new Cutter(stuff);
	const gaps = size.hangs + 1;
	const pointsOf = (least: number) => gaps * Math.max(1, Math.ceil(least / gaps));
	const points = pointsOf(fine ? 24 : 12);
	// A far rope hangs as the near one does, which has more points.
	const gap = Math.hypot(size.length, size.rise) / pointsOf(24);
	const { sag, steps } = calm(size, gap / ROPE_GAP);
	cutter.steps = steps;
	const { at, swing, run } = line(size.length, size.rise, sag);
	cutter.string(
		Array.from({ length: points + 1 }, (_, k) => k / points),
		at,
		swing,
		size.radius,
		run,
	);
	cutter.hangs = Array.from({ length: size.hangs }, (_, k) => ((k + 1) * points) / gaps);
	return cutter.finish({ span: Math.max(sag, 0.2), across: 1, along: 1, edgeOn: 0.05 });
}

/** A rope of pennants: triangles of cloth, each hung by its top edge. */
export function cutBunting(
	size: {
		length: number;
		rise: number;
		sag: number;
		radius: number;
		pennants: number;
		drop: number;
	},
	stuff: Stuff,
): Shape {
	const cutter = new Cutter(stuff);
	const { sag, steps } = calm(
		size,
		Math.hypot(size.length, size.rise) / size.pennants / PENNANT_GAP,
	);
	cutter.steps = steps;
	const { at, swing, run } = line(size.length, size.rise, sag);
	const { pennants, drop } = size;
	// Each pennant's top edge fills most of its share of the rope.
	const us = Array.from({ length: pennants }, (_, n) => [
		(n + 0.06) / pennants,
		(n + 0.94) / pennants,
	]);
	cutter.string([0, ...us.flat(), 1], at, swing, size.radius, run);
	// Heavy pennants pull on a cord that is no heavier, so they get no higher limit.
	cutter.mostAir = Math.min(MOST_AIR, mostAir(MOST_AIR, STUFFS.bunting, stuff));
	const fold = give(FOLDS, stuff);
	for (let n = 0; n < pennants; n++) {
		const [left, right] = [n * 2 + 1, n * 2 + 2];
		const p = cutter.places;
		const [lx, ly] = [p[left * 3] as number, p[left * 3 + 1] as number];
		const [rx, ry] = [p[right * 3] as number, p[right * 3 + 1] as number];
		const g =
			((cutter.bends[left * 4 + 2] as number) + (cutter.bends[right * 4 + 2] as number)) / 2;
		const spot = (u: number, v: number) => {
			const x = lx + (rx - lx) * (u + (0.5 - u) * v);
			const y = ly + (ry - ly) * (u + (0.5 - u) * v) - v * drop;
			return cutter.point([x, y, 0], [x, v * drop, g, v]);
		};
		// The two halves of each edge below the rope, then the tip.
		const points = [
			left,
			right,
			spot(0, 0.4),
			spot(1, 0.4),
			spot(0, 0.75),
			spot(1, 0.75),
			spot(0.5, 1),
		];
		const [tl, tr, ml, mr, bl, br, tip] = points as [
			number,
			number,
			number,
			number,
			number,
			number,
			number,
		];
		const u = (n + 0.5) / pennants;
		const seen = points.map((k, i) =>
			cutter.vertex(k, u, [0, 0, 0.4, 0.4, 0.75, 0.75, 1][i] as number),
		);
		const [a, b, c, d, e, f, t] = seen as [number, number, number, number, number, number, number];
		for (const [i, j, k] of [
			[a, c, b],
			[b, c, d],
			[c, e, d],
			[d, e, f],
			[e, t, f],
		] as [number, number, number][])
			cutter.triangle(i, j, k);
		for (const [i, j] of [
			[tl, ml],
			[tr, mr],
			[ml, mr],
			[tl, mr],
			[tr, ml],
			[ml, bl],
			[mr, br],
			[bl, br],
			[ml, br],
			[mr, bl],
			[bl, tip],
			[br, tip],
		] as [number, number][])
			cutter.link(i, j, TIGHT);
		cutter.link(tl, bl, fold);
		cutter.link(tr, br, fold);
		cutter.link(ml, tip, fold);
		cutter.link(mr, tip, fold);
	}
	return cutter.finish({ span: drop, across: 2.2, along: 1.5 / drop, edgeOn: 0.01 });
}
