// Runs a sketch in a live engine at the lowest memory maximum, and lists what it heard, in order,
// until the sketch posts 'done': each step that the sketch posts, and each error. Hold mode stops at
// a frame's first error, so a test of how frames recover from one needs a live engine. An engine that
// stops for good fails the page. Set the graphics API with ?gpu=.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

/** The engine's lowest memory maximum, in MiB, which the sketch fills quickly. */
const MEMORY_MIB = 256;
/** How long the page waits for the sketch to end before it fails. */
const END_WAIT_MS = 120_000;

run('memory-recovery', async () => {
	const sketch = params.get('sketch');
	if (!sketch?.startsWith('/'))
		throw new Error('Add ?sketch= with the path of a sketch module from the server root.');
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	// A step reads as its name and the reserve's state after it; an error that names full memory
	// reads as a stop, and any other error as its message.
	const heard: string[] = [];
	let end: () => void = () => {};
	let fail: (error: Error) => void = () => {};
	const ended = new Promise<void>((resolve, reject) => {
		end = resolve;
		fail = reject;
	});
	const engine = await createEngine({
		canvas,
		sketch: new URL(sketch, location.origin),
		maxPixelRatio: 1,
		gpu: params.get('gpu') === 'webgl2' ? 'webgl2' : 'auto',
		memory: { maximumMiB: MEMORY_MIB },
		onSketchError: (error) =>
			heard.push(error.message.includes('E1109') ? 'stop' : `error ${error.message}`),
		onSketchMessage: (name, data) => {
			if (name === 'done') end();
			if (name !== 'step') return;
			const { step, spent } = data as { step: string; spent: boolean };
			heard.push(`${step} ${spent ? 'spent' : 'whole'}`);
		},
	});
	engine.onFailure(fail);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('the sketch did not end in time')), END_WAIT_MS);
	});
	try {
		await Promise.race([ended, late]);
	} finally {
		clearTimeout(timer);
		await engine.destroy();
	}
	return { heard };
});
