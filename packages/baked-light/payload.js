// The parts of the light-map module that the engine's light-map reader needs on every load: the
// reader of a light map's metadata and of its payloads, with the padding that extends each lit
// island and the resample of a direction file to its level, the sizes of a payload's texels and
// levels, the test of a dark radiance texel that the padding and the figures share, the memory that
// a load takes, and the sRGB bytes that an 8-bit map's texture holds for a direction. The figures
// that only a measured load needs sit in stats.js, which the engine loads only for a load that
// measures its payloads. The engine and the asset tool read a light map through these functions, so
// the tool refuses what the engine refuses and samples the levels that the engine uploads.
//
// A light map's metadata is a JSON file with the marker of every baked light file, a version and a
// kind. It names binary payloads beside it. A radiance payload is `rgb8`, three sRGB bytes per
// texel, or `rgba16float`, four little-endian half floats per texel. A direction payload is three
// signed bytes per texel: each axis of the unit direction from the surface toward the light, times
// 127.
//
// The module imports only the half-float conversions of its own folder and runs no code at its
// load, so Node runs it as it stands in the asset tool, and a bundle that does not call it drops it.
// A fault in a file, or a size that does not match its payload, throws a plain `Error` whose message
// names it, so a reader of a user's file refuses it rather than failing.

import { halfToFloat, toHalfFloat } from './half-float.js';

/** The bytes of one direction texel: three signed bytes. */
export const DIRECTION_BYTES = 3;

/** The ring of texels that the engine's loader pads each lit island by when a load names none. */
export const DEFAULT_LIGHT_MAP_PADDING = 8;

/** The marker that every baked light file carries. */
export const BAKED_LIGHT_FORMAT = 'null3d.baked-light';

/** The version of a light-map file, whose payloads are binary files beside the metadata. */
export const LIGHT_MAP_VERSION = 2;

/**
 * The features that a file may require a reader to understand. A feature joins this set only when
 * a reader is built with it. A light map requires none today: every member of its file is either
 * read by every reader of its version, or informational, such as `generator` and `extras`. The
 * reader of another kind names its own features to `requireFeatures`.
 */
/** @type {Set<string>} */
export const KNOWN_FEATURES = new Set();

/**
 * The longest side of a light map's payloads: the engine's largest texture, which its limits on
 * the files that it reads set, and which a test keeps equal to them.
 */
export const LIGHT_MAP_LONGEST_SIDE = 4096;

/**
 * The JSON object of a baked light file's text, or an `Error` whose message names the fault: text
 * that is not JSON, text that a download cut short, a value that is not an object, or a missing or
 * wrong marker.
 *
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function bakedLightObject(text) {
	/** @type {unknown} */
	let value;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Error(jsonReason(error, text));
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new Error('it does not hold a JSON object');
	const file = /** @type {Record<string, unknown>} */ (value);
	if (file.format !== BAKED_LIGHT_FORMAT)
		throw new Error(
			file.format === undefined
				? 'it has no format member'
				: `it is not a null3D baked light file: its format is ${quote(file.format)}, not "${BAKED_LIGHT_FORMAT}"`,
		);
	return file;
}

/**
 * The kind of a baked light file's object, or an `Error` for a kind that no reader takes, or one
 * other than `wanted`, the kind that the call reads.
 *
 * @param {Record<string, unknown>} file
 * @param {'probe-grid' | 'light-map'} [wanted]
 * @returns {'probe-grid' | 'light-map'}
 */
export function bakedLightKind(file, wanted) {
	const kind = file.kind;
	if (kind !== 'probe-grid' && kind !== 'light-map')
		throw new Error(`its kind is ${quote(kind)}; it takes "probe-grid" or "light-map"`);
	if (wanted !== undefined && kind !== wanted)
		throw new Error(`its kind is "${kind}", and this call reads a "${wanted}" file`);
	return kind;
}

/**
 * Throws when a file's version lies outside the window that its kind reads. `current` is the
 * kind's present major version and `oldest` the oldest one that the reader still takes, which is
 * `current` until a breaking change moves it. The version is a major version: it changes only
 * when a reader built before the change would read the file wrongly.
 *
 * @param {Record<string, unknown>} file
 * @param {string} kind
 * @param {number} current The kind's present major version.
 * @param {number} [oldest] The oldest major version that the reader takes.
 */
export function requireVersion(file, kind, current, oldest = current) {
	const version = file.version;
	if (version === undefined) throw new Error('it has no version');
	if (
		typeof version !== 'number' ||
		!Number.isInteger(version) ||
		version < oldest ||
		version > current
	)
		throw new Error(
			`its version is ${quote(version)}, and ${kind} takes ${versionWindow(current, oldest)}.`,
		);
}

