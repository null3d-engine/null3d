// Starts the engine with the sky layer light sketch, live, on the GPU tier that the URL's switches
// ask for, and captures the mirror sphere's middle and the rough sphere's front over three stretches
// of frames: before a sky layer arrives, with the layer installed, and after it is removed. Each
// capture also reports the stage of the stretch, so a test can tell when each place took the layer,
// with the engine's frame and a pixel of the sky itself. The page also reports the start's preset
// and path, and what the sketch draws with at the start and at the end of each stretch.
import { createEngine } from '@null3d/engine';
import { progress, run } from './lib/result';

const [WIDTH, HEIGHT] = [480, 270];
/** The camera's field of view and distance, and where the sketch puts each sphere. */
const FOV = 40;
const DISTANCE = 6;
const MIRROR: [number, number] = [-1.2, 0];
const ROUGH: [number, number] = [1.2, 0];
/** The captures of each stretch: enough for a map's refresh, its light, and a settle. */
const CAPTURES = 32;
/** A pixel of the sky alone, above the spheres, which the layer covers as soon as it draws. */
const SKY: [number, number] = [20, 20];
/** How long the page waits for the sketch to report what it draws with. */
const STATE_WAIT_MS = 5000;

/** The pixel of a point of the spheres' plane. */
function pixel([x, y]: [number, number]): [number, number] {
	const half = Math.tan(((FOV / 2) * Math.PI) / 180) * DISTANCE;
	const aspect = WIDTH / HEIGHT;
	return [
		Math.round(((x / (half * aspect) + 1) / 2) * WIDTH),
		Math.round(((1 - y / half) / 2) * HEIGHT),
	];
}

/** The mean color of the 5 x 5 pixels around `at`. */
function mean(pixels: Uint8Array, [px, py]: [number, number]): number[] {
	const sum = [0, 0, 0];
	for (let y = py - 2; y <= py + 2; y++)
		for (let x = px - 2; x <= px + 2; x++)
			for (let c = 0; c < 3; c++)
				sum[c] = (sum[c] as number) + (pixels[(y * WIDTH + x) * 4 + c] as number);
	return sum.map((s) => s / 25);
}

interface Capture {
	/** The stretch: 0 before any layer, 1 with one, 2 after it was removed. */
	stretch: number;
	frame: number;
	mirror: number[];
	rough: number[];
	/** The engine's frame that the capture read. */
	engineFrame: number;
	sky: number[];
}

run('sky-layer-light', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/sky-layer-light-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	await engine.firstFrame;
	await engine.presetChecked;
	progress('the first frame');
	const check = engine.mode.presetCheck;
	const start = {
		tier: engine.capabilities.tier,
		hdr: engine.capabilities.hdr,
		preset: engine.mode.preset,
		check: check
			? `${check.rounds.map((round) => `${round.preset} ${round.presentedFps.toFixed(1)}`).join(', ')} against ${check.targetFps}${check.reused ? ', reused' : ''}`
			: 'none',
		thread: `${engine.mode.renderThread}, ${engine.mode.latency}`,
	};
	const states: string[] = [];
	const state = async (when: string) => {
		const answer = await new Promise<unknown>((resolve) => {
			const off = engine.onSketchMessage((name, data) => {
				if (name !== 'state') return;
				clearTimeout(timer);
				off();
				resolve(data);
			});
			const timer = setTimeout(() => {
				off();
				resolve('no answer');
			}, STATE_WAIT_MS);
			engine.postToSketch('state');
		});
		states.push(`${when}: ${JSON.stringify(answer)}`);
	};
	await state('start');
	const frames: Capture[] = [];
	const capture = async (stretch: number, frame: number) => {
		const { width, height, pixels, frame: engineFrame } = await engine.captureFrame();
		if (width !== WIDTH || height !== HEIGHT) throw new Error(`a capture of ${width} x ${height}`);
		frames.push({
			stretch,
			frame,
			mirror: mean(pixels, pixel(MIRROR)),
			rough: mean(pixels, pixel(ROUGH)),
			engineFrame,
			sky: mean(pixels, SKY),
		});
		progress(`stretch ${stretch}, capture ${frame}`);
	};
	for (let k = 0; k < CAPTURES; k++) await capture(0, k);
	await state('before the layer');
	engine.postToSketch('layer');
	for (let k = 0; k < CAPTURES; k++) await capture(1, k);
	await state('with the layer');
	engine.postToSketch('clear');
	for (let k = 0; k < CAPTURES; k++) await capture(2, k);
	await state('after the layer');
	await engine.destroy();
	return { tier: engine.capabilities.tier, frames, start, states };
});
