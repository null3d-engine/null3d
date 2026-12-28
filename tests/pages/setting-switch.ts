// Changes quality settings during play. ?sketch= names a sketch that calls `followQuality`, with
// its own switches, and ?from= holds the settings that it starts with, as JSON. The page captures a
// frame. With ?to=, it then waits for the test, which holds back the shader files that the change
// asks for. The page changes the settings, counts the draws that frames skip while the files are
// missing, and waits for the test again, which lets the files through. A capture waits for every
// pipeline, so the count stands for a picture of the wait. The last capture comes once the new
// pipelines are built.
//
// With ?stall, the browser's note says that builds ahead stalled earlier starts of this sketch. So
// the calibration's frames for other presets only count their pipelines, and the thread that draws
// holds those. Each build then takes a moment longer, so a frame that draws without one shows. It
// needs ?threads=off, as the page slows the builds of its own thread.
import { createEngine } from '@null3d/engine';
import { STALLS_TO_SKIP } from '../../packages/engine/src/page/pipeline-store';
import { sketchKey } from '../../packages/engine/src/page/start-files';
import { VERSION } from '../../packages/engine/src/shared/version';
import { run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
const TO = params.get('to');
/** How long the page draws before each capture. */
const SETTLE_SECONDS = 0.5;

/** How much longer each pipeline builds, in ms. */
const SLOWER_MS = 300;
const COMPLETION_STATUS = 0x91b1;

/** Notes the stalls of earlier starts of `sketch`, as the engine stores them. */
function noteStalls(sketch: URL): void {
	const facts = JSON.stringify([VERSION, navigator.userAgent]);
	localStorage.setItem(
		`null3d.builds-ahead-stall:${sketchKey(sketch.href)}`,
		JSON.stringify({ facts, stalls: STALLS_TO_SKIP }),
	);
}

/** Makes every pipeline that this thread builds in the background take longer. */
function slowBuilds(): void {
	if ('GPUDevice' in window) {
		const device = GPUDevice.prototype;
		const { createRenderPipelineAsync } = device;
		device.createRenderPipelineAsync = async function (this: GPUDevice, descriptor) {
			const [pipeline] = await Promise.all([
				createRenderPipelineAsync.call(this, descriptor),
				new Promise((resolve) => setTimeout(resolve, SLOWER_MS)),
			]);
			return pipeline;
		};
	}
	const context = WebGL2RenderingContext.prototype;
	const { linkProgram, getProgramParameter } = context;
	const linkedAt = new WeakMap<WebGLProgram, number>();
	context.linkProgram = function (this: WebGL2RenderingContext, program) {
		linkedAt.set(program, performance.now());
		linkProgram.call(this, program);
	};
	context.getProgramParameter = function (this: WebGL2RenderingContext, program, name) {
		const linked = linkedAt.get(program) ?? 0;
		if (name === COMPLETION_STATUS && performance.now() - linked < SLOWER_MS) return false;
		return getProgramParameter.call(this, program, name);
	};
}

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
	const stall = params.has('stall');
	if (stall) {
		noteStalls(sketch);
		slowBuilds();
	}
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	if (stall) await engine.settled;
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
		calibrated: engine.mode.presetCheck !== null,
		preset: engine.mode.preset,
	};
});
