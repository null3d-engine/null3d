// The light-map figures that the engine and the asset tool share: the zero texels of a radiance
// payload, the lengths and axes of a direction payload and its zero texels under lit radiance, the
// change between two maps, a bilinear sample of a payload at a texture coordinate, and the weight
// that the lit shader gives a directional map. The engine's light-map loader raises its warnings
// from these figures, and the asset tool prints them, so the numbers that a page warns about and the
// numbers that the tool prints come from one code. The parts that every load needs, such as the
// memory that a load takes and the test of a dark texel, sit in payload.js, and this module gives
// them too, so a tool imports one module.
//
// A radiance payload is `rgb8`, three sRGB bytes per texel, or `rgba16float`, four little-endian
// half floats per texel. A direction payload is three signed bytes per texel: each axis of the unit
// direction from the surface toward the light, times 127. Row 0 is the row that a mesh samples where
// its v = 0, in both payloads.
//
// The module imports only the modules of its own folder and runs no code at its load, so Node runs it
// as it stands in the asset tool, and a bundle that does not call it drops it. A size that does not match its
// payload throws a plain `Error` that names it, so a reader of a user's file refuses it rather than
// failing.

import { halfToFloat } from './half-float.js';
import {
	clamp,
	DIRECTION_BYTES,
	directionSrgbTable,
	halfWord,
	signedByte as i8,
	lightMapMemory,
	markZeroRadiance,
	number,
	radianceTexelBytes,
	requireSize,
	runsInRow,
	srgbLinearTable,
	u8,
} from './payload.js';

export {
	BAKED_LIGHT_FORMAT,
	DEFAULT_LIGHT_MAP_PADDING,
	directionLevelSize,
	directionSrgbBytes,
	lightMapMemory,
	lightMapShape,
	markZeroRadiance,
	payloadAddress,
	radianceTexelBytes,
	readLightMap,
	readLightMapPayloads,
	requirePayloadSize,
} from './payload.js';

/** The length of a unit direction in a direction payload's steps. */
export const DIRECTION_UNIT = 127;

/** How far a direction's length may lie from a unit vector, in steps, and still count as one. */
export const DIRECTION_TOLERANCE = 2;

/**
 * The length below which a stored direction leans toward the mesh's normal in the lit shader, as a
 * share of a unit vector. A zero texel, or opposing texels that a filter blends, gives such a vector.
 */
export const SHORT_DIRECTION = 0.25;

/**
 * The default near-black line, in linear light at scale 1: the midpoint between the module's own
 * sRGB decodes of bytes 7 and 8. An `rgb8` texel at byte 7 lies below it and one at byte 8 above it,
 * and so does the half float nearest to either decode, so the same line serves both encodings. The
 * filter's blend of the two decodes at half weight gives this value from either side.
 */
export const NEAR_BLACK_RADIANCE =
	(number(srgbLinearTable(), 7) + number(srgbLinearTable(), 8)) / 2;

/**
 * The light of an sRGB byte 8 texel at scale 1, in linear light: the dimmest step that clears the
 * default near-black line, which the encoder writes so that no covered texel is unlit. At a dim
 * exposure this step and everything below it can still draw black, so a report counts them apart.
 */
export const BYTE8_RADIANCE = number(srgbLinearTable(), 8);

/**
 * True when a decoded radiance is near-black: its largest channel, in linear light after the map's
 * scale, is below `minRadiance`. The compare is strict, so a value on the line is not black, and at
 * a line of 0 nothing is. Every near-black count of the module and of its callers asks this.
 *
 * @param {number} red
 * @param {number} green
 * @param {number} blue
 * @param {number} [minRadiance]
 * @returns {boolean}
 */
export function nearBlack(red, green, blue, minRadiance = NEAR_BLACK_RADIANCE) {
	return Math.max(red, green, blue) < minRadiance;
}

/** The bits of a half float's word that are set in every value that is not finite. */
const HALF_EXPONENT = 0x7c00;

/**
 * The near-black texels of a radiance payload, as `nearBlack` judges each texel's decoded light
 * times the payload's scale, and its texels with a channel that is not finite. Only a half-float
 * payload can hold such a value, and the figure counts the texels that do.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {number} minRadiance
 * @returns {{ nearBlack: number, nonFinite: number, dimmest: number }}
 */
function radianceCounts(radiance, minRadiance) {
	if (!(minRadiance >= 0 && minRadiance < Number.POSITIVE_INFINITY))
		throw new Error(`the near-black line must be a finite number of 0 or more, not ${minRadiance}`);
	const { bytes, encoding } = radiance;
	const texels = radiance.width * radiance.height;
	const scale = radiance.scale ?? 1;
	// A texel is black when each of its three channels is below the line, so a table of each byte's
	// or half word's verdict counts it.
	const black = blackTable(encoding, scale, minRadiance);
	// A texel is at the floor when its largest channel, decoded at scale 1, is at or below the light
	// of sRGB byte 8. The scale multiplies both values, so the count is of the stored step.
	const floor = floorTable(encoding, scale);
	let nearBlack = 0;
	let nonFinite = 0;
	let dimmest = 0;
	if (encoding === 'rgb8') {
		for (let texel = 0; texel < texels; texel++) {
			const at = texel * 3;
			const red = u8(bytes, at);
			const green = u8(bytes, at + 1);
			const blue = u8(bytes, at + 2);
			nearBlack += u8(black, red) & u8(black, green) & u8(black, blue);
			dimmest += u8(floor, red) & u8(floor, green) & u8(floor, blue);
		}
		return { nearBlack, nonFinite, dimmest };
	}
	for (let texel = 0; texel < texels; texel++) {
		const at = texel * 8;
		const red = halfWord(bytes, at);
		const green = halfWord(bytes, at + 2);
		const blue = halfWord(bytes, at + 4);
		nearBlack += u8(black, red) & u8(black, green) & u8(black, blue);
		dimmest += u8(floor, red) & u8(floor, green) & u8(floor, blue);
		if (
			(red & HALF_EXPONENT) === HALF_EXPONENT ||
			(green & HALF_EXPONENT) === HALF_EXPONENT ||
			(blue & HALF_EXPONENT) === HALF_EXPONENT
		)
			nonFinite++;
	}
	return { nearBlack, nonFinite, dimmest };
}

