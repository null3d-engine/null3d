// The baked light demo's bake: the light that reaches each texel of the light map, in the units of
// the ambient light, which the light map adds to. Three kinds reach a texel. The sun shines through
// the window where no box stands in the way. The sky shines through the window, summed over a grid
// of points across its opening. And the surfaces that the sun lights throw some of it back, from
// the points that a grid of the sun's rays through the window reaches. The bounce leaves out what
// stands between, which keeps it soft. The light that the walls pass on after that bounce lights
// every texel evenly.
import { BOXES, type Face, MATERIALS, ROOM, type Vec3, WINDOW } from './room';

/** One bake's light: toward the sun, the sun's light, and the sky's and the ground's light. */
export interface Daylight {
	/** The direction toward the sun, of length 1. */
	sun: Vec3;
	/** The light that the sun gives a surface that faces it. */
	sunLight: Vec3;
	/** The sky's light at its top and at the horizon, and the light of the ground outside. */
	zenith: Vec3;
	horizon: Vec3;
	ground: Vec3;
}

/** The grid of points across the window that the sky's light comes from, along z and along y. */
const SKY_GRID = [10, 8] as const;
/**
 * The sun's samples across a texel along each of its sides, so a texel at a shadow's edge takes
 * the share of it that the sun lights, and the filter draws the edge smooth rather than in steps.
 */
const SUN_GRID = 4;
/** The grid of the sun's rays through the window whose lit points throw light back. */
const BOUNCE_GRID = [10, 8] as const;
/**
 * The steepest look down, as the y of a direction, at which the ground outside takes the horizon's
 * light: the far ground fades into the haze. A sharp horizon would draw a step on the walls at
 * each row of the window's grid.
 */
const HAZE = 0.3;
/** The nearest that a bounce point counts as, in meters, so it lights no bright spot. */
const BOUNCE_NEAR = 0.5;
const [X0, WY0, WZ0] = [ROOM.min[0], WINDOW.y[0], WINDOW.z[0]];
const [WY, WZ] = [WINDOW.y[1] - WY0, WINDOW.z[1] - WZ0];
const LIMITS = BOXES.map(({ min, max }) => Float64Array.of(...min, ...max));

/** How far the ray from p along d goes before it enters box k, or Infinity past `far`. */
function boxDistance(k: number, p: Vec3, d: Vec3, far: number): number {
	const box = LIMITS[k] as Float64Array;
	let [near, end] = [1e-4, far];
	for (let i = 0; i < 3; i++) {
		const a = ((box[i] as number) - p[i]) / d[i];
		const b = ((box[i + 3] as number) - p[i]) / d[i];
		near = Math.max(near, Math.min(a, b));
		end = Math.min(end, Math.max(a, b));
	}
	return near <= end ? near : Number.POSITIVE_INFINITY;
}

/** Whether a box stands on the ray from p along d within `far`. */
function blocked(p: Vec3, d: Vec3, far: number): boolean {
	for (let k = 0; k < LIMITS.length; k++) if (boxDistance(k, p, d, far) < far) return true;
	return false;
}

/** Whether the ray from p along d leaves the room through the window, past every box. */
function open(p: Vec3, d: Vec3): boolean {
	const t = (X0 - p[0]) / d[0];
	const y = p[1] + t * d[1] - WY0;
	const z = p[2] + t * d[2] - WZ0;
	return t > 0 && y >= 0 && y <= WY && z >= 0 && z <= WZ && !blocked(p, d, Infinity);
}

/** A bounce point: its place, the normal of its surface, and the light that it throws. */
type Bounce = readonly [Vec3, Vec3, Vec3];

