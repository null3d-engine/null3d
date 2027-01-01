// Raycasts and overlap queries. A query writes its input into engine memory, makes one call into
// the core, and reads the hit records that the core writes back into the caller's own objects
// and arrays. A query in a setup, as a bake makes, or before the runner's first frame, first
// applies the queued changes and updates the transforms and batches, so it sees what the setup
// has built; after that the runner's frame loop keeps the world current. A raycast's input also
// holds three.js's thresholds and the camera that sprites, points and lines face: the active
// camera as it stands, or for a pointer event the camera of the frame on screen at the event.
// The views on engine memory are made again only when the memory or the hit array grows, and new
// hit objects only when the caller's array is too short, so a query allocates nothing in steady
// state.

import { checkLayers, type Described } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import * as C from '../generated/core';
import { F32_LIMIT } from '../math/hex';
import type { Vec2Like, Vec3Like } from '../math/types';
import type { Ray } from './frame-cameras';
import type { LineBatch } from './lines';
import type { CoreMemory, ViewHolder } from './memory';
import {
	EVENT_DISTANCE,
	EVENT_HAS_UV,
	EVENT_NORMAL,
	EVENT_POINT,
	EVENT_ROW,
	EVENT_TRIANGLE,
	EVENT_UV,
} from './pointer-events';
import type { InstanceBatch, Object3D } from './scene';
import type { PointBatch, SpriteBatch } from './sprites';

/**
 * The options of every query.
 *
 * @category api/raycast
 */
export interface QueryOptions {
	/**
	 * The layers to test, as a 32-bit mask like `Object3D.setLayers` takes. A query tests an object
	 * when their masks share a layer. The default is layer 0 alone, as for a camera.
	 */
	layers?: number;
}

/**
 * The options of a raycast.
 *
 * @category api/raycast
 */
export interface RaycastOptions extends QueryOptions {
	/** The farthest hit, in meters from the ray's origin. The default is no limit. */
	maxDistance?: number;
	/**
	 * When set, a ray hits a point that it passes within this many meters of, whatever the point's
	 * size. By default a ray hits the square that a point draws.
	 */
	pointThreshold?: number;
	/**
	 * When set, a ray hits a line that it passes within this many meters of, whatever the line's
	 * width. By default a ray hits a line within half its width.
	 */
	lineThreshold?: number;
}

/**
 * What a query can find: an object, or the batch of a row. That batch is an instance, sprite, point
 * or line batch.
 *
 * @category api/raycast
 */
export type QueryTarget = Object3D | InstanceBatch | SpriteBatch | PointBatch | LineBatch;

/**
 * An object that a query found: a scene object, or a row of an instance batch.
 *
 * @category api/raycast
 */
export interface OverlapHit {
	/** The object or the batch of a row, or null after a raycast that hit nothing. */
	object: QueryTarget | null;
	/**
	 * The row of a batch: an instance row, a sprite, a point or a line's segment. -1 for an object.
	 */
	instance: number;
}

/**
 * A raycast's hit. Create one with `point` and `normal` arrays, and pass it to each raycast.
 *
 * @category api/raycast
 */
export interface RaycastHit extends OverlapHit {
	/** Where the ray hit, in world space. */
	point: Vec3Like;
	/**
	 * The unit normal of the hit triangle in world space, on the side that faces the ray. A hit on
	 * a sprite or a point faces the camera; on a line, or within a threshold, it points back along
	 * the ray.
	 */
	normal: Vec3Like;
	/** The distance from the ray's origin to the hit, in meters. */
	distance: number;
	/** The index of the hit triangle in its mesh, or -1 for a sprite, a point or a line. */
	triangle: number;
	/**
	 * Where on the surface the ray hit, as the first texture coordinates of the hit triangle
	 * blended across its three corners. Give the hit object an array of two numbers, as it has
	 * arrays for `point` and `normal`, and every raycast fills it. Read `hasUv` first: the numbers
	 * mean nothing when it is false.
	 */
	uv?: Vec2Like;
	/**
	 * True when the raycast found a triangle with a first texture coordinate set, so `uv` holds
	 * where on the surface the ray hit. False for a hit on a sprite, a point or a line, and for a
	 * mesh that has no such coordinates. Every raycast writes it.
	 */
	hasUv?: boolean;
	/**
	 * @internal Where on the surface the ray hit, as the second texture coordinates of the hit
	 * triangle blended across its three corners. Read `hasUv1` first.
	 */
	uv1?: Vec2Like;
	/** @internal True when the hit triangle has a second texture coordinate set. */
	hasUv1?: boolean;
	/** @internal The mesh's interpolated vertex normal at the hit, in world space, or `undefined`. */
	meshNormal?: Vec3Like;
}

