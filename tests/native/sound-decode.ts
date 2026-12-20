// The rule for a phone's decode of an MP3 file against Chrome's, with the changes that it must refuse.

/** The most that the difference of two decodes may hold, in decibels of full scale. */
const MOST_DIFFERENCE = -90;
/** The most samples by which the two lengths may differ. */
const MOST_LENGTH = 1;

type Channels = readonly Float32Array[];

/** How much the worst channel's difference holds, in decibels of full scale. */
function difference(chrome: Channels, phone: Channels): number {
	return Math.max(
		...chrome.map((channel, c) => {
			const other = phone[c] as Float32Array;
			const length = Math.min(channel.length, other.length);
			let power = 0;
			for (let i = 0; i < length; i++)
				power += ((channel[i] as number) - (other[i] as number)) ** 2;
			return 10 * Math.log10(Math.max(power / Math.max(length, 1), 1e-20));
		}),
	);
}

/** What a comparison found. */
export interface DecodeMatch {
	readonly passes: boolean;
	readonly decibels: number;
	/** The samples of sound in Chrome and on the phone. */
	readonly lengths: readonly [number, number];
}

/** Compares a phone's samples of a file with Chrome's. */
export function matchDecodes(chrome: Channels, phone: Channels): DecodeMatch {
	const lengths = [chrome[0]?.length ?? 0, phone[0]?.length ?? 0] as const;
	const decibels = difference(chrome, phone);
	const passes =
		chrome.length === phone.length &&
		lengths[0] > 0 &&
		Math.abs(lengths[0] - lengths[1]) <= MOST_LENGTH &&
		decibels <= MOST_DIFFERENCE;
	return { passes, decibels, lengths };
}

/** Changed copies of a good decode that the comparison must refuse, by what is wrong with them. */
export function brokenDecodes(phone: Channels): Map<string, Channels> {
	const changed = (value: (v: number) => number) => phone.map((channel) => channel.map(value));
	const late = (channel: Float32Array) => {
		const out = new Float32Array(channel.length);
		out.set(channel.subarray(0, -1), 1);
		return out;
	};
	const broken = new Map<string, Channels>([
		['one sample late', phone.map(late)],
		['0.1 dB too loud', changed((v) => v * 10 ** (0.1 / 20))],
		['kept to 12 bits', changed((v) => Math.round(v * 2048) / 2048)],
	]);
	if (phone.length === 2) broken.set('with its channels swapped', phone.toReversed());
	return broken;
}

/** The sample rates of MPEG 1 by their index. The later versions have a half and a quarter. */
const RATES = [44_100, 48_000, 32_000];
/** The bit rates of Layer III by their index, in kilobits a second, for MPEG 1 and for the rest. */
const BIT_RATES = [
	[0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
	[0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
] as const;

/** An MP3 file without its tag and its first frame, which holds the encoder's header. */
export function withoutHeader(file: Uint8Array): Uint8Array {
	const at = (i: number) => file[i] ?? 0;
	const tagged = at(0) === 0x49 && at(1) === 0x44 && at(2) === 0x33;
	let start = tagged ? 10 + ((at(6) << 21) | (at(7) << 14) | (at(8) << 7) | at(9)) : 0;
	while (start < file.length && !(at(start) === 0xff && (at(start + 1) & 0xe0) === 0xe0)) start++;
	const version = (at(start + 1) >> 3) & 3;
	const first = version === 3;
	const rate = (RATES[(at(start + 2) >> 2) & 3] ?? 0) / (first ? 1 : version === 2 ? 2 : 4);
	const bits = (BIT_RATES[first ? 0 : 1][at(start + 2) >> 4] ?? 0) * 1000;
	const length = Math.floor(((first ? 144 : 72) * bits) / rate) + ((at(start + 2) >> 1) & 1);
	const rest = file.subarray(start + length);
	if (at(start + length) !== 0xff || (at(start + length + 1) & 0xe0) !== 0xe0)
		throw new Error('the frame after the header of the MP3 file is not where its length says');
	return rest;
}
