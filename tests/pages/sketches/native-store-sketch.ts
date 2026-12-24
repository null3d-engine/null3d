// The saved games of a native app, under the test that tests/native/saves-android.ts runs. The app's
// global `__null3dTestPlan` names what one start does:
//   cases            runs the store's cases in the sketch and in a worker
//   write            saves one number after another until the app is killed
//   leave:<text>     saves the text when the player leaves, and returns no promise
//   chain:<text>     does the same with two saves, the second after the first has ended
//   twice:<text>     does the same with two saves of one name
//   worker:<text>    tells a worker to save the text when the player leaves, and returns at once
//   all:<text>:<port> saves the text and a picture when the player leaves, while a sound plays, a long
//                    sound file is converting and a request waits for the server at 127.0.0.1:<port>,
//                    which never answers. The sketch logs shown once a frame runs after it is ready.
//                    The picture is made-up bytes of a picture's size; nothing draws one
//   picture:<text>   logs whether the store holds the whole picture of that text
//   read             logs what the store holds
// The log names each answer after the word NULL3D_STORE.
import { defineSketch, type SketchContext } from '@null3d/engine';
import { nativeAudio } from '@null3d/engine/host/services/audio';
import { openStore } from '@null3d/engine/store';
import { createSound, type SoundListener } from '@null3d/sound';
import { wavFile } from '../../native/sound-wav.ts';
import { storeCases } from '../lib/store-cases';

/** The bytes of the picture, near the most that one value may take. */
const PICTURE_BYTES = 3_500_000;

const log = (word: string, value: unknown = '') =>
	console.log(`NULL3D_STORE ${word} ${JSON.stringify(value)}`);

/** Starts the worker that runs the cases, or saves a text when it is told to. */
const makeWorker = () =>
	new Worker(new URL('../native-store-worker.ts', import.meta.url), { type: 'module' });

function casesInWorker(): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const worker = makeWorker();
		worker.onmessage = ({ data }: MessageEvent<{ passed?: string[]; error?: string }>) => {
			if (data.passed) resolve(data.passed);
			else reject(new Error(`in the worker, ${data.error}`));
		};
		worker.postMessage('cases');
	});
}

interface PageDocument {
	visibilityState: string;
	addEventListener(type: string, listener: () => void): void;
}

/** Calls `save` at the moment when the player leaves, as a game does that keeps its progress then. */
function whenLeaving(save: () => void): void {
	const page = (globalThis as unknown as { document: PageDocument }).document;
	page.addEventListener('visibilitychange', () => {
		if (page.visibilityState === 'hidden') save();
	});
}

/** A picture's worth of bytes that differs for each text. */
function pictureOf(text: string): Uint8Array<ArrayBuffer> {
	const seed = [...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 65_521, 7);
	return Uint8Array.from({ length: PICTURE_BYTES }, (_, i) => (i * seed + (i >> 8)) & 255);
}

/** The length of a file whose conversion still runs when the player leaves, in seconds. */
const LONG_SECONDS = 400;

interface Busy {
	readonly state: { request: boolean; converting: boolean };
	/** True once the leaving hook is in place, so a shown frame comes after readiness. */
	ready: boolean;
	/** Lets the sound add-on advance its table in each frame. */
	updateSound(): void;
	/** Starts the long file's conversion as the player leaves. */
	convert(): void;
}

/**
 * Plays a quiet tone without end and opens a request that gets no answer. The long sound file's
 * conversion starts when the player leaves, and a conversion that the close cuts must not look to
 * the game like a broken file.
 */
function keepBusy(ctx: SketchContext, listener: SoundListener, waitUrl: string): Busy {
	const rate = 48_000;
	const tone = Float32Array.from(
		{ length: rate },
		(_, i) => Math.sin((i * Math.PI * 880) / rate) / 8,
	);
	const file = URL.createObjectURL(new Blob([wavFile([tone], rate, 'float32') as BlobPart]));
	const sound = createSound(ctx, { listener });
	sound.loop({ file, positional: false });
	const state = { request: true, converting: false };
	const ends = () => {
		state.request = false;
	};
	fetch(waitUrl).then(ends, ends);
	const long = wavFile([new Float32Array(44_100 * LONG_SECONDS)], 44_100, 'pcm16');
	return {
		state,
		ready: false,
		updateSound: () => sound.update(),
		convert: () => {
			state.converting = true;
			try {
				nativeAudio()
					?.decode(long.slice().buffer)
					.then(
						() => {
							state.converting = false;
						},
						(error: Error) => {
							state.converting = false;
							log('failed', `the long sound: ${error.message}`);
						},
					);
			} catch (error) {
				state.converting = false;
				log('failed', `the long sound: ${(error as Error).message}`);
			}
		},
	};
}

async function follow(plan: string, busy: Busy | undefined): Promise<void> {
	const [step = '', text = ''] = plan.split(':');
	if (step === 'cases') log('cases', { sketch: await storeCases(), worker: await casesInWorker() });
	const store = await openStore('progress');
	if (step === 'read') log('found', (await store.get('last')) ?? null);
	if (step === 'leave') whenLeaving(() => void store.set('last', text));
	if (step === 'chain')
		whenLeaving(() => {
			void store.set('first', text).then(() => store.set('last', text));
		});
	if (step === 'twice')
		whenLeaving(() => {
			void store.set('last', 'the older one');
			void store.set('last', text);
		});
	if (step === 'picture') {
		const held = await store.get('picture');
		const whole = pictureOf(text);
		log(
			'found',
			held instanceof Uint8Array &&
				held.length === whole.length &&
				whole.every((byte, i) => byte === held[i]),
		);
	}
	if (step === 'all') {
		if (!busy) throw new Error('the all plan has no sound and request to hold');
		const picture = pictureOf(text);
		whenLeaving(() => {
			busy.state.converting = true;
			log('held', { ...busy.state, sound: nativeAudio()?.stats().running === true });
			busy.convert();
			void store.set('last', text);
			void store.set('picture', picture);
		});
	}
	if (step === 'worker') {
		const worker = makeWorker();
		worker.postMessage('open');
		whenLeaving(() => worker.postMessage(text));
	}
	if (step === 'write')
		for (let number = Number((await store.get('last')) ?? 0) + 1; ; number += 1) {
			await store.set('last', `${number}`);
			log('kept', number);
		}
	if (busy) busy.ready = true;
	log('ready', plan);
}

export default defineSketch((ctx) => {
	const { scene } = ctx;
	scene.setBackground('#10141c');
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		position: [0, 0, 5],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const plan = (globalThis as { __null3dTestPlan?: string }).__null3dTestPlan ?? '';
	const [step = '', , port = ''] = plan.split(':');
	const busy = step === 'all' ? keepBusy(ctx, camera, `http://127.0.0.1:${port}/`) : undefined;
	follow(plan, busy).catch((error: Error) => log('failed', error.message));
	if (busy === undefined) return;
	let shown = false;
	return {
		onLateUpdate: () => {
			busy.updateSound();
			if (!shown && busy.ready) {
				shown = true;
				log('shown', plan);
			}
		},
	};
});