/**
 * The last table of channel verdicts that `blackTable` made for each encoding, with the scale and
 * the line that it judged, so the counts of one map's file and level, and the loads that follow at
 * the same scale and line, share it.
 *
 * @type {Map<string, { scale: number, minRadiance: number, black: Uint8Array }>}
 */
const blackTables = new Map();

/**
 * For each code of a channel of `encoding`, an sRGB byte or a half word, 1 when `nearBlack` judges
 * its decoded light times `scale` below `minRadiance`, and 0 otherwise.
 *
 * @param {import('./stats').LightMapEncoding} encoding
 * @param {number} scale
 * @param {number} minRadiance
 * @returns {Uint8Array}
 */
function blackTable(encoding, scale, minRadiance) {
	const made = blackTables.get(encoding);
	if (made && made.scale === scale && made.minRadiance === minRadiance) return made.black;
	const black = thresholdTable(encoding, scale, (value) =>
		nearBlack(value, value, value, minRadiance),
	);
	blackTables.set(encoding, { scale, minRadiance, black });
	return black;
}

/**
 * For each code of a channel of `encoding`, an sRGB byte or a half word, 1 when `judge` takes its
 * decoded light times `scale`, and 0 otherwise. Each threshold of a channel's code builds its table
 * here, so they decode a code the same way.
 *
 * @param {import('./stats').LightMapEncoding} encoding
 * @param {number} scale
 * @param {(value: number) => boolean} judge
 * @returns {Uint8Array}
 */
function thresholdTable(encoding, scale, judge) {
	const bytes = encoding === 'rgb8';
	const table = new Uint8Array(bytes ? 256 : 65536);
	for (let code = 0; code < table.length; code++) {
		const value = (bytes ? number(srgbLinearTable(), code) : halfToFloat(code)) * scale;
		table[code] = judge(value) ? 1 : 0;
	}
	return table;
}

/**
 * The last table of channel verdicts that `floorTable` made for each encoding, with the scale that
 * it judged, so the counts of one map's file and level share it.
 *
 * @type {Map<string, { scale: number, floor: Uint8Array }>}
 */
const floorTables = new Map();

/**
 * For each code of a channel of `encoding`, an sRGB byte or a half word, 1 when its decoded light
 * times `scale` is at or below the light of sRGB byte 8 times `scale`, and 0 otherwise. The scale
 * cancels, so the table judges the stored code.
 *
 * @param {import('./stats').LightMapEncoding} encoding
 * @param {number} scale
 * @returns {Uint8Array}
 */
function floorTable(encoding, scale) {
	const made = floorTables.get(encoding);
	if (made && made.scale === scale) return made.floor;
	const limit = BYTE8_RADIANCE * scale;
	const floor = thresholdTable(encoding, scale, (value) => value <= limit);
	floorTables.set(encoding, { scale, floor });
	return floor;
}

/**
 * The zero texels of a radiance payload, as `markZeroRadiance` finds them. A zero texel is enclosed
 * when its zero region, joined through the texels beside it across and down, touches no edge of the
 * page: lit texels surround it, so it is a hole in a chart rather than gutter. A diagonal step does
 * not join two zero texels, as a chart's rim drawn with diagonal steps seals the space inside it.
 * These are the figures that W1440 reads, without the near-black count.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @returns {import('./stats').RadianceZeros}
 */
export function radianceZeros(radiance) {
	const { width, height } = radiance;
	const zeros = new Uint8Array(width * height);
	return zeroFigures(width, height, zeros, markZeroRadiance(radiance, zeros));
}

/**
 * The zero texels of a radiance payload, as `radianceZeros` gives them, and its near-black texels:
 * those that `nearBlack` judges below `minRadiance`.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {number} [minRadiance]
 * @returns {import('./stats').RadianceStats}
 */
export function radianceStats(radiance, minRadiance = NEAR_BLACK_RADIANCE) {
	return lightMapStats(radiance, undefined, undefined, minRadiance).radiance;
}

/**
 * The figures of a direction payload. A direction texel lies under lit radiance when any part of a
 * texel of `litRadiance` that is not zero overlaps it, so the two payloads may have any sizes.
 * Without `litRadiance`, no texel lies under light. The length and axis figures leave the
 * zero-length texels out: an unlit texel of a bake is zero, and its own count gives it.
 *
 * @param {import('./stats').DirectionPayload} direction
 * @param {import('./stats').RadiancePayload} [litRadiance]
 * @returns {import('./stats').DirectionStats}
 */
export function directionStats(direction, litRadiance) {
	if (!litRadiance) return directionUnder(direction);
	return directionUnder(direction, zeroMask(litRadiance), litRadiance);
}

/**
 * The figures of a radiance payload, as `radianceStats` gives them, and of a direction payload,
 * as `directionStats` gives them, with lit texels from `litRadiance` when given and from
 * `radiance` otherwise.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {import('./stats').DirectionPayload} [direction]
 * @param {import('./stats').RadiancePayload} [litRadiance]
 * @param {number} [minRadiance] The near-black line.
 * @returns {import('./stats').LightMapStats}
 */
export function lightMapStats(radiance, direction, litRadiance, minRadiance = NEAR_BLACK_RADIANCE) {
	const zeros = new Uint8Array(radiance.width * radiance.height);
	const zero = markZeroRadiance(radiance, zeros);
	if (!litRadiance) return measure(radiance, zeros, zero, direction, zeros, radiance, minRadiance);
	return measure(radiance, zeros, zero, direction, zeroMask(litRadiance), litRadiance, minRadiance);
}