/**
 * The arrays that `scene.raycastBatch` fills: one entry per ray, or three numbers per ray for
 * points and normals. Only `distances` is required; the call fills each other array you give.
 *
 * @category api/raycast
 */
export interface RaycastBatchHits {
	/** The distance to each ray's closest hit in meters, or -1 when the ray hits nothing. */
	distances: Float32Array | Float64Array;
	/** The object or the batch of a row that each ray hit, or null. */
	objects?: (QueryTarget | null)[];
	/** The row of a batch that each ray hit, or -1. */
	instances?: Int32Array;
	/**
	 * The part of a batch that each ray hit: its place among the meshes and materials that the
	 * batch draws, 0 for a batch with one part. It is -1 for an object and for a miss.
	 */
	parts?: Int32Array;
	/** Each hit's point in world space, three numbers per ray. */
	points?: Float32Array | Float64Array;
	/** Each hit triangle's unit normal in world space, facing the ray, three numbers per ray. */
	normals?: Float32Array | Float64Array;
}

/** The objects and batches that hit records name, by their slots, and the cameras of queries. */
export interface QueryTargets {
	/** The object in a slot, or undefined. */
	objectAt(slot: number): Object3D | undefined;
	/** The live batch with an id, or undefined. */
	batchAt(id: number): InstanceBatch | undefined;
	/** Writes the active camera as it stands into a raycast's input, or no camera. */
	writeCamera(input: Float64Array): void;
	/** Writes the camera of the last pointer event's ray into a raycast's input. */
	writeRayCamera(input: Float64Array): void;
}

/** Names for the values that error messages describe. */
const described = (name: string): Described => ({ describe: () => name });
const ORIGIN = described('the origin');
const DIRECTION = described('the direction');
const CENTER = described('the center');
const MIN = described('the lowest corner');
const MAX = described('the highest corner');

const AXES = ['x', 'y', 'z'] as const;

// Every query checks its input in every build, not only in development builds: a query input
// that is not finite in 32 bits would give the core's trees nothing to stand on. The core holds
// query points and radii in 32 bits, where a number that rounds past the largest 32-bit float
// becomes infinite. Directions become unit vectors in 64 bits first, so they take any finite
// number. A check that passes costs a few comparisons and allocates nothing; messages are built
// only on failure.

/** Throws E1203 for a number that is not finite, and E1108 for a finite one past `F32_LIMIT`. */
function badNumber(call: string, value: number, what: string): never {
	if (!Number.isFinite(value))
		throw new EngineError('E1203', `${call}() got ${value} for ${what}.`);
	throw new EngineError(
		'E1108',
		`${call}() got ${value} for ${what}: pass a number from -3.4e38 to 3.4e38, the range of 32-bit floats.`,
	);
}

/**
 * Checks each part of a point or vector: `badNumber` throws for a part that is not finite or lies
 * past `limit` either way.
 */
function checkPoint(call: string, what: Described, v: Vec3Like, limit: number): void {
	for (let k = 0; k < 3; k++) {
		const value = v[k] as number;
		if (!(Math.abs(value) <= limit)) badNumber(call, value, `${AXES[k]} of ${what.describe()}`);
	}
}

/** Throws E1108 for a direction of length 0. `which` names the ray in a batch. */
function checkDirection(call: string, x: number, y: number, z: number, which: string): void {
	if (x === 0 && y === 0 && z === 0)
		throw new EngineError(
			'E1108',
			`${call}() got a direction of length 0${which}: pass a direction of any length above 0.`,
		);
}

/** Throws E1108 for a number that is NaN, below 0 or past `limit`. */
function checkNotBelowZero(call: string, name: string, value: number, limit: number): void {
	if (value >= 0 && value <= limit) return;
	const range = limit === Infinity ? '0 or more' : 'a number from 0 to 3.4e38';
	throw new EngineError('E1108', `${call}() got ${value} for ${name}: pass ${range}.`);
}

