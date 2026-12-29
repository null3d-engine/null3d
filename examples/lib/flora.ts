// The trees, shrubs and ground plants that the demos share with the Creek and the Island. Each plant
// is a model with levels of detail, built by script in Blender. Its vertices carry how they bend, so
// every plant of a demo sways in the demo's one wind. A demo names the plants that it stands, and
// loads only the files that hold them.
import type { InstanceBatch, Material, SketchContext } from '@null3d/engine';
import {
	type Part,
	partsOf,
	type Stand,
	type SwayLook,
	standPart,
	swayingPart,
} from './blender-models';
import { sampleUrl } from './samples';
import type { Sway } from './sway';

const FILES = {
	woods: sampleUrl('sources/showcase/creek/trees.glb'),
	ground: sampleUrl('sources/showcase/creek/plants.glb'),
	garden: sampleUrl('sources/showcase/creek-garden-plants/garden.glb'),
	coast: sampleUrl('sources/showcase/island/trees.glb'),
	hedge: sampleUrl('sources/showcase/island/shrubs.glb'),
} as const;

/** Tiled bark for the trunks that a camera comes close to, with its height in alpha. */
const BARK = sampleUrl('sources/materials/creek-bark/maple-bark.ktx2');

/** A part of a plant: its node, how it moves, and whether its picture cuts it out. */
type PlantPart = readonly [node: string, look: SwayLook, cutout: boolean];

const bark = (sway: number): SwayLook => ({
	sway,
	stiffness: 2.2,
	rustle: 0,
	roughness: 1,
	perSize: true,
});
const leaves = (
	sway: number,
	share: number,
	color: readonly [number, number, number],
): SwayLook => ({
	sway,
	stiffness: 2.2,
	rustle: 0.02,
	roughness: 1,
	perSize: true,
	thicken: 0.25,
	translucency: { share, color },
});
const small = (
	sway: number,
	share: number,
	color: readonly [number, number, number],
): SwayLook => ({
	sway,
	stiffness: 1.5,
	rustle: 0.012,
	spring: 1.2,
	roughness: 0.9,
	translucency: { share, color },
});
/** The light that passes through a green leaf, through a pine's needles, and through dry leaves. */
const GREEN = [0.74, 1, 0.24] as const;
const PINE = [0.72, 0.9, 0.34] as const;
const GOLD = [1, 0.62, 0.2] as const;

const tree = (
	name: string,
	sway: number,
	share: number,
	color = GREEN as typeof GREEN | typeof PINE,
) =>
	[
		[`${name}-wood`, bark(sway), false],
		[`${name}-leaves`, leaves(sway, share, color), true],
	] as const;
const mound = (name: string, color: typeof GREEN | typeof GOLD | typeof PINE) =>
	[
		[`${name}-body`, small(0.004, 0.1, color), false],
		[`${name}-tufts`, small(0.006, 0.2, color), true],
	] as const;

/** Every plant: the file that holds it and its parts. */
const PLANTS = {
	oak: { file: 'woods', parts: tree('oak', 0.014, 0.2) },
	beech: { file: 'woods', parts: tree('beech', 0.014, 0.24) },
	birch: { file: 'woods', parts: tree('birch', 0.022, 0.26) },
	'stone-pine': { file: 'coast', parts: tree('stone-pine', 0.02, 0.08, PINE) },
	cypress: { file: 'coast', parts: tree('cypress', 0.014, 0.05, PINE) },
	olive: { file: 'coast', parts: tree('olive', 0.02, 0.1) },
	'holm-oak': { file: 'coast', parts: tree('holm-oak', 0.016, 0.1) },
	oleander: { file: 'hedge', parts: tree('oleander', 0.015, 0.08) },
	fern: { file: 'ground', parts: [['fern', small(0.012, 0.3, GREEN), true]] },
	hosta: { file: 'ground', parts: [['hosta', small(0.008, 0.25, GREEN), true]] },
	flowers: { file: 'ground', parts: [['flowers', small(0.01, 0.2, [1, 1, 0.8]), true]] },
	shrub: { file: 'ground', parts: [['shrub', small(0.01, 0.2, GREEN), true]] },
	azalea: { file: 'garden', parts: mound('azalea', GREEN) },
	'autumn-clump': { file: 'garden', parts: mound('autumn-clump', GOLD) },
	juniper: { file: 'garden', parts: mound('rim-conifer', PINE) },
	'moss-cushion': {
		file: 'garden',
		parts: [['moss-cushion-body', { sway: 0, stiffness: 1, rustle: 0, roughness: 1 }, false]],
	},
} as const satisfies Record<string, { file: keyof typeof FILES; parts: readonly PlantPart[] }>;

/** A plant that a demo can stand. */
export type PlantName = keyof typeof PLANTS;

/** How a batch of plants draws. */
export interface PlantLook {
	/** False for plants whose shadows nobody sees. The default is true. */
	readonly shadows?: boolean;
	/** The farthest that a copy draws, in meters. */
	readonly reach?: number;
	/** The layers of the batch, as a 32-bit mask. */
	readonly layers?: number;
	/** A linear color that multiplies each copy's own. */
	readonly tint?: (stand: Stand) => readonly [number, number, number];
}

/** The loaded plants of a demo. */
export interface Flora<Name extends PlantName> {
	/** Stands copies of a plant, one batch for each of its parts. */
	stand(name: Name, stands: readonly Stand[], look?: PlantLook): InstanceBatch[];
	/** A plant's parts and their materials, for a demo that builds batches of its own. */
	parts(name: Name): readonly { readonly part: Part; readonly material: Material }[];
}

/**
 * Loads the plants that a demo names, with materials that sway in its wind. `closeBark` lays a scanned
 * picture of bark on the trunks that a camera passes within a few meters.
 */
export async function loadFlora<Name extends PlantName>(
	ctx: SketchContext,
	sway: Sway,
	names: readonly Name[],
	options: { readonly closeBark?: boolean } = {},
): Promise<Flora<Name>> {
	const files = [...new Set(names.map((name) => PLANTS[name].file))];
	const load = { anisotropy: 4 };
	const finders = new Map(
		await Promise.all(
			files.map(
				async (file) => [file, partsOf(await ctx.assets.loadGltf(FILES[file], load))] as const,
			),
		),
	);
	const bark = options.closeBark
		? await ctx.assets.loadTexture(BARK, { wrap: 'repeat', anisotropy: 8 })
		: undefined;
	const made = new Map<Name, readonly { part: Part; material: Material }[]>(
		names.map((name) => {
			const { file, parts } = PLANTS[name] as {
				file: keyof typeof FILES;
				parts: readonly PlantPart[];
			};
			const find = finders.get(file) as (node: string) => Part;
			return [
				name,
				parts.map(([node, look, cutout]) => {
					const part = find(node);
					const wooden = bark && node.endsWith('-wood');
					return {
						part,
						material: swayingPart(sway, part, wooden ? { ...look, bark } : look, cutout),
					};
				}),
			];
		}),
	);
	const parts = (name: Name) => made.get(name) ?? [];
	return {
		parts,
		stand(name, stands, look = {}) {
			return parts(name).map(({ part, material }) => {
				const batch = standPart(
					ctx,
					part,
					stands,
					material,
					look.shadows ?? true,
					look.tint ?? true,
				);
				if (look.reach !== undefined) batch.setDrawRange(0, look.reach);
				if (look.layers !== undefined) batch.setLayers(look.layers);
				return batch;
			});
		},
	};
}