/**
 * The report of a light map's load: the figures of its files, those of what the load made of them,
 * and the memory that a load of `shape` takes as it measures its payloads. Without `loaded`, the
 * load kept the files' own bytes. The loaded direction lies under lit radiance where the file's
 * radiance is lit, since the padding's ring is not the bake's light, so the file's mask of zero
 * texels serves both figures.
 *
 * @param {import('./stats').LightMapShape} shape
 * @param {import('./stats').LightMapPayloads} file
 * @param {import('./stats').LightMapPayloads} [loaded]
 * @param {number} [minRadiance] The near-black line.
 * @returns {import('./stats').LightMapReport}
 */
export function lightMapReport(shape, file, loaded, minRadiance = NEAR_BLACK_RADIANCE) {
	const { radiance } = file;
	const zeros = new Uint8Array(radiance.width * radiance.height);
	const zero = markZeroRadiance(radiance, zeros);
	const files = measure(radiance, zeros, zero, file.direction, zeros, radiance, minRadiance);
	let made = files;
	if (loaded) {
		const loadedZeros = new Uint8Array(loaded.radiance.width * loaded.radiance.height);
		const loadedZero = markZeroRadiance(loaded.radiance, loadedZeros);
		made = measure(
			loaded.radiance,
			loadedZeros,
			loadedZero,
			loaded.direction,
			zeros,
			radiance,
			minRadiance,
		);
	}
	return { file: files, loaded: made, memory: lightMapMemory({ ...shape, measures: true }) };
}

/**
 * The warnings that a light map's figures raise, by the rules of the engine's loader: W1440 when
 * lit texels enclose zero radiance texels in the loaded radiance; W1441 when the direction file
 * holds only zero-length texels, or else when the loaded direction level has a zero-length texel
 * where the file's radiance is lit; and W1442 when a texel of the direction file is not a unit
 * vector. A warning whose figures are not given is not judged. Each finding gives its texels and
 * the texels of the payload that it counts them in.
 *
 * @param {import('./stats').LightMapFindingFigures} figures
 * @returns {import('./stats').LightMapFinding[]}
 */
export function lightMapFindings({ loadedRadiance, fileDirection, loadedDirection }) {
	/** @type {import('./stats').LightMapFinding[]} */
	const found = [];
	if (loadedRadiance && loadedRadiance.enclosed > 0)
		found.push({ code: 'W1440', texels: loadedRadiance.enclosed, of: loadedRadiance.texels });
	if (fileDirection && loadedDirection) {
		if (fileDirection.zero === fileDirection.texels)
			found.push({
				code: 'W1441',
				texels: fileDirection.zero,
				of: fileDirection.texels,
				all: true,
			});
		else if (loadedDirection.zeroUnderLit > 0)
			found.push({
				code: 'W1441',
				texels: loadedDirection.zeroUnderLit,
				of: loadedDirection.texels,
				all: false,
			});
	}
	if (fileDirection && fileDirection.offUnit > 0)
		found.push({ code: 'W1442', texels: fileDirection.offUnit, of: fileDirection.texels });
	return found;
}

/**
 * The figures of a radiance payload whose zero texels `zeros` marks, `zero` of them, and of a
 * direction payload judged by the lit texels of `litRadiance`, which `litZeros` marks. No count
 * writes to a mask, so one mask serves as both.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @param {Uint8Array} zeros
 * @param {number} zero
 * @param {import('./stats').DirectionPayload | undefined} direction
 * @param {Uint8Array} litZeros
 * @param {{ width: number, height: number }} litRadiance
 * @param {number} minRadiance The near-black line.
 * @returns {import('./stats').LightMapStats}
 */
function measure(radiance, zeros, zero, direction, litZeros, litRadiance, minRadiance) {
	const { width, height } = radiance;
	const figures = direction && directionUnder(direction, litZeros, litRadiance);
	const { nearBlack, nonFinite, dimmest } = radianceCounts(radiance, minRadiance);
	return {
		radiance: {
			...zeroFigures(width, height, zeros, zero),
			minRadiance,
			nearBlack,
			nearBlackShare: nearBlack / (width * height),
			dimmest,
			dimmestShare: dimmest / (width * height),
			nonFinite,
		},
		direction: figures,
	};
}

/**
 * The zero figures of a radiance payload of `width` x `height` texels whose zero texels `zeros`
 * marks, `zero` of them.
 *
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} zeros
 * @param {number} zero
 * @returns {import('./stats').RadianceZeros}
 */
function zeroFigures(width, height, zeros, zero) {
	return {
		width,
		height,
		texels: width * height,
		zero,
		zeroShare: zero / (width * height),
		enclosed: zero === 0 ? 0 : enclosedZero(zeros, width, height),
	};
}

/**
 * The figures of a direction payload whose texels under lit radiance come from `litZeros`, the
 * zero texels of `litRadiance`; without them, no texel lies under light.
 *
 * @param {import('./stats').DirectionPayload} direction
 * @param {Uint8Array} [litZeros]
 * @param {{ width: number, height: number }} [litRadiance]
 * @returns {import('./stats').DirectionStats}
 */
function directionUnder(direction, litZeros, litRadiance) {
	requireSize(direction.bytes, direction.width, direction.height, DIRECTION_BYTES, 'direction');
	if (!litZeros || !litRadiance) return directionFigures(direction);
	const lit = new Uint8Array(direction.width * direction.height);
	markLit(litZeros, litRadiance, direction, lit);
	return directionFigures(direction, lit);
}

/**
 * A mask of a radiance payload's zero texels.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @returns {Uint8Array}
 */
