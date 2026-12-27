// The island's plants: a Mediterranean cypress, stone pine, an olive, a holm oak and an oleander.
// A script builds them in Blender (tools/samples/blender/island.py), and the asset tool optimizes
// them, so they load as a developer ships models: quantized meshes and KTX2 textures. They live in
// the sample-assets repository. Each plant has a wood part and a leaves part, each with two lower
// levels of detail, for the near copies. The far copies draw as the engine's octahedral cards,
// which the island's build bakes from the same plants into two atlases apiece: the cards light from
// stored normals and blend the views nearest the eye. The wood and the leaves carry their sway in
// their second texture coordinates, which the wind material reads.
//
// The cypress joined the trees file after the other plants. A trees file that predates it leaves the
// scene on its own code-built spires, so the demo runs before the file is republished.
//
// The people and vehicles load from a second file beside the plants. It holds three rigged walkers
// with a walk clip each, a standing far proxy for each of them, a hatchback and a minibus. The
// clothing and the vehicle bodies carry a plain white material, so a scene multiplies a colour of
// its own into each copy exactly; the skin, hair, glass, wheels and trim keep their textures. A
// vehicle's wheels are parts of their own, so a scene turns each about its axle by the distance
// travelled over its radius.

import type { LoadGltfOptions, Material, Prefab, SketchContext, Texture } from '@null3d/engine';
import type { ImpostorLeafLight, OctahedralAtlas } from '@null3d/impostors';
import { type Part, partsOf, placed } from '../../lib/blender-models';
import { sampleUrl } from '../../lib/samples';
import { OBJECTS_MODEL } from './objects';
import {
	SHADE_REACH,
	type Stance,
	vehicleGlass,
	vehiclePaint,
	vehicleShade,
	vehicleTrim,
} from './surfaces';
import type {
	PersonModel,
	TintRole,
	TrafficModels,
	TrafficPart,
	WalkerModel,
	WalkerPart,
} from './traffic';
import { VINES_MODEL } from './vines';

/** The plants that the model files always carry, and that the scene cannot stand without. */
export const SPECIES = ['stone-pine', 'olive', 'holm-oak', 'oleander'] as const;
export type Species = (typeof SPECIES)[number];

/** Every plant that the scene stands, the cypress included. */
export type PlantKind = Species | 'cypress';

/** A plant's far card: the two atlases that the build baked from it, and the card's figures. */
export interface PlantCard {
	readonly color: Texture;
	readonly surface: Texture;
	readonly atlas: OctahedralAtlas;
	/** The card's width and height at scale 1, in metres. */
	readonly size: readonly [number, number];
	/** How many times taller a view's picture is than the card, which holds the plant from above. */
	readonly room: number;
	/** The plant's depth along a view, which places a card's own shadow lookup. */
	readonly depth: number;
	/** The middle of the plant's bounds, which its card's picture is centered on. */
	readonly offset: readonly [number, number, number];
	/** The roughness that the cards light with: the plant's own, weighted by what the views show. */
	readonly roughness: number;
	/** The light that comes through the leaves, as the bake stored it beside the card. */
	readonly leafLight?: ImpostorLeafLight;
}

/** One plant's parts: its swaying wood and leaves, and its far card. */
export interface Plant {
	readonly wood: Part;
	readonly leaves: Part;
	readonly card: PlantCard;
}

/** The plants of both files, and the cypress when the trees file carries one. */
export interface Plants {
	readonly species: Record<Species, Plant>;
	/** The cypress, or undefined while the loaded trees file has none. */
	readonly cypress: Plant | undefined;
	/** The oleander's leaves with pale flowers, or undefined while the loaded shrubs file has none. */
	readonly paleOleander: Part | undefined;
}

/** The figures that the build wrote beside a model's cards: their grid and each plant's card. */
interface CardFigures {
	readonly species: Record<
		string,
		{
			readonly atlas: OctahedralAtlas;
			readonly size: [number, number];
			readonly room: number;
			readonly depth: number;
			readonly offset: [number, number, number];
			readonly roughness: number;
			readonly leafLight?: ImpostorLeafLight;
		}
	>;
}

