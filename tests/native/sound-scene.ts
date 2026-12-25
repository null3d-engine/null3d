// The scene that Chrome and the native mixer both play for the check of the mixed sound. It makes its
// sounds through the add-on's public calls and moves them on a clock of its own, so both play the
// same changes at the same samples. It holds the add-on's three kinds of sound, files at two rates
// and with one and two channels, a listener that turns, loud sounds that the limiter holds, shots
// that replace each other, and sounds that end.
//
// Two stretches hold one quiet sound each: a shot that a louder one replaces, and a loop that ends.
// No other voice sounds there, so no louder one can hide a difference.
//
// One loop plays at level zero from start to end. Chrome runs no worklet while no file plays, and for
// how many blocks changes from run to run. The worklet ranks a group's emitters every few blocks, so
// without the silent loop a group that starts after such a stretch differs between two runs of
// Chrome itself.

import type { SketchContext } from '@null3d/engine';
import type {
	Sound,
	SoundGroup,
	SoundListener,
	SoundLoop,
	SoundShot,
} from '../../packages/sound/src/sound.ts';
import { SCENE_RATE, wavFile } from './sound-wav.ts';

export { SCENE_RATE };
/** The samples between two frames of the scene: whole blocks of a mixer. */
export const SCENE_STEP = 768;
/** The scene's length in frames. */
export const SCENE_STEPS = 875;
/** The voice of the loop that plays at level zero, the first that the scene makes. */
export const SILENT_VOICE = 0;

const TAU = Math.PI * 2;

/** The folder of the scene's files, which no server has: each player serves them itself. */
export const SCENE_HOST = 'https://sound.test/';

/** A run of noise that is the same in every run, from -1 to 1. */
function noise(frames: number, seed: number): Float32Array {
	let state = seed;
	return Float32Array.from({ length: frames }, () => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) | 0;
		return state / 2 ** 31;
	});
}

/** A run of samples that `wave` gives at each time in seconds. */
function samples(seconds: number, rate: number, wave: (t: number, i: number) => number) {
	return Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => wave(i / rate, i));
}

/** The scene's files by address, as WAV bytes. */
export function sceneFiles(): Map<string, Uint8Array> {
	const address = (name: string): string => `${SCENE_HOST}${name}`;
	const tone = (t: number, hertz: number) => Math.sin(TAU * hertz * t);
	const [left, right] = [noise(44_100 * 2.5, 11), noise(44_100 * 2.5, 12)];
	const crackle = noise(48_000 * 2, 13);
	const chirps = [0, 0.31, 0.45, 0.8];
	return new Map([
		// Two channels at another rate than the output's, with silence at both ends.
		[
			address('wind.wav'),
			wavFile(
				[left, right].map((side) =>
					side.map((value, i) => (i < 900 || i > side.length - 700 ? 0 : value * 0.4)),
				),
				44_100,
			),
		],
		[
			address('engine.wav'),
			wavFile(
				[
					samples(
						1.7,
						SCENE_RATE,
						(t) =>
							0.3 * tone(t, 90) + 0.2 * tone(t, 450) + 0.15 * tone(t, 2300) + 0.1 * tone(t, 7100),
					),
				],
				SCENE_RATE,
				'pcm24',
			),
		],
		[
			address('bird.wav'),
			wavFile(
				[
					samples(1.1, 22_050, (t) => {
						const from = chirps.findLast((start) => start <= t) ?? 0;
						const past = t - from;
						return (
							0.02 + 0.6 * Math.exp(-past * 14) * Math.sin(TAU * (2200 * past + 3000 * past * past))
						);
					}),
				],
				22_050,
			),
		],
		[
			address('knock.wav'),
			wavFile(
				[
					samples(
						0.6,
						SCENE_RATE,
						(t, i) =>
							Math.exp(-t * 9) * (0.7 * tone(t, 320) + 0.25 * (crackle[i] as number)) + 0.01,
					),
				],
				SCENE_RATE,
				'float32',
			),
		],
		[
			address('blast.wav'),
			wavFile(
				[
					samples(0.9, SCENE_RATE, (t, i) => Math.exp(-t * 3) * (crackle[i] as number) * 0.95),
					samples(0.9, SCENE_RATE, (t) => Math.exp(-t * 3) * tone(t, 140) * 0.95),
				],
				SCENE_RATE,
			),
		],
	]);
}

/** The clock that the scene's timers and frame callbacks follow, in place of the host's own. */
export class SceneClock {
	private now = 0;
	private next = 1;
	private readonly timers = new Map<number, { at: number; run: () => void }>();
	private frames = new Map<number, (time: number) => void>();

