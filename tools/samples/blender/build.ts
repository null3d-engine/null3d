// Builds a showcase scene's models for the sample-assets repository, from one of the Blender scripts
// beside this file to the files that the scene loads:
//
// 1. Blender runs the script headless, which writes one binary glTF file for each model.
// 2. The asset tool optimizes each one, as a project's build would: quantized meshes compressed
//    with meshopt, and KTX2 textures.
// 3. Each optimized model takes its KTX2 textures into its own binary chunk, so one file holds the
//    whole model. A page then loads it by its address alone, and a build copies one file. A scene that
//    asks for lean normals gets its normal maps encoded again, shaped for the file's compression.
//
// BLENDER names Blender's executable, which defaults to the one on the path.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { run as optimize } from '../../../packages/cli/src/assets/optimize.js';
import { type Codec, encodeLayers, leanNormal } from '../surfaces/layers';

/** The threads that Blender runs with in every build. */
const BLENDER_THREADS = 4;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

interface Gltf {
	images?: { uri?: string; bufferView?: number; mimeType?: string }[];
	textures?: { source?: number; extensions?: { KHR_texture_basisu?: { source: number } } }[];
	materials?: {
		name?: string;
		normalTexture?: { index: number };
		pbrMetallicRoughness?: {
			baseColorTexture?: { index: number };
			metallicRoughnessTexture?: { index: number };
		};
	}[];
	bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
	buffers?: { byteLength: number; uri?: string }[];
	nodes?: { name?: string; mesh?: number; extensions?: { MSFT_lod?: { ids: number[] } } }[];
	meshes?: {
		primitives: { indices?: number; attributes: Record<string, number> }[];
		extras?: Record<string, unknown>;
	}[];
	accessors?: { count: number; componentType?: number; normalized?: boolean; type?: string }[];
}

/** The JSON and the binary chunk of a binary glTF file. */
function readGlb(bytes: Uint8Array): { json: Gltf; bin: Uint8Array } {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const jsonLength = view.getUint32(12, true);
	const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as Gltf;
	const at = 20 + jsonLength;
	const bin =
		at + 8 <= bytes.length && view.getUint32(at + 4, true) === BIN_CHUNK
			? bytes.subarray(at + 8, at + 8 + view.getUint32(at, true))
			: new Uint8Array(0);
	return { json, bin };
}

/** One binary glTF file of the JSON and the binary chunk. */
export function writeGlb(json: Gltf, bin: Uint8Array): Uint8Array {
	const pad = (n: number) => (4 - (n % 4)) % 4;
	const text = new TextEncoder().encode(JSON.stringify(json));
	const jsonBytes = new Uint8Array(text.length + pad(text.length)).fill(0x20);
	jsonBytes.set(text);
	const binBytes = new Uint8Array(bin.length + pad(bin.length));
	binBytes.set(bin);
	const out = new Uint8Array(12 + 8 + jsonBytes.length + 8 + binBytes.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, out.length, true);
	view.setUint32(12, jsonBytes.length, true);
	view.setUint32(16, JSON_CHUNK, true);
	out.set(jsonBytes, 20);
	view.setUint32(20 + jsonBytes.length, binBytes.length, true);
	view.setUint32(24 + jsonBytes.length, BIN_CHUNK, true);
	out.set(binBytes, 28 + jsonBytes.length);
	return out;
}

/** The images that the model's materials read as normal maps, by their place in the file's list. */
function normalImages(json: Gltf): ReadonlySet<number> {
	const found = new Set<number>();
	for (const { normalTexture } of json.materials ?? []) {
		const texture = normalTexture && json.textures?.[normalTexture.index];
		const image = texture?.extensions?.KHR_texture_basisu?.source ?? texture?.source;
		if (image !== undefined) found.add(image);
	}
	return found;
}

