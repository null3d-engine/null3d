// Leaves that settle: they fall from their crowns, land on the ground and the water, gather where
// the wind drops them, drift with the current, go over a waterfall, and set off again in a gust.
// Unlike a particle system, whose particles follow from their birth and age alone, each leaf keeps
// its place, so it can lie still for as long as nothing moves it.
//
// The add-on's WebAssembly moves the leaves in fixed steps of the sketch's time, so a held frame
// and a slow computer both show the same leaves. A leaf at rest costs no step and no upload: it is
// a row of static batches. A leaf in motion is a row of small, dynamic ones. All batches draw
// one mesh with one material, so a leaf looks the same in either.
//
// Leaves that the page lays belong to places. A place far from the camera has no rows and runs no
// steps, so leaves over a wide scene cost one distance test for each place.
import {
	type ColorInput,
	color,
	defineFeature,
	type FeatureHandle,
	FeatureHost,
	type InstanceBatch,
	type Material,
	type MeshGeometry,
	type Object3D,
	runTask,
	type SketchContext,
} from '@null3d/engine';
import leafShader from './leaf.wgsl';
import {
	CLEAR_ERRORS,
	LEVEL_ERRORS,
	type LeafShape,
	leafArch,
	leafMesh,
	leafRibs,
	seesOutline,
} from './leaf-mesh';
import * as L from './leaves-layout';
import { LEAVES_TASK, type LeavesExports, type StartedLeaves } from './leaves-task';
import { BAD_OPTION, DESTROYED, NAMESPACE, particlesError } from './namespace';

/**
 * A crown that leaves fall from.
 *
 * @category api/particles
 */
export interface LeafCrown {
	/** The middle of the crown, in meters. */
	readonly at: readonly [x: number, y: number, z: number];
	/** How far the crown reaches from its middle, in meters. A wide crown sheds more leaves. */
	readonly radius: number;
	/** The colors of this crown's leaves. The default is the `colors` of the options. */
	readonly colors?: readonly ColorInput[];
}

/**
 * A leaf that the page lays down itself.
 *
 * @category api/particles
 */
export interface LaidLeaf {
	/** The point of the ground, the wall or the step that the leaf lies on, in meters. */
	readonly at: readonly [x: number, y: number, z: number];
	/** The way that the surface under the leaf faces. The default is up. */
	readonly normal?: readonly [x: number, y: number, z: number];
	/** Its length in meters. The default is one from the `size` of the options. */
	readonly size?: number;
	/** Its color. The default is one of the `colors` of the options, and brown for a dry leaf. */
	readonly color?: ColorInput;
	/**
	 * How loose it lies, from 0 to 1. At 0 no wind lifts it, and it only trembles, as a leaf against
	 * a wall or between roots does. At 1 a gust carries it away as it does a fallen leaf. The default
	 * is 1.
	 */
	readonly loose?: number;
}

/**
 * The ground that the leaves lie on. `terrain.ground()` of the terrain add-on is one.
 *
 * @category api/particles
 */
export interface LeafGround {
	/** The width and depth of the ground, in meters. Leaves that fall `from` crowns need it. */
	readonly size?: number;
	/** The middle of the ground across x and z. The default is `[0, 0]`. */
	readonly center?: readonly [x: number, z: number];
	/**
	 * The samples along each side of the leaves' own map of the ground, from 16 to 512. The default
	 * gives one about every 30 cm. The leaves gather by this map, so what they gather against must
	 * be wider than its samples.
	 */
	readonly samples?: number;
	/** The height of the ground at a point, in meters, or `NaN` where there is no ground. */
	height(x: number, z: number): number;
}

/**
 * A water that the leaves float on. The water that `createWater` of the water add-on returns is
 * one.
 *
 * @category api/particles
 */
export interface LeafWater {
	/** The height of the surface at rest, in meters. */
	readonly level: number;
	/** The strength of the waves, as the water's own `ripple` and `waveAmplitude`. */
	readonly ripple?: number;
	/** The height of the long waves, as a factor of their base height. */
	readonly waveAmplitude?: number;
	/** How far the wind lifts the surface, in meters for each meter a second of the air. */
	readonly windLift?: number;
	/** The parts of the water, each with the places that it covers and its current. */
	readonly bodies: readonly {
		contains(x: number, z: number): boolean;
		currentAt(x: number, z: number, out: [x: number, z: number]): void;
	}[];
}

/**
 * The air that carries the leaves. The `field` of the wind add-on's wind is one.
 *
 * @category api/particles
 */
export interface LeafWind {
	/** The wind's settings, as the wind add-on's `WindReading` lists them. */
	readonly air: {
		readonly base: ArrayLike<number>;
		readonly gust: ArrayLike<number>;
		readonly swirl: ArrayLike<number>;
		readonly sent: ArrayLike<number>;
		readonly surge: ArrayLike<number>;
	};
}

/**
 * A stone or a trunk that the leaves go around, as an upright cylinder. Leaves also lie on top of a
 * stone that gives its `height`.
 *
 * @category api/particles
 */
export interface LeafStone {
	/** The middle of its top, in meters. */
	readonly at: readonly [x: number, y: number, z: number];
	/** Its radius, in meters. */
	readonly radius: number;
	/**
	 * The height of the stone's surface at a point, in meters, or `NaN` beside the stone. The leaves
	 * read it once, at their start. Without it, they slide off the stone's top.
	 */
	height?(x: number, z: number): number;
}

/**
 * The options of `createLeaves`.
 *
 * @category api/particles
 */
