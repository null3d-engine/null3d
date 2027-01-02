// The water add-on's surface: one material that draws a river and a lake from their descriptions,
// with waves and ripples that the current carries, caustics on the bed, foam, a soft shore that
// reads the scene's own depth, and a mirror of the banks and the sky that redraws as often as the
// quality preset affords. The same material draws from below, so a camera that dips under the water
// keeps its surface. Where two bodies meet, as at a river's mouth, the junction map gives each point
// to one body and lets the river's waves give way to the lake's without a seam. Rain, which is off
// until a page asks for it, rings the surface where its drops land.
import {
	type Camera,
	defineFeature,
	FeatureHost,
	type MeshArrays,
	type PassSurface,
	type QualityPreset,
	type ShaderOptions,
	type SketchContext,
	type Texture,
	type Textures,
} from '@null3d/engine';
import { absorption } from './absorption';
import { cadenceRow, REFLECT_EVERY_MAX, REFLECT_MS, reflectionCadence } from './cadence';
import { type Junctions, junctions } from './junction';
import { startWaterMath, waterMath } from './math-wasm';
import { bodyMesh, type MeshDetail, meshArrayBytes } from './mesh';
import { NAMESPACE } from './namespace';
import { type SampledBody, type WaterBody, type WaterShape, waterBody } from './shape';
import {
	createWaterState,
	isWaterState,
	type WaterState,
	type WaterStateFlow,
	type WaterStateOptions,
} from './state';
import waterShader from './water.wgsl';
import waterLowestShader from './water-lowest.wgsl';

/**
 * The place of every water among the blended objects: before those that set no order of their own.
 * The surface paints over all that drew before it, since it shows the opaque scene alone through
 * itself, so what lies over it has to draw after it. What lies behind it then fails the depth test.
 * Several waters sort among themselves, far to near. The place lies between two whole numbers, so
 * an object that a page gives a whole number other than zero keeps its side of the water.
 */
export const WATER_ORDER = -0.5;

export { NAMESPACE };

/** The ripple strength that the water takes when the caller gives none. */
const RIPPLE = 1;
/** The wave height that the water takes when the caller gives none. */
const WAVE_AMPLITUDE = 1;
/** The meters of the gap to the bed over which the water fades to nothing at a shore. */
const SOFTNESS = 0.12;

/** Scratch views for packing two numbers as half floats in one 32-bit value. */
const floatBits = new Float32Array(1);
const floatInts = new Int32Array(floatBits.buffer);
const halfBuffer = new ArrayBuffer(4);
const halfData = new DataView(halfBuffer);
const halfFloat = new Float32Array(halfBuffer);

/** A number as a half float's 16 bits, rounded to the nearest. */
function halfBits(value: number): number {
	floatBits[0] = value;
	const bits = floatInts[0] as number;
	const sign = (bits >>> 16) & 0x8000;
	let exponent = ((bits >>> 23) & 0xff) - 112;
	let mantissa = bits & 0x7fffff;
	if (exponent <= 0) {
		if (exponent < -10) return sign;
		mantissa = (mantissa | 0x800000) >> (1 - exponent);
		return sign | ((mantissa + 0x1000) >> 13);
	}
	if (exponent >= 31) return sign | 0x7c00;
	mantissa += 0x1000;
	if (mantissa > 0x7fffff) {
		mantissa = 0;
		if (++exponent >= 31) return sign | 0x7c00;
	}
	return sign | (exponent << 10) | (mantissa >> 13);
}

/** Two numbers as two half floats in one value, the first in the low half. */
function packHalves(first: number, second: number): number {
	halfData.setUint16(0, halfBits(first), true);
	halfData.setUint16(2, halfBits(second), true);
	return halfFloat[0] as number;
}

/**
 * The packed uniform flags: the wind field's texture layer in the low 8 bits, then 1 for a foam
 * map that marks white water, then 1 for a bed that the shapes describe, then the state grid's
 * texture layer in the next 8 bits, then 1 for a surface that has a wind field.
 */
function packedFlags(
	windLayer: number,
	foamSolid: boolean,
	bedFromShape: boolean,
	stateLayer: number,
	windField: boolean,
): number {
	return (
		(windLayer & 255) +
		(foamSolid ? 256 : 0) +
		(bedFromShape ? 512 : 0) +
		(stateLayer & 255) * 1024 +
		(windField ? 1 << 18 : 0)
	);
}

/** A short wind ripple's slope and the rain amount as whole numbers in one value. */
function packedWindRain(windRipple: number, rain: number): number {
	return Math.round(windRipple * 1024) + 4096 * Math.round(rain * 2048);
}

/** The height, in meters, by which the waves of a storm may lift or sink the surface at base height. */
const WAVE_ROOM = 1.5;

/** The long waves that move the water's vertices: each one's direction, wave number and speed. */
export const LONG_WAVES = [
	[1.0, 0.15, 2.3, 0.9],
	[0.8, -0.6, 3.7, 0.7],
	[0.6, 0.8, 5.9, 0.5],
] as const;

/**
 * The wind that a water surface reads: a plain field texture and its box, so that a page connects
 * the wind add-on to the water without either add-on importing the other.
 *
 * @category api/water
 */
export interface WaterWind {
	/**
	 * The field's texture, whose newest state its layer names. The water reads it again in every
	 * `update`, so a field may give a new texture, with another `size`, after a preset change. The
	 * field must keep the old texture until the water has had an `update`.
	 */
	readonly texture: Texture;
	/** The world point of the box's near corner, x and z, which moves with the field's camera. */
	readonly origin: readonly [number, number];
	/** The field's box across the ground, in meters, or 0 for the steady field everywhere. */
	readonly size: number;
	/**
	 * The air's steady settings, as the sampling function reads them: base, gust, swirl, the gust
	 * that a page sent, whose born time changes when a page sends another, and the long gusts.
	 */
	readonly air: {
		readonly base: readonly number[];
		readonly gust: readonly number[];
		readonly swirl: readonly number[];
		readonly sent: readonly number[];
		readonly surge: readonly number[];
	};
	/**
	 * Writes the steady air at a ground place into `out`, as x and z in meters a second. `place`
	 * holds x, z and the sketch time. The surface's shader works out the same air from `air`, which it
	 * reads at half precision, so a field that rounds its settings in the same way keeps the height
	 * that the page reads on the drawn surface.
	 */
	steadyAt(place: ArrayLike<number>, out: { [index: number]: number }): void;
}

