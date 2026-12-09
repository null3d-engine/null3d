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
/**
 * The captures of each stretch: enough for a map's refresh, the blend of its levels into the map,
 * and a settle. A refresh and its blend take 20 frames each, and a capture can take more than one
 * of the engine's frames, so a stretch spans well over 40 frames.
 */
const CAPTURES = 48;
/** A pixel of the sky alone, above the spheres, which the layer covers as soon as it draws. */
const SKY: [number, number] = [20, 20];
/** How long the page waits, after its last capture, for the sketch's answers about what it draws with. */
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
	// The page asks for the sketch's state without waiting for it, so the captures and the layer's
	// arrival keep their timing. The sketch takes its messages in order, so each answer shows its
	// state just before the message that follows it, and the page waits for the answers at the end.
	const states: string[] = [];
	let asked = 0;
	let allAnswered = () => {};
	const offState = engine.onSketchMessage((name, data) => {
		if (name !== 'state') return;
		states.push(JSON.stringify(data));
		if (states.length === asked) allAnswered();
	});
	const state = (when: string) => {
		asked++;
		engine.postToSketch('state', when);
	};
	state('start');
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
	state('before the layer');
	engine.postToSketch('layer');
	for (let k = 0; k < CAPTURES; k++) await capture(1, k);
	state('with the layer');
	engine.postToSketch('clear');
	for (let k = 0; k < CAPTURES; k++) await capture(2, k);
	state('after the layer');
	if (states.length < asked)
		await new Promise<void>((resolve) => {
			allAnswered = resolve;
			setTimeout(resolve, STATE_WAIT_MS);
		});
	offState();
	if (states.length < asked) states.push(`${asked - states.length} of ${asked} without an answer`);
	await engine.destroy();
	return { tier: engine.capabilities.tier, frames, start, states };
});
