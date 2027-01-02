// The garden's trees and ground cover, standing where `valley.ts` places them: the Blender models of
// the pines, the maples and the garden's ground plants, each kind one instance batch per part and
// each copy picking its own level of detail, and the ferns and sedges that `fronds.ts` builds. Each maple's leaves take
// its color, red, orange or yellow, over their pale map, and a bare maple stands as its wood alone;
// each fern and sedge takes a tint of its own. They sway in the scene's one wind field through the
// shared wind material, which reads each vertex's bend weight from the models' second texture
// coordinates and draws the file's own textures.
import {
	type InstanceBatch,
	type LoadGltfOptions,
	type Material,
	type QuatLike,
	quat,
	type SketchContext,
	type Texture,
} from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import {
	type Part,
	partsOf,
	placedTurned,
	type SwayLook,
	swayingPart,
} from '../../lib/blender-models';
import { markPlant, PLANT_LAYER } from '../../lib/layers';
import { random, rock } from '../../lib/procedural';
import { sampleUrl } from '../../lib/samples';
import { createSway } from '../../lib/sway';
import {
	createGroundStones,
	createLeafFall,
	createNeedleFall,
	type LeafColor,
	MAPLE_TINTS,
} from './cover';
import { coniferMap, leafMaps } from './foliage';
import {
	autumnShrub,
	azalea,
	clippedShrub,
	fern,
	hanger,
	LEAFY_ERRORS,
	LEAFY_SHAPES,
	type LeafyLevel,
	LOW_SHRUB_ERRORS,
	SHRUB_ERRORS,
	sedge,
	shrub,
} from './fronds';
import { LEAF_LAYER } from './land';
import { type CreekParts, partsOf as creekParts, tierPlants } from './parts';
import { mossyRock, type Scans } from './surfaces';
import {
	LOW_FORMS,
	MOUND_ERRORS,
	type PlantKind,
	SIZES,
	type Spot,
	type TreeKind,
	type Valley,
} from './valley';

/**
 * How far each part's freest tips move in a wind of one meter a second, in meters, how stiff it is
 * near its root, how far its leaves flutter, and how fast it swings back after a long gust, in
 * hertz. The bend grows with each copy's size, so a wide maple leans farther than a narrow one. A
 * tree bends as a cantilever, and its wood and its leaf or needle cards share the bend and the
 * swing so the cards stay on their twigs through a gust. The stiffness is the cantilever's own
 * curve, which keeps the trunk firm and lets the crown ride the wind. The cards only ripple about
 * that lean, a maple's leaves more than a pine's needles, so a gust reads as a lean rather than a
 * shake. The ground cover bends from its foot and springs back fast.
 */
const SWAY = {
	wood: { sway: 0.05, stiffness: 1.7, rustle: 0, roughness: 1, spring: 0.4, perSize: true },
	needles: {
		sway: 0.05,
		stiffness: 1.7,
		rustle: 0.0025,
		roughness: 0.7,
		thicken: 0.6,
		spring: 0.4,
		perSize: true,
	},
	leaves: {
		sway: 0.05,
		stiffness: 1.7,
		rustle: 0.004,
		roughness: 0.7,
		spring: 0.4,
		perSize: true,
	},
	plant: {
		sway: 0.018,
		stiffness: 1.4,
		rustle: 0.0015,
		roughness: 0.7,
		spring: 1.1,
		perSize: true,
	},
	shrubNeedles: {
		sway: 0.018,
		stiffness: 1.4,
		rustle: 0.0015,
		roughness: 1,
		spring: 1.1,
		perSize: true,
		thicken: 0.6,
	},
} as const;

/**
 * The light that each plant's leaves let through, so a crown between the camera and the sun glows in
 * its own color rather than standing black: the share that passes, and the linear color that each
 * plant's own tint takes on the way, white where the tint alone colors it.
 */
