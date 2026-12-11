// The garden's trees and ground cover: the Blender models of the pines, the maples, the garden's
// ground plants and the ferns and hostas, standing where `valley.ts` places them, each kind one
// instance batch per part, and each copy picking its own level of detail. Each maple's leaves take
// its color, red, orange or yellow, over their pale map, and a bare maple stands as its wood alone;
// each fern and hosta takes a tint of its own. They sway in the scene's one wind field through the
// shared wind material, which reads each vertex's bend weight from the models' second texture
// coordinates and draws the file's own textures. The lower levels of the needles, the maple's
// leaves and the ground plants' tufts are the asset tool's group cards, each level on a picture of
// its own, which sways in a wind material of its own.
import type { LoadGltfOptions, Material, SketchContext } from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import {
	type Part,
	partsOf,
	placed,
	type SwayLook,
	standPart,
	swayingLevels,
	swayingPart,
} from '../../lib/blender-models';
import { random } from '../../lib/procedural';
import { sampleUrl } from '../../lib/samples';
import { createSway } from '../../lib/sway';
import {
	type MapleColor,
	PLANT_KINDS,
	type PlantKind,
	type Spot,
	type TreeKind,
	type Valley,
} from './valley';

/**
 * How far each part's freest tips move in a wind of one meter a second, in meters, how stiff it is
 * near its root, how far its leaves flutter, and how fast it swings back after a long gust, in
 * hertz. A tree bends as a stiff cantilever, and its wood and its leaf or needle cards share the
 * bend and the swing so the cards stay on their twigs through a gust; the cards flutter on top,
 * a maple's leaves more than a pine's needles. The ground cover bends from its foot and springs
 * back fast.
 */
const SWAY = {
	wood: { sway: 0.024, stiffness: 2.2, rustle: 0, roughness: 1, spring: 0.4 },
	needles: { sway: 0.024, stiffness: 2.2, rustle: 0.012, roughness: 0.7, spring: 0.4 },
	leaves: { sway: 0.024, stiffness: 2.2, rustle: 0.02, roughness: 0.7, spring: 0.4 },
	plant: { sway: 0.018, stiffness: 1.4, rustle: 0.01, roughness: 0.7, spring: 1.1 },
} as const;

/**
 * The tints over the ground cover's own green, one to a copy, toward the concept's low growth:
 * olive, gold and dull red, in linear shares. In linear light the green map's green is about three
 * times its red, so a tint raises the red well past one and cuts the green to about a quarter of
 * it, which turns the leaves gold; it raises the blue to about half the red, so the leaves read at
 * the concept's strength under the scene's tone curve, and the drawn blue stays under the drawn
 * green.
 * The texture keeps each leaf's shading.
 */
const GROUND_TINTS: readonly (readonly [number, number, number])[] = [
	[4.35, 1.09, 1.62],
	[5.2, 1.17, 1.49],
	[4.85, 0.87, 1.57],
];

/**
 * The maples' leaf colors over their pale map, in linear shares, which read hue about 15, 26 and
 * 31 on the screen, the concept's red, orange and yellow maples, close together as its are.
 */
const MAPLE_TINTS: Record<Exclude<MapleColor, 'bare'>, readonly [number, number, number]> = {
	red: [0.9, 0.135, 0.04],
	orange: [0.9, 0.305, 0.05],
	yellow: [0.9, 0.375, 0.05],
};

/**
 * The moss cushions' tint over their own moss, in linear shares: warmer, with less blue, so they read
 * stronger than the lawn they lie on, as the concept's cushions do.
 */
const CUSHION_TINT = [1.15, 1.05, 0.45] as const;

/** The garden's ground plants that carry tufts over their body; the moss cushion is a body alone. */
const TUFTED: readonly PlantKind[] = ['rim-conifer', 'clipped-shrub', 'azalea', 'autumn-clump'];
/** The ground plants with a map of their own and no tint, from the garden's file. */
const GARDEN_PLANTS: readonly PlantKind[] = [...TUFTED, 'moss-cushion'];

/**
 * The models that the planting draws: each tree's wood and leaves, with the bodies of a pine's
 * needle mats under its needles, and each ground plant's parts.
 */
export interface PlantModels {
	readonly trees: Record<
		TreeKind,
		{ readonly wood: Part; readonly leaves: Part; readonly bodies?: Part }
	>;
	readonly plants: Record<PlantKind, readonly Part[]>;
}

/** The planting's model files, which a scene may download ahead of `loadPlants`. */
export const PLANT_FILES = {
	pines: sampleUrl('sources/showcase/creek-pines/pines.glb'),
	maples: sampleUrl('sources/showcase/creek-maples/maples.glb'),
	garden: sampleUrl('sources/showcase/creek-garden-plants/garden.glb'),
	plants: sampleUrl('sources/showcase/creek/plants.glb'),
} as const;

/**
 * Loads the pines', the maples', the garden plants' and the ferns' and hostas' files at once, with
 * the load options that `options` gives, such as a residency group.
 */
export async function loadPlants(
	{ assets }: SketchContext,
	options: LoadGltfOptions = {},
): Promise<PlantModels> {
	const [pines, maples, garden, plantsFile] = await Promise.all(
		[PLANT_FILES.pines, PLANT_FILES.maples, PLANT_FILES.garden, PLANT_FILES.plants].map((file) =>
			assets.loadGltf(file, options),
		),
	);
	const pine = partsOf(pines);
	const maple = partsOf(maples);
	const ground = partsOf(garden);
	const plant = partsOf(plantsFile);
	const pineKinds = ['pine-tall', 'pine-narrow', 'pine-low'] as const;
	const plants = {} as Record<PlantKind, readonly Part[]>;
	for (const kind of PLANT_KINDS)
		plants[kind] = !GARDEN_PLANTS.includes(kind)
			? [plant(kind)]
			: TUFTED.includes(kind)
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
	};
}

