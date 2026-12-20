// Two custom effects that the engine would join, for a test that blocks a file which joining needs.
// ?join=off never joins and adds the effects at the start, so its picture is the one that the
// effects must still draw when they cannot join. The test gives that picture's hash to the other
// pages as ?picture=. They play until both joined shaders have failed, and some frames more, so the
// sketch has heard of the failures. They then read the picture until it has that hash, or until the
// time limit passes. ?later adds the effects during play. The page reports the last picture's hash
// and the draws that the engine skipped.
//
// The engine runs without anti-aliasing and at the whole render scale, as effects fold into the
// final pass only then. Low draws no bounce light on any GPU path: bounce light comes from the frame
// before, so it would change the picture from frame to frame.
import { createEngine, type FrameMetrics } from '@null3d/engine';
import { requestJoinTiming } from './lib/join-timing';
import { run } from './lib/result';

/** The seconds of each measurement while the page plays. */
const WINDOW_SECONDS = 0.5;
/** The joined shaders of the two effects: their group, and their fold into the final pass. */
const JOINED_SHADERS = 2;
/** The frames that play after the failures before a picture counts. */
const FRAMES_AFTER = 10;
/** The longest wait for the failures, the frames and the picture, in ms. */
const LIMIT_MS = 75_000;

run('effect-join-missing', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const params = new URLSearchParams(location.search);
	const joins = params.get('join') !== 'off';
	const expected = Number(params.get('picture'));
	const engine = await createEngine({
		canvas,
		sketch: params.has('later')
			? new URL('./sketches/effects-sketch.ts?scale=1&effects&later', import.meta.url)
			: new URL('./sketches/effects-sketch.ts?scale=1&effects', import.meta.url),
		preset: 'low',
		maxPixelRatio: 1,
		antialias: 'none',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	const end = performance.now() + LIMIT_MS;
	const inTime = () => performance.now() < end;

	// The measurements follow each other without a pause, so they count every skipped draw.
	const windows: FrameMetrics[] = [];
	let playing = true;
	const play = (async () => {
		while (playing) windows.push(await engine.measure(WINDOW_SECONDS));
	})();
	const played = () => windows.reduce((sum, window) => sum + window.frames, 0);

	let failed = 0;
	while (joins && failed < JOINED_SHADERS && inTime())
		failed = (await requestJoinTiming())?.failed.length ?? 0;
	const enough = played() + FRAMES_AFTER;
	while (played() < enough && inTime())
		await new Promise((resolve) => setTimeout(resolve, WINDOW_SECONDS * 1000));

	const read = async () => {
		const { pixels } = await engine.captureFrame();
		let picture = 0;
		let lit = 0;
		for (let at = 0; at < pixels.length; at++) {
			const value = pixels[at] as number;
			picture = (Math.imul(picture, 31) + value) | 0;
			if (at % 4 !== 3 && value > 0) lit++;
		}
		return { picture, litShare: lit / (pixels.length * 0.75) };
	};
	let last = await read();
	while (joins && last.picture !== expected && inTime()) last = await read();
	playing = false;
	await play;
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		failed,
		framesAfter: played() - enough + FRAMES_AFTER,
		skippedDraws: windows.reduce((sum, window) => sum + window.skippedDraws, 0),
		...last,
		failures,
	};
});