/**
 * A map of the foam around things that break the water's surface, such as stones.
 *
 * @category api/water
 */
export interface FoamMap {
	/**
	 * The map. Its red channel holds how near each point lies to something that breaks the surface,
	 * from 1 at the thing's edge to 0 a little way off.
	 */
	texture: Texture;
	/**
	 * Whether the map says how far the foam turns into white water, from 0 to 1: its green channel
	 * for any water, and its blue channel only for water that a current moves. Without it the water
	 * reads only the red channel, so a gray picture works as a map. `foamMap` sets it unless every
	 * obstacle has a `solid` share of 0. The lowest quality tier's lighter surface reads the red
	 * channel alone.
	 */
	solid?: boolean;
	/** The world point that the map's first texel covers, as [x, z] in meters. */
	origin: readonly [x: number, z: number];
	/** The world size that the map covers, as [x, z] in meters. */
	size: readonly [x: number, z: number];
}

/**
 * The standard material values that the water's surface takes. The surface works two of them out
 * for each pixel, so a value that a call gives for them does not apply: the volume's thickness,
 * which is the depth of the bed under the surface there, and the transmission, which falls away
 * where the foam covers the water.
 *
 * Give `attenuationColor` and `attenuationDistance` to tint the
 * water: the bed's light keeps the share that the attenuation leaves over the bed's depth, so
 * a shallow, clear creek needs a pale color over a distance far above its own depth, and a short
 * distance with a dark color turns it into an opaque slab that hides the bed.
 *
 * @category api/water
 */
export type WaterMaterialOptions = Omit<
	ShaderOptions<typeof waterShader>,
	'wgsl' | 'uniforms' | 'textures' | 'sceneInputs'
>;

/**
 * Options of `createWater`.
 *
 * @category api/water
 */
export interface WaterOptions {
	/**
	 * The water's body or bodies: a river, a lake, or several of them that share one surface
	 * material and one reflection.
	 */
	readonly shapes: WaterShape | readonly WaterShape[];
	/** The height of the water's surface, in meters. It is 0 by default. */
	readonly level?: number;
	/**
	 * A map of foam around the things that break the surface. Without one the water foams only
	 * where it thins at a shore.
	 */
	readonly foam?: FoamMap;
	/**
	 * How much of the water a full fleck of foam or white water covers, from 0 to 1. It is 1 by
	 * default, which draws both thick. A lower value draws the thin foam of a calm stream: the bed
	 * shows through it, and close up it breaks into lace. The lowest quality tier draws the foam
	 * plain, without the lace.
	 */
	readonly foamOpacity?: number;
	/** The water's ripples, as a factor of their base height, from 0. It is 1 by default. */
	readonly ripple?: number;
	/**
	 * The height of the long waves and of the wind's lift, as a factor of their base height, from 0.
	 * It is 1 by default. The fine ripples keep the strength that `ripple` gives them, so a small
	 * value gives a nearly flat surface that still ripples.
	 */
	readonly waveAmplitude?: number;
	/** The meters of the gap to the bed over which the water fades at a shore. It is 0.12 by default. */
	readonly softness?: number;
	/**
	 * The slope that the wind raises in short crests of its own, from 0 to 3.99, at a feature of a few tenths
	 * of a meter. It is 0 by default: the water's waves then run with their clocks alone. A surface
	 * that asks for it moves with the field's air as the scene's trees do, which suits a body small
	 * enough that a long swell would read as one flat tilt. The lowest quality tier's lighter
	 * surface draws no crests from it.
	 */
	readonly windRipple?: number;
	/**
	 * The share of the water's color at a low view, from 0 to 1, that reads the whole way the view runs
	 * through the water, as a wide sea's does: a low view then shows no sharp outline of the bed in the
	 * distance. A view from above keeps the depth. At 0, the default, it reads the depth at every view.
	 */
	readonly colorAlongView?: number;
	/**
	 * The frames between two draws of the reflection at each preset, which replaces the add-on's
	 * own cadence for the presets that it names. The frame-budget governor may still double it while
	 * frames take too long. It is 2 on Low and Medium and 1 on High and Ultra. It counts while the
	 * `camera` stands still: a moving one draws the reflection in every frame.
	 */
	readonly reflectionEvery?: Partial<Record<QualityPreset, number>>;
	/**
	 * False keeps the frame-budget governor from raising the frames between two draws of the
	 * reflection. Between draws the water shows the reflection of an older camera, so on a moving
	 * camera a raised count reads as a reflection that lags behind what it mirrors. The default, true,
	 * lets the governor trade that for time.
	 */
	readonly reflectionFollowsBudget?: boolean;
	/**
	 * The layers that the reflection pass draws, as a 32-bit mask. It is the camera's layers by
	 * default. Give the layer of the objects that the water mirrors to leave out the things that lie
	 * on or under its surface.
	 */
	readonly layers?: number;
	/**
	 * The reflection's size as a share of the render size each way: 1, 0.5 or 0.25. By default it
	 * follows the quality preset's `reflectionScale`. A smaller share softens the reflection and
	 * costs less.
	 */
	readonly reflectionScale?: 1 | 0.5 | 0.25;
	/** How fine the surface's mesh is, for the bodies that give no detail of their own. */
	readonly mesh?: MeshDetail;
	/**
	 * Where the surface reads the depth of the bed: `'scene'`, the copy of the opaque scene's depth
	 * behind each pixel, or `'shape'`, the depth that each shape describes, carried in the mesh's
	 * vertex colors. It is `'scene'` by default. `'shape'` suits a bed that the scene states rather
	 * than draws, or one whose drawn shape differs from the depth that the water should read.
	 */
	readonly bed?: 'scene' | 'shape';
	/** The standard material values, such as the volume's tint and its thickness. */
	readonly material?: WaterMaterialOptions;
	/**
	 * The camera that the reflection follows. While it moves or turns, the reflection draws in every
	 * frame, so a moving view never shows a mirror of an older one; a still camera keeps the cadence
	 * that the preset and the frame-budget governor give. Without a camera the reflection keeps that
	 * cadence whether the view moves or not.
	 */
	readonly camera?: Camera;
	/**
	 * The wind field that lifts the surface's short waves and carries their crests. A page gives the
	 * wind add-on's field here, and the surface reads it once for each vertex.
	 */
	readonly wind?: WaterWind;
	/**
	 * How hard rain falls on the surface, from 0 for none to 1 for a downpour. Each drop rings the
	 * surface where it lands, and the rings drift with the current. It is 0 by default, and dry water
	 * pays nothing for the rings. The lowest quality tier's lighter surface ignores the rain.
	 */
	readonly rain?: number;
	/**
	 * A state grid that keeps short ripples, wakes and drifting foam between frames. Give its options
	 * to make one for this water, or a grid that `createWaterState` made to share it. Its current
	 * defaults to the water bodies' own. Without a grid the surface has none and pays nothing. The
	 * lowest quality tier's lighter surface reads no grid: a grid this water owns is not made while
	 * the tier draws, and a shared grid keeps stepping for its page but this surface reads none of
	 * it until the tier ends.
	 */
	readonly state?: WaterState | WaterStateOptions;
}

