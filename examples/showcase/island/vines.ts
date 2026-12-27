// The bougainvillea of the island's houses: plants that climb some of the fronts and hang over their
// eaves or spread between their floors, plants that spill over the balconies, the roof frames and the
// verandas, and the bushes and shrubs of the town's yards. A script in the engine's repository builds
// the forms, `island-vines.py`, and each form is one batch of wood and one of leaves.
import type { LoadGltfOptions, SketchContext } from '@null3d/engine';
import {
	type Part,
	partsOf,
	type Stand,
	type SwayLook,
	standPart,
	swayingPart,
} from '../../lib/blender-models';
import { markPlant } from '../../lib/layers';
import { sampleUrl } from '../../lib/samples';
import type { Sway } from '../../lib/sway';
import { DOORS, placeShare } from './objects';
import { inOrder, type PerPreset, type PresetFit, type Thinned } from './preset-fit';

/** The file that holds every form of the plant. */
export const VINES_MODEL = sampleUrl('sources/showcase/island-vines/vines.glb');

const FORMS = ['wall-a', 'wall-b', 'eaves-a', 'eaves-b', 'spill', 'bush', 'shrub'] as const;
export type VineForm = (typeof FORMS)[number];

/** Every form's wood and leaves, and the petals that lie at a climber's foot. */
export interface Vines {
	readonly forms: Readonly<Record<VineForm, { readonly wood: Part; readonly leaves: Part }>>;
	readonly petals: Part;
}

/** Loads the plants. */
export async function loadVines({ assets }: SketchContext, load?: LoadGltfOptions): Promise<Vines> {
	const part = partsOf(await assets.loadGltf(VINES_MODEL, load));
	return {
		forms: Object.fromEntries(
			FORMS.map((form) => [
				form,
				{ wood: part(`vine-${form}-wood`), leaves: part(`vine-${form}-leaves`) },
			]),
		) as unknown as Vines['forms'],
		petals: part('vine-petals'),
	};
}

/** A house as its plants read it. */
export interface VineLot {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly kind: number;
}

/**
 * Where a climber may stand on each kind of house that has room for one, in the gap between a window's
 * shutter and the door: how far across the front, how far forward the wall lies, and whether the plant
 * climbs to low eaves or between two floors. The fronts that carry a balcony, an awning or an arcade
 * there have none.
 */
const CLIMBS: Partial<
	Record<
		number,
		{ readonly across: readonly number[]; readonly wall: number; readonly low: boolean }
	>
> = {
	0: { across: [1.72, -1.72], wall: 3.8, low: true },
	3: { across: [-1.66], wall: 3.8, low: false },
	10: { across: [1.66, -1.66], wall: 4.4, low: false },
	11: { across: [1.5, -1.5], wall: 3.6, low: true },
};
/** The share of the houses with room for a climber that have one. */
const CLIMB_SHARE = 0.72;
/** The most that the ground may lie over or under a house's own floor at a climber's foot, in meters. */
const FOOT_RISE = 0.6;
/** How far a climber's foot stands out from its wall, in meters. */
const VINE_FOOT = 0.36;

/** Where a house's climber stands, or undefined for a house without one. */
export function climberOf(
	lot: VineLot,
): { across: number; wall: number; low: boolean } | undefined {
	const room = CLIMBS[lot.kind];
	if (!room || placeShare(lot.x, lot.z, 41) > CLIMB_SHARE) return undefined;
	const { across, wall, low } = room;
	return {
		across: across[Math.floor(placeShare(lot.x, lot.z, 61) * across.length)] as number,
		wall,
		low,
	};
}

/** A rail or a beam that a plant spills over, in its house's own axes. */
interface Rail {
	readonly from: number;
	readonly to: number;
	readonly y: number;
	readonly z: number;
	/** The share of the rail's length that plants cover. */
	readonly cover: number;
}

