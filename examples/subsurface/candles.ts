// The still life of the subsurface demo, made in code: pillar candles with a sunken pool of wax,
// teardrop flames, a dark room's walnut table and plaster wall, and a jade knot and a soap egg
// beside the candles. The sketch gives the candles their materials and lights.
import {
	type Geometry,
	mat4,
	math,
	type SketchContext,
	type Textures,
	type Vec3Like,
	vec3,
} from '@null3d/engine';
import { lathe, torusKnot } from '@null3d/geometry';

/** Each candle's place on the table, its height and its radius in meters, and whether it burns. */
export const CANDLES = [
	[-0.16, -0.05, 0.3, 0.06, true],
	[0.02, -0.16, 0.42, 0.07, true],
	[0.2, -0.02, 0.22, 0.055, true],
	[0.03, 0.02, 0.15, 0.05, false],
] as const;

/** The jade knot: its curve's radius and its tube's, in meters, and its place and turn on the table. */
export const KNOT = {
	radius: 0.045,
	tube: 0.014,
	position: [0.2, 0.062, 0.14],
	rotation: [0.38, 0.1, 0.05, 0.92],
} as const;

/** The soap egg: its radius in meters, how much taller than wide it is, and its place. */
export const EGG = { radius: 0.042, stretch: 1.3, position: [-0.22, 0.054, 0.105] } as const;

/** The box of the table that the pointer may lead the tea light over: lowest x, y, z, then highest. */
export const POINTER_AREA = [-0.45, 0, -0.1, 0.45, 0, 0.35] as const;

/** The height of the tea light's light above the table, inside its flame. */
export const TEA_LIGHT_HEIGHT = 0.055;
/** The radius of the tea light's cup. */
export const TEA_LIGHT_RADIUS = 0.022;
/**
 * How far the tea light's light keeps from the jade and the soap: a margin, so that a small change
 * to the loop, the light's height or the knot's place does not take the light inside.
 */
export const CLEARANCE = 0.004;

/**
 * The tea light's place on the table at scene time `t`, into `out`: a slow loop past the candles
 * that threads a gap in the jade knot and passes in front of the soap egg. The tea light's light
 * casts shadows, and a light inside a closed mesh that casts them lights nothing outside it, so the
 * room would go dark in the frame the light entered the jade or the soap. Its path keeps clear of
 * both only within a few millimeters of the light's height.
 */
export function teaLightPath(t: number, out: Vec3Like): Vec3Like {
	out[0] = 0.32 * Math.sin(t * 0.25);
	out[1] = 0;
	out[2] = 0.2 + 0.06 * Math.cos(t * 0.25);
	return out;
}

/** The longest move of the tea light between two checks against the closed meshes. */
const STEP = 0.002;
/** Scene seconds between two frames beyond which the tea light starts again from its loop. */
const GAP = 0.25;
/** How fast, in meters per second beyond its goal's own speed, the tea light catches up. */
const CATCH_UP = 0.5;
/** The side of a cell of the grid that routes the tea light round the solids, in meters. */
const CELL = 0.002;
/**
 * How far a cell's center keeps from every solid for a route to pass through the cell: half the
 * cell's diagonal, so that a straight move between two such cells that touch stays clear.
 */
const CELL_MARGIN = CELL * Math.SQRT1_2;
/** How many cells along its route the tea light looks ahead for the furthest one in sight. */
const LOOK = 32;
/** How far the tea light moves toward a cell of its route before it looks again. */
const LEG = 4 * STEP;
/**
 * How many cells the route's end may move before the route is counted again. The old route still
 * leads near the new end, and is counted again when it stops leading the light any nearer.
 */
const DRIFT = 8;
/** How far a goal inside a solid may move, in meters, before its target is found again. */
const CREEP = 1e-5;

/** A part of a solid: a tube of `radius` around the segment from `a` along `u`, with its bounds. */
interface Tube {
	a: Vec3Like;
	u: Vec3Like;
	radius: number;
	low: [number, number];
	high: [number, number];
}

/** A solid on the table: its tubes, and the bounds on the table that hold them all. */
interface Solid {
	tubes: Tube[];
	low: [number, number];
	high: [number, number];
}