/**
 * A version window as a reader's error names it: one version, or a range of them.
 *
 * @param {number} current
 * @param {number} oldest
 */
function versionWindow(current, oldest) {
	if (oldest === current) return `version ${current}`;
	return current === oldest + 1
		? `version ${oldest} or ${current}`
		: `versions ${oldest} to ${current}`;
}

/**
 * Throws when a file names a required feature that this reader does not understand, as glTF's
 * `extensionsRequired` refuses an extension that a reader lacks. A file without `requires`, or
 * with an empty list, requires no feature. Every entry is a name, and every name must be one that
 * `known` holds. A member that only adds information does not belong here: it travels
 * under `generator` or `extras`, which every reader ignores.
 *
 * @param {Record<string, unknown>} file
 * @param {ReadonlySet<string>} [known]
 */
export function requireFeatures(file, known = KNOWN_FEATURES) {
	const requires = file.requires;
	if (requires === undefined) return;
	if (!Array.isArray(requires))
		throw new Error(`its requires is ${quote(requires)}, and it takes a list of feature names`);
	for (const feature of requires) {
		if (typeof feature !== 'string')
			throw new Error(`its requires holds ${quote(feature)}, and every feature is a name`);
		if (!known.has(feature))
			throw new Error(
				`it requires the "${feature}" feature, which this reader does not understand`,
			);
	}
}

/**
 * Reads a light map's metadata from its file's text, as the engine's `assets.loadLightMap` reads
 * it, or throws an `Error` whose message names the first fault.
 *
 * @param {string} text
 * @returns {import('./payload').LightMapFile}
 */
export function readLightMap(text) {
	const file = bakedLightObject(text);
	bakedLightKind(file, 'light-map');
	return readLightMapObject(file);
}

/**
 * Reads the members of a light map's metadata object, whose marker and kind the caller checked, or
 * throws an `Error` whose message names the first fault. The metadata keeps every member of the
 * object, those that the engine does not read too, and freezes it.
 *
 * @param {Record<string, unknown>} file
 * @returns {import('./payload').LightMapFile}
 */
export function readLightMapObject(file) {
	requireVersion(file, 'a light map', LIGHT_MAP_VERSION);
	requireFeatures(file);
	const width = side(file.width, 'width');
	const height = side(file.height, 'height');
	const encoding = file.encoding;
	if (encoding !== 'rgb8' && encoding !== 'rgba16float')
		throw new Error(`its encoding is ${quote(encoding)}; it takes "rgb8" or "rgba16float"`);
	const scale = file.scale === undefined ? 1 : file.scale;
	if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0)
		throw new Error(`its scale is ${quote(scale)}, and it takes a finite number of 0 or more`);
	const directionWidth = optionalSide(file.directionWidth, width, 'directionWidth');
	const directionHeight = optionalSide(file.directionHeight, height, 'directionHeight');
	const radianceFile = fileName(file.radianceFile, 'radianceFile');
	const directionFile =
		file.directionFile === undefined ? undefined : fileName(file.directionFile, 'directionFile');
	return {
		kind: 'light-map',
		metadata: freezeAll(file),
		width,
		height,
		encoding,
		scale,
		directionWidth,
		directionHeight,
		radianceFile,
		directionFile,
	};
}

/**
 * Reads a light map's payloads as the engine's loader uploads them. `radiance` and `direction` are
 * the bytes of the files that its metadata names. The direction comes back at `directionSize`, the
 * light map's direction level, sampled bilinearly where the file gives it another size. It keeps the
 * file's own texels where the size matches. It defaults to the radiance's size. Throws an `Error`
 * that names the first fault.
 *
 * `padding` is the ring of texels, at the radiance's stored resolution, that extends each lit
 * island's edge into the unlit space around it. The direction takes a ring of half as many texels
 * at the direction level, scaled to a payload of another size. Padding changes the downloaded
 * bytes in memory alone: the payloads and their format stay as they are. A ring of 0 leaves both
 * payloads as the files hold them.
 *
 * @param {import('./payload').LightMapFile} file
 * @param {ArrayBuffer} radiance
 * @param {ArrayBuffer} [direction]
 * @param {readonly [number, number]} [directionSize]
 * @param {number} [padding]
 * @returns {import('./payload').LightMapLevels}
 */
