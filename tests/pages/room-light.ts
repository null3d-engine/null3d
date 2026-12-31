// Checks that no frame draws the scene without an environment's light: the built-in room, or with
// ?source=<address> an HDR file that the engine reads and filters at load. The sketch
// (sketches/room-light-sketch.ts) draws a metal sphere with no light on black. The page captures
// that dark frame first, then asks the sketch for the environment during play, and captures the
// newest frame again and again while the map is made. The sketch sets the environment and a blue
// background in the same step, so a capture with the blue background is a frame that uses it.
//
// The page asks for MSAA, and the new lighting can then move the anti-aliasing once: in
// compatibility mode the engine measures the
// bounce light again before it trades FXAA for MSAA, which changes how edges look. So the page
// keeps capturing until the engine says its anti-aliasing has settled, and then captures a number
// of frames after that moment. Each frame after it should match the steady frame at the end. Each
// frame that uses the environment before it should match the steady frame away from edges. The
// page reports how many captures had each background, how far each blue one lay from the steady
// frame, and how long the environment took: until it resolved, and until the first frame that
// uses it.
import { createEngine } from '@null3d/engine';
import { CHANNEL_STEP, changedPixels, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

/** The captures with the blue background that the page takes after the anti-aliasing settled. */
const BLUE_FRAMES = 10;
/**
 * The step in any channel, in 8-bit levels, between a pixel and one beside it that marks an edge,
 * whose look depends on the anti-aliasing mode.
 */
const EDGE_STEP = 8;
/**
 * The longest the page waits for the environment to resolve, and then for its frames. A software
 * GPU on a busy machine takes many seconds for the map's frame, and for each capture.
 */
const SET_LIMIT_MS = 60_000;
const FRAMES_LIMIT_MS = 120_000;

/** True when the frame's top left pixel is the blue background, which comes with the room. */
const isBlue = ({ pixels }: Frame) => (pixels[2] as number) > (pixels[0] as number) + 40;

/** True for each pixel within one pixel of a step of more than `EDGE_STEP` in `frame`. */
function edges({ width, height, pixels }: Frame): Uint8Array {
	const near = new Uint8Array(width * height);
	const step = (a: number, b: number) => {
		for (let c = 0; c < 3; c++)
			if (Math.abs((pixels[4 * a + c] as number) - (pixels[4 * b + c] as number)) > EDGE_STEP)
				return true;
		return false;
	};
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const at = y * width + x;
			const right = x + 1 < width && step(at, at + 1);
			const below = y + 1 < height && step(at, at + width);
			if (!right && !below) continue;
			for (let dy = -1; dy <= 2; dy++)
				for (let dx = -1; dx <= 2; dx++) {
					const [nx, ny] = [x + dx, y + dy];
					if (nx >= 0 && ny >= 0 && nx < width && ny < height) near[ny * width + nx] = 1;
				}
		}
	return near;
}

/**
 * The pixels of `frame` with any channel more than a step from `other`'s, away from the edges of
 * either frame.
 */
function changedOffEdges(frame: Frame, other: Frame, otherEdges: Uint8Array): number {
	const own = edges(frame);
	let count = 0;
	for (let at = 0; at < own.length; at++) {
		if (own[at] || otherEdges[at]) continue;
		for (let c = 0; c < 3; c++)
			if (
				Math.abs((frame.pixels[4 * at + c] as number) - (other.pixels[4 * at + c] as number)) >
				CHANNEL_STEP
			) {
				count++;
				break;
			}
	}
	return count;
}

/** The mean of the red, green and blue channels over the middle tenth of the frame. */
function middle({ width, height, pixels }: Frame): number {
	let sum = 0;
	let count = 0;
	for (let y = Math.floor(0.45 * height); y < Math.ceil(0.55 * height); y++)
		for (let x = Math.floor(0.45 * width); x < Math.ceil(0.55 * width); x++) {
			const at = 4 * (y * width + x);
			sum += (pixels[at] as number) + (pixels[at + 1] as number) + (pixels[at + 2] as number);
			count += 3;
		}
	return sum / count;
}

