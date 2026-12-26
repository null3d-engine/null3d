// The garden's finest cover: short sedge in tufts along the creek's banks, where the camera runs
// low, and the leaves that the maples have dropped, in loose carpets on the ground under their
// crowns, with the pines' dry needles, low grass and small stones between them. Both grasses are the
// grass add-on's, in the garden's own wind. The leaves and the needles are decals: one scatter of each, made in code,
// which each maple lays down in its own color.
import { math, type PerspectiveCamera, type Quat, type SketchContext } from '@null3d/engine';
import { createGrass, type GrassOptions, swayDistanceFor } from '@null3d/grass';
import type { Wind } from '@null3d/wind';
import { markPlant } from '../../lib/layers';
import { Noise, random, rock } from '../../lib/procedural';
import { gardenPlaces } from './garden';
import {
	GRAVEL,
	gravelLine,
	gravelPlace,
	groundHeight,
	groundSlope,
	islandDistance,
	onTop,
	restOn,
	streamHalf,
	streamZ,
} from './land';
import { type LooseStone, ROCK_REACH, rockPlaces } from './stones';
import { mossyRock, pebble, type Scans, whitened } from './surfaces';
import {
	anchorsOf,
	bare,
	type MapleColor,
	SEED,
	SIZES,
	type Spot,
	type TreeKind,
	type Valley,
} from './valley';

/** The colors of a maple that has leaves. */
export type LeafColor = Exclude<MapleColor, 'bare'>;

/**
 * The maples' leaf colors over their pale map, in linear shares, which read hue about 15, 26 and
 * 31 on the screen, the concept's red, orange and yellow maples, close together as its are.
 */
export const MAPLE_TINTS: Record<LeafColor, readonly [number, number, number]> = {
	red: [0.6, 0.095, 0.035],
	orange: [0.84, 0.205, 0.03],
	yellow: [0.88, 0.45, 0.035],
};

/**
 * The sedge: the tufts at High on each half of the creek, their color, the reach of their patches
 * from the water's edge in meters, how large a patch is, and the least of the patches' slow wave
 * that grows them.
 */
const SEDGE = {
	tufts: 2600,
	color: '#5c6f26',
	from: 0.7,
	to: 3.6,
	patch: 2.6,
	least: -0.12,
	sway: 0.01,
} as const;
/** The squares that the sedge fills, one for each half of the creek. */
const SEDGE_SQUARES = [-10, 10].map((x) => ({ x, z: streamZ(x), size: 21 }));

const patches = new Noise(SEED + 3);

/** True where sedge grows: on the banks' open ground near the water, in patches. */
export function sedgeGrows(x: number, z: number): boolean {
	const edge = Math.abs(z - streamZ(x)) - streamHalf(x);
	if (edge < SEDGE.from || edge > SEDGE.to) return false;
	// The patches thin out away from the water.
	const thin = 0.7 * math.smoothstep(edge, SEDGE.to * 0.45, SEDGE.to);
	if (patches.value2(x / SEDGE.patch, z / SEDGE.patch) < SEDGE.least + thin) return false;
	return onTop(x, z) && !bare(x, z);
}

/**
 * The low grass: the tufts at High, their color, the size of a tuft in blades, the segments of each
 * blade, the meters between two clumps, how far from a trunk, a rock or a shrub it stays thick, how
 * large its patches in the open are, and how large the gaps between its clumps are, all in meters.
 */
const LOW_GRASS = {
	tufts: 3200,
	color: '#4f6426',
	blades: 9,
	segments: 2,
	clump: 0.32,
	near: 1.5,
	patch: 3.4,
	gap: 0.55,
} as const;
/** The square that holds the whole garden. */
const GARDEN = { x: 0, z: 0, size: 56 } as const;

/**
 * Says where the low grass grows: thick about the trunks, the rocks and the shrubs, and in thin
 * patches between, on open ground.
 */
