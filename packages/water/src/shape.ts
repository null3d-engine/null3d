// The water body's shape: a river that follows a line, or a lake that fills an outline. Both kinds
// answer the same questions — where the water reaches, how deep the bed lies under a point, and
// which way the current runs there — so the rest of the add-on draws them with one set of rules. A
// shape may answer the last two with functions of its own, for a bed or a current that a middle
// line and a width do not describe.

import { math } from '@null3d/engine';
import type { WaterLip } from './lip';
import { RIVER_SEGMENT_FLOATS, startWaterMath, waterMath } from './math-wasm';
import type { MeshDetail } from './mesh';

/**
 * A point on the ground plane, in meters: its x and its z.
 *
 * @category api/water
 */
export type WaterPoint = readonly [x: number, z: number];

/**
 * The depth of a river's bed under its middle line, in meters below the surface: one number for the
 * whole river, one number for each point of the middle line, or a function of the point and the
 * distance along the river from its first point.
 *
 * @category api/water
 */
export type RiverDepth =
	| number
	| readonly number[]
	| ((x: number, z: number, along: number) => number);

/**
 * The depth of a lake's bed, in meters below the surface: the deepest point, or a function of the
 * point and its distance from the shore.
 *
 * @category api/water
 */
export type LakeDepth = number | ((x: number, z: number, fromShore: number) => number);

/**
 * The depth of a bed at a point, in meters below the water's surface. A shape gives one where its
 * bed does not follow the profile that the shape's width and depth describe.
 *
 * @category api/water
 */
export type BedDepth = (x: number, z: number) => number;

/**
 * The current at a point, as a velocity in meters a second: its x and z components. A river gives
 * one where its current does not follow its middle line.
 *
 * @category api/water
 */
export type FlowAt = (x: number, z: number) => WaterPoint;

/**
 * The current at a point, written into `out`, with the point in a list that holds x at `PLACE_X`
 * and z at `PLACE_Z`. A frame reads a shape's current through this form, so it passes no fraction
 * as an argument and builds no tuple.
 *
 * @category api/water
 */
export type FlowInto = (place: ArrayLike<number>, out: [x: number, z: number]) => void;

/**
 * A river: the water that follows a line, with a width and a depth along it.
 *
 * @category api/water
 */
export interface RiverShape {
	/** The kind of water body. */
	kind: 'river';
	/**
	 * Points along the river's middle, from its source to its mouth, in meters: at least two. The
	 * water runs in the direction that the points give.
	 */
	middle: readonly WaterPoint[];
	/**
	 * The half width at each point of the middle line, in meters, from 0.01: one number for the
	 * whole river, or one for each point. The bed rises to the surface a third of the half width
	 * beyond the edge that it gives.
	 */
	halfWidth: number | readonly number[];
	/**
	 * The depth of the bed under the middle line, in meters. It is 1 by default.
	 */
	depth?: RiverDepth;
	/**
	 * How fast the current runs downstream, in meters a second. The ripples and the caustics drift
	 * with it. It is 0.35 by default, and 0 stills the water. A `current` function replaces it.
	 */
	speed?: number;
	/**
	 * The current at any point, as a velocity in meters a second, where it does not follow the
	 * middle line. The surface carries its waves, its foam and its caustics with it. A frame that
	 * reads the current every frame gives `currentInto` instead, which passes no fraction.
	 */
	current?: FlowAt;
	/**
	 * The current at any point, written into `out` from a point in a list. It takes the place of
	 * `current` for a frame's path: the call passes no fraction as an argument and builds no tuple.
	 */
	currentInto?: FlowInto;
	/**
	 * The depth of the bed at any point, in meters, where it does not follow the shape's width and
	 * depth. The surface reads it as its bed when `createWater` is told `bed: 'shape'`.
	 */
	bed?: BedDepth;
	/** The mesh's detail for this body, in place of the one that `createWater` gives. */
	mesh?: MeshDetail;
	/**
	 * The lips where the river falls over an edge, at the first point of its middle line, at the last,
	 * or at both. The surface ends on each lip's line. Give `createWaterfall` the same lip, and the
	 * fall takes the water over on that line.
	 */
	lips?: { start?: WaterLip; end?: WaterLip };
}

/**
 * A lake: the water that fills the area inside an outline.
 *
 * @category api/water
 */