/**
 * Water that `createWater` made.
 *
 * @category api/water
 */
export interface Water {
	/** The height of the water's surface, in meters. */
	readonly level: number;
	/** The height of the long waves and of the wind's lift, as a factor of their base height. */
	readonly waveAmplitude: number;
	/**
	 * The height of the ripples, as a factor of their base height. It scales the long waves too, so
	 * something that floats works out the surface from it, `waveAmplitude` and the current.
	 */
	readonly ripple: number;
	/**
	 * How far the wind lifts the surface, in meters for each meter a second of the air. It is 0 for
	 * water that takes no wind.
	 */
	readonly windLift: number;
	/** The bodies of water that the surface draws, in the order that the shapes give. */
	readonly bodies: readonly WaterBody[];
	/**
	 * The state grid that the surface reads, when it has one. It is undefined while the lowest
	 * quality tier's lighter surface draws without a grid that this water owns.
	 */
	readonly state?: WaterState;
	/** The frames between two draws of the reflection now. */
	readonly reflectionEvery: number;
	/**
	 * Keeps the sketch's frame loop, as every sketch calls it. The reflection pass carries its own
	 * cadence, so this call changes nothing.
	 */
	update(): void;
	/**
	 * The height of the water's surface at a point and a sketch time, in meters, as its long waves
	 * and the wind move it. It uses the current of the body that the point lies over. Where two bodies meet, it
	 * follows the surface there, which lies flat and mixes the river's waves into the lake's.
	 */
	surfaceHeight(x: number, z: number, t: number): number;
	/**
	 * The surface's height and the current at a point and a sketch time, in one call for a frame's
	 * view. `place` holds x, z and the time; `out` takes the height, then the current's x and z. An
	 * `out` of six also takes what a view needs to work out the surface near the point: the height
	 * factor of the long waves there, then the height and the phase of the wave that the wind lifts.
	 * An `out` of seven ends with 1 where a body of water covers the point, and 0 where none does.
	 * The lists carry the fractions, so a call that the browser does not inline boxes none.
	 */
	sampleAt(place: ArrayLike<number>, out: Float64Array): void;
	/**
	 * The current of the body that a point lies over, as a velocity in meters a second, written into
	 * `out`. It is zero for still water and outside every body. Where a river runs into
	 * a lake, the lake owns the water inside its shore.
	 */
	currentAt(x: number, z: number, out: [x: number, z: number]): void;
	/** Sets the light that the ripples focus on the bed, as a linear color. */
	setCaustics(light: readonly [x: number, y: number, z: number]): void;
	/** Sets how hard rain falls on the surface, from 0 for none to 1 for a downpour. */
	setRain(amount: number): void;
	/** Removes the surface with its mesh, its reflection pass and its material. */
	destroy(): void;
}

/** The most wind ripple that the surface takes. */
const MOST_WIND_RIPPLE = 3.99;

/** A wind ripple's slope, or an error that says what it must be. */
function rippleSlope(slope: number): number {
	if (!(slope >= 0 && slope <= MOST_WIND_RIPPLE))
		throw new Error(
			`@null3d/water: windRipple must be from 0 to ${MOST_WIND_RIPPLE}, and it is ${slope}`,
		);
	return slope;
}

/** A rain amount, or an error that says what it must be. */
function rainAmount(amount: number): number {
	if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 1)
		throw new Error(`@null3d/water: the rain must be from 0 to 1, and it is ${amount}`);
	return amount;
}

/**
 * The wave that the wind lifts, as the surface's shader holds it: its height for each meter a second
 * of air, its wave vector, how fast it runs, and how the air's direction shifts it.
 */
const LIFT = { height: 0.035, x: 0.35, z: 0.15, speed: 2, airX: 0.919, airZ: 0.394 } as const;

/** The passes that the add-on added, so that each one names a texture of its own. */
let passes = 0;

/** The bodies that a shape or a list of shapes gives. */
function bodyList(shapes: WaterShape | readonly WaterShape[]): SampledBody[] {
	const list = Array.isArray(shapes) ? shapes : [shapes as WaterShape];
	if (list.length === 0) throw new Error('@null3d/water: createWater needs at least one shape');
	// A resolved body offers the list-based queries that the frame path uses beside the public ones.
	return list.map((shape) => waterBody(shape) as SampledBody);
}