/** A tube of `radius` around the segment from `a` to `b`. */
function tube(a: Vec3Like, b: Vec3Like, radius: number): Tube {
	const reach = radius + 1e-6;
	return {
		a: vec3.copy(vec3.create(), a),
		u: vec3.sub(vec3.create(), b, a),
		radius,
		low: [Math.min(a[0], b[0]) - reach, Math.min(a[2], b[2]) - reach],
		high: [Math.max(a[0], b[0]) + reach, Math.max(a[2], b[2]) + reach],
	};
}

/** A solid of the tubes that reach the light's height: the others can never hold the light. */
function solid(tubes: Tube[]): Solid {
	const near = tubes.filter(
		({ a, u, radius }) =>
			Math.min(a[1], a[1] + u[1]) - radius < TEA_LIGHT_HEIGHT &&
			Math.max(a[1], a[1] + u[1]) + radius > TEA_LIGHT_HEIGHT,
	);
	const low: [number, number] = [Infinity, Infinity];
	const high: [number, number] = [-Infinity, -Infinity];
	for (const part of near)
		for (let k = 0; k < 2; k++) {
			low[k] = Math.min(low[k] as number, part.low[k] as number);
			high[k] = Math.max(high[k] as number, part.high[k] as number);
		}
	return { tubes: near, low, high };
}

/** True when the place `x`, `z` lies outside the bounds `low` to `high`, grown by `margin`. */
function outside(x: number, z: number, low: number[], high: number[], margin: number): boolean {
	return (
		x < (low[0] as number) - margin ||
		x > (high[0] as number) + margin ||
		z < (low[1] as number) - margin ||
		z > (high[1] as number) + margin
	);
}

/** The place's offset across the table from the axis of the tube that `reach` last measured. */
const AWAY: [number, number] = [0, 0];
/** The place that a step of the tea light tries, and the place on its route that it heads for. */
const NEXT: [number, number] = [0, 0];
const AIM: [number, number] = [0, 0];

/**
 * The square of how far the tube `part`, grown by `margin`, reaches across the table from its axis
 * at the light's height, at the place `x`, `z`: 0 or less where the tube does not reach that
 * height. Leaves the place's offset from the axis in AWAY.
 */
function reach(part: Tube, x: number, z: number, margin: number): number {
	const { a, u } = part;
	const ay = TEA_LIGHT_HEIGHT - a[1];
	const length = vec3.squaredLength(u) || 1;
	const along = math.clamp(((x - a[0]) * u[0] + ay * u[1] + (z - a[2]) * u[2]) / length, 0, 1);
	AWAY[0] = x - a[0] - u[0] * along;
	AWAY[1] = z - a[2] - u[2] * along;
	const vy = ay - u[1] * along;
	const radius = part.radius + margin;
	return radius * radius - vy * vy;
}

/**
 * The square of the tube's reach, as `reach` measures it, when the tube `part`, grown by `margin`,
 * holds the place `x`, `z`, or 0 when it does not. The inside test and the push out both ask it, so
 * they agree on every place, even one that rounding puts on the surface itself.
 */
function holds(part: Tube, x: number, z: number, margin: number): number {
	const squared = reach(part, x, z, margin);
	return squared > 0 && AWAY[0] * AWAY[0] + AWAY[1] * AWAY[1] < squared * (1 - 1e-9) ? squared : 0;
}

/**
 * Keeps the tea light's light out of every closed mesh on the table that casts its shadows, while
 * the pointer leads it: the jade knot and the soap egg by the margin, and the candles by the tea
 * light's own radius, so that its cup rests against their wax. Each solid is made of tubes around
 * segments. The tea light moves in short steps and slides along any tube it meets, so it never
 * jumps across a solid. It heads straight for its goal while nothing stands between them, and
 * otherwise follows a route over a grid of free cells round the solids, so that no hollow of the
 * knot can hold it. A goal inside a solid gives way to the nearest place outside it.
 */