const GLOW = {
	needles: { share: 0.2, color: [0.161, 0.273, 0.06] },
	red: { share: 0.36, color: [0.667, 0.579, 0.714] },
	orange: { share: 0.38, color: [0.565, 0.634, 0.5] },
	yellow: { share: 0.45, color: [0.54, 0.6, 0.714] },
	plant: { share: 0.32, color: [0.292, 0.373, 0.062] },
	shrub: { share: 0.22, color: [1, 1, 1] },
	// The rock stands behind these, so less light reaches the back of their leaves.
	hanger: { share: 0.12, color: [1, 1, 1] },
	azalea: { share: 0.16, color: [1, 1, 1] },
	mound: { share: 0.26, color: [1, 1, 1] },
} as const;

/** The share of their strength at which the plants' files store their vertex colors. */
const COLOR_SHARE = 0.5;

/** The pines' needles over their own map, in linear shares: a deep green, darker than the map's. */
const PINE_TINT = [0.62, 0.66, 0.5] as const;

/** How a plant stands: turned by its yaw, then leaned out over the cliff where it hangs over the rim. */
export function standing({ x, z, yaw, lean }: Spot): QuatLike {
	const turn = quat.fromEuler(quat.create(), 0, yaw, 0);
	if (!lean) return turn;
	const reach = Math.hypot(x, z) || 1;
	// The top moves outward when the turn's axis lies across the way out.
	const half = lean / 2;
	const out: QuatLike = [
		(z / reach) * Math.sin(half),
		0,
		(-x / reach) * Math.sin(half),
		Math.cos(half),
	];
	return quat.multiply(quat.create(), out, turn);
}

/**
 * How the plants change their level of detail: at once, since a level strays by about a pixel
 * where it takes over. A shared band would leave a plant dotted for as long as the camera rests in it.
 */
const SWITCH = { fade: false } as const;

/** The kind of plant that hangs on the cliff's wall. */
export type WallKind = 'hanger';

/** Where the garden's trees and plants stand, with those that hang on the wall under its rim. */
export interface Planted extends Valley {
	readonly wall: readonly Spot<WallKind>[];
}

/** The kinds of ground plant that are built in code. */
type LeafyKind =
	| 'fern'
	| 'sedge'
	| 'low-shrub'
	| 'clipped-shrub'
	| 'azalea'
	| 'autumn-clump'
	| WallKind;

/**
 * The tints over the ferns' and the sedges' own colors, one to a copy, in linear shares: as built,
 * olive, deep green, and two on the turn toward autumn, so a bed of them varies.
 */
const GROUND_TINTS: readonly (readonly [number, number, number])[] = [
	[1, 1, 1],
	[1.15, 1.05, 0.8],
	[0.72, 0.82, 0.85],
	[1.5, 1.08, 0.7],
	[0.9, 1, 0.8],
];

/** The low shrubs' autumn colors, in linear shares: gold, rust, crimson, olive and deep green. */
const SHRUB_TINTS: readonly (readonly [number, number, number])[] = [
	[0.34, 0.2, 0.03],
	[0.3, 0.12, 0.025],
	[0.24, 0.04, 0.03],
	[0.17, 0.15, 0.03],
	[0.08, 0.11, 0.02],
	[0.36, 0.17, 0.025],
];

/** The colors of the plants that hang on the wall, in linear shares: moss greens, an olive and a gold. */
const HANGER_TINTS: readonly (readonly [number, number, number])[] = [
	[0.085, 0.13, 0.026],
	[0.12, 0.14, 0.026],
	[0.06, 0.1, 0.03],
	[0.19, 0.15, 0.028],
	[0.1, 0.135, 0.032],
	[0.24, 0.15, 0.026],
];

