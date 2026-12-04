// Reads the texture memory figures of engine.measure() before the sketch makes textures of known
// sizes, once they are all on the GPU, and once the sketch has destroyed them again.
import { createEngine, type TextureMemoryStats } from '@null3d/engine';
import { run } from './lib/result';

/** Seconds that each measurement runs: a few frames, so the newest frame has seen the step. */
const MEASURE_SECONDS = 0.25;

run('texture-memory', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const replies = new Map<string, (data: unknown) => void>();
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/texture-memory-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => replies.get(name)?.(data),
	});
	const ask = (name: string, reply: string) =>
		new Promise<unknown>((resolve) => {
			replies.set(reply, resolve);
			engine.postToSketch(name);
		});
	const figures = async (): Promise<TextureMemoryStats> => {
		const { textures } = await engine.measure(MEASURE_SECONDS);
		if (!textures) throw new Error('no frame published the texture figures during a measurement');
		return textures;
	};

	await engine.firstFrame;
	await engine.texturesResident;
	const before = await figures();
	const made = await ask('make', 'made');
	await engine.texturesResident;
	const after = await figures();
	await ask('destroy', 'destroyed');
	const destroyed = await figures();
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, made, before, after, destroyed };
});
