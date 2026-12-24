// The island's ground, drawn by the terrain add-on: meadow, dry earth, rock and sand, weighted by
// the place's height and steepness and by what stands there. The blocks near the camera split down
// to fine detail, and the far ones stay coarse, so the whole island fits one view and a close look
// stays sharp.
import { math, type QualityPreset, type SketchContext } from '@null3d/engine';
import { createTerrain, type Terrain, type TerrainLayerMaps, terrainMaps } from '@null3d/terrain';
import { Noise, random } from '../../lib/procedural';
import { footpath } from './ground';
import {
	beachShare,
	GROUND,
	golfShare,
	harbourShare,
	hypot,
	inland,
	onOutcrop,
	SEA_LEVEL,
	sandWidth,
	sandyBed,
	TOWN,
	townShare,
	VILLAGES,
	WET_SAND,
} from './island';
import { canopyAt, groundHeight, slopeAt, terraceFoot } from './plan';
import { type Plot, plotAt } from './plots';

/** The height field's samples along a side and the splat map's texels, for each preset. */
const DETAIL: Record<QualityPreset, { samples: number; splat: number; texture: number }> = {
	low: { samples: 513, splat: 512, texture: 256 },
	medium: { samples: 769, splat: 768, texture: 512 },
	high: { samples: 1025, splat: 1024, texture: 512 },
	ultra: { samples: 1025, splat: 1536, texture: 1024 },
};

const noise = new Noise(53);
const { smoothstep } = math;

/** How much rock shows on a crown's steep knob, in bands along its height, broken into patches. */
function crownRock(x: number, z: number, y: number, slope: number): number {
	const near = VILLAGES.some(([vx, vz, , r]) => hypot(x - vx, z - vz) < r * 0.7);
	if (!near) return 0;
	const strata = smoothstep(Math.sin(y * 1.6 + 2 * noise.fbm2(x * 0.05, z * 0.05, 2)), -0.1, 0.5);
	return smoothstep(slope, 0.5, 1) * (0.1 + 0.4 * strata);
}

/** The share of pale sand in the ground beside a path, whose own trodden earth lies over it. */
const PATH_SAND = 0.3;

/** How far to each side a place looks for the rise of the ground around it, in meters. */
const HOLLOW_REACH = 2.5;

/**
 * How much dark soil a hollow of the town's banks has gathered, from 0 to 1: rain washes it down to
 * where the ground bends up around a place, and it breaks up in patches elsewhere.
 */
function hollow(x: number, z: number, y: number): number {
	const inTown = 1 - smoothstep(hypot(x - TOWN.x, z - TOWN.z), TOWN.radius, TOWN.radius + 25);
	if (inTown === 0) return 0;
	const around =
		(groundHeight(x - HOLLOW_REACH, z) +
			groundHeight(x + HOLLOW_REACH, z) +
			groundHeight(x, z - HOLLOW_REACH) +
			groundHeight(x, z + HOLLOW_REACH)) /
		4;
	const patch = smoothstep(noise.fbm2(x * 0.21 + 60, z * 0.21, 3), 0, 0.3);
	return inTown * Math.min(1, smoothstep(around - y, 0.02, 0.3) * 0.8 + patch * 0.55);
}

/** The depths between which sea grass starts to grow on the sand, in meters. */
const MEADOW_FROM = 2.5;
const MEADOW_FULL = 5;
/** How much rarer the meadows are where the harbour's anchors drag. */
const HARBOUR_BARE = 0.14;

/** How much sea grass covers the sand of the sea's bed, from 0 to 1: dark meadows with torn edges. */
function seaGrass(x: number, z: number, y: number): number {
	const deep = smoothstep(SEA_LEVEL - y, MEADOW_FROM, MEADOW_FULL);
	if (deep === 0) return 0;
	const field = noise.fbm2(x * 0.028 + 131, z * 0.028 + 7, 4);
	const tufts = 0.35 * noise.fbm2(x * 0.3, z * 0.3 + 41, 2);
	return deep * smoothstep(field + tufts - HARBOUR_BARE * harbourShare(x, z), 0.09, 0.2);
}

