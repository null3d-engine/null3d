// null3d assets optimize: optimizes glTF models for the engine. Each model becomes one binary glTF
// file with quantized, reordered meshes, compressed with meshopt by default, and its textures
// become KTX2 files in a folder beside it. It prints a budget report for each model.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { optionalValue, readArguments, UsageError } from '../args.js';
import { counted, percent, shownPath } from '../text.js';
import { defaultJobs, encodeOnce, encoderPool } from './encoder-pool.js';
import { imageOf, readGltfFile } from './glb-patch.js';
import { DEFAULT_TEXTURE_SIDE, MAX_TEXTURE_SIDE, pixelsKey } from './images.js';
import { fillSource } from './pad-image.js';
import { DEFAULT_TEXTURE_PADDING, islandMasks, padIslands } from './padding.js';
import {
	DEFAULT_OPTIONS,
	glTFIO,
	optimizeModel,
	readModelToInspect,
	readRunImages,
} from './pipeline.js';
import { reportLines, sharedTextureLine, sharedTextures, shownBytes } from './report.js';
import { seamMeasure, wrapOf } from './seams.js';
import { TEXTURE_FOLDER, textureCoverage, textureKinds } from './textures.js';

/** @import { OptimizeOptions } from './pipeline.js' */
/** @import { ModelReport } from './report.js' */

/** The modes of the light UV check that an option names. */
const LIGHT_UV_MODES = ['warn', 'error'];