export interface LakeShape {
	/** The kind of water body. */
	kind: 'lake';
	/** The shore's outline, as at least three points in order around the lake, in meters. */
	shore: readonly WaterPoint[];
	/**
	 * The depth of the bed, in meters below the surface: the deepest point, or a function of the
	 * point and its distance from the shore. It is 2 by default.
	 */
	depth?: LakeDepth;
	/**
	 * How far from the shore the bed reaches the depth of a lake that gives one number, in meters,
	 * from 0.01. It is 2 by default.
	 */
	shoreWidth?: number;
	/**
	 * The depth of the bed at any point, in meters, where it does not follow the shore and the shore
	 * width. The surface reads it as its bed when `createWater` is told `bed: 'shape'`.
	 */
	bed?: BedDepth;
	/** The mesh's detail for this body, in place of the one that `createWater` gives. */
	mesh?: MeshDetail;
}

/**
 * The shape of one water body: a river or a lake.
 *
 * @category api/water
 */
export type WaterShape = RiverShape | LakeShape;

/**
 * A water body that a shape resolved to: its bounds, the depth of its bed at a point and the
 * current there. The add-on builds its surface from this, and a scene reads it to place what floats.
 *
 * @category api/water
 */
export interface WaterBody {
	/** The kind of water body that the shape describes. */
	readonly kind: 'river' | 'lake';
	/** The least x that the water reaches, in meters. */
	readonly minX: number;
	/** The greatest x that the water reaches, in meters. */
	readonly maxX: number;
	/** The least z that the water reaches, in meters. */
	readonly minZ: number;
	/** The greatest z that the water reaches, in meters. */
	readonly maxZ: number;
	/**
	 * The depth of the bed below the water's surface at a point, in meters, and 0 outside the
	 * water.
	 */
	depthAt(x: number, z: number): number;
	/** True when the point lies over the water, where its depth is above 0. */
	contains(x: number, z: number): boolean;
	/**
	 * The current at a point, as a velocity in meters a second, written into `out`.
	 * It is zero for still water. A river carries its current along its middle line, or along the
	 * `current` function that it gives.
	 */
	currentAt(x: number, z: number, out: [x: number, z: number]): void;
}

/**
 * A body's frame path: the same queries as `WaterBody`, with the point in a list that holds x at
 * `PLACE_X` and z at `PLACE_Z`, so no fraction crosses a call as an argument.
 */
export interface SampledBody extends WaterBody {
	/** True when a point that `place` holds lies over the water. */
	containsAt(place: ArrayLike<number>): boolean;
	/** Writes the current at a point that `place` holds into `out`. */
	currentInto(place: ArrayLike<number>, out: [x: number, z: number]): void;
}

/** Where a place list holds a point's coordinates. */
const PLACE_X = 0;
const PLACE_Z = 1;

/** The point that a scalar query writes before it calls the list form. */
const POINT = new Float64Array(2);

/** The smallest width, depth or distance that a shape takes. */
const SMALL = 1e-4;

/** The share of the half width beyond the edge over which a river's bed rises to the surface. */
const RIVER_EDGE = 1.33;

/** The depth profile across a river: full in the middle, falling to nothing at its edge. */
function acrossDepth(across: number): number {
	return 1 - math.smoothstep(across, 0.72, 1.32);
}

/** An error of the water add-on's own. */
function error(message: string): Error {
	const error = new Error(`@null3d/water: ${message}`);
	error.name = 'WaterError';
	return error;
}

/** The number of a setting, or an error that names it. */
function numberSetting(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value))
		throw error(`the water ${what} must be a finite number`);
	return value;
}

/** The value of a per-point setting at one middle point. */
function atPoint(
	value: number | readonly number[],
	index: number,
	what: string,
	least: number,
): number {
	const number = numberSetting(typeof value === 'number' ? value : value[index], what);
	if (number < least)
		throw error(`the water ${what} must be ${least} or more, and it is ${number}`);
	return number;
}

/** One segment of a river's middle line, with the values at both of its ends. */
interface Segment {
	readonly ax: number;
	readonly az: number;
	readonly bx: number;
	readonly bz: number;
	/** Its length in meters. */
	readonly length: number;
	/** The direction of the current along it, as a unit vector. */
	readonly dx: number;
	readonly dz: number;
	/** The distance along the river at its first end, in meters. */
	readonly along: number;
	/** The half width at its first and second ends, in meters. */
	readonly halfA: number;
	readonly halfB: number;
	/** The depth at its first and second ends, in meters. */
	readonly depthA: number;
	readonly depthB: number;
}

