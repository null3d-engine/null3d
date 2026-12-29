// The path tracer behind the light reference of a whole scene (.dev/decisions/D-560-light-reference-for-creek-and-island.md).
// It follows light from a point through every bounce, with the engine's own surface rules, and
// says where the light came from and how many surfaces it met on the way. It knows nothing of a
// scene but the four answers of `LightScene`, so the unit tests give it a room worked out by hand,
// and the light reference page gives it a running scene of the engine.
//
// It walks many paths side by side, one bounce at a time, because the engine answers a whole batch
// of rays much faster than ray after ray.
import { type LampIrradiance, pickLampLight, type TracedLamp } from './light-lamps.ts';
import { makeRandom } from './light-reference.ts';
import { axesAcross, reflect, type Surface, sampleBounce } from './surface-rules.ts';

/** A directional light: the sun or the moon. */
export interface TracedSun {
	/** The unit direction from the scene toward the light. */
	toward: readonly [number, number, number];
	/** The linear color of the light on a surface that faces it. */
	color: readonly [number, number, number];
	/** The half angle of the light's disc, in radians. */
	halfAngle: number;
}

/** What a batch of rays met: numbers per ray, in the order of the rays. */
export interface TracedHits {
	/** The distance to the surface in meters, or -1 where the ray left the scene. */
	distances: Float32Array;
	points: Float32Array;
	/** The surface's unit normal, on the side that the ray came from. */
	normals: Float32Array;
}

/** What the tracer asks of a scene. A ray is six numbers: its origin and its unit direction. */
export interface LightScene {
	/** Casts the first `count` rays and writes what each met. */
	cast(rays: Float32Array, count: number, hits: TracedHits): void;
	/** Writes the surface that ray `index` of the last `cast` met. */
	surface(index: number, out: Surface): void;
	/** Writes 1 for each ray that meets a surface nearer than its reach, in meters, and 0 for a free one. */
	blocked(rays: Float32Array, count: number, reaches: Float32Array, out: Uint8Array): void;
	/** Writes the linear radiance that a ray leaving the scene in a direction takes. */
	sky(x: number, y: number, z: number, out: Float64Array): void;
	readonly suns: readonly TracedSun[];
	/** How near a point or spot lamp a surface counts as the lamp's own body, which shades nothing, in meters. */
	readonly lampBody: number;
	readonly lamps: readonly TracedLamp[];
	/** The engine's formula for a lamp's light on a surface. */
	readonly lampIrradiance: LampIrradiance;
}

/** Where light starts its way to the point. */
export const SOURCES = ['sky', 'sun', 'lamps', 'glow'] as const;
/** The surfaces that the light met on its way: none, one, two, or three and more. */
export const BOUNCES = ['direct', 'once', 'twice', 'later'] as const;

/** The light that reaches one point, as the linear color that a white, matte card there shows. */
export interface TracedLight {
	/** The light of each source and bounce count: `SOURCES` across `BOUNCES`, three numbers each. */
	parts: Float64Array;
	total: [number, number, number];
	/**
	 * The standard error of the total's mean over its three channels. It holds the noise of the
	 * paths alone, and says nothing of a wrong color or a missing surface.
	 */
	error: number;
	/** The part of that mean which met a surface whose looks are a guess on its way. */
	guessed: number;
	/** The paths that still carried light at the last bounce that the tracer follows. */
	cut: number;
}

export interface TraceOptions {
	/** The paths of each point. */
	paths: number;
	/**
	 * The patch around each place that its light is a mean of: six numbers each, the vectors from
	 * the middle to two of its sides. The paths start at even places over it, where a shadow's edge
	 * can cross it. Left out, every path starts at the place itself.
	 */
	patches?: ArrayLike<number>;
	seed?: number;
	/** The most surfaces that a path meets. */
	bounces?: number;
}

/** How far off a surface a ray starts, in meters, so that it does not meet the surface again. */
const LIFT = 2e-3;
/** The least light that a path carries, as a share of its first, before chance ends some paths. */
const FAINT = 0.1;
/** The paths that one batch follows together. */
const BATCH = 16_384;
/** The steps of the sequence that spreads places evenly over a patch, however many it takes (R2). */
const EVEN = [0.7548776662466927, 0.5698402909980532] as const;

/** The index in `TracedLight.parts` of a source and bounce count's first channel. */
export const partAt = (source: number, bounce: number): number =>
	(source * BOUNCES.length + bounce) * 3;

const newSurface = (): Surface => ({
	diffuse: [1, 1, 1],
	specular: [0, 0, 0],
	blended: [0, 0, 0],
	grazing: 0,
	roughness: 0,
	emission: [0, 0, 0],
});

/**
 * The light that reaches each point of `places`, six numbers each: a point and its unit normal.
 * Every point counts as a white, matte card, so the result is the light itself and not a color.
 */
