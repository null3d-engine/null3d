import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { BUFFER_BYTES, GpuMemory } from '../memory';
import { MAX_CAPACITY, MIN_CAPACITY, StagingRing, WINDOW_FRAMES } from './staging';

const MIB = 1024 * 1024;

const scope = globalThis as { GPUBufferUsage?: unknown; GPUMapMode?: unknown };
beforeAll(() => {
	scope.GPUBufferUsage = { MAP_WRITE: 2, COPY_SRC: 4 };
	scope.GPUMapMode = { WRITE: 2 };
});
afterAll(() => {
	delete scope.GPUBufferUsage;
	delete scope.GPUMapMode;
});

/** A device whose buffers map at once, and which lists every buffer it made. */
function fakeDevice() {
	const buffers: { size: number; destroyed: boolean }[] = [];
	const state = { lost: false, fails: false, empty: false };
	const device = {
		createBuffer({ size }: GPUBufferDescriptor) {
			const buffer = {
				size,
				destroyed: false,
				getMappedRange: () => {
					if (state.lost) throw new Error('getMappedRange failed');
					return new ArrayBuffer(state.empty ? 0 : size);
				},
				unmap() {},
				mapAsync: () => (state.fails ? Promise.reject(new Error('no map')) : Promise.resolve()),
				destroy() {
					buffer.destroyed = true;
				},
			};
			buffers.push(buffer);
			return buffer;
		},
	};
	return { device: device as unknown as GPUDevice, buffers, state };
}

const encoder = { copyBufferToBuffer() {} } as unknown as GPUCommandEncoder;
const target = {} as GPUBuffer;
const source = new ArrayBuffer(9 * MIB);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Stages writes of `sizes` in one frame, submits it, and waits until its buffer is mapped again. */
async function frame(ring: StagingRing, sizes: number[]): Promise<boolean[]> {
	const staged = sizes.map((size) => ring.write(target, 0, source, 0, size));
	ring.flush(encoder);
	ring.afterSubmit();
	ring.endFrame();
	await settle();
	return staged;
}

