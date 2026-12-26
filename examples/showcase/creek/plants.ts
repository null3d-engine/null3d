// The garden's trees and ground cover: the Blender models of the pines, the maples, the garden's
// ground plants and the ferns and hostas, standing where `valley.ts` places them, each kind one
// instance batch per part, and each copy picking its own level of detail. Each maple's leaves take
// its color, red, orange or yellow, over their pale map, and a bare maple stands as its wood alone;
// each fern and hosta takes a tint of its own. They sway in the scene's one wind field through the
// shared wind material, which reads each vertex's bend weight from the models' second texture
// coordinates and draws the file's own textures.
import type { InstanceBatch, LoadGltfOptions, Material, SketchContext } from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import { type Part, partsOf, placed, standPart, swayingPart } from '../../lib/blender-models';
import { PLANT_LAYER } from '../../lib/layers';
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

/** The models that the planting draws: each tree's wood and leaves, and the pines' solid needle pads, with each ground plant's parts. */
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
	/**
	 * Fits the plants to the lowest quality tier while `lowest` is true: the water mirrors none of
	 * them, no shadow falls on them, and the ground plants show their solid bodies without the
	 * blended tufts. A crown's many small leaves cover each pixel several times, and a tablet with
	 * little memory spends as long on their shadow lookups as on the rest of the picture.
	 */
	fit(lowest: boolean): void;
}

/**
 * Draws the garden's trees and ground cover from the loaded models. Each part takes the wind
 * material with its file's textures: the bark's color, normal and occlusion maps, and the cards'
 * cutout.
 */
export function createPlants(
	ctx: SketchContext,
	wind: Wind,
	valley: Valley,
	models: PlantModels,
): Plants {
	const sway = createSway(ctx, { wind });
	/** Every batch of plants, and of them the blended tufts. */
	const batches: InstanceBatch[] = [];
	const tufts = new Set<InstanceBatch>();
	const keep = (batch: InstanceBatch, blended: boolean): void => {
		batches.push(batch);
		if (blended) tufts.add(batch);
	};
	/**
	 * One batch of a part over the spots that stand it. Its copies stay white, but they hold a color
	 * as the tinted batches' do, so both draw with one build of the plants' shader.
	 */
	const stand = (part: Part, spots: readonly Spot[], material: Material, blended = false) => {
		if (spots.length === 0) return;
		keep(standPart(ctx, part, spots, material, !blended, true), blended);
	};
	/** One batch of a part over the spots that stand it, each copy with a color of its own. */
	const tinted = (
		part: Part,
		spots: readonly Spot[],
		material: Material,
		colorOf: (spot: Spot) => readonly number[],
		blended = false,
	) => {
		if (spots.length === 0) return;
		const batch = ctx.scene.createInstances(part.mesh, spots.length, {
			material,
			castShadows: !blended,
			receiveShadows: true,
			colors: true,
		});
		keep(batch, blended);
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
		if (bodies) stand(bodies, spots, swayingPart(sway, bodies, SWAY.needles, false));
		if (kind !== 'maple') {
			stand(leaves, spots, swayingPart(sway, leaves, SWAY.needles, true));
			continue;
		}
		// A maple's leaves take its color, a little lighter or darker; a bare maple keeps its wood alone.
		const leafy = spots.filter((spot) => spot.color !== 'bare');
		tinted(leaves, leafy, swayingPart(sway, leaves, SWAY.leaves, true), (spot) => {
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
			// model draws and a little toward green, as the concept's clipped shrubs read. Their
			// tufts blend, as the garden's ground cover does: the shrubs stand far from the camera
			// and their cut-out leaves cover few pixels, where a masked edge flickers as the camera
			// moves. A blended tuft draws every card, so it keeps no card levels of its own, and it
			// casts no shadow of its own, since a blended caster would draw each card's whole quad.
			parts.forEach((part, k) => {
				tinted(
					part,
					spots.map((spot) => ({ ...spot, y: spot.y - 0.03 })),
					swayingPart(sway, part, SWAY.plant, k > 0, k > 0),
					() => [0.7, 0.69, 0.74],
					k > 0,
				);
			});
			continue;
		}
		if (GARDEN_PLANTS.includes(kind)) {
			// The garden's plants carry their own colors: an opaque body, and tufts cut from their
			// cards. The tufts blend rather than test a cutoff: the shrubs' cut-out leaves cover a
			// few pixels at the camera's distance, where a masked edge flickers as the camera moves.
			// They draw every card, so the ground cover keeps no card levels; the trees keep theirs.
			// They cast no shadow of their own, where a blended caster would draw each whole card.
			parts.forEach((part, k) => {
				stand(
					part,
					spots.map((spot) => ({ ...spot, y: spot.y - 0.03 })),
					swayingPart(sway, part, SWAY.plant, k > 0, k > 0),
					k > 0,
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
	return {
		update: () => sway.update(),
		fit(lowest) {
			for (const batch of batches) {
				batch.setLayers(!lowest ? 1 : tufts.has(batch) ? 0 : PLANT_LAYER);
				batch.setReceiveShadows(!lowest);
			}
		},
	};
}
