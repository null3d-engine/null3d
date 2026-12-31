// The shore map and the shore wave's shapes: a world-anchored depth map baked once from a ground
// height, the travel time of the swell from the waterline, and the formulas that the ocean and wash
// shaders mirror on every GPU path. The swell slows in the shallows, so the fronts of its breakers
// follow the depth contours and curve toward the shore. The wash's wet line and its drying follow
// from the same clock at past periods, so it needs no state.
import type { MeshArrays } from '@null3d/engine';

/** The seconds between two shore breakers by default. */
export const SHORE_PERIOD = 9;
/** The height a breaker reaches at its break by default, in meters. */
export const SHORE_HEIGHT = 0.9;
/** The depth at which the swell starts to break by default, in meters. */
export const SHORE_BREAK_DEPTH = 3;
/** The meters above the waterline that the swash runs up the sand by default. */
export const SHORE_RUN_UP = 1.2;
/** The seconds over which the wet film dries by default. */
export const SHORE_DRY_TIME = 12;
/** The shore map's texels along each side by default. */
export const SHORE_TEXELS = 256;
/** The greatest depth the map stores, in meters. */
export const SHORE_DEPTH_LIMIT = 32;
/** The greatest travel time the map stores, in seconds. */
export const SHORE_TAU_LIMIT = 60;
/** The share of the map's width and height over which its border fades the shore to nothing. */
export const SHORE_EDGE_FADE = 0.06;
/** How far below the waterline the surf mesh reaches, in meters of depth. */
const SURF_LAND = 0.2;
/** The meters of depth past the break where the surf mesh hands the water back to the sea. */
export const SHORE_FADE = 1.5;
/** How far past the highest swash the wash mesh reaches up the sand, in meters. */
const WASH_MARGIN = 0.5;
/** The width of a surf mesh cell's aim, in meters. */
const SURF_CELL = 1.6;

/**
 * A shore for `createOcean`: the box of its baked map, the ground's depth, and the shape of its
 * breakers and wash.
 *
 * @category api/water
 */
export interface OceanShore {
	/** The world point that the map's first corner covers, as [x, z] in meters. */
	readonly origin: readonly [x: number, z: number];
	/** The world size that the map covers, as [x, z] in meters. */
	readonly size: readonly [x: number, z: number];
	/** The map's texels along x. It is 256 by default. */
	readonly width?: number;
	/** The map's texels along z. It is 256 by default. */
	readonly height?: number;
	/**
	 * The depth of the water at a point, in meters: positive under the surface, zero or negative on
	 * dry land. The map is baked from it once at setup, and the meshes of the surf and the wash take
	 * their heights from it.
	 */
	readonly depthAt: (x: number, z: number) => number;
	/** The seconds between two breakers. It is 9 by default. */
	readonly period?: number;
	/** The height that a breaker reaches at its break, in meters. It is 0.9 by default. */
	readonly breakHeight?: number;
	/** The depth at which the swell starts to break, in meters. It is 3 by default. */
	readonly breakDepth?: number;
	/** The meters above the waterline that the swash runs up the sand. It is 1.2 by default. */
	readonly runUp?: number;
	/** The seconds over which the wet film dries. It is 12 by default. */
	readonly dryTime?: number;
}

/**
 * The shore map, baked once.
 *
 * @category api/water
 */
export interface ShoreMap {
	/** The world point that the map's first corner covers, as [x, z] in meters. */
	readonly origin: readonly [x: number, z: number];
	/** The world size that the map covers, as [x, z] in meters. */
	readonly size: readonly [x: number, z: number];
	/** The map's texels along x. */
	readonly width: number;
	/** The map's texels along z. */
	readonly height: number;
	/** The meters that one texel covers, as [x, z]. */
	readonly cell: readonly [x: number, z: number];
	/**
	 * The map's texture data: four numbers a texel, with the depth in the first, the travel time from
	 * the waterline in the second, and zeros in the other two, which the texture format requires.
	 */
	readonly data: Float32Array;
}

/**
 * The shape of a shore's waves, as the options give it, filled with the defaults.
 *
 * @category api/water
 */
export interface ShoreShape {
	/** The seconds between two breakers. */
	readonly period: number;
	/** The height that a breaker reaches at its break, in meters. */
	readonly breakHeight: number;
	/** The depth at which the swell starts to break, in meters. */
	readonly breakDepth: number;
	/** The meters above the waterline that the swash runs up the sand. */
	readonly runUp: number;
	/** The seconds over which the wet film dries. */
	readonly dryTime: number;
}