describe('StagingRing', () => {
	it('replaces a buffer far larger than recent frames need with a smaller one', async () => {
		const { device, buffers } = fakeDevice();
		const memory = new GpuMemory();
		const ring = new StagingRing(device, memory);
		await frame(ring, [6 * MIB]);
		expect(ring.capacities()).toEqual([8 * MIB]);
		expect(memory.bytes[BUFFER_BYTES]).toBe(8 * MIB);
		for (let f = 0; f < 2 * WINDOW_FRAMES; f++) await frame(ring, [4096]);
		expect(ring.capacities()).toEqual([MIN_CAPACITY]);
		expect(buffers.filter((buffer) => !buffer.destroyed).map((buffer) => buffer.size)).toEqual([
			MIN_CAPACITY,
		]);
		// The memory total follows the buffers that the ring made and destroyed.
		expect(memory.bytes[BUFFER_BYTES]).toBe(MIN_CAPACITY);
		ring.destroy();
		expect(memory.bytes[BUFFER_BYTES]).toBe(0);
	});

	it('keeps a buffer that recent frames still need', async () => {
		const { device } = fakeDevice();
		const ring = new StagingRing(device);
		await frame(ring, [6 * MIB]);
		for (let f = 0; f < WINDOW_FRAMES; f++) await frame(ring, [4096]);
		expect(ring.capacities()).toEqual([8 * MIB]);
	});

	it('grows no buffer past the largest capacity, and leaves the rest to the queue', async () => {
		const { device } = fakeDevice();
		const ring = new StagingRing(device);
		const staged: boolean[] = [];
		for (let f = 0; f < 6; f++) staged.push(...(await frame(ring, new Array(6).fill(4 * MIB))));
		expect(Math.max(...ring.capacities())).toBe(MAX_CAPACITY);
		expect(staged).toContain(false);
		expect(ring.write(target, 0, new ArrayBuffer(MAX_CAPACITY + 4), 0, MAX_CAPACITY + 4)).toBe(
			false,
		);
	});

	it('destroys a buffer that the browser could not map again', async () => {
		const { device, buffers, state } = fakeDevice();
		const memory = new GpuMemory();
		const ring = new StagingRing(device, memory);
		state.fails = true;
		await frame(ring, [4096]);
		expect(ring.capacities()).toEqual([]);
		expect(buffers.map((buffer) => buffer.destroyed)).toEqual([true]);
		expect(memory.bytes[BUFFER_BYTES]).toBe(0);
		// The next frame makes a buffer of its own.
		state.fails = false;
		expect(await frame(ring, [4096])).toEqual([true]);
		expect(buffers.map((buffer) => buffer.destroyed)).toEqual([true, false]);
	});

	it('takes no upload while pipelines build, and lets its free buffers go', async () => {
		const { device, buffers } = fakeDevice();
		let building = true;
		const memory = new GpuMemory();
		const ring = new StagingRing(device, memory, () => building);
		// The memory of a mapped buffer comes from the GPU process, which the builds keep busy.
		expect(await frame(ring, [4096])).toEqual([false]);
		expect(buffers).toHaveLength(0);
		building = false;
		expect(await frame(ring, [6 * MIB])).toEqual([true]);
		expect(ring.capacities()).toEqual([8 * MIB]);
		building = true;
		expect(await frame(ring, [4096])).toEqual([false]);
		expect(buffers.map((buffer) => buffer.destroyed)).toEqual([true]);
		expect(memory.bytes[BUFFER_BYTES]).toBe(0);
		building = false;
		expect(await frame(ring, [4096])).toEqual([true]);
	});

	for (const step of ['lost', 'empty'] as const)
		it(`keeps the uploads and rests where the browser gives ${step === 'lost' ? 'no memory' : 'an empty range'}`, async () => {
			const { device, buffers, state } = fakeDevice();
			const memory = new GpuMemory();
			const ring = new StagingRing(device, memory);
			expect(await frame(ring, [100])).toEqual([true]);
			state[step] = true;
			// Every write of the frame is refused, so the caller hands the same bytes to the queue. The
			// browser is asked once, since each call can hold the thread for many seconds.
			expect(await frame(ring, [100, 200])).toEqual([false, false]);
			expect(buffers.map((buffer) => buffer.destroyed)).toEqual([true]);
			expect(memory.bytes[BUFFER_BYTES]).toBe(0);
			state[step] = false;
			expect(await frame(ring, [100])).toEqual([false]);
			for (let k = 0; k < WINDOW_FRAMES; k++) await frame(ring, []);
			expect(await frame(ring, [100])).toEqual([true]);
		});

	it('lets its free buffers go at a refusal, and while pipelines build during its rest', async () => {
		const { device, buffers, state } = fakeDevice();
		let building = false;
		const ring = new StagingRing(device, new GpuMemory(), () => building);
		// Two frames in flight at once leave two free buffers.
		ring.write(target, 0, source, 0, 100);
		ring.flush(encoder);
		ring.write(target, 0, source, 0, 100);
		ring.flush(encoder);
		ring.afterSubmit();
		ring.endFrame();
		await settle();
		expect(ring.capacities()).toHaveLength(2);
		state.empty = true;
		ring.write(target, 0, source, 0, 100);
		expect(ring.capacities()).toEqual([]);
		expect(buffers.every((buffer) => buffer.destroyed)).toBe(true);
		// A buffer that was in flight at the refusal comes back during the rest.
		state.empty = false;
		const later = new StagingRing(device, new GpuMemory(), () => building);
		later.write(target, 0, source, 0, 100);
		later.flush(encoder);
		state.empty = true;
		later.write(target, 0, source, 0, 100);
		later.afterSubmit();
		later.endFrame();
		await settle();
		expect(later.capacities()).toHaveLength(1);
		building = true;
		expect(later.write(target, 0, source, 0, 100)).toBe(false);
		expect(later.capacities()).toEqual([]);
	});

	it('leaves the uploads to the queue when a lost device took the mapped memory', async () => {
		const { device, buffers, state } = fakeDevice();
		const memory = new GpuMemory();
		const ring = new StagingRing(device, memory);
		await frame(ring, [4096]);
		state.lost = true;
		expect(await frame(ring, [4096, 4096])).toEqual([false, false]);
		expect(ring.capacities()).toEqual([]);
		expect(buffers.every((buffer) => buffer.destroyed)).toBe(true);
		expect(memory.bytes[BUFFER_BYTES]).toBe(0);
	});
});
