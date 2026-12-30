// Bakes the island's far cards from the raw Blender models, before the optimizer packs them: one
// octahedral atlas pair for each plant, with the engine's own baker, so every GPU path draws the
// same pictures and a card lights from the normals that the bake stores. The atlases are written
// beside the models, in the sample-assets repository, and the scene loads them with
// `createImpostors`.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEAF_LIGHT } from '../../../examples/showcase/island/leaf-light';
import { decodeImage } from '../../../packages/cli/src/assets/images.js';
import { encodeSmallPng } from '../../../packages/cli/src/png.js';
import { CARD_PIXELS, planCards } from '../../../packages/engine/levels/cards.js';
import { IMPOSTOR_FILE_VERSION } from '../../../packages/impostors/src/atlas-file';
import {
	bakeImpostorAtlas,
	type ImpostorBakeMap,
	type ImpostorBakePart,
	type ImpostorLeafLight,
} from '../../../packages/impostors/src/bake';
import { type OctahedralAtlas, octahedralAtlas } from '../../../packages/impostors/src/octahedral';

/** The views that a plant's atlas holds unless it needs more: a five by five grid, 16 of them level. */
export const VIEWS = 25;
/**
 * The views of the plants that need more, by kind. A thin trunk under a crown of loose leaves looks
 * different from each side, so views that lie closer together keep the trunk thin and its foot on
 * the ground. Each step costs the atlas's memory and download.
 */
export const MORE_VIEWS: Readonly<Record<string, number>> = { 'stone-pine': 49, olive: 49 };
/**
 * The texels on each side of one view's cell. A plant's card stands 40 of `viewRows`' pixels tall at
 * its hand-over, and a cypress 90. A screen of two pixels to a CSS pixel draws them 80 and 180 pixels
 * tall, so there the cypress's card is magnified about 1.4 times at its swap, and looks softer than
 * its mesh (D-558).
 */
export const TEXELS = 128;
/**
 * The samples on each side of a texel. A leaf is a few centimetres across and a texel some ten
 * centimetres, so each texel keeps the share of the crown that covers it, as the mesh's own
 * filtered leaves draw it at the hand-over, instead of one leaf or one gap.
 */
export const SAMPLES = 4;
/**
 * How a plant's card takes the light. `occlusion` is the strength of the crown's own shading that the
 * bake adds to the colour, from 0 to 1: it darkens each texel by the share of the sky above it that
 * the crown blocks. `sunlit` is the share of their light that the leaves keep in the shade that they
 * throw on each other from the sun, which the shade of the sky does not hold. The default is 1.
 */
export interface CardLight {
	readonly occlusion: number;
	readonly sunlit?: number;
}

/** The light of a plant that sets none of its own. */
export const CARD_LIGHT: CardLight = { occlusion: 0.7 };
/**
 * The light of each plant that sets its own, by kind. Each value brings the mean light of the card, over
 * angles all around the plant, to its mesh's at a high and a low sun. The impostors page of the docs
 * gives the steps that find the value for a new plant. The values hold for the Island's own sun and
 * sky: a scene with less light from its sky needs values of its own.
 */
export const CARD_LIGHTS: Readonly<Record<string, CardLight>> = {
	// The leaves of loose crowns, the olive's and the oleander's, shade each other from the sun.
	olive: { occlusion: 0.85, sunlit: 0.7 },
	'stone-pine': { occlusion: 1 },
	cypress: { occlusion: 1 },
	'holm-oak': { occlusion: 0.8 },
	oleander: { occlusion: 0.85, sunlit: 0.8 },
};
/**
 * How far each occlusion ray reaches, as a share of the object's radius. The crown's own leaves lie
 * within half its radius of the middle, so a longer reach would read the trunk and the far side of
 * the crown as shelter.
 */
export const OCCLUSION_REACH = 0.5;

/**
 * The screen that the cards are baked for: the island camera's field of view and a 1080-pixel
 * view. The hand-over counts the pixels that thin the leaf cards, so it lands at the same share of
 * them on any screen, and the one baked card serves every preset.
 */
const DESIGN_FOV = 45;
const DESIGN_PIXELS = 1080;
/**
 * The height on the screen at which a plant hands its mesh over to its card. The bake stores the
 * crown and the map level that the mesh shows at this size, where the card's flatness cannot show.
 */
