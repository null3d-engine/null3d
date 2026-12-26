import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { DROP_COUNTED_LABEL, SAMPLED_EVERY } from '../../shared/metrics';
import { BUFFER_BYTES, GpuMemory } from '../memory';
import { CulledCounts } from './culled-counts';

const scope = globalThis as Record<string, unknown>;
const GLOBALS = {
	GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 },
	GPUMapMode: { READ: 1 },
};
beforeAll(() => Object.assign(scope, GLOBALS));
afterAll(() => {
	for (const name of Object.keys(GLOBALS)) delete scope[name];
});

/** A buffer of indirect draws: its arguments by byte offset, five words each. */
interface DrawBuffer {
	name: string;
	draws: Map<number, [indices: number, instances: number]>;
	label?: string;
	size?: number;
	/** The copies that the buffer's last word says the culling shader dropped. */
	dropped?: number;
}

/**
 * A device whose copies move the arguments of the draw buffers into the readback buffer, which
 * maps at once.
 */
function fakeDevice() {
	const log: string[] = [];
	const readbacks: { size: number; words: Uint32Array; destroyed: boolean }[] = [];
	const device = {
		createBuffer({ size }: GPUBufferDescriptor) {
			const words = new Uint32Array(size / 4);
			const readback = {
				size,
				words,
				destroyed: false,
				mapAsync: () => Promise.resolve(),
				getMappedRange: () => words.slice().buffer,
				unmap() {},
				destroy() {
					readback.destroyed = true;
					// WebKit gives a destroyed buffer no size.
					readback.size = 0;
				},
			};
			readbacks.push(readback);
			return readback;
		},
	} as unknown as GPUDevice;
	const encoder = {
		copyBufferToBuffer(
			source: DrawBuffer,
			from: number,
			target: (typeof readbacks)[number],
			to: number,
			bytes: number,
		) {
			log.push(`copy ${source.name} ${from} to ${to}, ${bytes} bytes`);
			if (source.size !== undefined && from === source.size - 4) {
				target.words[to / 4] = source.dropped ?? 0;
				return;
			}
			for (const [offset, [indices, instances]] of source.draws) {
				if (offset < from || offset >= from + bytes) continue;
				const word = (to + offset - from) / 4;
				target.words[word] = indices;
				target.words[word + 1] = instances;
			}
		},
	} as unknown as GPUCommandEncoder;
	return { device, encoder, log, readbacks };
}

const asBuffer = (buffer: DrawBuffer) => buffer as unknown as GPUBuffer;

