// Holds the native panner to Chrome's at chosen places: all around the listener, straight above and
// below, a hair beside both, and on paths through the top. Rounding leaves a sound that hangs above
// a tilted listener a hair beside the top, where a side must not win by that hair alone.
//
// It also holds the ear filters to Chrome's `HRTF` panner, from directions all around and at heights
// between the measured ones: each ear must get the same level in each octave.

import { launchRepoBrowser } from '../lib/chrome-for-testing.ts';
import type { NativeMixer } from './sound-library.ts';

const RATE = 48_000;
const BLOCK = 128;

/** A sound's place in the listener's frame: to the right, up and behind. */
type Place = readonly [number, number, number];

/** The eight level directions around the listener. */
const AROUND = [-1, 0, 1]
	.flatMap((x) => [-1, 0, 1].map((z) => [x, z] as const))
	.filter(([x, z]) => x !== 0 || z !== 0);
/** How far beside the top a place lies, as a share of its height. */
const BESIDE = [1e-9, 4e-7, 9e-7, 2e-6, 1e-3, 1];
const HEIGHTS = [1, -12.5];
/** The steps of a path on each side of the top. */
const STEPS = 12;

/** Every place of the check, in floats. */
export const PANNER_PLACES: readonly Place[] = [
	[0, 0, 0] as const,
	...HEIGHTS.map((height) => [0, height, 0] as const),
	...HEIGHTS.flatMap((height) =>
		BESIDE.flatMap((share) =>
			AROUND.map(([x, z]) => [x * share * height, height, z * share * height] as const),
		),
	),
	// Paths through the top and under the listener, each step a tenth of the one before it.
	...[3, -3].flatMap((height) =>
		AROUND.slice(AROUND.length / 2).flatMap(([x, z]) =>
			Array.from({ length: 2 * STEPS + 1 }, (_, i) => {
				const side = Math.sign(i - STEPS) * 10 ** (Math.abs(i - STEPS) - STEPS + 2);
				return [x * side, height, z * side] as const;
			}),
		),
	),
].map(([x, y, z]) => [Math.fround(x), Math.fround(y), Math.fround(z)] as const);

/** The sounds that the panner places: one channel, and two at different levels. */
const SOUNDS = [[1], [1, 0.5]] as const;

/** What each ear gets of each sound from each place in Chrome, left then right. */
export async function chromePanner(): Promise<number[]> {
	const browser = await launchRepoBrowser('chrome-real-gpu');
	try {
		const page = await browser.newPage();
		return await page.evaluate(
			async ([places, sounds, rate, block]) => {
				const heard: number[] = [];
				for (const levels of sounds) {
					const context = new OfflineAudioContext(2, places.length * block, rate);
					const buffer = context.createBuffer(levels.length, places.length * block, rate);
					for (const [c, level] of levels.entries()) buffer.getChannelData(c).fill(level);
					const source = new AudioBufferSourceNode(context, { buffer });
					const panner = new PannerNode(context, { panningModel: 'equalpower', rolloffFactor: 0 });
					for (const [axis, param] of [
						panner.positionX,
						panner.positionY,
						panner.positionZ,
					].entries()) {
						param.automationRate = 'k-rate';
						// Half a frame early, so that rounding never makes a change a block late.
						for (const [i, place] of places.entries())
							param.setValueAtTime(place[axis] as number, Math.max(0, i * block - 0.5) / rate);
					}
					source.connect(panner).connect(context.destination);
					source.start();
					const made = await context.startRendering();
					for (let i = 0; i < places.length; i++)
						for (const ear of [0, 1])
							heard.push(made.getChannelData(ear)[i * block + block / 2] as number);
				}
				return heard;
			},
			[PANNER_PLACES, SOUNDS, RATE, BLOCK] as const,
		);
	} finally {
		await browser.close();
	}
}

/** The same from the native panner. */
export function nativePanner(mixer: NativeMixer): number[] {
	return SOUNDS.flatMap((levels) => PANNER_PLACES.flatMap((place) => mixer.pan(place, levels)));
}

/**
 * The most that an ear's share of a sound may differ from Chrome's. The reference comes from Chrome on
 * a Mac, so a Mac must give equal bits. Another system's sine and cosine may round another way.
 */
const MOST_OFF = process.platform === 'darwin' ? 0 : 1e-6;

/** The places where the two differ, as lines to print. */
export function pannerFaults(chrome: readonly number[], native: readonly number[]): string[] {
	if (chrome.length !== native.length)
		throw new Error(`the panner's runs hold ${chrome.length} and ${native.length} values`);
	const faults: string[] = [];
	for (let i = 0; i < chrome.length; i += 2) {
		const [want, got] = [chrome, native].map((run) => run.slice(i, i + 2)) as [number[], number[]];
		if (want.every((value, ear) => Math.abs(value - (got[ear] as number)) <= MOST_OFF)) continue;
		const of = i / 2;
		const sound = SOUNDS[Math.floor(of / PANNER_PLACES.length)] as readonly number[];
		const place = PANNER_PLACES[of % PANNER_PLACES.length] as Place;
		faults.push(
			`${sound.length} channels from ${place.join(', ')}: ${got.join(' and ')}, not ${want.join(' and ')}`,
		);
	}
	return faults;
}