function zeroMask(radiance) {
	const zeros = new Uint8Array(radiance.width * radiance.height);
	markZeroRadiance(radiance, zeros);
	return zeros;
}

/**
 * Marks in `lit` each texel of a grid, such as a direction level's, that any part of a lit radiance
 * texel overlaps: one that `zeros` does not mark. Both grids span the same page, so on each side a
 * texel of the grid covers every radiance texel that reaches inside its span. At the radiance's
 * own size, each texel covers itself alone.
 *
 * @param {Uint8Array} zeros
 * @param {{ width: number, height: number }} radiance
 * @param {{ width: number, height: number }} grid
 * @param {Uint8Array} lit
 */
function markLit(zeros, radiance, grid, lit) {
	const { width, height } = radiance;
	const columns = grid.width;
	const rows = grid.height;
	// An edge between two texels of the grid ends the radiance texels of the one before it at the
	// first radiance texel past the edge, and starts those of the next at the texel that holds it.
	for (let y = 0, top = 0; y < rows; y++) {
		const down = ((y + 1) * height) / rows;
		const bottom = Math.ceil(down);
		for (let x = 0, left = 0; x < columns; x++) {
			const across = ((x + 1) * width) / columns;
			lit[y * columns + x] = anyLit(zeros, width, left, Math.ceil(across), top, bottom);
			left = Math.floor(across);
		}
		top = Math.floor(down);
	}
}

/**
 * 1 when a texel in the columns from `left` to before `right` and the rows from `top` to before
 * `bottom` of a mask `width` texels wide is lit, one that the mask does not mark; else 0.
 *
 * @param {Uint8Array} zeros
 * @param {number} width
 * @param {number} left
 * @param {number} right
 * @param {number} top
 * @param {number} bottom
 * @returns {0 | 1}
 */
function anyLit(zeros, width, left, right, top, bottom) {
	for (let y = top; y < bottom; y++)
		for (let x = left; x < right; x++) if (zeros[y * width + x] === 0) return 1;
	return 0;
}

/**
 * The enclosed zero regions of a radiance payload: the holes that W1440 counts, as
 * `RadianceStats.enclosed` gives their texels. Each region lists its texels and the columns and
 * rows that it spans, and `labels` gives each texel's region, or -1 for a texel in none. The
 * regions come in the order in which the walk down the rows closes them.
 *
 * @param {import('./stats').RadiancePayload} radiance
 * @returns {import('./stats').ZeroRegions}
 */
export function zeroRegions(radiance) {
	const { width, height } = radiance;
	const zeros = new Uint8Array(width * height);
	markZeroRadiance(radiance, zeros);
	const list = regionList(width, height);
	const enclosed = enclosedZero(zeros, width, height, list);
	return { enclosed, regions: list.regions, labels: list.finish() };
}

/**
 * What the walk of the enclosed zero texels tells a listener as it goes, so that the listener can
 * list the regions without a second walk. Nodes are the walk's: the open regions of the row
 * before, then the runs of the row at hand.
 *
 * @typedef {object} RegionListener
 * @property {(y: number, regions: number, count: number, start: Uint32Array, end: Uint32Array) => void} row
 *   Row `y` begins: nodes below `regions` are the open regions, in the order that `carry` gave
 *   them, and node `regions + k` is the run from column `start[k]` to `end[k]`.
 * @property {(into: number, from: number) => void} join Node `from` joins node `into`.
 * @property {(top: number, next: number) => void} carry The region whose root is `top` stays open
 *   as region `next` of the next row.
 * @property {(top: number, from: number, to: number) => void} run The texels from index `from` to
 *   before `to` belong to the region whose root is `top`.
 * @property {(top: number, texels: number, bottom: number) => void} close The region whose root is
 *   `top` closes enclosed, with `texels` texels and its last texels in row `bottom`.
 */

/**
 * A listener of the walk that lists each enclosed region and labels its texels. Each region carries
 * a number of its own across the rows, and two regions that a run joins keep the smaller. The
 * texels take the number of their row's region, and `finish`, once the walk ends, gives each the
 * place of the region that its number joined into. Its memory grows with the page's regions and
 * texels.
 *
 * @param {number} width
 * @param {number} height
 * @returns {RegionListener & { regions: import('./stats').ZeroRegion[], finish: () => Int32Array }}
 */
function regionList(width, height) {
	const most = runsInRow(width);
	// The region number, the first and last column and the first row of each node, and of each
	// region that the next row continues.
	const ids = new Int32Array(most * 2);
	const lefts = new Uint32Array(most * 2);
	const rights = new Uint32Array(most * 2);
	const tops = new Uint32Array(most * 2);
	const nextIds = new Int32Array(most);
	const nextLefts = new Uint32Array(most);
	const nextRights = new Uint32Array(most);
	const nextTops = new Uint32Array(most);
	/**
	 * For each region number, the number that it joined into, or itself.
	 *
	 * @type {number[]}
	 */
	const joined = [];
	/**
	 * For each region number that closed enclosed, its place in the list.
	 *
	 * @type {number[]}
	 */
	const place = [];
	/** @type {import('./stats').ZeroRegion[]} */
	const regions = [];
	const labels = new Int32Array(width * height).fill(-1);
	/** @param {number} at */
	const find = (at) => {
		let n = at;
		while (joined[n] !== n) {
			const up = /** @type {number} */ (joined[/** @type {number} */ (joined[n])]);
			joined[n] = up;
			n = up;
		}
		return n;
	};
	return {
		regions,
		finish() {
			for (let texel = 0; texel < labels.length; texel++) {
				const at = number(labels, texel);
				if (at >= 0) labels[texel] = place[find(at)] ?? -1;
			}
			return labels;
		},
		row(y, open, count, start, end) {
			for (let node = 0; node < open; node++) {
				ids[node] = number(nextIds, node);
				lefts[node] = u32(nextLefts, node);
				rights[node] = u32(nextRights, node);
				tops[node] = u32(nextTops, node);
			}
			for (let k = 0; k < count; k++) {
				const node = open + k;
				ids[node] = -1;
				lefts[node] = u32(start, k);
				rights[node] = u32(end, k);
				tops[node] = y;
			}
		},
		join(into, from) {
			lefts[into] = Math.min(u32(lefts, into), u32(lefts, from));
			rights[into] = Math.max(u32(rights, into), u32(rights, from));
			tops[into] = Math.min(u32(tops, into), u32(tops, from));
			const a = number(ids, into);
			const b = number(ids, from);
			if (b < 0) return;
			if (a < 0) {
				ids[into] = b;
				return;
			}
			const ra = find(a);
			const rb = find(b);
			const kept = Math.min(ra, rb);
			joined[Math.max(ra, rb)] = kept;
			ids[into] = kept;
		},
		carry(top, next) {
			if (number(ids, top) < 0) {
				ids[top] = joined.length;
				joined.push(joined.length);
			}
			nextIds[next] = number(ids, top);
			nextLefts[next] = u32(lefts, top);
			nextRights[next] = u32(rights, top);
			nextTops[next] = u32(tops, top);
		},
		run(top, from, to) {
			labels.fill(number(ids, top), from, to);
		},
		close(top, texels, bottom) {
			place[find(number(ids, top))] = regions.length;
			regions.push({
				texels,
				left: u32(lefts, top),
				top: u32(tops, top),
				right: u32(rights, top),
				bottom,
			});
		},
	};
}

