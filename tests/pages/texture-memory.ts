// Reads the texture memory figures of engine.measure() before the sketch makes textures of known
// sizes, once they are all on the GPU, while the engine is paused, and once the sketch has destroyed
// them again.
import { createEngine, type TextureMemoryStats } from '@null3d/engine';
import { run } from './lib/result';

/** Seconds that each measurement runs: a few frames, so the newest frame has seen the step. */
const MEASURE_SECONDS = 0.25;
/** Measurements that the page takes, at most, until one holds a frame that published the figures. */
const MEASURE_ATTEMPTS = 20;
/**
 * Frames that the last measurements see after the sketch destroys its textures. The thread that
 * draws frees their GPU textures some frames later, and a software GPU draws few frames a second.
 */
const FRAMES_AFTER_DESTROY = 8;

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
	// A software GPU under load can draw no frame in a short measurement, which then gives null, so
	// the page measures again until a frame has published the figures.
	const figures = async (): Promise<TextureMemoryStats> => {
		let frames = 0;
		for (let attempt = 0; attempt < MEASURE_ATTEMPTS; attempt++) {
			const measurement = await engine.measure(MEASURE_SECONDS);
			if (measurement.textures) return measurement.textures;
			frames += measurement.frames;
		}
		throw new Error(`no frame published the texture figures in ${frames} frames`);
	};

	await engine.firstFrame;
	await engine.texturesResident;
	const before = await figures();
	const made = await ask('make', 'made');
	await engine.texturesResident;
	const after = await figures();
	// A paused engine runs no frame, so no frame publishes the figures during the measurement. A
	// frame already under way when the pause came may still publish.
	engine.setPaused(true);
	const pausedMeasurement = await engine.measure(MEASURE_SECONDS);
	const paused = { frames: pausedMeasurement.frames, textures: pausedMeasurement.textures };
	engine.setPaused(false);
	await ask('destroy', 'destroyed');
	let destroyed: TextureMemoryStats | null = null;
	for (let frames = 0; frames < FRAMES_AFTER_DESTROY; ) {
		const measurement = await engine.measure(MEASURE_SECONDS);
		frames += measurement.frames;
		destroyed = measurement.textures ?? destroyed;
	}
	if (!destroyed) throw new Error('no frame published the texture figures after the destroy');
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, made, before, after, paused, destroyed };
});