/**
 * The current of the water bodies at a point, as a flow map reads it: a lake owns the water inside
 * its shore, and a river owns the rest, as the surface sorts them.
 */
function bodiesFlow(bodies: readonly SampledBody[]): WaterStateFlow {
	return {
		currentAt(x, z, out) {
			let river: SampledBody | undefined;
			for (let index = 0; index < bodies.length; index++) {
				const body = bodies[index] as SampledBody;
				if (!body.contains(x, z)) continue;
				if (body.kind === 'lake') {
					body.currentAt(x, z, out);
					return;
				}
				river ??= body;
			}
			if (river) river.currentAt(x, z, out);
			else {
				out[0] = 0;
				out[1] = 0;
			}
		},
	};
}

/** The seconds over which a pattern rides the current before it fades into a fresh copy. */
export const CARRY_CYCLE = 2;

/** The place, settings and answer of a wave-height call that a caller makes with numbers. */
const HEIGHT_PLACE = new Float64Array(3);
const HEIGHT_SETTINGS = new Float64Array(3);
const HEIGHT_OUT = new Float64Array(1);

/**
 * Writes the height of the water's surface at the point and time in `place` into `out[0]`. The
 * level, the ripple and the amplitude arrive in `settings`. A frame's view calls this, so every
 * fraction is read from a list and none crosses a call as an argument.
 */
function waveHeightAt(
	place: ArrayLike<number>,
	current: ArrayLike<number>,
	settings: Float64Array,
	out: Float64Array,
): void {
	const math = waterMath();
	if (math) {
		math.waveHeight(place, settings, current, out);
		return;
	}
	const x = place[0] as number;
	const z = place[1] as number;
	const t = place[2] as number;
	const level = settings[0] as number;
	const ripple = settings[1] as number;
	const waveAmplitude = settings[2] as number;
	const speed = Math.sqrt(
		(current[0] as number) * (current[0] as number) +
			(current[1] as number) * (current[1] as number),
	);
	const moving = speed > 1e-5;
	const cx = moving ? (current[0] as number) / speed : 0;
	const cz = moving ? (current[1] as number) / speed : 0;
	let height = level;
	// Two copies of the waves that the current carries, half a cycle apart, as the shaders' `carried`
	// gives them: the seconds that each has ridden the current, and their weights. The parts past
	// each whole part are worked out here, since a helper that returns a fraction makes an object.
	const cycles = t / CARRY_CYCLE;
	const firstShare = cycles - Math.floor(cycles);
	const firstTime = firstShare * CARRY_CYCLE;
	const secondCycles = cycles + 0.5;
	const secondTime = (secondCycles - Math.floor(secondCycles)) * CARRY_CYCLE;
	const firstWeight = 1 - Math.abs(2 * firstShare - 1);
	const secondWeight = 1 - firstWeight;
	const firstSeedRaw = Math.floor(cycles) * 0.618034;
	const firstSeed = firstSeedRaw - Math.floor(firstSeedRaw);
	const secondSeedRaw = Math.floor(secondCycles) * 0.618034 + 0.5;
	const secondSeed = secondSeedRaw - Math.floor(secondSeedRaw);
	for (let index = 0; index < LONG_WAVES.length; index++) {
		// Read by index: destructuring would make an iterator in every frame.
		const wave = LONG_WAVES[index] as (typeof LONG_WAVES)[number];
		const ownX = wave[0];
		const ownZ = wave[1];
		const k = wave[2];
		const ownSpeed = wave[3];
		const length = Math.sqrt(ownX * ownX + ownZ * ownZ);
		const along = ownX / length;
		const across = ownZ / length;
		const amplitude = (ripple * waveAmplitude * 0.05) / k;
		if (!moving) {
			height += amplitude * Math.sin(k * (along * x + across * z) - ownSpeed * t);
			continue;
		}
		// The authored direction turned into the current's frame, and the current's phase in each of
		// the two copies.
		const dx = cx * along - cz * across;
		const dz = cz * along + cx * across;
		const run = k * speed * (dx * cx + dz * cz);
		const base = k * (dx * x + dz * z);
		const turn = 2 * Math.PI * (index + 1);
		const first = base - run * firstTime + firstSeed * turn;
		const second = base - run * secondTime + secondSeed * turn;
		height += amplitude * (firstWeight * Math.sin(first) + secondWeight * Math.sin(second));
	}
	out[0] = height;
}

/**
 * The height of a water surface at a point and a sketch time, in meters, as its long waves move it.
 * A `current` carries the whole set downstream, with each wave's direction turned into the
 * current's frame, in two copies that take turns as the surface's shader draws them; still water
 * keeps the authored directions and each wave's own speed. `ripple` scales them, and
 * `waveAmplitude` scales the surface's height above the level.
 *
 * @category api/water
 */
export function waveHeight(
	x: number,
	z: number,
	t: number,
	level: number,
	current: readonly [x: number, z: number],
	ripple: number,
	waveAmplitude = 1,
): number {
	startWaterMath();
	HEIGHT_PLACE[0] = x;
	HEIGHT_PLACE[1] = z;
	HEIGHT_PLACE[2] = t;
	HEIGHT_SETTINGS[0] = level;
	HEIGHT_SETTINGS[1] = ripple;
	HEIGHT_SETTINGS[2] = waveAmplitude;
	waveHeightAt(HEIGHT_PLACE, current, HEIGHT_SETTINGS, HEIGHT_OUT);
	return HEIGHT_OUT[0] as number;
}

/** The most boxes that a water names for its surfaces, which the engine takes for one reflection. */
const MOST_BOXES = 64;

/**
 * The boxes that hold the surfaces with waves up to `room` meters about their level. Each surface
 * gives an even share of the boxes, one for each run of its triangles, so a long river's reach
 * behind the camera does not keep the reflection drawing.
 */