/**
 * The zero texels whose zero region touches no edge of the page, joined through the texels beside
 * each other across and down: holes that lit texels enclose. `zeros` marks each zero texel with 1.
 * The walk reads the rows in order and keeps the runs of zero texels of two rows, with the region
 * that each run belongs to, so its memory grows with the page's width alone. A run joins each run
 * of the row before that shares a column with it. A region that no run of the next row joins is
 * closed, and counts when none of its runs touched an edge; every region left at the last row
 * touches the bottom edge. A `listener` hears each step, to list the regions that the count sums.
 *
 * @param {Uint8Array} zeros
 * @param {number} width
 * @param {number} height
 * @param {RegionListener} [listener]
 * @returns {number}
 */
function enclosedZero(zeros, width, height, listener) {
	const most = runsInRow(width);
	let lastStart = new Uint32Array(most);
	let lastEnd = new Uint32Array(most);
	let lastRegion = new Uint32Array(most);
	let start = new Uint32Array(most);
	let end = new Uint32Array(most);
	let region = new Uint32Array(most);
	// The open regions come first, then a node for each run of the row at hand.
	const parent = new Uint32Array(most * 2);
	const size = new Float64Array(most * 2);
	const edge = new Uint8Array(most * 2);
	const label = new Int32Array(most * 2);
	const nextSize = new Float64Array(most);
	const nextEdge = new Uint8Array(most);
	/** @param {number} node */
	const root = (node) => {
		let at = node;
		while (u32(parent, at) !== at) {
			const up = u32(parent, u32(parent, at));
			parent[at] = up;
			at = up;
		}
		return at;
	};
	let lastCount = 0;
	let regions = 0;
	let enclosed = 0;
	for (let y = 0; y < height; y++) {
		const row = y * width;
		let count = 0;
		for (let x = 0; x < width; x++) {
			if (zeros[row + x] !== 1) continue;
			start[count] = x;
			while (x + 1 < width && zeros[row + x + 1] === 1) x++;
			end[count] = x;
			count++;
		}
		const nodes = regions + count;
		for (let node = 0; node < regions; node++) parent[node] = node;
		for (let k = 0; k < count; k++) {
			const node = regions + k;
			const first = u32(start, k);
			const last = u32(end, k);
			parent[node] = node;
			size[node] = last - first + 1;
			edge[node] = y === 0 || y === height - 1 || first === 0 || last === width - 1 ? 1 : 0;
		}
		listener?.row(y, regions, count, start, end);
		for (let a = 0, b = 0; a < lastCount && b < count; ) {
			if (u32(lastEnd, a) < u32(start, b)) a++;
			else if (u32(end, b) < u32(lastStart, a)) b++;
			else {
				const into = root(u32(lastRegion, a));
				const from = root(regions + b);
				if (into !== from) {
					parent[from] = into;
					size[into] = number(size, into) + number(size, from);
					edge[into] = u8(edge, into) | u8(edge, from);
					listener?.join(into, from);
				}
				if (u32(lastEnd, a) < u32(end, b)) a++;
				else b++;
			}
		}
		label.fill(-1, 0, nodes);
		let next = 0;
		for (let k = 0; k < count; k++) {
			const top = root(regions + k);
			if (number(label, top) < 0) {
				nextSize[next] = number(size, top);
				nextEdge[next] = u8(edge, top);
				listener?.carry(top, next);
				label[top] = next++;
			}
			region[k] = number(label, top);
			listener?.run(top, row + u32(start, k), row + u32(end, k) + 1);
		}
		for (let node = 0; node < regions; node++) {
			const top = root(node);
			if (number(label, top) !== -1) continue;
			label[top] = -2;
			if (u8(edge, top) !== 0) continue;
			enclosed += number(size, top);
			listener?.close(top, number(size, top), y - 1);
		}
		for (let k = 0; k < next; k++) {
			size[k] = number(nextSize, k);
			edge[k] = u8(nextEdge, k);
		}
		regions = next;
		const starts = lastStart;
		lastStart = start;
		start = starts;
		const ends = lastEnd;
		lastEnd = end;
		end = ends;
		const regionsOf = lastRegion;
		lastRegion = region;
		region = regionsOf;
		lastCount = count;
	}
	return enclosed;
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
 * The figures of a direction payload. `lit` marks each direction texel that lies under lit
 * radiance; without it, none does.
 *
 * @param {import('./stats').DirectionPayload} direction
 * @param {Uint8Array} [lit]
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
			if (lit !== undefined && u8(lit, texel) === 1) zeroUnderLit++;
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
	if (encoding === 'rgb8') return number(srgbLinearTable(), u8(bytes, texel * 3 + channel)) * scale;
	const at = texel * 8 + channel * 2;
	return halfToFloat(halfWord(bytes, at)) * scale;
}