export const HAND_OVER_PIXELS = 40;

/** The file name of a plant's colour atlas, and of its surface atlas. */
export const colorName = (kind: string): string => `${kind}-card-color.png`;
export const surfaceName = (kind: string): string => `${kind}-card-surface.png`;

interface Gltf {
	accessors?: {
		bufferView?: number;
		byteOffset?: number;
		componentType: number;
		count: number;
		type: string;
		normalized?: boolean;
	}[];
	bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
	buffers?: { byteLength: number; uri?: string }[];
	nodes?: {
		name?: string;
		mesh?: number;
		matrix?: number[];
		translation?: number[];
		rotation?: number[];
		scale?: number[];
	}[];
	meshes?: { name?: string; primitives: Primitive[] }[];
	materials?: {
		name?: string;
		alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
		alphaCutoff?: number;
		doubleSided?: boolean;
		pbrMetallicRoughness?: { baseColorTexture?: { index: number }; roughnessFactor?: number };
	}[];
	textures?: { source?: number; sampler?: number }[];
	samplers?: { wrapS?: number; wrapT?: number }[];
	images?: { uri?: string; bufferView?: number; mimeType?: string }[];
}

interface Primitive {
	attributes: Record<string, number>;
	indices?: number;
	material?: number;
}

/** The components of an accessor as floats, element by element, without the start or the stride. */
function readFloats(json: Gltf, bin: Uint8Array, index: number): Float32Array {
	const accessor = json.accessors?.[index];
	if (!accessor) throw new Error(`the model has no accessor ${index}`);
	const view = json.bufferViews?.[accessor.bufferView ?? -1];
	if (!view) throw new Error(`accessor ${index} reads no buffer view`);
	const components = accessor.type === 'SCALAR' ? 1 : Number(accessor.type.slice(3));
	const size = componentTypeSize(accessor.componentType);
	const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
	const stride = view.byteStride ?? components * size;
	const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
	const scale = accessor.normalized ? 1 / maxOf(accessor.componentType) : 1;
	const out = new Float32Array(accessor.count * components);
	for (let i = 0; i < accessor.count; i++)
		for (let c = 0; c < components; c++)
			out[i * components + c] = readComponent(
				data,
				start + i * stride + c * size,
				accessor.componentType,
				scale,
			);
	return out;
}

/** One component of an accessor as a number, scaled where the accessor is normalized. */
function readComponent(data: DataView, at: number, componentType: number, scale: number): number {
	switch (componentType) {
		case 5126:
			return data.getFloat32(at, true);
		case 5125:
			return data.getUint32(at, true) * scale;
		case 5123:
			return data.getUint16(at, true) * scale;
		case 5121:
			return data.getUint8(at) * scale;
		case 5122:
			return data.getInt16(at, true) * scale;
		case 5120:
			return data.getInt8(at) * scale;
		default:
			throw new Error(`the model holds accessor component type ${componentType}`);
	}
}

function componentTypeSize(componentType: number): number {
	switch (componentType) {
		case 5126:
		case 5125:
		case 5122:
			return 4;
		case 5123:
			return 2;
		case 5121:
		case 5120:
			return 1;
		default:
			throw new Error(`the model holds accessor component type ${componentType}`);
	}
}

function maxOf(componentType: number): number {
	switch (componentType) {
		case 5121:
			return 255;
		case 5123:
			return 65_535;
		case 5120:
			return 127;
		case 5122:
			return 32_767;
		default:
			return 1;
	}
}

/** The JSON and the binary chunk of a binary glTF file. */
function readGlb(bytes: Uint8Array): { json: Gltf; bin: Uint8Array } {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const jsonLength = view.getUint32(12, true);
	const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as Gltf;
	const at = 20 + jsonLength;
	const bin =
		at + 8 <= bytes.length && view.getUint32(at + 4, true) === 0x004e4942
			? bytes.subarray(at + 8, at + 8 + view.getUint32(at, true))
			: new Uint8Array(0);
	return { json, bin };
}

type Mat16 = readonly [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
];

