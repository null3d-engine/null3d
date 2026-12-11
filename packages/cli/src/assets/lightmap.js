// null3d assets lightmap: the two commands that make a baked light map's files. `encode` turns a
// linear radiance EXR, and an optional direction, into the engine's version 2 light map: the
// metadata file, the radiance payload and the direction payload. `direction` traces each texel's
// main light direction from a model's light map coordinates and its lights, through the engine
// core's tree, and writes the payload that `encode` takes.
//
// Both commands read the model through the asset tool's glTF reader, so strips, fans, normalized
// integers, instancing and node transforms read as the engine reads them. The model's light map
// coordinates must cover the atlas; a primitive without the set is left out and named.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, relative, resolve } from 'node:path';
import { UsageError } from '../args.js';
import { runSubcommand } from '../subcommands.js';
import { counted, shownPath } from '../text.js';
import {
	areaCorners,
	drawnCorners,
	drawnPrimitives,
	vertexUvs,
	worldNormals,
	worldPositions,
} from './mesh-reader.js';
import { shownBytes } from './report.js';

/** @typedef {import('./formats.js').LightMapMesh} LightMapMesh */
/** @typedef {import('./formats.js').LightMapLight} LightMapLight */

/** The format's marker for the direction tool's metadata file. */
export const DIRECTION_FORMAT = 'null3d.lightmap-direction';

/** The version of the direction tool's metadata file. */
export const DIRECTION_VERSION = 1;

/** The direction tool's default size on each side, in texels. */
export const DEFAULT_DIRECTION_SIZE = 1024;

/** The subcommands of `assets lightmap`. */
const COMMANDS = {
	encode: {
		summary: 'Encodes a linear radiance EXR, and an optional direction, as a light map file set',
		load: () => import('./lightmap-encode.js'),
	},
	direction: {
		summary: "Traces a model's main light direction from its light map coordinates and its lights",
		load: () => import('./lightmap-direction.js'),
	},
};

/**
 * Runs the `assets lightmap` subcommand that `args` names.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	return runSubcommand('assets lightmap', COMMANDS, args);
}

/**
 * The name a file's record uses: its path from the current folder, with forward slashes.
 *
 * @param {string} file
 */
export function recordedName(file) {
	return relative(process.cwd(), file).split('\\').join('/');
}

/**
 * A file's SHA-256, as lowercase hexadecimal.
 *
 * @param {Uint8Array} bytes
 */
export function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The name of a drawn primitive, for a message.
 *
 * @param {any} drawn
 */
function primitiveName(drawn) {
	return drawn.node.getName() || drawn.mesh.getName() || 'an unnamed node';
}

/**
 * The model's drawn triangles as the light map's tools take them: positions and normals in the
 * scene's frame, the chosen set of light map coordinates, and three vertex indices for each
 * triangle. A primitive without the set still casts shadows, with its coordinates outside the
 * atlas, so a wall that carries no light map blocks the light; its node is named in `skipped`.
 *
 * A hidden face still holds its chart's texels, and a bake wrote them; leaving it out of the mask
 * would mask the face's share of the page and let a visible face sample another surface's light. The
 * direction tracer, which casts a shadow with every drawn triangle, leaves a hidden face out, so
 * callers choose with `includeHidden`.
 *
 * `include` names the scene nodes that may contribute, when it is not empty: every drawn node whose
 * name is in it contributes, and every other node is left out of the mask and the shadows. A name
 * that matches no drawn node raises a UsageError.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @param {0 | 1} set
 * @param {{ includeHidden?: boolean, include?: readonly string[] }} [options]
 * @returns {LightMapMesh & { skipped: string[] }}
 */
