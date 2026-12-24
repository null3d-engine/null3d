import { expect, spyOn, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import { bounceGrid } from './bounce-grid';

const OPTIONS = { box: { min: [0, 0, 0], max: [1, 1, 1] }, file: 'grid.json' } as const;

/** A sketch whose file arrives when the test says so, and the weights that the scene was given. */
function sketch(held = false) {
	const weights: number[] = [];
	let arrive = (): void => {};
	const file = new Promise<object>((resolve) => {
		arrive = () => resolve({});
	});
	const context = {
		engine: { held },
		time: { now: 0 },
		scene: {
			setLightProbeGrid: (grid: { environmentWeight: number }) =>
				weights.push(grid.environmentWeight),
		},
		assets: { loadLightProbeGrid: () => file },
	};
	return { context, weights, arrive };
}

test('a grid that arrives late fades in over a second and then rests', async () => {
	const { context, weights, arrive } = sketch();
	const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
	context.time.now = 4;
	light.update();
	expect(weights).toEqual([]);
	arrive();
	await light.ready;
	for (const now of [4, 4.25, 4.5, 5.5, 6]) {
		context.time.now = now;
		light.update();
	}
	expect(weights).toEqual([0, 0.25, 0.5, 1]);
});

test('a grid that arrives before the first frame is whole in it', async () => {
	const { context, weights, arrive } = sketch();
	const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
	arrive();
	await light.ready;
	light.update();
	light.update();
	expect(weights).toEqual([1]);
});

test('a held picture of a late moment has the whole light in its first frame', async () => {
	const { context, weights, arrive } = sketch(true);
	context.time.now = 24;
	const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
	arrive();
	await light.ready;
	light.update();
	light.update();
	expect(weights).toEqual([1]);
});

test('a file that does not load leaves the demo running and prints why', async () => {
	const error = spyOn(console, 'error').mockImplementation(() => {});
	try {
		const { context, weights } = sketch();
		const lost = new Error('no such file');
		context.assets.loadLightProbeGrid = () => Promise.reject(lost);
		const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
		await Bun.sleep(0);
		light.update();
		expect(weights).toEqual([]);
		expect(error).toHaveBeenCalledWith(lost);
	} finally {
		error.mockRestore();
	}
});