/** The drawn plants, and what a frame changes on them. */
export interface Plants {
	/** Gives the wind material the field's newest state, which a frame calls after the field steps. */
	update(): void;
}

/**
 * Draws the garden's trees and ground cover from the loaded models. Each part takes the wind
 * material with its file's textures: the bark's color, normal and occlusion maps, and the cards'
 * cutout. The lower levels of a part's cards take the wind material of their group cards' picture.
 */
export function createPlants(
	ctx: SketchContext,
	wind: Wind,
	valley: Valley,
	models: PlantModels,
): Plants {
	const sway = createSway(ctx, { wind });
	/**
	 * The wind material of a part's cards, once its lower levels draw the wind material of their
	 * group cards' picture, so the group cards sway as the full cards do.
	 */
	const swayingCards = (part: Part, look: SwayLook) => {
		part.mesh.setLevels(swayingLevels(sway, part, look, true));
		return swayingPart(sway, part, look, true);
	};
	/** The wind material of a ground plant's body, its first part, or of the tufts' cards after it. */
	const plantMaterial = (part: Part, k: number) =>
		k > 0 ? swayingCards(part, SWAY.plant) : swayingPart(sway, part, SWAY.plant, false);
	/** One batch of a part over the spots that stand it. */
	const stand = (part: Part, spots: readonly Spot[], material: Material) => {
		if (spots.length === 0) return;
		const batch = standPart(ctx, part, spots, material);
		batch.markDirty();
	};
	/** One batch of a part over the spots that stand it, each copy with a color of its own. */
	const tinted = (
		part: Part,
		spots: readonly Spot[],
		material: Material,
		colorOf: (spot: Spot) => readonly number[],
	) => {
		if (spots.length === 0) return;
		const batch = ctx.scene.createInstances(part.mesh, spots.length, {
			material,
			castShadows: true,
			receiveShadows: true,
			colors: true,
		});
		spots.forEach((spot, row) => {
			// Each plant's foot sinks a little, so no copy stands proud of a slope.
			const { position, rotation, scale } = placed(
				part,
				[spot.x, spot.y - 0.03, spot.z],
				spot.yaw,
				spot.size,
			);
			batch.positions.set(position, row * 3);
			batch.rotations.set(rotation, row * 4);
			batch.scales.set(scale, row * 3);
			batch.colors?.set([...colorOf(spot), 1], row * 4);
		});
		batch.markDirty();
	};
	const next = random(91);
	for (const [kind, { wood, leaves, bodies }] of Object.entries(models.trees) as [
		TreeKind,
		PlantModels['trees'][TreeKind],
	][]) {
		const spots = valley.trees.filter((spot) => spot.kind === kind);
		stand(wood, spots, swayingPart(sway, wood, SWAY.wood, false));
		if (kind !== 'maple') {
			// A pine's needle mats draw the needles' map, and sway with them.
			const needles = swayingCards(leaves, SWAY.needles);
			stand(leaves, spots, needles);
			if (bodies) stand(bodies, spots, needles);
			continue;
		}
		// A maple's leaves take its color, a little lighter or darker; a bare maple keeps its wood alone.
		const leafy = spots.filter((spot) => spot.color !== 'bare');
		tinted(leaves, leafy, swayingCards(leaves, SWAY.leaves), (spot) => {
			const shade = 0.9 + 0.2 * next();
			return MAPLE_TINTS[(spot.color ?? 'red') as Exclude<MapleColor, 'bare'>].map(
				(share) => share * shade,
			);
		});
	}
	for (const kind of PLANT_KINDS) {
		const spots = valley.plants.filter((spot) => spot.kind === kind);
		const parts = models.plants[kind];
		if (kind === 'moss-cushion') {
			// The cushions take a warmer, stronger tint than the lawn's moss, so they stand out of it.
			const [part] = parts as [Part];
			tinted(part, spots, swayingPart(sway, part, SWAY.plant, false), () => {
				const shade = 0.9 + 0.2 * next();
				return CUSHION_TINT.map((share) => share * shade);
			});
			continue;
		}
		if (kind === 'clipped-shrub') {
			// The clipped shrubs take a cool grey tint over their own dark map: darker than the
			// model draws and a little toward green, as the concept's clipped shrubs read.
			parts.forEach((part, k) => {
				tinted(
					part,
					spots.map((spot) => ({ ...spot, y: spot.y - 0.03 })),
					plantMaterial(part, k),
					() => [0.7, 0.69, 0.74],
				);
			});
			continue;
		}
		if (GARDEN_PLANTS.includes(kind)) {
			// The garden's plants carry their own colors: a body, and tufts cut from their cards.
			parts.forEach((part, k) => {
				stand(
					part,
					spots.map((spot) => ({ ...spot, y: spot.y - 0.03 })),
					plantMaterial(part, k),
				);
			});
			continue;
		}
		// Each fern and hosta takes one of the tints, a little lighter or darker, over its own map.
		const [part] = parts as [Part];
		tinted(part, spots, swayingPart(sway, part, SWAY.plant, true), () => {
			const tint = GROUND_TINTS[Math.floor(next() * GROUND_TINTS.length)] as readonly number[];
			const shade = 0.85 + 0.3 * next();
			return tint.map((share) => share * shade);
		});
	}
	return { update: () => sway.update() };
}
