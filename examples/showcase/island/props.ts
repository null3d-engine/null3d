// The island's harbour and beach props: a sailing yacht, an open fishing boat, five boulders, a
// beach parasol, a sun lounger and a harbour bench. A script builds them in Blender
// (tools/samples/blender/island-props.py), and the asset tool optimizes them, so they load as a
// developer ships models: quantized meshes and KTX2 textures. They live in the sample-assets
// repository, packed into one file.
//
// A form is a node for each material it uses, such as `yacht-hull` or `rock-a-stone`, and the
// boats and boulders carry two lower levels of detail. The scene stands each node as one instance
// batch over its copies, so the harbour's boats and the coast's thousands of stones cost a few draw
// calls and each copy picks its own level. A boat's origin is its waterline, and every other
// form's origin is its ground point, with the front toward +z as the code-built kit forms have it.
import {
	type InstanceBatch,
	type LoadGltfOptions,
	type Material,
	quat,
	type SketchContext,
} from '@null3d/engine';
import {
	type Part,
	partsOf,
	placedTurned,
	type Stand,
	swayingPart,
} from '../../lib/blender-models';
import { sampleUrl } from '../../lib/samples';
import type { Sway } from '../../lib/sway';
import { placeShare } from './objects';

/** The parts that each form's file may hold, as `island-props.py` builds them. */
export const PROP_FORMS = {
	yacht: ['hull', 'deck', 'cabin', 'glass', 'rig', 'sail'],
	skiff: ['hull', 'wood', 'engine'],
	'rock-a': ['stone'],
	'rock-b': ['stone'],
	'rock-c': ['stone'],
	'rock-d': ['stone'],
	'rock-e': ['stone'],
	parasol: ['canvas', 'pole'],
	'parasol-striped': ['canvas', 'panel', 'pole'],
	lounger: ['frame', 'fabric'],
	'lounger-flat': ['frame', 'fabric'],
	towel: ['fabric'],
	bench: ['timber', 'iron'],
} as const;

/** Every form that the file carries. */
export type PropForm = keyof typeof PROP_FORMS;

/** A part name that some form builds. */
export type PropPartName = (typeof PROP_FORMS)[PropForm][number];

/** The boulder forms, in the file's order. */
export const ROCK_FORMS = ['rock-a', 'rock-b', 'rock-c', 'rock-d', 'rock-e'] as const;

/** The forms with two lower levels of detail: the large ones, and the beach's, which stand in hundreds. */
export const LEVELED_FORMS: readonly PropForm[] = [
	'yacht',
	'skiff',
	...ROCK_FORMS,
	'parasol',
	'parasol-striped',
	'lounger',
	'lounger-flat',
	'towel',
];

/** The one file that holds every prop. */
export const PROPS_MODEL = sampleUrl('sources/showcase/island-props/props.glb');

/** The two loungers of each parasol, one on each side of its pole, in the parasol's own frame. */
export const LOUNGER_OFFSETS = [
	{ x: -0.68, z: 0.12 },
	{ x: 0.68, z: 0.12 },
] as const;

/** One form's parts, as the file carries them. A lower level of a distant form may leave one out. */
export interface PropModel {
	readonly form: PropForm;
	readonly parts: Readonly<Partial<Record<PropPartName, Part>>>;
}

/** Every prop form, absent until its file lands. */
export interface Props {
	readonly yacht: PropModel | undefined;
	readonly skiff: PropModel | undefined;
	readonly rocks: readonly PropModel[];
	readonly parasol: PropModel | undefined;
	/** The parasol whose every second panel is of another cloth. */
	readonly stripedParasol: PropModel | undefined;
	readonly lounger: PropModel | undefined;
	/** The lounger with its back let down. */
	readonly flatLounger: PropModel | undefined;
	/** A towel that lies over a lounger's foot end and falls over its side. */
	readonly towel: PropModel | undefined;
	readonly bench: PropModel | undefined;
}

/** One form's parts, or undefined when a part that its form cannot stand without is missing. */
function readModel(
	part: (name: string) => Part,
	form: PropForm,
	required: readonly PropPartName[],
): PropModel | undefined {
	const parts: Partial<Record<PropPartName, Part>> = {};
	for (const name of PROP_FORMS[form]) {
		try {
			parts[name] = part(`${form}-${name}`);
		} catch {
			if (required.includes(name)) return undefined;
		}
	}
	return { form, parts };
}

