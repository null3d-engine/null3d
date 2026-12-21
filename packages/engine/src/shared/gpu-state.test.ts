import { describe, expect, it } from 'bun:test';
import { type GpuState, GpuWatch } from './gpu-state';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
	const errors: unknown[] = [];
	const heard: GpuState[] = [];
	const watch = new GpuWatch((error) => errors.push(error));
	return { watch, errors, heard, hear: (state: GpuState) => heard.push(state) };
}

describe('GpuWatch', () => {
	it('tells each change once', () => {
		const { watch, heard, hear } = setup();
		watch.onChange(hear);
		watch.change('ready');
		watch.change('lost');
		watch.change('lost');
		watch.change('ready');
		expect(heard).toEqual(['lost', 'ready']);
	});

	it('goes on past a handler that throws, and reports its error', () => {
		const { watch, errors, heard, hear } = setup();
		const fault = new Error('the game failed to save');
		watch.onChange(() => {
			throw fault;
		});
		watch.onChange(hear);
		watch.change('lost');
		watch.change('ready');
		expect(heard).toEqual(['lost', 'ready']);
		expect(errors).toEqual([fault, fault]);
	});

	it('lets a handler remove itself, or another, while it runs', () => {
		const { watch, heard, hear } = setup();
		let once = 0;
		const off = watch.onChange(() => {
			once++;
			off();
			offSecond();
		});
		const offSecond = watch.onChange(() => heard.push('ready'));
		watch.onChange(hear);
		watch.change('lost');
		watch.change('ready');
		expect(once).toBe(1);
		expect(heard).toEqual(['lost', 'ready']);
	});

	it('tells a handler that a handler adds of the change once', async () => {
		const { watch, heard, hear } = setup();
		const off = watch.onChange(() => {
			off();
			watch.onChange(hear);
		});
		watch.change('lost');
		await settle();
		expect(heard).toEqual(['lost']);
	});

	it('tells a late handler that the GPU is away, once it can remove itself', async () => {
		const { watch, heard, hear, errors } = setup();
		watch.change('lost');
		const off = watch.onChange((state) => {
			hear(state);
			off();
		});
		expect(heard).toEqual([]);
		await settle();
		expect(heard).toEqual(['lost']);
		expect(errors).toEqual([]);
	});

	it('tells a late handler nothing of a loss that has passed, and none after a clear', async () => {
		const { watch, heard, hear } = setup();
		watch.change('lost');
		watch.onChange(hear);
		watch.change('ready');
		await settle();
		expect(heard).toEqual(['ready']);
		watch.clear();
		watch.change('lost');
		expect(heard).toEqual(['ready']);
	});
});