/** What a nearest-segment search found, written in place so a query allocates nothing. */
interface Nearest {
	segment: Segment | undefined;
	/** The distance from the point to the segment, in meters. */
	distance: number;
	/** The place along the segment, from 0 at its first end to 1 at its second. */
	share: number;
}

/**
 * Finds the segment of a river's middle line nearest to a point, and how far the point lies from
 * it. It writes into `found`, so a frame allocates nothing.
 */
function nearestSegment(
	segments: readonly Segment[],
	place: ArrayLike<number>,
	found: Nearest,
): void {
	const x = place[PLACE_X] as number;
	const z = place[PLACE_Z] as number;
	let best = Number.POSITIVE_INFINITY;
	found.segment = undefined;
	// An indexed loop: the view from under the water asks for the current in every frame.
	for (let index = 0; index < segments.length; index++) {
		const segment = segments[index] as Segment;
		const px = x - segment.ax;
		const pz = z - segment.az;
		const along = Math.min(Math.max(px * segment.dx + pz * segment.dz, 0), segment.length);
		const qx = px - segment.dx * along;
		const qz = pz - segment.dz * along;
		// A square root rather than Math.hypot, whose rest arguments can allocate in every call.
		const distance = Math.sqrt(qx * qx + qz * qz);
		if (distance < best) {
			best = distance;
			found.segment = segment;
			found.distance = distance;
			found.share = along / segment.length;
		}
	}
}

