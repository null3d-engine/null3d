// null3d assets impostor: bakes a model's impostor atlases ahead of time. It reads a glTF model,
// draws it from every cell of an octahedral grid with the impostors add-on's own CPU bake, and
// writes the colour and surface atlases as PNG images beside a JSON file that describes the bake.
// A sketch loads the three files with `loadImpostorAtlas` and skips the bake at run time.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { IMPOSTOR_FILE_FORMAT, IMPOSTOR_FILE_VERSION } from '@null3d/impostors/atlas-file';
import { bakeImpostorAtlas, octahedralAtlas } from '@null3d/impostors/bake';
import { readArguments, UsageError } from '../args.js';
import { encodeSmallPng } from '../png.js';
import { counted, shownPath } from '../text.js';
import { decodeImage } from './images.js';
import { planCardMeshes } from './levels.js';
import {
	drawnCorners,
	drawnPrimitives,
	exactValues,
	normalMatrix,
	slotCoordinates,
	TRIANGLE_MODES,
	transformOf,
	vertexUvs,
	worldNormals,
	worldPositions,
} from './mesh-reader.js';
import { glTFIO, readModelToInspect } from './pipeline.js';
import { shownBytes } from './report.js';
import { CARD_ATTRIBUTE } from './shaders.js';

/** @import { Document, Material, Primitive, Texture, TextureInfo } from '@gltf-transform/core' */
/** @import { ImpostorBakeMap, ImpostorBakeOptions, ImpostorBakePart } from '@null3d/impostors/bake' */

/** The views when the command names none: a five by five grid, which a far crown needs. */
export const DEFAULT_VIEWS = 25;
/** The texels on each side of a cell when the command names none. */
export const DEFAULT_TEXELS = 64;

/** The most samples on each side of a texel that the bake takes. */
const MAX_SAMPLES = 8;

/** glTF's clamp-to-edge wrap. */
const CLAMP_TO_EDGE = 33071;

