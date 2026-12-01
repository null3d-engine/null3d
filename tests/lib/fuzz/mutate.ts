// The changes that the fuzz harness makes to a seed file, and the seeded numbers that pick them.
// Each case takes a generator of its own, made from the run's seed, the target's name and the
// case's number, so a case gives the same bytes on every machine and in any order, and one case
// replays alone. A case changes a copy of one seed one to four times. The changes are those that
// break parsers: flipped bits, bytes and words set to the values at the edges of their types,
// whole numbers moved a little, cuts, repeats, removals and splices with another seed. A text seed
// also takes changes to its numbers, since a text format's counts and sizes are written in digits.

/** A generator of whole numbers below `n`. */
export type Random = (n: number) => number;

/** One change to a seed: the changed bytes, and words that name the change in a fault's report. */
export interface Change {
	bytes: Uint8Array;
	what: string;
}

/** A change that the harness can make. `seeds` holds every seed of the target, for splices. */
export type Mutator = (bytes: Uint8Array, random: Random, seeds: readonly Uint8Array[]) => Change;

/** A small seeded generator of whole numbers below `n` (mulberry32). */
export function seeded(seed: number): Random {
	let state = seed >>> 0;
	return (n) => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
	};
}

/** A 32-bit hash of a text and whole numbers (FNV-1a, then a final mix), for the cases' seeds. */
export function hashOf(text: string, ...numbers: number[]): number {
	let hash = 0x811c9dc5;
	const mix = (byte: number) => {
		hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
	};
	for (let k = 0; k < text.length; k++) mix(text.charCodeAt(k) & 0xff);
	for (const number of numbers)
		for (let shift = 0; shift < 32; shift += 8) mix((number >>> shift) & 0xff);
	hash ^= hash >>> 16;
	hash = Math.imul(hash, 0x7feb352d) >>> 0;
	hash ^= hash >>> 15;
	return hash >>> 0;
}

/** The generator of one case of one target. */
export function caseRandom(seed: number, target: string, index: number): Random {
	return seeded(hashOf(target, seed, index));
}

/**
 * Values at the edges of the integer types and of common counts, which a parser's bound checks
 * must hold against. Each is written in the width that the change picks, so a wider one wraps.
 */
const EDGES = [
	0, 1, 2, 3, 4, 7, 8, 15, 16, 31, 32, 63, 64, 100, 127, 128, 255, 256, 1000, 1024, 4095, 4096,
	32767, 32768, 65535, 65536, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff, 0x3fffffff,
	0x40000000,
];

/** Numbers that a text format's digits can be replaced by: edges, signs, exponents and words. */
const TEXT_NUMBERS = [
	'0',
	'-1',
	'1',
	'2',
	'255',
	'65536',
	'2147483647',
	'4294967296',
	'18446744073709551616',
	'1e308',
	'1e309',
	'-1e309',
	'0.5',
	'-0',
	'NaN',
	'Infinity',
	'1e-400',
	'99999999999',
	'',
	'x',
];

/** A copy of `bytes` with `inserted` in place of the bytes from `from` to `to`. */
function replaced(bytes: Uint8Array, from: number, to: number, inserted: Uint8Array): Uint8Array {
	const out = new Uint8Array(bytes.length - (to - from) + inserted.length);
	out.set(bytes.subarray(0, from));
	out.set(inserted, from);
	out.set(bytes.subarray(to), from + inserted.length);
	return out;
}

/** A place in `bytes`, biased toward the start, where headers keep counts and sizes. */
function place(bytes: Uint8Array, random: Random): number {
	if (bytes.length === 0) return 0;
	return random(4) === 0 ? random(Math.min(bytes.length, 128)) : random(bytes.length);
}

/** A range of `bytes`: its start and an end after it, mostly short. */
function range(bytes: Uint8Array, random: Random): [number, number] {
	const from = place(bytes, random);
	const most = Math.max(1, bytes.length - from);
	const length = 1 + random(random(4) === 0 ? most : Math.min(most, 32));
	return [from, Math.min(bytes.length, from + length)];
}