/** How much leaf litter lies at a place, from 0 to 1: a closed wood drops it, and a loose grove does not. */
const shadeAt = (x: number, z: number): number => smoothstep(canopyAt(x, z), 0.5, 0.85);

/** How much of a steep bank by the water is rock, from 0 to 1: ledges with soil between them. */
const bankRock = (x: number, z: number): number =>
	0.35 + 0.65 * smoothstep(noise.fbm2(x * 0.16 + 31, z * 0.16, 3), -0.12, 0.16);

/** How much of the hills' stones shows between the scrub, from 0 to 1: patches with broken edges. */
function stony(x: number, z: number, d: number, slope: number): number {
	const bare = smoothstep(slope, 0.16, 0.34) * smoothstep(d, 36, 70) * (1 - townShare(x, z));
	if (bare === 0) return 0;
	const field = noise.fbm2(x * 0.037 + 17, z * 0.037 + 88, 2);
	const cover = smoothstep(field + 0.5 * noise.fbm2(x * 0.24, z * 0.24 + 6, 2), 0.02, 0.3);
	return cover === 0 ? 0 : 0.62 * bare * cover * (1 - shadeAt(x, z));
}

const plot: Plot = { green: 0, bare: 0, row: 0, use: 0 };

/** The weights of forest floor, dry ground, rock and sand at a point. */
function splat(x: number, z: number, out: number[]): void {
	const d = inland(x, z);
	const y = groundHeight(x, z);
	const slope = slopeAt(x, z);
	const beach = beachShare(x, z);
	const quay = harbourShare(x, z);
	// Under the water, the shelf's bed is pale only over the bay's and the harbour's sand. Elsewhere it is
	// dark rock, broken by darker weed in patches that read as reef.
	const under = 1 - smoothstep(y, -1.2, -0.4);
	// Each part below that a factor of nothing multiplies is left out: the bed's sand and weed on dry
	// land, the beach's width off the beach, the crags' noise off their slopes and heights, and the
	// earth's mottle wherever rock or sand covers the ground in full. The weights come out the same.
	const bed = under === 0 ? 0 : sandyBed(x, z);
	const meadow = bed === 0 ? 0 : seaGrass(x, z, y);
	const sandy = bed * (1 - meadow);
	const sand = Math.max(
		beach === 0 ? 0 : beach * (1 - smoothstep(d, sandWidth(x, z) - 2, sandWidth(x, z) + 5)),
		under * sandy,
	);
	const weed =
		under === 0
			? 0
			: under *
				Math.max(
					bed * meadow,
					(1 - bed) * smoothstep(noise.fbm2(x * 0.035 + 9, z * 0.035, 3), -0.08, 0.02),
				);
	const cragSlope = smoothstep(slope, 0.95, 1.35);
	const cragHeight = smoothstep(y, 90, 130);
	// Bare rock stands in the cliffs, on the coast and on the steepest ground.
	const rock = Math.max(
		smoothstep(slope, 1.3, 2) * (1 - smoothstep(d, 30, 70)),
		// The named outcrops show their rock.
		onOutcrop(x, z) ? 1 : 0,
		// A crown's knob shows rock in strata and patches under its tower.
		crownRock(x, z, y, slope),
		// Crags stand in patches on the hills' steepest faces.
		cragSlope === 0 || cragHeight === 0
			? 0
			: cragSlope * smoothstep(noise.fbm2(x * 0.012 + 40, z * 0.012, 3), -0.05, 0.2) * cragHeight,
		(1 - beach) * (1 - quay) * (1 - smoothstep(d, 16, 36)),
		stony(x, z, d, slope),
		// The banks between the quays fall straight to the water, and the waves keep their rock bare.
		quay * smoothstep(slope, 0.55, 0.95) * (1 - smoothstep(d, 24, 48)) * bankRock(x, z),
		under * (1 - sandy) * (1 - weed),
	);
	// The ground lies dark under trees and dry in the open, mottled at a few meters.
	const open = (1 - rock) * (1 - sand);
	let earth = 0;
	let tilled = 0;
	if (open !== 0) {
		const litter = shadeAt(x, z);
		const mottle = smoothstep(noise.fbm2(x * 0.09 + 3, z * 0.09, 3), -0.25, 0.25);
		const kept = golfShare(x, z);
		earth = (1 - litter) * (0.72 + 0.28 * mottle) * (1 - kept);
		earth *= (1 - hollow(x, z, y)) * (1 - 0.75 * terraceFoot(x, z));
		// Gentle open ground is worked land. Steep banks and the golf course's rough keep their own.
		const worked = earth * (1 - smoothstep(slope, 0.45, 0.7));
		if (worked > 0) {
			plotAt(x, z, plot);
			tilled = plot.bare * worked;
			earth *= 1 - worked * plot.green;
		}
	}
	const trodden =
		footpath(x, z) *
		PATH_SAND *
		(0.7 + 0.3 * smoothstep(noise.fbm2(x * 0.6, z * 0.6, 2), -0.2, 0.2)) *
		// Nobody walks a path up a face as steep as a stair.
		(1 - smoothstep(slope, 0.75, 1.1));
	const worn = Math.max(trodden, tilled * open);
	out[3] = Math.max(sand, worn * (1 - rock));
	out[2] = rock * (1 - out[3]);
	out[1] = open === 0 ? 0 : earth * open * (1 - worn);
	out[0] = Math.max(0, 1 - (out[1] as number) - (out[2] as number) - (out[3] as number));
}

