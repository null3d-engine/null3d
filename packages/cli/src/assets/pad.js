// null3d assets pad: fills the space between the UV islands of a model's textures, and writes the
// model again with every other byte kept. Only the images that the fill changes are written again,
// each in its own format and at its own size. The meshes, node names, texture coordinate sets and
// vertex order stay as they are, so a model that another tool made keeps its geometry bit for bit.
import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readArguments, readShare, UsageError } from '../args.js';
import { counted, imageTypeName, percent, shownPath } from '../text.js';
import { defaultJobs, workerPool } from './encoder-pool.js';
import { imageOf, patchGltf, readGltfFile } from './glb-patch.js';
import { findModels, MODEL_FILE } from './optimize.js';
import { DEFAULT_TEXTURE_PADDING, KIND_ORDER } from './padding.js';
import { glTFIO, namedUris, readModelToInspect } from './pipeline.js';
import { shownBytes } from './report.js';
import { baseColorAlpha, textureCoverage, textureKinds } from './textures.js';

/** @import { NodeIO } from '@gltf-transform/core' */
/** @import { TextureKind } from './encoder.js' */
/** @import { GltfFile } from './glb-patch.js' */
/** @import { PaddedImage, PadJob } from './pad-image.js' */
/** @import { AlphaRule, CoverageGroup } from './padding.js' */

