import { describe, expect, it } from 'bun:test';
import * as G from '../../generated/gpu';
import { GpuMemory } from '../memory';
import { ROUND_BYTES, SHRINK_FRAMES, TextureRewrites } from './texture-rewrites';

const UNPACK = 1;

/** The rewrites over a context that lists its calls, where the ids below 100 take a buffer. */
function setup() {
	const log: string[] = [];
	const gpuMemory = new GpuMemory();
	let made = 0;
	const gl = {
		PIXEL_UNPACK_BUFFER: UNPACK,
		STREAM_DRAW: 2,
		createBuffer: () => ({ id: made++ }),
		deleteBuffer: (buffer: { id: number }) => log.push(`delete ${buffer.id}`),
		bindBuffer: (_: number, buffer: { id: number } | null) =>
			log.push(buffer ? `bind ${buffer.id}` : 'unbind'),
		bufferData: (_: number, bytes: number) => log.push(`size ${bytes}`),
	} as unknown as WebGL2RenderingContext;
	const rewrites = new TextureRewrites(gl, gpuMemory, {
		rewrites: (id) => id < 100,
		write: (offset, source, bytes) => log.push(`write ${source}+${bytes} at ${offset}`),
	});
	/** The calls since the last look. */
	const calls = () => log.splice(0);
	return { rewrites, calls, gpuMemory };
}

/** A list of texture writes, each a texture's id, its source and its bytes, and each write's word. */
function listOf(writes: [id: number, source: number, bytes: number][]) {
	const words: number[] = [];
	const at = writes.map(([id, source, bytes]) => {
		words.push((11 << 8) | G.OP_WRITE_TEXTURE, id, 0, 0, 0, 0, 1, 1, 1, source, bytes);
		// A command of another kind between two writes, as a draw is.
		words.push((3 << 8) | 0xff, 7, 7);
		return words.length - 14;
	});
	return { list: Uint32Array.from(words), at, end: words.length };
}

describe('TextureRewrites', () => {
	it('brings the bytes of every write before the first copy, each write to its own place', () => {
		const { rewrites, calls } = setup();
		// Texture 1 is written twice, so a draw between the two still finds the first bytes.
		const { list, at, end } = listOf([
			[1, 1000, 20],
			[2, 2000, 16],
			[200, 3000, 16],
			[1, 4000, 8],
		]);
		rewrites.begin();
		expect(rewrites.place(list, at[0] as number, end)).toBe(0);
		expect(calls()).toEqual([
			'bind 0',
			'size 56',
			'write 1000+20 at 0',
			'write 2000+16 at 32',
			'write 4000+8 at 48',
			'bind 0',
		]);
		expect(rewrites.place(list, at[1] as number, end)).toBe(32);
		expect(rewrites.place(list, at[3] as number, end)).toBe(48);
		expect(calls()).toEqual(['bind 0', 'bind 0']);
	});

	it('sends a write that the round did not expect straight from memory, and goes on after it', () => {
		const { rewrites, calls } = setup();
		const { list, at, end } = listOf([
			[1, 1000, 16],
			[200, 2000, 16],
			[1, 3000, 16],
		]);
		rewrites.begin();
		rewrites.place(list, at[0] as number, end);
		calls();
		expect(rewrites.place(list, at[1] as number, end)).toBe(-1);
		expect(calls()).toEqual([]);
		expect(rewrites.place(list, at[2] as number, end)).toBe(16);
	});

	it('skips a write that the replay did not make', () => {
		const { rewrites } = setup();
		const { list, at, end } = listOf([
			[1, 1000, 16],
			[2, 2000, 16],
			[3, 3000, 16],
		]);
		rewrites.begin();
		rewrites.place(list, at[0] as number, end);
		expect(rewrites.place(list, at[2] as number, end)).toBe(32);
	});

	it('takes more rounds past the most bytes of one, each in new storage of no larger size', () => {
		const { rewrites, calls, gpuMemory } = setup();
		const part = ROUND_BYTES / 2;
		const { list, at, end } = listOf([
			[1, 0, part],
			[1, 1, part],
			[1, 2, part],
		]);
		rewrites.begin();
		expect(at.map((word) => rewrites.place(list, word, end))).toEqual([0, part, 0]);
		const sized = calls().filter((call) => /size|write/.test(call));
		expect(sized).toEqual([
			`size ${ROUND_BYTES}`,
			`write 0+${part} at 0`,
			`write 1+${part} at ${part}`,
			`size ${ROUND_BYTES}`,
			`write 2+${part} at 0`,
		]);
		expect(gpuMemory.bytes[1]).toBe(ROUND_BYTES);
	});

	it('sends a write larger than a round straight from memory, and starts a round after it', () => {
		const { rewrites, calls } = setup();
		const { list, at, end } = listOf([
			[1, 1000, 16],
			[1, 2000, ROUND_BYTES + 16],
			[1, 3000, 16],
		]);
		rewrites.begin();
		expect(rewrites.place(list, at[0] as number, end)).toBe(0);
		calls();
		expect(rewrites.place(list, at[1] as number, end)).toBe(-1);
		expect(calls()).toEqual([]);
		expect(rewrites.place(list, at[2] as number, end)).toBe(0);
		expect(calls()).toEqual(['bind 0', 'size 16', 'write 3000+16 at 0', 'bind 0']);
	});

	it('gives the room back once a scene writes far less than while it loaded', () => {
		const { rewrites, gpuMemory } = setup();
		const frame = (bytes: number) => {
			const { list, at, end } = listOf([[1, 0, bytes]]);
			rewrites.begin();
			rewrites.place(list, at[0] as number, end);
		};
		for (let k = 0; k < 6; k++) frame(ROUND_BYTES);
		expect(gpuMemory.bytes[1]).toBe(3 * ROUND_BYTES);
		for (let k = 0; k < 2 * SHRINK_FRAMES + 3; k++) frame(1024);
		expect(gpuMemory.bytes[1]).toBe(3 * 1024);
		rewrites.destroy();
		expect(gpuMemory.bytes[1]).toBe(0);
	});

	it('makes no call for a frame without rewrites', () => {
		const { rewrites, calls } = setup();
		for (let k = 0; k < 3 * SHRINK_FRAMES; k++) rewrites.begin();
		expect(calls()).toEqual([]);
	});
});