export interface LeavesOptions {
	/** The crowns that the leaves fall from. Give these, `laid` or both. */
	readonly from?: readonly LeafCrown[];
	/**
	 * Leaves that lie where the page wants them from the first frame. They may lie far apart: the
	 * leaves within a few meters of each other form a place, and a place out of the draw distance
	 * costs one distance test in each frame. When the camera comes back to a place, its leaves lie as
	 * the page laid them. They need a `camera`.
	 */
	readonly laid?: readonly LaidLeaf[];
	/** The camera that the places of `laid` leaves are near to or far from. */
	readonly camera?: Object3D;
	/** The ground that they lie on. */
	readonly ground: LeafGround;
	/** The water or the waters that they float on. */
	readonly water?: LeafWater | readonly LeafWater[];
	/** The wind that carries them. Without one the air stands still. */
	readonly wind?: LeafWind;
	/** The stones and trunks that they go around and gather against. */
	readonly stones?: readonly LeafStone[];
	/**
	 * The leaves of the crowns, from 1 up. The default is 3,000. They and the `laid` ones are 16,384 at
	 * most.
	 */
	readonly count?: number;
	/**
	 * The most leaves that move at once, up to 2,048. The default is 512. Each one costs a little
	 * time in each frame, and a leaf at rest costs none.
	 */
	readonly moving?: number;
	/** The leaves that fall from the crowns each second. The default is 6. */
	readonly rate?: number;
	/** The least and the greatest length of a leaf, in meters. The default is 3.5 cm to 9 cm. */
	readonly size?: readonly [number, number];
	/** The leaves' colors, one of them for each leaf. The default is russet, ochre and brown. */
	readonly colors?: readonly ColorInput[];
	/** The darkest and the brightest shade of a color, from 0 to 1. The default is 0.55 to 0.95. */
	readonly shade?: readonly [number, number];
	/**
	 * The share of the leaves that are dry, from 0 to 1. They are brown, whatever the colors are, and
	 * curl the most. The default is a third.
	 */
	readonly dry?: number;
	/** How fast a leaf sinks through still air, in meters a second. The default is 0.9. */
	readonly fall?: number;
	/** How high a leaf lies over the ground's `height`, in meters. The default is 2 mm. */
	readonly rise?: number;
	/** The leaf's shape. The default is `'maple'`. */
	readonly shape?: LeafShape;
	/**
	 * The color of the leaves' undersides, such as the silver of an olive's. The default is a paler
	 * and duller shade of each leaf's own color.
	 */
	readonly under?: ColorInput;
	/**
	 * How strongly the leaves' ribs and side veins show, from 0 for plain blades to 1. They are drawn
	 * from the shape's texture coordinates, with no picture. The default is 1. A `mesh` of the page's
	 * own draws them only where this is given, and needs texture coordinates that are laid out as the
	 * shape's: across the leaf, and from its tip down to its stem.
	 */
	readonly veins?: number;
	/**
	 * How far from the camera the shape keeps its triangles, as a factor. A leaf of six centimeters
	 * takes 6 triangles from about five meters away and 2 from about fourteen; 0.5 halves both
	 * distances. The default is 1.
	 */
	readonly detail?: number;
	/**
	 * A mesh of the page's own in place of the shape: one unit long, flat across x and z. The driest
	 * leaf draws at its full height, and the freshest at about a third of it.
	 */
	readonly mesh?: MeshGeometry;
	/**
	 * A material of the page's own, which draws both sides of its triangles. The leaves' colors
	 * multiply its color.
	 */
	readonly material?: Material;
	/** Whether the leaves cast shadows. The default is true. */
	readonly castShadows?: boolean;
	/** The layers that the leaves are on, as a 32-bit mask. */
	readonly layers?: number;
	/** The seed of the leaves' random numbers. The same seed gives the same leaves. */
	readonly seed?: number;
}

/**
 * The leaves that `createLeaves` made.
 *
 * @category api/particles
 */
export interface Leaves {
	/** The leaves in all. */
	readonly count: number;
	/** The leaves that move now. */
	readonly moving: number;
	/**
	 * The batches of the leaves at rest and in motion. Each kind has one that casts shadows near the
	 * camera, and one that casts none beyond.
	 */
	readonly batches: readonly InstanceBatch[];
	/**
	 * Moves the leaves on to the sketch's time. Call it in every frame, after the wind's `update`.
	 * It allocates nothing.
	 */
	update(): void;
	/** Takes the leaves out of the scene. */
	destroy(): void;
}

/** How far from the camera the leaves draw on each preset, from Low to Ultra, in meters. */
const PRESET_DISTANCE = [30, 45, 70, 100] as const;
/** How far from the camera the leaves in motion cast shadows on each preset, in meters. */
const PRESET_SHADOWS = [4, 5, 7, 10] as const;
/**
 * How far from the camera the leaves at rest cast shadows on each preset, in meters. Such a shadow
 * lies close under its leaf, so from farther away it is thinner than a texel of the shadow map.
 */
const PRESET_RESTING_SHADOWS = [2, 2.5, 3, 4] as const;
/** The most laid leaves that a place shows on each preset, spread over all of the place. */
const PRESET_LAID = [150, 350, 1000, 16_384] as const;
/** The settings of the preset in use, which all leaves of a sketch share. */
interface Distances {
	host: FeatureHost;
	feature: FeatureHandle;
	/**
	 * The settings that a frame reads, in the order draw distance, shadow distance, resting shadow
	 * distance and laid leaves. The quality callback writes them, so a frame reads no getter.
	 */
	values: Float64Array;
	/** The sets of leaves that read them. */
	sets: number;
}
const DISTANCES = new WeakMap<object, Distances>();
/** The share of a leaf's soft light that goes through to its other side, as measured leaves pass. */
const THROUGH = 0.4;
/** The meters between two samples of the ground, where the options name no number. */
const SAMPLE = 0.3;
/** How far from its first leaf a place of laid leaves reaches, and how far its map of the ground goes
 * on past its leaves, in meters. A gust carries the leaves over that ground. */
const PLACE_REACH = 8;
const PLACE_MARGIN = 4;
/**
 * The most places of laid leaves that have a map of the ground, which are the nearest ones to the
 * camera. The wind lifts leaves only there. Farther out they lie and tremble.
 */
const MOST_MAPS = 32;
/** The samples of the ground that one frame takes for such a map, so that no frame waits for it. */
const SAMPLES_A_FRAME = 500;
/** The most leaves of a set. */
const MOST_LEAVES = 16_384;
/** The wind near the ground at which lying leaves start to tremble, and how much more it takes until
 * they tremble in full, in meters a second. */
