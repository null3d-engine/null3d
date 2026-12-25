// Holds the native sound mixer and its WAV decoder to answers that are known without a browser.

import { tableLayout } from '../../packages/sound/src/layout.ts';
import type { SoundSpec } from '../../packages/sound/src/protocol.ts';
import { checkCrowd } from './sound-crowd.ts';
import { MP3_DELAY, type NativeMixer, type NativeSound } from './sound-library.ts';
import { type WavSamples, wavFile } from './sound-wav.ts';

export const RATE = 48_000;
const BLOCK = 128;
export const LAYOUT = tableLayout(32);
const TAU = Math.PI * 2;

export const SOUND: SoundSpec = {
	id: 1,
	kind: 'loop',
	file: '',
	first: 0,
	count: 1,
	voices: [0],
	positional: false,
	near: 0,
	far: 0,
	muffle: false,
};

let checks = 0;

export function check(what: string, passes: boolean, found: unknown = ''): void {
	checks++;
	if (!passes) throw new Error(`native sound: ${what}${found === '' ? '' : `, not ${found}`}`);
}

/** A sine of `hertz` for `frames` samples. */
export function sine(hertz: number, frames: number, rate = RATE, level = 0.5): Float32Array {
	return Float32Array.from(
		{ length: frames },
		(_, i) => level * Math.sin((TAU * hertz * i) / rate),
	);
}

/** The level of one channel of stereo samples, as its root mean square. */
function rms(samples: Float32Array, channel: number): number {
	let sum = 0;
	for (let i = channel; i < samples.length; i += 2) sum += (samples[i] as number) ** 2;
	return Math.sqrt(sum / (samples.length / 2));
}

/** A sketch that plays on the mixer: a table whose frame count each step raises. */
export class Sketch {
	readonly table = new Float32Array(LAYOUT.length);
	private readonly ints = new Int32Array(this.table.buffer);
	constructor(private readonly mixer: NativeMixer) {
		mixer.start(RATE);
		this.table[LAYOUT.volume] = 1;
		this.table[LAYOUT.listenerTurn + 3] = 1;
		this.table.fill(1, LAYOUT.levels, LAYOUT.length);
		check('takes a table', mixer.useTable(LAYOUT));
		check('takes a copy of it', mixer.copyTable(this.table));
	}
	/** Plays `seconds` of the sketch in callbacks of `frames` samples and returns the samples. */
	play(seconds: number, frames = 6 * BLOCK): Float32Array {
		const calls = Math.ceil((seconds * RATE) / frames);
		const out = new Float32Array(calls * frames * 2);
		for (let i = 0; i < calls; i++) {
			(this.ints[LAYOUT.frame] as number)++;
			this.mixer.copyTable(this.table);
			out.set(this.mixer.render(frames).samples, i * frames * 2);
		}
		return out;
	}
}