/** A node's transform, column-major, from its matrix or its translation, rotation and scale. */
function worldOf(node: NonNullable<Gltf['nodes']>[number]): Float32Array {
	if (node.matrix) return Float32Array.from(node.matrix);
	const [tx = 0, ty = 0, tz = 0] = node.translation ?? [];
	const [x = 0, y = 0, z = 0, w = 1] = node.rotation ?? [];
	const [sx = 1, sy = 1, sz = 1] = node.scale ?? [];
	const turn: [number, number, number, number, number, number, number, number, number] = [
		1 - 2 * (y * y + z * z),
		2 * (x * y + z * w),
		2 * (x * z - y * w),
		2 * (x * y - z * w),
		1 - 2 * (x * x + z * z),
		2 * (y * z + x * w),
		2 * (x * z + y * w),
		2 * (y * z - x * w),
		1 - 2 * (x * x + y * y),
	];
	return Float32Array.from([
		turn[0] * sx,
		turn[1] * sx,
		turn[2] * sx,
		0,
		turn[3] * sy,
		turn[4] * sy,
		turn[5] * sy,
		0,
		turn[6] * sz,
		turn[7] * sz,
		turn[8] * sz,
		0,
		tx,
		ty,
		tz,
		1,
	]);
}

/** Moves positions by a transform, and turns normals by its rotation. */
function moved(matrix: Float32Array, positions: Float32Array): Float32Array {
	const m = matrix as unknown as Mat16;
	const out = new Float32Array(positions.length);
	for (let i = 0; i < positions.length; i += 3) {
		const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]] as [
			number,
			number,
			number,
		];
		out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
		out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
		out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
	}
	return out;
}

/** Turns normals by a transform's rotation. */
function turned(matrix: Float32Array, normals: Float32Array): Float32Array {
	const m = matrix as unknown as Mat16;
	const out = new Float32Array(normals.length);
	for (let i = 0; i < normals.length; i += 3) {
		const [x, y, z] = [normals[i], normals[i + 1], normals[i + 2]] as [number, number, number];
		out[i] = m[0] * x + m[4] * y + m[8] * z;
		out[i + 1] = m[1] * x + m[5] * y + m[9] * z;
		out[i + 2] = m[2] * x + m[6] * y + m[10] * z;
	}
	return out;
}

/** glTF's clamp-to-edge wrap. */
const CLAMP_TO_EDGE = 33071;

/**
 * A texture as a bake's map: its image, decoded from the PNG it holds, and how its sampler reads a
 * place past the image. A texture without a sampler repeats, as glTF says.
 */
function pictureOf(json: Gltf, bin: Uint8Array, texture: number): ImpostorBakeMap | undefined {
	const { source, sampler } = json.textures?.[texture] ?? {};
	const image = source === undefined ? undefined : json.images?.[source];
	if (!image) return undefined;
	if (image.uri)
		throw new Error(`image ${source} is stored outside the model, which a build does not write`);
	const view = json.bufferViews?.[image.bufferView ?? -1];
	if (!view) throw new Error(`image ${source} reads no buffer view`);
	const bytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
	const { width, height, data } = decodeImage(bytes, image.mimeType ?? 'image/png');
	const { wrapS, wrapT } = json.samplers?.[sampler ?? -1] ?? {};
	return wrapS === CLAMP_TO_EDGE && wrapT === CLAMP_TO_EDGE
		? { width, height, data }
		: { width, height, data, wrap: 'repeat', tiles: 1 };
}

/** A coverage map whose blue holds the picture's alpha, which the bake reads for a cut-out part. */
function coverageOf(picture: ImpostorBakeMap): ImpostorBakeMap {
	const data = new Uint8Array(picture.width * picture.height * 4);
	for (let i = 0; i < picture.width * picture.height; i++) {
		const alpha = picture.data[i * 4 + 3] as number;
		data[i * 4] = alpha;
		data[i * 4 + 1] = alpha;
		data[i * 4 + 2] = alpha;
		data[i * 4 + 3] = 255;
	}
	return { ...picture, data };
}

/**
 * The plants of a model: each one's full leaves part and wood part, by the plant's name. The lower
 * levels draw the same crown with fewer cards, so a card baked from the full plant matches the mesh
 * that it takes over from at every preset.
 */