export function traceLight(
	scene: LightScene,
	places: ArrayLike<number>,
	{ paths, seed = 1, bounces = 64, patches }: TraceOptions,
): TracedLight[] {
	const count = places.length / 6;
	const random = makeRandom(seed);
	const lights = Array.from({ length: count }, () => ({
		parts: new Float64Array(SOURCES.length * BOUNCES.length * 3),
		squares: 0,
		guessed: 0,
		cut: 0,
		/** Where the even places of the point's patch begin. */
		shift: patches ? [random(), random()] : [0, 0],
	}));
	const starts: Starts = { places, patches, first: 0, paths };
	const all = count * paths;
	for (let first = 0; first < all; first += BATCH)
		traceBatch(scene, { ...starts, first }, Math.min(BATCH, all - first), bounces, random, lights);
	return lights.map(({ parts, squares, guessed, cut }) => {
		for (let k = 0; k < parts.length; k++) parts[k] = (parts[k] as number) / paths;
		const total: [number, number, number] = [0, 0, 0];
		for (let k = 0; k < parts.length; k++)
			total[k % 3] = (total[k % 3] as number) + (parts[k] as number);
		const mean = (total[0] + total[1] + total[2]) / 3;
		const error = Math.sqrt(Math.max(0, squares / paths - mean * mean) / Math.max(1, paths - 1));
		return { parts, total, error, guessed: guessed / paths, cut };
	});
}

/** Where the paths of a batch start: the points, their patches, and the batch's first path. */
interface Starts {
	places: ArrayLike<number>;
	patches: ArrayLike<number> | undefined;
	first: number;
	/** The paths of each point. */
	paths: number;
}
/** What the paths of one point have gathered so far. */
interface Gathering {
	parts: Float64Array;
	squares: number;
	guessed: number;
	cut: number;
	shift: readonly number[];
}