	/** Puts this clock in the place of the timers of `host`. */
	install(host: object): void {
		Object.assign(host, {
			setTimeout: (run: () => void, wait = 0) => {
				this.timers.set(this.next, { at: this.now + wait, run });
				return this.next++;
			},
			clearTimeout: (id: number) => this.timers.delete(id),
			requestAnimationFrame: (run: (time: number) => void) => {
				this.frames.set(this.next, run);
				return this.next++;
			},
			cancelAnimationFrame: (id: number) => this.frames.delete(id),
		});
	}

	/** Moves the clock to `now` in milliseconds and runs what is due: timers, then one frame. */
	run(now: number): void {
		this.now = now;
		for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
			if (timer.at > now || !this.timers.delete(id)) continue;
			timer.run();
		}
		const frames = this.frames;
		this.frames = new Map();
		for (const run of frames.values()) run(now);
	}
}

/** The scene's quality preset for each way of panning: by equal power, and by the ear filters. */
export const PRESETS = { plain: 'medium', hrtf: 'high' } as const;
export type ScenePanning = keyof typeof PRESETS;

/** What a sketch's context holds that the add-on reads, and the way to its page messages. */
export function sceneContext(panning: ScenePanning) {
	const handlers = new Set<(type: string, data: unknown) => void>();
	const time = { now: 0 };
	const context = {
		time,
		page: {
			onMessage(handler: (type: string, data: unknown) => void) {
				handlers.add(handler);
				return () => handlers.delete(handler);
			},
		},
		quality: { preset: PRESETS[panning], onChange: () => () => {} },
	} as unknown as SketchContext;
	return {
		context,
		time,
		toSketch(type: string, data: unknown): void {
			for (const handler of [...handlers]) handler(type, data);
		},
	};
}

/** The steps at which a time in seconds falls. */
const stepOf = (seconds: number): number => Math.round((seconds * SCENE_RATE) / SCENE_STEP);

/** The second at which the scene's first loops end, the engine's with them. */
export const FIRST_SOUNDS_END = 6;

/** The scene, over the sounds of one `createSound`. */
export class SoundScene {
	/** The listener's place and the way it faces, as a quaternion about the vertical. */
	readonly at: [number, number, number] = [0, 1.6, 0];
	readonly turn: [number, number, number, number] = [0, 0, 0, 1];
	/** The place of the engine's sound, which circles until the scene's first sounds end. */
	readonly engineAt: [number, number, number] = [0, 1, 0];
	private readonly sound: Sound;
	private wind: SoundLoop;
	private engine: SoundLoop;
	private birds: SoundGroup;
	private readonly knock: SoundShot;
	private readonly blast: SoundShot;
	private readonly quiet: SoundShot;

	/** Makes the scene's sounds in `make`'s system, from the files in `folder`. */
	constructor(
		make: (listener: SoundListener) => Sound,
		private readonly folder = SCENE_HOST,
	) {
		const address = (name: string): string => `${folder}${name}`;
		const sound = make({
			getWorldPosition: (out) => Object.assign(out, this.at),
			getWorldQuaternion: (out) => Object.assign(out, this.turn),
		});
		this.sound = sound;
		sound.loop({ file: address('engine.wav'), positional: false, level: 0 });
		this.wind = sound.loop({ file: address('wind.wav'), positional: false, level: 0.12 });
		this.engine = sound.loop({ file: address('engine.wav'), near: 2, far: 40, level: 0.5 });
		this.birds = sound.group({
			file: address('bird.wav'),
			count: 9,
			voices: 3,
			near: 2,
			far: 30,
		});
		this.knock = sound.shot({ file: address('knock.wav'), near: 2, far: 50, voices: 2 });
		this.blast = sound.shot({ file: address('blast.wav'), near: 4, far: 80, voices: 3 });
		this.quiet = sound.shot({ file: address('knock.wav'), near: 2, far: 50, voices: 1 });
	}

