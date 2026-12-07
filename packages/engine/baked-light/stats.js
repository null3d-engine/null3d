// The light-map figures that the engine and the asset tool share: the zero texels of a radiance
// payload, the lengths and axes of a direction payload and its zero texels under lit radiance, the
// change between two maps, the memory that a map takes as it loads, a bilinear sample of a payload
// at a texture coordinate, and the weight that the lit shader gives a directional map. The engine's
// light-map loader raises its warnings from these figures, and the asset tool prints them, so the
// numbers that a page warns about and the numbers that the tool prints come from one code.
//
// A radiance payload is `rgb8`, three sRGB bytes per texel, or `rgba16float`, four little-endian
// half floats per texel. A direction payload is three signed bytes per texel: each axis of the unit
// direction from the surface toward the light, times 127. Row 0 is the row that a mesh samples where
// its v = 0, in both payloads.
//
// The module imports nothing and runs no code at its load, so Node runs it as it stands in the asset
// tool, and a bundle that does not call it drops it. A size that does not match its payload throws a
// plain `Error` that names it, so a reader of a user's file refuses it rather than failing.

/** The length of a unit direction in a direction payload's steps. */
export const DIRECTION_UNIT = 127;

/** How far a direction's length may lie from a unit vector, in steps, and still count as one. */
export const DIRECTION_TOLERANCE = 2;

/**
 * The length below which a stored direction leans toward the mesh's normal in the lit shader, as a
 * share of a unit vector. A zero texel, or opposing texels that a filter blends, gives such a vector.
 */
export const SHORT_DIRECTION = 0.25;

/** The bytes of one direction texel: three signed bytes. */
const DIRECTION_BYTES = 3;

/** The ring of texels that the engine's loader pads each lit island by when a load names none. */
const DEFAULT_PADDING = 8;

/**
 * The bytes of one radiance texel of a payload in `encoding`.
 *
 * @param {import('./stats').LightMapEncoding} encoding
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
 * The zero texels of a radiance payload. A radiance texel is zero when its three color channels
 * are zero; a negative zero half float counts as zero. A zero texel is enclosed when its zero
 * region, joined through the texels beside it across and down, touches no edge of the page: lit
 * texels surround it, so it is a hole in a chart rather than gutter.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @returns {import('./stats').RadianceStats}
 */
export function radianceStats(radiance) {
	return lightMapStats(radiance).radiance;
}

/**
 * The figures of a direction payload. A direction texel lies under lit radiance when a texel of
 * `litRadiance` that is not zero has its center inside it, so the two payloads may have any sizes;
 * without `litRadiance`, no texel does. The length and axis figures leave the zero-length texels
 * out: an unlit texel of a bake is zero, and its own count gives it.
 *
 * @param {import('./stats').DirectionPayload} direction
 * @param {import('./stats').RadiancePayload} [litRadiance]
 * @returns {import('./stats').DirectionStats}
 */
export function directionStats(direction, litRadiance) {
	requireSize(direction.bytes, direction.width, direction.height, DIRECTION_BYTES, 'direction');
	const lit = new Uint8Array(direction.width * direction.height);
	if (litRadiance) scanRadiance(litRadiance, undefined, lit, direction);
	return directionFigures(direction, lit);
}

/**
 * The figures of a radiance payload, as `radianceStats` gives them, and of a direction payload,
 * as `directionStats` gives them, with lit texels from `litRadiance` when given and from
 * `radiance` otherwise. One pass over the radiance serves both without `litRadiance`.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {import('./stats').DirectionPayload} [direction]
 * @param {import('./stats').RadiancePayload} [litRadiance]
 * @returns {import('./stats').LightMapStats}
 */