export function modelMesh(doc, set, { includeHidden = false, include = [] } = {}) {
	const positions = [];
	const normals = [];
	const uvs = [];
	const indices = [];
	const skipped = [];
	const wanted = new Set(include);
	const matched = new Set();
	for (const drawn of drawnPrimitives(doc)) {
		if (drawn.hidden && !includeHidden) continue;
		const node = drawn.node.getName();
		if (wanted.size > 0 && !wanted.has(node)) continue;
		matched.add(node);
		const place = worldPositions(drawn.primitive, drawn.matrix);
		if (!place) continue;
		let uv = vertexUvs(drawn.primitive, set);
		if (!uv) {
			// The triangles still block light, but their coordinates lie outside every chart.
			skipped.push(primitiveName(drawn));
			uv = new Float32Array((place.length / 3) * 2).fill(2);
		}
		const normal = worldNormals(drawn.primitive, drawn.matrix);
		const corners = drawnCorners(drawn.primitive);
		const base = positions.length / 3;
		for (let at = 0; at < place.length; at++) positions.push(place[at]);
		for (let at = 0; at < place.length; at++) normals.push(normal ? normal[at] : 0);
		for (let at = 0; at < uv.length; at++) uvs.push(uv[at]);
		for (const corner of corners) indices.push(base + corner);
	}
	if (wanted.size > 0) {
		const missing = include.filter((name) => !matched.has(name));
		if (missing.length > 0)
			throw new UsageError(
				`${counted(missing.length, 'include name')} matches no drawn node with a mesh: ${missing.join(', ')}`,
			);
	}
	if (positions.length === 0)
		throw new UsageError(
			skipped.length > 0
				? `no triangle of the model reads the set ${set} of texture coordinates; ${counted(skipped.length, 'primitive')} lacks it, such as ${skipped[0]}`
				: `the model draws no triangle with the set ${set} of texture coordinates`,
		);
	return {
		positions: Float32Array.from(positions),
		normals: Float32Array.from(normals),
		uvs: Float32Array.from(uvs),
		indices: Uint32Array.from(indices),
		skipped,
	};
}

/**
 * The chart owners of one or more models, as `uniqueUvFaults` reads them: the triangles of each
 * primitive that a node draws and that carries the set, walked once per primitive, not once per
 * drawn copy. A mesh that no node draws is no chart, a primitive without the set is an occluder,
 * and a point, line or stitched join draws no triangle, so none of them counts.
 *
 * @param {import('@gltf-transform/core').Document[]} docs
 * @param {0 | 1} set
 * @param {readonly string[]} [include]
 * @returns {{ uvs: Float32Array, indices: Uint32Array }}
 */
export function chartMesh(docs, set, include = []) {
	const uvs = [];
	const indices = [];
	const seen = new Set();
	const wanted = new Set(include);
	let base = 0;
	for (const doc of docs) {
		for (const drawn of drawnPrimitives(doc)) {
			if (wanted.size > 0 && !wanted.has(drawn.node.getName())) continue;
			const primitive = drawn.primitive;
			if (seen.has(primitive)) continue;
			const uv = vertexUvs(primitive, set);
			if (!uv) continue;
			seen.add(primitive);
			for (let at = 0; at < uv.length; at++) uvs.push(uv[at]);
			for (const corner of areaCorners(primitive)) indices.push(base + corner);
			base += uv.length / 2;
		}
	}
	return { uvs: Float32Array.from(uvs), indices: Uint32Array.from(indices) };
}

/**
 * The light map coordinate set that `--uv` names, or a UsageError.
 *
 * @param {string} value
 */
export function uvSet(value) {
	if (value !== '0' && value !== '1') throw new UsageError(`--uv takes 0 or 1, not "${value}"`);
	return /** @type {0 | 1} */ (Number(value));
}

/**
 * A finite number from an option, within a range, or a UsageError that names the option.
 *
 * @param {string} value
 * @param {string} name
 * @param {number} least
 * @param {number} most
 */
export function numberOption(value, name, least, most) {
	const number = Number(value);
	if (!Number.isFinite(number) || number < least || number > most)
		throw new UsageError(`${name} takes a number from ${least} to ${most}, not "${value}"`);
	return number;
}

/**
 * Reads the metadata of a direction that the `direction` command wrote, and its raw bytes.
 *
 * @param {string} file The metadata's path.
 * @returns {{ bytes: Uint8Array, width: number, height: number, file: string }}
 */