/**
 * The blend of `a` and `b` that gives `b` the weight `t`, from 0 to below 1. Two equal values blend
 * to the same value exactly, as the GPU's filter keeps a flat area's value, so a sample of a flat
 * area at a line's value stays on the line.
 *
 * @param {number} a
 * @param {number} b
 * @param {number} t
 */
const mix = (a, b, t) => a + (b - a) * t;

/**
 * The four texels around a texture coordinate and their weights, as a bilinear filter that clamps
 * at the edges reads them, for a grid of `width` x `height` texels: `bilinearTexelsAt` at the
 * coordinate's place in texels.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} u
 * @param {number} v
 * @returns {[number, number, number, number, number, number]}
 */
export function bilinearTexels(width, height, u, v) {
	return bilinearTexelsAt(width, height, u * width, v * height);
}

/**
 * The four texels around a place in texel units, and their weights, as a bilinear filter that
 * clamps at the edges reads them, for a grid of `width` x `height` texels: `sampleRadianceAt` and
 * `sampleDirectionAt` blend these. Texel `i` spans `i` to `i + 1`, so its centre lies at `i + 0.5`,
 * and a texture coordinate's place is the coordinate times the side. A texel's weight is the product
 * of its weights across and down; a place on a texel's centre gives that texel all the weight,
 * exactly. At an edge the right or bottom texel is the left or top one again.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} x
 * @param {number} y
 * @returns {[number, number, number, number, number, number]} the texels at the top left, top
 *   right, bottom left and bottom right, as indices row by row, and the weights across and down
 *   of the right and bottom texels
 */