function checkDecoder(mixer: NativeMixer): void {
	const ramp = Float32Array.from({ length: 200 }, (_, i) => (i - 100) / 100);
	const down = ramp.map((value) => -value);
	const formats: readonly [WavSamples, number][] = [
		['pcm8', 1 / 127],
		['pcm16', 1 / 32767],
		['pcm24', 1 / 8388607],
		['pcm32', 1e-7],
		['float32', 0],
		['float64', 0],
	];
	for (const [samples, error] of formats) {
		const file = wavFile([ramp, down], RATE, samples);
		for (const [channel, sent] of [ramp, down].entries()) {
			const got = mixer.decode(file, RATE, channel);
			const most = got && Math.max(...got.map((value, i) => Math.abs(value - (sent[i] as number))));
			check(`${samples} channel ${channel} decodes`, most !== null && most <= error, most);
		}
		for (let length = 1; length < 44; length++)
			check(
				`a file cut after ${length} bytes is refused`,
				mixer.decode(file.slice(0, length), RATE) === null,
			);
	}
	const file = wavFile([ramp], RATE);
	const broken: readonly (readonly [string, number, number])[] = [
		['no channels', 22, 0],
		['more channels than its frames hold', 22, 3],
		['an unknown encoding', 20, 2],
		['12 bits', 34, 12],
		['a frame smaller than its samples', 32, 1],
	];
	for (const [what, at, value] of broken) {
		const copy = file.slice();
		copy[at] = value;
		check(`a file with ${what} is refused`, mixer.decode(copy, RATE) === null);
	}
	const wide = file.slice();
	wide.fill(0xff, 40, 44);
	check('a data size past the file ends at the file', mixer.decode(wide, RATE)?.length === 200);

	const parts = [0.1, 0.2, 0.3, 0.4, 0.05, 0.06].map((level) => new Float32Array(64).fill(level));
	const side = Math.SQRT1_2;
	const mixes: readonly [number, number, number][] = [
		[3, 0.1, 0.2],
		[4, 0.2, 0.3],
		[6, 0.1 + side * (0.3 + 0.05), 0.2 + side * (0.3 + 0.06)],
	];
	for (const [count, left, right] of mixes) {
		const file = wavFile(parts.slice(0, count), RATE, 'float32');
		const heard = [0, 1].map((channel) => mixer.decode(file, RATE, channel)?.[10] ?? 0);
		const far = Math.max(Math.abs((heard[0] ?? 0) - left), Math.abs((heard[1] ?? 0) - right));
		check(`${count} channels are mixed down to two`, far < 1e-6, heard.join(' and '));
	}

	for (const rate of [44_100, 22_050, 8000, 96_000]) {
		const hertz = 1000;
		const got = mixer.decode(wavFile([sine(hertz, rate, rate)], rate, 'float32'), RATE);
		check(`one second at ${rate} Hz gives a second of samples`, got?.length === RATE, got?.length);
		if (!got) continue;
		const ideal = sine(hertz, RATE);
		let most = 0;
		for (let i = 1000; i < RATE - 1000; i++)
			most = Math.max(most, Math.abs((got[i] as number) - (ideal[i] as number)));
		check(`a tone at ${rate} Hz keeps its shape and place`, most < 5e-4, most);
	}
	// The browser drops the part of a sample at the end of a resampled file.
	const whole = mixer.decode(wavFile([sine(440, 99_991, 44_100)], 44_100), RATE);
	check('a resampled length is rounded down', whole?.length === 108_833, whole?.length);
	const high = mixer.decode(wavFile([sine(30_000, 96_000, 96_000)], 96_000, 'float32'), RATE);
	const left = Math.max(...(high ?? []).slice(1000, 40_000).map(Math.abs));
	check('a tone above the new range goes silent', left < 1e-3, left);
}

/** The first frame of an MP3 file, with a header's name after its side data. */
function mp3Frame(name: string, firstVersion: boolean, mono: boolean): Uint8Array {
	const frame = new Uint8Array(417);
	frame.set([0xff, firstVersion ? 0xfb : 0xf3, 0x90, mono ? 0xc4 : 0x04]);
	const side = firstVersion ? (mono ? 17 : 32) : mono ? 9 : 17;
	frame.set(new TextEncoder().encode(name), 4 + side);
	return frame;
}