export function readDirectionTool(file) {
	let text;
	try {
		text = readFileSync(file, 'utf8');
	} catch {
		throw new UsageError(`--direction ${shownPath(file)} does not exist`);
	}
	let metadata;
	try {
		metadata = JSON.parse(text);
	} catch {
		throw new UsageError(`--direction ${shownPath(file)} is not JSON`);
	}
	if (metadata.format !== DIRECTION_FORMAT)
		throw new UsageError(
			`--direction ${shownPath(file)} is not a ${DIRECTION_FORMAT} file; give the metadata that assets lightmap direction wrote`,
		);
	if (metadata.version !== DIRECTION_VERSION)
		throw new UsageError(
			`--direction ${shownPath(file)} has version ${metadata.version}, and this tool writes version ${DIRECTION_VERSION}`,
		);
	const width = metadata.width;
	const height = metadata.height;
	if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
		throw new UsageError(`--direction ${shownPath(file)} names no size`);
	const name = metadata.file;
	if (typeof name !== 'string' || name.length === 0)
		throw new UsageError(`--direction ${shownPath(file)} names no payload file`);
	let bytes;
	try {
		bytes = readFileSync(resolve(dirname(file), name));
	} catch {
		throw new UsageError(
			`--direction ${shownPath(file)} names ${shownPath(name)}, which cannot be read`,
		);
	}
	const wanted = width * height * 3;
	if (bytes.byteLength !== wanted)
		throw new UsageError(
			`the direction payload ${shownPath(name)} holds ${bytes.byteLength} bytes, and ${width} x ${height} texels of 3 bytes need ${wanted}`,
		);
	return { bytes, width, height, file };
}

/**
 * Writes a light map's payloads and its metadata, and prints what it wrote.
 *
 * @param {string} output The metadata file's path.
 * @param {object} file The metadata's members.
 * @param {Uint8Array} radiance
 * @param {Uint8Array | undefined} direction
 * @param {string} radianceName
 * @param {string | undefined} directionName
 */
export function writeLightMap(output, file, radiance, direction, radianceName, directionName) {
	mkdirSync(dirname(output), { recursive: true });
	writeFileSync(resolve(dirname(output), radianceName), radiance);
	if (direction && directionName) writeFileSync(resolve(dirname(output), directionName), direction);
	writeFileSync(output, `${JSON.stringify(file, null, '\t')}\n`);
}

/**
 * The glTF lights of a model, in the scene's frame: each `KHR_lights_punctual` light, placed by the
 * node that names it. The light's direction is the node's local forward, which glTF defines as the
 * node's -Z axis. A light that no node names is left out, because it has no place.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @param {any} json The model's JSON.
 * @returns {LightMapLight[]}
 */
export function modelLights(doc, json) {
	const definitions = json?.extensions?.KHR_lights_punctual?.lights;
	if (!Array.isArray(definitions)) return [];
	const nodes = doc.getRoot().listNodes();
	/** @type {LightMapLight[]} */
	const lights = [];
	for (const [index, light] of definitions.entries()) {
		if (!light || (light.type !== 'directional' && light.type !== 'point' && light.type !== 'spot'))
			continue;
		// glTF-Transform does not model KHR_lights_punctual, so the node that names the light is
		// read from the file's JSON, at the same index in the node list.
		const holder = json.nodes?.findIndex(
			(/** @type {any} */ node) => node?.extensions?.KHR_lights_punctual?.light === index,
		);
		if (holder === undefined || holder < 0) continue;
		const node = nodes[holder];
		if (!node) continue;
		const matrix = node.getWorldMatrix();
		const axis = [-(matrix[8] ?? 0), -(matrix[9] ?? 0), -(matrix[10] ?? 0)];
		const length = Math.hypot(axis[0] ?? 0, axis[1] ?? 0, axis[2] ?? 0) || 1;
		const cone = light.spot ?? {};
		lights.push({
			type: light.type,
			position: [matrix[12] ?? 0, matrix[13] ?? 0, matrix[14] ?? 0],
			direction: [(axis[0] ?? 0) / length, (axis[1] ?? 0) / length, (axis[2] ?? 0) / length],
			color: Array.isArray(light.color) ? light.color : [1, 1, 1],
			intensity: light.intensity ?? 1,
			range: light.range ?? 0,
			innerConeAngle: cone.innerConeAngle ?? 0,
			outerConeAngle: cone.outerConeAngle ?? Math.PI / 4,
		});
	}
	return lights;
}