/** The arrays that hold the maps of a model's layered materials: each one's map and how it encodes. */
const LAYER_ARRAYS = {
	color: { map: 'baseColorTexture', codec: { format: 'etc1s', srgb: true, quality: 200 } },
	normal: { map: 'normalTexture', codec: { format: 'uastc', srgb: false, quality: 3 } },
	rough: { map: 'metallicRoughnessTexture', codec: { format: 'etc1s', srgb: false, quality: 200 } },
} as const satisfies Record<string, { map: string; codec: Codec }>;

type LayerMap = (typeof LAYER_ARRAYS)[keyof typeof LAYER_ARRAYS]['map'];

/** The place of a material's map in the file's list of textures. */
function mapOf(
	material: NonNullable<Gltf['materials']>[number],
	map: LayerMap,
): number | undefined {
	const holder = map === 'normalTexture' ? material : material.pbrMetallicRoughness;
	return (holder as Partial<Record<LayerMap, { index: number }>> | undefined)?.[map]?.index;
}

/**
 * Packs the maps of a raw model's materials into three texture arrays, one layer for each name in
 * `parts` and in that order, so every one of those materials draws with the same textures. All the
 * maps of one array have one size.
 */
async function layerArrays(
	raw: string,
	parts: readonly string[],
): Promise<Map<keyof typeof LAYER_ARRAYS, Uint8Array>> {
	const { json, bin } = readGlb(readFileSync(raw));
	const basis = await loadEncoder();
	const made = new Map<keyof typeof LAYER_ARRAYS, Uint8Array>();
	for (const [name, { map, codec }] of Object.entries(LAYER_ARRAYS)) {
		const images = parts.map((part) => {
			const material = json.materials?.find((found) => found.name === part);
			const texture = material && mapOf(material, map);
			const image = texture === undefined ? undefined : json.textures?.[texture]?.source;
			const view = image === undefined ? undefined : json.images?.[image]?.bufferView;
			const at = view === undefined ? undefined : json.bufferViews?.[view];
			if (!at) throw new Error(`${raw} has no ${map} for ${part}`);
			const start = at.byteOffset ?? 0;
			return bin.subarray(start, start + at.byteLength);
		});
		made.set(name as keyof typeof LAYER_ARRAYS, encodeLayers(basis, images, codec));
	}
	return made;
}

/** Takes the maps off the named materials, and the textures and images that nothing else uses. */
function dropMaps(json: Gltf, parts: readonly string[]): void {
	const slots = Object.values(LAYER_ARRAYS).map(({ map }) => map);
	const other = (json.materials ?? []).find(
		(material) => 'occlusionTexture' in material || 'emissiveTexture' in material,
	);
	if (other) throw new Error(`${other.name} has a map of a kind that this step does not move`);
	const kept = new Set<number>();
	for (const material of json.materials ?? [])
		for (const map of slots) {
			const texture = mapOf(material, map);
			if (texture === undefined) continue;
			if (!parts.includes(material.name ?? '')) kept.add(texture);
			else if (map === 'normalTexture') delete material.normalTexture;
			else delete material.pbrMetallicRoughness?.[map];
		}
	const textures = json.textures ?? [];
	const order = [...kept].sort((a, b) => a - b);
	const imageOf = (texture: number) =>
		textures[texture]?.extensions?.KHR_texture_basisu?.source ?? textures[texture]?.source ?? 0;
	const images = [...new Set(order.map(imageOf))].sort((a, b) => a - b);
	for (const material of json.materials ?? [])
		for (const map of slots) {
			const holder = map === 'normalTexture' ? material : material.pbrMetallicRoughness;
			const slot = (holder as Partial<Record<LayerMap, { index: number }>> | undefined)?.[map];
			if (slot) slot.index = order.indexOf(slot.index);
		}
	json.textures = order.map((texture) => {
		const { source, extensions, ...rest } = textures[texture] ?? {};
		const image = images.indexOf(imageOf(texture));
		return extensions?.KHR_texture_basisu
			? { ...rest, extensions: { ...extensions, KHR_texture_basisu: { source: image } } }
			: { ...rest, source: image };
	});
	json.images = images.map((image) => json.images?.[image] ?? {});
}