const TREMBLES = [0.8, 5] as const;
const DEFAULT_COLORS: readonly ColorInput[] = [
	'#8f3a1e',
	'#a8602a',
	'#b98534',
	'#8a5a2b',
	'#6f4a2a',
	'#9c8a3c',
];
/** The numbers of the wind's settings, before its ring of pushes. */
const AIR_SETTINGS = 17;
/** Where the ring keeps the gust that a page sent. */
const SENT = L.H_AIR + AIR_SETTINGS + 12;

const need = (good: boolean, detail: string): void => {
	if (!good) throw particlesError(BAD_OPTION, `createLeaves() ${detail}`);
};
const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isPlace = (x: readonly unknown[] | undefined): boolean =>
	Array.isArray(x) && x.length === 3 && x.every(isNumber);

const listOf = <T>(x: T | readonly T[] | undefined): readonly T[] =>
	x === undefined ? [] : Array.isArray(x) ? x : [x as T];

/** Checks the options that the module cannot work with. */
function check(o: LeavesOptions): void {
	const { from = [], laid = [] } = o;
	need(
		Array.isArray(from) && Array.isArray(laid) && from.length + laid.length > 0,
		'needs `from`, a list of one crown or more, or `laid`, a list of leaves.',
	);
	for (const crown of from)
		need(
			isPlace(crown.at) && isNumber(crown.radius) && crown.radius > 0,
			'needs an `at` of three numbers and a `radius` above 0 for each crown in `from`.',
		);
	for (const { colors } of [o, ...from])
		need(colors === undefined || colors.length > 0, 'got `colors` with no color in it.');
	for (const { at, normal, size, loose } of laid)
		need(
			isPlace(at) &&
				(normal === undefined || (isPlace(normal) && normal[1] > 0)) &&
				(size === undefined || (isNumber(size) && size > 0)) &&
				(loose === undefined || (isNumber(loose) && loose >= 0 && loose <= 1)),
			'needs an `at` of three numbers for each leaf in `laid`, a `normal` that points up, a `size` above 0 and a `loose` from 0 to 1.',
		);
	const { shape } = o;
	need(
		typeof shape !== 'object' || seesOutline(shape),
		'needs a `shape` with four points or more on its `side`, from the tip on the rib to the stem on the rib, that one place on the rib sees all of.',
	);
	need(laid.length === 0 || o.camera !== undefined, 'needs a `camera` for the leaves in `laid`.');
	need(typeof o.ground?.height === 'function', 'needs `ground` with a `height` function.');
	need(
		from.length === 0 || (isNumber(o.ground.size) && o.ground.size > 0),
		'needs `ground` with a `size` above 0 for leaves that fall.',
	);
	const all = laid.length + (from.length > 0 ? (o.count ?? 3000) : 0);
	need(
		all <= MOST_LEAVES,
		`got ${all} leaves with the laid ones, more than the ${MOST_LEAVES} that one set holds.`,
	);
	const { center, samples } = o.ground;
	need(
		center === undefined || (center.length === 2 && center.every(isNumber)),
		`got ground.center ${center}, not two numbers.`,
	);
	need(
		samples === undefined || (Number.isInteger(samples) && samples >= 16 && samples <= 512),
		`got ground.samples ${samples}, not a whole number from 16 to 512.`,
	);
	for (const [name, value, most] of [
		['count', o.count, MOST_LEAVES],
		['moving', o.moving, 2_048],
	] as const)
		need(
			value === undefined || (Number.isInteger(value) && value > 0 && value <= most),
			`got ${name} ${value}, not a whole number from 1 to ${most}.`,
		);
	for (const name of ['rate', 'rise', 'seed'] as const)
		need(
			o[name] === undefined || (isNumber(o[name]) && o[name] >= 0),
			`got ${name} ${o[name]}, not a number of 0 or more.`,
		);
	for (const name of ['size', 'shade'] as const) {
		const range = o[name];
		need(
			range === undefined ||
				(range.length === 2 && range.every(isNumber) && range[0] >= 0 && range[1] >= range[0]),
			`got ${name} ${range}, not two numbers from 0 up, the least first.`,
		);
	}
	for (const name of ['dry', 'veins'] as const)
		need(
			o[name] === undefined || (isNumber(o[name]) && o[name] >= 0 && o[name] <= 1),
			`got ${name} ${o[name]}, not a number from 0 to 1.`,
		);
	for (const name of ['fall', 'detail'] as const)
		need(
			o[name] === undefined || (isNumber(o[name]) && o[name] > 0),
			`got ${name} ${o[name]}, not a number above 0.`,
		);
	for (const water of listOf(o.water))
		need(
			isNumber(water.level) && Array.isArray(water.bodies),
			'needs a `level` and a list of `bodies` for each water, as createWater gives them.',
		);
	for (const stone of o.stones ?? [])
		need(
			isPlace(stone.at) && isNumber(stone.radius) && stone.radius > 0,
			'needs an `at` of three numbers and a `radius` above 0 for each stone.',
		);
}

/** Whether the add-on's own shader draws the leaves. It needs the shape's texture coordinates. */
const hasOwnLook = (o: LeavesOptions): boolean => !o.material && (!o.mesh || o.veins !== undefined);

/** The leaves of a set that are close together, with the ball around them. */
interface LaidPlace {
	readonly leaves: LaidLeaf[];
	readonly middle: readonly [x: number, y: number, z: number];
	readonly radius: number;
	/** The width of the square across x and z that holds them. */
	readonly size: number;
}

/**
 * A number of 32 bits that looks random, for a whole number. No two numbers share one. A regular step
 * would follow the pattern of a page that scatters its leaves by such a step itself.
 */
