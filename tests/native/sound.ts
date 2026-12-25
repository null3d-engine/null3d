// Checks the native sound against the web's, with no audio device. Run from the repository root,
// after a build of the WebAssembly files:
//   bun run test:native-sound
//   bun run test:native-sound --chrome    render the reference in Chrome again
//
// The first check sends one scripted scene through the two builds of the sound add-on's Rust code:
// the WebAssembly module that the worklet runs, and the native library that the mixer calls. Every
// gain, place, rate and cutoff of every voice must be equal bit for bit, in every frame of every
// block, and so must every report. The second check holds the mixer and the WAV decoder to known
// answers.
//
// The third check compares the mixed sound with Chrome's. Chrome renders the scene of sound-scene.ts
// with the add-on's own page code and worklet, and sound-reference.json keeps the level of each
// block and channel that it gave, so the check needs no browser. The native render has to fail the
// same rule with each voice missing in turn, with its channels swapped, and when it comes late. The
// same file keeps what Chrome's panner gives each ear from a list of places, most of them straight
// above or below the listener or a hair beside that, and the native panner must give the same.

import { join } from 'node:path';
import { tableLayout } from '../../packages/sound/src/layout.ts';
import type { SoundSpec } from '../../packages/sound/src/protocol.ts';
import { chromeRender } from './sound-chrome.ts';
import {
	type NativeSound,
	nativeSound,
	type SoundCore,
	VALUES,
	VOICES,
	webSoundCore,
} from './sound-library.ts';
import { checkMixer } from './sound-mixer.ts';
import { nativeRender } from './sound-native.ts';
import { checkEars, chromeEars, chromePanner, nativePanner, pannerFaults } from './sound-panner.ts';
import {
	blockLevels,
	compareLevels,
	MOST_APART,
	PRESETS,
	SCENE_RATE,
	type ScenePanning,
	SILENT_VOICE,
} from './sound-scene.ts';

const RATE = 48_000;
const STOPPED = 1;
const MOVING = 2;

/** The scripted scene's sounds: each kind, in both ears and from a place. */
const SOUNDS: readonly SoundSpec[] = [
	sound({
		id: 1,
		kind: 'loop',
		first: 0,
		count: 2,
		voices: [0, 1],
		near: 2,
		far: 40,
		muffle: true,
	}),
	sound({ id: 2, kind: 'loop', first: 2, count: 1, voices: [7], positional: false }),
	sound({ id: 3, kind: 'group', first: 3, count: 24, voices: [2, 3, 4, 5, 6], near: 1, far: 20 }),
	sound({ id: 4, kind: 'shot', first: 27, count: 4, voices: [8, 9, 10, 31], near: 3, far: 0 }),
];
/** The sound that takes the first sound's voices while they fade. */
const LATE = sound({ id: 5, kind: 'loop', first: 31, count: 2, voices: [1, 11], near: 4, far: 60 });

function sound(part: Partial<SoundSpec> & Pick<SoundSpec, 'id' | 'kind'>): SoundSpec {
	return {
		file: '',
		first: 0,
		count: 1,
		voices: [],
		positional: true,
		near: 1,
		far: 0,
		muffle: false,
		...part,
	};
}

/** The scene's length in blocks, and the blocks where its frame count stands still. */
const BLOCKS = 6000;
const STILL = [3600, 4300] as const;
/** The blocks for each step of the sketch, and the lengths of block that the scene renders. */
const STEP = 6;
const LENGTHS = [128, 128, 128, 128, 128, 1024, 37];

/** What the two builds gave: how many values were compared, and what the scene heard. */
interface Compared {
	blocks: number;
	values: number;
	unequal: number;
	first: string;
	heard: Set<number>;
	reports: number;
}

/**
 * Plays the scripted scene on both builds and compares every value of every block. `nudge` changes
 * one level of the second build's table by the smallest step of a float, after the scene's start.
 */
