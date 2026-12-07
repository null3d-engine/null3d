// The parts of the light-map module that the engine's light-map reader needs on every load: the
// sizes of a payload's texels and levels, the test of a dark radiance texel that the padding and
// the figures share, the memory that a load takes, and the sRGB bytes that an 8-bit map's texture
// holds for a direction. The figures that only a measured load needs sit in stats.js, which the
// engine loads only for a load that measures its payloads.
//
// A radiance payload is `rgb8`, three sRGB bytes per texel, or `rgba16float`, four little-endian
// half floats per texel. A direction payload is three signed bytes per texel: each axis of the unit
// direction from the surface toward the light, times 127.
//
// The module imports nothing and runs no code at its load, so Node runs it as it stands in the asset
// tool, and a bundle that does not call it drops it. A size that does not match its payload throws a
// plain `Error` that names it, so a reader of a user's file refuses it rather than failing.

/** The bytes of one direction texel: three signed bytes. */
export const DIRECTION_BYTES = 3;

/** The ring of texels that the engine's loader pads each lit island by when a load names none. */
const DEFAULT_PADDING = 8;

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
 * The memory that a light map takes as the engine's loader builds it. The GPU holds the radiance at
 * level 0 and, for a directional map, the direction at level 1, in the map's texture format: four
 * bytes per texel for `rgb8`, eight for `rgba16float`. The engine's memory holds a copy of those
 * levels until their upload ends.
 *
 * `hostBytes` counts every array that the load makes on the page's JavaScript heap, at the most
 * each can take: the downloaded payloads; while padding is on, the padding's mask, padded copy and
 * list of unlit texels for each payload; the direction resampled to its level when the file holds
 * another size; the buffer of the levels; and, for a load that `measures` its payloads, the masks
 * of zero texels and of texels under light, the pairs of texels that match the direction to the
 * radiance, and the count of enclosed holes, for the files and for what the load made of them. A
 * map with fewer unlit texels, or one that the padding leaves as it is, takes less.
 *
 * @param {import('./payload').LightMapShape} map
 * @returns {import('./payload').LightMapMemory}
 */
export function lightMapMemory(map) {
	const { width, height, encoding } = map;
	const scale = map.scale ?? 1;
	const padding = map.padding ?? DEFAULT_PADDING;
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
		// A lit mask for each direction, and the pairs of a 4-byte radiance index and a 4-byte
		// direction index along each side of the larger grid.
		if (map.measures)
			hostBytes +=
				fileTexels +
				levelTexels +
				8 * (Math.max(width, fileWidth) + Math.max(height, fileHeight)) +
				8 * (width + height);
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