export function lowGrassGrows({ trees, plants }: Valley): (x: number, z: number) => boolean {
	const anchors = anchorsOf(trees, plants);
	return (x, z) => {
		if (!onTop(x, z) || bare(x, z)) return false;
		let close = 0;
		for (const anchor of anchors) {
			const gap = Math.hypot(x - anchor.x, z - anchor.z) - anchor.r;
			if (gap < 0) return false;
			close = Math.max(close, 1 - gap / LOW_GRASS.near);
		}
		const patch = math.smoothstep(
			patches.value2(x / LOW_GRASS.patch + 9, z / LOW_GRASS.patch),
			0.1,
			0.6,
		);
		const share = 0.85 * close * (0.4 + 0.6 * patch) + 0.2 * patch;
		return 0.5 + 0.9 * patches.value2(x / LOW_GRASS.gap, z / LOW_GRASS.gap + 31) < share;
	};
}

/** The garden's grasses, and what a frame changes on them. */
export interface Grasses {
	/** Gives the blades the wind's newest state, once the camera stands. */
	update(): void;
	/** Draws the quality preset's share. */
	fit(): void;
}

/**
 * How far from the camera the grass casts shadows, in meters: about the garden's near half in a view
 * among the trees. A view of the whole island draws them a few pixels long, under the crowns' shade.
 */
const GRASS_SHADE = 24;

/** Grows the sedge on the creek's banks and the low grass in the garden. */
export async function createGrasses(
	ctx: SketchContext,
	valley: Valley,
	wind: Wind,
	camera: PerspectiveCamera,
): Promise<Grasses> {
	const swayDistance = () => swayDistanceFor(ctx.quality.preset);
	const grow = (
		bed: Pick<GrassOptions, 'area' | 'count' | 'seed' | 'color' | 'mask'> & Partial<GrassOptions>,
	) =>
		createGrass(ctx, {
			height: groundHeight,
			// A sedge's blade keeps its width over most of its length, then tapers to a point.
			blade: { widthAt: (t) => 0.011 * Math.sqrt(1 - t ** 3), fold: 20 },
			wind: wind.field,
			sway: SEDGE.sway,
			swayDistance: swayDistance(),
			shadowDistance: GRASS_SHADE,
			camera,
			// A device that draws directly takes no draw whose count the GPU writes once its first frame
			// has drawn, and a live page grows the grass later than that. The page places the tufts itself
			// there.
			compute: !ctx.engine.capabilities.directDraws,
			...bed,
		});
	const beds = await Promise.all([
		...SEDGE_SQUARES.map((area, k) =>
			grow({
				area,
				count: SEDGE.tufts,
				seed: 61 + k,
				blades: 11,
				mask: sedgeGrows,
				color: SEDGE.color,
			}),
		),
		grow({
			area: GARDEN,
			count: LOW_GRASS.tufts,
			seed: SEED + 29,
			blades: LOW_GRASS.blades,
			segments: LOW_GRASS.segments,
			clump: LOW_GRASS.clump,
			mask: lowGrassGrows(valley),
			color: LOW_GRASS.color,
		}),
	]);
	return {
		update() {
			for (const bed of beds) bed.setWindLayer(wind.field);
		},
		fit() {
			for (const bed of beds) {
				bed.fit(ctx.quality.preset);
				bed.setSwayDistance(swayDistance());
			}
		},
	};
}

/**
 * The fallen leaves: the side of one scatter in meters, how deep its box reaches through the
 * ground, flat enough that the plants over it stay clean, the crown's ground that each scatter serves in square meters, how far past the
 * crown leaves blow as a share of its reach, the steepest ground that holds them, in meters of
 * height per meter, and the texels and leaves of the scatter's image.
 */
const LITTER = {
	size: 2.6,
	depth: 0.45,
	area: 7.5,
	blown: 1.45,
	steepest: 0.6,
	texels: 512,
	leaves: 420,
} as const;
/** The brown that a fallen leaf dries to, in linear shares, and how far the fallen leaves have turned. */
const DRIED = { tint: [0.15, 0.082, 0.042], share: 0.66 } as const;

/** One scatter of leaves: its middle, its turn about up, its size and its maple's color. */
export interface Scatter {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly turn: number;
	/** The ground's slope across the scatter, in meters of height per meter along x and z. */
	readonly slope: readonly [number, number];
	readonly size: number;
	readonly color: LeafColor;
	/** How much brighter or darker its leaves are than its maple's. */
	readonly shade: number;
}