export function bilinearTexelsAt(width, height, x, y) {
	const across = clamp(x - 0.5, 0, width - 1);
	const down = clamp(y - 0.5, 0, height - 1);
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
 * Samples a radiance payload at a texture coordinate, as `sampleRadianceAt` does at the
 * coordinate's place in texels.
 *
 * @template {import('./stats').Vec3Out} T
 * @param {T} out
 * @param {import('./stats').RadiancePayload} radiance
 * @param {number} u
 * @param {number} v
 * @returns {T}
 */
export function sampleRadiance(out, radiance, u, v) {
	return sampleRadianceAt(out, radiance, u * radiance.width, v * radiance.height);
}

/**
 * Samples a radiance payload at a place in texel units, which `bilinearTexelsAt` describes, as the
 * GPU's bilinear filter does with the engine's light-map sampler, which clamps at the edges: an
 * `rgb8` texel turns into linear light before the filter blends it. Writes the red, green and blue
 * linear light, times the payload's scale, into `out` and returns it. A place outside the page
 * reads the edge texel.
 *
 * @template {import('./stats').Vec3Out} T
 * @param {T} out
 * @param {import('./stats').RadiancePayload} radiance
 * @param {number} x
 * @param {number} y
 * @returns {T}
 */
export function sampleRadianceAt(out, radiance, x, y) {
	const { width, height } = radiance;
	requireSize(radiance.bytes, width, height, radianceTexelBytes(radiance.encoding), 'radiance');
	const [topLeft, topRight, bottomLeft, bottomRight, across, down] = bilinearTexelsAt(
		width,
		height,
		x,
		y,
	);
	for (let c = 0; c < 3; c++) {
		const upper = mix(
			radianceValue(radiance, topLeft, c),
			radianceValue(radiance, topRight, c),
			across,
		);
		const lower = mix(
			radianceValue(radiance, bottomLeft, c),
			radianceValue(radiance, bottomRight, c),
			across,
		);
		out[c] = mix(upper, lower, down);
	}
	return out;
}

/**
 * The value that a shader reads for each signed byte of a direction axis, as a share of a unit
 * vector, indexed by the byte plus 128. An `rgb8` map's texture holds the sRGB byte of
 * `directionSrgbBytes`, and an `rgba16float` map's the nearest half float, each at the axis's
 * place from 0 to 1, which the shader maps back to -1 to 1. Without an encoding, the value is the
 * file's byte over 127.
 *
 * @type {Map<string, Float64Array>}
 */
const axisTables = new Map();

/**
 * @param {import('./stats').LightMapEncoding | undefined} encoding
 * @returns {Float64Array}
 */
function axisTable(encoding) {
	const key = encoding ?? 'file';
	const made = axisTables.get(key);
	if (made) return made;
	if (encoding !== undefined) radianceTexelBytes(encoding);
	const table = new Float64Array(256);
	for (let byte = -128; byte < 128; byte++) {
		const place = byte / DIRECTION_UNIT / 2 + 0.5;
		table[byte + 128] =
			encoding === 'rgb8'
				? number(srgbLinearTable(), u8(directionSrgbTable(), clamp(byte + 127, 0, 254))) * 2 - 1
				: encoding === 'rgba16float'
					? halfPrecision(place) * 2 - 1
					: byte / DIRECTION_UNIT;
	}
	axisTables.set(key, table);
	return table;
}

/**
 * The half float nearest to `value`, as a float. A value this module rounds is never halfway
 * between two half floats, so rounding to the nearest is enough.
 *
 * @param {number} value
 * @returns {number}
 */
function halfPrecision(value) {
	const size = Math.abs(value);
	if (size === 0) return value;
	const step = 2 ** (Math.max(Math.floor(Math.log2(size)), -14) - 10);
	return Math.sign(value) * Math.round(size / step) * step;
}

/**
 * Samples a direction payload at a texture coordinate, as `sampleDirectionAt` does at the
 * coordinate's place in texels.
 *
 * @template {import('./stats').Vec3Out} T
 * @param {T} out
 * @param {import('./stats').DirectionPayload} direction
 * @param {number} u
 * @param {number} v
 * @param {import('./stats').LightMapEncoding} [encoding]
 * @returns {T}
 */
export function sampleDirection(out, direction, u, v, encoding) {
	return sampleDirectionAt(out, direction, u * direction.width, v * direction.height, encoding);
}

/**
 * Samples a direction payload at a place in texel units, which `bilinearTexelsAt` describes, with a
 * bilinear filter that clamps at the edges. Writes the blended direction, as a share of a unit
 * vector on each axis, into `out` and returns it. With the map's `encoding`, each texel's axes are
 * the values that the engine's texture holds for them, as `directionWeight` needs them to match the
 * GPU; without it, they are the file's bytes over 127. The blend of two directions is shorter than
 * either, and the blend of opposing ones can reach zero, as the GPU's filter gives it.
 *
 * @template {import('./stats').Vec3Out} T
 * @param {T} out
 * @param {import('./stats').DirectionPayload} direction
 * @param {number} x
 * @param {number} y
 * @param {import('./stats').LightMapEncoding} [encoding]
 * @returns {T}
 */
export function sampleDirectionAt(out, direction, x, y, encoding) {
	const { width, height, bytes } = direction;
	requireSize(bytes, width, height, DIRECTION_BYTES, 'direction');
	const table = axisTable(encoding);
	const [topLeft, topRight, bottomLeft, bottomRight, across, down] = bilinearTexelsAt(
		width,
		height,
		x,
		y,
	);
	/** @param {number} at */
	const value = (at) => number(table, i8(bytes, at) + 128);
	for (let c = 0; c < 3; c++) {
		const upper = mix(value(topLeft * 3 + c), value(topRight * 3 + c), across);
		const lower = mix(value(bottomLeft * 3 + c), value(bottomRight * 3 + c), across);
		out[c] = mix(upper, lower, down);
	}
	return out;
}

/**
 * The weight that the lit shader gives a directional light map at one pixel, and the direction it
 * weights by, written into `out`. `stored` is the sampled direction as the shader reads it, which
 * `sampleDirection` gives with the map's encoding. `normal` is the mesh's interpolated normal, and
 * `shading` the normal after a normal map, or the same normal without one. Both normals are unit
 * vectors.
 *
 * A direction below the surface is mirrored into its hemisphere. A stored vector shorter than
 * `SHORT_DIRECTION` then leans toward the mesh's normal by the length it lacks, so a zero texel
 * becomes the normal and no vector reaches zero length. The weight is the ratio of the shading
 * normal's half-Lambert term to the mesh normal's: 1 without a normal map, between 0 and 2 with
 * one. For a unit direction in the surface's hemisphere, it is the ratio without the guard.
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
 * A linear light value's place on the sRGB curve, in steps of one sRGB byte at scale 1. Above 1 the
 * curve goes on by its own formula, so a half-float map and a scaled map have steps too.
 *
 * @param {number} value
 */
function srgbSteps(value) {
	return (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055) * 255;
}

/**
 * Throws when a diff's threshold is not a finite number of 0 or more.
 *
 * @param {number} threshold
 * @param {string} name
 */
function requireThreshold(threshold, name) {
	if (!(threshold >= 0 && threshold < Infinity))
		throw new Error(
			`the ${name} threshold is ${threshold}, and it takes a finite number of 0 or more`,
		);
}

/**
 * Marks in a mask of a grid of `width` x `height` texels each texel that a lit texel of either
 * radiance payload overlaps, by the rule of `markLit`. Both payloads span the same page.
 *
 * @param {number} width
 * @param {number} height
 * @param {import('./stats').RadiancePayload} a
 * @param {import('./stats').RadiancePayload} b
 * @returns {Uint8Array}
 */
function litInEither(width, height, a, b) {
	const grid = { width, height };
	const lit = new Uint8Array(width * height);
	const other = new Uint8Array(width * height);
	markLit(zeroMask(a), a, grid, lit);
	markLit(zeroMask(b), b, grid, other);
	for (let texel = 0; texel < lit.length; texel++) if (other[texel] === 1) lit[texel] = 1;
	return lit;
}

/**
 * How the radiance of two light maps differs as the engine draws them, on the grid of `before`.
 * Each map's file decides the texels that it lights, and its loaded level gives the light that the
 * engine draws. The texels that a lit texel of either file overlaps compare; a texel that both
 * files leave black is gutter. At another size, `after` is read through the bilinear filter at the
 * texel centres of `before`. A texel changes when one of its channels moves by more than
 * `thresholdSteps` steps of the sRGB curve, in linear light times each map's scale. The curve's
 * scale is the larger of the two maps', so one byte of the coarser map is one step, and a re-encode
 * between rgb8 and rgba16float moves a channel by at most half a step at every scale. A texel with
 * a channel that is not finite does not compare, and the figures count it for each map. A texel's
 * signed change is the mean of its three channels' changes from `before` to `after`.
 *
 * @param {import('./stats').RadianceDiffMap} before
 * @param {import('./stats').RadianceDiffMap} after
 * @param {number} thresholdSteps
 * @returns {import('./stats').RadianceDiff}
 */
export function radianceDiff(before, after, thresholdSteps) {
	requireThreshold(thresholdSteps, 'radiance');
	const old = drawnRadiance(before);
	const next = drawnRadiance(after);
	const { width, height } = old;
	const resampled = next.width !== width || next.height !== height;
	const lit = litInEither(width, height, before.file, after.file);
	const scale = Math.max(old.scale ?? 1, next.scale ?? 1);
	const unit = scale > 0 ? 1 / scale : 0;
	const sample = [0, 0, 0];
	let compared = 0;
	let changed = 0;
	let darker = 0;
	let lighter = 0;
	let total = 0;
	let changedTotal = 0;
	let beforeNonFinite = 0;
	let afterNonFinite = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const texel = y * width + x;
			if (lit[texel] === 0) continue;
			if (resampled)
				sampleRadianceAt(
					sample,
					next,
					((x + 0.5) * next.width) / width,
					((y + 0.5) * next.height) / height,
				);
			else for (let c = 0; c < 3; c++) sample[c] = radianceValue(next, texel, c);
			let moved = 0;
			let sum = 0;
			let oldFinite = true;
			let newFinite = true;
			for (let c = 0; c < 3; c++) {
				const was = radianceValue(old, texel, c);
				const now = /** @type {number} */ (sample[c]);
				if (!Number.isFinite(was)) oldFinite = false;
				if (!Number.isFinite(now)) newFinite = false;
				sum += now - was;
				moved = Math.max(moved, Math.abs(srgbSteps(now * unit) - srgbSteps(was * unit)));
			}
			if (!oldFinite) beforeNonFinite++;
			if (!newFinite) afterNonFinite++;
			if (!oldFinite || !newFinite) continue;
			compared++;
			const change = sum / 3;
			total += change;
			if (moved <= thresholdSteps) continue;
			changed++;
			changedTotal += change;
			if (change < 0) darker++;
			else if (change > 0) lighter++;
		}
	return {
		texels: width * height,
		resampled,
		compared,
		nonFinite: { before: beforeNonFinite, after: afterNonFinite },
		changed,
		changedShare: compared === 0 ? 0 : changed / compared,
		darker,
		lighter,
		meanChange: changed === 0 ? 0 : changedTotal / changed,
		comparedMeanChange: compared === 0 ? 0 : total / compared,
	};
}

