// Runs the water state grid on the GPU tier that the URL's switches ask for, and reports the state
// texels that its pass wrote and the state that the same pushes give on this thread. The test
// compares the two on every GPU path, so a solver that reads the wrong row, drops a push or differs
// between compute and fragment forms shows.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The time that the sketch has to report its state, in milliseconds. */
const REPORT_LIMIT = 100_000;

interface StateReport {
	/** Each read region's texels: height, velocity, foam and age in rows of the region. */
	gpu: number[][];
	cpu: number[][];
	frames: number[];
	/** A later read, which shows the state moved after the pushes stopped. */
	later: { gpu: number[][]; cpu: number[][] };
	/** The world box the grid covers. */
	origin: number[];
	size: number[];
	cell: number[];
	error?: string;
}

void run('water-state', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/water-state-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const tier = engine.capabilities.tier;
	const mode = engine.mode;
	const report = await new Promise<StateReport>((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(`the sketch reported no state within ${REPORT_LIMIT / 1000} s`)),
			REPORT_LIMIT,
		);
		const off = engine.onSketchMessage((name, data) => {
			if (name !== 'state') return;
			clearTimeout(timer);
			off();
			resolve(data as StateReport);
		});
	});
	await engine.destroy();
	return { tier, mode, ...report };
});