/** Lets the readback's mapping resolve. */
const mapped = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('CulledCounts', () => {
	it('reads the dropped copies from the last word of a buffer of culled draws, and warns once', async () => {
		const { device, encoder, log } = fakeDevice();
		const counts = new CulledCounts(device);
		const views: DrawBuffer = {
			name: 'views',
			draws: new Map([[0, [36, 5]]]),
			label: DROP_COUNTED_LABEL,
			size: 104,
			dropped: 3,
		};
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		counts.beginFrame(true);
		counts.note(asBuffer(views), 0, false);
		counts.copy(encoder);
		counts.afterSubmit();
		expect(log).toEqual(['copy views 0 to 0, 20 bytes', 'copy views 100 to 20, 4 bytes']);
		await mapped();
		expect(counts.dropped).toBe(3);
		expect(counts.instances).toBe(5);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain('?direct=on');
		views.dropped = 7;
		for (let frame = 0; frame < SAMPLED_EVERY; frame++) {
			counts.beginFrame(true);
			counts.note(asBuffer(views), 0, false);
			counts.copy(encoder);
			counts.afterSubmit();
			await mapped();
		}
		expect(counts.dropped).toBe(7);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it('skips the counts of a frame whose readback fails, and reads those of the next', async () => {
		for (const step of ['mapAsync', 'getMappedRange', 'an empty range'] as const) {
			const { device, encoder, readbacks } = fakeDevice();
			const counts = new CulledCounts(device);
			const views: DrawBuffer = { name: 'views', draws: new Map([[0, [36, 5]]]) };
			const sample = async () => {
				for (let frame = 0; frame < SAMPLED_EVERY; frame++) {
					counts.beginFrame(true);
					counts.note(asBuffer(views), 0, false);
					counts.copy(encoder);
					if (frame === 0 && readbacks.length === 1)
						Object.assign(readbacks[0] as object, {
							[step === 'an empty range' ? 'getMappedRange' : step]: () => {
								if (step === 'an empty range') return new ArrayBuffer(0);
								const error = new Error(`${step} failed`);
								if (step === 'mapAsync') return Promise.reject(error);
								throw error;
							},
						});
					counts.afterSubmit();
					await mapped();
				}
			};
			await sample();
			expect([step, counts.known]).toEqual([step, false]);
			// The frames after it take their turns, and their counts come through.
			for (let round = 0; round < 6; round++) await sample();
			expect([step, counts.known, counts.instances]).toEqual([step, true, 5]);
		}
	});

	it('reads back the counts of the culled draws on a sampled frame, and adds them up', async () => {
		const { device, encoder, log } = fakeDevice();
		const counts = new CulledCounts(device);
		const views: DrawBuffer = {
			name: 'views',
			draws: new Map([
				[0, [36, 5]],
				[40, [6, 2]],
			]),
		};
		const lines: DrawBuffer = { name: 'lines', draws: new Map([[20, [10, 3]]]) };
		counts.beginFrame(true);
		counts.note(asBuffer(views), 40, false);
		counts.note(asBuffer(views), 0, false);
		counts.note(asBuffer(lines), 20, true);
		counts.copy(encoder);
		counts.afterSubmit();
		// Each buffer of draws copies once, from its first noted draw to the end of its last.
		expect(log).toEqual(['copy views 0 to 0, 60 bytes', 'copy lines 20 to 60, 20 bytes']);
		expect(counts.triangles).toBe(0);
		expect(counts.known).toBe(false);
		await mapped();
		expect(counts.known).toBe(true);
		// 12 triangles 5 times and 2 triangles twice; the lines add instances and no triangles.
		expect(counts.triangles).toBe(64);
		expect(counts.instances).toBe(10);
	});

	it('samples one frame in every SAMPLED_EVERY, and only while the page samples', async () => {
		const { device, encoder, log } = fakeDevice();
		const counts = new CulledCounts(device);
		const views: DrawBuffer = { name: 'views', draws: new Map([[0, [3, 7]]]) };
		let sampling = false;
		const frame = () => {
			counts.beginFrame(sampling);
			counts.note(asBuffer(views), 0, false);
			counts.copy(encoder);
			counts.afterSubmit();
		};
		frame();
		expect(log).toEqual([]);
		sampling = true;
		for (let k = 0; k <= SAMPLED_EVERY; k++) frame();
		expect(log.length).toBe(2);
		await mapped();
		expect(counts.instances).toBe(7);
		// Once nobody samples, the counts go back to 0 at the next frame.
		sampling = false;
		frame();
		expect(counts.triangles).toBe(0);
		expect(counts.instances).toBe(0);
		expect(counts.known).toBe(false);
	});

	it('copies at the submit that follows the draws, and counts 0 for a sampled frame without any', async () => {
		const { device, encoder, log } = fakeDevice();
		const counts = new CulledCounts(device);
		const views: DrawBuffer = { name: 'views', draws: new Map([[0, [6, 4]]]) };
		counts.beginFrame(true);
		// A submit before the frame's passes, as for texture copies, copies nothing.
		counts.copy(encoder);
		counts.afterSubmit();
		counts.note(asBuffer(views), 0, false);
		counts.copy(encoder);
		counts.afterSubmit();
		expect(log).toEqual(['copy views 0 to 0, 20 bytes']);
		await mapped();
		expect(counts.triangles).toBe(8);
		for (let k = 1; k < SAMPLED_EVERY; k++) counts.beginFrame(true);
		// The next sampled frame draws nothing that the GPU culled.
		counts.beginFrame(true);
		counts.copy(encoder);
		counts.afterSubmit();
		counts.beginFrame(true);
		expect(counts.triangles).toBe(0);
		expect(counts.instances).toBe(0);
	});

	it('grows its readback buffer for a frame with more draws, and destroys it at the end', async () => {
		const { device, encoder, readbacks } = fakeDevice();
		const memory = new GpuMemory();
		const counts = new CulledCounts(device, memory);
		const draws = new Map<number, [number, number]>();
		for (let k = 0; k < 300; k++) draws.set(20 * k, [3, 1]);
		const many: DrawBuffer = { name: 'many', draws };
		counts.beginFrame(true);
		for (const offset of draws.keys()) counts.note(asBuffer(many), offset, false);
		counts.copy(encoder);
		counts.afterSubmit();
		await mapped();
		expect(counts.triangles).toBe(300);
		expect(readbacks[0]?.size).toBe(8192);
		expect(memory.bytes[BUFFER_BYTES]).toBe(8192);
		counts.destroy();
		expect(readbacks[0]?.destroyed).toBe(true);
		expect(memory.bytes[BUFFER_BYTES]).toBe(0);
	});
});