/**
 * The radiance that a diff reads for a map: its loaded level, or its file without one. Throws when
 * a payload's bytes do not match its size, or the level's size is not the file's.
 *
 * @param {import('./stats').RadianceDiffMap} map
 * @returns {import('./stats').RadiancePayload}
 */
function drawnRadiance({ file, loaded }) {
	requireSize(file.bytes, file.width, file.height, radianceTexelBytes(file.encoding), 'radiance');
	if (!loaded) return file;
	requireSize(
		loaded.bytes,
		loaded.width,
		loaded.height,
		radianceTexelBytes(loaded.encoding),
		'radiance',
	);
	if (loaded.width !== file.width || loaded.height !== file.height)
		throw new Error(
			`the loaded radiance is ${loaded.width} x ${loaded.height} texels, and its file ${file.width} x ${file.height}`,
		);
	return loaded;
}

/**
 * How the direction of two light maps differs, on the grid of the direction file of `before`. The
 * texels that a lit texel of either radiance file overlaps compare. At another size, the direction
 * of `after` is read through the bilinear filter at the texel centres of `before`; a zero texel in
 * the blend shortens it and leaves its direction as it is. A texel changes when the angle between
 * its two directions passes `thresholdDegrees`, or when it has zero length in one map and not in the
 * other, which `maxAngle` leaves out.
 *
 * @param {import('./stats').DirectionDiffMap} before
 * @param {import('./stats').DirectionDiffMap} after
 * @param {number} thresholdDegrees
 * @returns {import('./stats').DirectionDiff}
 */
export function directionDiff(before, after, thresholdDegrees) {
	requireThreshold(thresholdDegrees, 'direction');
	const old = before.direction;
	const next = after.direction;
	requireSize(old.bytes, old.width, old.height, DIRECTION_BYTES, 'direction');
	requireSize(next.bytes, next.width, next.height, DIRECTION_BYTES, 'direction');
	for (const { radiance } of [before, after])
		requireSize(
			radiance.bytes,
			radiance.width,
			radiance.height,
			radianceTexelBytes(radiance.encoding),
			'radiance',
		);
	const { width, height } = old;
	const resampled = next.width !== width || next.height !== height;
	const lit = litInEither(width, height, before.radiance, after.radiance);
	const sample = [0, 0, 0];
	let compared = 0;
	let changed = 0;
	let becameZero = 0;
	let stoppedZero = 0;
	let maxAngle = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const texel = y * width + x;
			if (lit[texel] === 0) continue;
			compared++;
			const at = texel * DIRECTION_BYTES;
			const ax = i8(old.bytes, at);
			const ay = i8(old.bytes, at + 1);
			const az = i8(old.bytes, at + 2);
			if (resampled)
				sampleDirectionAt(
					sample,
					next,
					((x + 0.5) * next.width) / width,
					((y + 0.5) * next.height) / height,
				);
			else for (let c = 0; c < 3; c++) sample[c] = i8(next.bytes, at + c);
			const [bx, by, bz] = /** @type {[number, number, number]} */ (sample);
			const lengthA = Math.hypot(ax, ay, az);
			const lengthB = Math.hypot(bx, by, bz);
			if (lengthA === 0 || lengthB === 0) {
				if (lengthA !== 0) becameZero++;
				else if (lengthB !== 0) stoppedZero++;
				else continue;
				changed++;
				continue;
			}
			const cosine = (ax * bx + ay * by + az * bz) / (lengthA * lengthB);
			const angle = (Math.acos(clamp(cosine, -1, 1)) * 180) / Math.PI;
			if (angle > maxAngle) maxAngle = angle;
			if (angle > thresholdDegrees) changed++;
		}
	return {
		texels: width * height,
		resampled,
		compared,
		changed,
		changedShare: compared === 0 ? 0 : changed / compared,
		becameZero,
		stoppedZero,
		maxAngle,
	};
}