/** Checks which MP3 files have a header, and the silent frame that goes before one without. */
function checkMp3(mixer: NativeMixer): void {
	// A tag whose size needs two of its 7-bit bytes, with bytes inside that look like a frame.
	const tag = new Uint8Array(10 + 300).fill(0xff);
	tag.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 2, 44]);
	for (const firstVersion of [true, false])
		for (const mono of [true, false]) {
			const what = `an MP3 of version ${firstVersion ? 1 : 2}, ${mono ? 'mono' : 'stereo'},`;
			for (const name of ['Xing', 'Info']) {
				const frame = mp3Frame(name, firstVersion, mono);
				check(`${what} with ${name} has a header`, mixer.hasMp3Header(frame));
				const tagged = Uint8Array.from([...tag, ...frame]);
				check(`${what} with a tag and ${name} has a header`, mixer.hasMp3Header(tagged));
			}
			check(`${what} with no name has none`, !mixer.hasMp3Header(mp3Frame('', firstVersion, mono)));
		}
	const mp2 = mp3Frame('', true, false);
	mp2[1] = 0xfd;
	check('a file with no frame has no header', !mixer.hasMp3Header(new Uint8Array(64)));

	check('a frame of another layer has no silent one', mixer.silentMp3Frame(mp2).length === 0);
	// What a phone's decoder gives for a silent frame and two more: it cuts its delay from the start,
	// and may add as much silence to the end.
	for (const [firstVersion, length] of [
		[true, 1152],
		[false, 576],
	] as const)
		for (const channels of [1, 2]) {
			const what = `${channels} channels of ${length} samples a frame`;
			const frame = mp3Frame('', firstVersion, channels === 1).fill(0xaa, 4);
			const silent = mixer.silentMp3Frame(frame);
			const quiet = silent.every((byte, i) => byte === (i < 4 ? frame[i] : 0));
			check(`${what} get a silent frame`, silent.length === frame.length && quiet);
			const sound = Float32Array.from({ length: 2 * length * channels }, (_, i) => i + 1);
			const given = new Float32Array((3 * length - MP3_DELAY) * channels);
			given.set(sound, (length - MP3_DELAY) * channels);
			const padded = new Float32Array(given.length + MP3_DELAY * channels);
			padded.set(given);
			for (const samples of [given, padded]) {
				const got = mixer.cutSilentMp3Frame(silent, 2, channels, samples);
				const same = got.length === sound.length && got.every((v, i) => v === sound[i]);
				check(`${what} keep each sample after it`, same, got.length);
			}
		}
}

