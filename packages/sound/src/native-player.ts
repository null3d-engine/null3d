// The native host's half of the add-on, in the place of the page's half. It takes the sketch's
// messages, loads each sound's file once, and tells the host's mixer which clip plays on which
// voice. The mixer is native code on the platform's audio thread, and it does the work of the
// browser's audio nodes and of the add-on's worklet.
//
// The sketch runs on the thread of this half, so the two share the table itself. This half hands
// the mixer a copy of it in each display frame, as the page does where it shares no memory. When the
// sketch's frames stop, the mixer fades every voice out and the host stops its output, and it starts
// the output again at a copy whose frame count has moved.
import type { NativeAudioHooks } from '@null3d/engine/host/services/audio';
import { logWarn } from '@null3d/engine/host/services/log';
import { fetch } from '@null3d/engine/host/services/network';
import {
	cancelFrame,
	clearTimeout,
	requestFrame,
	setTimeout,
} from '@null3d/engine/host/services/timers';
import { gaplessBounds, mp3Gapless } from './bounds';
import { type ConnectData, MAX_VOICES } from './layout';
import { loopOffset, RELEASE_MS, SHOT_DELAY, SHOT_SWAP_MS, type SoundPart } from './playback';
import type { Panning, SketchMessage, SoundSpec } from './protocol';

/** The host's number for each kind of sound. */
const KINDS = { loop: 0, group: 1, shot: 2 } as const;

/** A decoded file in the mixer, and the part of it that holds sound. */
interface Loaded extends SoundPart {
	readonly clip: number;
}

/** A voice that a sound owns, and the wait of a shot's play for the play it replaces to fade. */
interface PlayerVoice {
	readonly sound: SoundSpec;
	waiting: number | undefined;
}

/** Plays a sketch's sounds on the host's mixer. An app has one, which outlives each sound system. */
export class NativePlayer {
	private table: Float32Array | null = null;
	private readonly sounds = new Map<number, SoundSpec>();
	private readonly voices: (PlayerVoice | undefined)[] = new Array(MAX_VOICES);
	private readonly files = new Map<string, Promise<Loaded | null>>();
	/** True once the host's output is open, and false for good where the host could not open it. */
	private works: boolean | undefined;
	private copyFrame = 0;
	/** True while the quality preset asks for the ear filters. */
	private wantsHrtf = false;
	/** True once the app has had a sound that comes from a place. */
	private places = false;

	constructor(private readonly audio: NativeAudioHooks) {}

	/** Takes a sketch's sounds through the link that the page would open. */
	take(connect: (data: ConnectData) => void): void {
		const port = {
			postMessage: (message: SketchMessage) => this.receive(message),
			close: () => {},
		};
		connect({ port: port as unknown as MessagePort, box: { table: null } });
	}

	private receive(message: SketchMessage): void {
		switch (message.type) {
			case 'table':
				if (!this.open()) return;
				this.table = new Float32Array(message.buffer, 0, message.layout.length);
				this.audio.table(message.layout);
				this.pan(message.panning);
				if (this.copyFrame === 0) this.copyFrame = requestFrame(this.eachFrame);
				return;
			case 'add':
				this.add(message.sound);
				return;
			case 'remove':
				this.remove(message.id);
				return;
			case 'play':
				this.play(message.id, message.slot);
				return;
			case 'panning':
				this.pan(message.panning);
				return;
			case 'closed':
				// The sketch removed each of its sounds first, so every voice is fading already. With no
				// copy of a table to come, the mixer sees the frames stop, and the host stops its output.
				this.sounds.clear();
				this.table = null;
				if (this.copyFrame !== 0) cancelFrame(this.copyFrame);
				this.copyFrame = 0;
				return;
		}
	}

	/**
	 * Takes the preset's way of panning. The host makes its ear filters at the first call that asks for
	 * them and keeps them, so an app pays for them only once it has a sound that comes from a place.
	 */
	private pan(panning: Panning): void {
		this.wantsHrtf = panning === 'hrtf';
		if (this.works && this.places) this.audio.panning(this.wantsHrtf);
	}