/** Checks a raycast's far limit, thresholds and layers. */
function checkOptions(call: string, options: RaycastOptions | undefined): void {
	if (options === undefined) return;
	if (options.maxDistance !== undefined)
		checkNotBelowZero(call, 'maxDistance', options.maxDistance, Infinity);
	if (options.pointThreshold !== undefined)
		checkNotBelowZero(call, 'pointThreshold', options.pointThreshold, F32_LIMIT);
	if (options.lineThreshold !== undefined)
		checkNotBelowZero(call, 'lineThreshold', options.lineThreshold, F32_LIMIT);
	if (options.layers !== undefined) checkLayers(call, options.layers);
}

/** Checks a raycast's ray and options. */
function checkRay(call: string, origin: Vec3Like, direction: Vec3Like, options?: RaycastOptions) {
	checkPoint(call, ORIGIN, origin, F32_LIMIT);
	checkPoint(call, DIRECTION, direction, Number.MAX_VALUE);
	checkDirection(call, direction[0] as number, direction[1] as number, direction[2] as number, '');
	checkOptions(call, options);
}

/** Checks each of the first `count` rays of a batch as `checkRay` checks one ray. */
function checkRays(call: string, rays: ArrayLike<number>, count: number): void {
	for (let i = 0; i < count; i++) {
		const at = i * C.QUERY_RAY_FLOATS;
		for (let k = 0; k < C.QUERY_RAY_FLOATS; k++) {
			const value = rays[at + k] as number;
			const limit = k < 3 ? F32_LIMIT : Number.MAX_VALUE;
			if (!(Math.abs(value) <= limit)) badNumber(call, value, `index ${at + k} of its rays`);
		}
		const x = rays[at + 3] as number;
		checkDirection(call, x, rays[at + 4] as number, rays[at + 5] as number, ` for ray ${i}`);
	}
}

/** Throws E1108 when an output array is shorter than a batch of `count` rays needs. */
function checkLength(call: string, name: string, length: number, needed: number): void {
	if (length < needed)
		throw new EngineError(
			'E1108',
			`${call}() got ${name} of length ${length}, but its rays need ${needed}.`,
		);
}

/** The layer mask of a query's options, as an unsigned 32-bit number. */
const layersOf = (options?: QueryOptions): number => (options?.layers ?? C.LAYERS_DEFAULT) >>> 0;

/** A hit object for a list that a query fills, made when the list is too short. */
function newHit(): RaycastHit {
	return {
		object: null,
		instance: -1,
		point: [0, 0, 0],
		normal: [0, 0, 0],
		uv: [0, 0],
		hasUv: false,
		uv1: [0, 0],
		hasUv1: false,
		meshNormal: [0, 0, 0],
		distance: 0,
		triangle: -1,
	};
}

/** A view of no numbers, which the queries keep in place of views that they dropped. */
const NO_NUMBERS = new Float64Array(0);

/** The scene's queries: see the module comment. */
export class SceneQueries implements ViewHolder {
	private generation = -1;
	private input!: Float64Array;
	private hits!: Float64Array;
	/** The hit records that `hits` holds. */
	private hitCapacity = 0;
	private rays!: Float64Array;
	/** The rays that the core's ray array has room for. */
	private rayCapacity = 0;

	constructor(
		private readonly core: CoreMemory,
		private readonly targets: QueryTargets,
		/** Brings the scene's world up to date before a query outside the frame loop. */
		private readonly settleWorld: () => void,
	) {
		core.holdViews(this);
	}

	/** Forgets the views, which the next query makes again. */
	dropViews(): void {
		this.generation = -1;
		this.input = NO_NUMBERS;
		this.hits = NO_NUMBERS;
		this.rays = NO_NUMBERS;
	}

	/** Makes the views on engine memory again after the memory or the hit array grew. */
	private views(): void {
		const { core } = this;
		core.refresh();
		if (this.generation === core.generation) return;
		const { glue } = core;
		this.input = core.f64(glue.queryArrays(C.QUERY_INPUT), C.QUERY_INPUT_FLOATS);
		this.hitCapacity = glue.queryArrays(C.QUERY_HIT_CAPACITY);
		this.hits = core.f64(glue.queryArrays(C.QUERY_HITS), this.hitCapacity * C.QUERY_HIT_FLOATS);
		this.rays = core.f64(glue.queryArrays(C.QUERY_RAYS), this.rayCapacity * C.QUERY_RAY_FLOATS);
		this.generation = core.generation;
	}