function plantsOf(json: Gltf): Map<string, { leaves: number; wood: number }> {
	const plants = new Map<string, { leaves: number; wood: number }>();
	const byName = new Map<string, number>();
	json.nodes?.forEach((node, index) => {
		if (node.name) byName.set(node.name, index);
	});
	for (const kind of new Set(
		[...byName.keys()]
			.map((name) => name.slice(0, name.lastIndexOf('-')))
			.filter((name) => byName.has(`${name}-leaves`) && byName.has(`${name}-wood`)),
	)) {
		const leaves = byName.get(`${kind}-leaves`);
		const wood = byName.get(`${kind}-wood`);
		if (leaves !== undefined && wood !== undefined) plants.set(kind, { leaves, wood });
	}
	return plants;
}

/** One part of a bake: its arrays in the plant's frame, and what colours it and cuts it out. */
function partOf(
	json: Gltf,
	bin: Uint8Array,
	nodeIndex: number,
): {
	positions: Float32Array;
	normals: Float32Array | undefined;
	uvs: Float32Array | undefined;
	colors: Float32Array | undefined;
	indices: ArrayLike<number>;
	color: ImpostorBakeMap | undefined;
	coverage: ImpostorBakeMap | undefined;
	alphaCutoff: number | undefined;
	doubleSided: boolean;
	roughness: number;
} {
	const node = json.nodes?.[nodeIndex];
	const primitive = json.meshes?.[node?.mesh ?? -1]?.primitives[0];
	if (!node || !primitive) throw new Error(`node ${nodeIndex} draws no mesh`);
	const matrix = worldOf(node);
	const material =
		primitive.material === undefined ? undefined : json.materials?.[primitive.material];
	const pictureIndex = material?.pbrMetallicRoughness?.baseColorTexture?.index;
	const picture = pictureIndex === undefined ? undefined : pictureOf(json, bin, pictureIndex);
	const cutOut = material?.alphaMode === 'MASK';
	const normalAt = primitive.attributes.NORMAL;
	const positions = moved(matrix, readFloats(json, bin, primitive.attributes.POSITION ?? -1));
	return {
		positions,
		normals: normalAt === undefined ? undefined : turned(matrix, readFloats(json, bin, normalAt)),
		uvs:
			primitive.attributes.TEXCOORD_0 === undefined
				? undefined
				: readFloats(json, bin, primitive.attributes.TEXCOORD_0),
		colors:
			primitive.attributes.COLOR_0 === undefined
				? undefined
				: readFloats(json, bin, primitive.attributes.COLOR_0),
		indices:
			primitive.indices === undefined
				? sequence(positions.length / 3)
				: readFloats(json, bin, primitive.indices),
		color: picture,
		// A cut-out's alpha is its coverage; an opaque part covers every texel it draws.
		coverage: cutOut && picture ? coverageOf(picture) : undefined,
		alphaCutoff: cutOut ? (material?.alphaCutoff ?? 0.5) : undefined,
		doubleSided: material?.doubleSided === true,
		roughness: material?.pbrMetallicRoughness?.roughnessFactor ?? 1,
	};
}

/** The indices from zero, which a part without an index accessor draws its vertices in. */
function sequence(vertices: number): Uint32Array {
	const out = new Uint32Array(vertices);
	for (let i = 0; i < vertices; i++) out[i] = i;
	return out;
}

/** The smallest and largest corner of some positions. */
function boundsOf(...lists: readonly Float32Array[]): {
	min: [number, number, number];
	max: [number, number, number];
} {
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (const positions of lists)
		for (let i = 0; i < positions.length; i += 3)
			for (let axis = 0; axis < 3; axis++) {
				const value = positions[i + axis] as number;
				if (value < (min[axis] as number)) min[axis] = value;
				if (value > (max[axis] as number)) max[axis] = value;
			}
	return { min, max };
}

/** What a plant's bake gave: the card's size, its room, its hand-over and the pictures' files. */
export interface BakedCard {
	readonly kind: string;
	readonly seconds: number;
	readonly distance: number;
	readonly size: readonly [number, number];
	readonly room: number;
	readonly depth: number;
	readonly offset: readonly [number, number, number];
	readonly roughness: number;
	readonly color: string;
	readonly surface: string;
	readonly textureBytes: number;
}

