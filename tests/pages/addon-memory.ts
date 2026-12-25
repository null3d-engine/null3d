// Runs the add-on memory sketch, which makes the things of one add-on and destroys them, round after
// round, and reports the bytes that the engine's meshes and textures held after each round, or the
// first failure that the engine heard. `?addon=` names the add-on.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The bytes that the engine held after each round, or what stopped the sketch. */
type Rounds = {
	meshes: number[];
	textures: number[];
	error?: string;
};

run('addon-memory', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/addon-memory-sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1, preset: 'low' });
	const rounds = await new Promise<Rounds>((resolve) => {
		// A failure can stop the frames that the sketch waits for, so it ends the test.
		engine.onFailure((error) =>
			resolve({ meshes: [], textures: [], error: `${error.code}: ${error.message}` }),
		);
		engine.onSketchMessage((name, data) => {
			if (name === 'done') resolve(data as Rounds);
		});
	});
	await engine.destroy();
	return rounds;
});