export function readLightMapPayloads(
	file,
	radiance,
	direction,
	directionSize,
	padding = DEFAULT_LIGHT_MAP_PADDING,
) {
	const { width, height, encoding, scale } = file;
	requirePayloadSize(file, 'radiance', radiance.byteLength);
	const bytes = new Uint8Array(radiance);
	/** @type {Int8Array | undefined} */
	let signed;
	let directionWidth = 0;
	let directionHeight = 0;
	if (file.directionFile !== undefined) {
		if (!direction) throw new Error(`its ${quote(file.directionFile)} was not downloaded`);
		requirePayloadSize(file, 'direction', direction.byteLength);
		const raw = new Int8Array(direction);
		const [targetWidth, targetHeight] = directionSize ?? [width, height];
		// Pad at the payload's own size, so a resample keeps the ring's lit edge beside each
		// island instead of blending the black gutter into it. The ring is half the radiance's at
		// the direction level, so a payload of another size takes a ring scaled to it. The larger
		// of the two sides' scales covers whichever axis the level stretches further.
		const stretch = Math.max(
			file.directionWidth / targetWidth,
			file.directionHeight / targetHeight,
		);
		const rings = padding > 0 ? Math.max(1, Math.ceil((padding * stretch) / 2)) : 0;
		const padded =
			rings > 0 ? padDirection(raw, file.directionWidth, file.directionHeight, rings) : raw;
		signed =
			file.directionWidth === targetWidth && file.directionHeight === targetHeight
				? padded
				: resampleDirection(
						padded,
						file.directionWidth,
						file.directionHeight,
						targetWidth,
						targetHeight,
					);
		directionWidth = targetWidth;
		directionHeight = targetHeight;
	}
	const paddedRadiance = padding > 0 ? padRadiance(bytes, width, height, encoding, padding) : bytes;
	return {
		width,
		height,
		encoding,
		scale,
		radiance: paddedRadiance,
		direction: signed,
		directionWidth,
		directionHeight,
	};
}

/**
 * The address of a payload that a light map's metadata names: the name read from the metadata's
 * address, as a page reads a link, so a name may hold folders, a query, escapes or a whole address.
 * Throws an `Error` that names the fault for a name that is not an address.
 *
 * @param {string} name
 * @param {string | URL} metadata The metadata file's address.
 * @returns {URL}
 */
export function payloadAddress(name, metadata) {
	try {
		return new URL(name, metadata);
	} catch {
		throw new Error(`its file name ${JSON.stringify(name)} is not an address.`);
	}
}

/**
 * Throws an `Error` that names the payload when a light map's radiance or direction file holds
 * `bytes` bytes, and the texels that its metadata gives need another count.
 *
 * @param {import('./payload').LightMapFile} file
 * @param {'radiance' | 'direction'} payload
 * @param {number} bytes
 */
export function requirePayloadSize(file, payload, bytes) {
	const radiance = payload === 'radiance';
	const width = radiance ? file.width : file.directionWidth;
	const height = radiance ? file.height : file.directionHeight;
	const texelBytes = radiance ? radianceTexelBytes(file.encoding) : DIRECTION_BYTES;
	const wanted = width * height * texelBytes;
	if (bytes !== wanted)
		throw new Error(
			`its ${quote(radiance ? file.radianceFile : file.directionFile)} holds ${bytes} bytes, and ${width} x ${height} texels of ${texelBytes} bytes need ${wanted}`,
		);
}

/**
 * The radiance bytes with each lit island extended by `rings` rings into the unlit space. A texel
 * is unlit when the shared figures count it as zero, so the padding fills the texels that the
 * figures count. A texel of a ring takes the rounded average of its eight filled neighbors, in
 * the payload's own storage. The pass reads only the bytes and writes only the unlit texels, so
 * the same payload and setting give the same bytes on every machine. A map with no unlit texel, or
 * with no lit one, comes back as it was.
 *
 * @param {Uint8Array} bytes
 * @param {number} width
 * @param {number} height
 * @param {import('./payload').LightMapEncoding} encoding
 * @param {number} rings
 * @returns {Uint8Array}
 */
function padRadiance(bytes, width, height, encoding, rings) {
	const texels = width * height;
	const size = radianceTexelBytes(encoding);
	const empty = new Uint8Array(texels);
	const emptyCount = markZeroRadiance({ bytes, width, height, encoding }, empty);
	if (emptyCount === 0 || emptyCount === texels) return bytes;
	const out = new Uint8Array(bytes.length);
	out.set(bytes);
	growRings(empty, width, height, rings, emptyCount, (texel) => {
		averageRadiance(out, texel, width, height, encoding, size, empty);
	});
	return out;
}

