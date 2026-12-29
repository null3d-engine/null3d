// How close a demo's baked bounce light comes to exact light, for `bun tools/bake-grid.ts --check`.
// It takes points on the demo's own surfaces and follows light from each through every bounce, with
// the bake's colors and layers under the same white sky. Then it reads the grid at those points as a
// pixel does. Only a bake with `?bake-check` in its address loads this module.
import type { BakeProbesOptions, LightProbeGridData, SketchContext } from '@null3d/engine';
import type { BounceCheck } from './bounce-grid-words';
import { random } from './procedural';

/** The points compared, the paths that leave each one, and the surfaces that a path may meet. */
const POINTS = 500;
const PATHS = 256;
const MOST_MET = 24;
/** The rays of one batch, so a step of the check stays short. */
const BATCH = 1 << 15;
/** How far above its surface a ray starts, in meters. */
const LIFT = 0.01;
/** The most of the sky that a point sees which counts as standing in a narrow place. */
const NARROW = 0.25;
const SEED = 1931;

type Scene = SketchContext['scene'];
/** What the check reads of a grid. */
type Grid = Pick<
	LightProbeGridData,
	'origin' | 'spacing' | 'counts' | 'coefficients' | 'validity' | 'skyVisibility'
>;

/** A cosine-spread direction about the unit normal at `n` in `normals`, into `rays` at `at`. */
function aim(rays: Float32Array, at: number, normals: Float32Array, n: number, next: () => number) {
	const [nx, ny, nz] = normals.subarray(n, n + 3) as unknown as [number, number, number];
	const across = Math.sqrt(next());
	const turn = 2 * Math.PI * next();
	const [u, v] = [across * Math.cos(turn), across * Math.sin(turn)];
	const w = Math.sqrt(Math.max(0, 1 - across * across));
	const side = nz >= 0 ? 1 : -1;
	const a = -1 / (side + nz);
	const b = nx * ny * a;
	rays[at + 3] = u * (1 + side * nx * nx * a) + v * b + w * nx;
	rays[at + 4] = u * side * b + v * (side + ny * ny * a) + w * ny;
	rays[at + 5] = -u * side * nx - v * ny + w * nz;
}

/** The green light that `grid` gives the surface at `point` under a white sky, as the shader reads it. */
export function gridLight(grid: Grid, point: ArrayLike<number>, normal: ArrayLike<number>): number {
	const { origin, spacing, counts, coefficients, skyVisibility } = grid;
	const at = [0, 1, 2].map((k) => {
		const place = ((point[k] as number) - (origin[k] as number)) / (spacing[k] as number);
		return Math.min(Math.max(place + (normal[k] as number) / 2, 0), (counts[k] as number) - 1);
	});
	let bounce = 0;
	let sky = 0;
	for (let corner = 0; corner < 8; corner++) {
		let weight = 1;
		let probe = 0;
		for (let k = 2; k >= 0; k--) {
			const low = Math.floor(at[k] as number);
			const side = (corner >> k) & 1;
			const past = (at[k] as number) - low;
			weight *= side ? past : 1 - past;
			probe = probe * (counts[k] as number) + Math.min(low + side, (counts[k] as number) - 1);
		}
		// The numbers of a probe run along y, z and x after the first.
		const linear = (values: Float32Array, first: number, step: number) =>
			(values[first + step] as number) * (normal[1] as number) +
			(values[first + 2 * step] as number) * (normal[2] as number) +
			(values[first + 3 * step] as number) * (normal[0] as number);
		const green = probe * 12 + 1;
		bounce +=
			weight *
			((coefficients[green] as number) * 0.886227 + 1.023328 * linear(coefficients, green, 3));
		sky += weight * ((skyVisibility[probe * 4] as number) + linear(skyVisibility, probe * 4, 1));
	}
	return Math.max(0, bounce) / Math.PI + Math.min(1, Math.max(0, sky));
}

/**
 * Compares `grids`, live grids of one placement, with exact light at points on the scene's surfaces
 * inside them: over all the points, and over those that see little of the sky.
 */