export function compareCores(a: SoundCore, b: SoundCore, nudge = false): Compared {
	const layout = tableLayout(64);
	const both = [a, b];
	const table = new Float32Array(layout.length);
	const ints = new Int32Array(table.buffer);
	for (const core of both) core.setup(VOICES, RATE);
	const tables = both.map((core) => core.table(layout));
	const result: Compared = {
		blocks: 0,
		values: 0,
		unequal: 0,
		first: '',
		heard: new Set(),
		reports: 0,
	};
	const tell = (act: (core: SoundCore) => void) => both.forEach(act);
	const set = (e: number, x: number, y: number, z: number, level: number, rate = 1, tone = 1) => {
		table.set([x, y, z], layout.places + 3 * e);
		table[layout.levels + e] = level;
		table[layout.rates + e] = rate;
		table[layout.tones + e] = tone;
	};
	table[layout.volume] = 1;
	for (const one of SOUNDS) tell((core) => core.add(one));
	for (const v of [0, 1, 7, 2, 3, 4, 5, 6]) tell((core) => core.ready(v));

	for (let block = 0; block < BLOCKS; block++) {
		if (block % STEP === 0) {
			const t = block / 375;
			if (block < STILL[0] || block >= STILL[1]) (ints[layout.frame] as number)++;
			// The listener walks and turns, and the volume moves.
			table.set([Math.sin(t) * 3, 1.6, t * 0.4], layout.listenerAt);
			table.set([0, Math.sin(t * 0.3), 0, Math.cos(t * 0.3)], layout.listenerTurn);
			table[layout.volume] = 0.75 + 0.25 * Math.sin(t * 0.9);
			set(0, 6 * Math.sin(t), 1, 6 * Math.cos(t), 0.8, 1 + 0.3 * Math.sin(t * 2), 0.5);
			set(1, -30 + 4 * t, 2, -5, 1, 0.5, 0.9);
			set(2, 0, 0, 0, 0.3 + 0.2 * Math.sin(t * 3), 1.02, 0.2 + 0.05 * t);
			for (let i = 0; i < 24; i++) {
				const turn = t * (0.5 + i * 0.07) + i * 1.7;
				const ring = 2 + (i % 8);
				set(3 + i, ring * Math.sin(turn), 1, ring * Math.cos(turn), 0.5, 1 + i * 0.01, 0.8);
			}
			for (let s = 0; s < 4; s++) set(27 + s, s * 4 - 6, 1, -3 - s, 1.5, 0.9 + s * 0.1, 0.7);
			set(31, 3, 0, -2, 0.9, 1.1, 0.6);
			set(32, -3, 0, -2, 0.9, 1 / 3, 0.4);
			// Values that are not numbers silence their emitters, or leave them at the file's own.
			if (block >= 1500 && block < 1560) {
				table[layout.places] = Number.NaN;
				table[layout.rates + 2] = Number.NaN;
				table[layout.levels + 1] = Number.POSITIVE_INFINITY;
			}
			for (const [k, target] of tables.entries()) {
				target.set(table);
				if (nudge && k === 1 && block >= 600) {
					const bits = new Int32Array(target.buffer, target.byteOffset, layout.length);
					(bits[layout.levels] as number)++;
				}
			}
		}
		if (block % 90 === 45) tell((core) => core.shot([8, 9, 10, 31][(block / 90) & 3] as number));
		if (block === 2400) tell((core) => core.remove(1));
		if (block === 2430) {
			tell((core) => core.add(LATE));
			tell((core) => core.ready(1));
			tell((core) => core.ready(11));
		}
		const frames = LENGTHS[block % LENGTHS.length] as number;
		const reports = both.map((core) => core.render(frames));
		const note = (what: string) => {
			result.unequal++;
			if (result.first === '') result.first = `block ${block}: ${what}`;
		};
		if (reports[0] !== reports[1]) note(`the reports are ${reports.join(' and ')}`);
		result.reports |= reports[0] as number;
		const compare = (runs: number, what: string, read: (core: SoundCore) => Float32Array) => {
			const [x, y] = both.map((core) => {
				const floats = read(core);
				return new Int32Array(floats.buffer, floats.byteOffset, floats.length);
			}) as [Int32Array, Int32Array];
			for (let run = 0; run < runs; run++) {
				for (let i = run * a.maxFrames; i < run * a.maxFrames + frames; i++) {
					result.values++;
					if (x[i] !== y[i]) note(`${what} ${run}, frame ${i % a.maxFrames}`);
				}
			}
		};
		compare(VOICES, 'the gain of voice', (core) => core.gains());
		compare(VOICES * VALUES, 'value', (core) => core.columns());
		const gains = a.gains();
		for (let v = 0; v < VOICES; v++)
			if ((gains[v * a.maxFrames + frames - 1] as number) > 1e-4) result.heard.add(v);
		result.blocks++;
	}
	return result;
}

/**
 * The level of each block and channel in Chrome's render of the scene with each way of panning, its
 * plain panner's values, and the levels that its ear filters give a click from each direction.
 */
interface Reference {
	readonly chrome: string;
	readonly levels: Readonly<Record<ScenePanning, readonly number[]>>;
	readonly panner: readonly number[];
	readonly ears: readonly number[];
}
/** Both ways of panning. */
export const PANNINGS = Object.keys(PRESETS) as ScenePanning[];
const REFERENCE = join(import.meta.dir, 'sound-reference.json');

/** How late the control's sound comes, in seconds. */
const LATE_BY = 0.1;

