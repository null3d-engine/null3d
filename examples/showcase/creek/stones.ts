// The creek's stones: mossy rocks along the water's edge, in the stream and on the banks, and pebbles
// on the bed. Each kind of rock is an instance batch whose rows cast and receive the sun's shadows.
// They all copy the garden's boulder models. The pebbles are made in code; they are small and lie
// under the water, so they cast none.
import {
	type InstanceBatch,
	type Material,
	type MeshArrays,
	math,
	type QualityPreset,
	type Quat,
	quat,
	type SketchContext,
} from '@null3d/engine';
import { type Part, placedTurned } from '../../lib/blender-models';
import { Noise, random, rock, within } from '../../lib/procedural';
import {
	bearingOf,
	fromStream,
	GRAVEL,
	gravelHalf,
	gravelLine,
	groundHeight,
	LIPS,
	POOL,
	restOn,
	rimRadius,
	streamCurrent,
	streamHalf,
	streamSlope,
	streamZ,
	UNREFLECTED_LAYER,
	WATER,
} from './land';
import { type CreekParts, partsOf } from './parts';
import {
	bankRock,
	boulderCaster,
	boulderRock,
	castInside,
	mossyRock,
	pebble,
	type Scans,
	withColors,
} from './surfaces';

/** A stone where it breaks the water: its middle and its radius at the water's height. */
export interface Obstacle {
	x: number;
	z: number;
	r: number;
	/** How thick its foam is, from 0 to 1. */
	strength: number;
	/** How far its flecks close into solid white water, from 0 to 1. */
	solid: number;
	/** How far its foam reaches past its edge, in meters, in place of the foam map's own. */
	reach?: number;
}

/** Pebbles at each preset, over all their batches. */
const PEBBLES: Record<QualityPreset, number> = { low: 1200, medium: 3000, high: 4800, ultra: 6000 };
/** Rocks nearer the stream's middle than this many half widths stand in the current and foam it. */
const IN_STREAM = 1.0;
/** How far under the surface a stone's top may lie and still break the water white, in meters. */
const SHALLOW = 0.32;
/** The box that the creek's foam map and state grid cover, on the ground over the whole creek. */
export const FOAM_BOX = {
	origin: [LIPS.west - 1, 9] as const,
	size: [LIPS.east - LIPS.west + 2, 11.5] as const,
} as const;
/**
 * The foam's trail behind a stone in the current: its links, the meters between them, its width, and
 * how thick the foam is near the stone and at the trail's end, where it breaks up into clear water.
 */
const TRAIL = { links: 18, step: 0.4, width: 2.6, near: 0.82, far: 0.3 } as const;
/**
 * The share of a mark's radius that each arm's foam takes, by the stone's x against the pool's: the
 * creek breaks white along most of its length, a little thinner on the east arm, which the opening
 * view looks down on.
 */
export const FOAM_ARM = { east: 0.95, west: 1 } as const;
/** The share that a foam mark takes on its arm: west before the pool, east past it. */
export const foamArmFactor = (x: number) => (x < POOL.x ? FOAM_ARM.west : FOAM_ARM.east);
/**
 * How each wake strays from the current: its slant from it at the stone and its bend at each link,
 * in radians at the most; its least length as a share of the longest; the current under which a
 * stone leaves none, and the current at which its wake reaches full length, in meters a second; the
 * share of a full wake that a riffle's stone leaves, since riffle stones stand close together and
 * their full wakes would join into one white sheet; the share that a lone stone in the current
 * leaves, so each arm's foam lies in streaks with clear water between, as the concept's; and how far
 * a wake closes into white water at its stone.
 */
const WAKE = {
	slant: 0.35,
	bend: 0.06,
	shortest: 0.45,
	still: 0.015,
	full: 0.25,
	riffle: 0.75,
	current: 0.85,
	solid: 0.5,
} as const;
/**
 * The strands that a wake breaks into, so clear water shows between them: how many stand in each
 * meter of its width, and the least; the share of them that leave from the stone's two shoulders;
 * the latest start and the earliest end, as shares of the wake's length; the radius of their foam
 * from least to most, the reach past it and the step between two marks, in meters; how far a strand
 * wanders over the wake's half width; and how much the wake of a stone under the water keeps.
 */
const STRANDS = {
	each: 4,
	least: 2,
	shoulders: 0.7,
	starts: 0.3,
	ends: 0.25,
	radius: [0.02, 0.065],
	reach: 0.13,
	step: 0.14,
	wander: 0.3,
	under: 0.45,
} as const;
/**
 * The rocks in the current and at the lips, copies of the finished boulders: how far each one's top
 * stands over the ground, as a share of its size, in the stream and on the bank; the shares of them
 * that the largest and the middle boulder take; how far each tips, in radians at the most; and how
 * much deeper a copy of the largest boulder lies, in meters, as long as it stands `proud` of the water.
 * Between each pair of x in `low.reaches` only the stones that stand at least `low.clear` out of the
 * water are there, and no foam breaks where one is left out. The tour looks over these stretches from
 * low down, and from there a sunken boulder's shaded side reads as a hole in the stream.
 */
const ROCKS = {
	crown: { stream: [0.55, 0.78], bank: [0.4, 0.62] },
	mix: [0.4, 0.75],
	tilt: 0.16,
	deeper: 0.2,
	proud: 0.25,
	low: {
		reaches: [
			[-13, -1],
			[8.5, 17.5],
		],
		clear: 0.05,
	},
} as const;

const { smoothstep } = math;

/** The linear colors of a mossy stone: its bare stone, and the moss that caps it. */
export interface MossTones {
	readonly stone: readonly [number, number, number];
	readonly moss: readonly [number, number, number];
}

/** Linear colors of the stones: dark, wet volcanic rock, and the yellow-olive moss that caps them. */
const STONE_TONES: MossTones = { stone: [0.06, 0.057, 0.051], moss: [0.07, 0.086, 0.021] };
/**
 * The linear color of moss on a mesh that wears the rock texture, which darkens and warms it: it
 * stands lighter and greener than it draws, so it draws as light as the ground's moss.
 */