/**
 * The direction bytes with each lit direction repeated into the unlit space by `rings` rings. A
 * direction texel is unlit when its three axes are zero, which no unit vector gives. A ring texel
 * repeats the first filled neighbor in row-major order, so the bytes are a copy of a payload's
 * own and the same payload gives the same bytes on every machine.
 *
 * @param {Int8Array} raw
 * @param {number} width
 * @param {number} height
 * @param {number} rings
 * @returns {Int8Array}
 */
function padDirection(raw, width, height, rings) {
	const texels = width * height;
	const empty = new Uint8Array(texels);
	let emptyCount = 0;
	for (let texel = 0; texel < texels; texel++) {
		const at = texel * DIRECTION_BYTES;
		if (raw[at] === 0 && raw[at + 1] === 0 && raw[at + 2] === 0) {
			empty[texel] = 1;
			emptyCount++;
		}
	}
	if (emptyCount === 0 || emptyCount === texels) return raw;
	const out = new Int8Array(raw.length);
	out.set(raw);
	growRings(empty, width, height, rings, emptyCount, (texel) => {
		const x = texel % width;
		const y = (texel - x) / width;
		const to = texel * DIRECTION_BYTES;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const neighbor = ny * width + nx;
				if (empty[neighbor] !== 0) continue;
				const from = neighbor * DIRECTION_BYTES;
				out[to] = signedByte(out, from);
				out[to + 1] = signedByte(out, from + 1);
				out[to + 2] = signedByte(out, from + 2);
				return;
			}
	});
	return out;
}

/**
 * Fills the unlit texels that lie within `rings` rings of a lit one, one ring at a time. `mask` is
 * 0 for each lit texel and 1 for each unlit one, `unlit` of them; the walk marks a queued texel 2,
 * and `fill` reads only the texels that `mask` holds at 0. `fill` writes one ring texel from the
 * texels that are lit now, and the walk marks the ring's texels lit after the whole ring is written.
 * So the order of the texels inside a ring changes nothing, and every ring sees the ring before it.
 * A texel joins a ring once at most, so one list with a slot for each unlit texel holds every ring
 * in turn. The walk starts from the smaller side of the mask, so a map with few lit texels pays for
 * them rather than for the unlit ones.
 *
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @param {number} rings
 * @param {number} unlit
 * @param {(texel: number) => void} fill
 */
function growRings(mask, width, height, rings, unlit, fill) {
	const texels = width * height;
	const queue = new Uint32Array(unlit);
	let tail = 0;
	/** @param {number} texel */
	const touch = (texel) => {
		const x = texel % width;
		const y = (texel - x) / width;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const neighbor = ny * width + nx;
				if (mask[neighbor] === 1) {
					mask[neighbor] = 2;
					queue[tail++] = neighbor;
				}
			}
	};
	if (unlit <= texels - unlit) {
		// The unlit texels are the smaller side: find the ones beside a lit texel.
		for (let texel = 0; texel < texels; texel++) {
			if (mask[texel] === 0) continue;
			const x = texel % width;
			const y = (texel - x) / width;
			for (let dy = -1; dy <= 1; dy++) {
				let edge = false;
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx;
					const ny = y + dy;
					if (nx >= 0 && ny >= 0 && nx < width && ny < height && mask[ny * width + nx] === 0) {
						edge = true;
						break;
					}
				}
				if (edge) {
					mask[texel] = 2;
					queue[tail++] = texel;
					break;
				}
			}
		}
	} else {
		// The lit texels are the smaller side: each one queues the unlit texels beside it.
		for (let texel = 0; texel < texels; texel++) if (mask[texel] === 0) touch(texel);
	}
	let head = 0;
	for (let r = 0; r < rings && head < tail; r++) {
		const end = tail;
		for (let at = head; at < end; at++) fill(/** @type {number} */ (queue[at]));
		for (let at = head; at < end; at++) mask[/** @type {number} */ (queue[at])] = 0;
		if (r + 1 < rings) for (let at = head; at < end; at++) touch(/** @type {number} */ (queue[at]));
		head = end;
	}
}

/**
 * Writes the rounded average of a radiance texel's eight filled neighbors into `out`. An `rgb8`
 * map averages its bytes. An `rgba16float` map averages its half floats, alpha included, through
 * the float that each bits value gives.
 *
 * @param {Uint8Array} out
 * @param {number} texel
 * @param {number} width
 * @param {number} height
 * @param {import('./payload').LightMapEncoding} encoding
 * @param {number} size
 * @param {Uint8Array} empty
 */