/** Renders the scene and the panners' places in Chrome and keeps the results as the reference. */
async function writeReference(): Promise<void> {
	let chrome = '';
	const levelsOf = async (panning: ScenePanning) => {
		const { samples, version } = await chromeRender(panning);
		chrome = version;
		return blockLevels(samples).map((level) => Number(level.toFixed(3)));
	};
	const levels = { plain: await levelsOf('plain'), hrtf: await levelsOf('hrtf') };
	const reference = { chrome, levels, panner: await chromePanner(), ears: await chromeEars() };
	await Bun.write(REFERENCE, `${JSON.stringify(reference satisfies Reference)}\n`);
}

/** Reads the levels that Chrome gave. */
export const readReference = async (): Promise<Reference> => Bun.file(REFERENCE).json();

/** Compares the native panner with Chrome's at each place, and its control. */
async function checkPanner({ mixer }: NativeSound): Promise<void> {
	const { panner, ears } = await readReference();
	const found = nativePanner(mixer);
	const faults = pannerFaults(panner, found);
	if (faults.length > 0)
		throw new Error(`the panner differs from Chrome's ${faults.length} times: ${faults[0]}`);
	const swapped = found.map((_, i) => found[i ^ 1] as number);
	if (pannerFaults(panner, swapped).length === 0)
		throw new Error("the comparison with Chrome's panner passes with swapped ears");
	console.log(
		`the panner: ${found.length / 2} sounds reach each ear as in Chrome, and swapped ears fail`,
	);
	console.log(checkEars(ears, mixer));
}

/** Compares the native mixer's render of the scene with Chrome's, and its controls. */
async function checkMixedSound({ mixer }: NativeSound, panning: ScenePanning): Promise<void> {
	const reference = await readReference();
	const levels = reference.levels[panning];
	const { samples, voices } = await nativeRender(mixer, panning);
	const found = compareLevels(levels, blockLevels(samples));
	const worst = `${found.worst.toFixed(3)} dB at ${found.worstAt}`;
	if (found.apart > 0)
		throw new Error(
			`${found.apart} of ${found.compared} blocks of the mixed sound are over ${MOST_APART} dB from Chrome's, the worst by ${worst}`,
		);
	console.log(
		`the mixed sound, ${panning} panning: ${found.compared} blocks of 20 ms, each channel, are within ${MOST_APART} dB of Chrome ${reference.chrome}; the worst is ${worst}, the mean ${found.mean.toFixed(4)} dB`,
	);

	const late = new Float32Array(samples.length);
	late.set(
		samples.subarray(0, samples.length - LATE_BY * SCENE_RATE * 2),
		LATE_BY * SCENE_RATE * 2,
	);
	const other = PANNINGS.find((one) => one !== panning) ?? panning;
	const controls: [string, Float32Array][] = [
		[`${other} panning`, (await nativeRender(mixer, other)).samples],
		['swapped channels', samples.map((_, i) => samples[i ^ 1] as number)],
		['a sound 100 ms late', late],
	];
	for (const voice of voices)
		if (voice !== SILENT_VOICE)
			controls.push([`no voice ${voice}`, (await nativeRender(mixer, panning, voice)).samples]);
	const caught = controls.map(([name, changed]) => {
		const { apart, worst } = compareLevels(levels, blockLevels(changed));
		if (apart === 0) throw new Error(`the comparison with Chrome passes with ${name}`);
		return `${name} ${apart} (${worst.toFixed(1)} dB)`;
	});
	console.log(`the blocks over the limit in each control: ${caught.join(', ')}`);
}

/** Runs every check. */
export async function checkSound(): Promise<void> {
	const web = await webSoundCore();
	const native = await nativeSound();
	if (web.maxFrames !== native.core.maxFrames) throw new Error('the builds hold other block sizes');

	const same = compareCores(web, native.core);
	if (same.unequal > 0)
		throw new Error(`the sound's Rust code differs in ${same.unequal} values; ${same.first}`);
	const expected = new Set([...SOUNDS, LATE].flatMap((one) => [...one.voices]));
	const unheard = [...expected].filter((v) => !same.heard.has(v));
	if (unheard.length > 0) throw new Error(`the scene never sounds voices ${unheard.join(', ')}`);
	if (same.reports !== (STOPPED | MOVING))
		throw new Error('the scene never reports both that its frames stop and that they move again');
	if (compareCores(web, native.core, true).unequal === 0)
		throw new Error('the comparison misses a level that differs by the smallest step of a float');
	console.log(
		`the sound's Rust code: ${same.values.toLocaleString('en')} values in ${same.blocks} blocks and ${same.heard.size} voices are equal bit for bit in WebAssembly and native code, and a changed level is found`,
	);

	const checks = checkMixer(native);
	console.log(`the native sound mixer: ${checks} checks pass`);
	await checkPanner(native);
	for (const panning of PANNINGS) await checkMixedSound(native, panning);
}

if (import.meta.main) {
	if (process.argv.includes('--chrome')) await writeReference();
	await checkSound();
}