const FLOOR = 3.05;
/** A balcony's flower box: its ends, the balcony's floor and the wall behind it. */
const box = (half: number, y: number, wall: number): Rail => ({
	from: -half + 0.3,
	to: half - 0.3,
	y: y + 1.1,
	z: wall + 0.95,
	cover: 0.8,
});
/** The front beam, the middle and the back beam of a timber frame whose top lies at a height. */
const frame = (from: number, to: number, back: number, front: number, y: number): Rail[] => [
	{ from, to, y: y + 0.22, z: front - 0.1, cover: 1 },
	{ from, to, y: y + 0.24, z: (front + back) / 2 + 0.35, cover: 0.62 },
	{ from, to, y: y + 0.24, z: back + 0.3, cover: 0.4 },
];

/** What each kind of house offers a plant to spill over. */
const RAILS: Partial<Record<number, readonly Rail[]>> = {
	1: [box(3.2, FLOOR, 4.2)],
	2: frame(2, 6.2, 1, 3.9, 2.3),
	3: frame(0.2, 4.4, -2.8, 3, 2 * FLOOR + 2.2),
	5: [{ from: -5.4, to: 5.4, y: FLOOR + 0.02, z: 6.6, cover: 0.62 }],
	6: [box(2.2, FLOOR, 1.5)],
	7: [box(3, FLOOR, 4)],
	10: [box(3.4, 2 * FLOOR, 4.4)],
	12: frame(0.3, 3.8, 0, 3.4, 2 * FLOOR + 2.2),
};
/** The length of rail that one spilling plant covers at true size, in meters. */
const SPILL = 2.1;

/** A plant of a yard or a roadside: its foot, its size and the plan's share it stands from. */
export interface YardPlant extends Thinned {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly scale: number;
}

/** A place of a vine form, with the share of the plan that its yard stands from. */
export type VineStand = Stand & Thinned;

/** The share of the yards' plants that flower, and the plan's size from which one is a group of three. */
const FLOWERING = 0.34;
const GROUP_FROM = 1.2;

/** The way to a door that no plant blocks: half its width, and how far out it runs, in meters. */
const WAY_HALF = 0.9;
const WAY_OUT = 3.2;

/** A yard's plant, moved sideways where it would stand before a door. */
function besideDoors(lots: readonly VineLot[], plant: YardPlant): YardPlant {
	for (const lot of lots) {
		const [dx, dz] = [plant.x - lot.x, plant.z - lot.z];
		if (dx * dx + dz * dz > 150) continue;
		const [door, front] = DOORS[lot.kind] ?? [0, 4];
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		const [u, v] = [dx * cos - dz * sin, dx * sin + dz * cos];
		const clear = WAY_HALF + plant.scale * 0.6;
		if (v < front - 0.5 || v > front + WAY_OUT || Math.abs(u - door) > clear) continue;
		const aside = door + (u < door ? -clear : clear);
		return {
			...plant,
			x: lot.x + aside * cos + v * sin,
			z: lot.z - aside * sin + v * cos,
		};
	}
	return plant;
}