export class TeaLightGuard {
	private readonly solids: Solid[] = [];
	/** The light's place on the table after the frame before, that frame's goal and scene time. */
	private readonly place: [number, number] = [0, 0];
	private readonly goal: [number, number] = [0, 0];
	private time = Number.NaN;
	/**
	 * The goal that the light's target was found for, and the target: the goal, or the nearest free
	 * place to it.
	 */
	private readonly aimed: [number, number] = [Number.NaN, Number.NaN];
	private readonly target: [number, number] = [0, 0];
	/**
	 * The grid over the pointer's area and every solid's place on the table, with a closed cell more
	 * on each side: the place of its first open cell's center, and its columns and rows.
	 */
	private readonly x0: number;
	private readonly z0: number;
	private readonly columns: number;
	private readonly rows: number;
	/** The steps from a cell to the eight round it, in the grid's order: the straight ones first. */
	private readonly around: Int32Array;
	/** For each cell, 1 when a route may pass through it. */
	private readonly open: Uint8Array;
	/** For each cell, how many cells it lies from the route's end, or -1 when no route reaches it. */
	private readonly steps: Int32Array;
	private readonly queue: Int32Array;
	/**
	 * The open cell nearest the target, where routes end, or -1 before a route needs it, and the cell
	 * that `steps` counts from.
	 */
	private end = -1;
	private counted = -1;
	/** The cells ahead of the light on its route. */
	private readonly ahead = new Int32Array(LOOK + 1);

	constructor() {
		for (const [x, z, height, radius] of CANDLES)
			this.solids.push(solid([tube([x, 0, z], [x, height, z], radius + TEA_LIGHT_RADIUS)]));
		// The egg's tube holds the stretched sphere, with the sphere's radius.
		const [ex, ey, ez] = EGG.position;
		const half = EGG.radius * (EGG.stretch - 1);
		this.solids.push(
			solid([tube([ex, ey - half, ez], [ex, ey + half, ez], EGG.radius + CLEARANCE)]),
		);
		const line = knotCenterLine();
		const knot = line.slice(1).map((b, i) => tube(line[i] as Vec3Like, b, KNOT.tube + CLEARANCE));
		this.solids.push(solid(knot));

		// A goal near the pointer area's edge can lie nearest a free place just outside it.
		let x0: number = POINTER_AREA[0];
		let z0: number = POINTER_AREA[2];
		let x1: number = POINTER_AREA[3];
		let z1: number = POINTER_AREA[5];
		for (const { low, high } of this.solids) {
			x0 = Math.min(x0, low[0]);
			z0 = Math.min(z0, low[1]);
			x1 = Math.max(x1, high[0]);
			z1 = Math.max(z1, high[1]);
		}
		this.x0 = x0;
		this.z0 = z0;
		const columns = Math.ceil((x1 - x0) / CELL) + 3;
		this.columns = columns;
		this.rows = Math.ceil((z1 - z0) / CELL) + 3;
		this.around = Int32Array.of(
			1,
			-1,
			columns,
			-columns,
			columns + 1,
			columns - 1,
			1 - columns,
			-1 - columns,
		);
		const cells = columns * this.rows;
		this.open = new Uint8Array(cells);
		this.steps = new Int32Array(cells);
		this.queue = new Int32Array(cells);
		for (let j = 1; j < this.rows - 1; j++)
			for (let i = 1; i < columns - 1; i++) {
				const c = j * columns + i;
				this.open[c] = this.inside(this.cellX(c), this.cellZ(c), CELL_MARGIN) ? 0 : 1;
			}
		// A pocket that no route from the loop reaches, such as a speck between the knot's tubes,
		// takes no route.
		const start = teaLightPath(0, vec3.create());
		this.count(this.cellAt(start[0], start[2]), false);
		for (let c = 0; c < cells; c++) if ((this.steps[c] as number) < 0) this.open[c] = 0;
	}

	/**
	 * Moves `goal` in place to where the light reaches on its way there from its last place. In a
	 * frame it travels as far as the goal moved, and a little more to catch up after a solid held
	 * it, so it glides rather than jumps. The first frame, and a frame after a jump in scene time,
	 * start from the scripted place, which the loop keeps clear.
	 */
	follow(goal: Vec3Like, scripted: Vec3Like, t: number): Vec3Like {
		const { place, goal: last, target } = this;
		const dt = t - this.time;
		const fresh = !(dt >= 0 && dt < GAP);
		this.time = t;
		if (fresh) {
			place[0] = last[0] = scripted[0];
			place[1] = last[1] = scripted[2];
		}
		let budget = Math.hypot(goal[0] - last[0], goal[2] - last[1]) + (fresh ? 0 : CATCH_UP * dt);
		last[0] = goal[0];
		last[1] = goal[2];
		this.aimAt(goal[0], goal[2]);
		for (let leg = 0; leg < 1024 && budget > 0; leg++) {
			if (place[0] === target[0] && place[1] === target[1]) break;
			let used: number;
			if (this.clear(place, target[0], target[1]))
				used = this.slide(place, target[0], target[1], budget);
			else {
				this.route();
				used = this.slide(place, AIM[0], AIM[1], Math.min(budget, LEG));
			}
			if (used === 0) {
				// A route counted for an earlier end can stop short of the new one.
				if (this.counted === this.end) break;
				this.count(this.end);
			}
			budget -= used;
		}
		goal[0] = place[0];
		goal[1] = 0;
		goal[2] = place[1];
		return goal;
	}

