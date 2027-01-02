// The scanned objects of the island's square and lanes: the cafes' tables and chairs, chairs and
// benches by the doors, potted plants, planter boxes, iron lamps, barrels, crates, flowers and the
// church's door. They come from Poly Haven's CC0 models, which `island-objects.py` reduces and packs
// into one file, each with two lower levels of detail. The parts whose maps share one size draw with
// three shared texture arrays and one shader, so a square full of objects binds few textures.
//
// Each form stands as one instance batch for each of its materials, whatever the number of copies.
// A copy takes its own turn, size and tint from its place, so that no two neighbors look the same and
// every visit finds the same town.
import type { InstanceBatch, LoadGltfOptions, Material, SketchContext } from '@null3d/engine';
import { type Part, partsOf, type Stand, standPart } from '../../lib/blender-models';
import { hash01 } from '../../lib/compare-scene';
import { sampleUrl } from '../../lib/samples';
import { OBJECT_LAYERS } from './object-layers';

/** The one file that holds every object. */
export const OBJECTS_MODEL = sampleUrl('sources/showcase/island-objects/objects.glb');

/** Each form's parts, as `island-objects.py` names them. */
const FORMS = {
	'cafe-table': ['wood'],
	'cafe-chair': ['wood'],
	'door-chair': ['wood'],
	bench: ['wood'],
	fig: ['pot', 'leaves'],
	broadleaf: ['pot', 'leaves'],
	pot: ['clay'],
	box: ['wood'],
	lamp: ['body', 'glass'],
	'wall-lamp': ['body', 'glass'],
	'church-door': ['wood'],
	barrel: ['wood'],
	crate: ['wood'],
	'flowers-a': ['leaves'],
	'flowers-b': ['leaves'],
} as const;

/** The name of one form. */
export type ObjectForm = keyof typeof FORMS;

/** The loaded forms, each a list of its parts. */
export type Objects = Readonly<Record<ObjectForm, readonly Part[]>>;

/** The arrays that hold the maps of the layered parts: the color, the normal, and the roughness with the metal. */
export const OBJECT_ARRAYS = [
	sampleUrl('sources/showcase/island-objects/objects-color.ktx2'),
	sampleUrl('sources/showcase/island-objects/objects-normal.ktx2'),
	sampleUrl('sources/showcase/island-objects/objects-rough.ktx2'),
] as const;

type LayeredPart = (typeof OBJECT_LAYERS)[number];

/** The layered parts whose roughness map also says where bare metal shows. */
const METAL: ReadonlySet<LayeredPart> = new Set([
	'barrel-wood',
	'box-wood',
	'cafe-chair-wood',
	'cafe-table-wood',
	'crate-wood',
]);

/** The layered parts that the color's alpha cuts out, and that show both their sides. */
const CUT_OUT: ReadonlySet<LayeredPart> = new Set([
	'broadleaf-leaves',
	'fig-leaves',
	'flowers-b-leaves',
]);

const LAYERED_SURFACE = /* wgsl */ `
struct Uniforms {
    // The part's layer in the arrays.
    layer: f32,
    // 1 for a part whose roughness map holds its metal, and 0 for one with none.
    metal: f32,
}

var layerColor: texture_2d_array<f32>;
var layerNormal: texture_2d_array<f32>;
var layerRough: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let layer = i32(material.layer + 0.5);
    let color = textureSample(layerColor, layerColorSampler, input.uv, layer);
    let bump = textureSample(layerNormal, layerNormalSampler, input.uv, layer).xyz * 2.0 - 1.0;
    let rough = textureSample(layerRough, layerRoughSampler, input.uv, layer);
    s.baseColor *= color.rgb;
    s.alpha *= color.a;
    s.roughness *= rough.g;
    s.metalness = rough.b * material.metal;
    // The mesh has no tangents, so the ways that the picture runs over the surface come from how the
    // place and the coordinates change over the screen.
    let px = dpdx(input.worldPosition);
    let py = dpdy(input.worldPosition);
    let ux = dpdx(input.uv);
    let uy = dpdy(input.uv);
    let turned = select(-1.0, 1.0, ux.x * uy.y - ux.y * uy.x >= 0.0);
    let n = normalize(input.normal);
    var across = (px * uy.y - py * ux.y) * turned;
    var down = (py * ux.x - px * uy.x) * turned;
    across -= n * dot(n, across);
    down -= n * dot(n, down);
    let size = inverseSqrt(max(max(dot(across, across), dot(down, down)), 1e-20));
    // An image's rows run down, and its normals' green points up it.
    s.normal = normalize((across * bump.x - down * bump.y) * size + n * bump.z);
    return s;
}
`;