/** The directions from which a click goes through the ear filters, in degrees around and up. */
const EAR_HEIGHTS = [-60, -37, -10, 1, 22, 46, 76];
const EAR_TURNS = [-177, -139, -98, -62, -23, 3, 41, 87, 118, 154];
const EAR_PLACES: readonly Place[] = EAR_HEIGHTS.flatMap((up) =>
	EAR_TURNS.map((around) => {
		const [a, e] = [(around * Math.PI) / 180, (up * Math.PI) / 180];
		return [
			Math.fround(Math.sin(a) * Math.cos(e)),
			Math.fround(Math.sin(e)),
			Math.fround(-Math.cos(a) * Math.cos(e)),
		] as const;
	}),
);
/** The blocks in which a click has left the filters. */
const EAR_BLOCKS = 8;
const EAR_FRAMES = EAR_BLOCKS * BLOCK;
/** The lowest frequency step of the first octave, and the octaves from there up. */
const FIRST_OCTAVE = 3;
const OCTAVES = 7;
/** How far an octave's level may lie from Chrome's, in decibels. */
const EAR_MOST_APART = 0.5;

/** The level in decibels of each octave of one ear's samples. */
function octaves(samples: Float32Array): number[] {
	return Array.from({ length: OCTAVES }, (_, octave) => {
		const from = FIRST_OCTAVE * 2 ** octave;
		let power = 0;
		for (let k = from; k < 2 * from; k++) {
			let [re, im] = [0, 0];
			for (const [i, sample] of samples.entries()) {
				const angle = (2 * Math.PI * ((k * i) % EAR_FRAMES)) / EAR_FRAMES;
				re += sample * Math.cos(angle);
				im -= sample * Math.sin(angle);
			}
			power += (re * re + im * im) / from;
		}
		return Number((10 * Math.log10(power + 1e-20)).toFixed(3));
	});
}

/** The octaves of a click from each direction in Chrome: the left ear's, then the right one's. */
export async function chromeEars(): Promise<number[]> {
	const browser = await launchRepoBrowser('chrome-real-gpu');
	try {
		const page = await browser.newPage();
		const heard = await page.evaluate(
			async ([places, rate, frames]) => {
				const samples: number[] = [];
				for (const [positionX, positionY, positionZ] of places) {
					const context = new OfflineAudioContext(2, frames, rate);
					const buffer = context.createBuffer(1, 1, rate);
					buffer.getChannelData(0)[0] = 1;
					const source = new AudioBufferSourceNode(context, { buffer });
					const panner = new PannerNode(context, {
						...{ panningModel: 'HRTF', rolloffFactor: 0 },
						...{ positionX, positionY, positionZ },
					});
					source.connect(panner).connect(context.destination);
					source.start();
					const made = await context.startRendering();
					for (const ear of [0, 1]) samples.push(...made.getChannelData(ear));
				}
				return samples;
			},
			[EAR_PLACES, RATE, EAR_FRAMES] as const,
		);
		return Array.from({ length: 2 * EAR_PLACES.length }, (_, i) =>
			octaves(Float32Array.from(heard.slice(i * EAR_FRAMES, (i + 1) * EAR_FRAMES))),
		).flat();
	} finally {
		await browser.close();
	}
}

/** Compares the native ear filters with Chrome's, and their controls. Returns what it found. */
export function checkEars(chrome: readonly number[], mixer: NativeMixer): string {
	const heard = EAR_PLACES.map((place) => mixer.ears(place, EAR_BLOCKS).map(octaves));
	const worstOf = (ears: readonly (readonly number[][])[]) => {
		const found = ears.flat(2);
		if (found.length !== chrome.length)
			throw new Error(`the ear filters' runs hold ${chrome.length} and ${found.length} levels`);
		return found.reduce((most, level, i) => Math.max(most, Math.abs(level - (chrome[i] ?? 0))), 0);
	};
	const worst = worstOf(heard);
	if (!(worst <= EAR_MOST_APART))
		throw new Error(`an octave of the ear filters lies ${worst.toFixed(3)} dB from Chrome's`);
	// A direction that takes its neighbour's filters must fail, and so must ears that change places.
	const controls: [string, readonly (readonly number[][])[]][] = [
		['swapped ears', heard.map(([left, right]) => [right ?? [], left ?? []])],
		['each direction turned', heard.map((_, i) => heard[(i + 1) % heard.length] ?? [])],
		[
			'each direction at the next height',
			heard.map((_, i) => heard[(i + EAR_TURNS.length) % heard.length] ?? []),
		],
	];
	for (const [name, changed] of controls)
		if (worstOf(changed) <= EAR_MOST_APART)
			throw new Error(`the comparison with Chrome's ear filters passes with ${name}`);
	return `the ear filters: ${EAR_PLACES.length} directions reach each ear as in Chrome, within ${worst.toFixed(3)} dB in every octave, and ${controls.map(([name]) => name).join(', ')} fail`;
}