/** The clipped shrubs' colors, in linear shares: dark greens, an olive and two on the turn to rust. */
const CLIPPED_TINTS: readonly (readonly [number, number, number])[] = [
	[0.105, 0.155, 0.026],
	[0.15, 0.17, 0.026],
	[0.075, 0.125, 0.03],
	[0.18, 0.15, 0.028],
	[0.092, 0.138, 0.04],
	[0.2, 0.125, 0.03],
];
/** The azaleas' autumn colors, in linear shares: a wine red to two of rust and ochre. */
const AZALEA_TINTS: readonly (readonly [number, number, number])[] = [
	[0.16, 0.032, 0.026],
	[0.22, 0.082, 0.022],
	[0.26, 0.15, 0.03],
	[0.19, 0.04, 0.026],
	[0.25, 0.105, 0.024],
	[0.2, 0.115, 0.028],
];

/** The autumn mounds' colors, in linear shares: a wine red to two of rust, gold and olive. */
const MOUND_TINTS: readonly (readonly [number, number, number])[] = [
	[0.2, 0.036, 0.028],
	[0.42, 0.12, 0.02],
	[0.42, 0.26, 0.032],
	[0.27, 0.05, 0.025],
	[0.44, 0.17, 0.022],
	[0.24, 0.19, 0.03],
];
/** The kinds of color that both autumn lists run through by turns: wine red, rust and ochre. */
const AUTUMN_KINDS = 3;

/**
 * The kind of autumn color that each spot takes: the one whose nearest plant before it stands farthest
 * off, so neighbors differ and each group holds them all.
 */
export function spreadColors(
	spots: readonly { readonly x: number; readonly z: number }[],
): number[] {
	const kinds: number[] = [];
	const nearest = new Float64Array(AUTUMN_KINDS);
	for (const [k, { x, z }] of spots.entries()) {
		nearest.fill(Number.POSITIVE_INFINITY);
		for (let other = 0; other < k; other++) {
			const at = spots[other] as { x: number; z: number };
			const kind = kinds[other] as number;
			nearest[kind] = Math.min(nearest[kind] as number, (at.x - x) ** 2 + (at.z - z) ** 2);
		}
		kinds.push(nearest.indexOf(Math.max(...nearest)));
	}
	return kinds;
}

/** The tints of each kind of leafy plant. */
const LEAFY_TINTS = {
	fern: GROUND_TINTS,
	sedge: GROUND_TINTS,
	'low-shrub': SHRUB_TINTS,
	hanger: HANGER_TINTS,
	'clipped-shrub': CLIPPED_TINTS,
	azalea: AZALEA_TINTS,
	'autumn-clump': MOUND_TINTS,
} as const;

/**
 * The moss mounds: their linear olive, how many shapes they come in, how far each reaches at a size
 * of one, in meters, and how deep it sinks, as a share of its reach. A mound's widest part lies under
 * the ground, so its sides run into the soil with no rim. Each shape has a shade of its own.
 */
const MOUND = {
	olive: [0.105, 0.1, 0.03],
	shapes: 3,
	shades: [0.8, 0.98, 1.16],
	reach: 0.78,
	sink: 0.13,
} as const;

/**
 * Stands the moss mounds: uneven humps in the scanned moss, each with a turn and a height. The mesh
 * carries the shade, not the copy, so the mounds draw with the rocks' own builds of the shader.
 */
