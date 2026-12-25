// Changes quality settings during play. ?sketch= names a sketch that calls `followQuality`, with
// its own switches, and ?from= holds the settings that it starts with, as JSON. The page captures a
// frame. With ?to=, it then waits for the test, which holds back the shader files that the change
// asks for. The page changes the settings, counts the draws that frames skip while the files are
// missing, and waits for the test again, which lets the files through. A capture waits for every
// pipeline, so the count stands for a picture of the wait. The last capture comes once the new
// pipelines are built.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
const TO = params.get('to');
/** How long the page draws before each capture. */
const SETTLE_SECONDS = 0.5;

/** Tells the test which stage the page is at, and waits until the test sends it on. */
function stage(name: string): Promise<void> {
	const sent = new Promise<void>((resolve) =>
		window.addEventListener('go-on', () => resolve(), { once: true }),
	);
	document.body.dataset.stage = name;
	return sent;
}

run('setting-switch', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL(`sketches/${params.get('sketch')}`, location.href);
	sketch.searchParams.set('quality', params.get('from') ?? '{}');
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const skipped = async () => (await engine.measure(SETTLE_SECONDS)).skippedDraws;
	const picture = async () => toBase64((await engine.captureFrame()).pixels);
	let skippedDraws = await skipped();
	const pictures = [await picture()];
	if (TO !== null) {
		await stage('drawn');
		const settled = new Promise<void>((resolve) => {
			const off = engine.onSketchMessage((name) => {
				if (name !== 'settled') return;
				off();
				resolve();
			});
		});
		engine.postToSketch('quality', JSON.parse(TO));
		skippedDraws += await skipped();
		await stage('switched');
		await settled;
		skippedDraws += await skipped();
		pictures.push(await picture());
	}
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		pictures,
		skippedDraws,
		failures,
	};
});