const OPTIONS = /** @type {const} */ ({
	lod: { type: 'boolean', default: false },
	'no-cards': { type: 'boolean', default: false },
	stages: { type: 'boolean', default: false },
	clusters: { type: 'boolean', default: false },
	simplify: { type: 'string', default: String(DEFAULT_OPTIONS.simplify) },
	'simplify-error': { type: 'string', default: String(DEFAULT_OPTIONS.simplifyError) },
	'max-texture-size': { type: 'string', default: String(DEFAULT_TEXTURE_SIDE) },
	'texture-quality': { type: 'string', default: DEFAULT_OPTIONS.textureQuality },
	'texture-padding': { type: 'string', default: String(DEFAULT_OPTIONS.texturePadding) },
	'no-roughness-bake': { type: 'boolean', default: false },
	'plain-cut-outs': { type: 'string', default: '' },
	compression: { type: 'string', default: DEFAULT_OPTIONS.meshopt ? 'meshopt' : 'none' },
	'no-blockers': { type: 'boolean', default: false },
	bvh: { type: 'string', default: String(DEFAULT_OPTIONS.bvh) },
	jobs: { type: 'string' },
	// A bare --check-light-uvs warns: the parse writes it with its value first.
	'check-light-uvs': { type: 'string' },
	'light-uv-set': { type: 'string' },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets optimize <input> <output folder> [options]

Optimizes glTF models for the engine. The input is a .glb or .gltf file, or a folder, whose .glb
and .gltf files it takes with those in its subfolders. Each model becomes one .glb file in the
output folder, at the place it had in the input folder. Its textures become KTX2 files in the
output folder's textures folder, named by their contents, so models that share a texture share
its file.

Meshes: equal meshes, materials and textures merged into one, vertices reordered for the GPU's
vertex cache, then stored as 8-bit and 16-bit integers (KHR_mesh_quantization). A mesh whose
glTF extras hold "quantizePositions": false keeps its positions as floats. A set of texture
coordinates keeps its floats when 16 bits would collapse one of its triangles, as a light map's
narrow charts can.
Clips: keys at the rate the engine keeps them, 16-bit rotations, one key for a track that never
changes, so the engine copies them at load. No key or track is dropped.
Textures: PNG and JPEG images encoded to KTX2 with every mip level, each side at its nearest
power of two. Normal maps take UASTC; color and data maps take ETC1S, or UASTC with
--texture-quality high. A metal-rough map whose material has a normal map takes the normal
map's detail in its roughness levels, so distant bumpy surfaces do not flicker, and takes UASTC.
Before a texture's mip levels are made, the space between its UV islands takes the islands'
colors, so distant surfaces show no dark seams: a ring next to each island copies its edge, and
the rest takes the averages of the islands nearby. A KTX2 texture of the input whose space still
holds black that a mip level would show beside an island encodes again from its top level, in its
own format; any other stays as it is.
Models of one run that read one picture pad it around the islands of them all, so they share
one file, even when their triangles differ, as levels of detail do; a PNG counts as one picture
when its pixels match. The report names each file that several models share. Every texture
encodes on its own worker thread, and the same input gives the same bytes on every machine.

Options:
  --lod                        Add up to 15 levels of detail to meshes of 64 triangles or
                               more, each with about half the triangles of the level above, down
                               to about 32 triangles, and store each level's error for the engine
                               to pick by (MSFT_lod). Sort each level of 32,768 triangles or more
                               into pieces that each copy culls (NULL3D_pieces). A crown of
                               leaves, a cut-out list of separate cards, gets each card's
                               anchor and rank (_CARD), so the engine thins its cards with
                               distance, and levels that keep a share of its cards instead
  --no-cards                   With --lod, simplify crowns of leaf cards as any other mesh
  --stages                     With --lod, write each mesh's levels as separate files beside
                               the model, so the engine draws the coarsest level first and
                               refines it as the others arrive. With --clusters, write each
                               tree's bands after the patches that the file holds, so the tree
                               refines as its bands arrive (NULL3D_stages)
  --clusters                   Add a tree of cluster patches to each large static mesh of 20,000
                               triangles or more, whose patches draw near the camera at fine
                               detail and far from it at coarse detail (NULL3D_clusters). Also
                               gives each such mesh the levels that --lod makes, for viewers and
                               instance batches that draw no patches (MSFT_lod)
  --simplify <share>           Keep this share of each mesh's triangles, above 0 and up to 1,
                               as far as --simplify-error allows (1)
  --simplify-error <share>     The most that --simplify may move the surface, as a share of each
                               mesh's size (0.01)
  --max-texture-size <pixels>  The largest side of a texture: a power of two up to 4096,
                               such as 2048 for most surfaces or 4096 for a hero (2048)
  --texture-quality <size|high> ETC1S for color and data maps, or UASTC, several times
                               larger with less loss (size)
  --texture-padding <texels>   The ring of texels around each UV island that copies its edge,
                               with the rest of the space between islands filled too; 0 leaves
                               that space and every KTX2 input as they are (8)
  --no-roughness-bake          Leave roughness levels as plain averages of the metal-rough map
  --plain-cut-outs <names>     Leave the mip levels of these materials' cut-out maps as plain
                               averages, for a shader that grows their alpha itself: names
                               with commas between them, or all (none)
  --compression <none|meshopt> Compress the file's buffers with meshopt
                               (EXT_meshopt_compression), or leave them as they are (meshopt)
  --no-blockers                Give no mesh a blocker for software occlusion culling
                               (NULL3D_occluder)
  --bvh <triangles>            Store the tree that raycasts walk for each mesh part of at least
                               this many triangles, or for none with 0 (NULL3D_mesh_bvh) (20000)
  --jobs <count>               The worker threads that encode textures (one per CPU core)
  --check-light-uvs[=warn|error]
                               Measure the light map coordinates of each base mesh in the input
                               and in the output, and report triangles that collapse and corners
                               that move by more than one 16-bit step; =error also fails the
                               model, and the bare option warns. Levels of detail are left out
  --light-uv-set <0|1>         The set of texture coordinates that --check-light-uvs measures (1)
  --report <file.json>         Also write the budget report as a JSON file`;

/**
 * @typedef {object} OptimizeArgs
 * @property {string} input
 * @property {string} output
 * @property {Omit<OptimizeOptions, 'textureFolder'>} options
 * @property {number} jobs
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {OptimizeArgs}
 */
export function parseOptimizeArgs(args) {
	const { values, positionals } = readArguments(
		optionalValue(args, 'check-light-uvs', 'warn', LIGHT_UV_MODES),
		OPTIONS,
		true,
	);
	const help = values.help;
	if (help) return { input: '', output: '', options: DEFAULT_OPTIONS, jobs: 1, help };
	if (positionals.length !== 2)
		throw new UsageError(
			`it takes an input file or folder and an output folder, not ${counted(positionals.length, 'argument')}`,
		);
	const side = Number(values['max-texture-size']);
	if (!Number.isInteger(side) || side < 1 || side > MAX_TEXTURE_SIDE || (side & (side - 1)) !== 0)
		throw new UsageError(
			`--max-texture-size takes a power of two from 1 to ${MAX_TEXTURE_SIDE}, such as 1024, not "${values['max-texture-size']}"`,
		);
	const quality = values['texture-quality'];
	if (quality !== 'size' && quality !== 'high')
		throw new UsageError(`--texture-quality takes size or high, not "${quality}"`);
	const padding = Number(values['texture-padding']);
	if (!Number.isInteger(padding) || padding < 0)
		throw new UsageError(
			`--texture-padding takes a whole number of texels from 0, such as 8, not "${values['texture-padding']}"`,
		);
	const compression = values.compression;
	if (compression !== 'none' && compression !== 'meshopt')
		throw new UsageError(`--compression takes none or meshopt, not "${compression}"`);
	const simplify = Number(values.simplify);
	if (!(simplify > 0 && simplify <= 1))
		throw new UsageError(
			`--simplify takes a share of the triangles above 0 and up to 1, such as 0.5, not "${values.simplify}"`,
		);
	const simplifyError = Number(values['simplify-error']);
	if (!(simplifyError >= 0 && simplifyError <= 1))
		throw new UsageError(
			`--simplify-error takes a share of a mesh's size from 0 to 1, such as 0.05, not "${values['simplify-error']}"`,
		);
	const bvh = Number(values.bvh);
	if (!Number.isInteger(bvh) || bvh < 0)
		throw new UsageError(
			`--bvh takes a whole number of triangles from 0, such as 5000, not "${values.bvh}"`,
		);
	const jobs = values.jobs === undefined ? defaultJobs() : Number(values.jobs);
	if (!Number.isInteger(jobs) || jobs < 1)
		throw new UsageError(`--jobs takes a whole number from 1, such as 4, not "${values.jobs}"`);
	const lightUvCheck = values['check-light-uvs'] ?? 'off';
	if (lightUvCheck !== 'off' && lightUvCheck !== 'warn' && lightUvCheck !== 'error')
		throw new UsageError(
			`--check-light-uvs takes warn or error after an equals sign, not "${lightUvCheck}"`,
		);
	const setText = values['light-uv-set'] ?? '1';
	if (setText !== '0' && setText !== '1')
		throw new UsageError(`--light-uv-set takes 0 or 1, not "${setText}"`);
	const lightUvSet = setText === '0' ? 0 : 1;
	if (values['light-uv-set'] !== undefined && lightUvCheck === 'off')
		throw new UsageError(
			'--light-uv-set names the set that --check-light-uvs measures, so it needs --check-light-uvs',
		);
	if (values.stages && !values.lod && !values.clusters)
		throw new UsageError(
			'--stages writes the levels that --lod makes and the bands that --clusters makes, so it needs one of them',
		);
	if (values['no-cards'] && !values.lod)
		throw new UsageError('--no-cards turns off a step of --lod, so it needs --lod');
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	return {
		input: resolve(/** @type {string} */ (positionals[0])),
		output: resolve(/** @type {string} */ (positionals[1])),
		options: {
			lod: values.lod,
			cards: !values['no-cards'],
			stages: values.stages,
			clusters: values.clusters,
			simplify,
			simplifyError,
			maxTextureSize: side,
			textureQuality: quality,
			texturePadding: padding,
			roughnessBake: !values['no-roughness-bake'],
			plainCutOuts:
				values['plain-cut-outs'] === 'all'
					? 'all'
					: values['plain-cut-outs'].split(',').filter((name) => name.length > 0),
			meshopt: compression === 'meshopt',
			blockers: !values['no-blockers'],
			bvh,
			lightUvCheck,
			lightUvSet,
		},
		jobs,
		...(values.report !== undefined && { report: resolve(values.report) }),
		help,
	};
}

