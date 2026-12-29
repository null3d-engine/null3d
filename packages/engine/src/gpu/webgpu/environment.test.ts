import { afterAll, beforeAll, expect, it } from 'bun:test';
import { PROBE_MAP_FIRST_LAYER } from '../../generated/core';
import { BuildQueue } from '../build-queue';
import { environmentGenerator } from './environment';
import { probeFilter } from './probes';

const scope = globalThis as { GPUShaderStage?: unknown; GPUBufferUsage?: unknown };
beforeAll(() => {
	scope.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
	scope.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };
});
afterAll(() => {
	delete scope.GPUShaderStage;
	delete scope.GPUBufferUsage;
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

it("draws a probe's map into its own layer, after the light tables' layers", () => {
	const passes: { layer: number; level: number }[] = [];
	const pass = new Proxy({}, { get: () => () => undefined });
	const encoder = {
		beginRenderPass: ({ colorAttachments }: { colorAttachments: { view: unknown }[] }) => {
			passes.push(colorAttachments[0]?.view as { layer: number; level: number });
			return pass;
		},
	} as unknown as GPUCommandEncoder;
	const texture = (name: string, layers: number) =>
		({
			width: 64,
			mipLevelCount: 2,
			depthOrArrayLayers: layers,
			createView: ({ baseArrayLayer, baseMipLevel }: GPUTextureViewDescriptor) => ({
				name,
				layer: baseArrayLayer,
				level: baseMipLevel,
			}),
		}) as unknown as GPUTexture;
	const device = new Proxy(
		{},
		{ get: (_, name) => (name === 'queue' ? { writeBuffer: () => {} } : () => ({})) },
	) as GPUDevice;
	const faces = Array.from({ length: 6 }, () => texture('face', 1));
	const memory = { addBuffers: () => {} } as never;
	const [probes, chain] = [texture('probes', PROBE_MAP_FIRST_LAYER + 3), texture('chain', 6)];
	probeFilter(SHADER).run(device, encoder, probes, chain, 2, faces, 0, memory);
	// The tables hold the clouds' map, two area light tables and the height map.
	expect(PROBE_MAP_FIRST_LAYER).toBe(4);
	expect(passes.slice(-2) as unknown[]).toEqual([
		{ name: 'probes', layer: 6, level: 0 },
		{ name: 'probes', layer: 6, level: 1 },
	]);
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