function moundsOfMoss(
	{ scene, geometry, materials }: SketchContext,
	scans: Scans,
	spots: readonly Spot[],
	next: () => number,
	keep: (batch: InstanceBatch, layers: number) => void,
): void {
	const material = mossyRock(materials, scans, { moss: 1, mossTile: 0.5 });
	for (let shape = 0; shape < MOUND.shapes; shape++) {
		const mine = spots.filter((_, k) => k % MOUND.shapes === shape);
		if (mine.length === 0) continue;
		const meshAt = (detail: number) => {
			const arrays = rock(700 + shape, detail, [1, 0.4 + 0.08 * shape, 0.78 + 0.1 * shape], 0.06);
			const colors = new Float32Array((arrays.positions as Float32Array).length);
			const shade = MOUND.shades[shape] as number;
			for (let k = 0; k < colors.length; k++) colors[k] = shade * (MOUND.olive[k % 3] as number);
			return geometry.fromArrays({ ...arrays, colors, levels: false });
		};
		const mesh = meshAt(3);
		mesh.setLevels(
			MOUND_ERRORS.map((error, k) => ({ mesh: meshAt(2 - k), error })),
			SWITCH,
		);
		const batch = scene.createInstances(mesh, mine.length, {
			material,
			castShadows: true,
			receiveShadows: true,
		});
		keep(batch, 1);
		mine.forEach(({ x, y, z, yaw, size }, row) => {
			const reach = MOUND.reach * size;
			batch.positions.set([x, y - MOUND.sink * reach, z], row * 3);
			batch.rotations.set([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], row * 4);
			batch.scales.set([reach, reach * (0.7 + 0.5 * next()), reach], row * 3);
		});
		batch.markDirty();
	}
}

/** The garden's ground plants that carry tufts over their body; the moss cushion is a body alone. */
const TUFTED: readonly Exclude<PlantKind, LeafyKind>[] = ['rim-conifer'];
/** The ground plants with a map of their own and no tint, from the garden's file. */
const GARDEN_PLANTS: readonly Exclude<PlantKind, LeafyKind>[] = [...TUFTED, 'moss-cushion'];

/** The models that the planting draws: each tree's wood and leaves, and the pines' solid needle pads, with each ground plant's parts. */
export interface PlantModels {
	readonly trees: Record<
		TreeKind,
		{ readonly wood: Part; readonly leaves: Part; readonly bodies?: Part }
	>;
	readonly plants: Record<Exclude<PlantKind, LeafyKind>, readonly Part[]>;
	/** The tiled picture of the maples' bark, with its height in alpha. */
	readonly bark: Texture;
}

/** The planting's model files, which a scene may download ahead of `loadPlants`. */
export const PLANT_FILES = {
	pines: sampleUrl('sources/showcase/creek-pines/pines.glb'),
	maples: sampleUrl('sources/showcase/creek-maples/maples.glb'),
	garden: sampleUrl('sources/showcase/creek-garden-plants/garden.glb'),
	bark: sampleUrl('sources/materials/creek-bark/maple-bark.ktx2'),
} as const;

/**
 * Loads the pines', the maples' and the garden plants' files at once, with
 * the load options that `options` gives, such as a residency group.
 */
export async function loadPlants(
	{ assets }: SketchContext,
	options: LoadGltfOptions = {},
): Promise<PlantModels> {
	const [pines, maples, garden, bark] = await Promise.all([
		assets.loadGltf(PLANT_FILES.pines, options),
		assets.loadGltf(PLANT_FILES.maples, options),
		assets.loadGltf(PLANT_FILES.garden, options),
		assets.loadTexture(PLANT_FILES.bark, { ...options, wrap: 'repeat', anisotropy: 8 }),
	]);
	const pine = partsOf(pines);
	const maple = partsOf(maples);
	const ground = partsOf(garden);
	const pineKinds = ['pine-tall', 'pine-narrow', 'pine-low'] as const;
	const plants = {} as PlantModels['plants'];
	for (const kind of GARDEN_PLANTS)
		plants[kind] = TUFTED.includes(kind)
			? [ground(`${kind}-body`), ground(`${kind}-tufts`)]
			: [ground(`${kind}-body`)];
	return {
		trees: {
			...Object.fromEntries(
				pineKinds.map((kind) => [
					kind,
					{
						wood: pine(`${kind}-wood`),
						leaves: pine(`${kind}-leaves`),
						bodies: pine(`${kind}-bodies`),
					},
				]),
			),
			maple: { wood: maple('maple-wood'), leaves: maple('maple-leaves') },
		} as PlantModels['trees'],
		plants,
		bark,
	};
}

/** A material that takes the share of light that its leaves let through. */
interface Translucent {
	set(values: { diffuseTransmission: number }): unknown;
}