/** An error that names the add-on and the shore. */
function shoreError(detail: string): Error {
	return new Error(`@null3d/water: ${detail}`);
}

/** A finite number of at least `least`, or throws. */
function finiteAtLeast(value: number, least: number, name: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < least)
		throw shoreError(`the shore's ${name} must be a finite number of at least ${least}`);
	return value;
}

/** A smooth step from 0 at `from` to 1 at `to`, over a decreasing range too. */
function smoothstep(from: number, to: number, value: number): number {
	const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
	return t * t * (3 - 2 * t);
}

/** The shape of a shore's waves from its options, refused when a number cannot make a wave.
 *
 * @category api/water
 */
export function shoreShape(options: OceanShore): ShoreShape {
	return {
		period: finiteAtLeast(options.period ?? SHORE_PERIOD, 0.5, 'period'),
		breakHeight: finiteAtLeast(options.breakHeight ?? SHORE_HEIGHT, 0.01, 'break height'),
		breakDepth: finiteAtLeast(options.breakDepth ?? SHORE_BREAK_DEPTH, 0.2, 'break depth'),
		runUp: finiteAtLeast(options.runUp ?? SHORE_RUN_UP, 0.05, 'run-up'),
		dryTime: finiteAtLeast(options.dryTime ?? SHORE_DRY_TIME, 0.1, 'dry time'),
	};
}

/** The deep-water speed of a swell of `period` seconds, in meters a second. */
function deepSpeed(period: number): number {
	return (9.81 * period) / (2 * Math.PI);
}

/** The speed of a wave over water of `depth` meters, in meters a second, capped at the deep speed. */
function shallowSpeed(depth: number, deep: number): number {
	return Math.min(deep, Math.sqrt(9.81 * Math.max(depth, 0.02)));
}

/** The shore's travel time is zero on land and at the waterline, and least along the fastest water.
 *
 * @category api/water
 */
export function bakeShoreMap(
	options: OceanShore,
	shape: ShoreShape = shoreShape(options),
): ShoreMap {
	const { origin, size, depthAt } = options;
	const width = options.width ?? SHORE_TEXELS;
	const height = options.height ?? SHORE_TEXELS;
	if (!Number.isInteger(width) || width < 8 || width > 512)
		throw shoreError('the shore map needs 8 to 512 texels along x');
	if (!Number.isInteger(height) || height < 8 || height > 512)
		throw shoreError('the shore map needs 8 to 512 texels along z');
	for (const value of [...origin, ...size])
		if (typeof value !== 'number' || !Number.isFinite(value))
			throw shoreError('the shore map needs finite numbers for its origin and size');
	if (!(size[0] > 0) || !(size[1] > 0))
		throw shoreError('the shore map needs a finite size above 0 in each axis');
	if (typeof depthAt !== 'function') throw shoreError('the shore needs a depthAt function');
	const cellX = size[0] / width;
	const cellZ = size[1] / height;
	const count = width * height;
	const depth = new Float32Array(count);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const value = depthAt(origin[0] + (x + 0.5) * cellX, origin[1] + (y + 0.5) * cellZ);
			depth[y * width + x] = Number.isFinite(value)
				? Math.min(Math.max(value, -SHORE_DEPTH_LIMIT), SHORE_DEPTH_LIMIT)
				: SHORE_DEPTH_LIMIT;
		}
	// The travel time: zero on land and at the waterline, then the least time to reach each texel
	// from its settled neighbours, faster over deep water. Sweeps in opposite directions settle
	// a shore that bends in any direction.
	const deep = deepSpeed(shape.period);
	const tau = new Float32Array(count).fill(SHORE_TAU_LIMIT);
	// The speed of the swell at each texel, so a sweep reads one number rather than a root.
	const speed = new Float32Array(count);
	for (let i = 0; i < count; i++) {
		const here = depth[i] as number;
		speed[i] = shallowSpeed(here > 0 ? here : 0, deep);
		if (here <= 0) tau[i] = 0;
	}
	const diagonal = Math.hypot(cellX, cellZ);
	for (const [dx, dy] of [
		[1, 1],
		[-1, 1],
		[1, -1],
		[-1, -1],
	] as const) {
		for (let k = 0; k < count; k++) {
			const x = dx > 0 ? k % width : width - 1 - (k % width);
			const y = dy > 0 ? Math.floor(k / width) : height - 1 - Math.floor(k / width);
			const index = y * width + x;
			if ((depth[index] as number) <= 0) continue;
			let best = tau[index] as number;
			for (const [ox, oz] of [
				[-dx, 0],
				[0, -dy],
				[-dx, -dy],
			] as const) {
				const nx = x + ox;
				const nz = y + oz;
				if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
				const neighbour = nz * width + nx;
				const from = tau[neighbour] as number;
				const step = ox !== 0 && oz !== 0 ? diagonal : ox !== 0 ? cellX : cellZ;
				const time = from + (2 * step) / ((speed[index] as number) + (speed[neighbour] as number));
				if (time < best) best = time;
			}
			tau[index] = Math.min(best, SHORE_TAU_LIMIT);
		}
	}
	const data = new Float32Array(count * 4);
	for (let i = 0; i < count; i++) {
		data[i * 4] = depth[i] as number;
		data[i * 4 + 1] = Math.min(Math.max(tau[i] as number, 0), SHORE_TAU_LIMIT);
	}
	return { origin, size, width, height, cell: [cellX, cellZ], data };
}