export function surfaceBoxes(surfaces: readonly MeshArrays[], room: number): PassSurface[] {
	const share = Math.max(Math.floor(MOST_BOXES / surfaces.length), 1);
	return surfaces.flatMap(({ positions, indices }) => {
		const corners = indices as Uint16Array | Uint32Array;
		const places = positions as Float32Array;
		const run = Math.max(Math.ceil(corners.length / 3 / share), 1) * 3;
		const boxes: PassSurface[] = [];
		for (let from = 0; from < corners.length; from += run) {
			const min: [number, number, number] = [1 / 0, 1 / 0, 1 / 0];
			const max: [number, number, number] = [-1 / 0, -1 / 0, -1 / 0];
			for (const corner of corners.subarray(from, from + run))
				for (let axis = 0; axis < 3; axis++) {
					const value = places[corner * 3 + axis] as number;
					min[axis] = Math.min(min[axis] as number, value);
					max[axis] = Math.max(max[axis] as number, value);
				}
			min[1] -= room;
			max[1] += room;
			boxes.push({ min, max });
		}
		return boxes;
	});
}

/** A texture of one black texel, which a water without a foam map samples. */
function noFoam({ textures }: SketchContext): Texture {
	const data = new Uint8Array(4);
	return textures.fromData({
		width: 1,
		height: 1,
		data,
		remake: () => data,
		colorSpace: 'linear',
	});
}

/** The junction map's texture, or one texel that names no junction where no two bodies meet. */
function junctionTexture({ textures }: SketchContext, map: Junctions | undefined): Texture {
	const data = map?.data ?? new Uint8Array([0, 255, 0, 255]);
	return textures.fromData({
		width: map?.width ?? 1,
		height: map?.height ?? 1,
		data,
		remake: () => data,
		colorSpace: 'linear',
	});
}

/** The texture's texels that hold the field's steady settings, its sent gust and its long gusts. */
const READING_TEXELS = 5;

/**
 * Writes one of the field's vectors into texel `k` of `out`, and answers whether it changed. The
 * texture holds the numbers as 32-bit floats at most, so the check compares at that precision, or
 * a value that the texture rounds would look changed in every frame.
 */
function writeTexel(v: ArrayLike<number>, out: Float32Array, k: number): boolean {
	let changed = false;
	for (let c = 0; c < 4; c++) {
		const n = Math.fround((v[c] ?? 0) as number);
		if (out[k * 4 + c] !== n) {
			out[k * 4 + c] = n;
			changed = true;
		}
	}
	return changed;
}

/**
 * The steps, in seconds, that split the time at which a gust was sent. The texture's half floats
 * hold a whole number of steps exactly for hours, and the short rest to within milliseconds. They
 * hold the rest exactly too for the times that the wind add-on gives.
 */
const SENT_STEP = 32;
/** The swirl and the sent gust as the texture takes them, kept so that a frame allocates nothing. */
const swirlTexel = new Float64Array(4);
const sentTexel = new Float64Array(4);

/**
 * Writes the field's settings into `out`, one vector to a texel: the air, the gust, the swirl, the
 * sent gust and the long gusts. The sent gust's texel holds the time it was sent in whole steps, and
 * the swirl's last number, which the field leaves free, holds the rest. Answers whether any of them
 * changed.
 */
function writeReading(air: WaterWind['air'], out: Float32Array): boolean {
	// Each write runs, so a change to an early vector does not leave a later one behind.
	const base = writeTexel(air.base, out, 0);
	const gust = writeTexel(air.gust, out, 1);
	for (let c = 0; c < 3; c++) {
		swirlTexel[c] = air.swirl[c] ?? 0;
		sentTexel[c] = air.sent[c] ?? 0;
	}
	const sentAt = air.sent[3] ?? 0;
	sentTexel[3] = Math.round(sentAt / SENT_STEP) * SENT_STEP;
	swirlTexel[3] = sentAt - (sentTexel[3] as number);
	const swirl = writeTexel(swirlTexel, out, 2);
	const sent = writeTexel(sentTexel, out, 3);
	const surge = writeTexel(air.surge, out, 4);
	return base || gust || swirl || sent || surge;
}

/** The texture that holds the field's settings, from the numbers that `held` holds. */
function readingTexture(textures: Textures, held: Float32Array): Texture {
	return textures.fromData({
		width: READING_TEXELS,
		height: 1,
		format: 'rgba16float',
		data: held,
		remake: () => held,
	});
}

/** A still field's textures, for water that names no wind field. */
const STILL = new WeakMap<Textures, { wind: Texture; airSettings: Texture }>();

function stillWind(textures: Textures): { wind: Texture; airSettings: Texture } {
	const held = STILL.get(textures);
	if (held) return held;
	const still = new Float32Array(READING_TEXELS * 4);
	const made = {
		wind: textures.fromData({
			width: 1,
			height: 1,
			depth: 1,
			format: 'rgba16float',
			data: still.subarray(0, 4),
			remake: () => still.subarray(0, 4),
		}),
		airSettings: textures.fromData({
			width: READING_TEXELS,
			height: 1,
			format: 'rgba16float',
			data: still,
			remake: () => still,
		}),
	};
	STILL.set(textures, made);
	return made;
}

/**
 * Makes the water that a scene draws, and the reflection pass that mirrors the scene in it. The
 * bodies come from one description: a river that follows a line, or a lake that fills an outline.
 * The surface reads the copy of the opaque scene's depth, or the bed that the shapes describe, so
 * its shores fade against the bed, and the reflection redraws as often as the quality preset
 * affords.
 *
 * @category api/water
 */