/**
 * Reads a small light-list file: `{ "lights": [...] }`, with each light's place and direction in
 * the scene's frame. The list may name an area light, which glTF's punctual extension has no type
 * for.
 *
 * @param {string} file
 * @returns {LightMapLight[]}
 */
export function lightList(file) {
	let text;
	try {
		text = readFileSync(file, 'utf8');
	} catch {
		throw new UsageError(`--lights ${shownPath(file)} does not exist`);
	}
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new UsageError(`--lights ${shownPath(file)} is not JSON`);
	}
	if (!Array.isArray(value?.lights))
		throw new UsageError(`--lights ${shownPath(file)} has no lights list`);
	const kinds = new Set(['directional', 'point', 'spot', 'area']);
	return value.lights.map((/** @type {any} */ light, /** @type {number} */ index) => {
		const what = `light ${index}`;
		if (!kinds.has(light?.type))
			throw new UsageError(
				`${what} of ${shownPath(file)} has the type "${light?.type}"; it takes directional, point, spot or area`,
			);
		const triple = (
			/** @type {any} */ value,
			/** @type {string} */ name,
			/** @type {any} */ fallback,
		) => {
			const out = value ?? fallback;
			if (
				!Array.isArray(out) ||
				out.length !== 3 ||
				!out.every((number) => typeof number === 'number' && Number.isFinite(number))
			)
				throw new UsageError(`${what}'s ${name} is not three finite numbers`);
			return out;
		};
		const number = (
			/** @type {any} */ value,
			/** @type {string} */ name,
			/** @type {any} */ fallback,
			least = 0,
			most = Infinity,
		) => {
			const out = value ?? fallback;
			if (typeof out !== 'number' || !Number.isFinite(out) || out < least || out > most)
				throw new UsageError(`${what}'s ${name} is not a number from ${least} to ${most}`);
			return out;
		};
		return {
			type: light.type,
			position: triple(light.position, 'position', [0, 0, 0]),
			direction: triple(light.direction, 'direction', [0, -1, 0]),
			color: triple(light.color, 'color', [1, 1, 1]),
			intensity: number(light.intensity, 'intensity', 1),
			range: number(light.range, 'range', 0),
			innerConeAngle: number(light.innerConeAngle, 'innerConeAngle', 0),
			outerConeAngle: number(light.outerConeAngle, 'outerConeAngle', Math.PI / 4),
			width: number(light.width, 'width', 1),
			height: number(light.height, 'height', 1),
			samples: Math.round(number(light.samples, 'samples', 2, 1, 16)),
		};
	});
}

/** The report of a direction payload: how many of all its texels stay zero. */
export function directionStats(/** @type {Uint8Array} */ bytes) {
	let covered = 0;
	let zero = 0;
	for (let at = 0; at < bytes.length; at += 3) {
		covered++;
		if (bytes[at] === 0 && bytes[at + 1] === 0 && bytes[at + 2] === 0) zero++;
	}
	return { texels: covered, zero, zeroShare: covered === 0 ? 0 : zero / covered };
}

/** Prints one line of a command's report. */
export function line(/** @type {string} */ text) {
	console.log(text);
}

/** A byte count from `shownBytes`, for a message. */
export function bytesText(/** @type {Uint8Array} */ bytes) {
	return shownBytes(bytes.byteLength ?? bytes);
}

/** The extension of a path in lower case. */
export function extension(/** @type {string} */ file) {
	return extname(file).toLowerCase();
}

/** A file's name without its extension, for a payload's default name. */
export function stem(/** @type {string} */ file) {
	const name = basename(file);
	return name.slice(0, name.length - extname(name).length);
}

/** The value of a `counted` message for a list of skipped primitives. */
export function skippedText(/** @type {string[]} */ skipped) {
	return skipped.length === 0
		? ''
		: `; left out ${counted(skipped.length, 'primitive')} without the light map coordinates, such as ${skipped[0]}`;
}
