// Holds the native mixer to its rule for a crowd of sounds: the loudest ones go through the ear filters,
// the others pan by equal power, and a sound that changes over does so without a click or a jump in
// its level.

import type { NativeMixer } from './sound-library.ts';
import { check, LAYOUT, RATE, Sketch, SOUND, sine } from './sound-mixer.ts';
import { wavFile } from './sound-wav.ts';

/** The sounds that go through the ear filters at once, and the sounds that the crowd plays. */
const EARS = 16;
const CROWD = 20;
/** A place at the right, where equal-power panning leaves the left ear silent. */
const RIGHT = [5, 0, 0];
/** How loud each sound of the crowd is, as a share of the one before it: about 0.9 decibels less. */
const STEP = 0.9;
/** How loud a sound's file is, so that the whole crowd stays under the limiter. */
const FILE_LEVEL = 0.01;
/** The least share of a sound's level that shows that it reaches the far ear. */
const REACHES = 0.05;
/** How far each 20 ms may lie outside the levels of the two ways of panning then, in decibels. */
const MOST_OUTSIDE = 1;
/** How much larger a step between samples may be than without a change: a rounding error. */
const ROUNDING = 1 + 1e-5;

/** How far apart in time the two ways of panning may sound, in samples: a third of a millisecond. */
const MOST_APART = 16;

/** How long an ear takes to follow a level, in seconds. */
const EAR_TIME = 0.0075;
/** How far the level that an ear follows may leave the levels of the two ways of panning, in decibels.
 * A change that is half as long again with hard ends is over both. */
const MOST_DIP = { noise: 0.9, tone: 1.8 };
/** The seconds of noise, which is no whole number of changes, so that each change meets other noise. */
const NOISE = 3.7;
/** The directions and the changes in each direction that the level is taken from. */
const DIRECTIONS = 12;
const CHANGES = 40;
/** The seconds from one change to the next, in which every volume settles, and the least difference
 * between the two ways of panning that shows that the changes happen, in decibels. */
const SETTLES = 0.4;
const DIFFERS = 1;

/** The tone of sound `i`, which is whole in each tenth of a second. */
const hertz = (i: number): number => 300 + 50 * i;
const decibels = (level: number): number => 20 * Math.log10(level);

/** How loud the tone of `hertz` is in one channel of stereo samples. */
function tone(samples: Float32Array, channel: number, hertz: number): number {
	let [re, im] = [0, 0];
	const turn = (Math.PI * 2 * hertz) / RATE;
	for (let i = 0; i < samples.length / 2; i++) {
		const value = samples[2 * i + channel] as number;
		re += value * Math.cos(turn * i);
		im += value * Math.sin(turn * i);
	}
	return Math.hypot(re, im) / (samples.length / 4);
}

/** The largest step between two samples in a row of one channel. */
function jump(samples: Float32Array, channel: number): number {
	let most = 0;
	for (let i = channel + 2; i < samples.length; i += 2)
		most = Math.max(most, Math.abs((samples[i] as number) - (samples[i - 2] as number)));
	return most;
}

/** The level of both ears together in each 20 ms. */
function levels(samples: Float32Array): number[] {
	const length = RATE * 0.02 * 2;
	return Array.from({ length: Math.floor(samples.length / length) }, (_, block) => {
		const part = samples.subarray(block * length, (block + 1) * length);
		return decibels(Math.sqrt(part.reduce((sum, value) => sum + value * value, 0) / length));
	});
}

/** A sketch that loops one file on each voice from the same place, at the level that it is given. */
function crowd(
	mixer: NativeMixer,
	files: readonly Float32Array[],
	level: (i: number) => number,
): Sketch {
	const sketch = new Sketch(mixer);
	for (const i of files.keys()) {
		sketch.table.set(RIGHT, LAYOUT.places + 3 * i);
		sketch.table[LAYOUT.levels + i] = level(i);
	}
	mixer.copyTable(sketch.table);
	for (const [i, file] of files.entries()) {
		const clip = mixer.clip(wavFile([file], RATE, 'float32'))?.clip ?? 0;
		mixer.add({ ...SOUND, id: i + 1, first: i, voices: [i], positional: true });
		check('a sound of the crowd starts', mixer.loop(i, clip, 0, file.length / RATE, 0));
	}
	return sketch;
}

/** Which of the crowd's sounds reach the left ear, so go through the ear filters. */
const throughEars = (samples: Float32Array, level: (i: number) => number): number[] =>
	Array.from({ length: CROWD }, (_, i) => i).filter(
		(i) => tone(samples, 0, hertz(i)) > REACHES * FILE_LEVEL * level(i),
	);

/** The last tenth of a second of stereo samples. */
const end = (samples: Float32Array): Float32Array => samples.slice(-RATE * 0.1 * 2);