/** Loads every prop form from the file. */
export async function loadProps({ assets }: SketchContext, load?: LoadGltfOptions): Promise<Props> {
	const part = partsOf(await assets.loadGltf(PROPS_MODEL, load));
	const rocks = ROCK_FORMS.flatMap((form) => {
		const model = readModel(part, form, ['stone']);
		return model ? [model] : [];
	});
	return {
		yacht: readModel(part, 'yacht', ['hull']),
		skiff: readModel(part, 'skiff', ['hull']),
		rocks,
		parasol: readModel(part, 'parasol', ['canvas', 'pole']),
		stripedParasol: readModel(part, 'parasol-striped', ['canvas', 'panel', 'pole']),
		lounger: readModel(part, 'lounger', ['frame', 'fabric']),
		flatLounger: readModel(part, 'lounger-flat', ['frame', 'fabric']),
		towel: readModel(part, 'towel', ['fabric']),
		bench: readModel(part, 'bench', ['timber', 'iron']),
	};
}

/** Where one copy of a prop stands: its foot or waterline, its turn and its size, and its tint. */
export interface PropStand extends Stand {
	/** A scale for each axis, for a copy that is flattened or stretched its own way. */
	readonly scale?: readonly [number, number, number];
	/** The row's tint, which multiplies its material. It needs the options' `tinted`. */
	readonly color?: readonly number[];
}

/** How far a parasol leans at most, in radians, and how much deeper than its neighbor's its pole goes. */
export const PARASOL_LEAN = 0.15;
const POLE_SUNK = 0.24;
/** The share of the parasols whose canvas is not their club's own, and those canvases' colors. */
const STRAY_SHARE = 0.18;
const STRAY_CANVASES = [
	[0.62, 0.3, 0.17],
	[0.26, 0.42, 0.5],
	[0.74, 0.62, 0.36],
] as const;

/** The dyes of the parasols' cloths, each as the light that shines through it: cream, orange and blue. */
const CLOTH_GLOWS = [
	[0.86, 0.72, 0.5],
	[0.84, 0.38, 0.2],
	[0.36, 0.6, 0.72],
] as const;

/** Which dye a parasol's color is, as its place among the glows. */
function dyeOf([red = 1, green = 1, blue = 1]: readonly number[]): number {
	if (blue > red) return 2;
	return red > green * 1.6 ? 1 : 0;
}

/** Parasols of one dye, and the light that shines through their cloth. */
export interface ParasolDye {
	readonly glow: readonly [number, number, number];
	readonly stands: readonly PropStand[];
}

/**
 * The parasols sorted by the dye of their cloth, without the dyes that none has. The light through
 * a cloth takes one color for each material, so each dye draws with its own.
 */
export function parasolDyes(stands: readonly PropStand[]): ParasolDye[] {
	return CLOTH_GLOWS.map((glow, dye) => ({
		glow,
		stands: stands.filter((stand) => dyeOf(stand.color ?? []) === dye),
	})).filter((group) => group.stands.length > 0);
}

/** How far a parasol's loose hem flutters for each meter a second of wind, in meters. */
const HEM_FLUTTER = 0.006;

/**
 * A parasol's cloth: one sheet that shows from both sides, with some of the sun shining through as
 * `glow`. The wind moves its hem between the ribs, which hold the rest of it.
 */
export function parasolCloth(sway: Sway, part: Part, glow: ParasolDye['glow']): Material {
	return swayingPart(
		sway,
		part,
		{
			sway: 0,
			stiffness: 1,
			rustle: HEM_FLUTTER,
			roughness: 0.9,
			translucency: { share: 0.35, color: glow },
		},
		false,
	);
}

/** The shares of the parasols in plain cream and in a dye that have two colors of cloth. */
const STRIPED_SHARE = { cream: 0.2, dyed: 0.55 } as const;

/**
 * The beach's parasols as the models that stand for them. Some have every second panel in natural
 * cloth beside their own color. `cloth` makes the material of a part under one dye.
 */
export function parasolModels(
	{ parasol, stripedParasol }: Pick<Props, 'parasol' | 'stripedParasol'>,
	stands: readonly PropStand[],
	cloth: (part: Part, glow: ParasolDye['glow']) => Material,
): ModelStanding[] {
	const canvas = parasol?.parts.canvas;
	if (!parasol || !canvas) return [];
	const natural = cloth(canvas, CLOTH_GLOWS[0]);
	return parasolDyes(stands).flatMap(({ glow, stands: dyed }) => {
		const cream = glow === CLOTH_GLOWS[0];
		const own = cream ? natural : cloth(canvas, glow);
		const share = cream ? STRIPED_SHARE.cream : STRIPED_SHARE.dyed;
		const striped = ({ x, z }: PropStand) =>
			stripedParasol !== undefined && placeShare(x, z, 219) < share;
		const options = { castShadows: true, tint: ['canvas'] as const };
		return [
			{
				model: parasol,
				stands: dyed.filter((stand) => !striped(stand)),
				options: { ...options, skins: { canvas: own } },
			},
			{
				model: stripedParasol ?? parasol,
				stands: dyed.filter(striped),
				options: { ...options, skins: { canvas: own, panel: natural } },
			},
		];
	});
}

