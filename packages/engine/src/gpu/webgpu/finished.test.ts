import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { deviceFinished } from './finished';
import { mappedRange, READ_TRIES, readMapped } from './mapped';

const scope = globalThis as { GPUBufferUsage?: unknown; GPUMapMode?: unknown };
beforeAll(() => {
	scope.GPUBufferUsage = { COPY_SRC: 4, COPY_DST: 8, MAP_READ: 1 };
	scope.GPUMapMode = { READ: 1 };
});
afterAll(() => {
	delete scope.GPUBufferUsage;
	delete scope.GPUMapMode;
});

/** How the browser refuses the mapped bytes. */
type Refusal = 'throws' | 'empty';

/** A buffer that holds the word 1, and whose bytes the browser refuses the first `times` times. */
function refusing(how: Refusal, times: number) {
	const calls = { maps: 0, unmaps: 0, destroys: 0 };
	const buffer = {
		mapAsync: () => {
			calls.maps++;
			return Promise.resolve();
		},
		getMappedRange: () => {
			if (calls.maps > times) return Uint32Array.of(1).buffer;
			if (how === 'throws') throw new DOMException('getMappedRange failed', 'OperationError');
			return new ArrayBuffer(0);
		},
		unmap: () => calls.unmaps++,
		destroy: () => calls.destroys++,
	} as unknown as GPUBuffer;
	return { buffer, calls };
}

/** A device whose buffers are all `buffer`, and which is lost once `lose` is called. */
function deviceOf(buffer: GPUBuffer) {
	let lose = () => {};
	const lost = new Promise<void>((resolve) => {
		lose = resolve;
	});
	const device = {
		createBuffer: () => buffer,
		createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
		queue: { writeBuffer() {}, submit() {} },
		lost,
	} as unknown as GPUDevice;
	return { device, lose };
}

describe('the memory of a mapped buffer', () => {
	it('never passes a short range for data', async () => {
		const { buffer } = refusing('empty', 1);
		await buffer.mapAsync(1);
		expect(() => mappedRange(buffer, 4)).toThrow('the browser gave 0 of the 4 bytes');
	});

	for (const how of ['throws', 'empty'] as const) {
		it(`is asked for again where the browser's answer ${how === 'throws' ? 'is an error' : 'is empty'}`, async () => {
			const { buffer, calls } = refusing(how, 1);
			expect([...new Uint32Array(await readMapped(buffer, 4))]).toEqual([1]);
			expect(calls).toEqual({ maps: 2, unmaps: 1, destroys: 0 });
			const never = refusing(how, Number.POSITIVE_INFINITY);
			await expect(readMapped(never.buffer, 4)).rejects.toThrow();
			expect(never.calls.maps).toBe(READ_TRIES);
		});

		it(`does not make a live device a lost one where the answer ${how === 'throws' ? 'is an error' : 'is empty'}`, async () => {
			const { buffer, calls } = refusing(how, 2);
			expect(await deviceFinished(deviceOf(buffer).device)).toBe(true);
			expect(calls).toEqual({ maps: 3, unmaps: 2, destroys: 2 });
		});
	}

	it('proves nothing for a device that is lost while the proof asks again', async () => {
		const { buffer, calls } = refusing('throws', Number.POSITIVE_INFINITY);
		const { device, lose } = deviceOf(buffer);
		const proof = deviceFinished(device);
		lose();
		expect(await proof).toBe(false);
		expect(calls.maps).toBe(1);
	});
});