/**
 * The card figures that the build writes beside each model file, as string literals so that the
 * sample pin check can find every file that a demo names. The build bakes one card for a plant at
 * the size where its mesh hands over to it, so one file serves every quality preset and screen.
 */
const CARD_FIGURES: Record<'trees' | 'shrubs', string> = {
	trees: sampleUrl('sources/showcase/island/trees-cards.json'),
	shrubs: sampleUrl('sources/showcase/island/shrubs-cards.json'),
};

/**
 * Each plant's two card atlases, as string literals for the same reason. A bake that leaves a
 * species out of the figures file leaves that plant without far cards: an optional plant is left
 * out of the scene, and one that the scene requires stops the load with an error.
 */
const CARD_ATLASES: Record<PlantKind, { color: string; surface: string }> = {
	cypress: {
		color: sampleUrl('sources/showcase/island/cypress-card-color.png'),
		surface: sampleUrl('sources/showcase/island/cypress-card-surface.png'),
	},
	'holm-oak': {
		color: sampleUrl('sources/showcase/island/holm-oak-card-color.png'),
		surface: sampleUrl('sources/showcase/island/holm-oak-card-surface.png'),
	},
	olive: {
		color: sampleUrl('sources/showcase/island/olive-card-color.png'),
		surface: sampleUrl('sources/showcase/island/olive-card-surface.png'),
	},
	'stone-pine': {
		color: sampleUrl('sources/showcase/island/stone-pine-card-color.png'),
		surface: sampleUrl('sources/showcase/island/stone-pine-card-surface.png'),
	},
	oleander: {
		color: sampleUrl('sources/showcase/island/oleander-card-color.png'),
		surface: sampleUrl('sources/showcase/island/oleander-card-surface.png'),
	},
};

/**
 * A model's card figures, or undefined when the build wrote none. A figures file that carries no
 * crown offset for a species is an older bake, whose cards would stand at the old place, so it
 * stops the load with an error instead.
 */
async function cardFigures(model: 'trees' | 'shrubs'): Promise<CardFigures | undefined> {
	let value: unknown;
	try {
		const response = await fetch(CARD_FIGURES[model]);
		if (!response.ok) return undefined;
		value = await response.json();
	} catch {
		return undefined;
	}
	const figures = value as CardFigures;
	for (const [kind, at] of Object.entries(figures?.species ?? {})) {
		const offset = at?.offset;
		if (
			!Array.isArray(offset) ||
			offset.length !== 3 ||
			!offset.every((part) => Number.isFinite(part))
		)
			throw new Error(
				`The ${model} card figures for ${kind} carry no crown offset. Rebuild the sample cards.`,
			);
	}
	return figures;
}

/** Both atlases for one plant and the figures that stand its cards, or undefined when unbaked. */
async function cardOf(
	{ assets }: SketchContext,
	figures: CardFigures,
	kind: PlantKind,
	load?: LoadGltfOptions,
): Promise<PlantCard | undefined> {
	const at = figures.species[kind];
	const files = CARD_ATLASES[kind];
	if (!at || !files) return undefined;
	// The atlas files hold one level each, so they upload whole, and the loader makes the smaller
	// levels; they join the group of the models beside them and take their order.
	const order = load === undefined ? {} : { group: load.group, priority: load.priority };
	const [color, surface] = await Promise.all([
		assets.loadTexture(files.color, {
			...order,
			colorSpace: 'srgb',
			wrap: 'clamp',
			flipY: false,
		}),
		assets.loadTexture(files.surface, {
			...order,
			colorSpace: 'linear',
			wrap: 'clamp',
			flipY: false,
		}),
	]);
	return {
		color,
		surface,
		atlas: at.atlas,
		size: at.size,
		room: at.room,
		depth: at.depth,
		offset: at.offset,
		roughness: at.roughness,
		leafLight: at.leafLight,
	};
}

