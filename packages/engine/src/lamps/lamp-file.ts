// The reader of photometric files after ANSI/IES LM-63, which lamp makers publish with the ending
// .ies. Such a file holds the light's strength in candela at a grid of angles. The reader turns the
// grid into a picture of every direction for a point light, or a flat picture for a spot light's
// cone, with 1 where the lamp is brightest.

import { EngineError } from '../errors/engine-error';
import type { LightImagePixels, LightPattern } from '../scene/light-images';

/** The pixels along each side of the pictures. */
const SIZE = 128;
/** The points across each pixel that its value averages, each way. */
const TAPS = 4;
/** The most of a cone's angle that a flat picture can hold, in radians. */
const MOST_CONE = 1.4;
const DEGREES = 180 / Math.PI;

/**
 * A lamp that `readLampFile` read.
 *
 * @category api/lights
 */
export interface LampFile {
	/** The strength in candela where the lamp is brightest, with the file's factors applied. */
	readonly peak: number;
	/** The light that the lamp gives out in all directions, in lumens, summed over the file's grid. */
	readonly lumens: number;
	/** The pattern for a point light's `map`, 1 where the lamp is brightest. */
	readonly pattern: LightPattern;
	/**
	 * A flat picture for the `map` of a spot light with a cone of `angle` radians, as the light's own
	 * `angle` gives it: above 0 and at most 1.4. The middle of the picture is the lamp's straight
	 * down. The light outside the cone is lost.
	 */
	cone(angle: number): LightImagePixels;
}

/** The light's strength in candela at `v` degrees up from straight down and `h` degrees round. */
type Strength = (v: number, h: number) => number;

function refuse(reason: string): never {
	throw new EngineError('E1452', `readLampFile() could not read the lamp file: ${reason}`);
}

/**
 * Reads a lamp maker's photometric file (ANSI/IES LM-63, with the ending .ies) from its text or its
 * bytes. It reads every edition of the format, from files with no line that names an edition on, and
 * the lamps' usual grid of angles, photometric type C. A broken file, and one of type A or B, throws
 * E1452 with the reason. It takes a few tens of milliseconds, so read each file once, at setup.
 *
 * @category api/lights
 */
export function readLampFile(file: string | ArrayBuffer | Uint8Array): LampFile {
	const text = typeof file === 'string' ? file : new TextDecoder().decode(file);
	const { vertical, horizontal, candela, peak } = parse(text);
	const strength = sampler(vertical, horizontal, candela);
	const share: Strength = (v, h) => strength(v, h) / peak;
	return {
		peak,
		lumens: lumensOf(vertical, horizontal, strength),
		pattern: Object.freeze({ ...sphere(share), everyDirection: true as const }),
		cone: (angle) => cone(share, angle),
	};
}