/** The points that the sun's rays through the window light, each with the light it throws back. */
function bouncePoints({ sun, sunLight }: Daylight): Bounce[] {
	const d: Vec3 = [-sun[0], -sun[1], -sun[2]];
	// Each ray carries the sun's light through its share of the window, which it crosses aslant.
	const area = (WY * WZ * d[0]) / (BOUNCE_GRID[0] * BOUNCE_GRID[1]);
	const points: Bounce[] = [];
	for (let i = 0; i < BOUNCE_GRID[0]; i++)
		for (let j = 0; j < BOUNCE_GRID[1]; j++) {
			const p: Vec3 = [
				X0,
				WY0 + ((j + 0.5) * WY) / BOUNCE_GRID[1],
				WZ0 + ((i + 0.5) * WZ) / BOUNCE_GRID[0],
			];
			// The ray ends on the first box that it enters, or on the wall that it leaves the room by.
			const walls = [0, 1, 2].map((a) => ((d[a] > 0 ? ROOM.max[a] : ROOM.min[a]) - p[a]) / d[a]);
			let [t, k] = [Math.min(...walls), -1];
			for (let b = 0; b < LIMITS.length; b++) {
				const near = boxDistance(b, p, d, t);
				if (near < t) [t, k] = [near, b];
			}
			const at = [0, 1, 2].map((a) => p[a] + t * d[a]);
			// The surface faces back along the axis of the bound that the ray meets.
			const box = LIMITS[k];
			const gaps = [0, 1, 2].map((a) =>
				box
					? Math.min(
							Math.abs((at[a] as number) - (box[a] as number)),
							Math.abs((at[a] as number) - (box[a + 3] as number)),
						)
					: Math.abs((walls[a] as number) - t),
			);
			const axis = gaps.indexOf(Math.min(...gaps));
			const normal = [0, 1, 2].map((a) => (a === axis ? -Math.sign(d[a]) : 0)) as unknown as Vec3;
			const material = box ? (BOXES[k]?.material ?? 0) : axis === 1 && d[1] < 0 ? 1 : 0;
			const color = MATERIALS[material]?.color ?? [0, 0, 0];
			points.push([
				at.map((x, a) => x + 0.01 * normal[a]) as unknown as Vec3,
				normal,
				[0, 1, 2].map((c) => sunLight[c] * color[c] * area) as unknown as Vec3,
			]);
		}
	return points;
}

/**
 * The light that the room's surfaces pass between them after the bounce that the bake follows,
 * spread evenly: the light that comes in through the window, times the share that the surfaces
 * throw on again and again, over the room's area. The sky's light counts from its first bounce,
 * and the sun's from its second.
 */
function fill({ sun, sunLight, zenith, horizon, ground }: Daylight): Vec3 {
	const [dx, dy, dz] = [0, 1, 2].map((a) => ROOM.max[a] - ROOM.min[a]) as [number, number, number];
	const [floor, area] = [dx * dz, 2 * (dx * dz + dx * dy + dy * dz)];
	const [plaster, oak] = [MATERIALS[0].color, MATERIALS[1].color];
	return [0, 1, 2].map((c) => {
		const kept = (floor * oak[c] + (area - floor) * plaster[c]) / area;
		const sky = Math.PI * ((zenith[c] + horizon[c]) / 4 + ground[c] / 2) * WY * WZ;
		const sunIn = sunLight[c] * WY * WZ * -sun[0] * kept;
		return ((sky + sunIn) * kept) / (area * (1 - kept));
	}) as unknown as Vec3;
}

/** The share of the texel around p, whose sides are du and dv, that the sun lights. */
function sunShare(p: Vec3, du: Vec3, dv: Vec3, sun: Vec3): number {
	const q: [number, number, number] = [0, 0, 0];
	let lit = 0;
	for (let a = 0; a < SUN_GRID; a++)
		for (let b = 0; b < SUN_GRID; b++) {
			const [s, t] = [(a + 0.5) / SUN_GRID - 0.5, (b + 0.5) / SUN_GRID - 0.5];
			for (let k = 0; k < 3; k++) q[k] = p[k] + s * du[k] + t * dv[k];
			if (open(q, sun)) lit++;
		}
	return lit / (SUN_GRID * SUN_GRID);
}

