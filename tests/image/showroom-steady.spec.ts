// The showroom's lit floor must hold still. The owner saw the light pool on the road flicker frame
// to frame, and the cause was the engine's rectangle area lights: a light that already sat at its
// target strength stepped one frame's step away from it and back again, for ever, so every lit
// surface in the scene pulsed by one eighth of the area lights' light on every frame. This test
// holds the demo's camera still and measures the floor on consecutive frames as the browser presents
// them, not through the engine's own reader, which draws a frame again and hides the fault. The
// scene itself is alive: the car turns on the spot in the opening view and its body and lights cross
// the mirror floor over several frames, which is a slow drift. The floor's swing is therefore read
// about a short moving average of the frames' means, where the drift cancels and the pulse stays.
import { expect, test } from '@playwright/test';
import { defaultEnvironment } from '../../packages/cli/src/browser.js';
import { decodePngRgba } from '../../packages/cli/src/png.js';
import { MAX_STEP_SECONDS } from '../../packages/engine/src/sketch/clock.ts';

/** True on the software GPU, where the page draws a smaller window. */
const SOFTWARE_GPU = defaultEnvironment() === 'chromium-swiftshader';

/**
 * The preset that the capture measures, which the address fixes, so no preset check runs. A check
 * takes a time of its own, and the sketch's clock goes on: the capture would begin at another point
 * of the car's route on each machine, and late enough on a fast one to meet the car's drive out. A
 * software GPU draws Low, and Low still lights the floor with area lights.
 */
const PRESET = SOFTWARE_GPU ? 'low' : 'high';

/** The share of the canvas to measure, of its width and height: the lit floor before the car. */
const BOX = [0.3, 0.7, 0.6, 0.95] as const;
/** A part of the frame that the car's slow turn moves, so the run knows the scene is alive. */
const MOVING = [0.55, 0.3, 0.9, 0.75] as const;
/** The least that the moving part may change over the run, in levels of 255. */
const MOVES = 1;
/**
 * The most that the floor's mean luminance may move about its own slow drift across the frames, in
 * levels of 255. The car turns on the spot in the opening view, and its body and lights cross the
 * mirror floor over several frames, which is a drift; the area lights' pulse is a step from one
 * frame to the next, which the drift does not take out.
 */
const LIMIT = 2;
/**
 * The frames of the moving average that the drift is read from. A window of about five frames takes
 * the car's drift out and keeps a pulse that alternates frame to frame.
 */
const DRIFT_FRAMES = 5;
/**
 * How much more a frame may step from the one before it than from the one two before: an image that
 * alternates frame to frame steps about twice as far between neighbours as across two frames, while
 * a scene that drifts steps the same both ways. The fade's alternation measured about thirty times
 * on this view, and the same view with the fade steady measured under one.
 */
const ALTERNATION = 1.5;
/** The least step that counts as movement at all, so a still image's rounding does not divide out. */
const FLOOR = 0.05;
/** The least frames that a capture must give. */
const LEAST = SOFTWARE_GPU ? 6 : 8;
/**
 * The sketch time that the capture spans, in seconds, so the car's turn moves the frame. The car
 * swings 0.4 radians either way over a nine-second period, and half a second of frames by the widest
 * point of its swing, two and a quarter seconds into play, shows it nearly still: on a Mac's GPU
 * those frames changed the moving part by 0.4 to 0.8 levels. Three seconds of the sketch's time hold
 * a clear part of the turn wherever the capture starts. Each frame moves the sketch by its own
 * interval, up to the engine's longest step, so a software GPU's slow frames move it less than the
 * clock. The capture ends by the sketch's time: ended by the clock, on such a GPU it ran on past the
 * turn into the car's drive-out, where the floor changes fast from one frame to the next.
 */
const SPAN_SECONDS = 3;
/** How often the capture reads the engine's frame, in ms. */
const POLL_MS = 500;
/**
 * How long the page may take to start, and the capture after it. The start publishes the engine and
 * draws the first frame. On a Mac's software GPU the first frame came 31 s after the engine, and
 * other work on the machine makes that longer. The start takes ten minutes at most, and the capture
 * takes a minute, where a software frame can take seconds and the measure needs at least eight of
 * them.
 */
const READY_MS = 600_000;
const CAPTURE_MS = SOFTWARE_GPU ? 120_000 : 60_000;

/** The mean luminance of a box, from the canvas pixels of one frame. */
function meanOf(
	data: Uint8Array,
	width: number,
	height: number,
	box: readonly [number, number, number, number],
): number {
	const x0 = Math.floor(box[0] * width);
	const x1 = Math.floor(box[2] * width);
	const y0 = Math.floor(box[1] * height);
	const y1 = Math.floor(box[3] * height);
	let sum = 0;
	let count = 0;
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++) {
			const at = (y * width + x) * 4;
			sum += 0.2126 * data[at]! + 0.7152 * data[at + 1]! + 0.0722 * data[at + 2]!;
			count++;
		}
	return sum / count;
}

/**
 * The floor's means less a centred moving average of themselves: a slow drift of the scene cancels,
 * while a pulse that alternates frame to frame stays. A frame near either end averages the frames it
 * has, so a short capture keeps its own mean at its ends.
 */
function withoutDrift(means: readonly number[]): number[] {
	const half = Math.floor(DRIFT_FRAMES / 2);
	return means.map((mean, at) => {
		const from = Math.max(0, at - half);
		const to = Math.min(means.length, at + half + 1);
		let sum = 0;
		for (let k = from; k < to; k++) sum += means[k]!;
		return mean - sum / (to - from);
	});
}