/** A model's card figures and both atlases for one plant, or undefined when the build wrote none. */
export async function loadPlantCard(
	ctx: SketchContext,
	model: 'trees' | 'shrubs',
	kind: PlantKind,
): Promise<PlantCard | undefined> {
	const figures = await cardFigures(model);
	return figures ? cardOf(ctx, figures, kind) : undefined;
}

/** One plant's parts, or undefined when the file or the bake does not carry every one of them. */
async function optionalPlant(
	ctx: SketchContext,
	part: (name: string) => Part,
	name: PlantKind,
	figures: CardFigures | undefined,
	load?: LoadGltfOptions,
): Promise<Plant | undefined> {
	const find = (id: string): Part | undefined => {
		try {
			return part(id);
		} catch {
			return undefined;
		}
	};
	const wood = find(`${name}-wood`);
	const leaves = find(`${name}-leaves`);
	const card = figures ? await cardOf(ctx, figures, name, load) : undefined;
	return wood && leaves && card ? { wood, leaves, card } : undefined;
}

/** The old tree that shades the square: its trunk, its limbs and its leaves. */
export interface ShadeTree {
	readonly trunk: Part;
	readonly limbs: Part;
	readonly leaves: Part;
}

/** The file that holds the square's old shade tree. */
export const SHADE_TREE_MODEL = sampleUrl('sources/showcase/island-shade-tree/shade-tree.glb');

/** Loads the square's old shade tree. */
export async function loadShadeTree(
	{ assets }: SketchContext,
	load?: LoadGltfOptions,
): Promise<ShadeTree> {
	const part = partsOf(await assets.loadGltf(SHADE_TREE_MODEL, load));
	return {
		trunk: part('shade-tree-trunk'),
		limbs: part('shade-tree-limbs'),
		leaves: part('shade-tree-leaves'),
	};
}

/** The two plant model files. */
const TREES_MODEL = sampleUrl('sources/showcase/island/trees.glb');
const SHRUBS_MODEL = sampleUrl('sources/showcase/island/shrubs.glb');

/**
 * The files that the plants load through the scene's assets: both model files and the card
 * atlases. A page that waits for the plants downloads them together ahead of their loads.
 */
export function plantFiles(): readonly string[] {
	return [
		TREES_MODEL,
		SHRUBS_MODEL,
		SHADE_TREE_MODEL,
		VINES_MODEL,
		...Object.values(CARD_ATLASES).flatMap(({ color, surface }) => [color, surface]),
	];
}

/**
 * Loads both model files and the far cards' atlases at once. `load` names the residency group and
 * the upload order that a page that streams the plants after its first frame gives them.
 */
export async function loadPlants(ctx: SketchContext, load?: LoadGltfOptions): Promise<Plants> {
	const { assets } = ctx;
	const [trees, shrubs, treeFigures, shrubFigures] = await Promise.all([
		assets.loadGltf(TREES_MODEL, load),
		assets.loadGltf(SHRUBS_MODEL, load),
		cardFigures('trees'),
		cardFigures('shrubs'),
	]);
	const tree = partsOf(trees);
	const shrub = partsOf(shrubs);
	const species = Object.fromEntries(
		await Promise.all(
			SPECIES.map(async (name) => {
				const part = name === 'oleander' ? shrub : tree;
				const figures = name === 'oleander' ? shrubFigures : treeFigures;
				const plant = await optionalPlant(ctx, part, name, figures, load);
				if (!plant) throw new Error(`${trees.url} or ${shrubs.url} has no ${name} with its card`);
				return [name, plant];
			}),
		),
	) as Record<Species, Plant>;
	return {
		species,
		cypress: await optionalPlant(ctx, tree, 'cypress', treeFigures, load),
		paleOleander: optionalModelPart(shrub, 'oleander-pale-leaves'),
	};
}

/** The file that holds the island's people and vehicles. */
export const LIFE_MODEL = sampleUrl('sources/showcase/island-life/life.glb');

/** The walkers that the file holds, and the clip that each one plays. */
const WALKERS = [
	{ kind: 'villager', clip: 'walk-villager' },
	{ kind: 'woman', clip: 'walk-woman' },
	{ kind: 'youngman', clip: 'walk-youngman' },
] as const;

