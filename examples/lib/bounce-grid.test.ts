import { expect, spyOn, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import { bounceGrid } from './bounce-grid';

const OPTIONS = { box: { min: [0, 0, 0], max: [1, 1, 1] }, file: 'grid.json' } as const;

/** A sketch whose file arrives when the test says so, and the weights that the scene was given. */
function sketch() {
	const weights: number[] = [];
	/** Every grid that the scene was given, with null where the grid was cleared. */
	const calls: unknown[] = [];
	const named: PromiseLike<unknown>[] = [];
	let arrive = (): void => {};
	const file = new Promise<object>((resolve) => {
		arrive = () => resolve({});
	});
	const context = {
		engine: { settleAfter: (work: PromiseLike<unknown>) => named.push(work) },
		scene: {
			setLightProbeGrid: (grid: { environmentWeight: number; lampIntensity?: number } | null) => {
				calls.push(grid);
				if (grid) weights.push(grid.environmentWeight);
			},
		},
		assets: { loadLightProbeGrid: () => file },
	};
	return { context, weights, calls, named, arrive };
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

test('the lamps follow the hour with no new light than a changed one', async () => {
	const { context, arrive } = sketch();
	const factors: unknown[] = [];
	context.scene.setLightProbeGrid = (grid) => factors.push(grid?.lampIntensity);
	let burn = 0;
	const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), {
		...OPTIONS,
		lamps: () => burn,
	});
	arrive();
	await light.ready;
	for (const now of [0, 0, 0.5, 0.501, 1, 1, 0.002, 0, 0]) {
		burn = now;
		light.update();
	}
	// A page that opens by day starts with the lamps out, and one that ends the night puts them out whole.
	expect(factors).toEqual([0, 0.5, 1, 0.002, 0]);
});

test('a cleared grid comes back with the lamps unchanged', async () => {
	const { context, calls, arrive } = sketch();
	let burn = 0;
	const light = bounceGrid(context as unknown as SketchContext, new URLSearchParams(), {
		...OPTIONS,
		lamps: () => burn,
	});
	arrive();
	await light.ready;
	light.update();
	const first = calls.at(-1);
	expect(first).not.toBeNull();
	light.clear();
	expect(calls.at(-1)).toBeNull();
	// The tier ends with the lamps where they stood: the grid comes back at once.
	light.show();
	expect(calls.at(-1)).toBe(first);
	// A step to darkness still counts after a clear, and a later update writes nothing extra.
	light.clear();
	burn = 1;
	light.update();
	expect(calls.at(-1)).toBe(first);
	light.update();
	expect(calls).toHaveLength(5);
});

test('a bake lights the lamps first, and hands over the light of every bounce', async () => {
	const lines: string[] = [];
	const info = spyOn(console, 'info').mockImplementation((line: string) => void lines.push(line));
	try {
		const order: string[] = [];
		const context = {
			scene: {
				raycastBatchFaces(
					_rays: Float32Array,
					_options: unknown,
					hits: { distances: Float32Array },
					backFacing: Uint8Array,
				) {
					order.push('rays');
					hits.distances.fill(1);
					backFacing.fill(0);
				},
			},
			assets: {
				lightProbeGridFile: async (grid: { liveBounce: boolean; laterBounces: boolean }) =>
					new TextEncoder().encode(`${grid.liveBounce} ${grid.laterBounces}`),
			},
		};
		const light = bounceGrid(
			context as unknown as SketchContext,
			new URLSearchParams('bake-grid'),
			{
				...OPTIONS,
				samples: 8,
				albedo: () => [0.5, 0.5, 0.5],
				emissive: () => [1, 1, 1],
				light: () => void order.push('lamps'),
			},
		);
		await light.ready;
		expect(order[0]).toBe('lamps');
		expect(order[1]).toBe('rays');
		expect(lines[0]).toEndWith('true true');
	} finally {
		info.mockRestore();
	}
});