/** A scratch for the map's numbers, so a read in a frame makes no object. */
const read = new Float32Array(4);

/** The map's four numbers at a world point, linearly sampled, with the nearest texel past its edges:
 * depth, travel time and the two zeros that fill the texture row.
 *
 * @category api/water
 */
export function shoreAt(
	map: ShoreMap,
	x: number,
	z: number,
	out: Float32Array = read,
): Float32Array {
	const u = (x - map.origin[0]) / map.cell[0] - 0.5;
	const v = (z - map.origin[1]) / map.cell[1] - 0.5;
	const x0 = Math.floor(u);
	const y0 = Math.floor(v);
	const fx = u - x0;
	const fy = v - y0;
	const at = (ix: number, iy: number, c: number): number => {
		const cx = Math.min(Math.max(ix, 0), map.width - 1);
		const cy = Math.min(Math.max(iy, 0), map.height - 1);
		return map.data[(cy * map.width + cx) * 4 + c] as number;
	};
	for (let c = 0; c < 4; c++) {
		const a = at(x0, y0, c) + (at(x0 + 1, y0, c) - at(x0, y0, c)) * fx;
		const b = at(x0, y0 + 1, c) + (at(x0 + 1, y0 + 1, c) - at(x0, y0 + 1, c)) * fx;
		out[c] = a + (b - a) * fy;
	}
	return out;
}

/** The fade of the shore's own work over the map's border, so a box's edge never shows.
 *
 * @category api/water
 */
export function shoreEdge(x: number, z: number, map: ShoreMap): number {
	if (!(map.size[0] > 0) || !(map.size[1] > 0)) return 0;
	const u = (x - map.origin[0]) / map.size[0];
	const v = (z - map.origin[1]) / map.size[1];
	return (
		smoothstep(0, SHORE_EDGE_FADE, u) *
		smoothstep(0, SHORE_EDGE_FADE, 1 - u) *
		smoothstep(0, SHORE_EDGE_FADE, v) *
		smoothstep(0, SHORE_EDGE_FADE, 1 - v)
	);
}

/** The wobble that makes breakers arrive at different times along the shore, in radians.
 *
 * @category api/water
 */
export function shoreWobble(x: number, z: number): number {
	return 1.7 * Math.sin(x * 0.031 + z * 0.047 + 0.9) + 0.8 * Math.sin(x * 0.079 - z * 0.061 + 2.1);
}

/** The turn of a shore breaker at a world point, in radians, the shader's own clock.
 *
 * @category api/water
 */
export function shoreTurn(x: number, z: number, tau: number, time: number, period: number): number {
	return 2 * Math.PI * (time / period + tau / period) + shoreWobble(x, z);
}

/** The height in meters that the shore swell adds at a point, the shader's own formula.
 *
 * @category api/water
 */