	/** Makes the changes of frame `step`. */
	frame(step: number): void {
		const t = (step * SCENE_STEP) / SCENE_RATE;
		const { at, turn, birds } = this;
		const is = (seconds: number) => step === stepOf(seconds);
		at[0] = 2 * Math.sin(t * 0.7);
		at[2] = 2 * Math.cos(t * 0.5);
		turn[1] = Math.sin(t * 0.35);
		turn[3] = Math.cos(t * 0.35);
		this.sound.setVolume(0.9 + 0.1 * Math.sin(t * 1.3));
		this.engineAt[0] = 9 * Math.sin(t * 1.1);
		this.engineAt[2] = 9 * Math.cos(t * 1.1) - 3;
		this.engine.setPosition(...this.engineAt);
		this.engine.setRate(1 + 0.25 * Math.sin(t * 1.9));
		this.engine.setTone(0.75 + 0.25 * Math.cos(t * 0.8));
		this.wind.setLevel(0.1 + 0.04 * Math.sin(t * 2.2));
		for (let i = 0; i < birds.count; i++) {
			const angle = i * 2.4 + t * (0.3 + 0.05 * i);
			const ring = 3 + i * 1.9;
			birds.setPosition(i, ring * Math.sin(angle), 2 + (i % 3), ring * Math.cos(angle));
			birds.setLevel(i, 0.7);
			birds.setRate(i, 0.9 + i * 0.03);
		}

		// Everything at once, with shots that take their turns on their voices.
		if (t < 4 && step % 37 === 20)
			this.knock.play(4 * Math.sin(step), 1, 4 * Math.cos(step), 0.8, 1.1);
		// Loud sounds that sum past full scale, which the limiter holds.
		for (const [k, when] of [4, 4.1, 4.2, 4.9, 5.1].entries())
			if (is(when)) this.blast.play(k * 2 - 4, 1.6, -3, 1.6, 0.9 + k * 0.05);
		if (is(FIRST_SOUNDS_END)) {
			this.wind.destroy();
			this.engine.destroy();
			this.birds.destroy();
		}
		// One voice alone: a quiet play that a louder one replaces while it still sounds, then a loud
		// play that a quiet one replaces, each from another side, then two plays in one wait.
		if (is(7)) this.quiet.play(-6, 1.6, 0, 0.03);
		if (is(7.15)) this.quiet.play(6, 1.6, 0, 1, 1.4);
		if (is(8)) this.quiet.play(0, 1.6, -6, 1);
		if (is(8.12)) this.quiet.play(-6, 1.6, -2, 0.04, 0.8);
		if (is(8.8)) this.quiet.play(5, 1.6, 3, 0.5);
		if (is(8.9)) this.quiet.play(5, 1.6, 3, 0.9, 2);
		if (is(8.928)) this.quiet.play(-5, 1.6, 3, 0.3, 1.2);
		// One loop alone, which ends while it sounds.
		if (is(10))
			this.engine = this.sound.loop({ file: `${this.folder}engine.wav`, level: 0.6, near: 3 });
		if (is(11)) this.engine.destroy();
		// New sounds on the voices that the first ones freed.
		if (is(12)) {
			this.wind = this.sound.loop({
				file: `${this.folder}wind.wav`,
				level: 0.5,
				position: [3, 1, -4],
			});
			this.birds = this.sound.group({
				file: `${this.folder}bird.wav`,
				count: 9,
				voices: 3,
				near: 4,
			});
		}
		this.sound.update();
	}
}

/** The samples in one block of the comparison, and the level under which a block counts as silent. */
export const LEVEL_BLOCK = SCENE_RATE * 0.02;
export const SILENT_LEVEL = -60;
/**
 * How far two levels of one block may lie apart, in decibels. The ear filters come nearest to it where
 * one shot replaces another. There, Chrome's panner sometimes works one block more than the rule for a
 * resting voice gives, and the new shot's first fade starts from a slightly other place. Why Chrome
 * does so is not known.
 */
export const MOST_APART = 1;

/** The level in decibels of each block of stereo samples, left then right for each block. */
export function blockLevels(stereo: Float32Array): number[] {
	const levels: number[] = [];
	for (let from = 0; from + LEVEL_BLOCK * 2 <= stereo.length; from += LEVEL_BLOCK * 2) {
		for (const channel of [0, 1]) {
			let sum = 0;
			for (let i = channel; i < LEVEL_BLOCK * 2; i += 2) sum += (stereo[from + i] as number) ** 2;
			levels.push(Math.max(-200, 10 * Math.log10(sum / LEVEL_BLOCK)));
		}
	}
	return levels;
}

/** How two runs of block levels compare, over the blocks where either one is not silent. */
export interface LevelComparison {
	/** The blocks and channels that were compared. */
	readonly compared: number;
	/** How many lie further apart than the check allows. */
	readonly apart: number;
	readonly worst: number;
	/** The time of the worst block in seconds, and its channel. */
	readonly worstAt: string;
	readonly mean: number;
}

export function compareLevels(
	reference: readonly number[],
	found: readonly number[],
): LevelComparison {
	if (reference.length !== found.length)
		throw new Error(`the runs hold ${reference.length} and ${found.length} levels`);
	let compared = 0;
	let apart = 0;
	let worst = 0;
	let worstAt = '';
	let sum = 0;
	for (const [i, level] of reference.entries()) {
		const other = found[i] as number;
		if (Math.max(level, other) <= SILENT_LEVEL) continue;
		const difference = Math.abs(level - other);
		compared++;
		sum += difference;
		if (difference > MOST_APART) apart++;
		if (difference <= worst) continue;
		worst = difference;
		worstAt = `${((i >> 1) * 0.02).toFixed(2)} s ${i % 2 === 0 ? 'left' : 'right'}`;
	}
	return { compared, apart, worst, worstAt, mean: sum / compared };
}
