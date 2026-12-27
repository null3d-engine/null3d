// The island's houses: thirteen Mediterranean forms, one for each kind that the town plan's lots
// name. A script builds them in Blender (tools/samples/blender/island-houses.py), and the asset tool
// optimizes them, so they load as a developer ships models: quantized meshes and KTX2 textures. They
// live in the sample-assets repository, packed into one file.
//
// A form is a node for each material it uses, such as `house-balcony-walls` or `house-balcony-roof`,
// with two lower levels of detail. The town draws each node as one instance batch over the lots of
// its kind, so a form's hundreds of copies cost a few draw calls and each copy picks its own level.
// A plot keeps its approved footprint, height and yaw: every form stands at its kind's own extents,
// with the front toward +z, as the code-built house forms do.
import type { InstanceBatch, LoadGltfOptions, Material, SketchContext } from '@null3d/engine';
import { type Part, partsOf, type Stand, standPart } from '../../lib/blender-models';
import { sampleUrl } from '../../lib/samples';
import { type TownScans, townSurface, type WindowGlass, windowGlass } from './surfaces';

/** The parts that a house's file may hold. The walls and the roof are always there. */
export const HOUSE_PARTS = ['walls', 'trim', 'roof', 'timber', 'glass', 'paint'] as const;
export type HousePartName = (typeof HOUSE_PARTS)[number];

/** A house's parts. A form that has no shutters, trim or leaves leaves them out. */
export interface HouseParts {
	readonly walls: Part;
	readonly roof: Part;
	readonly trim: Part | undefined;
	readonly timber: Part | undefined;
	readonly glass: Part | undefined;
	readonly paint: Part | undefined;
}

/** The meters that one repeat of the walls' texture coordinates covers, as the script lays them. */
export const WALL_TILE = 1.8;

/** How high the ground's grass and earth climb the foot of a wall in open ground, in meters. */
export const FOOT_CLIMB = 0.16;

/** The materials that the houses share, one for each part that a scanned surface draws. */
export interface HouseLook {
	readonly plaster: Material;
	readonly rubble: Material;
	readonly trim: Material;
	readonly roof: Material;
	readonly timber: Material;
	readonly paint: Material;
	readonly glass: WindowGlass;
}

/** Makes the houses' shared materials from the town's scanned surfaces. */
export function houseLook(ctx: Pick<SketchContext, 'materials'>, scans: TownScans): HouseLook {
	return {
		plaster: townSurface(ctx, scans, 'plaster', {
			foot: WALL_TILE,
			stains: 0.35,
			bare: 0.1,
			// The floors' string courses and the eaves, which most of the houses share.
			ledges: [3.05, 6.1, 9.15, 12.2],
			relief: 1.4,
			drift: 0.3,
			climb: FOOT_CLIMB,
		}),
		rubble: townSurface(ctx, scans, 'rubble', {
			foot: WALL_TILE,
			stains: 0.4,
			hue: 0.7,
			climb: FOOT_CLIMB,
		}),
		trim: townSurface(ctx, scans, 'limestone', {
			hue: 0.4,
			drift: 0.4,
			foot: 1.2,
			stains: 0.9,
			climb: FOOT_CLIMB,
		}),
		roof: townSurface(ctx, scans, 'tile', { hue: 0.75, drift: 0.7, relief: 1.2 }),
		timber: townSurface(ctx, scans, 'boards', { tile: 1.2 }),
		paint: townSurface(ctx, scans, 'paint', { hue: 0.6, roughness: 0.75, planks: 14 }),
		glass: windowGlass(ctx),
	};
}

/** The colors of the plastered walls: whitewash most of all, with cream, ochre and pale rose. */
const PLASTERS = [
	[0.8, 0.775, 0.72],
	[0.82, 0.8, 0.755],
	[0.74, 0.67, 0.55],
	[0.79, 0.765, 0.71],
	[0.68, 0.53, 0.35],
	[0.81, 0.79, 0.74],
	[0.7, 0.55, 0.45],
] as const;
/** The tones of the bare stone walls. */
const STONES = [
	[0.52, 0.43, 0.31],
	[0.46, 0.4, 0.31],
	[0.56, 0.48, 0.36],
] as const;
/** The tones of the fired tiles: orange, brown, a pale old rose and a dark red. */
const TILES = [
	[0.5, 0.21, 0.1],
	[0.38, 0.17, 0.09],
	[0.55, 0.3, 0.18],
	[0.44, 0.19, 0.1],
	[0.5, 0.33, 0.24],
	[0.33, 0.13, 0.08],
	[0.52, 0.25, 0.12],
] as const;

/** One of a list's colors, by a house's place, so neighbors differ and each house keeps its own. */
function colorAt<T>(colors: readonly T[], { x, z }: Stand, salt: number): T {
	const h = Math.imul(Math.round(x * 8) * 73 + Math.round(z * 8) * 179 + salt, 2654435761) >>> 0;
	return colors[((h ^ (h >>> 15)) >>> 0) % colors.length] as T;
}