/**
 * The parasols as people put them up: each pole goes into the sand by hand, so it stands at its own
 * height and leans its own way, and the sun has faded some canvases more than others.
 */
export function parasolStands(spots: readonly PropStand[]): PropStand[] {
	return spots.map((spot) => {
		const own = (channel: number) => placeShare(spot.x, spot.z, 211 + channel);
		const stray = own(0) < STRAY_SHARE ? STRAY_CANVASES[Math.floor(own(1) * 3)] : undefined;
		const faded = 0.76 + 0.3 * own(2);
		const [red = 1, green = 1, blue = 1] = stray ?? spot.color ?? [];
		const wide = 0.93 + 0.1 * own(3);
		return {
			...spot,
			y: spot.y - POLE_SUNK * own(5),
			yaw: spot.yaw + own(6) * Math.PI * 2,
			lean: PARASOL_LEAN * own(4),
			scale: [wide, 1, wide],
			color: [red, green, blue].map((part) => Math.min(1, part * faded)).concat(1),
		};
	});
}

/** How a prop's copies draw. */
export interface PropOptions {
	/**
	 * The material that every copy draws with, in place of the part's own, or a maker that builds
	 * one from the part, for a material that samples the part's own maps.
	 */
	readonly material?: Material | ((part: Part) => Material);
	/** Tints each copy with its row's color. Without it, every copy is white. */
	readonly tinted?: boolean;
	/**
	 * How far a copy stands below its row, in meters at a scale of 1, for a form whose origin is
	 * its base that takes a code-built form's place: a stone stands at the ground, while the
	 * code-built stone's origin lay above it.
	 */
	readonly drop?: number;
	/** False stops the copies casting shadows, as the boats and the stones do through clear water. */
	readonly castShadows?: boolean;
	readonly receiveShadows?: boolean;
	/** The layers every copy is on, as a 32-bit mask. The default, 1, is layer 0. */
	readonly layers?: number;
}

/**
 * The two loungers of each parasol spot, turned with the spot. A height gives the surface under
 * each lounger, so a lounger on a slope stands on its own ground rather than at the parasol's.
 */
export function loungerStands(
	spots: readonly {
		readonly x: number;
		readonly y: number;
		readonly z: number;
		readonly yaw: number;
	}[],
	height?: (x: number, z: number) => number,
): Stand[] {
	const stands: Stand[] = [];
	for (const spot of spots)
		for (const offset of LOUNGER_OFFSETS) {
			const [c, s] = [Math.cos(spot.yaw), Math.sin(spot.yaw)];
			const x = spot.x + offset.x * c + offset.z * s;
			const z = spot.z - offset.x * s + offset.z * c;
			stands.push({ x, y: height ? height(x, z) : spot.y, z, yaw: spot.yaw, size: 1 });
		}
	return stands;
}

/** The cushions' cloths, of which each parasol's pair shares one, and the towels'. */
const CUSHION_CLOTHS = [
	[0.93, 0.9, 0.82],
	[0.8, 0.68, 0.48],
	[0.4, 0.56, 0.64],
] as const;
const TOWEL_CLOTHS = [
	[0.72, 0.2, 0.13],
	[0.12, 0.42, 0.48],
	[0.88, 0.62, 0.2],
	[0.9, 0.88, 0.84],
] as const;
/** The shares of the loungers that lie flat, that lost their cushions and that carry a towel. */
const FLAT_SHARE = 0.2;
const BARE_SHARE = 0.13;
const TOWEL_SHARE = 0.24;
/** The share of the loungers that somebody turned toward the sun, and how far, in radians. */
const TURNED_SHARE = 0.14;
const TURNED_MOST = 0.55;

/** The loungers as a day at the beach leaves them, sorted by what stands at each place. */
export interface LoungerSets {
	readonly raised: readonly PropStand[];
	readonly flat: readonly PropStand[];
	/** The loungers of each kind that still have their cushions, tinted with their cloth. */
	readonly raisedCushions: readonly PropStand[];
	readonly flatCushions: readonly PropStand[];
	readonly towels: readonly PropStand[];
}

