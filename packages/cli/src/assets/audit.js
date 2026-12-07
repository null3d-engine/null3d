// null3d assets audit: lists the images of a model or a folder of models, with what the download
// and the GPU pay for each, and checks them against a budget file. Nothing is written but the
// report.
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readArguments, readShare, UsageError } from '../args.js';
import { counted, imageTypeName, percent, shownPath } from '../text.js';
import { imageHeader } from './audit-image.js';
import {
	classOf,
	exceptionFor,
	MAP_ROLES,
	maxBlackShareOf,
	maxSizeOf,
	readBudgetFile,
} from './budget-file.js';
import { defaultJobs, workerPool } from './encoder-pool.js';
import { imageOf, readGltfFile } from './glb-patch.js';
import { imageType } from './image-files.js';
import { inputFiles, MODEL_FILE } from './optimize.js';
import { readIslands } from './pad.js';
import { fullLevels } from './pad-image.js';
import { DEFAULT_TEXTURE_PADDING, KIND_ORDER, PAINTED_DARK } from './padding.js';
import { glTFIO } from './pipeline.js';
import { shownBytes } from './report.js';

/** @import { NodeIO } from '@gltf-transform/core' */
/** @import { Codec } from './encoder.js' */
/** @import { MeasureJob, Measures } from './audit-image.js' */
/** @import { Budget, BudgetClass, ImageRule, Rules } from './budget-file.js' */
/** @import { GltfFile } from './glb-patch.js' */
/** @import { AlphaRule, CoverageGroup } from './padding.js' */

const OPTIONS = /** @type {const} */ ({
	budget: { type: 'string' },
	'fail-black-share': { type: 'string' },
	'fail-dark-share': { type: 'string' },
	'texture-padding': { type: 'string', default: String(DEFAULT_TEXTURE_PADDING) },
	report: { type: 'string' },
	root: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

/** The most dark black that a marked image may keep in its gutter: 1 per cent. */
export const MARKED_BLACK_GATE = 0.01;

export const HELP = `Usage: bunx @null3d/cli assets audit <input> [options]

Lists the images of each model, and checks them against a budget file. The input is a .glb or
.gltf file, or a folder, whose .glb and .gltf files it takes with those in its subfolders.

For each image it gives its type, its size, its bytes, and whether the model holds it or names a
file of its own. A KTX2 file also gives its mip levels and its Basis Universal format, ETC1S or
UASTC. It names each image that nothing reads. For each image that triangles read it gives the
share of the space between its UV islands that a fill would show beside an island and that is
dark: black that a correct padding removes. A base color map also gives the share of its texels
between UV islands, the share of pure black texels, and the share of its island texels whose
brightest channel is below ${PAINTED_DARK} of 255: shading that a bake painted into the map. Above a
share of 0.2 of those, the text adds a note that the surface darkens twice under a light map.

In a folder, it also lists the loose files that no model names: images, and the engine's light
maps with their light and direction pages.

A budget file sorts the models and loose files into classes by globs of their paths from the
budget file's folder, and sets each class's limits: the largest side of an image, by map role
if needed, the bytes of the class's images, the image types, no images inside a model, no image
that nothing reads, and the largest black share of a base color map. Its exceptions waive a
limit for named images, each with its reason. The command exits with 1 when a limit fails or a
file cannot be read.

A KTX2 image that carries \`assets pad\`'s padding mark promises filled space between its islands:
it fails by default when that space keeps dark black that a fill would show, more than ${MARKED_BLACK_GATE}
of its space between islands. --fail-black-share sets the limit for every image, marked or not.

Options:
  --budget <file.json>   The classes and limits to check
  --fail-black-share <share>  Exit with 1 when an image keeps more than this share of its space
                              between islands as dark black that a fill would show, as 0.01
  --fail-dark-share <share>   Exit with 1 when a base color map paints more than this share of
                              its island texels dark, as 0.2
  --texture-padding <texels>  The ring of texels that a fill copies an island's edge into (${DEFAULT_TEXTURE_PADDING})
  --report <file.json>   Also write the report as a JSON file
  --root <folder>        The folder that paths start from, which holds the input. Without it,
                         the budget file's folder, or with no budget file the input folder`;

/**
 * @typedef {object} AuditArgs
 * @property {string} input
 * @property {string} [budget]
 * @property {number} [failBlackShare]
 * @property {number} [failDarkShare]
 * @property {number} padding
 * @property {string} [report]
 * @property {string} [root]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {AuditArgs}
 */
export function parseAuditArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help) return { input: '', padding: 0, help: true };
	if (positionals.length !== 1)
		throw new UsageError(
			`it takes one model file or folder, not ${counted(positionals.length, 'argument')}`,
		);
	for (const option of /** @type {const} */ (['budget', 'report'])) {
		const value = values[option];
		if (value !== undefined && !/\.json$/i.test(value))
			throw new UsageError(`--${option} must name a .json file, not "${value}"`);
	}
	const padding = Number(values['texture-padding']);
	if (!Number.isInteger(padding) || padding < 1)
		throw new UsageError(
			`--texture-padding takes a whole number of texels from 1, such as 8, not "${values['texture-padding']}"`,
		);
	const failBlackShare =
		values['fail-black-share'] === undefined
			? undefined
			: readShare('--fail-black-share', values['fail-black-share'], '0.01');
	const failDarkShare =
		values['fail-dark-share'] === undefined
			? undefined
			: readShare('--fail-dark-share', values['fail-dark-share'], '0.2');
	return {
		input: resolve(/** @type {string} */ (positionals[0])),
		padding,
		...(values.budget !== undefined && { budget: resolve(values.budget) }),
		...(failBlackShare !== undefined && { failBlackShare }),
		...(failDarkShare !== undefined && { failDarkShare }),
		...(values.report !== undefined && { report: resolve(values.report) }),
		...(values.root !== undefined && { root: resolve(values.root) }),
		help: false,
	};
}

