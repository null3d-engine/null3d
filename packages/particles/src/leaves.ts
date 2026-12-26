// Leaves that settle: they fall from their crowns, land on the ground and the water, gather where
// the wind drops them, drift with the current, go over a waterfall, and set off again in a gust.
// Unlike a particle system, whose particles follow from their birth and age alone, each leaf keeps
// its place, so it can lie still for as long as nothing moves it.
//
// The add-on's WebAssembly moves the leaves in fixed steps of the sketch's time, so a held frame
// and a slow computer both show the same leaves. A leaf at rest costs no step and no upload: it is
// a row of static batches. A leaf in motion is a row of small, dynamic ones. All batches draw
// one mesh with one material, so a leaf looks the same in either.
import {
	type ColorInput,
	color,
	defineFeature,
	type FeatureHandle,
	FeatureHost,
	type InstanceBatch,
	type Material,
	type MeshGeometry,
	runTask,
	type SketchContext,
} from '@null3d/engine';
import { LEVEL_ERRORS, type LeafShape, leafMesh } from './leaf-mesh';
import * as L from './leaves-layout';
import { LEAVES_TASK, type LeavesExports, type StartedLeaves } from './leaves-task';
import { BAD_OPTION, DESTROYED, leavesError, NAMESPACE } from './namespace';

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
 * The ground that the leaves lie on. `terrain.ground()` of the terrain add-on is one.
 *
 * @category api/particles
 */