/** Checks which sounds of a crowd go through the ear filters, and that they do not take turns. */
function checkPlaces(mixer: NativeMixer): void {
	const tones = Array.from({ length: CROWD }, (_, i) => sine(hertz(i), RATE, RATE, FILE_LEVEL));
	const level = (i: number) => STEP ** i;
	const loudest = Array.from({ length: EARS }, (_, i) => i).join();

	// The sounds start from the quietest on, so a rule that gives places by order fails.
	const backwards = crowd(mixer, tones.toReversed(), (i) => level(CROWD - 1 - i));
	mixer.panning(true);
	const reached = throughEars(end(backwards.play(1.5)), level).join();
	check(
		'the loudest sounds go through the ear filters, and no others',
		reached === loudest,
		reached,
	);

	const sketch = crowd(mixer, tones, level);
	mixer.panning(true);
	check(
		'the first sounds take the places',
		throughEars(end(sketch.play(1)), level).join() === loudest,
	);

	// The sound after the last place goes back and forth around the one before it, less than the margin.
	const [last, next] = [EARS - 1, EARS];
	let turns = 0;
	for (let k = 0; k < 40; k++) {
		sketch.table[LAYOUT.levels + next] = level(last) * (k % 2 === 0 ? 1.12 : 0.89);
		const heard = end(sketch.play(0.2));
		if (tone(heard, 0, hertz(next)) > REACHES * FILE_LEVEL * level(next)) turns++;
		if (tone(heard, 0, hertz(last)) < REACHES * FILE_LEVEL * level(last)) turns++;
	}
	check('two sounds that are about as loud do not take turns', turns === 0, turns);

	sketch.table[LAYOUT.levels + next] = level(last) * 1.6;
	const louder = (i: number) => (i === next ? level(last) * 1.6 : level(i));
	const changed = throughEars(end(sketch.play(0.5)), louder);
	check(
		'a sound that becomes clearly louder takes the place of the quietest',
		changed.includes(next) && !changed.includes(last) && changed.length === EARS,
		changed,
	);
}

/** Checks that a click sounds at the same time in the ear that hears it best in both ways of panning. */
function checkTime(mixer: NativeMixer): void {
	const click = new Float32Array(RATE);
	click[RATE / 2] = 0.1;
	const files = [click, ...Array.from({ length: EARS }, () => new Float32Array(RATE / 10))];
	const peak = (others: number) => {
		const sketch = crowd(mixer, files, (i) => (i === 0 ? 1 : others));
		mixer.panning(true);
		const heard = sketch.play(0.9).filter((_, i) => i % 2 === 1);
		return heard.reduce(
			(at, value, i) => (Math.abs(value) > Math.abs(heard[at] as number) ? i : at),
			0,
		);
	};
	const apart = peak(10) - peak(0.1);
	check('both ways of panning sound at the same time', Math.abs(apart) <= MOST_APART, apart);
}

/** Plays a change of places, and the same sounds in each way of panning alone. */
function change(
	mixer: NativeMixer,
	files: readonly Float32Array[],
	before: (i: number) => number,
	after: (i: number) => number,
): { changed: Float32Array; plain: Float32Array } {
	const play = (hrtf: boolean) => {
		const sketch = crowd(mixer, files, before);
		mixer.panning(hrtf);
		sketch.play(0.5);
		for (const i of files.keys()) sketch.table[LAYOUT.levels + i] = after(i);
		return sketch.play(0.5);
	};
	return { changed: play(true), plain: play(false) };
}

/** Checks the moment at which a sound changes from one way of panning to the other. */
function checkChange(mixer: NativeMixer): void {
	// The whole crowd sounds, and its quietest four rise over all others.
	const tones = Array.from({ length: CROWD }, (_, i) => sine(hertz(i), RATE, RATE, FILE_LEVEL));
	const first = (i: number) => (i < EARS ? 0.5 : 0.25);
	const second = (i: number) => (i < EARS ? 0.5 : 1);
	const moved = change(mixer, tones, first, second);
	const heard = throughEars(end(moved.changed), second);
	check(
		'the four that rise take four places',
		heard.length === EARS && [16, 17, 18, 19].every((i) => heard.includes(i)),
		heard,
	);
	// A tone that the ear filters make louder has larger steps too, so the crowd in steady places with
	// the same four in the ear filters is the other measure.
	const steady = crowd(mixer, tones, second);
	mixer.panning(true);
	const settled = steady.play(1).slice(-RATE);
	for (const channel of [0, 1]) {
		const most = Math.max(jump(moved.plain, channel), jump(settled, channel));
		const found = jump(moved.changed, channel);
		check('a change of places makes no click', found <= most * ROUNDING, `${found} over ${most}`);
	}

	// One sound that is heard changes places with files of silence, so nothing hides its level. The
	// same noise in each way of panning alone gives the two levels that it may lie between.
	for (const [name, file] of [
		['noise', noise(1)],
		['a tone', sine(500, RATE, RATE, 0.1)],
	] as const) {
		const files = [file, ...Array.from({ length: EARS }, () => new Float32Array(RATE / 10))];
		const loud = (i: number) => (i === 0 ? 1 : 0.1);
		const hushed = (i: number) => (i === 0 ? 1 : 10);
		const alone = (hrtf: boolean) => {
			const sketch = crowd(mixer, [file], loud);
			mixer.panning(hrtf);
			sketch.play(0.5);
			return sketch.play(0.5);
		};
		const [plain, ears] = [alone(false), alone(true)];
		const [plainly, through] = [levels(plain), levels(ears)];
		for (const [way, from, to] of [
			['leaves', loud, hushed],
			['enters', hushed, loud],
		] as const) {
			const { changed } = change(mixer, files, from, to);
			const reaches = (samples: Float32Array) =>
				levels(samples.filter((_, i) => i % 2 === 0)).at(-1);
			const far = reaches(changed) as number;
			check(`${name} ${way} the ear filters`, way === 'enters' ? far > -60 : far < -60, far);
			let apart = 0;
			for (const [block, level] of levels(changed).entries()) {
				const ways = [plainly[block] as number, through[block] as number];
				apart = Math.max(apart, Math.min(...ways) - level, level - Math.max(...ways));
			}
			check(
				`the level of ${name} that ${way} the ear filters stays level`,
				apart <= MOST_OUTSIDE,
				`${apart.toFixed(2)} dB outside`,
			);
			for (const channel of [0, 1]) {
				const most = Math.max(jump(plain, channel), jump(ears, channel));
				const step = jump(changed, channel);
				check(
					`${name} that ${way} the ear filters does not click`,
					step <= most * ROUNDING,
					`${step} over ${most}`,
				);
			}
		}
	}
}

