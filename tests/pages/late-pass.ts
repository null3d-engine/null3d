// Adds a compute pass during play, while an object's pipeline builds slowly. ?fills= names what the
// pass fills: `buffers`, an instance draw's, or `texture`, a texture that a material shows. With
// ?once, the pass is on for one frame alone, whose pipeline is still building then. The page counts
// the frames that reach the GPU while a pipeline is building, and captures a frame once all are
// built. A sketch updates in a held frame too, so its own count would not show a hold. It needs ?threads=off, as the page slows the builds of its own thread.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);

/** How long each pipeline of a late pass and of a late object takes to build, in ms. */
const PASS_MS = 500;
const OBJECT_MS = 1500;
const COMPLETION_STATUS = 0x91b1;

/** The slow builds that have not ended. */
let building = 0;
/** The command lists that this thread sent to a WebGPU queue. */
let submitted = 0;

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `build`, which ends `ms` later at the earliest. */
async function slowed<T>(build: Promise<T>, ms: number): Promise<T> {
	building++;
	try {
		const [pipeline] = await Promise.all([build, later(ms)]);
		return pipeline;
	} finally {
		building--;
	}
}

/** Makes every pipeline that this thread builds in the background from now on take longer, and counts the frames that it sends to a WebGPU queue. */
function slowBuilds(): void {
	if ('GPUDevice' in window) {
		const device = GPUDevice.prototype;
		const { createRenderPipelineAsync, createComputePipelineAsync } = device;
		const { submit } = GPUQueue.prototype;
		GPUQueue.prototype.submit = function (this: GPUQueue, lists) {
			submitted++;
			return submit.call(this, lists);
		};
		device.createRenderPipelineAsync = function (this: GPUDevice, descriptor) {
			return slowed(createRenderPipelineAsync.call(this, descriptor), OBJECT_MS);
		};
		device.createComputePipelineAsync = function (this: GPUDevice, descriptor) {
			return slowed(createComputePipelineAsync.call(this, descriptor), PASS_MS);
		};
	}
	const context = WebGL2RenderingContext.prototype;
	const { linkProgram, getProgramParameter } = context;
	const linkedAt = new WeakMap<WebGLProgram, number>();
	context.linkProgram = function (this: WebGL2RenderingContext, program) {
		linkedAt.set(program, performance.now());
		void slowed(Promise.resolve(), PASS_MS);
		linkProgram.call(this, program);
	};
	context.getProgramParameter = function (this: WebGL2RenderingContext, program, name) {
		const linked = linkedAt.get(program) ?? Number.NEGATIVE_INFINITY;
		if (name === COMPLETION_STATUS && performance.now() - linked < PASS_MS) return false;
		return getProgramParameter.call(this, program, name);
	};
}

/** Waits until `done` answers true. */
async function until(done: () => boolean): Promise<void> {
	while (!done()) await later(4);
}

run('late-pass', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/late-pass-sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.settled;
	slowBuilds();
	engine.postToSketch('late', { once: params.has('once') });
	await until(() => building > 0);
	const from = submitted;
	await until(() => building === 0);
	const framesWhileBuilding = submitted - from;
	const { frames } = await engine.measure(0.5);
	const picture = toBase64((await engine.captureFrame()).pixels);
	await engine.destroy();
	return { tier: engine.capabilities.tier, framesWhileBuilding, frames, picture, failures };
});
