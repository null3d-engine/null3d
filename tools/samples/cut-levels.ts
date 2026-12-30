// Encodes the maps of leaves and cards in packed sample models again, so that each mip level keeps
// the share of the map that the material's alpha cutoff keeps at the full size. The asset tool does
// this for every model that it optimizes. This script repairs a packed model whose source images are
// not at hand: it starts from each map's stored top level, and leaves every other byte as it is.
//   bun tools/samples/cut-levels.ts <folder of the models> <output folder>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cutCover } from '../../packages/cli/src/assets/cut-levels.js';
import { decodeKtx2, encodePixels, ktx2Size } from '../../packages/cli/src/assets/encoder.js';
import { basisCodec } from '../../packages/cli/src/assets/textures.js';
import { writeGlb } from './blender/build';

/**
 * The showcase maps whose smaller levels lose cover under their cutoff, by model. The others keep
 * theirs, or the scene draws them another way: the garden's tufts blend, and the material of the
 * pines' needles and of the rim's needles grows the alpha itself.
 */
export const CUT_MAPS: Readonly<Record<string, readonly string[]>> = {
	'island/trees.glb': ['olive-leaves', 'cypress-leaves', 'holm-oak-leaves', 'stone-pine-leaves'],
	'island/shrubs.glb': ['oleander-leaves'],
	'island-shade-tree/shade-tree.glb': ['shade-tree-leaves-color'],
	'creek/plants.glb': ['flowers'],
	'creek-maples/maples.glb': ['maple-leaves'],
};

interface Place {
	buffer?: number;
	byteOffset?: number;
	byteLength: number;
}

interface Packed {
	images?: { name?: string; bufferView?: number }[];
	textures?: { source?: number; extensions?: { KHR_texture_basisu?: { source: number } } }[];
	materials?: {
		alphaMode?: string;
		alphaCutoff?: number;
		pbrMetallicRoughness?: {
			baseColorTexture?: { index: number };
			baseColorFactor?: readonly number[];
		};
	}[];
	bufferViews?: (Place & { extensions?: { EXT_meshopt_compression?: Place } })[];
	buffers?: { byteLength: number }[];
}

/** The alphas at which masked materials cut each image that they alone read as their base color. */
function cutImages(json: Packed): Map<number, number[]> {
	const cutoffs = new Map<number, number[]>();
	const others = new Set<number>();
	const visit = (
		value: unknown,
		key: string,
		material: NonNullable<Packed['materials']>[number],
	) => {
		if (typeof value !== 'object' || value === null) return;
		const index = (value as { index?: number }).index;
		const texture = key.endsWith('Texture') && index !== undefined && json.textures?.[index];
		if (texture) {
			const image = texture.extensions?.KHR_texture_basisu?.source ?? texture.source;
			if (image === undefined) return;
			const factor = material.pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1;
			const cutoff = (material.alphaCutoff ?? 0.5) / factor;
			if (key === 'baseColorTexture' && material.alphaMode === 'MASK' && cutoff > 0 && cutoff <= 1)
				cutoffs.set(image, [...new Set([...(cutoffs.get(image) ?? []), cutoff])]);
			else others.add(image);
		}
		for (const [name, inner] of Object.entries(value)) visit(inner, name, material);
	};
	for (const material of json.materials ?? []) visit(material, '', material);
	for (const image of others) cutoffs.delete(image);
	return cutoffs;
}

/**
 * A packed binary glTF file with the named images encoded again, each a map that an alpha cutoff
 * cuts, and lines that give the share that the cut keeps of each level, before and after.
 */
export async function cutModel(
	glb: Uint8Array,
	names: readonly string[],
): Promise<{ glb: Uint8Array; lines: string[] }> {
	const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	const jsonLength = view.getUint32(12, true);
	const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Packed;
	const bin = glb.subarray(
		28 + jsonLength,
		28 + jsonLength + view.getUint32(20 + jsonLength, true),
	);
	const views = json.bufferViews ?? [];
	const fresh = new Map<number, Uint8Array>();
	const lines: string[] = [];
	const cutoffs = cutImages(json);
	for (const name of names) {
		const image = (json.images ?? []).findIndex((found) => found.name === name);
		const cuts = cutoffs.get(image);
		const bufferView = json.images?.[image]?.bufferView;
		const place = bufferView === undefined ? undefined : views[bufferView];
		if (cuts === undefined || bufferView === undefined || !place)
			throw new Error(`the model holds no image ${name} that masked materials alone read`);
		const at = place.byteOffset ?? 0;
		const before = bin.slice(at, at + place.byteLength);
		const codec = basisCodec(before);
		if (!codec) throw new Error(`${name} holds no Basis Universal data`);
		const after = await encodePixels(await decodeKtx2(before), 'color', codec, true, cuts);
		fresh.set(bufferView, after);
		const levels = Math.log2(Math.max(...ktx2Size(before))) + 1;
		const covers = async (ktx2: Uint8Array) => {
			const shares: string[] = [];
			for (let level = 0; level < levels; level++)
				shares.push(cutCover(await decodeKtx2(ktx2, level), cuts[0] as number).toFixed(3));
			return shares.join(' ');
		};
		lines.push(
			`  ${name}: ${before.length} to ${after.length} bytes`,
			`    before ${await covers(before)}`,
			`    after  ${await covers(after)}`,
		);
	}
	// Every range of the binary chunk moves up as one, in its order, so the new file has no holes.
	const places = views.flatMap((v, k) => {
		const packed = v.extensions?.EXT_meshopt_compression;
		return packed ? [{ place: packed, k: -1 }] : [{ place: v as Place, k }];
	});
	places.sort((a, b) => (a.place.byteOffset ?? 0) - (b.place.byteOffset ?? 0));
	const parts: Uint8Array[] = [];
	let length = 0;
	for (const { place, k } of places) {
		if ((place.buffer ?? 0) !== 0) throw new Error('a packed model holds its data in one buffer');
		const at = place.byteOffset ?? 0;
		const bytes = fresh.get(k) ?? bin.subarray(at, at + place.byteLength);
		const gap = (8 - (length % 8)) % 8;
		parts.push(new Uint8Array(gap), bytes);
		place.byteOffset = length + gap;
		place.byteLength = bytes.length;
		length += gap + bytes.length;
	}
	const merged = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		merged.set(part, at);
		at += part.length;
	}
	const buffer = json.buffers?.[0];
	if (buffer) buffer.byteLength = length;
	return { glb: writeGlb(json as Parameters<typeof writeGlb>[0], merged), lines };
}

if (import.meta.main) {
	const [from, to] = process.argv.slice(2);
	if (!from || !to) throw new Error('give the folder of the models and the output folder');
	for (const [name, maps] of Object.entries(CUT_MAPS)) {
		const source = readFileSync(join(from, name));
		const { glb, lines } = await cutModel(source, maps);
		const out = join(to, name);
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, glb);
		console.log(`${name}: ${source.length} to ${glb.length} bytes\n${lines.join('\n')}`);
	}
}