export const TEXTURED_MOSS = [0.102, 0.097, 0.026] as const;

/**
 * Gives a rock's vertices colors: flecked stone, and moss where the rock faces up, in the creek's
 * stone tones unless others are given.
 */
export function mossy(
	arrays: MeshArrays,
	seed: number,
	cover: number,
	{ stone, moss: mossTone }: MossTones = STONE_TONES,
): MeshArrays {
	const positions = arrays.positions as Float32Array;
	const colors = new Float32Array(positions.length);
	const local = new Noise(seed);
	for (let v = 0; v < positions.length / 3; v++) {
		const [x, y, z] = [
			positions[v * 3] as number,
			positions[v * 3 + 1] as number,
			positions[v * 3 + 2] as number,
		];
		const up = y / Math.hypot(x, y, z);
		const moss = smoothstep(
			up + 0.35 * local.value3(x * 4, y * 4, z * 4),
			0.75 - cover,
			1.15 - cover,
		);
		const shade = 0.75 + 0.25 * local.value3(x * 9, y * 9, z * 9);
		// Warm grey-brown stone, with yellow-olive moss where it faces up.
		for (let c = 0; c < 3; c++)
			colors[v * 3 + c] =
				shade * ((stone[c] as number) + ((mossTone[c] as number) - (stone[c] as number)) * moss);
	}
	return withColors(arrays, colors);
}

/** The linear color of a broken stone's rock: near black, as the concept's cliff and banks are. */
const BROKEN_TONE = [0.042, 0.0385, 0.0345] as const;
/**
 * A broken stone: how many flat faces cut it, how near its middle they lie, how far a corner may stand
 * out, how rough its faces are, and how high it stands for its width.
 */
const BROKEN = { faces: 15, cut: [0.6, 0.95], corner: 1.2, rough: 0.09, high: 0.72 } as const;

/** The noise that roughens a broken stone's faces. */
const roughness = new Noise(53);

/** The arrays of a broken stone: a ball that flat faces have cut at every slant, with sharp corners. */
export function brokenStone(seed: number): MeshArrays {
	const next = random(seed);
	const cuts = Array.from({ length: BROKEN.faces }, () => {
		const up = 2 * next() - 1;
		const turn = next() * Math.PI * 2;
		const level = Math.sqrt(1 - up * up);
		const away = math.lerp(...BROKEN.cut, next());
		return [level * Math.cos(turn), up, level * Math.sin(turn), away] as const;
	});
	const ball = rock(seed, 4, [1, 1, 1], 0);
	const positions = ball.positions as Float32Array;
	for (let v = 0; v < positions.length; v += 3) {
		const [px, py, pz] = [
			positions[v] as number,
			positions[v + 1] as number,
			positions[v + 2] as number,
		];
		const size = Math.hypot(px, py, pz);
		const [x, y, z] = [px / size, py / size, pz / size];
		let reach: number = BROKEN.corner;
		for (const [nx, ny, nz, away] of cuts) {
			const toward = x * nx + y * ny + z * nz;
			if (toward > 0) reach = Math.min(reach, away / toward);
		}
		reach *= 1 + BROKEN.rough * roughness.fbm3(x * 3 + seed, y * 3, z * 3, 4);
		positions.set([x * reach, y * reach * BROKEN.high, z * reach], v);
	}
	return ball;
}

/** The lowest ground under a stone's foot, `foot` meters from its middle. */
function lowGround(x: number, z: number, foot: number): number {
	return Math.min(
		groundHeight(x - foot, z),
		groundHeight(x + foot, z),
		groundHeight(x, z - foot),
		groundHeight(x, z + foot),
	);
}

/** Where a broken stone stands: its middle, its turn about the vertical in radians, and its size. */
export interface BrokenPlace {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly turn: number;
	readonly size: number;
	/** The least vertical stretch, for a stone whose foot has to reach low ground. */
	readonly tall?: number;
}

/**
 * Stands broken stones that wear moss as copies of a few shapes, by turns. Each is turned, leant and stretched
 * on its own, so no two show the same side.
 */
export function standBroken(
	{ scene, geometry }: Pick<SketchContext, 'scene' | 'geometry'>,
	places: readonly BrokenPlace[],
	material: Material,
	{
		seed,
		shapes,
		cover,
		sides,
		lean,
		next,
	}: {
		/** The seed of the first shape, and how many shapes there are. */
		readonly seed: number;
		readonly shapes: number;
		/** How far down the moss covers a stone, from 0 to 1. */
		readonly cover: number;
		/** The least and the most that each side is stretched, and the most that a stone leans. */
		readonly sides: readonly [number, number];
		readonly lean: number;
		readonly next: () => number;
	},
): void {
	if (places.length < shapes) return;
	const batches = Array.from({ length: shapes }, (_, shape) =>
		scene.createInstances(
			geometry.fromArrays(
				mossy(brokenStone(seed + shape), seed + shape + 1, cover, {
					stone: BROKEN_TONE,
					moss: TEXTURED_MOSS,
				}),
			),
			places.filter((_, k) => k % shapes === shape).length,
			{ material, castShadows: true, receiveShadows: true },
		),
	);
	const side = () => math.lerp(sides[0], sides[1], next());
	places.forEach(({ x, y, z, turn, size, tall = 0 }, k) => {
		const batch = batches[k % shapes] as InstanceBatch;
		const row = Math.floor(k / shapes);
		batch.positions.set([x, y, z], row * 3);
		// The turn about the vertical, then a lean about a level axis.
		const tip = lean * (next() - 0.5);
		const [turned, straight] = [Math.sin(turn / 2), Math.cos(turn / 2)];
		const [tipped, upright] = [Math.sin(tip), Math.cos(tip)];
		batch.rotations.set(
			[tipped * straight, upright * turned, -tipped * turned, upright * straight],
			row * 4,
		);
		batch.scales.set([size * side(), size * Math.max(side(), tall), size * side()], row * 3);
	});
	for (const batch of batches) batch.markDirty();
}