function averageRadiance(out, texel, width, height, encoding, size, empty) {
	const x = texel % width;
	const y = (texel - x) / width;
	const to = texel * size;
	let count = 0;
	if (encoding === 'rgb8') {
		let r = 0;
		let g = 0;
		let b = 0;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const neighbor = ny * width + nx;
				if (empty[neighbor] !== 0) continue;
				const from = neighbor * size;
				r += u8(out, from);
				g += u8(out, from + 1);
				b += u8(out, from + 2);
				count++;
			}
		out[to] = Math.floor((r + (count >> 1)) / count);
		out[to + 1] = Math.floor((g + (count >> 1)) / count);
		out[to + 2] = Math.floor((b + (count >> 1)) / count);
		return;
	}
	let r = 0;
	let g = 0;
	let b = 0;
	let a = 0;
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx;
			const ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
			const neighbor = ny * width + nx;
			if (empty[neighbor] !== 0) continue;
			const from = neighbor * size;
			r += halfToFloat(halfWord(out, from));
			g += halfToFloat(halfWord(out, from + 2));
			b += halfToFloat(halfWord(out, from + 4));
			a += halfToFloat(halfWord(out, from + 6));
			count++;
		}
	writeHalf(out, to, r / count);
	writeHalf(out, to + 2, g / count);
	writeHalf(out, to + 4, b / count);
	writeHalf(out, to + 6, a / count);
}

/**
 * A half float's full 16 bits, sign included, at a byte index of little-endian data.
 *
 * @param {Uint8Array} bytes
 * @param {number} at
 * @returns {number}
 */
export function halfWord(bytes, at) {
	return u8(bytes, at) | (u8(bytes, at + 1) << 8);
}

/**
 * Writes the half float nearest to `value` at a byte index of little-endian data.
 *
 * @param {Uint8Array} out
 * @param {number} at
 * @param {number} value
 */
function writeHalf(out, at, value) {
	const half = toHalfFloat(value);
	out[at] = half & 0xff;
	out[at + 1] = half >> 8;
}

/**
 * Samples signed direction bytes at `width` x `height` texels from a grid of another size, by the
 * bilinear weight of each output texel's center. A direction is a smooth field, so the samples
 * between its texels blend their axes.
 *
 * @param {Int8Array} raw
 * @param {number} fromWidth
 * @param {number} fromHeight
 * @param {number} width
 * @param {number} height
 * @returns {Int8Array}
 */
function resampleDirection(raw, fromWidth, fromHeight, width, height) {
	const out = new Int8Array(width * height * DIRECTION_BYTES);
	for (let y = 0; y < height; y++) {
		const at = clamp(((y + 0.5) * fromHeight) / height - 0.5, 0, fromHeight - 1);
		const top = Math.floor(at);
		const bottom = Math.min(top + 1, fromHeight - 1);
		const down = at - top;
		for (let x = 0; x < width; x++) {
			const along = clamp(((x + 0.5) * fromWidth) / width - 0.5, 0, fromWidth - 1);
			const left = Math.floor(along);
			const right = Math.min(left + 1, fromWidth - 1);
			const across = along - left;
			const topLeft = (top * fromWidth + left) * DIRECTION_BYTES;
			const topRight = (top * fromWidth + right) * DIRECTION_BYTES;
			const bottomLeft = (bottom * fromWidth + left) * DIRECTION_BYTES;
			const bottomRight = (bottom * fromWidth + right) * DIRECTION_BYTES;
			const to = (y * width + x) * DIRECTION_BYTES;
			for (let c = 0; c < DIRECTION_BYTES; c++) {
				const upper =
					signedByte(raw, topLeft + c) * (1 - across) + signedByte(raw, topRight + c) * across;
				const lower =
					signedByte(raw, bottomLeft + c) * (1 - across) +
					signedByte(raw, bottomRight + c) * across;
				out[to + c] = Math.round(upper * (1 - down) + lower * down);
			}
		}
	}
	return out;
}

/**
 * `value` kept between `least` and `most`.
 *
 * @param {number} value
 * @param {number} least
 * @param {number} most
 * @returns {number}
 */
export function clamp(value, least, most) {
	return value < least ? least : value > most ? most : value;
}

/**
 * Reads a light map's width, height or direction side, or `missing` when the file leaves it out.
 *
 * @param {unknown} value
 * @param {number} missing
 * @param {string} name
 * @returns {number}
 */
function optionalSide(value, missing, name) {
	return value === undefined ? missing : side(value, name);
}

/**
 * Reads a light map's width or height: a whole number from 1 to the longest texture side.
 *
 * @param {unknown} value
 * @param {string} name
 * @returns {number}
 */