function mixed(k: number): number {
	let h = k + 0x9e3779b9;
	h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
	h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
	return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Sorts laid leaves into places. Each place takes the leaves near its first one. Its own are in an
 * order of chance, so that the first ones of any number are spread over all of it.
 */
export function laidPlaces(laid: readonly LaidLeaf[]): LaidPlace[] {
	const groups: LaidLeaf[][] = [];
	/**
	 * The places by the cube that their first leaf lies in, as wide as a place reaches. Cubes with the
	 * same hash share a list, with the newest place first, and all count from 1.
	 */
	const mask = 2 ** Math.ceil(Math.log2(laid.length + 1)) - 1;
	const newest = new Int32Array(mask + 1);
	const older = new Int32Array(laid.length + 1);
	const hash = (i: number, j: number, k: number) => {
		const mixed = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca77) ^ Math.imul(k, 0xc2b2ae3d);
		return (mixed ^ (mixed >>> 15)) & mask;
	};
	for (const leaf of laid) {
		const [x, y, z] = leaf.at;
		const i = Math.floor(x / PLACE_REACH);
		const j = Math.floor(y / PLACE_REACH);
		const k = Math.floor(z / PLACE_REACH);
		let own = groups.length;
		for (let n = 0; n < 27; n++) {
			const beside = hash(
				i + (n % 3) - 1,
				j + (Math.floor(n / 3) % 3) - 1,
				k + Math.floor(n / 9) - 1,
			);
			for (let held = newest[beside] as number; held > 0; held = older[held] as number) {
				if (held > own) continue;
				const { at } = (groups[held - 1] as LaidLeaf[])[0] as LaidLeaf;
				if (Math.hypot(x - at[0], y - at[1], z - at[2]) < PLACE_REACH) own = held - 1;
			}
		}
		if (own < groups.length) {
			groups[own]?.push(leaf);
			continue;
		}
		groups.push([leaf]);
		const home = hash(i, j, k);
		older[own + 1] = newest[home] as number;
		newest[home] = own + 1;
	}
	return groups.map((leaves) => {
		const ends = [0, 1, 2].map((c) => {
			const along = leaves.map(({ at }) => at[c] as number);
			return [Math.min(...along), Math.max(...along)] as const;
		});
		const middle = ends.map(([low, high]) => (low + high) / 2) as [number, number, number];
		const order = leaves.map((_, k) => k).sort((a, b) => mixed(a) - mixed(b));
		return {
			leaves: order.map((k) => leaves[k] as LaidLeaf),
			middle,
			radius: Math.max(
				...leaves.map(({ at }) =>
					Math.hypot(at[0] - middle[0], at[1] - middle[1], at[2] - middle[2]),
				),
			),
			size: Math.max(...[0, 2].map((c) => (ends[c]?.[1] ?? 0) - (ends[c]?.[0] ?? 0))),
		};
	});
}

/** A square of the ground with its own map, and the leaves that live on it. */
interface Plot {
	readonly center: readonly [x: number, z: number];
	readonly size: number;
	readonly side: number;
	/** The numbers of its place after those of its map. */
	readonly own: readonly number[];
}

/** The samples along a side of a map that is `size` meters wide. */
const sideOf = (size: number) => Math.min(256, Math.max(16, Math.round(size / SAMPLE) + 1));

/** The numbers of a place after those of its map: its leaves, the ball around them, and its rows. */
function placeNumbers(
	first: number,
	count: number,
	ball: readonly [x: number, y: number, z: number, radius: number],
	rows: number,
): number[] {
	const own = new Array<number>(L.PLACE - L.P_FIRST).fill(0);
	const set = (at: number, value: number) => {
		own[at - L.P_FIRST] = value;
	};
	set(L.P_FIRST, first);
	set(L.P_COUNT, count);
	for (const [k, value] of ball.entries()) set(L.P_MIDDLE + k, value);
	set(L.P_IN_USE, rows > 0 ? 1 : 0);
	set(L.P_ROWS, rows);
	return own;
}

/** A color of the options in linear shares. */
const linearOf = (one: ColorInput): readonly [r: number, g: number, b: number] =>
	typeof one === 'object' ? one : color.fromHex([0, 0, 0] as [number, number, number], one);