/** The mesh nodes of a person, and the clothing that takes a colour of its own. */
const PERSON_MESHES: readonly { readonly name: string; readonly tint?: TintRole }[] = [
	{ name: 'body' },
	{ name: 'hair' },
	{ name: 'shirt', tint: 'cloth' },
	{ name: 'trousers', tint: 'legs' },
	{ name: 'shoes', tint: 'feet' },
];

/** The wheels of a vehicle: their names, which pair steers into a curve, and the side of each along x. */
const WHEELS = [
	{ name: 'wheel-fl', front: true, side: 1 },
	{ name: 'wheel-fr', front: true, side: -1 },
	{ name: 'wheel-bl', front: false, side: 1 },
	{ name: 'wheel-br', front: false, side: -1 },
] as const;

/**
 * Each vehicle's size as a share of its model's, and the model's measures in meters: the radius of its
 * wheels, and how it stands on the road. The minibus is modeled as small as a van, and the town's bus
 * carries people who stand.
 */
const VEHICLES: Readonly<
	Record<'hatchback' | 'minibus', { size: number; radius: number; stance: Stance }>
> = {
	hatchback: {
		size: 1,
		radius: 0.29,
		stance: { body: [0.755, 1.81], track: 0.655, front: 1.13, rear: -1.05 },
	},
	minibus: {
		size: 1.3,
		radius: 0.34,
		stance: { body: [0.95, 2.44], track: 0.82, front: 1.46, rear: -1.28 },
	},
};

/** The materials that both vehicles share. */
interface VehicleLooks {
	readonly paint: Material;
	readonly glass: Material;
	readonly trim: Material;
}

/** The soft dark patch on the ground under a vehicle, just over the road. */
function shadePart(ctx: SketchContext, stance: Stance): TrafficPart {
	const [w, l] = [stance.body[0] + SHADE_REACH, stance.body[1] + SHADE_REACH];
	const mesh = ctx.geometry.fromArrays({
		positions: new Float32Array([-w, 0.015, -l, w, 0.015, -l, w, 0.015, l, -w, 0.015, l]),
		normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
		uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
		indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
	});
	return { mesh, material: vehicleShade(ctx, stance), flat: true };
}

/** A part of the file that may be missing, such as a wheel that an older build merged into its tyres. */
function optionalModelPart(part: (name: string) => Part, name: string): Part | undefined {
	try {
		return part(name);
	} catch {
		return undefined;
	}
}

/** A loaded part as an instance part, with the place that its node gives it at the model's size. */
function trafficPartOf(part: Part, tint?: TintRole, size = 1): TrafficPart {
	const place = placed(part, [0, 0, 0], 0, size);
	return {
		mesh: part.mesh,
		material: part.material,
		position: place.position,
		rotation: place.rotation,
		nodeScale: place.scale,
		...(tint !== undefined && { tint }),
	};
}

/**
 * A vehicle's parts, in the order that a livery paints them. The wheels are parts of their own
 * when the file holds them, and otherwise the one tyres part stands in their place.
 */