export function createWater(ctx: SketchContext, options: WaterOptions): Water {
	startWaterMath();
	const { scene, geometry, materials, textures, render, quality } = ctx;
	/** True while the lowest quality tier draws the lighter surface, which reads no state grid. */
	let light = quality.governor.lowest;
	const level = options.level ?? 0;
	const waveAmplitude = options.waveAmplitude ?? WAVE_AMPLITUDE;
	const ripple = options.ripple ?? RIPPLE;
	// The level, the ripple and the amplitude ride in a list that every wave-height call reads.
	const waveSettings = new Float64Array([level, ripple, waveAmplitude]);
	let rain = rainAmount(options.rain ?? 0);
	const bodies = bodyList(options.shapes);
	const stateSource = options.state;
	/** Makes the state grid that this water owns, from the options that the page gave. */
	const makeOwnState = (): WaterState => {
		const own = stateSource as WaterStateOptions;
		return createWaterState(ctx, {
			...own,
			flow: own.flow ?? bodiesFlow(bodies),
		});
	};
	// The state grid, when the water has one: its options make one that this water owns, or a page
	// shares the grid that it made. The lowest quality tier's lighter surface reads no grid, so a
	// tier start makes none, and a tier entry destroys the water's own.
	let state: WaterState | undefined;
	let ownState = false;
	if (stateSource) {
		if (isWaterState(stateSource)) state = stateSource;
		else if (!light) {
			ownState = true;
			state = makeOwnState();
		}
	}
	const foam = options.foam;
	const foamOrigin = foam?.origin ?? [0, 0];
	const foamSize = foam?.size ?? [1, 1];
	for (const size of foamSize)
		if (!Number.isFinite(size) || size <= 0)
			throw new Error('@null3d/water: a foam map size must be above 0 in each axis');
	const foamOpacity = options.foamOpacity ?? 1;
	if (!(foamOpacity >= 0 && foamOpacity <= 1))
		throw new Error(
			`@null3d/water: the foam's opacity must be from 0 to 1, and it is ${foamOpacity}`,
		);
	const shapes = Array.isArray(options.shapes) ? options.shapes : [options.shapes as WaterShape];
	const bedFromShape = options.bed === 'shape';
	const arrays = bodies.map((body, index) => {
		const shape = shapes[index] as WaterShape;
		return bodyMesh(shape, body, level, shape.mesh ?? options.mesh ?? {}, index, bedFromShape);
	});
	const pass = render.addPass({
		kind: 'reflection',
		writes: passes === 0 ? 'water' : `water${passes + 1}`,
		plane: { point: [0, level, 0] },
		shownBy: surfaceBoxes(arrays, WAVE_ROOM * waveAmplitude * Math.max(1, ripple)),
		...(options.layers !== undefined && { layers: options.layers }),
		...(options.reflectionScale !== undefined && { scale: options.reflectionScale }),
	});
	passes++;
	const mirror = textures.fromPass(pass);
	const ownFoam = foam === undefined;
	const foamMap = foam?.texture ?? noFoam(ctx);
	// The junction map also gives the vertices near a meeting the river's current there.
	const junction = junctions(bodies, arrays);
	const junctionMap = junctionTexture(ctx, junction);
	// The wind is a plain texture and its box. Without one the surface still declares the field's
	// textures, which a page that names no field never reads.
	const wind = options.wind;
	if (wind && typeof wind.steadyAt !== 'function')
		throw new Error(
			"@null3d/water: the wind field needs a steadyAt function, as the field of the wind add-on's createWind has",
		);
	const calm = stillWind(ctx.textures);
	/** The texture of the air that the surface reads. */
	let windTexture = wind?.texture ?? calm.wind;
	/** The field's settings as the texture holds them, so a change costs one upload. */
	const held = new Float32Array(READING_TEXELS * 4);
	if (wind) writeReading(wind.air, held);
	const airSettings = wind ? readingTexture(ctx.textures, held) : calm.airSettings;
	const { attenuationColor = '#93b59a', attenuationDistance = 0.9 } = options.material ?? {};
	const windRipple = rippleSlope(options.windRipple ?? 0);
	const softness = options.softness ?? SOFTNESS;
	let stateLayer = state?.texture.layer ?? 0;
	let stateTexture = state?.texture ?? calm.wind;
	/** The packed flags for the layers that the surface reads now. */
	const currentFlags = (): number =>
		packedFlags(
			wind ? windTexture.layer : 0,
			foam?.solid === true,
			bedFromShape,
			stateLayer,
			wind !== undefined,
		);
	/** The grid's box now, or zero while the water has no grid. */
	const stateBoxOf = (): readonly [number, number, number, number] =>
		state ? [state.origin[0], state.origin[1], state.size[0], state.size[1]] : [0, 0, 0, 0];
	const causticLight: [number, number, number] = [0, 0, 0];
	/**
	 * The material that draws the surface with `wgsl`: the full surface above the lowest quality
	 * tier, and the lighter one that the tier's weak GPUs build and draw. Both read the same
	 * uniforms and textures.
	 */
	const makeMaterial = (lowest: boolean) =>
		materials.shader({
			color: '#ffffff',
			roughness: 0.03,
			metalness: 0,
			ior: 1.33,
			transmission: 1,
			// Both faces draw, so the surface shows from under the water too.
			doubleSided: true,
			alphaMode: 'blend',
			thickness: 0.5,
			...options.material,
			attenuationColor,
			attenuationDistance,
			// The shape's bed rides in the vertex colors, which the material reads there.
			...(bedFromShape && { vertexColors: true }),
			wgsl: lowest ? waterLowestShader : waterShader,
			// The water's depth comes from the scene's own bed behind each pixel, or from the shapes.
			sceneInputs: ['sceneDepth'],
			textures: {
				mirror,
				foamMap,
				junctionMap,
				wind: windTexture,
				airSettings,
				surfaceState: stateTexture,
			},
			uniforms: {
				stateBox: stateBoxOf(),
				caustics: [...causticLight],
				flags: currentFlags(),
				absorption: absorption(attenuationColor, attenuationDistance),
				ripple,
				waveAmplitude,
				softBox: packHalves(softness, wind?.size ?? 0),
				viewFoam: packHalves(options.colorAlongView ?? 0, foamOpacity),
				windRain: packedWindRain(windRipple, rain),
				foamOrigin: [foamOrigin[0], foamOrigin[1]],
				foamSize: [foamSize[0], foamSize[1]],
				junctionOrigin: junction ? [junction.origin[0], junction.origin[1]] : [0, 0],
				junctionSize: junction ? [junction.size[0], junction.size[1]] : [0, 0],
				windOrigin: wind?.origin ?? [0, 0],
			},
		});
	let material = makeMaterial(light);
	let meshBytes = 0;
	const surfaces = arrays.map((shape) => {
		meshBytes += meshArrayBytes(shape);
		// The waves move the surface's vertices in the shader, so it takes no levels.
		const mesh = geometry.fromArrays({ ...shape, levels: false });
		const object = scene.createMesh({
			mesh,
			material,
			position: [0, 0, 0],
			receiveShadows: true,
		});
		object.setRenderOrder(WATER_ORDER);
		return { mesh, object };
	});
	// The feature carries the cadence through the sketch's quality: the preset gives the row, and
	// the frame-budget governor doubles it while frames take too long. The stats overlay reads the
	// cadence and the pass's share of a frame from the host's figures.
	let every = 1;
	// The reflection draws in every frame while the camera that it follows moves or turns.
	const cadence = reflectionCadence(options.camera, (next) => render.setPassEvery(pass, next));
	/** True while the `water-bounds` debug view draws. */
	let debugBounds = false;
	const host = new FeatureHost({
		quality,
		tier: ctx.engine.capabilities.tier,
		page: ctx.page,
		namespace: NAMESPACE,
	});
	host.add(
		defineFeature({
			name: 'water',
			gpu: { passes: [pass] },
			settings: {
				reflectionEvery: {
					presets: cadenceRow(options.reflectionEvery),
					values: { min: 1, max: REFLECT_EVERY_MAX, whole: true },
					...(options.reflectionFollowsBudget !== false && { governor: 'double' as const }),
				},
			},
			budget: { presets: REFLECT_MS, min: 0.25 },
			// The reflection target is the render graph's, so the figure counts the arrays, the
			// junction map and the foam texture that the add-on made.
			memory: () => meshBytes + junctionMap.bytes + (ownFoam ? foamMap.bytes : 0),
			quality: (_preset, _settings, own) => {
				every = own.settings.reflectionEvery as number;
				// The pass carries its cadence itself, so no frame recompiles the graph.
				cadence.budget(every);
			},
			// A debug view of the add-on's own: the bounds of each water body at the surface.
			debugViews: [
				{
					name: 'water-bounds',
					set: (active) => {
						debugBounds = active;
					},
				},
			],
		}),
	);
	/**
	 * Swaps the surface's material when the lowest quality tier begins or ends, so the tier draws
	 * its lighter surface and the four presets keep the fuller one. The engine holds the last frame
	 * until the new pipelines are built.
	 */
	const switchSurface = (): void => {
		const lowest = quality.governor.lowest;
		if (lowest === light) return;
		light = lowest;
		// A resized grid or a new wind texture may have landed since the last frame, and the old
		// texture is destroyed: take the live ones before the material is built.
		if (state && state.texture !== stateTexture) {
			stateTexture = state.texture;
			stateLayer = stateTexture.layer;
		}
		if (wind && wind.texture !== windTexture) windTexture = wind.texture;
		if (lowest) {
			// The lighter surface reads no grid, and the tier's start made none.
			if (ownState && state) {
				state.destroy();
				state = undefined;
				ownState = false;
				stateTexture = calm.wind;
				stateLayer = 0;
			}
		} else if (stateSource && !state) {
			if (isWaterState(stateSource)) state = stateSource;
			else {
				ownState = true;
				state = makeOwnState();
			}
			stateTexture = state.texture;
			stateLayer = stateTexture.layer;
		}
		const next = makeMaterial(lowest);
		for (const { object } of surfaces) object.setMaterial(next);
		material.destroy();
		material = next;
	};
	const stopTier = quality.onChange(switchSurface);
	const current: [number, number] = [0, 0];
	const still: [number, number] = [0, 0];
	const carried: [number, number] = [0, 0];
	// The share of the river's waves and the surface's flatness at a point, and the lists that the
	// public calls with numbers write before they reach the list forms.
	const mix = new Float64Array(2);
	const callPlace = new Float64Array(3);
	const callSample = new Float64Array(6);
	// The long waves' height factor, then the height and the phase of the wind's wave; and the air.
	const lift = new Float64Array(3);
	const air = new Float64Array(2);
	// The body that owns a point: the one that the junction map names, else a lake whose shore holds
	// it, else the first body that holds it, as the surface draws them.
	const overAt = (place: ArrayLike<number>): SampledBody | undefined => {
		const owner = junction?.ownerAt(place) ?? -1;
		if (owner >= 0) return bodies[owner];
		let first: SampledBody | undefined;
		// An indexed loop, since the view from under the water asks for the surface every frame.
		for (let index = 0; index < bodies.length; index++) {
			const body = bodies[index] as SampledBody;
			if (!body.containsAt(place)) continue;
			if (body.kind === 'lake') return body;
			first ??= body;
		}
		return first;
	};
	// The surface's height at a point, with the junction's mix of the river's and the lake's waves,
	// written into `out[0]`, and the waves' height factor there into `lift[0]`. The current there is
	// the owning body's.
	const wavesAt = (place: ArrayLike<number>, out: Float64Array): void => {
		lift[0] = ripple * waveAmplitude;
		if (!junction) {
			waveHeightAt(place, current, waveSettings, out);
			return;
		}
		junction.mixInto(place, mix);
		const share = mix[0] as number;
		const flatness = mix[1] as number;
		if (share >= 1 && flatness <= 0) {
			waveHeightAt(place, current, waveSettings, out);
			return;
		}
		waveHeightAt(place, junction.currentAt(place, carried) ? carried : current, waveSettings, out);
		let height = out[0] as number;
		if (share < 1) {
			waveHeightAt(place, still, waveSettings, out);
			height += ((out[0] as number) - height) * (1 - share);
		}
		out[0] = level + (height - level) * (1 - flatness);
		lift[0] *= 1 - flatness;
	};
	// The surface's height with the wave that the wind lifts, whose height and phase go into `lift`.
	// The shader lifts each vertex by the same steady air.
	const heightAt = (place: ArrayLike<number>, out: Float64Array): void => {
		wavesAt(place, out);
		if (!wind) return;
		wind.steadyAt(place, air);
		const x = air[0] as number;
		const z = air[1] as number;
		const height = waveAmplitude * LIFT.height * Math.sqrt(x * x + z * z);
		const phase = x * LIFT.airX + z * LIFT.airZ;
		lift[1] = height;
		lift[2] = phase;
		const run =
			(place[0] as number) * LIFT.x +
			(place[1] as number) * LIFT.z +
			(place[2] as number) * LIFT.speed;
		out[0] = (out[0] as number) + height * Math.sin(run + phase);
	};
	// The height and the current at a point, which the view from under the water asks for in every
	// frame. The lists carry the fractions, so no call boxes one. Outside every body the current is
	// zero, as `currentAt` gives it, while the height keeps the first body's fallback that it had.
	const sampleInto = (place: ArrayLike<number>, out: Float64Array): void => {
		const owner = overAt(place);
		(owner ?? bodies[0])?.currentInto(place, current);
		if (owner) {
			out[1] = current[0];
			out[2] = current[1];
		} else {
			out[1] = 0;
			out[2] = 0;
		}
		heightAt(place, out);
		for (let k = 0; k < 3; k++) out[3 + k] = lift[k] as number;
		out[6] = owner ? 1 : 0;
	};
	return {
		level,
		waveAmplitude,
		ripple,
		windLift: wind ? LIFT.height * waveAmplitude : 0,
		bodies,
		get state() {
			return state;
		},
		get reflectionEvery() {
			return every;
		},
		update() {
			const lowest = quality.governor.lowest;
			// A grid that changed its size has a texture of its own now, so the surface takes it.
			if (state && state.texture !== stateTexture) {
				stateTexture = state.texture;
				stateLayer = stateTexture.layer;
				if (!lowest) {
					material.setMaps({ surfaceState: stateTexture });
					// A new grid's texture starts on its first layer, which the shader reads in the
					// frame that runs it.
					material.setUniform('flags', currentFlags());
					material.setUniform('stateBox', [...stateBoxOf()]);
				}
			}
			// The state grid packs this frame's pushes before the surface reads its newest state.
			// The lighter surface reads no grid: a grid this water owns is not made while the tier
			// draws, and a shared grid keeps stepping for its page, since its pushes would otherwise
			// pile up, while this surface leaves its reads out.
			const steps = state !== undefined && (!lowest || !ownState);
			if (steps && state) {
				state.update();
				if (state.texture.layer !== stateLayer) {
					stateLayer = state.texture.layer;
					if (!lowest) material.setUniform('flags', currentFlags());
				}
			}
			// The field keeps two states, so the surface reads the one that this frame's run wrote.
			if (wind) {
				// A preset change may make the field's grid again, with a new texture, or keep no grid.
				if (wind.texture !== windTexture) {
					windTexture = wind.texture;
					material.setMaps({ wind: windTexture });
					material.setUniform('softBox', packHalves(softness, wind.size));
				}
				// The layer of the field's texture holds the newest state, and the flags carry it.
				material.setUniform('flags', currentFlags());
				// The box stands about the field's camera, which need not be the one that draws.
				material.setUniform('windOrigin', wind.origin);
				// The base wind, the long gusts and a sent gust reach the surface through the settings.
				// The texels go up when any of them changes, not once a frame.
				if (writeReading(wind.air, held)) airSettings.update(held);
			}
			// The lowest quality tier draws the reflection in every 16th frame at rest, and gives the
			// budget back when it leaves. The host calls a feature only when a setting changes, so the
			// tier's own state is read here, where it costs a comparison.
			cadence.lowest(lowest);
			cadence.follow();
			// The add-on draws its own debug view: each body's bounds at the water's surface.
			if (debugBounds) {
				for (const body of bodies)
					ctx.debug.box([body.minX, level, body.minZ], [body.maxX, level, body.maxZ], '#4fc3f7');
			}
		},
		surfaceHeight(x, z, t) {
			callPlace[0] = x;
			callPlace[1] = z;
			callPlace[2] = t;
			sampleInto(callPlace, callSample);
			return callSample[0] as number;
		},
		sampleAt(place, out) {
			sampleInto(place, out);
		},
		currentAt(x, z, out) {
			callPlace[0] = x;
			callPlace[1] = z;
			const body = overAt(callPlace);
			if (!body) {
				out[0] = 0;
				out[1] = 0;
				return;
			}
			body.currentInto(callPlace, out);
		},
		setCaustics(light) {
			// A caller may set the mood every frame, so an unchanged light costs nothing.
			if (
				causticLight[0] === light[0] &&
				causticLight[1] === light[1] &&
				causticLight[2] === light[2]
			)
				return;
			causticLight[0] = light[0];
			causticLight[1] = light[1];
			causticLight[2] = light[2];
			material.set({ caustics: causticLight });
		},
		setRain(amount) {
			// A storm may set the rain every frame, so an unchanged amount costs nothing.
			if (amount === rain) return;
			rain = rainAmount(amount);
			material.set({ windRain: packedWindRain(windRipple, rain) });
		},
		destroy() {
			stopTier();
			host.destroy();
			for (const { mesh, object } of surfaces) {
				object.destroy();
				mesh.destroy();
			}
			render.removePass(pass);
			material.destroy();
			junctionMap.destroy();
			if (ownState) state?.destroy();
			if (ownFoam) foamMap.destroy();
			// The settings of still air belong to every water that no wind moves.
			if (wind) airSettings.destroy();
		},
	};
}
