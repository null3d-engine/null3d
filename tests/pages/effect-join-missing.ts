// Two custom effects that the engine would join, for a test that blocks a file which joining needs.
// The page plays past the moment when ?later adds the effects, counts the draws that the engine
// skipped meanwhile, and reports a hash of the picture that it draws then. ?join=off never joins, so
// its picture is the one that the effects must still draw when they cannot join.
//
// The engine runs without anti-aliasing and at the whole render scale, as effects fold into the
// final pass only then.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** How long the page plays, which holds the moment that adds the effects during play. */
const PLAY_SECONDS = 3;

run('effect-join-missing', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URLSearchParams(location.search).has('later')
			? new URL('./sketches/effects-sketch.ts?scale=1&effects&later', import.meta.url)
			: new URL('./sketches/effects-sketch.ts?scale=1&effects', import.meta.url),
		preset: 'high',
		maxPixelRatio: 1,
		antialias: 'none',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	const play = await engine.measure(PLAY_SECONDS);
	const { pixels } = await engine.captureFrame();
	let picture = 0;
	let lit = 0;
	for (let at = 0; at < pixels.length; at++) {
		const value = pixels[at] as number;
		picture = (Math.imul(picture, 31) + value) | 0;
		if (at % 4 !== 3 && value > 0) lit++;
	}
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		skippedDraws: play.skippedDraws,
		picture,
		litShare: lit / (pixels.length * 0.75),
		failures,
	};
});
