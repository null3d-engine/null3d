// Reads the middle pixel of a frame whose whole canvas is one image texture, waits for the upload
// to finish, takes the GPU away, and reads it again. With `keepTextureCopies` the map comes back,
// so the pixel keeps the map's magenta. Without it the texture draws with the material's color
// alone, so the pixel turns white. `?copies=on` and `?copies=off` set the option; without it the
// engine's default for the device runs. `?from=file` and `?from=progressive` load the map from a
// file, which the engine loads again after the loss, and `?from=light` a light map from its files.
// `?from=data` and `?from=wrong` make the map from data, which a function gives again. The pixel is
// read back through the engine each time. `?file=` names the map's file. `?twice` takes the GPU away
// a second time, once the next device draws.
// `?cache` takes the GPU away as the browser's back/forward cache does: the page sends the engine
// the `pagehide` and `pageshow` events of a page that the cache keeps and then shows again.
import { createEngine, type Engine, type EngineError } from '@null3d/engine';
import { framesDrawn } from './lib/measure';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
/** The most times the page doubles its wait for the map, so a slow runner still finds it. */
const DOUBLINGS = 3;

/** The middle pixel of a frame, as four bytes, read back through the engine. */
async function middlePixel(engine: Engine): Promise<number[]> {
	const { width, height, pixels } = await engine.captureFrame();
	const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
	return [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]] as number[];
}

/**
 * True for the map's magenta rather than the material's white: its green channel sits well below
 * its red and blue ones, where white's three channels agree. The map's magenta survives the tone
 * curve, which keeps green well below red and blue.
 */
function isMap(pixel: readonly number[]): boolean {
	const green = pixel[1] as number;
	return green + 40 < (pixel[0] as number) && green + 40 < (pixel[2] as number);
}

/**
 * Waits, measuring frames, until the middle pixel shows the map. A measurement is a frame at least,
 * and each waits twice as long as the one before, so a texture that uploads over several frames
 * still gets there.
 */
async function waitForMap(engine: Engine): Promise<number[]> {
	// A simulated loss destroys the device at once and returns, so a capture issued before the
	// engine has its replacement reads back from a device that is gone. It fails with "the GPU
	// device was lost during the readback (destroyed: Device was destroyed.)". A device that the
	// browser reclaims reports "unknown" where that one says "destroyed", so the word in the
	// message tells a loss the page asked for from one it did not. A frame drawn again means the
	// replacement is there to read back from.
	await framesDrawn(engine, 0.5);
	let pixel: number[] = [0, 0, 0, 0];
	let seconds = 0.25;
	for (let round = 0; round <= DOUBLINGS; round++) {
		await engine.measure(seconds);
		pixel = await middlePixel(engine);
		if (isMap(pixel)) return pixel;
		seconds *= 2;
	}
	return pixel;
}

run('map-loss', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const copies = params.get('copies');
	const sketch = new URL('./sketches/map-loss-sketch.ts', import.meta.url);
	const from = params.get('from');
	if (from !== null) sketch.searchParams.set('from', from);
	const file = params.get('file');
	if (file !== null) sketch.searchParams.set('file', new URL(file, location.href).href);
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		...(copies === null ? {} : { keepTextureCopies: copies === 'on' }),
	});
	let failure: EngineError | null = null;
	engine.onFailure((error) => {
		failure = error;
	});
	const sketchErrors: string[] = [];
	engine.onSketchError((error) => sketchErrors.push(error.message));
	const before = await waitForMap(engine);
	// A second of frames after the map appeared, so the frame that releases its image has run.
	await engine.measure(1);
	/** The frames that the engine drew while the page sat in the cache, which gives the GPU back. */
	let cachedFrames: number | null = null;
	let replacementReady: Promise<void> | undefined;
	if (params.has('twice'))
		replacementReady = new Promise((resolve) => {
			const off = engine.onGpuChange((state) => {
				if (state !== 'ready') return;
				off();
				resolve();
			});
		});
	if (params.has('cache')) {
		window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
		cachedFrames = (await engine.measure(0.5)).frames;
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
	} else engine.simulateGpuLoss();
	if (params.has('twice')) {
		await replacementReady;
		engine.simulateGpuLoss();
	}
	const after = await waitForMap(engine);
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		copies,
		before,
		after,
		cachedFrames,
		sketchErrors,
		code: (failure as EngineError | null)?.code ?? null,
	};
});