export interface LeafGround {
	/** The width and depth of the ground, in meters. */
	readonly size: number;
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
	/** The crowns that the leaves fall from. */
	readonly from: readonly LeafCrown[];
	/** The ground that they lie on. */
	readonly ground: LeafGround;
	/** The water or the waters that they float on. */
	readonly water?: LeafWater | readonly LeafWater[];
	/** The wind that carries them. Without one the air stands still. */
	readonly wind?: LeafWind;
	/** The stones and trunks that they go around and gather against. */
	readonly stones?: readonly LeafStone[];
	/** The leaves in all, from 1 to 16,384. The default is 3,000. */
	readonly count?: number;
	/**
	 * The most leaves that move at once, up to 2,048. The default is 512. Each one costs a little
	 * time in each frame, and a leaf at rest costs none.
	 */
	readonly moving?: number;
	/** The leaves that fall from the crowns each second. The default is 6. */
	readonly rate?: number;
	/** The least and the greatest length of a leaf, in meters. The default is 4 cm to 8 cm. */
	readonly size?: readonly [number, number];
	/** The leaves' colors, one of them for each leaf. The default is red, orange and brown. */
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
	/** How high a leaf lies over the ground's `height`, in meters. The default is 4 mm. */
	readonly rise?: number;
	/** The leaf's shape. The default is `'maple'`. */
	readonly shape?: LeafShape;
	/**
	 * How far from the camera the shape keeps its triangles, as a factor. A leaf of six centimeters
	 * takes 5 triangles from about five meters away and 2 from about fourteen; 0.5 halves both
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
/** The distances of the preset in use, which all leaves of a sketch share. */
interface Distances {
	host: FeatureHost;
	feature: FeatureHandle;
	/** The sets of leaves that read them. */
	sets: number;
}
const DISTANCES = new WeakMap<object, Distances>();
/** The share of a leaf's soft light that goes through to its other side, as measured leaves pass. */
const THROUGH = 0.4;
/** The meters between two samples of the ground, where the options name no number. */
const SAMPLE = 0.3;
const DEFAULT_COLORS: readonly ColorInput[] = ['#8e1f16', '#c8451f', '#8a5a2b'];
/** The numbers of the wind's settings, before its ring of pushes. */
const AIR_SETTINGS = 17;
/** Where the ring keeps the gust that a page sent. */
const SENT = L.H_AIR + AIR_SETTINGS + 12;

const need = (good: boolean, detail: string): void => {
	if (!good) throw leavesError(BAD_OPTION, `createLeaves() ${detail}`);
};
const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isPlace = (x: readonly unknown[] | undefined): boolean =>
	Array.isArray(x) && x.length === 3 && x.every(isNumber);

const listOf = <T>(x: T | readonly T[] | undefined): readonly T[] =>
	x === undefined ? [] : Array.isArray(x) ? x : [x as T];

/** Checks the options that the module cannot work with. */
function check(o: LeavesOptions): void {
	need(Array.isArray(o.from) && o.from.length > 0, 'needs `from`, a list of one crown or more.');
	for (const crown of o.from)
		need(
			isPlace(crown.at) && isNumber(crown.radius) && crown.radius > 0,
			'needs an `at` of three numbers and a `radius` above 0 for each crown in `from`.',
		);
	for (const { colors } of [o, ...o.from])
		need(colors === undefined || colors.length > 0, 'got `colors` with no color in it.');
	need(
		typeof o.ground?.height === 'function' && isNumber(o.ground.size) && o.ground.size > 0,
		'needs `ground` with a `size` above 0 and a `height` function.',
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
		['count', o.count, 16_384],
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
	need(
		o.dry === undefined || (isNumber(o.dry) && o.dry >= 0 && o.dry <= 1),
		`got dry ${o.dry}, not a number from 0 to 1.`,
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

/** Lays out the block that the module works on, for leaves that lie as they are at step `first`. */
export function leavesBlock(o: LeavesOptions, first: number): Float32Array<ArrayBuffer> {
	const { ground, from, stones = [] } = o;
	const waters = listOf(o.water);
	const count = o.count ?? 3000;
	const moving = Math.min(o.moving ?? 512, count);
	const side = ground.samples ?? Math.min(256, Math.max(16, Math.round(ground.size / SAMPLE) + 1));
	const samples = side * side;
	const cell = ground.size / (side - 1);
	const [middleX, middleZ] = ground.center ?? [0, 0];
	const corner = [middleX - ground.size / 2, middleZ - ground.size / 2] as const;
	const colors = from.map((crown) => crown.colors ?? o.colors ?? DEFAULT_COLORS);
	const squares = Math.ceil(side / L.SQUARE);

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
	const heightAt = room(L.H_HEIGHT_AT, samples);
	const flowAt = room(L.H_FLOW_AT, samples * 2);
	const wetAt = room(L.H_WET_AT, samples);
	for (const place of [L.H_SHELTER_AT, L.H_NEAR_AT, L.H_FILL_AT, L.H_HEAD_AT]) room(place, samples);
	room(L.H_GUST_AT, squares * squares * L.GUST);
	room(L.H_LEAF_AT, count * L.LEAF);
	room(L.H_ACTIVE_AT, count);

	const block = new Float32Array(floats);
	block.set(header);
	block[L.H_COUNT] = count;
	block[L.H_MOVING] = moving;
	block[L.H_SEED] = Math.floor(o.seed ?? 1) % 0x1000000;
	block[L.H_RATE] = o.rate ?? 6;
	block.set(o.size ?? [0.04, 0.08], L.H_SIZE);
	block[L.H_SIDE] = side;
	block.set(corner, L.H_CORNER);
	block[L.H_CELL] = cell;
	block[L.H_PAST] = Math.floor(first / L.ROUND);
	block[L.H_FIRST] = first % L.ROUND;
	block[L.H_CROWNS] = from.length;
	block[L.H_STONES] = stones.length;
	block.set(o.shade ?? [0.55, 0.95], L.H_SHADE);
	block[L.H_DRY] = o.dry ?? 1 / 3;
	block[L.H_FALL] = o.fall ?? 0.9;
	block[L.H_RISE] = o.rise ?? 0.004;

	for (const [k, water] of waters.entries()) {
		const strength = (water.ripple ?? 0) * (water.waveAmplitude ?? 0);
		block.set([water.level, strength, water.windLift ?? 0], waterAt + k * L.WATER);
	}
	const linear: [number, number, number] = [0, 0, 0];
	let color0 = 0;
	for (const [k, crown] of from.entries()) {
		const own = colors[k] as readonly ColorInput[];
		block.set([...crown.at, crown.radius, color0, own.length], crownAt + k * L.CROWN);
		for (const one of own) {
			const rgb = typeof one === 'object' ? one : color.fromHex(linear, one);
			block.set(rgb, colorAt + color0 * L.COLOR);
			color0++;
		}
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

	let lowest = Number.POSITIVE_INFINITY;
	const flow: [number, number] = [0, 0];
	for (let j = 0; j < side; j++) {
		const z = corner[1] + j * cell;
		for (let i = 0; i < side; i++) {
			const x = corner[0] + i * cell;
			const at = j * side + i;
			const y = ground.height(x, z);
			block[heightAt + at] = Number.isFinite(y) ? y : Number.NaN;
			if (y < lowest) lowest = y;
			for (const [k, water] of waters.entries()) {
				const body = water.bodies.find((one) => one.contains(x, z));
				if (!body) continue;
				body.currentAt(x, z, flow);
				block.set(flow, flowAt + at * 2);
				block[wetAt + at] = k + 1;
				break;
			}
		}
	}
	const low = Math.min(Number.isFinite(lowest) ? lowest : 0, ...waters.map((w) => w.level));
	block[L.H_LOST] = low - 12;
	return block;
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

/** The color of the light that shines through the leaves: a bright mean of the leaves' own. */
function throughColor(block: Float32Array): [number, number, number] {
	const from = block[L.H_COLOR_AT] as number;
	const to = block[L.H_STONE_AT] as number;
	const sum: [number, number, number] = [0, 0, 0];
	for (let k = from; k < to; k++) {
		const c = ((k - from) % L.COLOR) as 0 | 1 | 2;
		sum[c] += block[k] as number;
	}
	return sum.map((x) => Math.min(1, (x * 1.4 * L.COLOR) / (to - from))) as typeof sum;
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
			},
		}),
	);
	const shared = Object.assign(known ?? { sets: 0 }, { host, feature });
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
	const start = leavesBlock(options, stepAt(ctx.time.now));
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

/** The step that the leaves stand at, at a time of the sketch. */
const stepAt = (time: number): number => Math.ceil(time * L.RATE - 1e-6);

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
	const count = ready[L.H_COUNT] as number;
	const moving = ready[L.H_MOVING] as number;
	const at = leaves.leaves_block(ready.length);
	new Float32Array(leaves.memory.buffer, at, ready.length).set(ready);
	const rowsAt = leaves.leaves_rows();
	const changedAt = leaves.leaves_changed();
	// Nothing grows the module's memory from here on, so its views stay good.
	const { buffer } = leaves.memory;
	const block = new Float32Array(buffer, at, ready.length);
	const drawTime = new Float64Array(buffer, leaves.leaves_time(), 1);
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

	const made = <T extends { destroy(): void }>(thing: T): T => {
		own.push(thing);
		return thing;
	};
	let { mesh, material } = options;
	let outline = options.mesh;
	if (!mesh) {
		const shape = options.shape ?? 'maple';
		mesh = made(ctx.geometry.fromArrays(leafMesh(shape, 0)));
		const detail = options.detail ?? 1;
		const [middle, last] = ([1, 2] as const).map((level) =>
			made(ctx.geometry.fromArrays(leafMesh(shape, level))),
		) as [MeshGeometry, MeshGeometry];
		const [near, far] = LEVEL_ERRORS;
		mesh.setLevels(
			[
				{ mesh: middle, error: near * detail },
				{ mesh: last, error: far * detail },
			],
			{ fade: false },
		);
		// A shadow lies half hidden under its leaf and its edge is soft, so the far shape casts it.
		outline = last;
	}
	// The casters write no color and no depth, so only the shadow maps show them, whatever layers
	// the lights and the cameras have.
	const caster = (options.castShadows ?? true) && {
		mesh: outline as MeshGeometry,
		material: made(
			ctx.materials.unlit({ colorWrite: false, depthWrite: false, shadowSide: 'both' }),
		),
	};
	material ??= made(
		ctx.materials.standard({
			name: 'leaves',
			roughness: 0.8,
			specularIntensity: 0.4,
			doubleSided: true,
			diffuseTransmission: THROUGH,
			diffuseTransmissionColor: throughColor(ready),
			vertexColors: !options.mesh,
		}),
	);
	const layers = options.layers !== undefined && { layers: options.layers };
	/** Batches of the same rows: one that shows the leaves, and one that only casts their shadows. */
	const batches = (rows: number, dynamic: boolean) => {
		const look = { material, colors: true, receiveShadows: true, occluder: false };
		const all = [made(scene.createInstances(mesh, rows, { ...look, ...layers, dynamic }))];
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
	/** Each batch with the rows that it draws. */
	const ranges = [
		{ batch: resting[0], rows: count },
		{ batch: resting[1], rows: count },
		{ batch: loose[0], rows: moving },
		{ batch: loose[1], rows: moving },
	];
	/** How far each batch draws by the settings, and how far it draws now. */
	const wanted = new Float64Array(4);
	const drawn = new Float64Array(4);
	const setRanges = () => {
		// Each setting is read by its own name: the browser makes an object of a fraction that it reads
		// by a key from a list.
		const { settings } = shared.feature;
		wanted[0] = settings.drawDistance as number;
		wanted[1] = settings.restingShadowDistance as number;
		wanted[2] = settings.drawDistance as number;
		wanted[3] = settings.shadowDistance as number;
		for (let k = 0; k < ranges.length; k++) {
			const to = Math.min(wanted[k] as number, wanted[0] as number);
			if (to === drawn[k]) continue;
			drawn[k] = to;
			const { batch, rows } = ranges[k] as (typeof ranges)[number];
			batch?.setActiveCount(to > 0 ? rows : 0);
			if (to > 0) batch?.setDrawRange(0, to);
		}
	};

	/** Copies one leaf's numbers of a kind into a batch of the leaves at rest. */
	const lay = (to: Float32Array, { resting: from, width }: typeof places, leaf: number) => {
		copy(from, leaf * width, to, leaf * width, width);
	};

	const update = () => {
		if (destroyed)
			throw leavesError(DESTROYED, 'leaves.update() was called after leaves.destroy().');
		setRanges();
		writeLeafAir(block, options.wind);
		active = leaves.leaves_run(stepAt(time.now));
		drawTime[0] = time.now;
		const changes = leaves.leaves_draw();
		for (let k = 0; k < changes; k++) {
			const leaf = changed[k] as number;
			// By index: a loop over a list's values makes an object for its place in the list.
			for (let b = 0; b < resting.length; b++) {
				const batch = resting[b] as InstanceBatch;
				lay(batch.positions, places, leaf);
				lay(batch.rotations, turns, leaf);
				lay(batch.scales, sizes, leaf);
				if (batch.colors) lay(batch.colors, tints, leaf);
				batch.markDirty(leaf, 1);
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