/** Follows `size` paths from the batch's first on, and adds their light to their points. */
function traceBatch(
	scene: LightScene,
	{ places, patches, first, paths }: Starts,
	size: number,
	bounces: number,
	random: () => number,
	lights: Gathering[],
): void {
	const suns = scene.suns.length;
	const shadows = suns + (scene.lamps.length > 0 ? 1 : 0);
	const rays = new Float32Array(size * 6);
	const hits: TracedHits = {
		distances: new Float32Array(size),
		points: new Float32Array(size * 3),
		normals: new Float32Array(size * 3),
	};
	const shadowRays = new Float32Array(size * shadows * 6);
	const reaches = new Float32Array(size * shadows);
	const shade = new Uint8Array(size * shadows);
	const gains = new Float64Array(size * shadows * 3);
	/** The path and the source of each shadow ray. */
	const owners = new Int32Array(size * shadows * 2);
	/** Each path's point and normal, the direction back along the path, and the light it still takes. */
	const at = new Float64Array(size * 3);
	const normal = new Float64Array(size * 3);
	const back = new Float64Array(size * 3);
	const weight = new Float64Array(size * 3).fill(1);
	const gathered = new Float64Array(size);
	/** 1 for each path that met a surface whose looks are a guess. */
	const guessed = new Uint8Array(size);
	const surfaces = Array.from({ length: size }, newSurface);
	let live = Array.from({ length: size }, (_, k) => k);
	const placeOf = (path: number) => Math.floor((first + path) / paths);
	for (const path of live) {
		const place = placeOf(path);
		const from = place * 6;
		const { shift } = lights[place] as Gathering;
		const [a, b] = [0, 1].map((k) => {
			const step = ((first + path) % paths) * (EVEN[k] as number) + (shift[k] as number);
			return 2 * (step - Math.floor(step)) - 1;
		}) as [number, number];
		for (let c = 0; c < 3; c++) {
			at[path * 3 + c] =
				(places[from + c] as number) +
				(patches ? a * (patches[from + c] as number) + b * (patches[from + 3 + c] as number) : 0);
			normal[path * 3 + c] = places[from + 3 + c] as number;
			back[path * 3 + c] = places[from + 3 + c] as number;
		}
	}
	const gain = new Float64Array(3);
	const way = new Float64Array(3);
	const add = (path: number, source: number, bounce: number, light: ArrayLike<number>, k = 0) => {
		const point = lights[placeOf(path)] as Gathering;
		const { parts } = point;
		const to = partAt(source, Math.min(bounce, BOUNCES.length - 1));
		for (let c = 0; c < 3; c++) {
			const value = light[k + c] as number;
			parts[to + c] = (parts[to + c] as number) + value;
			gathered[path] = (gathered[path] as number) + value / 3;
			if (guessed[path] === 1) point.guessed += value / 3;
		}
	};
	for (let bounce = 0; live.length > 0; bounce++) {
		// The light that comes straight from the sun and from one lamp to each path's surface.
		let asked = 0;
		const ask = (path: number, source: number, reach: number) => {
			for (let c = 0; c < 3; c++) {
				shadowRays[asked * 6 + c] =
					(at[path * 3 + c] as number) + LIFT * (normal[path * 3 + c] as number);
				shadowRays[asked * 6 + 3 + c] = way[c] as number;
				gains[asked * 3 + c] = (gain[c] as number) * (weight[path * 3 + c] as number);
			}
			reaches[asked] = reach;
			owners[asked * 2] = path;
			owners[asked * 2 + 1] = source;
			asked++;
		};
		if (shadows > 0)
			for (const path of live) {
				const surface = surfaces[path] as Surface;
				for (const sun of scene.suns) {
					sunDirection(sun, random, way);
					if (!reflect(surface, normal, back, path * 3, way, gain)) continue;
					for (let c = 0; c < 3; c++) gain[c] = (gain[c] as number) * (sun.color[c] as number);
					ask(path, 1, Number.POSITIVE_INFINITY);
				}
				if (scene.lamps.length === 0) continue;
				const lamp = pickLampLight(scene.lamps, scene.lampIrradiance, at, path * 3, random, way);
				if (!lamp || !reflect(surface, normal, back, path * 3, way, gain)) continue;
				for (let c = 0; c < 3; c++) gain[c] = (gain[c] as number) * (lamp.light[c] as number);
				ask(path, 2, lamp.reach - Math.max(LIFT * 2, lamp.area ? 0 : scene.lampBody));
			}
		if (asked > 0) scene.blocked(shadowRays, asked, reaches, shade);
		for (let k = 0; k < asked; k++)
			if (shade[k] === 0)
				add(owners[k * 2] as number, owners[k * 2 + 1] as number, bounce, gains, k * 3);
		// Each path goes on in a direction that its surface favors.
		const next: number[] = [];
		for (const path of live) {
			if (!sampleBounce(surfaces[path] as Surface, normal, back, path * 3, random, way, gain))
				continue;
			let most = 0;
			for (let c = 0; c < 3; c++) {
				const w = (weight[path * 3 + c] as number) * (gain[c] as number);
				weight[path * 3 + c] = w;
				most = Math.max(most, w);
			}
			// A faint path ends by chance, and the paths that stay carry its share, so the mean holds.
			const stay = Math.min(1, most / FAINT);
			if (!(stay > 0) || random() >= stay) continue;
			const ray = next.length * 6;
			for (let c = 0; c < 3; c++) {
				weight[path * 3 + c] = (weight[path * 3 + c] as number) / stay;
				rays[ray + c] = (at[path * 3 + c] as number) + LIFT * (normal[path * 3 + c] as number);
				rays[ray + 3 + c] = way[c] as number;
			}
			next.push(path);
		}
		if (next.length === 0) break;
		scene.cast(rays, next.length, hits);
		const on: number[] = [];
		for (const [ray, path] of next.entries()) {
			const [x, y, z] = [3, 4, 5].map((k) => rays[ray * 6 + k] as number) as [
				number,
				number,
				number,
			];
			if ((hits.distances[ray] as number) < 0) {
				scene.sky(x, y, z, gain);
				for (let c = 0; c < 3; c++)
					gain[c] = (gain[c] as number) * (weight[path * 3 + c] as number);
				add(path, 0, bounce, gain);
				continue;
			}
			const surface = surfaces[path] as Surface;
			scene.surface(ray, surface);
			if (surface.guessed) guessed[path] = 1;
			for (let c = 0; c < 3; c++) {
				at[path * 3 + c] = hits.points[ray * 3 + c] as number;
				normal[path * 3 + c] = hits.normals[ray * 3 + c] as number;
				back[path * 3 + c] = -(rays[ray * 6 + 3 + c] as number);
				gain[c] = (surface.emission[c] as number) * (weight[path * 3 + c] as number);
			}
			if ((gain[0] as number) + (gain[1] as number) + (gain[2] as number) > 0)
				add(path, 3, bounce, gain);
			if (bounce + 1 < bounces) on.push(path);
			else (lights[placeOf(path)] as Gathering).cut++;
		}
		live = on;
	}
	for (let path = 0; path < size; path++) {
		const light = lights[placeOf(path)] as Gathering;
		light.squares += (gathered[path] as number) ** 2;
	}
}

/** Picks a direction to a point of a sun's disc. */
function sunDirection(sun: TracedSun, random: () => number, out: Float64Array): void {
	const [x, y, z] = sun.toward;
	const cos = 1 - random() * (1 - Math.cos(sun.halfAngle));
	const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
	const turn = 2 * Math.PI * random();
	const [tangent, across] = axesAcross(x, y, z);
	for (let c = 0; c < 3; c++)
		out[c] =
			cos * (sun.toward[c] as number) +
			sin * (Math.cos(turn) * (tangent[c] as number) + Math.sin(turn) * (across[c] as number));
}