	/** Checks a query's result, and makes the views again when it wrote more hits than they hold. */
	private finish(result: number, call: string): number {
		if (result === C.QUERY_FAILED) this.core.fail(call);
		this.views();
		if (result > this.hitCapacity) {
			this.generation = -1;
			this.views();
		}
		return result;
	}

	/**
	 * Writes a raycast's far limit, its thresholds and its camera into the input array: the camera
	 * of the last pointer event's ray with `fromEvent`, or else the active camera.
	 */
	private writeOptions(options: RaycastOptions | undefined, fromEvent = false): void {
		this.settleWorld();
		this.views();
		const input = this.input;
		input[C.QUERY_INPUT_LIMIT] = options?.maxDistance ?? Infinity;
		input[C.QUERY_INPUT_POINT_THRESHOLD] = options?.pointThreshold ?? -1;
		input[C.QUERY_INPUT_LINE_THRESHOLD] = options?.lineThreshold ?? -1;
		// Only a bake asks for both faces, and it sets the flag again after this call.
		input[C.QUERY_INPUT_ALL_FACES] = 0;
		if (fromEvent) this.targets.writeRayCamera(input);
		else this.targets.writeCamera(input);
	}

	/** Writes a ray and its options into the input array, as `writeOptions` does. */
	private writeRay(
		origin: Vec3Like,
		direction: Vec3Like,
		options?: RaycastOptions,
		fromEvent = false,
	): void {
		this.writeOptions(options, fromEvent);
		const input = this.input;
		for (let k = 0; k < 3; k++) {
			input[k] = origin[k] as number;
			input[3 + k] = direction[k] as number;
		}
	}

	/**
	 * The object or batch that the hit record at `at` names, or null for a miss. A row of a sprite,
	 * point or line batch names that batch.
	 */
	private targetAt(at: number): QueryTarget | null {
		const r = this.hits;
		const slot = r[at + C.QUERY_HIT_SLOT] as number;
		const { targets } = this;
		if (slot !== 0) return targets.objectAt(slot) ?? null;
		const batch = targets.batchAt(r[at + C.QUERY_HIT_BATCH] as number);
		return batch?.face ?? batch ?? null;
	}

	/** Copies the object and row of hit record `i` into `out`. */
	private readTarget(i: number, out: OverlapHit): void {
		const at = i * C.QUERY_HIT_FLOATS;
		out.object = this.targetAt(at);
		out.instance = this.hits[at + C.QUERY_HIT_ROW] as number;
	}

	/** Copies hit record `i` into `out`. */
	private readHit(i: number, out: RaycastHit): void {
		this.readTarget(i, out);
		const r = this.hits;
		const at = i * C.QUERY_HIT_FLOATS;
		out.distance = r[at + C.QUERY_HIT_DISTANCE] as number;
		out.triangle = r[at + C.QUERY_HIT_TRIANGLE] as number;
		const { point, normal } = out;
		for (let k = 0; k < 3; k++) {
			point[k] = r[at + C.QUERY_HIT_POINT + k] as number;
			normal[k] = r[at + C.QUERY_HIT_NORMAL + k] as number;
		}
		out.hasUv = (r[at + C.QUERY_HIT_HAS_UV] as number) !== 0;
		// The array is made on the first hit that lands in an object without one, as a hit object
		// itself is, so a caller that reuses its objects allocates nothing.
		let uv = out.uv;
		if (uv === undefined) {
			uv = [0, 0];
			out.uv = uv;
		}
		uv[0] = r[at + C.QUERY_HIT_UV] as number;
		uv[1] = r[at + C.QUERY_HIT_UV + 1] as number;
		out.hasUv1 = (r[at + C.QUERY_HIT_HAS_UV1] as number) !== 0;
		let uv1 = out.uv1;
		if (uv1 === undefined) {
			uv1 = [0, 0];
			out.uv1 = uv1;
		}
		uv1[0] = r[at + C.QUERY_HIT_UV1] as number;
		uv1[1] = r[at + C.QUERY_HIT_UV1 + 1] as number;
		let meshNormal = out.meshNormal;
		if (meshNormal === undefined) {
			meshNormal = [0, 0, 0];
			out.meshNormal = meshNormal;
		}
		for (let k = 0; k < 3; k++) {
			meshNormal[k] = r[at + C.QUERY_HIT_MESH_NORMAL + k] as number;
		}
	}