	/**
	 * Finds where the light heads for the goal at `x`, `z`: the goal itself, or, for a goal inside a
	 * solid, where a slide toward it from the nearest open cell stops. That cell is the route's end;
	 * for a free goal, a route finds its end when it needs one.
	 */
	private aimAt(x: number, z: number): void {
		const { aimed, target } = this;
		if (x === aimed[0] && z === aimed[1]) return;
		const blocked = !this.free(x, z);
		// A goal inside a solid that creeps by less than a few microns keeps its target.
		if (blocked && this.end >= 0 && Math.hypot(x - aimed[0], z - aimed[1]) < CREEP) return;
		aimed[0] = x;
		aimed[1] = z;
		target[0] = x;
		target[1] = z;
		this.end = -1;
		if (!blocked) return;
		this.end = this.nearestOpen(x, z);
		target[0] = this.cellX(this.end);
		target[1] = this.cellZ(this.end);
		// The open cell lies within a few millimeters of the solid's surface near the goal.
		this.slide(target, x, z, 4 * CELL);
	}

	/**
	 * Finds, into AIM, the furthest cell in the light's sight along the route of fewest cells from
	 * the light to the route's end, looking a few centimeters ahead.
	 */
	private route(): void {
		const { place, steps, ahead, target } = this;
		if (this.end < 0) this.end = this.nearestOpen(target[0], target[1]);
		if (this.counted < 0 || this.cells(this.counted, this.end) > DRIFT) this.count(this.end);
		let start = this.start();
		// A count that stopped short of where the light has moved since is counted again.
		if (start < 0) {
			this.count(this.end);
			start = this.start();
		}
		if (start < 0) start = this.nearestOpen(place[0], place[1]);
		let length = 0;
		ahead[length++] = start;
		for (let c = start; length <= LOOK && (steps[c] as number) > 0; ) {
			c = this.downhill(c);
			ahead[length++] = c;
		}
		for (let k = length - 1; k >= 0; k--) {
			const c = ahead[k] as number;
			if (k > 0 && !this.clear(place, this.cellX(c), this.cellZ(c))) continue;
			AIM[0] = this.cellX(c);
			AIM[1] = this.cellZ(c);
			return;
		}
	}

	/**
	 * The cell round the light, in its sight, that lies fewest cells from the route's end, or -1 when
	 * the count reaches none.
	 */
	private start(): number {
		const { place, steps, columns, rows } = this;
		const ci = this.column(place[0]);
		const cj = this.row(place[1]);
		let start = -1;
		for (let j = Math.max(cj - 2, 1); j <= Math.min(cj + 2, rows - 2); j++)
			for (let i = Math.max(ci - 2, 1); i <= Math.min(ci + 2, columns - 2); i++) {
				const c = j * columns + i;
				const count = steps[c] as number;
				if (count < 0 || (start >= 0 && count >= (steps[start] as number))) continue;
				if (this.clear(place, this.cellX(c), this.cellZ(c))) start = c;
			}
		return start;
	}

	/**
	 * Counts, into `steps`, how many cells each open cell lies from the cell `from`. With `near`, the
	 * count stops a few cells past the first cell that it finds within two cells of the light.
	 */
	private count(from: number, near = true): void {
		const { steps, queue, place } = this;
		const light = this.cellAt(place[0], place[1]);
		let limit = near ? Number.POSITIVE_INFINITY : Number.MAX_SAFE_INTEGER;
		steps.fill(-1);
		steps[from] = 0;
		queue[0] = from;
		let tail = 1;
		for (let head = 0; head < tail; head++) {
			const c = queue[head] as number;
			const next = (steps[c] as number) + 1;
			if (next > limit) break;
			if (limit === Number.POSITIVE_INFINITY && this.cells(c, light) <= 2) limit = next + 4;
			for (let k = 0; k < 8; k++) {
				const n = this.beside(c, k);
				if (n < 0 || (steps[n] as number) >= 0) continue;
				steps[n] = next;
				queue[tail++] = n;
			}
		}
		this.counted = from;
	}