/**
 * Places the scatters under the maples that have leaves: denser near the trunk, and none in the
 * creek or past the rim.
 */
export function leafFall(trees: readonly Spot<TreeKind>[]): Scatter[] {
	const next = random(SEED + 11);
	const fallen: Scatter[] = [];
	for (const { kind, x, z, size, color } of trees) {
		if (kind !== 'maple' || !color || color === 'bare') continue;
		scatterUnder(x, z, SIZES.maple.reach * size, next, (scatter) =>
			fallen.push({ ...scatter, color }),
		);
	}
	return fallen;
}

/** Places the scatters of brown needles under the pines, as thick near the trunk as leaves are. */
export function needleFall(trees: readonly Spot<TreeKind>[]): Omit<Scatter, 'color'>[] {
	const next = random(SEED + 17);
	const fallen: Omit<Scatter, 'color'>[] = [];
	for (const { kind, x, z, size } of trees)
		if (kind !== 'maple')
			scatterUnder(x, z, SIZES[kind].reach * size, next, (scatter) => fallen.push(scatter));
	return fallen;
}

/** How many more times a tree's scatter at the trunk falls before the tree goes without. */
const FALLS_AGAIN = 12;

/**
 * Lays scatters on the ground under a crown that reaches `reach` meters from its trunk, and hands
 * each to `lay`: denser near the trunk, and none in the creek or past the rim. The scatter at a trunk
 * on a steep bank lies level, so its leaves stay on the level ground beside the bank.
 */
function scatterUnder(
	x: number,
	z: number,
	reach: number,
	next: () => number,
	lay: (scatter: Omit<Scatter, 'color'>) => void,
): void {
	const count = Math.max(2, Math.round((Math.PI * reach * reach) / LITTER.area));
	// The first scatter lies at the trunk, so no tree stands on clean ground: where water or air takes
	// it, it falls again.
	let landed = false;
	for (let k = 0; k < count || (!landed && k < count + FALLS_AGAIN); k++) {
		const turn = next() * Math.PI * 2;
		const away = LITTER.blown * reach * (landed ? 1 : 0.12) * next() ** 0.65;
		const side = LITTER.size * (0.75 + 0.5 * next());
		const [px, pz] = [x + Math.cos(turn) * away, z + Math.sin(turn) * away];
		const spin = next() * Math.PI * 2;
		const shade = 0.55 + 0.4 * next();
		const half = side / 2;
		if (Math.abs(pz - streamZ(px)) < streamHalf(px) + half * 0.7) continue;
		if (!onTop(px * (1 + half / 26), pz * (1 + half / 26))) continue;
		// The slope over the scatter's own middle half, so a bump in the ground does not tip it.
		const step = half / 2;
		const [sx, sz] = groundSlope(px, pz, step);
		const steep = Math.hypot(sx, sz) / LITTER.steepest;
		if (landed && steep > 1) continue;
		const slope = steep > 1 ? ([0, 0] as const) : ([sx, sz] as const);
		landed = true;
		const y = groundHeight(px, pz);
		lay({ x: px, y, z: pz, turn: spin, slope, size: side, shade });
	}
}

/** The angles of a maple leaf's lobes from its tip, in radians, with each one's length. */
const LOBES = [
	[0, 1],
	[0.82, 0.88],
	[-0.82, 0.88],
	[1.62, 0.62],
	[-1.62, 0.62],
	[2.4, 0.34],
	[-2.4, 0.34],
] as const;

/** How far a maple leaf reaches at an angle from its tip, as a share of its length. */
function leafReach(angle: number): number {
	let reach = 0.36;
	for (const [at, length] of LOBES) {
		const off = Math.abs(Math.atan2(Math.sin(angle - at), Math.cos(angle - at)));
		reach = Math.max(reach, length * (1 - (off / 0.5) ** 1.4));
	}
	return reach;
}

/**
 * The scatter's image: small leaves at every turn, thick in the middle and none at the edge, so no
 * box shows. The color is pale, each leaf a little different and some of them browned, and the
 * maple's own color goes over it.
 */