type Color = readonly [number, number, number];

/** A flat strip that lies on the ground's map, such as a blade of grass or a fallen leaf. */
interface Strips {
	/** How many strips lie on a tile. */
	count: number;
	/** Their length and width in texels of a map of `STRIP_BASE` texels, from the least to the most. */
	length: readonly [number, number];
	width: readonly [number, number];
	/** How far a strip bends over its length, in radians. */
	bend: number;
	/** The colors at a strip's root and tip, one pair of which each strip takes. */
	colors: readonly (readonly [Color, Color])[];
	/** How far the strips gather in clumps, from 0 to 1. */
	clumped: number;
	/** The height of a strip's middle above the soil, from 0 to 1. */
	rise: number;
}

/** The map size that the strips' lengths and widths are given for. */
const STRIP_BASE = 512;

/**
 * A tiling map of soil under strips that lie one over another, with its height in alpha: dry grass,
 * or the needles and leaves under trees.
 */
function strewn(
	size: number,
	seed: number,
	soil: readonly [dark: Color, light: Color],
	strips: Strips,
): TerrainLayerMaps {
	const data = new Uint8Array(size * size * 4);
	const put = (i: number, color: Color, tone: number, height: number) => {
		for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.min(255, (color[c] as number) * tone);
		data[i * 4 + 3] = 255 * height;
	};
	const blend = (a: Color, b: Color, t: number): Color => [
		a[0] + (b[0] - a[0]) * t,
		a[1] + (b[1] - a[1]) * t,
		a[2] + (b[2] - a[2]) * t,
	];
	for (let i = 0; i < size * size; i++) {
		const u = (i % size) / size;
		const v = Math.floor(i / size) / size;
		const lie = noise.fbm2(u * 8 + seed, v * 8, 4, 8) + 0.5;
		const grit = noise.fbm2(u * 64, v * 64 + seed, 2, 64);
		put(
			i,
			blend(soil[0], soil[1], math.clamp(lie, 0, 1)),
			1 + 0.35 * grit,
			0.08 + 0.2 * math.clamp(lie, 0, 1),
		);
	}
	const next = random(seed);
	const scale = size / STRIP_BASE;
	const between = ([low, high]: readonly [number, number]) => low + (high - low) * next();
	for (let strip = 0; strip < strips.count; strip++) {
		const u = next();
		const v = next();
		const clump = math.clamp(0.5 + noise.fbm2(u * 7, v * 7 + seed, 3, 7), 0, 1);
		if (next() < strips.clumped * (1.2 - 1.6 * clump)) continue;
		const steps = Math.max(1, Math.round(between(strips.length) * scale));
		const wide = Math.max(1, between(strips.width) * scale);
		const turn = next() * Math.PI * 2;
		const bend = (next() - 0.5) * strips.bend;
		const [root, tip] = strips.colors[Math.floor(next() * strips.colors.length)] as readonly [
			Color,
			Color,
		];
		const tone = 0.8 + 0.4 * next();
		const top = 0.25 + strips.rise * (0.4 + 0.6 * clump) * (0.6 + 0.4 * next());
		let x = u * size;
		let y = v * size;
		for (let step = 0; step < steps; step++) {
			const t = step / steps;
			const angle = turn + bend * t;
			x += Math.cos(angle);
			y += Math.sin(angle);
			// A strip is widest at its middle, arches up off the soil and comes down at its tip.
			const across = Math.max(1, Math.round(wide * Math.sin((0.15 + 0.8 * t) * Math.PI)));
			const height = 0.2 + (top - 0.2) * Math.sin((0.1 + 0.8 * t) * Math.PI);
			const color = blend(root, tip, t);
			for (let side = 0; side < across; side++) {
				const column = Math.floor(x - Math.sin(angle) * (side - across / 2));
				const row = Math.floor(y + Math.cos(angle) * (side - across / 2));
				const i = (((row % size) + size) % size) * size + (((column % size) + size) % size);
				if ((data[i * 4 + 3] as number) < 255 * height) put(i, color, tone, height);
			}
		}
	}
	return { color: data, relief: 0.018 };
}

