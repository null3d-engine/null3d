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
 * a whole jump and the four frames after it with less drawing. A capture that reaches the time
 * limit first still measures, and the missing jump fails the test, which names the fault rather
 * than hiding it.
 */
const WANTED_FRAMES = SOFTWARE_GPU ? 20 : 40;
/** The camera's own period in the drawn frames of the live page. */
const JUMP = SOFTWARE_GPU ? 12 : 30;
const CAPTURE_MS = 150_000;
/** The longest that the page may take to start, which on a software GPU builds its pipelines first. */
const READY_MS = 90_000;
/** The smaller viewport and shorter capture that the measure's control needs. */
const CONTROL_READY_MS = 45_000;
const CONTROL_CAPTURE_MS = 60_000;

/** The browser's screencast frames of the live page, until it holds the drawn frames the measure needs. */
async function record(
	page: Page,
	query: string,
	{ wantedFrames = WANTED_FRAMES, captureMs = CAPTURE_MS, readyMs = READY_MS } = {},
) {
	if (SOFTWARE_GPU) await page.setViewportSize({ width: 640, height: 360 });
	await page.goto(`reflection-lag.html?${query}`);
	await page.waitForFunction('globalThis.__ready === true', undefined, { timeout: readyMs });
	const session = await page.context().newCDPSession(page);
	const images: string[] = [];
	let presented = 0;
	let finish = () => {};
	const enough = new Promise<void>((resolve) => {
		finish = resolve;
	});
	session.on('Page.screencastFrame', (event) => {
		presented++;
		// The same canvas frame encodes to the same bytes, so a frame that repeats the last distinct
		// image is a presentation of it and not a new drawn frame.
		if (event.data !== images.at(-1)) images.push(event.data);
		if (images.length >= wantedFrames) finish();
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
	return images.map((frame) => decodePngRgba(Buffer.from(frame, 'base64'), 'a frame'));
}

/** The mean change between two frames over the rows from `from` to `to`, as shares of the height. */
function change(
	a: ReturnType<typeof decodePngRgba>,
	b: ReturnType<typeof decodePngRgba>,
	from: number,
	to: number,
) {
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

/**
 * How much of each jump's change in the water arrives after the frame of the jump itself, at most,
 * looking `look` frames past the jump. Four is the window of a reflection that draws in every frame
 * or every second one. A control whose reflection draws in one frame of four needs a wider window:
 * the arrival then falls on the fourth frame, the window's own last, and a slow GPU that presents
 * two drawn frames as one moves it out of it. The window ends before the next jump, whose own change
 * is no late arrival. `leastJumps` is the fewest jumps that the examined range must hold.
 */
function lateShare(frames: ReturnType<typeof decodePngRgba>[], look = 4, leastJumps = 1): number {
	const above = frames.slice(1).map((frame, k) => change(frames[k] as never, frame, 0, 0.45));
	const water = frames.slice(1).map((frame, k) => change(frames[k] as never, frame, WATER_FROM, 1));
	// The first transition is where the page's first presented frame arrives, not a camera move.
	// On WebGPU that arrival can change more of the top of the frame than any move does, so it must
	// not set the threshold by which the moves are found.
	const steps = Math.max(...above.slice(1), 0);
	let worst = 0;
	let jumps = 0;
	let seen = '';
	for (let k = 1; k + look + 1 < above.length; k++) {
		if ((above[k] as number) < steps / 2 || (above[k - 1] as number) >= steps / 2) continue;
		const next = above.findIndex((move, at) => at > k && move >= steps / 2);
		const end = Math.min(k + look + 1, next < 0 ? above.length : next);
		// A capture that misses the frames between two jumps shows nothing after the first.
		if (end === k + 1) continue;
		jumps++;
		const share = Math.max(...water.slice(k + 1, end)) / Math.max(water[k] as number, 1e-3);
		if (share <= worst) continue;
		worst = share;
		const row = (moves: number[]) => moves.slice(k - 1, end + 1).map((move) => move.toFixed(2));
		seen = `; the latest, at ${k + 1}: top ${row(above).join(' ')}, water ${row(water).join(' ')}`;
	}
	console.log(
		`top move ${steps.toFixed(2)} at frame ${above.indexOf(steps) + 1}, ` +
			`first transition ${above[0]?.toFixed(2)}, ${jumps} jumps in ${above.length} frames${seen}`,
	);
	expect(jumps, 'the jumps that the examined range holds').toBeGreaterThanOrEqual(leastJumps);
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
			}),
			LAG_EVERY * 2,
			LAG_LEAST_JUMPS,
		);
	const [without, lagging] = [await late(1), await late(LAG_EVERY)];
	console.log(`late share without a lag: ${without.toFixed(3)}, with one: ${lagging.toFixed(3)}`);
	expect(without).toBeLessThan(MOST_LATE);
	expect(lagging).toBeGreaterThan(MOST_LATE);
});