run('room-light', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/room-light-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		antialias: 'msaa',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	// The dark sample comes before the request: on a fast GPU the environment can be ready before
	// the first capture after the request, so no capture after it need be dark.
	const dark = await engine.captureFrame();
	let set = false;
	let setMs: number | null = null;
	const started = performance.now();
	let sketchFrames = 0;
	const off = engine.onSketchMessage((name, data) => {
		if (name === 'frame') sketchFrames = data as number;
		if (name !== 'set') return;
		set = true;
		setMs = performance.now() - started;
	});
	engine.postToSketch('room', new URLSearchParams(location.search).get('source'));
	let blackFrames = 0;
	let lightMs: number | null = null;
	/** The blue captures before the anti-aliasing settled, and after it. */
	const early: Frame[] = [];
	const blue: Frame[] = [];
	/** The newest sketch frame once a frame used the environment and the anti-aliasing settled. */
	let settledFrame: number | null = null;
	// Every frame is captured from the request on, so the first frames that use the environment
	// are among those checked, however long the map takes.
	const waiting = () => {
		const now = performance.now() - started;
		return setMs === null ? now < SET_LIMIT_MS : now - setMs < FRAMES_LIMIT_MS;
	};
	// A capture replays the last frame that the thread that draws took. On a slow software GPU a
	// capture blocks that thread for seconds, so captures back to back would leave it no turn to
	// take a new frame. After each capture, the page waits for the sketch's next frame: the sketch
	// runs at most a frame or two ahead of the thread that draws, so its count moves on only as
	// that thread takes frames.
	const nextSketchFrame = async (after: number) => {
		while (sketchFrames <= after && waiting())
			await new Promise((resolve) => requestAnimationFrame(resolve));
	};
	while (blue.length < BLUE_FRAMES && waiting()) {
		const frame = await engine.captureFrame();
		const before = sketchFrames;
		if (isBlue(frame)) {
			lightMs ??= performance.now() - started;
			if (settledFrame !== null && frame.frame > settledFrame) blue.push(frame);
			else early.push(frame);
			// The sketch recorded this frame before the thread that draws took it, so the verdict
			// has seen the new lighting by now, and its answer is one for that lighting.
			if (settledFrame === null && engine.quality.antialiasSettled) settledFrame = sketchFrames;
		} else blackFrames++;
		await nextSketchFrame(before);
	}
	off();
	await new Promise((resolve) => setTimeout(resolve, 300));
	const steady = await engine.captureFrame();
	const antialias = engine.quality.antialias;
	const antialiasSettled = engine.quality.antialiasSettled;
	await engine.destroy();
	const steadyEdges = edges(steady);
	return {
		tier: engine.capabilities.tier,
		set,
		steadyBlue: isBlue(steady),
		pixels: steady.width * steady.height,
		darkBlue: isBlue(dark),
		/** The captures after the request without the environment, which a fast GPU may not catch. */
		blackFrames,
		/** The sketch frame after which the anti-aliasing had settled, or null if it never did. */
		settledFrame,
		steadyFrame: steady.frame,
		antialias,
		antialiasSettled,
		earlyFrames: early.length,
		/** The changed pixels of each blue frame before the anti-aliasing settled, off the edges. */
		earlyChanged: early.map((frame) => changedOffEdges(frame, steady, steadyEdges)),
		blueFrames: blue.length,
		/** The changed pixels of each blue frame after the anti-aliasing settled. */
		blueChanged: blue.map((frame) => changedPixels(frame, steady)),
		/** The sphere's middle, lit by the room in the steady frame and unlit before the request. */
		litMiddle: middle(steady),
		unlitMiddle: middle(dark),
		/**
		 * Milliseconds from the request until the environment resolved, and until the first capture
		 * that uses it: the download, the reading and the shaders, then the map and its frame.
		 */
		setMs,
		lightMs,
		failures,
	};
});