export function lightMapStats(radiance, direction, litRadiance) {
	const { width, height } = radiance;
	if (direction)
		requireSize(direction.bytes, direction.width, direction.height, DIRECTION_BYTES, 'direction');
	const lit = direction ? new Uint8Array(direction.width * direction.height) : undefined;
	const zeros = new Uint8Array(width * height);
	const zero = scanRadiance(radiance, zeros, litRadiance ? undefined : lit, direction);
	if (litRadiance && lit) scanRadiance(litRadiance, undefined, lit, direction);
	return {
		radiance: {
			width,
			height,
			texels: width * height,
			zero,
			zeroShare: zero / (width * height),
			enclosed: zero === 0 ? 0 : zero - edgeZero(zeros, width, height),
		},
		direction: direction && lit ? directionFigures(direction, lit) : undefined,
	};
}

/**
 * Counts the zero texels of a radiance payload, and marks each one in `zeros` when given. Given
 * `lit`, it also marks each texel of the direction grid that holds the center of a lit radiance
 * texel. A half float is zero when its bits without the sign are: each channel's low byte comes
 * first, and the sign is the top bit of its high byte.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {Uint8Array | undefined} zeros
 * @param {Uint8Array | undefined} lit
 * @param {import('./stats').DirectionPayload | undefined} direction
 * @returns {number}
 */
function scanRadiance(radiance, zeros, lit, direction) {
	const { width, height, encoding, bytes } = radiance;
	const size = radianceTexelBytes(encoding);
	requireSize(bytes, width, height, size, 'radiance');
	const across = lit && direction ? direction.width : 0;
	const down = lit && direction ? direction.height : 0;
	const columns = new Uint32Array(lit ? width : 0);
	for (let x = 0; x < columns.length; x++) columns[x] = Math.floor(((x + 0.5) * across) / width);
	const eight = size === 3;
	let zero = 0;
	for (let y = 0, texel = 0, at = 0; y < height; y++) {
		const row = Math.floor(((y + 0.5) * down) / height) * across;
		for (let x = 0; x < width; x++, texel++, at += size) {
			const black = eight
				? (u8(bytes, at) | u8(bytes, at + 1) | u8(bytes, at + 2)) === 0
				: (u8(bytes, at) | u8(bytes, at + 2) | u8(bytes, at + 4)) === 0 &&
					((u8(bytes, at + 1) | u8(bytes, at + 3) | u8(bytes, at + 5)) & 0x7f) === 0;
			if (black) {
				zero++;
				if (zeros) zeros[texel] = 1;
			} else if (lit) lit[row + u32(columns, x)] = 1;
		}
	}
	return zero;
}

/**
 * The zero texels whose zero region touches an edge of the page, through the texels beside each
 * other across and down. `zeros` marks each zero texel with 1, and the fill marks each texel it
 * reaches with 2. The fill runs along each row's span and seeds the spans above and below it, so
 * its stack holds spans rather than texels.
 *
 * @param {Uint8Array} zeros
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
function edgeZero(zeros, width, height) {
	/** @type {number[]} */
	const stack = [];
	let count = 0;
	/**
	 * Seeds each run of unreached zero texels in the row that starts at `row`, from column `left`
	 * to column `right`.
	 *
	 * @param {number} row
	 * @param {number} left
	 * @param {number} right
	 */
	const seedRow = (row, left, right) => {
		let inRun = false;
		for (let at = row + left; at <= row + right; at++) {
			const open = zeros[at] === 1;
			if (open && !inRun) stack.push(at);
			inRun = open;
		}
	};
	/** @param {number} seed */
	const fill = (seed) => {
		if (zeros[seed] !== 1) return;
		stack.push(seed);
		while (stack.length > 0) {
			const texel = /** @type {number} */ (stack.pop());
			if (zeros[texel] !== 1) continue;
			const row = texel - (texel % width);
			let left = texel;
			let right = texel;
			while (left > row && zeros[left - 1] === 1) left--;
			while (right < row + width - 1 && zeros[right + 1] === 1) right++;
			zeros.fill(2, left, right + 1);
			count += right - left + 1;
			if (row > 0) seedRow(row - width, left - row, right - row);
			if (row < (height - 1) * width) seedRow(row + width, left - row, right - row);
		}
	};
	for (let x = 0; x < width; x++) {
		fill(x);
		fill((height - 1) * width + x);
	}
	for (let y = 0; y < height; y++) {
		fill(y * width);
		fill(y * width + width - 1);
	}
	return count;
}