/** Lays out the block that the module works on, for leaves that lie as they are at step `first`. */
export function leavesBlock(o: LeavesOptions, first: number): Float32Array<ArrayBuffer> {
	const { ground, from = [], laid = [], stones = [] } = o;
	const waters = listOf(o.water);
	const falling = from.length > 0 ? (o.count ?? 3000) : 0;
	const count = falling + laid.length;
	const moving = Math.min(o.moving ?? 512, count);
	const ownColors = o.colors ?? DEFAULT_COLORS;
	// The laid leaves take their colors from the last list.
	const colors = [...from.map((crown) => crown.colors ?? ownColors), ownColors];

	const plots: Plot[] = [];
	const ordered: LaidLeaf[] = [];
	if (falling > 0) {
		const { size = 1, center = [0, 0], samples } = ground;
		// The crowns' leaves are always in use, so their place needs no ball.
		const own = placeNumbers(0, falling, [0, 0, 0, 0], falling);
		plots.push({ center, size, side: samples ?? sideOf(size), own });
	}
	/** How many places the wind can lift leaves from, and the samples along the widest map of them. */
	let airy = 0;
	let widest = 0;
	for (const { leaves, middle, radius, size } of laidPlaces(laid)) {
		const own = placeNumbers(falling + ordered.length, leaves.length, [...middle, radius], 0);
		const wide = size + 2 * PLACE_MARGIN;
		const side = sideOf(wide);
		plots.push({ center: [middle[0], middle[2]], size: wide, side, own });
		if (o.wind && leaves.some(({ loose = 1 }) => loose > 0)) {
			airy++;
			widest = Math.max(widest, side);
		}
		ordered.push(...leaves);
	}

	const header = new Float32Array(L.HEADER);
	let floats = L.HEADER;
	const room = (place: number, size: number) => {
		header[place] = floats;
		floats += size;
		return floats - size;
	};
	const waterAt = room(L.H_WATER_AT, waters.length * L.WATER);
	const crownAt = room(L.H_CROWN_AT, from.length * L.CROWN);
	const colorAt = room(L.H_COLOR_AT, colors.reduce((sum, own) => sum + own.length, 0) * L.COLOR);
	const stoneAt = room(L.H_STONE_AT, stones.length * L.STONE);
	const capsAt = floats;
	floats += stones.filter((stone) => stone.height).length * L.CAP * L.CAP;
	const points = o.mesh ? [] : (leafMesh(o.shape ?? 'maple', 0).positions as Float32Array);
	const pointsAt = room(L.H_POINTS_AT, points.length);
	const laidAt = room(L.H_LAID_AT, ordered.length * L.LAID);
	const placeAt = room(L.H_PLACE_AT, plots.length * L.PLACE);
	/** The numbers in a map of the ground with `side` samples along each side. */
	const mapFloats = (side: number) => side * side * 8 + Math.ceil(side / L.SQUARE) ** 2 * L.GUST;
	/** The numbers of each place's map. A place of laid leaves gets its lists from the pool. */
	const maps = plots.map(({ center, size, side }, k) => {
		header[L.H_SIDE] = side;
		header[L.H_CELL] = size / (side - 1);
		header.set([center[0] - size / 2, center[1] - size / 2], L.H_CORNER);
		if (k === 0 && falling > 0) {
			const samples = side * side;
			room(L.H_HEIGHT_AT, samples);
			room(L.H_FLOW_AT, samples * 2);
			for (const at of [L.H_WET_AT, L.H_SHELTER_AT, L.H_NEAR_AT, L.H_FILL_AT, L.H_HEAD_AT])
				room(at, samples);
			room(L.H_GUST_AT, Math.ceil(side / L.SQUARE) ** 2 * L.GUST);
		}
		return L.MAP.map((at) => header[at] as number);
	});
	const pool = Math.min(MOST_MAPS, airy);
	header[L.H_POOL] = pool;
	header[L.H_POOL_SIDE] = widest;
	room(L.H_POOL_AT, pool);
	room(L.H_POOL_MAPS, pool * mapFloats(widest));
	room(L.H_LEAF_AT, count * L.LEAF);
	room(L.H_ACTIVE_AT, count);

	const block = new Float32Array(floats);
	block.set(header);
	block[L.H_COUNT] = count;
	block[L.H_OWN] = falling;
	block[L.H_USED] = falling;
	block[L.H_PLACES] = plots.length;
	block[L.H_MOVING] = moving;
	block[L.H_SEED] = Math.floor(o.seed ?? 1) % 0x1000000;
	block[L.H_RATE] = o.rate ?? 6;
	block.set(o.size ?? [0.035, 0.09], L.H_SIZE);
	block[L.H_PAST] = Math.floor(first / L.ROUND);
	block[L.H_FIRST] = first % L.ROUND;
	block[L.H_CROWNS] = from.length;
	block[L.H_STONES] = stones.length;
	block.set(o.shade ?? [0.55, 0.95], L.H_SHADE);
	block[L.H_DRY] = o.dry ?? 1 / 3;
	block[L.H_FALL] = o.fall ?? 0.9;
	block[L.H_RISE] = o.rise ?? 0.002;
	block[L.H_AGED] = hasOwnLook(o) ? 1 : 0;
	block[L.H_ARCH] = o.mesh ? 0 : leafArch(o.shape ?? 'maple');
	block[L.H_POINTS] = points.length / 3;
	block.set(points, pointsAt);

	for (const [k, water] of waters.entries()) {
		const strength = (water.ripple ?? 0) * (water.waveAmplitude ?? 0);
		block.set([water.level, strength, water.windLift ?? 0], waterAt + k * L.WATER);
	}
	let color0 = 0;
	for (const [k, own] of colors.entries()) {
		const crown = from[k];
		if (crown) block.set([...crown.at, crown.radius, color0, own.length], crownAt + k * L.CROWN);
		else block.set([color0, own.length], L.H_LAID_COLORS);
		for (const one of own) block.set(linearOf(one), colorAt + color0++ * L.COLOR);
	}
	let cap = capsAt;
	for (const [k, stone] of stones.entries()) {
		const { at, radius } = stone;
		block.set([at[0], at[2], radius, at[1], stone.height ? cap : 0], stoneAt + k * L.STONE);
		if (!stone.height) continue;
		for (let n = 0; n < L.CAP * L.CAP; n++) {
			const x = at[0] + ((2 * (n % L.CAP)) / (L.CAP - 1) - 1) * radius;
			const z = at[2] + ((2 * Math.floor(n / L.CAP)) / (L.CAP - 1) - 1) * radius;
			block[cap++] = stone.height(x, z);
		}
	}
	for (const [
		k,
		{ at, normal = [0, 1, 0], size = 0, color: one, loose = 1 },
	] of ordered.entries()) {
		const slope = [-normal[0] / normal[1], -normal[2] / normal[1]] as const;
		const own = one === undefined ? [-1, 0, 0] : linearOf(one);
		block.set([...at, ...slope, size, ...own, loose], laidAt + k * L.LAID);
	}
	for (const [k, { own }] of plots.entries())
		block.set([...(maps[k] as number[]), ...own], placeAt + k * L.PLACE);
	if (falling > 0) {
		fillRows(block, placeAt, ground, waters, 0, Number.POSITIVE_INFINITY);
		block[placeAt + L.P_READY] = 1;
	}
	return block;
}

/** Where a place keeps each number of its map that the page reads. */
const [SIDE, CORNER, CORNER_Z, CELL, LOST, HEIGHT_AT, FLOW_AT, WET_AT] = [
	L.H_SIDE,
	L.H_CORNER,
	L.H_CORNER_Z,
	L.H_CELL,
	L.H_LOST,
	L.H_HEIGHT_AT,
	L.H_FLOW_AT,
	L.H_WET_AT,
].map((at) => L.MAP.indexOf(at)) as [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
];
/** The current that the last look at the water found. */
const FLOW: [number, number] = [0, 0];

/**
 * Fills up to `count` rows of the map of the place at `at`, from the row `first` on, with the heights
 * of the ground and with the water and its current. It returns the row to go on with, or 0 once the
 * map is full. It allocates nothing, because frames call it.
 */