/**
 * Moves each image that the model names by address into its binary chunk, after its other data.
 * `encode` may write a normal map anew on the way. The materials that `layered` names lose their
 * maps, which lie in texture arrays of their own.
 */
async function pack(
	file: string,
	encode?: (ktx2: Uint8Array) => Promise<Uint8Array>,
	layered: readonly string[] = [],
): Promise<Uint8Array> {
	const { json, bin } = readGlb(readFileSync(file));
	if (layered.length > 0) dropMaps(json, layered);
	const normals = normalImages(json);
	const parts = [bin];
	let length = bin.length;
	for (const [place, image] of (json.images ?? []).entries()) {
		if (image.uri === undefined) continue;
		const found = readFileSync(join(dirname(file), decodeURIComponent(image.uri)));
		const bytes = encode && normals.has(place) ? await encode(found) : found;
		const gap = (4 - (length % 4)) % 4;
		parts.push(new Uint8Array(gap), bytes);
		length += gap;
		json.bufferViews = [
			...(json.bufferViews ?? []),
			{ buffer: 0, byteOffset: length, byteLength: bytes.length },
		];
		length += bytes.length;
		image.bufferView = json.bufferViews.length - 1;
		image.mimeType = 'image/ktx2';
		delete image.uri;
	}
	const merged = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		merged.set(part, at);
		at += part.length;
	}
	const buffer = json.buffers?.[0];
	if (!buffer || buffer.uri !== undefined)
		throw new Error(`${file} has no binary chunk to pack into`);
	buffer.byteLength = length;
	return writeGlb(json, merged);
}

/**
 * Marks the mesh of every node whose name starts with one of `prefixes` to keep its positions as
 * floats. The asset tool quantizes a mesh into its own bounds and moves that offset into the node,
 * which moves the node's origin; a part whose origin a scene reads, such as a wheel on its axle,
 * keeps it this way.
 */
function keepOrigins(file: string, prefixes: readonly string[]): void {
	if (prefixes.length === 0) return;
	const { json, bin } = readGlb(readFileSync(file));
	let marked = 0;
	for (const node of json.nodes ?? []) {
		if (node.mesh === undefined || !node.name) continue;
		if (!prefixes.some((prefix) => (node.name as string).startsWith(prefix))) continue;
		const mesh = json.meshes?.[node.mesh];
		if (!mesh) continue;
		mesh.extras = { ...mesh.extras, quantizePositions: false };
		marked++;
	}
	if (marked === 0) throw new Error(`No node of ${file} starts with ${prefixes.join(', ')}`);
	writeFileSync(file, writeGlb(json, bin));
}

/** Each named node's triangles in a binary glTF file, and whether its mesh carries the sway. */
function parts(bytes: Uint8Array): { name: string; triangles: number; sway: boolean }[] {
	const { json } = readGlb(bytes);
	return (json.nodes ?? [])
		.filter((node) => node.mesh !== undefined)
		.map((node) => {
			const primitives = json.meshes?.[node.mesh as number]?.primitives ?? [];
			return {
				name: node.name ?? '?',
				triangles: primitives.reduce(
					(sum, p) => sum + (json.accessors?.[p.indices as number]?.count ?? 0) / 3,
					0,
				),
				sway: primitives.every((p) => p.attributes.TEXCOORD_1 !== undefined),
			};
		});
}

/**
 * The lower levels that store a vertex attribute in another form than their node's full level, as
 * lines that name both. The engine draws a level only when its vertices match the full level's, so
 * it drops such a level, and the model draws at full detail at every distance.
 */