/** How far from each lip the rocks stop, in meters, so the lips stay clear for the falls. */
const LIP_CLEAR = 1.2;
/**
 * The stones that stand just behind each lip's edge and part the water: each one's place across the
 * creek, in half widths, its half width and how far its top stands over the water, in meters; and
 * how far back from the edge its middle lies, as a share of its size, so none hangs over it. Each copies the largest
 * boulder, whose foot lies `foot` of its size under the model's own middle point, so at the least a
 * third of it is sunk in the bed.
 */
const LIP_STONES = {
	stones: [
		[-0.64, 0.39, 0.12],
		[-0.2, 0.26, 0.035],
		[0.24, 0.46, 0.235],
		[0.74, 0.31, 0.125],
	],
	back: 1.15,
	foot: 0.046,
} as const;

/** A stone at a lip's edge: where it stands and how far it reaches under the ground. */
export interface LipStone {
	readonly x: number;
	readonly z: number;
	/** Its place across the water from the lip's middle, to the water's right, in meters. */
	readonly along: number;
	readonly size: number;
	/** How far its top stands over the water, in meters. */
	readonly top: number;
	/** The height of its lowest point. */
	readonly foot: number;
}

/** The stones at a lip's edge, which runs square to the way that the creek leaves. */
export function lipStones(lip: number): LipStone[] {
	const slope = streamSlope(lip);
	const away = Math.sign(lip) / Math.hypot(1, slope);
	const [ox, oz] = [away, away * slope];
	return LIP_STONES.stones.map(([across, size, top]) => {
		const along = across * streamHalf(lip);
		const back = size * LIP_STONES.back;
		return {
			x: lip - oz * along - ox * back,
			z: streamZ(lip) + ox * along - oz * back,
			along,
			size,
			top,
			foot: WATER + top - size * (MODELS.top[0] + LIP_STONES.foot),
		};
	});
}

/**
 * The rubble on the bed along the near bank's foot by each lip, which breaks the line that the bank's
 * big stones shade on it: how many stones, how far up the creek from the lip they lie, in meters,
 * where they lie across it, in half widths, and their sizes, small ones the most common.
 */
const RUBBLE = { count: 4, back: [2.4, 5.8], across: [0.5, 0.86], size: [0.12, 0.42] } as const;

/**
 * The stones that stand where the big stones of the near bank end their shade on the bed, so the
 * shade climbs over them and shows no straight edge: each one's x, its place across the creek in half
 * widths, and its size.
 */
const SHADE_BREAK = [
	[-17.32, 0.95, 0.3],
	[-17.05, 0.87, 0.44],
	[-17.42, 0.84, 0.2],
	[-16.78, 0.79, 0.27],
	[-16.98, 0.74, 0.17],
	[-16.42, 0.83, 0.36],
	[-16.62, 0.7, 0.13],
	[17.95, 0.94, 0.28],
	[17.72, 0.85, 0.42],
	[18.05, 0.83, 0.17],
	[17.36, 0.88, 0.31],
	[17.44, 0.78, 0.19],
	[17.02, 0.84, 0.38],
	[16.8, 0.75, 0.15],
] as const;

/** How far a rock's foot reaches about its middle, as a share of its size. */
export const ROCK_REACH = 1.6;
/** The stones in the current, most of them under the water. */
const IN_CURRENT = 36;
/**
 * The boulders that stand out of the creek: how many, how far from the pool, in meters, and their
 * sizes from least to most, which reach over the water; the share of its size that one takes on the
 * shallow bed by the far bank; and the shares of the half width where they
 * stand along the camera's dip, close under either bank, so it glides between them.
 */
const BOULDERS = {
	count: 20,
	pool: 1.8,
	size: [0.95, 1.4],
	shoal: 0.55,
	dip: [
		[-1.02, -0.94],
		[0.45, 0.74],
	],
} as const;
/** The stretch of the creek where the route's dip glides under the water, along its north half. */
const DIP_REACH = [2.5, 19] as const;
/**
 * The finished boulder models that the rocks in the current copy, largest first: the half width of
 * each at its own size, which sets its scale, and its height as a share of that half width.
 */
const MODELS = { half: [2.7, 1.8, 0.9], top: [1.44, 1.28, 0.96] } as const;
/**
 * The groups of cut stones along both banks, whose stones touch. The sizes of the stone that leads a
 * group, of the two beside it and of the small ones around it, in meters, and how often a stone of the
 * second size leads instead; how far apart two touching stones' middles stand, as a share of their
 * sizes' sum; the open bank between two groups, in meters; where the leading stone stands across the
 * creek, in half widths, astride the water's edge; how large the near bank's stones are beside the far
 * one's; how far a stone's middle stands over the lowest ground at its foot, as a share of its size,
 * from the most to the least, which sinks a third to a half of it; how far from its middle that ground
 * is sought, and how far the ground that its foot must reach, as shares of its size; how far under its
 * middle the foot of an unstretched stone lies, as a share of its size; how many shapes they take, by turns;
 * how far each side may be stretched; and how far one leans, in radians.
 */
const BANK = {
	sizes: { lead: [0.66, 0.96], second: [0.42, 0.66], small: [0.17, 0.32] },
	lesser: 0.4,
	touch: 0.74,
	gap: [-0.1, 0.8],
	across: [1, 1.1],
	near: 0.7,
	stands: [0.3, 0.04],
	foot: [0.6, 1.4],
	under: 0.42,
	shapes: 3,
	sides: [0.75, 1.3],
	lean: 0.45,
} as const;
/**
 * The stones around a group's leading one: each one's size, and its bearing from the lead in radians,
 * from along the bank toward the dry side.
 */
const GROUP: readonly (readonly ['second' | 'small', number])[] = [
	['second', 0.15],
	['second', Math.PI - 0.25],
	['small', -0.95],
	['small', 1.1],
	['small', Math.PI + 0.85],
];
/**
 * The row of stones that ends the raked gravel where the hill starts to rise: their sizes, in meters,
 * how far past the gravel's edge their middles stand, and the bearings between which the row runs
 * round the band's end, in radians from along the band.
 */