function fillRows(
	block: Float32Array,
	at: number,
	ground: LeafGround,
	waters: readonly LeafWater[],
	first: number,
	count: number,
): number {
	const side = (block[at + SIDE] as number) | 0;
	const cell = block[at + CELL] as number;
	const heights = block[at + HEIGHT_AT] as number;
	const flows = block[at + FLOW_AT] as number;
	const wets = block[at + WET_AT] as number;
	const lost = at + LOST;
	if (first === 0) {
		let level = Number.POSITIVE_INFINITY;
		for (let k = 0; k < waters.length; k++) {
			const water = (waters[k] as LeafWater).level;
			if (water < level) level = water;
		}
		block[lost] = level;
	}
	const end = (side < first + count ? side : first + count) | 0;
	for (let j = first; j < end; j++) {
		const z = (block[at + CORNER_Z] as number) + j * cell;
		for (let i = 0; i < side; i++) {
			const x = (block[at + CORNER] as number) + i * cell;
			const n = j * side + i;
			const y = ground.height(x, z);
			// A finite height lies between the infinities, which leaves NaN out too.
			const finite = y > Number.NEGATIVE_INFINITY && y < Number.POSITIVE_INFINITY;
			block[heights + n] = finite ? y : Number.NaN;
			if (finite && y < (block[lost] as number)) block[lost] = y;
			const water = waterOver(waters, x, z);
			block[wets + n] = water;
			block[flows + n * 2] = water > 0 ? FLOW[0] : 0;
			block[flows + n * 2 + 1] = water > 0 ? FLOW[1] : 0;
		}
	}
	if (end < side) return end;
	const lowest = block[lost] as number;
	const known = lowest > Number.NEGATIVE_INFINITY && lowest < Number.POSITIVE_INFINITY;
	block[lost] = (known ? lowest : 0) - 12;
	return 0;
}

/** The water at a place, counted from 1, or 0 for none. It leaves the current there in `FLOW`. */
function waterOver(waters: readonly LeafWater[], x: number, z: number): number {
	for (let k = 0; k < waters.length; k++) {
		const { bodies } = waters[k] as LeafWater;
		for (let n = 0; n < bodies.length; n++) {
			const body = bodies[n] as LeafWater['bodies'][number];
			if (!body.contains(x, z)) continue;
			body.currentAt(x, z, FLOW);
			return k + 1;
		}
	}
	return 0;
}

/** Copies numbers one at a time, so that a frame makes no list. */
function copy(
	from: ArrayLike<number>,
	start: number,
	to: Float32Array,
	at: number,
	count: number,
): void {
	for (let k = 0; k < count; k++) to[at + k] = from[start + k] as number;
}

/** Writes the wind's settings into the block. Without a wind the air stands still. */
export function writeLeafAir(block: Float32Array, wind: LeafWind | undefined): void {
	const at = L.H_AIR;
	if (!wind) {
		// The module divides by these sizes, whatever the strengths are.
		block[at + 5] = block[at + 11] = 1;
		block[at + 9] = 0.1;
		block[at + 14] = 10;
		return;
	}
	const { air } = wind;
	copy(air.base, 0, block, at, 4);
	copy(air.gust, 0, block, at + 4, 4);
	copy(air.swirl, 0, block, at + 8, 3);
	block[at + 11] = 6;
	copy(air.surge, 0, block, at + 13, 4);
	copy(air.sent, 0, block, SENT, 4);
}

/**
 * The distances for one more set of leaves. Each set registers them afresh for all: a scene swap
 * keeps the sketch's quality but drops the handlers on it, so an older registration may be deaf.
 */
function takeDistances(ctx: SketchContext): Distances {
	const known = DISTANCES.get(ctx.quality);
	known?.host.destroy();
	const host = new FeatureHost({
		quality: ctx.quality,
		tier: ctx.engine.capabilities.tier,
		page: ctx.page,
		namespace: NAMESPACE,
	});
	const values = known?.values ?? new Float64Array(4);
	const feature = host.add(
		defineFeature({
			name: 'leaves',
			settings: {
				drawDistance: { presets: PRESET_DISTANCE, values: { min: 1, max: 10_000 } },
				shadowDistance: { presets: PRESET_SHADOWS, values: { min: 0, max: 10_000 } },
				restingShadowDistance: {
					presets: PRESET_RESTING_SHADOWS,
					values: { min: 0, max: 10_000 },
				},
				laidLeaves: { presets: PRESET_LAID, values: { min: 0, max: MOST_LEAVES } },
			},
			quality: (_preset, _settings, own) => {
				values[0] = own.settings.drawDistance as number;
				values[1] = own.settings.shadowDistance as number;
				values[2] = own.settings.restingShadowDistance as number;
				values[3] = own.settings.laidLeaves as number;
			},
		}),
	);
	const shared = Object.assign(known ?? { sets: 0 }, { host, feature, values });
	shared.sets++;
	DISTANCES.set(ctx.quality, shared);
	return shared;
}

/** Gives the distances back. They go with the sketch's last set of leaves. */
function leaveDistances(ctx: SketchContext, shared: Distances): void {
	if (--shared.sets > 0) return;
	DISTANCES.delete(ctx.quality);
	shared.host.destroy();
}

/**
 * Makes leaves that fall, settle and move on. The promise resolves once the leaves lie as a day's
 * wind would leave them, which a worker works out beside the rest of a page's setup.
 *
 * ```ts
 * const leaves = await createLeaves(ctx, {
 * 	from: [{ at: [0, 6, 0], radius: 3 }],
 * 	ground: { size: 40, height },
 * 	water,
 * 	wind: wind.field,
 * });
 * onUpdate(() => {
 * 	wind.update();
 * 	leaves.update();
 * });
 * ```
 *
 * @category api/particles
 */
export async function createLeaves(ctx: SketchContext, options: LeavesOptions): Promise<Leaves> {
	check(options);
	const start = leavesBlock(options, stepAt(ctx.time));
	writeLeafAir(start, options.wind);
	const { block, module } = await runTask<StartedLeaves>(LEAVES_TASK, start, [start.buffer]);
	const { exports } = await WebAssembly.instantiate(module, {});
	const own: { destroy(): void }[] = [];
	try {
		return showLeaves(ctx, options, block, exports as unknown as LeavesExports, own);
	} catch (error) {
		destroyAll(own);
		throw error;
	}
}