	/** The neighbour of cell `c` that lies one cell nearer the route's end. */
	private downhill(c: number): number {
		const { steps } = this;
		for (let k = 0; k < 8; k++) {
			const n = this.beside(c, k);
			if (n >= 0 && steps[n] === (steps[c] as number) - 1) return n;
		}
		return c;
	}

	/**
	 * The `k`th cell round cell `c`, when it is open, or -1. A step across a corner needs both cells
	 * beside it open.
	 */
	private beside(c: number, k: number): number {
		const { open, around } = this;
		const n = c + (around[k] as number);
		if (!open[n]) return -1;
		if (k >= 4 && !(open[c + (k % 2 === 0 ? 1 : -1)] && open[c + (k < 6 ? 1 : -1) * this.columns]))
			return -1;
		return n;
	}

	/** How many cells apart the cells `a` and `b` lie, counting a step across a corner as one. */
	private cells(a: number, b: number): number {
		const { columns } = this;
		return Math.max(
			Math.abs((a % columns) - (b % columns)),
			Math.abs(Math.floor(a / columns) - Math.floor(b / columns)),
		);
	}

	/** The open cell nearest to the place `x`, `z`. */
	private nearestOpen(x: number, z: number): number {
		const { open, columns, rows } = this;
		const ci = this.column(x);
		const cj = this.row(z);
		let best = -1;
		let nearest = Number.POSITIVE_INFINITY;
		let limit = Math.max(columns, rows);
		for (let r = 0; r <= limit; r++) {
			for (let j = Math.max(cj - r, 1); j <= Math.min(cj + r, rows - 2); j++) {
				const edge = j === cj - r || j === cj + r;
				for (let i = ci - r; i <= ci + r; i += edge || r === 0 ? 1 : 2 * r) {
					const c = j * columns + i;
					if (i < 1 || i >= columns - 1 || !open[c]) continue;
					const distance = Math.hypot(this.cellX(c) - x, this.cellZ(c) - z);
					if (distance < nearest) {
						nearest = distance;
						best = c;
					}
				}
			}
			// A cell on a later ring can still lie nearer, up to the ring at the found distance.
			if (best >= 0) limit = Math.min(limit, Math.ceil(nearest / CELL) + 1);
		}
		return best;
	}

	/**
	 * True when the straight move from `from` to `x`, `z` stays outside every solid, checked at
	 * places half a step apart.
	 */
	private clear(from: [number, number], x: number, z: number): boolean {
		const dx = x - from[0];
		const dz = z - from[1];
		const count = Math.ceil(Math.hypot(dx, dz) / (STEP / 2));
		for (let k = 1; k <= count; k++)
			if (!this.free(from[0] + (dx * k) / count, from[1] + (dz * k) / count)) return false;
		return true;
	}

	/**
	 * True when the light at `x`, `z` lies outside every solid. A place in an open cell is: the
	 * cell's center keeps half its diagonal from every solid.
	 */
	private free(x: number, z: number): boolean {
		const { columns, rows } = this;
		const i = Math.round((x - this.x0) / CELL) + 1;
		const j = Math.round((z - this.z0) / CELL) + 1;
		if (i > 0 && j > 0 && i < columns - 1 && j < rows - 1 && this.open[j * columns + i])
			return true;
		return !this.inside(x, z, 0);
	}

	/**
	 * Moves `place` toward `x`, `z` in steps, for at most `budget`, sliding along any solid that a
	 * step meets. A step that the pushes leave inside a solid, as in a narrow corner, is not taken.
	 * The slide ends with the step that reaches `x`, `z`: when a solid holds that place, each further
	 * step would land there and be pushed back to the same place, gaining only the goal's depth in
	 * the solid, so a goal a hair inside a surface would take millions of steps.
	 * Returns how far the steps tried to go.
	 */
	private slide(place: [number, number], x: number, z: number, budget: number): number {
		let used = 0;
		while (used < budget) {
			const dx = x - place[0];
			const dz = z - place[1];
			const left = Math.hypot(dx, dz);
			if (left === 0) break;
			const move = Math.min(STEP, left, budget - used);
			used += move;
			NEXT[0] = move === left ? x : place[0] + (dx * move) / left;
			NEXT[1] = move === left ? z : place[1] + (dz * move) / left;
			for (let round = 0; round < 4 && this.pushOut(NEXT, dx / left, dz / left); round++);
			if (this.free(NEXT[0], NEXT[1])) {
				place[0] = NEXT[0];
				place[1] = NEXT[1];
			}
			if (move === left) break;
		}
		return used;
	}