const GRAVEL_END = { size: [0.26, 0.62], out: 0.22, from: -1.25, to: 1.05 } as const;
/** The cut stones on the gravel's moss islands and beside the garden's large boulder: x, z and size. */
const ISLAND_STONES: readonly (readonly [number, number, number])[] = [
	[-7, 4.6, 0.62],
	[-6.5, 5.3, 0.3],
	[-11.9, 4, 0.5],
	[-3.9, 5.8, 0.6],
	[-3.2, 6.4, 0.3],
	[1.1, 4.9, 0.72],
	[1.5, 5.8, 0.36],
];
/**
 * The riffles, where rocks stand across the current and break it into foam: the x of each, how far
 * along the creek its rocks spread, how many stand in it, and the share of the creek's width they
 * span, from one side to the other (-1 to 1). Four lie on the west arm, sparse enough that its
 * wakes break up with clear water between them; and one just past each end of the pool, where its
 * water runs out into an arm shallow enough to break white, so the pool itself lies calm. The three
 * on the east arm keep to its near side, since the camera's dip runs along the far one.
 */
const RIFFLES: readonly (readonly [number, number, number, number, number])[] = [
	[-14, 1.2, 5, -0.8, 0.8],
	[-11.5, 1.8, 7, -0.8, 0.8],
	[-8.8, 1.2, 6, -0.8, 0.8],
	[-6.5, 1.4, 6, -0.8, 0.8],
	[-5.6, 0.7, 6, -0.7, 0.7],
	[1.8, 0.7, 6, -0.7, 0.7],
	[4.4, 1, 4, 0.35, 0.85],
	[7, 1.4, 6, 0.05, 0.85],
	[9.1, 1, 5, 0.05, 0.85],
	[11, 1.2, 6, 0.05, 0.85],
	[12.9, 1, 5, 0.05, 0.85],
	[14.8, 1.2, 6, 0.05, 0.85],
];

/**
 * The stones that break the bare bank between the far row's end and the east lip: each one's x, its
 * place across the creek in half widths, and its size. Some stand in the water's edge and some lie
 * sunk in the slope over it.
 */
const EAST_BANK: readonly (readonly [number, number, number])[] = [
	[19.0, -0.88, 0.34],
	[19.32, -0.84, 0.22],
	[19.62, -0.81, 0.15],
	[19.12, -1.12, 0.36],
	[19.5, -0.97, 0.18],
	[19.4, -1.32, 0.26],
	[18.95, -1.38, 0.24],
];

/** True for a point that lies inside the rim by at least `margin` meters. */
export const insideRim = (x: number, z: number, margin: number) =>
	Math.hypot(x, z) < rimRadius(bearingOf(x, z)) - margin;

/** What a stone is: a cut one on a bank or in the garden, or a rounder one in or by the current. */
export type StoneKind = 'bank' | 'broken';

/** One stone: its place, its size and its kind. */
export interface StonePlace {
	x: number;
	z: number;
	size: number;
	kind: StoneKind;
	/** The share of a full wake's length and width that the stone leaves in the current. */
	wake: number;
	/** How far its top stands over the water, in meters, for a stone on a lip's edge. */
	top?: number;
}

let rockList: readonly StonePlace[] | undefined;

/**
 * Where rocks stand, found once: runs of cut stones along each bank and on the gravel's islands; rounder
 * ones in the current and across the riffles; and at each lip, rock shoulders either
 * side of the narrowed creek, with stones in it where the water piles up white before it drops.
 * Every rock stands wholly inside the rim, but for the few that part the water on the lips' edges.
 */
export function rockPlaces(): readonly StonePlace[] {
	rockList ??= placeRocks();
	return rockList;
}