/** Adds the sky's light and the bounce that reach the point p, whose surface faces n, to `light`. */
function gather(
	day: Daylight,
	points: readonly Bounce[],
	p: Vec3,
	n: Vec3,
	light: Float64Array,
): void {
	const { zenith, horizon, ground } = day;
	const cell = (WY * WZ) / (SKY_GRID[0] * SKY_GRID[1]);
	const d: [number, number, number] = [0, 0, 0];
	for (let a = 0; a < SKY_GRID[0]; a++)
		for (let b = 0; b < SKY_GRID[1]; b++) {
			d[0] = X0 - p[0];
			d[1] = WY0 + ((b + 0.5) * WY) / SKY_GRID[1] - p[1];
			d[2] = WZ0 + ((a + 0.5) * WZ) / SKY_GRID[0] - p[2];
			const far = Math.hypot(d[0], d[1], d[2]);
			for (let i = 0; i < 3; i++) d[i] /= far;
			const toward = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
			if (toward <= 0 || d[0] >= 0 || blocked(p, d, far)) continue;
			const weight = (toward * -d[0] * cell) / (far * far);
			for (let c = 0; c < 3; c++) {
				const sky =
					d[1] > 0
						? horizon[c] + (zenith[c] - horizon[c]) * d[1]
						: horizon[c] + (ground[c] - horizon[c]) * Math.min(1, -d[1] / HAZE);
				light[c] += sky * weight;
			}
		}
	for (const [q, m, thrown] of points) {
		const [rx, ry, rz] = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
		const far = Math.hypot(rx, ry, rz);
		const toward = (n[0] * rx + n[1] * ry + n[2] * rz) / far;
		const from = -(m[0] * rx + m[1] * ry + m[2] * rz) / far;
		if (toward <= 0 || from <= 0) continue;
		const weight = (toward * from) / (Math.PI * Math.max(far * far, BOUNCE_NEAR * BOUNCE_NEAR));
		for (let c = 0; c < 3; c++) light[c] += thrown[c] * weight;
	}
}

/** The light of every texel of a light map `width` texels wide, four floats per texel. */
export function bake(
	faces: readonly Face[],
	width: number,
	height: number,
	day: Daylight,
): Float32Array {
	const out = new Float32Array(width * height * 4);
	const points = bouncePoints(day);
	const even = fill(day);
	const light = new Float64Array(3);
	const p: [number, number, number] = [0, 0, 0];
	const { sun, sunLight } = day;
	for (const { corner, u, v, normal, tile } of faces) {
		const [tx, ty, tw, th] = tile;
		const [du, dv] = [u.map((x) => x / tw), v.map((x) => x / th)] as unknown as [Vec3, Vec3];
		const facing = normal[0] * sun[0] + normal[1] * sun[1] + normal[2] * sun[2];
		// The texels of the margin take the light of the edge texels beside them.
		for (let j = -1; j <= th; j++)
			for (let i = -1; i <= tw; i++) {
				const s = (Math.min(Math.max(i, 0), tw - 1) + 0.5) / tw;
				const t = (Math.min(Math.max(j, 0), th - 1) + 0.5) / th;
				for (let a = 0; a < 3; a++) p[a] = corner[a] + s * u[a] + t * v[a] + 0.005 * normal[a];
				light.set(even);
				const lit = facing > 0 ? facing * sunShare(p, du, dv, sun) : 0;
				for (let c = 0; c < 3; c++) light[c] += sunLight[c] * lit;
				gather(day, points, p, normal, light);
				const at = ((ty + j) * width + tx + i) * 4;
				out[at] = light[0] as number;
				out[at + 1] = light[1] as number;
				out[at + 2] = light[2] as number;
				out[at + 3] = 1;
			}
	}
	return out;
}
