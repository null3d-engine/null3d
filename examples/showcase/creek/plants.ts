// The garden's trees and ground cover: the Blender models of the pines, the maples, the garden's
// ground plants and the ferns and hostas, standing where `valley.ts` places them, each kind one
// instance batch per part, and each copy picking its own level of detail. Each maple's leaves take
// its color, red, orange or yellow, over their pale map, and a bare maple stands as its wood alone;
// each fern and hosta takes a tint of its own. They sway in the scene's one wind field through the
// shared wind material, which reads each vertex's bend weight from the models' second texture
// coordinates and draws the file's own textures.
import type { LoadGltfOptions, Material, SketchContext } from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import {
	type Part,
	partsOf,
	placed,
	type SwayLook,
	standPart,
	swayingPart,
} from '../../lib/blender-models';
import { random, rock } from '../../lib/procedural';
import { sampleUrl } from '../../lib/samples';
import { createSway } from '../../lib/sway';
import { mossyRock, type Scans } from './surfaces';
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
		roughness: 0.7,
		spring: 1.1,
		perSize: true,
		thicken: 0.6,
	},
} as const;

/**
 * The light that each plant's leaves let through, so a crown between the camera and the sun glows in
 * its own color rather than standing black: the share that passes, and its linear color.
 */
const GLOW = {
	needles: { share: 0.2, color: [0.2, 0.36, 0.06] },
	maple: { share: 0.45, color: [0.95, 0.24, 0.04] },
	plant: { share: 0.35, color: [0.4, 0.42, 0.08] },
} as const;

/**
 * The tints over the ground cover's own green, one to a copy, in linear shares: fresh green, olive,
 * deep green, and a fern on the turn, so a bed of them varies and still reads as living leaves. The
 * texture keeps each leaf's shading.
 */
const GROUND_TINTS: readonly (readonly [number, number, number])[] = [
	[0.95, 0.72, 0.6],
	[1.35, 0.85, 0.55],
	[0.62, 0.56, 0.55],
	[1.9, 0.85, 0.5],
	[1.15, 0.7, 0.5],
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
 * The moss mounds: their linear olive, how many shapes they come in, how far each reaches at a size
 * of one, in meters, and how deep it sinks, as a share of its reach. A mound's widest part lies under
 * the ground, so its sides run into the soil with no rim.
 */
const MOUND = { olive: [0.105, 0.1, 0.03], shapes: 3, reach: 0.78, sink: 0.13 } as const;

/** Stands the moss mounds: uneven humps in the scanned moss, each with a shade, a turn and a height. */
function moundsOfMoss(
	{ scene, geometry, materials }: SketchContext,
	scans: Scans,
	spots: readonly Spot[],
	next: () => number,
): void {
	const material = mossyRock(materials, scans, { moss: 1, mossTile: 0.5 });
	for (let shape = 0; shape < MOUND.shapes; shape++) {
		const mine = spots.filter((_, k) => k % MOUND.shapes === shape);
		if (mine.length === 0) continue;
		const arrays = rock(700 + shape, 3, [1, 0.4 + 0.08 * shape, 0.78 + 0.1 * shape], 0.06);
		const colors = new Float32Array((arrays.positions as Float32Array).length);
		for (let k = 0; k < colors.length; k++) colors[k] = MOUND.olive[k % 3] as number;
		const batch = scene.createInstances(geometry.fromArrays({ ...arrays, colors }), mine.length, {
			material,
			castShadows: true,
			receiveShadows: true,
			colors: true,
		});
		mine.forEach(({ x, y, z, yaw, size }, row) => {
			const reach = MOUND.reach * size;
			const shade = 0.75 + 0.45 * next();
			batch.positions.set([x, y - MOUND.sink * reach, z], row * 3);
			batch.rotations.set([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], row * 4);
			batch.scales.set([reach, reach * (0.7 + 0.5 * next()), reach], row * 3);
			batch.colors?.set([shade, shade * (0.94 + 0.12 * next()), shade, 1], row * 4);
		});
		batch.markDirty();
	}
}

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
	scans: Scans,
): Plants {
	const sway = createSway(ctx, { wind });
	/** One batch of a part over the spots that stand it. */
	const stand = (part: Part, spots: readonly Spot[], material: Material, shadows = true) => {
		if (spots.length === 0) return;
		const batch = standPart(ctx, part, spots, material, shadows);
		batch.markDirty();
	};
	/** One batch of a part over the spots that stand it, each copy with a color of its own. */
	const tinted = (
		part: Part,
		spots: readonly Spot[],
		material: Material,
		colorOf: (spot: Spot) => readonly number[],
		shadows = true,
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
		const spots = valley.trees.filter((spot) => spot.kind === kind);
		stand(wood, spots, swayingPart(sway, wood, SWAY.wood, false));
		if (bodies) stand(bodies, spots, swayingPart(sway, bodies, SWAY.needles, false));
		if (kind !== 'maple') {
			stand(leaves, spots, leafy(leaves, SWAY.needles, GLOW.needles));
			continue;
		}
		// A maple's leaves take its color, a little lighter or darker; a bare maple keeps its wood alone.
		const crowned = spots.filter((spot) => spot.color !== 'bare');
		tinted(leaves, crowned, leafy(leaves, SWAY.leaves, GLOW.maple), (spot) => {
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
			moundsOfMoss(ctx, scans, spots, next);
			continue;
		}
		if (kind === 'clipped-shrub') {
			// The clipped shrubs take a cool grey tint over their own dark map: darker than the
			// model draws and a little toward green, as the concept's clipped shrubs read. Their
			// tufts blend and write their depth, as the garden's ground cover does.
			parts.forEach((part, k) => {
				tinted(
					part,
					spots.map((spot) => ({ ...spot, y: spot.y - 0.03 })),
					swayingPart(sway, part, SWAY.plant, k > 0, k > 0 && 'depth'),
					() => [0.7, 0.69, 0.74],
				);
			});
			continue;
		}
		if (GARDEN_PLANTS.includes(kind)) {
			// The garden's plants carry their own colors: an opaque body, and tufts cut from their
			// cards. The tufts blend rather than test a cutoff: the shrubs' cut-out leaves cover a
			// few pixels at the camera's distance, where a masked edge flickers as the camera moves.
			// They write the depth of their solid part, so the lit fog stops at the leaf. They draw every
			// card, so the ground cover keeps no card levels; the trees keep theirs.
			// The conifer's needles are cut instead: their soft edges would cover its rim's whole width,
			// and each would show the bright cloud where more needles stand behind it.
			const needled = kind === 'rim-conifer';
			parts.forEach((part, k) => {
				stand(
					part,
					spots.map((spot) => ({ ...spot, y: spot.y - 0.03 })),
					swayingPart(
						sway,
						part,
						needled ? SWAY.shrubNeedles : SWAY.plant,
						k > 0,
						k > 0 && !needled && 'depth',
					),
				);
			});
			continue;
		}
		// Each fern and hosta takes one of the tints, a little lighter or darker, over its own map.
		const [part] = parts as [Part];
		tinted(part, spots, leafy(part, SWAY.plant, GLOW.plant), () => {
			const tint = GROUND_TINTS[Math.floor(next() * GROUND_TINTS.length)] as readonly number[];
			const shade = 0.85 + 0.3 * next();
			return tint.map((share) => share * shade);
		});
	}
	return {
		update: () => sway.update(),
		setGlow(share) {
			for (const { material, share: day } of glowing)
				material.set({ diffuseTransmission: day * share });
		},
	};
}