function placeRocks(): StonePlace[] {
	const next = random(3136449491);
	const bank = random(97);
	const places: StonePlace[] = [];
	const add = (x: number, across: number, size: number, kind: StoneKind, wake = 1) => {
		const z = streamZ(x) + across * streamHalf(x);
		if (insideRim(x, z, size * ROCK_REACH + 0.2)) places.push({ x, z, size, kind, wake });
	};
	const from = LIPS.west + LIP_CLEAR;
	const to = LIPS.east - LIP_CLEAR;
	const between = ([low, high]: readonly [number, number]) => math.lerp(low, high, bank());
	for (const side of [-1, 1]) {
		// The near bank's stones are lower, so the opening view sees the water over them.
		const low = side > 0 ? BANK.near : 1;
		let x = from + 1 + bank() * 0.6;
		while (x < to) {
			const lead = low * between(bank() < BANK.lesser ? BANK.sizes.second : BANK.sizes.lead);
			const across = between(BANK.across);
			add(x, side * across, lead, 'bank');
			let reach = lead;
			for (const [kind, bearing] of GROUP) {
				// A small group has a stone or two fewer, so no two groups look alike.
				if (bank() < 0.12) continue;
				const size = low * between(BANK.sizes[kind]) * (lead < 0.5 ? 0.75 : 1);
				const angle = bearing + (bank() - 0.5) * 0.7;
				const away = (lead + size) * BANK.touch;
				const at = x + Math.cos(angle) * away;
				add(at, side * (across + (Math.sin(angle) * away) / streamHalf(at)), size, 'bank');
				reach = Math.max(reach, Math.cos(angle) * away + size * BANK.touch);
			}
			x += reach + between(BANK.gap) + low * BANK.sizes.lead[0];
		}
	}
	// The stones that hold the hill's foot off the raked gravel, each touching the last.
	const end = [GRAVEL.to, gravelLine.at(GRAVEL.to)] as const;
	for (let angle: number = GRAVEL_END.from, last = 0; angle < GRAVEL_END.to; ) {
		const size = between(GRAVEL_END.size);
		const radius = gravelHalf(GRAVEL.to) + GRAVEL_END.out;
		if (last > 0) angle += ((last + size) * BANK.touch) / radius;
		const [x, z] = [end[0] + Math.cos(angle) * radius, end[1] + Math.sin(angle) * radius];
		places.push({ x, z, size, kind: 'bank', wake: 0 });
		last = size;
	}
	for (const [x, z, size] of ISLAND_STONES) places.push({ x, z, size, kind: 'bank', wake: 0 });
	for (let k = 0; k < IN_CURRENT; k++) {
		const x = from + (to - from) * next();
		// Where the camera's dip glides along the creek's north half, the stones keep to the south.
		const across =
			x > DIP_REACH[0] && x < DIP_REACH[1] ? 0.35 + 0.25 * next() : (next() * 2 - 1) * 0.5;
		add(x, across, 0.5 + 0.3 * next(), 'broken', WAKE.current);
	}
	for (let k = 0; k < BOULDERS.count; k++) {
		const x = from + 0.8 + ((to - from - 1.6) * (k + 0.2 + 0.6 * next())) / BOULDERS.count;
		const size = math.lerp(BOULDERS.size[0], BOULDERS.size[1], next());
		const dips = x > DIP_REACH[0] - 1 && x < DIP_REACH[1] + 1;
		const band = dips ? (BOULDERS.dip[k % 2] as readonly [number, number]) : ([-0.7, 0.7] as const);
		const across = math.lerp(band[0], band[1], next());
		if (Math.abs(x - POOL.x) < BOULDERS.pool) continue;
		// Close under the far bank the bed is shallow, so a smaller rock stands out of it.
		add(x, across, dips && k % 2 === 0 ? size * BOULDERS.shoal : size, 'broken', WAKE.current);
	}
	for (const [middle, spread, count, near, far] of RIFFLES)
		for (let k = 0; k < count; k++) {
			const x = middle + (next() * 2 - 1) * spread;
			const across = near + ((k + 0.5) / count) * (far - near) + (next() - 0.5) * 0.15;
			add(x, across, 0.48 + 0.34 * next(), 'broken', WAKE.riffle);
		}
	// The lips: broken shoulders either side, and stones in the narrowed creek before the edge. Each
	// stands back from the lip by its own foot's reach, so it stays wholly on the cliff, and the shoulders
	// stand outside the water, so it passes the edge at its full width.
	for (const lip of [LIPS.west, LIPS.east]) {
		const inward = -Math.sign(lip);
		const atLip = (back: number, across: number, size: number) =>
			add(lip + inward * (size * ROCK_REACH + 0.08 + back), across, size, 'broken');
		for (const side of [-1, 1]) {
			atLip(0.3 * next(), side * (1.24 + 0.1 * next()), 0.6 + 0.2 * next());
			atLip(1.0 + 0.5 * next(), side * (1.16 + 0.1 * next()), 0.45 + 0.15 * next());
		}
		for (const { x, z, size, top } of lipStones(lip))
			places.push({ x, z, size, kind: 'broken', wake: 0, top });
		for (const across of [-0.45, 0.1, 0.55])
			atLip(1.2 + 1.0 * next(), across + (next() - 0.5) * 0.15, 0.4 + 0.15 * next());
	}
	for (const [x, across, size] of EAST_BANK) add(x, across, size, 'bank');
	const strewn = random(83);
	for (const lip of [LIPS.west, LIPS.east])
		for (let k = 0; k < RUBBLE.count; k++) {
			const back = math.lerp(RUBBLE.back[0], RUBBLE.back[1], (k + strewn()) / RUBBLE.count);
			const across = math.lerp(RUBBLE.across[0], RUBBLE.across[1], strewn());
			const size = math.lerp(RUBBLE.size[0], RUBBLE.size[1], strewn() ** 1.8);
			add(lip - Math.sign(lip) * back, across, size, 'broken', 0);
		}
	for (const [x, across, size] of SHADE_BREAK) add(x, across, size, 'broken', 0);
	return places;
}

/** A loose stone on the ground: its place, its size and the turn that lays it on the slope. */
export interface LooseStone {
	readonly x: number;
	readonly z: number;
	readonly size: number;
	readonly rest: Quat;
}

/**
 * The gravel that gathers where the bed meets the rock of each lip: one of how many pebbles lies there,
 * and the meters back from the lip between which it lies, thickest in the middle.
 */
const LIP_GRAVEL = { every: 15, from: 0.4, to: 2.8 } as const;

/** The pebbles on the bed and the shore, all inside the rim. */
export function pebblePlaces(count: number): LooseStone[] {
	const bed = random(47);
	const gravel = random(48);
	const places: LooseStone[] = [];
	while (places.length < count) {
		const atLip = places.length % LIP_GRAVEL.every === 0;
		const next = atLip ? gravel : bed;
		const back = math.lerp(LIP_GRAVEL.from, LIP_GRAVEL.to, (gravel() + gravel()) / 2);
		const lip = gravel() < 0.5 ? LIPS.west + back : LIPS.east - back;
		const x = atLip ? lip : LIPS.west + 1 + (LIPS.east - LIPS.west - 2) * next();
		const side = next() * 2 - 1;
		// Off the lips most of them lie toward the banks, where the current drops them.
		const across = atLip ? side : 1.18 * Math.sign(side) * Math.abs(side) ** 0.45;
		const z = streamZ(x) + across * streamHalf(x);
		const size = 0.035 + 0.17 * next() ** 2.6;
		const turn = next() * Math.PI * 2;
		if (fromStream(x, z) > 1.25 || !insideRim(x, z, size + 0.1)) continue;
		const rest = restOn(x, z, size, turn);
		if (rest) places.push({ x, z, size, rest });
	}
	return places;
}

/**
 * The rapids. At each step in the bed the water breaks along a thin ragged line that slants across the
 * creek from stone to stone. A few long tongues run on down from it and thin into flecks, and between
 * them the water pours over smooth and dark: the x of each step; how far its line slants over the
 * creek's width and how far it wanders, in meters; the places along the line, the share of the half
 * width they span, and how rough the water must be at one to break there; a tongue's links from the
 * shortest to the longest and the meters between them; the radius of its foam from least to most and
 * the reach past it, in meters; how thick the foam is at its start and its end; and how far it closes
 * into white water at the line.
 */