/** Writes `value` in `width` bytes at `at`, little- or big-endian, as far as the bytes reach. */
function writeWord(
	bytes: Uint8Array,
	at: number,
	value: number,
	width: number,
	big: boolean,
): void {
	for (let k = 0; k < width && at + k < bytes.length; k++) {
		const shift = 8 * (big ? width - 1 - k : k);
		bytes[at + k] = shift >= 32 ? 0 : (value >>> shift) & 0xff;
	}
}

/** Reads a little-endian word of `width` bytes at `at`, as far as the bytes reach. */
function readWord(bytes: Uint8Array, at: number, width: number): number {
	let value = 0;
	for (let k = 0; k < width && at + k < bytes.length; k++)
		value += (bytes[at + k] as number) * 2 ** (8 * k);
	return value;
}

/** The byte changes that every target takes. */
export const BYTE_MUTATORS: readonly Mutator[] = [
	function flipBit(bytes, random) {
		const out = bytes.slice();
		if (out.length === 0) return { bytes: out, what: 'flip a bit of nothing' };
		const at = place(out, random);
		const bit = random(8);
		out[at] = (out[at] as number) ^ (1 << bit);
		return { bytes: out, what: `flip bit ${bit} of byte ${at}` };
	},
	function setByte(bytes, random) {
		const out = bytes.slice();
		if (out.length === 0) return { bytes: out, what: 'set a byte of nothing' };
		const at = place(out, random);
		const value = random(256);
		out[at] = value;
		return { bytes: out, what: `set byte ${at} to ${value}` };
	},
	function edgeWord(bytes, random) {
		const out = bytes.slice();
		const width = [1, 2, 4, 8][random(4)] as number;
		const big = random(4) === 0;
		// Counts and offsets in binary headers sit at whole words, so most writes do too.
		const at = random(2) === 0 ? place(out, random) & ~3 : place(out, random);
		const value = EDGES[random(EDGES.length)] as number;
		writeWord(out, at, value, width, big);
		return {
			bytes: out,
			what: `write ${value} in ${width} bytes${big ? ' big-endian' : ''} at ${at}`,
		};
	},
	function nudgeWord(bytes, random) {
		const out = bytes.slice();
		const width = [1, 2, 4][random(3)] as number;
		const at = place(out, random);
		const delta = (1 + random(35)) * (random(2) === 0 ? 1 : -1);
		const value = (readWord(out, at, width) + delta + 2 ** (8 * width)) % 2 ** (8 * width);
		writeWord(out, at, value, width, false);
		return { bytes: out, what: `add ${delta} to the ${width}-byte word at ${at}` };
	},
	function cut(bytes, random) {
		const length =
			random(4) === 0 ? random(Math.min(bytes.length + 1, 64)) : random(bytes.length + 1);
		return { bytes: bytes.slice(0, length), what: `cut to ${length} bytes` };
	},
	function extend(bytes, random) {
		const count = 1 + random(random(4) === 0 ? 4096 : 64);
		const tail = new Uint8Array(count);
		const fill = random(3);
		for (let k = 0; k < count; k++) tail[k] = fill === 0 ? 0 : fill === 1 ? 0xff : random(256);
		const out = new Uint8Array(bytes.length + count);
		out.set(bytes);
		out.set(tail, bytes.length);
		return { bytes: out, what: `add ${count} bytes at the end` };
	},
	function remove(bytes, random) {
		const [from, to] = range(bytes, random);
		return {
			bytes: replaced(bytes, from, to, new Uint8Array(0)),
			what: `remove bytes ${from} to ${to}`,
		};
	},
	function repeat(bytes, random) {
		const [from, to] = range(bytes, random);
		const at = place(bytes, random);
		const copy = bytes.slice(from, to);
		return {
			bytes: replaced(bytes, at, at, copy),
			what: `insert a copy of bytes ${from} to ${to} at ${at}`,
		};
	},
	function overwrite(bytes, random) {
		const [from, to] = range(bytes, random);
		const at = place(bytes, random);
		const out = bytes.slice();
		out.set(bytes.subarray(from, Math.min(to, from + out.length - at)), at);
		return { bytes: out, what: `copy bytes ${from} to ${to} over byte ${at} on` };
	},
	function fill(bytes, random) {
		const [from, to] = range(bytes, random);
		const value = [0, 0xff, 0x7f, 0x80][random(4)] as number;
		const out = bytes.slice();
		out.fill(value, from, to);
		return { bytes: out, what: `fill bytes ${from} to ${to} with ${value}` };
	},
	function splice(bytes, random, seeds) {
		const other = seeds[random(seeds.length)] as Uint8Array;
		const at = random(bytes.length + 1);
		const from = random(other.length + 1);
		const out = new Uint8Array(at + other.length - from);
		out.set(bytes.subarray(0, at));
		out.set(other.subarray(from), at);
		return { bytes: out, what: `join the first ${at} bytes to another seed from its byte ${from}` };
	},
];