/** One form of house, and the plan's house kind that it stands. */
export interface HouseModel {
	readonly kind: number;
	readonly form: string;
	readonly parts: HouseParts;
}

/** A lot as the houses read it: its ground point, its turn and its kind. */
export interface HouseLot {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly kind: number;
}

/** The forms whose walls are bare stone. */
const STONE_FORMS: ReadonlySet<string> = new Set(['farm', 'veranda', 'block', 'cottage']);

/** The one file that holds every house form. */
export const HOUSES_MODEL = sampleUrl('sources/showcase/island-houses/houses.glb');

/**
 * Each house kind, as `kit.ts` numbers it, and the form that stands it. The forms cover a country
 * farmhouse, a villa, an L-shaped house, a roof terrace, a long arcade, a veranda, a courtyard, and
 * the town's balcony house, shop, loggia, stone block, cottage and roof terrace.
 */
export const HOUSE_MODELS: readonly { readonly kind: number; readonly form: string }[] = [
	{ kind: 0, form: 'farm' },
	{ kind: 1, form: 'villa' },
	{ kind: 2, form: 'wing' },
	{ kind: 3, form: 'terrace' },
	{ kind: 4, form: 'arcade' },
	{ kind: 5, form: 'veranda' },
	{ kind: 6, form: 'courtyard' },
	{ kind: 7, form: 'balcony' },
	{ kind: 8, form: 'shop' },
	{ kind: 9, form: 'loggia' },
	{ kind: 10, form: 'block' },
	{ kind: 11, form: 'cottage' },
	{ kind: 12, form: 'roof-terrace' },
];

/** The name of one part of one form in the file. */
export function partName(form: string, part: HousePartName): string {
	return `house-${form}-${part}`;
}

/** A part that the file may leave out, such as a house whose walls carry all its stone. */
function optionalPart(part: (name: string) => Part, name: string): Part | undefined {
	try {
		return part(name);
	} catch {
		return undefined;
	}
}

/**
 * Loads the forms from the file. A form without its walls or its roof is left out, so the town
 * keeps that kind's code-built house instead of a broken one.
 */
export async function loadHouses(
	{ assets }: SketchContext,
	load?: LoadGltfOptions,
): Promise<readonly (HouseModel | undefined)[]> {
	const part = partsOf(await assets.loadGltf(HOUSES_MODEL, load));
	return HOUSE_MODELS.map(({ kind, form }) => {
		const walls = optionalPart(part, partName(form, 'walls'));
		const roof = optionalPart(part, partName(form, 'roof'));
		if (!walls || !roof) return undefined;
		return {
			kind,
			form,
			parts: {
				walls,
				roof,
				trim: optionalPart(part, partName(form, 'trim')),
				timber: optionalPart(part, partName(form, 'timber')),
				glass: optionalPart(part, partName(form, 'glass')),
				paint: optionalPart(part, partName(form, 'paint')),
			},
		};
	});
}

/**
 * The stands of each house kind: the lots that name it, in the plan's order, ready for a form's
 * parts. A kind with no lots holds an empty list.
 */
export function standsByKind(
	lots: readonly HouseLot[],
	kinds: number,
): readonly (readonly Stand[])[] {
	const byKind: Stand[][] = Array.from({ length: kinds }, () => []);
	for (const lot of lots) {
		if (lot.kind < 0 || lot.kind >= kinds) continue;
		(byKind[lot.kind] as Stand[]).push({ x: lot.x, y: lot.y, z: lot.z, yaw: lot.yaw, size: 1 });
	}
	return byKind;
}

/**
 * Stands one form's parts over the stands of its kind, and returns their batches. A part that fails
 * takes back the batches already made, so a kind never half stands in its model form.
 */
export function standHouse(
	ctx: SketchContext,
	model: HouseModel,
	stands: readonly Stand[],
	look?: HouseLook,
): InstanceBatch[] {
	const made: InstanceBatch[] = [];
	const stone = STONE_FORMS.has(model.form);
	const materials: Partial<Record<HousePartName, Material>> = look
		? {
				walls: stone ? look.rubble : look.plaster,
				trim: look.trim,
				roof: look.roof,
				timber: look.timber,
				paint: look.paint,
				glass: look.glass,
			}
		: {};
	const colors: Partial<Record<HousePartName, readonly (readonly [number, number, number])[]>> = {
		walls: stone ? STONES : PLASTERS,
		roof: TILES,
	};
	try {
		for (const name of HOUSE_PARTS) {
			const part = model.parts[name];
			if (!part) continue;
			const palette = look && colors[name];
			// A part with no palette takes white, so all the parts share one set of the shader's builds.
			const colorOf = !palette || ((stand: Stand) => colorAt(palette, stand, name.length));
			made.push(standPart(ctx, part, stands, materials[name] ?? part.material, true, colorOf));
		}
	} catch (error) {
		for (const batch of made) batch.destroy();
		throw error;
	}
	return made;
}
