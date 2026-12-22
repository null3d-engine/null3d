// Records the calls of the sound checks on this computer, so a device can make the same calls on the
// Android library. The checks' own code needs a JavaScript engine, and a device's shell has none.
// tests/native/sound-replay.cpp reads the calls, whose numbers and values must keep its order.

import type { SoundSpec, TableLayout } from '../../packages/sound/src/protocol.ts';
import { KINDS, type Mixer, type SoundCore, VALUES, VOICES } from './sound-library.ts';

/** A file of calls, each a number and then its values. */
export class Calls {
	private readonly parts: Uint8Array[] = [];

	private push(values: ArrayBufferView): this {
		this.parts.push(new Uint8Array(values.buffer, values.byteOffset, values.byteLength).slice());
		return this;
	}
	whole(...values: number[]): this {
		return this.push(Int32Array.from(values));
	}
	floats(...values: number[]): this {
		return this.push(Float32Array.from(values));
	}
	doubles(...values: number[]): this {
		return this.push(Float64Array.from(values));
	}
	list(values: Uint8Array | Int32Array | Float32Array): this {
		return this.whole(values.length).push(values);
	}
	sound(sound: SoundSpec): this {
		return this.whole(sound.id, KINDS[sound.kind], sound.first, sound.count)
			.whole(sound.positional ? 1 : 0)
			.floats(sound.near, sound.far)
			.whole(sound.muffle ? 1 : 0)
			.list(Int32Array.from(sound.voices));
	}
	bytes(): Uint8Array {
		return Buffer.concat(this.parts);
	}
}

/** A table's layout in the order that the Rust code takes it, and then its length. */
const slots = (at: TableLayout): [number[], number] => [
	[
		at.capacity,
		at.frame,
		at.volume,
		at.listenerAt,
		at.listenerTurn,
		at.places,
		at.levels,
		at.rates,
		at.tones,
	],
	at.length,
];

const hash = (from: number, value: number): number => Math.imul(from ^ value, 16777619);

/**
 * The Rust code of `core`, which also writes each call and the hash of each block to `calls`. With
 * `nudge`, the calls carry one level that differs by the smallest step of a float.
 */
export function recordCore(core: SoundCore, calls: Calls, nudge = false): SoundCore {
	let level = 0;
	let table: Float32Array = new Float32Array(0);
	let sent = new Int32Array(0);
	return {
		name: core.name,
		maxFrames: core.maxFrames,
		setup(voices, sampleRate) {
			calls.whole(0, voices).floats(sampleRate);
			core.setup(voices, sampleRate);
		},
		table(layout) {
			calls.whole(1, ...slots(layout)[0]);
			table = core.table(layout);
			level = layout.levels;
			sent = new Int32Array(table.length);
			return table;
		},
		add(sound) {
			calls.whole(3).sound(sound);
			core.add(sound);
		},
		remove(id) {
			calls.whole(4, id);
			core.remove(id);
		},
		ready(voice) {
			calls.whole(5, voice);
			core.ready(voice);
		},
		shot(voice) {
			calls.whole(6, voice);
			core.shot(voice);
		},
		render(frames) {
			const bits = new Int32Array(table.buffer, table.byteOffset, table.length);
			if (bits.some((value, i) => value !== sent[i])) {
				sent = bits.slice();
				const told = sent.slice();
				if (nudge) (told[level] as number)++;
				calls.whole(2).list(told);
			}
			const report = core.render(frames);
			let found = hash(0x811c9dc5, report);
			for (const [values, runs] of [
				[core.gains(), VOICES],
				[core.columns(), VOICES * VALUES],
			] as const) {
				const of = new Int32Array(values.buffer, values.byteOffset, values.length);
				for (let run = 0; run < runs; run++)
					for (let i = run * core.maxFrames; i < run * core.maxFrames + frames; i++)
						found = hash(found, of[i] as number);
			}
			calls.whole(7, frames, found);
			return report;
		},
		gains: () => core.gains(),
		columns: () => core.columns(),
	};
}

/** A mixer over `mixer` that also writes each call and its answer to `calls`. */
export function recordMixer(mixer: Mixer, calls: Calls): Mixer {
	const answered = <T>(value: T, answer: number | boolean): T => {
		calls.whole(Number(answer));
		return value;
	};
	const asked = (value: boolean): boolean => answered(value, value);
	return {
		get error() {
			return mixer.error;
		},
		start(sampleRate) {
			calls.whole(0, sampleRate);
			answered(mixer.start(sampleRate), true);
		},
		clip(file) {
			calls.whole(1).list(file);
			const found = mixer.clip(file);
			return answered(found, found?.clip ?? 0);
		},
		useTable(layout) {
			const [at, length] = slots(layout);
			calls.whole(2).list(Int32Array.of(...at, length));
			return asked(mixer.useTable(layout));
		},
		copyTable(table) {
			calls.whole(3).list(table);
			return asked(mixer.copyTable(table));
		},
		add(sound) {
			calls.whole(4).sound(sound);
			mixer.add(sound);
		},
		remove(id) {
			calls.whole(5, id);
			mixer.remove(id);
		},
		free(voice) {
			calls.whole(6, voice);
			mixer.free(voice);
		},
		loop(voice, clip, ...times) {
			calls.whole(7, voice, clip).doubles(...times);
			return asked(mixer.loop(voice, clip, ...times));
		},
		shot(voice, clip, ...times) {
			calls.whole(8, voice, clip).doubles(...times);
			return asked(mixer.shot(voice, clip, ...times));
		},
		fade(voice) {
			calls.whole(9, voice);
			return asked(mixer.fade(voice));
		},
		render(frames) {
			calls.whole(10, frames);
			const found = mixer.render(frames);
			return answered(found, found.runs);
		},
		panning(hrtf) {
			calls.whole(12, hrtf ? 1 : 0);
			mixer.panning(hrtf);
		},
		level: () => mixer.level(),
		stop() {
			calls.whole(11);
			mixer.stop();
		},
	};
}
