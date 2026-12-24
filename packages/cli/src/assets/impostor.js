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

/** @import { Document, Material, Primitive, Texture, TextureInfo } from '@gltf-transform/core' */
/** @import { ImpostorBakeMap, ImpostorBakeOptions, ImpostorBakePart } from '@null3d/impostors/bake' */

/** The views when the command names none: a five by five grid, which a far crown needs. */
export const DEFAULT_VIEWS = 25;
/** The texels on each side of a cell when the command names none. */
export const DEFAULT_TEXELS = 64;

/** glTF's clamp-to-edge wrap. */
const CLAMP_TO_EDGE = 33071;

const OPTIONS = /** @type {const} */ ({
	out: { type: 'string' },
	views: { type: 'string', default: String(DEFAULT_VIEWS) },
	texels: { type: 'string', default: String(DEFAULT_TEXELS) },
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
  --occlusion <share>
                     How strongly the crown's own shade darkens the colour, from 0 to 1 (0)
  --normal-trim-viewer <share>
                     The share to take off each normal's part toward the viewer, from 0 to below 1,
                     for a loose crown that draws too bright with the sun behind the viewer (0)
  --normal-trim-up <share>
                     The share to take off each normal's vertical part, from 0 to below 1, for a
                     flat crown that draws too bright under a high sun (0)

For a tree, start with --occlusion 0.7 --normal-trim-viewer 0.2 and compare the card with its mesh.
The impostors page of the docs says how to find the values.`;

/**
 * How a baked card takes the light: the bake's own `occlusion` and `normalTrim`.
 *
 * @typedef {Pick<ImpostorBakeOptions, 'occlusion' | 'normalTrim'>} CardLight
 */

/**
 * @typedef {object} ImpostorArgs
 * @property {string} input
 * @property {string} out
 * @property {number} views
 * @property {number} texels
 * @property {CardLight} light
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
	if (values.help) return { input: '', out: '', views: 1, texels: 1, light: {}, help: true };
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
		views: wholeNumber('--views', values.views),
		texels: wholeNumber('--texels', values.texels),
		light: {
			occlusion: share('--occlusion', values.occlusion, true),
			normalTrim: {
				viewer: share('--normal-trim-viewer', values['normal-trim-viewer'], false),
				up: share('--normal-trim-up', values['normal-trim-up'], false),
			},
		},
		help: false,
	};
}

/**
 * A whole number from 1 that an option gives, or a usage error.
 *
 * @param {string} option
 * @param {string} text
 */
function wholeNumber(option, text) {
	const value = text.trim() === '' ? Number.NaN : Number(text);
	if (!(Number.isInteger(value) && value >= 1))
		throw new UsageError(`${option} takes a whole number from 1, such as 32, not "${text}"`);
	return value;
}

/**
 * A share from 0 to 1 that an option gives, or a usage error. `whole` says whether 1 is allowed.
 *
 * @param {string} option
 * @param {string} text
 * @param {boolean} whole
 */
function share(option, text, whole) {
	const value = text.trim() === '' ? Number.NaN : Number(text);
	if (!(value >= 0 && (whole ? value <= 1 : value < 1)))
		throw new UsageError(
			`${option} takes a number from 0 to ${whole ? '1' : 'below 1'}, such as 0.4, not "${text}"`,
		);
	return value;
}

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
 * nothing, nor do the nodes below it.
 *
 * @param {Document} doc
 * @returns {{ parts: ImpostorBakePart[], min: [number, number, number], max: [number, number, number] }}
 */
export function impostorParts(doc) {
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
		parts.push(part);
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
 * @param {CardLight} [light] How the card takes the light, or the bake's defaults.
 * @returns {Promise<{ json: string, color: string, surface: string, bytes: number, atlas: { columns: number, rows: number } }>}
 */
export async function bakeModelImpostor(input, out, views, texels, light = {}) {
	const doc = await readModelToInspect(await glTFIO(), input);
	const { parts, min, max } = impostorParts(doc);
	const atlas = octahedralAtlas(views);
	const bake = bakeImpostorAtlas({ atlas, texels, parts, min, max, ...light });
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
	return { ...paths, bytes: color.byteLength + surface.byteLength, atlas };
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, out, views, texels, light, help } = parseImpostorArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const start = performance.now();
	let written;
	try {
		written = await bakeModelImpostor(input, out, views, texels, light);
	} catch (error) {
		console.error(`${shownPath(input)}: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	}
	const { columns, rows } = written.atlas;
	console.log(
		`${shownPath(input)} to ${shownPath(written.json)}: ${columns} x ${rows} views of ${texels} texels, ${columns * texels} x ${rows * texels} atlases, ${shownBytes(written.bytes)}, in ${((performance.now() - start) / 1000).toFixed(1)} s`,
	);
	return 0;
}