/** The drawn plants, and what a frame changes on them. */
export interface Plants {
	/** Gives the wind material the field's newest state, which a frame calls after the field steps. */
	update(): void;
	/**
	 * Sets how much light the leaves let through, as a share of their daylight's: after sunset no sun
	 * stands behind them, and a crown at full share would glow by itself against the dark ground.
	 */
	setGlow(share: number): void;
	/**
	 * Fits the plants to the lowest quality tier while `lowest` is true: the water mirrors none of
	 * them, and no shadow falls on them. A crown's many small leaves cover each pixel several times,
	 * and a tablet with little memory spends as long on their shadow lookups as on the rest of the
	 * picture.
	 */
	fit(lowest: boolean): void;
	/**
	 * Draws the fallen leaves and needles or leaves them out: the lowest quality tier draws none,
	 * and the decal batches are made on the first call that draws them.
	 */
	setLitter(on: boolean): void;
}

/**
 * Draws the garden's trees and ground cover from the loaded models. Each part takes the wind
 * material with its file's textures: the bark's color, normal and occlusion maps, and the cards'
 * cutout.
 */
export function createPlants(
	ctx: SketchContext,
	wind: Wind,
	valley: Planted,
	models: PlantModels,
	scans: Scans,
	parts: Pick<CreekParts, 'trees' | 'crowns' | 'litter' | 'shrubs'> = creekParts(),
	/** True in the lowest quality tier, which starts without the litter decals. */
	lowest = false,
): Plants {
	const sway = createSway(ctx, { wind });
	/**
	 * Every batch of plants, with the layers that it takes outside the lowest quality tier. In that
	 * tier a batch moves to the settled leaves' layer, which the camera and the sun draw and the
	 * water's reflection leaves out, and it receives no shadow.
	 */
	const batches: { batch: InstanceBatch; layers: number }[] = [];
	const keep = (batch: InstanceBatch, layers: number): void => {
		batches.push({ batch, layers });
	};
	/**
	 * One batch of a part over the spots that stand it, each copy with a color of its own if one is
	 * given. Every copy holds a color, which brings the file's colors back to their full strength, so
	 * all draw with one build of the plants' shader.
	 */
	const stand = (
		part: Part,
		spots: readonly Spot[],
		material: Material,
		{
			shadows = true,
			colorOf,
		}: { shadows?: boolean; colorOf?: (spot: Spot) => readonly number[] } = {},
	) => {
		if (spots.length === 0) return;
		const batch = ctx.scene.createInstances(part.mesh, spots.length, {
			material,
			castShadows: shadows,
			receiveShadows: true,
			colors: true,
		});
		spots.forEach((spot, row) => {
			// Each plant's foot sinks a little, so no copy stands proud of a slope.
			const { position, rotation, scale } = placedTurned(
				part,
				[spot.x, spot.y - 0.03, spot.z],
				standing(spot),
				spot.size,
				spot.width,
			);
			batch.positions.set(position, row * 3);
			batch.rotations.set(rotation, row * 4);
			batch.scales.set(scale, row * 3);
			const tint = colorOf?.(spot) ?? [1, 1, 1];
			batch.colors?.set([...tint.map((share) => share / COLOR_SHARE), 1], row * 4);
		});
		keep(markPlant(batch), PLANT_LAYER);
		batch.markDirty();
	};
	/** The materials whose leaves let light through, with the share of it that each passes by day. */
	const glowing: { material: Translucent; share: number }[] = [];
	/** The wind material of a part whose leaves let light through. */
	const leafy = (part: Part, look: SwayLook, glow: NonNullable<SwayLook['translucency']>) => {
		const material = swayingPart(sway, part, { ...look, translucency: glow }, true);
		glowing.push({
			material: material as unknown as Translucent,
			share: glow.share,
		});
		return material;
	};
	const next = random(91);
	for (const [kind, { wood, leaves, bodies }] of Object.entries(models.trees) as [
		TreeKind,
		PlantModels['trees'][TreeKind],
	][]) {
		const spots = parts.trees
			? tierPlants(
					valley.trees.filter((spot) => spot.kind === kind),
					lowest,
				)
			: [];
		// The maple's file holds a plain bark, so close by its wood takes a picture. The pines' files hold
		// their plates.
		const look = kind === 'maple' ? { ...SWAY.wood, bark: models.bark } : SWAY.wood;
		stand(wood, spots, swayingPart(sway, wood, look, false));
		if (bodies) stand(bodies, spots, swayingPart(sway, bodies, SWAY.needles, false));
		if (!parts.crowns) continue;
		if (kind !== 'maple') {
			stand(leaves, spots, leafy(leaves, SWAY.needles, GLOW.needles), { colorOf: () => PINE_TINT });
			continue;
		}
		// A maple's leaves take its color, a little lighter or darker, and pass light of that color; a
		// bare maple keeps its wood alone.
		for (const [color, tint] of Object.entries(MAPLE_TINTS) as [
			LeafColor,
			readonly [number, number, number],
		][]) {
			const crowned = spots.filter((spot) => spot.color === color);
			if (crowned.length === 0) continue;
			stand(leaves, crowned, leafy(leaves, SWAY.leaves, GLOW[color]), {
				colorOf: () => {
					const shade = 0.9 + 0.2 * next();
					return tint.map((share) => share * shade);
				},
			});
		}
	}
	// The tier draws no litter decals, so it asks for no decal shaders and draws none until the
	// tier ends and `setLitter(true)` makes them.
	const litter: InstanceBatch[] = [];
	let litterMade = false;
	const addLitter = (): void => {
		if (litterMade || !parts.litter) return;
		litterMade = true;
		const leaves = createLeafFall(ctx, valley.trees);
		const needles = createNeedleFall(ctx, valley.trees);
		if (leaves) litter.push(leaves);
		if (needles) litter.push(needles);
	};
	if (!lowest) addLitter();
	createGroundStones(ctx, scans);
	// The ferns, the sedges and the leafy shrubs share one material and one picture of leaves, so they
	// build one set of programs.
	// They differ by the color of the light that passes alone.
	const maps = leafMaps(ctx);
	const leafyIn = (glow: (typeof GLOW)[keyof typeof GLOW], roughness = 0.85): Material => {
		const material = sway.material({
			...SWAY.plant,
			weight: 'height',
			height: SIZES.fern.height,
			roughness,
			translucency: glow,
			...maps,
			cutout: true,
		});
		glowing.push({ material: material as unknown as Translucent, share: glow.share });
		return material;
	};
	const leafyMaterial = leafyIn(GLOW.plant);
	const shrubMaterial = leafyIn(GLOW.shrub);
	const own: Partial<Record<LeafyKind | WallKind, Material>> = {
		azalea: leafyIn(GLOW.azalea),
		'autumn-clump': leafyIn(GLOW.mound),
		// Matt, since a sheen from the open sky would turn leaves that face it gray.
		hanger: leafyIn(GLOW.hanger, 1),
		'low-shrub': shrubMaterial,
		'clipped-shrub': shrubMaterial,
	};
	// The lowest quality tier stands half the ground cover: a coarser planting level (D-590).
	const plants = parts.shrubs ? tierPlants(valley.plants, lowest) : [];
	const hangers = parts.shrubs ? tierPlants(valley.wall, lowest) : [];
	const growing: readonly Spot<LeafyKind | PlantKind>[] = [...plants, ...hangers];
	const autumn = plants.filter(({ kind }) => kind === 'azalea' || kind === 'autumn-clump');
	const colors = spreadColors(autumn);
	const autumnColors = new Map<Spot, number>(autumn.map((spot, k) => [spot, colors[k] as number]));
	for (const { kind, build, errors } of [
		{ kind: 'fern', build: fern, errors: LEAFY_ERRORS },
		{ kind: 'sedge', build: sedge, errors: LEAFY_ERRORS },
		{ kind: 'low-shrub', build: shrub, errors: LOW_SHRUB_ERRORS },
		{ kind: 'clipped-shrub', build: clippedShrub, errors: SHRUB_ERRORS },
		{ kind: 'azalea', build: azalea, errors: SHRUB_ERRORS },
		{ kind: 'hanger', build: hanger, errors: LOW_SHRUB_ERRORS },
		{ kind: 'autumn-clump', build: autumnShrub, errors: LOW_SHRUB_ERRORS },
	] as const) {
		// An azalea and an autumn mound are lower and wider than the shrub whose shape they take.
		const [wide, high] = LOW_FORMS[kind as keyof typeof LOW_FORMS] ?? [1, 1];
		const spots = growing.filter((spot) => spot.kind === kind);
		for (let shape = 0; shape < LEAFY_SHAPES; shape++) {
			const mine = spots.filter((_, k) => k % LEAFY_SHAPES === shape);
			if (mine.length === 0) continue;
			const mesh = ctx.geometry.fromArrays({ ...build(shape), levels: false });
			mesh.setLevels(
				errors.map((error, k) => ({
					mesh: ctx.geometry.fromArrays({
						...build(shape, (k + 1) as LeafyLevel),
						levels: false,
					}),
					error,
				})),
				SWITCH,
			);
			const batch = ctx.scene.createInstances(mesh, mine.length, {
				material: own[kind] ?? leafyMaterial,
				castShadows: true,
				receiveShadows: true,
				colors: true,
			});
			mine.forEach((spot, row) => {
				const { x, y, z, yaw, size, width = 1, light = 1 } = spot;
				const tints = LEAFY_TINTS[kind];
				const color = autumnColors.get(spot);
				const turn =
					color === undefined
						? Math.floor(next() * tints.length)
						: color + AUTUMN_KINDS * Math.floor((next() * tints.length) / AUTUMN_KINDS);
				const tint = tints[turn] as readonly number[];
				const shade = (0.8 + 0.35 * next()) * light;
				batch.positions.set([x, y - 0.02, z], row * 3);
				batch.rotations.set([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], row * 4);
				batch.scales.set([size * wide * width, size * high, size * wide], row * 3);
				batch.colors?.set([...tint.map((share) => share * shade), 1], row * 4);
			});
			keep(markPlant(batch), PLANT_LAYER);
			batch.markDirty();
		}
	}
	const needles = coniferMap(ctx);
	for (const kind of GARDEN_PLANTS) {
		const spots = plants.filter((spot) => spot.kind === kind);
		const parts = models.plants[kind];
		if (kind === 'moss-cushion') {
			moundsOfMoss(ctx, scans, spots, next, keep);
			continue;
		}
		// The conifer has an opaque body, and tufts cut from their cards: soft edges would cover its
		// rim's whole width, and each would show the bright cloud where more needles stand behind it. It
		// keeps no card levels; the trees keep theirs.
		parts.forEach((part, k) => {
			stand(
				part,
				spots,
				swayingPart(
					sway,
					k > 0 ? { ...part, maps: { ...part.maps, map: needles } } : part,
					SWAY.shrubNeedles,
					k > 0,
				),
				{
					colorOf: // The conifer's pale tips are held back to a green that sits in the garden's light.
						() => [0.6, 0.74, 0.56],
				},
			);
		});
	}
	return {
		update: () => sway.update(),
		setGlow(share) {
			for (const { material, share: day } of glowing)
				material.set({ diffuseTransmission: day * share });
		},
		fit(lowest) {
			for (const { batch, layers } of batches) {
				batch.setLayers(lowest ? LEAF_LAYER : layers);
				batch.setReceiveShadows(!lowest);
			}
		},
		setLitter(on) {
			if (on) addLitter();
			for (const batch of litter) batch.setActiveCount(on ? batch.count : 0);
		},
	};
}