const OPTIONS = /** @type {const} */ ({
	out: { type: 'string' },
	views: { type: 'string', default: String(DEFAULT_VIEWS) },
	texels: { type: 'string', default: String(DEFAULT_TEXELS) },
	samples: { type: 'string', default: '1' },
	keep: { type: 'string', default: '1' },
	mip: { type: 'string', default: '0' },
	occlusion: { type: 'string', default: '0' },
	'normal-trim-viewer': { type: 'string', default: '0' },
	'normal-trim-up': { type: 'string', default: '0' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets impostor <model.glb|model.gltf> [options]

Bakes the impostor atlases of a model ahead of time, so a sketch loads them in place of a bake at
run time. The command draws every mesh of the model's scene, with its node transforms, from each
cell of an octahedral grid, with the same CPU bake as the @null3d/impostors add-on. It writes three
files: <name>-impostor.json, which describes the bake, and the colour and surface atlases as
<name>-impostor-color.png and <name>-impostor-surface.png.

The bake reads each material's base color factor and texture, its alpha mode and cutoff, and its
double-sided flag. It leaves out a node that KHR_node_visibility hides, and the nodes below it.
Base color textures must be PNG or JPEG images: bake the source model, not one that assets
optimize wrote with KTX2 textures.

Options:
  --out <folder>     The folder for the three files (the model's folder)
  --views <count>    The fewest views in the grid: the squarest grid that holds them (${DEFAULT_VIEWS})
  --texels <count>   The texels on each side of a cell (${DEFAULT_TEXELS})
  --samples <count>  The samples on each side of a texel, from 1 to ${MAX_SAMPLES}, so leaves thinner than a texel
                     keep their share of the picture (1)
  --keep <share>     The share of a crown's leaf cards to keep, past 0 and up to 1, as the mesh shows
                     where the card takes over (1)
  --mip <level>      The smaller level that the textures are read at, from 0, as the mesh shows where
                     the card takes over (0)
  --occlusion <share>
                     How strongly the crown's own shade darkens the colour, from 0 to 1 (0)
  --normal-trim-viewer <share>
                     The share to take off each normal's part toward the viewer, from 0 to below 1,
                     for a loose crown that draws too bright with the sun behind the viewer (0)
  --normal-trim-up <share>
                     The share to take off each normal's vertical part, from 0 to below 1, for a
                     flat crown that draws too bright under a high sun (0)

For a tree of loose leaves, bake with --samples 4. Start with --occlusion 0.7
--normal-trim-viewer 0.2 and compare the card with its mesh.
The impostors page of the docs says how to find the values.`;

/**
 * What a bake keeps of the plant and how its card takes the light: the bake's own options, and
 * `mip`, the smaller level that every part's textures are read at.
 *
 * @typedef {Pick<ImpostorBakeOptions, 'samples' | 'keep' | 'occlusion' | 'normalTrim'> & { mip?: number }} BakeSettings
 */

/**
 * @typedef {object} ImpostorArgs
 * @property {string} input
 * @property {string} out
 * @property {number} views
 * @property {number} texels
 * @property {BakeSettings} settings
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {ImpostorArgs}
 */
export function parseImpostorArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help) return { input: '', out: '', views: 1, texels: 1, settings: {}, help: true };
	if (positionals.length !== 1)
		throw new UsageError(`it takes one model file, not ${counted(positionals.length, 'argument')}`);
	const input = resolve(/** @type {string} */ (positionals[0]));
	const ext = extname(input).toLowerCase();
	if (ext !== '.glb' && ext !== '.gltf')
		throw new UsageError(
			`it reads .glb and .gltf models, not "${basename(input)}". Run bunx @null3d/cli assets convert first`,
		);
	return {
		input,
		out: values.out === undefined ? dirname(input) : resolve(values.out),
		views: count('--views', values.views),
		texels: count('--texels', values.texels),
		settings: {
			samples: numberFrom(
				'--samples',
				values.samples,
				(v) => Number.isInteger(v) && v >= 1 && v <= MAX_SAMPLES,
				`a whole number from 1 to ${MAX_SAMPLES}, such as 4`,
			),
			keep: numberFrom(
				'--keep',
				values.keep,
				(v) => v > 0 && v <= 1,
				'a number past 0 and up to 1, such as 0.4',
			),
			mip: numberFrom(
				'--mip',
				values.mip,
				(v) => v >= 0 && Number.isFinite(v),
				'a number from 0, such as 3',
			),
			occlusion: numberFrom(
				'--occlusion',
				values.occlusion,
				(v) => v >= 0 && v <= 1,
				'a number from 0 to 1, such as 0.4',
			),
			normalTrim: {
				viewer: trimShare('--normal-trim-viewer', values['normal-trim-viewer']),
				up: trimShare('--normal-trim-up', values['normal-trim-up']),
			},
		},
		help: false,
	};
}

/**
 * The number that an option gives, or a usage error for one that `accepts` refuses. `takes` names
 * the numbers that the option takes, with an example.
 *
 * @param {string} option
 * @param {string} text
 * @param {(value: number) => boolean} accepts
 * @param {string} takes
 */
function numberFrom(option, text, accepts, takes) {
	const value = text.trim() === '' ? Number.NaN : Number(text);
	if (!accepts(value)) throw new UsageError(`${option} takes ${takes}, not "${text}"`);
	return value;
}

/**
 * A whole number from 1 that an option gives.
 *
 * @param {string} option
 * @param {string} text
 */
const count = (option, text) =>
	numberFrom(
		option,
		text,
		(v) => Number.isInteger(v) && v >= 1,
		'a whole number from 1, such as 32',
	);

/**
 * A share to take off the normals that an option gives, from 0 to below 1.
 *
 * @param {string} option
 * @param {string} text
 */
const trimShare = (option, text) =>
	numberFrom(option, text, (v) => v >= 0 && v < 1, 'a number from 0 to below 1, such as 0.4');

/**
 * The names of the three files that the command writes for a model.
 *
 * @param {string} input The model's path.
 * @returns {{ json: string, color: string, surface: string }}
 */
export function impostorFileNames(input) {
	const name = basename(input, extname(input));
	return {
		json: `${name}-impostor.json`,
		color: `${name}-impostor-color.png`,
		surface: `${name}-impostor-surface.png`,
	};
}

/**
 * The parts that a bake draws for a model: every triangle that a mesh of its scene draws, from
 * lists, strips and fans, once for each copy that the scene draws, in the scene's frame, with each
 * material's colour, coverage, sides and roughness. A node that KHR_node_visibility hides draws
 * nothing, nor do the nodes below it. A crown that holds a leaf-card record gives it to its part.
 *
 * @param {Document} doc
 * @param {number} [mip] The smaller level that the parts' textures are read at.
 * @returns {{ parts: ImpostorBakePart[], min: [number, number, number], max: [number, number, number] }}
 */
export function impostorParts(doc, mip = 0) {
	/** @type {ImpostorBakePart[]} */
	const parts = [];
	/** @type {[number, number, number]} */
	const min = [Infinity, Infinity, Infinity];
	/** @type {[number, number, number]} */
	const max = [-Infinity, -Infinity, -Infinity];
	/** @type {Map<Texture, ImpostorBakeMap>} */
	const images = new Map();
	for (const { primitive, matrix, hidden } of drawnPrimitives(doc)) {
		if (hidden || !TRIANGLE_MODES.has(primitive.getMode())) continue;
		const part = primitivePart(primitive, matrix, images);
		if (!part) continue;
		const p = part.positions;
		for (let i = 0; i < p.length; i += 3)
			for (let axis = 0; axis < 3; axis++) {
				const v = /** @type {number} */ (p[i + axis]);
				if (v < /** @type {number} */ (min[axis])) min[axis] = v;
				if (v > /** @type {number} */ (max[axis])) max[axis] = v;
			}
		parts.push(mip > 0 ? { ...part, mip } : part);
	}
	if (parts.length === 0) throw new Error('its scene has no mesh of triangles');
	return { parts, min, max };
}

/**
 * One primitive as a bake part, moved into the scene's frame by `matrix`, or null for one with no
 * positions.
 *
 * @param {Primitive} primitive
 * @param {readonly number[]} matrix The copy's matrix in the scene's frame, column by column.
 * @param {Map<Texture, ImpostorBakeMap>} images The colour maps already decoded, by texture.
 * @returns {ImpostorBakePart | null}
 */
function primitivePart(primitive, matrix, images) {
	const positions = worldPositions(primitive, matrix);
	if (!positions) return null;
	const count = positions.length / 3;
	const normals = worldNormals(primitive, matrix);
	const indices = drawnCorners(primitive);
	// A mirroring transform turns the triangles inside out, so their corners swap to keep them
	// facing out.
	if (normalMatrix(matrix)[9] < 0)
		for (let i = 0; i + 2 < indices.length; i += 3) {
			const b = /** @type {number} */ (indices[i + 1]);
			indices[i + 1] = /** @type {number} */ (indices[i + 2]);
			indices[i + 2] = b;
		}
	const records = cardRecords(primitive, matrix);
	const material = primitive.getMaterial();
	const factor = material?.getBaseColorFactor() ?? [1, 1, 1, 1];
	const alphaMode = material?.getAlphaMode() ?? 'OPAQUE';
	const covered = alphaMode !== 'OPAQUE';
	const texture = material?.getBaseColorTexture() ?? null;
	const info = material?.getBaseColorTextureInfo() ?? null;
	/** @type {ImpostorBakePart} */
	const base = {
		positions,
		...(normals ? { normals } : {}),
		...(records ? { records } : {}),
		indices,
		tint: [
			/** @type {number} */ (factor[0]),
			/** @type {number} */ (factor[1]),
			/** @type {number} */ (factor[2]),
		],
		alphaCutoff: alphaMode === 'MASK' ? (material?.getAlphaCutoff() ?? 0.5) : 0.5,
		doubleSided: material?.getDoubleSided() ?? false,
		roughness: materialRoughness(material, images),
	};
	if (texture && info) {
		const slot = slotCoordinates(info);
		const uvs = vertexUvs(primitive, slot.set, transformOf(slot));
		if (uvs) {
			const color = colorMap(texture, info, images);
			return {
				...base,
				uvs,
				color,
				...(covered ? { coverage: coverageMap(color, /** @type {number} */ (factor[3])) } : {}),
			};
		}
	}
	const colorAccessor = primitive.getAttribute('COLOR_0');
	const vertexColors = colorAccessor ? exactValues(colorAccessor) : null;
	const size = colorAccessor?.getElementSize() ?? 4;
	const colors = new Float32Array(count * 4);
	for (let i = 0; i < count; i++) {
		const at = i * 4;
		/** @param {number} k */
		const channel = (k) => (vertexColors ? /** @type {number} */ (vertexColors[i * size + k]) : 1);
		colors[at] = channel(0);
		colors[at + 1] = channel(1);
		colors[at + 2] = channel(2);
		const alpha = vertexColors && size > 3 ? channel(3) : 1;
		colors[at + 3] = covered ? alpha * /** @type {number} */ (factor[3]) : 1;
	}
	return { ...base, colors };
}

/**
 * The leaf-card record of each of a primitive's vertices, or null for a primitive without one: the
 * point that the vertex's card grows about, moved into the scene's frame by `matrix`, then the
 * card's rank.
 *
 * @param {Primitive} primitive
 * @param {readonly number[]} matrix
 */
function cardRecords(primitive, matrix) {
	const accessor = primitive.getAttribute(CARD_ATTRIBUTE);
	if (!accessor) return null;
	const records = Float32Array.from(exactValues(accessor));
	for (let at = 0; at < records.length; at += 4) {
		const x = /** @type {number} */ (records[at]);
		const y = /** @type {number} */ (records[at + 1]);
		const z = /** @type {number} */ (records[at + 2]);
		for (let r = 0; r < 3; r++) {
			const m = (/** @type {number} */ k) => /** @type {number} */ (matrix[k * 4 + r]);
			records[at + r] = m(0) * x + m(1) * y + m(2) * z + m(3);
		}
	}
	return records;
}

/**
 * A material's roughness: its factor, times the mean of its metallic-roughness texture's green
 * channel where it has a PNG or JPEG one, as the engine multiplies the two. A texture of another
 * type leaves the factor alone, since the bake reads no other image. A material-less part is fully
 * matte.
 *
 * @param {Material | null} material
 * @param {Map<Texture, ImpostorBakeMap>} images
 * @returns {number}
 */
function materialRoughness(material, images) {
	const factor = material?.getRoughnessFactor() ?? 1;
	const texture = material?.getMetallicRoughnessTexture() ?? null;
	const info = material?.getMetallicRoughnessTextureInfo() ?? null;
	if (!texture || !info || !READABLE.has(texture.getMimeType())) return factor;
	const { data } = colorMap(texture, info, images);
	let sum = 0;
	for (let i = 1; i < data.length; i += 4) sum += /** @type {number} */ (data[i]);
	return (factor * sum) / ((data.length / 4) * 255);
}

/** The image types that the bake decodes. */
const READABLE = new Set(['image/png', 'image/jpeg']);

/**
 * A base color texture as a bake's colour map, decoded once per texture.
 *
 * @param {Texture} texture
 * @param {TextureInfo} info
 * @param {Map<Texture, ImpostorBakeMap>} images
 * @returns {ImpostorBakeMap}
 */
function colorMap(texture, info, images) {
	const known = images.get(texture);
	if (known) return known;
	const mimeType = texture.getMimeType();
	const bytes = texture.getImage();
	if (!bytes) throw new Error(`its texture "${texture.getName()}" holds no image`);
	if (!READABLE.has(mimeType))
		throw new Error(
			`its texture "${texture.getName() || texture.getURI()}" is ${mimeType || 'of an unknown type'}, and the bake reads PNG and JPEG images. Bake the source model, before assets optimize`,
		);
	const pixels = decodeImage(bytes, mimeType);
	const clamp = info.getWrapS() === CLAMP_TO_EDGE && info.getWrapT() === CLAMP_TO_EDGE;
	// glTF's first image row is at v = 0, as the bake's maps read it. A map that repeats takes
	// `tiles`, so a coordinate past the map wraps rather than clamps.
	/** @type {ImpostorBakeMap} */
	const map = clamp
		? { width: pixels.width, height: pixels.height, data: pixels.data, wrap: 'clamp' }
		: { width: pixels.width, height: pixels.height, data: pixels.data, wrap: 'repeat', tiles: 1 };
	images.set(texture, map);
	return map;
}

/**
 * The coverage map of a colour map's alpha times the material's alpha factor, in blue, as the bake
 * reads coverage.
 *
 * @param {ImpostorBakeMap} color
 * @param {number} alpha
 * @returns {ImpostorBakeMap}
 */
function coverageMap(color, alpha) {
	const data = new Uint8Array(color.data.length);
	for (let i = 0; i < data.length; i += 4) {
		const value = Math.round(/** @type {number} */ (color.data[i + 3]) * alpha);
		data[i] = value;
		data[i + 1] = value;
		data[i + 2] = value;
		data[i + 3] = 255;
	}
	return { ...color, data };
}

/**
 * An atlas's texels with its rows in the other order, so the image's top row is the atlas's top
 * row: the bake's data starts at v = 0, the atlas's bottom.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} image
 */
export function uprightImage({ width, height, data }) {
	const out = new Uint8Array(data.length);
	const row = width * 4;
	for (let y = 0; y < height; y++)
		out.set(data.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
	return { width, height, data: out };
}

/**
 * Bakes a model's atlases and writes the three files.
 *
 * @param {string} input The model's path.
 * @param {string} out The folder for the files.
 * @param {number} views The fewest views in the grid.
 * @param {number} texels The texels on each side of a cell.
 * @param {BakeSettings} [settings] What the bake keeps and how the card takes the light, or the
 *   bake's defaults.
 * @returns {Promise<{ json: string, color: string, surface: string, bytes: number, atlas: { columns: number, rows: number }, whole: string | null }>}
 *   The files, their size, the grid and, for a bake that should thin its leaf cards and found none,
 *   the reason.
 */
export async function bakeModelImpostor(input, out, views, texels, settings = {}) {
	const doc = await readModelToInspect(await glTFIO(), input);
	const { mip, ...options } = settings;
	const thins = (options.keep ?? 1) < 1;
	const skipped = thins ? planCardMeshes(doc).skipped : [];
	const { parts, min, max } = impostorParts(doc, mip);
	const whole =
		thins && !parts.some((part) => part.records)
			? (skipped.map(({ mesh, reason }) => `${mesh}: ${reason}`)[0] ??
				'no mesh is a crown of separate cut-out leaf cards')
			: null;
	const atlas = octahedralAtlas(views);
	const bake = bakeImpostorAtlas({ atlas, texels, parts, min, max, ...options });
	const names = impostorFileNames(input);
	const color = encodeSmallPng(uprightImage(bake.color));
	const surface = encodeSmallPng(uprightImage(bake.surface));
	const json = {
		format: IMPOSTOR_FILE_FORMAT,
		version: IMPOSTOR_FILE_VERSION,
		atlas,
		texels,
		color: names.color,
		surface: names.surface,
		size: bake.size,
		room: bake.room,
		depth: bake.depth,
		offset: bake.offset,
		roughness: bake.roughness,
		min,
		max,
	};
	mkdirSync(out, { recursive: true });
	const paths = {
		json: join(out, names.json),
		color: join(out, names.color),
		surface: join(out, names.surface),
	};
	writeFileSync(paths.color, color);
	writeFileSync(paths.surface, surface);
	writeFileSync(paths.json, `${JSON.stringify(json, null, '\t')}\n`);
	return { ...paths, bytes: color.byteLength + surface.byteLength, atlas, whole };
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, out, views, texels, settings, help } = parseImpostorArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const start = performance.now();
	let written;
	try {
		written = await bakeModelImpostor(input, out, views, texels, settings);
	} catch (error) {
		console.error(`${shownPath(input)}: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	}
	if (written.whole)
		console.warn(`${shownPath(input)}: --keep thins no leaves here (${written.whole})`);
	const { columns, rows } = written.atlas;
	console.log(
		`${shownPath(input)} to ${shownPath(written.json)}: ${columns} x ${rows} views of ${texels} texels, ${columns * texels} x ${rows * texels} atlases, ${shownBytes(written.bytes)}, in ${((performance.now() - start) / 1000).toFixed(1)} s`,
	);
	return 0;
}