export function levelMismatches(bytes: Uint8Array): string[] {
	const { json } = readGlb(bytes);
	const nodes = json.nodes ?? [];
	const forms = (node: { mesh?: number }) =>
		new Set(
			(json.meshes?.[node.mesh as number]?.primitives ?? []).flatMap((p, i) =>
				Object.entries(p.attributes).map(([name, index]) => {
					const a = json.accessors?.[index];
					return `primitive ${i} ${name}: ${a?.componentType}${a?.normalized ? ' normalized' : ''} ${a?.type}`;
				}),
			),
		);
	return nodes.flatMap((node) =>
		(node.extensions?.MSFT_lod?.ids ?? []).flatMap((id) => {
			const full = forms(node);
			const level = forms(nodes[id] ?? {});
			const differ = [...full]
				.filter((f) => !level.has(f))
				.concat([...level].filter((f) => !full.has(f)));
			return differ.length > 0
				? [`${nodes[id]?.name ?? id} against ${node.name ?? '?'}: ${differ.sort().join('; ')}`]
				: [];
		}),
	);
}

/** What a scene's build makes. */
export interface SceneModels {
	/** The Blender script beside this file, such as `creek.py`. */
	readonly script: string;
	/** The models that the script writes, each as `<model>.glb`. */
	readonly models: readonly string[];
	/**
	 * The models that hide what lies behind them, such as rock. Leaves and cards let light through
	 * their cutouts, so the asset tool marks no occluders in the others.
	 */
	readonly blockers?: readonly string[];
	/** The models whose every part sways, which the build checks after the asset tool. */
	readonly swaying: readonly string[];
	/**
	 * The models whose cut-out leaf cards the asset tool ranks into levels that the engine thins
	 * with distance. The build runs the asset tool on them with `--lod`, which also gives levels to
	 * their meshes that the file gives none.
	 */
	readonly leaves?: readonly string[];
	/** Node name prefixes whose meshes keep float positions, so their node origins stay put. */
	readonly floatPositions?: readonly string[];
	/** True to encode the normal maps again with `leanNormal`, about half the size of the tool's. */
	readonly leanNormals?: boolean;
	/**
	 * The materials of a model whose maps the build packs into three texture arrays beside it, one
	 * layer for each, in this order. Their maps then stand in no file of their own.
	 */
	readonly layers?: Readonly<Record<string, readonly string[]>>;
	/**
	 * Options that the script gets when the command line does not give them, such as the folder of
	 * a scene's inputs.
	 */
	readonly options?: Readonly<Record<string, string>>;
	/**
	 * Bakes far cards from a model's raw file, before the optimizer packs it, and writes the
	 * atlases into the output folder. The raw file is still readable at this point in the build.
	 */
	readonly cards?: (raw: string, model: string, out: string) => Promise<unknown> | unknown;
}

/**
 * The models that `--models <a,b>` on the command line picks from a scene's, in the scene's order,
 * or all of them. The script gets the option too, and may skip what it does not need.
 */
export function chosenModels(
	models: readonly string[],
	options = process.argv.slice(3),
): readonly string[] {
	const at = options.indexOf('--models');
	if (at < 0) return models;
	const picked = (options[at + 1] ?? '').split(',').filter((name) => name.length > 0);
	const unknown = picked.filter((name) => !models.includes(name));
	if (picked.length === 0 || unknown.length > 0)
		throw new Error(`--models takes a comma-separated list of ${models.join(', ')}`);
	return models.filter((model) => picked.includes(model));
}

/**
 * Compresses a binary glTF file that a script of this folder wrote, and writes it as
 * `<model>.glb` into a folder. It holds meshes alone, with levels of its own.
 */
export async function packGenerated(raw: string, model: string, out: string): Promise<void> {
	const optimized = join(dirname(raw), 'optimized');
	if ((await optimize([raw, optimized])) !== 0)
		throw new Error(`The asset tool failed on ${model}.glb`);
	const packed = await pack(join(optimized, `${model}.glb`));
	const mismatched = levelMismatches(packed);
	if (mismatched.length > 0)
		throw new Error(
			`${model}.glb stores levels unlike their full level:\n${mismatched.join('\n')}`,
		);
	writeFileSync(join(out, `${model}.glb`), packed);
	const triangles = parts(packed).reduce((sum, part) => sum + part.triangles, 0);
	console.log(`${model}.glb: ${(packed.length / 1024).toFixed(0)} KB, ${triangles} triangles`);
}