	/** Fills `out` with the first `count` hit records, adding hit objects where it is too short. */
	private readList(count: number, out: OverlapHit[], full: boolean): void {
		for (let i = 0; i < count; i++) {
			let hit = out[i];
			if (hit === undefined) {
				hit = newHit();
				out[i] = hit;
			}
			if (full) this.readHit(i, hit as RaycastHit);
			else this.readTarget(i, hit);
		}
	}

	raycast(
		origin: Vec3Like,
		direction: Vec3Like,
		options: RaycastOptions | undefined,
		hit: RaycastHit,
	): boolean {
		checkRay('raycast', origin, direction, options);
		this.writeRay(origin, direction, options);
		const found = this.finish(
			this.core.glue.raycast(C.QUERY_CLOSEST, layersOf(options)),
			'raycast',
		);
		if (found === 0) {
			hit.object = null;
			return false;
		}
		this.readHit(0, hit);
		return true;
	}

	/**
	 * Casts `ray` on `layers` for pointer events. Writes the closest hit's distance, triangle, row,
	 * point and normal into `out` at the `EVENT_*` offsets, and returns its object or batch, or null
	 * after a miss. The numbers go into an array, as an object's fields would each hold a new number
	 * in some browsers.
	 */
	pick(ray: Ray, layers: number, out: Float64Array): QueryTarget | null {
		this.writeRay(ray.origin, ray.direction, undefined, true);
		if (this.finish(this.core.glue.raycast(C.QUERY_CLOSEST, layers), 'raycast') === 0) return null;
		const r = this.hits;
		out[EVENT_DISTANCE] = r[C.QUERY_HIT_DISTANCE] as number;
		out[EVENT_TRIANGLE] = r[C.QUERY_HIT_TRIANGLE] as number;
		out[EVENT_ROW] = r[C.QUERY_HIT_ROW] as number;
		for (let k = 0; k < 3; k++) {
			out[EVENT_POINT + k] = r[C.QUERY_HIT_POINT + k] as number;
			out[EVENT_NORMAL + k] = r[C.QUERY_HIT_NORMAL + k] as number;
		}
		out[EVENT_HAS_UV] = r[C.QUERY_HIT_HAS_UV] as number;
		out[EVENT_UV] = r[C.QUERY_HIT_UV] as number;
		out[EVENT_UV + 1] = r[C.QUERY_HIT_UV + 1] as number;
		return this.targetAt(0);
	}

	raycastAny(origin: Vec3Like, direction: Vec3Like, options?: RaycastOptions): boolean {
		checkRay('raycastAny', origin, direction, options);
		this.writeRay(origin, direction, options);
		return this.finish(this.core.glue.raycast(C.QUERY_ANY, layersOf(options)), 'raycastAny') !== 0;
	}

	raycastAll(
		origin: Vec3Like,
		direction: Vec3Like,
		options: RaycastOptions | undefined,
		hits: RaycastHit[],
	): number {
		checkRay('raycastAll', origin, direction, options);
		this.writeRay(origin, direction, options);
		const count = this.finish(this.core.glue.raycast(C.QUERY_ALL, layersOf(options)), 'raycastAll');
		this.readList(count, hits, true);
		return count;
	}

	raycastBatch(
		rays: ArrayLike<number>,
		options: RaycastOptions | undefined,
		out: RaycastBatchHits,
	): number {
		return this.batch('raycastBatch', rays, options, out);
	}

	/**
	 * Casts many rays as `raycastBatch` does, but tests both faces of every triangle whatever its
	 * material's side says, and writes 1 for each ray that met the back of a surface and 0 for one
	 * that met the front. A light probe bake reads it to find the probes that lie inside geometry,
	 * whose rays meet the backs of the walls that enclose them.
	 *
	 * @internal
	 */
	raycastBatchFaces(
		rays: ArrayLike<number>,
		options: RaycastOptions | undefined,
		out: RaycastBatchHits,
		backFacing: Uint8Array,
	): number {
		checkLength(
			'raycastBatchFaces',
			'backFacing',
			backFacing.length,
			rays.length / C.QUERY_RAY_FLOATS,
		);
		return this.batch('raycastBatchFaces', rays, options, out, backFacing);
	}

