import { expect, spyOn, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import { bounceGrid } from './bounce-grid';

const OPTIONS = { box: { min: [0, 0, 0], max: [1, 1, 1] }, file: 'grid.json' } as const;

/** A sketch whose file arrives when the test says so, and the weights that the scene was given. */
function sketch() {
	const weights: number[] = [];
	const named: PromiseLike<unknown>[] = [];
	let arrive = (): void => {};
	const file = new Promise<object>((resolve) => {
		arrive = () => resolve({});
	});
	const context = {
		engine: { settleAfter: (work: PromiseLike<unknown>) => named.push(work) },
		scene: {
			setLightProbeGrid: (grid: { environmentWeight: number }) =>
				weights.push(grid.environmentWeight),
		},
		assets: { loadLightProbeGrid: () => file },
	};
	return { context, weights, named, arrive };
}

test('the light is whole from the first update after its file is in', async () => {
	const { context, weights, arrive } = sketch();
	const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
	light.update();
	expect(weights).toEqual([]);
	arrive();
	await light.ready;
	light.update();
	light.update();
	expect(weights).toEqual([1]);
});

test('the loading card waits for the file', async () => {
	const { context, named, arrive } = sketch();
	bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
	expect(named).toHaveLength(1);
	let ended = false;
	void Promise.resolve(named[0]).then(() => {
		ended = true;
	});
	await Bun.sleep(0);
	expect(ended).toBe(false);
	arrive();
	await Bun.sleep(0);
	expect(ended).toBe(true);
});

test('a file that does not load leaves the demo running and prints why', async () => {
	const error = spyOn(console, 'error').mockImplementation(() => {});
	try {
		const { context, weights, named } = sketch();
		const lost = new Error('no such file');
		context.assets.loadLightProbeGrid = () => Promise.reject(lost);
		const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), OPTIONS);
		await Bun.sleep(0);
		light.update();
		expect(weights).toEqual([]);
		expect(error).toHaveBeenCalledWith(lost);
		await named[0];
	} finally {
		error.mockRestore();
	}
});