export function scatterTexels(): Uint8Array {
	const n = LITTER.texels;
	const data = new Uint8Array(n * n * 4);
	// The clear texels keep the leaves' mean color, so a leaf's edge takes no dark line.
	for (let k = 0; k < n * n; k++) data.set([190, 180, 168, 0], k * 4);
	const next = random(SEED + 12);
	const texels = n / LITTER.size;
	for (let leaf = 0; leaf < LITTER.leaves; leaf++) {
		const length = (0.04 + 0.03 * next()) * texels;
		const away = (n / 2 - length - 1) * next() ** 0.6;
		const turn = next() * Math.PI * 2;
		const [cx, cy] = [n / 2 + Math.cos(turn) * away, n / 2 + Math.sin(turn) * away];
		const tip = next() * Math.PI * 2;
		// A leaf that lies tilted shows narrower.
		const narrow = 0.55 + 0.45 * next();
		const tone = 0.62 + 0.38 * next();
		const brown = next() < 0.25 ? 0.75 : 1;
		const box = Math.ceil(length);
		for (let j = -box; j <= box; j++)
			for (let i = -box; i <= box; i++) {
				const px = Math.floor(cx + i);
				const py = Math.floor(cy + j);
				if (px < 0 || py < 0 || px >= n || py >= n) continue;
				const along = i * Math.cos(tip) + j * Math.sin(tip);
				const across = (j * Math.cos(tip) - i * Math.sin(tip)) / narrow;
				const angle = Math.atan2(across, along);
				const reach = leafReach(angle) * length;
				const cover = Math.min(1, Math.max(0, reach - Math.hypot(along, across) + 0.5));
				const k = (py * n + px) * 4;
				if (cover * 255 <= (data[k + 3] as number)) continue;
				// The veins run pale from the leaf's foot out along the lobes.
				const vein = Math.min(...LOBES.map(([at]) => Math.abs(angle - at))) < 0.05 ? 1.12 : 1;
				const light = 235 * tone * vein;
				data[k] = Math.min(255, light * brown);
				data[k + 1] = Math.min(255, light * 0.97);
				data[k + 2] = Math.min(255, light * 0.92);
				data[k + 3] = cover * 255;
			}
	}
	return data;
}

/**
 * The needles in one scatter's image, their length in meters, and how much of a texel one covers, of
 * 255: a needle is thinner than a texel.
 */
const NEEDLES = { count: 3100, length: [0.05, 0.1], cover: 120 } as const;
/** The dry needles' color over their pale image, in linear shares. */
const NEEDLE_TINT = [0.2, 0.112, 0.056] as const;

/** The image of one scatter of dry needles: thin strokes at every turn, thick in the middle. */
export function needleTexels(): Uint8Array {
	const n = LITTER.texels;
	const data = new Uint8Array(n * n * 4);
	for (let k = 0; k < n * n; k++) data.set([190, 180, 168, 0], k * 4);
	const next = random(SEED + 18);
	for (let needle = 0; needle < NEEDLES.count; needle++) {
		const length =
			((NEEDLES.length[0] + (NEEDLES.length[1] - NEEDLES.length[0]) * next()) * n) / LITTER.size;
		const away = (n / 2 - length - 1) * next() ** 0.6;
		const turn = next() * Math.PI * 2;
		const tip = next() * Math.PI * 2;
		const bow = (next() - 0.5) * 0.5;
		const light = 235 * (0.5 + 0.5 * next());
		let [px, py] = [n / 2 + Math.cos(turn) * away, n / 2 + Math.sin(turn) * away];
		for (let step = 0; step < length; step++) {
			const angle = tip + bow * (step / length);
			px += Math.cos(angle);
			py += Math.sin(angle);
			const k = (Math.floor(py) * n + Math.floor(px)) * 4;
			if (k < 0 || k >= data.length) continue;
			data.set([light, light * 0.95, light * 0.88, NEEDLES.cover], k);
		}
	}
	return data;
}