export function checkBounce(
	scene: Scene,
	grids: readonly Grid[],
	options: Pick<BakeProbesOptions, 'albedo' | 'layers' | 'distance'>,
): { all: BounceCheck; narrow: BounceCheck } {
	const { layers, distance, albedo } = options;
	const first = grids[0] as Grid;
	const next = random(SEED);
	const cast = (rays: Float32Array, reach: number | undefined) => {
		const count = rays.length / 6;
		const hits = {
			distances: new Float32Array(count),
			objects: new Array(count).fill(null),
			instances: new Int32Array(count),
			points: new Float32Array(count * 3),
			normals: new Float32Array(count * 3),
		};
		const backs = new Uint8Array(count);
		scene.raycastBatchFaces(rays, { layers, maxDistance: reach }, hits, backs);
		const colorOf = (s: number) =>
			albedo?.(
				hits.objects[s],
				hits.instances[s] as number,
				hits.normals.subarray(s * 3, s * 3 + 3),
			)?.[1] ?? 0;
		return { ...hits, backs, colorOf };
	};

	// The points: where one ray from each of many open probes meets a surface inside the box.
	const points: number[] = [];
	const normals: number[] = [];
	const { origin, spacing, counts, validity } = first;
	for (let round = 0; round < 40 && points.length < POINTS * 3; round++) {
		const rays = new Float32Array(POINTS * 6);
		for (let s = 0; s < POINTS; s++) {
			let probe = Math.floor(next() * validity.length);
			while (validity[probe] === 0) probe = Math.floor(next() * validity.length);
			const steps = [
				probe % counts[0],
				Math.floor(probe / counts[0]) % counts[1],
				Math.floor(probe / (counts[0] * counts[1])),
			];
			for (let k = 0; k < 3; k++)
				rays[s * 6 + k] = (origin[k] as number) + (steps[k] as number) * (spacing[k] as number);
			const [up, turn] = [next() * 2 - 1, 2 * Math.PI * next()];
			const across = Math.sqrt(1 - up * up);
			rays.set([across * Math.cos(turn), up, across * Math.sin(turn)], s * 6 + 3);
		}
		const hits = cast(rays, distance);
		for (let s = 0; s < POINTS && points.length < POINTS * 3; s++) {
			if ((hits.distances[s] as number) < 0 || hits.backs[s] !== 0) continue;
			const point = hits.points.subarray(s * 3, s * 3 + 3);
			const inside = point.every(
				(v, k) =>
					v >= (origin[k] as number) &&
					v <= (origin[k] as number) + ((counts[k] as number) - 1) * (spacing[k] as number),
			);
			if (!inside || hits.colorOf(s) === 0) continue;
			points.push(...point);
			normals.push(...hits.normals.subarray(s * 3, s * 3 + 3));
		}
	}
	const total = points.length / 3;
	const at = new Float32Array(points);
	const facing = new Float32Array(normals);

	// Three sums for each point: the sky's own light, that of one bounce, and that of every later one.
	const sums = new Float64Array(total * 3);
	for (let from = 0; from < total * PATHS; from += BATCH) {
		let size = Math.min(BATCH, total * PATHS - from);
		let owner = Int32Array.from({ length: size }, (_, s) => Math.floor((from + s) / PATHS));
		let keeps = new Float32Array(size).fill(1);
		let rays = new Float32Array(size * 6);
		for (let s = 0; s < size; s++) {
			const point = (owner[s] as number) * 3;
			for (let k = 0; k < 3; k++)
				rays[s * 6 + k] = (at[point + k] as number) + (facing[point + k] as number) * LIFT;
			aim(rays, s * 6, facing, point, next);
		}
		for (let met = 0; met <= MOST_MET && size > 0; met++) {
			const hits = cast(rays, distance);
			let left = 0;
			const [owners, kept, onward] = [new Int32Array(size), new Float32Array(size), rays.slice()];
			for (let s = 0; s < size; s++) {
				const sum = (owner[s] as number) * 3 + Math.min(met, 2);
				if ((hits.distances[s] as number) < 0) {
					sums[sum] = (sums[sum] as number) + (keeps[s] as number);
					continue;
				}
				const keep = hits.backs[s] ? 0 : (keeps[s] as number) * hits.colorOf(s);
				if (keep < 1e-4) continue;
				owners[left] = owner[s] as number;
				kept[left] = keep;
				for (let k = 0; k < 3; k++)
					onward[left * 6 + k] =
						(hits.points[s * 3 + k] as number) + (hits.normals[s * 3 + k] as number) * LIFT;
				aim(onward, left * 6, hits.normals, s * 3, next);
				left++;
			}
			[owner, keeps, rays, size] = [owners, kept, onward.slice(0, left * 6), left];
		}
	}

	const group = (limit: number): BounceCheck => {
		const sum = {
			points: 0,
			sky: 0,
			once: 0,
			exact: 0,
			grids: grids.map(() => ({ light: 0, error: 0 })),
		};
		for (let p = 0; p < total; p++) {
			const [sky, once, more] = [0, 1, 2].map((k) => (sums[p * 3 + k] as number) / PATHS) as [
				number,
				number,
				number,
			];
			if (sky > limit) continue;
			sum.points++;
			sum.sky += sky;
			sum.once += sky + once;
			sum.exact += sky + once + more;
			for (const [g, grid] of grids.entries()) {
				const light = gridLight(
					grid,
					at.subarray(p * 3, p * 3 + 3),
					facing.subarray(p * 3, p * 3 + 3),
				);
				const held = sum.grids[g] as { light: number; error: number };
				held.light += light;
				held.error += Math.abs(light - (sky + once + more));
			}
		}
		const count = Math.max(sum.points, 1);
		return {
			points: sum.points,
			sky: sum.sky / count,
			once: sum.once / count,
			exact: sum.exact / count,
			grids: sum.grids.map(({ light, error }) => ({
				light: light / count,
				error: error / Math.max(sum.exact, 1e-9),
			})),
		};
	};
	return { all: group(1), narrow: group(NARROW) };
}