	/** True when a solid, grown by `margin`, holds the light at the place `x`, `z`. */
	private inside(x: number, z: number, margin: number): boolean {
		for (const { tubes, low, high } of this.solids) {
			if (outside(x, z, low, high, margin)) continue;
			for (const part of tubes) {
				if (outside(x, z, part.low, part.high, margin)) continue;
				if (holds(part, x, z, margin) > 0) return true;
			}
		}
		return false;
	}

	/**
	 * Pushes `place` across the table out of each tube that holds the light, straight away from the
	 * tube's axis, or back against the move `dx`, `dz` when the axis lies straight above or below.
	 * True when a tube held it.
	 */
	private pushOut(place: [number, number], dx: number, dz: number): boolean {
		let held = false;
		for (const { tubes, low, high } of this.solids) {
			if (outside(place[0], place[1], low, high, 0)) continue;
			for (const part of tubes) {
				const x = place[0];
				const z = place[1];
				if (outside(x, z, part.low, part.high, 0)) continue;
				const squared = holds(part, x, z, 0);
				if (squared === 0) continue;
				held = true;
				const vx = AWAY[0];
				const vz = AWAY[1];
				const level = Math.hypot(vx, vz);
				const nx = level > 1e-9 ? vx / level : -dx;
				const nz = level > 1e-9 ? vz / level : -dz;
				const push = Math.sqrt(squared) - (vx * nx + vz * nz);
				place[0] = x + nx * push;
				place[1] = z + nz * push;
			}
		}
		return held;
	}

	/** The column and the row of the grid nearest to `x` and to `z`, inside its closed edge. */
	private column(x: number): number {
		return math.clamp(Math.round((x - this.x0) / CELL) + 1, 1, this.columns - 2);
	}

	private row(z: number): number {
		return math.clamp(Math.round((z - this.z0) / CELL) + 1, 1, this.rows - 2);
	}

	/** The cell nearest to the place `x`, `z`. */
	private cellAt(x: number, z: number): number {
		return this.row(z) * this.columns + this.column(x);
	}

	/** The place on the table of cell `c`'s center. */
	private cellX(c: number): number {
		return this.x0 + ((c % this.columns) - 1) * CELL;
	}

	private cellZ(c: number): number {
		return this.z0 + (Math.floor(c / this.columns) - 1) * CELL;
	}
}

/** A pillar candle of `height` and `radius`: a rounded lip around a pool of melted wax. */
export function candleMesh(geometry: Geometry, height: number, radius: number) {
	const lip = Math.min(0.012, radius * 0.2);
	const points: [number, number][] = [
		[0, 0],
		[radius * 0.97, 0],
		[radius, 0.004],
		[radius, height - lip],
		[radius - lip * 0.4, height - lip * 0.2],
		[radius - lip, height],
		[radius - lip * 1.6, height - lip * 0.7],
		[radius * 0.55, height - lip],
		[0, height - lip * 1.1],
	];
	return geometry.fromArrays(lathe({ points, segments: 64 }));
}

/** A flame from its base at the origin: a teardrop, widest a fifth of the way up. */
export function flameMesh(geometry: Geometry) {
	const points: [number, number][] = [
		[0, 0],
		[0.007, 0.004],
		[0.011, 0.014],
		[0.009, 0.03],
		[0.004, 0.046],
		[0, 0.058],
	];
	return geometry.fromArrays(lathe({ points, segments: 24 }));
}

/** The wick under each flame: a short dark thread. */
export function wickMesh(geometry: Geometry) {
	return geometry.cylinder({ radiusTop: 0.0012, radiusBottom: 0.0015, height: 0.014 });
}