/** The leaves and needles under the trees, brown over dark earth, with a few still green. */
const litter = (size: number) =>
	strewn(
		size,
		71,
		[
			[52, 43, 32],
			[84, 70, 50],
		],
		{
			count: 7000,
			length: [7, 20],
			width: [2, 6],
			bend: 0.8,
			colors: [
				[
					[92, 70, 46],
					[128, 100, 66],
				],
				[
					[74, 58, 40],
					[104, 84, 58],
				],
				[
					[112, 92, 60],
					[150, 126, 84],
				],
				[
					[66, 72, 40],
					[92, 98, 56],
				],
			],
			clumped: 0.3,
			rise: 0.6,
		},
	);

/** Summer grass, gone to straw over pale earth, with green left at the roots of some clumps. */
const dryGrass = (size: number) =>
	strewn(
		size,
		83,
		[
			[116, 105, 80],
			[162, 149, 117],
		],
		{
			count: 13000,
			length: [14, 40],
			width: [1, 3],
			bend: 1.6,
			colors: [
				[
					[98, 100, 60],
					[168, 160, 108],
				],
				[
					[122, 112, 72],
					[190, 176, 126],
				],
				[
					[82, 88, 48],
					[142, 138, 82],
				],
				[
					[70, 82, 44],
					[112, 120, 66],
				],
			],
			clumped: 0.9,
			rise: 0.75,
		},
	);