/** Noise with every frequency alike, the same in every run. */
function noise(seconds: number): Float32Array {
	let state = 7;
	return Float32Array.from({ length: seconds * RATE }, () => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state / 2 ** 31) * 0.1;
	});
}

/**
 * How far a level leaves the range of the levels at its start and its end, as an ear follows it, and
 * how far apart these two are. The change begins some blocks after the sound does.
 */
function outside(power: Float64Array): { beyond: number; apart: number } {
	const mean = (part: Float64Array) => part.reduce((sum, value) => sum + value, 0) / part.length;
	const before = mean(power.subarray(0, 384));
	const after = mean(power.subarray(-power.length / 4));
	const [low, high] = [Math.min(before, after), Math.max(before, after)];
	let [level, least, most] = [before, before, before];
	const follow = 1 - Math.exp(-1 / (EAR_TIME * RATE));
	for (const value of power) {
		level += (value - level) * follow;
		least = Math.min(least, level);
		most = Math.max(most, level);
	}
	return {
		beyond: 10 * Math.log10(Math.max(low / least, most / high)),
		apart: 10 * Math.log10(high / low),
	};
}

/** Checks the level while a sound that plays alone changes places, from all sides. */
function checkDip(mixer: NativeMixer): void {
	for (const [name, file, limit] of [
		['noise', noise(NOISE), MOST_DIP.noise],
		['a tone of 4,000 hertz', sine(4000, RATE, RATE, 0.1), MOST_DIP.tone],
		['a tone of 8,000 hertz', sine(8000, RATE, RATE, 0.1), MOST_DIP.tone],
	] as const) {
		const files = [file, ...Array.from({ length: EARS }, () => new Float32Array(RATE / 10))];
		const ways = ['leaves', 'enters'].map((way) => ({ way, worst: 0, differs: 0 }));
		for (let d = 0; d < DIRECTIONS; d++) {
			const angle = (2 * Math.PI * d) / DIRECTIONS;
			const sketch = crowd(mixer, files, (i) => (i === 0 ? 1 : 0.2));
			sketch.table.set([5 * Math.sin(angle), 0, -5 * Math.cos(angle)], LAYOUT.places);
			mixer.panning(true);
			sketch.play(0.5);
			const powers = ways.map(() => new Float64Array(RATE * SETTLES));
			for (let k = 0; k < CHANGES; k++) {
				for (const [w, power] of powers.entries()) {
					for (let i = 1; i < files.length; i++)
						sketch.table[LAYOUT.levels + i] = w === 0 ? 4 : 0.2;
					const heard = sketch.play(SETTLES);
					for (let i = 0; i < power.length; i++)
						(power[i] as number) +=
							(heard[2 * i] as number) ** 2 + (heard[2 * i + 1] as number) ** 2;
				}
			}
			for (const [w, power] of powers.entries()) {
				const way = ways[w] as (typeof ways)[number];
				const { beyond, apart } = outside(power);
				way.worst = Math.max(way.worst, beyond);
				way.differs = Math.max(way.differs, apart);
			}
		}
		for (const { way, worst, differs } of ways) {
			check(`${name} changes places`, differs >= DIFFERS, `${differs.toFixed(2)} dB apart`);
			check(
				`the level of ${name} that ${way} the ear filters has no gap, as an ear follows it`,
				worst <= limit,
				`${worst.toFixed(2)} dB outside`,
			);
		}
	}
}

/** Runs the checks of a crowd of sounds. */
export function checkCrowd(mixer: NativeMixer): void {
	checkPlaces(mixer);
	checkTime(mixer);
	checkChange(mixer);
	checkDip(mixer);
	mixer.stop();
}