/** The grid of a file's text: its angles in degrees, and a row of candela for each horizontal angle. */
function parse(text: string) {
	// Numbers follow the TILT line. Labels of an old file, which hold free text, may start with the
	// same word, so the last such line that a number follows counts.
	const lines = [...text.matchAll(/^[ \t]*TILT[ \t]*=[ \t]*(.*)$/gim)];
	const endOf = (line: RegExpMatchArray) => (line.index as number) + line[0].length;
	const word = /[\s,\p{Cc}]*([^\s,\p{Cc}]*)/uy;
	const tilt =
		lines.findLast((line) => {
			word.lastIndex = endOf(line);
			const first = word.exec(text)?.[1];
			return first && Number.isFinite(Number(first));
		}) ?? lines[0];
	if (!tilt) refuse('it has no TILT line, so it is not an IES LM-63 file.');
	// Files from old systems may end in a control character that marks the end.
	const words = text
		.slice(endOf(tilt))
		.split(/[\s,\p{Cc}]+/u)
		.filter(Boolean);
	let at = 0;
	const next = (what: string): number => {
		const word = words[at++];
		if (word === undefined) refuse(`it ends before ${what}.`);
		const value = Number(word);
		if (!Number.isFinite(value)) refuse(`${what} is "${word.slice(0, 20)}", not a number.`);
		return value;
	};
	const count = (what: string): number => {
		const value = next(what);
		if (!Number.isInteger(value) || value < 1)
			refuse(`${what} is ${value}, which must be a whole number above 0.`);
		// The file must still hold that many numbers, so a wrong count takes no memory.
		if (value > words.length - at) refuse(`it ends before ${what} says.`);
		return value;
	};
	const list = (length: number, what: string, shortage: string) => {
		if (length > words.length - at) refuse(`it ends before ${shortage}`);
		return Float64Array.from({ length }, () => next(what));
	};

	// How the lamp's output changes when the whole fixture tilts does not change its pattern.
	if (tilt[1]?.trim().toUpperCase() === 'INCLUDE') {
		next('the lamp to luminaire geometry');
		list(
			2 * count('the number of tilt angles'),
			'a tilt angle or factor',
			'the tilt angles its count gives.',
		);
	}
	next('the number of lamps');
	next('the lumens per lamp');
	const multiplier = next('the candela multiplier');
	const rows = count('the number of vertical angles');
	const columns = count('the number of horizontal angles');
	const type = next('the photometric type');
	if (type === 2 || type === 3)
		refuse(
			`its angles are of photometric type ${type === 2 ? 'B' : 'A'}, and the reader takes type C.`,
		);
	if (type !== 1) refuse(`its photometric type is ${type}, and the reader takes 1, type C.`);
	for (const what of ['units', 'width', 'length', 'height']) next(`the ${what}`);
	const ballast = next('the ballast factor');
	// The newest edition keeps the kind of file in the place of the third factor.
	const third = next('the third factor');
	const factor = multiplier * ballast * (/^\s*IES:/i.test(text) ? 1 : third);
	next('the input watts');

	const vertical = list(rows, 'a vertical angle', 'the vertical angles its count gives.');
	const horizontal = list(columns, 'a horizontal angle', 'the horizontal angles its count gives.');
	checkAngles(vertical, 'vertical', 180);
	checkAngles(horizontal, 'horizontal', 360);
	if (rows < 2) refuse('it has one vertical angle, and a pattern needs two or more.');
	const first = horizontal[0] as number;
	const last = horizontal[columns - 1] as number;
	// The horizontal angles say which mirrored parts the file leaves out. A file may also end one step
	// before the full turn, where its first angle comes again. Rounded angles make the steps uneven.
	const steps =
		columns > 2 ? [horizontal[1] as number, last - (horizontal[columns - 2] as number)] : [];
	const oneStepShort = last > 180 && steps.some((step) => Math.abs(360 - last - step) <= 1);
	const covers =
		first === 0
			? columns === 1 || last === 90 || last === 180 || last === 360 || oneStepShort
			: first === 90 && last === 270;
	if (!covers)
		refuse(
			`its horizontal angles run from ${first} to ${last} degrees. They must run from 0 to 0, 90, 180, 360 or one step before 360, or from 90 to 270.`,
		);

	const candela = list(
		rows * columns,
		'a candela value',
		'the candela values its counts of angles give.',
	);
	if (at !== words.length)
		refuse(
			`it goes on after the last value that its counts of angles give: ${words.length - at} too many.`,
		);
	let peak = 0;
	for (let k = 0; k < candela.length; k++) {
		const value = (candela[k] as number) * factor;
		if (!(value >= 0 && value < Number.POSITIVE_INFINITY))
			refuse(`a candela value is ${value} after its factors, which must be 0 or more.`);
		candela[k] = value;
		peak = Math.max(peak, value);
	}
	if (peak === 0) refuse('every candela value is 0, so the lamp gives no light.');
	return { vertical, horizontal, candela, peak };
}

function checkAngles(angles: Float64Array, which: string, most: number): void {
	for (let k = 0; k < angles.length; k++) {
		const angle = angles[k] as number;
		if (angle < 0 || angle > most)
			refuse(`a ${which} angle is ${angle}, which must lie from 0 to ${most} degrees.`);
		if (k > 0 && angle <= (angles[k - 1] as number))
			refuse(`its ${which} angles are not in rising order: ${angle} follows ${angles[k - 1]}.`);
	}
}

/** The place of `angle` in the rising `angles`: the entry at or below it, and the share of the next. */
function placeOf(angles: Float64Array, angle: number): [number, number] {
	let low = 0;
	let high = angles.length - 1;
	while (high - low > 1) {
		const middle = (low + high) >> 1;
		if ((angles[middle] as number) <= angle) low = middle;
		else high = middle;
	}
	const from = angles[low] as number;
	return [low, (angle - from) / ((angles[high] as number) - from)];
}