/**
 * Runs a scene's Blender script and writes its optimized, packed models into the folder that
 * `args`, the command line's by default, names first. The options after the folder go to the
 * script: `--preview <folder>` renders each model with Cycles there, `--models <a,b>` builds only
 * those models, and a script that reads inputs names its own, such as `--raw`.
 */
export async function buildScene(
	{
		script,
		models,
		blockers = [],
		swaying,
		leaves = [],
		floatPositions = [],
		leanNormals = false,
		layers = {},
		options = {},
		cards,
	}: SceneModels,
	args: readonly string[] = process.argv.slice(2),
): Promise<void> {
	const out = args[0];
	if (!out || out.startsWith('--'))
		throw new Error(
			`Give the output folder: bun tools/samples/blender/${script.replace('.py', '.ts')} <folder> [options]`,
		);
	const given = args.slice(1);
	const defaults = Object.entries(options).filter(([flag]) => !given.includes(flag));
	const chosen = chosenModels(models, given);
	const scratch = mkdtempSync(join(tmpdir(), `${script.replace('.py', '')}-models-`));
	try {
		const built = Bun.spawnSync(
			[
				process.env.BLENDER ?? 'blender',
				// Some meshes come out in an order that depends on Blender's thread count, so every
				// build runs with the same count and gives the same files on any machine.
				'--threads',
				String(BLENDER_THREADS),
				'--background',
				'--factory-startup',
				'--python',
				join(import.meta.dir, script),
				'--',
				join(scratch, 'blender'),
				...given,
				...defaults.flat(),
			],
			{ stdout: 'pipe', stderr: 'pipe' },
		);
		if (built.exitCode !== 0) throw new Error(`Blender failed:\n${built.stdout}\n${built.stderr}`);
		// Blender quits with status 0 when a script raises before it writes anything, so the build
		// checks each model that the script promised instead of trusting its status alone.
		for (const model of chosen) {
			const written = join(scratch, 'blender', `${model}.glb`);
			if (!existsSync(written))
				throw new Error(`Blender wrote no ${model}.glb:\n${built.stdout}\n${built.stderr}`);
			keepOrigins(written, floatPositions);
		}
		mkdirSync(resolve(out), { recursive: true });
		for (const model of chosen) {
			const raw = join(scratch, 'blender', `${model}.glb`);
			// A card bake reads the arrays that the optimizer would compress away, so it runs first.
			if (cards) await cards(raw, model, resolve(out));
			const optimized = join(scratch, 'optimized', model);
			const code = await optimize([
				raw,
				optimized,
				...(blockers.includes(model) ? [] : ['--no-blockers']),
				...(leaves.includes(model) ? ['--lod'] : []),
			]);
			if (code !== 0) throw new Error(`The asset tool failed on ${model}.glb`);
			const packed = await pack(
				join(optimized, `${model}.glb`),
				leanNormals ? leanNormal : undefined,
				layers[model],
			);
			if (layers[model])
				for (const [name, array] of await layerArrays(raw, layers[model])) {
					writeFileSync(join(resolve(out), `${model}-${name}.ktx2`), array);
					console.log(`${model}-${name}.ktx2: ${(array.length / 1024).toFixed(0)} KB`);
				}
			const mismatched = levelMismatches(packed);
			if (mismatched.length > 0)
				throw new Error(
					`${model}.glb stores levels unlike their full level:\n${mismatched.join('\n')}`,
				);
			const found = parts(packed);
			const still = found.filter((part) => !part.sway).map((part) => part.name);
			if (swaying.includes(model) && still.length > 0)
				throw new Error(`${model}.glb lost the sway coordinates of ${still.join(', ')}`);
			writeFileSync(join(resolve(out), `${model}.glb`), packed);
			const counts = found.map((part) => `${part.name} ${part.triangles}`).join(', ');
			console.log(`${model}.glb: ${(packed.length / 1024).toFixed(0)} KB; triangles: ${counts}`);
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