/** Sorts the loungers: some backs lie down, some cushions are gone, and some people left a towel. */
export function loungerSets(stands: readonly Stand[]): LoungerSets {
	const sets = {
		raised: [] as PropStand[],
		flat: [] as PropStand[],
		raisedCushions: [] as PropStand[],
		flatCushions: [] as PropStand[],
		towels: [] as PropStand[],
	};
	stands.forEach((stand, k) => {
		const own = (channel: number) => placeShare(stand.x, stand.z, 231 + channel);
		// A pair's two loungers follow each other in the list, and share the first one's cloth.
		const pair = stands[k - (k % LOUNGER_OFFSETS.length)] ?? stand;
		const cloth = placeShare(pair.x, pair.z, 239);
		const tint = CUSHION_CLOTHS[cloth < 0.5 ? 0 : cloth < 0.78 ? 1 : 2];
		const worn = 0.86 + 0.14 * own(0);
		const most = own(1) < TURNED_SHARE ? TURNED_MOST : 0.07;
		const placed = { ...stand, yaw: stand.yaw + most * (2 * own(2) - 1) };
		const cushioned = { ...placed, color: [...(tint ?? []).map((part) => part * worn), 1] };
		const flat = own(3) < FLAT_SHARE;
		(flat ? sets.flat : sets.raised).push(placed);
		if (own(4) < BARE_SHARE) return;
		(flat ? sets.flatCushions : sets.raisedCushions).push(cushioned);
		if (own(5) >= TOWEL_SHARE) return;
		const towel = TOWEL_CLOTHS[Math.floor(own(6) * TOWEL_CLOTHS.length)] ?? TOWEL_CLOTHS[0];
		sets.towels.push({ ...placed, color: [...towel, 1] });
	});
	return sets;
}

/** The beach's loungers with what lies on them, as the models that stand for them. */
export function loungerModels(
	{ lounger, flatLounger, towel }: Pick<Props, 'lounger' | 'flatLounger' | 'towel'>,
	stands: readonly Stand[],
): ModelStanding[] {
	if (!lounger) return [];
	const sets = loungerSets(stands);
	const low = flatLounger ?? lounger;
	const frame = { castShadows: true, parts: ['frame'] } as const;
	const cloth = { castShadows: true, parts: ['fabric'], tint: ['fabric'] } as const;
	return [
		{ model: lounger, stands: sets.raised, options: frame },
		{ model: low, stands: sets.flat, options: frame },
		{ model: lounger, stands: sets.raisedCushions, options: cloth },
		{ model: low, stands: sets.flatCushions, options: cloth },
		...(towel ? [{ model: towel, stands: sets.towels, options: cloth }] : []),
	];
}

/** Stands one part over its copies, each at its own place, turn, size and tint. */
export function standProp(
	{ scene }: SketchContext,
	part: Part,
	stands: readonly PropStand[],
	options: PropOptions = {},
): InstanceBatch {
	const material =
		typeof options.material === 'function' ? options.material(part) : options.material;
	const batch = scene.createInstances(part.mesh, stands.length, {
		material: material ?? part.material,
		// White changes no tint, and one row layout for every part keeps the shaders' builds few.
		colors: true,
		castShadows: options.castShadows ?? false,
		receiveShadows: options.receiveShadows ?? true,
		...(options.layers === undefined ? {} : { layers: options.layers }),
	});
	stands.forEach((stand, row) => {
		const drop = (options.drop ?? 0) * (stand.scale?.[1] ?? stand.size);
		const { position, rotation, scale } = placedTurned(
			part,
			[stand.x, stand.y - drop, stand.z],
			quat.fromEuler(quat.create(), stand.lean ?? 0, stand.yaw, 0, 'YXZ'),
			stand.size,
		);
		batch.positions.set(position, row * 3);
		batch.rotations.set(rotation, row * 4);
		if (stand.scale)
			batch.scales.set(
				[
					part.scale[0] * stand.scale[0],
					part.scale[1] * stand.scale[1],
					part.scale[2] * stand.scale[2],
				],
				row * 3,
			);
		else batch.scales.set(scale, row * 3);
		if (options.tinted && stand.color) batch.colors?.set(stand.color, row * 4);
	});
	batch.markDirty();
	return batch;
}

/** How a whole form stands. */
export interface ModelOptions extends PropOptions {
	/** The parts to stand. The default is every part that the file carries. */
	readonly parts?: readonly PropPartName[];
	/** The materials of the parts that do not draw with their file's own. */
	readonly skins?: Readonly<Partial<Record<PropPartName, Material>>>;
	/** The parts whose copies take a tint from their stands. */
	readonly tint?: readonly PropPartName[];
}