/**
 * A use of an image: a slot of a material, or a light map that the file lists for its nodes.
 *
 * @typedef {object} ImageUse
 * @property {string} role The slot's name without its `Texture` ending, such as `baseColor`, or
 *   `lightMap` for a light map.
 * @property {string | null} material The material's name, or `material <index>`; null for a use
 *   of no material.
 */

/**
 * An image of a model or a loose file in the report.
 *
 * @typedef {object} ImageRecord
 * @property {number} index The image's index in the model, or the page's in a light map.
 * @property {string} name Its name, or else its file's address, or else `image <index>`.
 * @property {string} mimeType Its type, from its first bytes, or from the model when they give
 *   none. A light map's page is `application/octet-stream`.
 * @property {string} [format] A light map page's format, such as `rgb8`.
 * @property {'view' | 'data' | 'file'} place Where its bytes live: a buffer view, a data address, or
 *   a file of its own.
 * @property {string} [file] Its file's path from the root folder.
 * @property {number} width 0 when its header gives no size.
 * @property {number} height
 * @property {number} levels The mip levels that it stores.
 * @property {Codec} [codec] A KTX2 file's Basis Universal format.
 * @property {number} bytes
 * @property {ImageUse[]} uses What reads it, none for an unreferenced image or a loose image.
 * @property {number | null} gutter For a base color map, the share of its texels whose centers no
 *   triangle of the model covers; else null.
 * @property {number | null} black For a base color map, the share of its texels that are pure
 *   black and not fully transparent; else null.
 * @property {number | null} seam The share of the space between islands that a fill would show
 *   beside an island and that is dark: black that a correct padding removes.
 * @property {number | null} dark For a base color map, the share of its island texels whose
 *   brightest channel is below {@link PAINTED_DARK}: shading painted into the map.
 * @property {boolean} marked True for a KTX2 image that carries the tool's padding mark.
 * @property {string} [unmeasured] Why a base color map has no black share or no gutter share.
 */

/**
 * A model in the report.
 *
 * @typedef {object} ModelRecord
 * @property {string} path Its path from the root folder, with `/` between folders.
 * @property {string | null} class The class that took it, or null.
 * @property {number} bytes The model file's size.
 * @property {ImageRecord[]} images
 * @property {string[]} errors Why the model, or an image of it, could not be read.
 */

/**
 * A file of the input folder that no model names: an image, or a light map in the engine's
 * baked-light format, whose images are its light page and its direction page.
 *
 * @typedef {object} LooseRecord
 * @property {string} path Its path from the root folder, with `/` between folders.
 * @property {'image' | 'light map'} kind
 * @property {string | null} class The class that took it, or null.
 * @property {number} bytes The file's size, with a light map's pages.
 * @property {ImageRecord[]} images
 * @property {string[]} errors Why the file, or a page of it, could not be read.
 */

/**
 * A limit that an image or a class failed.
 *
 * @typedef {object} Failure
 * @property {ImageRule | 'maxImageBytes' | 'maxGutterSeam' | 'maxDarkShare'} rule
 * @property {string | null} class
 * @property {string} [path] The path of the model or loose file, for a rule of an image.
 * @property {number} [index] The image's index in the model, or the page's in a light map.
 * @property {string} [image] The image's name.
 * @property {number | string | null} value What the image or class has: the largest side, a
 *   share, bytes or a type.
 * @property {number | string | readonly string[] | boolean} limit
 * @property {string} message
 * @property {string} [reason] Why the budget file waives the failure, for a waived one.
 */

/**
 * The count and bytes of a set of images.
 *
 * @typedef {{ count: number, bytes: number }} Tally
 */

/**
 * The figures of a class, or of every model.
 *
 * @typedef {object} ClassFigures
 * @property {string | null} name The class's name, or null for the models that no class takes.
 * @property {number} models
 * @property {number} images The images of its models, one for each model that holds or names one.
 * @property {number} textures The stored images: each file once, and each image inside a model.
 * @property {number} bytes The stored images' bytes.
 * @property {Tally} loose The images of the loose files, with each light map's pages, which the
 *   other figures leave out.
 * @property {Tally} embedded The images inside the models.
 * @property {Tally} unreferenced The images that no material of their model reads.
 * @property {Tally} extensionOnly The images that only extensions' slots read, none of glTF's five:
 *   base color, metal-rough, normal, occlusion and emissive. A tool that reads those five alone
 *   counts them as unreferenced too.
 * @property {Record<string, Tally>} roles The stored images by each map role that reads them. An
 *   image that two roles read counts under both.
 * @property {Record<string, Tally>} types The stored images by type.
 * @property {Partial<Record<Codec, Tally>>} codecs The stored KTX2 images by Basis Universal
 *   format.
 * @property {{ rule: string, checked: number, failed: number, waived: number }[]} rules How each
 *   limit that the class sets fared.
 */

/**
 * The audit's report.
 *
 * @typedef {object} AuditReport
 * @property {string} input
 * @property {string | null} budget
 * @property {string} root The folder that paths start from.
 * @property {boolean} pass True when no limit failed and every file could be read.
 * @property {ModelRecord[]} models
 * @property {LooseRecord[]} loose
 * @property {ClassFigures[]} classes Each class of the budget file in its order, then the files
 *   that no class takes, when there are any.
 * @property {Omit<ClassFigures, 'name' | 'rules'>} totals Every model, each stored image once.
 * @property {Failure[]} failures
 * @property {Failure[]} waived
 * @property {string} blackRule What the black share counts.
 * @property {number | null} failBlackShare The limit that `--fail-black-share` set, or null.
 * @property {number | null} failDarkShare The limit that `--fail-dark-share` set, or null.
 * @property {number} markedBlackShare The limit above which a marked KTX2 image fails by default.
 */

/** The texels that the black share counts, as the report states it. */
export const BLACK_RULE =
	"a base color map's texels on its first level whose red, green and blue are 0 and whose alpha is not 0, as a share of all its texels";

/** The map roles of glTF's own material slots, which every glTF reader knows. */
const CORE_ROLES = new Set(['baseColor', 'metallicRoughness', 'normal', 'occlusion', 'emissive']);

/** The order of the map roles in the report: glTF's own first, then the extensions' known ones. */
const ROLE_ORDER = new Map([...MAP_ROLES].map((role, k) => [role, k]));