const RAPIDS = {
	steps: [-16.8, -12.2, -7.8, 3.4, 6.8, 10.2, 13.4, 16.6],
	slant: [1.2, 2.8],
	wander: 0.6,
	places: 34,
	across: 0.92,
	breaks: 0.42,
	links: [3, 26],
	step: 0.2,
	radius: [0.02, 0.075],
	reach: 0.2,
	near: 1,
	far: 0.3,
	solid: 0.8,
} as const;

/** The marks of the rapids' foam: a ragged white line at each step, and the tongues below it. */
export function rapids(): Obstacle[] {
	const next = random(67);
	const marks: Obstacle[] = [];
	const lines = new Noise(71);
	for (const step of RAPIDS.steps) {
		const down = Math.sign(step - POOL.x);
		const slant = math.lerp(RAPIDS.slant[0], RAPIDS.slant[1], next()) * (next() < 0.5 ? -1 : 1);
		for (let place = 0; place < RAPIDS.places; place++) {
			const across = ((place + next()) / RAPIDS.places) * 2 - 1;
			const from = step + slant * across + RAPIDS.wander * 2 * lines.value2(step, across * 2.3);
			const breaks = 0.5 + lines.value2(step * 1.3 + 9, across * 2.4);
			if (breaks < RAPIDS.breaks) continue;
			// Most of the line breaks for a short way, and a few places send a long tongue down.
			const links = Math.round(math.lerp(RAPIDS.links[0], RAPIDS.links[1], next() ** 1.9));
			const radius = math.lerp(RAPIDS.radius[0], RAPIDS.radius[1], next());
			const drift = (next() - 0.5) * 0.03;
			for (let k = 0; k < links; k++) {
				const t = k / links;
				const x = from + down * k * RAPIDS.step;
				if (x < LIPS.west || x > LIPS.east) break;
				const side = across * RAPIDS.across + drift * k + 0.05 * lines.value2(x * 1.7, across * 5);
				marks.push({
					x,
					z: streamZ(x) + side * streamHalf(x),
					r: radius * (1 - 0.6 * t),
					reach: RAPIDS.reach,
					strength: math.lerp(RAPIDS.near, RAPIDS.far, t),
					// The water is white where it breaks, and opens into flecks down the tongue.
					solid: RAPIDS.solid * (1 - 0.65 * t),
				});
			}
		}
	}
	return marks;
}

/**
 * The thin white threads that the water draws out as it speeds up toward each edge: how many to a lip,
 * how far before the edge they start, in meters, the meters between the marks of one, the radius of its
 * foam from least to most, the reach past it, how thick it is where it starts and on the edge, how far
 * it closes into white water, and how far it strays across the creek on its way, in half widths.
 */
const RUNOUT = {
	threads: 36,
	starts: [0.5, 2.4],
	step: 0.14,
	radius: [0.012, 0.045],
	reach: 0.08,
	from: 0.3,
	to: 0.9,
	solid: 1,
	stray: 0.12,
} as const;

/** The marks of the foam's threads before each edge, which run out over it with the fall. */
export function runouts(): Obstacle[] {
	const next = random(73);
	const marks: Obstacle[] = [];
	for (const lip of [LIPS.west, LIPS.east])
		for (let thread = 0; thread < RUNOUT.threads; thread++) {
			// The threads gather in strands, with clear water between them.
			const across = 0.95 * (2 * next() - 1);
			const stray = RUNOUT.stray * (next() - 0.5);
			const length = math.lerp(RUNOUT.starts[0], RUNOUT.starts[1], next());
			const radius = math.lerp(RUNOUT.radius[0], RUNOUT.radius[1], next() ** 2);
			for (let back = length; back > 0; back -= RUNOUT.step) {
				const t = 1 - back / length;
				const x = lip - Math.sign(lip) * back;
				marks.push({
					x,
					z: streamZ(x) + (across + stray * (1 - t)) * streamHalf(x),
					r: radius,
					reach: RUNOUT.reach,
					strength: math.lerp(RUNOUT.from, RUNOUT.to, t),
					solid: RUNOUT.solid,
				});
			}
		}
	return marks;
}

/** A rock in the current or at a lip, as it stands. */
export interface CurrentRock extends StonePlace {
	/** How far its top stands over the ground, as a share of its size. */
	readonly crown: number;
	/** How far its top stands over the water, in meters, below zero for one that lies under it. */
	readonly over: number;
	/** True for a stone that is left out; it still takes its turn, so the others keep theirs. */
	readonly sunken: boolean;
}

/** The rocks in the current and at the lips, with their heights, among all the stones' places. */
export function rocksInCurrent(places: readonly StonePlace[], next: () => number): CurrentRock[] {
	return places
		.filter((place) => place.kind === 'broken')
		.map((place) => {
			const crown = ROCKS.crown[fromStream(place.x, place.z) < IN_STREAM ? 'stream' : 'bank'];
			const share = math.lerp(crown[0], crown[1], next());
			const ground = groundHeight(place.x, place.z);
			const rise = place.top === undefined ? place.size * share : WATER + place.top - ground;
			const over = ground + rise - WATER;
			const low = ROCKS.low.reaches.some(([from, to]) => place.x > from && place.x < to);
			return {
				...place,
				crown: rise / place.size,
				over,
				sunken: low && over < ROCKS.low.clear,
			};
		});
}

