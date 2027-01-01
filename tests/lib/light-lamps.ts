// The scene's lamps for the light tracer. A point or spot light lights a surface from one place, by the
// engine's own formula, which the scene hands in. A rectangle or a tube lights it from many
// directions, so the tracer picks one point of it at a time, where the engine takes the whole light
// at once.
import {
	LIGHT_KIND_POINT,
	LIGHT_KIND_SPOT,
	LIGHT_KIND_TUBE,
} from '../../packages/engine/src/generated/core.ts';

type Place = readonly [number, number, number];

/** A lamp as the engine's probe bake reads it (`ProbeLamp`), its color already times its intensity. */
export interface TracedLamp {
	readonly kind: number;
	readonly color: Place;
	readonly position: Place;
	readonly forward: Place;
	readonly xAxis: Place;
	readonly yAxis: Place;
	readonly range: number;
	readonly decay: number;
	readonly angle: number;
	readonly penumbra: number;
	readonly width: number;
	readonly height: number;
	readonly radius: number;
}

/**
 * The engine's `lampIrradiance`: writes the light of a lamp on a surface at a point with a unit normal, and
 * returns false where the surface takes none.
 */
export type LampIrradiance = (
	lamp: TracedLamp,
	px: number,
	py: number,
	pz: number,
	nx: number,
	ny: number,
	nz: number,
	out: Float32Array,
) => boolean;

/** One lamp's light on its way to a point. */
export interface LampLight {
	/** The light on a surface that faces it, over the chance that the tracer picked this one. */
	light: readonly [number, number, number];
	/** The distance to the lamp, in meters. */
	reach: number;
	/** True for a rectangle or a tube, whose picked point lies on its face. */
	area: boolean;
}

const own = new Float32Array(3);
const strengths: number[] = [];

const strength = (lamp: TracedLamp, x: number, y: number, z: number): number => {
	const distance = Math.hypot(lamp.position[0] - x, lamp.position[1] - y, lamp.position[2] - z);
	if (!(distance < lamp.range)) return 0;
	const area =
		lamp.kind === LIGHT_KIND_POINT || lamp.kind === LIGHT_KIND_SPOT
			? 1
			: lamp.width * (lamp.kind === LIGHT_KIND_TUBE ? 2 * lamp.radius : lamp.height);
	return ((lamp.color[0] + lamp.color[1] + lamp.color[2]) * area) / Math.max(distance ** 2, 0.01);
};

/**
 * Picks one of the lamps that reach the point at `at` of `points`, nearer and brighter ones more
 * often, and a point on it. Writes the unit direction toward it into `way` and returns its light,
 * or undefined where the pick gives none.
 */
export function pickLampLight(
	lamps: readonly TracedLamp[],
	irradiance: LampIrradiance,
	points: Float64Array,
	at: number,
	random: () => number,
	way: Float64Array,
): LampLight | undefined {
	const [x, y, z] = [points[at], points[at + 1], points[at + 2]] as [number, number, number];
	let all = 0;
	for (const [k, lamp] of lamps.entries()) {
		strengths[k] = strength(lamp, x, y, z);
		all += strengths[k] as number;
	}
	if (!(all > 0)) return undefined;
	let left = random() * all;
	let picked = -1;
	for (let k = 0; k < lamps.length; k++) {
		if (!((strengths[k] as number) > 0)) continue;
		picked = k;
		left -= strengths[k] as number;
		if (left < 0) break;
	}
	const lamp = lamps[picked] as TracedLamp;
	const chance = (strengths[picked] as number) / all;
	if (lamp.kind === LIGHT_KIND_POINT || lamp.kind === LIGHT_KIND_SPOT) {
		const reach = toward(lamp.position, x, y, z, way);
		// The engine's own formula, for a surface that faces the lamp.
		const [dx, dy, dz] = [way[0], way[1], way[2]] as [number, number, number];
		if (!irradiance(lamp, x, y, z, dx, dy, dz, own)) return undefined;
		return {
			light: [0, 1, 2].map((c) => (own[c] as number) / chance) as never,
			reach,
			area: false,
		};
	}
	return areaLight(lamp, x, y, z, chance, random, way);
}

/** Writes the unit direction from a point to `place` and returns the distance. */
function toward(
	place: readonly [number, number, number],
	x: number,
	y: number,
	z: number,
	way: Float64Array,
): number {
	const [dx, dy, dz] = [place[0] - x, place[1] - y, place[2] - z];
	const reach = Math.max(Math.hypot(dx, dy, dz), 1e-6);
	way[0] = dx / reach;
	way[1] = dy / reach;
	way[2] = dz / reach;
	return reach;
}

/** The light of one random point of a rectangle, or of the face that a tube shows the point. */
function areaLight(
	lamp: TracedLamp,
	x: number,
	y: number,
	z: number,
	chance: number,
	random: () => number,
	way: Float64Array,
): LampLight | undefined {
	const gap = toward(lamp.position, x, y, z, way);
	const tube = lamp.kind === LIGHT_KIND_TUBE;
	const along = tube ? lamp.forward : lamp.xAxis;
	let up: readonly [number, number, number] = lamp.yAxis;
	let facing: readonly [number, number, number] = lamp.forward;
	if (tube) {
		const [wx, wy, wz] = [way[0], way[1], way[2]] as [number, number, number];
		const side = [
			wy * along[2] - wz * along[1],
			wz * along[0] - wx * along[2],
			wx * along[1] - wy * along[0],
		] as const;
		const size = Math.hypot(...side);
		if (!(size > 1e-6)) return undefined;
		up = [side[0] / size, side[1] / size, side[2] / size];
		facing = [
			along[1] * up[2] - along[2] * up[1],
			along[2] * up[0] - along[0] * up[2],
			along[0] * up[1] - along[1] * up[0],
		];
	}
	const height = tube ? 2 * lamp.radius : lamp.height;
	const [u, v] = [(random() - 0.5) * lamp.width, (random() - 0.5) * height];
	const place = [0, 1, 2].map(
		(c) => (lamp.position[c] as number) + u * (along[c] as number) + v * (up[c] as number),
	) as [number, number, number];
	const reach = toward(place, x, y, z, way);
	const cosine = -(
		(way[0] as number) * facing[0] +
		(way[1] as number) * facing[1] +
		(way[2] as number) * facing[2]
	);
	const seen = tube ? Math.abs(cosine) : cosine;
	if (!(seen > 0)) return undefined;
	const window = Math.max(0, 1 - (gap / lamp.range) ** 4) ** 2;
	const share = (window * seen * lamp.width * height) / (reach * reach * chance);
	return { light: lamp.color.map((c) => c * share) as never, reach, area: true };
}