function checkPlay(mixer: NativeMixer): void {
	const tone = wavFile([sine(480, 4800)], RATE, 'float32');
	const silence = new Float32Array(1000);
	const padded = Float32Array.from([
		...silence,
		...sine(480, 4800).map((v) => v + 0.01),
		...silence,
	]);

	const still = new Sketch(mixer);
	check('a second mixer is refused', !mixer.allowsSecond());
	const facts = mixer.clip(wavFile([padded], RATE, 'float32'));
	check(
		'the silence at both ends of a file is found',
		facts?.start === 1000 / RATE && facts.end === 5800 / RATE,
		JSON.stringify(facts),
	);
	check('a layout past its table is refused', !mixer.useTable({ ...LAYOUT, tones: LAYOUT.length }));
	check('a table with no emitter is refused', !mixer.useTable({ ...LAYOUT, capacity: 0 }));
	check(
		'a copy of another length is refused',
		!mixer.copyTable(new Float32Array(LAYOUT.length + 1)),
	);
	check('a clip that does not exist starts no loop', !mixer.loop(0, 99, 0, 0, 0));
	check('a voice past the last starts no loop', !mixer.loop(32, facts?.clip ?? 0, 0, 0, 0));
	check('a voice with no play fades none', !mixer.fade(0));
	check(
		'a mixer with no sound is silent',
		still.play(0.1).every((value) => value === 0),
	);
	const quiet = mixer.level();
	check('silence counts as silent', quiet.frames > 0 && quiet.silentFrames === quiet.frames);

	/** Starts a sketch with one sound that loops the tone from a place, or in both ears. */
	const start = (place?: readonly [number, number, number]) => {
		const sketch = new Sketch(mixer);
		const clip = mixer.clip(tone)?.clip ?? 0;
		if (place) sketch.table.set(place, LAYOUT.places);
		mixer.add({ ...SOUND, positional: place !== undefined });
		check('a loop starts', mixer.loop(0, clip, 0, 0.1, 0));
		return sketch;
	};
	const whole = start().play(2, 6 * BLOCK);
	const settled = whole.subarray(whole.length - RATE);
	const [l, r] = [rms(settled, 0), rms(settled, 1)];
	check('a sound with no place is the same in both ears', l > 0.2 && l === r, `${l} and ${r}`);
	// Callbacks of any length give the samples of the same blocks.
	const odd = start();
	const first = odd.play(0.002, 96);
	check(
		'a short callback gives the first samples',
		first.every((v, i) => v === whole[i]),
	);

	const right = start([5, 0, 0]).play(2).slice(-RATE);
	check('a sound at the right is in the right ear', rms(right, 1) > 0.2 && rms(right, 0) < 1e-4);
	const left = start([-5, 0, 0]).play(2).slice(-RATE);
	check('a sound at the left is in the left ear', rms(left, 0) > 0.2 && rms(left, 1) < 1e-4);
	const ahead = start([0, 0, -5]).play(2).slice(-RATE);
	const [al, ar] = [rms(ahead, 0), rms(ahead, 1)];
	check('a sound ahead is the same in both ears', Math.abs(al / ar - 1) < 1e-5, al / ar);
	check(
		'a sound ahead is at half the power in each',
		Math.abs(al / l - Math.SQRT1_2) < 0.01,
		al / l,
	);

	const around = start([5, 0, 0]);
	mixer.panning(true);
	const beside = around.play(2).slice(-RATE);
	const [far, near] = [rms(beside, 0), rms(beside, 1)];
	check('the ear filters let a sound at the right reach both ears', far > 0.01, far);
	check('and make it louder in the right one', near > 1.5 * far, near / far);
	mixer.panning(false);
	const plain = around.play(2).slice(-RATE);
	check('the plain panning comes back', rms(plain, 1) > 0.2 && rms(plain, 0) < 1e-4);
	mixer.panning(true);
	mixer.remove(1);
	around.play(0.5);
	mixer.free(0);
	check(
		'a removed sound leaves nothing in the ear filters',
		around
			.play(0.5)
			.slice(-RATE / 2)
			.every((value) => value === 0),
	);

	const muted = start();
	muted.play(1);
	mixer.mute(true);
	check('a muted mixer goes silent', rms(muted.play(1).slice(-RATE / 2), 0) < 1e-4);
	mixer.mute(false);
	check('and sounds again', rms(muted.play(1).slice(-RATE / 2), 0) > 0.2);
	const hushed = new Sketch(mixer);
	mixer.mute(true);
	mixer.add({ ...SOUND });
	mixer.loop(0, mixer.clip(tone)?.clip ?? 0, 0, 0.1, 0);
	check(
		'a mixer that starts muted is silent',
		hushed.play(1).every((value) => value === 0),
	);
	mixer.mute(false);
	const loud = hushed.play(1);
	check('and sounds once it is unmuted', rms(loud.slice(-RATE / 2), 0) > 0.2);
	let stops = 0;
	for (let i = 0; i < 500; i++) if (!mixer.render(512).runs) stops++;
	check('a sketch whose frames stop is reported once', stops === 1, stops);
	check(
		'and is silent',
		mixer.render(512).samples.every((value) => Math.abs(value) < 1e-5),
	);
	mixer.remove(1);
	muted.play(1);
	mixer.free(0);
	check(
		'a removed sound stays silent',
		muted.play(0.5).every((value) => Math.abs(value) < 1e-5),
	);

	// A shot starts late by its delay, ends by itself, and fades at once when it is asked to.
	const shots = new Sketch(mixer);
	const shot = mixer.clip(wavFile([sine(480, RATE)], RATE, 'float32'))?.clip ?? 0;
	mixer.add({ ...SOUND, kind: 'shot' });
	shots.play(0.5);
	check('a shot starts', mixer.shot(0, shot, 0, 0.25, 0.02));
	const played = shots.play(0.5);
	let begins = 0;
	while (Math.abs(played[begins * 2] as number) < 1e-3) begins++;
	// The delay of the play and the limiter's look-ahead come before the first sample.
	check('a shot starts after its delay', Math.abs(begins - 960 - 288) < 8, begins);
	check('a shot ends by itself', rms(played.slice(-RATE * 0.2), 0) < 1e-4 && !mixer.fade(0));
	mixer.shot(0, shot, 0, 1, 0);
	shots.play(0.3);
	check('a shot that plays can fade', mixer.fade(0));
	const faded = shots.play(0.1);
	check('and is silent soon after', rms(faded.slice(-RATE * 0.04), 0) < 1e-3 && !mixer.fade(0));
	mixer.stop();
}

/** Runs every check on the native mixer and returns how many there were. */
export function checkMixer({ mixer }: NativeSound): number {
	checks = 0;
	checkDecoder(mixer);
	checkMp3(mixer);
	checkPlay(mixer);
	checkCrowd(mixer);
	return checks;
}
