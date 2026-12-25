// Plays the sound scene on the native mixer with no device, through the add-on's sketch half and its
// player for the native host, and returns the samples.

import type { NativeAudioHooks } from '../../packages/engine/src/host/types.ts';
import { CONNECT_MESSAGE } from '../../packages/sound/src/layout.ts';
import { NativePlayer } from '../../packages/sound/src/native-player.ts';
import { createSound } from '../../packages/sound/src/sound.ts';
import type { Mixer } from './sound-library.ts';
import {
	SCENE_RATE,
	SCENE_STEP,
	SCENE_STEPS,
	SceneClock,
	type ScenePanning,
	SoundScene,
	sceneContext,
	sceneFiles,
} from './sound-scene.ts';

const KINDS = ['loop', 'group', 'shot'] as const;

/** The host's hooks over the test's mixer. `heard` takes each voice that plays a clip. */
function hooksOver(mixer: Mixer, missing: number | undefined, heard: Set<number>) {
	const plays = (voice: number) => {
		heard.add(voice);
		return voice !== missing;
	};
	const hooks: NativeAudioHooks = {
		start: () => mixer.start(SCENE_RATE),
		table: (layout) => void mixer.useTable(layout),
		copy: (table) => mixer.copyTable(table),
		panning: (hrtf) => mixer.panning(hrtf),
		add: (id, kind, first, count, positional, near, far, muffle, voices) =>
			mixer.add({
				...{ id, kind: KINDS[kind] ?? 'loop', file: '', first, count },
				...{ positional, near, far, muffle, voices },
			}),
		remove: (id) => mixer.remove(id),
		free: (voice) => mixer.free(voice),
		loop: (voice, ...rest) => void (plays(voice) && mixer.loop(voice, ...rest)),
		shot: (voice, ...rest) => void (plays(voice) && mixer.shot(voice, ...rest)),
		fade: (voice) => mixer.fade(voice),
		async decode(bytes) {
			const clip = mixer.clip(new Uint8Array(bytes));
			if (!clip) throw new Error(mixer.error);
			return clip;
		},
		stats: () => ({ ...mixer.level(), underruns: 0, running: true, hrtf: false }),
	};
	return hooks;
}

/** The scene's samples, left then right for each, and the voices that play. */
export interface NativeRender {
	readonly samples: Float32Array;
	readonly voices: readonly number[];
}

/** Renders the scene with one way of panning. The voice `missing` plays nothing. */
export async function nativeRender(
	mixer: Mixer,
	panning: ScenePanning,
	missing?: number,
): Promise<NativeRender> {
	const files = sceneFiles();
	const { setTimeout, clearTimeout, fetch } = globalThis;
	const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
	const clock = new SceneClock();
	clock.install(globalThis);
	Object.assign(globalThis, {
		fetch: async (file: string) => {
			const bytes = files.get(file);
			return new Response(bytes ? Buffer.from(bytes) : null, { status: bytes ? 200 : 404 });
		},
	});
	const heard = new Set<number>();
	const samples = new Float32Array(SCENE_STEPS * SCENE_STEP * 2);
	try {
		const { context, time, toSketch } = sceneContext(panning);
		const scene = new SoundScene((listener) => createSound(context, { listener, capacity: 64 }));
		const player = new NativePlayer(hooksOver(mixer, missing, heard));
		player.take((data) => toSketch(CONNECT_MESSAGE, data));
		await settle();
		for (let step = 0; step < SCENE_STEPS; step++) {
			time.now = (step * SCENE_STEP) / SCENE_RATE;
			scene.frame(step);
			await settle();
			clock.run(time.now * 1000);
			await settle();
			samples.set(mixer.render(SCENE_STEP).samples, step * SCENE_STEP * 2);
		}
	} finally {
		Object.assign(globalThis, { setTimeout, clearTimeout, fetch });
		mixer.stop();
	}
	return { samples, voices: [...heard].sort((a, b) => a - b) };
}