/** Loads the shared arrays, and returns the material of each layered part. */
async function loadLayers(
	{ assets, materials, quality }: SketchContext,
	load?: LoadGltfOptions,
): Promise<(part: string) => Material | undefined> {
	const plain = quality.governor.lowest;
	const made = new Map<string, Material>();
	if (plain) {
		// The cut-out leaf cards keep their leaves' shape by the color array's alpha, which the plain
		// tier does not load; the tier leaves those parts out rather than draw solid atlas quads.
		for (const part of OBJECT_LAYERS) {
			if (CUT_OUT.has(part)) continue;
			made.set(part, materials.standard({ vertexColors: true, roughness: 1 }));
		}
		return (part) => made.get(part);
	}
	// An array of layers arrives whole, so it takes the load's group and not its reduced first map.
	const tiled = { group: load?.group, wrap: 'repeat' } as const;
	const [layerColor, layerNormal, layerRough] = await Promise.all([
		assets.loadTexture(OBJECT_ARRAYS[0], tiled),
		assets.loadTexture(OBJECT_ARRAYS[1], tiled),
		assets.loadTexture(OBJECT_ARRAYS[2], tiled),
	]);
	for (const [layer, part] of OBJECT_LAYERS.entries())
		made.set(
			part,
			materials.shader({
				wgsl: LAYERED_SURFACE,
				vertexColors: true,
				roughness: 1,
				...(CUT_OUT.has(part) && { alphaMode: 'mask' as const, doubleSided: true }),
				uniforms: { layer, metal: METAL.has(part) ? 1 : 0 },
				textures: { layerColor, layerNormal, layerRough },
			}),
		);
	return (part) => made.get(part);
}

/**
 * The parts of `form` that the plain tier draws: all of them, less the cut-out leaf cards, whose
 * leaves need the color arrays' alpha that the tier does not load.
 */
export function objectParts(form: ObjectForm, plain: boolean): readonly string[] {
	const parts: readonly string[] = FORMS[form];
	return plain ? parts.filter((p) => !CUT_OUT.has(`${form}-${p}` as LayeredPart)) : parts;
}

/** Loads every form from the file. */
export async function loadObjects(ctx: SketchContext, load?: LoadGltfOptions): Promise<Objects> {
	const plain = ctx.quality.governor.lowest;
	const [prefab, layered] = await Promise.all([
		ctx.assets.loadGltf(OBJECTS_MODEL, load),
		loadLayers(ctx, load),
	]);
	const part = partsOf(prefab);
	return Object.fromEntries(
		Object.keys(FORMS).map((form) => [
			form,
			objectParts(form as ObjectForm, plain).map((p) => {
				const name = `${form}-${p}`;
				const found = part(name);
				return { ...found, material: layered(name) ?? found.material };
			}),
		]),
	) as unknown as Objects;
}

/** Where the copies of each form stand. */
export type ObjectPlaces = Partial<Record<ObjectForm, Stand[]>>;

/** The steps in a meter that tell two places apart. */
const PLACE_GRAIN = 1024;

/** A steady share from 0 to 1 for a place, which differs for each `salt`. */
export function placeShare(x: number, z: number, salt = 0): number {
	return hash01(Math.round(x * PLACE_GRAIN), Math.round(z * PLACE_GRAIN), salt);
}