/** The foam that breaks round the rocks in the current and trails behind them. */
export function wakes(rocks: readonly CurrentRock[], next: () => number): Obstacle[] {
	const marks: Obstacle[] = [];
	const strand = random(59);
	const stray = new Noise(61);
	for (const { x, z, size, wake, crown, sunken } of rocks) {
		// Where a stone in the stream meets the water's plane, or lies just under it, the water
		// breaks white around it and in a trail behind it. The stones that line the banks leave the
		// calm edges clear.
		const y = groundHeight(x, z);
		const top = y + size * crown;
		const below = (WATER - y) / (size * crown);
		if (fromStream(x, z) < IN_STREAM && top > WATER - SHALLOW) {
			const r =
				Math.abs(below) < 0.9
					? size * Math.sqrt(1 - below * below)
					: size * 0.75 * (1 - Math.max(0, WATER - top) / SHALLOW);
			// The foam trails behind the stone, whichever way the current runs: a wake that starts
			// narrow at its downstream side, widens away from it and then fades, so none rings it.
			// Each wake leaves at its own slant and bends as it goes, so wakes cross and break
			// rather than run side by side; a stone in still water leaves none.
			const [vx, vz] = streamCurrent(x, z);
			const speed = Math.hypot(vx, vz);
			if (speed > WAKE.still) {
				const slant = (next() * 2 - 1) * WAKE.slant;
				const bend = (next() * 2 - 1) * WAKE.bend;
				// A slow current carries a short wake, a quick one a long wake.
				const reach = Math.min(1, speed / WAKE.full);
				const links = Math.max(
					2,
					Math.round(TRAIL.links * reach * wake * (WAKE.shortest + (1 - WAKE.shortest) * next())),
				);
				if (sunken) continue;
				// The wake's middle line, from the stone's downstream side.
				const line: { x: number; z: number; angle: number }[] = [];
				let [px, pz] = [x, z];
				let angle = Math.atan2(vz, vx) + slant;
				for (let k = 0; k <= links; k++) {
					const step = k === 0 ? r + 0.2 : TRAIL.step;
					px += Math.cos(angle) * step;
					pz += Math.sin(angle) * step;
					line.push({ x: px, z: pz, angle });
					angle += bend;
				}
				const wide = r * TRAIL.width * wake * foamArmFactor(x);
				const white = top < WATER ? STRANDS.under * (1 - (WATER - top) / SHALLOW) : 1;
				const count = Math.max(STRANDS.least, Math.round(2 * wide * STRANDS.each * white));
				const length = links * TRAIL.step;
				for (let n = 0; n < count; n++) {
					// Most strands leave from the stone's shoulders, where the water shears past it.
					const hand = strand() < 0.5 ? -1 : 1;
					const side =
						hand * (strand() < STRANDS.shoulders ? 0.55 + 0.45 * strand() : 0.55 * strand());
					const from = STRANDS.starts * strand();
					const to = math.lerp(Math.max(STRANDS.ends, from + 0.1), 1, strand() ** 1.6);
					const radius = math.lerp(STRANDS.radius[0], STRANDS.radius[1], strand());
					const lane = strand() * 100;
					for (let along = from * length; along <= to * length; along += STRANDS.step) {
						const k = Math.min(links - 1, Math.floor(along / TRAIL.step));
						const a = line[k] as { x: number; z: number; angle: number };
						const b = line[k + 1] as { x: number; z: number; angle: number };
						const t = along / TRAIL.step - k;
						const share = along / length;
						// The wake starts narrow and widens, and each strand thins toward its own end.
						const half = wide * Math.min(1, 0.4 + 0.15 * (k + t));
						const out = half * (side + STRANDS.wander * 2 * stray.value2(along * 1.3, lane));
						const left = 1 - (share - from) / (to - from);
						marks.push({
							x: math.lerp(a.x, b.x, t) - Math.sin(a.angle) * out,
							z: math.lerp(a.z, b.z, t) + Math.cos(a.angle) * out,
							r: radius * (0.4 + 0.6 * left),
							reach: STRANDS.reach,
							strength: math.lerp(TRAIL.far, TRAIL.near, left),
							solid: WAKE.solid * left,
						});
					}
				}
			}
		}
	}
	return marks;
}

/** One push that a breaking stone gives the creek's state grid. */
export interface StateFoamSource {
	readonly x: number;
	readonly z: number;
	readonly radius: number;
	readonly strength: number;
	readonly foam: number;
}

/**
 * The pushes that the stones in the current give the state grid: one for each stone that breaks
 * the surface inside the grid's box, with foam and a light ripple that the current carries downstream.
 */
export function stateFoamSources(
	rocks: readonly CurrentRock[],
	box: { readonly origin: readonly [number, number]; readonly size: readonly [number, number] },
): StateFoamSource[] {
	const [ox, oz] = box.origin;
	const [sx, sz] = box.size;
	const sources: StateFoamSource[] = [];
	for (const rock of rocks) {
		if (rock.sunken || fromStream(rock.x, rock.z) >= IN_STREAM) continue;
		const y = groundHeight(rock.x, rock.z);
		const top = y + rock.size * rock.crown;
		if (top <= WATER - SHALLOW) continue;
		if (rock.x <= ox || rock.x >= ox + sx || rock.z <= oz || rock.z >= oz + sz) continue;
		const below = (WATER - y) / (rock.size * rock.crown);
		const r =
			Math.abs(below) < 0.9
				? rock.size * Math.sqrt(1 - below * below)
				: rock.size * 0.75 * (1 - Math.max(0, WATER - top) / SHALLOW);
		const white = top < WATER ? STRANDS.under * (1 - (WATER - top) / SHALLOW) : 1;
		sources.push({
			x: rock.x,
			z: rock.z,
			radius: Math.max(r, 0.35) + 0.55,
			strength: 0.12 + 0.18 * white,
			foam: Math.min(1, 0.55 + 0.4 * white),
		});
	}
	return sources;
}

/**
 * A test of whether a stone covers a point of the ground, where nothing grows.
 *
 * @param places The rocks' places, which `rockPlaces` gives.
 */
export function stoneFootprints(places = rockPlaces()): (x: number, z: number) => boolean {
	return within(places.map(({ x, z, size }) => ({ x, z, r: size * 1.1 })));
}

/** The three boulder models that the bank row copies, largest first; the third is the bank stone. */
export type BankModels = readonly [Part, Part, Part];

/**
 * The stones and the pebbles, and a test of whether anything may stand at a point. The pebbles are
 * made in code; the rocks and the bank row copy the finished boulder models. A live page may hand the
 * models over still loading: the stones then stand once they land, in the same places, and the foam
 * that they leave is complete at once.
 */
