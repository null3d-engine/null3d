// How close a demo's baked bounce light comes to exact light, for `bun tools/bake-grid.ts --check`.
// It takes points on the demo's own surfaces and follows light from each through every bounce, with
// the bake's colors and layers under the same white sky. Then it reads the grid at those points as a
// pixel does. Only a bake with `?bake-check` in its address loads this module.
import type { BakeProbesOptions, LightProbeGridData, SketchContext } from '@null3d/engine';
import type { BounceCheck, BounceChecks } from './bounce-grid-words';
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
/** The most that a wall in a lane leans from upright, as a sine, and the lane's greatest width in meters. */
const UPRIGHT = 0.3;
const LANE = 8;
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

/**
 * The green light that `grid` gives the surface at `point` under a white sky, as the shader reads it:
 * the sky's own, and the bounced light.
 */
export function gridLight(
	grid: Grid,
	point: ArrayLike<number>,
	normal: ArrayLike<number>,
): { sky: number; bounce: number } {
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
	return { sky: Math.min(1, Math.max(0, sky)), bounce: Math.max(0, bounce) / Math.PI };
}

/**
 * Compares `grids`, live grids of one placement, with exact light at points on the scene's surfaces
 * among their probes.
 */
export function checkBounce(
	scene: Scene,
	grids: readonly Grid[],
	options: Pick<BakeProbesOptions, 'albedo' | 'box' | 'layers' | 'distance'>,
): BounceChecks {
	const { layers, box, albedo } = options;
	// A ray that reaches this far counts as the sky, as in the bake.
	const distance =
		options.distance ?? Math.hypot(...box.max.map((v, k) => v - (box.min[k] as number)));
	const first = grids[0] as Grid;
	const next = random(SEED);
	const cast = (rays: Float32Array) => {
		const count = rays.length / 6;
		const hits = {
			distances: new Float32Array(count),
			objects: new Array(count).fill(null),
			instances: new Int32Array(count),
			points: new Float32Array(count * 3),
			normals: new Float32Array(count * 3),
		};
		const backs = new Uint8Array(count);
		scene.raycastBatchFaces(rays, { layers, maxDistance: distance }, hits, backs);
		/** The green share that the surface of ray `s` sends on, of the sky's own light or of later light. */
		const colorOf = (s: number, fromSky: boolean) =>
			albedo?.(
				hits.objects[s],
				hits.instances[s] as number,
				hits.normals.subarray(s * 3, s * 3 + 3),
				fromSky,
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
		const hits = cast(rays);
		for (let s = 0; s < POINTS && points.length < POINTS * 3; s++) {
			if ((hits.distances[s] as number) < 0 || hits.backs[s] !== 0) continue;
			const point = hits.points.subarray(s * 3, s * 3 + 3);
			// Half a spacing past the last probes, where the grid still lights at its full strength.
			const inside = point.every((v, k) => {
				const place = (v - (origin[k] as number)) / (spacing[k] as number);
				return place > -0.5 && place < (counts[k] as number) - 0.5;
			});
			if (!inside || hits.colorOf(s, true) === 0) continue;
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
		// The share of the sky's light that a path carries to its point where its next ray reaches the
		// sky, and where it meets one more surface.
		let ends = new Float32Array(size).fill(1);
		let keeps = ends.slice();
		let rays = new Float32Array(size * 6);
		for (let s = 0; s < size; s++) {
			const point = (owner[s] as number) * 3;
			for (let k = 0; k < 3; k++)
				rays[s * 6 + k] = (at[point + k] as number) + (facing[point + k] as number) * LIFT;
			aim(rays, s * 6, facing, point, next);
		}
		for (let met = 0; met <= MOST_MET && size > 0; met++) {
			const hits = cast(rays);
			let left = 0;
			const owners = new Int32Array(size);
			const lits = new Float32Array(size);
			const kept = new Float32Array(size);
			const onward = rays.slice();
			for (let s = 0; s < size; s++) {
				const sum = (owner[s] as number) * 3 + Math.min(met, 2);
				if ((hits.distances[s] as number) < 0) {
					sums[sum] = (sums[sum] as number) + (ends[s] as number);
					continue;
				}
				const keep = hits.backs[s] ? 0 : (keeps[s] as number);
				const lit = keep * hits.colorOf(s, true);
				const on = keep * Math.min(hits.colorOf(s, false), 1);
				if (lit < 1e-4 && on < 1e-4) continue;
				owners[left] = owner[s] as number;
				lits[left] = lit;
				kept[left] = on;
				for (let k = 0; k < 3; k++)
					onward[left * 6 + k] =
						(hits.points[s * 3 + k] as number) + (hits.normals[s * 3 + k] as number) * LIFT;
				aim(onward, left * 6, hits.normals, s * 3, next);
				left++;
			}
			[owner, ends, keeps, rays, size] = [owners, lits, kept, onward.slice(0, left * 6), left];
		}
	}

	// A point stands in a lane where a wall faces its own wall close by.
	const ahead = new Float32Array(total * 6);
	for (let p = 0; p < total; p++)
		for (let k = 0; k < 3; k++) {
			const n = facing[p * 3 + k] as number;
			ahead[p * 6 + k] = (at[p * 3 + k] as number) + n * LIFT;
			ahead[p * 6 + 3 + k] = n;
		}
	const across = cast(ahead);
	const inLane = (p: number) =>
		Math.abs(facing[p * 3 + 1] as number) < UPRIGHT &&
		Math.abs(across.normals[p * 3 + 1] as number) < UPRIGHT &&
		across.backs[p] === 0 &&
		(across.distances[p] as number) >= 0 &&
		(across.distances[p] as number) < LANE;

	const group = (holds: (p: number, sky: number) => boolean): BounceCheck => {
		const sum = {
			points: 0,
			sky: 0,
			once: 0,
			later: 0,
			grids: grids.map(() => ({ sky: 0, bounce: 0, error: 0 })),
		};
		for (let p = 0; p < total; p++) {
			const [sky, once, later] = [0, 1, 2].map((k) => (sums[p * 3 + k] as number) / PATHS) as [
				number,
				number,
				number,
			];
			if (!holds(p, sky)) continue;
			sum.points++;
			sum.sky += sky;
			sum.once += once;
			sum.later += later;
			for (const [g, grid] of grids.entries()) {
				const light = gridLight(
					grid,
					at.subarray(p * 3, p * 3 + 3),
					facing.subarray(p * 3, p * 3 + 3),
				);
				const held = sum.grids[g] as (typeof sum.grids)[0];
				held.sky += light.sky;
				held.bounce += light.bounce;
				held.error += Math.abs(light.bounce - once - later);
			}
		}
		const count = Math.max(sum.points, 1);
		return {
			points: sum.points,
			sky: sum.sky / count,
			once: sum.once / count,
			later: sum.later / count,
			grids: sum.grids.map(({ sky, bounce, error }) => ({
				sky: sky / count,
				bounce: bounce / count,
				error: error / Math.max(sum.once + sum.later, 1e-9),
			})),
		};
	};
	return {
		all: group(() => true),
		narrow: group((_, sky) => sky <= NARROW),
		lane: group(inLane),
	};
}