/** Where every form stands: on the houses' fronts and rails, and in the yards. */
export function vinePlaces(
	lots: readonly VineLot[],
	yards: readonly YardPlant[],
	ground: (x: number, z: number) => number,
): { forms: Record<VineForm, VineStand[]>; petals: Stand[] } {
	const forms = Object.fromEntries(FORMS.map((form) => [form, []])) as unknown as Record<
		VineForm,
		VineStand[]
	>;
	const petals: Stand[] = [];
	for (const lot of lots) {
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		const at = (u: number, v: number) => ({
			x: lot.x + u * cos + v * sin,
			z: lot.z - u * sin + v * cos,
		});
		const climber = climberOf(lot);
		if (climber) {
			const foot = at(climber.across, climber.wall + VINE_FOOT);
			const y = ground(foot.x, foot.z);
			if (Math.abs(y - lot.y) < FOOT_RISE) {
				// The plant's low side hangs toward the door, which the front has nearer its middle.
				const form = `${climber.low ? 'eaves' : 'wall'}-${climber.across > 0 ? 'a' : 'b'}` as const;
				forms[form].push({ ...at(climber.across, climber.wall), y: lot.y, yaw: lot.yaw, size: 1 });
				petals.push({
					...foot,
					y: y + 0.01,
					yaw: lot.yaw,
					size: 0.85 + placeShare(lot.x, lot.z, 43) * 0.4,
				});
			}
		}
		for (const rail of RAILS[lot.kind] ?? []) {
			const count = Math.max(1, Math.round((rail.to - rail.from) / SPILL));
			const size = (rail.to - rail.from) / count / SPILL;
			for (let k = 0; k < count; k++) {
				const spot = at(rail.from + ((k + 0.5) / count) * (rail.to - rail.from), rail.z);
				if (placeShare(spot.x, spot.z, 44) > rail.cover) continue;
				forms.spill.push({
					...spot,
					y: lot.y + rail.y,
					yaw: lot.yaw,
					size: size * (0.9 + placeShare(spot.x, spot.z, 45) * 0.25),
				});
			}
		}
	}
	// A wide plant is a group of true-sized ones, so its leaves stay as small as its neighbors'.
	for (const yard of yards) {
		const { x, z, scale } = besideDoors(lots, yard);
		const y = x === yard.x && z === yard.z ? yard.y : ground(x, z) - 0.05;
		const form = placeShare(x, z, 46) < FLOWERING ? 'bush' : 'shrub';
		const count = scale > GROUP_FROM ? 3 : 1;
		const turn = placeShare(x, z, 47) * Math.PI * 2;
		for (let k = 0; k < count; k++) {
			const way = turn + (k / count) * Math.PI * 2;
			const out = count > 1 ? 0.38 * scale : 0;
			const [px, pz] = [x + Math.cos(way) * out, z + Math.sin(way) * out];
			forms[form].push({
				x: px,
				y: count > 1 ? ground(px, pz) - 0.1 : y,
				z: pz,
				yaw: way * 3,
				size: Math.min(scale, GROUP_FROM) * (0.8 + placeShare(px, pz, 48) * 0.35),
				from: yard.from,
			});
		}
	}
	return { forms, petals };
}

/** How the plant moves, where only its loose ends do, and the light that comes through its leaves. */
const WOOD: SwayLook = { sway: 0.03, stiffness: 1.5, rustle: 0, roughness: 1 };
const LEAVES: SwayLook = {
	sway: 0.03,
	stiffness: 1.5,
	rustle: 0.012,
	translucency: { share: 0.28, color: [0.34, 0.36, 0.2] },
};

/** How far from the camera a climbing plant's shadow draws, in meters. Past it, it covers few pixels. */
const SHADE_REACH = 130;

/**
 * Stands the plants over their places, near ones with their shadows and far ones without. The yard
 * plants draw the rows that the preset stands.
 */
export function standVines(
	ctx: SketchContext,
	sway: Sway,
	vines: Vines,
	places: ReturnType<typeof vinePlaces>,
	fit: PresetFit,
	share: PerPreset,
): void {
	for (const form of FORMS) {
		const yards = form === 'bush' || form === 'shrub';
		const stands = yards ? inOrder(places.forms[form]) : places.forms[form];
		if (stands.length === 0) continue;
		const { wood, leaves } = vines.forms[form];
		for (const [part, look, cutout] of [
			[wood, WOOD, false],
			[leaves, LEAVES, true],
		] as const) {
			const material = swayingPart(sway, part, look, cutout);
			for (const shadows of [true, false] as const) {
				const batch = markPlant(standPart(ctx, part, stands, material, shadows, true));
				batch.setDrawRange(
					shadows ? 0 : SHADE_REACH,
					shadows ? SHADE_REACH : Number.POSITIVE_INFINITY,
				);
				if (yards) fit.rows(batch, stands, share);
			}
		}
	}
	if (places.petals.length > 0)
		markPlant(standPart(ctx, vines.petals, places.petals, vines.petals.material, false));
}