function side(value, name) {
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
		throw new Error(`its ${name} is ${quote(value)}, and it takes a whole number of 1 or more`);
	if (value > LIGHT_MAP_LONGEST_SIDE)
		throw new Error(
			`its ${name} is ${value}, more than the ${LIGHT_MAP_LONGEST_SIDE} texels that a texture may have`,
		);
	return value;
}

/**
 * Reads a payload's file name, or throws an `Error` that names it.
 *
 * @param {unknown} value
 * @param {string} name
 * @returns {string}
 */
function fileName(value, name) {
	if (typeof value !== 'string' || value.length === 0)
		throw new Error(`its ${name} is ${quote(value)}, and it takes a file name`);
	return value;
}

/**
 * Freezes a parsed JSON value and every object and array in it. The walk keeps its own stack, so
 * a file nested deeper than the call stack still freezes.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
function freezeAll(value) {
	/** @type {unknown[]} */
	const stack = [value];
	while (stack.length > 0) {
		const item = stack.pop();
		if (typeof item !== 'object' || item === null) continue;
		Object.freeze(item);
		if (Array.isArray(item)) for (const element of item) stack.push(element);
		else for (const key of Object.keys(item)) stack.push(/** @type {any} */ (item)[key]);
	}
	return value;
}

/**
 * Why the text is not JSON: a file whose structures never close is cut short.
 *
 * @param {unknown} error
 * @param {string} text
 * @returns {string}
 */
function jsonReason(error, text) {
	if (isCutShort(text))
		return 'its text stops before its JSON is complete, so the file is cut short';
	const reason = error instanceof Error ? error.message : String(error);
	return `it is not JSON (${reason})`;
}

/**
 * True when the text ends inside a string or with a bracket or a brace still open, which is what a
 * file that a download cut short looks like. A parser's own reason for such a file names a token it
 * expected, which says nothing to the reader.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isCutShort(text) {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let at = 0; at < text.length; at++) {
		const character = text[at];
		if (inString) {
			if (escaped) escaped = false;
			else if (character === '\\') escaped = true;
			else if (character === '"') inString = false;
		} else if (character === '"') inString = true;
		else if (character === '{' || character === '[') depth++;
		else if (character === '}' || character === ']') depth--;
	}
	return inString || depth > 0;
}

/**
 * A member's value as a message names it: a string in quotes, or the value itself.
 *
 * @param {unknown} value
 * @returns {string}
 */
function quote(value) {
	return typeof value === 'string' ? `"${value}"` : String(value);
}

/**
 * The value at `at` of an array of signed bytes whose length the caller has checked.
 *
 * @param {Int8Array} values
 * @param {number} at
 * @returns {number}
 */
export function signedByte(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * The bytes of one radiance texel of a payload in `encoding`.
 *
 * @param {import('./payload').LightMapEncoding} encoding
 * @returns {3 | 8}
 */
export function radianceTexelBytes(encoding) {
	if (encoding === 'rgb8') return 3;
	if (encoding === 'rgba16float') return 8;
	throw new Error(`the encoding ${String(encoding)} is not "rgb8" or "rgba16float"`);
}

/**
 * The texels across and down of a light map's direction level: half the radiance's sides, or 1
 * where a side is 1, as the texture's second mip level holds it.
 *
 * @param {number} width
 * @param {number} height
 * @returns {[number, number]}
 */
export function directionLevelSize(width, height) {
	return [Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2))];
}

/**
 * Marks each zero texel of a radiance payload with 1 in `zeros`, a byte for each texel, and gives
 * their count; it leaves the other bytes as they are. A texel is zero when its three color
 * channels are. A half float is zero when its bits without the sign are, so a negative zero
 * counts, and alpha does not. The engine's padding fills exactly these texels, and every figure
 * counts them, so the two agree on which texels are lit.
 *
 * @param {import('./payload').RadiancePayload} radiance
 * @param {Uint8Array} zeros
 * @returns {number}
 */
