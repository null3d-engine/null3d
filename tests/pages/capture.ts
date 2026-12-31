// Starts the engine with the boxes sketch, a still scene, in the thread mode and on the GPU tier
// that the URL's switches ask for, and reads a frame back both ways: its pixels with captureFrame,
// and a PNG file with capture. With ?hold=, both give the held frame. With ?lose as well, the GPU is
// lost before capture, which still gives the held frame, since the page keeps it, and the page
// reports the loss's error code. The image and more pixels are asked for at the same time. Then it
// stops the engine while a capture waits, and reports whether that capture ended, and the error code
// of a capture after the stop. With ?away, it takes the GPU away from a running engine and asks for a
// frame at some moments after that, and reports the share of each one's pixels that differ from the
// frame before the loss. With ?image, it reads the frame back only as a PNG file.
import { createEngine, type Engine, EngineError } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

/** How long a capture that waits may take to end once the engine has stopped, in milliseconds. */
const END_MS = 5000;

/** The moments after the loss at which the page asks for a frame, in milliseconds. */
const AWAY_MS = [0, 10, 30, 60, 120, 300];
/** How long the engine stays paused after a loss, so that no frame comes meanwhile, in milliseconds. */
const PAUSED_MS = 500;
/** The step of a channel from which two pixels differ. */
const STEP = 16;

/** The share of the pixels that differ between two frames. */
function difference(a: Uint8Array, b: Uint8Array): number {
	let differ = 0;
	for (let at = 0; at < a.length; at += 4)
		if ([0, 1, 2].some((c) => Math.abs((a[at + c] ?? 0) - (b[at + c] ?? 0)) > STEP)) differ++;
	return differ / (a.length / 4);
}

/**
 * The share of the pixels that differ from the frame before the loss, for a frame at each moment. The
 * last one is asked for in a paused engine, which has no newer frame until it goes on.
 */
async function framesWhileAway(engine: Engine): Promise<number[]> {
	const { pixels: before } = await engine.captureFrame();
	const differs = async () => difference(before, (await engine.captureFrame()).pixels);
	const ready = new Promise<void>((resolve) => {
		const off = engine.onGpuChange((state) => {
			if (state !== 'ready') return;
			off();
			resolve();
		});
	});
	engine.simulateGpuLoss();
	const shares = await Promise.all(
		AWAY_MS.map(async (wait) => {
			await new Promise((resolve) => setTimeout(resolve, wait));
			return differs();
		}),
	);
	// A slow software device must finish a frame before the second loss, or the loss rule
	// reads that frame as a hang at the lowest quality level and ends the engine.
	await ready;
	engine.setPaused(true);
	engine.simulateGpuLoss();
	setTimeout(() => engine.setPaused(false), PAUSED_MS);
	return [...shares, await differs()];
}

run('capture', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/boxes-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	// The first run's calibration can end with a switch of the preset, and bounce light is one frame
	// behind, so only a settled scene draws two frames alike.
	if (engine.mode.hold === null) await engine.settled;
	const asked = new URLSearchParams(location.search);
	if (asked.has('away')) {
		const away = await framesWhileAway(engine);
		await engine.destroy();
		return { away };
	}
	if (asked.has('image')) {
		const { size } = await engine.capture();
		await engine.destroy();
		return { size };
	}
	const frame = await engine.captureFrame();
	let lost: string | undefined;
	if (asked.has('lose')) {
		const failure = new Promise<string>((resolve) => engine.onFailure(({ code }) => resolve(code)));
		engine.simulateGpuLoss();
		lost = await failure;
	}
	const [image, beside] = await Promise.all([engine.capture(), engine.captureFrame()]);
	const waiting = engine.captureFrame().then(
		() => 'ended',
		() => 'ended',
	);
	await engine.destroy();
	const atStop = await Promise.race([
		waiting,
		new Promise<string>((resolve) => setTimeout(() => resolve('no answer'), END_MS)),
	]);
	const afterStop = await engine.capture().then(
		() => 'an image',
		(error: unknown) => (error instanceof EngineError ? error.code : String(error)),
	);
	return {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
		image: toBase64(new Uint8Array(await image.arrayBuffer())),
		imageType: image.type,
		beside: toBase64(beside.pixels),
		atStop,
		afterStop,
		lost,
	};
});