/**
 * Stands each part of a form over the same copies, and returns their batches. A part that fails
 * takes back the batches already made, so a form never half stands.
 */
export function standModel(
	ctx: SketchContext,
	model: PropModel,
	stands: readonly PropStand[],
	options: ModelOptions = {},
): InstanceBatch[] {
	const made: InstanceBatch[] = [];
	if (stands.length === 0) return made;
	try {
		for (const name of options.parts ?? PROP_FORMS[model.form]) {
			const part = model.parts[name];
			if (!part) continue;
			made.push(
				standProp(ctx, part, stands, {
					...options,
					tinted: (options.tint ?? []).includes(name),
					...(options.skins?.[name] && { material: options.skins[name] }),
				}),
			);
		}
		return made;
	} catch (error) {
		for (const batch of made) batch.destroy();
		throw error;
	}
}

/** Row arrays, which `standsOf` reads and a batch or a form of the town's kit provides. */
export interface PropSource {
	readonly count: number;
	readonly positions: Float32Array;
	readonly rotations: Float32Array;
	readonly scales: Float32Array;
	readonly colors: Float32Array | undefined;
}

/** What a model takes the place of: its rows, and the way to take it out. */
interface Replaceable extends PropSource {
	destroy(): void;
}

/**
 * A batch's rows as stands, so a model takes the batch's place at the same places, turns, scales
 * and tints. A copy's turn is about y, as the scene places every copy.
 */
export function standsOf(source: PropSource): PropStand[] {
	const stands: PropStand[] = [];
	for (let row = 0; row < source.count; row++) {
		const at = row * 3;
		const quaternion = row * 4;
		const yaw =
			2 * Math.atan2(source.rotations[quaternion + 1] ?? 0, source.rotations[quaternion + 3] ?? 0);
		const color = source.colors
			? ([
					source.colors[quaternion] ?? 1,
					source.colors[quaternion + 1] ?? 1,
					source.colors[quaternion + 2] ?? 1,
					source.colors[quaternion + 3] ?? 1,
				] as const)
			: undefined;
		stands.push({
			x: source.positions[at] ?? 0,
			y: source.positions[at + 1] ?? 0,
			z: source.positions[at + 2] ?? 0,
			yaw,
			size: 1,
			scale: [source.scales[at] ?? 1, source.scales[at + 1] ?? 1, source.scales[at + 2] ?? 1],
			...(color ? { color } : {}),
		});
	}
	return stands;
}

/** One model that takes a code-built batch's place, and where its copies stand. */
export interface ModelStanding {
	readonly model: PropModel;
	/** The rows to stand it over. The default is the code-built batch's own rows. */
	readonly stands?: readonly PropStand[];
	readonly options?: ModelOptions;
}

/**
 * Stands models over the copies of one code-built batch, at the batch's own rows, and then removes
 * the batch. A model that cannot stand leaves the code-built batch in place, so no form disappears.
 */
function replaceRows(
	ctx: SketchContext,
	kit: Replaceable,
	rows: readonly PropStand[],
	standings: readonly ModelStanding[],
): InstanceBatch[] {
	const made: InstanceBatch[] = [];
	try {
		for (const { model, stands, options } of standings)
			made.push(...standModel(ctx, model, stands ?? rows, options));
	} catch (error) {
		for (const batch of made) batch.destroy();
		throw error;
	}
	kit.destroy();
	return made;
}

/** Stands models over a code-built batch's own rows, and then removes the batch. */
export function replaceBatch(
	ctx: SketchContext,
	kit: Replaceable,
	standings: readonly ModelStanding[],
): InstanceBatch[] {
	return replaceRows(ctx, kit, standsOf(kit), standings);
}

/**
 * Stands several forms over the rows of one code-built batch in turn, and then removes the batch.
 * The breakwater's stones and the coast's rocks share a batch this way, each form taking a share
 * of the rows.
 */
export function replaceWithForms(
	ctx: SketchContext,
	models: readonly PropModel[],
	kit: Replaceable,
	options: ModelOptions = {},
): InstanceBatch[] {
	if (models.length === 0) return [];
	const rows = standsOf(kit);
	const shares: PropStand[][] = models.map(() => []);
	rows.forEach((stand, row) => {
		shares[row % models.length]?.push(stand);
	});
	return replaceRows(
		ctx,
		kit,
		rows,
		models.map((model, k) => ({ model, stands: shares[k] ?? [], options })),
	);
}
