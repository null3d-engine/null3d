// The island's ground, drawn by the terrain add-on: meadow, dry earth, rock and sand, weighted by
// the place's height and steepness and by what stands there. The blocks near the camera split down
// to fine detail, and the far ones stay coarse, so the whole island fits one view and a close look
// stays sharp.
import { math, type QualityPreset, type SketchContext } from '@null3d/engine';
import { createTerrain, type Terrain, type TerrainLayerMaps, terrainMaps } from '@null3d/terrain';
import { Noise, random } from '../../lib/procedural';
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
	VILLAGES,
	WET_SAND,
} from './island';
import { canopyAt, groundHeight, slopeAt } from './plan';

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
	const sandy = under === 0 ? 0 : sandyBed(x, z);
	const sand = Math.max(
		beach === 0 ? 0 : beach * (1 - smoothstep(d, sandWidth(x, z) - 2, sandWidth(x, z) + 5)),
		under * sandy,
	);
	const weed =
		under === 0
			? 0
			: under * (1 - sandy) * smoothstep(noise.fbm2(x * 0.035 + 9, z * 0.035, 3), -0.08, 0.02);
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
		under * (1 - sandy) * (1 - weed),
	);
	// The ground lies dark under trees and dry in the open, mottled at a few meters.
	const open = (1 - rock) * (1 - sand);
	let earth = 0;
	if (open !== 0) {
		const under_trees = canopyAt(x, z);
		const mottle = smoothstep(noise.fbm2(x * 0.09 + 3, z * 0.09, 3), -0.25, 0.25);
		const kept = golfShare(x, z);
		earth = Math.max(0, 1 - under_trees * 1.2) * (0.55 + 0.45 * mottle) * (1 - kept);
	}
	out[3] = sand;
	out[2] = rock * (1 - sand);
	out[1] = open === 0 ? 0 : earth * open;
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
			[118, 98, 70],
			[160, 138, 102],
		],
		{
			count: 13000,
			length: [14, 40],
			width: [1, 3],
			bend: 1.6,
			colors: [
				[
					[104, 98, 58],
					[176, 158, 104],
				],
				[
					[126, 108, 68],
					[196, 174, 120],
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
			layers: [litter(size), dryGrass(size), 'rock', 'sand'],
		}),
		layers: [
			{ tile: 3, contrast: 0.6 },
			{ tile: 3.5, contrast: 0.6 },
			{ tile: 8, farTile: 64, contrast: 0.6, porosity: 0.6 },
			{ tile: 4, contrast: 0.6, variation: 0.4, porosity: 0.35 },
		],
		splat,
		splatResolution: detail.splat,
		maxLevel: 5,
		error: GROUND_ERROR[ctx.quality.preset],
		// The blocks' own normals light the ground: a map of them bands on the gentlest slopes.
		bakedNormals: false,
		steepFaces: true,
		variation: true,
		// The waves keep the sand and the foot of the rocks wet a little above the still water.
		wetness: { height: SEA_LEVEL, band: WET_SAND * 1.6 },
	});
}
