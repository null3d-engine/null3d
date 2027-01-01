// A reflection stays with what it mirrors on a moving camera: it changes in the same frame as the
// scene above it, on every GPU path. A live page's camera jumps once every 30 frames it draws, and
// the test records the canvas frame by frame until it holds the frames that the measure needs. The
// same page with the reflection drawn once in four frames shows the lag, so the measure sees the
// fault.
import { expect, type Page, test } from '@playwright/test';
import { decodePngRgba } from '../../packages/cli/src/png.js';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';

/** The share of the frame's height from which the water holds the reflection alone. */
const WATER_FROM = 0.6;
/** The share of a jump's change in the water that may still arrive in the frames after it. */
const MOST_LATE = 0.25;
/**
 * The distinct rendered frames that a capture needs, and the longest it may take. The sketch jumps
 * the camera once every 30 frames it draws, so 40 distinct frames hold a jump with at least nine
 * transitions after it, and the late measure reads the four frames after a jump. Counting the
 * browser's screencast frames is not enough: it presents the same canvas frame more than once when
 * the software GPU draws slower than the display, so 40 presentations can hold fewer than 30 drawn
 * frames and no jump at all. The capture keeps the frames whose image differs from the one before,
 * which are the drawn frames, and waits until it has the number of them that the measure needs.
 * The software GPU draws at a smaller viewport and the camera jumps sooner, so twenty frames hold
 * a whole jump and the four frames after it with less drawing. A busy machine can lose the frames
 * between two jumps, which then follow one another and show nothing after the first. So a capture
 * that has its frames goes on until they hold the jumps that the measure needs. A capture that
 * reaches the time limit first still measures, and the missing jump fails the test, which names the
 * fault rather than hiding it.
 */
const WANTED_FRAMES = SOFTWARE_GPU ? 20 : 40;
/** The frames after a jump that the measure reads, unless a test asks for more. */
const LOOK = 4;
/** The camera's own period in the drawn frames of the live page. */
const JUMP = SOFTWARE_GPU ? 12 : 30;
const CAPTURE_MS = 150_000;
/** The longest that the page may take to start, which on a software GPU builds its pipelines first. */
const READY_MS = 90_000;
/** The smaller viewport and shorter capture that the measure's control needs. */
const CONTROL_READY_MS = 45_000;
const CONTROL_CAPTURE_MS = 60_000;

type Frame = ReturnType<typeof decodePngRgba>;

/**
 * The browser's screencast frames of the live page, until it holds the drawn frames the measure
 * needs and `leastJumps` jumps with their `look` frames.
 */
async function record(
	page: Page,
	query: string,
	{
		wantedFrames = WANTED_FRAMES,
		captureMs = CAPTURE_MS,
		readyMs = READY_MS,
		look = LOOK,
		leastJumps = 1,
	} = {},
): Promise<Frame[]> {
	if (SOFTWARE_GPU) await page.setViewportSize({ width: 640, height: 360 });
	await page.goto(`reflection-lag.html?${query}`);
	await page.waitForFunction('globalThis.__ready === true', undefined, { timeout: readyMs });
	const session = await page.context().newCDPSession(page);
	const images: string[] = [];
	const frames: Frame[] = [];
	// Decoding takes time in which the browser's recorder could lose frames, so it waits until the
	// capture has the frames that the measure needs.
	const decoded = () => {
		for (const image of images.slice(frames.length))
			frames.push(decodePngRgba(Buffer.from(image, 'base64'), 'a frame'));
		return frames;
	};
	let presented = 0;
	let finish = () => {};
	const enough = new Promise<void>((resolve) => {
		finish = resolve;
	});
	session.on('Page.screencastFrame', (event) => {
		presented++;
		// The same canvas frame encodes to the same bytes, so a frame that repeats the last distinct
		// image is a presentation of it and not a new drawn frame.
		if (event.data !== images.at(-1)) {
			images.push(event.data);
			if (images.length >= wantedFrames && findJumps(decoded(), look).jumps.length >= leastJumps)
				finish();
		}
		void session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
	});
	await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
	const started = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		enough,
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, captureMs);
		}),
	]);
	if (timer) clearTimeout(timer);
	await session.send('Page.stopScreencast');
	console.log(
		`recorded ${images.length} drawn frames of ${presented} presented in ${(
			(Date.now() - started) / 1000
		).toFixed(1)} s`,
	);
	return decoded();
}

/** The mean change between two frames over the rows from `from` to `to`, as shares of the height. */
function change(a: Frame, b: Frame, from: number, to: number) {
	const { width, height } = a;
	let sum = 0;
	let count = 0;
	for (let y = Math.floor(height * from); y < height * to; y += 2)
		for (let x = 0; x < width; x += 2) {
			const at = (y * width + x) * 4;
			sum += Math.abs((a.data[at] as number) - (b.data[at] as number));
			count++;
		}
	return sum / count;
}

/** The change over the rows from `from` to `to` in each transition between two frames. */
const moves = (frames: readonly Frame[], from: number, to: number) =>
	frames.slice(1).map((frame, k) => change(frames[k] as Frame, frame, from, to));

/**
 * The camera's jumps that the measure can read in `frames`, each as its transition and the end of
 * the window after it, with the change of the scene above the water in each transition.
 */