test('the showroom floor holds still on a still camera', async ({ page, context }) => {
	// A software GPU draws the full window's studio too slowly to publish the engine in time. The
	// measure reads the floor's mean luminance over boxes that are shares of the canvas, so a
	// smaller window keeps the same reading; a real GPU keeps the full window.
	if (SOFTWARE_GPU) await page.setViewportSize({ width: 480, height: 320 });
	test.setTimeout(READY_MS + CAPTURE_MS + 60_000);
	const readyBy = Date.now() + READY_MS;
	await page.goto(`/examples/?demo=showroom&bench&preset=${PRESET}`);
	await page.waitForFunction(
		() => (globalThis as { __null3dEngine?: unknown }).__null3dEngine !== undefined,
		null,
		{ timeout: READY_MS },
	);
	// The engine is published before its first frame, so the capture waits for that frame.
	await page.evaluate(
		async (leftMs) => {
			const engine = (
				globalThis as {
					__null3dEngine?: { firstFrame: Promise<unknown> };
				}
			).__null3dEngine;
			const late = new Promise((_, reject) =>
				setTimeout(() => reject(new Error('the showroom did not draw in time')), leftMs),
			);
			await Promise.race([engine?.firstFrame, late]);
		},
		Math.max(0, readyBy - Date.now()),
	);
	// The Manual camera holds the view where the route has it, and the route's first shot holds the
	// opening view for three seconds, so the press lands on that view.
	await page.keyboard.press('c');
	await page.waitForTimeout(600);
	// The demo's loading card covers the canvas until the scene settles, then fades out. Its dark
	// glass moves the floor's mean by several levels, so a capture that spans its leaving reads the
	// card's change as the floor's swing. Wait for the card to leave the page, and for one composed
	// frame after it.
	await page.waitForFunction(
		() => {
			const { document } = globalThis as unknown as {
				document: { querySelector(selector: string): { textContent: string | null } | null };
			};
			const failure = document.querySelector('.loader--error')?.textContent;
			if (failure) throw new Error(`the showroom did not settle: ${failure}`);
			return document.querySelector('.loader') === null;
		},
		null,
		{ timeout: Math.max(1, readyBy - Date.now()) },
	);
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				const { requestAnimationFrame } = globalThis as unknown as {
					requestAnimationFrame(callback: () => void): number;
				};
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			}),
	);
	// A still image of a stopped engine would pass every check below, so the run records the sketch's
	// frame before and after and requires it to have moved.
	const frameOf = () =>
		page.evaluate(async () => {
			const engine = (
				globalThis as { __null3dEngine?: { captureFrame(): Promise<{ frame: number }> } }
			).__null3dEngine;
			if (!engine) throw new Error('the page has no engine to read the frame of');
			return (await engine.captureFrame()).frame;
		});
	const frameBefore = await frameOf();

	const frames: string[] = [];
	const session = await context.newCDPSession(page);
	session.on('Page.screencastFrame', async (event) => {
		frames.push(event.data as string);
		await session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
	});
	await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
	const started = Date.now();
	const deadline = started + CAPTURE_MS;
	// The sketch's time since the capture began is at most the clock's, and at most the engine's
	// longest step for each frame drawn since. The capture runs until that bound reaches the span,
	// and until it holds the least frames that the measure needs.
	let span = 0;
	while ((span < SPAN_SECONDS || frames.length < LEAST) && Date.now() < deadline) {
		await page.waitForTimeout(POLL_MS);
		const drawn = (await frameOf()) - frameBefore;
		span = Math.min((Date.now() - started) / 1000, drawn * MAX_STEP_SECONDS);
	}
	await session.send('Page.stopScreencast');

	const drawn = frames.map((base64) =>
		decodePngRgba(Buffer.from(base64, 'base64'), 'a screencast frame'),
	);
	const means = drawn.map((frame) => meanOf(frame.data, frame.width, frame.height, BOX));
	const moving = drawn.map((frame) => meanOf(frame.data, frame.width, frame.height, MOVING));
	const frameAfter = await frameOf();
	// The drift's own range, and the range about it: a pulse shows in the second and a slow turn of
	// the car in the first alone.
	const raw = Math.max(...means) - Math.min(...means);
	const about = withoutDrift(means);
	const swing = Math.max(...about) - Math.min(...about);
	let step = 0;
	let across = 0;
	for (let at = 0; at + 1 < means.length; at++) step += Math.abs(means[at + 1]! - means[at]!);
	for (let at = 0; at + 2 < means.length; at++) across += Math.abs(means[at + 2]! - means[at]!);
	const apart = step / (means.length - 1);
	const twoApart = across / Math.max(1, means.length - 2);
	console.log(
		`the showroom floor over ${means.length} frames: mean ${(
			means.reduce((a, b) => a + b, 0) / means.length
		).toFixed(2)}, swing ${swing.toFixed(2)} of ${LIMIT} about its drift (${raw.toFixed(
			2,
		)} raw), step ${apart.toFixed(3)} against ${twoApart.toFixed(3)} two frames apart`,
	);
	const moved = Math.max(...moving) - Math.min(...moving);
	console.log(
		`the sketch drew frames ${frameBefore} to ${frameAfter}, and the car moved the frame by ${moved.toFixed(2)}` +
			` of ${MOVES}`,
	);
	expect(frameAfter).toBeGreaterThan(frameBefore);
	expect(means.length).toBeGreaterThanOrEqual(LEAST);
	// A software GPU rounds the car's move to a fraction of a level, so it asks for less of one.
	expect(moved).toBeGreaterThanOrEqual(MOVES * (SOFTWARE_GPU ? 0.5 : 0.9));
	expect(swing).toBeLessThanOrEqual(LIMIT);
	expect(apart).toBeLessThanOrEqual(Math.max(FLOOR, ALTERNATION * twoApart));
});