/** Resolves a river shape into the body that the add-on draws. */
function riverBody(shape: RiverShape): SampledBody {
	startWaterMath();
	const { middle } = shape;
	if (!Array.isArray(middle) || middle.length < 2)
		throw error('a river needs at least two points along its middle line');
	const speed = numberSetting(shape.speed ?? 0.35, 'current speed');
	if (speed < 0) throw error('the water current speed must be 0 or more');
	const count = middle.length;
	const xs = new Float64Array(count);
	const zs = new Float64Array(count);
	const along = new Float64Array(count);
	const halves = new Float64Array(count);
	const depths = new Float64Array(count);
	const depth = shape.depth;
	for (let i = 0; i < count; i++) {
		const [x, z] = middle[i] as WaterPoint;
		xs[i] = numberSetting(x, 'middle point x');
		zs[i] = numberSetting(z, 'middle point z');
		halves[i] = atPoint(shape.halfWidth, i, 'half width', SMALL);
	}
	for (let i = 0; i + 1 < count; i++) {
		const length = Math.hypot(
			(xs[i + 1] as number) - (xs[i] as number),
			(zs[i + 1] as number) - (zs[i] as number),
		);
		if (length < SMALL) throw error('two points of a river middle line must not be the same');
		along[i + 1] = (along[i] as number) + length;
	}
	for (let i = 0; i < count; i++) {
		const at =
			typeof depth === 'function'
				? numberSetting(depth(xs[i] as number, zs[i] as number, along[i] as number), 'depth')
				: Array.isArray(depth)
					? numberSetting(depth[i], 'depth')
					: numberSetting(depth ?? 1, 'depth');
		if (at < 0) throw error('the water depth must be 0 or more');
		depths[i] = at;
	}
	const segments: Segment[] = [];
	for (let i = 0; i + 1 < count; i++) {
		const ax = xs[i] as number;
		const az = zs[i] as number;
		const bx = xs[i + 1] as number;
		const bz = zs[i + 1] as number;
		const length = (along[i + 1] as number) - (along[i] as number);
		segments.push({
			ax,
			az,
			bx,
			bz,
			length,
			dx: (bx - ax) / length,
			dz: (bz - az) / length,
			along: along[i] as number,
			halfA: halves[i] as number,
			halfB: halves[i + 1] as number,
			depthA: depths[i] as number,
			depthB: depths[i + 1] as number,
		});
	}
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minZ = Number.POSITIVE_INFINITY;
	let maxZ = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < count; i++) {
		const edge = (halves[i] as number) * RIVER_EDGE;
		minX = Math.min(minX, (xs[i] as number) - edge);
		maxX = Math.max(maxX, (xs[i] as number) + edge);
		minZ = Math.min(minZ, (zs[i] as number) - edge);
		maxZ = Math.max(maxZ, (zs[i] as number) + edge);
	}
	const found: Nearest = { segment: undefined, distance: 0, share: 0 };
	const bed = shape.bed;
	const flow = shape.current;
	const flowInto = shape.currentInto;
	// The segments' place in the module's buffer, taken once when it has loaded.
	let wasmOffset = -1;
	let wasmCount = 0;
	const ensureWasm = () => {
		const math = waterMath();
		if (!math) return undefined;
		if (wasmOffset < 0) {
			const offset = math.reserveRiver(segments.length);
			if (offset < 0) return undefined;
			const data = math.riverData;
			for (let i = 0; i < segments.length; i++) {
				const segment = segments[i] as Segment;
				const at = (offset + i) * RIVER_SEGMENT_FLOATS;
				data[at] = segment.ax;
				data[at + 1] = segment.az;
				data[at + 2] = segment.dx;
				data[at + 3] = segment.dz;
				data[at + 4] = segment.length;
				data[at + 5] = segment.halfA;
				data[at + 6] = segment.halfB;
				data[at + 7] = segment.depthA;
				data[at + 8] = segment.depthB;
			}
			wasmOffset = offset;
			wasmCount = segments.length;
		}
		return math;
	};
	const containsAt = (place: ArrayLike<number>): boolean => {
		const math = ensureWasm();
		if (math)
			return math.riverContains(
				wasmOffset,
				wasmCount,
				place[PLACE_X] as number,
				place[PLACE_Z] as number,
			);
		nearestSegment(segments, place, found);
		const segment = found.segment;
		if (!segment) return false;
		const half = segment.halfA + (segment.halfB - segment.halfA) * found.share;
		return found.distance < half * 1.32;
	};
	const currentInto = (place: ArrayLike<number>, out: [x: number, z: number]): void => {
		if (flowInto) {
			// The shape's list form writes the two parts itself, so the call passes no fraction.
			flowInto(place, out);
			if (!Number.isFinite(out[0] as number))
				throw error('the water current x must be a finite number');
			if (!Number.isFinite(out[1] as number))
				throw error('the water current z must be a finite number');
			return;
		}
		if (flow) {
			// The shape's numeric current function takes a point, so its answer is read by index.
			const current = flow(place[PLACE_X] as number, place[PLACE_Z] as number);
			out[0] = numberSetting(current[0], 'current x');
			out[1] = numberSetting(current[1], 'current z');
			return;
		}
		const math = ensureWasm();
		if (math) {
			math.riverCurrent(
				wasmOffset,
				wasmCount,
				place[PLACE_X] as number,
				place[PLACE_Z] as number,
				speed,
				out,
			);
			return;
		}
		nearestSegment(segments, place, found);
		const segment = found.segment;
		if (!segment || speed === 0) {
			out[0] = 0;
			out[1] = 0;
			return;
		}
		out[0] = segment.dx * speed;
		out[1] = segment.dz * speed;
	};
	const depthOf = (place: ArrayLike<number>): number => {
		const x = place[PLACE_X] as number;
		const z = place[PLACE_Z] as number;
		if (bed) return Math.max(0, numberSetting(bed(x, z), 'bed depth'));
		const math = ensureWasm();
		if (math) return math.riverDepth(wasmOffset, wasmCount, x, z);
		nearestSegment(segments, place, found);
		const segment = found.segment;
		if (!segment) return 0;
		const half = segment.halfA + (segment.halfB - segment.halfA) * found.share;
		const across = found.distance / half;
		if (across >= 1.32) return 0;
		const deep = segment.depthA + (segment.depthB - segment.depthA) * found.share;
		return deep * acrossDepth(across);
	};
	return {
		kind: 'river',
		minX,
		maxX,
		minZ,
		maxZ,
		depthAt(x, z) {
			POINT[PLACE_X] = x;
			POINT[PLACE_Z] = z;
			return depthOf(POINT);
		},
		contains(x, z) {
			POINT[PLACE_X] = x;
			POINT[PLACE_Z] = z;
			return containsAt(POINT);
		},
		currentAt(x, z, out) {
			POINT[PLACE_X] = x;
			POINT[PLACE_Z] = z;
			currentInto(POINT, out);
		},
		containsAt,
		currentInto,
	};
}