export function createStones(
	ctx: SketchContext,
	scans: Scans,
	bankModels: BankModels | Promise<BankModels>,
	parts: Pick<CreekParts, 'brokenStones'> = partsOf(),
): {
	clear(x: number, z: number): boolean;
	/** Sets how strongly the water's ripples draw their light on the stones under it, from 0. */
	setRipples(ripples: number): void;
	fit(preset: QualityPreset): void;
	obstacles: Obstacle[];
	/** The rocks in the current and at the lips, with their heights. */
	rocks: CurrentRock[];
} {
	const { scene, geometry, materials } = ctx;
	const next = random(43);
	const places = rockPlaces();
	const rocks = rocksInCurrent(places, next);
	const obstacles = [...rapids(), ...wakes(rocks, next), ...runouts()];

	/** Stands stones as copies of the three models, each as wide as its place says. */
	const caster = boulderCaster(materials, scans);
	const standCopies = (
		models: BankModels,
		stones: readonly {
			x: number;
			z: number;
			size: number;
			model: 0 | 1 | 2;
			y: number;
			tilt: number;
			/** True for a stone that is left out; it still takes its turn, so the others keep theirs. */
			sunken?: boolean;
		}[],
		material: Material,
	): void => {
		for (const model of [0, 1, 2] as const) {
			const part = models[model];
			const mine = stones
				.filter((stone) => stone.model === model)
				.map((stone) => ({
					...stone,
					turn: quat.fromEuler(
						quat.create(),
						(next() * 2 - 1) * stone.tilt,
						next() * Math.PI * 2,
						(next() * 2 - 1) * stone.tilt,
						'YXZ',
					),
				}))
				.filter((stone) => !stone.sunken);
			if (mine.length === 0) continue;
			const batch = scene.createInstances(part.mesh, mine.length, {
				material,
				receiveShadows: true,
			});
			mine.forEach(({ x, y, z, size, turn }, row) => {
				const { position, rotation, scale } = placedTurned(
					part,
					[x, y, z],
					turn,
					size / (MODELS.half[model] as number),
				);
				batch.positions.set(position, row * 3);
				batch.rotations.set(rotation, row * 4);
				batch.scales.set(scale, row * 3);
			});
			batch.markDirty();
			castInside(scene, part.mesh, batch, mine, caster);
		}
	};
	/** Which model a stone copies, from the shares that the two larger ones take. */
	const pickModel = (mix: readonly [number, number]): 0 | 1 | 2 => {
		const pick = next();
		return pick < mix[0] ? 0 : pick < mix[1] ? 1 : 2;
	};

	// The rocks in the current and at the lips are copies of the boulders, each as wide as the stone it
	// stands for and tipped a little.
	const stone = boulderRock(materials, scans);
	/** The ripples' light on the stones, written in place, so a change of hour allocates nothing. */
	const light = { ripples: 0 };
	const standModels = (models: BankModels): void => {
		const broken = rocks.map((place) => {
			const model = place.top === undefined ? pickModel(ROCKS.mix) : 0;
			const ground = groundHeight(place.x, place.z);
			// A large rock lies deeper, so the water meets it above the hollows of its foot.
			const deeper = model === 0 ? math.clamp(place.over - ROCKS.proud, 0, ROCKS.deeper) : 0;
			const y = ground - deeper + place.size * (place.crown - (MODELS.top[model] as number));
			return { ...place, model, y, tilt: ROCKS.tilt };
		});
		standCopies(models, broken, stone);
	};
	// The banks' and the islands' stones are cut, dark and half sunk in the moss.
	const cut = bankRock(materials, scans);
	standBroken(
		{ scene, geometry },
		places
			.filter(({ kind }) => kind === 'bank' && parts.brokenStones)
			.map(({ x, z, size }) => {
				const stands = size * math.lerp(BANK.stands[0], BANK.stands[1], next());
				const y = lowGround(x, z, BANK.foot[0] * size) + stands;
				// On a steep bank or in the water a stone is taller, so its foot shows no underside.
				const tall = (y - lowGround(x, z, BANK.foot[1] * size)) / (BANK.under * size);
				return { x, y, z, size, tall, turn: next() * Math.PI * 2 };
			}),
		cut,
		{ seed: 101, cover: 0.42, next, ...BANK },
	);
	// A failed load is the caller's to report, through the same models it handed over.
	if ('then' in bankModels) void bankModels.then(standModels, () => {});
	else standModels(bankModels);

	// Pebbles on the bed and the shore: two shapes in three colors, each pair one batch.
	const tints = ['#4b453b', '#584b3a', '#3f3d38'];
	const pebbleShapes = [0, 1].map((s) => pebble(geometry, 500 + s, [1, 0.5, 0.8]));
	const capacity = Math.ceil(PEBBLES.ultra / 6);
	const pebbles = pebblePlaces(capacity * 6);
	const pebbleBatches = pebbleShapes.flatMap((mesh, shape) =>
		tints.map((tone, tint) => {
			const batch = scene.createInstances(mesh, capacity, {
				// The bare scanned rock, in warm tones, a little darkened by the water at the shore.
				material: mossyRock(materials, scans, {
					rockTile: 0.5,
					relief: 0.5,
					tone,
					growth: 0,
					wet: 0.5,
				}),
				receiveShadows: true,
				layers: UNREFLECTED_LAYER,
			});
			const first = (shape * tints.length + tint) * capacity;
			pebbles.slice(first, first + capacity).forEach(({ x, z, size, rest }, row) => {
				batch.positions.set([x, groundHeight(x, z) - size * 0.15, z], row * 3);
				batch.rotations.set(rest, row * 4);
				batch.scales.set([size, size, size], row * 3);
			});
			batch.markDirty();
			return batch;
		}),
	);

	return {
		obstacles,
		rocks,
		clear: stoneFootprints(places),
		setRipples(ripples) {
			if (ripples === light.ripples) return;
			light.ripples = ripples;
			stone.set(light);
			cut.set(light);
		},
		fit(preset) {
			for (const batch of pebbleBatches) batch.setActiveCount(Math.ceil(PEBBLES[preset] / 6));
		},
	};
}
