// Makes materials in steps and reads the material table's places from engine.measure() after each
// step, then destroys some, fills the table, and reports the error of the material that did not fit.
import { createEngine, type MaterialTableStats } from '@null3d/engine';
import { run } from './lib/result';

/** Seconds that each measurement runs: a few frames, so the newest frame has seen the step. */
const MEASURE_SECONDS = 0.25;

interface Filled {
	count: number;
	code?: string;
	message?: string;
}

run('material-table', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const replies = new Map<string, (data: unknown) => void>();
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/material-table-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => replies.get(name)?.(data),
	});
	const ask = <T>(name: string, reply: string, data?: unknown) =>
		new Promise<T>((resolve) => {
			replies.set(reply, resolve as (data: unknown) => void);
			engine.postToSketch(name, data);
		});
	const places = async (): Promise<MaterialTableStats> =>
		(await engine.measure(MEASURE_SECONDS)).materials;

	await engine.firstFrame;
	const start = await places();
	await ask('make', 'made', 100);
	const made100 = await places();
	await ask('make', 'made', 300);
	const made400 = await places();
	// Fifty materials that nothing uses, and the one that a box still uses.
	await ask('destroy', 'destroyed', 50);
	const destroyed = await places();
	const filled = await ask<Filled>('fill', 'filled');
	const full = await places();
	const { tier, maxMaterials } = engine.capabilities;
	await engine.destroy();
	return { tier, maxMaterials, start, made100, made400, destroyed, filled, full };
});
