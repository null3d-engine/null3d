// The city stage's generated shapes: the ground around the river's channel, the channel itself,
// the suburbs' houses and their roofs. Everything here returns numbers and typed arrays only.
import { mulberry32 } from '../../lib/util.ts';
import { CITY_HALF, RIVER_HALF, riverZ } from '../world.ts';

/** How far the ground reaches from the middle on every side, in metres: past the haze. */
export const GROUND_HALF = 30000;
/** How far the river runs east and west of the middle, in metres, into the haze. */
export const RIVER_END = 6000;
/** The width of a column of the ground beyond the river's ends, in metres. */
const FAR_COLUMN = 2000;
/** Within this square the ground takes the buildings' shadows; beyond it the ground takes none. */
export const SHADOW_HALF = 1600;
/** The park's square, which the park stage draws itself: [minX, minZ, maxX, maxZ]. */
export const PARK_HOLE = [-60, 556, 160, 720] as const;
/** The hills' band, where the park stage's terrain rises: [minX, minZ, maxX, maxZ]. */
const HILLS = [-900, 740, 1100, 1720] as const;
/** The channel's floor below the ground, in metres. */
export const CHANNEL_DEPTH = 5.2;
/** The width of one column of the ground and the channel along x, in metres. */
const COLUMN = 25;

/** Plain mesh arrays, ready for `geometry.fromArrays`. */
export interface Arrays {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	indices: Uint32Array;
}

/** Collects quads and triangles, each with a flat normal from its winding. */
class Builder {
	private p: number[] = [];
	private n: number[] = [];
	private uv: number[] = [];
	private i: number[] = [];

	/** A triangle, counter-clockwise when seen from its front. */
	tri(a: readonly number[], b: readonly number[], c: readonly number[]) {
		this.face([a, b, c]);
	}

	/** A quad, counter-clockwise when seen from its front. */
	quad(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]) {
		this.face([a, b, c, d]);
	}

	private face(points: readonly (readonly number[])[]) {
		const [a, b, c] = points;
		const ux = b[0] - a[0];
		const uy = b[1] - a[1];
		const uz = b[2] - a[2];
		const vx = c[0] - a[0];
		const vy = c[1] - a[1];
		const vz = c[2] - a[2];
		let nx = uy * vz - uz * vy;
		let ny = uz * vx - ux * vz;
		let nz = ux * vy - uy * vx;
		const l = Math.hypot(nx, ny, nz) || 1;
		nx /= l;
		ny /= l;
		nz /= l;
		const base = this.p.length / 3;
		for (const q of points) {
			this.p.push(q[0], q[1], q[2]);
			this.n.push(nx, ny, nz);
			// Texture coordinates from the place, which the custom surfaces do not read.
			this.uv.push(q[0] / 100, (q[2] + q[1]) / 100);
		}
		for (let k = 1; k + 1 < points.length; k++) this.i.push(base, base + k, base + k + 1);
	}

	get empty() {
		return this.i.length === 0;
	}

	arrays(): Arrays {
		return {
			positions: new Float32Array(this.p),
			normals: new Float32Array(this.n),
			uvs: new Float32Array(this.uv),
			indices: new Uint32Array(this.i),
		};
	}
}

/** The column edges along the river, with the edges that the ground's parts need. */
function columns(): number[] {
	const xs = new Set<number>();
	for (let x = -RIVER_END; x <= RIVER_END; x += COLUMN) xs.add(x);
	for (const x of [-SHADOW_HALF, SHADOW_HALF, PARK_HOLE[0], PARK_HOLE[2]]) xs.add(x);
	return [...xs].sort((a, b) => a - b);
}

const northBank = (x: number) => riverZ(x) - RIVER_HALF;
const southBank = (x: number) => riverZ(x) + RIVER_HALF;

/**
 * The ground at y = 0, on both sides of the river, without the park's square. The part near the
 * middle takes shadows; the part beyond it takes none, so the sun's shadows reach only as far as
 * the city.
 */
export function groundArrays(): { near: Arrays; far: Arrays } {
	const near = new Builder();
	const far = new Builder();
	const xs = columns();
	const G = GROUND_HALF;
	const S = SHADOW_HALF;
	for (let k = 0; k + 1 < xs.length; k++) {
		const x0 = xs[k];
		const x1 = xs[k + 1];
		const nearColumn = x0 >= -S && x1 <= S;
		const inPark = x0 >= PARK_HOLE[0] && x1 <= PARK_HOLE[2];
		// Each strip runs from one z to the next; the river's banks bend with it.
		const strip = (z0: (x: number) => number, z1: (x: number) => number, isNear: boolean) => {
			const b = isNear ? near : far;
			b.quad([x0, 0, z0(x0)], [x0, 0, z1(x0)], [x1, 0, z1(x1)], [x1, 0, z0(x1)]);
		};
		const at = (z: number) => () => z;
		// North of the river.
		strip(at(-G), at(-S), false);
		strip(at(-S), northBank, nearColumn);
		// South of the river, with the park's square left open.
		strip(southBank, at(PARK_HOLE[1]), nearColumn);
		if (!inPark) strip(at(PARK_HOLE[1]), at(PARK_HOLE[3]), nearColumn);
		strip(at(PARK_HOLE[3]), at(S), nearColumn);
		strip(at(S), at(G), false);
	}
	// Beyond the river's ends the ground runs on whole, in wide columns.
	for (const side of [-1, 1]) {
		for (let x = RIVER_END; x < G; x += FAR_COLUMN) {
			const x0 = side < 0 ? -x - FAR_COLUMN : x;
			const x1 = x0 + FAR_COLUMN;
			far.quad([x0, 0, -G], [x0, 0, G], [x1, 0, G], [x1, 0, -G]);
		}
	}
	return { near: near.arrays(), far: far.arrays() };
}