/** Sorts map roles into the report's order, with roles that no known slot has last by name. */
const byRoleOrder = (/** @type {string} */ a, /** @type {string} */ b) =>
	(ROLE_ORDER.get(a) ?? ROLE_ORDER.size) - (ROLE_ORDER.get(b) ?? ROLE_ORDER.size) ||
	(a < b ? -1 : a > b ? 1 : 0);

/**
 * The uses of each image of a model: each slot of each material, glTF's own and every
 * extension's, that names a texture, for each image that the texture names as its source or as an
 * extension's source. Each light map that `NEEDLE_lightmaps` lists for the file's nodes is a use
 * too, as the engine reads it. Each use of a texture with no image adds an error.
 *
 * @param {any} json
 * @param {string[]} errors
 * @returns {Map<number, ImageUse[]>}
 */
function imageUses(json, errors) {
	/** @type {Map<number, ImageUse[]>} */
	const uses = new Map();
	/**
	 * Adds a use for each image of a texture, or an error when it has none.
	 *
	 * @param {unknown} index
	 * @param {ImageUse} use
	 * @param {string} reader What reads the texture, for the error.
	 */
	const read = (index, use, reader) => {
		const texture = Number.isInteger(index)
			? json.textures?.[/** @type {number} */ (index)]
			: undefined;
		const sources = [
			texture?.source,
			...Object.values(texture?.extensions ?? {}).map((/** @type {any} */ e) => e?.source),
		].filter((source) => Number.isInteger(source) && json.images?.[source] !== undefined);
		if (sources.length === 0)
			errors.push(`${reader} reads texture ${index}, and that texture has no image`);
		for (const source of sources) {
			const list = uses.get(source) ?? [];
			list.push(use);
			uses.set(source, list);
		}
	};
	(json.materials ?? []).forEach((/** @type {any} */ material, /** @type {number} */ m) => {
		const name = typeof material?.name === 'string' ? material.name : `material ${m}`;
		/** @param {any} object */
		const walk = (object) => {
			for (const [key, value] of Object.entries(object)) {
				if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
				if (!key.endsWith('Texture') || !Number.isInteger(value.index)) {
					walk(value);
					continue;
				}
				const role = key.slice(0, -'Texture'.length);
				read(value.index, { role, material: name }, `material "${name}" in its ${role} slot`);
			}
		};
		if (typeof material === 'object' && material !== null) walk(material);
	});
	// The engine reads an entry of the light map kind, 0, whose own index is a whole number below
	// the count of entries and whose pointer names a texture of the file.
	const entries = json.extensions?.NEEDLE_lightmaps?.textures;
	if (Array.isArray(entries))
		entries.forEach((/** @type {any} */ entry, /** @type {number} */ k) => {
			if (typeof entry !== 'object' || entry === null || (entry.type ?? 0) !== 0) return;
			if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= entries.length)
				return;
			const match =
				typeof entry.pointer === 'string' ? /^\/?textures\/(\d+)$/.exec(entry.pointer) : null;
			if (match)
				read(Number(match[1]), { role: 'lightMap', material: null }, `NEEDLE_lightmaps entry ${k}`);
		});
	return uses;
}

/** A path with `/` between its folders. */
const posix = (/** @type {string} */ path) => path.split(sep).join('/');

/** True for a use of an image as a base color map. */
const asBaseColor = (/** @type {ImageUse} */ use) => use.role === 'baseColor';

/**
 * An image to measure, which several models or images may share, and the records that take its
 * figures.
 *
 * @typedef {object} Measure
 * @property {MeasureJob} job
 * @property {{ record: ImageRecord, base: boolean }[]} records One for each entry of the job's
 *   coverages, with true for a record that reads the image as its base color.
 * @property {(string | undefined)[]} notes Why an entry's triangles could not be read.
 */

/**
 * Reads one model and its images, and adds the images that triangles read to the measures.
 *
 * @param {string} path
 * @param {string} base The folder that the report's paths start from.
 * @param {Map<string, Measure>} measures The images so far, by where their bytes live.
 * @param {() => Promise<NodeIO>} reader
 * @param {number} padding The ring of texels that a fill copies an island's edge into.
 * @returns {Promise<{ record: ModelRecord, keys: string[] }>} The model's record, and where each
 *   of its images' bytes live, in its images' order.
 */