/**
 * The look of a plant's leaves for their part: the light that they let through, as the plant's mesh
 * draws with it, and `sunlit`, the share that they keep of that light and of their own color.
 */
function leafLook(
	kind: string,
	sunlit: number,
): Pick<ImpostorBakePart, 'tint' | 'diffuseTransmission' | 'diffuseTransmissionColor'> {
	const light = Object.entries(LEAF_LIGHT).find(([name]) => name === kind)?.[1];
	return {
		tint: [sunlit, sunlit, sunlit],
		...(light && {
			diffuseTransmission: light.share * sunlit,
			diffuseTransmissionColor: light.color,
		}),
	};
}

/**
 * The smallest level of its leaf map that a plant's card bakes from, for a plant whose leaves are too
 * narrow for the level that the hand-over distance gives. The small levels average such leaves away
 * and keep the broad flowers beside them, so the card would lose its green.
 */
const SMALLEST_LEAF_MAP: Readonly<Record<string, number>> = { oleander: 4 };

/** Where a model's cards' sizes and rooms are written, for the scene to stand its cards with. */
export const cardsName = (model: string): string => `${model}-cards.json`;

/**
 * The distance at which a plant `top` meters tall covers {@link HAND_OVER_PIXELS} pixels of the
 * design view, by the impostors package's own hand-over rule: the swap lands at one screen size
 * whatever the plant and the screen.
 */
function handOverOf(top: number): number {
	return (top * DESIGN_PIXELS) / (2 * Math.tan((DESIGN_FOV * Math.PI) / 360) * HAND_OVER_PIXELS);
}

/**
 * The share of the leaves' cards that the mesh keeps at `distance`, by the engine's rule: the
 * square of the distance at which a median card covers the quality setting's pixels, over the
 * distance, from the plan's floor up to 1.
 */
function keepShare(plan: { size: number; floor: number }, distance: number): number {
	const cards = DESIGN_PIXELS / Math.tan((DESIGN_FOV * Math.PI) / 360) / (2 * CARD_PIXELS);
	const ratio = (plan.size * cards) / distance;
	return Math.min(1, Math.max(plan.floor, ratio * ratio));
}

/**
 * The smaller texture level that a part's map reaches at `distance`, where its texels cover a
 * screen pixel: the map's texels for a meter of its surface, over the meters that a pixel spans.
 */
function mapMip(part: ReturnType<typeof partOf>, distance: number): number {
	const map = part.color;
	const uvs = part.uvs;
	if (!map || !uvs) return 0;
	const { positions, indices } = part;
	let world = 0;
	let texels = 0;
	for (let t = 0; t < indices.length; t += 3) {
		const [a, b, c] = [indices[t] as number, indices[t + 1] as number, indices[t + 2] as number];
		const ab = [0, 1, 2].map(
			(k) => (positions[b * 3 + k] as number) - (positions[a * 3 + k] as number),
		);
		const ac = [0, 1, 2].map(
			(k) => (positions[c * 3 + k] as number) - (positions[a * 3 + k] as number),
		);
		const crossX = (ab[1] as number) * (ac[2] as number) - (ab[2] as number) * (ac[1] as number);
		const crossY = (ab[2] as number) * (ac[0] as number) - (ab[0] as number) * (ac[2] as number);
		const crossZ = (ab[0] as number) * (ac[1] as number) - (ab[1] as number) * (ac[0] as number);
		world += Math.hypot(crossX, crossY, crossZ) / 2;
		const u = (uvs[b * 2] as number) - (uvs[a * 2] as number);
		const v = (uvs[b * 2 + 1] as number) - (uvs[a * 2 + 1] as number);
		const w = (uvs[c * 2] as number) - (uvs[a * 2] as number);
		const z = (uvs[c * 2 + 1] as number) - (uvs[a * 2 + 1] as number);
		texels += (Math.abs(u * z - w * v) / 2) * map.width * map.height;
	}
	const texelsPerMeter = Math.sqrt(texels / Math.max(world, 1e-12));
	const metersPerPixel = (2 * distance * Math.tan((DESIGN_FOV * Math.PI) / 360)) / DESIGN_PIXELS;
	return Math.max(0, Math.log2(texelsPerMeter * metersPerPixel));
}

