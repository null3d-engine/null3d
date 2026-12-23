// The shapes that the makers cut: the points, links and triangles that the solver moves, and the
// mesh that draws them. A shape is made once, at setup, and every piece of one maker's call shares
// it. Its own space has x across the piece, y up and z out of its front.

import { BEND, LINK, REST, TRIANGLE, VERTEX } from './layout';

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
	/** The points along each row of a grid that is drawn finer than it is solved, or 0. */
	columns: number;
	/** Each vertex's place in the bend. */
	looks: Float32Array;
	/** The width and the height of the whole texture on the cloth, in meters, or 0 for no hem. */
	size: readonly [number, number];
	/** Each vertex's point, its way out from a rope's middle and its place at rest. */
	vertices: Float32Array;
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

/** The give of a link that keeps the cloth's length, and of one that keeps it from folding. */
const TIGHT = 1e-7;
/** The give of a link across the weave, and of one that keeps cloth from folding, for silk and for
 * canvas. Woven cloth skews far more easily than it stretches, which lets it fall in round folds. */
const SKEWS = [0.03, 0.0006] as const;
const FOLDS = [0.12, 0.002] as const;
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
	private readonly uvs: number[] = [];
	private readonly indices: number[] = [];
	private readonly ropeMass: number[] = [];
	hangs: number[] = [];
	columns = 0;
	gap = 0;
	rope = 0;
	ropeArea = 0;

	constructor(private readonly stuff: Stuff) {}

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
	 * Cuts a grid of cloth from a place for each share across and down. A `smooth` grid is drawn
	 * twice as fine as it is solved, on the curves through its points. `down` gives the texture's
	 * place down the cloth where the rows are not even.
	 */
	grid(
		columns: number,
		rows: number,
		at: (u: number, v: number) => Point,
		bend: (u: number, v: number) => readonly [number, number, number, number],
		pinned: (column: number, row: number) => boolean,
		smooth: boolean,
		down: (v: number) => number = (v) => v,
	): void {
		const [skew, fold] = [give(SKEWS, this.stuff), give(FOLDS, this.stuff)];
		const wide = columns + 1;
		for (let row = 0; row <= rows; row++)
			for (let column = 0; column <= columns; column++) {
				const [u, v] = [column / columns, row / rows];
				this.point(at(u, v), bend(u, v), pinned(column, row));
			}
		for (let row = 0; row <= rows; row++)
			for (let column = 0; column <= columns; column++) {
				const here = row * wide + column;
				const join = (right: number, down: number, give: number) => {
					const to = column + right;
					if (to >= 0 && to <= columns && row + down <= rows)
						this.link(here, here + down * wide + right, give);
				};
				join(1, 0, TIGHT);
				join(0, 1, TIGHT);
				join(1, 1, skew);
				join(-1, 1, skew);
				join(2, 0, fold);
				join(0, 2, fold);
			}
		checker(columns, rows, (a, b, c) => this.triangles.push(a, b, c));
		const share = smooth ? 2 : 1;
		if (smooth) this.columns = wide;
		for (let row = 0; row <= rows * share; row++)
			for (let column = 0; column <= columns * share; column++) {
				const [u, v] = [column / (columns * share), row / (rows * share)];
				this.vertices.push(this.vertices.length / VERTEX, 0, 0, ...at(u, v));
				this.uvs.push(u, down(v));
				this.looks.push(...bend(u, v));
			}
		checker(columns * share, rows * share, (a, b, c) => this.indices.push(a, b, c));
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
			rest[k * REST + 3] = this.pinned.has(k) ? 0 : 1 / Math.max(mass[k] as number, 1e-5);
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
			triangles: Float32Array.from(this.triangles),
			columns: this.columns,
			gap: this.gap,
			looks: Float32Array.from(this.looks),
			size: waves.size ?? [0, 0],
			vertices: Float32Array.from(this.vertices),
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

/** Steps across a length that hold a side of about `size` meters, within the solver's room. */
const cells = (length: number, size: number, most: number): number =>
	Math.min(most, Math.max(4, Math.round(length / size)));

/** A flag that flies from its left edge. Its own space starts at the top of the hoist. */
export function cutFlag(size: readonly [number, number], stuff: Stuff, fine: boolean): Shape {
	const [width, height] = size;
	const cutter = new Cutter(stuff);
	const cell = Math.max(width, height) / (fine ? 28 : 16);
	cutter.grid(
		cells(width, cell, 28),
		cells(height, cell, 20),
		(u, v) => [u * width, -v * height, 0],
		(u, v) => [u * width, v * height, 0, u],
		(column) => column === 0,
		fine,
	);
	cutter.gap = cell * 0.45;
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
	const slope = Math.hypot(depth, drop);
	const cell = Math.max(width, slope) / (fine ? 24 : 12);
	// Whole cells in each scallop give every one the same curve.
	const each = scallops > 0 ? Math.max(1, Math.round(width / cell / scallops)) : 0;
	const columns = each > 0 ? Math.min(scallops * each, 36) : cells(width, cell, 24);
	const down = cells(slope, cell, 12);
	const below = valance > 0 ? (fine ? 4 : 3) : 0;
	const rows = down + below;
	const where = (v: number) => {
		const row = v * rows;
		return {
			t: Math.min(row / down, 1),
			hang: below > 0 ? Math.max(row - down, 0) / below : 0,
		};
	};
	const reach = (u: number) =>
		valance *
		(scallops > 0 ? 0.62 + 0.38 * Math.sqrt(Math.abs(Math.sin(Math.PI * u * scallops))) : 1);
	cutter.grid(
		columns,
		rows,
		(u, v) => {
			const { t, hang } = where(v);
			// The canvas is cut a little long, so it sags between the wall and the bar, and more in the
			// middle than at the arms.
			const sag = SAG * slope * Math.sin(Math.PI * t) * (0.45 + 0.55 * Math.sin(Math.PI * u));
			return [(u - 0.5) * width, -t * drop - sag - hang * reach(u), t * depth];
		},
		(u, v) => {
			const { t, hang } = where(v);
			// The canvas breathes between its bars, and the valance flaps free.
			return [
				(u - 0.5) * width,
				hang * reach(u),
				0,
				hang > 0 ? hang : 0.12 * Math.sin(Math.PI * t),
			];
		},
		(_, row) => row === 0 || row === down,
		fine,
		(v) => {
			const { t, hang } = where(v);
			return (t * slope + hang * valance) / (slope + valance);
		},
	);
	const span = Math.max(valance, 0.2);
	return cutter.finish({ span, across: 5.5, along: 0.8 / span, size: [width, slope + valance] });
}

/** How far an awning's canvas sags, as a share of its length down the slope. */
const SAG = 0.035;

/** The metal that carries an awning: a rail on the wall, the front bar and an arm at each side. */
export function awningFrame(size: { width: number; depth: number; drop: number }) {
	const { width, depth, drop } = size;
	const positions: number[] = [];
	const normals: number[] = [];
	const indices: number[] = [];
	const bar = (from: Point, to: Point, radius: number) => {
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
	};
	const half = width / 2;
	// The bars lie just below the cloth, so the canvas rests on them.
	const front: Point = [half, -drop - BAR, depth - BAR];
	bar([-half, -BAR, BAR], [half, -BAR, BAR], BAR * 0.8);
	bar([-front[0], front[1], front[2]], front, BAR);
	for (const x of [-half + 2 * BAR, half - 2 * BAR])
		bar([x, -drop - depth * 0.55, 0.01], [x, front[1], front[2]], BAR * 0.8);
	return {
		positions: Float32Array.from(positions),
		normals: Float32Array.from(normals),
		indices: Uint16Array.from(indices),
	};
}

/** The radius of an awning's front bar in meters, and the sides that it is drawn with. */
const BAR = 0.017;
const BAR_SIDES = 10;

/** The gap between two pegs on a line, in meters. */
const PEG_GAP = 0.42;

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
	const length = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
	const width = Math.max(length(a, b), length(c, d));
	const height = Math.max(length(a, d), length(b, c));
	const pegs = Math.max(2, Math.round(width / PEG_GAP) + 1);
	const both = size.pins === 'corners' || size.pins === 'topBottom';
	const cell = Math.max(width, height) / (fine ? 24 : 14);
	// Whole cells between two pegs put a point of the cloth at each peg.
	const columns = both
		? cells(width, cell, 24)
		: Math.min(28, Math.max(2, Math.round(width / cell / (pegs - 1))) * (pegs - 1));
	const rows = cells(height, cell, 24);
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
	const fold = (u: number, v: number): Point => {
		const p = at(u, v);
		if (both) return p;
		const turn = Math.PI * u * (pegs - 1);
		// No two folds are alike. Those at the pegs are narrow, and lower down they join into wider ones.
		const gap = Math.min(pegs - 2, Math.floor(u * (pegs - 1)));
		const own = 0.75 + 0.5 * Math.abs(Math.sin(gap * 2.4 + 1));
		const narrow = own * Math.sin(turn) * (1 - 0.55 * v);
		const wide = 0.8 * v * Math.sin(0.55 * turn + 0.9);
		const swell = PEG_GAP * 0.17 * (narrow + wide * Math.min(1, 4 * u, 4 * (1 - u)));
		const dip = size.pins === 'top' ? PEG_GAP * 0.13 * Math.sin(turn) ** 2 * (1 - v) ** 2 : 0;
		return [0, 1, 2].map(
			(k) =>
				(p[k] as number) +
				((out[k] as number) / area) * swell -
				((ey[k] as number) / (height || 1)) * dip,
		) as unknown as Point;
	};
	cutter.gap = cell * 0.45;
	cutter.grid(
		columns,
		rows,
		fold,
		(u, v) => {
			const x = (u - 0.5) * width;
			return both
				? [x, 0, 0.25 * height * Math.sin(Math.PI * v), 0.5 * Math.sin(Math.PI * v)]
				: [x, v * height, 0, v];
		},
		(column, row) => {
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
		fine,
	);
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

/** A rope, with the points that things hang from. */
export function cutRope(
	size: { length: number; rise: number; sag: number; radius: number; hangs: number },
	stuff: Stuff,
	fine: boolean,
): Shape {
	const cutter = new Cutter(stuff);
	const { at, swing, run } = line(size.length, size.rise, size.sag);
	const gaps = size.hangs + 1;
	const each = Math.max(1, Math.ceil((fine ? 24 : 12) / gaps));
	const points = gaps * each;
	cutter.string(
		Array.from({ length: points + 1 }, (_, k) => k / points),
		at,
		swing,
		size.radius,
		run,
	);
	cutter.hangs = Array.from({ length: size.hangs }, (_, k) => (k + 1) * each);
	return cutter.finish({ span: Math.max(size.sag, 0.2), across: 1, along: 1, edgeOn: 0.6 });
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
	const { at, swing, run } = line(size.length, size.rise, size.sag);
	const { pennants, drop } = size;
	// Each pennant's top edge fills most of its share of the rope.
	const us = Array.from({ length: pennants }, (_, n) => [
		(n + 0.06) / pennants,
		(n + 0.94) / pennants,
	]);
	cutter.string([0, ...us.flat(), 1], at, swing, size.radius, run);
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
	return cutter.finish({ span: drop, across: 2.2, along: 1.5 / drop, edgeOn: 0.4 });
}