/** The runs of digits, with a sign, a point and an exponent, in a text file's bytes. */
function numberRuns(bytes: Uint8Array): [number, number][] {
	const runs: [number, number][] = [];
	const digit = (byte: number | undefined) => byte !== undefined && byte >= 0x30 && byte <= 0x39;
	for (let at = 0; at < bytes.length; ) {
		if (!digit(bytes[at])) {
			at++;
			continue;
		}
		let from = at;
		if (from > 0 && bytes[from - 1] === 0x2d) from--;
		while (
			at < bytes.length &&
			(digit(bytes[at]) || bytes[at] === 0x2e || bytes[at] === 0x65 || bytes[at] === 0x45)
		)
			at++;
		runs.push([from, at]);
	}
	return runs;
}

/** The changes to the numbers and lines of a text file. */
export const TEXT_MUTATORS: readonly Mutator[] = [
	function textNumber(bytes, random) {
		const runs = numberRuns(bytes);
		if (runs.length === 0) return { bytes: bytes.slice(), what: 'no number to change' };
		const [from, to] = runs[random(runs.length)] as [number, number];
		const value = TEXT_NUMBERS[random(TEXT_NUMBERS.length)] as string;
		return {
			bytes: replaced(bytes, from, to, new TextEncoder().encode(value)),
			what: `write ${JSON.stringify(value)} for the number at byte ${from}`,
		};
	},
	function textLine(bytes, random) {
		const starts = [0];
		for (let at = 0; at < bytes.length; at++) if (bytes[at] === 0x0a) starts.push(at + 1);
		const line = random(starts.length);
		const from = starts[line] as number;
		const to = starts[line + 1] ?? bytes.length;
		const kind = random(3);
		if (kind === 0)
			return { bytes: replaced(bytes, from, to, new Uint8Array(0)), what: `remove line ${line}` };
		if (kind === 1)
			return {
				bytes: replaced(bytes, from, from, bytes.slice(from, to)),
				what: `repeat line ${line}`,
			};
		// At most 64 KiB more, so four such changes keep an input small.
		const times = Math.min(
			2 + random(200),
			Math.max(2, Math.floor(65536 / Math.max(1, to - from))),
		);
		const copy = new Uint8Array((to - from) * times);
		for (let k = 0; k < times; k++) copy.set(bytes.subarray(from, to), k * (to - from));
		return { bytes: replaced(bytes, from, to, copy), what: `repeat line ${line} ${times} times` };
	},
];

/** A case's input: a seed changed one to four times, and the changes in words. */
export function mutate(
	seeds: readonly Uint8Array[],
	random: Random,
	mutators: readonly Mutator[],
): { bytes: Uint8Array; seed: number; changes: string[] } {
	const seed = random(seeds.length);
	let bytes = seeds[seed] as Uint8Array;
	const changes: string[] = [];
	const count = 1 + random(4);
	for (let k = 0; k < count; k++) {
		const mutator = mutators[random(mutators.length)] as Mutator;
		const change = mutator(bytes, random, seeds);
		bytes = change.bytes;
		changes.push(change.what);
	}
	return { bytes, seed, changes };
}