/** Lays scatters on the ground in one draw: decals of `image`, each in the color `colorOf` gives. */
function layScatters<T extends Omit<Scatter, 'color'>>(
	{ geometry, materials, scene, textures }: SketchContext,
	fallen: readonly T[],
	image: Uint8Array,
	colorOf: (scatter: T) => readonly [number, number, number],
): void {
	if (fallen.length === 0) return;
	const batch = scene.createInstances(geometry.box(), fallen.length, {
		material: materials.decal({
			map: textures.fromData({
				width: LITTER.texels,
				height: LITTER.texels,
				data: image,
				colorSpace: 'srgb',
				mipmaps: true,
				anisotropy: 8,
			}),
			roughness: 0.8,
			specularIntensity: 0.4,
			// They lie on what faces up, and end before a steep side would pull them long.
			angleFade: [0.45, 0.75],
		}),
		colors: true,
	});
	fallen.forEach((scatter, row) => {
		const { x, y, z, turn, slope, size, shade } = scatter;
		batch.positions.set([x, y, z], row * 3);
		batch.rotations.set(laidOn(slope, turn), row * 4);
		batch.scales.set([size, size, LITTER.depth], row * 3);
		batch.colors?.set([...colorOf(scatter).map((share) => share * shade), 1], row * 4);
	});
	markPlant(batch).markDirty();
}

/** Lays the fallen leaves on the ground under the maples. */
export function createLeafFall(ctx: SketchContext, trees: Valley['trees']): void {
	layScatters(ctx, leafFall(trees), scatterTexels(), ({ color }) => {
		const [r, g, b] = MAPLE_TINTS[color];
		const { tint, share } = DRIED;
		return [
			math.lerp(r, tint[0], share),
			math.lerp(g, tint[1], share),
			math.lerp(b, tint[2], share),
		];
	});
}

/** Lays the dry needles on the ground under the pines. */
export function createNeedleFall(ctx: SketchContext, trees: Valley['trees']): void {
	layScatters(ctx, needleFall(trees), needleTexels(), () => NEEDLE_TINT);
}

/**
 * The small stones on the open ground: how many groups lie there, the most stones in a group, how
 * far a group spreads and how large a stone is, in meters, from the least to the most.
 */
const GROUND_STONES = { groups: 150, most: 12, spread: 0.9, size: [0.025, 0.19] } as const;
/** The stones' tones. */
const STONE_TONES = ['#7c766a', '#5f5a50'] as const;

/** Places the small stones, in loose groups about a larger one each, where plants could grow. */
export function groundStones(): LooseStone[] {
	const next = random(SEED + 23);
	const stones: LooseStone[] = [];
	const [least, most] = GROUND_STONES.size;
	const rocks = rockPlaces();
	for (let group = 0; group < GROUND_STONES.groups; group++) {
		let [gx, gz] = [(next() - 0.5) * 52, (next() - 0.5) * 52];
		// Every second group lies at the foot of a rock, as its own rubble.
		const rock = rocks[Math.floor(next() * rocks.length)];
		if (rock && group % 2 === 0) {
			const [side, away] = [next() * Math.PI * 2, rock.size * ROCK_REACH + 0.35 * next()];
			[gx, gz] = [rock.x + Math.cos(side) * away, rock.z + Math.sin(side) * away];
		}
		const count = 3 + Math.floor(next() * (GROUND_STONES.most - 2));
		for (let k = 0; k < count; k++) {
			const turn = next() * Math.PI * 2;
			const away = k === 0 ? 0 : GROUND_STONES.spread * next();
			const [x, z] = [gx + Math.cos(turn) * away, gz + Math.sin(turn) * away];
			const size = least + (most - least) * next() ** (k === 0 ? 0.6 : 3);
			const rest = restOn(x, z, size, turn);
			if (rest && onTop(x, z) && !bare(x, z)) stones.push({ x, z, size, rest });
		}
	}
	return stones;
}

/**
 * The gravel that has rolled out of the raked garden: how many stones, their sizes and how far past
 * the garden's edge half of them lie, in meters; how many more lie against each boulder in it; and
 * their tones: two of the raked gravel's own, and
 * one of the ground's.
 */
const STRAYS = {
	count: 1800,
	size: [0.008, 0.028],
	out: 0.09,
	against: 34,
	tones: ['#b8ab92', '#9a8d77', '#5f5444'],
} as const;