/** The river's channel: a stone wall down each bank and a flat bed between them. */
export function channelArrays(): Arrays {
	const b = new Builder();
	const xs = columns();
	const D = -CHANNEL_DEPTH;
	for (let k = 0; k + 1 < xs.length; k++) {
		const x0 = xs[k];
		const x1 = xs[k + 1];
		const n0 = northBank(x0);
		const n1 = northBank(x1);
		const s0 = southBank(x0);
		const s1 = southBank(x1);
		// The north wall faces south, into the river, and the south wall faces north.
		b.quad([x0, 0, n0], [x0, D, n0], [x1, D, n1], [x1, 0, n1]);
		b.quad([x1, 0, s1], [x1, D, s1], [x0, D, s0], [x0, 0, s0]);
		b.quad([x0, D, n0], [x0, D, s0], [x1, D, s1], [x1, D, n1]);
	}
	// A wall closes each end, where the ground runs on whole.
	const e = RIVER_END;
	b.quad([e, 0, southBank(e)], [e, 0, northBank(e)], [e, D, northBank(e)], [e, D, southBank(e)]);
	b.quad([-e, 0, northBank(-e)], [-e, 0, southBank(-e)], [-e, D, southBank(-e)], [-e, D, northBank(-e)]);
	return b.arrays();
}

/** The river's middle line, west to east, for the water add-on. */
export function riverMiddle(): [number, number][] {
	const out: [number, number][] = [];
	for (let x = -RIVER_END; x <= RIVER_END; x += 40) out.push([x, riverZ(x)]);
	return out;
}

/** The pond's shore: a circle of points, in order round it. */
export function circleShore(centre: readonly [number, number], radius: number, points = 40): [number, number][] {
	const out: [number, number][] = [];
	for (let k = 0; k < points; k++) {
		const a = (k / points) * Math.PI * 2;
		out.push([centre[0] + Math.cos(a) * radius, centre[1] + Math.sin(a) * radius]);
	}
	return out;
}

/**
 * Whether a 160 m cell of the suburbs is a park. The ground's shader paints the same parks with
 * the same integer hash.
 */
export function suburbPark(x: number, z: number): boolean {
	const cx = Math.floor(x / 160);
	const cz = Math.floor(z / 160);
	const h = Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663);
	return (h & 1023) > 880;
}

/** Eight numbers per house: x, z, width, depth, height, a quarter turn (0 or 1), roof kind, seed. */
export const HOUSE_STRIDE = 8;

/**
 * The suburbs' houses: up to four on each block between the suburbs' streets, thinning with the
 * distance from the middle. `reach` is the farthest a house stands, and `share` the part of the lots
 * that the preset fills.
 */
export function houseRows(reach: number, share: number): Float32Array {
	const rand = mulberry32(0x40e5e);
	const out: number[] = [];
	const edge = CITY_HALF + 30;
	const r2 = reach * reach;
	for (let bx = -reach; bx < reach; bx += 40) {
		for (let bz = -reach; bz < reach; bz += 40) {
			for (const ox of [-8.5, 8.5]) {
				for (const oz of [-8.5, 8.5]) {
					// Every lot draws its random numbers, so each preset keeps the same houses in the
					// same places and a richer preset only adds more.
					const keep = rand();
					const w = 8 + rand() * 5;
					const d = 8 + rand() * 5;
					const tall = rand();
					const turn = rand() < 0.5 ? 1 : 0;
					const roof = rand();
					const seed = rand();
					const x = bx + 20 + ox;
					const z = bz + 20 + oz;
					const dist2 = x * x + z * z;
					if (dist2 > r2) continue;
					if (Math.abs(x) < edge && Math.abs(z) < edge) continue;
					if (Math.abs(z - riverZ(x)) < RIVER_HALF + 14) continue;
					if (x > PARK_HOLE[0] - 12 && x < PARK_HOLE[2] + 12 && z > PARK_HOLE[1] - 12 && z < PARK_HOLE[3] + 12) continue;
					if (x > HILLS[0] && x < HILLS[2] && z > HILLS[1] && z < HILLS[3]) continue;
					if (suburbPark(x, z)) continue;
					const density = Math.min(1, 1.2 - Math.sqrt(dist2) / (reach * 1.15));
					if (keep > density * share) continue;
					const h = tall < 0.06 ? 13 + tall * 60 : 4.5 + tall * 4.5;
					out.push(x, z, w, d, h, turn, roof, seed);
				}
			}
		}
	}
	return new Float32Array(out);
}

/**
 * A gable roof one metre wide, deep and high, its ridge along x at the top and its eaves at y = 0.
 * An instance's scale sizes it over its house.
 */
export function gableArrays(): Arrays {
	const b = new Builder();
	b.quad([-0.5, 0, -0.5], [-0.5, 1, 0], [0.5, 1, 0], [0.5, 0, -0.5]);
	b.quad([0.5, 0, 0.5], [0.5, 1, 0], [-0.5, 1, 0], [-0.5, 0, 0.5]);
	b.tri([0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, 0]);
	b.tri([-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0]);
	return b.arrays();
}