async function readModel(path, base, measures, reader, padding) {
	/** @type {ModelRecord} */
	const record = {
		path: posix(relative(base, path)),
		class: null,
		bytes: statSync(path).size,
		images: [],
		errors: [],
	};
	/** @type {string[]} */
	const keys = [];
	/** @type {GltfFile} */
	let file;
	try {
		file = readGltfFile(path);
	} catch (error) {
		record.errors.push(
			`it cannot be read: ${error instanceof Error ? error.message : String(error)}`,
		);
		return { record, keys };
	}
	const uses = imageUses(file.json, record.errors);
	/** @type {{ index: number, record: ImageRecord, bytes: Uint8Array, mimeType: string, key: string, base: boolean }[]} */
	const used = [];
	const images = /** @type {any[]} */ (file.json.images ?? []);
	images.forEach((image, index) => {
		let found;
		try {
			found = imageOf(file, index);
		} catch (error) {
			record.errors.push(
				`its image ${index} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
			);
			return;
		}
		const { bytes, place } = found;
		const name =
			typeof image?.name === 'string' && image.name !== ''
				? image.name
				: place.in === 'file'
					? place.uri
					: `image ${index}`;
		const mimeType = imageType(bytes, name) ?? found.mimeType;
		const header = imageHeader(bytes, mimeType);
		const filePath = place.in === 'file' ? resolve(dirname(path), place.uri) : undefined;
		/** @type {ImageRecord} */
		const entry = {
			index,
			name,
			mimeType,
			place: place.in,
			...(filePath !== undefined && { file: posix(relative(base, filePath)) }),
			width: header.width,
			height: header.height,
			levels: header.levels,
			...(header.codec && { codec: header.codec }),
			bytes: bytes.byteLength,
			uses: uses.get(index) ?? [],
			gutter: null,
			black: null,
			seam: null,
			dark: null,
			marked: false,
		};
		// A file counts once by its real path, so two links to it are one stored image.
		const key =
			filePath === undefined
				? `${realpathSync(path)} ${place.in === 'view' ? `view ${place.view}` : `image ${index}`}`
				: realpathSync(filePath);
		record.images.push(entry);
		keys.push(key);
		if (entry.uses.length === 0) return;
		used.push({
			index,
			record: entry,
			bytes,
			mimeType,
			key,
			base: entry.uses.some(asBaseColor),
		});
	});
	if (used.length === 0) return { record, keys };
	/** @type {(CoverageGroup[] | undefined)[]} */
	let coverage = [];
	/** @type {import('./encoder.js').TextureKind[]} */
	let kinds = [];
	/** @type {(AlphaRule[] | null)[]} */
	let alpha = [];
	/** @type {string | undefined} */
	let note;
	try {
		({ coverage, kinds, alpha } = await readIslands(await reader(), file));
	} catch (error) {
		note = `its triangles cannot be read: ${error instanceof Error ? error.message : String(error)}`;
	}
	for (const { index, record: entry, bytes, mimeType, key, base } of used) {
		const groups = coverage[index] ?? null;
		if (!base && groups === null) continue;
		let measure = measures.get(key);
		if (!measure) {
			measure = {
				job: {
					bytes,
					mimeType,
					width: entry.width,
					height: entry.height,
					levels: mimeType === 'image/ktx2' ? entry.levels : fullLevels(entry.width, entry.height),
					kind: kinds[index] ?? 'data',
					padding,
					coverages: [],
					alpha: [],
				},
				records: [],
				notes: [],
			};
			measures.set(key, measure);
		} else {
			const kind = kinds[index] ?? 'data';
			if (KIND_ORDER.indexOf(kind) < KIND_ORDER.indexOf(measure.job.kind ?? 'data'))
				measure.job.kind = kind;
		}
		measure.job.coverages.push(groups);
		measure.job.alpha ??= [];
		measure.job.alpha.push(base ? (alpha[index] ?? null) : null);
		measure.records.push({ record: entry, base });
		measure.notes.push(note ?? (groups ? undefined : 'no triangle reads it'));
	}
	return { record, keys };
}

/** The endings of the image files that the loose files of a folder may be. */
const IMAGE_FILE = /\.(?:ktx2|png|jpe?g|webp|avif)$/i;

/** The marker of the engine's baked-light files, which a light map's metadata starts with. */
const BAKED_LIGHT_FORMAT = 'null3d.baked-light';

/** The bytes of each texel of a light map's light page, by its encoding. */
const LIGHT_PAGE_BYTES = /** @type {Record<string, number>} */ ({ rgb8: 3, rgba16float: 8 });

/** The bytes of each texel of a light map's direction page: three signed bytes. */
const DIRECTION_TEXEL_BYTES = 3;

/** The largest JSON file that the audit reads to see whether it is a light map's metadata. */
const LIGHT_MAP_MOST_BYTES = 1 << 20;

/** The reason of a caught error. */
const reasonOf = (/** @type {unknown} */ error) =>
	error instanceof Error ? error.message : String(error);

/**
 * A loose image file, with its type, size and bytes.
 *
 * @param {string} path
 * @param {string} root
 * @returns {LooseRecord}
 */
function looseImage(path, root) {
	const name = basename(path);
	/** @type {LooseRecord} */
	const record = {
		path: posix(relative(root, path)),
		kind: 'image',
		class: null,
		bytes: 0,
		images: [],
		errors: [],
	};
	let bytes;
	try {
		bytes = new Uint8Array(readFileSync(path));
	} catch (error) {
		record.errors.push(`it cannot be read: ${reasonOf(error)}`);
		return record;
	}
	const mimeType = imageType(bytes, name) ?? '';
	const header = imageHeader(bytes, mimeType);
	record.bytes = bytes.byteLength;
	record.images.push({
		index: 0,
		name,
		mimeType,
		place: 'file',
		file: record.path,
		width: header.width,
		height: header.height,
		levels: header.levels,
		...(header.codec && { codec: header.codec }),
		bytes: bytes.byteLength,
		uses: [],
		gutter: null,
		black: null,
		seam: null,
		dark: null,
		marked: false,
	});
	return record;
}

/**
 * A light map in the engine's baked-light format, with its light page and its direction page as
 * its images, at the sizes that its metadata gives. Each fault that the engine's reader refuses in
 * the sizes, the encoding or the bytes of a page is an error. Undefined for a JSON file of another
 * kind.
 *
 * @param {string} path The metadata file.
 * @param {string} root
 * @returns {LooseRecord | undefined}
 */
export function lightMapOf(path, root) {
	/** @type {any} */
	let file;
	let bytes;
	try {
		bytes = statSync(path).size;
		if (bytes > LIGHT_MAP_MOST_BYTES) return undefined;
		file = JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		return undefined;
	}
	if (file?.format !== BAKED_LIGHT_FORMAT || file.kind !== 'light-map') return undefined;
	/** @type {LooseRecord} */
	const record = {
		path: posix(relative(root, path)),
		kind: 'light map',
		class: null,
		bytes,
		images: [],
		errors: [],
	};
	/** @param {string} name @param {unknown} value */
	const sideOf = (name, value) => {
		if (Number.isInteger(value) && /** @type {number} */ (value) >= 1)
			return /** @type {number} */ (value);
		record.errors.push(
			`its ${name} is ${JSON.stringify(value)}, and it takes a whole number of 1 or more`,
		);
		return 0;
	};
	const texelBytes = LIGHT_PAGE_BYTES[file.encoding];
	if (texelBytes === undefined)
		record.errors.push(
			`its encoding is ${JSON.stringify(file.encoding)}; it takes ${Object.keys(LIGHT_PAGE_BYTES)
				.map((key) => `"${key}"`)
				.join(' or ')}`,
		);
	const width = sideOf('width', file.width);
	const height = sideOf('height', file.height);
	const pages = [
		{
			key: 'radianceFile',
			role: 'lightMap',
			format: String(file.encoding),
			width,
			height,
			texelBytes,
		},
	];
	if (file.directionFile !== undefined)
		pages.push({
			key: 'directionFile',
			role: 'lightMapDirection',
			format: 'direction',
			width:
				file.directionWidth === undefined ? width : sideOf('directionWidth', file.directionWidth),
			height:
				file.directionHeight === undefined
					? height
					: sideOf('directionHeight', file.directionHeight),
			texelBytes: DIRECTION_TEXEL_BYTES,
		});
	pages.forEach((page, index) => {
		const name = file[page.key];
		if (typeof name !== 'string' || name === '' || basename(name) !== name) {
			record.errors.push(
				`its ${page.key} is ${JSON.stringify(name)}, not the name of a file beside it`,
			);
			return;
		}
		const at = join(dirname(path), name);
		let size;
		try {
			size = statSync(at).size;
		} catch (error) {
			record.errors.push(`its ${page.key} ${name} cannot be read: ${reasonOf(error)}`);
			return;
		}
		const wanted = page.width * page.height * (page.texelBytes ?? 0);
		if (wanted > 0 && size !== wanted)
			record.errors.push(
				`its ${name} holds ${size} bytes, and ${page.width} x ${page.height} texels of ${page.texelBytes} bytes need ${wanted}`,
			);
		record.bytes += size;
		record.images.push({
			index,
			name,
			mimeType: 'application/octet-stream',
			format: page.format,
			place: 'file',
			file: posix(relative(root, at)),
			width: page.width,
			height: page.height,
			levels: 1,
			bytes: size,
			uses: [{ role: page.role, material: null }],
			gutter: null,
			black: null,
			seam: null,
			dark: null,
			marked: false,
		});
	});
	return record;
}

/**
 * The loose files of a folder, in path order: each image file that no model of the run names,
 * and each light map in the engine's baked-light format. A light map's pages are not images, so
 * they are never loose images. A file that links reach by several paths comes once, under its
 * first path.
 *
 * @param {string} folder
 * @param {readonly string[]} names The paths of the folder's files from it, in order.
 * @param {string} root
 * @param {ReadonlySet<string>} named The real paths of the files that the models name.
 * @returns {LooseRecord[]}
 */
function looseFiles(folder, names, root, named) {
	/** @type {LooseRecord[]} */
	const records = [];
	const seen = new Set(named);
	for (const name of names) {
		const image = IMAGE_FILE.test(name);
		if (!image && !/\.json$/i.test(name)) continue;
		const path = join(folder, name);
		let real;
		try {
			if (!statSync(path).isFile()) continue;
			real = realpathSync(path);
		} catch {
			continue;
		}
		if (seen.has(real)) continue;
		seen.add(real);
		const record = image ? looseImage(path, root) : lightMapOf(path, root);
		if (record) records.push(record);
	}
	return records;
}

/**
 * Measures every base color map at once, one on each worker thread, and writes the figures into
 * the records that read it.
 *
 * @param {Iterable<Measure>} measures
 */
async function measureAll(measures) {
	const list = [...measures];
	if (list.length === 0) return;
	const pool = /** @type {ReturnType<typeof workerPool<MeasureJob, Measures>>} */ (
		workerPool(Math.min(defaultJobs(), list.length), new URL('./audit-worker.js', import.meta.url))
	);
	try {
		await Promise.all(
			list.map(async ({ job, records, notes }) => {
				/** @type {Measures} */
				let result;
				try {
					result = await pool.encode(job);
				} catch (error) {
					const unmeasured = `it cannot be measured: ${error instanceof Error ? error.message : String(error)}`;
					result = {
						black: null,
						unmeasured,
						gutters: records.map(() => null),
						seams: records.map(() => null),
						dark: records.map(() => null),
						marked: false,
					};
				}
				records.forEach(({ record, base }, k) => {
					record.seam = result.seams[k] ?? null;
					record.marked = result.marked;
					if (!base) return;
					record.black = result.black;
					record.gutter = result.gutters[k] ?? null;
					record.dark = result.dark[k] ?? null;
					const unmeasured = [result.unmeasured, notes[k]].filter(Boolean).join('; ');
					if (unmeasured) record.unmeasured = unmeasured;
				});
			}),
		);
	} finally {
		await pool.close();
	}
}

/** A class as a message names it. */
const className = (/** @type {string | null} */ name) =>
	name === null ? 'the budget file' : `class ${name}`;

/**
 * Checks each image of a model or a loose file against its class's limits, and adds each failure,
 * or each failure that an exception waives, to the report. The rules of a model's images alone,
 * `embeddedImages` and `unreferencedImages`, pass over loose files, and the type rule passes over
 * a light map's pages, which are not images.
 *
 * @param {ModelRecord | LooseRecord} model
 * @param {Budget} budget
 * @param {BudgetClass | undefined} budgetClass
 * @param {Map<string, { checked: number, failed: number, waived: number }>} tally Each limit's
 *   figures for the model's class, which this adds to.
 * @param {Pick<AuditReport, 'failures' | 'waived'>} report
 * @param {'model' | LooseRecord['kind']} kind
 */
function checkImages(model, budget, budgetClass, tally, report, kind) {
	const rules = budgetClass?.rules ?? budget.rules;
	const materials = budgetClass?.materials ?? [];
	const owner = className(model.class);
	for (const image of model.images) {
		/**
		 * Counts a check of a limit, and adds its failure, or the failure that an exception waives.
		 *
		 * @param {ImageRule} rule
		 * @param {boolean} passes
		 * @param {Pick<Failure, 'value' | 'limit' | 'message'>} failure
		 */
		const check = (rule, passes, failure) => {
			const figures = tally.get(rule) ?? { checked: 0, failed: 0, waived: 0 };
			tally.set(rule, figures);
			figures.checked++;
			if (passes) return;
			const entry = {
				rule,
				class: model.class,
				path: model.path,
				index: image.index,
				image: image.name,
				...failure,
			};
			const exception = exceptionFor(budget, rule, model.path, image.name);
			if (exception) {
				figures.waived++;
				report.waived.push({ ...entry, reason: exception.reason });
			} else {
				figures.failed++;
				report.failures.push(entry);
			}
		};
		if (kind === 'model' && rules.embeddedImages === false)
			check('embeddedImages', image.place === 'file', {
				value: image.place,
				limit: false,
				message: `${image.name} is stored inside the model; write it to a file of its own, as assets optimize does`,
			});
		if (kind !== 'light map' && rules.imageTypes)
			check('imageTypes', rules.imageTypes.includes(image.mimeType), {
				value: image.mimeType,
				limit: rules.imageTypes,
				message: `the type of ${image.name} is ${imageTypeName(image.mimeType)}, and ${owner} takes ${rules.imageTypes.map(imageTypeName).join(', ')} only`,
			});
		if (kind === 'model' && rules.unreferencedImages === false)
			check('unreferencedImages', image.uses.length > 0, {
				value: image.bytes,
				limit: false,
				message: `nothing in the model reads ${image.name}, which takes ${shownBytes(image.bytes)}; remove it from the model`,
			});
		const maxSize = maxSizeOf(rules, materials, image.uses);
		if (maxSize !== undefined) {
			const side = Math.max(image.width, image.height);
			check('maxSize', side > 0 && side <= maxSize, {
				value: side > 0 ? side : null,
				limit: maxSize,
				message:
					side > 0
						? `${image.name} is ${image.width} x ${image.height} texels, larger than the ${maxSize} a side that ${owner} allows`
						: `the header of ${image.name} gives no size, so its limit of ${maxSize} a side cannot be checked`,
			});
		}
		const readers = image.uses
			.filter(asBaseColor)
			.map((use) => /** @type {string} */ (use.material));
		const maxBlack = readers.length > 0 ? maxBlackShareOf(rules, materials, readers) : undefined;
		if (maxBlack !== undefined)
			check('maxBlackShare', image.black !== null && image.black <= maxBlack, {
				value: image.black,
				limit: maxBlack,
				message:
					image.black !== null
						? `${image.name} is ${percent(image.black, 2)} pure black, more than the ${percent(maxBlack, 2)} that ${owner} allows; fill the space between its UV islands with assets pad`
						: `the black share of ${image.name} cannot be measured, since ${image.unmeasured}`,
			});
	}
}

/**
 * The figures of a set of models and loose files, each stored image once.
 *
 * @param {readonly { record: ModelRecord, keys: string[] }[]} models
 * @param {readonly LooseRecord[]} loose
 * @returns {Omit<ClassFigures, 'name' | 'rules'>}
 */
function figuresOf(models, loose) {
	/** @type {Map<string, { image: ImageRecord, roles: Set<string> }>} */
	const stored = new Map();
	const embedded = { count: 0, bytes: 0 };
	const unreferenced = { count: 0, bytes: 0 };
	const extensionOnly = { count: 0, bytes: 0 };
	/** @param {Tally} tally @param {number} size */
	const count = (tally, size) => {
		tally.count++;
		tally.bytes += size;
	};
	const looseImages = { count: 0, bytes: 0 };
	for (const record of loose) for (const image of record.images) count(looseImages, image.bytes);
	let images = 0;
	for (const { record, keys } of models)
		record.images.forEach((image, k) => {
			images++;
			const key = /** @type {string} */ (keys[k]);
			const entry = stored.get(key) ?? { image, roles: new Set() };
			stored.set(key, entry);
			for (const use of image.uses) entry.roles.add(use.role);
			if (image.place !== 'file') count(embedded, image.bytes);
			if (image.uses.length === 0) count(unreferenced, image.bytes);
			else if (!image.uses.some((use) => CORE_ROLES.has(use.role)))
				count(extensionOnly, image.bytes);
		});
	/** @type {Record<string, Tally>} */
	const roles = {};
	for (const role of [
		...new Set([...stored.values()].flatMap(({ roles: read }) => [...read])),
	].sort(byRoleOrder))
		roles[role] = { count: 0, bytes: 0 };
	/** @type {Record<string, Tally>} */
	const types = {};
	/** @type {Partial<Record<Codec, Tally>>} */
	const codecs = {};
	/**
	 * Adds an image to the tally under a key of a table.
	 *
	 * @template {string} K
	 * @param {Partial<Record<K, Tally>>} table
	 * @param {K} key
	 * @param {number} size
	 */
	const add = (table, key, size) => {
		const tally = table[key] ?? { count: 0, bytes: 0 };
		count(tally, size);
		table[key] = tally;
	};
	let bytes = 0;
	for (const { image, roles: read } of stored.values()) {
		bytes += image.bytes;
		for (const role of read) add(roles, role, image.bytes);
		add(types, image.mimeType, image.bytes);
		if (image.codec) add(codecs, image.codec, image.bytes);
	}
	return {
		models: models.length,
		images,
		textures: stored.size,
		bytes,
		loose: looseImages,
		embedded,
		unreferenced,
		extensionOnly,
		roles,
		types,
		codecs,
	};
}

/**
 * Checks the black that a fill would show between islands, and the shading painted into a base
 * color map. A KTX2 image that carries the padding mark fails on its own when it keeps more black
 * than the mark allows, since the mark promises filled space.
 *
 * @param {ModelRecord | LooseRecord} record
 * @param {{ failBlackShare?: number, failDarkShare?: number }} gates
 * @param {Pick<AuditReport, 'failures'>} outcome
 */
function checkGates(record, gates, outcome) {
	for (const image of record.images) {
		if (image.seam !== null) {
			const limit = image.marked
				? Math.min(MARKED_BLACK_GATE, gates.failBlackShare ?? MARKED_BLACK_GATE)
				: gates.failBlackShare;
			if (limit !== undefined && image.seam > limit)
				outcome.failures.push({
					rule: 'maxGutterSeam',
					class: record.class,
					path: record.path,
					index: image.index,
					image: image.name,
					value: image.seam,
					limit,
					message: `${image.name} keeps ${percent(image.seam, 2)} of the space between its UV islands as dark black that a fill would show, more than the ${percent(limit, 2)} allowed${image.marked ? ', and its padding mark promises filled space' : ''}; fill it with assets pad`,
				});
		}
		if (
			gates.failDarkShare !== undefined &&
			image.dark !== null &&
			image.dark > gates.failDarkShare
		)
			outcome.failures.push({
				rule: 'maxDarkShare',
				class: record.class,
				path: record.path,
				index: image.index,
				image: image.name,
				value: image.dark,
				limit: gates.failDarkShare,
				message: `${image.name} paints ${percent(image.dark, 2)} of its island texels darker than ${PAINTED_DARK} of 255, more than the ${percent(gates.failDarkShare, 2)} allowed; the surface darkens twice under baked light`,
			});
	}
}

/**
 * Audits the models of a file or folder, and a folder's loose files, against a budget, with no
 * budget checking nothing. The images of every model are read first, then every base color map is
 * measured at once.
 *
 * @param {string} input
 * @param {Budget} [budget]
 * @param {string} [root] The folder that paths start from, which holds the input: by default the
 *   budget file's folder, or with no budget the input folder or a model file's own folder.
 * @param {{ padding?: number, failBlackShare?: number, failDarkShare?: number }} [gates]
 * @returns {Promise<AuditReport>}
 */
export async function auditModels(input, budget, root, gates = {}) {
	const padding = gates.padding ?? DEFAULT_TEXTURE_PADDING;
	const { folder, names } = inputFiles(input);
	const base = root ?? (budget ? dirname(budget.path) : folder ? input : dirname(input));
	const from = relative(base, input);
	if (from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from))
		throw new UsageError(
			`${shownPath(input)} is outside ${shownPath(base)}, the folder that paths start from; name a folder that holds it with --root`,
		);
	/** @type {Map<string, Measure>} */
	const measures = new Map();
	/** @type {Promise<NodeIO> | undefined} */
	let io;
	const reader = () => {
		io ??= glTFIO();
		return io;
	};
	/** @type {{ record: ModelRecord, keys: string[] }[]} */
	const models = [];
	for (const name of names)
		if (MODEL_FILE.test(name))
			models.push(
				await readModel(folder ? join(input, name) : input, base, measures, reader, padding),
			);
	const loose = folder
		? looseFiles(input, names, base, new Set(models.flatMap((model) => model.keys)))
		: [];
	if (models.length === 0 && loose.length === 0)
		throw new UsageError(
			`its input folder ${shownPath(input)} has no .glb or .gltf file, image or light map`,
		);
	await measureAll(measures.values());
	/** @type {Pick<AuditReport, 'failures' | 'waived'>} */
	const outcome = { failures: [], waived: [] };
	/** @typedef {{ models: typeof models, loose: LooseRecord[] }} Group */
	/** @type {Map<BudgetClass | undefined, Group>} */
	const groups = new Map(
		(budget?.classes ?? []).map((budgetClass) => [budgetClass, { models: [], loose: [] }]),
	);
	/** @type {Map<BudgetClass | undefined, Map<string, { checked: number, failed: number, waived: number }>>} */
	const tallies = new Map();
	/**
	 * Puts a record in the class that its path takes, and checks its images.
	 *
	 * @param {ModelRecord | LooseRecord} record
	 * @param {'model' | LooseRecord['kind']} kind
	 * @returns {Group}
	 */
	const place = (record, kind) => {
		const budgetClass = budget ? classOf(budget, record.path) : undefined;
		record.class = budgetClass?.name ?? null;
		const group = groups.get(budgetClass) ?? { models: [], loose: [] };
		groups.set(budgetClass, group);
		const tally = tallies.get(budgetClass) ?? new Map();
		tallies.set(budgetClass, tally);
		if (budget) checkImages(record, budget, budgetClass, tally, outcome, kind);
		checkGates(record, gates, outcome);
		return group;
	};
	for (const model of models) place(model.record, 'model').models.push(model);
	for (const record of loose) place(record, record.kind).loose.push(record);
	/** @type {ClassFigures[]} */
	const classes = [];
	for (const [budgetClass, group] of groups) {
		if (!budgetClass && group.models.length === 0 && group.loose.length === 0) continue;
		const figures = figuresOf(group.models, group.loose);
		/** @type {Rules} */
		const rules = budgetClass?.rules ?? budget?.rules ?? {};
		const tally = tallies.get(budgetClass) ?? new Map();
		const name = budgetClass?.name ?? null;
		if (rules.maxImageBytes !== undefined) {
			const bytes = figures.bytes + figures.loose.bytes;
			const passes = bytes <= rules.maxImageBytes;
			tally.set('maxImageBytes', { checked: 1, failed: passes ? 0 : 1, waived: 0 });
			if (!passes)
				outcome.failures.push({
					rule: 'maxImageBytes',
					class: name,
					value: bytes,
					limit: rules.maxImageBytes,
					message: `the images of ${className(name)} take ${shownBytes(bytes)}, more than its ${shownBytes(rules.maxImageBytes)}`,
				});
		}
		classes.push({
			name,
			...figures,
			rules: [...tally].map(([rule, counts]) => ({ rule, ...counts })),
		});
	}
	const records = models.map((model) => model.record);
	return {
		input,
		root: base,
		budget: budget?.path ?? null,
		pass:
			outcome.failures.length === 0 &&
			[...records, ...loose].every((record) => record.errors.length === 0),
		models: records,
		loose,
		classes,
		totals: figuresOf(models, loose),
		...outcome,
		blackRule: BLACK_RULE,
		failBlackShare: gates.failBlackShare ?? null,
		failDarkShare: gates.failDarkShare ?? null,
		markedBlackShare: MARKED_BLACK_GATE,
	};
}

/**
 * The printed line of an image.
 *
 * @param {ImageRecord} image
 */
function imageLine(image) {
	const roles = [...new Set(image.uses.map((use) => use.role))];
	const format = [
		image.format ?? imageTypeName(image.mimeType),
		image.codec?.toUpperCase(),
		image.width > 0 ? `${image.width} x ${image.height}` : 'size unknown',
		image.levels > 1 ? `${image.levels} levels` : undefined,
	]
		.filter(Boolean)
		.join(' ');
	const where = image.file === undefined ? 'inside the model' : `in ${image.file}`;
	const readers = roles.length > 0 ? roles.join(', ') : 'nothing reads it';
	const facts = [];
	if (image.gutter !== null)
		facts.push(`${percent(image.gutter, 1)} of its texels between UV islands`);
	if (image.black !== null) facts.push(`${percent(image.black, 2)} pure black`);
	if (image.seam !== null)
		facts.push(
			`${percent(image.seam, 2)} of the space between islands dark where a fill would show it`,
		);
	if (image.dark !== null)
		facts.push(
			`${percent(image.dark, 1)} of its island texels dark${image.dark > 0.2 ? '; shading may be painted into the color map, so under baked light the surface darkens twice' : ''}`,
		);
	if (image.unmeasured) facts.push(`not measured: ${image.unmeasured}`);
	return `  ${image.name} (${readers}; ${format}; ${shownBytes(image.bytes)} ${where})${facts.length > 0 ? `: ${facts.join(', ')}` : ''}`;
}

/**
 * The printed line of a failure, or of a waived failure with its reason.
 *
 * @param {Failure} failure
 */
const failureLine = (failure) =>
	failure.reason === undefined
		? `    fails ${failure.rule}: ${failure.message}`
		: `    waived ${failure.rule}: ${failure.message}; ${failure.reason}`;

/**
 * The printed lines of the report.
 *
 * @param {AuditReport} report
 * @returns {string[]}
 */
export function auditLines(report) {
	/** @type {Map<string, Failure[]>} */
	const byImage = new Map();
	for (const failure of [...report.failures, ...report.waived]) {
		if (failure.path === undefined) continue;
		const key = `${failure.path}\n${failure.index}`;
		byImage.set(key, [...(byImage.get(key) ?? []), failure]);
	}
	const lines = [];
	/**
	 * Adds the lines of a model or a loose file: its own, its errors, then each image with the
	 * failures under it.
	 *
	 * @param {ModelRecord | LooseRecord} record
	 */
	const fileLines = (record) => {
		const inClass = record.class === null ? '' : ` (class ${record.class})`;
		const count =
			'kind' in record && record.kind === 'light map'
				? `light map, ${counted(record.images.length, 'page')}`
				: counted(record.images.length, 'image');
		lines.push(
			`${record.path}${inClass}: ${count}, ${shownBytes(record.images.reduce((sum, image) => sum + image.bytes, 0))}`,
		);
		for (const error of record.errors) lines.push(`  error: ${error}`);
		for (const image of record.images) {
			lines.push(imageLine(image));
			for (const failure of byImage.get(`${record.path}\n${image.index}`) ?? [])
				lines.push(failureLine(failure));
		}
	};
	for (const model of report.models) fileLines(model);
	if (report.loose.length > 0) lines.push('Loose files, which no model names:');
	for (const record of report.loose) fileLines(record);
	/** @param {Omit<ClassFigures, 'name' | 'rules'>} figures */
	const summary = (figures) =>
		[
			`${counted(figures.models, 'model')}, ${counted(figures.images, 'image')} in ${counted(figures.textures, 'stored image')}, ${shownBytes(figures.bytes)}`,
			`${figures.embedded.count} inside the models (${shownBytes(figures.embedded.bytes)})`,
			`${figures.unreferenced.count} that nothing reads (${shownBytes(figures.unreferenced.bytes)})`,
			`${figures.extensionOnly.count} that only extensions' slots read (${shownBytes(figures.extensionOnly.bytes)})`,
			...(figures.loose.count > 0
				? [
						`and ${counted(figures.loose.count, 'image')} in loose files (${shownBytes(figures.loose.bytes)})`,
					]
				: []),
		].join('; ');
	/** @param {Omit<ClassFigures, 'name' | 'rules'>} figures */
	const byRole = (figures) =>
		`  stored images by map role: ${Object.entries(figures.roles)
			.map(([role, tally]) => `${role} ${tally.count} (${shownBytes(tally.bytes)})`)
			.join(', ')}`;
	for (const figures of report.classes) {
		lines.push(
			`${figures.name === null ? 'models that no class takes' : `class ${figures.name}`}: ${summary(figures)}`,
		);
		if (Object.keys(figures.roles).length > 0) lines.push(byRole(figures));
		for (const { rule, checked, failed, waived } of figures.rules)
			lines.push(
				`  ${rule}: ${failed > 0 ? `fails, ${failed} of ${checked}` : `passes, ${checked} checked`}${waived > 0 ? `, ${waived} waived` : ''}`,
			);
		for (const failure of report.failures)
			if (failure.path === undefined && failure.class === figures.name)
				lines.push(failureLine(failure));
	}
	const errors = [...report.models, ...report.loose].reduce(
		(sum, record) => sum + record.errors.length,
		0,
	);
	const verdict = report.pass
		? report.budget === null
			? 'no budget file to check'
			: 'every limit passes'
		: [
				report.failures.length > 0 && counted(report.failures.length, 'failure'),
				errors > 0 && `${counted(errors, 'read error')}`,
			]
				.filter(Boolean)
				.join(' and ');
	lines.push(`${summary(report.totals)}: ${verdict}`);
	if (report.models.some((model) => model.images.some((image) => image.black !== null)))
		lines.push(`The black share counts ${report.blackRule}.`);
	if (report.models.some((model) => model.images.some((image) => image.seam !== null)))
		lines.push(
			"Dark between islands counts the texels within the padding's reach that a fill would move and whose own color is dark, not the islands' own black.",
		);
	return lines;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, budget, failBlackShare, failDarkShare, padding, report, root, help } =
		parseAuditArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const result = await auditModels(
		input,
		budget === undefined ? undefined : readBudgetFile(budget),
		root,
		{ padding, failBlackShare, failDarkShare },
	);
	console.log(auditLines(result).join('\n'));
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(report)}`);
	}
	return result.pass ? 0 : 1;
}