/** Adds a copy of a form, sized by up to the share `vary` about its true size. */
function add(
	places: ObjectPlaces,
	form: ObjectForm,
	at: { x: number; y: number; z: number },
	yaw: number,
	size = 1,
	vary = 0.06,
): void {
	const own = 1 + (placeShare(at.x, at.z, 3) * 2 - 1) * vary;
	const stands = places[form] ?? [];
	places[form] = stands;
	stands.push({ x: at.x, y: at.y, z: at.z, yaw, size: size * own });
}

/** The height of a pot's soil and of a planter box's, where the flowers stand, at true size. */
const POT_SOIL = 0.17;
const BOX_SOIL = 0.3;
/** How much larger than its scan a clay pot stands, so that it reads beside a door. */
const POT_SIZE = 1.7;

/** Plants a clay pot with flowers. */
export function flowerPot(
	places: ObjectPlaces,
	at: { x: number; y: number; z: number },
	size = POT_SIZE,
): void {
	const own = placeShare(at.x, at.z, 5);
	add(places, 'pot', at, own * 6, size, 0);
	add(
		places,
		own > 0.5 ? 'flowers-a' : 'flowers-b',
		{ x: at.x, y: at.y + POT_SOIL * size, z: at.z },
		own * 11,
		own > 0.5 ? 0.62 * size : 0.55 * size,
		0,
	);
}

/** Groups three pots of different plants and sizes about a point. */
export function potGroup(places: ObjectPlaces, at: { x: number; y: number; z: number }): void {
	const turn = placeShare(at.x, at.z) * Math.PI * 2;
	const by = (angle: number, out: number) => ({
		x: at.x + Math.sin(turn + angle) * out,
		y: at.y,
		z: at.z + Math.cos(turn + angle) * out,
	});
	const tall = placeShare(at.x, at.z, 2) > 0.45;
	add(places, tall ? 'fig' : 'broadleaf', by(0, 0.34), turn * 3, tall ? 1.25 : 1.15, 0.12);
	add(places, tall ? 'broadleaf' : 'fig', by(2.2, 0.46), turn * 5, 0.9, 0.12);
	flowerPot(places, by(4.1, 0.46));
}

/** Plants a box with flowers along its length. */
export function plantBox(
	places: ObjectPlaces,
	at: { x: number; y: number; z: number },
	yaw: number,
): void {
	add(places, 'box', at, yaw, 1, 0);
	for (let k = 0; k < 3; k++) {
		const along = (k - 1) * 0.27;
		const spot = {
			x: at.x + Math.cos(yaw) * along,
			y: at.y + BOX_SOIL,
			z: at.z - Math.sin(yaw) * along,
		};
		const own = placeShare(spot.x, spot.z, 7);
		add(places, own > 0.6 ? 'flowers-b' : 'flowers-a', spot, own * 6, 0.75, 0.15);
	}
}

/** The front door of each kind of house: its offset from the house's middle, across and forward. */
export const DOORS: readonly (readonly [across: number, forward: number])[] = [
	[0, 3.8],
	[-2, 4.2],
	[-2, 4],
	[1, 3.8],
	[5.2, 3.6],
	[0, 4],
	[0, 1.5],
	[-1.8, 4],
	[2.6, 4],
	[0, 4],
	[0, 4.4],
	[0, 3.6],
	[-1.4, 4],
];

/** The most that the ground may rise or fall under a long piece from its middle to its end, in meters. */
const LEVEL = 0.05;

/** The room that a climbing plant's foot keeps to each side, in meters. */
const CLIMBER_ROOM = 0.6;

/** The size that brings the scan's tall chair to a common one, about a meter to the top of its back. */
const DOOR_CHAIR = 0.8;

/** A house as its doorstep reads it. */
export interface Doorstep {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly kind: number;
}

/**
 * Furnishes a house's front beside its door: pots at the door's sides, and by some doors a chair, a
 * bench, a planter box, a barrel or a crate, close to the wall. `ground` gives the height at a place.
 * `free` refuses a place, such as one on a road, and nothing stands in front of the house's `climber`.
 */