/** The beach's sand: pale, trodden into soft dents, with coarse grains and bits of broken shell. */
function beachSand(size: number): TerrainLayerMaps {
	const data = new Uint8Array(size * size * 4);
	const next = random(97);
	for (let i = 0; i < size * size; i++) {
		const u = (i % size) / size;
		const v = Math.floor(i / size) / size;
		// Many feet leave broad dents that melt into each other, and between them the wind draws low
		// ripples, which fade in and out over the map. The grains show as color, with no depth.
		// The dents' places are bent and their sizes mixed, so they stand on no grid.
		const bend = noise.fbm2(u * 4 + 9, v * 4 + 2, 2, 4);
		const lean = noise.fbm2(u * 3 + 23, v * 3 + 31, 2, 3);
		const [du, dv] = [u + 0.16 * bend, v + 0.16 * lean];
		const dents =
			0.7 * noise.fbm2(du * 3 + 5, dv * 3, 3, 3) + 0.45 * noise.fbm2(dv * 8, du * 8 + 3, 2, 8);
		const calm = smoothstep(noise.fbm2(u * 3 + 1, v * 3 + 7, 2, 3), -0.1, 0.25);
		const ripple = Math.sin((v * 44 + bend * 4.4) * Math.PI * 2) * calm;
		const fine = noise.fbm2(u * 120, v * 120 + 9, 2, 120);
		const height = math.clamp(0.5 + 0.75 * dents + 0.033 * ripple + 0.012 * fine, 0, 1);
		const grain = 0.93 + 0.14 * next() + 0.1 * fine;
		// Damp shows darker in the dents, and one grain in some hundreds is shell or dark stone.
		const dry = smoothstep(height, 0.15, 0.7);
		const speck = next();
		const tone = speck < 0.0022 ? 1.18 : speck > 0.9965 ? 0.55 : grain;
		data[i * 4] = Math.min(255, (207 + 9 * dry) * tone);
		data[i * 4 + 1] = Math.min(255, (189 + 10 * dry) * tone);
		data[i * 4 + 2] = Math.min(255, (159 + 11 * dry) * tone);
		data[i * 4 + 3] = 255 * height;
	}
	return { color: data, relief: 0.032 };
}

/**
 * The screen error, in pixels, that a block's cell may show at each preset. A coarse block's grid spans
 * a road's cut and lifts ground through the road by about a quarter of its cell, so this keeps that
 * lift to a few pixels wherever such a block draws.
 */
export const GROUND_ERROR: Record<QualityPreset, number> = {
	low: 16,
	medium: 12,
	high: 10,
	ultra: 8,
};

/**
 * Makes the island's ground for the preset: leaf litter under the trees, dry grass in the open,
 * limestone and sand, each with a full material. The maps last as long as the page, as the ground does.
 */
export function createLand(ctx: SketchContext): Terrain {
	const detail = DETAIL[ctx.quality.preset];
	const size = detail.texture;
	return createTerrain(ctx, {
		size: GROUND,
		height: groundHeight,
		resolution: detail.samples,
		maps: terrainMaps(ctx.textures, {
			size,
			seed: 5,
			layers: [litter(size), dryGrass(size), 'rock', beachSand(size)],
		}),
		layers: [
			{ tile: 3, farTile: 22, contrast: 0.6 },
			{ tile: 3.5, farTile: 26, contrast: 0.6 },
			{ tile: 8, farTile: 64, contrast: 0.6, porosity: 0.6 },
			{ tile: 5.6, farTile: 34, contrast: 0.6, variation: 0.8, porosity: 1 },
		],
		splat,
		splatResolution: detail.splat,
		maxLevel: 5,
		error: GROUND_ERROR[ctx.quality.preset],
		// The blocks' own normals light the ground: a map of them bands on the gentlest slopes.
		bakedNormals: false,
		steepFaces: true,
		variation: true,
		// The waves soak the sand and the foot of the rocks a little above the still water, and over that
		// the ground dries within a few steps. It stays rough: under the sea a wet shine would mirror the
		// moon a second time, from the bed. The beach's own wet film carries the shine at the waterline.
		wetness: { height: SEA_LEVEL + WET_SAND * 0.32, band: WET_SAND * 0.42, roughness: 0.95 },
	});
}
