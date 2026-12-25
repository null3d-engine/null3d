// The page that renders the sound scene in Chrome: the add-on's own page half, worklet and sketch
// half, over an offline audio context in the place of the browser's live one. The context stops at
// each frame of the scene, so the sketch's changes reach the mixer before the samples after them.
// tests/native/sound-chrome.ts serves it and takes the samples.

import { connectSound } from '../../packages/sound/src/page.ts';
import { createSound } from '../../packages/sound/src/sound.ts';
import {
	SCENE_HOST,
	SCENE_RATE,
	SCENE_STEP,
	SCENE_STEPS,
	SceneClock,
	type ScenePanning,
	SoundScene,
	sceneContext,
} from './sound-scene.ts';

/** The work of the page that the next samples wait for: loads, decodes and copies of the table. */
let waiting = 0;

/** Counts a promise as work until it settles. */
function count<T>(work: Promise<T>): Promise<T> {
	waiting++;
	const done = () => {
		waiting--;
	};
	work.then(done, done);
	return work;
}

const channel = new MessageChannel();
/** Runs the messages and the promises that wait, and returns once no counted work is left. */
async function settle(): Promise<void> {
	for (let quiet = 0; quiet < 4; quiet = waiting === 0 ? quiet + 1 : 0)
		await new Promise<void>((resolve) => {
			channel.port2.onmessage = () => resolve();
			channel.port1.postMessage(null);
		});
}

/** An offline context that tells the page half that it runs, as a live one does after a click. */
function offlineContext(): OfflineAudioContext {
	const context = new OfflineAudioContext(2, SCENE_STEPS * SCENE_STEP, SCENE_RATE);
	const suspend = context.suspend.bind(context);
	const resume = context.resume.bind(context);
	const decode = context.decodeAudioData.bind(context);
	return Object.defineProperties(context, {
		state: { get: () => 'running' },
		stopAt: { value: suspend },
		goOn: { value: resume },
		resume: { value: async () => {} },
		suspend: {
			value: async () => {
				throw new Error('the scene lets the sketch stand still');
			},
		},
		decodeAudioData: { value: (bytes: ArrayBuffer) => count(decode(bytes)) },
	});
}

/** Counts each copy of the table that goes to the worklet, until its reply says it has landed. */
class CountedWorkletNode extends AudioWorkletNode {
	constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
		super(context, name, options);
		const post = this.port.postMessage.bind(this.port);
		this.port.postMessage = (message: { type: string }, transfer: object = []) => {
			if (message.type === 'copy') waiting++;
			post(message, transfer);
		};
		this.port.addEventListener('message', (event) => {
			if (event.data.type === 'copy') waiting--;
		});
	}
}

/** Renders the scene and returns its stereo samples, left then right for each. */
async function render(panning: ScenePanning): Promise<Float32Array<ArrayBuffer>> {
	const context = offlineContext();
	const { stopAt, goOn } = context as unknown as {
		stopAt(time: number): Promise<void>;
		goOn(): Promise<void>;
	};
	const load = globalThis.fetch.bind(globalThis);
	const clock = new SceneClock();
	clock.install(globalThis);
	Object.assign(globalThis, {
		AudioContext: function AudioContext() {
			return context;
		},
		AudioWorkletNode: CountedWorkletNode,
		fetch: (file: string | URL) => count(load(String(file).replace(SCENE_HOST, '/files/'))),
	});
	const { context: sketch, time, toSketch } = sceneContext(panning);
	const scene = new SoundScene((listener) => createSound(sketch, { listener, capacity: 64 }));
	const page = connectSound({
		onStop: () => () => {},
		postToSketch: (type: string, data: unknown) => toSketch(type, data),
	} as never);
	await settle();
	await page.start();
	const timeOf = (step: number) => (step * SCENE_STEP) / SCENE_RATE;
	let stopped = stopAt(0);
	const rendered = context.startRendering();
	for (let step = 0; step < SCENE_STEPS; step++) {
		await stopped;
		time.now = timeOf(step);
		scene.frame(step);
		await settle();
		clock.run(time.now * 1000);
		await settle();
		if (step + 1 < SCENE_STEPS) stopped = stopAt(timeOf(step + 1));
		void goOn();
	}
	const result = await rendered;
	if (page.state !== 'on') throw new Error(`the page's sound is ${page.state}`);
	const stereo = new Float32Array(result.length * 2);
	for (const channel of [0, 1])
		for (const [i, sample] of result.getChannelData(channel).entries())
			stereo[2 * i + channel] = sample;
	return stereo;
}

const panning = new URLSearchParams(location.search).get('panning') as ScenePanning;
const post = globalThis.fetch.bind(globalThis);
render(panning).then(
	(stereo) => post('/samples', { method: 'POST', body: stereo }),
	(error: unknown) => post('/failed', { method: 'POST', body: String((error as Error).stack) }),
);
