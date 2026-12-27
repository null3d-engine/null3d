import { afterAll, beforeAll, expect, it } from 'bun:test';
import { BuildQueue } from '../build-queue';
import { environmentGenerator } from './environment';
import { probeFilter } from './probes';

const scope = globalThis as { GPUShaderStage?: unknown };
beforeAll(() => {
	scope.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
});
afterAll(() => {
	delete scope.GPUShaderStage;
});

/** A shader build that has every entry point. */
const SHADER = {
	wgsl: {
		source: '',
		pipelines: new Proxy({}, { get: () => ({ vertex: 'v', fragment: 'f' }) }),
	},
} as never;

it('builds the pipelines of the sky’s light and of the probes at their turns in the queue', async () => {
	let running = 0;
	let most = 0;
	let built = 0;
	const build = async () => {
		running++;
		most = Math.max(most, running);
		await new Promise((resolve) => setTimeout(resolve, 0));
		running--;
		built++;
		return {};
	};
	const device = new Proxy(
		{},
		{ get: (_, name) => (name === 'createRenderPipelineAsync' ? build : () => ({})) },
	) as GPUDevice;
	const queue = new BuildQueue(2);
	await Promise.all([
		environmentGenerator(SHADER).prepare(device, queue),
		probeFilter(SHADER).prepare(device, queue),
	]);
	expect(built).toBeGreaterThan(2);
	expect(most).toBe(2);
});

it('waits for no pipeline that a lost device never starts', async () => {
	const never = () => new Promise(() => {});
	const device = new Proxy(
		{},
		{ get: (_, name) => (name === 'createRenderPipelineAsync' ? never : () => ({})) },
	) as GPUDevice;
	const queue = new BuildQueue(1);
	void queue.run(never);
	const ready = environmentGenerator(SHADER).prepare(device, queue);
	queue.stop();
	await expect(ready).rejects.toThrow('the device went');
});