/** The distance from a point to the nearest edge of an outline. */
export function fromShore(shore: readonly WaterPoint[], x: number, z: number): number {
	let best = Number.POSITIVE_INFINITY;
	for (let i = 0; i < shore.length; i++) {
		const [ax, az] = shore[i] as WaterPoint;
		const [bx, bz] = shore[(i + 1) % shore.length] as WaterPoint;
		const dx = bx - ax;
		const dz = bz - az;
		const length = Math.hypot(dx, dz);
		if (length < SMALL) continue;
		const share = math.clamp(((x - ax) * dx + (z - az) * dz) / (length * length), 0, 1);
		best = Math.min(best, Math.hypot(x - (ax + dx * share), z - (az + dz * share)));
	}
	return best;
}

/** True when a point that `place` holds lies inside an outline, by the even-odd rule. */
function insideOutline(shore: readonly WaterPoint[], place: ArrayLike<number>): boolean {
	const x = place[PLACE_X] as number;
	const z = place[PLACE_Z] as number;
	let inside = false;
	// The corners are read by index: destructuring would make an iterator for each one, and the
	// view from under the water asks for the surface in every frame.
	for (let i = 0, j = shore.length - 1; i < shore.length; j = i++) {
		const a = shore[i] as WaterPoint;
		const b = shore[j] as WaterPoint;
		const xi = a[0];
		const zi = a[1];
		const xj = b[0];
		const zj = b[1];
		if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
	}
	return inside;
}

/** Resolves a lake shape into the body that the add-on draws. */
function lakeBody(shape: LakeShape): SampledBody {
	const { shore } = shape;
	if (!Array.isArray(shore) || shore.length < 3)
		throw error('a lake needs at least three points around its shore');
	const points: WaterPoint[] = [];
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minZ = Number.POSITIVE_INFINITY;
	let maxZ = Number.NEGATIVE_INFINITY;
	for (const [x, z] of shore) {
		const px = numberSetting(x, 'shore point x');
		const pz = numberSetting(z, 'shore point z');
		points.push([px, pz]);
		minX = Math.min(minX, px);
		maxX = Math.max(maxX, px);
		minZ = Math.min(minZ, pz);
		maxZ = Math.max(maxZ, pz);
	}
	// A shore with no area would make a lake that holds no water.
	let area = 0;
	for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
		const [xi, zi] = points[i] as WaterPoint;
		const [xj, zj] = points[j] as WaterPoint;
		area += xj * zi - xi * zj;
	}
	if (Math.abs(area) < SMALL) throw error('the points around a lake shore must enclose an area');
	const depth = shape.depth ?? 2;
	const bed = shape.bed;
	const shoreWidth = numberSetting(shape.shoreWidth ?? 2, 'shore width');
	if (shoreWidth < SMALL) throw error('the water shore width must be above 0');
	if (typeof depth === 'number' && depth < 0) throw error('the water depth must be 0 or more');
	const containsAt = (place: ArrayLike<number>): boolean => insideOutline(points, place);
	const currentInto = (_place: ArrayLike<number>, out: [x: number, z: number]): void => {
		out[0] = 0;
		out[1] = 0;
	};
	const depthOf = (place: ArrayLike<number>): number => {
		const x = place[PLACE_X] as number;
		const z = place[PLACE_Z] as number;
		if (bed) return Math.max(0, numberSetting(bed(x, z), 'bed depth'));
		if (!insideOutline(points, place)) return 0;
		const from = fromShore(points, x, z);
		if (typeof depth === 'function') {
			const at = numberSetting(depth(x, z, from), 'depth');
			return at < 0 ? 0 : at;
		}
		return depth * math.smoothstep(from, 0, shoreWidth);
	};
	return {
		kind: 'lake',
		minX,
		maxX,
		minZ,
		maxZ,
		depthAt(x, z) {
			POINT[PLACE_X] = x;
			POINT[PLACE_Z] = z;
			return depthOf(POINT);
		},
		contains(x, z) {
			POINT[PLACE_X] = x;
			POINT[PLACE_Z] = z;
			return containsAt(POINT);
		},
		currentAt(x, z, out) {
			POINT[PLACE_X] = x;
			POINT[PLACE_Z] = z;
			currentInto(POINT, out);
		},
		containsAt,
		currentInto,
	};
}

/**
 * Resolves a shape into the water body that the add-on draws: its bounds, the depth of its bed at a
 * point, and the current there.
 *
 * @category api/water
 */
export function waterBody(shape: WaterShape): WaterBody {
	startWaterMath();
	if (shape?.kind === 'river') return riverBody(shape);
	if (shape?.kind === 'lake') return lakeBody(shape);
	throw error('a shape must be a river or a lake');
}