/**
 * Places the stray gravel in a loose, thinning fringe outside the raked garden's edge, and against
 * the feet of the boulders that stand in it.
 */
export function strayGravel(): LooseStone[] {
	const next = random(SEED + 31);
	const stones: LooseStone[] = [];
	const [least, most] = STRAYS.size;
	for (let tries = 0; stones.length < STRAYS.count && tries < STRAYS.count * 200; tries++) {
		const x = GRAVEL.from - 3 + (GRAVEL.to - GRAVEL.from + 6) * next();
		const z = gravelLine.at(x) + (next() - 0.5) * 8;
		// How far the point lies outside the raked gravel: past the band's edge or inside an island.
		const out = Math.max(gravelPlace(x, z).edge, -islandDistance(x, z));
		if (out < -0.02 || next() > 0.5 ** (out / STRAYS.out)) continue;
		const size = least + (most - least) * next() ** 2;
		const rest = restOn(x, z, size, next() * Math.PI * 2);
		if (rest) stones.push({ x, z, size, rest });
	}
	const { rocks, ring } = gardenPlaces();
	for (const rock of [...rocks, ...ring]) {
		if (gravelPlace(rock.x, rock.z).edge > rock.reach) continue;
		for (let k = 0; k < STRAYS.against; k++) {
			// The foot is uneven, so some of the stones lie under it, where none shows.
			const [side, away] = [next() * Math.PI * 2, rock.reach * (0.7 + 0.4 * next())];
			const [x, z] = [rock.x + Math.cos(side) * away, rock.z + Math.sin(side) * away];
			const size = least + (most - least) * next();
			const rest = restOn(x, z, size, next() * Math.PI * 2);
			if (rest) stones.push({ x, z, size, rest });
		}
	}
	return stones;
}

/** Lays the small stones and the stray gravel on the ground, each sunk a little into it. */
export function createGroundStones(
	{ scene, geometry, materials }: SketchContext,
	scans: Scans,
): void {
	const kinds = [
		{ stones: groundStones(), tones: STONE_TONES, detail: 1, foot: 0.05 },
		{ stones: strayGravel(), tones: STRAYS.tones, detail: 0, foot: 0 },
	].flatMap(({ stones, tones, detail, foot }) =>
		tones.map((tone, k) => ({
			tone,
			detail,
			foot,
			mine: stones.filter((_, stone) => stone % tones.length === k),
		})),
	);
	kinds.forEach(({ tone, detail, foot, mine }, shape) => {
		const mesh =
			detail === 0
				? geometry.fromArrays(whitened(rock(610 + shape, detail, [1, 0.6, 0.78])))
				: pebble(geometry, 610 + shape, [1, 0.6, 0.78]);
		const batch = scene.createInstances(mesh, mine.length, {
			material: mossyRock(materials, scans, { rockTile: 0.6, tone, ledges: 0.5, foot }),
			receiveShadows: true,
		});
		mine.forEach(({ x, z, size, rest }, row) => {
			batch.positions.set([x, groundHeight(x, z), z], row * 3);
			batch.rotations.set(rest, row * 4);
			batch.scales.set([size, size, size], row * 3);
		});
		markPlant(batch).markDirty();
	});
}

/**
 * The turn that points a box's +z axis out of ground of that `slope`, so it lays its picture on the
 * ground and stretches none of it down a bank, spun by `turn`.
 */
export function laidOn([x, z]: readonly [number, number], turn: number): Quat {
	// Up first, then the shortest turn from up to the ground's normal.
	const [c, s] = [Math.SQRT1_2 * Math.cos(turn / 2), Math.SQRT1_2 * Math.sin(turn / 2)];
	const steep = Math.hypot(1, x, z);
	const size = Math.sqrt(2 * steep * (steep + 1));
	const [tx, tz, tw] = [-z / size, x / size, (steep + 1) / size];
	return [
		-tw * c + tx * c - tz * s,
		tw * s - tx * s - tz * c,
		tw * s + tx * s + tz * c,
		tw * c + tx * c - tz * s,
	];
}