export function markZeroRadiance(radiance, zeros) {
	const { width, height, encoding, bytes } = radiance;
	const size = radianceTexelBytes(encoding);
	requireSize(bytes, width, height, size, 'radiance');
	const texels = width * height;
	if (zeros.length !== texels)
		throw new Error(
			`the mask holds ${zeros.length} bytes, and ${width} x ${height} texels need ${texels}`,
		);
	let zero = 0;
	if (size === 3) {
		for (let texel = 0, at = 0; texel < texels; texel++, at += 3)
			if ((u8(bytes, at) | u8(bytes, at + 1) | u8(bytes, at + 2)) === 0) {
				zeros[texel] = 1;
				zero++;
			}
		return zero;
	}
	// Each channel's low byte comes first, and the sign is the top bit of its high byte.
	for (let texel = 0, at = 0; texel < texels; texel++, at += 8)
		if (
			(u8(bytes, at) | u8(bytes, at + 2) | u8(bytes, at + 4)) === 0 &&
			((u8(bytes, at + 1) | u8(bytes, at + 3) | u8(bytes, at + 5)) & 0x7f) === 0
		) {
			zeros[texel] = 1;
			zero++;
		}
	return zero;
}

/**
 * The most runs of zero texels that one row of a page `width` texels wide holds: each run takes a
 * texel, and a lit texel parts each run from the next.
 *
 * @param {number} width
 * @returns {number}
 */
export function runsInRow(width) {
	return Math.ceil(width / 2);
}

/**
 * The bytes that the count of enclosed zero texels takes for a page `width` texels wide: for each
 * run a row can hold, the runs of two rows with their regions, and the joins of those regions.
 *
 * @param {number} width
 * @returns {number}
 */
export function enclosedCountBytes(width) {
	// Six lists of 4-byte run starts, run ends and regions; for twice the runs, a 4-byte parent, an
	// 8-byte size, an edge byte and a 4-byte label; and an 8-byte size and an edge byte per region.
	return runsInRow(width) * (6 * 4 + 2 * (4 + 8 + 1 + 4) + 8 + 1);
}

/**
 * The bytes that the padding of a payload of `texels` texels, `texelBytes` each, takes when it
 * runs: a mask byte for each texel, and, for a payload of two texels or more, the padded copy and a
 * list with a 4-byte slot for each unlit texel, of which a payload that the padding changes holds
 * at least one fewer than its texels.
 *
 * @param {number} texels
 * @param {number} texelBytes
 * @returns {number}
 */
function paddingBytes(texels, texelBytes) {
	return texels + (texels > 1 ? texels * texelBytes + (texels - 1) * 4 : 0);
}

/**
 * The shape of a light map's load, from its metadata and the load's padding, and whether the load
 * measures its payloads: what `lightMapMemory` and `lightMapReport` take.
 *
 * @param {import('./payload').LightMapFile} file
 * @param {number} padding
 * @param {boolean} measures
 * @returns {import('./payload').LightMapShape}
 */
export function lightMapShape(file, padding, measures) {
	return {
		width: file.width,
		height: file.height,
		encoding: file.encoding,
		scale: file.scale,
		direction: file.directionFile !== undefined,
		directionWidth: file.directionWidth,
		directionHeight: file.directionHeight,
		padding,
		measures,
	};
}

/**
 * The memory that a light map takes as the engine's loader builds it. The GPU holds the radiance at
 * level 0 and, for a directional map, the direction at level 1, in the map's texture format: four
 * bytes per texel for `rgb8`, eight for `rgba16float`. The engine's memory holds a copy of those
 * levels until their upload ends.
 *
 * `hostBytes` counts every array that the load makes on the page's JavaScript heap, at the most
 * each can take: the downloaded payloads; while padding is on, the padding's mask, padded copy and
 * list of unlit texels for each payload; the direction resampled to its level when the file holds
 * another size; the buffer of the levels; and, for a load that `measures` its payloads, the masks
 * of zero texels and of texels under light and the count of enclosed holes, for the files and for
 * what the load made of them. A map with fewer unlit texels, or one that the padding leaves as it
 * is, takes less.
 *
 * @param {import('./payload').LightMapShape} map
 * @returns {import('./payload').LightMapMemory}
 */