	/** Opens the host's output at the first sound system, and says why when it cannot. */
	private open(): boolean {
		if (this.works === undefined) {
			try {
				this.audio.start();
				this.works = true;
			} catch (error) {
				this.works = false;
				logWarn(`null3D sound: the audio could not start: ${(error as Error).message}`);
			}
		}
		return this.works;
	}

	private readonly eachFrame = (): void => {
		this.copyFrame = requestFrame(this.eachFrame);
		this.copy();
	};

	/**
	 * Hands the mixer a copy of the table. Returns false while the output stands still, as it does
	 * once the sketch's frames stop, until a copy whose frame count has moved.
	 */
	private copy(): boolean {
		return this.table !== null && this.audio.copy(this.table);
	}

	private add(sound: SoundSpec): void {
		if (!this.works) return;
		this.sounds.set(sound.id, sound);
		if (sound.positional && !this.places) {
			this.places = true;
			if (this.wantsHrtf) this.audio.panning(true);
		}
		this.audio.add(
			sound.id,
			KINDS[sound.kind],
			sound.first,
			sound.count,
			sound.positional,
			sound.near,
			sound.far,
			sound.muffle,
			sound.voices,
		);
		for (const v of sound.voices) {
			this.drop(v);
			this.voices[v] = { sound, waiting: undefined };
		}
		const loading = this.load(sound.file);
		if (sound.kind === 'shot') return;
		void loading.then((loaded) => {
			if (!loaded) return;
			for (const [k, v] of sound.voices.entries())
				if (this.voices[v]?.sound === sound)
					this.audio.loop(v, loaded.clip, loaded.start, loaded.end, loopOffset(loaded, k, v));
		});
	}

	private remove(id: number): void {
		const sound = this.sounds.get(id);
		if (!sound) return;
		this.sounds.delete(id);
		this.audio.remove(id);
		setTimeout(() => {
			for (const v of sound.voices) {
				if (this.voices[v]?.sound !== sound) continue;
				this.drop(v);
				this.audio.free(v);
			}
		}, RELEASE_MS);
	}

	/** Forgets what voice `v` plays, with the play that waits for it. */
	private drop(v: number): void {
		const voice = this.voices[v];
		if (voice?.waiting !== undefined) clearTimeout(voice.waiting);
		this.voices[v] = undefined;
	}

	/**
	 * Starts one play of a shot's file on the voice of its slot. A play while the output stands still
	 * is dropped, since it would start late.
	 */
	private play(id: number, slot: number): void {
		const sound = this.sounds.get(id);
		const v = sound?.voices[slot];
		if (!sound || v === undefined) return;
		void this.load(sound.file).then((loaded) => {
			const voice = this.voices[v];
			// The mixer must read a play's values before it takes them, so a copy of the table goes first.
			if (!loaded || voice?.sound !== sound || !this.copy()) return;
			// A newer play takes the voice once the old one has faded, and the newest play wins.
			const start = () => this.audio.shot(v, loaded.clip, loaded.start, loaded.end, SHOT_DELAY);
			if (!this.audio.fade(v) && voice.waiting === undefined) {
				start();
				return;
			}
			if (voice.waiting !== undefined) clearTimeout(voice.waiting);
			voice.waiting = setTimeout(() => {
				voice.waiting = undefined;
				if (this.copy()) start();
			}, SHOT_SWAP_MS);
		});
	}

	/** Loads and decodes a file once, however many sounds play it. */
	private load(file: string): Promise<Loaded | null> {
		let loading = this.files.get(file);
		if (!loading) {
			loading = this.decode(file).catch((error: unknown) => {
				logWarn(`null3D sound: ${file} did not load: ${(error as Error).message}`);
				return null;
			});
			this.files.set(file, loading);
		}
		return loading;
	}

	private async decode(file: string): Promise<Loaded> {
		const response = await fetch(file);
		if (!response.ok) throw new Error(`the server answered ${response.status}`);
		const bytes = await response.arrayBuffer();
		const header = mp3Gapless(bytes);
		const { clip, frames, sampleRate, start, end } = await this.audio.decode(bytes);
		return { clip, ...((header && gaplessBounds(header, frames, sampleRate)) ?? { start, end }) };
	}
}