/**
 * The value at `at` of an array of bytes whose length the caller has checked. Each kind of array
 * has its own reader, so each read stays specialized to its array's kind.
 *
 * @param {Uint8Array} values
 * @param {number} at
 * @returns {number}
 */
function u8(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * The value at `at` of an array of signed bytes whose length the caller has checked.
 *
 * @param {Int8Array} values
 * @param {number} at
 * @returns {number}
 */
function i8(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * The value at `at` of an array of 32-bit whole numbers whose length the caller has checked.
 *
 * @param {Uint32Array} values
 * @param {number} at
 * @returns {number}
 */
function u32(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * The value at `at` of an array of numbers whose length the caller has checked.
 *
 * @param {ArrayLike<number>} values
 * @param {number} at
 * @returns {number}
 */
function number(values, at) {
	return /** @type {number} */ (values[at]);
}

/**
 * The figures of a direction payload. `lit` marks each direction texel that lies under lit
 * radiance.
 *
 * @param {import('./stats').DirectionPayload} direction
 * @param {Uint8Array} lit
 * @returns {import('./stats').DirectionStats}
 */
function directionFigures(direction, lit) {
	const { width, height, bytes } = direction;
	const texels = width * height;
	let zero = 0;
	let zeroUnderLit = 0;
	let down = 0;
	let offUnit = 0;
	let shortest = Number.POSITIVE_INFINITY;
	let longest = 0;
	let minX = 127;
	let minY = 127;
	let minZ = 127;
	let maxX = -128;
	let maxY = -128;
	let maxZ = -128;
	let sumX = 0;
	let sumY = 0;
	let sumZ = 0;
	for (let texel = 0, at = 0; texel < texels; texel++, at += DIRECTION_BYTES) {
		const x = i8(bytes, at);
		const y = i8(bytes, at + 1);
		const z = i8(bytes, at + 2);
		if (y < 0) down++;
		if (x === 0 && y === 0 && z === 0) {
			zero++;
			if (lit[texel] === 1) zeroUnderLit++;
			continue;
		}
		const length = Math.sqrt(x * x + y * y + z * z);
		if (length < shortest) shortest = length;
		if (length > longest) longest = length;
		if (Math.abs(length - DIRECTION_UNIT) > DIRECTION_TOLERANCE) offUnit++;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
		if (z < minZ) minZ = z;
		if (z > maxZ) maxZ = z;
		sumX += x;
		sumY += y;
		sumZ += z;
	}
	const counted = texels - zero;
	/** @type {(min: number, max: number, sum: number) => import('./stats').AxisStats} */
	const axis = (min, max, sum) =>
		counted === 0 ? { min: 0, max: 0, mean: 0 } : { min, max, mean: sum / counted };
	return {
		width,
		height,
		texels,
		zero,
		zeroUnderLit,
		down,
		offUnit,
		lengthMin: counted === 0 ? 0 : shortest,
		lengthMax: longest,
		x: axis(minX, maxX, sumX),
		y: axis(minY, maxY, sumY),
		z: axis(minZ, maxZ, sumZ),
	};
}

/**
 * The memory that a light map takes as the engine's loader builds it. The GPU holds the radiance at
 * level 0 and, for a directional map, the direction at level 1, in the map's texture format: four
 * bytes per texel for `rgb8`, eight for `rgba16float`. The engine's memory holds a copy of those
 * levels until their upload ends. The page's JavaScript heap holds the downloaded payloads, a padded
 * copy of each while padding is on, the direction resampled to its level when the file holds
 * another size, and the buffer of both levels. `hostBytes` adds every copy, so a map with no unlit
 * texel, which the padding leaves as it is, takes less.
 *
 * @param {import('./stats').LightMapShape} map
 * @returns {import('./stats').LightMapMemory}
 */
export function lightMapMemory(map) {
	const { width, height, encoding } = map;
	const scale = map.scale ?? 1;
	const padding = map.padding ?? DEFAULT_PADDING;
	const texel = encoding === 'rgb8' ? 4 : 8;
	const payloadBytes = width * height * radianceTexelBytes(encoding);
	const radianceLevelBytes = width * height * texel;
	let directionLevelBytes = 0;
	let hostBytes = payloadBytes;
	if (padding > 0) hostBytes += payloadBytes;
	if (map.direction) {
		const [levelWidth, levelHeight] = directionLevelSize(width, height);
		const fileWidth = map.directionWidth ?? width;
		const fileHeight = map.directionHeight ?? height;
		const fileBytes = fileWidth * fileHeight * DIRECTION_BYTES;
		directionLevelBytes = levelWidth * levelHeight * texel;
		hostBytes += fileBytes;
		if (padding > 0) hostBytes += fileBytes;
		if (fileWidth !== levelWidth || fileHeight !== levelHeight)
			hostBytes += levelWidth * levelHeight * DIRECTION_BYTES;
	}
	if (map.direction && (width > 1 || height > 1)) {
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
 * The linear value of each sRGB byte, made at the first sample of an `rgb8` payload.
 *
 * @type {Float64Array | undefined}
 */
let srgbLinear;

/** @returns {Float64Array} */
function srgbTable() {
	if (srgbLinear) return srgbLinear;
	srgbLinear = new Float64Array(256);
	for (let byte = 0; byte < 256; byte++) {
		const c = byte / 255;
		srgbLinear[byte] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}
	return srgbLinear;
}

/**
 * The float that a half float's bits give.
 *
 * @param {number} bits
 * @returns {number}
 */
function halfValue(bits) {
	const sign = (bits & 0x8000) === 0 ? 1 : -1;
	const exponent = (bits >> 10) & 0x1f;
	const mantissa = bits & 0x3ff;
	if (exponent === 0) return sign * mantissa * 2 ** -24;
	if (exponent === 31) return mantissa === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
	return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

/**
 * The linear light of one channel of a radiance texel, times the payload's scale.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {number} texel
 * @param {number} channel
 * @returns {number}
 */
function radianceValue(radiance, texel, channel) {
	const { bytes, encoding } = radiance;
	const scale = radiance.scale ?? 1;
	if (encoding === 'rgb8') return number(srgbTable(), u8(bytes, texel * 3 + channel)) * scale;
	const at = texel * 8 + channel * 2;
	return halfValue(u8(bytes, at) | (u8(bytes, at + 1) << 8)) * scale;
}

/**
 * The four texels around a texture coordinate and their weights, as a bilinear filter that clamps
 * at the edges reads them, for a grid of `width` x `height` texels.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} u
 * @param {number} v
 * @returns {[number, number, number, number, number, number]} the texels at the top left, top
 *   right, bottom left and bottom right, and the weights across and down
 */
function texelsAround(width, height, u, v) {
	const across = clamp(u * width - 0.5, 0, width - 1);
	const down = clamp(v * height - 0.5, 0, height - 1);
	const left = Math.floor(across);
	const top = Math.floor(down);
	const right = Math.min(left + 1, width - 1);
	const bottom = Math.min(top + 1, height - 1);
	return [
		top * width + left,
		top * width + right,
		bottom * width + left,
		bottom * width + right,
		across - left,
		down - top,
	];
}

/**
 * Samples a radiance payload at a texture coordinate as the GPU's bilinear filter does with the
 * engine's light-map sampler, which clamps at the edges: an `rgb8` texel turns into linear light
 * before the filter blends it. Writes the red, green and blue linear light, times the payload's
 * scale, into `out` and returns it. A coordinate outside 0 to 1 reads the edge texel.
 *
 * @template {import('./stats').Vec3Out} T
 * @param {T} out
 * @param {import('./stats').RadiancePayload} radiance
 * @param {number} u
 * @param {number} v
 * @returns {T}
 */
export function sampleRadiance(out, radiance, u, v) {
	const { width, height } = radiance;
	requireSize(radiance.bytes, width, height, radianceTexelBytes(radiance.encoding), 'radiance');
	const [topLeft, topRight, bottomLeft, bottomRight, across, down] = texelsAround(
		width,
		height,
		u,
		v,
	);
	for (let c = 0; c < 3; c++) {
		const upper =
			radianceValue(radiance, topLeft, c) * (1 - across) +
			radianceValue(radiance, topRight, c) * across;
		const lower =
			radianceValue(radiance, bottomLeft, c) * (1 - across) +
			radianceValue(radiance, bottomRight, c) * across;
		out[c] = upper * (1 - down) + lower * down;
	}
	return out;
}

/**
 * Samples a direction payload at a texture coordinate with a bilinear filter that clamps at the
 * edges. Writes the blended direction, as a share of a unit vector on each axis, into `out` and
 * returns it. The blend of two directions is shorter than either, and the blend of opposing ones
 * can reach zero, as the GPU's filter gives it; `directionWeight` reads such a vector as the shader
 * does.
 *
 * @template {import('./stats').Vec3Out} T
 * @param {T} out
 * @param {import('./stats').DirectionPayload} direction
 * @param {number} u
 * @param {number} v
 * @returns {T}
 */
export function sampleDirection(out, direction, u, v) {
	const { width, height, bytes } = direction;
	requireSize(bytes, width, height, DIRECTION_BYTES, 'direction');
	const [topLeft, topRight, bottomLeft, bottomRight, across, down] = texelsAround(
		width,
		height,
		u,
		v,
	);
	for (let c = 0; c < 3; c++) {
		const upper = i8(bytes, topLeft * 3 + c) * (1 - across) + i8(bytes, topRight * 3 + c) * across;
		const lower =
			i8(bytes, bottomLeft * 3 + c) * (1 - across) + i8(bytes, bottomRight * 3 + c) * across;
		out[c] = (upper * (1 - down) + lower * down) / DIRECTION_UNIT;
	}
	return out;
}

/**
 * The weight that the lit shader gives a directional light map at one pixel, and the direction it
 * weights by, written into `out`. `stored` is the sampled direction as a share of a unit vector on
 * each axis, `normal` the mesh's interpolated normal, and `shading` the normal after a normal map,
 * or the same normal without one. Both normals are unit vectors.
 *
 * A direction below the surface is mirrored into its hemisphere. A stored vector shorter than
 * `SHORT_DIRECTION` then leans toward the mesh's normal by the length it lacks, so a zero texel
 * becomes the normal and no vector reaches zero length. The weight is the ratio of the shading
 * normal's half-Lambert term to the mesh normal's: 1 without a normal map, between 0 and 2 with
 * one, and the value of a unit direction in the surface's hemisphere as it always was.
 *
 * @param {import('./stats').Vec3Out} out
 * @param {ArrayLike<number>} stored
 * @param {ArrayLike<number>} normal
 * @param {ArrayLike<number>} shading
 * @returns {number}
 */
export function directionWeight(out, stored, normal, shading) {
	const sx = number(stored, 0);
	const sy = number(stored, 1);
	const sz = number(stored, 2);
	const nx = number(normal, 0);
	const ny = number(normal, 1);
	const nz = number(normal, 2);
	const below = 2 * Math.min(nx * sx + ny * sy + nz * sz, 0);
	const lean = Math.max(SHORT_DIRECTION - Math.hypot(sx, sy, sz), 0);
	const x = sx - below * nx + nx * lean;
	const y = sy - below * ny + ny * lean;
	const z = sz - below * nz + nz * lean;
	const length = Math.hypot(x, y, z);
	out[0] = x / length;
	out[1] = y / length;
	out[2] = z / length;
	const toward = number(shading, 0) * x + number(shading, 1) * y + number(shading, 2) * z;
	const baked = nx * x + ny * y + nz * z;
	return (1 + toward / length) / (1 + baked / length);
}

/**
 * How the radiance of two maps of the same size differs, texel by texel, in linear light times each
 * map's scale. A texel changes when one of its channels moves by more than `threshold`. Its signed
 * change is the mean of its three channels' changes from `before` to `after`, so a negative
 * `meanChange` names a darker map.
 *
 * @param {import('./stats').RadiancePayload} before
 * @param {import('./stats').RadiancePayload} after
 * @param {number} threshold
 * @returns {import('./stats').RadianceDiff}
 */
export function radianceDiff(before, after, threshold) {
	requireSameSize(before, after, 'radiance');
	requireSize(
		before.bytes,
		before.width,
		before.height,
		radianceTexelBytes(before.encoding),
		'radiance',
	);
	requireSize(
		after.bytes,
		after.width,
		after.height,
		radianceTexelBytes(after.encoding),
		'radiance',
	);
	const texels = before.width * before.height;
	let changed = 0;
	let total = 0;
	for (let texel = 0; texel < texels; texel++) {
		let largest = 0;
		let sum = 0;
		for (let c = 0; c < 3; c++) {
			const change = radianceValue(after, texel, c) - radianceValue(before, texel, c);
			sum += change;
			if (Math.abs(change) > largest) largest = Math.abs(change);
		}
		if (largest > threshold) {
			changed++;
			total += sum / 3;
		}
	}
	return {
		texels,
		changed,
		changedShare: changed / texels,
		meanChange: changed === 0 ? 0 : total / changed,
	};
}

/**
 * How the direction of two maps of the same size differs, texel by texel. A texel changes when the
 * angle between its two directions passes `thresholdDegrees`, or when it has zero length in one map
 * and not in the other; `zeroChanged` counts the second kind, which `maxAngle` leaves out.
 *
 * @param {import('./stats').DirectionPayload} before
 * @param {import('./stats').DirectionPayload} after
 * @param {number} thresholdDegrees
 * @returns {import('./stats').DirectionDiff}
 */
export function directionDiff(before, after, thresholdDegrees) {
	requireSameSize(before, after, 'direction');
	requireSize(before.bytes, before.width, before.height, DIRECTION_BYTES, 'direction');
	requireSize(after.bytes, after.width, after.height, DIRECTION_BYTES, 'direction');
	const texels = before.width * before.height;
	const a = before.bytes;
	const b = after.bytes;
	let changed = 0;
	let zeroChanged = 0;
	let maxAngle = 0;
	for (let at = 0; at < texels * DIRECTION_BYTES; at += DIRECTION_BYTES) {
		const ax = i8(a, at);
		const ay = i8(a, at + 1);
		const az = i8(a, at + 2);
		const bx = i8(b, at);
		const by = i8(b, at + 1);
		const bz = i8(b, at + 2);
		const lengthA = Math.hypot(ax, ay, az);
		const lengthB = Math.hypot(bx, by, bz);
		if (lengthA === 0 || lengthB === 0) {
			if (lengthA !== lengthB) {
				changed++;
				zeroChanged++;
			}
			continue;
		}
		const cosine = (ax * bx + ay * by + az * bz) / (lengthA * lengthB);
		const angle = (Math.acos(clamp(cosine, -1, 1)) * 180) / Math.PI;
		if (angle > maxAngle) maxAngle = angle;
		if (angle > thresholdDegrees) changed++;
	}
	return {
		texels,
		changed,
		changedShare: changed / texels,
		zeroChanged,
		maxAngle,
	};
}

/**
 * Throws when two payloads differ in size.
 *
 * @param {{ width: number, height: number }} a
 * @param {{ width: number, height: number }} b
 * @param {string} name
 */
function requireSameSize(a, b, name) {
	if (a.width !== b.width || a.height !== b.height)
		throw new Error(
			`the two ${name} payloads are ${a.width} x ${a.height} and ${b.width} x ${b.height} texels, and a comparison needs one size`,
		);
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
function requireSize(bytes, width, height, size, name) {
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

/**
 * `value` kept between `least` and `most`.
 *
 * @param {number} value
 * @param {number} least
 * @param {number} most
 * @returns {number}
 */
function clamp(value, least, most) {
	return value < least ? least : value > most ? most : value;
}
