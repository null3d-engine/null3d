// Draws lit water under a sun that casts shadows, with the lighting that ?leave-out= names left out
// of its shaders through createEngine's own option, and reports the engine's failures and the GPU
// errors that the page heard. The test reads those to see that every pipeline of the scene built.
import { createEngine, type LeftOutPart } from '@null3d/engine';
import { run } from './lib/result';

/**
 * How long the page draws once the scene has its first frame: long enough for a pipeline that the
 * GPU's compiler refused to be built again and refused a second time, which the engine then reports.
 */
const SECONDS = 10;

run('water-shadow-build', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const list = new URLSearchParams(location.search).get('leave-out');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/water-shadow-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		leaveOut: list ? (list.split(',') as LeftOutPart[]) : undefined,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	await engine.firstFrame;
	await engine.measure(SECONDS);
	await engine.destroy();
	const errors = (globalThis as { gpuErrors?: string[] }).gpuErrors ?? [];
	return { tier: engine.capabilities.tier, failures, errors };
});