	/** The batch of rays that `raycastBatch` and `raycastBatchFaces` run. */
	private batch(
		call: string,
		rays: ArrayLike<number>,
		options: RaycastOptions | undefined,
		out: RaycastBatchHits,
		backFacing?: Uint8Array,
	): number {
		const count = rays.length / C.QUERY_RAY_FLOATS;
		if (!Number.isInteger(count))
			throw new EngineError(
				'E1108',
				`${call}() got ${rays.length} numbers for its rays: pass six numbers per ray, its origin and then its direction.`,
			);
		checkRays(call, rays, count);
		checkOptions(call, options);
		checkLength(call, 'distances', out.distances.length, count);
		if (out.objects) checkLength(call, 'objects', out.objects.length, count);
		if (out.instances) checkLength(call, 'instances', out.instances.length, count);
		if (out.parts) checkLength(call, 'parts', out.parts.length, count);
		if (out.points) checkLength(call, 'points', out.points.length, count * 3);
		if (out.normals) checkLength(call, 'normals', out.normals.length, count * 3);
		const { core } = this;
		if (count > this.rayCapacity) {
			core.checkGrowth(core.glue.reserveRays(count), call, undefined, true);
			this.rayCapacity = count;
			this.generation = -1;
		}
		this.writeOptions(options);
		if (backFacing) this.input[C.QUERY_INPUT_ALL_FACES] = 1;
		this.rays.set(rays);
		const found = this.finish(core.glue.raycastBatch(count, layersOf(options)), call);
		const r = this.hits;
		const { distances, objects, instances, parts, points, normals } = out;
		for (let i = 0; i < count; i++) {
			const at = i * C.QUERY_HIT_FLOATS;
			distances[i] = r[at + C.QUERY_HIT_DISTANCE] as number;
			if (objects || parts) {
				const slot = r[at + C.QUERY_HIT_SLOT] as number;
				if (slot !== 0) {
					if (objects) objects[i] = this.targets.objectAt(slot) ?? null;
					if (parts) parts[i] = -1;
				} else {
					const raw = r[at + C.QUERY_HIT_BATCH] as number;
					const batch = this.targets.batchAt(raw);
					if (objects) objects[i] = batch?.face ?? batch ?? null;
					if (parts) {
						if (!batch) parts[i] = -1;
						else if (batch.id === raw) parts[i] = 0;
						else {
							const part = batch.parts.indexOf(raw);
							parts[i] = part >= 0 ? part + 1 : -1;
						}
					}
				}
			}
			if (instances) instances[i] = r[at + C.QUERY_HIT_ROW] as number;
			if (backFacing) backFacing[i] = r[at + C.QUERY_HIT_BACK_FACING] as number;
			for (let k = 0; k < 3; k++) {
				if (points) points[i * 3 + k] = r[at + C.QUERY_HIT_POINT + k] as number;
				if (normals) normals[i * 3 + k] = r[at + C.QUERY_HIT_NORMAL + k] as number;
			}
		}
		return found;
	}

	overlapSphere(
		center: Vec3Like,
		radius: number,
		options: QueryOptions | undefined,
		out: OverlapHit[],
	): number {
		checkPoint('overlapSphere', CENTER, center, F32_LIMIT);
		checkNotBelowZero('overlapSphere', 'radius', radius, F32_LIMIT);
		checkOptions('overlapSphere', options);
		this.settleWorld();
		this.views();
		const input = this.input;
		for (let k = 0; k < 3; k++) input[k] = center[k] as number;
		input[C.QUERY_INPUT_LIMIT] = radius;
		return this.overlap(C.QUERY_SPHERE, options, out, 'overlapSphere');
	}

	overlapBox(
		min: Vec3Like,
		max: Vec3Like,
		options: QueryOptions | undefined,
		out: OverlapHit[],
	): number {
		checkPoint('overlapBox', MIN, min, F32_LIMIT);
		checkPoint('overlapBox', MAX, max, F32_LIMIT);
		for (let k = 0; k < 3; k++)
			if ((min[k] as number) > (max[k] as number))
				throw new EngineError(
					'E1108',
					`overlapBox() got a lowest corner above the highest on ${AXES[k]}: ${min[k]} > ${max[k]}.`,
				);
		checkOptions('overlapBox', options);
		this.settleWorld();
		this.views();
		const input = this.input;
		for (let k = 0; k < 3; k++) {
			input[k] = min[k] as number;
			input[3 + k] = max[k] as number;
		}
		return this.overlap(C.QUERY_BOX, options, out, 'overlapBox');
	}

	private overlap(
		kind: number,
		options: QueryOptions | undefined,
		out: OverlapHit[],
		call: string,
	): number {
		const count = this.finish(this.core.glue.overlap(kind, layersOf(options)), call);
		this.readList(count, out, false);
		return count;
	}
}
