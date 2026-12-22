// Builds the native sound mixer with no platform around it, as a library that Bun loads: the mixer
// and the WAV decoder of native/host, the add-on's Rust code from the engine's native library, and
// the C functions of sound.cpp.

import { dlopen, FFIType, ptr, toArrayBuffer } from 'bun:ffi';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SoundSpec, TableLayout } from '../../packages/sound/src/protocol.ts';
import { buildNative, run } from '../../tools/build-native.ts';
import { EAR_FILE_FLAG, MIXER_SOURCES } from '../../tools/lib/native-sound.ts';

const ROOT = join(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-sound');

const { bool, cstring, f32, f64, i32, pointer, u32, u64, void: none } = FFIType;

/** The sound add-on's Rust functions in the native library, as `native/host/sound_api.h` has them. */
const CORE = {
	n3d_sound_setup: { args: [u32, f32], returns: none },
	n3d_sound_table: { args: [u32, u32, u32, u32, u32, u32, u32, u32, u32], returns: pointer },
	n3d_sound_scratch: { args: [], returns: pointer },
	n3d_sound_add: { args: [i32, u32, u32, u32, u32, f32, f32, u32, u32], returns: none },
	n3d_sound_remove: { args: [i32], returns: none },
	n3d_sound_ready: { args: [u32], returns: none },
	n3d_sound_shot: { args: [u32], returns: none },
	n3d_sound_render: { args: [u32], returns: u32 },
	n3d_sound_gains: { args: [], returns: pointer },
	n3d_sound_columns: { args: [], returns: pointer },
	n3d_sound_max_frames: { args: [], returns: u32 },
	n3d_sound_max_table: { args: [], returns: u32 },
} as const;

const MIXER = {
	sound_test_error: { args: [], returns: cstring },
	sound_test_start: { args: [u32], returns: bool },
	sound_test_second_mixer: { args: [], returns: bool },
	sound_test_stop: { args: [], returns: none },
	sound_test_clip: { args: [pointer, u64, pointer], returns: u32 },
	sound_test_mp3_header: { args: [pointer, u64], returns: bool },
	sound_test_silent_frame: { args: [pointer, u64, pointer], returns: u64 },
	sound_test_cut_frame: { args: [pointer, u64, u64, u32, pointer, u64], returns: u64 },
	sound_test_decode: { args: [pointer, u64, u32, u32, pointer, u64], returns: u64 },
	sound_test_pan: { args: [pointer, pointer, u32, pointer], returns: none },
	sound_test_ears: { args: [pointer, pointer, u32], returns: none },
	sound_test_panning: { args: [bool], returns: none },
	sound_test_table: { args: [pointer], returns: bool },
	sound_test_copy: { args: [pointer, u64], returns: bool },
	sound_test_add: {
		args: [i32, u32, u32, u32, bool, f32, f32, bool, pointer, u32],
		returns: none,
	},
	sound_test_remove: { args: [i32], returns: none },
	sound_test_free: { args: [u32], returns: none },
	sound_test_loop: { args: [u32, u32, f64, f64, f64], returns: bool },
	sound_test_shot: { args: [u32, u32, f64, f64, f64], returns: bool },
	sound_test_fade: { args: [u32], returns: bool },
	sound_test_mute: { args: [bool], returns: none },
	sound_test_render: { args: [pointer, u64], returns: bool },
	sound_test_level: { args: [pointer], returns: none },
} as const;

/** The add-on's Rust code in one build: its functions and a view of any run of its memory. */
export interface SoundCore {
	readonly name: string;
	setup(voices: number, sampleRate: number): void;
	/** Takes the table's layout and returns the table. */
	table(layout: TableLayout): Float32Array;
	add(sound: SoundSpec): void;
	remove(id: number): void;
	ready(voice: number): void;
	shot(voice: number): void;
	render(frames: number): number;
	/** Every voice's gains, `maxFrames` for each voice. */
	gains(): Float32Array;
	/** Every voice's place, rate and cutoff, `maxFrames` for each value. */
	columns(): Float32Array;
	readonly maxFrames: number;
}

/** The mixer's number for each kind of sound. */
export const KINDS = { loop: 0, group: 1, shot: 2 } as const;
/** The delay of an MP3 decoder, in samples. */
export const MP3_DELAY = 529;
/** The most samples of one channel that a test file decodes to. */
const RATE_ROOM = 1 << 20;
/** The samples in one block of the mixer. */
const BLOCK = 128;
/** The most voices and the values of each voice besides its gain. */
export const VOICES = 32;
export const VALUES = 5;

type Call = (...args: number[]) => number;
/** The Rust functions by the part of their names that both builds share. */
type Calls = Readonly<Record<string, Call>>;

/** One build of the Rust code over its functions and the views that its addresses give. */
function soundCore(
	name: string,
	call: Calls,
	floats: (at: number, length: number) => Float32Array,
	ints: (at: number, length: number) => Int32Array,
): SoundCore {
	const of = (part: string): Call => {
		const found = call[part];
		if (!found) throw new Error(`the ${name} build of the sound code has no ${part}`);
		return found;
	};
	const maxFrames = of('max_frames')();
	return {
		name,
		setup: (voices, sampleRate) => void of('setup')(voices, sampleRate),
		table: (at) =>
			floats(
				of('table')(
					at.capacity,
					at.frame,
					at.volume,
					at.listenerAt,
					at.listenerTurn,
					at.places,
					at.levels,
					at.rates,
					at.tones,
				),
				at.length,
			),
		add(sound) {
			ints(of('scratch')(), VOICES).set(sound.voices);
			of('add')(
				sound.id,
				KINDS[sound.kind],
				sound.first,
				sound.count,
				sound.positional ? 1 : 0,
				sound.near,
				sound.far,
				sound.muffle ? 1 : 0,
				sound.voices.length,
			);
		},
		remove: (id) => void of('remove')(id),
		ready: (voice) => void of('ready')(voice),
		shot: (voice) => void of('shot')(voice),
		render: (frames) => of('render')(frames),
		gains: () => floats(of('gains')(), VOICES * maxFrames),
		columns: () => floats(of('columns')(), VOICES * VALUES * maxFrames),
		maxFrames,
	};
}

/** The functions of a build by the names that follow `prefix`. */
function callsAfter(prefix: string, functions: Record<string, unknown>): Calls {
	return Object.fromEntries(
		Object.entries(functions)
			.filter(([name]) => name.startsWith(prefix))
			.map(([name, call]) => [name.slice(prefix.length), call as Call]),
	);
}

/** The Rust code in the WebAssembly module that the add-on's worklet runs. */
export async function webSoundCore(): Promise<SoundCore> {
	const path = join(ROOT, 'packages/sound/dist/sound.wasm');
	const { instance } = await WebAssembly.instantiate(await Bun.file(path).arrayBuffer(), {});
	const memory = instance.exports.memory as WebAssembly.Memory;
	return soundCore(
		'WebAssembly',
		callsAfter('sound_', instance.exports),
		(at, length) => new Float32Array(memory.buffer, at, length),
		(at, length) => new Int32Array(memory.buffer, at, length),
	);
}

/** What a decoded file holds: its length in samples, its channels, and the bounds of its sound. */
export interface ClipFacts {
	readonly clip: number;
	readonly frames: number;
	readonly channels: number;
	readonly sampleRate: number;
	readonly start: number;
	readonly end: number;
}

type MixerCalls = ReturnType<typeof dlopen<typeof MIXER>>['symbols'];

/** The native mixer, which holds one mixer at a time. */
export class NativeMixer {
	constructor(private readonly calls: MixerCalls) {}

	/** Why the last call that can fail did. */
	get error(): string {
		return String(this.calls.sound_test_error());
	}
	/** Starts a new mixer, in place of the last one. */
	start(sampleRate: number): void {
		if (!this.calls.sound_test_start(sampleRate)) throw new Error(this.error);
	}
	stop(): void {
		this.calls.sound_test_stop();
	}
	/** True when a second mixer may live beside the first, which the mixer must refuse. */
	allowsSecond(): boolean {
		return this.calls.sound_test_second_mixer();
	}
	/** Decodes a WAV file into a clip, or returns null for one that the decoder refuses. */
	clip(file: Uint8Array): ClipFacts | null {
		const facts = new Float64Array(5);
		const clip = this.calls.sound_test_clip(ptr(file), file.length, ptr(facts));
		if (clip === 0) return null;
		const [frames, channels, sampleRate, start, end] = facts as unknown as number[];
		return { clip, frames, channels, sampleRate, start, end } as ClipFacts;
	}
	/** One channel of a WAV file at `sampleRate`, or null for a file that the decoder refuses. */
	decode(file: Uint8Array, sampleRate: number, channel = 0): Float32Array | null {
		const out = new Float32Array(RATE_ROOM);
		const frames = Number(
			this.calls.sound_test_decode(
				ptr(file),
				file.length,
				sampleRate,
				channel,
				ptr(out),
				out.length,
			),
		);
		if (frames > out.length) throw new Error('the test file is longer than the room for it');
		return frames === 0 ? null : out.slice(0, frames);
	}
	/** True when an MP3 file starts with the header that records its encoder's delay. */
	hasMp3Header(file: Uint8Array): boolean {
		return this.calls.sound_test_mp3_header(ptr(file), file.length);
	}
	/** A silent frame like an MP3 file's first one, or nothing for another format. */
	silentMp3Frame(frame: Uint8Array): Uint8Array {
		const out = new Uint8Array(frame.length);
		return out.slice(
			0,
			Number(this.calls.sound_test_silent_frame(ptr(frame), frame.length, ptr(out))),
		);
	}
	/** A phone's interleaved samples of a silent frame and `frames` more, without the silent one. */
	cutSilentMp3Frame(
		silent: Uint8Array,
		frames: number,
		channels: number,
		samples: Float32Array,
	): Float32Array {
		const held = samples.slice();
		const { sound_test_cut_frame: cut } = this.calls;
		return held.slice(
			0,
			Number(cut(ptr(silent), silent.length, frames, channels, ptr(held), held.length)),
		);
	}
	/** What each ear gets of a sound with these steady levels from a place, left then right. */
	pan(place: readonly number[], levels: readonly number[]): number[] {
		const ears = new Float32Array(2);
		this.calls.sound_test_pan(
			ptr(Float32Array.from(place)),
			ptr(Float32Array.from(levels)),
			levels.length,
			ptr(ears),
		);
		return [...ears];
	}
	/** What each ear hears in `blocks` blocks of a click from a place, through the ear filters. */
	ears(place: readonly number[], blocks: number): [Float32Array, Float32Array] {
		const frames = blocks * BLOCK;
		const heard = new Float32Array(2 * frames);
		this.calls.sound_test_ears(ptr(Float32Array.from(place)), ptr(heard), blocks);
		return [heard.subarray(0, frames), heard.subarray(frames)];
	}
	/** Pans by the ear filters, or by equal power. */
	panning(hrtf: boolean): void {
		this.calls.sound_test_panning(hrtf);
	}
	useTable(at: TableLayout): boolean {
		const slots = Uint32Array.of(
			at.capacity,
			at.frame,
			at.volume,
			at.listenerAt,
			at.listenerTurn,
			at.places,
			at.levels,
			at.rates,
			at.tones,
			at.length,
		);
		return this.calls.sound_test_table(ptr(slots));
	}
	copyTable(table: Float32Array): boolean {
		return this.calls.sound_test_copy(ptr(table), table.length);
	}
	add(sound: SoundSpec): void {
		const voices = Int32Array.from(sound.voices);
		this.calls.sound_test_add(
			sound.id,
			KINDS[sound.kind],
			sound.first,
			sound.count,
			sound.positional,
			sound.near,
			sound.far,
			sound.muffle,
			ptr(voices),
			voices.length,
		);
	}
	remove(id: number): void {
		this.calls.sound_test_remove(id);
	}
	free(voice: number): void {
		this.calls.sound_test_free(voice);
	}
	loop(voice: number, clip: number, start: number, end: number, offset: number): boolean {
		return this.calls.sound_test_loop(voice, clip, start, end, offset);
	}
	shot(voice: number, clip: number, start: number, end: number, delay: number): boolean {
		return this.calls.sound_test_shot(voice, clip, start, end, delay);
	}
	fade(voice: number): boolean {
		return this.calls.sound_test_fade(voice);
	}
	mute(muted: boolean): void {
		this.calls.sound_test_mute(muted);
	}
	/** The next `frames` stereo samples, and whether the sketch still runs. */
	render(frames: number): { samples: Float32Array; runs: boolean } {
		const samples = new Float32Array(frames * 2);
		return { samples, runs: this.calls.sound_test_render(ptr(samples), frames) };
	}
	/** What the mixer has played since the last reading. */
	level(): { frames: number; silentFrames: number; peak: number } {
		const out = new Float64Array(3);
		this.calls.sound_test_level(ptr(out));
		const [frames, silentFrames, peak] = out as unknown as [number, number, number];
		return { frames, silentFrames, peak };
	}
}

/** The calls that play a scene on the mixer. */
export type Mixer = Omit<
	NativeMixer,
	| 'allowsSecond'
	| 'decode'
	| 'hasMp3Header'
	| 'silentMp3Frame'
	| 'cutSilentMp3Frame'
	| 'pan'
	| 'ears'
	| 'mute'
>;

export type NativeSound = Awaited<ReturnType<typeof nativeSound>>;

/** Builds the mixer library for this computer and loads it, with the Rust code's own functions. */
export async function nativeSound() {
	const library = await buildNative();
	mkdirSync(OUT, { recursive: true });
	const path = join(OUT, process.platform === 'darwin' ? 'sound.dylib' : 'sound.so');
	await run([
		library.cxx,
		...['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-shared', '-fPIC'],
		...['-Inative/host', EAR_FILE_FLAG],
		'tests/native/sound.cpp',
		...MIXER_SOURCES,
		library.path,
		`-Wl,-rpath,${dirname(library.path)}`,
		...['-o', path],
	]);
	const mixer = new NativeMixer(dlopen(path, MIXER).symbols);
	const symbols = dlopen(library.path, CORE).symbols;
	const core = soundCore(
		'native',
		callsAfter('n3d_sound_', symbols),
		(at, length) => new Float32Array(toArrayBuffer(at as never, 0, length * 4)),
		(at, length) => new Int32Array(toArrayBuffer(at as never, 0, length * 4)),
	);
	return { mixer, core };
}