function findJumps(frames: readonly Frame[], look: number) {
	const above = moves(frames, 0, 0.45);
	// The first transition is where the page's first presented frame arrives, not a camera move.
	// On WebGPU that arrival can change more of the top of the frame than any move does, so it must
	// not set the threshold by which the moves are found.
	const steps = Math.max(...above.slice(1), 0);
	const jumps: { at: number; end: number }[] = [];
	for (let k = 1; k + look + 1 < above.length; k++) {
		if ((above[k] as number) < steps / 2 || (above[k - 1] as number) >= steps / 2) continue;
		const next = above.findIndex((move, at) => at > k && move >= steps / 2);
		const end = Math.min(k + look + 1, next < 0 ? above.length : next);
		// A capture that misses the frames between two jumps shows nothing after the first.
		if (end > k + 1) jumps.push({ at: k, end });
	}
	return { above, steps, jumps };
}

/**
 * How much of each jump's change in the water arrives after the frame of the jump itself, at most,
 * looking `look` frames past the jump. Four is the window of a reflection that draws in every frame
 * or every second one. A control whose reflection draws in one frame of four needs a wider window:
 * the arrival then falls on the fourth frame, the window's own last, and a slow GPU that presents
 * two drawn frames as one moves it out of it. The window ends before the next jump, whose own change
 * is no late arrival. `leastJumps` is the fewest jumps that the examined range must hold.
 */
function lateShare(frames: readonly Frame[], look = LOOK, leastJumps = 1): number {
	const { above, steps, jumps } = findJumps(frames, look);
	const water = moves(frames, WATER_FROM, 1);
	const row = (changes: readonly number[]) => changes.map((move) => move.toFixed(2)).join(' ');
	let worst = 0;
	let seen = `; top ${row(above)}`;
	for (const { at, end } of jumps) {
		const share = Math.max(...water.slice(at + 1, end)) / Math.max(water[at] as number, 1e-3);
		if (share <= worst) continue;
		worst = share;
		const part = (changes: readonly number[]) => row(changes.slice(at - 1, end + 1));
		seen = `; the latest, at ${at + 1}: top ${part(above)}, water ${part(water)}`;
	}
	console.log(
		`top move ${steps.toFixed(2)} at frame ${above.indexOf(steps) + 1}, ` +
			`first transition ${above[0]?.toFixed(2)}, ${jumps.length} jumps in ${above.length} frames${seen}`,
	);
	expect(jumps.length, 'the jumps that the examined range holds').toBeGreaterThanOrEqual(
		leastJumps,
	);
	return worst;
}

// Still-camera accumulation blends frames after the camera stops, so a still view's own
// convergence would count against the reflection's late share.
for (const [path, query] of [
	['WebGPU', 'gpu=webgpu&still-camera=off'],
	['compatibility mode', 'gpu=compat&still-camera=off'],
	['WebGL2', 'gpu=webgl2&still-camera=off'],
] as const)
	testInOwnBrowser(
		`a reflection changes in the frame of the camera's move on ${path}`,
		async ({ page }) => {
			// The page starts, and then the capture waits for the frames the measure reads.
			test.setTimeout(READY_MS + CAPTURE_MS);
			const late = lateShare(await record(page, `${query}&jump=${JUMP}`));
			console.log(`late share on ${path}: ${late.toFixed(3)}`);
			expect(late).toBeLessThan(MOST_LATE);
		},
	);

/**
 * The cadence of the control's reflection, one frame in four, and the frames between its camera's
 * moves. The moves come sooner than every thirtieth frame so that the capture holds several of
 * them: a move that lands just after a draw of the reflection lags in no frame at all, and forty
 * frames hold one move at thirty frames, so one unlucky move was the control's whole evidence.
 * A reflection drawn every four frames and moves every seven align every 28 frames, so the control
 * captures enough frames for the examined range (the transitions from 1 to frames - 11 with the
 * eight-frame window) to hold two or more 7-frame moves. Two moves seven frames apart fall on
 * different frames of the four-frame cadence, so at most one of them can draw the reflection in its
 * own frame, and the other always shows the lag.
 */
const LAG_EVERY = 4;
const LAG_JUMP = 7;
/** The drawn frames that the control's capture needs: 30 frames examine transitions 1 to 19. */
const LAG_FRAMES = 30;
/** The fewest moves that the examined range must hold for one to be off the reflection's cadence. */
const LAG_LEAST_JUMPS = 2;

testInOwnBrowser('the measure sees a reflection that lags', async ({ page }) => {
	// The page starts twice, and each time the capture waits for the frames the measure reads.
	test.setTimeout(2 * (CONTROL_READY_MS + CONTROL_CAPTURE_MS));
	// The window is twice the cadence, so the arrival cannot fall outside it on a machine that
	// presents two of its drawn frames as one.
	const late = async (every: number) =>
		lateShare(
			await record(page, `gpu=webgpu&every=${every}&jump=${LAG_JUMP}&still-camera=off`, {
				wantedFrames: LAG_FRAMES,
				readyMs: CONTROL_READY_MS,
				captureMs: CONTROL_CAPTURE_MS,
				look: LAG_EVERY * 2,
				leastJumps: LAG_LEAST_JUMPS,
			}),
			LAG_EVERY * 2,
			LAG_LEAST_JUMPS,
		);
	const [without, lagging] = [await late(1), await late(LAG_EVERY)];
	console.log(`late share without a lag: ${without.toFixed(3)}, with one: ${lagging.toFixed(3)}`);
	expect(without).toBeLessThan(MOST_LATE);
	expect(lagging).toBeGreaterThan(MOST_LATE);
});