/** A walnut table's grain in sRGB: dark bands that wander along the planks, and their joints. */
function woodTexture(textures: Textures) {
	const size = 256;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const plank = Math.floor(x / 64);
			const along = y / size;
			const wave = Math.sin((x * 0.21 + plank * 7 + 3 * Math.sin(along * 9 + plank)) * 1.3);
			const grain = 0.75 + 0.18 * wave + 0.07 * Math.sin(y * 0.9 + x * 0.05);
			const joint = x % 64 < 1 ? 0.45 : 1;
			const at = (y * size + x) * 4;
			const shade = grain * joint;
			data.set([110 * shade, 70 * shade, 44 * shade, 255], at);
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
		anisotropy: 8,
	});
}

/** Fine grit for a pixel's place, from 0 to 1, in integer math so every machine draws it alike. */
function gritAt(x: number, y: number) {
	let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
	h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
	h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
	return ((h ^ (h >>> 15)) >>> 8) / 16777216;
}

/** A plaster wall's texture in sRGB: warm grey with soft blotches and fine grit. */
function plasterTexture(textures: Textures) {
	const size = 256;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const blotch = Math.sin(x * 0.05 + Math.sin(y * 0.04) * 2) * Math.sin(y * 0.06 + x * 0.01);
			const shade = 0.82 + 0.1 * blotch + 0.06 * gritAt(x, y);
			data.set([150 * shade, 124 * shade, 102 * shade, 255], (y * size + x) * 4);
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/** The room: a walnut table, and a plaster wall behind it that the flames light, fading with distance. */
export function room({ scene, geometry, materials, textures }: SketchContext) {
	scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 4 }),
		material: materials.standard({ map: woodTexture(textures), roughness: 0.55 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 2 }),
		material: materials.standard({ map: plasterTexture(textures), roughness: 0.95 }),
		position: [0, 1, -0.45],
		receiveShadows: true,
	});
}

/** How many rings and sides the jade knot's tube has. */
const KNOT_SEGMENTS = { tubularSegments: 200, radialSegments: 28 } as const;

/** The jade knot's mesh arrays. */
export function knotArrays() {
	const { radius, tube } = KNOT;
	return torusKnot({ radius, tube, ...KNOT_SEGMENTS });
}

/** The points of the knot's tube's center line in world space, one for each ring of the tube. */
export function knotCenterLine(): Vec3Like[] {
	const { positions, normals } = knotArrays();
	const world = mat4.compose(mat4.create(), KNOT.position, KNOT.rotation, [1, 1, 1]);
	const line: Vec3Like[] = [];
	for (let i = 0; i <= KNOT_SEGMENTS.tubularSegments; i++) {
		const v = i * (KNOT_SEGMENTS.radialSegments + 1) * 3;
		const point = vec3.create();
		for (let k = 0; k < 3; k++)
			point[k] = (positions[v + k] as number) - (normals[v + k] as number) * KNOT.tube;
		line.push(vec3.transformMat4(point, point, world));
	}
	return line;
}

/** A jade knot and a soap egg in front of the candles, whose light spreads under their surfaces. */
export function ornaments({ scene, geometry, materials }: SketchContext) {
	const shadows = { castShadows: true, receiveShadows: true };
	// Jade: deep green, and its thin tube lets the flames' light through. Green spreads furthest.
	scene.createMesh({
		mesh: geometry.fromArrays(knotArrays()),
		material: materials.standard({
			color: '#0f4a2a',
			roughness: 0.12,
			subsurfaceRadius: 0.02,
			subsurfaceColor: [0.3, 1, 0.55],
			diffuseTransmission: 0.5,
			diffuseTransmissionColor: '#2f9a5a',
		}),
		position: KNOT.position,
		rotation: KNOT.rotation,
		...shadows,
	});
	// Soap: a pale egg whose light spreads warm and wide, and wraps a little round to its dark side.
	scene.createMesh({
		mesh: geometry.sphere({ radius: EGG.radius, widthSegments: 48, heightSegments: 32 }),
		material: materials.standard({
			color: '#f6eee4',
			roughness: 0.35,
			subsurfaceRadius: 0.045,
			subsurfaceColor: [1, 0.78, 0.66],
			diffuseTransmission: 0.35,
			diffuseTransmissionColor: '#ffc89a',
		}),
		position: EGG.position,
		scale: [1, EGG.stretch, 1],
		...shadows,
	});
}