/**
 * Bakes each plant of a raw Blender model from its full leaves and wood, and writes the two atlases
 * and the cards' figures into `out`. A plant's card is baked at the share of its leaf cards and the
 * texture level that its mesh shows where it stands {@link HAND_OVER_PIXELS} pixels tall, so one
 * card serves every screen and quality preset.
 */
export async function bakeCards(rawGlb: string, out: string, model: string): Promise<BakedCard[]> {
	const { json, bin } = readGlb(new Uint8Array(readFileSync(rawGlb)));
	const plants = plantsOf(json);
	const made: BakedCard[] = [];
	const figures: {
		version: number;
		species: Record<
			string,
			{
				atlas: OctahedralAtlas;
				size: [number, number];
				room: number;
				depth: number;
				offset: [number, number, number];
				roughness: number;
				leafLight?: ImpostorLeafLight;
			}
		>;
	} = { version: IMPOSTOR_FILE_VERSION, species: {} };
	for (const [kind, nodes] of plants) {
		if (nodes.leaves < 0 || nodes.wood < 0) continue;
		const leaves = partOf(json, bin, nodes.leaves);
		const wood = partOf(json, bin, nodes.wood);
		const bounds = boundsOf(leaves.positions, wood.positions);
		// The distance at which the plant stands the hand-over size in the design view, where its
		// mesh hands over to its card.
		const distance = handOverOf(bounds.max[1]);
		// The leaves' card plan, so the bake can show the crown that the mesh shows where it hands
		// over to the card. The plan is the engine's own, over the same positions.
		const plan = planCards(leaves.positions, Uint32Array.from(leaves.indices));
		const keep = plan ? keepShare(plan, distance) : 1;
		const leafMip = Math.min(
			mapMip(leaves, distance),
			SMALLEST_LEAF_MAP[kind] ?? Number.POSITIVE_INFINITY,
		);
		const woodMip = mapMip(wood, distance);
		const { occlusion, sunlit = 1 } = CARD_LIGHTS[kind] ?? CARD_LIGHT;
		const atlas = octahedralAtlas(MORE_VIEWS[kind] ?? VIEWS);
		const started = performance.now();
		const bake = bakeImpostorAtlas({
			atlas,
			texels: TEXELS,
			samples: SAMPLES,
			parts: [
				{
					...leaves,
					...leafLook(kind, sunlit),
					...(plan && { records: plan.record }),
					mip: leafMip,
				},
				{ ...wood, mip: woodMip },
			],
			keep,
			occlusion,
			occlusionReach: OCCLUSION_REACH,
			min: bounds.min,
			max: bounds.max,
		});
		const seconds = (performance.now() - started) / 1000;
		const color = join(out, colorName(kind));
		const surface = join(out, surfaceName(kind));
		writeFileSync(color, encodeSmallPng(bake.color));
		writeFileSync(surface, encodeSmallPng(bake.surface));
		const textureBytes = bake.color.width * bake.color.height * 8;
		figures.species[kind] = {
			atlas,
			size: [...bake.size],
			room: bake.room,
			depth: bake.depth,
			offset: [...bake.offset],
			roughness: bake.roughness,
			...(bake.leafLight && { leafLight: bake.leafLight }),
		};
		made.push({
			kind,
			seconds,
			distance,
			size: bake.size,
			room: bake.room,
			depth: bake.depth,
			offset: bake.offset,
			roughness: bake.roughness,
			color,
			surface,
			textureBytes,
		});
		console.log(
			`${kind} card: ${bake.color.width}x${bake.color.height} texels, ` +
				`${(textureBytes / 1024 / 1024).toFixed(2)} MB of texture, card ` +
				`${bake.size[0].toFixed(1)} x ${bake.size[1].toFixed(1)} m, room ${bake.room.toFixed(2)}, ` +
				`hand-over ${distance.toFixed(1)} m, keep ${keep.toFixed(2)}, mip ${leafMip.toFixed(1)}, ` +
				`baked in ${seconds.toFixed(2)} s`,
		);
	}
	writeFileSync(join(out, cardsName(model)), `${JSON.stringify(figures, null, '\t')}\n`);
	return made;
}
