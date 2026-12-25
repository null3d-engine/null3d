// Starts the engine with the boxes sketch, a still scene, in the thread mode and on the GPU tier
// that the URL's switches ask for, and reads a frame back both ways: its pixels with captureFrame,
// and a PNG file with capture. With ?hold=, both give the held frame. With ?lose as well, the GPU is
// lost before capture, which still gives the held frame, since the page keeps it, and the page
// reports the loss's error code. The image and more pixels are asked for at the same time. Then it
// stops the engine while a capture waits, and reports whether that capture ended, and the error code
// of a capture after the stop. With ?image, it reads the frame back only as a PNG file.
import { createEngine, EngineError } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

/** How long a capture that waits may take to end once the engine has stopped, in milliseconds. */
const END_MS = 5000;

run('capture', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/boxes-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	if (engine.mode.hold === null) await engine.firstFrame;
	const asked = new URLSearchParams(location.search);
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