export function lightMapMemory(map) {
	const { width, height, encoding } = map;
	const scale = map.scale ?? 1;
	const padding = map.padding ?? DEFAULT_LIGHT_MAP_PADDING;
	const texels = width * height;
	const texel = encoding === 'rgb8' ? 4 : 8;
	const payloadBytes = texels * radianceTexelBytes(encoding);
	const radianceLevelBytes = texels * texel;
	let directionLevelBytes = 0;
	let hostBytes = payloadBytes;
	if (padding > 0) hostBytes += paddingBytes(texels, radianceTexelBytes(encoding));
	if (map.measures) hostBytes += 2 * (texels + enclosedCountBytes(width));
	if (map.direction) {
		const [levelWidth, levelHeight] = directionLevelSize(width, height);
		const fileWidth = map.directionWidth ?? width;
		const fileHeight = map.directionHeight ?? height;
		const fileTexels = fileWidth * fileHeight;
		const levelTexels = levelWidth * levelHeight;
		directionLevelBytes = levelTexels * texel;
		hostBytes += fileTexels * DIRECTION_BYTES;
		if (padding > 0) hostBytes += paddingBytes(fileTexels, DIRECTION_BYTES);
		if (fileWidth !== levelWidth || fileHeight !== levelHeight)
			hostBytes += levelTexels * DIRECTION_BYTES;
		// A mask of the texels under light for each direction.
		if (map.measures) hostBytes += fileTexels + levelTexels;
	}
	if (map.direction && texels > 1) {
		// Both levels go into one buffer for the upload.
		hostBytes += radianceLevelBytes + directionLevelBytes;
	} else {
		// A radiance texture of its own uploads an `rgb8` payload, which the engine expands, or an
		// unscaled half-float payload in place, so only a scaled half-float map makes a level. A
		// 1 x 1 map's direction is a texture of its own, with a level of its own.
		if (encoding === 'rgba16float' && scale !== 1) hostBytes += radianceLevelBytes;
		hostBytes += directionLevelBytes;
	}
	const gpuBytes = radianceLevelBytes + directionLevelBytes;
	return {
		radianceLevelBytes,
		directionLevelBytes,
		gpuBytes,
		engineBytes: gpuBytes,
		hostBytes,
		peakBytes: gpuBytes + hostBytes,
	};
}

/**
 * The linear value of each sRGB byte, made at its first use.
 *
 * @type {Float64Array | undefined}
 */
let srgbLinear;

/**
 * The linear value of each sRGB byte.
 *
 * @returns {Float64Array}
 */
export function srgbLinearTable() {
	if (srgbLinear) return srgbLinear;
	srgbLinear = new Float64Array(256);
	for (let byte = 0; byte < 256; byte++) {
		const c = byte / 255;
		srgbLinear[byte] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}
	return srgbLinear;
}

/**
 * The closest sRGB byte for each direction value, made at its first use.
 *
 * @type {Uint8Array | undefined}
 */
let srgbBytes;

/**
 * The sRGB byte that an `rgb8` map's texture holds for each value of a direction axis: the byte
 * whose decoded value comes closest to the axis's place in the range from -1 to 1. Index it with
 * the file's signed byte plus 127; the one signed byte below -127 takes the first entry. Each call
 * gives a copy of its own, so a caller's write changes no level that the engine writes.
 *
 * @returns {Uint8Array}
 */
export function directionSrgbBytes() {
	return directionSrgbTable().slice();
}

/**
 * The table of `directionSrgbBytes` that the engine writes direction levels with and the samplers
 * read: the module's one copy, which no caller may change.
 *
 * @returns {Uint8Array}
 */
export function directionSrgbTable() {
	if (srgbBytes) return srgbBytes;
	const linear = srgbLinearTable();
	srgbBytes = new Uint8Array(255);
	for (let entry = 0; entry < 255; entry++) {
		const target = entry / 254;
		let best = 0;
		let error = Math.abs(number(linear, 0) - target);
		for (let byte = 1; byte < 256; byte++) {
			const next = Math.abs(number(linear, byte) - target);
			if (next < error) {
				error = next;
				best = byte;
			}
		}
		srgbBytes[entry] = best;
	}
	return srgbBytes;
}

/**
 * The value at `at` of an array of bytes whose length the caller has checked. Each kind of array
 * has its own reader, so each read stays specialized to its array's kind.
 *
 * @param {Uint8Array} values
 * @param {number} at
 * @returns {number}
 */
export function u8(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * The value at `at` of an array of numbers whose length the caller has checked.
 *
 * @param {ArrayLike<number>} values
 * @param {number} at
 * @returns {number}
 */
export function number(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * Throws when the size is not two whole numbers of 1 or more, or when `bytes` does not hold
 * `width` x `height` texels of `size` bytes.
 *
 * @param {ArrayLike<number>} bytes
 * @param {number} width
 * @param {number} height
 * @param {number} size
 * @param {string} name
 */
export function requireSize(bytes, width, height, size, name) {
	if (!(Number.isInteger(width) && width >= 1 && Number.isInteger(height) && height >= 1))
		throw new Error(
			`the ${name} payload's size ${width} x ${height} is not two whole numbers of 1 or more`,
		);
	const wanted = width * height * size;
	if (bytes.length !== wanted)
		throw new Error(
			`the ${name} payload holds ${bytes.length} bytes, and ${width} x ${height} texels of ${size} bytes need ${wanted}`,
		);
}