/** Reads the grid between its angles, with the mirrored parts filled in and 0 past the last angle. */
function sampler(
	vertical: Float64Array,
	horizontal: Float64Array,
	candela: Float64Array,
): Strength {
	const rows = vertical.length;
	const columns = horizontal.length;
	const first = horizontal[0] as number;
	const last = horizontal[columns - 1] as number;
	const low = vertical[0] as number;
	const high = vertical[rows - 1] as number;
	const read = (column: number, row: number, share: number) => {
		const at = column * rows + row;
		return (candela[at] as number) * (1 - share) + (candela[at + 1] as number) * share;
	};
	return (v, h) => {
		if (v < low || v > high) return 0;
		const [row, down] = placeOf(vertical, v);
		if (columns === 1) return read(0, row, down);
		let angle = h - 360 * Math.floor(h / 360);
		if (first === 90) {
			if (angle < 90 || angle > 270) angle = (540 - angle) % 360;
		} else if (last <= 180) {
			if (angle > 180) angle = 360 - angle;
			if (last === 90 && angle > 90) angle = 180 - angle;
		} else if (angle > last) {
			// The file ends before the full turn, so its last angle runs on to the first.
			const round = (angle - last) / (360 - last);
			return read(columns - 1, row, down) * (1 - round) + read(0, row, down) * round;
		}
		const [column, round] = placeOf(horizontal, angle);
		return read(column, row, down) * (1 - round) + read(column + 1, row, down) * round;
	};
}

/**
 * The lumens of the grid: the strength between two vertical angles changes evenly, so each band of
 * the sphere has an exact sum, and round the lamp the sum takes even steps.
 */
function lumensOf(vertical: Float64Array, horizontal: Float64Array, strength: Strength): number {
	const turns = horizontal.length === 1 ? 1 : 720;
	let sum = 0;
	for (let t = 0; t < turns; t++) {
		const h = (t * 360) / turns;
		for (let k = 1; k < vertical.length; k++) {
			const from = vertical[k - 1] as number;
			const to = vertical[k] as number;
			const a = from / DEGREES;
			const b = to / DEGREES;
			const start = strength(from, h);
			const slope = (strength(to, h) - start) / (b - a);
			sum +=
				start * (Math.cos(a) - Math.cos(b)) +
				slope * (Math.sin(b) - Math.sin(a) - (b - a) * Math.cos(b));
		}
	}
	return (sum * 2 * Math.PI) / turns;
}

/** A square picture whose pixel at (x, y), from the top left, averages `value` over its area. */
function picture(
	value: (x: number, y: number) => number,
): LightImagePixels & { data: Float32Array } {
	const data = new Float32Array(SIZE * SIZE * 4).fill(1);
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++) {
			let sum = 0;
			for (let j = 0; j < TAPS; j++)
				for (let i = 0; i < TAPS; i++)
					sum += value(x + (i + 0.5) / TAPS - 0.5, y + (j + 0.5) / TAPS - 0.5);
			data.fill(sum / (TAPS * TAPS), (y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3);
		}
	return { width: SIZE, height: SIZE, data };
}

/**
 * The pattern as an octahedral map of every direction, whose middle is straight down. The file's
 * horizontal angle 0 lies to the right of the middle. The outer pixels' centers lie on the map's
 * edges, where the sphere folds, so two pixels that meet at a fold hold one value.
 */
function sphere(share: Strength): Omit<LightPattern, 'everyDirection'> {
	const step = 2 / (SIZE - 1);
	return picture((x, y) => {
		let across = x * step - 1;
		let up = 1 - y * step;
		// Half of an outer pixel lies past the fold, on the other half of the same edge.
		if (Math.abs(across) > 1) {
			across = Math.sign(across) * 2 - across;
			up = -up;
		}
		if (Math.abs(up) > 1) {
			up = Math.sign(up) * 2 - up;
			across = -across;
		}
		const down = 1 - Math.abs(across) - Math.abs(up);
		if (down < 0) {
			const folded = (1 - Math.abs(up)) * (across < 0 ? -1 : 1);
			up = (1 - Math.abs(across)) * (up < 0 ? -1 : 1);
			across = folded;
		}
		return directed(share, across, up, down);
	});
}

/** The pattern over the square that bounds a cone of `angle` radians around straight down. */
function cone(share: Strength, angle: number): LightImagePixels {
	if (!(angle > 0 && angle <= MOST_CONE))
		throw new EngineError(
			'E1108',
			`cone() got an angle of ${angle}, which must be above 0 and at most ${MOST_CONE} radians. Give a point light the lamp's pattern for a wider lamp.`,
		);
	const step = (2 * Math.tan(angle)) / SIZE;
	return picture((x, y) =>
		directed(share, (SIZE / 2 - 0.5 - y) * step, (x + 0.5 - SIZE / 2) * step, 1),
	);
}

/**
 * The strength along a direction of any length: `ahead` toward the file's horizontal angle 0,
 * `right` to its right as seen from above, and `down`. The horizontal angles run counterclockwise
 * as seen from above.
 */
function directed(share: Strength, ahead: number, right: number, down: number): number {
	const flat = Math.hypot(ahead, right);
	return share(Math.atan2(flat, down) * DEGREES, Math.atan2(-right, ahead) * DEGREES);
}
