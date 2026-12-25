// Starts a first run that calibrates, whose sketch hosts an add-on feature with a setting of its
// own on each preset. Before the calibration, the engine builds the other presets' shaders ahead,
// and gives the add-on features each preset's settings for those frames. The page reports the
// preset that ran, each preset whose settings the feature was given for a frame built ahead, and the
// reading of the room that decided whether anything built ahead, once the calibration ended.
// The production build project runs it too, where the sketch's bundle holds a copy of the engine of
// its own beside the sketch worker's.
import { createEngine } from '@null3d/engine';
import { type BuildAheadResult, FOLLOWED_MESSAGE } from '../lib/build-ahead-checks';
import { run } from './lib/result';

run('build-ahead', async (): Promise<BuildAheadResult> => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const followed = new Set<string>();
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/build-ahead-sketch.ts', import.meta.url),
	});
	try {
		engine.onSketchMessage((name, data) => {
			if (name === FOLLOWED_MESSAGE) followed.add(data as string);
		});
		await engine.presetChecked;
		const tier = engine.capabilities.tier;
		// The engine builds WebGL2 programs ahead only with background compiles.
		const parallel =
			document
				.createElement('canvas')
				.getContext('webgl2')
				?.getExtension('KHR_parallel_shader_compile') ?? null;
		return {
			tier,
			preset: engine.mode.preset,
			from: engine.mode.presetCheck?.from ?? null,
			buildsAhead: tier !== 'webgl2' || parallel !== null,
			followed: [...followed].sort(),
			room: engine.mode.presetCheck?.times?.room ?? null,
		};
	} finally {
		await engine.destroy();
	}
});