export function shoreWaveAt(
	map: ShoreMap,
	x: number,
	z: number,
	time: number,
	shape: ShoreShape,
): number {
	if (!(map.size[0] > 0) || !(map.size[1] > 0)) return 0;
	if (x < map.origin[0] || z < map.origin[1]) return 0;
	if (x > map.origin[0] + map.size[0] || z > map.origin[1] + map.size[1]) return 0;
	shoreAt(map, x, z, read);
	const depth = read[0] as number;
	const tau = read[1] as number;
	if (depth <= 0 || tau >= SHORE_TAU_LIMIT) return 0;
	const growth = Math.min(
		Math.max(0.6 * (Math.max(shape.breakDepth, 0.1) / Math.max(depth, 0.08)) ** 0.25, 0.6),
		1.25,
	);
	const standing = smoothstep(shape.breakDepth, shape.breakDepth * 0.35, depth);
	const turn = shoreTurn(x, z, tau, time, shape.period);
	const crest = Math.sin(turn) + 0.32 * standing * Math.sin(2 * turn + 0.7);
	const land = smoothstep(0, 0.3, depth);
	const far = 1 - smoothstep(SHORE_TAU_LIMIT * 0.8, SHORE_TAU_LIMIT, tau);
	return shape.breakHeight * growth * land * far * shoreEdge(x, z, map) * crest;
}

/** The share of white water that a shore breaker leaves at a point, the shader's own formula.
 *
 * @category api/water
 */
export function shoreBreakAt(
	map: ShoreMap,
	x: number,
	z: number,
	time: number,
	shape: ShoreShape,
): number {
	if (!(map.size[0] > 0) || !(map.size[1] > 0)) return 0;
	if (x < map.origin[0] || z < map.origin[1]) return 0;
	if (x > map.origin[0] + map.size[0] || z > map.origin[1] + map.size[1]) return 0;
	shoreAt(map, x, z, read);
	const depth = read[0] as number;
	const tau = read[1] as number;
	if (depth <= 0 || depth >= shape.breakDepth || tau >= SHORE_TAU_LIMIT) return 0;
	const turn = shoreTurn(x, z, tau, time, shape.period);
	const breaking = smoothstep(shape.breakDepth, shape.breakDepth * 0.45, depth);
	const behind = 0.5 + 0.5 * Math.cos(turn - 0.9);
	return breaking * smoothstep(0.35, 0.9, behind) * shoreEdge(x, z, map);
}

/** The swash's reach above the waterline at one turn, before its set varies.
 *
 * @category api/water
 */
export function swashReachShape(turn: number): number {
	return Math.max(0.5 + 0.5 * Math.sin(turn - 1.2), 0) ** 1.25;
}

/** The turn at which a swash reaches the farthest up the sand. */
const WASH_PEAK_TURN = 1.2 + Math.PI / 2;

/** The share of the run-up that the slow set of waves gives at `time`.
 *
 * @category api/water
 */
export function washSet(x: number, z: number, time: number, shape: ShoreShape): number {
	return (
		0.78 + 0.22 * Math.sin(time / (shape.period * 5.3) + 1.4 * Math.sin(x * 0.013 + z * 0.017))
	);
}

/** The meters that the swash runs up the sand now: the current reach.
 *
 * @category api/water
 */
export function washNow(x: number, z: number, time: number, shape: ShoreShape): number {
	const turn = shoreTurn(x, z, 0, time, shape.period);
	return shape.runUp * washSet(x, z, time, shape) * swashReachShape(turn);
}

/**
 * The farthest height above the waterline that is still wet, in meters: the decaying reach of each
 * recent swash at its peak, the newest of them at its full height and the older ones less by the
 * drying since. The wash shader works out the same sum over the eight most recent peaks. An older
 * peak can matter only when the dry time is beyond about 28 periods, where the wet line stops
 * widening with a longer dry time.
 *
 * @category api/water
 */
export function washEnvelope(x: number, z: number, time: number, shape: ShoreShape): number {
	const turn = shoreTurn(x, z, 0, time, shape.period);
	const cycles = Math.floor((turn - WASH_PEAK_TURN) / (2 * Math.PI));
	let most = 0;
	for (let m = 0; m < 8; m++) {
		const peak =
			shape.period *
			((WASH_PEAK_TURN + 2 * Math.PI * (cycles - m) - shoreWobble(x, z)) / (2 * Math.PI));
		const reach = shape.runUp * washSet(x, z, peak, shape);
		most = Math.max(most, reach * Math.exp(-(time - peak) / shape.dryTime));
	}
	return most;
}

/** The map's stride between two mesh vertices for a cell aim, the nearest whole number of texels. */
export function shoreBandStride(map: ShoreMap, cell: number): number {
	if (typeof cell !== 'number' || !Number.isFinite(cell) || !(cell > 0))
		throw shoreError(`the shore mesh's cell must be a finite number above 0 and it is ${cell}`);
	return Math.max(1, Math.round(cell / Math.min(map.cell[0], map.cell[1])));
}