/**
 * The output model's path from the output folder: the input's place, as a binary glTF file.
 *
 * @param {string} place
 */
const outputPlace = (place) => `${place.slice(0, -extname(place).length)}.glb`;

/** True for a glTF file's name. */
export const MODEL_FILE = /\.(glb|gltf)$/i;

/**
 * The files of an input: a model file itself, or each file of a folder and its subfolders, in
 * name order, by its path from the folder. A linked folder's files come under each path that
 * reaches them. Throws a UsageError for an input that does not exist or a file that is not a
 * model.
 *
 * @param {string} input
 * @returns {{ folder: boolean, names: string[] }}
 */
export function inputFiles(input) {
	let stats;
	try {
		stats = statSync(input);
	} catch {
		throw new UsageError(`its input ${shownPath(input)} does not exist`);
	}
	if (stats.isFile()) {
		if (!MODEL_FILE.test(input))
			throw new UsageError(
				`its input must be a .glb or .gltf file, or a folder, not ${shownPath(input)}`,
			);
		return { folder: false, names: [basename(input)] };
	}
	const names = readdirSync(input, { recursive: true, encoding: 'utf8' });
	return { folder: true, names: names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}

/**
 * The models to optimize: the input file, or every model file in the input folder and its
 * subfolders, in name order, each with its path from the folder. Files in the output folder, when
 * there is one, stay out, so a second run into a folder inside the input does not take its own
 * output.
 *
 * @param {string} input
 * @param {string} [output]
 * @returns {{ path: string, place: string }[]}
 */
export function findModels(input, output) {
	const { folder, names } = inputFiles(input);
	if (!folder) return [{ path: input, place: /** @type {string} */ (names[0]) }];
	const models = names
		.filter((name) => MODEL_FILE.test(name))
		.map((name) => ({ path: join(input, name), place: name }))
		.filter(({ path }) => output === undefined || !path.startsWith(output + sep));
	if (models.length === 0)
		throw new UsageError(`its input folder ${shownPath(input)} has no .glb or .gltf file`);
	return models;
}

/** The most dark black that a model optimize did not write may keep between its islands. */
const SHARED_BLACK_GATE = 0.01;

/**
 * A key of an image's content: its pixels for a PNG, whose encode is lossless, and its bytes for
 * another type, which a second encode changes. Two files of equal pixels or bytes share a key.
 *
 * @param {Uint8Array} bytes
 * @param {string} mimeType
 */
function imageContentKey(bytes, mimeType) {
	if (mimeType === 'image/png') {
		try {
			return `pixels:${pixelsKey(bytes)}`;
		} catch {
			// A PNG that does not decode keys by its bytes, as the run's images do.
		}
	}
	return `bytes:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * The models under the output folder that this run did not write and that read an image a model it
 * wrote also read, with dark black between their islands on that image: the tool filled the
 * picture around the islands of the models it wrote, not theirs. Each warning names the model, the
 * image and the models that share it, and the command that fills the picture around the model's own
 * islands.
 *
 * @param {string} output
 * @param {Set<string>} written The files this run wrote, by absolute path.
 * @param {Map<string, string[]>} sources The models that read each source image, by its key.
 * @returns {Promise<string[]>}
 */
async function sharedImageWarnings(output, written, sources) {
	if (sources.size === 0 || !existsSync(output)) return [];
	const io = await glTFIO();
	const warnings = [];
	for (const name of readdirSync(output, { recursive: true, encoding: 'utf8' })) {
		if (!MODEL_FILE.test(name)) continue;
		const path = join(output, name);
		if (written.has(path)) continue;
		/** @type {import('./glb-patch.js').GltfFile} */
		let file;
		try {
			file = readGltfFile(path);
		} catch {
			continue;
		}
		const images = /** @type {any[]} */ (file.json.images ?? []);
		/** @type {{ index: number, key: string }[]} */
		const shared = [];
		for (let index = 0; index < images.length; index++) {
			let bytes;
			let mimeType;
			try {
				({ bytes, mimeType } = imageOf(file, index));
			} catch {
				continue;
			}
			const key = imageContentKey(bytes, mimeType);
			if (sources.has(key)) shared.push({ index, key });
		}
		if (shared.length === 0) continue;
		let coverage;
		let kinds;
		try {
			const doc = await readModelToInspect(io, path);
			const textures = doc.getRoot().listTextures();
			const found = textureCoverage(doc);
			const held = textureKinds(doc);
			coverage = textures.map((texture) => found.get(texture));
			kinds = textures.map((texture) => held.get(texture) ?? 'data');
		} catch {
			continue;
		}
		for (const { index, key } of shared) {
			const groups = coverage[index];
			if (!groups) continue;
			let read;
			const declared = images[index]?.name;
			let label = typeof declared === 'string' && declared !== '' ? declared : '';
			try {
				const image = imageOf(file, index);
				if (label === '') label = image.place.in === 'file' ? image.place.uri : `image ${index}`;
				read = await fillSource(image.bytes, image.mimeType, kinds[index] ?? 'data');
			} catch {
				continue;
			}
			if (typeof read === 'string') continue;
			const masks = islandMasks(groups, read.pixels, read.format);
			const filled = { ...read.pixels, data: read.pixels.data.slice() };
			padIslands(filled, masks, DEFAULT_TEXTURE_PADDING, kinds[index] ?? 'data');
			const seam = seamMeasure(
				read.pixels,
				filled,
				masks.islands,
				DEFAULT_TEXTURE_PADDING,
				read.format,
				read.levels,
				wrapOf(groups),
			);
			if (seam.share <= SHARED_BLACK_GATE) continue;
			warnings.push(
				`${shownPath(path)}: ${percent(seam.share, 2)} of the space between the islands of ${label} is dark black that a fill would show, and assets optimize wrote that image for ${(sources.get(key) ?? []).join(', ')}; run bunx @null3d/cli assets pad ${shownPath(path)} <output folder> to fill the space around its own islands`,
			);
		}
	}
	return warnings;
}

/**
 * Runs the command, and returns its exit code. Several models optimize at once, as many as the
 * encoder has threads, so a model with few textures leaves no thread idle.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, output, options, jobs, report, help } = parseOptimizeArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const models = findModels(input, output);
	const textures = join(output, TEXTURE_FOLDER);
	// With padding, every model's islands are known before any texture encodes, so models that
	// read one picture pad it once, around the islands of them all.
	// The encoder's threads decode the PNG files for their picture keys, while this thread reads
	// the next models.
	const pool = encoderPool(jobs);
	const images =
		options.texturePadding > 0 && models.length > 1
			? await readRunImages(
					models.map((model) => model.path),
					(png) => pool.pixelsKey(png),
				)
			: undefined;
	const encode = encodeOnce((job) => pool.encode(job));
	/** @type {(ModelReport | undefined)[]} */
	const reports = [];
	/** @type {Set<string>} */
	const plainCutOuts = new Set();
	/** @type {Map<string, number>} */
	const written = new Map();
	/** @type {Map<string, string[]>} */
	const sources = new Map();
	let next = 0;
	const start = performance.now();
	const worker = async () => {
		for (let k = next++; k < models.length; k = next++) {
			const { path, place } = /** @type {{ path: string, place: string }} */ (models[k]);
			const out = join(output, outputPlace(place));
			const folder = relative(dirname(out), textures).split(sep).join('/');
			try {
				const model = await optimizeModel(
					path,
					{ ...options, textureFolder: folder },
					encode,
					images,
				);
				mkdirSync(dirname(out), { recursive: true });
				writeFileSync(out, model.glb);
				written.set(out, model.glb.byteLength);
				if (model.files.size > 0) mkdirSync(textures, { recursive: true });
				for (const [name, bytes] of model.files) {
					writeFileSync(join(textures, name), bytes);
					written.set(join(textures, name), bytes.byteLength);
				}
				for (const [name, bytes] of model.stages) {
					writeFileSync(join(dirname(out), name), bytes);
					written.set(join(dirname(out), name), bytes.byteLength);
				}
				const inputFile = readGltfFile(path);
				const count = /** @type {any[]} */ (inputFile.json.images ?? []).length;
				for (let index = 0; index < count; index++) {
					try {
						const { bytes, mimeType } = imageOf(inputFile, index);
						const key = imageContentKey(bytes, mimeType);
						sources.set(key, [...(sources.get(key) ?? []), outputPlace(place)]);
					} catch {
						// An image that cannot be read adds no key; the model's own report names it.
					}
				}
				reports[k] = model.report;
				for (const name of model.plainCutOuts) plainCutOuts.add(name);
				console.log(reportLines(model.report).join('\n'));
			} catch (error) {
				console.error(
					`${shownPath(path)}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	};
	try {
		await Promise.all(Array.from({ length: Math.min(jobs, models.length) }, worker));
	} finally {
		await pool.close();
	}
	for (const warning of await sharedImageWarnings(output, new Set(written.keys()), sources))
		console.error(warning);
	const done = /** @type {ModelReport[]} */ (reports.filter((r) => r !== undefined));
	const shared = sharedTextures(
		models.flatMap(({ place }, k) => {
			const model = reports[k];
			return model
				? [{ model: outputPlace(place).split(sep).join('/'), textures: model.textures }]
				: [];
		}),
		TEXTURE_FOLDER,
	);
	for (const texture of shared) console.log(sharedTextureLine(texture));
	if (models.length > 1) {
		const inputBytes = done.reduce((sum, r) => sum + r.inputBytes, 0);
		const outputBytes = [...written.values()].reduce((sum, bytes) => sum + bytes, 0);
		console.log(
			`${counted(done.length, 'model')}: ${shownBytes(inputBytes)} to ${shownBytes(outputBytes)} in ${shownPath(output)}, in ${((performance.now() - start) / 1000).toFixed(1)} s`,
		);
	}
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(
			report,
			`${JSON.stringify({ options, models: done, sharedTextures: shared }, null, '\t')}\n`,
		);
	}
	const failed = models.length - done.length;
	// A model that failed may hold the material, so the names wait until every model is read.
	if (failed === 0 && options.plainCutOuts !== 'all')
		for (const name of options.plainCutOuts)
			if (!plainCutOuts.has(name))
				console.error(
					`--plain-cut-outs names "${name}", but no material of that name draws a cut-out map, so the name changes nothing`,
				);
	if (failed > 0) console.error(`${counted(failed, 'model')} failed`);
	return failed > 0 ? 1 : 0;
}