const OPTIONS = /** @type {const} */ ({
	'texture-padding': { type: 'string', default: String(DEFAULT_TEXTURE_PADDING) },
	'fail-black-share': { type: 'string' },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets pad <input> <output> [options]

Fills the space between the UV islands of a model's textures, and keeps every other byte of the
model: its meshes, node names, texture coordinate sets and vertex order. Use it on a model that
another tool made, whose geometry must stay as it is; assets optimize pads textures as part of
its own work.

The input is a .glb or .gltf file, or a folder, whose .glb and .gltf files it takes with those in
its subfolders. With a file, the output is a file of the same kind, or a folder to write it into.
With a folder, the output is a folder, and each model keeps its place in it. The files that a
model names, such as .bin buffers and image files, are written beside it.

A ring of texels next to each island copies the island's edge, and the rest of the space takes
the averages of the islands nearby. A PNG whose space the fill changes is written again as a
lossless PNG with its bit depth and channels. A JPEG is written as a JPEG of quality 95, and a
KTX2 file in its own format, but only when the fill would move a dark texel between islands that
a mip level would show beside an island; a bright texel of another color is left as it is. Each
image keeps its size and level count. Every other image keeps its bytes. The report gives, for
each image, the share of its texels between islands and the share of pure black texels before and
after.

Options:
  --texture-padding <texels>   The ring of texels around each UV island that copies its edge,
                               with the rest of the space between islands filled too (${DEFAULT_TEXTURE_PADDING})
  --fail-black-share <share>   Exit with 1 when a texture keeps more than this share of its space
                               between islands as dark black that a fill would show beside an
                               island, as 0.01 for one per cent
  --report <file.json>         Also write the report as a JSON file`;

/**
 * @typedef {object} PadArgs
 * @property {string} input
 * @property {string} output
 * @property {number} padding
 * @property {number} [failBlackShare] The most of its space between islands that an image may
 *   keep as dark black that a fill would show beside an island.
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {PadArgs}
 */
export function parsePadArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help) return { input: '', output: '', padding: 0, help: true };
	if (positionals.length !== 2)
		throw new UsageError(
			`it takes an input file or folder and an output, not ${counted(positionals.length, 'argument')}`,
		);
	const padding = Number(values['texture-padding']);
	if (!Number.isInteger(padding) || padding < 1)
		throw new UsageError(
			`--texture-padding takes a whole number of texels from 1, such as 8, not "${values['texture-padding']}"`,
		);
	const failBlackShare =
		values['fail-black-share'] === undefined
			? undefined
			: readShare('--fail-black-share', values['fail-black-share'], '0.01');
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	return {
		input: resolve(/** @type {string} */ (positionals[0])),
		output: resolve(/** @type {string} */ (positionals[1])),
		padding,
		...(failBlackShare !== undefined && { failBlackShare }),
		...(values.report !== undefined && { report: resolve(values.report) }),
		help: false,
	};
}

/**
 * The models to pad, each with the file to write and the folder that its files must lie in. A file
 * goes to the output file, or into the output folder, and its files must lie in its own folder.
 * Each model of a folder goes to its place in the output folder, and its files must lie in the
 * input folder. So every file written lies in the output folder.
 *
 * @param {string} input
 * @param {string} output
 * @returns {{ path: string, out: string, root: string }[]}
 */
export function padTargets(input, output) {
	const models = findModels(input, output);
	if (statSync(input).isFile()) {
		const out = MODEL_FILE.test(output) ? output : join(output, basename(input));
		const kind = extname(input).toLowerCase();
		if (extname(out).toLowerCase() !== kind)
			throw new UsageError(`its output ${shownPath(out)} must be a ${kind} file, as its input is`);
		if (out === input)
			throw new UsageError('its output must differ from its input, which it reads as it writes');
		return [{ path: input, out, root: dirname(input) }];
	}
	if (output === input) throw new UsageError('its output folder must differ from its input folder');
	return models.map(({ path, place }) => ({ path, out: join(output, place), root: input }));
}

/**
 * True when a path lies inside a folder.
 *
 * @param {string} folder
 * @param {string} path
 */
function inside(folder, path) {
	const rest = relative(folder, path);
	return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** Why the command neither writes nor copies a file that a model names outside the input folder. */
const OUTSIDE =
	'its file lies outside the input folder, and the command writes only inside the output';

/**
 * An image to pad, which several models or several images of a model may share.
 *
 * @typedef {object} Work
 * @property {Uint8Array} bytes
 * @property {string} mimeType
 * @property {TextureKind} kind
 * @property {CoverageGroup[]} coverage
 * @property {Promise<PaddedImage>} [result]
 */

/**
 * An image of a model, and the work that pads it, or why it has none.
 *
 * @typedef {object} ImageEntry
 * @property {number} index
 * @property {string} name
 * @property {string} mimeType
 * @property {TextureKind} kind
 * @property {number} bytes The image's size before the fill.
 * @property {Work} [work]
 * @property {string} [kept] Why the tool keeps the image as it is without looking at its pixels.
 */

/** The image types whose pixels the tool reads. */
const READ_TYPES = new Set(['image/png', 'image/jpeg', 'image/ktx2']);

/**
 * The triangles that read each image of a model, the kind of the slots that read it, and the alpha
 * rules of its base color readers, by image index. glTF-Transform reads the model only for these:
 * nothing that it reads is written.
 *
 * @param {NodeIO} io
 * @param {GltfFile} file
 * @returns {Promise<{
 *   coverage: (CoverageGroup[] | undefined)[],
 *   kinds: TextureKind[],
 *   alpha: (AlphaRule[] | null)[],
 * }>}
 */
export async function readIslands(io, file) {
	const doc = await readModelToInspect(io, file.path);
	// The reader makes one texture for each image, in the images' order.
	const textures = doc.getRoot().listTextures();
	const coverage = textureCoverage(doc);
	const kinds = textureKinds(doc);
	const alpha = baseColorAlpha(doc);
	return {
		coverage: textures.map((texture) => coverage.get(texture)),
		kinds: textures.map((texture) => kinds.get(texture) ?? 'data'),
		alpha: textures.map((texture) => alpha.get(texture) ?? null),
	};
}

/**
 * The images of a model, each joined to the work that pads it. Images that share bytes share
 * their work, with the triangles of every model that reads them: a file that several models
 * name, or a buffer view that several images name.
 *
 * @param {NodeIO} io
 * @param {string} path
 * @param {string} root The folder that the model's files must lie in.
 * @param {Map<string, Work>} works The work of every image so far, by where its bytes live.
 * @returns {Promise<ImageEntry[]>}
 */
async function planImages(io, path, root, works) {
	const file = readGltfFile(path);
	const { coverage, kinds } = await readIslands(io, file);
	return (file.json.images ?? []).map((/** @type {any} */ image, /** @type {number} */ index) => {
		const { bytes, mimeType, place, fixed } = imageOf(file, index);
		const kind = kinds[index] ?? 'data';
		const groups = coverage[index];
		/** @type {ImageEntry} */
		const entry = {
			index,
			name: image.name ?? (place.in === 'file' ? place.uri : `image ${index}`),
			mimeType,
			kind,
			bytes: bytes.byteLength,
		};
		const key =
			place.in === 'file'
				? resolve(dirname(path), place.uri)
				: place.in === 'view'
					? `${path} view ${place.view}`
					: `${path} image ${index}`;
		// The file that a new image would be written to: its own, or the buffer that holds it.
		const bufferUri =
			place.in === 'view'
				? file.json.buffers?.[file.json.bufferViews[place.view].buffer]?.uri
				: undefined;
		const home =
			place.in === 'file'
				? key
				: typeof bufferUri === 'string' && !bufferUri.startsWith('data:')
					? resolve(dirname(path), decodeURIComponent(bufferUri))
					: undefined;
		const kept = !READ_TYPES.has(mimeType)
			? `the tool reads PNG, JPEG and Basis Universal KTX2 images, not ${mimeType || 'an image of no type'}`
			: !groups
				? 'no triangle reads it'
				: home !== undefined && !inside(root, home)
					? OUTSIDE
					: fixed;
		if (kept) return { ...entry, kept };
		const known = works.get(key);
		const work = known ?? { bytes, mimeType, kind, coverage: [] };
		if (KIND_ORDER.indexOf(kind) < KIND_ORDER.indexOf(work.kind)) work.kind = kind;
		work.coverage.push(...(groups ?? []));
		works.set(key, work);
		return { ...entry, work };
	});
}

/**
 * The record of one image in the report.
 *
 * @typedef {object} PadImageRecord
 * @property {number} index The image's index in the model.
 * @property {string} name
 * @property {string} mimeType
 * @property {TextureKind} kind
 * @property {number} width 0 when the tool did not read its pixels.
 * @property {number} height
 * @property {boolean} padded True when the image was written again.
 * @property {string} [kept] Why the image keeps its bytes.
 * @property {number | null} gutter The share of its texels outside every UV island.
 * @property {{ before: number, after: number } | null} black The share of pure black texels.
 * @property {{ before: number, after: number } | null} gutterBlack The same share among the
 *   texels outside every UV island.
 * @property {{ before: number, after: number } | null} gutterNearBlack The share of near-black
 *   texels outside every UV island: red, green and blue all at most the format's dark limit.
 * @property {number | null} gutterSeam The share of the space between islands that the fill would
 *   show beside an island and that is dark: black that a correct padding removes.
 * @property {{ mean: number, max: number } | null} islandChange A JPEG's change of the island
 *   texels' red, green and blue values, out of 255.
 * @property {{ before: number, after: number }} bytes
 */

/**
 * The record of an image, from its entry and the result of its work.
 *
 * @param {ImageEntry} entry
 * @param {PaddedImage | undefined} result
 * @returns {PadImageRecord}
 */
function imageRecord(entry, result) {
	const kept = result ? result.kept : entry.kept;
	return {
		index: entry.index,
		name: entry.name,
		mimeType: entry.mimeType,
		kind: entry.kind,
		width: result?.width ?? 0,
		height: result?.height ?? 0,
		padded: Boolean(result?.bytes),
		...(kept !== undefined && { kept }),
		gutter: result?.gutter ?? null,
		black: result?.black ?? null,
		gutterBlack: result?.gutterBlack ?? null,
		gutterNearBlack: result?.gutterNearBlack ?? null,
		gutterSeam: result?.gutterSeam ?? null,
		islandChange: result?.islandChange ?? null,
		bytes: { before: entry.bytes, after: result?.bytes?.byteLength ?? entry.bytes },
	};
}

/**
 * The report's line for an image.
 *
 * @param {PadImageRecord} record
 */
function imageLine(record) {
	const type = imageTypeName(record.mimeType);
	const size = record.width > 0 ? `, ${record.width} x ${record.height}` : '';
	const facts = [];
	if (record.gutter !== null)
		facts.push(`${(100 * record.gutter).toFixed(1)}% of its texels between UV islands`);
	if (record.black && record.gutterBlack)
		facts.push(
			`pure black ${percent(record.black.before)} to ${percent(record.black.after)} of the image, ${percent(record.gutterBlack.before)} to ${percent(record.gutterBlack.after)} of the space between islands`,
		);
	if (record.gutterNearBlack)
		facts.push(
			`near black ${percent(record.gutterNearBlack.before)} to ${percent(record.gutterNearBlack.after)} of the space between islands`,
		);
	if (record.gutterSeam !== null)
		facts.push(
			`${percent(record.gutterSeam)} of the space between islands dark where a fill would show it`,
		);
	if (record.islandChange)
		facts.push(
			`island texels moved ${record.islandChange.mean.toFixed(2)} on average and ${record.islandChange.max} at most, of 255`,
		);
	facts.push(
		record.padded
			? `padded, ${shownBytes(record.bytes.before)} to ${shownBytes(record.bytes.after)}`
			: `kept as it is, since ${record.kept}`,
	);
	return `  ${record.name} (${record.kind} map, ${type}${size}): ${facts.join('; ')}`;
}

/**
 * Writes a model with its padded images, and the files it names beside it. A file that the
 * model names and that changes may not land on its own source. A file that lies outside the
 * model's folder is not copied, since its copy would land outside the output.
 *
 * @param {string} path
 * @param {string} out
 * @param {string} root The folder that the model's files must lie in.
 * @param {Map<number, Uint8Array>} images The new bytes of the images that the fill changed.
 * @param {Set<string>} written The files written so far, which a second model that names them
 *   does not write again.
 * @returns {{ bytes: number, outside: string[] }} The bytes written, and the files not copied.
 */
function writeModel(path, out, root, images, written) {
	const from = dirname(path);
	const to = dirname(out);
	const file = readGltfFile(path);
	const { model, files } = patchGltf(file, images);
	for (const name of files.keys()) {
		const source = resolve(from, name);
		if (!inside(root, source))
			throw new Error(
				`its file ${name} lies outside the input folder, where the command does not write`,
			);
		if (resolve(to, name) === source)
			throw new Error(
				`its file ${name} would be written over its own source; give an output folder other than the input's`,
			);
	}
	let bytes = 0;
	/**
	 * @param {string} target
	 * @param {() => void} write
	 * @param {number} size
	 */
	const once = (target, write, size) => {
		if (written.has(target)) return;
		written.add(target);
		mkdirSync(dirname(target), { recursive: true });
		write();
		bytes += size;
	};
	once(out, () => writeFileSync(out, model), model.byteLength);
	for (const [name, data] of files) {
		const target = resolve(to, name);
		once(target, () => writeFileSync(target, data), data.byteLength);
	}
	/** @type {string[]} */
	const outside = [];
	for (const name of namedUris(file.json)) {
		const source = resolve(from, name);
		if (!inside(root, source)) {
			outside.push(name);
			continue;
		}
		const target = resolve(to, name);
		if (target === source || files.has(name)) continue;
		once(target, () => copyFileSync(source, target), statSync(source).size);
	}
	return { bytes, outside };
}

