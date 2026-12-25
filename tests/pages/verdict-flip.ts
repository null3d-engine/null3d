// Turns a room's only light on and off during play in compatibility mode at High, so the bounce
// light's verdict moves the frames from the 8-bit path with MSAA to HDR color with FXAA and back,
// twice over. Each move to the 8-bit path drops the HDR targets, and each move back makes them
// again on the ids they held. The page reports the anti-aliasing that the frames reached after each
// step, the frames it captured on HDR color, and every failure that the engine reported.
import { createEngine, type Engine } from '@null3d/engine';
import { run } from './lib/result';

/** The longest wait for a step's anti-aliasing: the verdict's hold, its gap and its frames. */
const STEP_MS = 45_000;
/** The frames that the page captures once the frames draw in HDR color again. */
const CAPTURES = 6;

/** Resolves with the anti-aliasing once the frames reach `mode`, or at the wait's end. */
async function reach(engine: Engine, mode: string): Promise<string> {
	const until = performance.now() + STEP_MS;
	while (engine.quality.antialias !== mode && performance.now() < until)
		await new Promise((resolve) => setTimeout(resolve, 50));
	return engine.quality.antialias;
}

/** Sends `name` to the sketch and resolves once the sketch answers. */
function tell(engine: Engine, name: string): Promise<void> {
	return new Promise((resolve) => {
		const off = engine.onSketchMessage((heard) => {
			if (heard !== name) return;
			off();
			resolve();
		});
		engine.postToSketch(name, null);
	});
}

run('verdict-flip', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/verdict-flip-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code} ${error.message}`));
	await engine.firstFrame;
	await engine.presetChecked;
	const reached: string[] = [];
	let captured = 0;
	// The dark room's verdict is negligible, so the frames go back to MSAA first.
	reached.push(await reach(engine, 'msaa'));
	for (let round = 0; round < 2; round++) {
		await tell(engine, 'light');
		reached.push(await reach(engine, 'fxaa'));
		for (let k = 0; k < CAPTURES; k++) {
			await engine.captureFrame();
			captured++;
		}
		await tell(engine, 'dark');
		reached.push(await reach(engine, 'msaa'));
	}
	await engine.destroy();
	return { tier: engine.capabilities.tier, reached, captured, failures };
});