export function dressDoorstep(
	places: ObjectPlaces,
	lot: Doorstep,
	ground: (x: number, z: number) => number,
	free: (x: number, z: number) => boolean,
	climber?: { readonly across: number },
): void {
	const [across, forward] = DOORS[lot.kind] ?? [0, 4];
	const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
	const at = (u: number, out: number) => {
		const [lx, lz] = [across + u, forward + out];
		const [x, z] = [lot.x + lx * cos + lz * sin, lot.z - lx * sin + lz * cos];
		return { x, y: ground(x, z), z };
	};
	const own = (salt: number) => placeShare(lot.x, lot.z, salt);
	// A long piece stands only where the ground lies level under its whole length.
	const spot = (
		u: number,
		out: number,
		stand: (p: { x: number; y: number; z: number }) => void,
		reach = 0,
	) => {
		if (climber && Math.abs(across + u - climber.across) < CLIMBER_ROOM + reach) return;
		const p = at(u, out);
		if (!free(p.x, p.z)) return;
		const ends = [at(u - reach, out), at(u + reach, out)];
		if (reach > 0 && ends.some((end) => !free(end.x, end.z) || Math.abs(end.y - p.y) > LEVEL))
			return;
		stand(p);
	};
	const side = own(11) > 0.5 ? 1 : -1;
	spot(side * 1.15, 0.34, (p) =>
		own(12) > 0.35 ? add(places, 'fig', p, own(13) * 6, 1.1, 0.12) : flowerPot(places, p, 2),
	);
	spot(-side * 1.12, 0.3, (p) => flowerPot(places, p, 1.5 + own(14) * 0.5));
	const seat = own(15);
	if (seat < 0.4)
		spot(-side * 1.75, 0.42, (p) =>
			add(places, 'door-chair', p, lot.yaw + (own(16) - 0.5) * 0.5, DOOR_CHAIR),
		);
	else if (seat < 0.6) spot(-side * 2.1, 0.34, (p) => add(places, 'bench', p, lot.yaw, 1, 0), 0.6);
	else if (seat < 0.8) spot(-side * 2, 0.3, (p) => plantBox(places, p, lot.yaw), 0.5);
	else if (seat < 0.92) spot(side * 2.1, 0.45, (p) => add(places, 'barrel', p, own(17) * 6));
	else spot(side * 2.1, 0.4, (p) => add(places, 'crate', p, lot.yaw + 0.2));
}

/** Copies of these forms are too small or too low for their shadows to show, so they cast none. */
const NO_SHADOW: ReadonlySet<ObjectForm> = new Set(['flowers-a', 'flowers-b']);

/**
 * How far off each small form still draws, in meters. Past it a copy is at most two pixels tall in a
 * picture of common size. The lamps and the church's door draw at every distance.
 */
const REACH: Partial<Record<ObjectForm, number>> = {
	'flowers-a': 160,
	'flowers-b': 160,
	pot: 220,
	crate: 220,
	box: 220,
	bench: 380,
	'cafe-table': 380,
	'cafe-chair': 380,
	'door-chair': 380,
	barrel: 380,
	'wall-lamp': 380,
	broadleaf: 380,
	fig: 480,
};

/** Stands every form over its places, and returns the batches. */
export function standObjects(
	ctx: SketchContext,
	objects: Objects,
	places: ObjectPlaces,
): InstanceBatch[] {
	const made: InstanceBatch[] = [];
	for (const [form, stands] of Object.entries(places) as [ObjectForm, Stand[]][]) {
		if (stands.length === 0) continue;
		const reach = REACH[form];
		for (const part of objects[form]) {
			const batch = standPart(ctx, part, stands, part.material, !NO_SHADOW.has(form), (stand) => {
				// Sun and use fade each copy by its own amount, and warm some of them.
				const fade = 0.8 + placeShare(stand.x, stand.z, 21) * 0.2;
				const warm = placeShare(stand.x, stand.z, 22) * 0.08;
				return [fade, fade * (1 - warm * 0.5), fade * (1 - warm)];
			});
			if (reach !== undefined) batch.setDrawRange(0, reach);
			made.push(batch);
		}
	}
	return made;
}