/**
 * Runs the command, and returns its exit code. The images of every model pad at once, one on each
 * worker thread.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, output, padding, failBlackShare, report, help } = parsePadArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const start = performance.now();
	const targets = padTargets(input, output);
	const io = await glTFIO();
	/** @type {Map<string, Work>} */
	const works = new Map();
	/** @type {{ path: string, out: string, root: string, images: ImageEntry[] }[]} */
	const planned = [];
	let failed = 0;
	/** @param {string} path @param {unknown} error */
	const fail = (path, error) => {
		failed++;
		console.error(`${shownPath(path)}: ${error instanceof Error ? error.message : String(error)}`);
	};
	for (const { path, out, root } of targets) {
		try {
			planned.push({ path, out, root, images: await planImages(io, path, root, works) });
		} catch (error) {
			fail(path, error);
		}
	}
	const pool = /** @type {ReturnType<typeof workerPool<PadJob, PaddedImage>>} */ (
		workerPool(defaultJobs(), new URL('./pad-worker.js', import.meta.url))
	);
	try {
		for (const work of works.values())
			work.result = pool.encode({
				bytes: work.bytes,
				mimeType: work.mimeType,
				kind: work.kind,
				padding,
				coverage: work.coverage,
			});
		await Promise.allSettled([...works.values()].map((work) => work.result));
	} finally {
		await pool.close();
	}
	/** @type {Set<string>} */
	const written = new Set();
	const models = [];
	let overLimit = 0;
	for (const { path, out, root, images } of planned) {
		try {
			/** @type {Map<number, Uint8Array>} */
			const changed = new Map();
			const records = [];
			for (const entry of images) {
				const result = entry.work && (await entry.work.result);
				if (result?.bytes) changed.set(entry.index, result.bytes);
				records.push(imageRecord(entry, result));
			}
			for (const record of records) {
				if (
					failBlackShare === undefined ||
					record.gutterSeam === null ||
					record.gutterSeam <= failBlackShare
				)
					continue;
				overLimit++;
				console.error(
					`${shownPath(path)}: ${record.name} keeps ${percent(record.gutterSeam)} of the space between its islands as dark black that a fill would show beside an island, more than the ${percent(failBlackShare)} allowed${record.kept === undefined ? '' : `, since ${record.kept}`}`,
				);
			}
			const { bytes, outside } = writeModel(path, out, root, changed, written);
			const padded = records.filter((record) => record.padded).length;
			console.log(
				[
					`${shownPath(path)} to ${shownPath(out)}: ${padded} of ${counted(records.length, 'image')} padded, ${counted(padding, 'texel')} of ring, ${shownBytes(bytes)} written`,
					...records.map(imageLine),
					...outside.map(
						(name) =>
							`  ${name}: not copied, since it lies outside the input folder; place it beside the output yourself`,
					),
				].join('\n'),
			);
			models.push({ model: path, output: out, images: records, notCopied: outside });
		} catch (error) {
			fail(path, error);
		}
	}
	if (targets.length > 1)
		console.log(
			`${counted(models.length, 'model')} in ${((performance.now() - start) / 1000).toFixed(1)} s`,
		);
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(
			report,
			`${JSON.stringify({ texturePadding: padding, failBlackShare: failBlackShare ?? null, models }, null, '\t')}\n`,
		);
	}
	if (failed > 0) console.error(`${counted(failed, 'model')} failed`);
	if (overLimit > 0) console.error(`${counted(overLimit, 'image')} over the black share limit`);
	return failed > 0 || overLimit > 0 ? 1 : 0;
}