/**
 * The mesh of the surf band, in the world's own x and z at y 0: the shore map's cells that reach
 * from just below the waterline out to the far side of the break. The ocean's shader moves its
 * vertices by the shore wave. `cell` is the aim for the meters between vertices, 1.6 by default,
 * rounded to the nearest whole number of map texels and never below one.
 *
 * @category api/water
 */
export function surfMesh(map: ShoreMap, shape: ShoreShape, cell = SURF_CELL): MeshArrays {
	return bandMesh(
		map,
		(depth) => depth >= -SURF_LAND && depth <= shape.breakDepth + SHORE_FADE,
		false,
		cell,
	);
}

/**
 * The mesh of the wash on the sand, on the ground from under the waterline up past the run-up.
 * `cell` is the aim for the meters between vertices, as `surfMesh` takes it.
 *
 * @category api/water
 */
export function washMesh(map: ShoreMap, shape: ShoreShape, cell = SURF_CELL): MeshArrays {
	return bandMesh(
		map,
		(depth) => depth <= 0.6 && depth >= -(shape.runUp * 1.3 + WASH_MARGIN),
		true,
		cell,
	);
}

/**
 * A mesh of the shore map's cells that `keep` asks for, at the map's own texel centres. With
 * `ground` its vertices sit at the ground's height above the sea level; without it they lie at
 * the sea level, for a shader that moves them.
 */
function bandMesh(
	map: ShoreMap,
	keep: (depth: number) => boolean,
	ground: boolean,
	cellAim: number,
): MeshArrays {
	const { width, height, data, origin, cell } = map;
	const stride = shoreBandStride(map, cellAim);
	const cols = Math.ceil((width - 1) / stride) + 1;
	const rows = Math.ceil((height - 1) / stride) + 1;
	const tx = (i: number): number => Math.min(i * stride, width - 1);
	const ty = (j: number): number => Math.min(j * stride, height - 1);
	const corner = (i: number, j: number): [number, number, number] => {
		const cx = tx(i);
		const cy = ty(j);
		const at = (cy * width + cx) * 4;
		return [origin[0] + (cx + 0.5) * cell[0], data[at] as number, origin[1] + (cy + 0.5) * cell[1]];
	};
	const kept: boolean[] = new Array(cols * rows).fill(false);
	for (let j = 0; j < rows - 1; j++)
		for (let i = 0; i < cols - 1; i++) {
			let any = false;
			for (const [di, dj] of [
				[0, 0],
				[1, 0],
				[0, 1],
				[1, 1],
			] as const)
				if (keep(corner(i + di, j + dj)[1] as number)) any = true;
			kept[j * cols + i] = any;
		}
	const used = new Uint8Array(cols * rows);
	for (let j = 0; j < rows - 1; j++)
		for (let i = 0; i < cols - 1; i++) {
			if (!kept[j * cols + i]) continue;
			used[j * cols + i] = 1;
			used[j * cols + i + 1] = 1;
			used[(j + 1) * cols + i] = 1;
			used[(j + 1) * cols + i + 1] = 1;
		}
	const indexOf = new Int32Array(cols * rows).fill(-1);
	const positions: number[] = [];
	for (let j = 0; j < rows; j++)
		for (let i = 0; i < cols; i++) {
			if (!used[j * cols + i]) continue;
			indexOf[j * cols + i] = positions.length / 3;
			const [x, depth, z] = corner(i, j);
			// A wash vertex sits at the ground's height; a surf vertex at the sea level, for the shader.
			positions.push(x, ground ? -depth : 0, z);
		}
	const indices: number[] = [];
	for (let j = 0; j < rows - 1; j++)
		for (let i = 0; i < cols - 1; i++) {
			if (!kept[j * cols + i]) continue;
			const a = indexOf[j * cols + i] as number;
			const b = indexOf[j * cols + i + 1] as number;
			const c = indexOf[(j + 1) * cols + i] as number;
			const d = indexOf[(j + 1) * cols + i + 1] as number;
			// Each triangle winds so its face looks up, as the sea's own mesh does. A shore mesh wound
			// the other way lights as its underside and shows the sky's darkness instead of the sun.
			indices.push(a, c, b, b, c, d);
		}
	const normals = new Float32Array(positions.length);
	for (let at = 0; at < normals.length; at += 3) normals[at + 1] = 1;
	return {
		positions: new Float32Array(positions),
		normals,
		uvs: new Float32Array((positions.length / 3) * 2),
		indices: new Uint32Array(indices),
	};
}