/**
 * The step that the leaves stand at, at the sketch's time. It takes the clock and gives a whole
 * number, since the browser makes an object for a fraction that a call passes.
 */
const stepAt = (time: { readonly now: number }): number => {
	const scaled = time.now * L.RATE - 1e-6;
	const whole = scaled | 0;
	return scaled > whole ? whole + 1 : whole;
};

/** Destroys what a set of leaves made, the newest first. */
function destroyAll(own: { destroy(): void }[]): void {
	for (const thing of own.reverse()) thing.destroy();
}

/**
 * Shows prepared leaves and moves them on. It adds each thing that it makes to `own`, so that the
 * caller can take them back when a later one fails.
 */
export function showLeaves(
	ctx: SketchContext,
	options: LeavesOptions,
	ready: Float32Array,
	leaves: LeavesExports,
	own: { destroy(): void }[],
): Leaves {
	const { scene, time } = ctx;
	const count = (ready[L.H_COUNT] as number) | 0;
	const moving = (ready[L.H_MOVING] as number) | 0;
	const at = leaves.leaves_block(ready.length);
	new Float32Array(leaves.memory.buffer, at, ready.length).set(ready);
	const rowsAt = leaves.leaves_rows();
	const changedAt = leaves.leaves_changed();
	// Nothing grows the module's memory from here on, so its views stay good.
	const { buffer } = leaves.memory;
	const block = new Float32Array(buffer, at, ready.length);
	const input = new Float64Array(buffer, leaves.leaves_input(), 5);
	/** The rows of one kind of number: those of the leaves in motion, and those of the leaves at rest. */
	const kind = (from: number, width: number) => {
		const own = rowsAt + (moving + count) * from * 4;
		return {
			width,
			loose: new Float32Array(buffer, own, moving * width),
			resting: new Float32Array(buffer, own + moving * width * 4, count * width),
		};
	};
	const places = kind(0, 3);
	const turns = kind(L.ROW_TURNS, 4);
	const sizes = kind(L.ROW_SIZES, 3);
	const tints = kind(L.ROW_COLORS, 4);
	const changed = new Uint32Array(buffer, changedAt, count);
	const { camera, ground } = options;
	const waters = listOf(options.water);
	/** Where the wind that the lying leaves tremble in is read, and the places are measured from. */
	const eye = new Float32Array(options.from?.[0]?.at ?? [0, 0, 0]);

	const made = <T extends { destroy(): void }>(thing: T): T => {
		own.push(thing);
		return thing;
	};
	let { mesh, material } = options;
	/** The mesh of the leaves in motion and of the shadows. */
	let clear = options.mesh;
	const shape = options.shape ?? 'maple';
	if (!mesh) {
		const detail = options.detail ?? 1;
		const shapeAt = (level: 0 | 1 | 2 | 3) => made(ctx.geometry.fromArrays(leafMesh(shape, level)));
		// A mesh takes its simpler shapes along when it goes. The newest thing goes first, so the
		// simpler shapes are made after the meshes that use them.
		const finest = shapeAt(0);
		clear = shapeAt(1);
		const [lobed, middle, last] = [shapeAt(1), shapeAt(2), shapeAt(3)];
		/** Gives a shape the simpler ones from where they stray by these shares of its length. */
		const levelled = (
			shape: MeshGeometry,
			simpler: readonly MeshGeometry[],
			errors: readonly number[],
		) =>
			shape.setLevels(
				simpler.map((mesh, k) => ({ mesh, error: (errors[k] as number) * detail })),
				{ fade: false },
			);
		levelled(finest, [lobed, middle, last], LEVEL_ERRORS);
		levelled(clear, [middle, last], CLEAR_ERRORS);
		mesh = finest;
	}
	// The casters write no color and no depth, so only the shadow maps show them, whatever layers
	// the lights and the cameras have.
	const caster = (options.castShadows ?? true) && {
		mesh: clear as MeshGeometry,
		material: made(
			ctx.materials.unlit({ colorWrite: false, depthWrite: false, shadowSide: 'both' }),
		),
	};
	const look = {
		name: 'leaves',
		// Fallen leaves are matte. A stronger mirror light lays a gray haze of sky on them at flat angles.
		roughness: 0.8,
		specularIntensity: 0.1,
		doubleSided: true,
		diffuseTransmission: THROUGH,
	};
	const veins = options.veins ?? 1;
	const { under } = options;
	// The tremble amount crosses to the material as the first place of a list, which passes no
	// fraction across a call.
	const trembleValue: [number, number, number, number] = [0, 0, 0, 0];
	// The veins need texture coordinates, which a mesh of the page's own may not have.
	const drawn = hasOwnLook(options)
		? made(
				ctx.materials.shader({
					...look,
					wgsl: leafShader,
					uniforms: {
						...leafRibs(shape),
						veins,
						under: under === undefined ? [0, 0, 0] : linearOf(under),
						painted: under === undefined ? 0 : 1,
						trembles: trembleValue,
					},
					vertexColors: !options.mesh,
				}),
			)
		: undefined;
	// The light through a leaf takes the color of its row, so the plain material leaves it white.
	material ??= drawn ?? made(ctx.materials.standard(look));
	const layers = options.layers !== undefined && { layers: options.layers };
	/** Batches of the same rows: one that shows the leaves, and one that only casts their shadows. */
	const batches = (rows: number, dynamic: boolean) => {
		const shown = { material, colors: true, receiveShadows: true, occluder: false };
		const shape = dynamic ? clear : mesh;
		const all = [
			made(scene.createInstances(shape as MeshGeometry, rows, { ...shown, ...layers, dynamic })),
		];
		if (caster)
			all.push(
				made(
					scene.createInstances(caster.mesh, rows, {
						material: caster.material,
						castShadows: true,
						occluder: false,
						...layers,
						dynamic,
					}),
				),
			);
		for (const batch of all) batch.scales.fill(0);
		return all;
	};
	const resting = batches(count, false);
	// The module lists only the rows that change, so the others need their first place here.
	for (const batch of resting) batch.positions.set(places.resting);
	const loose = batches(moving, true);

	const shared = takeDistances(ctx);
	own.push({ destroy: () => leaveDistances(ctx, shared) });

	let active = 0;
	let destroyed = false;
	/** Each batch, whether its leaves rest, and the rows that it draws now. */
	const ranges = [
		{ batch: resting[0], rests: true, rows: -1 },
		{ batch: resting[1], rests: true, rows: -1 },
		{ batch: loose[0], rests: false, rows: -1 },
		{ batch: loose[1], rests: false, rows: -1 },
	];
	/** How far each batch draws by the settings, and how far it draws now. */
	const wanted = new Float64Array(4);
	const reached = new Float64Array(4);
	const setRanges = () => {
		const { values } = shared;
		wanted[0] = values[0] as number;
		wanted[1] = values[2] as number;
		wanted[2] = values[0] as number;
		wanted[3] = values[1] as number;
		for (let k = 0; k < ranges.length; k++) {
			const range = ranges[k] as (typeof ranges)[number];
			const reach = wanted[k] as number;
			const most = wanted[0] as number;
			const to = reach < most ? reach : most;
			const rows = to > 0 ? (range.rests ? (block[L.H_USED] as number) : moving) : 0;
			if (rows !== range.rows) range.batch?.setActiveCount(rows);
			if (to !== reached[k] && to > 0) range.batch?.setDrawRange(0, to);
			reached[k] = to;
			range.rows = rows;
		}
	};
	/** How much the leaves tremble, the last sent and the one being worked out. A store to a float
	 * list rounds to the shader's precision without a call, and holds the numbers out of closures. */
	const trembles = new Float32Array(2);
	/** Tells the shader how much the wind shakes the leaves near the camera. */
	const tremble = () => {
		input[0] = eye[0] as number;
		input[1] = eye[2] as number;
		input[2] = time.now;
		leaves.leaves_wind();
		const wind = input[0] as number;
		const x = (wind - TREMBLES[0]) / TREMBLES[1];
		trembles[1] = x <= 0 ? 0 : x >= 1 ? 1 : x;
		const now = trembles[1] as number;
		if (now === trembles[0]) return;
		trembles[0] = now;
		trembleValue[0] = now;
		if (drawn) drawn.setUniform('trembles', trembleValue);
	};

	/** Copies one row's numbers of a kind into a batch of the leaves at rest. */
	const lay = (to: Float32Array, { resting: from, width }: typeof places, row: number) => {
		copy(from, row * width, to, row * width, width);
	};

	/** The place whose map of the ground is being filled, counted from 1, and the row to go on with. */
	let filling = 0;
	let row = 0;
	/**
	 * Reads where the camera stands in the world. The world getters give the origin until the first
	 * frame has run, and in `onUpdate` the frame before's place. So a camera with no parent, whose own
	 * position is the world's, gives that one.
	 */
	const readCamera = (): void => {
		if (camera?.getParent()) camera.getWorldPosition(eye);
		else camera?.getPosition(eye);
	};
	/** Shows the laid leaves near the camera, and fills up to `samples` of the next map there. */
	const near = (samples: number): boolean => {
		const { values } = shared;
		const drawDistance = values[0] as number;
		const laidLeaves = values[3] as number;
		for (let k = 0; k < 3; k++) input[k] = eye[k] as number;
		input[3] = drawDistance;
		input[4] = laidLeaves;
		const wants = leaves.leaves_near();
		if (wants !== filling) row = 0;
		filling = wants;
		if (wants === 0) return false;
		const place = ((block[L.H_PLACE_AT] as number) | 0) + (wants - 1) * L.PLACE;
		const side = (block[place + SIDE] as number) | 0;
		// A frame's fill takes a whole number of rows, worked out without a call that would box the
		// fraction; an endless fill keeps the endless count.
		let rows: number;
		if (samples === Number.POSITIVE_INFINITY) rows = samples;
		else {
			rows = ((samples + side / 2) / side) | 0;
			if (rows < 1) rows = 1;
		}
		row = fillRows(block, place, ground, waters, row, rows);
		if (row === 0) {
			leaves.leaves_mapped(wants);
			filling = 0;
		}
		return true;
	};

	const update = () => {
		if (destroyed)
			throw particlesError(DESTROYED, 'leaves.update() was called after leaves.destroy().');
		writeLeafAir(block, options.wind);
		readCamera();
		if (options.laid?.length) near(SAMPLES_A_FRAME);
		setRanges();
		if (drawn) tremble();
		active = leaves.leaves_run(stepAt(time));
		input[0] = time.now;
		const changes = leaves.leaves_draw();
		for (let k = 0; k < changes; k++) {
			const row = changed[k] as number;
			// By index: a loop over a list's values makes an object for its place in the list.
			for (let b = 0; b < resting.length; b++) {
				const batch = resting[b] as InstanceBatch;
				lay(batch.positions, places, row);
				lay(batch.rotations, turns, row);
				lay(batch.scales, sizes, row);
				if (batch.colors) lay(batch.colors, tints, row);
				batch.markDirty(row, 1);
			}
		}
		for (let b = 0; b < loose.length; b++) {
			const batch = loose[b] as InstanceBatch;
			batch.positions.set(places.loose);
			batch.rotations.set(turns.loose);
			batch.scales.set(sizes.loose);
			batch.colors?.set(tints.loose);
		}
	};
	// Before the first frame, the places around the camera get their maps at once.
	if (options.laid?.length) {
		readCamera();
		for (let maps = block[L.H_POOL] as number; maps > 0 && near(Number.POSITIVE_INFINITY); maps--);
	}
	update();

	return {
		count,
		get moving() {
			return active;
		},
		batches: [...resting, ...loose],
		update,
		destroy() {
			if (destroyed) return;
			destroyed = true;
			destroyAll(own);
		},
	};
}