function vehicleParts(
	ctx: SketchContext,
	part: (name: string) => Part,
	name: 'hatchback' | 'minibus',
	hidden: string[],
	looks: VehicleLooks,
): TrafficPart[] {
	const { size, radius, stance } = VEHICLES[name];
	const stands: Stance = {
		body: [stance.body[0] * size, stance.body[1] * size],
		track: stance.track * size,
		front: stance.front * size,
		rear: stance.rear * size,
	};
	const parts: TrafficPart[] = [shadePart(ctx, stands)];
	const add = (id: string, tint?: TintRole, material?: Material): boolean => {
		const found = optionalModelPart(part, `${name}-${id}`);
		if (!found) return false;
		parts.push({ ...trafficPartOf(found, tint, size), ...(material && { material }) });
		hidden.push(`${name}-${id}`);
		return true;
	};
	if (!add('hull', 'paint', looks.paint)) throw new Error(`${LIFE_MODEL} has no ${name}-hull`);
	if (name === 'minibus') add('band', 'accent', looks.paint);
	add('glass', undefined, looks.glass);
	add('trim', undefined, looks.trim);
	// A file that predates the four wheels carries one tyres part, which cannot spin.
	if (!add('tyres')) {
		for (const wheel of WHEELS) {
			const found = optionalModelPart(part, `${name}-${wheel.name}`);
			if (found) {
				parts.push({
					...trafficPartOf(found, undefined, size),
					material: looks.trim,
					wheel: {
						radius: radius * size,
						front: wheel.front,
						axle: [
							wheel.side * stands.track,
							radius * size,
							wheel.front ? stands.front : stands.rear,
						],
					},
				});
				hidden.push(`${name}-${wheel.name}`);
			}
		}
	}
	return parts;
}

/** One person's standing far proxy, in the order of its body parts. */
function proxyParts(part: (name: string) => Part, kind: string): TrafficPart[] {
	const parts: TrafficPart[] = [];
	for (const mesh of PERSON_MESHES) {
		const found = optionalModelPart(part, `${kind}-far-${mesh.name}`);
		if (found) parts.push(trafficPartOf(found, mesh.tint));
	}
	return parts;
}

/** One person's skinned walker, when the file holds every mesh of it and its clip. */
function walkerOf(
	part: (name: string) => Part,
	prefab: Prefab,
	kind: string,
	clip: string,
	hidden: readonly string[],
): WalkerModel | undefined {
	if (!prefab.clips.includes(clip)) return undefined;
	const meshes: WalkerPart[] = [];
	for (const mesh of PERSON_MESHES) {
		const name = `${kind}-${mesh.name}`;
		if (!optionalModelPart(part, name)) return undefined;
		meshes.push({ name, ...(mesh.tint !== undefined && { tint: mesh.tint }) });
	}
	return {
		prefab,
		parts: meshes,
		hidden: hidden.filter((name) => !PERSON_MESHES.some((mesh) => name === `${kind}-${mesh.name}`)),
		clip,
	};
}

/**
 * Loads the file that holds the island's people and vehicles. The name lists that a walker copy
 * hides are built from every model in the file, so a copy draws only the walker that it stands.
 */
export async function loadLifeModels(
	ctx: SketchContext,
	load?: LoadGltfOptions,
): Promise<TrafficModels> {
	const { assets } = ctx;
	const [prefab, objects] = await Promise.all([
		assets.loadGltf(LIFE_MODEL, load),
		// Without the scanned objects, every parked car stands uncovered.
		assets.loadGltf(OBJECTS_MODEL, load).catch(() => undefined),
	]);
	const part = partsOf(prefab);
	const hidden: string[] = [];
	const looks = { paint: vehiclePaint(ctx), glass: vehicleGlass(ctx), trim: vehicleTrim(ctx) };
	const car = vehicleParts(ctx, part, 'hatchback', hidden, looks);
	const bus = vehicleParts(ctx, part, 'minibus', hidden, looks);
	// A walker copy hides the other kinds' walkers and every far proxy. A skinned mesh sits under
	// the copy's own group, with no rig object above it, so the meshes of the other walkers hide
	// one by one.
	for (const walker of WALKERS)
		for (const mesh of PERSON_MESHES) hidden.push(`${walker.kind}-${mesh.name}`);
	for (const walker of WALKERS)
		for (const mesh of PERSON_MESHES) hidden.push(`${walker.kind}-far-${mesh.name}`);
	const people: PersonModel[] = WALKERS.map((walker) => ({
		parts: proxyParts(part, walker.kind),
		walker: walkerOf(part, prefab, walker.kind, walker.clip, hidden),
	}));
	const scanned = objects && partsOf(objects);
	const covered =
		scanned && ['car-cloth-cloth', 'car-wheels-rubber'].map((name) => trafficPartOf(scanned(name)));
	return { car, bus, people, ...(covered && { covered }) };
}
